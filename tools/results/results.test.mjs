// Tests of the results store's client, failure reporter and group runner (tools/results/): what they send,
// that they batch past the 20th failure, and that a store that never answers costs only its timeout and
// leaves the run's verdict alone.
//
//   node --test tools/results/results.test.mjs
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { createServer } from "node:http";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, describe, it, mock } from "node:test";

import { isolateGit } from "../isolated-git-env.mjs";
import {
    call,
    config,
    bodySummary,
    EVENT_MS,
    fetchPlan,
    flushHealth,
    postFailures,
    postBenchmarks,
    postFlaky,
    postInvocation,
    readPlan,
    RECORD_MS,
} from "./client.mjs";
import { envString, inputsKey } from "./inputs.mjs";
import ResultsReporter, { BATCH_MS, IMMEDIATE, invocationOf } from "./reporter.mjs";
import { failureHashes } from "../test-ledger.mjs";
import { baseCheck, flakyNames, fromLedger, importLedger, ledgerFiles } from "./cli.mjs";
import { benchmarkRows } from "./post-benchmarks.mjs";
import { unstableStories } from "./post-unstable-stories.mjs";
import { dispatchChecks, readChecks } from "./dispatch-base-checks.mjs";
import { decide } from "../test-quarantine.mjs";
import { durationsOf, planRead, readersOf, refreshSnapshot, variantsOf } from "./plan-read.mjs";
import {
    baseId,
    fileFlakyUnrelated,
    fileIssues,
    groupKeys,
    groupFamily,
    groupShape,
    junitOf,
    namesFlakyTest,
    newFlakyJudge,
    postRecords,
    prJudge,
    recordsOf,
    refreshPlan,
    runGroup,
    runShape,
    shotsInputs,
    shotsPlan,
    storeList,
    TEST_STEP_LIMIT_MS,
    withTestDeadline,
} from "./run-group.mjs";

isolateGit();
const TMP = mkdtempSync(join(tmpdir(), "results-"));
const servers = [];
after(() => {
    for (const s of servers) (s.closeAllConnections?.(), s.close());
    rmSync(TMP, { recursive: true, force: true });
});

/**
 * A local server that records every request.
 * @param [answer] false makes it read requests and never answer them; a function answers GET /v1/plan
 * @returns `{ url, seen }`
 */
function serve(answer = true) {
    const seen = [];
    const server = createServer((req, res) => {
        let body = "";
        req.on("data", (d) => (body += d));
        req.on("end", () => {
            seen.push({ method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null });
            if (!answer) return;
            if (req.url.startsWith("/token")) {
                const payload = Buffer.from(JSON.stringify({ exp: Date.now() / 1000 + 600 })).toString("base64url");
                res.end(JSON.stringify({ value: `h.${payload}.s` }));
            } else if (req.url.startsWith("/v1/plan")) {
                // a function that returns undefined leaves this request unanswered
                const plan = typeof answer === "function" ? answer(req) : { order: ["a"] };
                if (plan !== undefined) res.end(JSON.stringify(plan));
            } else res.end("{}");
        });
    });
    servers.push(server);
    return new Promise((resolve) =>
        server.listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${server.address().port}`, seen })),
    );
}

describe("the test job's deadline", () => {
    it("starts with the job's first shard, holds for the rest of the job, and is the test job's alone", () => {
        const RUNNER_TEMP = mkdtempSync(join(tmpdir(), "deadline-"));
        const before = Date.now();
        const first = withTestDeadline({ GITHUB_JOB: "test", RUNNER_TEMP }).GRAPHTY_TEST_DEADLINE;
        assert.ok(Number(first) >= before + TEST_STEP_LIMIT_MS);
        assert.equal(withTestDeadline({ GITHUB_JOB: "test", RUNNER_TEMP }).GRAPHTY_TEST_DEADLINE, first);
        const env = { GITHUB_JOB: "story-tests", RUNNER_TEMP };
        assert.equal(withTestDeadline(env), env);
        rmSync(RUNNER_TEMP, { recursive: true, force: true });
    });
});

describe("config", () => {
    it("is off without RESULTS_URL, with GRAPHTY_RESULTS=0, and without a credential", () => {
        assert.equal(config({ GRAPHTY_RESULTS_TOKEN: "t" }, TMP), null);
        assert.equal(config({ RESULTS_URL: "http://x", GRAPHTY_RESULTS_TOKEN: "t", GRAPHTY_RESULTS: "0" }, TMP), null);
        assert.equal(config({ RESULTS_URL: "http://x" }, TMP), null);
    });
    it("reads the local token from .env when the environment has none", () => {
        const root = join(TMP, "envroot");
        mkdirSync(root);
        writeFileSync(join(root, ".env"), "OTHER=1\nGRAPHTY_RESULTS_TOKEN=abc\n");
        assert.deepEqual(config({ RESULTS_URL: "http://x/" }, root), { url: "http://x", token: "abc", oidc: null });
    });
    it("takes the health token and the local paths when RESULTS_URL is the health API, outside Actions (#3607)", () => {
        const root = join(TMP, "envroot-health");
        mkdirSync(root);
        writeFileSync(
            join(root, ".env"),
            "GRAPHTY_RESULTS_TOKEN=w\nHEALTH_API_URL=http://aws/\nHEALTH_LOCAL_TOKEN=h\n",
        );
        assert.deepEqual(config({ RESULTS_URL: "http://aws" }, root), {
            url: "http://aws",
            token: "h",
            oidc: null,
            localPaths: true,
        });
        // the Worker keeps its own token and paths
        assert.deepEqual(config({ RESULTS_URL: "http://worker" }, root), {
            url: "http://worker",
            token: "w",
            oidc: null,
        });
        // CI keeps its OIDC token and CI's paths
        const ci = { ACTIONS_ID_TOKEN_REQUEST_URL: "http://gh", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "r" };
        const cfg = config({ RESULTS_URL: "http://aws", HEALTH_API_URL: "http://aws", ...ci }, root);
        assert.equal(cfg.localPaths, undefined);
        assert.equal(cfg.token, undefined);
    });
});

describe("client", () => {
    it("uses 5 s for records and 2 s for failure events", async (t) => {
        // every deadline expires at once, so the test reads which deadline each request was given without waiting
        const deadlines = [];
        t.mock.method(AbortSignal, "timeout", (ms) => {
            deadlines.push(ms);
            return AbortSignal.abort(new DOMException("deadline", "TimeoutError"));
        });
        const s = await serve();
        const cfg = { ...config({ RESULTS_URL: s.url, GRAPHTY_RESULTS_TOKEN: "t" }), retryMs: [] };
        const f = { file: "a", name: "n", status: "fail", message: "m" };
        assert.equal((await postInvocation(cfg, { id: "r1.1" })).why, "no answer in 5 s");
        assert.equal((await postFailures(cfg, "inv", [f])).why, "no answer in 2 s");
        assert.deepEqual(deadlines, [RECORD_MS, EVENT_MS]);
        assert.deepEqual([RECORD_MS, EVENT_MS], [5000, 2000]);
        assert.equal(s.seen.length, 0, "no request outlived its deadline");
    });
    it("sends the token and the schema version", async () => {
        const s = await serve();
        const cfg = config({ RESULTS_URL: s.url, GRAPHTY_RESULTS_TOKEN: "tok" });
        assert.deepEqual(await call(cfg, "POST", "/v1/invocations", { id: "x" }), { ok: true, data: {} });
        assert.equal(s.seen[0].headers.authorization, "Bearer tok");
        assert.equal(s.seen[0].headers["x-results-schema"], "1");
        assert.deepEqual(s.seen[0].body, { id: "x" });
    });
    it("asks GitHub for an OIDC token with the graphty-results audience, once", async () => {
        const s = await serve();
        const env = {
            RESULTS_URL: s.url,
            ACTIONS_ID_TOKEN_REQUEST_URL: `${s.url}/token?x=1`,
            ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req",
        };
        const cfg = config(env);
        await call(cfg, "GET", "/v1/status");
        await call(cfg, "GET", "/v1/status");
        const tokens = s.seen.filter((r) => r.url.startsWith("/token"));
        assert.equal(tokens.length, 1);
        assert.equal(tokens[0].url, "/token?x=1&audience=graphty-results");
        assert.match(s.seen.at(-1).headers.authorization, /^Bearer h\./);
    });
    it("sends one failure flat and several as a batch", async () => {
        const s = await serve();
        const cfg = config({ RESULTS_URL: s.url, GRAPHTY_RESULTS_TOKEN: "t" });
        const f = { file: "a", name: "n", status: "fail", message: "m" };
        await postFailures(cfg, "inv", [f]);
        await postFailures(cfg, "inv", [f, f]);
        assert.deepEqual(s.seen[0].body, { invocation: "inv", ...f });
        assert.deepEqual(s.seen[1].body, { invocation: "inv", failures: [f, f] });
    });
    it("reads the plan with the query joined", async () => {
        const s = await serve();
        const cfg = config({ RESULTS_URL: s.url, GRAPHTY_RESULTS_TOKEN: "t" });
        assert.deepEqual(await readPlan(cfg, { sha: "abc", files: ["x", "y"] }), { order: ["a"] });
        assert.equal(s.seen[0].url, "/v1/plan?sha=abc&files=x%2Cy");
    });
    it("fails open against a store that never answers, and says it is down", async () => {
        const s = await serve(false);
        const cfg = config({ RESULTS_URL: s.url, GRAPHTY_RESULTS_TOKEN: "t" });
        const r = await postInvocation({ ...cfg, retryMs: [10, 10] }, { id: "r1.1" }, 300);
        assert.deepEqual(r, { ok: false, why: "no answer in 0.3 s", down: true });
        assert.equal(s.seen.length, 3, "sent once and retried twice");
    });
    it("sends a request again when no answer or a 5xx came, and never one that got a 4xx", async () => {
        let calls = 0;
        const slowOnce = await serve(() => (++calls === 1 ? undefined : { order: ["b"] }));
        const cfg = { ...config({ RESULTS_URL: slowOnce.url, GRAPHTY_RESULTS_TOKEN: "t" }), retryMs: [10, 10] };
        assert.deepEqual(await call(cfg, "GET", "/v1/plan", undefined, 300), { ok: true, data: { order: ["b"] } });
        assert.equal(calls, 2);
        const answers = (...statuses) =>
            mock.method(globalThis, "fetch", () => {
                const status = statuses.shift();
                return Promise.resolve(new Response(status === 200 ? "{}" : "", { status }));
            });
        try {
            answers(500, 200);
            assert.deepEqual(await call(cfg, "GET", "/v1/candidate"), { ok: true, data: {} });
            assert.equal(globalThis.fetch.mock.callCount(), 2);
            mock.restoreAll();
            answers(500, 500, 500);
            assert.deepEqual(await call(cfg, "GET", "/v1/candidate"), { ok: false, why: "HTTP 500", down: true });
            assert.equal(globalThis.fetch.mock.callCount(), 3, "sent once and retried twice");
            mock.restoreAll();
            answers(404, 200);
            assert.deepEqual(await call(cfg, "GET", "/v1/candidate"), { ok: false, why: "HTTP 404" });
            assert.equal(globalThis.fetch.mock.callCount(), 1);
            mock.restoreAll();
            // the store's daily D1 cap (#9784): unavailable until the next UTC day, so never asked again now
            answers(429, 200);
            assert.deepEqual(await call(cfg, "POST", "/v1/invocations", {}), { ok: false, why: "HTTP 429" });
            assert.equal(globalThis.fetch.mock.callCount(), 1);
        } finally {
            mock.restoreAll();
        }
    });
    it("gives the OIDC token request and the call one deadline between them", async () => {
        const signals = [];
        mock.method(globalThis, "fetch", (_url, init) => {
            signals.push(init.signal);
            const payload = Buffer.from(JSON.stringify({ exp: Date.now() / 1000 + 600 })).toString("base64url");
            return Promise.resolve(
                new Response(signals.length === 1 ? JSON.stringify({ value: `h.${payload}.s` }) : "{}"),
            );
        });
        try {
            const env = { RESULTS_URL: "http://store", ACTIONS_ID_TOKEN_REQUEST_URL: "http://gh/one-deadline?x=1" };
            const cfg = config({ ...env, ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req" });
            assert.equal((await call(cfg, "GET", "/v1/status")).ok, true);
            assert.equal(signals.length, 2);
            assert.equal(signals[0], signals[1]);
        } finally {
            mock.restoreAll();
        }
    });
    it("says why a read failed: the HTTP status and body summary, a timeout, or the network error (#6164)", async () => {
        const cfg = { ...config({ RESULTS_URL: "http://store", GRAPHTY_RESULTS_TOKEN: "t" }), retryMs: [] };
        try {
            mock.method(globalThis, "fetch", () =>
                Promise.resolve(new Response("D1_ERROR: query\n  too expensive", { status: 500 })),
            );
            assert.deepEqual(await fetchPlan(cfg, { sha: "a" }), {
                ok: false,
                why: "HTTP 500: D1_ERROR: query too expensive",
                down: true,
            });
            mock.restoreAll();
            mock.method(globalThis, "fetch", () =>
                Promise.reject(
                    new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED 10.0.0.1:443") }),
                ),
            );
            assert.deepEqual(await fetchPlan(cfg, {}), {
                ok: false,
                why: "fetch failed (connect ECONNREFUSED 10.0.0.1:443)",
                down: true,
            });
        } finally {
            mock.restoreAll();
        }
        const silent = await serve(false);
        const r = await call(
            { ...config({ RESULTS_URL: silent.url, GRAPHTY_RESULTS_TOKEN: "t" }), retryMs: [] },
            "GET",
            "/v1/plan",
            undefined,
            200,
        );
        assert.deepEqual(r, { ok: false, why: "no answer in 0.2 s", down: true });
        const ok = await serve(() => ({ order: ["c"] }));
        assert.deepEqual(await fetchPlan(config({ RESULTS_URL: ok.url, GRAPHTY_RESULTS_TOKEN: "t" }), {}), {
            ok: true,
            data: { order: ["c"] },
        });
    });
    it("summarises a refused body on one short line and never repeats a bearer credential", () => {
        assert.equal(bodySummary(""), "");
        assert.equal(bodySummary("bad\n\ttoken: Bearer abc.def.ghi"), "bad token: Bearer ***");
        assert.equal(bodySummary("x".repeat(500)).length, 200);
    });
    it("writes a local token's records to the health API's local paths and reads its public paths (#3607)", async () => {
        const s = await serve();
        const cfg = config({ RESULTS_URL: s.url, HEALTH_API_URL: s.url, HEALTH_LOCAL_TOKEN: "h" }, TMP);
        await postInvocation(cfg, { id: "local.1" });
        await postFailures(cfg, "local.1", [{ file: "a", name: "n", message: "m" }]);
        await readPlan(cfg, { sha: "abc" });
        assert.deepEqual(
            s.seen.map((r) => `${r.method} ${r.url} ${r.headers.authorization}`),
            [
                "POST /v1/local/results/invocations Bearer h",
                "POST /v1/local/results/failures Bearer h",
                "GET /v1/plan?sha=abc Bearer h",
            ],
        );
    });
    it("fails open on every answer the AWS health API gives when it cannot serve (#3607)", async () => {
        // API Gateway's own answers, the Lambdas' (the Budget action's deny-all makes every DynamoDB call fail, so a
        // Lambda answers 500 or throws), the daily budgets, a paused project, and no answer at all
        const DOWN = [
            [500, '{"message":"Internal Server Error"}'],
            [500, '{"code":"internal"}'],
            [503, '{"message":"Service Unavailable"}'],
            [429, '{"message":"Too Many Requests"}'],
            [429, '{"error":"read_budget"}'],
            [429, '{"code":"write_budget"}'],
            [403, '{"message":"Forbidden"}'],
            [401, '{"message":"Unauthorized"}'],
            [200, "<html>project paused</html>"],
            [0, "connect ECONNREFUSED"],
        ];
        // the retries' waits pass at once
        mock.method(globalThis, "setTimeout", (fn) => queueMicrotask(fn));
        try {
            for (const [status, text] of DOWN) {
                const what = `${status} ${text}`;
                mock.method(globalThis, "fetch", () =>
                    status
                        ? Promise.resolve(new Response(text, { status }))
                        : Promise.reject(new TypeError("fetch failed", { cause: new Error(text) })),
                );
                const cfg = config({ RESULTS_URL: "http://aws", GRAPHTY_RESULTS_TOKEN: "t" }, TMP);
                const r = await fetchPlan(cfg, { sha: "a" });
                assert.equal(r.ok, false, what);
                assert.equal(r.down, status === 0 || status >= 500 ? true : undefined, what);
                assert.equal(await readPlan(cfg, { sha: "a" }), null, what);
                assert.equal((await postInvocation(cfg, { id: "1.1.x" })).ok, false, what);
                assert.equal((await postFailures(cfg, "1.1.x", [{ file: "a", name: "n" }])).ok, false, what);
                const out = join(TMP, `aws-down-${status}-${what.length}`);
                const env = { RESULTS_URL: "http://aws", GRAPHTY_RESULTS_TOKEN: "t" };
                mock.method(console, "log", () => {});
                const { plan } = await planRead({ root: process.cwd(), affected: ["layout"], out, env });
                assert.equal(plan, null, what);
                assert.equal(
                    typeof JSON.parse(readFileSync(join(out, "results-plan.json"), "utf8")).unavailable,
                    "string",
                );
                assert.deepEqual(JSON.parse(readFileSync(join(out, "durations.json"), "utf8")), {}, what);
                globalThis.fetch.mock.restore();
                console.log.mock.restore();
            }
        } finally {
            mock.restoreAll();
        }
    });
    it("fails open with no store configured", async () => {
        assert.deepEqual(await call(null, "GET", "/v1/plan"), { ok: false, why: "results store not configured" });
        assert.equal(await readPlan(null, {}), null);
    });
});

describe("inputs", () => {
    it("depends on every part and not on the order of the files", () => {
        const base = { shardKey: "k", files: ["b", "a"], env: "e", flags: "off" };
        const key = inputsKey(base);
        assert.match(key, /^[\da-f]{16}$/);
        assert.equal(inputsKey({ ...base, files: ["a", "b"] }), key);
        for (const change of [{ shardKey: "k2" }, { files: ["a"] }, { env: "e2" }, { flags: "on" }, { extra: "x" }]) {
            assert.notEqual(inputsKey({ ...base, ...change }), key);
        }
    });
    it("names the runner image, class, CPUs, workers, Node and GPU", () => {
        const e = envString({ ImageOS: "ubuntu24", ImageVersion: "1.2", RUNNER_ENVIRONMENT: "github-hosted" });
        assert.match(e, /^ubuntu24\/1\.2\|github-hosted\|cpu\d+\|workers-\|node[\d.]+\|gpu-$/);
    });
});

const testCase = (i, state = "failed") => ({
    module: { moduleId: join(process.cwd(), "pkg/test/a.test.ts") },
    fullName: `case ${i}`,
    result: () => ({ state, errors: [{ message: `boom ${i}`, stack: "at x" }] }),
});

describe("reporter", () => {
    it("names try 2 for the retry and is off without an invocation", () => {
        assert.equal(invocationOf({}), "");
        assert.equal(invocationOf({ GRAPHTY_RESULTS_INVOCATION: "b", TEST_LEDGER_RUN: "r" }), "b.1");
        assert.equal(invocationOf({ GRAPHTY_RESULTS_INVOCATION: "b", TEST_LEDGER_RUN: "r.retry" }), "b.2");
        assert.equal(new ResultsReporter({ env: {} }).on, false);
    });
    it("sends the first 20 failures at once, then one batch every 5 s, and the rest at the end", async () => {
        mock.timers.enable({ apis: ["setTimeout"] });
        try {
            const events = [];
            const r = new ResultsReporter({
                env: { GRAPHTY_RESULTS_INVOCATION: "b" },
                cfg: {},
                root: process.cwd(),
                send: (_cfg, inv, failures) => events.push({ inv, failures }),
            });
            r.onTestCaseResult(testCase(0, "passed"));
            for (let i = 0; i < 25; i++) r.onTestCaseResult(testCase(i));
            assert.equal(IMMEDIATE, 20);
            assert.equal(events.length, 20);
            assert.deepEqual(events[0], {
                inv: "b.1",
                failures: [{ file: "pkg/test/a.test.ts", name: "case 0", status: "fail", message: "boom 0\nat x" }],
            });
            mock.timers.tick(BATCH_MS);
            assert.equal(events.length, 21);
            assert.equal(events[20].failures.length, 5);
            r.onTestCaseResult(testCase(25));
            await r.onTestRunEnd();
            assert.equal(events.length, 22);
            assert.deepEqual(
                events[21].failures.map((f) => f.name),
                ["case 25"],
            );
        } finally {
            mock.timers.reset();
        }
    });
    it("sends a story whose two renders disagreed as unstable", () => {
        const events = [];
        const r = new ResultsReporter({
            env: { GRAPHTY_RESULTS_INVOCATION: "b" },
            cfg: {},
            root: process.cwd(),
            send: (_cfg, inv, failures) => events.push({ inv, failures }),
        });
        const message = "visual-review: app--default is unstable (two renders drew different pictures): dark";
        r.onTestCaseResult({
            module: { moduleId: join(process.cwd(), "graphty/src/App.stories.tsx") },
            fullName: "Default",
            result: () => ({ state: "failed", errors: [{ message, stack: "at x" }] }),
        });
        assert.deepEqual(events[0].failures[0], {
            file: "graphty/src/App.stories.tsx",
            name: "Default",
            status: "unstable",
            message: `${message}\nat x`,
        });
    });
    it("ends the run when the store never answers", async () => {
        const s = await serve(false);
        const cfg = { ...config({ RESULTS_URL: s.url, GRAPHTY_RESULTS_TOKEN: "t" }), retryMs: [10, 10] };
        const r = new ResultsReporter({ env: { GRAPHTY_RESULTS_INVOCATION: "b" }, cfg });
        r.onTestCaseResult(testCase(1));
        await r.onTestRunEnd();
        assert.equal(s.seen.length, 3, "the first request and its two retries, and nothing after");
    });
});

const junit = (cases) =>
    `<testsuites>${cases
        .map(
            ([name, fail]) =>
                `<testcase classname="test/a.test.ts" name="${name}" time="0.5">${fail ? `<failure message="m">${fail}</failure>` : ""}</testcase>`,
        )
        .join("")}</testsuites>`;

describe("records", () => {
    it("makes one record per try with file counts and failures", () => {
        const dir = join(TMP, "results-1");
        mkdirSync(dir);
        writeFileSync(join(dir, "junit-pkg-run1-11.xml"), junit([["ok"], ["bad", "AssertionError: x"]]));
        writeFileSync(join(dir, "junit-pkg-run1.retry-12.xml"), junit([["bad"]]));
        assert.equal(junitOf(dir, "nope"), null);
        const recs = recordsOf({
            id: "9.1.job.pkg",
            head: { commit: "c", tree: "t", base: "b", dirty: false },
            variant: "pkg|flags=off|whole",
            inputs: "i",
            env: "e",
            code: 0,
            result: { firstCode: 1, firstOutcome: "failed", retried: true, retryCode: 0, retryAt: 7000 },
            startedAt: 1000,
            endedAt: 9000,
            dir,
            runId: "run1",
        });
        assert.deepEqual(
            recs.map((r) => [r.id, r.try, r.outcome, r.secs]),
            [
                ["9.1.job.pkg.1", 1, "failed", 6],
                ["9.1.job.pkg.2", 2, "passed", 2],
            ],
        );
        assert.deepEqual(recs[0].files, [["pkg/test/a.test.ts", 1, 1, 0, 1000]]);
        assert.deepEqual(recs[0].failures, [
            { file: "pkg/test/a.test.ts", name: "bad", status: "fail", message: "AssertionError: x" },
        ]);
        assert.deepEqual(recs[1].files, [["pkg/test/a.test.ts", 1, 0, 0, 500]]);
        assert.equal(recs[0].baseSha, "b");
        // a retry that ran none of the failed files (an empty report under the wrong command) is no pass
        const empty = recordsOf({
            id: "9.1.job.pkg",
            head: { commit: "c", tree: "t", base: "b", dirty: false },
            variant: "pkg|flags=off|whole",
            inputs: "i",
            env: "e",
            code: 1,
            result: {
                firstCode: 1,
                firstOutcome: "failed",
                retried: true,
                retryCode: 0,
                retryRan: false,
                retryAt: 7000,
            },
            startedAt: 1000,
            endedAt: 9000,
            dir,
            runId: "run1",
        });
        assert.equal(empty[1].outcome, "error");
        // a first try that exited 0 and still failed the shard (its output over the budget) is no pass
        const flood = recordsOf({
            id: "9.1.job.pkg",
            head: { commit: "c", tree: "t", base: "b", dirty: false },
            variant: "pkg|flags=off|whole",
            inputs: "i",
            env: "e",
            code: 1,
            result: { firstCode: 0, retried: false },
            startedAt: 1000,
            endedAt: 9000,
            dir,
            runId: "run1",
        });
        assert.deepEqual(
            flood.map((r) => r.outcome),
            ["error"],
        );
    });

    // #6374: a run stopped at its deadline writes no JUnit report; what hung is its failure, which the bisect reads
    it("records what a run stopped at its deadline left running as its failures", () => {
        const file = "graphty/src/workspace/selection/__tests__/cardPalette.test.ts";
        const text = "[HANG] the run reached the job's deadline and was stopped";
        const [rec] = recordsOf({
            id: "9.1.test.graphty-4",
            head: { commit: "c", tree: "t", base: "b", dirty: false },
            variant: "graphty|flags=off|whole",
            inputs: "i",
            env: "e",
            code: 124,
            result: { firstCode: 124, firstOutcome: "infra", retried: false, hung: [{ file, name: "(hung)", text }] },
            startedAt: 1000,
            endedAt: 9000,
            dir: join(TMP, "no-reports"),
            runId: "run1",
        });
        assert.equal(rec.outcome, "infra");
        assert.deepEqual(rec.failures, [{ file, name: "(hung)", status: "fail", message: text }]);
    });
});

describe("runShape", () => {
    it("files a story-tests run that takes screenshots apart from the plain test job of the same shard", () => {
        // ci.yml's graphty leg runs graphty-storybook's own command with VISUAL_REVIEW_STORY_OUT set
        assert.equal(runShape({ VISUAL_REVIEW_STORY_OUT: "/tmp/stories" }, false), "shots");
        assert.equal(runShape({ VISUAL_REVIEW_STORY_OUT: "/tmp/stories" }, true), "shots");
        assert.equal(runShape({}, false), "whole");
        assert.equal(runShape({}, true), "selected");
    });
});

describe("postRecords", () => {
    it("asks a store that never answers once, and writes nothing to disk (#7266)", async () => {
        const s = await serve(false);
        const cfg = { ...config({ RESULTS_URL: s.url, GRAPHTY_RESULTS_TOKEN: "t" }), retryMs: [10, 10] };
        const rs = await postRecords(cfg, [{ id: "g.1" }, { id: "g.2" }], 300);
        assert.equal(s.seen.length, 3, "the first request and its two retries, and nothing after");
        assert.deepEqual(
            rs.map((r) => r.ok),
            [false, false],
        );
    });
    it("still asks a store that refused one record (4xx) for the next (#7266)", async () => {
        const seen = [];
        const server = createServer((req, res) => {
            seen.push(req.url);
            res.statusCode = seen.length === 1 ? 400 : 200;
            res.end(seen.length === 1 ? '{"error":"bad record"}' : '{"stored":true}');
        });
        servers.push(server);
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const url = `http://127.0.0.1:${server.address().port}`;
        const cfg = { ...config({ RESULTS_URL: url, GRAPHTY_RESULTS_TOKEN: "t" }), retryMs: [10, 10] };
        const rs = await postRecords(cfg, [{ id: "g.1" }, { id: "g.2" }], 300);
        assert.deepEqual(
            rs.map((r) => [r.ok, r.down]),
            [
                [false, undefined],
                [true, undefined],
            ],
        );
        assert.equal(seen.length, 2, "a refusal is an answer: never sent again, and the store is still asked");
    });
});

describe("runGroup", () => {
    // the store below never answers: each record POST costs its deadline, not RECORD_MS and RETRY_MS (19 s)
    const NEVER_ANSWERS = { record: 300, retry: [10, 10] };

    it("keeps the verdict and loses the record when the store never answers", async () => {
        const s = await serve(false);
        const root = join(TMP, "checkout");
        mkdirSync(join(root, "tools"), { recursive: true });
        // A command that dies with no vitest summary: outcome infra, not retried.
        const cmd = "exit 3";
        writeFileSync(
            join(root, "tools/ci-test-matrix.mjs"),
            `export const SHARDS = [{ shard: "fake", package: "pkg", "test-command": ${JSON.stringify(cmd)} }];\n`,
        );
        execFileSync("git", ["init", "-q"], { cwd: root });
        execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "x"], {
            cwd: root,
        });
        const env = { PATH: process.env.PATH, RESULTS_URL: s.url, GRAPHTY_RESULTS_TOKEN: "t", GITHUB_RUN_ID: "5" };
        const code = await runGroup("fake", undefined, { root, env, storeMs: NEVER_ANSWERS });
        assert.equal(code, 3);
        assert.equal(existsSync(join(root, "test-results/results-spool")), false, "no spool (#7266)");
        const sent = s.seen.filter((r) => r.url === "/v1/invocations").map((r) => r.body);
        assert.deepEqual(
            sent.map((r) => r.id),
            ["5.1.job.fake.1", "5.1.job.fake.1", "5.1.job.fake.1"],
        );
        const rec = sent[0];
        assert.equal(rec.variant, "fake|flags=off|whole");
        assert.equal(rec.outcome, "infra");
        assert.equal(rec.sha.length, 40);
    });

    it("runs a paid lane's command once with its own exit code and records it (RESULTS_RECORD_ONLY)", async () => {
        const s = await serve(false);
        const root = join(TMP, "checkout-record-only");
        mkdirSync(join(root, "tools"), { recursive: true });
        writeFileSync(join(root, "tools/ci-test-matrix.mjs"), "export const SHARDS = [];\n");
        writeFileSync(join(root, "report.xml"), junit([["ok"], ["bad", "AssertionError: x"]]));
        execFileSync("git", ["init", "-q"], { cwd: root });
        execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "x"], { cwd: root });
        const cmd = "echo ran >> runs; mkdir -p test-results; cp report.xml test-results/junit-pkg-rr-1.xml; exit 1";
        const env = {
            PATH: process.env.PATH,
            RESULTS_URL: s.url,
            GRAPHTY_RESULTS_TOKEN: "t",
            GITHUB_RUN_ID: "8",
            TEST_LEDGER_RUN: "rr",
            RESULTS_RECORD_ONLY: "1",
        };
        assert.equal(await runGroup("t4-node", cmd, { root, env, storeMs: NEVER_ANSWERS }), 1);
        assert.equal(readFileSync(join(root, "runs"), "utf8"), "ran\n", "run once: no retry");
        const sent = s.seen.filter((r) => r.url === "/v1/invocations").map((r) => r.body);
        assert.deepEqual([...new Set(sent.map((r) => r.id))], ["8.1.job.t4-node.1"]);
        assert.equal(sent[0].outcome, "failed");
        assert.deepEqual(
            sent[0].failures.map((f) => f.name),
            ["bad"],
        );
    });

    it("files an On shard's record and inputs key under flags=on, a plain shard's under flags=off", async () => {
        const s = await serve(false);
        const root = join(TMP, "checkout-on");
        mkdirSync(join(root, "tools"), { recursive: true });
        writeFileSync(
            join(root, "tools/ci-test-matrix.mjs"),
            "export const SHARDS = [" +
                '{ shard: "plain", package: "pkg", "test-command": "exit 3" },' +
                '{ shard: "pkg-features-on-1", package: "pkg", "test-command": "exit 3", flags: "on" }];\n',
        );
        execFileSync("git", ["init", "-q"], { cwd: root });
        execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "x"], { cwd: root });
        const env = { PATH: process.env.PATH, RESULTS_URL: s.url, GRAPHTY_RESULTS_TOKEN: "t", GITHUB_RUN_ID: "7" };
        await runGroup("plain", undefined, { root, env, storeMs: NEVER_ANSWERS });
        await runGroup("pkg-features-on-1", undefined, { root, env, storeMs: NEVER_ANSWERS });
        const read = (id) => s.seen.find((r) => r.url === "/v1/invocations" && r.body.id === id).body;
        assert.equal(read("7.1.job.plain.1").variant, "plain|flags=off|whole");
        assert.equal(read("7.1.job.pkg-features-on-1.1").variant, "pkg-features-on|flags=on|whole");

        const e = { PATH: "x" };
        const on = { flags: "on", "test-command": "c" };
        const keys = (shard, env = e) => groupKeys({ shardName: "f-1", shard, cmd: "c", env, shardKey: "k" });
        const key = (flags) => inputsKey({ shardKey: "k", env: envString(e), flags });
        assert.deepEqual(keys(on), { variant: "f|flags=on|whole", inputs: key("on") });
        assert.deepEqual(keys({ "test-command": "c" }), { variant: "f|flags=off|whole", inputs: key("off") });
        assert.equal(keys({ "test-command": "c" }, { ...e, GRAPHTY_FLAGS: "on" }).inputs, key("on"));
        assert.notEqual(key("on"), key("off"));
        // a pull request's On bin past the shard count has no SHARDS entry: its command says it is On (#7847)
        const bin = (command) => groupShape({ shardName: "g-features-on-37", shard: undefined, command, env: e });
        assert.equal(
            bin("cd g && GRAPHTY_FEATURES_ON=1 pnpm exec vitest run 'a.test.ts'").variant,
            "g-features-on|flags=on|selected",
        );
        assert.equal(bin("cd g && pnpm exec vitest run 'a.test.ts'").flags, "off");
    });
});

describe("groupFamily", () => {
    it("keeps every story-tests leg that takes screenshots apart from the shard it is named after", () => {
        const shots = { VISUAL_REVIEW_STORY_OUT: "/tmp/stories" };
        // ci.yml's story-tests legs: the graphty and graphty-element storybook shards, and the algorithms and
        // layout legs that borrow the algorithms-browser and layout unit-test shards' names
        for (const [shard, plain] of [
            ["graphty-storybook", "graphty-storybook"],
            ["graphty-element-storybook-1", "graphty-element-storybook"],
            ["algorithms-browser", "algorithms-browser"],
            ["layout", "layout"],
        ]) {
            assert.equal(groupFamily(shard, {}), plain);
            assert.equal(groupFamily(shard, shots), `${plain}-shots`);
        }
    });

    it("judges a screenshot run by its shard's quarantine and its own and hands that very list to the combine step", async () => {
        const root = join(TMP, "checkout-shots");
        mkdirSync(join(root, "tools"), { recursive: true });
        writeFileSync(
            join(root, "tools/ci-test-matrix.mjs"),
            `export const SHARDS = [{ shard: "graphty-storybook", package: "graphty", "test-command": "exit 0" }];\n`,
        );
        const day = new Date().toISOString().slice(0, 10);
        const entry = (family, name) => ({
            file: "g/A.stories.tsx",
            name,
            family,
            issue: 7,
            reason: "r",
            since: day,
            expires: day,
        });
        writeFileSync(
            join(root, "tools/test-quarantine.json"),
            JSON.stringify({
                quarantine: [entry("graphty-storybook", "Plain"), entry("graphty-storybook-shots", "Shots")],
            }),
        );
        const out = join(root, "not-made-yet/quarantine.json");
        const env = {
            PATH: process.env.PATH,
            GRAPHTY_RESULTS: "0",
            VISUAL_REVIEW_STORY_OUT: root,
            RESULTS_QUARANTINE_OUT: out,
        };
        assert.equal(await runGroup("graphty-storybook", undefined, { root, env }), 0);
        const { quarantine } = JSON.parse(readFileSync(out, "utf8"));
        assert.deepEqual(
            quarantine.map((q) => [q.name, q.family]),
            [
                ["Plain", "graphty-storybook-shots"],
                ["Shots", "graphty-storybook-shots"],
            ],
        );
    });

    it("judges a full run's story tests by the store's `-shots` quarantine when its plan holds the family", async () => {
        const root = join(TMP, "checkout-shots-full");
        mkdirSync(join(root, "tools"), { recursive: true });
        writeFileSync(
            join(root, "tools/ci-test-matrix.mjs"),
            `export const SHARDS = [{ shard: "layout", package: "layout", "test-command": "exit 0" }];\n`,
        );
        writeFileSync(join(root, "tools/test-quarantine.json"), JSON.stringify({ quarantine: [] }));
        const plan = {
            families: ["layout", "layout-shots"],
            quarantine: [{ family: "layout-shots", file: "l/A.stories.ts", name: "Shots", issue: 9 }],
        };
        writeFileSync(join(root, "plan.json"), JSON.stringify(plan));
        const out = join(root, "quarantine.json");
        const env = {
            PATH: process.env.PATH,
            GRAPHTY_RESULTS: "0",
            GITHUB_EVENT_NAME: "workflow_call",
            VISUAL_REVIEW_STORY_OUT: root,
            RESULTS_PLAN: join(root, "plan.json"),
            RESULTS_QUARANTINE_OUT: out,
        };
        assert.equal(await runGroup("layout", undefined, { root, env }), 0);
        const { quarantine } = JSON.parse(readFileSync(out, "utf8"));
        assert.deepEqual(
            quarantine.map((q) => [q.name, q.family]),
            [["Shots", "layout-shots"]],
        );
    });
});

describe("a screenshot run's own plan and inputs (#3648)", () => {
    it("asks the store for the `-shots` family the plan file does not cover and judges by its quarantine", async () => {
        // the store answers by the families asked about: the shard's own one and its `-shots` one
        const s = await serve((req) => {
            const variants = new URL(req.url, "http://x").searchParams.get("variants").split(",");
            const families = new Set(variants.map((v) => v.split("|")[0]));
            const all = [
                { family: "layout-shots", file: "l/A.stories.ts", name: "Shots", issue: 9 },
                { family: "layout", file: "l/A.stories.ts", name: "Plain", issue: 8 },
            ];
            return { quarantine: all.filter((q) => families.has(q.family)) };
        });
        const root = join(TMP, "checkout-shots-own-plan");
        mkdirSync(join(root, "tools"), { recursive: true });
        writeFileSync(
            join(root, "tools/ci-test-matrix.mjs"),
            `export const SHARDS = [{ shard: "layout", package: "layout", "test-command": "exit 0" }];\n`,
        );
        writeFileSync(join(root, "tools/test-quarantine.json"), JSON.stringify({ quarantine: [] }));
        execFileSync("git", ["init", "-q"], { cwd: root });
        execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "x"], { cwd: root });
        // the light check asked about other packages only: its plan has no `layout-shots`
        writeFileSync(join(root, "plan.json"), JSON.stringify({ families: ["graphty"], quarantine: [] }));
        const out = join(root, "quarantine.json");
        const env = {
            PATH: process.env.PATH,
            RESULTS_URL: s.url,
            GRAPHTY_RESULTS_TOKEN: "t",
            GITHUB_EVENT_NAME: "workflow_call",
            VISUAL_REVIEW_STORY_OUT: join(root, "stories"),
            RESULTS_PLAN: join(root, "plan.json"),
            RESULTS_QUARANTINE_OUT: out,
        };
        assert.equal(await runGroup("layout", undefined, { root, env }), 0);
        const { quarantine } = JSON.parse(readFileSync(out, "utf8"));
        assert.deepEqual(quarantine.map((q) => [q.name, q.family]).sort(), [
            ["Plain", "layout-shots"],
            ["Shots", "layout-shots"],
        ]);
        assert.ok(s.seen.some((r) => r.url.startsWith("/v1/plan") && r.url.includes("layout-shots")));
    });

    it("on the full path (no plan file) judges by the store's quarantine, else by the committed list (#3454)", async () => {
        const s = await serve(() => ({ quarantine: [{ family: "layout", file: "l/a.test.ts", name: "A", issue: 7 }] }));
        const root = join(TMP, "checkout-full-path-quarantine");
        mkdirSync(join(root, "tools"), { recursive: true });
        writeFileSync(
            join(root, "tools/ci-test-matrix.mjs"),
            `export const SHARDS = [{ shard: "layout", package: "layout", "test-command": "exit 0" }];\n`,
        );
        writeFileSync(join(root, "tools/test-quarantine.json"), JSON.stringify({ quarantine: [] }));
        execFileSync("git", ["init", "-q"], { cwd: root });
        execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "x"], { cwd: root });
        const out = join(root, "quarantine.json");
        const env = {
            PATH: process.env.PATH,
            RESULTS_URL: s.url,
            GRAPHTY_RESULTS_TOKEN: "t",
            GITHUB_EVENT_NAME: "workflow_call",
            RESULTS_PLAN: join(root, "absent.json"),
            RESULTS_QUARANTINE_OUT: out,
        };
        const judged = async (e) => {
            assert.equal(await runGroup("layout", undefined, { root, env: e }), 0);
            return JSON.parse(readFileSync(out, "utf8")).quarantine.map((q) => q.name);
        };
        assert.deepEqual(await judged({ ...env, RESULTS_STORE_QUARANTINE: "1" }), ["A"]);
        assert.deepEqual(await judged(env), []);
    });

    it("fails open to no plan when the store is not configured or does not answer", async () => {
        const facts = { sha: "a", base: null, family: "f-shots", variant: "f-shots|flags=off|shots" };
        assert.equal(await shotsPlan({ ...facts, cfg: null }), null);
        const s = await serve(() => ({ unavailable: "down" }));
        assert.equal(await shotsPlan({ ...facts, cfg: { url: s.url, token: "t" } }), null);
        const t = await serve(() => ({ quarantine: [] }));
        // no `affected`: the selector never looked at this family, so every test counts as touched
        assert.deepEqual(await shotsPlan({ ...facts, base: "b", cfg: { url: t.url, token: "t" } }), {
            quarantine: [],
            base: "b",
            families: ["f-shots"],
        });
        const judge = prJudge({ base: "b", quarantine: [] }, { shard: "f-1", ...facts, base: "b" });
        const failed = { file: "g/A.stories.tsx", name: "A", text: "boom" };
        const d = { pass: false, flaky: [], excused: [], failing: [failed] };
        assert.equal(judge(d, { firstOutcome: "failed" }).pass, false);
    });

    it("keys a screenshot run by the Chromium revision and its project's baseline tree", () => {
        const root = join(TMP, "checkout-shots-inputs");
        mkdirSync(join(root, "node_modules/playwright-core"), { recursive: true });
        mkdirSync(join(root, "visual-baselines/p"), { recursive: true });
        writeFileSync(join(root, "package.json"), "{}");
        const browsers = (revision) =>
            writeFileSync(
                join(root, "node_modules/playwright-core/browsers.json"),
                JSON.stringify({ browsers: [{ name: "chromium", revision }] }),
            );
        writeFileSync(join(root, "node_modules/playwright-core/package.json"), '{"name":"playwright-core"}');
        browsers("1200");
        writeFileSync(join(root, "visual-baselines/p/a.png"), "one");
        execFileSync("git", ["init", "-q"], { cwd: root });
        execFileSync("git", ["add", "visual-baselines"], { cwd: root });
        execFileSync("git", ["commit", "-q", "-m", "x"], { cwd: root });
        const first = shotsInputs(root, "p");
        assert.match(first, /^chromium-1200\|baselines-[0-9a-f]{40}$/);
        writeFileSync(join(root, "visual-baselines/p/a.png"), "two");
        execFileSync("git", ["commit", "-q", "-am", "y"], { cwd: root });
        const rebaselined = shotsInputs(root, "p");
        assert.notEqual(rebaselined, first);
        browsers("1201");
        assert.notEqual(shotsInputs(root, "p"), rebaselined);
        assert.equal(shotsInputs(root, "none"), "chromium-1201|baselines-");

        const env = { PATH: "x", VISUAL_REVIEW_STORY_OUT: "/tmp/s" };
        const keys = (shots) =>
            groupKeys({ shardName: "f-1", shard: { "test-command": "c" }, cmd: "c", env, shardKey: "k", shots });
        assert.notEqual(keys(first).inputs, keys(rebaselined).inputs);
        assert.equal(keys(first).inputs, keys(first).inputs);
    });
});

describe("planRead", () => {
    const shards = [
        { shard: "graphty-element-browser-1", package: "graphty-element" },
        { shard: "graphty-element-browser-2", package: "graphty-element" },
        { shard: "layout", package: "layout" },
    ];
    it("asks for each affected family, both run shapes", () => {
        assert.deepEqual(variantsOf(shards, ["graphty-element"]), [
            "graphty-element-browser|flags=off|whole",
            "graphty-element-browser|flags=off|selected",
        ]);
    });
    it("never asks about a full-run-only family, such as lifecycle", () => {
        const life = { shard: "graphty-element-lifecycle", package: "graphty-element", "full-run-only": true };
        assert.deepEqual(variantsOf([...shards, life], ["graphty-element"]), variantsOf(shards, ["graphty-element"]));
    });
    it("asks about an On family under flags=on: its selected files run on a pull request (#7847)", () => {
        const on = { shard: "graphty-element-browser-features-on-1", package: "graphty-element", flags: "on" };
        assert.deepEqual(variantsOf([...shards, on], ["graphty-element"]), [
            "graphty-element-browser|flags=off|whole",
            "graphty-element-browser|flags=off|selected",
            "graphty-element-browser-features-on|flags=on|whole",
            "graphty-element-browser-features-on|flags=on|selected",
        ]);
    });
    it("also asks for a story shard's screenshot family, whatever the family is called", () => {
        const stories = [
            { shard: "graphty-storybook", package: "graphty" },
            { shard: "layout", package: "layout" },
        ];
        assert.deepEqual(variantsOf(stories, ["graphty", "layout"], ["graphty-storybook", "layout"]), [
            "graphty-storybook|flags=off|whole",
            "graphty-storybook|flags=off|selected",
            "graphty-storybook-shots|flags=off|shots",
            "layout|flags=off|whole",
            "layout|flags=off|selected",
            "layout-shots|flags=off|shots",
        ]);
        assert.ok(!variantsOf(stories, ["graphty"]).some((v) => v.includes("-shots")), "only a story-tests shard");
    });
    it("takes a selected run's file time over a whole run's", () => {
        const plan = {
            variants: {
                "layout|flags=off|selected": { fileMs: { "a.test.ts": 5 } },
                "layout|flags=off|whole": { fileMs: { "a.test.ts": 9, "b.test.ts": 7 } },
            },
        };
        assert.deepEqual(durationsOf(plan), { layout: { "a.test.ts": 5, "b.test.ts": 7 } });
        assert.deepEqual(durationsOf(null), {});
    });
    /**
     * planRead() for layout with console.log captured.
     * @param o planRead()'s options but `root` and `affected`
     * @returns `{ r, lines }`
     */
    async function logged(o) {
        const lines = [];
        mock.method(console, "log", (line) => lines.push(line));
        try {
            return { r: await planRead({ root: process.cwd(), affected: ["layout"], ...o }), lines };
        } finally {
            mock.restoreAll();
        }
    }
    it("writes the store's refusal as the reason and warns on the run page that bins fall back (#6164)", async () => {
        const out = join(TMP, "plan-refused");
        mock.method(globalThis, "fetch", () => Promise.resolve(new Response("over the limit", { status: 429 })));
        const { r, lines } = await logged({ out, env: { RESULTS_URL: "http://store", GRAPHTY_RESULTS_TOKEN: "t" } });
        assert.equal(r.plan, null);
        assert.deepEqual(JSON.parse(readFileSync(join(out, "results-plan.json"), "utf8")), {
            unavailable: "HTTP 429: over the limit",
        });
        assert.deepEqual(lines, [
            "::warning::results store: no plan (HTTP 429: over the limit); test bins are packed without history, one job per file",
        ]);
    });
    it("warns too when CI has no store configured, and never when the plan was read", async () => {
        const off = await logged({ out: join(TMP, "plan-off-warn"), env: {} });
        assert.match(off.lines[0], /^::warning::results store: no plan \(results store not configured\)/);
        const { url } = await serve();
        const on = await logged({
            out: join(TMP, "plan-on-quiet"),
            env: { RESULTS_URL: url, GRAPHTY_RESULTS_TOKEN: "t" },
        });
        assert.ok(on.r.plan);
        assert.ok(!on.lines.some((l) => l.includes("::warning::")), on.lines.join("\n"));
    });
    it("fails open: no store writes an unavailable plan and empty durations", async () => {
        const out = join(TMP, "plan-off");
        const r = await planRead({ root: process.cwd(), affected: ["layout"], out, env: {} });
        assert.equal(r.plan, null);
        assert.deepEqual(JSON.parse(readFileSync(join(out, "results-plan.json"), "utf8")), {
            unavailable: "results store not configured",
        });
        assert.deepEqual(JSON.parse(readFileSync(join(out, "durations.json"), "utf8")), {});
    });
    it("packs by the durations snapshot when the store gives no plan, only the families it asked about (#7851)", async () => {
        const out = join(TMP, "plan-snapshot");
        const snapshot = join(TMP, "plan-snapshot.json");
        const at = Date.parse("2026-11-14T10:00:00Z");
        writeFileSync(
            snapshot,
            JSON.stringify({
                at,
                durations: { layout: { "layout/a.test.ts": 4000 }, "remote-logger": { "r.test.ts": 1 } },
            }),
        );
        mock.method(globalThis, "fetch", () =>
            Promise.resolve(new Response('{"error":"internal error"}', { status: 500 })),
        );
        const { r, lines } = await logged({
            out,
            snapshot,
            env: { RESULTS_URL: "http://store", GRAPHTY_RESULTS_TOKEN: "t" },
        });
        assert.equal(r.plan, null);
        assert.deepEqual(JSON.parse(readFileSync(join(out, "durations.json"), "utf8")), {
            layout: { "layout/a.test.ts": 4000 },
        });
        assert.match(JSON.parse(readFileSync(join(out, "results-plan.json"), "utf8")).unavailable, /HTTP 500/);
        assert.deepEqual(lines, [
            '::error::results store: no plan (HTTP 500: {"error":"internal error"}); test bins are packed by the durations snapshot of 2026-11-14T10:00:00.000Z',
        ]);
        // a missing or empty snapshot packs without history, as before
        const none = await logged({ out, snapshot: join(TMP, "no-such.json"), env: {} });
        assert.match(none.lines[0], /packed without history/);
        assert.deepEqual(JSON.parse(readFileSync(join(out, "durations.json"), "utf8")), {});
    });
    it("refreshes the snapshot one family at a time, keeping a family whose read failed, once an hour (#7851)", async () => {
        const root = join(TMP, "snapshot-root");
        mkdirSync(join(root, "tools"), { recursive: true });
        writeFileSync(
            join(root, "tools/ci-test-matrix.mjs"),
            `export const SHARDS = [{ shard: "layout", package: "layout" }, { shard: "graphty-1", package: "graphty" },
                { shard: "graphty-2", package: "graphty" }];\nexport const STORY_SHARDS = ["layout"];\n`,
        );
        const { url, seen } = await serve((req) => {
            const variants = new URL(req.url, "http://x").searchParams.get("variants").split(",");
            if (variants[0].startsWith("graphty|")) return {}; // an answer with no durations keeps the previous ones
            return {
                variants: Object.fromEntries(variants.map((v) => [v, { fileMs: { [`${v.split("|")[0]}.ts`]: 7 } }])),
            };
        });
        const file = join(root, "snap", "durations.json");
        const old = { at: 0, durations: { graphty: { "old.ts": 3 }, layout: { "gone.ts": 9 } } };
        mkdirSync(join(root, "snap"));
        writeFileSync(file, JSON.stringify(old));
        const env = { RESULTS_URL: url, GRAPHTY_RESULTS_TOKEN: "t" };
        const now = Date.parse("2026-11-14T10:00:00Z");
        const r = await refreshSnapshot({ root, file, env, now });
        assert.equal(r.refreshed, true);
        assert.deepEqual(r.answered, ["layout"]);
        assert.match(r.failed[0], /^graphty /);
        // one read per family, its `-shots` family with it
        assert.deepEqual(
            seen.map((s) => new URL(s.url, url).searchParams.get("variants")),
            [
                "graphty|flags=off|whole,graphty|flags=off|selected",
                "layout|flags=off|whole,layout|flags=off|selected,layout-shots|flags=off|shots",
            ],
        );
        assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {
            at: now,
            durations: {
                graphty: { "old.ts": 3 },
                layout: { "layout.ts": 7 },
                "layout-shots": { "layout-shots.ts": 7 },
            },
        });
        const again = await refreshSnapshot({ root, file, env, now: now + 60e3 });
        assert.equal(again.refreshed, false);
        assert.equal(seen.length, 2, "under an hour old: no read");
    });
    it("loads the real test matrix from only the files the Durations snapshot job checks out (#7851)", async () => {
        // cone mode: the listed directories plus the root files
        const job = readFileSync(".github/workflows/ci.yml", "utf8").split("\n    durations-snapshot:\n")[1];
        const paths = /sparse-checkout: \|\n((?:\s+\S+\n)+)/.exec(job)[1].trim().split(/\s+/);
        const root = join(TMP, "durations-job-checkout");
        for (const p of paths) cpSync(p, join(root, p), { recursive: true });
        for (const f of readdirSync(".", { withFileTypes: true })) if (f.isFile()) cpSync(f.name, join(root, f.name));
        const { SHARDS } = await import(pathToFileURL(join(root, "tools/ci-test-matrix.mjs")).href);
        assert.ok(SHARDS.length > 0);
    });
    it("reads the plan once and writes its durations", async () => {
        const { url, seen } = await serve();
        const out = join(TMP, "plan-on");
        await planRead({
            root: process.cwd(),
            affected: ["layout"],
            out,
            sha: "abc",
            files: ["layout/src/x.ts"],
            env: { RESULTS_URL: url, GRAPHTY_RESULTS_TOKEN: "t" },
        });
        assert.equal(seen.length, 1);
        const q = new URL(seen[0].url, url).searchParams;
        // layout's stories run in ci.yml's story-tests job, so its `-shots` family is asked too (STORY_SHARDS)
        const variants = q.get("variants").split(",");
        assert.deepEqual(
            variants.filter((v) => v.startsWith("layout")),
            [
                "layout|flags=off|whole",
                "layout|flags=off|selected",
                "layout-shots|flags=off|shots",
                "layout-storybook|flags=off|whole",
                "layout-storybook|flags=off|selected",
            ],
        );
        assert.equal(q.get("inputs"), variants.map(() => "-").join(","));
        assert.equal(q.get("files"), "layout/src/x.ts");
        // the changed files stay in the plan, so a re-run's prJudge() still never excuses a changed test (#8051)
        assert.deepEqual(JSON.parse(readFileSync(join(out, "results-plan.json"), "utf8")).changed, ["layout/src/x.ts"]);
    });
    it("reads one family at a time when the whole read answers 5xx, and lists the families that did not answer (#8363)", async () => {
        const seen = [];
        mock.method(globalThis, "fetch", (url) => {
            const variants = new URL(url).searchParams.get("variants").split(",");
            seen.push(variants);
            const families = new Set(variants.map((v) => v.split("|")[0].replace(/-shots$/, "")));
            if (families.size > 1) return Promise.resolve(new Response('{"error":"internal error"}', { status: 500 }));
            if (families.has("layout-storybook")) return Promise.resolve(new Response("refused", { status: 400 }));
            if (!families.has("layout")) return Promise.resolve(new Response("{}"));
            const answer = {
                quarantine: [{ family: "layout", file: "q.test.ts", name: "q" }],
                failingOnBase: [{ variant: variants[0], file: "k.test.ts", name: "k" }],
                variants: Object.fromEntries(variants.map((v) => [v, { fileMs: { "layout/a.test.ts": 5 } }])),
            };
            return Promise.resolve(new Response(JSON.stringify(answer)));
        });
        const out = join(TMP, "plan-by-family");
        try {
            await planRead({
                root: process.cwd(),
                affected: ["layout"],
                out,
                base: "b1",
                files: ["layout/src/x.ts"],
                env: { RESULTS_URL: "http://store", GRAPHTY_RESULTS_TOKEN: "t" },
            });
        } finally {
            mock.restoreAll();
        }
        const plan = JSON.parse(readFileSync(join(out, "results-plan.json"), "utf8"));
        assert.equal(plan.unavailable, undefined);
        assert.deepEqual(plan.unanswered, ["layout-storybook"]);
        assert.deepEqual(plan.quarantine, [{ family: "layout", file: "q.test.ts", name: "q" }]);
        assert.deepEqual(plan.failingOnBase[0].name, "k");
        assert.deepEqual(plan.changed, ["layout/src/x.ts"]);
        assert.deepEqual(JSON.parse(readFileSync(join(out, "durations.json"), "utf8")).layout, {
            "layout/a.test.ts": 5,
        });
        // the whole read and its two retries, then one read per family, layout with its -shots family
        assert.equal(seen.slice(0, 3).filter((v) => v.length > 3).length, 3);
        const one = seen.slice(3).map((v) => v.join(","));
        assert.ok(one.includes("layout|flags=off|whole,layout|flags=off|selected,layout-shots|flags=off|shots"));
        assert.ok(one.includes("layout-storybook|flags=off|whole,layout-storybook|flags=off|selected"));
    });
    it("packs a family whose own read failed by the durations snapshot, the store's answer winning (#5404)", async () => {
        mock.method(globalThis, "fetch", (url) => {
            const variants = new URL(url).searchParams.get("variants").split(",");
            const families = new Set(variants.map((v) => v.split("|")[0].replace(/-shots$/, "")));
            if (families.size > 1) return Promise.resolve(new Response('{"error":"internal error"}', { status: 500 }));
            if (!families.has("layout")) return Promise.resolve(new Response("refused", { status: 400 }));
            const fileMs = { "layout/a.test.ts": 5 };
            return Promise.resolve(
                new Response(JSON.stringify({ variants: Object.fromEntries(variants.map((v) => [v, { fileMs }])) })),
            );
        });
        const out = join(TMP, "plan-by-family-snapshot");
        const snapshot = join(TMP, "plan-by-family-snapshot.json");
        const at = Date.parse("2026-11-19T10:00:00Z");
        writeFileSync(
            snapshot,
            JSON.stringify({
                at,
                durations: {
                    layout: { "layout/a.test.ts": 9 },
                    "layout-storybook": { "layout/s.test.ts": 700 },
                    "remote-logger": { "r.test.ts": 1 },
                },
            }),
        );
        const lines = [];
        mock.method(console, "log", (line) => lines.push(line));
        try {
            await planRead({
                root: process.cwd(),
                affected: ["layout"],
                out,
                snapshot,
                env: { RESULTS_URL: "http://store", GRAPHTY_RESULTS_TOKEN: "t" },
            });
        } finally {
            mock.restoreAll();
        }
        assert.deepEqual(JSON.parse(readFileSync(join(out, "durations.json"), "utf8")), {
            layout: { "layout/a.test.ts": 5 },
            "layout-shots": { "layout/a.test.ts": 5 },
            "layout-storybook": { "layout/s.test.ts": 700 },
        });
        assert.ok(
            lines.includes(
                "results store: no file times for layout-storybook; packed by the durations snapshot of 2026-11-19T10:00:00.000Z",
            ),
            lines.join("\n"),
        );
    });
    it("keeps the changed files in an unavailable plan, for run-group.mjs's own read (#8363)", async () => {
        const out = join(TMP, "plan-unavailable-changed");
        await planRead({ root: process.cwd(), affected: ["layout"], out, files: ["a.ts"], env: {} });
        assert.deepEqual(JSON.parse(readFileSync(join(out, "results-plan.json"), "utf8")), {
            unavailable: "results store not configured",
            changed: ["a.ts"],
        });
    });
    it("finds the packages that import an affected package by relative path, which nx leaves out (#6229)", () => {
        const packages = ["graph-io", "graphty-element", "graphty", "layout"];
        // graph-io's fidelity stories import ../../../graphty-element/index.ts; graph-io/project.json drops the edge
        assert.ok(readersOf(process.cwd(), ["graphty-element"], packages).includes("graph-io"));
        assert.ok(!readersOf(process.cwd(), ["graphty-element", "graph-io"], packages).includes("graph-io"));
        assert.deepEqual(readersOf(process.cwd(), [], packages), []);
        assert.deepEqual(readersOf(join(TMP, "not-a-checkout"), ["graphty-element"], packages), []);
    });
    it("asks for the durations of graph-io's story bins when only graphty-element is affected (#6229)", async () => {
        const { url, seen } = await serve();
        const out = join(TMP, "plan-readers");
        await planRead({
            root: process.cwd(),
            affected: ["graphty-element"],
            out,
            env: { RESULTS_URL: url, GRAPHTY_RESULTS_TOKEN: "t" },
        });
        const variants = new URL(seen[0].url, url).searchParams.get("variants").split(",");
        assert.ok(variants.includes("graph-io-storybook|flags=off|selected"), variants.join("\n"));
        assert.ok(variants.includes("graphty-element-browser|flags=off|selected"));
    });
});

describe("the [NEW-FLAKY] rule without the store's answer (#4146)", () => {
    const FILE = "graphty/src/a.test.ts";
    const T = { file: FILE, name: "flips" };
    const OTHER = { file: "graphty/src/b.test.ts", name: "other" };
    const flaky = { pass: true, flaky: [T, OTHER], excused: [], failing: [] };

    it("fails a flaky test the pull request touched and leaves an untouched or quarantined one flaky", () => {
        const d = newFlakyJudge({ base: "b1", affected: [FILE] }, "graphty", [])(flaky);
        assert.equal(d.pass, false);
        assert.deepEqual(d.caused, [T]);
        assert.deepEqual(d.failing, [T]);
        assert.deepEqual(d.flaky, [OTHER]);
        const q = [{ family: "graphty", file: FILE, name: "flips", issue: 9 }];
        assert.equal(newFlakyJudge({ base: "b1", affected: [FILE] }, "graphty", q)(flaky).pass, true);
        assert.equal(newFlakyJudge({ base: "b1", affected: ["x.ts"] }, "graphty", [])(flaky).pass, true);
        // no file-level answer for the family: every test counts as touched
        const unknown = { base: "b1", affected: [], unknownFamilies: ["graphty"] };
        assert.equal(newFlakyJudge(unknown, "graphty", [])(flaky).caused.length, 2);
    });

    // A checkout whose one shard fails FILE's test, then passes it when the retry runs the file alone
    // (bin/pnpm stands in for vitest).
    function flakyCheckout(name) {
        const root = join(TMP, name);
        mkdirSync(join(root, "tools"), { recursive: true });
        mkdirSync(join(root, "graphty"));
        mkdirSync(join(root, "bin"));
        mkdirSync(join(root, "test-results"));
        writeFileSync(
            join(root, "tools/ci-test-matrix.mjs"),
            `export const SHARDS = [{ shard: "graphty-1", package: "graphty", "test-command": "cd graphty && pnpm exec vitest run --project=x" }];\n`,
        );
        const junit = (failed) =>
            `<testsuites><testsuite><testcase classname="src/a.test.ts" name="flips">${failed ? '<failure message="boom">AssertionError: boom</failure>' : ""}</testcase></testsuite></testsuites>`;
        writeFileSync(join(root, "first.xml"), junit(true));
        writeFileSync(join(root, "retry.xml"), junit(false));
        writeFileSync(
            join(root, "bin/pnpm"),
            "#!/bin/sh\ncp ../retry.xml ../test-results/junit-graphty-2.xml; echo ' Test Files  1 passed (1)'\n",
            { mode: 0o755 },
        );
        execFileSync("git", ["init", "-q"], { cwd: root });
        execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "x"], { cwd: root });
        const first =
            "cp first.xml test-results/junit-graphty-1.xml; echo ' Test Files  1 failed (1)'; echo '      Tests  1 failed (1)'; exit 1";
        return { root, first };
    }

    it("fails a pull request's shard on a test it made flaky when the store gave no answer", async () => {
        const verdict = async (name, plan, event = "pull_request") => {
            const c = flakyCheckout(name);
            writeFileSync(join(c.root, "plan.json"), JSON.stringify(plan));
            const env = {
                PATH: `${join(c.root, "bin")}:${process.env.PATH}`,
                GRAPHTY_RESULTS: "0",
                GITHUB_EVENT_NAME: event,
                RESULTS_PLAN: join(c.root, "plan.json"),
            };
            return runGroup("graphty-1", c.first, { root: c.root, env });
        };
        const outage = { unavailable: "no answer", base: "b1", affected: [FILE], unknownFamilies: [] };
        assert.equal(await verdict("nf-touched", outage), 1, "touched: [NEW-FLAKY] fails the shard");
        assert.equal(await verdict("nf-untouched", { ...outage, affected: ["graphty/src/z.ts"] }), 0);
        assert.equal(await verdict("nf-no-diff", { unavailable: "the test selector failed" }), 0, "no answer at all");
        assert.equal(await verdict("nf-push", outage, "push"), 0, "only a pull request");
    });

    it("#8363: reads its own family's quarantine when the run's plan read failed, on the first attempt", async () => {
        const c = flakyCheckout("nf-own-read");
        const outage = { unavailable: "HTTP 500", base: "b1", affected: [FILE], unknownFamilies: [], changed: [FILE] };
        writeFileSync(join(c.root, "plan.json"), JSON.stringify(outage));
        const { url, seen } = await serve(() => ({
            quarantine: [{ family: "graphty", file: FILE, name: "flips", issue: 9 }],
            failingOnBase: [],
        }));
        const env = {
            PATH: `${join(c.root, "bin")}:${process.env.PATH}`,
            GITHUB_EVENT_NAME: "pull_request",
            RESULTS_PLAN: join(c.root, "plan.json"),
            RESULTS_URL: url,
            GRAPHTY_RESULTS_TOKEN: "t",
        };
        assert.equal(await runGroup("graphty-1", c.first, { root: c.root, env }), 0, "quarantined: not [NEW-FLAKY]");
        const q = new URL(seen.find((r) => r.url.startsWith("/v1/plan")).url, url).searchParams;
        assert.equal(q.get("base"), "b1");
        assert.match(q.get("variants"), /^graphty\|flags=off\|whole,graphty\|flags=off\|selected/);
        // the store does not answer this read either: the [NEW-FLAKY] rule stands
        const down = flakyCheckout("nf-own-read-down");
        writeFileSync(join(down.root, "plan.json"), JSON.stringify(outage));
        const offline = { ...env, RESULTS_PLAN: join(down.root, "plan.json"), RESULTS_URL: "http://127.0.0.1:9" };
        const storeMs = { record: 200, retry: [0, 0] };
        assert.equal(await runGroup("graphty-1", down.first, { root: down.root, env: offline, storeMs }), 1);
    });
});

describe("the pull request rules", () => {
    const FAMILY = "graphty-element-browser";
    const o = {
        shard: "graphty-element-browser-3",
        family: FAMILY,
        variant: `${FAMILY}|flags=off|selected`,
        base: "b1",
    };
    const fail = (name, file = "a.test.ts", text = `AssertionError: ${name}`) => ({ file, name, text });
    const report = (...failures) => ({ files: new Map(), failures });
    // decide() of a run and its retry, then the judge
    const judge = (plan, first, second) => {
        const d = decide({ family: FAMILY, first, firstOutcome: "failed", second, list: storeList(plan) });
        return prJudge(plan, o)(d, { firstOutcome: "failed" });
    };
    const tags = (d) => d.lines.map((l) => `${l.warn ? "warn" : "fail"} ${l.text.split(" ")[0]}`);

    it("passes an unrelated flaky test loudly and names its base check; fails one the pull request touched", () => {
        const plan = { quarantine: [], failingOnBase: [], affected: ["touched.test.ts"] };
        const d = judge(plan, report(fail("flips"), fail("mine", "touched.test.ts")), report());
        assert.deepEqual(tags(d), ["warn [FLAKY-UNRELATED]", "fail [NEW-FLAKY]"]);
        assert.equal(d.pass, false);
        assert.match(
            d.lines[0].text,
            /gh workflow run base-check\.yml --ref master -f base=b1 -f file='a\.test\.ts' -f variant='graphty-element-browser\|flags=off\|selected' -f repeat=5/,
        );
        assert.equal(judge(plan, report(fail("flips")), report()).pass, true);
        // a family with no file-level answer counts every one of its files as touched
        const unknown = { ...plan, unknownFamilies: [FAMILY] };
        assert.deepEqual(tags(judge(unknown, report(fail("flips")), report())), ["fail [NEW-FLAKY]"]);
        // a plan with no `affected` (the everything plan) counts every test as touched
        const everything = { quarantine: [], failingOnBase: [] };
        assert.deepEqual(tags(judge(everything, report(fail("flips")), report())), ["fail [NEW-FLAKY]"]);
    });

    // #5128: a failure with no retry failed once; it must not read "failed every time"
    it("says a failing test was not retried when no retry ran", () => {
        const plan = { quarantine: [], failingOnBase: [], affected: ["a.test.ts"] };
        const d = decide({
            family: FAMILY,
            first: report(fail("once")),
            firstOutcome: "failed",
            list: storeList(plan),
        });
        const why = "not retried: its command cannot be narrowed to the failed files";
        const once = prJudge(plan, o)(d, { firstOutcome: "failed", unretried: why });
        assert.equal(once.lines[0].text, `[FAIL] ${o.shard}: a.test.ts > once failed (${why})`);
        const again = judge(plan, report(fail("once")), report(fail("once")));
        assert.equal(again.lines[0].text, `[FAIL] ${o.shard}: a.test.ts > once failed every time`);
    });

    it("writes the base checks it names for ci.yml's base-checks job, which dispatches only valid ones", async () => {
        const dir = mkdtempSync(join(tmpdir(), "base-checks-"));
        const out = join(dir, "checks");
        const plan = { quarantine: [], failingOnBase: [], affected: [] };
        const d = decide({
            family: FAMILY,
            first: report(fail("flips"), fail("broken", "b.test.ts")),
            firstOutcome: "failed",
            second: report(fail("broken", "b.test.ts")),
            list: storeList(plan),
        });
        prJudge(plan, { ...o, base: "abc1234", out })(d, { firstOutcome: "failed" });
        const variant = o.variant;
        // a line from the pull request's code that would inject an argument, and a duplicate, are dropped
        writeFileSync(
            join(dir, "checks", "evil.jsonl"),
            `${JSON.stringify({ base: "abc1234", file: "a.test.ts' -f x='1", variant, repeat: 5 })}\nnot json\n` +
                `${JSON.stringify({ base: "abc1234", file: "a.test.ts", variant, repeat: 1 })}\n`,
        );
        const checks = readChecks(join(dir, "checks"));
        assert.deepEqual(checks, [
            { base: "abc1234", file: "a.test.ts", variant, repeat: 5, names: ["flips"], touched: false },
            { base: "abc1234", file: "b.test.ts", variant, repeat: 1, touched: false },
        ]);
        const calls = [];
        assert.equal(await dispatchChecks(checks, (args) => calls.push(args.join(" "))), 2);
        assert.equal(
            calls[0],
            `workflow run base-check.yml --ref master -f base=abc1234 -f file=a.test.ts -f variant=${variant} -f repeat=5 -f tests=["flips"]`,
        );
        assert.deepEqual(readChecks(join(dir, "none")), []);
        rmSync(dir, { recursive: true, force: true });
    });

    it("#8363: asks a base check for a touched failure only its imports changed, at most 2 a run, and annotates its file", () => {
        const dir = mkdtempSync(join(tmpdir(), "base-checks-"));
        const out = join(dir, "checks");
        const plan = {
            quarantine: [],
            failingOnBase: [],
            affected: ["a.test.ts", "b.test.ts", "c.test.ts", "mine.test.ts"],
            changed: ["mine.test.ts"],
        };
        const failures = [fail("x"), fail("y", "b.test.ts"), fail("z", "c.test.ts"), fail("own", "mine.test.ts")];
        const d = decide({
            family: FAMILY,
            first: report(...failures, fail("flips", "d.test.ts")),
            firstOutcome: "failed",
            second: report(...failures),
            list: [],
        });
        const logged = [];
        mock.method(console, "log", (line) => logged.push(line));
        let r;
        try {
            r = prJudge(
                { ...plan, affected: [...plan.affected, "d.test.ts"] },
                { ...o, base: "abc1234", out, env: { GITHUB_ACTIONS: "true" } },
            )(d, { firstOutcome: "failed" });
        } finally {
            mock.restoreAll();
        }
        assert.equal(r.pass, false);
        const text = (file) => r.lines.find((l) => l.text.includes(`${file} >`)).text;
        assert.match(
            text("a.test.ts"),
            /^\[FAIL\] .* failed every time\. Base check: gh workflow run base-check\.yml .* -f repeat=1$/,
        );
        assert.match(text("d.test.ts"), /^\[NEW-FLAKY\] .*\. Base check: .* -f repeat=5$/);
        assert.doesNotMatch(text("mine.test.ts"), /Base check/, "a changed test file is never excused");
        assert.ok(
            logged.includes(`::error file=mine.test.ts,title=[FAIL]::${text("mine.test.ts")}`),
            logged.join("\n"),
        );
        // four touched tests asked (the flaky one and three failures); two are dispatched
        const checks = readChecks(out);
        assert.deepEqual(
            checks.map((c) => [c.file, c.repeat, c.touched]),
            [
                ["d.test.ts", 5, true],
                ["a.test.ts", 1, true],
            ],
        );
        // a flake whose imports alone the pull request changed names its test, so a 5-repeat pass on master files
        // its issue (#8795: such flakes went unfiled), besides the failed tests and job its re-run needs (#8363)
        assert.deepEqual(checks[0].names, ["flips"]);
        assert.deepEqual(checks[0].failed, ["flips"]);
        rmSync(out, { recursive: true, force: true });
        prJudge(
            { ...plan, affected: [...plan.affected, "d.test.ts"] },
            { ...o, base: "abc1234", out, env: { RESULTS_JOB_ID: "4242" } },
        )(d, { firstOutcome: "failed" });
        assert.deepEqual(
            readChecks(out).map((c) => [c.file, c.job, c.failed]),
            [
                ["d.test.ts", "4242", ["flips"]],
                ["a.test.ts", "4242", ["x"]],
            ],
        );
        rmSync(dir, { recursive: true, force: true });
    });

    it("#8795: a flake only its imports changed files its issue from a 5-repeat pass, before the touched cap drops it", async () => {
        // 2026-11-16..18: five tests flaky on pull requests that changed only their imports (a lint pass, a
        // Playwright bump) were [NEW-FLAKY]; their base checks named no test, so a pass on master filed nothing
        const dir = mkdtempSync(join(tmpdir(), "base-checks-"));
        const variant = o.variant;
        const line = (file, repeat, name) =>
            JSON.stringify({ base: "abc1234", file, variant, repeat, name, touched: true, job: "7" });
        writeFileSync(
            join(dir, "s.jsonl"),
            [
                line("a.test.ts", 1, "x"),
                line("b.test.ts", 1, "y"),
                line("heap.test.ts", 5, "leaves nothing alive"),
            ].join("\n"),
        );
        const checks = readChecks(dir);
        assert.deepEqual(
            checks.map((c) => [c.file, c.names]),
            [
                ["heap.test.ts", ["leaves nothing alive"]],
                ["a.test.ts", undefined],
            ],
        );
        const calls = [];
        await dispatchChecks(checks, (args) => calls.push(args.join(" ")), { pr: "8", run: "9" });
        assert.match(calls[0], /-f file=heap\.test\.ts .*-f repeat=5 .*-f tests=\["leaves nothing alive"\]/);
        rmSync(dir, { recursive: true, force: true });
    });

    it("says [KNOWN] when master failed it the same way on the base, and passes it as [UNRELATED] otherwise", () => {
        const { key } = failureHashes("AssertionError: known", "a.test.ts");
        const row = {
            variant: `${FAMILY}|flags=off|whole`,
            sha: "b1",
            file: "a.test.ts",
            name: "known",
            key,
            issue: 31,
        };
        const plan = { quarantine: [], failingOnBase: [row, { ...row, name: "other key", key: "nope" }], affected: [] };
        const both = report(fail("known"), fail("other key"));
        const d = judge(plan, both, both);
        assert.deepEqual(tags(d), ["warn [KNOWN]", "warn [UNRELATED]"]);
        assert.equal(d.pass, true);
        assert.match(d.lines[0].text, /fails the same way on master b1, issue #31/);
        assert.match(d.lines[1].text, /-f repeat=1/);
        assert.equal(judge(plan, report(fail("known")), report(fail("known"))).pass, true);
        // master evidence with other flags or from another family is not [KNOWN]; untouched, it is [UNRELATED]
        const flagsOn = { ...plan, failingOnBase: [{ ...row, variant: `${FAMILY}|flags=on|whole` }] };
        assert.deepEqual(tags(judge(flagsOn, report(fail("known")), report(fail("known")))), ["warn [UNRELATED]"]);
        const elsewhere = { ...plan, failingOnBase: [{ ...row, variant: "layout|flags=off|whole" }] };
        assert.deepEqual(tags(judge(elsewhere, report(fail("known")), report(fail("known")))), ["warn [UNRELATED]"]);
    });

    it("#8051: says [KNOWN] for a touched test master fails the same way; a touched test's own failure still fails", () => {
        const { key } = failureHashes("AssertionError: known", "a.test.ts");
        const row = { variant: `${FAMILY}|flags=off|whole`, sha: "m1", file: "a.test.ts", name: "known", key };
        const plan = { quarantine: [], failingOnBase: [row], affected: ["a.test.ts"], changed: ["a.ts"] };
        const known = report(fail("known"));
        assert.deepEqual(tags(judge(plan, known, known)), ["warn [KNOWN]"]);
        assert.equal(judge(plan, known, known).pass, true);
        // the pull request changed the test file itself (a re-run's plan has the row back), or the plan cannot
        // tell (no `changed`: a screenshot plan): it fails
        assert.deepEqual(tags(judge({ ...plan, changed: ["a.test.ts"] }, known, known)), ["fail [FAIL]"]);
        assert.deepEqual(tags(judge({ ...plan, changed: undefined }, known, known)), ["fail [FAIL]"]);
        // a GPU family is never excused
        const gpu = { ...plan, failingOnBase: [{ ...row, variant: "webgpu-graph-algorithms-node|flags=off|whole" }] };
        const gpuJudge = prJudge(gpu, {
            ...o,
            family: "webgpu-graph-algorithms-node",
            shard: "webgpu-graph-algorithms-node",
            variant: "webgpu-graph-algorithms-node|flags=off|whole",
        });
        const d = decide({
            family: "webgpu-graph-algorithms-node",
            first: known,
            firstOutcome: "failed",
            second: known,
            list: [],
        });
        assert.deepEqual(tags(gpuJudge(d, { firstOutcome: "failed" })), ["fail [FAIL]"]);
        // the same test failing another way (another key) is this pull request's: it fails
        const other = { ...plan, failingOnBase: [{ ...row, key: "nope" }] };
        assert.deepEqual(tags(judge(other, known, known)), ["fail [FAIL]"]);
    });

    it("#3925: passes an untouched failure as [UNRELATED] with a summary line; never a touched, GPU or crashed one", () => {
        const dir = mkdtempSync(join(tmpdir(), "unrelated-"));
        const env = { GITHUB_STEP_SUMMARY: join(dir, "summary.md") };
        const plan = { quarantine: [], failingOnBase: [], affected: ["touched.test.ts"] };
        const run = (p, opts, first) => {
            const d = decide({ family: opts.family, first, firstOutcome: "failed", second: first, list: [] });
            return prJudge(p, { ...opts, env })(d, { firstOutcome: "failed" });
        };
        const both = report(fail("theirs"), fail("mine", "touched.test.ts"));
        const d = run(plan, o, both);
        assert.deepEqual(tags(d), ["warn [UNRELATED]", "fail [FAIL]"]);
        assert.equal(d.pass, false);
        assert.deepEqual(
            d.failing.map((f) => f.name),
            ["mine"],
        );
        assert.equal(run(plan, o, report(fail("theirs"))).pass, true);
        assert.match(readFileSync(env.GITHUB_STEP_SUMMARY, "utf8"), /^- \[UNRELATED\] .*a\.test\.ts > theirs/m);
        // a GPU family is never excused, touched or not
        const gpu = { ...o, family: "webgpu-graph-algorithms-node", shard: "webgpu-graph-algorithms-node" };
        assert.deepEqual(tags(run(plan, gpu, report(fail("theirs")))), ["fail [FAIL]"]);
        // a crash, an unhandled error or coverage is not a test failure: the judge leaves it failing
        const crashed = { pass: false, flaky: [], excused: [], failing: [fail("theirs")] };
        assert.equal(prJudge(plan, { ...o, env })(crashed, { firstOutcome: "error" }).pass, false);
        rmSync(dir, { recursive: true, force: true });
    });

    it("#8317: a passing 5-repeat check files each flaky test's issue, or comments on an open one naming it", () => {
        const dir = mkdtempSync(join(tmpdir(), "base-checks-"));
        const line = (o) =>
            `${JSON.stringify({ base: "abc1234", file: "x/a.test.ts", variant: o.variant ?? "f|flags=off|selected", ...o })}\n`;
        // two flaky tests of one file share one check; a name with a newline is dropped; a 1-repeat line names none
        writeFileSync(
            join(dir, "s.jsonl"),
            line({ repeat: 5, name: "d > one" }) +
                line({ repeat: 5, name: "d > two" }) +
                line({ repeat: 5, name: "bad\nname" }) +
                line({ repeat: 1, name: "d > three" }),
        );
        assert.deepEqual(readChecks(dir), [
            {
                base: "abc1234",
                file: "x/a.test.ts",
                variant: "f|flags=off|selected",
                repeat: 5,
                names: ["d > one", "d > two"],
                touched: false,
            },
        ]);
        rmSync(dir, { recursive: true, force: true });
        assert.deepEqual(flakyNames(JSON.stringify(["d > one", 3, "a\u0007b"])), ["d > one"]);
        assert.deepEqual(flakyNames("not json"), []);

        // a title that does not name the test still counts, when the body does and the issue says flaky
        const loose = { number: 7, title: "a.test.ts is flaky", body: "the `d > one` test times out" };
        assert.equal(namesFlakyTest(loose, { file: "x/a.test.ts", name: "d > one" }), true);
        assert.equal(namesFlakyTest(loose, { file: "x/a.test.ts", name: "d > two" }), false);
        assert.equal(
            namesFlakyTest({ ...loose, title: "a.test.ts fails" }, { file: "x/a.test.ts", name: "d > one" }),
            false,
        );

        const calls = [];
        const gh = (args) => {
            calls.push(args);
            if (args[1] === "list") return JSON.stringify([loose]);
            if (args[1] === "create") return "https://github.com/o/r/issues/9\n";
            return "";
        };
        const out = fileFlakyUnrelated(
            {
                file: "x/a.test.ts",
                variant: "f|flags=off|selected",
                base: "abc1234",
                names: ["d > one", "d > two"],
                pr: "42",
            },
            gh,
        );
        assert.deepEqual(out, [
            { name: "d > one", number: 7 },
            { name: "d > two", number: 9 },
        ]);
        assert.equal(calls.filter((a) => a[1] === "list").length, 1, "one search for the file");
        const comment = calls.find((a) => a[1] === "comment");
        assert.equal(comment[2], "7");
        assert.ok(calls.some((a) => a[1] === "edit" && a[2] === "7" && a.includes("priority:critical")));
        const create = calls.find((a) => a[1] === "create");
        assert.equal(create[create.indexOf("--title") + 1], "Flaky test: x/a.test.ts > d > two");
        for (const l of ["bug", "priority:critical", "effort:medium"]) assert.ok(create.includes(l));
        assert.match(create[create.indexOf("--body") + 1], /pull request #42.*\n.*abc1234/s);
    });

    it("a closed flaky issue: left closed when the base lacks its fix, reopened otherwise", () => {
        const closed = {
            number: 8102,
            title: "Flaky test: x/a.test.ts > d > one",
            body: "",
            state: "CLOSED",
            stateReason: "COMPLETED",
        };
        // fix: the commit that closed the issue ("" when closed by hand); status: compare fix...base; null throws
        const run = ({ issues = [closed], fix = "f1x", status = "ahead" } = {}) => {
            const calls = [];
            const gh = (args) => {
                calls.push(args);
                if (args[1] === "list") return JSON.stringify(issues);
                if (args[0] === "api" && args[1].includes("/events")) return `${fix}\n`;
                if (args[0] === "api" && status === null) throw new Error("HTTP 404");
                if (args[0] === "api") return `${status}\n`;
                if (args[1] === "create") return "https://github.com/o/r/issues/9\n";
                return "";
            };
            const out = fileFlakyUnrelated(
                { file: "x/a.test.ts", variant: "f|flags=off|selected", base: "abc1234", names: ["d > one"] },
                gh,
            );
            const did = (verb, n) => calls.some((a) => a[1] === verb && (n === undefined || a[2] === String(n)));
            return { out, calls, did };
        };

        for (const status of ["behind", "diverged"]) {
            const older = run({ status });
            assert.deepEqual(older.out, [{ name: "d > one", number: 8102 }]);
            assert.ok(!older.did("create") && !older.did("reopen"), status);
            assert.ok(older.calls.some((a) => a[1] === "repos/{owner}/{repo}/compare/f1x...abc1234"));
        }

        const newer = run();
        assert.deepEqual(newer.out, [{ name: "d > one", number: 8102 }]);
        assert.ok(newer.did("reopen", 8102));
        const comment = newer.calls.find((a) => a[1] === "comment");
        assert.match(comment[comment.indexOf("--body") + 1], /^Flaky again after this issue closed/);
        assert.ok(!newer.did("create"));

        // closed by hand, or GitHub cannot compare: keep filing, by reopening
        assert.ok(run({ fix: "" }).did("reopen", 8102));
        assert.ok(run({ status: null }).did("reopen", 8102));

        // closed as not planned or a duplicate: never reopened, a new issue instead
        for (const stateReason of ["NOT_PLANNED", "DUPLICATE"]) {
            const settled = run({ issues: [{ ...closed, stateReason }] });
            assert.deepEqual(settled.out, [{ name: "d > one", number: 9 }], stateReason);
            assert.ok(!settled.did("reopen"), stateReason);
        }

        // an open and a closed issue for the same test: the open one wins, whichever comes first
        const open = { ...closed, number: 8200, state: "OPEN", stateReason: null };
        const both = run({ issues: [closed, open] });
        assert.deepEqual(both.out, [{ name: "d > one", number: 8200 }]);
        assert.ok(both.did("comment", 8200) && !both.did("reopen"));

        const none = run({ issues: [] });
        assert.deepEqual(none.out, [{ name: "d > one", number: 9 }]);
        const create = none.calls.find((a) => a[1] === "create");
        assert.ok(create.includes("priority:critical"));
        const list = none.calls.find((a) => a[1] === "list");
        assert.equal(list[list.indexOf("--state") + 1], "all");
        assert.ok(list[list.indexOf("--json") + 1].split(",").includes("stateReason"));
    });

    it("#3925: dispatches a base check once per base, file and variant the store has not seen", async () => {
        const check = { base: "abc1234", file: "a.test.ts", variant: o.variant, repeat: 1 };
        const seen = new Set();
        const claim = async (c) => {
            const k = `${c.base} ${c.file} ${c.variant}`;
            if (seen.has(k)) return false;
            seen.add(k);
            return true;
        };
        const calls = [];
        const gh = (args) => calls.push(args.join(" "));
        assert.equal(await dispatchChecks([check], gh, { claim, pr: 42 }), 1);
        assert.equal(await dispatchChecks([check], gh, { claim, pr: 43 }), 0);
        assert.match(calls[0], / -f repeat=1 -f pr=42$/);
        // only a touched check carries the run, its job and its failed tests: an untouched one's failure already
        // passed the pull request, so a master failure re-runs nothing (#8363)
        await dispatchChecks([{ ...check, base: "aaa1111", job: "88" }], gh, { pr: 42, run: "777" });
        assert.match(calls.at(-1), / -f pr=42$/);
        const touched = { ...check, base: "aaa3333", touched: true, job: "88", failed: ["d > x"] };
        await dispatchChecks([touched], gh, { pr: 42, run: "777" });
        assert.match(calls.at(-1), / -f pr=42 -f run=777 -f job=88 -f failed=\["d > x"\]$/);
        await dispatchChecks([{ ...touched, base: "aaa2222" }], gh, { run: "7 x" });
        assert.doesNotMatch(calls.at(-1), /run=/);
        // a store that cannot answer does not stop the check
        assert.equal(await dispatchChecks([{ ...check, base: "def5678" }], gh, { claim: async () => undefined }), 1);
    });

    it("#7265: gives the claim back when gh cannot dispatch the check", async () => {
        const check = { base: "abc1234", file: "a.test.ts", variant: o.variant, repeat: 1 };
        const released = [];
        const refuse = () => {
            throw new Error("HTTP 422: workflow not found");
        };
        const opts = { claim: async () => true, release: async (c) => released.push(c) };
        assert.equal(await dispatchChecks([check], refuse, opts), 0);
        assert.deepEqual(released, [check]);
        assert.equal(await dispatchChecks([check], () => "", opts), 1);
        assert.equal(released.length, 1, "a dispatched check keeps its claim");
    });

    it("lets the store's quarantine through", () => {
        const plan = { quarantine: [{ family: FAMILY, file: "a.test.ts", name: "q", issue: 9 }], failingOnBase: [] };
        const d = judge(plan, report(fail("q")), report(fail("q")));
        assert.deepEqual(
            [d.pass, d.lines[0].text],
            [true, "[QUARANTINED] graphty-element-browser-3: a.test.ts > q failed again; issue #9"],
        );
    });

    it("reads the quarantine and master evidence again on a re-run attempt, and keeps the plan when the store fails", async () => {
        const plan = { base: "b1", affected: ["x.test.ts"], quarantine: [], failingOnBase: [] };
        const s = await serve(() => ({
            quarantine: [{ family: FAMILY, file: "a.test.ts", name: "q" }],
            failingOnBase: [{ name: "k" }],
        }));
        const cfg = config({ RESULTS_URL: s.url, GRAPHTY_RESULTS_TOKEN: "t" });
        const fresh = await refreshPlan(plan, { cfg, sha: "h1", family: FAMILY, variant: o.variant });
        assert.deepEqual(fresh.affected, ["x.test.ts"]);
        assert.equal(fresh.quarantine[0].name, "q");
        assert.equal(fresh.failingOnBase[0].name, "k");
        const q = new URL(s.seen.find((r) => r.url.startsWith("/v1/plan")).url, s.url).searchParams;
        assert.equal(q.get("base"), "b1");
        assert.equal(q.get("variants"), `${FAMILY}|flags=off|whole,${FAMILY}|flags=off|selected`);
        const down = config({ RESULTS_URL: "http://127.0.0.1:9", GRAPHTY_RESULTS_TOKEN: "t" });
        assert.equal(await refreshPlan(plan, { cfg: down, sha: "h1", family: FAMILY, variant: o.variant }), plan);
    });

    it("asks an On twin's re-run for master's flags=on evidence, not flags=off (#7847)", async () => {
        const plan = { base: "b1", affected: [], quarantine: [], failingOnBase: [] };
        const s = await serve(() => ({ quarantine: [], failingOnBase: [{ name: "k" }] }));
        const cfg = config({ RESULTS_URL: s.url, GRAPHTY_RESULTS_TOKEN: "t" });
        const on = "graphty-features-on";
        const fresh = await refreshPlan(plan, { cfg, sha: "h1", family: on, variant: `${on}|flags=on|selected` });
        assert.equal(fresh.failingOnBase[0].name, "k");
        const q = new URL(s.seen.find((r) => r.url.startsWith("/v1/plan")).url, s.url).searchParams;
        assert.equal(q.get("variants"), `${on}|flags=on|whole,${on}|flags=on|selected`);
    });

    it("leaves a run that did not end in test failures alone", () => {
        const d = { pass: false, flaky: [], excused: [], failing: [fail("x")] };
        assert.equal(prJudge(null, o)(d, { firstOutcome: "error" }), d);
    });

    it("keeps repeated runs of one job apart", () => {
        assert.equal(baseId("s", { GITHUB_RUN_ID: "5", GITHUB_JOB: "check", RESULTS_REPEAT: "3" }), "5.1.check.s.r3");
        assert.equal(
            baseId("s", { GITHUB_RUN_ID: "5", GITHUB_JOB: "story-tests", RESULTS_PART: "2" }),
            "5.1.story-tests.s.p2",
        );
    });
});

describe("fileIssues", () => {
    const flaky = {
        family: "fam",
        file: "a.test.ts",
        name: "flips",
        signature: "sig1",
        proof: "r1 failed it, r2 passed it",
        had: null,
    };
    const rec = (outcome, failures) => ({ id: "5.1.j.s.1", sha: "b1", outcome, failures });
    const ghFake = (list = "") => {
        const calls = [];
        const gh = (args) => {
            calls.push(args);
            if (args[1] === "list") return list;
            return args[1] === "create" ? "https://github.com/o/r/issues/88\n" : "";
        };
        return { gh, calls };
    };

    it("files one priority:critical issue for a test the store quarantined and posts its number back", async () => {
        const s = await serve();
        const cfg = config({ RESULTS_URL: s.url, GRAPHTY_RESULTS_TOKEN: "t" });
        const { gh, calls } = ghFake();
        const recs = [
            rec("failed", [{ file: "a.test.ts", name: "flips", message: "AssertionError: x" }]),
            rec("passed", []),
        ];
        const answers = [
            { ok: true, data: { kind: "full", flaky: [] } },
            { ok: true, data: { kind: "full", flaky: [flaky] } },
        ];
        const out = await fileIssues(cfg, recs, answers, [], gh, Date.UTC(2026, 9, 25));
        assert.deepEqual(
            out.map((i) => [i.number, i.kind]),
            [[88, "flaky"]],
        );
        const creates = calls.filter((c) => c[1] === "create");
        assert.equal(creates.length, 1);
        assert.ok(creates[0].includes("priority:critical"));
        const body = creates[0].at(-1);
        assert.match(body, /<!-- results kind=flaky signature=sig1 -->/);
        assert.match(body, /AssertionError: x/);
        assert.match(body, /on 2026-11-08/);
        const back = s.seen.find((r) => r.url === "/v1/issues");
        assert.deepEqual(back.body, {
            signature: "sig1",
            number: 88,
            kind: "flaky",
            family: "fam",
            file: "a.test.ts",
            name: "flips",
        });
    });

    it("ends the store's entries whose issue closed, never one it just reopened", async () => {
        const s = await serve();
        const cfg = config({ RESULTS_URL: s.url, GRAPHTY_RESULTS_TOKEN: "t" });
        const calls = [];
        const gh = (args) => {
            calls.push(args);
            if (args[0] === "api")
                return JSON.stringify({ data: { repository: { i41: { state: "CLOSED" }, i42: { state: "OPEN" } } } });
            return "";
        };
        const answers = [{ ok: true, data: { kind: "full", flaky: [], tracked: [41, 42] } }];
        await fileIssues(cfg, [rec("passed", [])], answers, [], gh);
        assert.equal(calls.filter((c) => c[0] === "api").length, 1);
        assert.deepEqual(
            s.seen.filter((r) => r.url === "/v1/issues").map((r) => r.body),
            [{ number: 41, state: "closed" }],
        );
    });

    it("files one issue for a test both tries' answers name", async () => {
        const { gh, calls } = ghFake();
        const answers = [
            { ok: true, data: { kind: "full", flaky: [flaky] } },
            { ok: true, data: { kind: "full", flaky: [flaky] } },
        ];
        const out = await fileIssues(null, [rec("failed", []), rec("failed", [])], answers, [], gh);
        assert.equal(out.length, 1);
        assert.equal(calls.filter((c) => c[1] === "create").length, 1);
    });

    it("comments on the signature's earlier issue, found by the store or by its marker", async () => {
        const { gh, calls } = ghFake("41\tOPEN\tFlaky test quarantined: a.test.ts > flips\n");
        const answers = [
            { ok: true, data: { flaky: [flaky, { ...flaky, name: "other", signature: "sig2", had: 12 }] } },
        ];
        const out = await fileIssues(null, [rec("passed", [])], answers, [], gh);
        assert.deepEqual(
            out.map((i) => i.number),
            [41, 12],
        );
        assert.equal(calls.filter((c) => c[1] === "create").length, 0);
        assert.deepEqual(
            calls.filter((c) => c[1] === "comment").map((c) => c[2]),
            ["41", "12"],
        );
        // a closed earlier issue is reopened, so the new quarantine is tracked on an open one
        assert.deepEqual(
            calls.filter((c) => c[1] === "reopen").map((c) => c[2]),
            ["41", "12"],
        );
        // #3311: a repeat quarantine raises the earlier issue to priority:critical, dropping any lower priority
        const edits = calls.filter((c) => c[1] === "edit");
        assert.deepEqual(
            edits.map((c) => c[2]),
            ["41", "12"],
        );
        for (const e of edits) {
            assert.equal(e[e.indexOf("--add-label") + 1], "priority:critical");
            const removed = e.flatMap((a, i) => (e[i - 1] === "--remove-label" ? [a] : []));
            assert.deepEqual(removed, ["priority:high", "priority:medium", "priority:low"]);
        }
    });

    it("keeps the comment when raising the earlier issue's priority fails", async () => {
        const { gh: base, calls } = ghFake();
        const gh = (args) => {
            if (args[1] === "edit") throw new Error("HTTP 422");
            return base(args);
        };
        const out = await fileIssues(
            null,
            [rec("passed", [])],
            [{ ok: true, data: { flaky: [{ ...flaky, had: 12 }] } }],
            [],
            gh,
        );
        assert.deepEqual(
            out.map((i) => i.number),
            [12],
        );
        assert.equal(calls.filter((c) => c[1] === "comment").length, 1);
    });

    it("looks for an earlier issue by its own kind's marker", async () => {
        const { gh, calls } = ghFake();
        await fileIssues(null, [rec("passed", [])], [{ ok: true, data: { kind: "full", flaky: [flaky] } }], [], gh);
        const list = calls.find((c) => c[1] === "list");
        assert.match(list.at(-1), /results kind=flaky signature=sig1/);
    });

    it("never reopens an earlier issue from a base run, whose commit may predate the fix", async () => {
        const { gh: base, calls } = ghFake();
        const gh = (args) =>
            args[0] === "api" ? JSON.stringify({ data: { repository: { i12: { state: "OPEN" } } } }) : base(args);
        const answers = [{ ok: true, data: { kind: "base", flaky: [{ ...flaky, had: 12 }] } }];
        await fileIssues(null, [rec("passed", [])], answers, [], gh);
        assert.equal(calls.filter((c) => c[1] === "reopen").length, 0);
        assert.deepEqual(
            calls.filter((c) => c[1] === "comment").map((c) => c[2]),
            ["12"],
        );
    });

    it("files a new issue from a base run rather than track its quarantine on a closed earlier one", async () => {
        const s = await serve();
        const cfg = config({ RESULTS_URL: s.url, GRAPHTY_RESULTS_TOKEN: "t" });
        const { gh: base, calls } = ghFake();
        const gh = (args) =>
            args[0] === "api" ? JSON.stringify({ data: { repository: { i12: { state: "CLOSED" } } } }) : base(args);
        const answers = [{ ok: true, data: { kind: "base", flaky: [{ ...flaky, had: 12 }] } }];
        const out = await fileIssues(cfg, [rec("passed", [])], answers, [], gh);
        assert.deepEqual(
            out.map((i) => i.number),
            [88],
        );
        assert.equal(calls.filter((c) => c[1] === "reopen" || c[1] === "comment").length, 0);
        assert.equal(calls.find((c) => c[1] === "list")[3], "open");
        assert.deepEqual(
            s.seen.filter((r) => r.url === "/v1/issues").map((r) => r.body.number),
            [88],
        );
    });

    it("does not reuse an earlier issue from a base run when GitHub cannot say whether it is open", async () => {
        const { gh: base, calls } = ghFake();
        const gh = (args) => {
            if (args[0] === "api") throw new Error("HTTP 502");
            return base(args);
        };
        const answers = [{ ok: true, data: { kind: "base", flaky: [{ ...flaky, had: 12 }] } }];
        const out = await fileIssues(null, [rec("passed", [])], answers, [], gh);
        assert.deepEqual(
            out.map((i) => i.number),
            [88],
        );
        assert.equal(calls.filter((c) => c[1] === "reopen" || c[1] === "comment").length, 0);
        assert.equal(calls.find((c) => c[1] === "list")[3], "open");
    });

    it("files Failing on master only for the file a base check was asked about", async () => {
        const { gh, calls } = ghFake();
        const failures = [
            { file: "a.test.ts", name: "one", message: "Error: broken 1" },
            { file: "b.test.ts", name: "other", message: "Error: unrelated" },
        ];
        const failing = failures.map(({ file, name }) => ({ file, name }));
        const answers = [{ ok: true, data: { kind: "base", flaky: [] } }];
        const out = await fileIssues(null, [rec("failed", failures)], answers, failing, gh, 0, { file: "a.test.ts" });
        assert.equal(out.length, 1);
        const titles = calls.filter((c) => c[1] === "create").map((c) => c[c.indexOf("--title") + 1]);
        assert.equal(titles.length, 1);
        assert.match(titles[0], /broken 1/);
    });

    it("knows a base run whose last answer was lost, from its environment or any earlier answer", async () => {
        const failures = [{ file: "a.test.ts", name: "one", message: "Error: broken 1" }];
        const failing = [{ file: "a.test.ts", name: "one" }];
        const recs = [rec("failed", failures), rec("failed", failures)];
        for (const [answers, o] of [
            [[{ ok: true, data: { kind: "base", flaky: [{ ...flaky, had: 12 }] } }, { ok: false }], {}],
            [[{ ok: false }, { ok: false }], { base: true }],
        ]) {
            const { gh, calls } = ghFake();
            const all = [{ ok: true, data: { flaky: [{ ...flaky, had: 12 }] } }, ...answers];
            const out = await fileIssues(null, recs, o.base ? all : answers, failing, gh, 0, o);
            assert.equal(calls.filter((c) => c[1] === "reopen").length, 0);
            assert.ok(out.some((i) => i.kind === "failing-on-master"));
        }
    });

    it("files one Failing on master issue per signature a base run failed every time", async () => {
        const { gh, calls } = ghFake();
        const failures = [
            { file: "a.test.ts", name: "one", message: "Error: broken 1" },
            { file: "a.test.ts", name: "two", message: "Error: broken 2" },
            { file: "a.test.ts", name: "flaky", message: "Error: other" },
        ];
        const failing = [
            { file: "a.test.ts", name: "one" },
            { file: "a.test.ts", name: "two" },
        ];
        const answers = [{ ok: true, data: { kind: "base", flaky: [] } }];
        const out = await fileIssues(null, [rec("failed", failures)], answers, failing, gh);
        assert.deepEqual(
            out.map((i) => i.kind),
            ["failing-on-master"],
        );
        const create = calls.find((c) => c[1] === "create");
        assert.ok(create.includes("priority:high"));
        assert.match(create[create.indexOf("--title") + 1], /^Failing on master: Error: broken/);
        assert.equal(
            (await fileIssues(null, [rec("failed", failures)], [{ ok: true, data: { kind: "full" } }], failing, gh))
                .length,
            0,
        );
        // one repeat of several proves nothing alone
        assert.equal(
            (await fileIssues(null, [rec("failed", failures)], answers, failing, gh, 0, { onMaster: false })).length,
            0,
        );
    });
});

describe("cli", () => {
    const ledger = {
        v: 1,
        id: "1792586082000-impa5bd7c48-graphty-element-browser-2",
        kind: "import-land-check",
        branch: "fix/1-x",
        commit: "c".repeat(40),
        tree: "t".repeat(40),
        base: null,
        dirty: false,
        shard: "graphty-element-browser-2",
        family: "graphty-element-browser",
        selected: null,
        outcome: "failed",
        started_at: "2026-10-21T12:34:42.000Z",
        secs: 12.5,
        files: [["graphty-element/test/browser/a.test.ts", 19, 1, 0, 40, 0]],
        failures: [
            {
                file: "graphty-element/test/browser/a.test.ts",
                name: "n",
                line: "Error: x",
                status: "fail",
                message: "Error: x",
            },
        ],
    };

    it("turns a ledger record into a local record, its kind in the note", () => {
        const r = fromLedger(ledger);
        assert.equal(r.id, `local.ledger.${ledger.id}`);
        assert.equal(r.variant, "graphty-element-browser|flags=off|whole");
        assert.deepEqual(r.files, [["graphty-element/test/browser/a.test.ts", 19, 1, 0, 40]]);
        assert.equal(r.note, "ledger import-land-check on fix/1-x");
        assert.equal(r.startedAt, Date.parse("2026-10-21T12:34:42.000Z"));
        assert.equal(fromLedger({ ...ledger, outcome: "weird", selected: ["a"] }).outcome, "infra");
        assert.equal(fromLedger({ ...ledger, selected: ["a"] }).variant, "graphty-element-browser|flags=off|selected");
    });

    it("imports every record file, gzipped or not, and counts what the store had", async () => {
        const dir = join(TMP, "ledger");
        mkdirSync(join(dir, "2026-10-21"), { recursive: true });
        for (let i = 0; i < 20; i++) {
            const rec = JSON.stringify({ ...ledger, id: `r${i}` });
            const name = join(dir, "2026-10-21", `r${i}.json${i % 2 ? ".gz" : ""}`);
            writeFileSync(name, i % 2 ? gzipSync(rec) : rec);
        }
        writeFileSync(join(dir, "2026-10-21", "broken.json"), "{");
        const files = ledgerFiles(dir);
        assert.equal(files.length, 21);
        const posted = [];
        const post = async (cfg, rec) => {
            posted.push(rec.id);
            if (rec.id.endsWith("r3")) return { ok: false, why: "HTTP 500" };
            return { ok: true, data: { stored: !rec.id.endsWith("r4") } };
        };
        const r = await importLedger({}, files, post);
        assert.equal(posted.length, 20);
        assert.deepEqual([r.stored, r.had, r.failed.length], [18, 1, 2]);
    });

    it("runs the base check's file once per repeat, each its own record of the asked variant", async () => {
        const root = join(import.meta.dirname, "../..");
        const file = readdirSync(join(root, "layout/test")).find((n) => n.endsWith(".test.ts"));
        const runs = [];
        const run = async (shard, cmd, o) => {
            runs.push([shard, cmd, o.env.RESULTS_REPEAT, o.env.RESULTS_VARIANT, o.env.GRAPHTY_FLAGS]);
            return runs.length === 2 ? 1 : 0;
        };
        const variant = "layout|flags=off|selected";
        const code = await baseCheck({ root, variant, file: `layout/test/${file}`, repeat: 3, env: {}, run });
        assert.equal(code, 1);
        assert.deepEqual(
            runs.map((r) => r[2]),
            ["1", "2", "3"],
        );
        assert.ok(runs.every((r) => r[0] === "layout" && r[1].includes(file) && r[3] === variant && r[4] === "off"));
        assert.equal(await baseCheck({ root, variant: "nope|flags=off|whole", file: "x", env: {}, run }), 2);
    });

    it("builds the shard's package by the name nx lists it under", async () => {
        const root = join(import.meta.dirname, "../..");
        const built = [];
        const exec = (cmd, args) => built.push(args.at(-1));
        const run = async () => 0;
        for (const [variant, file] of [
            ["remote-logger|flags=off|whole", "remote-logger/test/x.test.ts"],
            ["layout|flags=off|whole", "layout/test/x.test.ts"],
        ])
            await baseCheck({ root, variant, file, env: {}, build: true, run, exec });
        assert.deepEqual(built, ["@graphty/remote-logger:build", "layout:build"]);
    });

    it("fetches the Git LFS files a plain family's shard reads before running it (#10000)", async () => {
        const root = join(import.meta.dirname, "../..");
        const execs = [];
        const exec = (cmd, args) => execs.push([cmd, ...args].join(" "));
        const run = async () => 0;
        const file = "graphty-element/test/browser/oracle-scorecard.test.ts";
        await baseCheck({
            root,
            variant: "graphty-element-forced-batched|flags=off|whole",
            file,
            env: {},
            build: true,
            run,
            exec,
        });
        assert.equal(execs[0], "git lfs pull --include graph-io/test/fidelity/oracles/*.png");
        execs.length = 0;
        await baseCheck({
            root,
            variant: "layout|flags=off|whole",
            file: "layout/test/x.test.ts",
            env: {},
            build: true,
            run,
            exec,
        });
        assert.deepEqual(execs, ["pnpm exec nx run layout:build"]);
    });

    it("runs a `-shots` variant's story with its screenshots, as the story-tests job runs its shard (#5428)", async () => {
        const root = join(import.meta.dirname, "../..");
        const cases = [
            [
                "graphty-element-storybook-shots",
                "graphty-element/stories/AiControl.stories.ts",
                "graphty-element-storybook-1",
                "graphty-element",
            ],
            ["layout-shots", "layout/stories/2d/ARF.stories.ts", "layout", "layout"],
            [
                "graph-io-browser-shots",
                "graph-io/fidelity-stories/stories/cx/Samples.stories.ts",
                "graph-io-browser",
                "graph-io-fidelity",
            ],
        ];
        for (const [family, file, shard, project] of cases) {
            const runs = [];
            const execs = [];
            const run = async (s, cmd, o) => {
                runs.push({ s, cmd, env: o.env });
                return 0;
            };
            const exec = (cmd, args) => execs.push([cmd, ...args].join(" "));
            const variant = `${family}|flags=off|shots`;
            assert.equal(
                await baseCheck({ root, variant, file, repeat: 2, env: {}, build: true, run, exec }),
                0,
                family,
            );
            assert.equal(runs.length, 2);
            for (const r of runs) {
                // the shard's own name, so run-group.mjs records under `<family>-shots` with the project's baselines
                assert.equal(r.s, shard);
                assert.equal(r.env.RESULTS_VARIANT, variant);
                assert.ok(r.env.VISUAL_REVIEW_STORY_OUT, "the screenshots are taken");
                assert.equal(groupFamily(r.s, r.env), family);
                assert.match(r.cmd, /vitest run (--project=storybook|--config=vitest\.storybook\.config\.ts) /);
                assert.ok(r.cmd.endsWith(`'${file.slice(file.indexOf("/") + 1)}'`), r.cmd);
                assert.doesNotMatch(r.cmd, /--shard|--coverage/);
            }
            assert.notEqual(runs[0].env.VISUAL_REVIEW_STORY_OUT, runs[1].env.VISUAL_REVIEW_STORY_OUT);
            assert.match(
                execs[0],
                new RegExp(`^git lfs pull --include visual-baselines/${project}/\\*\\*,visual-fonts/`),
            );
            assert.equal(execs[0].includes("fidelity/oracles"), project === "graph-io-fidelity");
            assert.match(execs[1], /^pnpm exec nx run \S+:build$/);
            // graph-io's fidelity stories import graphty-element's source, which needs the other packages built
            assert.equal(execs.includes("pnpm exec nx run graphty-element:build"), project !== "layout", project);
        }
        // a story file of another package is not the shard's
        const run = async () => 0;
        const other = {
            root,
            variant: "layout-shots|flags=off|shots",
            file: "graphty/src/stories/App.stories.tsx",
            env: {},
            run,
        };
        assert.equal(await baseCheck(other), 2);
    });

    it("still runs a plain family on a base whose matrix predates the story runs", async () => {
        const root = mkdtempSync(join(tmpdir(), "base-check-old-"));
        mkdirSync(join(root, "tools"));
        const shard = { shard: "layout", package: "layout", "test-command": "cd layout && pnpm exec vitest run" };
        writeFileSync(join(root, "tools/ci-test-matrix.mjs"), `export const SHARDS = [${JSON.stringify(shard)}];\n`);
        const cmds = [];
        const run = async (s, cmd) => cmds.push(cmd) && 0;
        const file = "layout/test/a.test.ts";
        assert.equal(await baseCheck({ root, variant: "layout|flags=off|selected", file, env: {}, run }), 0);
        assert.deepEqual(cmds, ["cd layout && pnpm exec vitest run 'test/a.test.ts'"]);
        assert.equal(await baseCheck({ root, variant: "layout-shots|flags=off|shots", file, env: {}, run }), 2);
        rmSync(root, { recursive: true, force: true });
    });

    it("lets only the last repeat file Failing on master, and only when every repeat failed", async () => {
        const root = join(import.meta.dirname, "../..");
        const file = readdirSync(join(root, "layout/test")).find((n) => n.endsWith(".test.ts"));
        const marks = (codes) => {
            const seen = [];
            const run = async (shard, cmd, o) => {
                assert.equal(o.env.RESULTS_BASE_FILE, `layout/test/${file}`);
                seen.push(o.env.RESULTS_FILE_FAILING);
                return codes[seen.length - 1];
            };
            return { seen, run };
        };
        const check = (run, repeat) =>
            baseCheck({
                root,
                variant: "layout|flags=off|selected",
                file: `layout/test/${file}`,
                repeat,
                env: {},
                run,
            });
        const all = marks([1, 1, 1]);
        await check(all.run, 3);
        assert.deepEqual(all.seen, ["0", "0", "1"]);
        const mixed = marks([1, 0, 1]);
        await check(mixed.run, 3);
        assert.deepEqual(mixed.seen, ["0", "0", "0"]);
        const once = marks([1]);
        await check(once.run, 1);
        assert.deepEqual(once.seen, ["1"]);
    });
});

/**
 * A health API on a local server: answers tokens on /token, and `status` (or nothing, for null) on every POST.
 * @param [status] the POST's HTTP status; null never answers
 * @returns `{ url, seen, posted }`, `posted` resolving with the first POST
 */
function serveHealth(status = 200) {
    const seen = [];
    let arrived;
    const posted = new Promise((resolve) => (arrived = resolve));
    const server = createServer((req, res) => {
        let body = "";
        req.on("data", (d) => (body += d));
        req.on("end", () => {
            const r = { method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null };
            seen.push(r);
            if (req.url.startsWith("/token")) {
                const payload = Buffer.from(JSON.stringify({ exp: Date.now() / 1000 + 600 })).toString("base64url");
                return res.end(JSON.stringify({ value: `health.${payload}.s` }));
            }
            arrived(r);
            if (status !== null) ((res.statusCode = status), res.end("{}"));
        });
    });
    servers.push(server);
    return new Promise((resolve) =>
        server.listen(0, "127.0.0.1", () =>
            resolve({ url: `http://127.0.0.1:${server.address().port}`, seen, posted }),
        ),
    );
}

const healthEnv = (store, health) => ({
    RESULTS_URL: store,
    GRAPHTY_RESULTS_TOKEN: "t",
    HEALTH_API_URL: `${health}/`,
    ACTIONS_ID_TOKEN_REQUEST_URL: `${health}/token?x=1`,
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req",
});

describe("health API fan-out", () => {
    it("sends every POST to HEALTH_API_URL too, with its own graphty-health token", async () => {
        const s = await serve();
        const h = await serveHealth();
        const cfg = config(healthEnv(s.url, h.url));
        assert.equal(cfg.health, h.url);
        assert.deepEqual(await call(cfg, "POST", "/v1/failures", { invocation: "1.1.x" }), { ok: true, data: {} });
        const post = await h.posted;
        assert.match(h.seen[0].url, /^\/token\?x=1&audience=graphty-health$/);
        assert.equal(h.seen[0].headers.authorization, "Bearer req");
        assert.equal(post.url, "/v1/failures");
        assert.match(post.headers.authorization, /^Bearer health\./);
        assert.equal(post.headers["x-results-schema"], "1");
        assert.deepEqual(post.body, { invocation: "1.1.x" });
        assert.equal(s.seen[0].headers.authorization, "Bearer t");
    });
    it("sends a PUT and a DELETE to HEALTH_API_URL too, with their method, and never a GET", async () => {
        const s = await serve();
        const h = await serveHealth();
        const cfg = config(healthEnv(s.url, h.url));
        await call(cfg, "GET", "/v1/plan?variants=");
        await call(cfg, "DELETE", "/v1/base-checks", { base: "abc" });
        await call(cfg, "PUT", "/v1/durations/tests/x", { k: [1] });
        await flushHealth();
        const writes = h.seen.filter((r) => !r.url.startsWith("/token"));
        // both are in flight at once, so they may arrive in either order
        assert.deepEqual(
            writes.map((r) => [r.method, r.url, r.body]).sort((a, b) => a[0].localeCompare(b[0])),
            [
                ["DELETE", "/v1/base-checks", { base: "abc" }],
                ["PUT", "/v1/durations/tests/x", { k: [1] }],
            ],
        );
    });
    it("sends a shard's flaky tests to the health API alone, as try 1's failures marked flaky", async () => {
        const h = await serveHealth();
        const env = { ...healthEnv("http://store", h.url), GITHUB_RUN_ID: "9", GITHUB_JOB: "test", GITHUB_SHA: "abc" };
        postFlaky(env, "x-2", "x", []);
        postFlaky({ ...env, HEALTH_API_URL: "" }, "x-2", "x", [{ file: "a.ts", name: "t" }]);
        postFlaky({ ...env, GRAPHTY_RESULTS: "0" }, "x-2", "x", [{ file: "a.ts", name: "t" }]);
        postFlaky(env, "x-2", "x", [
            { file: "a.ts", name: "t", text: "boom" },
            { file: "b.ts", name: "u" },
        ]);
        await flushHealth();
        const post = await h.posted;
        assert.equal(post.url, "/v1/failures");
        assert.deepEqual(post.body, {
            invocation: "9.1.test.x-2.1",
            flaky: true,
            family: "x",
            sha: "abc",
            failures: [
                { file: "a.ts", name: "t", message: "boom" },
                { file: "b.ts", name: "u", message: "" },
            ],
        });
        assert.equal(h.seen.filter((r) => r.url === "/v1/failures").length, 1);
    });
    it("names a Stories bin's unstable stories as story tests do, once per story (#4373)", () => {
        const index = {
            entries: {
                "styles-edge--three-d-all-lines": {
                    id: "styles-edge--three-d-all-lines",
                    importPath: "./stories/styles/Edge.stories.ts",
                    name: "Three D All Lines",
                },
            },
        };
        const results = {
            items: [
                {
                    id: "styles-edge--three-d-all-lines",
                    file: "styles-edge--three-d-all-lines.png",
                    status: "unstable",
                },
                {
                    id: "styles-edge--three-d-all-lines",
                    file: "styles-edge--three-d-all-lines-dark.png",
                    status: "unstable",
                },
                { id: "styles-edge--plain", file: "styles-edge--plain.png", status: "changed" },
                { id: "gone--story", file: "gone--story.png", status: "unstable" },
            ],
        };
        assert.deepEqual(unstableStories(results, index, ["graphty-element/stories/styles/Edge.stories.ts#1/2"]), [
            {
                file: "graphty-element/stories/styles/Edge.stories.ts",
                name: "Three D All Lines",
                message:
                    "visual-review: styles-edge--three-d-all-lines.png is unstable (two renders drew different pictures)",
            },
            {
                file: "gone--story.png",
                name: "gone--story",
                message: "visual-review: gone--story.png is unstable (two renders drew different pictures)",
            },
        ]);
        assert.deepEqual(unstableStories({ items: [] }, index, []), []);

        // With the capture's directory, each story names its two shots: results.json's capture, then second/<file>.
        const dir = mkdtempSync(join(TMP, "capture-"));
        mkdirSync(join(dir, "second"));
        writeFileSync(join(dir, "second", "gone--story.png"), "second shot");
        const first = "a".repeat(64);
        const withPictures = unstableStories(
            { items: [{ id: "gone--story", file: "gone--story.png", status: "unstable", capture: first }] },
            index,
            [],
            dir,
        );
        const second = createHash("sha256").update("second shot").digest("hex");
        assert.deepEqual(withPictures[0].pictures, [first, second]);
        // A missing second shot names no pictures.
        const noSecond = { id: "x", file: "x.png", status: "unstable", capture: first };
        assert.equal(unstableStories({ items: [noSecond] }, index, [], dir)[0].pictures, undefined);
    });
    it("sends a benchmark job's results to the health API as one post", async () => {
        const h = await serveHealth();
        const env = { ...healthEnv("http://store", h.url), GITHUB_SHA: "abc" };
        assert.equal(postBenchmarks(env, "algorithms", []), false);
        assert.equal(postBenchmarks({ ...env, HEALTH_API_URL: "" }, "algorithms", [{ name: "x", value: 1 }]), false);
        assert.equal(postBenchmarks(env, "algorithms", [{ name: "PageRank n=1000", value: 4.5 }]), true);
        await flushHealth();
        const post = await h.posted;
        assert.equal(post.url, "/v1/benchmarks");
        assert.deepEqual(post.body, {
            source: "algorithms",
            unit: "ms",
            sha: "abc",
            machine: cpus()[0].model.trim(),
            rows: [{ name: "PageRank n=1000", value: 4.5 }],
        });
    });
    it("sends this machine's results with the local token to the local route, from the env or .env", async () => {
        const h = await serveHealth();
        const root = mkdtempSync(join(TMP, "local-bench-"));
        const rows = [{ name: "full | hover-node-cold", value: 20 }];
        const extra = { machine: "i9 | RTX", run: 1764167769273, sha: "def" };
        // neither in the environment nor in .env: nothing is sent
        assert.equal(postBenchmarks({}, "interaction-latency", rows, extra, root), false);
        writeFileSync(join(root, ".env"), `HEALTH_API_URL=${h.url}/\nHEALTH_LOCAL_TOKEN="local-s3cret"\n`);
        assert.equal(postBenchmarks({}, "interaction-latency", rows, extra, root), true);
        await flushHealth();
        const post = await h.posted;
        assert.equal(post.url, "/v1/local/benchmarks");
        assert.equal(post.headers.authorization, "Bearer local-s3cret");
        assert.deepEqual(post.body, { source: "interaction-latency", unit: "ms", ...extra, rows });
        // the results store's token is never the health API's
        assert.equal(h.seen.filter((r) => r.url.startsWith("/token")).length, 0);
    });
    it("reads the newest session of the algorithms and the harness result files", () => {
        // algorithms/benchmark-results/benchmark-sessions-linux-comprehensive.json
        const algorithms = [
            { timestamp: "old", results: [{ algorithm: "GRSBM", graphSize: 50, executionTime: 9 }] },
            {
                timestamp: "new",
                results: [
                    { algorithm: "GRSBM", graphSize: 50, edges: 98, executionTime: 4.18, memoryUsage: 0 },
                    { algorithm: "GRSBM", graphSize: 100, edges: 198, executionTime: 15.75, input: "3fa2c1d0e9b8" },
                ],
            },
        ];
        assert.deepEqual(benchmarkRows(algorithms), [
            { name: "GRSBM n=50", value: 4.18 },
            { name: "GRSBM n=100", value: 15.75, input: "3fa2c1d0e9b8" },
        ]);
        // webgpu-graph-algorithms/benchmarks/out/gpu-linux-t4.json (benchmarks/harness.ts)
        const harness = [
            {
                runnerClass: "gpu-linux-t4",
                results: [
                    { group: "upload", name: "residency.core 100k/1M", medianMs: 14.46, minMs: 14.17, runs: 5 },
                    { group: "upload", name: "no median", minMs: 1 },
                ],
            },
        ];
        assert.deepEqual(benchmarkRows(harness), [{ name: "upload / residency.core 100k/1M", value: 14.46 }]);
        assert.deepEqual(benchmarkRows([]), []);
    });
    it("is off without HEALTH_API_URL, and without an OIDC token to sign in with", async () => {
        const h = await serveHealth();
        const env = { RESULTS_URL: "http://store", ACTIONS_ID_TOKEN_REQUEST_URL: `${h.url}/token?x=1` };
        assert.equal("health" in config({ ...env, ACTIONS_ID_TOKEN_REQUEST_TOKEN: "r" }), false);
        assert.equal(
            "health" in config({ RESULTS_URL: "http://s", GRAPHTY_RESULTS_TOKEN: "t", HEALTH_API_URL: "http://h" }),
            false,
        );
    });
    it("leaves the result alone when the health API fails, never answers or is unreachable", async () => {
        const s = await serve();
        for (const h of [await serveHealth(500), await serveHealth(null)]) {
            const cfg = config(healthEnv(s.url, h.url));
            assert.deepEqual(await call(cfg, "POST", "/v1/verdicts", { sha: "a" }), { ok: true, data: {} });
            await h.posted;
        }
        const gone = config(healthEnv(s.url, "http://127.0.0.1:1"));
        assert.deepEqual(await call(gone, "POST", "/v1/sites", {}), { ok: true, data: {} });
        const silent = await serveHealth(null);
        const down = await serve(false);
        const r = await postInvocation(config(healthEnv(down.url, silent.url)), { id: "9.1.a" }, 50);
        assert.equal(r.ok, false);
    });
    it("delivers before process.exit() with flushHealth(), and gives up after its own 2 s", async () => {
        const s = await serve();
        const client = new URL("./client.mjs", import.meta.url).href;
        // Counts the aborts of every timeout signal: the store's call answers, so only the health deadlines can fire.
        const child = (env, tail) =>
            new Promise((resolve, reject) => {
                const code = `let aborted = 0; const t = AbortSignal.timeout;
                    AbortSignal.timeout = (ms) => { const s = t(ms); s.addEventListener("abort", () => aborted++); return s; };
                    const { call, config, flushHealth } = await import(${JSON.stringify(client)});
                    const r = await call(config(), "POST", "/v1/failures", { n: 1 });
                    process.on("exit", () => console.log(JSON.stringify({ ok: r.ok, aborted })));
                    ${tail}`;
                execFile(
                    process.execPath,
                    ["--input-type=module", "-e", code],
                    { env: { PATH: process.env.PATH, ...env } },
                    (e, stdout) => (e ? reject(e) : resolve(JSON.parse(stdout))),
                );
            });
        const h = await serveHealth();
        assert.deepEqual(await child(healthEnv(s.url, h.url), "await flushHealth(); process.exit(0);"), {
            ok: true,
            aborted: 0,
        });
        assert.deepEqual(
            h.seen.filter((r) => r.method === "POST").map((r) => [r.url, r.body]),
            [["/v1/failures", { n: 1 }]],
        );
        const silent = await serveHealth(null);
        // the copy's own deadline and the shared token request's both fired: the process ended on them
        assert.deepEqual(await child(healthEnv(s.url, silent.url), ""), { ok: true, aborted: 2 });
        assert.equal((await silent.posted).url, "/v1/failures");
    });
    it("still sends a group's records to the health API when the store stops answering", async () => {
        const down = await serve(false);
        const h = await serveHealth();
        const recs = [{ id: "7.1.a" }, { id: "7.1.b" }];
        const out = await postRecords(config(healthEnv(down.url, h.url)), recs, 50);
        assert.deepEqual(
            out.map((r) => r.ok),
            [false, false],
        );
        await flushHealth();
        assert.deepEqual(
            h.seen
                .filter((r) => r.method === "POST")
                .map((r) => r.body.id)
                .sort(),
            ["7.1.a", "7.1.b"],
        );
        assert.equal(h.seen.filter((r) => r.url.startsWith("/token")).length, 1, "the health token is reused");
    });
});
