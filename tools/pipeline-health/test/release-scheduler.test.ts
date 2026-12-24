import { generateKeyPairSync } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { DISPATCH_APP_PARAMS, GitHub, RETRY } from "../src/collector/github.ts";
import {
    appPoster,
    checkDeployKeys,
    DEPLOY_KEY_ISSUE_TITLE,
    ISSUE_TITLE,
    issueFiler,
    RELEASE_DEPLOY_KEY_ID,
    RELEASE_DISPATCH,
    runSlot,
} from "../src/handlers/release-scheduler.ts";

const SLOT = "2026-11-16T06:00:00Z";

describe("release scheduler slot (#3608)", () => {
    it("in dry run logs the dispatch it would make and posts nothing", async () => {
        const post = vi.fn();
        const log = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
        const report = await runSlot(SLOT, false, post, vi.fn());
        expect(post).not.toHaveBeenCalled();
        expect(report).toEqual({
            releaseScheduler: "dry-run",
            slot: SLOT,
            dispatched: false,
            dispatch: RELEASE_DISPATCH,
        });
        expect(JSON.parse(log.mock.calls[0][0] as string)).toEqual(report);
        log.mockRestore();
    });

    it("live dispatches release.yml on master with scheduled and full, as the Worker does", async () => {
        const post = vi.fn().mockResolvedValue(undefined);
        const log = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
        const report = await runSlot(SLOT, true, post, vi.fn());
        expect(post).toHaveBeenCalledExactlyOnceWith(
            "repos/graphty-org/graphty-monorepo/actions/workflows/release.yml/dispatches",
            { ref: "master", inputs: { scheduled: "true", mode: "full" } },
        );
        expect(report.dispatched).toBe(true);
        log.mockRestore();
    });

    it("live throws, and logs no dispatch, when the post fails", async () => {
        const log = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
        const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const file = vi.fn().mockResolvedValue(undefined);
        await expect(runSlot(SLOT, true, vi.fn().mockRejectedValue(new Error("HTTP 422")), file)).rejects.toThrow(
            "422",
        );
        expect(log).not.toHaveBeenCalled();
        expect(file).toHaveBeenCalledExactlyOnceWith({
            title: ISSUE_TITLE,
            body: expect.stringContaining(`could not start the release train for the ${SLOT} slot`),
            labels: ["bug", "priority:high", "effort:low"],
        });
        expect(file.mock.calls[0][0].body).toContain("HTTP 422");
        log.mockRestore();
        err.mockRestore();
    });

    it("the poster reads the release-scheduler App's parameters and refuses when they are missing", async () => {
        const getParams = vi.fn().mockResolvedValue({});
        const f = vi.fn();
        await expect(appPoster(getParams, f)(RELEASE_DISPATCH.path, RELEASE_DISPATCH.body)).rejects.toThrow(
            "parameters are missing",
        );
        expect(getParams).toHaveBeenCalledWith(Object.values(DISPATCH_APP_PARAMS));
        expect(f).not.toHaveBeenCalled();
    });

    it("the poster signs in as the App and posts the dispatch to GitHub's API, no network", async () => {
        const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
        const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
        const getParams = vi.fn().mockResolvedValue({
            [DISPATCH_APP_PARAMS.appId]: "1",
            [DISPATCH_APP_PARAMS.installationId]: "77",
            [DISPATCH_APP_PARAMS.privateKey]: pem,
        });
        const f = vi.fn((url: string, _init?: RequestInit) =>
            Promise.resolve(
                url.endsWith("/access_tokens")
                    ? Response.json({ token: "inst", expires_at: "2099-01-01T00:00:00Z" })
                    : new Response(null, { status: 204 }),
            ),
        );
        await appPoster(getParams, f)(RELEASE_DISPATCH.path, RELEASE_DISPATCH.body);
        expect(f.mock.calls.map((c) => [c[0], c[1]?.method])).toEqual([
            ["https://api.github.com/app/installations/77/access_tokens", "POST"],
            [`https://api.github.com/${RELEASE_DISPATCH.path}`, "POST"],
        ]);
        expect(JSON.parse(f.mock.calls[1][1]?.body as string)).toEqual(RELEASE_DISPATCH.body);
    });
});

const ISSUE = { title: ISSUE_TITLE, body: "b", labels: ["bug"] };

/**
 * A GitHub client over a fake fetch that answers by method and path.
 * @param answer - returns the response for a method and URL
 * @returns the client and the fetch's calls
 */
function fakeGitHub(answer: (method: string, url: string) => Response): { gh: GitHub; f: ReturnType<typeof vi.fn> } {
    const f = vi.fn((url: string, init?: RequestInit) => Promise.resolve(answer(init?.method ?? "GET", url)));
    return { gh: new GitHub(() => Promise.resolve("t"), f), f };
}
const calls = (f: ReturnType<typeof vi.fn>): string[] =>
    f.mock.calls.map((c) => `${(c[1] as RequestInit | undefined)?.method} ${new URL(c[0] as string).pathname}`);

describe("release scheduler issues (#3608)", () => {
    it("in dry run logs the issue it would file and calls GitHub for nothing", async () => {
        const log = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
        const github = vi.fn();
        await issueFiler(false, github)(ISSUE);
        expect(github).not.toHaveBeenCalled();
        expect(JSON.parse(log.mock.calls[0][0] as string)).toEqual({ wouldFileIssue: ISSUE });
        log.mockRestore();
    });

    it("live opens the issue when none with its title is open", async () => {
        const { gh, f } = fakeGitHub((m) => (m === "GET" ? Response.json({ items: [] }) : new Response("{}")));
        await issueFiler(true, () => Promise.resolve(gh))(ISSUE);
        expect(calls(f)).toEqual(["GET /search/issues", "POST /repos/graphty-org/graphty-monorepo/issues"]);
        expect(JSON.parse(f.mock.calls[1][1].body as string)).toEqual(ISSUE);
    });

    it("live comments on the open issue with the same title when its report changed", async () => {
        const items = [
            { number: 5, title: `${ISSUE_TITLE} (old)`, body: "b", comments: 0 },
            { number: 9, title: ISSUE_TITLE, body: "first", comments: 3 },
        ];
        const { gh, f } = fakeGitHub((m, url) =>
            m === "POST"
                ? new Response("{}")
                : Response.json(url.includes("/comments") ? [{ body: "older report" }] : { items }),
        );
        await issueFiler(true, () => Promise.resolve(gh))(ISSUE);
        expect(calls(f)).toEqual([
            "GET /search/issues",
            "GET /repos/graphty-org/graphty-monorepo/issues/9/comments",
            "POST /repos/graphty-org/graphty-monorepo/issues/9/comments",
        ]);
        // The newest comment is the last one: one per page, page = the comment count.
        expect(new URL(f.mock.calls[1][0] as string).search).toBe("?per_page=1&page=3");
        expect(JSON.parse(f.mock.calls[2][1].body as string)).toEqual({ body: "b" });
    });

    it("live files nothing when the open issue's newest comment already says the same", async () => {
        const log = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
        const items = [{ number: 3628, title: ISSUE_TITLE, body: "first", comments: 2 }];
        const { gh, f } = fakeGitHub((_m, url) =>
            Response.json(url.includes("/comments") ? [{ body: "b\n" }] : { items }),
        );
        await issueFiler(true, () => Promise.resolve(gh))(ISSUE);
        expect(calls(f)).toEqual([
            "GET /search/issues",
            "GET /repos/graphty-org/graphty-monorepo/issues/3628/comments",
        ]);
        expect(JSON.parse(log.mock.calls[0][0] as string)).toEqual({ issueUnchanged: 3628, title: ISSUE_TITLE });
        log.mockRestore();
    });

    it("live files nothing when the open issue has no comments and its body already says the same", async () => {
        const log = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
        const items = [{ number: 7, title: ISSUE_TITLE, body: "b", comments: 0 }];
        const { gh, f } = fakeGitHub(() => Response.json({ items }));
        await issueFiler(true, () => Promise.resolve(gh))(ISSUE);
        expect(calls(f)).toEqual(["GET /search/issues"]);
        log.mockRestore();
    });

    it("live files nothing when the search fails, since it cannot tell none open from an outage", async () => {
        const delays = RETRY.delaysMs;
        RETRY.delaysMs = [];
        const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const { gh, f } = fakeGitHub(() => new Response("down", { status: 503 }));
        await issueFiler(true, () => Promise.resolve(gh))(ISSUE);
        expect(calls(f)).toEqual(["GET /search/issues"]);
        expect(err.mock.calls[0][0]).toContain("issue search failed");
        err.mockRestore();
        RETRY.delaysMs = delays;
    });
});

describe("release scheduler deploy key check (#3608)", () => {
    const key = (id: number, readOnly = false): object => ({
        id,
        title: `k${id}`,
        created_at: "2026-10-25T00:00:00Z",
        read_only: readOnly,
    });

    it("passes, files nothing, when the release key is the only write key", async () => {
        const log = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
        const file = vi.fn();
        const rest = vi.fn().mockResolvedValue([key(RELEASE_DEPLOY_KEY_ID), key(1, true)]);
        expect(await checkDeployKeys(rest, file)).toEqual({
            deployKeyCheck: "ok",
            writeKeyIds: [RELEASE_DEPLOY_KEY_ID],
        });
        expect(rest).toHaveBeenCalledWith("repos/graphty-org/graphty-monorepo/keys?per_page=100");
        expect(file).not.toHaveBeenCalled();
        log.mockRestore();
    });

    it("files a critical issue naming every write key when another one is there", async () => {
        const log = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
        const file = vi.fn().mockResolvedValue(undefined);
        const rest = vi.fn().mockResolvedValue([key(RELEASE_DEPLOY_KEY_ID), key(42)]);
        expect(await checkDeployKeys(rest, file)).toEqual({
            deployKeyCheck: "failed",
            writeKeyIds: [RELEASE_DEPLOY_KEY_ID, 42],
        });
        const issue = file.mock.calls[0][0];
        expect(issue.title).toBe(DEPLOY_KEY_ISSUE_TITLE);
        expect(issue.labels).toEqual(["bug", "priority:critical", "effort:medium"]);
        expect(issue.body).toContain('- id 42, "k42"');
        log.mockRestore();
    });

    it("files the issue when there is no write key at all", async () => {
        const log = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
        const file = vi.fn().mockResolvedValue(undefined);
        await checkDeployKeys(vi.fn().mockResolvedValue([key(1, true)]), file);
        expect(file.mock.calls[0][0].body).toContain("(none)");
        log.mockRestore();
    });

    it("files the issue when the keys cannot be read", async () => {
        const log = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
        const file = vi.fn().mockResolvedValue(undefined);
        const report = await checkDeployKeys(
            vi.fn().mockRejectedValue(new Error("GitHub repos/x/keys: HTTP 403")),
            file,
        );
        expect(report).toEqual({ deployKeyCheck: "failed", writeKeyIds: null });
        expect(file.mock.calls[0][0].body).toContain("Administration: read");
        log.mockRestore();
    });
});
