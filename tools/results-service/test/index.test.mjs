// Tests of the results Worker: the real migration on node:sqlite (d1-shim.mjs), OIDC tokens signed with a
// generated key, and a stubbed fetch for GitHub's key set.
//
//   node tools/results-service/test/index.test.mjs
//
// Not `node --test` in a package.json script: that switches on knip's Node test runner plugin, whose test globs
// then make every workspace's test/**/*.js an entry.
import assert from "node:assert/strict";
import { createHash, createSign, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { failureHashes as ledgerHashes } from "../../test-ledger.mjs";
import { failureHashes, issueKey } from "../src/signature.js";
import { FILE_MS_TTL, HISTORY_INVOCATIONS, PLAN_PARALLEL } from "../src/queries.js";
import { AUDIENCE, handle, keyCache, usageMeter } from "../src/service.js";
import { d1 } from "./d1-shim.mjs";

const NOW = Date.UTC(2026, 9, 24, 12);
const REPO = "graphty-org/graphty-monorepo";
const LOCAL_TOKEN = "local-test-token-0123456789";
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwks = { keys: [{ ...publicKey.export({ format: "jwk" }), kid: "test-kid", alg: "RS256", use: "sig" }] };
const fetch = async (url) => {
    assert.equal(url, "https://token.actions.githubusercontent.com/.well-known/jwks");
    return Response.json(jwks);
};

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
function oidc(claims = {}, { key = privateKey, kid = "test-kid" } = {}) {
    const payload = {
        iss: "https://token.actions.githubusercontent.com",
        aud: AUDIENCE,
        exp: NOW / 1000 + 300,
        nbf: NOW / 1000 - 10,
        repository: REPO,
        repository_id: "1122477634",
        run_id: "4010",
        run_attempt: "1",
        ...claims,
    };
    const input = `${b64({ alg: "RS256", typ: "JWT", kid })}.${b64(payload)}`;
    return `${input}.${createSign("RSA-SHA256").update(input).sign(key).toString("base64url")}`;
}
// A token from master's own copy of `file`, or from a pull request's merge commit.
const master = (file) =>
    oidc({
        event_name: "workflow_dispatch",
        ref: "refs/heads/master",
        job_workflow_ref: `${REPO}/.github/workflows/${file}@refs/heads/master`,
    });
const pr = (claims = {}) =>
    oidc({
        event_name: "pull_request",
        ref: "refs/pull/7/merge",
        sha: "merge7",
        job_workflow_ref: `${REPO}/.github/workflows/ci.yml@refs/pull/7/merge`,
        ...claims,
    });

// A store with its own key cache, so no test depends on which tokens an earlier test sent.
function service({ fetch: doFetch = fetch } = {}) {
    const DB = d1();
    const keys = keyCache();
    const meter = usageMeter();
    const env = {
        DB,
        REPOSITORY_ID: "1122477634",
        DEPLOY_REPOSITORY_IDS: "1429353022",
        LOCAL_TOKEN_HASHES: `0000,${createHash("sha256").update(LOCAL_TOKEN).digest("hex")}`,
    };
    const call = async (method, path, { token, body, now = NOW } = {}) => {
        const headers = token ? { Authorization: `Bearer ${token}` } : {};
        const request = new Request(`https://graphty-results.test${path}`, {
            method,
            headers,
            body: body && JSON.stringify(body),
        });
        const res = await handle(request, env, { fetch: doFetch, now, keys, meter });
        return { status: res.status, body: await res.json() };
    };
    const rows = (sql) =>
        DB.sqlite
            .prepare(sql)
            .all()
            .map((r) => ({ ...r }));
    return { call, rows, env };
}
const record = (overrides = {}) => ({
    id: "4010.1.graphty-element-browser-3.0.1",
    sha: "merge7",
    tree: "tree7",
    variant: "graphty-element-browser|flags=off|whole",
    inputs: "9f2c",
    env: "ubuntu24/20261019.1|node22.23.2",
    try: 1,
    outcome: "failed",
    startedAt: NOW - 600_000,
    secs: 612.4,
    files: [["graphty-element/test/browser/x.test.ts", 41, 1, 0, 3120]],
    failures: [
        {
            file: "graphty-element/test/browser/x.test.ts",
            name: "camera > zooms",
            message: "AssertionError: expected 2 to be 3",
        },
    ],
    ...overrides,
});

describe("GET /v1/health", () => {
    it("answers with no credential", async () => {
        const { call } = service();
        assert.deepEqual(await call("GET", "/v1/health"), { status: 200, body: { ok: true, schema: 1 } });
    });
    it("answers 500 when the database does not", async () => {
        const { env } = service();
        env.DB = { prepare: () => ({ all: async () => Promise.reject(new Error("D1 down")) }) };
        const res = await handle(new Request("https://graphty-results.test/v1/health"), env, { fetch, now: NOW });
        assert.equal(res.status, 500);
    });
});

describe("POST /v1/invocations", () => {
    it("stores a pull request's record as kind pr, with its files and hashed failures, once", async () => {
        const { call, rows } = service();
        assert.deepEqual(await call("POST", "/v1/invocations", { token: pr(), body: record() }), {
            status: 200,
            body: { stored: true, kind: "pr", flaky: [] },
        });
        const [inv] = rows("SELECT * FROM invocation");
        assert.equal(inv.kind, "pr");
        assert.equal(inv.ref, "refs/pull/7/merge");
        assert.deepEqual(rows("SELECT file, passed, failed, skipped, ms FROM file_run"), [
            { file: "graphty-element/test/browser/x.test.ts", passed: 41, failed: 1, skipped: 0, ms: 3120 },
        ]);
        const [failure] = rows("SELECT * FROM failure");
        const expected = failureHashes("AssertionError: expected 2 to be 3", "graphty-element/test/browser/x.test.ts");
        assert.deepEqual(
            [failure.key, failure.signature, failure.status, failure.first_line],
            [expected.key, expected.signature, "fail", expected.line],
        );
        const again = await call("POST", "/v1/invocations", { token: pr(), body: record() });
        assert.deepEqual(again.body, { stored: false, kind: "pr", flaky: [] });
        assert.equal(rows("SELECT * FROM invocation").length, 1);
    });

    it("takes every kind from the workflow on master, never from the body", async () => {
        const { call, rows } = service();
        for (const [file, kind, n] of [
            ["release.yml", "full", 1],
            ["ci.yml", "full", 2],
            ["bisect.yml", "bisect", 3],
            ["base-check.yml", "base", 4],
            ["restricted-cpu-stress.yml", "stress", 5],
            ["gpu.yml", "full", 6],
            ["hosts.yml", "full", 7],
            ["work-protection-macos.yml", "full", 8],
        ]) {
            const res = await call("POST", "/v1/invocations", {
                token: master(file),
                body: record({ id: `4010.1.job.g.${n}`, kind: "local" }),
            });
            assert.deepEqual(
                res.body,
                { stored: true, kind, flaky: [], ...(kind === "stress" ? {} : { tracked: [] }) },
                file,
            );
        }
        assert.equal(rows("SELECT * FROM invocation").length, 8);
    });

    it("refuses a full record from a branch ref, and from a branch's copy of a master workflow", async () => {
        const { call, rows } = service();
        const branch = oidc({
            event_name: "workflow_dispatch",
            ref: "refs/heads/feature",
            job_workflow_ref: `${REPO}/.github/workflows/ci.yml@refs/heads/feature`,
        });
        const copy = oidc({
            event_name: "workflow_dispatch",
            ref: "refs/heads/master",
            job_workflow_ref: `${REPO}/.github/workflows/ci.yml@refs/heads/feature`,
        });
        const other = oidc({
            event_name: "workflow_dispatch",
            ref: "refs/heads/master",
            job_workflow_ref: `${REPO}/.github/workflows/links-weekly.yml@refs/heads/master`,
        });
        for (const token of [branch, copy, other]) {
            const res = await call("POST", "/v1/invocations", { token, body: record() });
            assert.equal(res.status, 403);
            assert.match(res.body.error, /only pull requests and master's own/);
        }
        assert.equal(rows("SELECT * FROM invocation").length, 0);
    });

    it("refuses a pull request's record of another commit, another run's id and another repository", async () => {
        const { call } = service();
        assert.equal(
            (await call("POST", "/v1/invocations", { token: pr(), body: record({ sha: "master-tip" }) })).status,
            403,
        );
        assert.equal(
            (await call("POST", "/v1/invocations", { token: pr(), body: record({ id: "999.1.job.g.1" }) })).status,
            403,
        );
        const stranger = oidc({
            repository: "someone/fork",
            repository_id: "42",
            event_name: "pull_request",
            sha: "merge7",
        });
        assert.match(
            (await call("POST", "/v1/invocations", { token: stranger, body: record() })).body.error,
            /someone\/fork may not write/,
        );
    });

    it("refuses a bad signature, another audience, an expired token and no credential", async () => {
        const { call } = service();
        const { privateKey: wrongKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
        for (const token of [
            oidc({}, { key: wrongKey }),
            oidc({ aud: "sts.amazonaws.com" }),
            oidc({ exp: NOW / 1000 - 1 }),
            oidc({}, { kid: "nope" }),
            undefined,
            "wrong-local",
            "not.a.jwt",
            `${b64({ alg: "RS256", kid: "test-kid" })}.${b64(null)}.c2ln`,
            `${b64({ alg: "RS256", kid: "test-kid" })}.${b64({})}.!!`,
        ]) {
            assert.equal((await call("POST", "/v1/invocations", { token, body: record() })).status, 401);
        }
    });

    it("stores a local token's record as kind local, only under a local id", async () => {
        const { call } = service();
        assert.deepEqual(
            (
                await call("POST", "/v1/invocations", {
                    token: LOCAL_TOKEN,
                    body: record({ id: "local.1.host.2.layout" }),
                })
            ).body,
            { stored: true, kind: "local", flaky: [] },
        );
        assert.equal((await call("POST", "/v1/invocations", { token: LOCAL_TOKEN, body: record() })).status, 403);
    });

    it("writes a 3,000-file record within D1's 100 parameters a statement", async () => {
        const { call, rows } = service();
        const files = Array.from({ length: 3000 }, (_, i) => [`p/f${i}.test.ts`, 1, 0, 0, i]);
        assert.equal(
            (await call("POST", "/v1/invocations", { token: master("ci.yml"), body: record({ files }) })).status,
            200,
        );
        assert.equal(rows("SELECT count(*) AS n FROM file_run")[0].n, 3000);
    });

    it("refuses a malformed record with 400", async () => {
        const { call } = service();
        assert.equal(
            (await call("POST", "/v1/invocations", { token: pr(), body: record({ outcome: "green" }) })).status,
            400,
        );
        assert.equal(
            (await call("POST", "/v1/invocations", { token: pr(), body: record({ secs: "long" }) })).status,
            400,
        );
        assert.equal(
            (await call("POST", "/v1/invocations", { token: pr(), body: record({ files: [["a"]] }) })).status,
            400,
        );
    });

    it("refuses wrong column types and oversized lists and strings with 400, never a 500 from D1 (#7270)", async () => {
        const { call, rows } = service();
        const post = async (o) => (await call("POST", "/v1/invocations", { token: pr(), body: record(o) })).status;
        assert.equal(await post({ files: [["a", { n: 1 }, 0, 0, 1]] }), 400);
        assert.equal(await post({ files: [[7, 1, 0, 0, 1]] }), 400);
        assert.equal(await post({ baseSha: { sha: "x" } }), 400);
        assert.equal(await post({ pr: "12" }), 400);
        assert.equal(await post({ note: "n".repeat(2001) }), 400);
        assert.equal(await post({ variant: "v".repeat(2001) }), 400);
        const failures = Array.from({ length: 5001 }, (_, i) => ({ file: "a", name: `t${i}`, message: "Error" }));
        assert.equal(await post({ failures }), 400);
        assert.equal(rows("SELECT count(*) AS n FROM invocation")[0].n, 0);
    });
});

describe("POST /v1/failures", () => {
    it("stores one failure event or a batch, under the token's own run", async () => {
        const { call, rows } = service();
        const one = {
            invocation: "4010.1.job.g.1",
            file: "a.test.ts",
            name: "a",
            status: "fail",
            message: "Error: one",
        };
        assert.deepEqual((await call("POST", "/v1/failures", { token: pr(), body: one })).body, { stored: 1 });
        const batch = {
            invocation: "4010.1.job.g.1",
            failures: [
                { file: "b.test.ts", name: "b", message: "TimeoutError: waited" },
                { file: "c.test.ts", name: "c", message: "Error: c" },
            ],
        };
        assert.deepEqual((await call("POST", "/v1/failures", { token: pr(), body: batch })).body, { stored: 2 });
        assert.deepEqual(rows("SELECT name, status FROM failure ORDER BY name"), [
            { name: "a", status: "fail" },
            { name: "b", status: "timeout" },
            { name: "c", status: "fail" },
        ]);
        assert.equal(
            (await call("POST", "/v1/failures", { token: pr(), body: { ...one, invocation: "1.1.job.g.1" } })).status,
            403,
        );
    });

    it("refuses a failures field that is not a list with 400, and stores nothing for an empty one", async () => {
        const { call } = service();
        const body = { invocation: "4010.1.job.g.1", failures: "boom" };
        assert.equal((await call("POST", "/v1/failures", { token: pr(), body })).status, 400);
        assert.deepEqual((await call("POST", "/v1/failures", { token: pr(), body: { ...body, failures: [] } })).body, {
            stored: 0,
        });
    });
});

describe("POST /v1/durations", () => {
    it("leaves trend and lastSeen out until the summary tables are whole (#5597), and stores the rows", async () => {
        const { call, env } = service();
        const row = { runId: 4010, attempt: 1, workflow: "ci.yml", ms: 61000, startedAt: NOW };
        const post = async (job) =>
            (await call("POST", "/v1/durations", { token: master("ci.yml"), body: { rows: [{ ...row, job }] } })).body;
        // before migration 0010 ran
        env.DB.sqlite.exec("ALTER TABLE duration_backfill RENAME TO kept");
        assert.deepEqual(await post("Build"), { stored: 1, kind: "full" });
        // mid-backfill
        env.DB.sqlite.exec(
            "ALTER TABLE kept RENAME TO duration_backfill; UPDATE duration_backfill SET done = 1, last = 9",
        );
        assert.deepEqual(await post("Test"), { stored: 1, kind: "full" });
        // finished
        env.DB.sqlite.exec("UPDATE duration_backfill SET done = 9");
        const done = await post("Lint");
        assert.deepEqual(Object.keys(done), ["stored", "kind", "trend", "lastSeen"]);
        assert.equal(done.lastSeen["job:ci.yml:Lint"].runId, 4010);
        const [{ n }] = env.DB.sqlite.prepare("SELECT count(*) AS n FROM duration").all();
        assert.equal(n, 3);
    });
    it("stores a run's own durations with the credential's kind, a site repository's as deploy", async () => {
        const { call, rows } = service();
        const row = {
            runId: 4010,
            attempt: 1,
            workflow: "ci.yml",
            job: "Build",
            step: "nx",
            ms: 61000,
            conclusion: "success",
            startedAt: NOW,
        };
        const wrong = { rows: [{ ...row, startedAt: "2026-11-13T00:00:00Z" }] };
        assert.equal((await call("POST", "/v1/durations", { token: master("ci.yml"), body: wrong })).status, 400);
        const stored = (await call("POST", "/v1/durations", { token: master("ci.yml"), body: { rows: [row] } })).body;
        assert.deepEqual([stored.stored, stored.kind, stored.trend], [1, "full", []]);
        assert.equal(stored.lastSeen["step:ci.yml:Build:nx"].runId, 4010);
        const site = oidc({
            repository: "graphty-org/graphty-site",
            repository_id: "1429353022",
            run_id: "77",
            job_workflow_ref: "graphty-org/graphty-site/.github/workflows/deploy.yml@refs/heads/main",
        });
        const deploy = {
            runId: 77,
            attempt: 1,
            workflow: "deploy.yml",
            job: "deploy",
            ms: 9000,
            conclusion: "success",
            startedAt: NOW,
        };
        const deployed = (await call("POST", "/v1/durations", { token: site, body: { rows: [deploy] } })).body;
        assert.deepEqual([deployed.stored, deployed.kind, deployed.trend], [1, "deploy", []]);
        assert.deepEqual(
            rows("SELECT kind FROM duration ORDER BY kind").map((r) => r.kind),
            ["deploy", "full"],
        );
        assert.equal(
            (await call("POST", "/v1/durations", { token: master("ci.yml"), body: { rows: [{ ...row, runId: 1 }] } }))
                .status,
            403,
        );
        assert.equal(
            (await call("POST", "/v1/invocations", { token: site, body: record({ id: "77.1.j.g.1" }) })).status,
            403,
        );
        assert.equal((await call("POST", "/v1/durations", { token: LOCAL_TOKEN, body: { rows: [] } })).status, 403);
    });

    it("stores a build-only master push of ci.yml as master, and ci.yml called by release.yml as full", async () => {
        const { call } = service();
        const ci = `${REPO}/.github/workflows/ci.yml@refs/heads/master`;
        const row = { runId: 4010, attempt: 1, workflow: "ci.yml", job: "Build", ms: 61000, conclusion: "success" };
        const push = oidc({ event_name: "push", ref: "refs/heads/master", workflow_ref: ci, job_workflow_ref: ci });
        assert.equal((await call("POST", "/v1/durations", { token: push, body: { rows: [row] } })).body.kind, "master");
        assert.equal((await call("POST", "/v1/invocations", { token: push, body: record({}) })).status, 403);
        const called = oidc({
            event_name: "workflow_dispatch",
            ref: "refs/heads/master",
            workflow_ref: `${REPO}/.github/workflows/release.yml@refs/heads/master`,
            job_workflow_ref: ci,
            run_id: "4011",
        });
        const fullRow = { ...row, runId: 4011 };
        assert.equal(
            (await call("POST", "/v1/durations", { token: called, body: { rows: [fullRow] } })).body.kind,
            "full",
        );
    });
});

// ---------- the read side, against seeded records ----------

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const BROWSER = "graphty-element-browser|flags=off|whole";
const X = "graphty-element/test/browser/x.test.ts";
function seed(env) {
    const run = (sql, ...args) => env.DB.sqlite.prepare(sql).run(...args);
    return {
        inv: (
            id,
            { kind = "full", sha = "s1", variant = BROWSER, inputs = "k1", outcome = "passed", at = NOW - HOUR } = {},
        ) =>
            run(
                `INSERT INTO invocation (id, kind, sha, tree, variant, inputs, env, try, outcome, started_at, secs)
                 VALUES (?, ?, ?, 't', ?, ?, 'e', 1, ?, ?, 1)`,
                id,
                kind,
                sha,
                variant,
                inputs,
                outcome,
                at,
            ),
        file: (inv, file = X, ms = 100) => run("INSERT INTO file_run VALUES (?, ?, 1, 0, 0, ?)", inv, file, ms),
        fail: (inv, { file = X, name = "camera > zooms", key = "k", signature = "sig" } = {}) =>
            run("INSERT INTO failure VALUES (?, ?, ?, 'fail', ?, ?, '', '', ?)", inv, file, name, signature, key, NOW),
        quarantine: (family, name, { since = NOW - DAY, expires = NOW + DAY, left = null, issue = 9 } = {}) =>
            run(
                "INSERT INTO quarantine (family, file, name, issue, since, expires, left_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                family,
                X,
                name,
                issue,
                since,
                expires,
                left,
            ),
        site: (sha, at) => run("INSERT INTO site (sha, built_at) VALUES (?, ?)", sha, at),
        verdict: (sha, state, at, extra = {}) =>
            run(
                "INSERT INTO verdict (run_id, attempt, sha, state, lane, issue, at) VALUES (?, 1, ?, ?, ?, ?, ?)",
                at,
                sha,
                state,
                extra.lane ?? null,
                extra.issue ?? null,
                at,
            ),
        nightly: (sha, at) => run("INSERT INTO channel_move (channel, sha, at) VALUES ('nightly', ?, ?)", sha, at),
        duration: (runId, ms, at, kind = "full", job = "Build") =>
            run(
                "INSERT INTO duration (run_id, attempt, workflow, job, sha, kind, started_at, ms, conclusion) VALUES (?, 1, 'ci.yml', ?, ?, ?, ?, ?, 'success')",
                runId,
                job,
                `sha${runId}`,
                kind,
                at,
                ms,
            ),
    };
}
const plan = (call, query, token = master("ci.yml")) =>
    call("GET", `/v1/plan?${new URLSearchParams(query)}`, { token });

describe("GET /v1/plan", () => {
    it("needs a credential and pairwise variants and inputs", async () => {
        const { call } = service();
        assert.equal((await call("GET", "/v1/plan")).status, 401);
        assert.equal((await plan(call, { variants: `${BROWSER},b`, inputs: "k1" })).status, 400);
    });

    it("refuses more than 100 variants or 5,000 files with 400 (#7270)", async () => {
        const { call } = service();
        const variants = Array.from({ length: 101 }, (_, i) => `family-${i}|off`);
        const many = { variants: variants.join(","), inputs: variants.map(() => "-").join(",") };
        assert.equal((await plan(call, many)).status, 400);
        const files = Array.from({ length: 5001 }, (_, i) => `f${i}`).join(",");
        assert.equal((await plan(call, { files })).status, 400);
    });

    it("answers an everything run's ~55 variants within D1's 100 bound parameters", async () => {
        const { call } = service();
        const variants = Array.from({ length: 55 }, (_, i) => `family-${i}|off`);
        const r = await plan(call, {
            base: "b1",
            variants: variants.join(","),
            inputs: variants.map(() => "-").join(","),
        });
        assert.equal(r.status, 200);
    });

    it("computes the quarantine when it is read", async () => {
        const { call, env } = service();
        const s = seed(env);
        s.quarantine("graphty-element-browser", "active", { since: NOW - 10 * 60_000 });
        s.quarantine("graphty-element-browser", "expired", { expires: NOW - 1 });
        s.quarantine("graphty-element-browser", "left", { left: NOW - HOUR });
        s.quarantine("webgpu-graph-algorithms-browser", "gpu");
        s.quarantine("graphty-element-browser", "passed20");
        s.quarantine("graphty-element-browser", "prOnly");
        // passed20 has 21 passing master runs of its file since it entered, so it has left; active entered
        // after all but one; prOnly failed on master in the last one, and pull request passes never count
        s.inv("old", { at: NOW - 20 * HOUR - 1, outcome: "failed" });
        s.fail("old", { name: "prOnly" });
        for (let i = 0; i < 20; i++) {
            s.inv(`m${i}`, { at: NOW - 20 * HOUR + i * 60_000 });
            s.file(`m${i}`);
        }
        s.inv("late", { at: NOW - 60_000, outcome: "failed" });
        s.file("late");
        s.fail("late", { name: "prOnly" });
        for (let i = 0; i < 25; i++) {
            s.inv(`p${i}`, { kind: "pr", at: NOW - 30_000 + i });
            s.file(`p${i}`);
        }
        const res = await plan(call, {
            variants: `${BROWSER},webgpu-graph-algorithms-browser|flags=off|whole`,
            inputs: "k1,k2",
        });
        assert.equal(res.status, 200);
        assert.deepEqual(
            res.body.quarantine.map((q) => [q.name, q.issue, q.passes]),
            [
                ["active", 9, 1],
                ["prOnly", 9, 0],
            ],
        );
    });

    it("lists every family's quarantine in force on GET /v1/quarantine, with since, never a GPU family", async () => {
        const { call, env } = service();
        const s = seed(env);
        s.quarantine("graphty-element-browser", "active", { since: NOW - 10 * 60_000 });
        s.quarantine("cytoscape-extensions-storybook", "story", { issue: 5001 });
        s.quarantine("graphty-element-browser", "expired", { expires: NOW - 1 });
        s.quarantine("graphty-element-browser", "left", { left: NOW - HOUR });
        s.quarantine("webgpu-graph-algorithms-browser", "gpu");
        assert.equal((await call("GET", "/v1/quarantine")).status, 401);
        const res = await call("GET", "/v1/quarantine", { token: LOCAL_TOKEN });
        assert.equal(res.status, 200);
        assert.deepEqual(
            res.body.quarantine.map((q) => [q.family, q.name, q.issue, q.since, q.expires]),
            [
                ["graphty-element-browser", "active", 9, NOW - 10 * 60_000, NOW + DAY],
                ["cytoscape-extensions-storybook", "story", 5001, NOW - DAY, NOW + DAY],
            ],
        );
    });

    it("excuses only failures master's own runs saw on the base or on the same inputs", async () => {
        const { call, env } = service();
        const s = seed(env);
        env.DB.sqlite.prepare("INSERT INTO tracked_issue VALUES ('sig', 'failing-on-master', 31, 'open', 0, 0)").run();
        s.inv("onBase", { sha: "base1", inputs: "other", outcome: "failed" });
        s.fail("onBase");
        s.inv("prOnBase", { kind: "pr", sha: "base1", outcome: "failed" });
        s.fail("prOnBase", { name: "pr says so" });
        s.inv("sameInputs", { kind: "bisect", sha: "later", outcome: "failed" });
        s.fail("sameInputs", { name: "same inputs", signature: "s2" });
        s.inv("elsewhere", { sha: "later", inputs: "k9", outcome: "failed", at: NOW - DAY });
        s.fail("elsewhere", { name: "other inputs" });
        s.inv("otherVariant", { sha: "base1", variant: "graphty-element-browser|flags=on|whole", outcome: "failed" });
        s.fail("otherVariant", { name: "flags on only" });
        s.inv("changedFile", { sha: "base1", outcome: "failed" });
        s.fail("changedFile", { file: "a/changed.test.ts", name: "changed" });
        s.fail("diedBeforeItsRecord", { name: "infra" });
        const res = await plan(call, { base: "base1", variants: BROWSER, inputs: "k1", files: "a/changed.test.ts" });
        assert.deepEqual(res.body.failingOnBase.map((f) => [f.name, f.invocation, f.issue]).sort(), [
            ["camera > zooms", "onBase", 31],
            ["same inputs", "sameInputs", null],
        ]);
    });

    it("#8051: excuses failures of the variant's newest full run, on any commit, but not an older full run's", async () => {
        const { call, env } = service();
        const s = seed(env);
        s.inv("oldFull", { sha: "old", inputs: "k9", outcome: "failed", at: NOW - DAY });
        s.fail("oldFull", { name: "fixed since" });
        s.inv("newFull", { sha: "newest", inputs: "k9", outcome: "failed", at: NOW - HOUR });
        s.fail("newFull", { name: "broken on master" });
        s.inv("newFullPart", { sha: "newest", inputs: "k8", outcome: "failed", at: NOW - 2 * HOUR });
        s.fail("newFullPart", { name: "another shard" });
        s.inv("newBase", { kind: "base", sha: "newest", inputs: "k9", outcome: "failed", at: NOW });
        s.fail("newBase", { name: "base check, other commit" });
        const res = await plan(call, { base: "base1", variants: BROWSER, inputs: "k1" });
        assert.deepEqual(res.body.failingOnBase.map((f) => [f.name, f.sha]).sort(), [
            ["another shard", "newest"],
            ["broken on master", "newest"],
        ]);
    });

    it("#8208: no plan statement re-runs a subquery per row", async () => {
        // a correlated subquery in failingOnBase ran once per failed master invocation: on 100,000 invocations the read
        // took 18 s instead of 0.4 s, and D1 answered half of pull request plan reads with HTTP 500
        const { call, env } = service();
        const seen = new Set();
        const prepare = env.DB.prepare;
        env.DB.prepare = (sql) => (seen.add(sql), prepare(sql));
        await plan(call, { base: "base1", variants: BROWSER, inputs: "k1" });
        assert.ok(seen.size > 0);
        for (const sql of seen) {
            const steps = env.DB.sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all();
            // a subquery per asked variant (json_each over the request's own list) is bounded by the request; one
            // per stored row is what #8208 was
            const correlated = steps.filter((s) => /CORRELATED/.test(s.detail));
            if (!/json_each/.test(sql)) assert.deepEqual(correlated, [], sql);
        }
    });

    it("#8208: asks D1 at most a few queries at once, however many variants", async () => {
        // all ~47 variants of a light check at once queued about 100 queries in D1, which answered HTTP 500
        const { call, env } = service();
        let open = 0;
        let most = 0;
        const prepare = env.DB.prepare;
        const counted = (s) => ({
            bind: (...a) => counted(s.bind(...a)),
            ...Object.fromEntries(
                ["all", "first", "run"].map((m) => [
                    m,
                    async () => {
                        most = Math.max(most, ++open);
                        await new Promise(setImmediate);
                        try {
                            return await s[m]();
                        } finally {
                            open--;
                        }
                    },
                ]),
            ),
        });
        env.DB.prepare = (sql) => counted(prepare(sql));
        const variants = Array.from({ length: 47 }, (_, i) => `family-${i}|off`);
        const res = await plan(call, { variants: variants.join(","), inputs: variants.map(() => "-").join(",") });
        assert.equal(res.status, 200);
        assert.deepEqual(Object.keys(res.body.variants), variants);
        assert.ok(most <= PLAN_PARALLEL, `${most} queries at once`);
    });

    it("#7269: runs no inputs query for the placeholder inputs key", async () => {
        const { call, env } = service();
        const s = seed(env);
        s.inv("dash", { kind: "pr", inputs: "-" });
        const seen = [];
        const prepare = env.DB.prepare;
        env.DB.prepare = (sql) => (seen.push(sql), prepare(sql));
        const res = await plan(call, { base: "base1", variants: BROWSER, inputs: "-" });
        assert.equal(res.status, 200);
        assert.equal(res.body.variants[BROWSER].passedWithInputs, null);
        assert.ok(seen.length > 0);
        assert.deepEqual(
            seen.filter((sql) => /inputs = \?/.test(sql)),
            [],
        );
    });

    it("answers reuse, recent failures first and per-file durations per variant", async () => {
        const { call, env } = service();
        const s = seed(env);
        s.inv("local", { kind: "local", inputs: "k1" });
        assert.equal(
            (await plan(call, { variants: BROWSER, inputs: "k1" })).body.variants[BROWSER].passedWithInputs,
            null,
        );
        s.inv("reuse", { kind: "pr", inputs: "k1" });
        for (let i = 0; i < 11; i++) {
            s.inv(`r${i}`, { inputs: "kx", at: NOW - DAY + i });
            s.file(`r${i}`, X, i < 2 ? 100_000 : 100 + i); // the two oldest are past the last 9
        }
        s.inv("f1", { outcome: "failed", at: NOW - 2 * DAY });
        s.fail("f1", { file: "a.test.ts" });
        s.inv("f2", { outcome: "failed", at: NOW - HOUR });
        s.fail("f2", { file: "b.test.ts" });
        s.inv("f3", { outcome: "failed", at: NOW - 8 * DAY });
        s.fail("f3", { file: "too-old.test.ts" });
        // the first read kept the variant's then empty fileMs for FILE_MS_TTL (its own test below)
        env.DB.sqlite.exec("DELETE FROM file_ms");
        const v = (await plan(call, { variants: BROWSER, inputs: "k1" })).body.variants[BROWSER];
        assert.equal(v.passedWithInputs, "reuse");
        assert.deepEqual(v.order, ["b.test.ts", "a.test.ts"]);
        assert.deepEqual(v.fileMs, { [X]: 106 });
        // files and no variants (test-changed.mjs's ranking): the same facts over every variant, for those files
        const flat = (await plan(call, { files: `${X},a.test.ts,b.test.ts,too-old.test.ts` })).body;
        assert.deepEqual(flat.order, ["b.test.ts", "a.test.ts"]);
        assert.deepEqual(flat.fileMs, { [X]: 106 });
        assert.equal((await plan(call, { variants: BROWSER, inputs: "k1" })).body.order, undefined);
    });

    it("#9784: answers a variant's fileMs computed within FILE_MS_TTL, and computes it again after", async () => {
        const { call, env } = service();
        const s = seed(env);
        s.inv("a", { at: NOW - DAY });
        s.file("a", X, 100);
        const fileMs = async () => (await plan(call, { variants: BROWSER, inputs: "-" })).body.variants[BROWSER].fileMs;
        assert.deepEqual(await fileMs(), { [X]: 100 });
        s.inv("b", { at: NOW - DAY + 1 });
        s.file("b", X, 300);
        assert.deepEqual(await fileMs(), { [X]: 100 });
        env.DB.sqlite.exec(`UPDATE file_ms SET at = ${NOW - FILE_MS_TTL}`);
        assert.deepEqual(await fileMs(), { [X]: 200 });
    });

    it("reads per-file durations from the variant's newest invocations only", async () => {
        const { call, env } = service();
        const s = seed(env);
        s.inv("oldest", { at: NOW - 30 * DAY });
        s.file("oldest", "only-old.test.ts", 5);
        for (let i = 0; i < HISTORY_INVOCATIONS; i++) {
            s.inv(`n${i}`, { at: NOW - DAY + i });
            if (i < 3) s.file(`n${i}`, X, 200);
        }
        const v = (await plan(call, { variants: BROWSER, inputs: "k1" })).body.variants[BROWSER];
        assert.deepEqual(v.fileMs, { [X]: 200 });
    });
});

describe("POST /v1/base-checks", () => {
    const ask = { base: "b".repeat(40), file: "a.test.ts", variant: "graphty-1|flags=off|selected", pr: 7 };

    it("answers dispatch once per base, file and variant, whichever other run asks again", async () => {
        const { call } = service();
        assert.deepEqual(await call("POST", "/v1/base-checks", { token: pr(), body: ask }), {
            status: 200,
            body: { dispatch: true },
        });
        for (const token of [pr({ run_id: "4011" }), pr({ run_attempt: "2" })]) {
            assert.deepEqual((await call("POST", "/v1/base-checks", { token, body: { ...ask, pr: 8 } })).body, {
                dispatch: false,
            });
        }
        const other = { ...ask, variant: "graphty-2|flags=off|selected" };
        assert.deepEqual((await call("POST", "/v1/base-checks", { token: pr(), body: other })).body, {
            dispatch: true,
        });
    });

    it("#7265: answers the run holding the claim dispatch again, so a re-sent ask keeps its check", async () => {
        const { call, rows } = service();
        for (let i = 0; i < 2; i++) {
            assert.deepEqual((await call("POST", "/v1/base-checks", { token: pr(), body: ask })).body, {
                dispatch: true,
            });
        }
        assert.deepEqual(rows("SELECT base, file, variant, pr, asked_at, run_id, attempt FROM base_check"), [
            { base: ask.base, file: ask.file, variant: ask.variant, pr: 7, asked_at: NOW, run_id: 4010, attempt: 1 },
        ]);
    });

    it("#7265: lets only the run holding the claim give it back, and the next ask dispatches", async () => {
        const { call } = service();
        await call("POST", "/v1/base-checks", { token: pr(), body: ask });
        const other = pr({ run_id: "4011" });
        assert.deepEqual((await call("DELETE", "/v1/base-checks", { token: other, body: ask })).body, {
            released: false,
        });
        assert.deepEqual((await call("POST", "/v1/base-checks", { token: other, body: ask })).body, {
            dispatch: false,
        });
        assert.deepEqual((await call("DELETE", "/v1/base-checks", { token: pr(), body: ask })).body, {
            released: true,
        });
        assert.deepEqual((await call("POST", "/v1/base-checks", { token: other, body: ask })).body, {
            dispatch: true,
        });
    });

    it("refuses master's runs, a local token and a malformed ask", async () => {
        const { call } = service();
        for (const token of [master("ci.yml"), LOCAL_TOKEN]) {
            assert.equal((await call("POST", "/v1/base-checks", { token, body: ask })).status, 403);
            assert.equal((await call("DELETE", "/v1/base-checks", { token, body: ask })).status, 403);
        }
        assert.equal((await call("POST", "/v1/base-checks", { token: pr(), body: { ...ask, base: "x" } })).status, 400);
        assert.equal((await call("POST", "/v1/base-checks", { token: pr(), body: { ...ask, file: "" } })).status, 400);
    });
});

describe("POST /v1/sites", () => {
    const SHA = "a".repeat(40);
    const deployPages = (claims = {}) =>
        oidc({
            event_name: "workflow_run",
            ref: "refs/heads/master",
            job_workflow_ref: `${REPO}/.github/workflows/deploy-pages.yml@refs/heads/master`,
            ...claims,
        });

    it("records master's deploy-pages.yml site once, and the candidate pick lists it", async () => {
        const { call, rows } = service();
        assert.deepEqual(await call("POST", "/v1/sites", { token: deployPages(), body: { sha: SHA } }), {
            status: 200,
            body: { stored: true, sha: SHA },
        });
        const again = await call("POST", "/v1/sites", { token: deployPages(), body: { sha: SHA } });
        assert.deepEqual(again.body, { stored: false, sha: SHA });
        assert.deepEqual(rows("SELECT sha, built_at, run_id FROM site"), [{ sha: SHA, built_at: NOW, run_id: 4010 }]);
        assert.deepEqual((await call("GET", "/v1/candidate", { token: LOCAL_TOKEN })).body.candidate, {
            sha: SHA,
            builtAt: NOW,
        });
    });

    it("refuses every other writer, a short sha, and test records from deploy-pages.yml", async () => {
        const { call, rows } = service();
        const branch = deployPages({
            ref: "refs/heads/x",
            job_workflow_ref: `${REPO}/.github/workflows/deploy-pages.yml@refs/heads/x`,
        });
        const siteRepo = oidc({ repository: "graphty-org/graphty-site", repository_id: "1429353022" });
        for (const token of [branch, master("ci.yml"), pr(), siteRepo, LOCAL_TOKEN]) {
            assert.equal((await call("POST", "/v1/sites", { token, body: { sha: SHA } })).status, 403);
        }
        assert.equal((await call("POST", "/v1/sites", { token: deployPages(), body: { sha: "abc" } })).status, 400);
        const id = "4010.1.site.0.1";
        assert.equal(
            (await call("POST", "/v1/invocations", { token: deployPages(), body: record({ id }) })).status,
            403,
        );
        assert.deepEqual(rows("SELECT * FROM site"), []);
    });
});

describe("flaky tests from master's records", () => {
    const X = "graphty-element/test/browser/x.test.ts";
    const passing = (id) => record({ id, sha: "base1", outcome: "passed", files: [[X, 42, 0, 0, 3000]], failures: [] });
    const failing = (id) => record({ id, sha: "base1" });

    it("quarantines a test two base runs on the same inputs disagree on, once, and takes its issue back", async () => {
        const { call, rows } = service();
        const token = master("base-check.yml");
        const first = await call("POST", "/v1/invocations", { token, body: failing("4010.1.base.r1.1") });
        assert.deepEqual(first.body.flaky, []);
        const second = await call("POST", "/v1/invocations", { token, body: passing("4010.1.base.r2.1") });
        assert.deepEqual(
            second.body.flaky.map((t) => [t.family, t.file, t.name, t.had]),
            [["graphty-element-browser", X, "camera > zooms", null]],
        );
        assert.match(second.body.flaky[0].proof, /4010\.1\.base\.r1\.1 failed it, 4010\.1\.base\.r2\.1 passed it/);
        // #7265: the client re-sends a record whose answer was lost; the re-post stores nothing and names it again
        const resent = await call("POST", "/v1/invocations", { token, body: passing("4010.1.base.r2.1") });
        assert.deepEqual([resent.body.stored, resent.body.flaky.map((t) => t.name)], [false, ["camera > zooms"]]);
        // a third repeat, before any issue was posted back, names the test again without a second entry
        const third = await call("POST", "/v1/invocations", { token, body: failing("4010.1.base.r3.1") });
        assert.deepEqual(
            third.body.flaky.map((t) => t.name),
            ["camera > zooms"],
        );
        assert.equal(rows("SELECT * FROM quarantine").length, 1);

        const { signature } = second.body.flaky[0];
        const back = {
            signature,
            kind: "flaky",
            number: 77,
            family: "graphty-element-browser",
            file: X,
            name: "camera > zooms",
        };
        assert.equal((await call("POST", "/v1/issues", { token: pr(), body: back })).status, 403);
        assert.equal((await call("POST", "/v1/issues", { token, body: { ...back, number: 77.5 } })).status, 400);
        assert.equal((await call("POST", "/v1/issues", { token, body: back })).status, 200);
        assert.deepEqual(rows("SELECT issue FROM quarantine"), [{ issue: 77 }]);
        assert.deepEqual(rows("SELECT number, kind FROM tracked_issue"), [{ number: 77, kind: "flaky" }]);
        // with its issue filed, another failing repeat proves nothing new
        const fourth = await call("POST", "/v1/invocations", { token, body: failing("4010.1.base.r4.1") });
        assert.deepEqual(fourth.body.flaky, []);
        assert.equal(rows("SELECT * FROM quarantine").length, 1);
        const res = await plan(call, { variants: BROWSER, inputs: "k1" });
        assert.deepEqual(
            res.body.quarantine.map((q) => [q.name, q.issue]),
            [["camera > zooms", 77]],
        );
    });

    it("names the issues in force to the master job, and a closed one ends its entry so the next proof files again", async () => {
        const { call, rows } = service();
        const token = master("base-check.yml");
        await call("POST", "/v1/invocations", { token, body: failing("4010.1.base.q1.1") });
        const proved = await call("POST", "/v1/invocations", { token, body: passing("4010.1.base.q2.1") });
        const [t] = proved.body.flaky;
        const back = {
            signature: t.signature,
            kind: "flaky",
            number: 78,
            family: t.family,
            file: t.file,
            name: t.name,
        };
        await call("POST", "/v1/issues", { token, body: back });
        const next = await call("POST", "/v1/invocations", { token, body: passing("4010.1.base.q3.1") });
        assert.deepEqual(next.body.tracked, [78]);
        const closed = { number: 78, state: "closed" };
        assert.equal((await call("POST", "/v1/issues", { token: pr(), body: closed })).status, 403);
        assert.equal((await call("POST", "/v1/issues", { token, body: closed })).status, 200);
        assert.deepEqual(rows("SELECT left_why FROM quarantine"), [{ left_why: "issue #78 closed" }]);
        assert.deepEqual(rows("SELECT state FROM tracked_issue"), [{ state: "closed" }]);
        assert.deepEqual((await plan(call, { variants: BROWSER, inputs: "k1" })).body.quarantine, []);
        rows("UPDATE quarantine SET since = since - 60000 RETURNING 1"); // the store's clock is fixed here
        // the fix did not hold: the next flip is a new entry, named for an issue, with the closed one as `had`
        const again = await call("POST", "/v1/invocations", { token, body: failing("4010.1.base.q4.1") });
        assert.deepEqual(
            again.body.flaky.map((f) => [f.name, f.had]),
            [["camera > zooms", 78]],
        );
        assert.equal(rows("SELECT * FROM quarantine WHERE left_at IS NULL").length, 1);
    });

    it("leaves tracked out of the answer, and logs why, when the tracked-issue lookup fails", async (t) => {
        const { call, env } = service();
        const prepare = env.DB.prepare.bind(env.DB);
        env.DB.prepare = (sql) => {
            if (sql.startsWith("SELECT DISTINCT issue FROM quarantine")) throw new Error("D1 is down");
            return prepare(sql);
        };
        const log = t.mock.method(console, "log", () => {});
        const res = await call("POST", "/v1/invocations", {
            token: master("base-check.yml"),
            body: passing("4010.1.base.t1.1"),
        });
        assert.deepEqual(res.body, { stored: true, kind: "base", flaky: [] });
        assert.deepEqual(
            log.mock.calls.map((c) => c.arguments[0]),
            ["trackedIssues 4010.1.base.t1.1: D1 is down"],
        );
    });

    it("names a test again when it flips after 20 passes took it out of the quarantine", async () => {
        const { call, rows } = service();
        const token = master("base-check.yml");
        await call("POST", "/v1/invocations", { token, body: failing("4010.1.base.p1.1") });
        const [t] = (await call("POST", "/v1/invocations", { token, body: passing("4010.1.base.p2.1") })).body.flaky;
        const back = {
            signature: t.signature,
            kind: "flaky",
            number: 79,
            family: t.family,
            file: t.file,
            name: t.name,
        };
        await call("POST", "/v1/issues", { token, body: back });
        const at = (id, sha, startedAt, base) => ({ token, body: { ...base(id), sha, startedAt } });
        const run = (id, sha, startedAt, outcome) =>
            call("POST", "/v1/invocations", at(id, sha, startedAt, outcome === "passed" ? passing : failing));
        for (let i = 1; i <= 20; i++) await run(`4010.1.base.pass${i}.1`, `pass${i}`, NOW + i, "passed");
        assert.deepEqual((await plan(call, { variants: BROWSER, inputs: "k1" })).body.quarantine, []);
        rows("UPDATE quarantine SET since = since - 60000 RETURNING 1"); // the store's clock is fixed here
        await run("4010.1.base.f.1", "flip", NOW + 100, "failed");
        const again = await run("4010.1.base.g.1", "flip", NOW + 101, "passed");
        assert.deepEqual(
            again.body.flaky.map((f) => [f.name, f.had]),
            [["camera > zooms", 79]],
        );
        assert.deepEqual(rows("SELECT left_why FROM quarantine WHERE left_at IS NOT NULL"), [
            { left_why: "20 passes since its last failure" },
        ]);
    });

    it("files two timeouts in one file as two issues, so closing one leaves the other quarantined", async () => {
        const { call, rows } = service();
        const token = master("base-check.yml");
        const timeout = (name) => ({ file: X, name, message: "Error: Test timed out in 5000ms." });
        const failures = [timeout("camera > zooms"), timeout("camera > pans")];
        await call("POST", "/v1/invocations", {
            token,
            body: record({ id: "4010.1.base.t1.1", sha: "base1", failures }),
        });
        const proved = await call("POST", "/v1/invocations", { token, body: passing("4010.1.base.t2.1") });
        const flaky = proved.body.flaky;
        assert.equal(flaky.length, 2);
        assert.notEqual(flaky[0].signature, flaky[1].signature);
        for (const [i, t] of flaky.entries()) {
            const back = {
                signature: t.signature,
                kind: "flaky",
                number: 81 + i,
                family: t.family,
                file: t.file,
                name: t.name,
            };
            assert.equal((await call("POST", "/v1/issues", { token, body: back })).status, 200);
        }
        assert.equal(rows("SELECT * FROM tracked_issue").length, 2);
        await call("POST", "/v1/issues", { token, body: { number: 81, state: "closed" } });
        assert.deepEqual(rows("SELECT name, issue FROM quarantine WHERE left_at IS NULL"), [
            { name: flaky[1].name, issue: 82 },
        ]);
    });

    it("never quarantines from a pull request's records, other inputs, another skip count or a GPU family", async () => {
        const { call, rows } = service();
        const token = master("ci.yml");
        await call("POST", "/v1/invocations", { token: pr(), body: record({ id: "4010.1.pr.1" }) });
        const prPass = { ...passing("4010.1.pr.2"), sha: "merge7" };
        assert.deepEqual((await call("POST", "/v1/invocations", { token: pr(), body: prPass })).body.flaky, []);
        await call("POST", "/v1/invocations", { token, body: failing("4010.1.full.1") });
        const other = { ...passing("4010.1.full.2"), inputs: "other" };
        assert.deepEqual((await call("POST", "/v1/invocations", { token, body: other })).body.flaky, []);
        const skipped = { ...passing("4010.1.full.3"), files: [[X, 41, 0, 1, 3000]] };
        assert.deepEqual((await call("POST", "/v1/invocations", { token, body: skipped })).body.flaky, []);
        // a file that did not load (no test passed) is not a pass of the test
        const unloaded = { ...passing("4010.1.full.4"), files: [[X, 0, 1, 0, 30]], failures: [] };
        assert.deepEqual((await call("POST", "/v1/invocations", { token, body: unloaded })).body.flaky, []);
        // nor one cut short after some of its tests passed
        const cut = { ...passing("4010.1.full.5"), files: [[X, 3, 0, 0, 300]], failures: [] };
        assert.deepEqual((await call("POST", "/v1/invocations", { token, body: cut })).body.flaky, []);
        const gpu = { variant: "webgpu-graph-algorithms-node|flags=off|whole" };
        await call("POST", "/v1/invocations", { token, body: { ...failing("4010.1.gpu.1"), ...gpu } });
        const gpuPass = { ...passing("4010.1.gpu.2"), ...gpu };
        assert.deepEqual((await call("POST", "/v1/invocations", { token, body: gpuPass })).body.flaky, []);
        // nor a style fidelity slice: a sample judged differently on the same inputs is a determinism defect (#4270)
        const fidelity = { variant: "graphty-element-fidelity|flags=off|whole" };
        await call("POST", "/v1/invocations", { token, body: { ...failing("4010.1.fid.1"), ...fidelity } });
        const fidelityPass = { ...passing("4010.1.fid.2"), ...fidelity };
        assert.deepEqual((await call("POST", "/v1/invocations", { token, body: fidelityPass })).body.flaky, []);
        assert.equal(rows("SELECT * FROM quarantine").length, 0);
    });

    it("keeps the record's failure text over the live reporter's, so its key matches every other record's", async () => {
        const { call, rows } = service();
        const token = master("ci.yml");
        const live = {
            file: X,
            name: "camera > zooms",
            message: "expected 2 to be 3\nAssertionError: expected 2 to be 3",
        };
        await call("POST", "/v1/failures", { token, body: { invocation: "4010.1.full.1", failures: [live] } });
        await call("POST", "/v1/invocations", { token, body: failing("4010.1.full.1") });
        const want = failureHashes("AssertionError: expected 2 to be 3", X);
        assert.deepEqual(rows("SELECT key, signature FROM failure"), [{ key: want.key, signature: want.signature }]);
    });

    it("names a signature's earlier issue so the job comments on it instead of filing another", async () => {
        const { call, env, rows } = service();
        const token = master("release.yml");
        const sig = failureHashes("AssertionError: expected 2 to be 3", X).signature;
        env.DB.sqlite.prepare(`INSERT INTO tracked_issue VALUES ('${sig}', 'flaky', 12, 'closed', 0, 0)`).run();
        await call("POST", "/v1/invocations", { token, body: failing("4010.1.full.1") });
        const res = await call("POST", "/v1/invocations", { token, body: passing("4010.1.full.2") });
        assert.deepEqual(
            res.body.flaky.map((t) => t.had),
            [12],
        );
        assert.equal(
            (await call("POST", "/v1/issues", { token, body: { signature: sig, kind: "x", number: 1 } })).status,
            400,
        );
        // an issue of the other kind for the signature does not overwrite the tracked flaky one
        await call("POST", "/v1/issues", { token, body: { signature: sig, kind: "failing-on-master", number: 20 } });
        assert.deepEqual(rows(`SELECT kind, number FROM tracked_issue WHERE signature = '${sig}'`), [
            { kind: "flaky", number: 12 },
        ]);
    });
});

describe("GET /v1/candidate", () => {
    it("picks master's newest commit with a site and says whether it is judged", async () => {
        const { call, env } = service();
        const s = seed(env);
        assert.deepEqual((await call("GET", "/v1/candidate", { token: LOCAL_TOKEN })).body, {
            candidate: null,
            judged: null,
            recent: [],
            sites: [],
            hold: null,
        });
        s.site("c1", NOW - 2 * HOUR);
        s.site("c2", NOW - HOUR);
        assert.deepEqual((await call("GET", "/v1/candidate", { token: LOCAL_TOKEN })).body, {
            candidate: { sha: "c2", builtAt: NOW - HOUR },
            judged: null,
            recent: [],
            sites: ["c2", "c1"],
            hold: null,
        });
        s.verdict("c1", "red", NOW - 40 * DAY);
        s.verdict("c1", "green-images", NOW - 20);
        s.verdict("c2", "green-clean", NOW - 10);
        const { judged, recent } = (await call("GET", "/v1/candidate", { token: LOCAL_TOKEN })).body;
        assert.deepEqual([judged.sha, judged.state], ["c2", "green-clean"]);
        assert.deepEqual(
            recent.map((v) => [v.sha, v.state]),
            [
                ["c2", "green-clean"],
                ["c1", "green-images"],
            ],
            "each commit's latest verdict of the last 30 days, newest first",
        );
    });
});

describe("POST /v1/verdicts", () => {
    it("takes a verdict only from master's release.yml, under its own run", async () => {
        const { call, env } = service();
        const body = { sha: "c9", state: "red", lane: "ci", issue: 12 };
        const post = (token, b = body) => call("POST", "/v1/verdicts", { token, body: b });
        assert.deepEqual((await post(master("release.yml"))).body, { stored: true });
        assert.deepEqual((await post(master("release.yml"))).body, { stored: false }, "a repeated post stores nothing");
        for (const token of [master("ci.yml"), master("bisect.yml"), pr(), LOCAL_TOKEN]) {
            assert.equal((await post(token)).status, 403);
        }
        assert.equal((await post(master("release.yml"), { ...body, state: "maybe" })).status, 400);
        // the promotion after the owner's screenshot approval records its outcome on the tested head
        // and attempt 1's red that waits for its same-commit re-run (tools/full-run.mjs)
        for (const state of ["approved", "rejected", "deferred"]) {
            assert.deepEqual((await post(master("release.yml"), { sha: `c-${state}`, state })).body, { stored: true });
        }
        assert.equal((await post(master("release.yml"), { ...body, issue: "12" })).status, 400);
        const [v] = env.DB.sqlite
            .prepare("SELECT run_id, attempt, sha, state, lane, issue FROM verdict WHERE sha = ?")
            .all("c9");
        assert.deepEqual({ ...v }, { run_id: 4010, attempt: 1, sha: "c9", state: "red", lane: "ci", issue: 12 });
        const { judged } = (await call("GET", "/v1/candidate", { token: LOCAL_TOKEN })).body;
        assert.equal(judged, null, "a verdict without a site is no candidate");
    });
});

describe("POST /v1/hold", () => {
    const C = "c".repeat(40);
    const H = "d".repeat(40);
    const N = "e".repeat(40);
    it("holds one candidate from master's release.yml, moves its head, and clears it", async () => {
        const { call } = service();
        const post = (body, token = master("release.yml")) => call("POST", "/v1/hold", { token, body });
        const hold = async () => (await call("GET", "/v1/candidate", { token: LOCAL_TOKEN })).body.hold;
        for (const token of [master("ci.yml"), pr(), LOCAL_TOKEN]) {
            assert.equal((await post({ base: C, head: C }, token)).status, 403);
        }
        assert.equal((await post({ base: "c1", head: C })).status, 400, "a short sha");
        assert.deepEqual((await post({ base: C, head: C, issue: 41 })).body, { held: true });
        assert.deepEqual(await hold(), { base: C, head: C, issue: 41, at: NOW });
        assert.equal((await post({ base: N, head: N })).status, 409, "a second base never replaces the hold");
        assert.deepEqual((await post({ base: C, head: H, issue: 41 })).body, { held: true }, "a fix moves its head");
        assert.equal((await hold()).head, H);
        assert.deepEqual((await post({ clear: true })).body, { cleared: true });
        assert.equal(await hold(), null);
        assert.deepEqual((await post({ base: N, head: N })).body, { held: true }, "once cleared, a new base holds");
    });
    it("lets release-rerun.yml hold a red run it does not re-run, and no other lane", async () => {
        const { call } = service();
        const post = (token) => call("POST", "/v1/hold", { token, body: { base: C, head: C, issue: 7 } });
        assert.equal((await post(master("gpu.yml"))).status, 403);
        assert.equal((await call("GET", "/v1/candidate", { token: master("release-rerun.yml") })).status, 200);
        assert.deepEqual((await post(master("release-rerun.yml"))).body, { held: true });
    });
    it("lets nightly-abandon.yml clear only the hold it names and record its head rejected", async () => {
        const { call } = service();
        const post = (body, token = master("nightly-abandon.yml")) => call("POST", "/v1/hold", { token, body });
        await post({ base: C, head: H, issue: 7 }, master("release.yml"));
        assert.equal((await post({ base: N, head: N })).status, 403, "it never holds");
        assert.equal((await post({ clear: true })).status, 400, "it names the hold it ends");
        assert.deepEqual((await post({ clear: true, base: C, head: C })).body, { cleared: false }, "a moved head");
        assert.deepEqual((await post({ clear: true, base: C, head: H })).body, { cleared: true });
        const verdict = (state) =>
            call("POST", "/v1/verdicts", { token: master("nightly-abandon.yml"), body: { sha: H, state } });
        assert.equal((await verdict("green-clean")).status, 403);
        assert.deepEqual((await verdict("rejected")).body, { stored: true });
    });
    it("offers only the held head, once it is green-images, and reports nightly as held", async () => {
        const { call, env } = service();
        const s = seed(env);
        s.site("c1", NOW - 40 * HOUR);
        s.verdict("c1", "green-images", NOW - 39 * HOUR);
        s.site(C, NOW - 30 * HOUR);
        s.verdict(C, "red", NOW - 29 * HOUR, { lane: "ci", issue: 5 });
        await call("POST", "/v1/hold", { token: master("release.yml"), body: { base: C, head: C, issue: 6 } });
        const state = async () => (await call("GET", "/v1/release-state", { token: master("ci.yml") })).body;
        let st = await state();
        assert.equal(st.offered, null, "an older green-images run is not offered while a red candidate is held");
        assert.equal(st.blocking, "held");
        assert.equal(st.hold.base, C);
        s.verdict(C, "green-images", NOW - HOUR);
        st = await state();
        assert.equal(st.offered.sha, C);
    });
});

describe("POST /v1/channel-moves", () => {
    const C = "c".repeat(40);
    const V = "d".repeat(40);
    const body = {
        channel: "nightly",
        sha: C,
        versionCommit: V,
        siteSha256: "1".repeat(64),
        channelSha256: "2".repeat(64),
    };
    it("records master's release.yml nightly promotion once a run, and nightly's age restarts from it", async () => {
        const { call, env, rows } = service();
        const s = seed(env);
        s.site(C, NOW - 30 * HOUR);
        const post = (token, b = body) => call("POST", "/v1/channel-moves", { token, body: b });
        assert.deepEqual((await post(master("release.yml"))).body, { stored: true });
        // a re-run of the site job re-packs channel.json: its new hash replaces the run's row
        assert.deepEqual(
            (await post(master("release.yml"), { ...body, channelSha256: "3".repeat(64) })).body,
            { stored: true, replaced: true },
            "a re-run of the job replaces that run's row",
        );
        assert.deepEqual(
            rows("SELECT channel, sha, at, version_commit, site_sha256, channel_sha256, run_id FROM channel_move"),
            [
                {
                    channel: "nightly",
                    sha: C,
                    at: NOW,
                    version_commit: V,
                    site_sha256: "1".repeat(64),
                    channel_sha256: "3".repeat(64),
                    run_id: 4010,
                },
            ],
        );
        const st = (await call("GET", "/v1/release-state", { token: LOCAL_TOKEN })).body;
        assert.deepEqual([st.nightly.sha, st.ageNightlyMs, st.blocking], [C, 0, null]);
    });
    it("records the promotion from the nightly-site.yml job release.yml calls (#5135: run 40900642303 got 403)", async () => {
        const { call, rows } = service();
        // the site job's token as release.yml's call of nightly-site.yml mints it
        const site = oidc({
            event_name: "workflow_dispatch",
            ref: "refs/heads/master",
            workflow_ref: `${REPO}/.github/workflows/release.yml@refs/heads/master`,
            job_workflow_ref: `${REPO}/.github/workflows/nightly-site.yml@refs/heads/master`,
        });
        assert.deepEqual((await call("POST", "/v1/channel-moves", { token: site, body })).body, { stored: true });
        assert.equal(rows("SELECT sha FROM channel_move")[0].sha, C);
        // and nothing else: it writes no test records
        const inv = { id: "4010.1.test.x.1", sha: C, shard: "x", group: "x", outcome: "passed" };
        assert.equal((await call("POST", "/v1/invocations", { token: site, body: inv })).status, 403);
    });
    it("refuses every other writer and a malformed record", async () => {
        const { call, rows } = service();
        const post = (token, b = body) => call("POST", "/v1/channel-moves", { token, body: b });
        for (const token of [master("ci.yml"), master("bisect.yml"), pr(), LOCAL_TOKEN]) {
            assert.equal((await post(token)).status, 403);
        }
        for (const bad of [
            { channel: "production" },
            { sha: "abc" },
            { versionCommit: "v" },
            { siteSha256: "x" },
            { channelSha256: undefined },
        ]) {
            assert.equal((await post(master("release.yml"), { ...body, ...bad })).status, 400, JSON.stringify(bad));
        }
        assert.deepEqual(rows("SELECT * FROM channel_move"), []);
    });
});

describe("GET /v1/site (promote.yml's record of a nightly, #4495)", () => {
    const C = "c".repeat(40);
    const move = (over = {}) => ({
        channel: "nightly",
        sha: C,
        versionCommit: "d".repeat(40),
        siteSha256: "1".repeat(64),
        channelSha256: "2".repeat(64),
        ...over,
    });
    it("answers the newest nightly move of the commit with its latest verdict", async () => {
        const { call, env } = service();
        const s = seed(env);
        s.verdict(C, "green-images", NOW - 2 * HOUR);
        s.verdict(C, "approved", NOW - HOUR);
        s.nightly(C, NOW - 3 * DAY); // an older move of the same commit (a rollback and a re-promotion)
        await call("POST", "/v1/channel-moves", { token: master("release.yml"), body: move() });
        const res = await call("GET", `/v1/site?sha=${C}`, { token: LOCAL_TOKEN });
        assert.equal(res.status, 200);
        assert.deepEqual(res.body, {
            sha: C,
            versionCommit: "d".repeat(40),
            siteSha256: "1".repeat(64),
            channelSha256: "2".repeat(64),
            movedAt: NOW,
            verdict: "approved",
        });
    });
    it("is 404 for a commit nightly never moved to, 400 for a malformed sha, 401 without a credential", async () => {
        const { call } = service();
        const missing = await call("GET", `/v1/site?sha=${C}`, { token: LOCAL_TOKEN });
        assert.deepEqual([missing.status, missing.body.error], [404, `no nightly channel move of ${C}`]);
        assert.equal((await call("GET", "/v1/site?sha=abc", { token: LOCAL_TOKEN })).status, 400);
        assert.equal((await call("GET", `/v1/site?sha=${C}`)).status, 401);
    });
    it("answers master's promote.yml, which writes nothing, and refuses any other workflow (#6820)", async () => {
        const { call } = service();
        await call("POST", "/v1/channel-moves", { token: master("release.yml"), body: move() });
        const promote = master("promote.yml");
        assert.equal((await call("GET", `/v1/site?sha=${C}`, { token: promote })).status, 200);
        const writes = [
            "POST /v1/hold",
            "POST /v1/verdicts",
            "POST /v1/invocations",
            "POST /v1/failures",
            "POST /v1/durations",
            "POST /v1/issues",
            "POST /v1/sites",
            "POST /v1/base-checks",
            "DELETE /v1/base-checks",
            "POST /v1/channel-moves",
            "POST /v1/story-captures",
            "POST /v1/story-reach",
            "PUT /v1/durations/tests/browser",
        ];
        for (const route of writes) {
            const [method, path] = route.split(" ");
            const body = { rows: [], sha: C, channel: "nightly" };
            assert.equal((await call(method, path, { token: promote, body })).status, 403, route);
        }
        const elsewhere = oidc({
            event_name: "workflow_dispatch",
            ref: "refs/heads/feature",
            job_workflow_ref: `${REPO}/.github/workflows/promote.yml@refs/heads/feature`,
        });
        for (const token of [master("other.yml"), elsewhere]) {
            assert.equal((await call("GET", `/v1/site?sha=${C}`, { token })).status, 403);
        }
    });
});

describe("GET /v1/failures", () => {
    it("lists a run's failing tests by shard, and those master saw fail before the good commit", async () => {
        const { call, env } = service();
        const s = seed(env);
        s.site("good", NOW - 10 * HOUR);
        s.inv("3001.1.test.graphty-element-browser-2.1", { at: NOW - HOUR, outcome: "failed" });
        s.inv("3001.1.test.graphty-element-browser-2.2", { at: NOW - HOUR, outcome: "failed" });
        s.fail("3001.1.test.graphty-element-browser-2.1", { name: "old > flake" });
        s.fail("3001.1.test.graphty-element-browser-2.2", { name: "old > flake" });
        s.fail("3001.1.test.graphty-element-browser-2.1", { name: "new > break" });
        s.inv("30011.1.test.layout.1", { at: NOW - HOUR, outcome: "failed" });
        s.fail("30011.1.test.layout.1", { file: "layout/x.test.ts", name: "another run" });
        s.inv("2000.1.test.graphty-element-browser-2.1", { at: NOW - 20 * HOUR, outcome: "failed" });
        s.fail("2000.1.test.graphty-element-browser-2.1", { name: "old > flake" });
        // a failure long before the good commit excuses nothing
        s.inv("1000.1.test.graphty-element-browser-2.1", { at: NOW - 30 * DAY, outcome: "failed" });
        s.fail("1000.1.test.graphty-element-browser-2.1", { name: "new > break" });
        s.inv("local.1.h.2.graphty-element-browser-2", { kind: "local", at: NOW - 20 * HOUR, outcome: "failed" });
        s.fail("local.1.h.2.graphty-element-browser-2", { name: "new > break" });
        const read = async (q) => (await call("GET", `/v1/failures?${q}`, { token: LOCAL_TOKEN })).body;
        const shard = "graphty-element-browser-2";
        assert.deepEqual(await read("run=3001&good=good"), {
            tests: [
                { shard, file: X, name: "new > break" },
                { shard, file: X, name: "old > flake" },
            ],
            failedBefore: [`${shard}: ${X} > old > flake`],
        });
        assert.deepEqual((await read("run=3001")).failedBefore, [], "no good commit: nothing is known before it");
        assert.equal((await call("GET", "/v1/failures?run=30%25", { token: LOCAL_TOKEN })).status, 400);
    });
});

describe("GET /v1/release-state", () => {
    const state = async (call) => (await call("GET", "/v1/release-state", { token: master("ci.yml") })).body;
    it("names the open red, the frozen candidate, due resumes and nightly's age", async () => {
        const { call, env } = service();
        const s = seed(env);
        s.site("n", NOW - 50 * HOUR);
        s.nightly("n", NOW - 49 * HOUR);
        s.site("c1", NOW - 40 * HOUR);
        s.verdict("c1", "green-images", NOW - 39 * HOUR);
        s.site("c2", NOW - 30 * HOUR);
        s.verdict("c2", "green-images", NOW - 29 * HOUR);
        s.site("c3", NOW - 2 * HOUR);
        s.verdict("c3", "red", NOW - HOUR, { lane: "ci", issue: 77 });
        let st = await state(call);
        assert.deepEqual([st.red.sha, st.red.lane, st.red.issue], ["c3", "ci", 77]);
        assert.equal(st.offered.sha, "c1", "the oldest waiting candidate stays offered");
        assert.deepEqual(st.approved, []);
        assert.equal(st.ageNightlyMs, 40 * HOUR, "from the first site built after nightly's");
        assert.equal(st.blocking, "red");

        s.verdict("c1", "approved", NOW - 30 * 60_000);
        s.site("c4", NOW - 20 * 60_000);
        s.verdict("c4", "green-images", NOW - 10 * 60_000);
        st = await state(call);
        assert.equal(st.red, null, "a later verdict closes the red");
        assert.deepEqual(
            st.approved.map((a) => a.sha),
            ["c1"],
        );
        assert.equal(st.offered.sha, "c2");
        assert.equal(st.blocking, "waiting-for-screenshots");

        s.nightly("c4", NOW - 60_000);
        st = await state(call);
        assert.deepEqual([st.nightly.sha, st.ageNightlyMs, st.blocking], ["c4", 0, null]);
        assert.deepEqual(st.approved, [], "an approved candidate older than nightly promotes nothing");
    });
    it("takes a promotion's version merge, which inherited nightly's verdict, for nightly itself", async () => {
        const { call, env } = service();
        const s = seed(env);
        const n = "a".repeat(40);
        s.site(n, NOW - 50 * HOUR);
        s.nightly(n, NOW - 49 * HOUR);
        s.site("m1", NOW - 48 * HOUR);
        s.verdict("m1", "green-clean", NOW - 47 * HOUR, { lane: "inherited from aaaaaaa" });
        assert.deepEqual([(await state(call)).ageNightlyMs, (await state(call)).blocking], [0, null]);
        // a merge of approval records with the same baselines tree inherits from the version merge: still nightly
        const m1 = "b".repeat(40);
        s.site(m1, NOW - 46 * HOUR);
        s.verdict(m1, "green-clean", NOW - 45 * HOUR, { lane: "inherited from aaaaaaa" });
        s.site("y", NOW - 44 * HOUR);
        s.verdict("y", "green-clean", NOW - 43 * HOUR, { lane: "inherited from bbbbbbb" });
        assert.equal((await state(call)).ageNightlyMs, 0, "the inherited chain leads to nightly");
        s.site("z", NOW - 42 * HOUR);
        s.verdict("z", "green-clean", NOW - 41 * HOUR, { lane: "inherited from ccccccc" });
        assert.equal((await state(call)).ageNightlyMs, 42 * HOUR, "a chain that does not reach nightly waits, from z");
    });
    it("waits on an approved-baselines merge after nightly, which the full run judged itself and did not promote", async () => {
        const { call, env } = service();
        const s = seed(env);
        const n = "e".repeat(40);
        s.site(n, NOW - 50 * HOUR);
        s.nightly(n, NOW - 49 * HOUR);
        // full-run.mjs pick never inherits across a visual-baselines change, so the merge has a verdict of its own
        s.site("ap", NOW - 48 * HOUR);
        s.verdict("ap", "green-clean", NOW - 40 * HOUR, { lane: "" });
        assert.equal((await state(call)).ageNightlyMs, 48 * HOUR, "the approved baselines are not on nightly");
    });
    it("counts nightly's age from the first site after it, so a quiet master is no stall", async () => {
        const { call, env } = service();
        const s = seed(env);
        s.site("n", NOW - 72 * HOUR);
        s.nightly("n", NOW - 72 * HOUR);
        s.site("c1", NOW - HOUR);
        assert.equal((await state(call)).ageNightlyMs, HOUR);
    });
    it("does not start nightly's clock at a promotion's own version merge", async () => {
        const { call, env } = service();
        const s = seed(env);
        const n = "d".repeat(40);
        s.site(n, NOW - 73 * HOUR);
        s.nightly(n, NOW - 73 * HOUR);
        s.site("m", NOW - 72 * HOUR);
        s.verdict("m", "green-clean", NOW - 71 * HOUR, { lane: "inherited from ddddddd" });
        s.site("x", NOW - HOUR);
        assert.equal((await state(call)).ageNightlyMs, HOUR, "a quiet weekend after a versioned promotion");
    });
    it("counts nightly's age from its move when nightly has no site row", async () => {
        const { call, env } = service();
        const s = seed(env);
        s.site("old", NOW - 30 * DAY);
        s.nightly("x", NOW - 2 * HOUR);
        assert.equal((await state(call)).ageNightlyMs, 0, "nothing built since the move");
        s.site("y", NOW - HOUR);
        assert.equal((await state(call)).ageNightlyMs, HOUR, "from the first site after the move");
    });
    it("counts the commits built while nightly's promotion ran when nightly has no site row", async () => {
        const { call, env } = service();
        const s = seed(env);
        s.site("during", NOW - 30 * HOUR);
        s.nightly("x", NOW - 27 * HOUR);
        const st = await state(call);
        assert.equal(st.ageNightlyMs, 30 * HOUR, "a commit merged during the promotion is one nightly lacks");
    });
    it("gives no nightly age while nightly has never moved", async () => {
        const { call, env } = service();
        const s = seed(env);
        s.site("c1", NOW - 30 * HOUR);
        s.site("c2", NOW - HOUR);
        const st = await state(call);
        assert.deepEqual([st.nightly, st.ageNightlyMs, st.blocking], [null, null, "unjudged"]);
    });
});

describe("POST /v1/durations trend", () => {
    const row = (ms) => ({ runId: 4010, attempt: 1, workflow: "ci.yml", job: "Build", ms, startedAt: NOW, sha: "new" });
    it("alarms on 1.3 times the 10 runs before and 60 s slower, naming the range", async () => {
        const { call, env } = service();
        const s = seed(env);
        for (let i = 0; i < 10; i++) s.duration(i, 240_000, NOW - DAY + i);
        for (let i = 10; i < 14; i++) s.duration(i, 900_000, NOW - DAY + i);
        s.duration(99, 900_000, NOW - 40 * DAY); // outside the window
        s.duration(98, 240_000, NOW - DAY, "pr"); // another kind
        const { body } = await call("POST", "/v1/durations", {
            token: master("ci.yml"),
            body: { rows: [row(900_000)] },
        });
        assert.deepEqual(body.trend, [
            { key: "job:ci.yml:Build", kind: "full", recent: 900, earlier: 240, alarm: true, range: "sha9..sha10" },
        ]);
    });
    it("alarms over a budget the poster sends, and not under it", async () => {
        const { call, env } = service();
        const s = seed(env);
        for (let i = 0; i < 4; i++) s.duration(i, 400_000, NOW - DAY + i);
        const post = (budgets) =>
            call("POST", "/v1/durations", { token: master("ci.yml"), body: { rows: [row(400_000)], budgets } });
        assert.equal((await post({ "job:ci.yml:Build": 360 })).body.trend[0].alarm, true);
        env.DB.sqlite.prepare("DELETE FROM duration WHERE run_id = 4010").run();
        const [t] = (await post({ "job:ci.yml:Build": 600 })).body.trend;
        assert.deepEqual([t.alarm, t.earlier], [false, null]);
    });
});

describe("POST /v1/durations lastSeen", () => {
    it("names each key's last sample and how many runs of its workflow and kind came after it", async () => {
        const { call, env } = service();
        const s = seed(env);
        // job "CI / visual (graphty)" ran in runs 1 and 2, then was removed; Build ran in every run
        for (let i = 1; i <= 12; i++) s.duration(i, 60_000, NOW - DAY + i);
        for (const i of [1, 2]) s.duration(i, 900_000, NOW - DAY + i, "full", "CI / visual (graphty)");
        s.duration(3, 900_000, NOW - DAY + 3, "pr", "CI / visual (graphty)"); // another kind
        const row = {
            runId: 4010,
            attempt: 1,
            workflow: "ci.yml",
            job: "Build",
            ms: 60_000,
            startedAt: NOW,
            sha: "new",
        };
        const { body } = await call("POST", "/v1/durations", { token: master("ci.yml"), body: { rows: [row] } });
        assert.deepEqual(body.lastSeen["job:ci.yml:CI / visual (graphty)"], {
            runId: 2,
            sha: "sha2",
            at: NOW - DAY + 2,
            runsSince: 11,
        });
        assert.equal(body.lastSeen["job:ci.yml:Build"].runsSince, 0);
    });
    it("reads the newest samples per key, a task's over every job that ran it, and leaves cancelled runs out", async () => {
        const { call, env } = service();
        const run = (sql, ...args) => env.DB.sqlite.prepare(sql).run(...args);
        const task = (runId, job, ms, conclusion = "success") =>
            run(
                "INSERT INTO duration (run_id, attempt, workflow, job, task, sha, kind, started_at, ms, conclusion) VALUES (?, 1, 'ci.yml', ?, 'pkg:build', ?, 'full', ?, ?, ?)",
                runId,
                job,
                `sha${runId}`,
                NOW - DAY + runId,
                ms,
                conclusion,
            );
        // job Build ran the task 40 times, slowing down at run 36; job Test runs it for the first time
        for (let i = 1; i <= 35; i++) task(i, "Build", 60_000);
        for (let i = 36; i <= 40; i++) task(i, "Build", 900_000);
        task(41, "Build", 60_000, "cancelled");
        const row = { runId: 4010, attempt: 1, workflow: "ci.yml", job: "Test", task: "pkg:build", ms: 900_000 };
        const { body } = await call("POST", "/v1/durations", {
            token: master("ci.yml"),
            body: { rows: [{ ...row, startedAt: NOW, sha: "new" }] },
        });
        assert.deepEqual(body.trend, [
            { key: "task:pkg:build", kind: "full", recent: 900, earlier: 60, alarm: true, range: "sha36..sha37" },
        ]);
        assert.deepEqual(body.lastSeen["task:pkg:build"], { runId: 4010, sha: "new", at: NOW, runsSince: 0 });
        const [{ n }] = env.DB.sqlite.prepare("SELECT count(*) AS n FROM duration_run WHERE run_id = 41").all();
        assert.equal(n, 0);
    });
    it("backfill.sql copies rows that predate the trigger in batches, to what the trigger would have kept", () => {
        const { sqlite } = d1();
        const migration = (name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8");
        const summaries = () => [
            sqlite.prepare("SELECT * FROM duration_last ORDER BY kind, workflow, job, step, task").all(),
            sqlite.prepare("SELECT * FROM duration_run ORDER BY kind, workflow, run_id").all(),
        ];
        const ins = sqlite.prepare("INSERT INTO duration VALUES (?, 1, 'ci.yml', ?, ?, '', ?, ?, ?, ?, ?)");
        const rows = (from, to) => {
            for (let r = from; r < to; r++) {
                for (const job of ["Build", "Test", "Lint"]) {
                    const conclusion = r % 7 ? "success" : "cancelled";
                    ins.run(r, job, r % 3 ? "s" : "", `sha${r}`, r % 4 ? "pr" : "full", NOW + r, 1000 + r, conclusion);
                }
            }
        };
        // what the trigger keeps when every row arrives through it
        rows(1, 30);
        const expected = summaries();
        // the same rows, but 1-19 predate the trigger and 20-29 arrive while the backfill runs
        sqlite.exec(
            "DELETE FROM duration; DELETE FROM duration_last; DELETE FROM duration_run; DROP TRIGGER duration_summary",
        );
        sqlite.exec("DELETE FROM duration_backfill");
        rows(1, 20);
        sqlite.exec(migration("0009_duration_summary.sql") + migration("0010_duration_backfill.sql"));
        // batches of 4 rows (and the rest of the run holding the 4th), not 50,000
        const batch = readFileSync(new URL("../backfill.sql", import.meta.url), "utf8").replace(
            "OFFSET 49999",
            "OFFSET 3",
        );
        let batches = 0;
        let finished = 0;
        while (!finished) {
            sqlite.exec(batch);
            ({ finished } = sqlite.prepare("SELECT done >= last AS finished FROM duration_backfill").get());
            if (++batches === 3) rows(20, 30);
            assert.ok(batches < 50);
        }
        assert.ok(batches > 3, `${batches} batches`);
        assert.deepEqual(summaries(), expected);
        // finished: another batch changes nothing
        sqlite.exec(batch);
        assert.deepEqual(summaries(), expected);
    });
});

describe("GET /v1/durations/medians", () => {
    it("answers master's median seconds per key over the last n runs of a kind, cancelled runs left out", async () => {
        const { call, env } = service();
        const s = seed(env);
        for (let i = 0; i < 12; i++) s.duration(i, (i < 2 ? 900 : 100 + i) * 1000, NOW - DAY + i);
        s.duration(50, 30_000, NOW - DAY, "pr");
        s.duration(51, 60_000, NOW - DAY, "full", "Lint");
        env.DB.sqlite.prepare("UPDATE duration SET conclusion = 'cancelled' WHERE run_id = 11").run();
        const { status, body } = await call("GET", "/v1/durations/medians?workflows=ci.yml&kind=full&n=4", {
            token: pr(),
        });
        assert.equal(status, 200);
        // runs 7 to 10 (107..110 s): 11 is canceled, 0 and 1 are older than the last 4
        assert.deepEqual(body, { "job:ci.yml:Build": 108.5, "job:ci.yml:Lint": 60 });
        assert.equal((await call("GET", "/v1/durations/medians?kind=full", { token: pr() })).status, 400);
        assert.equal((await call("GET", "/v1/durations/medians?workflows=ci.yml")).status, 401);
    });
});

describe("/v1/durations/tests/<name>", () => {
    const path = "/v1/durations/tests/graphty-element-browser-1";
    it("keeps a shard's history written by master's runs and answers it to any credential", async () => {
        const { call } = service();
        assert.deepEqual((await call("GET", path, { token: pr() })).body, {});
        const history = { "browser\u0000a.test.ts\u0000zooms": [120, 130] };
        assert.equal((await call("PUT", path, { token: master("ci.yml"), body: history })).status, 200);
        assert.deepEqual((await call("GET", path, { token: pr() })).body, history);
        const next = { "browser\u0000a.test.ts\u0000zooms": [130, 140] };
        await call("PUT", path, { token: master("release.yml"), body: next });
        assert.deepEqual((await call("GET", path, { token: pr() })).body, next);
    });
    it("refuses a pull request's or a local write, a bad name and a body that is not an object", async () => {
        const { call } = service();
        assert.equal((await call("PUT", path, { token: pr(), body: {} })).status, 403);
        assert.equal((await call("PUT", path, { token: LOCAL_TOKEN, body: {} })).status, 403);
        assert.equal((await call("PUT", path, { token: master("ci.yml"), body: [1] })).status, 400);
        assert.equal((await call("GET", "/v1/durations/tests/a%2Fb", { token: pr() })).status, 400);
        assert.equal((await call("DELETE", path, { token: master("ci.yml") })).status, 404);
    });
});

const UNSTABLE =
    "Error: visual-review: app--default is unstable (two renders drew different pictures): dark\n \u276F g/x.ts:1:1";

describe("failureHashes", () => {
    it("hashes every failure exactly as the test ledger does", () => {
        const samples = [
            ["\u001b[31mAssertionError: expected 2 to be 3\u001b[0m\n at p/a.test.ts:4:5", "p/a.test.ts", undefined],
            [
                "Error:\nTimeoutError: waited 5000ms\n    at /home/u/repo/.worktrees/w/p/b.test.ts:9:1",
                "p/b.test.ts",
                "/home/u/repo",
            ],
            ["boom 0123456789abcdef in /tmp/x/y\n<div>", "p/c.test.ts", undefined],
            ["Error: frame\n \u276F p/d.test.ts:3:7\n \u276F node_modules/x.js:1:1", "p/d.test.ts", undefined],
            [UNSTABLE, "g/src/A.stories.tsx", undefined],
            [UNSTABLE.replace(": dark", ": light"), "g/src/A.stories.tsx", undefined],
        ];
        for (const [text, file, main] of samples)
            assert.deepEqual(failureHashes(text, file, main), ledgerHashes(text, file, main));
    });

    it("records a story whose two renders disagreed as unstable, not as an ordinary failure", () => {
        assert.equal(failureHashes(UNSTABLE, "g/src/A.stories.tsx").status, "unstable");
        assert.equal(failureHashes("Error: visual-review: play threw", "g/src/A.stories.tsx").status, "fail");
    });

    it("files one issue for an unstable story whichever modes differed, one per story in a file", () => {
        const file = "g/src/A.stories.tsx";
        const dark = failureHashes(UNSTABLE, file);
        const light = failureHashes(UNSTABLE.replace(": dark", ": light"), file);
        assert.equal(dark.signature, light.signature);
        const key = (h, name) => issueKey(h.signature, h.status, name);
        assert.equal(key(dark, "Default"), key(light, "Default"));
        assert.notEqual(key(dark, "Default"), key(dark, "Other"));
    });
});

describe("story captures (design/visual-testing/early-capture.md, 4c)", () => {
    const X = "a".repeat(40);
    const TREE = "c".repeat(40);
    const DAY = 86_400_000;
    // master's story-slices.yml, dispatched on master; its own run id and attempt
    const slices = (claims = {}) =>
        oidc({
            event_name: "workflow_dispatch",
            ref: "refs/heads/master",
            sha: "f".repeat(40),
            job_workflow_ref: `${REPO}/.github/workflows/story-slices.yml@refs/heads/master`,
            ...claims,
        });
    // ci.yml's own push build of master commit `sha`
    const masterPush = (sha = X, claims = {}) =>
        oidc({
            event_name: "push",
            ref: "refs/heads/master",
            sha,
            workflow_ref: `${REPO}/.github/workflows/ci.yml@refs/heads/master`,
            job_workflow_ref: `${REPO}/.github/workflows/ci.yml@refs/heads/master`,
            ...claims,
        });
    const slice = (overrides = {}) => ({
        sha: X,
        baselinesTree: TREE,
        artifact: "visual-slice-graphty-element-0-1",
        captures: [
            {
                project: "graphty-element",
                story: "layout--ngraph",
                status: "unchanged",
                hash: "h1",
                baselineHash: "h1",
            },
            {
                project: "graphty-element",
                story: "styles--node",
                mode: "dark",
                status: "changed",
                hash: "h2",
                baselineHash: "h3",
            },
            { project: "graphty", story: "app--shell", status: "new", hash: "h4" },
        ],
        ...overrides,
    });

    it("stores a slice's rows under its own run and answers the newest capture of each story", async () => {
        const { call, rows } = service();
        assert.deepEqual(await call("POST", "/v1/story-captures", { token: slices(), body: slice() }), {
            status: 200,
            body: { stored: 3 },
        });
        const [row] = rows("SELECT * FROM story_capture WHERE story = 'styles--node'");
        assert.deepEqual(row, {
            project: "graphty-element",
            story: "styles--node",
            mode: "dark",
            sha: X,
            baselines_tree: TREE,
            run_id: 4010,
            attempt: 1,
            artifact: "visual-slice-graphty-element-0-1",
            status: "changed",
            hash: "h2",
            baseline_hash: "h3",
            at: NOW,
        });
        // a re-post of the same run attempt stores nothing again
        assert.deepEqual((await call("POST", "/v1/story-captures", { token: slices(), body: slice() })).body, {
            stored: 0,
        });
        // a later slice renders one story again, unchanged now: it replaces that story's answer, not the others
        const later = slice({
            sha: "b".repeat(40),
            captures: [
                {
                    project: "graphty-element",
                    story: "styles--node",
                    mode: "dark",
                    status: "unchanged",
                    hash: "h3",
                    baselineHash: "h3",
                },
            ],
        });
        const token = slices({ run_id: "4020" });
        await call("POST", "/v1/story-captures", { token, body: later, now: NOW + 60_000 });
        const { status, body } = await call("GET", "/v1/story-captures", { token: LOCAL_TOKEN });
        assert.equal(status, 200);
        assert.deepEqual(
            body.captures.map((c) => [c.project, c.story, c.mode, c.status, c.runId, c.sha.slice(0, 1)]),
            [
                ["graphty", "app--shell", "", "new", 4010, "a"],
                ["graphty-element", "layout--ngraph", "", "unchanged", 4010, "a"],
                ["graphty-element", "styles--node", "dark", "unchanged", 4020, "b"],
            ],
        );
        assert.deepEqual(body.summary, {
            stories: 3,
            lastSliced: { sha: "b".repeat(40), at: NOW + 60_000 },
            oldestNewestAt: NOW,
            statuses: { new: 1, unchanged: 2 },
            queue: 1,
        });
        assert.deepEqual(body.notified, { queue: null, slot: null });
    });

    it("orders captures by run, so a late re-run of an older slice never hides a newer one", async () => {
        const { call } = service();
        const one = (status) => ({ project: "graphty", story: "a", status, hash: status });
        await call("POST", "/v1/story-captures", { token: slices(), body: slice({ captures: [one("changed")] }) });
        await call("POST", "/v1/story-captures", {
            token: slices({ run_id: "4020" }),
            body: slice({ sha: "b".repeat(40), captures: [one("new")] }),
            now: NOW + 60_000,
        });
        // run 4010's bin re-run (attempt 2) posts after run 4020: it renders the older commit again
        await call("POST", "/v1/story-captures", {
            token: slices({ run_attempt: "2" }),
            body: slice({ captures: [one("unchanged")] }),
            now: NOW + 120_000,
        });
        const { body } = await call("GET", "/v1/story-captures", { token: LOCAL_TOKEN });
        assert.deepEqual(
            body.captures.map((c) => [c.runId, c.attempt, c.status]),
            [[4020, 1, "new"]],
        );
        assert.equal(body.summary.lastSliced.sha, "b".repeat(40));
    });

    it("answers each unapproved story's first render since it last matched its baseline (the full-run pick rule)", async () => {
        const { call } = service();
        const one = (story, status) => ({ project: "graphty", story, status, hash: status });
        const post = (run, sha, captures, baselinesTree = TREE) =>
            call("POST", "/v1/story-captures", {
                token: slices({ run_id: String(run) }),
                body: slice({ sha: sha.repeat(40), baselinesTree, captures }),
            });
        // a: changed under an older tree, then changed twice under TREE; b: changed, unchanged, changed again;
        // c: unchanged now
        await post(4001, "o", [one("a", "changed")], "OLD");
        await post(4010, "a", [one("a", "changed"), one("b", "changed"), one("c", "changed")]);
        await post(4020, "b", [one("a", "new"), one("b", "unchanged"), one("c", "unchanged")]);
        await post(4030, "c", [one("a", "changed"), one("b", "changed")]);
        const { body } = await call("GET", "/v1/story-captures", { token: LOCAL_TOKEN });
        assert.deepEqual(
            body.captures.map((c) => [c.story, c.sha.slice(0, 1), c.firstUnapprovedSha?.slice(0, 1) ?? null]),
            [
                ["a", "c", "a"],
                ["b", "c", "c"],
                ["c", "b", null],
            ],
        );
    });

    it("keeps the last-notified times a slice job reports", async () => {
        const { call } = service();
        await call("POST", "/v1/story-captures", { token: slices(), body: slice({ notified: ["queue"] }) });
        await call("POST", "/v1/story-captures", {
            token: slices({ run_id: "4011" }),
            body: slice({ captures: [], notified: ["slot"] }),
            now: NOW + 5000,
        });
        const { body } = await call("GET", "/v1/story-captures", { token: LOCAL_TOKEN });
        assert.deepEqual(body.notified, { queue: NOW, slot: NOW + 5000 });
        const bad = await call("POST", "/v1/story-captures", { token: slices(), body: slice({ notified: ["pr"] }) });
        assert.equal(bad.status, 400);
    });

    it("prunes to the newest row of each story plus 7 days", async () => {
        const { call, rows } = service();
        const one = (story, status) => ({ project: "graphty", story, status, hash: status });
        // day 0: a and b; day 1: a again; day 9: c. At day 9, a's day-0 row is older than 7 days and superseded,
        // b's day-0 row is old but still b's newest, a's day-1 row is a's newest
        await call("POST", "/v1/story-captures", {
            token: slices(),
            body: slice({ captures: [one("a", "changed"), one("b", "new")] }),
        });
        await call("POST", "/v1/story-captures", {
            token: slices({ run_id: "4011", exp: (NOW + DAY) / 1000 + 300, nbf: (NOW + DAY) / 1000 }),
            body: slice({ captures: [one("a", "unchanged")] }),
            now: NOW + DAY,
        });
        await call("POST", "/v1/story-captures", {
            token: slices({ run_id: "4012", exp: (NOW + 9 * DAY) / 1000 + 300, nbf: (NOW + 9 * DAY) / 1000 }),
            body: slice({ captures: [one("c", "unchanged")] }),
            now: NOW + 9 * DAY,
        });
        assert.deepEqual(rows("SELECT story, run_id FROM story_capture ORDER BY story, run_id"), [
            { story: "a", run_id: 4011 },
            { story: "b", run_id: 4010 },
            { story: "c", run_id: 4012 },
        ]);
    });

    it("is written only by master's story-slices.yml", async () => {
        const { call, rows } = service();
        const refused = [
            ["a pull request", pr()],
            ["a local token", LOCAL_TOKEN],
            ["master's ci.yml", master("ci.yml")],
            ["master's release.yml", master("release.yml")],
            ["ci.yml's push build", masterPush()],
            [
                "story-slices.yml on a branch",
                slices({
                    ref: "refs/heads/feat/x",
                    job_workflow_ref: `${REPO}/.github/workflows/story-slices.yml@refs/heads/feat/x`,
                }),
            ],
            [
                "a branch's story-slices.yml dispatched on master",
                slices({ job_workflow_ref: `${REPO}/.github/workflows/story-slices.yml@refs/heads/feat/x` }),
            ],
        ];
        for (const [who, token] of refused) {
            const res = await call("POST", "/v1/story-captures", { token, body: slice() });
            assert.equal(res.status, 403, who);
        }
        assert.equal(rows("SELECT * FROM story_capture").length, 0);
        // and a slice writes nothing else: no test records
        assert.equal(
            (await call("POST", "/v1/invocations", { token: slices(), body: record({ id: "4010.1.x" }) })).status,
            403,
        );
    });

    it("refuses a malformed slice", async () => {
        const { call } = service();
        const bad = [
            { sha: "abc" },
            { baselinesTree: "" },
            { artifact: 7 },
            { captures: "x" },
            { captures: [{ project: "graphty", story: "a", status: "great" }] },
            { captures: [{ project: "graphty", story: "", status: "new" }] },
            { captures: Array.from({ length: 2001 }, (_, i) => ({ project: "p", story: `s${i}`, status: "new" })) },
        ];
        for (const overrides of bad) {
            const res = await call("POST", "/v1/story-captures", { token: slices(), body: slice(overrides) });
            assert.equal(res.status, 400, JSON.stringify(overrides).slice(0, 80));
        }
    });

    it("stores the story units a master merge reaches, only from ci.yml's push build of that commit", async () => {
        const { call, rows } = service();
        const units = ["graphty-element:stories/Layout.stories.ts", "graphty:src/App.stories.tsx#1/2"];
        assert.deepEqual(await call("POST", "/v1/story-reach", { token: masterPush(), body: { sha: X, units } }), {
            status: 200,
            body: { stored: 2 },
        });
        assert.deepEqual(
            (await call("POST", "/v1/story-reach", { token: masterPush(), body: { sha: X, units } })).body,
            {
                stored: 0,
            },
        );
        assert.deepEqual(
            rows("SELECT sha, unit FROM story_reach ORDER BY unit"),
            units.map((unit) => ({ sha: X, unit })),
        );
        const refused = [
            ["another commit", masterPush("d".repeat(40))],
            ["release.yml's ci.yml", master("ci.yml")],
            ["story-slices.yml", slices()],
            ["a pull request", pr()],
            ["a local token", LOCAL_TOKEN],
        ];
        for (const [who, token] of refused) {
            assert.equal((await call("POST", "/v1/story-reach", { token, body: { sha: X, units } })).status, 403, who);
        }
        assert.equal(
            (await call("POST", "/v1/story-reach", { token: masterPush(), body: { sha: X, units: [""] } })).status,
            400,
        );
    });

    it("keeps when each slice unit was last captured whole, newest by run, for the slice planner's rotation", async () => {
        const { call } = service();
        const unit = (u, project = "graphty") => ({ project, unit: u });
        await call("POST", "/v1/story-captures", {
            token: slices(),
            body: slice({ units: [unit("graphty/src/A.stories.tsx"), unit("graphty/src/B.stories.tsx#1/2")] }),
        });
        // a later run captures A again; a late re-run of the first run must not make A look older
        await call("POST", "/v1/story-captures", {
            token: slices({ run_id: "4020" }),
            body: slice({ sha: "b".repeat(40), captures: [], units: [unit("graphty/src/A.stories.tsx")] }),
            now: NOW + 60_000,
        });
        await call("POST", "/v1/story-captures", {
            token: slices({ run_attempt: "2" }),
            body: slice({ units: [unit("graphty/src/A.stories.tsx")] }),
            now: NOW + 120_000,
        });
        const { body } = await call("GET", "/v1/story-captures", { token: LOCAL_TOKEN });
        assert.deepEqual(body.units, [
            { project: "graphty", unit: "graphty/src/A.stories.tsx", sha: "b".repeat(40), at: NOW + 60_000 },
            { project: "graphty", unit: "graphty/src/B.stories.tsx#1/2", sha: X, at: NOW },
        ]);
        const bad = await call("POST", "/v1/story-captures", {
            token: slices({ run_id: "4030" }),
            body: slice({ units: [{ project: "graphty", unit: "" }] }),
        });
        assert.equal(bad.status, 400);
    });

    it("answers the story units the listed master commits reach", async () => {
        const { call } = service();
        const Y = "e".repeat(40);
        await call("POST", "/v1/story-reach", { token: masterPush(), body: { sha: X, units: ["graphty:*"] } });
        await call("POST", "/v1/story-reach", {
            token: masterPush(Y),
            body: { sha: Y, units: ["layout:layout/stories/A.stories.ts", "graphty:*"] },
        });
        const { status, body } = await call("GET", `/v1/story-reach?shas=${X},${"f".repeat(40)}`, {
            token: LOCAL_TOKEN,
        });
        assert.equal(status, 200);
        assert.deepEqual(body, { reach: [{ sha: X, unit: "graphty:*" }] });
        const both = await call("GET", `/v1/story-reach?shas=${Y},${X}`, { token: LOCAL_TOKEN });
        assert.deepEqual(both.body.reach.map((r) => r.unit).sort(), [
            "graphty:*",
            "graphty:*",
            "layout:layout/stories/A.stories.ts",
        ]);
        assert.equal((await call("GET", "/v1/story-reach?shas=abc", { token: LOCAL_TOKEN })).status, 400);
        const many = Array.from({ length: 101 }, () => X).join(",");
        assert.equal((await call("GET", `/v1/story-reach?shas=${many}`, { token: LOCAL_TOKEN })).status, 400);
    });

    it("#9974: a read touches only each story's and unit's newest row, however many slices are stored", async () => {
        // window functions and a self-join over a week of story_capture rows read about 750,000 rows a call, and
        // some 900 calls a day spent the daily D1 read cap
        const { call, env } = service();
        const one = (story, status) => ({ project: "graphty", story, status, hash: status });
        for (let run = 4001; run <= 4040; run++)
            await call("POST", "/v1/story-captures", {
                token: slices({ run_id: String(run) }),
                body: slice({
                    captures: [one("a", "changed"), one("b", "unchanged")],
                    units: [{ project: "graphty", unit: "u" }],
                }),
            });
        assert.equal(env.DB.sqlite.prepare("SELECT count(*) AS n FROM story_capture").get().n, 80);
        const seen = [];
        const prepare = env.DB.prepare;
        env.DB.prepare = (sql) => (seen.push(sql), prepare(sql));
        const { body } = await call("GET", "/v1/story-captures", { token: LOCAL_TOKEN });
        assert.deepEqual(
            body.captures.map((c) => [c.story, c.runId, c.status]),
            [
                ["a", 4040, "changed"],
                ["b", 4040, "unchanged"],
            ],
        );
        assert.equal(body.units.length, 1);
        const history = seen.filter((sql) => /\b(story_capture|story_unit)\b/.test(sql));
        assert.deepEqual(history, []);
    });

    it("#9974: migration 0014 fills the newest rows from the captures already stored", async () => {
        const { DatabaseSync } = await import("node:sqlite");
        const { readdirSync } = await import("node:fs");
        const dir = new URL("../migrations/", import.meta.url);
        const sqlite = new DatabaseSync(":memory:");
        const files = readdirSync(dir).sort();
        const at = files.indexOf("0014_story_newest.sql");
        for (const f of files.slice(0, at)) sqlite.exec(readFileSync(new URL(f, dir), "utf8"));
        const add = sqlite.prepare(
            `INSERT INTO story_capture (project, story, mode, sha, baselines_tree, run_id, attempt, artifact, status, at)
             VALUES ('p', ?, '', ?, ?, ?, 1, 'x', ?, 0)`,
        );
        // the pick-rule test's history: a changed under OLD then under T; b changed, unchanged, changed; c clear now
        for (const [story, sha, tree, run, status] of [
            ["a", "o", "OLD", 4001, "changed"],
            ["a", "a", "T", 4010, "changed"],
            ["b", "a", "T", 4010, "changed"],
            ["c", "a", "T", 4010, "changed"],
            ["a", "b", "T", 4020, "new"],
            ["b", "b", "T", 4020, "unchanged"],
            ["c", "b", "T", 4020, "unchanged"],
            ["a", "c", "T", 4030, "changed"],
            ["b", "c", "T", 4030, "changed"],
        ])
            add.run(story, sha, tree, run, status);
        sqlite.exec(
            "INSERT INTO story_unit (project, unit, sha, run_id, attempt, at) VALUES ('p', 'u', 'a', 4010, 1, 0), ('p', 'u', 'b', 4020, 1, 0)",
        );
        sqlite.exec(readFileSync(new URL(files[at], dir), "utf8"));
        assert.deepEqual(
            sqlite
                .prepare("SELECT story, sha, first_unapproved AS first FROM story_newest ORDER BY story")
                .all()
                .map((r) => ({ ...r })),
            [
                { story: "a", sha: "c", first: "a" },
                { story: "b", sha: "c", first: "c" },
                { story: "c", sha: "b", first: null },
            ],
        );
        assert.deepEqual({ ...sqlite.prepare("SELECT unit, sha FROM unit_newest").get() }, { unit: "u", sha: "b" });
    });

    it("is read by no file under tools/ but the store and the consumers the design names", async () => {
        const { execFileSync } = await import("node:child_process");
        const root = new URL("../../../", import.meta.url).pathname;
        const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "tools"], {
            cwd: root,
            encoding: "utf8",
        })
            .split("\n")
            .filter(Boolean);
        // ponytail: the consumers early-capture.md 4c allows
        const allowed = [
            /^tools\/results-service\//,
            // the store itself on AWS (#3607): its routes, records and tests
            /^tools\/pipeline-health\/(README\.md|infra\/health-stack\.ts|(src\/handlers|test)\/(ingest|results|handlers\.test|stack\.test)\.ts)$/,
            /^tools\/channel\/story-slices\.mjs$/,
            /^tools\/channel\/rolling\.mjs$/,
            /^tools\/full-run\.mjs$/,
            // the slice dispatcher (4b): when to start a slice, never a verdict
            /^tools\/pipeline-health\/(src|test)\/collector\/slices(\.test)?\.ts$/,
            // the dashboard (plan step 6): the set's age and the review lag, never a verdict
            /^tools\/pipeline-health\/(src|test)\/collector\/slice-metrics(\.test)?\.ts$/,
        ];
        const { readFileSync, statSync } = await import("node:fs");
        const readers = files.filter(
            (f) =>
                !allowed.some((re) => re.test(f)) &&
                statSync(root + f, { throwIfNoEntry: false })?.isFile() &&
                readFileSync(root + f, "utf8").includes("story-captures"),
        );
        assert.deepEqual(readers, []);
    });
});

describe("GitHub's key set", () => {
    // the key set GitHub serves, and how many times the store asked for it
    const github = () => {
        const state = { fetches: 0, answer: () => Response.json(jwks) };
        state.fetch = async () => {
            state.fetches++;
            return state.answer();
        };
        return state;
    };
    const status = async (call, token, now) => (await call("GET", "/v1/quarantine", { token, now })).status;

    it("is fetched once and reused for every token signed with a known key", async () => {
        const gh = github();
        const { call } = service(gh);
        assert.equal(await status(call, pr()), 200);
        assert.equal(await status(call, pr()), 200);
        assert.equal(gh.fetches, 1);
    });

    it("fetches the set at most once a minute however many unknown kids arrive", async () => {
        const gh = github();
        const { call } = service(gh);
        const bogus = oidc({}, { kid: "nope" });
        assert.equal(await status(call, bogus), 401);
        assert.equal(await status(call, bogus), 401);
        assert.equal(await status(call, oidc({}, { kid: "other" }), NOW + 59_000), 401);
        assert.equal(await status(call, pr(), NOW + 59_000), 200, "a known kid still verifies");
        assert.equal(gh.fetches, 1);
        assert.equal(await status(call, bogus, NOW + 60_000), 401);
        assert.equal(gh.fetches, 2, "a minute later an unknown kid may fetch again");
    });

    it("shares one fetch among concurrent tokens", async () => {
        const gh = github();
        const { call } = service(gh);
        const statuses = await Promise.all([1, 2, 3].map(() => status(call, pr())));
        assert.deepEqual(statuses, [200, 200, 200]);
        assert.equal(gh.fetches, 1);
    });

    it("stops trusting a key an hour after the fetch that read it", async () => {
        const gh = github();
        const { call } = service(gh);
        assert.equal(await status(call, pr()), 200);
        gh.answer = () => Response.json({ keys: [] }); // GitHub rotated the key out
        const later = NOW + 3_600_000;
        const token = oidc({ event_name: "pull_request", exp: later / 1000 + 300 });
        assert.equal(await status(call, token, later - 1), 200);
        assert.equal(gh.fetches, 1);
        assert.equal(await status(call, token, later), 401);
        assert.equal(gh.fetches, 2);
    });

    it("answers 503 while GitHub fails, without asking again within the minute", async () => {
        const gh = github();
        const { call } = service(gh);
        gh.answer = () => new Response("down", { status: 502 });
        assert.equal(await status(call, pr()), 503);
        assert.equal(await status(call, pr(), NOW + 59_000), 503);
        assert.equal(gh.fetches, 1);
        gh.answer = () => Response.json(jwks);
        assert.equal(await status(call, pr(), NOW + 60_000), 200);
        assert.equal(gh.fetches, 2);
    });
});

describe("#9784, #11610: the D1 caps and GET /v1/usage", () => {
    it("counts each route's requests and rows by UTC day and month, public", async () => {
        const { call } = service();
        await call("POST", "/v1/invocations", { token: pr(), body: record() });
        await call("GET", "/v1/health");
        // counts reach usage_day once a minute: the next request after it adds them
        const later = NOW + 61_000;
        await call("GET", "/v1/health", { now: later });
        const { status, body } = await call("GET", "/v1/usage?days=2", { now: later });
        assert.equal(status, 200);
        assert.deepEqual(body.caps, { rowsRead: null, rowsWritten: null, monthRowsRead: null, monthRowsWritten: null });
        assert.equal(body.days.length, 1);
        const [today] = body.days;
        assert.equal(today.day, "2026-10-24");
        const posted = today.routes["POST /v1/invocations"];
        assert.equal(posted.requests, 1);
        assert.ok(posted.rowsWritten >= 3, JSON.stringify(posted)); // the invocation, its file and its failure
        assert.equal(today.routes["GET /v1/health"].requests, 2);
        assert.equal(today.rowsWritten >= posted.rowsWritten, true);
        assert.deepEqual(body.month, { month: "2026-10", rowsRead: today.rowsRead, rowsWritten: today.rowsWritten });
    });

    // three records over a cap of 3 rows written: the first is stored, the next is refused
    const overWriteCap = async (env, call, now = NOW, token = pr()) => {
        assert.equal((await call("POST", "/v1/invocations", { token, body: record(), now })).status, 200);
        return call("POST", "/v1/invocations", {
            token,
            body: record({ id: "4010.1.graphty-element-browser-3.0.2" }),
            now,
        });
    };
    const tomorrowToken = (at) =>
        oidc({ event_name: "pull_request", sha: "merge7", exp: at / 1000 + 300, nbf: at / 1000 - 10 });

    it("past the daily write cap refuses writes until the next UTC day, and reads keep answering", async () => {
        const { call, env } = service();
        env.DAILY_ROWS_WRITTEN_CAP = "3";
        env.DAILY_ROWS_READ_CAP = "1000000";
        const refused = await overWriteCap(env, call);
        assert.equal(refused.status, 429);
        assert.match(refused.body.error, /D1 cap is spent \(rows written today;/);
        assert.equal(refused.body.caps.rowsWritten, 3);
        assert.equal(refused.body.caps.monthRowsWritten, null);
        assert.equal((await call("GET", "/v1/plan", { token: pr() })).status, 200);
        assert.equal((await call("GET", "/v1/quarantine", { token: pr() })).status, 200);
        assert.equal((await call("GET", "/v1/health")).status, 200);
        const usage = await call("GET", "/v1/usage");
        assert.equal(usage.status, 200);
        assert.equal(usage.body.caps.rowsWritten, 3);
        // the next UTC day starts from nothing
        const tomorrow = Date.UTC(2026, 9, 25, 0, 1);
        const next = await call("POST", "/v1/invocations", {
            token: tomorrowToken(tomorrow),
            body: record({ id: "4010.1.graphty-element-browser-3.0.3" }),
            now: tomorrow,
        });
        assert.equal(next.status, 200);
    });

    it("past the month's write cap refuses writes until the next UTC month, though each day is under its cap", async () => {
        const { call, env } = service();
        env.MONTHLY_ROWS_WRITTEN_CAP = "3";
        env.DAILY_ROWS_WRITTEN_CAP = "1000000";
        // what earlier days of the month wrote; last month's rows do not count
        env.DB.sqlite.exec(`INSERT INTO usage_day VALUES ('2026-10-01', 'POST /v1/invocations', 1, 0, 2),
            ('2026-09-30', 'POST /v1/invocations', 1, 0, 1000)`);
        const refused = await overWriteCap(env, call);
        assert.equal(refused.status, 429);
        assert.match(refused.body.error, /\(rows written this month;/);
        assert.equal((await call("GET", "/v1/plan", { token: pr() })).status, 200);
        // a new day of the same month is still refused; the next month answers
        const nextDay = Date.UTC(2026, 9, 25, 0, 1);
        const sameMonth = await call("POST", "/v1/invocations", {
            token: tomorrowToken(nextDay),
            body: record({ id: "4010.1.graphty-element-browser-3.0.3" }),
            now: nextDay,
        });
        // the first request of a day flushes the counts it reads; the one after it is refused
        assert.equal(sameMonth.status, 200);
        const refusedAgain = await call("POST", "/v1/invocations", {
            token: tomorrowToken(nextDay),
            body: record({ id: "4010.1.graphty-element-browser-3.0.4" }),
            now: nextDay,
        });
        assert.equal(refusedAgain.status, 429);
        assert.match(refusedAgain.body.error, /answers again at 2026-11-01T00:00:00.000Z/);
        const november = Date.UTC(2026, 10, 1, 0, 1);
        const next = await call("POST", "/v1/invocations", {
            token: tomorrowToken(november),
            body: record({ id: "4010.1.graphty-element-browser-3.0.5" }),
            now: november,
        });
        assert.equal(next.status, 200);
    });

    it("past a read cap refuses reads and writes, but still /v1/health and /v1/usage", async () => {
        const { call, env } = service();
        env.MONTHLY_ROWS_READ_CAP = "1";
        env.DB.sqlite.exec("INSERT INTO usage_day VALUES ('2026-10-01', 'GET /v1/plan', 1, 5, 0)");
        // the first request flushes the counts it reads
        await call("GET", "/v1/health");
        await call("GET", "/v1/plan", { token: pr() });
        const refused = await call("GET", "/v1/plan", { token: pr() });
        assert.equal(refused.status, 429);
        assert.match(refused.body.error, /\(rows read this month;/);
        assert.equal((await call("POST", "/v1/invocations", { token: pr(), body: record() })).status, 429);
        assert.equal((await call("GET", "/v1/health")).status, 200);
        assert.equal((await call("GET", "/v1/usage")).status, 200);
    });
});

// What D1 bills a write (#11610): every row a statement adds, and every index entry it adds with it. node:sqlite
// counts only the rows, so this counts both, as every table's rows plus every index's entries; usage_day (the
// counting's own cost) left out.
function storedRows(sqlite) {
    let n = 0;
    for (const { name, tbl_name: table, type, sql } of sqlite
        .prepare(
            "SELECT name, tbl_name, type, sql FROM sqlite_master WHERE type IN ('table', 'index') AND sql IS NOT NULL AND tbl_name != 'usage_day'",
        )
        .all()) {
        const where = type === "index" ? (/\bWHERE\b(.*)$/is.exec(sql)?.[1] ?? "1") : "1";
        n += sqlite.prepare(`SELECT count(*) AS n FROM ${type === "index" ? table : name} WHERE ${where}`).get().n;
    }
    return n;
}

describe("#11610: rows written per call", () => {
    it("an invocation record writes 3 rows, 2 per file and 2 per failure; the same record again writes none", async () => {
        const { call, env } = service();
        const files = Array.from({ length: 29 }, (_, i) => [`p/f${i}.test.ts`, 1, 0, 0, i]);
        const before = storedRows(env.DB.sqlite);
        assert.equal((await call("POST", "/v1/invocations", { token: pr(), body: record({ files }) })).status, 200);
        const once = storedRows(env.DB.sqlite);
        // the invocation and its two indexes, each file and its file index entry, the failure and its index entry
        assert.equal(once - before, 3 + 29 * 2 + 2);
        await call("POST", "/v1/invocations", { token: pr(), body: record({ files }) });
        assert.equal(storedRows(env.DB.sqlite), once);
        // a failure the live reporter sent is rewritten only when the record's text differs
        const meta = [];
        const batch = env.DB.batch;
        env.DB.batch = async (statements) => {
            const results = await batch(statements);
            meta.push(...results.map((r) => r.meta.rows_written));
            return results;
        };
        await call("POST", "/v1/invocations", { token: pr(), body: record({ files }) });
        assert.equal(
            meta.reduce((a, b) => a + b, 0),
            0,
        );
    });

    it("a durations row with a start writes 3 rows; one with no start, or cancelled, writes none", async () => {
        const { call, env, rows } = service();
        const row = { runId: 4010, attempt: 1, workflow: "ci.yml", job: "Build", ms: 61000, conclusion: "success" };
        const before = storedRows(env.DB.sqlite);
        const body = {
            rows: [
                { ...row, step: "a", startedAt: NOW },
                { ...row, step: "b", startedAt: NOW },
                // an nx task row: ci-budgets.mjs sends no start for one
                { ...row, job: "(nx)", task: "graphty:build" },
                { ...row, step: "c", startedAt: NOW, conclusion: "cancelled" },
            ],
        };
        const answer = await call("POST", "/v1/durations", { token: master("ci.yml"), body });
        assert.equal(answer.body.stored, 2);
        // each row, its duration_key entry and its duration_last row, and the run's one duration_run row
        assert.equal(storedRows(env.DB.sqlite) - before, 2 * 3 + 1);
        assert.deepEqual(
            rows("SELECT step FROM duration ORDER BY step").map((r) => r.step),
            ["a", "b"],
        );
    });
});

// Every statement the tests above prepared, planned on the migrated schema: a full SCAN of a table reads every row
// of it on every call, and that is what D1 bills (#9784: 56 billion rows read in a month). A table may be scanned
// only when it stays small, and says why here.
const SMALL_TABLES = {
    quarantine: "the entries in force and those that left: a few dozen a month",
    story_newest: "one row per story and mode, kept on write (#9974)",
    unit_newest: "one row per slice unit, kept on write (#9974)",
    story_notify: "one row per notice kind (2)",
    candidate: "one row at most",
    duration_backfill: "one row",
};
const SQL_WORDS = new Set([
    "WHERE",
    "ON",
    "JOIN",
    "LEFT",
    "CROSS",
    "INNER",
    "GROUP",
    "ORDER",
    "LIMIT",
    "UNION",
    "INDEXED",
]);

describe("#9784: query plans", () => {
    it("scans no table in full, except the small ones", async () => {
        const { prepared } = await import("./d1-shim.mjs");
        const { sqlite } = d1();
        const tables = new Set(
            sqlite
                .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
                .all()
                .map((r) => r.name),
        );
        assert.ok(prepared.size > 50, `${prepared.size} statements`);
        const found = [];
        for (const sql of prepared) {
            // `FROM table alias` and `JOIN table alias`: the plan names a table by its alias
            const alias = new Map();
            for (const [, table, name] of sql.matchAll(/\b(?:FROM|JOIN)\s+(\w+)(?:\s+(?:AS\s+)?(\w+))?/gi)) {
                if (!tables.has(table)) continue;
                alias.set(table, table);
                if (name && !SQL_WORDS.has(name.toUpperCase())) alias.set(name, table);
            }
            for (const { detail } of sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all()) {
                const table = alias.get(/^SCAN (\w+)/.exec(detail)?.[1]);
                // an index walked in order and cut by LIMIT, with nothing filtered out, reads only the rows it answers
                const limited =
                    /USING (COVERING )?INDEX/.test(detail) &&
                    !/WHERE/i.test(sql) &&
                    /ORDER BY .* LIMIT \d+$/s.test(sql);
                if (table && !limited && !Object.hasOwn(SMALL_TABLES, table))
                    found.push(`${table} (${detail}): ${sql.slice(0, 120)}`);
            }
        }
        assert.deepEqual(found, []);
    });
});
