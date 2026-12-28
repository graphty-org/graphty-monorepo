// The write side of the health API (design/ci/health-dashboard.md, sections 10.2 and 10.5).
//
// CI posts the results service's own bodies to the same paths (POST /v1/invocations, /failures, /durations,
// /verdicts); the HTTP API's JWT authorizer has already checked the token's signature, issuer, audience
// (graphty-health) and expiry, and this handler checks its claims the way tools/results-service does. This machine's
// writer posts {rows: [...]} to /v1/local/{invocations,push-runs,waits,grouping} with a bearer token whose SHA-256
// is in SSM.
// Every record becomes a raw item with a natural id, written through the model's putRaw, so a retried post replaces
// what it wrote before and the recomputed rollups never count it twice.

import { createHash, timingSafeEqual } from "node:crypto";

import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from "aws-lambda";

import { dynamoStore } from "../dynamo.js";
import { BENCH_PK, type BenchItem, benchKey, type BenchPoint, withPoint } from "../model/benchmarks.js";
import {
    BUMP_BRANCH,
    DAY,
    type LocalRunItem,
    type ObservationItem,
    oldestAt,
    putRaw,
    type RawItem,
    recordSource,
    type ShardRunItem,
    type StepItem,
    takeQuota,
    type TestItem,
    ttlAt,
} from "../model/index.js";
import type { Store } from "../model/store.js";
import { recordResults, ResultsRefused, TESTS_PATH } from "./results.js";

export const MAX_BODY_BYTES = 1_000_000;
export const MAX_ROWS = 5000;
/**
 * A row DynamoDB would refuse (an item over its 400 KB, a partition key over 2048 bytes), refused before the quota
 * is charged or anything is written, so the request is all or nothing. Below the hard limits for the copies' keys.
 */
const MAX_ITEM_BYTES = 300_000;
const MAX_TRIES = 3;
const MAX_ID_BYTES = 900; // under the 1024-byte sort key with the copies' prefix and suffix
export const LOCAL_TOKEN_PARAMETER = "/graphty-health/local-token-sha256";
export const REPOSITORY = "graphty-org/graphty-monorepo";
export const REPOSITORY_ID = "1122477634";
/** The site repositories (tools/channel/site-deploy.yml), by id: each writes only its own deploy durations. */
export const DEPLOY_REPOSITORIES: Record<string, string> = {
    "1429353022": "graphty-org/graphty-site",
    "1433424324": "graphty-org/graphty-nightly",
};
const MASTER = "refs/heads/master";
/** The workflows that may write from master, and the kind each writes (as tools/results-service). */
const MASTER_KINDS: Record<string, Kind> = {
    "release.yml": "full",
    "ci.yml": "full",
    "gpu.yml": "full",
    "hosts.yml": "full",
    "work-protection-macos.yml": "full",
    "bisect.yml": "bisect",
    "base-check.yml": "base",
    "restricted-cpu-stress.yml": "stress",
    "deploy-pages.yml": "site",
};
const OUTCOMES = new Set(["passed", "failed", "error", "infra", "cancelled"]);
const VERDICTS = new Set(["green-clean", "green-images", "red", "owner-item"]);
/** The results service's records (#3607, handlers/results.ts): these routes store nothing else. */
const RESULTS_ONLY = new Set([
    "issues",
    "channel-moves",
    "hold",
    "base-checks",
    "DELETE base-checks",
    "story-captures",
    "story-reach",
    "PUT durations/tests",
]);
const CI_ROUTES = new Set(["invocations", "failures", "durations", "verdicts", "sites", "benchmarks", ...RESULTS_ONLY]);
/** A test duration history's body: the results service takes up to 1.9 MB (handlers/results.ts HISTORY_MAX). */
const MAX_HISTORY_BYTES = 2_000_000;
/** The kinds the results service gives a master workflow's token (tools/results-service MASTER_KINDS). */
const RESULTS_KINDS: Record<string, string> = {
    ...MASTER_KINDS,
    "release-rerun.yml": "full",
    "nightly-abandon.yml": "full",
    "nightly-site.yml": "nightly-site",
    "story-slices.yml": "slice",
    "promote.yml": "promote",
};
/** Results in one benchmark post, and the longest benchmark name or source. */
const MAX_BENCH_ROWS = 1000;
const MAX_BENCH_NAME = 200;
const LOCAL_ROUTES = new Set(["invocations", "push-runs", "waits", "grouping", "benchmarks"]);
/**
 * What a local token writes to the results service (#3607), under /v1/local/results/: as the Worker takes it, only
 * `local.` test records and their failures. The JWT authorizer guards CI's own paths, so a local token cannot use them.
 */
const LOCAL_RESULTS = "/v1/local/results/";
const LOCAL_RESULTS_ROUTES = new Set(["invocations", "failures"]);
/**
 * The one benchmark source this machine may post (tools/interaction-latency.mjs, POST /v1/local/benchmarks): its
 * input latency suite runs here, on the GPU, never in CI. Any other source is CI's and stays master's workflows'.
 */
export const LOCAL_BENCH_SOURCE = "interaction-latency";

type Kind = "pr" | "full" | "bisect" | "base" | "stress" | "local" | "deploy" | "site";
type Claims = Record<string, string | number | boolean | string[] | undefined>;
interface Who {
    kind: Kind;
    claims: Claims;
}

class Refused extends Error {
    readonly status: number;
    readonly code: string;
    readonly params: Record<string, string | number>;
    constructor(status: number, code: string, params: Record<string, string | number> = {}) {
        super(code);
        this.status = status;
        this.code = code;
        this.params = params;
    }
}
const refuse = (status: number, code: string, params: Record<string, string | number> = {}): never => {
    throw new Refused(status, code, params);
};

const ssm = new SSMClient({});
// The local token's hash, re-read after LOCAL_TOKEN_TTL_MS so a rotation reaches warm containers.
const LOCAL_TOKEN_TTL_MS = 5 * 60_000;
let localTokenHash: { hash: string; until: number } | undefined;
let store: Store | undefined;

/**
 * POST /v1/{invocations,failures,durations,verdicts} (CI) and /v1/local/{invocations,push-runs,waits,grouping} (this
 * machine).
 * @param event - the HTTP API request, with the JWT claims on the CI routes
 * @returns 200 {stored}, or an error {code, params}
 */
export async function handler(
    event: APIGatewayProxyEventV2WithJWTAuthorizer,
): Promise<APIGatewayProxyStructuredResultV2> {
    try {
        return json(200, await ingest(event, Date.now()));
    } catch (error) {
        if (error instanceof Refused) {
            return json(error.status, { code: error.code, params: error.params });
        }
        if (error instanceof ResultsRefused) {
            return json(error.status, { error: error.message });
        }
        // DynamoDB refused a row's content (a key or an item over its size limit): the body's fault, not an
        // outage, so a 400 the local collector splits on; everything else stays a 500 it retries.
        // Only DynamoDB's size limits: any other ValidationException is our own bug and must stay a 500.
        const e = error as { name?: unknown; message?: unknown } | null;
        if (
            e?.name === "ValidationException" &&
            /item size (to update )?has exceeded|size of (hashkey|range ?key)|size of all range keys/i.test(
                String(e.message),
            )
        ) {
            console.error(JSON.stringify({ route: event.rawPath, refused: String(error) }));
            return json(400, { code: "row_refused" });
        }
        console.error(JSON.stringify({ route: event.rawPath, error: String(error) }));
        return json(500, { code: "internal" });
    }
}

async function ingest(event: APIGatewayProxyEventV2WithJWTAuthorizer, now: number): Promise<unknown> {
    if (event.rawPath.startsWith(LOCAL_RESULTS)) {
        return localResults(event, now);
    }
    const { raw, size, local, route, name } = requestOf(event);
    if (local && !(await localTokenOk(event.headers?.authorization, now))) {
        refuse(401, "unauthorized");
    }
    const body = bodyOf(raw, event.isBase64Encoded);
    const db = (store ??= dynamoStore(process.env.TABLE_NAME ?? "graphty-health"));
    const claims = event.requestContext.authorizer?.jwt?.claims ?? {};
    if (local) {
        return stored(await dashboardCopy(route, body, { kind: "local", claims: {} }, db, now), size, event);
    }
    // CI is answered as the results service answers it, so RESULTS_URL can name this API (#3607); with the dashboard's
    // own answer only where the results service has none.
    if (route === "invocations") {
        // a shard run's results copy only once the dashboard took it, so a refused record leaves no trace in either
        const dashboard = stored(await dashboardCopy(route, body, whoOf(claims), db, now), size, event);
        return (await resultsCopy(route, body, claims, db, now)) ?? dashboard;
    }
    // The results service's copy first, under its own claim rules: a post the dashboard refuses (a verdict state it
    // does not chart, nightly-abandon.yml's rejection) is still the results service's record, and answered as such.
    const answer = await resultsCopy(route, body, claims, db, now, name);
    if (RESULTS_ONLY.has(route)) {
        return answer;
    }
    try {
        const dashboard = stored(await dashboardCopy(route, body, whoOf(claims), db, now), size, event);
        return answer ?? dashboard;
    } catch (error) {
        // only a master workflow the dashboard does not list (nightly-site.yml's durations, nightly-abandon.yml's
        // verdict); every other refusal stands
        if (answer === undefined || !(error instanceof Refused) || error.code !== "wrong_workflow") {
            throw error;
        }
        log({ route: event.rawPath, dashboard: error.code });
        return answer;
    }
}

/**
 * A local token's results-service write (POST /v1/local/results/{invocations,failures}), answered and refused in the
 * Worker's shapes: kind `local`, ids under `local.` only, the results service's copy alone (as the Worker stored it).
 * @param event - the HTTP API request
 * @param now - the current time, in ms
 * @returns the Worker's answer
 */
async function localResults(event: APIGatewayProxyEventV2WithJWTAuthorizer, now: number): Promise<unknown> {
    const route = event.rawPath.slice(LOCAL_RESULTS.length);
    if (!(await localTokenOk(event.headers?.authorization, now))) {
        throw new ResultsRefused(401, "unknown local token");
    }
    if (!LOCAL_RESULTS_ROUTES.has(route)) {
        throw new ResultsRefused(403, "a local token writes only invocations and failures");
    }
    // the CI route's own 1 MB body cap
    const { raw } = requestOf({ ...event, rawPath: `/v1/${route}` });
    const db = (store ??= dynamoStore(process.env.TABLE_NAME ?? "graphty-health"));
    return recordResults(route, bodyOf(raw, event.isBase64Encoded), { kind: "local", claims: {} }, db, now);
}

function stored(
    { rows, kind }: { rows: number; kind: Kind },
    size: number,
    event: APIGatewayProxyEventV2WithJWTAuthorizer,
): { stored: number; kind: Kind } {
    log({ route: event.rawPath, kind, size, rows });
    return { stored: rows, kind };
}

// The dashboard's own rows of a post: checked, charged to the write quota and stored.
async function dashboardCopy(
    route: string,
    body: Record<string, unknown>,
    who: Who,
    db: Store,
    now: number,
): Promise<{ rows: number; kind: Kind }> {
    const { items, extra, source } = await itemsOf(route, body, who, db, now);
    // The cap is on the rows posted; the bookkeeping copies (INVTESTS, at most one per row) are charged below.
    if (items.length > MAX_ROWS) {
        refuse(413, "too_many_rows", { limit: MAX_ROWS });
    }
    checkSizes(items);
    if (!(await takeQuota(db, items.length + extra.length, now))) {
        refuse(429, "write_budget");
    }
    // The bookkeeping copies first: a failing try's INVTESTS rows exist before its test rows, so a passing retry
    // finds them even when a test write below fails.
    if (extra.length) {
        await db.batch(extra.map((put) => ({ put })));
    }
    await putRaw(db, items, now);
    await recordSource(db, source, now, { ok: true }, oldestAt(items));
    return { rows: items.length, kind: who.kind };
}

/**
 * The request's body, size and route, or a refusal of a body over 1 MB or an unknown route.
 * @param event - the HTTP API request
 * @returns the raw body, its size in bytes, whether it is a local post, and the route
 */
function requestOf(event: APIGatewayProxyEventV2WithJWTAuthorizer): {
    raw: string;
    size: number;
    local: boolean;
    route: string;
    name?: string;
} {
    const local = event.rawPath.startsWith("/v1/local/");
    const tests = !local && event.rawPath.startsWith(TESTS_PATH);
    const last = tests ? "durations/tests" : (event.rawPath.split("/").pop() ?? "");
    const method = event.requestContext.http?.method ?? "POST";
    const route = method === "POST" ? last : `${method} ${last}`;
    if (!(local ? LOCAL_ROUTES : CI_ROUTES).has(route)) {
        refuse(404, "unknown_route");
    }
    const raw = event.body ?? "";
    const size = Buffer.byteLength(raw, event.isBase64Encoded ? "base64" : "utf8");
    const limit = tests ? MAX_HISTORY_BYTES : MAX_BODY_BYTES;
    if (size > limit) {
        refuse(413, "too_large", { limit });
    }
    return { raw, size, local, route, name: tests ? event.rawPath.slice(TESTS_PATH.length) : undefined };
}

/**
 * The posted JSON object, or a refusal.
 * @param raw - the request body
 * @param base64 - whether it is base64 encoded
 * @returns the object
 */
function bodyOf(raw: string, base64: boolean): Record<string, unknown> {
    let body: unknown;
    try {
        body = JSON.parse(base64 ? Buffer.from(raw, "base64").toString("utf8") : raw);
    } catch {
        return refuse(400, "bad_json");
    }
    if (!body || typeof body !== "object") {
        refuse(400, "bad_body");
    }
    return body as Record<string, unknown>;
}

/**
 * Refuses a row over DynamoDB's key or item size before anything is charged or written.
 * @param items - the rows to check
 */
function checkSizes(items: RawItem[]): void {
    for (const item of items) {
        if (Buffer.byteLength(item.id) > MAX_ID_BYTES || Buffer.byteLength(JSON.stringify(item)) > MAX_ITEM_BYTES) {
            refuse(400, "row_refused", { id: item.id.slice(0, 200) });
        }
    }
}

/**
 * The kind a token's claims may write (tools/results-service kindOf), or a refusal.
 * @param claims - the OIDC token's claims
 * @returns the writer's kind with its claims
 */
export function whoOf(claims: Claims): Who {
    if (claims.repository_owner !== "graphty-org") {
        refuse(403, "wrong_owner");
    }
    const site = DEPLOY_REPOSITORIES[String(claims.repository_id)];
    if (site && claims.repository === site) {
        // Only the site repository's deploy.yml (tools/channel/site-deploy.yml) at its default branch: never a pull
        // request's, another branch's, or another workflow's (pull_request_target, workflow_run) token.
        const ref = String(claims.ref);
        if (
            claims.event_name === "pull_request" ||
            !/^refs\/heads\/(main|master)$/.test(ref) ||
            claims.job_workflow_ref !== `${site}/.github/workflows/deploy.yml@${ref}`
        ) {
            refuse(403, "deploy_from_default_branch_only");
        }
        return { kind: "deploy", claims };
    }
    if (claims.repository !== REPOSITORY || String(claims.repository_id) !== REPOSITORY_ID) {
        refuse(403, "wrong_repository");
    }
    if (claims.event_name === "pull_request") {
        return { kind: "pr", claims };
    }
    const prefix = `${REPOSITORY}/.github/workflows/`;
    const [path, at] = String(claims.job_workflow_ref ?? "").split("@");
    const file = path.startsWith(prefix) ? path.slice(prefix.length) : "";
    const kind = Object.hasOwn(MASTER_KINDS, file) ? MASTER_KINDS[file] : undefined;
    if (!kind || claims.ref !== MASTER || at !== MASTER) {
        return refuse(403, "wrong_workflow", { file });
    }
    return { kind, claims };
}

/**
 * The kind the results service gives a token's claims (tools/results-service kindOf), or a refusal.
 * @param claims - the OIDC token's claims
 * @returns the kind
 */
export function resultsKindOf(claims: Claims): string {
    const repo = String(claims.repository_id);
    if (claims.repository_owner !== "graphty-org") {
        throw new ResultsRefused(403, `owner ${String(claims.repository_owner)} may not write here`);
    }
    if (DEPLOY_REPOSITORIES[repo]) {
        return "deploy";
    }
    if (repo !== REPOSITORY_ID) {
        throw new ResultsRefused(403, `repository ${String(claims.repository)} may not write here`);
    }
    if (claims.event_name === "pull_request") {
        return "pr";
    }
    const prefix = `${REPOSITORY}/.github/workflows/`;
    const [path, at] = String(claims.job_workflow_ref).split("@");
    const file = path.startsWith(prefix) ? path.slice(prefix.length) : "";
    if (!Object.hasOwn(RESULTS_KINDS, file) || claims.ref !== MASTER || at !== MASTER) {
        throw new ResultsRefused(403, `${String(claims.job_workflow_ref)} on ${String(claims.ref)} may not write here`);
    }
    // ci.yml run by master's own push builds only; called by release.yml it is the full run
    const caller = String(claims.workflow_ref).split("@")[0];
    return file === "ci.yml" && claims.event_name === "push" && caller === path ? "master" : RESULTS_KINDS[file];
}

/**
 * Stores a CI post's results-service records (handlers/results.ts). On a route the dashboard also stores, a failure
 * is logged and never fails the dashboard's copy.
 * @param route - the route
 * @param body - the posted body
 * @param claims - the OIDC token's claims
 * @param db - the store
 * @param now - the current time, in ms
 * @param name - a test duration history's name, from its path
 * @returns the results service's answer
 */
async function resultsCopy(
    route: string,
    body: Record<string, unknown>,
    claims: Claims,
    db: Store,
    now: number,
    name?: string,
): Promise<unknown> {
    try {
        return await recordResults(route, body, { kind: resultsKindOf(claims), claims }, db, now, name);
    } catch (error) {
        if (RESULTS_ONLY.has(route)) {
            throw error;
        }
        log({ route, results: String(error) });
        return undefined;
    }
}

const runPrefix = (who: Who): string =>
    who.kind === "local" ? "local." : `${String(who.claims.run_id)}.${String(who.claims.run_attempt)}.`;
function ownId(id: unknown, who: Who): string {
    const prefix = runPrefix(who);
    if (typeof id !== "string" || !id.startsWith(prefix)) {
        refuse(403, "foreign_id", { prefix });
    }
    return id as string;
}

function need(o: Record<string, unknown>, fields: Record<string, "string" | "number">): void {
    for (const [name, type] of Object.entries(fields)) {
        if (typeof o[name] !== type || (type === "number" && !Number.isFinite(o[name]))) {
            refuse(400, "bad_field", { field: name, type });
        }
    }
}

const list = (v: unknown, field: string): Record<string, unknown>[] => {
    if (!Array.isArray(v) || !v.every((r) => r && typeof r === "object")) {
        refuse(400, "bad_field", { field, type: "list" });
    }
    return v as Record<string, unknown>[];
};

/**
 * "graphty-element-browser-3" and "compact-mantine+files" fold into their family.
 * @param variant - the shard variant
 * @returns the family name
 */
export const familyOf = (variant: string): string => variant.split("+")[0].replace(/-\d+$/, "");

type Extra = { pk: string; sk: string; [k: string]: unknown };
interface Built {
    items: RawItem[];
    /** Index items written beside the raw ones (not rows of a metric). */
    extra: Extra[];
    source: string;
}

async function localItems(
    route: string,
    body: Record<string, unknown>,
    who: Who,
    db: Store,
    now: number,
): Promise<RawItem[]> {
    const rows = list(body.rows, "rows");
    if (rows.length > MAX_ROWS) {
        refuse(413, "too_many_rows", { limit: MAX_ROWS });
    }
    const items: RawItem[] = [];
    for (const r of rows) {
        if (route === "invocations") {
            items.push(...(await invocationItems(r, who, db, now)).items);
        } else if (route === "push-runs") {
            items.push(pushRun(r));
        } else if (route === "grouping") {
            items.push(...groupingItems(r));
        } else {
            items.push(slotWait(r));
        }
    }
    return items;
}

async function itemsOf(route: string, body: Record<string, unknown>, who: Who, db: Store, now: number): Promise<Built> {
    if (who.kind === "local" && route === "benchmarks") {
        return { items: [], extra: await benchItems(body, who, db, now), source: "benchmarks" };
    }
    if (who.kind === "local") {
        // The grouping ledger writes once a day, so it is its own source with its own age limit.
        const source = route === "grouping" ? "grouping-ledger" : "local";
        return { items: await localItems(route, body, who, db, now), extra: [], source };
    }
    // As tools/results-service: a site repository writes only durations, deploy-pages.yml only its site and durations.
    if (
        (who.kind === "deploy" || who.kind === "site") &&
        route !== "durations" &&
        !(who.kind === "site" && route === "sites")
    ) {
        refuse(403, "wrong_route", { kind: who.kind });
    }
    if (route === "sites" && who.kind !== "site") {
        refuse(403, "sites_from_deploy_pages_only");
    }
    switch (route) {
        case "sites":
            return { items: [], extra: [siteItem(body, who, now)], source: "site" };
        case "invocations":
            return { ...(await invocationItems(body, who, db, now)), source: "ci-results" };
        case "failures":
            // CI's flaky detections (tools/test-quarantine.mjs) are the flaky feed's own source on the Data sources page
            return {
                ...(await failureItems(body, who, db, now)),
                source: body.flaky === true ? "flaky-feed" : "ci-results",
            };
        case "benchmarks":
            return { items: [], extra: await benchItems(body, who, db, now), source: "benchmarks" };
        case "durations":
            // Checked as before, and the post still ages its source, but no row is stored: no metric, view or
            // drill-down reads a step row, and the pull request runs post about 3,000 each, 230,000 on a busy day,
            // the dashboard's largest writer (#6813). The results service keeps them.
            durationItems(body, who, now);
            // The site repositories' and deploy-pages.yml's deploy timings must not keep ci-results looking fresh.
            return {
                items: [],
                extra: [],
                source: who.kind === "deploy" || who.kind === "site" ? "site" : "ci-results",
            };
        default:
            return { items: verdictItems(body, who, now), extra: [], source: "release" };
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Test results: an invocation is a shard run; each failure a test item.

const INV_TESTS = (inv: string): string => `INVTESTS#${inv}`;

/**
 * A dependency-bump pull request (Dependabot's, or tools/dependency-refresh.mjs's grouped refresh): its failures are
 * the bump's, deterministic, so they are kept out of the flaky readings (#4147).
 * @param who - the writer
 * @returns whether the writer is a dependency-bump pull request
 */
const isBump = (who: Who): boolean => who.kind === "pr" && BUMP_BRANCH.test(String(who.claims.head_ref ?? ""));

function testItem(
    inv: string,
    f: Record<string, unknown>,
    family: string,
    source: "ci" | "local",
    flaky: boolean,
    seenAt: number,
    bump: boolean,
): TestItem {
    need(f, { file: "string", name: "string", message: "string" });
    const message = f.message as string;
    return {
        kind: "test",
        id: `${inv}#${f.file as string}#${f.name as string}`,
        attempt: 1,
        source,
        invocation: inv,
        family,
        file: f.file as string,
        name: f.name as string,
        outcome: flaky ? "flaky" : "failed",
        status: /timed? ?out/i.test(message) ? "timeout" : "fail",
        // ponytail: the first line, not the results service's normalized signature; import signature.js if the
        // hotspots need to group by it.
        signature: (message.split("\n")[0] ?? "").slice(0, 200),
        seenAt,
        ...(bump ? { bump: true } : {}),
        ...(f.pictures === undefined ? {} : { pictures: picturesOf(f.pictures) }),
    };
}

const SHA256 = /^[0-9a-f]{64}$/;

/**
 * An unstable story's two picture hashes (tools/results/post-unstable-stories.mjs), or a refusal.
 * @param v - the posted `pictures`
 * @returns the first and second shot's sha256
 */
function picturesOf(v: unknown): [string, string] {
    if (!Array.isArray(v) || v.length !== 2 || !v.every((h) => typeof h === "string" && SHA256.test(h))) {
        refuse(400, "bad_field", { field: "pictures", type: "two sha256" });
    }
    return v as [string, string];
}

/**
 * Refuse a shard run post whose fields are missing or wrong, or whose sha is not the pull request's own.
 * @param b - the post's body
 * @param who - who posted it
 * @returns the post's file rows
 */
function checkInvocation(b: Record<string, unknown>, who: Who): unknown[] {
    need(b, { sha: "string", variant: "string", try: "number", startedAt: "number", secs: "number" });
    if (!Number.isInteger(b.try)) {
        refuse(400, "bad_field", { field: "try", type: "integer" });
    }
    if (!OUTCOMES.has(b.outcome as string)) {
        refuse(400, "bad_field", { field: "outcome", type: "outcome" });
    }
    if (who.kind === "pr" && b.sha !== who.claims.sha) {
        refuse(403, "foreign_sha");
    }
    const files = b.files ?? [];
    if (!Array.isArray(files) || !files.every((f) => Array.isArray(f) && f.length === 5)) {
        return refuse(400, "bad_field", { field: "files", type: "file rows" });
    }
    return files;
}

/**
 * The earlier tries' failures of a CI shard that has now passed, as flaky rows: the tests this try did not
 * itself report.
 * @param db - the store
 * @param id - the passing try's invocation id
 * @param tryNo - the passing try's number
 * @param items - this try's own rows
 * @param family - the passing run's family
 * @returns the flaky rows
 */
async function earlierTryFlakes(
    db: Store,
    id: string,
    tryNo: number,
    items: RawItem[],
    family: string,
): Promise<RawItem[]> {
    // This try's own failures are recorded already; the lookback marks only the earlier tries' other tests.
    const own = new Set(items.flatMap((i) => (i.kind === "test" ? [`${i.file}#${i.name}`] : [])));
    // The CI writers give each try its own id, `<base>.<try>` (tools/results/run-group.mjs): the failures
    // of the earlier tries are under their ids.
    const tryOf = /^(.*)\.(\d+)$/.exec(id);
    const invs = [id];
    // The poster sets try: bounded to the few retries CI makes, so it cannot drive unbounded queries.
    if (tryOf && Number(tryOf[2]) === tryNo) {
        for (let k = Math.max(1, tryNo - MAX_TRIES); k < tryNo; k++) {
            invs.push(`${tryOf[1]}.${k}`);
        }
    }
    const flaky: RawItem[] = [];
    for (const inv of invs) {
        for (const t of await db.query(INV_TESTS(inv))) {
            const { pk: _pk, sk: _sk, ttl: _ttl, ...test } = t;
            if (own.has(`${String(test.file)}#${String(test.name)}`)) {
                continue;
            }
            // The passing run's family: an early failure post only guessed it from the id.
            flaky.push({ ...(test as unknown as TestItem), family, outcome: "flaky" });
        }
    }
    return flaky;
}

async function invocationItems(
    b: Record<string, unknown>,
    who: Who,
    db: Store,
    now: number,
): Promise<{ items: RawItem[]; extra: Extra[] }> {
    const id = ownId(b.id, who);
    const files = checkInvocation(b, who);
    const variant = b.variant as string;
    const family = familyOf(variant);
    const source = who.kind === "local" ? "local" : "ci";
    const startedAt = b.startedAt as number;
    const endedAt = startedAt + (b.secs as number) * 1000;
    const passed = b.outcome === "passed";
    const run: ShardRunItem = {
        kind: "shard_run",
        id,
        attempt: b.try as number,
        source,
        variant,
        family,
        // A light-check bin: a pull request's test shard. A run of the `shots` shape (variant
        // `<family>|flags=..|shots`) is the Story tests job's whole-project capture, report-only and outside
        // All Checks Pass, so not a bin: counted, graphty's 30-minute capture alone put ci.bins_over_8 at 80%
        // while every required job of the same runs took under 9 minutes.
        bin: who.kind === "pr" && variant.split("|").at(-1) !== "shots",
        full: who.kind === "full",
        ...(typeof b.pr === "number" ? { pr: b.pr } : {}),
        sha: b.sha as string,
        outcome: b.outcome as string,
        startedAt,
        endedAt,
        secs: b.secs as number,
        files: files as ShardRunItem["files"],
    };
    // A failure in a shard that passed failed and then passed on the same inputs (its retry): flaky.
    const items: RawItem[] = [run];
    for (const f of list(b.failures ?? [], "failures")) {
        items.push(testItem(id, f, family, source, passed, endedAt, isBump(who)));
    }
    if (passed && source === "ci") {
        items.push(...(await earlierTryFlakes(db, id, b.try as number, items, family)));
    }
    // The two tries' posts are not ordered: putRaw never lets a failed result replace a flaky one. A failing CI try
    // remembers its failures itself (written before its test rows), so a passing try can find them even when the
    // separate /v1/failures post was lost; a passing try that finishes its lookback before then still misses them.
    const extra = !passed && source === "ci" ? invTests(id, items, now) : [];
    return { items, extra };
}

/**
 * Each failure, remembered per invocation, so a shard run posted later as passed can turn it flaky.
 * @param inv - the invocation id
 * @param items - the invocation's rows
 * @param now - the current time, in ms
 * @returns an INVTESTS copy of each test row
 */
const invTests = (inv: string, items: RawItem[], now: number): Extra[] =>
    items.flatMap((t) =>
        t.kind === "test" ? [{ ...t, pk: INV_TESTS(inv), sk: t.id, ttl: ttlAt(now + 90 * DAY) }] : [],
    );

async function failureItems(
    b: Record<string, unknown>,
    who: Who,
    db: Store,
    now: number,
): Promise<{ items: TestItem[]; extra: Extra[] }> {
    const inv = ownId(b.invocation, who);
    const failures = b.failures === undefined ? [b] : list(b.failures, "failures");
    // The shard run, when it was posted first, gives the family and whether it passed (then these are flaky).
    // `flaky: true` is the CI writer's own verdict (tools/test-quarantine.mjs): these failed, then passed on the
    // retry, whatever the retry's other tests did. It names the shard's family, which its id alone does not give.
    const runs = (await db.query(`R#shard_run#${inv}`)) as unknown as ShardRunItem[];
    const run = runs.at(-1);
    const named = typeof b.family === "string" && b.family !== "" ? b.family : undefined;
    const family = run?.family ?? named ?? familyOf(inv.split(".").slice(2).join("."));
    const flaky = b.flaky === true || run?.outcome === "passed";
    const items = failures.map((f) => testItem(inv, f, family, "ci", flaky, run?.endedAt ?? now, isBump(who)));
    return { items, extra: invTests(inv, items, now) };
}

/**
 * Job and step timings: kept for drill-downs; no metric counts them, so they never double the collector's jobs.
 * @param b - the posted body
 * @param who - the writer
 * @param now - the current time, in ms
 * @returns a step row per posted timing
 */
function durationItems(b: Record<string, unknown>, who: Who, now: number): StepItem[] {
    const rows = list(b.rows, "rows");
    if (rows.length > MAX_ROWS) {
        refuse(413, "too_many_rows", { limit: MAX_ROWS });
    }
    return rows.map((r) => {
        need(r, { workflow: "string", job: "string", ms: "number" });
        if (String(r.runId) !== String(who.claims.run_id) || String(r.attempt) !== String(who.claims.run_attempt)) {
            refuse(403, "foreign_run");
        }
        const part = (r.step ?? r.task ?? "-") as string;
        const startedAt = typeof r.startedAt === "number" ? r.startedAt : now - (r.ms as number);
        return {
            kind: "step",
            id: `${r.runId as string | number}.${r.job as string}.${part}`,
            attempt: Number(r.attempt),
            repo: who.kind === "deploy" ? String(who.claims.repository) : REPOSITORY,
            runId: Number(r.runId),
            jobId: 0,
            workflow: r.workflow as string,
            job: r.job as string,
            name: part,
            ...(typeof r.conclusion === "string" ? { conclusion: r.conclusion } : {}),
            startedAt,
            completedAt: startedAt + (r.ms as number),
        };
    });
}

/**
 * A benchmark point with the input its row names (a fingerprint of what it timed), when it names one.
 * @param p - the point
 * @param input - the row's `input`, if any
 * @returns the point, with its input
 */
const withInput = (p: BenchPoint, input: unknown): BenchPoint =>
    typeof input === "string" && input ? { ...p, input: input.slice(0, MAX_BENCH_NAME) } : p;

/**
 * The run a benchmark post's results belong to, or a refusal: master's workflows (their token's run), or this machine
 * (the local token) posting LOCAL_BENCH_SOURCE with the run it names (the recorded run's start, epoch ms).
 * @param b - the posted body
 * @param who - the writer
 * @returns the run id
 */
function benchRun(b: Record<string, unknown>, who: Who): number {
    need(b, { source: "string" });
    if (who.kind === "full") {
        return Number(who.claims.run_id);
    }
    if (who.kind !== "local") {
        refuse(403, "benchmarks_from_master_only");
    }
    if (b.source !== LOCAL_BENCH_SOURCE) {
        refuse(403, "local_benchmark_source", { source: LOCAL_BENCH_SOURCE });
    }
    need(b, { run: "number" });
    return b.run as number;
}

/**
 * A benchmark job's results (`{ source, sha?, machine?, unit?, run?, rows: [{ name, value, input? }] }`,
 * tools/results/post-benchmarks.mjs),
 * each added to its benchmark's item (model/benchmarks.ts) as this run's point. Only from master's workflows: a pull
 * request's numbers would move master's trend. This machine (the local token) may post only LOCAL_BENCH_SOURCE, with
 * its own `run`.
 * @param b - the posted body
 * @param who - the writer
 * @param db - the metrics store
 * @param now - the current time, in ms
 * @returns each benchmark's item with this run's point
 */
async function benchItems(b: Record<string, unknown>, who: Who, db: Store, now: number): Promise<Extra[]> {
    const run = benchRun(b, who);
    const source = (b.source as string).slice(0, MAX_BENCH_NAME);
    const unit = typeof b.unit === "string" ? b.unit.slice(0, 10) : "ms";
    const rows = list(b.rows, "rows");
    if (rows.length > MAX_BENCH_ROWS) {
        refuse(413, "too_many_rows", { limit: MAX_BENCH_ROWS });
    }
    const old = new Map(((await db.query(BENCH_PK)) as BenchItem[]).map((i) => [i.sk, i]));
    const sha = typeof b.sha === "string" ? b.sha.slice(0, 40) : undefined;
    const machine = typeof b.machine === "string" ? b.machine.slice(0, MAX_BENCH_NAME) : undefined;
    const out = new Map<string, Extra>();
    for (const r of rows) {
        need(r, { name: "string", value: "number" });
        if ((r.value as number) < 0) {
            refuse(400, "bad_field", { field: "value", type: "non-negative" });
        }
        const benchmark = `${source}: ${(r.name as string).slice(0, MAX_BENCH_NAME)}`;
        const point = { at: now, v: r.value as number, run, ...(sha ? { sha } : {}), ...(machine ? { machine } : {}) };
        out.set(benchmark, withPoint(old.get(benchKey(benchmark).sk), benchmark, unit, withInput(point, r.input), now));
    }
    return [...out.values()];
}

/**
 * A site deploy-pages.yml built and kept as artifact site-<sha> (as the results service's `site` table).
 * @param b - the posted body
 * @param who - the writer
 * @param now - the current time, in ms
 * @returns the SITE row for the commit
 */
function siteItem(b: Record<string, unknown>, who: Who, now: number): Extra {
    if (!/^[0-9a-f]{40}$/.test(typeof b.sha === "string" ? b.sha : "")) {
        refuse(400, "bad_field", { field: "sha", type: "commit" });
    }
    return { pk: "SITE", sk: b.sha as string, sha: b.sha, builtAt: now, runId: Number(who.claims.run_id) };
}

/**
 * A full-run verdict, one observation per measure, each keyed by the commit so a same-commit re-run replaces it: red,
 * green-clean (a slot that promotes without waiting for the owner), and, for a green run, whether it met a changed
 * picture nobody had approved yet (green-images; early-capture.md, plan step 6).
 * @param b - the posted body
 * @param who - the writer
 * @param now - the current time, in ms
 * @returns the verdict's observations
 */
function verdictItems(b: Record<string, unknown>, who: Who, now: number): ObservationItem[] {
    if (who.kind !== "full" || !String(who.claims.job_workflow_ref).includes("/release.yml@")) {
        refuse(403, "verdicts_from_release_only");
    }
    need(b, { sha: "string", state: "string" });
    if (!VERDICTS.has(b.state as string)) {
        refuse(400, "bad_field", { field: "state", type: "verdict" });
    }
    const o = (metric: string, value: number): ObservationItem => ({
        kind: "obs",
        id: `${metric}#${b.sha as string}`,
        attempt: 1,
        metric,
        value,
        at: now,
    });
    const items = [
        o("master.full_run_failed", b.state === "red" ? 1 : 0),
        o("release.green_clean", b.state === "green-clean" ? 1 : 0),
    ];
    if (b.state === "green-clean" || b.state === "green-images") {
        items.push(o("release.slot_unreviewed", b.state === "green-images" ? 1 : 0));
    }
    return items;
}

// ---------------------------------------------------------------------------------------------------------------
// The local writer's push log, slot waits and issue-grouping ledger readings.

function localId(r: Record<string, unknown>): string {
    if (typeof r.id !== "string" || !r.id.startsWith("local.")) {
        refuse(403, "foreign_id", { prefix: "local." });
    }
    return r.id as string;
}

/** A local run's `what`: a package or shard family name. */
const WHAT = /^[\w.-]{1,80}$/;

function pushRun(r: Record<string, unknown>): LocalRunItem {
    const id = localId(r);
    need(r, { at: "number", exit: "number" });
    if (r.what !== undefined && (typeof r.what !== "string" || !WHAT.test(r.what))) {
        refuse(400, "bad_field", { field: "what", type: "name" });
    }
    const at = r.at as number;
    const start = [r.startedAt, r.queuedAt].find((v): v is number => typeof v === "number");
    return {
        kind: "local_run",
        id,
        attempt: 1,
        // A slot hold names what ran (a package or shard family); a push log line is a gate run.
        what: r.what === undefined ? "gate" : (r.what as string),
        outcome: r.exit === 0 ? "passed" : "failed",
        startedAt: start ?? at,
        endedAt: at,
    };
}

function slotWait(r: Record<string, unknown>): ObservationItem {
    const id = localId(r);
    need(r, { end: "number", ms: "number" });
    // ponytail: one metric for every slot kind; split by kind if the page ever shows them apart.
    return { kind: "obs", id, attempt: 1, metric: "local.slot_wait", value: r.ms as number, at: r.end as number };
}

// ---------------------------------------------------------------------------------------------------------------

/**
 * One daily reading of the issue-grouping ledger (tools/issue-groups.mjs metrics): issues closed per merged pull
 * request and the share of merged pull requests closing two or more (the ledger's own count), the share of grouped members
 * released as not part of their branch, the groups whose branch is finished but not opened, and the families of those
 * that can each open as one pull request with the branches they hold.
 * @param r - the row: `{ id, at, issuesPerMergedPr?, multiFixShare?, mergedPrs?, releasedShare?, ready?, combinable?, combinableBranches? }`
 * @returns its observations
 */
function groupingItems(r: Record<string, unknown>): ObservationItem[] {
    const id = localId(r);
    need(r, { at: "number" });
    const out: ObservationItem[] = [];
    const o = (metric: string, v: unknown): void => {
        if (v === undefined || v === null) {
            return;
        }
        if (typeof v !== "number" || !Number.isFinite(v) || v < 0) {
            refuse(400, "bad_field", { field: metric, type: "number" });
        }
        out.push({ kind: "obs", id: `${id}.${metric}`, attempt: 1, metric, value: v as number, at: r.at as number });
    };
    o("issues.per_merged_pr", r.issuesPerMergedPr);
    o("issues.multi_issue_share", r.multiFixShare);
    o("issues.merged_prs", r.mergedPrs);
    o("issues.group_released_share", r.releasedShare);
    o("issues.groups_ready", r.ready);
    o("issues.groups_combinable", r.combinable);
    o("issues.groups_combinable_branches", r.combinableBranches);
    return out;
}

async function localTokenOk(authorization: string | undefined, now: number): Promise<boolean> {
    const token = /^Bearer (\S+)$/.exec(authorization ?? "")?.[1];
    if (!token) {
        return false;
    }
    if (!localTokenHash || now >= localTokenHash.until) {
        localTokenHash = undefined;
        // Any SSM failure but a missing parameter throws on to the handler's 500: an outage is not a bad token.
        const value = await ssm
            .send(new GetParameterCommand({ Name: LOCAL_TOKEN_PARAMETER, WithDecryption: true }))
            .then(
                (r) => r.Parameter?.Value,
                (error: unknown) => {
                    if ((error as { name?: unknown } | null)?.name === "ParameterNotFound") {
                        return undefined;
                    }
                    throw error;
                },
            );
        const hash = value?.trim().toLowerCase();
        if (!hash) {
            return false; // not cached: the next request reads SSM again
        }
        localTokenHash = { hash, until: now + LOCAL_TOKEN_TTL_MS };
    }
    const expected = localTokenHash.hash;
    const actual = createHash("sha256").update(token).digest("hex");
    return actual.length === expected.length && timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}

function log(fields: Record<string, unknown>): void {
    process.stdout.write(`${JSON.stringify(fields)}\n`);
}

function json(statusCode: number, body: unknown): APIGatewayProxyStructuredResultV2 {
    return { statusCode, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}
