// The test results store: a Cloudflare Worker over D1 that CI jobs and local runs write test-group records,
// failure events and durations to. It stores and answers; it dispatches nothing and files no issue (the job whose
// record proves a test flaky files it and posts its number back).
// Design: design/ci/channels-pipeline/results-service.md (sections 4 and 5). Setup: README.md.
//
// Who may write what (5.4): every kind is set here from the credential, never from the body.
// - A GitHub Actions OIDC token (audience graphty-results) from this repository: a pull_request run writes `pr`
//   for its own merge commit; master's own release.yml, ci.yml or a lane it calls (gpu.yml, hosts.yml,
//   work-protection-macos.yml) writes `full`, bisect.yml `bisect`,
//   base-check.yml `base`, restricted-cpu-stress.yml `stress`, story-slices.yml `slice` (story captures),
//   deploy-pages.yml `site` (the site-<sha> it kept), promote.yml `promote` (reads only), each only on
//   refs/heads/master.
// - An OIDC token from a site repository (DEPLOY_REPOSITORY_IDS) writes only `deploy` durations.
// - A local token whose SHA-256 is in LOCAL_TOKEN_HASHES writes only `local` records.
import {
    concludeFlaky,
    getCandidate,
    getFailures,
    getMedians,
    getPlan,
    getQuarantine,
    getReleaseState,
    lastSeenFor,
    summariesReady,
    trackedIssues,
    trendFor,
} from "./queries.js";
import { failureHashes } from "./signature.js";

const ISSUER = "https://token.actions.githubusercontent.com";
export const AUDIENCE = "graphty-results";
const MASTER_KINDS = {
    "release.yml": "full",
    "ci.yml": "full",
    // the lanes release.yml calls; a called workflow's token names its own file in job_workflow_ref
    "gpu.yml": "full",
    "hosts.yml": "full",
    "work-protection-macos.yml": "full",
    // a full run's same-commit re-run decider: files and holds a red attempt 1 it does not re-run
    "release-rerun.yml": "full",
    // ends the held nightly candidate without promoting it: clears the hold, records its head rejected
    "nightly-abandon.yml": "full",
    "bisect.yml": "bisect",
    "base-check.yml": "base",
    "restricted-cpu-stress.yml": "stress",
    "deploy-pages.yml": "site",
    // the nightly site job release.yml calls (and a hand-dispatched redeploy): its channel move only (#5135)
    "nightly-site.yml": "nightly-site",
    // the rolling screenshot slices (design/visual-testing/early-capture.md): story captures only
    "story-slices.yml": "slice",
    // the production promotion: reads a nightly's record (GET /v1/site) and writes nothing
    "promote.yml": "promote",
};
// Kinds that write no test records, and why.
const NO_TESTS = {
    deploy: "a site repository writes only durations",
    site: "deploy-pages.yml writes only its site and durations",
    "nightly-site": "nightly-site.yml writes only its channel move and durations",
    master: "a push to master runs ci.yml as a build only, with no tests",
    slice: "story-slices.yml writes only story captures",
    promote: "promote.yml only reads",
};
const MASTER = "refs/heads/master";
const MASTER_EVIDENCE = new Set(["full", "bisect", "base"]);
const ISSUE_KINDS = new Set(["flaky", "failing-on-master"]);
const OUTCOMES = new Set(["passed", "failed", "error", "infra", "cancelled"]);
const MAX_PARAMS = 100; // D1 binds at most 100 parameters per statement
// What one write may hold, checked where every batch write binds (inserts()), so a malformed or oversized body is a
// 400 before D1 sees it, never a bind error answered 500. ponytail: one cap per insert, not per request; a record's
// files and failures at the cap stay under D1's 1,000 statements a Worker invocation.
export const ROWS_MAX = 5000;
const VALUE_MAX = 2000; // characters one stored string holds: a failure message's cut

class Refused extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
export const refuse = (status, message) => {
    throw new Refused(status, message);
};
const json = (value, status = 200) => Response.json(value, { status });
const bytes = (b64url) =>
    Uint8Array.from(atob(b64url.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.codePointAt(0));
const part = (b64url) => JSON.parse(new TextDecoder().decode(bytes(b64url)));
const sha256 = async (text) =>
    [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))]
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
const list = (value) =>
    (value ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

// GitHub's OIDC signing keys by kid. A token reaches the key lookup before its signature is checked, so a bogus kid
// must not buy a fetch: the set is fetched at most once a minute, and in between an unknown kid is refused with 401
// (or the last fetch's 503, so a real token's job spools its record and re-posts it). Keys are trusted for an hour
// after the fetch that read them, so a key GitHub rotated out stops verifying.
const KEYS_TTL_MS = 60 * 60 * 1000;
const REFETCH_MS = 60 * 1000;
/**
 * An empty signing key cache: the isolate has one, and a test makes its own.
 * @returns the cache
 */
export const keyCache = () => ({ load: null, triedAt: -Infinity });
const isolateKeys = keyCache();
async function fetchKeys(doFetch, nowMs) {
    const res = await doFetch(`${ISSUER}/.well-known/jwks`);
    if (!res.ok) refuse(503, `GitHub's OIDC key set answered HTTP ${res.status}`);
    const keys = new Map();
    for (const jwk of (await res.json()).keys) {
        const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
        keys.set(jwk.kid, await crypto.subtle.importKey("jwk", jwk, algorithm, false, ["verify"]));
    }
    return { keys, at: nowMs };
}
async function signingKey(kid, doFetch, nowMs, cache) {
    const settled = async () => cache.load?.catch((e) => e);
    const usable = (set) => set?.keys?.has(kid) && nowMs - set.at < KEYS_TTL_MS;
    let set = await settled();
    if (!usable(set)) {
        // a request that finds a fetch under way (or one in the last minute) waits for that one instead
        if (nowMs - cache.triedAt >= REFETCH_MS) {
            cache.triedAt = nowMs;
            cache.load = fetchKeys(doFetch, nowMs);
        }
        set = await settled();
    }
    if (set instanceof Error) throw set;
    return usable(set) ? set.keys.get(kid) : refuse(401, `unknown OIDC signing key ${kid}`);
}

// A JWT's parts, or a 401 (not a 500) when they are not base64url JSON objects.
function decodeJwt(token) {
    try {
        const [header, payload, signature] = token.split(".");
        const { alg, kid } = part(header);
        const claims = part(payload);
        if (claims === null || typeof claims !== "object") throw new TypeError("claims are not an object");
        return { alg, kid, claims, signature: bytes(signature), signed: `${header}.${payload}` };
    } catch {
        return refuse(401, "the OIDC token is not a well-formed JWT");
    }
}

/**
 * Checks an Actions OIDC token's signature, issuer, audience and lifetime.
 * @param token the JWT
 * @param doFetch the fetch that reads GitHub's key set
 * @param nowMs the current time in milliseconds
 * @param cache the signing keys, from keyCache()
 * @returns its claims
 */
async function verifyOidc(token, doFetch, nowMs, cache) {
    const { alg, kid, claims, signature, signed } = decodeJwt(token);
    if (alg !== "RS256") refuse(401, `OIDC token signed with ${alg}, not RS256`);
    const key = await signingKey(kid, doFetch, nowMs, cache);
    if (!(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, new TextEncoder().encode(signed)))) {
        refuse(401, "OIDC token signature does not verify");
    }
    const now = nowMs / 1000;
    if (claims.iss !== ISSUER || claims.aud !== AUDIENCE) refuse(401, `OIDC token is not for ${AUDIENCE}`);
    if (typeof claims.exp !== "number" || claims.exp <= now || claims.nbf > now + 60)
        refuse(401, "OIDC token expired or not yet valid");
    return claims;
}

/**
 * The kind a verified token may write, or a refusal saying why it may write none.
 * @param claims the token's claims
 * @param env the Worker's vars: REPOSITORY_ID, DEPLOY_REPOSITORY_IDS
 * @returns the kind
 */
function kindOf(claims, env) {
    const repo = String(claims.repository_id);
    if (list(env.DEPLOY_REPOSITORY_IDS).includes(repo)) return "deploy";
    if (repo !== env.REPOSITORY_ID) refuse(403, `repository ${claims.repository} may not write here`);
    if (claims.event_name === "pull_request") return "pr";
    const prefix = `${claims.repository}/.github/workflows/`;
    const [path, at] = String(claims.job_workflow_ref).split("@");
    const file = path.startsWith(prefix) ? path.slice(prefix.length) : "";
    if (Object.hasOwn(MASTER_KINDS, file) && claims.ref === MASTER && at === MASTER) {
        // ci.yml run by master's own push (workflow_ref is ci.yml itself) builds only; called by release.yml it is the full run
        const caller = String(claims.workflow_ref).split("@")[0];
        if (file === "ci.yml" && claims.event_name === "push" && caller === path) return "master";
        return MASTER_KINDS[file];
    }
    return refuse(
        403,
        `only pull requests and master's own ${Object.keys(MASTER_KINDS).join(", ")} on refs/heads/master write here; ` +
            `this token is ${claims.job_workflow_ref} on ${claims.ref}`,
    );
}

async function authenticate(request, env, doFetch, nowMs, cache) {
    const token =
        /^Bearer (\S+)$/.exec(request.headers.get("Authorization") ?? "")?.[1] ?? refuse(401, "no credential");
    if (token.split(".").length !== 3) {
        if (!list(env.LOCAL_TOKEN_HASHES).includes(await sha256(token))) refuse(401, "unknown local token");
        return { kind: "local" };
    }
    const claims = await verifyOidc(token, doFetch, nowMs, cache);
    return { kind: kindOf(claims, env), claims };
}

// A record's id names the run that wrote it, so a token writes only under its own run (or `local.`).
function ownId(id, who) {
    const prefix = who.kind === "local" ? "local." : `${who.claims.run_id}.${who.claims.run_attempt}.`;
    if (typeof id !== "string" || !id.startsWith(prefix)) refuse(403, `the id must start with ${prefix}`);
}

function need(body, fields) {
    for (const [name, type] of Object.entries(fields)) {
        if (typeof body?.[name] !== type) refuse(400, `${name} must be a ${type}`);
    }
}

// Fields that may be left out, or null, but are of their type when given.
function mayHave(body, fields) {
    for (const [name, type] of Object.entries(fields)) {
        if (body?.[name] != null && typeof body[name] !== type) refuse(400, `${name} must be a ${type} when given`);
    }
}

const bindable = (v) =>
    v == null || (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.length <= VALUE_MAX);

// INSERT OR IGNORE of many rows, as few statements as D1's parameter limit allows; `verb` and `tail` (an upsert
// clause) replace the IGNORE.
function inserts(db, table, columns, rows, verb = "INSERT OR IGNORE", tail = "") {
    if (rows.length > ROWS_MAX) refuse(400, `a write holds at most ${ROWS_MAX} ${table} rows`);
    if (!rows.every((r) => r.every(bindable)))
        refuse(400, `${table} values must be numbers, or strings of at most ${VALUE_MAX} characters`);
    const per = Math.floor(MAX_PARAMS / columns.length);
    const one = `(${columns.map(() => "?").join(",")})`;
    const out = [];
    for (let i = 0; i < rows.length; i += per) {
        const chunk = rows.slice(i, i + per);
        const sql = `${verb} INTO ${table} (${columns.join(",")}) VALUES ${chunk.map(() => one).join(",")}${tail}`;
        out.push(db.prepare(sql).bind(...chunk.flat().map((v) => v ?? null)));
    }
    return out;
}

function failureRows(invocation, failures, nowMs) {
    if (!Array.isArray(failures) || failures.length > ROWS_MAX)
        refuse(400, `failures must be a list of at most ${ROWS_MAX}`);
    return failures.map((f) => {
        need(f, { file: "string", name: "string", message: "string" });
        // cut before hashing, as the clients cut what they send, so a longer message costs no CPU and signs the same
        const message = f.message.slice(0, VALUE_MAX);
        const { line, key, signature, status } = failureHashes(message, f.file);
        return [invocation, f.file, f.name, status, signature, key, line, message, nowMs];
    });
}
const FAILURE_COLUMNS = [
    "invocation",
    "file",
    "name",
    "status",
    "signature",
    "key",
    "first_line",
    "message",
    "seen_at",
];

async function postInvocation(body, who, db, nowMs) {
    if (NO_TESTS[who.kind]) refuse(403, NO_TESTS[who.kind]);
    ownId(body?.id, who);
    need(body, { sha: "string", tree: "string", variant: "string", inputs: "string", env: "string" });
    need(body, { try: "number", startedAt: "number", secs: "number" });
    mayHave(body, { baseSha: "string", pr: "number", reusedFrom: "string", note: "string", runUrl: "string" });
    if (!OUTCOMES.has(body.outcome)) refuse(400, `outcome must be one of ${[...OUTCOMES].join(", ")}`);
    if (who.kind === "pr" && body.sha !== who.claims.sha)
        refuse(403, "a pull request writes only its own merge commit");
    const files = body.files ?? [];
    const counts = (f) => f.slice(1).every((n) => n == null || typeof n === "number");
    if (
        !Array.isArray(files) ||
        !files.every((f) => Array.isArray(f) && f.length === 5 && typeof f[0] === "string" && counts(f))
    ) {
        refuse(400, "files must be [file, passed, failed, skipped, ms] rows");
    }
    const [first] = await db.batch([
        ...inserts(
            db,
            "invocation",
            [
                "id",
                "kind",
                "sha",
                "tree",
                "base_sha",
                "pr",
                "ref",
                "variant",
                "inputs",
                "env",
                "try",
                "outcome",
                "reused_from",
                "dirty",
                "note",
                "run_url",
                "started_at",
                "secs",
            ],
            [
                [
                    body.id,
                    who.kind,
                    body.sha,
                    body.tree,
                    body.baseSha,
                    body.pr,
                    who.claims?.ref,
                    body.variant,
                    body.inputs,
                    body.env,
                    body.try,
                    body.outcome,
                    body.reusedFrom,
                    body.dirty ? 1 : 0,
                    body.note,
                    body.runUrl,
                    body.startedAt,
                    body.secs,
                ],
            ],
        ),
        ...inserts(
            db,
            "file_run",
            ["invocation", "file", "passed", "failed", "skipped", "ms"],
            files.map((f) => [body.id, ...f]),
        ),
        // the record's text (its JUnit report) replaces what the live reporter sent for the same test, so every
        // key and signature a pull request, a base check or an issue compares comes from the same text. An update,
        // not OR REPLACE (a delete and an insert, each with its index entry), and none for the same text (#11610).
        ...inserts(
            db,
            "failure",
            FAILURE_COLUMNS,
            failureRows(body.id, body.failures ?? [], nowMs),
            "INSERT",
            ` ON CONFLICT (invocation, file, name) DO UPDATE SET status = excluded.status, signature = excluded.signature,
              key = excluded.key, first_line = excluded.first_line, message = excluded.message, seen_at = excluded.seen_at
              WHERE failure.message IS NOT excluded.message`,
        ),
    ]);
    const stored = first.meta.changes === 1;
    // a re-post is judged too (#7265): an id names its run, so it is the client re-sending a record whose answer was
    // lost, and that answer (the flaky tests to file) must not be lost with it. concludeFlaky names a test again
    // until its issue is posted back, so judging twice files nothing twice.
    const judged = MASTER_EVIDENCE.has(who.kind) && ["passed", "failed"].includes(body.outcome);
    if (!judged) return { stored, kind: who.kind, flaky: [] };
    const flaky = await concludeFlakySafely(db, body.id, nowMs);
    // a failed lookup leaves `tracked` out, so the client reads "unknown", not "none"; the next judged run retries it
    const tracked = await trackedIssues(db, body.variant.split("|")[0], nowMs).catch((e) => {
        console.log(`trackedIssues ${body.id}: ${e.message}`);
        return undefined;
    });
    return { stored, kind: who.kind, flaky, ...(tracked && { tracked }) };
}

// The record is stored by now: a verdict that cannot be computed costs the verdict, never the answer (a 5xx would
// make the client re-post a record the store already has).
async function concludeFlakySafely(db, id, nowMs) {
    try {
        return await concludeFlaky(db, id, nowMs);
    } catch (e) {
        console.log(`concludeFlaky ${id}: ${e.message}`);
        return [];
    }
}

// The issue a master job filed for a signature (6.6): tracked once, and set on the open quarantine it names. A
// signature holds one tracked row; an issue of the other kind never overwrites it (the job finds that one by its
// kind's marker). ponytail: one row per signature, key tracked_issue on (signature, kind) if both must be read.
async function postIssue(body, who, db, nowMs) {
    if (!MASTER_EVIDENCE.has(who.kind)) refuse(403, "only master's full, bisect and base runs file issues");
    if (body?.state === "closed") return closeIssue(body, db, nowMs);
    need(body, { signature: "string" });
    if (!Number.isInteger(body.number)) refuse(400, "number must be an issue number");
    mayHave(body, { family: "string", file: "string", name: "string" });
    if (!ISSUE_KINDS.has(body.kind)) refuse(400, `kind must be one of ${[...ISSUE_KINDS].join(", ")}`);
    await db.batch([
        db
            .prepare(
                `INSERT INTO tracked_issue (signature, kind, number, state, opened_at, last_seen) VALUES (?, ?, ?, 'open', ?, ?)
                 ON CONFLICT(signature) DO UPDATE SET number = excluded.number, state = 'open', last_seen = excluded.last_seen
                 WHERE tracked_issue.kind = excluded.kind`,
            )
            .bind(body.signature, body.kind, body.number, nowMs, nowMs),
        db
            .prepare(
                "UPDATE quarantine SET issue = ? WHERE family = ? AND file = ? AND name = ? AND left_at IS NULL AND issue IS NULL",
            )
            .bind(body.number, body.family ?? "", body.file ?? "", body.name ?? ""),
    ]);
    return { stored: true };
}

// A tracked issue a master job found closed: its quarantine entries leave now (6.5), so the next proof of the same
// test enters it again and files or reopens an issue. ponytail: a proof stored in the same record as the close is
// not re-judged; the next flip is. Re-run concludeFlaky over the entry's last proof if that gap matters.
async function closeIssue(body, db, nowMs) {
    if (!Number.isInteger(body.number)) refuse(400, "number must be an issue number");
    await db.batch([
        db
            .prepare("UPDATE tracked_issue SET state = 'closed', last_seen = ? WHERE number = ?")
            .bind(nowMs, body.number),
        db
            .prepare("UPDATE quarantine SET left_at = ?, left_why = ? WHERE issue = ? AND left_at IS NULL")
            .bind(nowMs, `issue #${body.number} closed`, body.number),
    ]);
    return { stored: true };
}

async function postFailures(body, who, db, nowMs) {
    if (NO_TESTS[who.kind]) refuse(403, NO_TESTS[who.kind]);
    ownId(body?.invocation, who);
    const rows = failureRows(body.invocation, body.failures ?? [body], nowMs);
    // D1 refuses an empty batch
    if (rows.length) await db.batch(inserts(db, "failure", FAILURE_COLUMNS, rows));
    return { stored: rows.length };
}

async function postDurations(body, who, db, nowMs) {
    if (who.kind === "local") refuse(403, "durations come only from Actions runs");
    if (who.kind === "promote") refuse(403, NO_TESTS.promote);
    const rows = body?.rows;
    if (!Array.isArray(rows)) refuse(400, "rows must be a list");
    for (const r of rows) {
        need(r, { workflow: "string", job: "string", ms: "number" });
        mayHave(r, { step: "string", task: "string", sha: "string", startedAt: "number", conclusion: "string" });
        if (String(r.runId) !== who.claims.run_id || String(r.attempt) !== who.claims.run_attempt) {
            refuse(403, "a run writes only its own durations");
        }
    }
    const columns = [
        "run_id",
        "attempt",
        "workflow",
        "job",
        "step",
        "task",
        "sha",
        "kind",
        "started_at",
        "ms",
        "conclusion",
    ];
    // A row with no start, or of a canceled step, is one no read answers (the trend, medians and lastSeen read only
    // started, not canceled rows), so it is not stored: each cost three rows written (the row and both duration
    // indexes) and an nx task row carries no start (#11610).
    const values = rows
        .filter((r) => r.startedAt != null && r.conclusion !== "cancelled")
        .map((r) => [
            r.runId,
            r.attempt,
            r.workflow,
            r.job,
            r.step ?? "",
            r.task ?? "",
            r.sha,
            who.kind,
            r.startedAt,
            r.ms,
            r.conclusion,
        ]);
    if (!values.length) return { stored: 0, kind: who.kind, trend: [], lastSeen: {} };
    await db.batch(inserts(db, "duration", columns, values));
    // absent, never a guess, until the summary tables are whole (summariesReady)
    if (!(await summariesReady(db))) return { stored: values.length, kind: who.kind };
    const workflows = [...new Set(rows.map((r) => r.workflow))];
    return {
        stored: values.length,
        kind: who.kind,
        trend: await trendFor(db, who.kind, rows, body.budgets, nowMs),
        lastSeen: await lastSeenFor(db, who.kind, workflows, nowMs),
    };
}

// A test shard's duration history (tools/vitest-time-budget.mjs). Any credential reads; only master's own runs
// write, so a pull request's slow test never moves the medians master is judged by.
const TESTS_PATH = "/v1/durations/tests/";
const HISTORY_WRITERS = new Set(["full", "bisect", "base"]);
const HISTORY_MAX = 1_900_000; // D1 keeps a value up to 2 MB

async function getTestDurations(_query, _who, db, _nowMs, name) {
    const row = await db.prepare("SELECT body FROM test_durations WHERE name = ?").bind(name).first();
    return row ? JSON.parse(row.body) : {};
}

async function putTestDurations(body, who, db, nowMs, name) {
    if (!HISTORY_WRITERS.has(who.kind)) refuse(403, "only master's own runs write a test duration history");
    if (!body || typeof body !== "object" || Array.isArray(body)) refuse(400, "the history must be an object");
    const text = JSON.stringify(body);
    if (text.length > HISTORY_MAX) refuse(413, `a history holds at most ${HISTORY_MAX} bytes`);
    await db
        .prepare("INSERT OR REPLACE INTO test_durations (name, body, updated_at, run_id) VALUES (?, ?, ?, ?)")
        .bind(name, text, nowMs, Number(who.claims.run_id))
        .run();
    return { stored: true };
}

// approved and refused: release.yml's promotion after the owner's screenshot approval (tools/channel/resume.mjs);
// refused is its screenshot gate's refusal, which a later promotion may retry (#6783); rejected is an abandon
// deferred: an attempt-1 red waiting for its same-commit re-run, which the pick does not take as judged
const VERDICTS = new Set([
    "green-clean",
    "green-images",
    "red",
    "owner-item",
    "approved",
    "rejected",
    "refused",
    "deferred",
]);

// The full run's verdict on its candidate (channels 5): only master's release.yml writes it, under its own run.
async function postVerdict(body, who, db, nowMs) {
    const ref = String(who.claims?.job_workflow_ref);
    // nightly-abandon.yml records only the abandoned head's rejection
    const abandon = ref.includes("/nightly-abandon.yml@") && body?.state === "rejected";
    if (who.kind !== "full" || !(ref.includes("/release.yml@") || abandon)) {
        refuse(403, "only master's own release.yml records a verdict");
    }
    need(body, { sha: "string", state: "string" });
    if (!VERDICTS.has(body.state)) refuse(400, `state must be one of ${[...VERDICTS].join(", ")}`);
    if (body.issue != null && !Number.isInteger(body.issue)) refuse(400, "issue must be an issue number");
    const { meta } = await db
        .prepare(
            "INSERT OR IGNORE INTO verdict (run_id, attempt, sha, state, lane, issue, at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(
            Number(who.claims.run_id),
            Number(who.claims.run_attempt),
            body.sha,
            body.state,
            body.lane ?? null,
            body.issue ?? null,
            nowMs,
        )
        .run();
    return { stored: meta.changes === 1 };
}

// A master build kept its site as artifact site-<sha> in this run: the full run's candidate pick reads it.
async function postSite(body, who, db, nowMs) {
    if (who.kind !== "site") refuse(403, "only master's own deploy-pages.yml records a site");
    if (!/^[0-9a-f]{40}$/.test(body?.sha ?? "")) refuse(400, "sha must be a full commit id");
    const { meta } = await db
        .prepare("INSERT OR IGNORE INTO site (sha, built_at, run_id) VALUES (?, ?, ?)")
        .bind(body.sha, nowMs, Number(who.claims.run_id))
        .run();
    return { stored: meta.changes === 1, sha: body.sha };
}

function baseCheckOf(body, who) {
    if (who.kind !== "pr") refuse(403, "only a pull request's ci.yml asks for a base check");
    if (!/^[0-9a-f]{7,40}$/.test(body?.base ?? "")) refuse(400, "base must be a commit id");
    for (const field of ["file", "variant"]) {
        if (typeof body[field] !== "string" || !body[field] || body[field].length > 300) {
            refuse(400, `${field} must be a string of 1 to 300 characters`);
        }
    }
    return [body.base, body.file, body.variant, Number(who.claims.run_id), Number(who.claims.run_attempt)];
}

// A pull request's base check (#3925, 6.3): the first ask for a base, file and variant answers `dispatch: true`;
// a later ask by another run (another pull request, a re-run) answers false, so base-check.yml runs once per test
// per base. The run holding the claim is answered true again (#7265): the client re-sends an ask whose answer was
// lost, and that re-send must not cost the check. The no-op update counts as a change only for the holder.
async function postBaseCheck(body, who, db, nowMs) {
    const [base, file, variant, runId, attempt] = baseCheckOf(body, who);
    const pr = Number.isInteger(body.pr) ? body.pr : null;
    const { meta } = await db
        .prepare(
            "INSERT INTO base_check (base, file, variant, pr, asked_at, run_id, attempt) VALUES (?, ?, ?, ?, ?, ?, ?) " +
                "ON CONFLICT (base, file, variant) DO UPDATE SET asked_at = asked_at " +
                "WHERE run_id = excluded.run_id AND attempt = excluded.attempt",
        )
        .bind(base, file, variant, pr, nowMs, runId, attempt)
        .run();
    return { dispatch: meta.changes === 1 };
}

// The run holding a base check's claim gives it back when it could not dispatch the check (#7265), so the next pull
// request that asks dispatches it. Another run's claim is left alone.
async function deleteBaseCheck(body, who, db) {
    const [base, file, variant, runId, attempt] = baseCheckOf(body, who);
    const { meta } = await db
        .prepare("DELETE FROM base_check WHERE base = ? AND file = ? AND variant = ? AND run_id = ? AND attempt = ?")
        .bind(base, file, variant, runId, attempt)
        .run();
    return { released: meta.changes === 1 };
}

const SHA = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;

// A channel moved (channels 3): release.yml's site job records the nightly promotion it deployed, with the sha256
// of the site asset and channel.json, one row per run: a re-run of the site job (which re-packs channel.json, so
// its sha256 changes) replaces that run's hashes, so promote.yml compares against what is hung now. It keeps the
// row's time: a re-run never makes an older promotion the newest nightly.
// Only master's own release.yml writes it, through the nightly-site.yml it calls (whose token names that file: #5135,
// every record was refused until then); age:nightly (GET /v1/release-state) counts from the newest row.
async function postChannelMove(body, who, db, nowMs) {
    const release = who.kind === "full" && String(who.claims.job_workflow_ref).includes("/release.yml@");
    if (!release && who.kind !== "nightly-site") {
        refuse(403, "only master's own release.yml records a channel move");
    }
    if (body?.channel !== "nightly") refuse(400, "channel must be nightly");
    if (!SHA.test(body.sha ?? "")) refuse(400, "sha must be a full commit id");
    if (body.versionCommit != null && !SHA.test(body.versionCommit))
        refuse(400, "versionCommit must be a full commit id");
    for (const field of ["siteSha256", "channelSha256"]) {
        if (!SHA256.test(body[field] ?? "")) refuse(400, `${field} must be a sha256`);
    }
    const runId = Number(who.claims.run_id);
    const seen = await db
        .prepare("SELECT 1 FROM channel_move WHERE channel = ? AND sha = ? AND run_id = ?")
        .bind(body.channel, body.sha, runId)
        .first();
    if (seen) {
        await db
            .prepare(
                "UPDATE channel_move SET version_commit = ?, site_sha256 = ?, channel_sha256 = ? WHERE channel = ? AND sha = ? AND run_id = ?",
            )
            .bind(body.versionCommit ?? null, body.siteSha256, body.channelSha256, body.channel, body.sha, runId)
            .run();
        return { stored: true, replaced: true };
    }
    await db
        .prepare(
            "INSERT INTO channel_move (channel, sha, at, version_commit, site_sha256, channel_sha256, run_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(body.channel, body.sha, nowMs, body.versionCommit ?? null, body.siteSha256, body.channelSha256, runId)
        .run();
    return { stored: true };
}

// What promote.yml checks a nightly's assets and verdict against (`?sha=<sha>`, the tested commit of a site-<sha>
// release): the newest nightly channel move of that commit, with the sha256 of site.tar.zst and channel.json its
// site job hung, and the commit's latest verdict. No move recorded: 404, and the promotion refuses.
async function getSite(query, _who, db) {
    const sha = query.get("sha") ?? "";
    if (!SHA.test(sha)) refuse(400, "sha must be a full commit id");
    const move = await db
        .prepare(
            "SELECT version_commit AS versionCommit, site_sha256 AS siteSha256, channel_sha256 AS channelSha256, at AS movedAt FROM channel_move WHERE channel = 'nightly' AND sha = ? ORDER BY at DESC LIMIT 1",
        )
        .bind(sha)
        .first();
    if (!move) refuse(404, `no nightly channel move of ${sha}`);
    const verdict = await db
        .prepare("SELECT state FROM verdict WHERE sha = ? ORDER BY at DESC LIMIT 1")
        .bind(sha)
        .first();
    return { sha, ...move, verdict: verdict?.state ?? null };
}

// The held nightly candidate (channels-pipeline.md section 3): release.yml's verdict sets it on a deciding run that
// is not green-clean, a fix forward moves its head, a promotion or an abandon clears it ({ clear: true, base, head }).
// Only master's own release.yml writes it, release-rerun.yml for a red run it does not re-run, and
// nightly-abandon.yml, which only clears it.
async function postHold(body, who, db, nowMs) {
    const ref = String(who.claims?.job_workflow_ref);
    const abandon = ref.includes("/nightly-abandon.yml@");
    if (who.kind !== "full" || !(ref.includes("/release.yml@") || ref.includes("/release-rerun.yml@") || abandon)) {
        refuse(403, "only master's own release.yml or release-rerun.yml holds a candidate");
    }
    if (body?.clear === true) {
        // with base and head, only that hold: an abandon racing a train never clears a hold it did not read
        if (body.base != null || body.head != null) {
            const { meta } = await db
                .prepare("DELETE FROM candidate WHERE id = 1 AND base = ? AND head = ?")
                .bind(String(body.base), String(body.head))
                .run();
            return { cleared: meta.changes === 1 };
        }
        if (abandon) refuse(400, "nightly-abandon.yml clears only the hold it names (base and head)");
        const { meta } = await db.prepare("DELETE FROM candidate WHERE id = 1").run();
        return { cleared: meta.changes === 1 };
    }
    if (abandon) refuse(403, "nightly-abandon.yml only clears a hold");
    if (!SHA.test(body?.base ?? "") || !SHA.test(body?.head ?? ""))
        refuse(400, "base and head must be full commit ids");
    if (body.issue != null && !Number.isInteger(body.issue)) refuse(400, "issue must be an issue number");
    const held = await db.prepare("SELECT base FROM candidate WHERE id = 1").first();
    // one hold at a time: a new base replaces a hold only after it is cleared
    if (held && held.base !== body.base) refuse(409, `nightly is already held on ${held.base}`);
    await db
        .prepare("INSERT OR REPLACE INTO candidate (id, base, head, issue, at) VALUES (1, ?, ?, ?, ?)")
        .bind(body.base, body.head, body.issue ?? null, nowMs)
        .run();
    return { held: true };
}

// The rolling screenshot slices (design/visual-testing/early-capture.md, 4c). Only master's story-slices.yml writes
// captures, each row under its own run; only ci.yml's push build of a master commit writes that commit's reach.
// Every read answers only a story's newest capture, newest by run id then attempt, never by write time: a late re-run
// of an older slice must not hide a newer slice's render. Rows older than 7 days that are not a story's newest are
// pruned on each write (no cron here).
const CAPTURE_STATUSES = new Set(["unchanged", "changed", "new", "unseeded", "unstable", "failed"]);
// what the owner's rolling queue can hold, before the tree and reach checks its consumers apply (4d)
const QUEUE_STATUSES = new Set(["changed", "new", "unseeded"]);
const NOTIFY_KINDS = new Set(["queue", "slot"]);
const STORY_ROWS_MAX = 2000;
const STORY_KEEP_MS = 7 * 86_400_000;

function text(value, name, { optional = false } = {}) {
    if (optional && value == null) return null;
    if (typeof value !== "string" || !value || value.length > 300)
        refuse(400, `${name} must be a string of 1 to 300 characters`);
    return value;
}

function storyRows(captures) {
    if (!Array.isArray(captures) || captures.length > STORY_ROWS_MAX)
        refuse(400, `captures must be a list of at most ${STORY_ROWS_MAX}`);
    return captures.map((c) => {
        if (!CAPTURE_STATUSES.has(c?.status)) refuse(400, `status must be one of ${[...CAPTURE_STATUSES].join(", ")}`);
        return [
            text(c.project, "project"),
            text(c.story, "story"),
            c.mode == null ? "" : text(c.mode, "mode"),
            c.status,
            text(c.hash, "hash", { optional: true }),
            text(c.baselineHash, "baselineHash", { optional: true }),
        ];
    });
}

async function postStoryCaptures(body, who, db, nowMs) {
    if (who.kind !== "slice") refuse(403, "only master's own story-slices.yml records story captures");
    if (!SHA.test(body?.sha ?? "")) refuse(400, "sha must be a full commit id");
    if (!SHA.test(body.baselinesTree ?? "")) refuse(400, "baselinesTree must be a full tree id");
    const artifact = text(body.artifact, "artifact");
    const notified = body.notified ?? [];
    if (!Array.isArray(notified) || !notified.every((k) => NOTIFY_KINDS.has(k)))
        refuse(400, `notified must list some of ${[...NOTIFY_KINDS].join(", ")}`);
    const run = [Number(who.claims.run_id), Number(who.claims.run_attempt)];
    const rows = storyRows(body.captures).map(([project, story, mode, status, hash, baselineHash]) => [
        project,
        story,
        mode,
        body.sha,
        body.baselinesTree,
        ...run,
        artifact,
        status,
        hash,
        baselineHash,
        nowMs,
    ]);
    const units = body.units ?? [];
    if (!Array.isArray(units) || units.length > STORY_ROWS_MAX)
        refuse(400, `units must be a list of at most ${STORY_ROWS_MAX}`);
    const unitRows = units.map((u) => [text(u?.project, "project"), text(u?.unit, "unit"), body.sha, ...run, nowMs]);
    const columns = ["project", "story", "mode", "sha", "baselines_tree", "run_id", "attempt", "artifact"];
    const captureInserts = inserts(db, "story_capture", [...columns, "status", "hash", "baseline_hash", "at"], rows);
    const results = await db.batch([
        ...captureInserts,
        ...inserts(db, "story_unit", ["project", "unit", "sha", "run_id", "attempt", "at"], unitRows),
        ...notified.map((kind) =>
            db.prepare("INSERT OR REPLACE INTO story_notify (kind, at) VALUES (?, ?)").bind(kind, nowMs),
        ),
        db
            .prepare(
                `DELETE FROM story_capture WHERE at < ? AND EXISTS (SELECT 1 FROM story_capture n WHERE n.project = story_capture.project
                 AND n.story = story_capture.story AND n.mode = story_capture.mode
                 AND (n.run_id > story_capture.run_id OR (n.run_id = story_capture.run_id AND n.attempt > story_capture.attempt)))`,
            )
            .bind(nowMs - STORY_KEEP_MS),
        db
            .prepare(
                `DELETE FROM story_unit WHERE at < ? AND EXISTS (SELECT 1 FROM story_unit n WHERE n.project = story_unit.project
                 AND n.unit = story_unit.unit
                 AND (n.run_id > story_unit.run_id OR (n.run_id = story_unit.run_id AND n.attempt > story_unit.attempt)))`,
            )
            .bind(nowMs - STORY_KEEP_MS),
        db.prepare("DELETE FROM story_reach WHERE at < ?").bind(nowMs - STORY_KEEP_MS),
    ]);
    const stored = results.slice(0, captureInserts.length).reduce((n, r) => n + r.meta.changes, 0);
    return { stored };
}

async function postStoryReach(body, who, db, nowMs) {
    if (who.kind !== "master") refuse(403, "only ci.yml's own push build of master records story reach");
    if (body?.sha !== who.claims.sha) refuse(403, "a master build records only its own commit's reach");
    const units = body.units;
    if (!Array.isArray(units) || units.length > STORY_ROWS_MAX)
        refuse(400, `units must be a list of at most ${STORY_ROWS_MAX}`);
    const rows = units.map((u) => [body.sha, text(u, "unit"), nowMs]);
    if (!rows.length) return { stored: 0 };
    const results = await db.batch(inserts(db, "story_reach", ["sha", "unit", "at"], rows));
    return { stored: results.reduce((n, r) => n + r.meta.changes, 0) };
}

// Each story's and unit's newest row, and each story's first unapproved render since its last unchanged one (the
// first bounds tools/full-run.mjs's ordering pick rule, early-capture.md 4e), are kept on write by migration 0014's
// triggers: computing them here scanned a week of story_capture rows four times a call, about 750,000 rows read,
// and spent the daily D1 read cap (#9974). A read is one row per story and per unit.
async function getStoryCaptures(_query, _who, db) {
    const [{ results: newest }, last, { results: notified }, { results: units }] = await Promise.all([
        db
            .prepare(
                `SELECT project, story, mode, sha, baselines_tree, run_id, attempt, artifact, status, hash, baseline_hash, at,
                 first_unapproved FROM story_newest ORDER BY project, story, mode`,
            )
            .all(),
        db.prepare("SELECT sha, at FROM story_newest ORDER BY run_id DESC, attempt DESC, at DESC LIMIT 1").first(),
        db.prepare("SELECT kind, at FROM story_notify").all(),
        db.prepare("SELECT project, unit, sha, at FROM unit_newest ORDER BY project, unit").all(),
    ]);
    const statuses = {};
    for (const c of newest) statuses[c.status] = (statuses[c.status] ?? 0) + 1;
    const when = Object.fromEntries(notified.map((n) => [n.kind, n.at]));
    return {
        captures: newest.map((c) => ({
            project: c.project,
            story: c.story,
            mode: c.mode,
            sha: c.sha,
            baselinesTree: c.baselines_tree,
            runId: c.run_id,
            attempt: c.attempt,
            artifact: c.artifact,
            status: c.status,
            hash: c.hash,
            baselineHash: c.baseline_hash,
            at: c.at,
            ...(QUEUE_STATUSES.has(c.status) && {
                firstUnapprovedSha: c.first_unapproved ?? c.sha,
            }),
        })),
        summary: {
            stories: newest.length,
            lastSliced: last ? { sha: last.sha, at: last.at } : null,
            oldestNewestAt: newest.length ? Math.min(...newest.map((c) => c.at)) : null,
            statuses,
            queue: newest.filter((c) => QUEUE_STATUSES.has(c.status)).length,
        },
        notified: Object.fromEntries([...NOTIFY_KINDS].map((k) => [k, when[k] ?? null])),
        // when each slice unit was last captured whole: the slice planner's rotation (tools/channel/story-slices.mjs)
        units: units.map((u) => ({ project: u.project, unit: u.unit, sha: u.sha, at: u.at })),
    };
}

// The story units the listed master commits reach (`?shas=<sha>,<sha>`, at most MAX_PARAMS, which D1 binds): the slice planner renders them
// first. Ordering only, never a reason to skip a render (early-capture.md, 2d).
async function getStoryReach(query, _who, db) {
    const shas = (query.get("shas") ?? "").split(",").filter(Boolean);
    if (!shas.length || shas.length > MAX_PARAMS || !shas.every((s) => SHA.test(s)))
        refuse(400, `shas lists 1 to ${MAX_PARAMS} full commit ids`);
    const { results } = await db
        .prepare(`SELECT sha, unit FROM story_reach WHERE sha IN (${shas.map(() => "?").join(",")}) ORDER BY sha, unit`)
        .bind(...shas)
        .all();
    return { reach: results.map((r) => ({ sha: r.sha, unit: r.unit })) };
}

const ROUTES = {
    "POST /v1/hold": postHold,
    "POST /v1/verdicts": postVerdict,
    "POST /v1/invocations": postInvocation,
    "POST /v1/failures": postFailures,
    "POST /v1/durations": postDurations,
    "POST /v1/issues": postIssue,
    "POST /v1/sites": postSite,
    "POST /v1/base-checks": postBaseCheck,
    "DELETE /v1/base-checks": deleteBaseCheck,
    "POST /v1/channel-moves": postChannelMove,
    "POST /v1/story-captures": postStoryCaptures,
    "POST /v1/story-reach": postStoryReach,
    // Reads take any credential (5.4) and answer from the stored records only.
    "GET /v1/plan": getPlan,
    "GET /v1/quarantine": getQuarantine,
    "GET /v1/candidate": getCandidate,
    "GET /v1/release-state": getReleaseState,
    "GET /v1/site": getSite,
    "GET /v1/failures": getFailures,
    "GET /v1/durations/medians": getMedians,
    "GET /v1/story-captures": getStoryCaptures,
    "GET /v1/story-reach": getStoryReach,
    [`GET ${TESTS_PATH}:name`]: getTestDurations,
    [`PUT ${TESTS_PATH}:name`]: putTestDurations,
};

// The Worker's own D1 use (#9784): every statement's meta.rows_read and meta.rows_written, summed per UTC day and
// route. Each isolate keeps its counts in memory and adds them to usage_day (one row per day and route) at most once
// a minute or every 50 requests, then reads the day's and the UTC month's totals back: what the caps are checked
// against. The month caps are the plan's included rows; the daily caps are higher runaway guards, so a burst day
// within the month's budget keeps answering (#11610). Past a read cap every route but /v1/health and /v1/usage
// answers 429; past only a write cap, only the writes (every method but GET) do, and reads keep answering. Each
// until the day or month ends. ponytail: counts an isolate holds when it is evicted are lost, and isolates each see
// the others' use only up to their last flush, so a day may run a little past its cap; both are small next to the
// caps.
const FLUSH_MS = 60_000;
const FLUSH_REQUESTS = 50;
const USAGE_DAYS_MAX = 90;
const UNMETERED = new Set(["GET /v1/health", "GET /v1/usage"]);
/**
 * An empty usage meter: the isolate has one, and a test makes its own.
 * @returns the meter
 */
export const usageMeter = () => ({ day: null, pending: new Map(), requests: 0, flushedAt: -Infinity, total: null });
const NO_USE = { read: 0, written: 0, monthRead: 0, monthWritten: 0 };
const isolateMeter = usageMeter();
const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

// env.DB, counting what each statement reads and writes into `count`. first() is all()'s first row, as D1 defines
// it, so its meta is counted too.
function metered(db, count) {
    const add = (meta) => {
        count.read += meta?.rows_read ?? 0;
        count.written += meta?.rows_written ?? 0;
    };
    const wrap = (stmt) => ({
        stmt,
        bind: (...args) => wrap(stmt.bind(...args)),
        all: async () => {
            const r = await stmt.all();
            add(r.meta);
            return r;
        },
        first: async () => {
            const r = await stmt.all();
            add(r.meta);
            return r.results[0] ?? null;
        },
        run: async () => {
            const r = await stmt.run();
            add(r.meta);
            return r;
        },
    });
    return {
        prepare: (sql) => wrap(db.prepare(sql)),
        batch: async (statements) => {
            const results = await db.batch(statements.map((s) => s.stmt));
            for (const r of results) add(r.meta);
            return results;
        },
    };
}

function capsOf(env) {
    const cap = (v) => (Number(v) > 0 ? Number(v) : Infinity);
    return {
        rowsRead: cap(env.DAILY_ROWS_READ_CAP),
        rowsWritten: cap(env.DAILY_ROWS_WRITTEN_CAP),
        monthRowsRead: cap(env.MONTHLY_ROWS_READ_CAP),
        monthRowsWritten: cap(env.MONTHLY_ROWS_WRITTEN_CAP),
    };
}

// The day's and month's use as this isolate knows it: the totals of its last flush and what it counted since.
function usedNow(meter) {
    const used = { ...(meter.total ?? NO_USE) };
    for (const c of meter.pending.values()) {
        used.read += c.read;
        used.written += c.written;
        used.monthRead += c.read;
        used.monthWritten += c.written;
    }
    return used;
}

// The spent cap that refuses this request, or null: a read cap refuses every route, a write cap only writes. The
// latest end of the spent caps is when the request may come again.
function overCap(meter, env, day, method) {
    if (meter.day !== day) return null;
    const caps = capsOf(env);
    const used = usedNow(meter);
    const dayEnd = Date.parse(`${day}T00:00:00Z`) + 86_400_000;
    const monthEnd = Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 1);
    const spent = [
        ["rows read today", used.read >= caps.rowsRead, dayEnd],
        ["rows read this month", used.monthRead >= caps.monthRowsRead, monthEnd],
        ...(method === "GET"
            ? []
            : [
                  ["rows written today", used.written >= caps.rowsWritten, dayEnd],
                  ["rows written this month", used.monthWritten >= caps.monthRowsWritten, monthEnd],
              ]),
    ].filter(([, over]) => over);
    if (!spent.length) return null;
    // the latest end among the spent caps: the request is refused until every one of them has reset
    const next = Math.max(...spent.map(([, , end]) => end));
    return { caps, used, next, which: spent.map(([name]) => name).join(", ") };
}

async function flushUsage(meter, db, now) {
    const day = meter.day;
    const rows = [...meter.pending].map(([route, c]) => [day, route, c.requests, c.read, c.written]);
    meter.pending = new Map();
    meter.requests = 0;
    meter.flushedAt = now;
    const count = { read: 0, written: 0 };
    const m = metered(db, count);
    const statements = rows.map((r) =>
        m
            .prepare(
                `INSERT INTO usage_day (day, route, requests, rows_read, rows_written) VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT (day, route) DO UPDATE SET requests = requests + excluded.requests,
                   rows_read = rows_read + excluded.rows_read, rows_written = rows_written + excluded.rows_written`,
            )
            .bind(...r),
    );
    if (statements.length) await m.batch(statements);
    // the month's rows of usage_day, about one per route and day: a few hundred
    const total = await m
        .prepare(
            `SELECT coalesce(sum(CASE WHEN day = ?1 THEN rows_read END), 0) AS read,
               coalesce(sum(CASE WHEN day = ?1 THEN rows_written END), 0) AS written,
               coalesce(sum(rows_read), 0) AS monthRead, coalesce(sum(rows_written), 0) AS monthWritten
             FROM usage_day WHERE day >= ?2 AND day <= ?1`,
        )
        .bind(day, `${day.slice(0, 7)}-01`)
        .first();
    meter.total = {
        read: total.read,
        written: total.written,
        monthRead: total.monthRead,
        monthWritten: total.monthWritten,
    };
    // the flush's own use is counted too, in the next flush
    meter.pending.set("(usage)", { requests: 0, ...count });
}

async function recordUsage(meter, db, route, count, now) {
    const day = utcDay(now);
    if (meter.day !== day) {
        // a new day: what the isolate counted yesterday still goes to yesterday
        if (meter.day && meter.pending.size) await flushUsage(meter, db, now);
        meter.day = day;
        meter.total = null;
        meter.flushedAt = -Infinity;
    }
    const c = meter.pending.get(route) ?? { requests: 0, read: 0, written: 0 };
    c.requests += 1;
    c.read += count.read;
    c.written += count.written;
    meter.pending.set(route, c);
    meter.requests += 1;
    if (meter.requests >= FLUSH_REQUESTS || now - meter.flushedAt >= FLUSH_MS) await flushUsage(meter, db, now);
}

/**
 * GET /v1/usage?days=N : the Worker's D1 use per UTC day (newest first) and route, the last N days (7 by default,
 * at most 90) with today, and the UTC month's totals so far; a minute or so behind, as each isolate adds its counts.
 * Public, like /v1/health.
 * @param query `days`
 * @param db the D1 database
 * @param now milliseconds
 * @param env the Worker's vars (the caps)
 * @returns `{ caps: { rowsRead, rowsWritten, monthRowsRead, monthRowsWritten }, month: { month, rowsRead,
 *   rowsWritten }, days: [{ day, requests, rowsRead, rowsWritten, routes: { "<METHOD path>": { requests, rowsRead,
 *   rowsWritten } } }] }`; a cap not set is null
 */
async function getUsage(query, db, now, env) {
    const days = Math.min(Math.max(Math.trunc(Number(query.get("days") ?? 7)) || 7, 1), USAGE_DAYS_MAX);
    const { results } = await db
        .prepare(
            "SELECT day, route, requests, rows_read, rows_written FROM usage_day WHERE day >= ? ORDER BY day DESC, route",
        )
        .bind(utcDay(now - (days - 1) * 86_400_000))
        .all();
    const out = [];
    for (const r of results) {
        if (out.at(-1)?.day !== r.day) out.push({ day: r.day, requests: 0, rowsRead: 0, rowsWritten: 0, routes: {} });
        const d = out.at(-1);
        d.routes[r.route] = { requests: r.requests, rowsRead: r.rows_read, rowsWritten: r.rows_written };
        d.requests += r.requests;
        d.rowsRead += r.rows_read;
        d.rowsWritten += r.rows_written;
    }
    const month = utcDay(now).slice(0, 7);
    const sums = await db
        .prepare(
            "SELECT coalesce(sum(rows_read), 0) AS rowsRead, coalesce(sum(rows_written), 0) AS rowsWritten FROM usage_day WHERE day >= ?",
        )
        .bind(`${month}-01`)
        .first();
    const caps = Object.fromEntries(Object.entries(capsOf(env)).map(([k, n]) => [k, Number.isFinite(n) ? n : null]));
    return { caps, month: { month, rowsRead: sums.rowsRead, rowsWritten: sums.rowsWritten }, days: out };
}

// The route key and its one path parameter: `/v1/durations/tests/<name>` names a history.
function routeOf(method, pathname) {
    if (!pathname.startsWith(TESTS_PATH)) return [`${method} ${pathname}`, undefined];
    const raw = pathname.slice(TESTS_PATH.length);
    const name = /^[\w.-]{1,128}$/.test(raw) ? raw : "";
    if (!name) refuse(400, "a history name is 1 to 128 letters, digits, '.', '_' or '-'");
    return [`${method} ${TESTS_PATH}:name`, name];
}

/**
 * Answers one request.
 * @param request the request
 * @param env the bindings: DB, REPOSITORY_ID, DEPLOY_REPOSITORY_IDS, LOCAL_TOKEN_HASHES
 * @param [deps] what tests inject
 * @param [deps.fetch] the fetch that reads GitHub's OIDC key set
 * @param [deps.now] the current time in milliseconds
 * @param [deps.keys] the OIDC signing key cache (keyCache()); the isolate's own by default
 * @param [deps.meter] the D1 usage meter (usageMeter()); the isolate's own by default
 * @returns the response
 */
export async function handle(
    request,
    env,
    { fetch: doFetch = fetch, now = Date.now(), keys = isolateKeys, meter = isolateMeter } = {},
) {
    const { pathname, searchParams } = new URL(request.url);
    const count = { read: 0, written: 0 };
    const db = metered(env.DB, count);
    let routeKey = "(unknown)";
    try {
        return await answer(request, env, { pathname, searchParams, doFetch, now, keys, meter, db }, (k) => {
            routeKey = k;
        });
    } finally {
        // a failed count never costs the answer
        await recordUsage(meter, env.DB, routeKey, count, now).catch((e) => console.log(`usage: ${e.message}`));
    }
}

async function answer(request, env, { pathname, searchParams, doFetch, now, keys, meter, db }, named) {
    try {
        if (request.method === "GET" && pathname === "/v1/health") {
            named("GET /v1/health");
            await db.prepare("SELECT 1").first();
            return json({ ok: true, schema: 1 });
        }
        if (request.method === "GET" && pathname === "/v1/usage") {
            named("GET /v1/usage");
            return json(await getUsage(searchParams, db, now, env));
        }
        const [key, name] = routeOf(request.method, pathname);
        const route = ROUTES[key] ?? refuse(404, `no ${request.method} ${pathname}`);
        named(key);
        const over = UNMETERED.has(key) ? null : overCap(meter, env, utcDay(now), request.method);
        if (over) return capped(over, now);
        const who = await authenticate(request, env, doFetch, now, keys);
        const body =
            request.method === "GET"
                ? searchParams
                : await request.json().catch(() => refuse(400, "the body is not JSON"));
        return json(await route(body, who, db, now, name));
    } catch (error) {
        if (error instanceof Refused) return json({ error: error.message }, error.status);
        console.error(`${request.method} ${pathname} failed: ${error.stack ?? error}`);
        return json({ error: "internal error" }, 500);
    }
}

// 429 past a cap, until it resets: clients take it as the store unavailable and fail open
function capped({ caps, used, next, which }, now) {
    const error =
        `the results store's D1 cap is spent (${which}; today ${used.read} read of ${caps.rowsRead}, ` +
        `${used.written} written of ${caps.rowsWritten}; this month ${used.monthRead} read of ${caps.monthRowsRead}, ` +
        `${used.monthWritten} written of ${caps.monthRowsWritten}); it answers again at ${new Date(next).toISOString()}`;
    return Response.json(
        {
            error,
            rowsRead: used.read,
            rowsWritten: used.written,
            monthRowsRead: used.monthRead,
            monthRowsWritten: used.monthWritten,
            caps,
        },
        { status: 429, headers: { "retry-after": String(Math.ceil((next - now) / 1000)) } },
    );
}
