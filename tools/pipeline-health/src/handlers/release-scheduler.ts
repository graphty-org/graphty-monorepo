// The release scheduler on AWS (#3608): EventBridge Scheduler invokes this at 00:00, 06:00, 12:00 and 18:00 UTC to
// start release.yml as the graphty-release-scheduler App, and at 03:17 UTC to check the repository's write deploy
// keys. It replaced the Cloudflare Worker that did both until 2026-12 (tools/release-scheduler/, deleted). With
// RELEASE_DISPATCH unset or "dry-run" it only logs the dispatch it would make and the issue it would open; the stack
// sets it "live" (health-stack.ts, RELEASE_DISPATCH_MODE).

import { ssmGetParams } from "../collector/aws.js";
import { DISPATCH_APP_PARAMS, type Fetch, GitHub, installationToken, readAppConfig } from "../collector/github.js";

const REPO = "graphty-org/graphty-monorepo";

/** The one dispatch the scheduler makes per slot: the Worker's, byte for byte. */
export const RELEASE_DISPATCH = {
    path: `repos/${REPO}/actions/workflows/release.yml/dispatches`,
    body: { ref: "master", inputs: { scheduled: "true", mode: "full" } },
} as const;

/** The issue titles, the same the retired Worker used, so the open issue it filed (#3628) is the one commented on. */
export const ISSUE_TITLE = "Release scheduler could not start a release train";
export const DEPLOY_KEY_ISSUE_TITLE = "graphty-monorepo's write deploy keys are not exactly the release key";
/**
 * The one write deploy key the repository may hold: "release deploy key 2026-10-25", the key in environment release's
 * RELEASE_DEPLOY_KEY that release.yml, promote.yml and nightly-abandon.yml push with.
 */
export const RELEASE_DEPLOY_KEY_ID = 167635448;
// A missed train delays nightly and npm `next` but leaves master and every release as they were.
const TRAIN_ISSUE_LABELS = ["bug", "priority:high", "effort:low"];
const KEY_ISSUE_LABELS = ["bug", "priority:critical", "effort:medium"];

/** What one slot did; `releaseScheduler` is the switch it ran under. */
export interface SlotReport {
    releaseScheduler: "dry-run" | "live";
    slot: string;
    dispatched: boolean;
    dispatch: typeof RELEASE_DISPATCH;
}

/** An issue the scheduler opens, or comments on when one with the same title is open. */
export interface Issue {
    title: string;
    body: string;
    labels: string[];
}
export type FileIssue = (issue: Issue) => Promise<void>;
/** An open issue as GitHub's issue search returns it. */
interface OpenIssue {
    number: number;
    title: string;
    body: string | null;
    comments: number;
}

const log = (line: unknown): void => {
    process.stdout.write(`${JSON.stringify(line)}\n`);
};
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Runs one slot: in dry run logs the dispatch and returns; live posts it through `post`, and when that fails files
 * the train issue through `file` and throws.
 * @param slot - the scheduled time this run is for (ISO)
 * @param live - true only when RELEASE_DISPATCH is "live"
 * @param post - posts a body to a GitHub API path as the release-scheduler App (called only when live)
 * @param file - files an issue (see issueFiler)
 * @returns what the slot did, also logged as one JSON line
 */
export async function runSlot(
    slot: string,
    live: boolean,
    post: (path: string, body: unknown) => Promise<void>,
    file: FileIssue,
): Promise<SlotReport> {
    const report: SlotReport = {
        releaseScheduler: live ? "live" : "dry-run",
        slot,
        dispatched: false,
        dispatch: RELEASE_DISPATCH,
    };
    if (live) {
        try {
            await post(RELEASE_DISPATCH.path, RELEASE_DISPATCH.body);
        } catch (error) {
            console.error(`release.yml dispatch failed for slot ${slot}: ${message(error)}`);
            await file({
                title: ISSUE_TITLE,
                body: [
                    `The release scheduler (the graphty-health stack's ReleaseScheduler Lambda) could not start the release train for the ${slot} slot.`,
                    "",
                    "Dispatching release.yml failed:",
                    "",
                    "```",
                    message(error).slice(0, 4000),
                    "```",
                ].join("\n"),
                labels: TRAIN_ISSUE_LABELS,
            });
            throw error;
        }
        report.dispatched = true;
    }
    log(report);
    return report;
}

/**
 * Files issues as the release-scheduler App. In dry run it logs the issue it would file as one JSON line
 * (`wouldFileIssue`) and calls GitHub for nothing. Live, it opens the issue when none with its title is open; when one
 * is, it comments only if the report differs from the issue's newest text (its last comment, or its body), so a
 * standing problem such as an extra deploy key is reported once, not every day. A failed search files nothing, since
 * it cannot tell "none open" from an outage.
 * @param live - true only when RELEASE_DISPATCH is "live"
 * @param github - returns the App's client (called only when live)
 * @returns the filer
 */
export function issueFiler(live: boolean, github: () => Promise<GitHub>): FileIssue {
    return async (issue) => {
        if (!live) {
            log({ wouldFileIssue: issue });
            return;
        }
        const gh = await github();
        let open: OpenIssue | undefined;
        let newest: string | null | undefined;
        try {
            const q = encodeURIComponent(`repo:${REPO} is:issue is:open in:title "${issue.title}"`);
            const found = await gh.rest<{ items: OpenIssue[] }>(`search/issues?q=${q}`);
            open = found?.items.find((i) => i.title === issue.title);
            if (open) {
                newest =
                    open.comments > 0
                        ? (
                              await gh.rest<{ body: string }[]>(
                                  `repos/${REPO}/issues/${open.number}/comments?per_page=1&page=${open.comments}`,
                              )
                          )?.[0]?.body
                        : open.body;
            }
        } catch (error) {
            console.error(`could not file issue "${issue.title}": issue search failed: ${message(error)}`);
            return;
        }
        if (open && newest?.trim() === issue.body.trim()) {
            log({ issueUnchanged: open.number, title: issue.title });
            return;
        }
        try {
            await (open
                ? gh.post(`repos/${REPO}/issues/${open.number}/comments`, { body: issue.body })
                : gh.post(`repos/${REPO}/issues`, issue));
        } catch (error) {
            console.error(`could not file issue "${issue.title}": ${message(error)}`);
        }
    };
}

/** What the daily deploy key check found; `writeKeyIds` is null when the keys could not be read. */
export interface KeyCheckReport {
    deployKeyCheck: "ok" | "failed";
    writeKeyIds: number[] | null;
}

interface DeployKey {
    id: number;
    title: string;
    created_at: string;
    read_only: boolean;
}

/**
 * The daily deploy key check: master's ruleset lets every write deploy key bypass it, so the repository must hold
 * exactly one, the release key. Files a priority:critical issue when it does not, or when the keys cannot be read
 * (needs the App's Administration: read). Reading the keys is the same in dry run; only the filing is not.
 * @param rest - GETs a GitHub REST path as the App (GitHub.rest)
 * @param file - files an issue (see issueFiler)
 * @returns what it found, also logged as one JSON line
 */
export async function checkDeployKeys(
    rest: (path: string) => Promise<unknown>,
    file: FileIssue,
): Promise<KeyCheckReport> {
    let lines: string[];
    let writeKeyIds: number[] | null = null;
    try {
        const keys = (await rest(`repos/${REPO}/keys?per_page=100`)) as DeployKey[] | undefined;
        if (!keys) {
            throw new Error("HTTP 404");
        }
        const writeKeys = keys.filter((k) => !k.read_only);
        writeKeyIds = writeKeys.map((k) => k.id);
        if (writeKeyIds.length === 1 && writeKeyIds[0] === RELEASE_DEPLOY_KEY_ID) {
            const report: KeyCheckReport = { deployKeyCheck: "ok", writeKeyIds };
            log(report);
            return report;
        }
        lines = [
            `graphty-monorepo must hold exactly one write deploy key, the release key (id ${RELEASE_DEPLOY_KEY_ID}).`,
            "Master's ruleset lets every write deploy key bypass it, so any other one can push to master and tags.",
            "",
            "Write deploy keys found:",
            // Every write key's id, title and creation time, never key material.
            ...(writeKeys.length === 0
                ? ["(none)"]
                : writeKeys.map((k) => `- id ${k.id}, "${k.title}", created ${k.created_at}`)),
            "",
            "Remove every write key except the release key (Settings > Deploy keys), or restore the release key.",
        ];
    } catch (error) {
        lines = [
            `The release scheduler could not read the deploy keys: ${message(error)}.`,
            "The graphty-release-scheduler App needs Administration: read on graphty-monorepo.",
        ];
    }
    const report: KeyCheckReport = { deployKeyCheck: "failed", writeKeyIds };
    log(report);
    await file({ title: DEPLOY_KEY_ISSUE_TITLE, body: lines.join("\n"), labels: KEY_ISSUE_LABELS });
    return report;
}

/**
 * The release-scheduler App's client, its key read from SSM when first called.
 * @param getParams - reads SSM parameters by name
 * @param f - the fetch to call GitHub with
 * @returns a function that returns the client
 */
export function appClient(
    getParams: (names: string[]) => Promise<Record<string, string>>,
    f: Fetch = fetch,
): () => Promise<GitHub> {
    let client: GitHub | undefined;
    return async () => {
        if (!client) {
            const app = await readAppConfig(getParams, DISPATCH_APP_PARAMS);
            if (!app) {
                throw new Error("release scheduler: the release-scheduler App's SSM parameters are missing");
            }
            client = new GitHub(() => installationToken(app, f, Date.now()), f);
        }
        return client;
    };
}

/**
 * A poster signed in as the release-scheduler App, its key read from SSM only when a post is made.
 * @param getParams - reads SSM parameters by name
 * @param f - the fetch to call GitHub with
 * @returns the poster
 */
export function appPoster(
    getParams: (names: string[]) => Promise<Record<string, string>>,
    f: Fetch = fetch,
): (path: string, body: unknown) => Promise<void> {
    const github = appClient(getParams, f);
    return async (path, body) => (await github()).post(path, body);
}

/**
 * The scheduled entry point: a release slot, or with `check: "deploy-keys"` the daily deploy key check.
 * @param event - the schedule's input
 * @param event.slot - the slot's scheduled time (`<aws.scheduler.scheduled-time>`)
 * @param event.check - "deploy-keys" for the daily deploy key check
 * @returns what the run did
 */
export function handler(event: { slot?: string; check?: "deploy-keys" } = {}): Promise<SlotReport | KeyCheckReport> {
    const live = process.env.RELEASE_DISPATCH === "live";
    const github = appClient(ssmGetParams());
    const file = issueFiler(live, github);
    if (event.check === "deploy-keys") {
        return checkDeployKeys(async (path) => (await github()).rest(path), file);
    }
    return runSlot(
        event.slot ?? new Date().toISOString(),
        live,
        async (path, body) => (await github()).post(path, body),
        file,
    );
}
