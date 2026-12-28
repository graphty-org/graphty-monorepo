// One collector cycle (design section 10.4): GitHub runs, jobs and steps since a cursor, the jobs of every
// unfinished run, pull requests and issues in one GraphQL query each, master's state, the release lanes; hourly
// the stress run, the host matrix, npm and coverage; daily the costs. Everything is written through the model's
// raw writers (idempotent), with cursors in the table and each source's health for the Data sources page.

import { readBenches, slowestInput, trend } from "../model/benchmarks.js";
import {
    type CostItem,
    DAY,
    homeKey,
    HOUR,
    MIN,
    type ObservationItem,
    type PullRequestItem,
    type RawItem,
    type RunItem,
    ttlAt,
} from "../model/items.js";
import { getCursor, putRaw, recordSource, setCursor } from "../model/raw.js";
import {
    CHANNEL_ATTEMPTS,
    type ChannelAttempt,
    type ChannelsSnapshot,
    type OwnerWait,
    type QuarantineEntry,
    type ReleaseSeen,
    type WorkflowState,
} from "../model/snapshots.js";
import { isLive, type Item, type Store } from "../model/store.js";
import type { AwsCostDay, DeployBuilds } from "./aws.js";
import { flakyMembers } from "./flaky.js";
import { BudgetSpent, type Fetch, type GitHub, HttpError, runJobs } from "./github.js";
import { definedJobs, jobMembers, nonGatingJobs } from "./jobs.js";
import {
    canaryAttempts,
    classifyCancel,
    codeownerPatterns,
    type CompareCommit,
    coverageAsOf,
    family,
    fixedCosts,
    type GhJob,
    type GhRun,
    type GqlHoldIssue,
    type GqlIssue,
    type GqlPr,
    isGhostRun,
    llmCost,
    loadKind,
    masterState,
    npmName,
    offMaster,
    oldestUntested,
    ownerWaitOf,
    prOfRun,
    promotion,
    type PrRun,
    prRunOf,
    prStages,
    prStocks,
    type Rates,
    RELEASE_WORKFLOW_EVENTS,
    releaseAttempt,
    releaseMode,
    releaseTags,
    runnerFlags,
    runnerUse,
    screenshotReview,
    STRESS_WEEKS,
    type StressCursorRun,
    stressQuiet,
    stressRunState,
    type SuiteNode,
    suiteNotes,
    t4Cost,
    type Tag,
    taggedNotOnNpm,
    timedOutJobs,
    toIssueItem,
    toJobItem,
    toPrItem,
    toRunItem,
    toStepItems,
    trainSkipped,
    waitsOnConcurrency,
    waitsOnOwner,
    workflowFile,
    workflowState,
} from "./parse.js";
import { addUnmarked, markPrCaused } from "./pr-caused.js";
import {
    ANNOTATIONS_QUERY,
    CHANNEL_REFS_QUERY,
    CHECKS_BATCH,
    CHECKS_QUERY,
    ISSUE_QUERY,
    OPEN_CAP,
    OPEN_QUERY,
    ownerFilesQuery,
    PR_QUERY,
    REPO_FILES_QUERY,
    SUITE_QUERY,
    TAG_QUERY,
} from "./queries.js";
import { budgetShares, contention, reviewLags, type ReviewState, setAge, type StoryCaptures } from "./slice-metrics.js";
import {
    decideSlice,
    newestGreen,
    newestVerdict,
    nextState,
    type RunnerSample,
    type SliceConfig,
    type SliceDecision,
    type SliceMode,
    type SliceState,
    storeSummary,
} from "./slices.js";
import {
    failureCause,
    type HoldersSnapshot,
    nextHolders,
    nextShared,
    type SharedSnapshot,
    SNAPSHOT,
    supersededRuns,
    testSignatures,
} from "./snapshots.js";
import {
    allowances,
    cloudflareOverage,
    mergeUsage,
    type UsageDays,
    usageObservations,
    type UsageReader,
} from "./usage.js";

const WEEK = 7 * DAY;

export interface Deps {
    store: Store;
    now: number;
    /** Undefined while the collector's GitHub App is not set up: nothing is collected from GitHub. */
    gh?: GitHub;
    /** Plain fetch for public sources (npm, Coveralls). */
    fetch: Fetch;
    /** Cost Explorer's daily cost, ISO days [from, to). Undefined: the AWS line is skipped. */
    awsCosts?: (from: string, to: string) => Promise<AwsCostDay[]>;
    /**
     * Measured usage by day (usage.ts), read hourly: Cloudflare's (undefined until its token is in SSM: the source
     * cloudflare-token stays "not set up") and AWS's from CloudWatch (source aws-usage).
     */
    usage?: { cloudflare?: UsageReader; aws?: UsageReader };
    rates: Rates;
    limits: { linux_windows: number; macos: number };
    org: string;
    /** owner/name of the monorepo: master, pull requests, issues, releases. */
    repo: string;
    /** The health stack's deploy build. Undefined: the stack is not redeployed from master. */
    deploy?: DeployBuilds;
    /**
     * The quarantine in force, from the results store (slices.ts quarantineReader). Undefined: the committed
     * tools/test-quarantine.json is read instead.
     */
    readQuarantine?: () => Promise<QuarantineEntry[]>;
    /**
     * The rolling screenshot slice dispatcher (slices.ts). Without `readStore` it never decides to dispatch; without
     * `dispatch` it decides and reports, and dispatches nothing (a dry run).
     */
    slices?: {
        cfg: SliceConfig;
        readStore?: () => Promise<StoryCaptures>;
        dispatch?: (sha: string, mode: SliceMode) => Promise<void>;
    };
}

export interface CycleReport {
    github: "not set up" | "collected";
    items: number;
    calls: number;
    errors: Record<string, string>;
    /** Items skipped because one GitHub request kept failing (section 10.4), or the run's time for GitHub was spent. */
    skipped: string[];
    /** The slice dispatcher's decision this cycle, and whether it dispatched. */
    slice?: SliceDecision & { dispatched: boolean };
}

const iso = (t: number): string => new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z");
const day = (t: number): string => new Date(t).toISOString().slice(0, 10);
const obs = (metric: string, value: number, at: number): ObservationItem => ({
    kind: "obs",
    id: `${metric}#${at}`,
    attempt: 1,
    metric,
    value,
    at,
});
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 300);

/**
 * Runs `fn` over `xs` with at most `n` at once.
 * @param xs - the inputs
 * @param n - the most calls in flight at once
 * @param fn - the call to make for each input
 * @returns the results, in the order of `xs`
 */
async function mapPool<T, R>(xs: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
    const out: R[] = new Array(xs.length);
    let next = 0;
    await Promise.all(
        Array.from({ length: Math.min(n, xs.length) }, async () => {
            while (next < xs.length) {
                const i = next++;
                out[i] = await fn(xs[i]);
            }
        }),
    );
    return out;
}

/** Workflows whose step results the collector stores (10.4 names release.yml and the stress run). */
const STEP_WORKFLOWS = new Set(["release.yml", "restricted-cpu-stress.yml"]);

class Cycle {
    readonly items: RawItem[] = [];
    readonly errors: Record<string, string> = {};
    /** Items skipped because one GitHub request kept failing; the cycle wrote everything else. */
    readonly skipped: string[] = [];
    /** Unfinished runs of this cycle, for the superseded list (pull requests part). */
    openRuns?: GhRun[];
    /** Open pull requests with their checks (pull requests part), for "Blocked by a flake". */
    openPrs?: GqlPr[];
    /** False when more than OPEN_CAP pull requests are open, so openPrs leaves some out. */
    openComplete = false;
    /** This cycle's runner use (runners part) and master's newest green build (github part), for the slices. */
    runnerSample?: RunnerSample;
    newestGreen?: { sha: string };
    /** Master's newest finished ci.yml push build (github part), for the checks it failed (pull requests part). */
    newestMasterRun?: GhRun;
    /** Merge times of screenshot approval pull requests (visual/approve-*) seen this cycle, for the review lag. */
    approvalMerges: number[] = [];
    slice?: SliceDecision & { dispatched: boolean };
    private readonly jsonCursors = new Map<string, unknown>();
    /** Each JSON cursor's stored text, as last read or written this cycle. */
    private readonly jsonStored = new Map<string, string | undefined>();

    readonly d: Deps;

    constructor(d: Deps) {
        this.d = d;
    }

    get now(): number {
        return this.d.now;
    }

    o(metric: string, value: number): void {
        this.items.push(obs(metric, value, this.now));
    }

    async cursor(name: string): Promise<string | undefined> {
        return getCursor(this.d.store, name);
    }

    async json<T>(name: string, fallback: T): Promise<T> {
        if (this.jsonCursors.has(name)) {
            return this.jsonCursors.get(name) as T;
        }
        const raw = await this.cursor(name);
        this.jsonStored.set(name, raw);
        let v = fallback;
        try {
            if (raw) {
                v = JSON.parse(raw) as T;
            }
        } catch {
            // a cursor written by an older version: start over
        }
        this.jsonCursors.set(name, v);
        return v;
    }

    /**
     * Stores a JSON cursor, unless it holds that JSON already: most of them (a 45 KB review-lag state among them) are
     * the same from one cycle to the next, and a put costs a write unit per KB (#6813). Compared with the stored text,
     * not the parsed value json() handed out, which a caller may have changed in place.
     * @param name - the cursor name
     * @param v - the value to store as JSON
     */
    async setJson(name: string, v: unknown): Promise<void> {
        this.jsonCursors.set(name, v);
        const text = JSON.stringify(v);
        const stored = this.jsonStored.has(name) ? this.jsonStored.get(name) : await this.cursor(name);
        this.jsonStored.set(name, text);
        if (stored !== text) {
            await setCursor(this.d.store, name, text, this.now);
        }
    }

    /**
     * Runs one part; a failure is recorded against its source and never stops the other parts.
     * @param name - the part's name in the errors
     * @param source - the data source a failure is recorded against, if any
     * @param fn - the part
     * @returns true when the part finished without throwing
     */
    async part(name: string, source: string | undefined, fn: () => Promise<void>): Promise<boolean> {
        try {
            await fn();
            return true;
        } catch (e) {
            // Out of time, not broken: the part is read next cycle, and its source only ages meanwhile (#11335).
            if (e instanceof BudgetSpent) {
                this.skipped.push(`${name}: ${message(e)}`);
                return false;
            }
            this.errors[name] = message(e);
            if (source) {
                await recordSource(this.d.store, source, this.now, { ok: false, error: `${name}: ${message(e)}` });
            }
            return false;
        }
    }

    /**
     * True once per `everyMs`, by a cursor holding the last time.
     * @param name - the cursor holding the last time
     * @param everyMs - the period in ms
     * @returns true when at least the period (less a minute) has passed
     */
    async due(name: string, everyMs: number): Promise<boolean> {
        const last = Number((await this.cursor(name)) ?? 0);
        return this.now - last >= everyMs - MIN; // a minute of slack for the schedule's jitter
    }
}

// ---------------------------------------------------------------------------------------------------------------
// GitHub parts.

interface RunsPage {
    total_count: number;
    workflow_runs: GhRun[];
}
/**
 * Runs `fn` with at most half the time left for GitHub, so the parts after it keep the other half. Job pages are
 * what GitHub answers slowly: a run whose pages it answered 502 after 10 s each, read again every cycle, once took the
 * whole run (#11335), and a full run's pages timing out every cycle starved the flaky and chronic-jobs parts (#12071).
 * @param gh - the GitHub client
 * @param fn - the reads to bound
 * @returns what `fn` returns
 */
async function withHalfTime<T>(gh: GitHub, fn: () => Promise<T>): Promise<T> {
    const outer = gh.deadline;
    // Whole ms: AbortSignal.timeout refuses a fractional delay, which failed every jobs read (#11436).
    gh.deadline = Math.min(outer, Math.floor(Date.now() + (outer - Date.now()) / 2));
    try {
        return await fn();
    } finally {
        gh.deadline = outer;
    }
}

/**
 * Every job of a run (`runs/<id>`) or of one attempt (`runs/<id>/attempts/<n>`), latest attempt's.
 * @param gh - the GitHub client
 * @param repo - owner/name of the repository
 * @param run - the run id, or `<id>/attempts/<n>`
 * @returns the jobs
 */
function allJobs(gh: GitHub, repo: string, run: number | string): Promise<GhJob[]> {
    return runJobs((p) => gh.rest(p), `repos/${repo}/actions/runs/${run}/jobs?filter=latest`);
}

/**
 * The runs a runs listing returns, 100 a page, until the listing ends or `maxPages` were read.
 * @param gh - the GitHub client
 * @param path - the runs listing's path and query
 * @param maxPages - the most pages to read
 * @returns the listed runs
 */
async function runsPages(gh: GitHub, path: string, maxPages = 5): Promise<GhRun[]> {
    const out: GhRun[] = [];
    for (let page = 1; page <= maxPages; page++) {
        const r = await gh.rest<RunsPage>(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
        out.push(...(r?.workflow_runs ?? []));
        if (!r || out.length >= r.total_count || r.workflow_runs.length < 100) {
            break;
        }
    }
    return out;
}

/**
 * Organization repositories with Actions activity in 28 days, refreshed hourly.
 * @param c - the cycle
 * @param gh - the GitHub client
 * @returns owner/name of each active repository, the monorepo always included
 */
async function activeRepos(c: Cycle, gh: GitHub): Promise<string[]> {
    const cached = await c.json<string[]>("repos", []);
    if (cached.length && !(await c.due("repos-at", HOUR))) {
        return cached;
    }
    const list =
        (await gh.rest<{ full_name: string; archived: boolean; pushed_at: string }[]>(
            `orgs/${c.d.org}/repos?per_page=100&type=all`,
        )) ?? [];
    const repos = list
        .filter((r) => !r.archived && c.now - Date.parse(r.pushed_at) <= 28 * DAY)
        .map((r) => r.full_name);
    if (!repos.includes(c.d.repo)) {
        repos.unshift(c.d.repo);
    }
    await c.setJson("repos", repos);
    await setCursor(c.d.store, "repos-at", String(c.now), c.now);
    return repos;
}

interface Collected {
    run: GhRun;
    repo: string;
    jobs?: GhJob[];
}

/**
 * Runs created since the cursor, every unfinished run, and every run that was unfinished last cycle; jobs for each
 * that is unfinished or finished since. Completed runs already stored are skipped, so a cycle costs one jobs call
 * per unfinished run plus one per run that finished.
 * @param c - the cycle
 * @param gh - the GitHub client
 * @param repos - owner/name of each repository to read
 * @param extra - runs to collect besides the listed ones
 * @returns the runs to write, with their jobs
 */
async function collectRuns(c: Cycle, gh: GitHub, repos: string[], extra: Collected[]): Promise<Collected[]> {
    const out: Collected[] = [...extra];
    const done: string[] = [];
    for (const repo of repos) {
        try {
            await repoRuns(c, gh, repo, out);
            done.push(repo);
        } catch (e) {
            // This repository's runs are read again next cycle: its cursor stays put.
            c.skipped.push(`runs of ${repo}: ${message(e)}`);
        }
    }
    // Skip completed runs already stored complete (their jobs are final).
    const keep: Collected[] = [];
    const seen = new Set<string>();
    for (const x of out) {
        const key = `${x.repo}/${x.run.id}/${x.run.run_attempt}`;
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        if (x.run.status === "completed") {
            const old = await c.d.store.get(
                homeKey({ kind: "run", id: `${x.repo}/${x.run.id}`, attempt: x.run.run_attempt }),
            );
            if (old?.status === "completed") {
                continue;
            }
        }
        keep.push(x);
    }
    const failed: Collected[] = [];
    await withHalfTime(gh, () =>
        mapPool(keep, 8, async (x) => {
            try {
                x.jobs = await allJobs(gh, x.repo, x.run.id);
            } catch (e) {
                failed.push(x);
                c.skipped.push(`jobs of ${x.repo} run ${x.run.id}: ${message(e)}`);
            }
        }),
    );
    // A run whose jobs could not be read is left out of this cycle and kept open, so the next cycle reads it again.
    for (const x of failed) {
        const open = await c.json<number[]>(`open#${x.repo}`, []);
        if (!open.includes(x.run.id)) {
            await c.setJson(`open#${x.repo}`, [...open, x.run.id]);
        }
    }
    for (const repo of done) {
        await setCursor(c.d.store, `runs#${repo}`, iso(c.now), c.now);
    }
    return keep.filter((x) => !failed.includes(x));
}

/**
 * One repository's runs since its cursor, unfinished, and unfinished last cycle, into `out`.
 * @param c - the cycle
 * @param gh - the GitHub client
 * @param repo - owner/name of the repository
 * @param out - the list the runs are added to
 */
async function repoRuns(c: Cycle, gh: GitHub, repo: string, out: Collected[]): Promise<void> {
    const since = (await c.cursor(`runs#${repo}`)) ?? iso(c.now - 15 * MIN);
    const from = iso(Date.parse(since) - 5 * MIN);
    const created = encodeURIComponent(`>=${from}`);
    const fresh = await runsPages(gh, `repos/${repo}/actions/runs?created=${created}`);
    const running = await runsPages(gh, `repos/${repo}/actions/runs?status=in_progress`, 2);
    const queued = await runsPages(gh, `repos/${repo}/actions/runs?status=queued`, 2);
    const byId = new Map<number, GhRun>();
    for (const r of [...fresh, ...running, ...queued]) {
        byId.set(r.id, r);
    }
    const prevOpen = await c.json<number[]>(`open#${repo}`, []);
    const gone = prevOpen.filter((id) => !byId.has(id));
    for (const r of await mapPool(gone, 8, (id) => gh.rest<GhRun>(`repos/${repo}/actions/runs/${id}`))) {
        if (r) {
            byId.set(r.id, r);
        }
    }
    for (const run of byId.values()) {
        out.push({ run, repo });
    }
    await c.setJson(
        `open#${repo}`,
        [...byId.values()].filter((r) => r.status !== "completed").map((r) => r.id),
    );
}

/**
 * Cancel class and hangs of every canceled run in `xs`, from one GraphQL query per 20 runs.
 * @param gh - the GitHub client
 * @param xs - the collected runs
 * @returns each canceled run's cancel class and timed-out job names, by run id
 */
async function classify(
    gh: GitHub,
    xs: Collected[],
): Promise<Map<number, { cls: RunItem["cancelClass"]; hung: Set<string> }>> {
    const out = new Map<number, { cls: RunItem["cancelClass"]; hung: Set<string> }>();
    const todo = xs.filter(
        (x) => x.run.status === "completed" && x.run.conclusion === "cancelled" && x.run.check_suite_node_id,
    );
    for (let i = 0; i < todo.length; i += 20) {
        const chunk = todo.slice(i, i + 20);
        const data = await gh.graphql<{ nodes: (SuiteNode | null)[] }>(SUITE_QUERY, {
            ids: chunk.map((x) => x.run.check_suite_node_id),
        });
        chunk.forEach((x, k) => {
            const node = data.nodes[k] ?? null;
            const notes = suiteNotes(node);
            // A suite GitHub did not return is unknown, not empty: it stays red.
            out.set(x.run.id, { cls: node ? classifyCancel(notes) : "red", hung: timedOutJobs(notes) });
        });
    }
    return out;
}

/**
 * Adds the run, job, step and cost items of the collected runs to the cycle, then marks the runs a pull request
 * caused to fail.
 * @param c - the cycle
 * @param gh - the GitHub client
 * @param xs - the collected runs with their jobs
 * @param cancels - the cancel class and hangs of the canceled runs
 */
async function writeRuns(
    c: Cycle,
    gh: GitHub,
    xs: Collected[],
    cancels: Map<number, { cls: RunItem["cancelClass"]; hung: Set<string> }>,
): Promise<void> {
    // The shared set of the last cycle (the pull requests part runs after this one).
    const shared = new Set(
        (await c.json<SharedSnapshot | undefined>(SNAPSHOT.shared, undefined))?.rows
            .filter((r) => r.end === undefined)
            .map((r) => r.check),
    );
    const runItems: RunItem[] = [];
    for (const { run, repo, jobs } of xs) {
        const cancel = cancels.get(run.id);
        const workflow = workflowFile(run.path);
        const cause =
            workflow === "ci.yml" && run.status === "completed"
                ? failureCause(run, jobs ?? [], cancel?.hung ?? new Set(), shared)
                : undefined;
        const item = toRunItem(run, repo, {
            ...(cancel?.cls ? { cancelClass: cancel.cls } : {}),
            ...(cause ? { cause } : {}),
        });
        runItems.push(item);
        c.items.push(item);
        if (workflow === "ci.yml" && run.run_attempt > 1 && run.conclusion === "success") {
            await flaky(c, run, repo);
        }
        for (const j of jobs ?? []) {
            c.items.push(...jobItems(c, { run, repo, workflow, hung: cancel?.hung.has(j.name) ?? false }, j));
        }
    }
    addUnmarked(c.items, await markPrCaused(c.d.store, gh, c.d.repo, runItems, c.now));
}

/**
 * One job's items: the job, and once it completed, its steps (for the workflows timed by step) and its costs.
 * @param c - the cycle
 * @param r - the job's run, repository, workflow file and whether the job hung
 * @param r.run - the job's run
 * @param r.repo - owner/name of the repository
 * @param r.workflow - the run's workflow file
 * @param r.hung - true when the job timed out in a canceled run
 * @param j - the job
 * @returns the job's items
 */
function jobItems(
    c: Cycle,
    r: { run: GhRun; repo: string; workflow: string; hung: boolean },
    j: NonNullable<Collected["jobs"]>[number],
): RawItem[] {
    const { run, repo, workflow } = r;
    const items: RawItem[] = [toJobItem(j, repo, workflow, r.hung, loadKind(run), offMaster(run))];
    if (j.status !== "completed") {
        return items;
    }
    if (STEP_WORKFLOWS.has(workflow)) {
        items.push(...toStepItems(j, repo, workflow));
    }
    const t4 = t4Cost(j, repo, c.d.rates, workflow);
    const llm = llmCost(j, repo, c.d.rates, workflow, run);
    if (t4) {
        items.push(t4);
    }
    if (llm) {
        items.push(llm);
    }
    return items;
}

/**
 * A rerun that passed makes its first attempt's "the change" failure flaky (reclassified as evidence arrives).
 * @param c - the cycle
 * @param run - the rerun that passed
 * @param repo - owner/name of the repository
 */
async function flaky(c: Cycle, run: GhRun, repo: string): Promise<void> {
    const first = (await c.d.store.get(homeKey({ kind: "run", id: `${repo}/${run.id}`, attempt: 1 }))) as
        RunItem | undefined;
    if (first?.cause === "change") {
        const { pk: _pk, sk: _sk, ttl: _ttl, ...item } = first as RunItem & { pk: string; sk: string; ttl?: number };
        c.items.push({ ...item, cause: "flaky", ...(item.prCaused === undefined ? {} : { prCaused: false }) });
    }
}

const prRunsKey = (repo: string, pr: number): { pk: string; sk: string } => ({ pk: `PRRUNS#${repo}#${pr}`, sk: "-" });

/** A finished pull request run GitHub names no pull request for (it merged), until the pull requests part maps it. */
interface PendingPrRun {
    id: string;
    run: Pick<GhRun, "head_branch" | "head_sha">;
    r: PrRun;
    /** Its commit was looked up once and named no merged pull request. */
    looked?: true;
}
const PENDING_PR_RUNS = "prruns-pending";

/**
 * Adds one run attempt to a pull request's stored runs.
 * @param c - the cycle
 * @param repo - owner/name of the repository
 * @param pr - the pull request number
 * @param id - the run attempt's id, `<run id>.<attempt>`
 * @param r - the run attempt's times
 */
async function putPrRun(c: Cycle, repo: string, pr: number, id: string, r: PrRun): Promise<void> {
    const key = prRunsKey(repo, pr);
    const old = (await c.d.store.get(key))?.runs as Record<string, PrRun> | undefined;
    await c.d.store.put({ ...key, runs: { ...old, [id]: r }, ttl: ttlAt(c.now + 30 * DAY) });
}

/**
 * Each finished ci.yml pull request run attempt, kept per pull request until it merges (prStages). A run GitHub
 * names its pull request for is recorded now; a home-repository run it names none for (its pull request merged)
 * is kept pending in a cursor until a pull requests part maps it (pendingPrRuns), because putRaw stores the run
 * complete at the end of this cycle and it is never collected again.
 * @param c - the cycle
 * @param xs - the collected runs with their jobs
 */
async function prRuns(c: Cycle, xs: Collected[]): Promise<void> {
    const pending = await c.json<PendingPrRun[]>(PENDING_PR_RUNS, []);
    const ids = new Set(pending.map((p) => p.id));
    for (const { run, repo, jobs } of xs) {
        const r = prRunOf(run, jobs ?? []);
        if (!r) {
            continue;
        }
        const id = `${run.id}.${run.run_attempt}`;
        const pr = run.pull_requests?.[0]?.number;
        if (pr !== undefined) {
            await putPrRun(c, repo, pr, id, r);
        } else if (repo === c.d.repo && run.head_branch && !ids.has(id)) {
            ids.add(id);
            pending.push({ id, run: { head_branch: run.head_branch, head_sha: run.head_sha }, r });
        }
    }
    if (pending.length) {
        await c.setJson(PENDING_PR_RUNS, pending);
    }
}

/**
 * Records the pending runs this pass's pull requests map. One that none of them maps (the pull request merged
 * before the `prs` cursor's window) is looked up once by its commit, and its pull request item is written again
 * with its stages; a run still unmapped is dropped a day after it ended.
 * @param c - the cycle
 * @param gh - the GitHub client
 * @param prs - the pull requests read this pass
 */
async function pendingPrRuns(c: Cycle, gh: GitHub, prs: GqlPr[]): Promise<void> {
    const pending = await c.json<PendingPrRun[]>(PENDING_PR_RUNS, []);
    if (!pending.length) {
        return;
    }
    const left: PendingPrRun[] = [];
    for (const p of pending) {
        const { pr, late } = await pendingRunPr(c, gh, p, prs);
        if (pr === "retry" || pr === undefined) {
            // A failed lookup is tried again as it was; a run no pull request maps is not looked up again.
            if (c.now - p.r[2] < DAY) {
                left.push(pr === "retry" ? p : { ...p, looked: true });
            }
            continue;
        }
        await putPrRun(c, c.d.repo, pr, p.id, p.r);
        if (late) {
            await restage(c, pr);
        }
    }
    await c.setJson(PENDING_PR_RUNS, left);
}

/**
 * The pull request a pending run maps to: one of this pass's pull requests, else (once per run, `late`) the one
 * GitHub lists for its commit.
 * @param c - the cycle
 * @param gh - the GitHub client
 * @param p - the pending run
 * @param prs - the pull requests read this pass
 * @returns the pull request number, undefined for none, or "retry"; and whether it was looked up by its commit
 */
async function pendingRunPr(
    c: Cycle,
    gh: GitHub,
    p: PendingPrRun,
    prs: GqlPr[],
): Promise<{ pr: number | "retry" | undefined; late: boolean }> {
    const mapped = prOfRun(p.run, prs);
    const late = mapped === undefined && !p.looked;
    return { pr: late ? await prOfCommit(c, gh, p) : mapped, late };
}

/**
 * The merged pull request whose head branch is the run's, among those GitHub lists for the run's commit (a stacked
 * branch's pull request contains the commit too). "retry" on a server error or rate limit, so one failing lookup
 * never stops the pull requests part; any other client error counts as found nothing.
 * @param c - the cycle
 * @param gh - the GitHub client
 * @param p - the pending run
 * @returns the pull request number, undefined for none, or "retry"
 */
async function prOfCommit(c: Cycle, gh: GitHub, p: PendingPrRun): Promise<number | "retry" | undefined> {
    try {
        const found = await gh.rest<{ number: number; merged_at: string | null; head: { ref: string } }[]>(
            `repos/${c.d.repo}/commits/${p.run.head_sha}/pulls`,
        );
        return found?.find((x) => x.merged_at && x.head.ref === p.run.head_branch)?.number;
    } catch (e) {
        const status = e instanceof HttpError ? e.status : 0;
        return status >= 400 && status < 500 && status !== 403 && status !== 429 ? undefined : "retry";
    }
}

/**
 * Writes a stored merged pull request item again with the stages of its now complete runs.
 * @param c - the cycle
 * @param pr - the pull request number
 */
async function restage(c: Cycle, pr: number): Promise<void> {
    const stored = (await c.d.store.get(homeKey({ kind: "pr", id: `${c.d.repo}#${pr}`, attempt: 1 }))) as
        (PullRequestItem & { pk: string; sk: string; ttl?: number }) | undefined;
    if (!stored) {
        return;
    }
    const { pk: _pk, sk: _sk, ttl: _ttl, ...item } = stored;
    c.items.push(await withStages(c, item));
}

/**
 * A merged pull request's stage times from its recorded runs.
 * @param c - the cycle
 * @param item - the pull request item
 * @returns the item with its stages, or unchanged when it has none
 */
async function withStages(c: Cycle, item: PullRequestItem): Promise<PullRequestItem> {
    if (item.mergedAt === undefined || item.ownerWait) {
        return item;
    }
    const runs = (await c.d.store.get(prRunsKey(item.repo, item.number)))?.runs as Record<string, PrRun> | undefined;
    const stages = runs && prStages(Object.values(runs), item.mergedAt);
    return stages ? { ...item, stages } : item;
}

/**
 * Runner use against the limits (4.3), counted in jobs of every unfinished run. Runs at the end of the GitHub parts,
 * after the pull requests part, so a run whose pull request is no longer open is left out (isGhostRun), as is a run waiting on its own
 * concurrency group (waitsOnConcurrency); when that part
 * failed, every unfinished run counts.
 * @param c - the cycle
 * @param xs - the collected runs with their jobs
 * @param elapsed - ms since the last cycle, at most 5 minutes
 */
async function runners(c: Cycle, xs: Collected[], elapsed: number): Promise<void> {
    const prs = c.openPrs;
    const ghost = (x: Collected): boolean => !!prs && x.repo === c.d.repo && isGhostRun(x.run, prs, c.openComplete);
    const open = xs.filter((x) => x.run.status !== "completed" && !ghost(x));
    const ghosts = xs.filter((x) => x.run.status !== "completed" && ghost(x));
    const jobs = open.flatMap((x) => x.jobs ?? []);
    const unfinished = (repo: string): GhRun[] => open.filter((x) => x.repo === repo).map((x) => x.run);
    const noJobs = open
        .filter((x) => !x.jobs?.length && !waitsOnConcurrency(x.run, unfinished(x.repo)))
        .map((x) => x.run);
    const use = runnerUse(jobs, noJobs, c.now, c.d.limits.linux_windows);
    const { saturated, unassigned } = runnerFlags(use, c.d.limits.linux_windows);
    const since = Number((await c.cursor("unassigned-since")) ?? 0);
    const start = unassigned ? since || c.now : 0;
    await setCursor(c.d.store, "unassigned-since", String(start), c.now);
    // The Runners page's jobs chart (views/sections.ts `jobs`): jobs against the runner limit (config/slas.json runnerLimits), and jobs waiting.
    c.o("ci.jobs_running", use.running.linux_windows);
    c.o("ci.running_macos", use.running.macos);
    c.o("ci.jobs_queued", use.queued);
    // Only the jobs waiting for a runner, by the not-assigned flag's own rule: the runners page's count and gate.
    c.o("ci.jobs_waiting_runner", use.queuedOver2);
    // Jobs our own workflows hold back (max-parallel) while runners are free: not GitHub's runner limit.
    c.o("ci.jobs_held_by_run", use.heldByRun);
    // Runs GitHub left queued with no jobs while later work got runners: stuck, not runner wait (issue #8316).
    c.o("ci.runs_stuck", use.stuck);
    c.o("ci.longest_queued_ms", use.longestQueuedMs);
    c.o("ci.saturated_ms", saturated ? elapsed : 0);
    c.o("ci.unassigned_ms", unassigned ? c.now - start : 0);
    c.runnerSample = {
        at: c.now,
        running: use.running.linux_windows,
        queued: use.queued,
        queuedOver2: use.queuedOver2,
        saturated,
        longestQueuedMs: use.longestQueuedMs,
    };
    if (c.d.slices) {
        // What slices cost other work (early-capture.md, plan step 6): 0 whenever no slice job holds a runner.
        const cost = contention(open, c.d.slices.cfg.workflow, saturated, elapsed / MIN, c.now);
        c.o("slices.contended_min", cost.contendedMin);
        c.o("slices.queue_wait_min", cost.queueWaitMin);
    }
    const prev = await c.json<HoldersSnapshot | undefined>(SNAPSHOT.holders, undefined);
    await c.setJson(SNAPSHOT.holders, nextHolders(prev, open, c.d.repo, saturated, c.now, ghosts));
}

/**
 * Master's state (4.1) from the newest ci.yml push runs on master.
 * @param c - the cycle
 * @param masterRuns - master's newest ci.yml push runs
 * @param cancels - the cancel class of the canceled runs
 * @param elapsed - ms since the last cycle, at most 5 minutes
 */
async function master(
    c: Cycle,
    masterRuns: Collected[],
    cancels: Map<number, { cls: RunItem["cancelClass"] }>,
    elapsed: number,
): Promise<void> {
    const items: RunItem[] = [];
    for (const { run, repo } of masterRuns) {
        const stored = (await c.d.store.get(
            homeKey({ kind: "run", id: `${repo}/${run.id}`, attempt: run.run_attempt }),
        )) as RunItem | undefined;
        const cls = cancels.get(run.id)?.cls ?? stored?.cancelClass;
        items.push(toRunItem(run, repo, cls ? { cancelClass: cls } : {}));
    }
    const s = masterState(items);
    c.o("master.red_span_ms", s.red && s.redSince !== undefined ? c.now - s.redSince : 0);
    c.o("master.red_builds", s.redBuilds);
    c.o("master.red_ms", s.red && s.redSince !== undefined ? Math.min(elapsed, c.now - s.redSince) : 0);
    c.o("master.building_ms", s.buildingSince === undefined ? 0 : c.now - s.buildingSince);
}

/** The failure annotation GitHub adds to every failed job: it says nothing about why. */
const GENERIC_ANNOTATION = /^Process completed with exit code \d+\.?$/;
const RUN_OF = /\/actions\/runs\/(\d+)\//;

/**
 * Fills in each failing check run's signatures on the open pull requests' heads (#6177): its failure annotations'
 * first lines (one query per 50 runs) and, for a shard check ("Test (layout-2)"), the tests the results store
 * recorded failing in that shard of the run's newest attempt, as "file > name" (one store query per run).
 * @param c - the cycle
 * @param gh - the GitHub client
 * @param open - the open pull requests with their checks
 */
async function failureSignatures(c: Cycle, gh: GitHub, open: GqlPr[]): Promise<void> {
    const runs = open
        .flatMap((p) => p.commits?.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? [])
        .filter((ch) => ch.id && ["FAILURE", "TIMED_OUT"].includes(ch.conclusion ?? ""));
    for (let i = 0; i < runs.length; i += 50) {
        const chunk = runs.slice(i, i + 50);
        type Node = { id: string; annotations?: { nodes: { message: string; annotationLevel: string }[] } } | null;
        const data = await gh.graphql<{ nodes: Node[] }>(ANNOTATIONS_QUERY, { ids: chunk.map((ch) => ch.id) });
        chunk.forEach((ch, k) => {
            const lines = (data.nodes[k]?.annotations?.nodes ?? [])
                .filter((a) => a.annotationLevel === "FAILURE")
                .map((a) => (a.message.split("\n")[0] ?? "").trim().slice(0, 200))
                .filter((m) => m && !GENERIC_ANNOTATION.test(m));
            ch.signatures = [...new Set(lines)];
        });
    }
    const tests = new Map<string, Promise<Item[]>>();
    for (const ch of runs) {
        const run = RUN_OF.exec(ch.detailsUrl ?? "")?.[1];
        if (!run || !(ch.name ?? "").endsWith(")")) {
            continue;
        }
        if (!tests.has(run)) {
            tests.set(
                run,
                c.d.store.query(`RUNTESTS#${run}`).then((rows) => rows.filter((r) => isLive(r, c.now))),
            );
        }
        const rows = await (tests.get(run) as Promise<Item[]>);
        ch.signatures = [...new Set([...(ch.signatures ?? []), ...testSignatures(rows, ch.name ?? "")])];
    }
}

/**
 * The checks (families folded) master's newest finished ci.yml push build failed, from its stored jobs; empty until
 * the cycle after it finished, when its jobs are in the store.
 * @param c - the cycle
 * @returns the failed checks
 */
async function masterFailingChecks(c: Cycle): Promise<Set<string>> {
    const run = c.newestMasterRun;
    if (!run) {
        return new Set();
    }
    const rows = await c.d.store.query(`RUN#${run.id}`, { from: "job#", to: "job#~" });
    return new Set(
        rows
            .filter((r) => isLive(r, c.now) && r.attempt === run.run_attempt && FAILED_JOB.has(String(r.conclusion)))
            .map((r) => family(String(r.name)) ?? String(r.name)),
    );
}

const FAILED_JOB = new Set(["failure", "timed_out"]);

type PrPage = { nodes: GqlPr[]; pageInfo: { hasNextPage: boolean; endCursor: string } };

/**
 * Every open pull request (at most OPEN_CAP) with its head's checks: the rest of the open list after its first page,
 * then the checks in batches of CHECKS_BATCH by node id. One query for the open pull requests with their checks took
 * GitHub over 10 s at 50 open (a 504, #7815). A failing request throws, so the part fails as before and no partial
 * list passes for complete.
 * @param gh - the GitHub client
 * @param owner - the repository owner
 * @param name - the repository name
 * @param first - the open list's first page
 * @returns the open pull requests, and false for complete when more than OPEN_CAP are open
 */
export async function openWithChecks(
    gh: GitHub,
    owner: string,
    name: string,
    first: PrPage,
): Promise<{ open: GqlPr[]; complete: boolean }> {
    const open = [...first.nodes];
    let page = first.pageInfo;
    while (page.hasNextPage && open.length < OPEN_CAP) {
        const data: { repository: { open: PrPage } } = await gh.graphql(OPEN_QUERY, {
            owner,
            name,
            after: page.endCursor,
        });
        open.push(...data.repository.open.nodes);
        page = data.repository.open.pageInfo;
    }
    const complete = !page.hasNextPage && open.length <= OPEN_CAP;
    const listed = open.slice(0, OPEN_CAP);
    const checks = new Map<string, Partial<GqlPr>>();
    for (let i = 0; i < listed.length; i += CHECKS_BATCH) {
        const ids = listed.slice(i, i + CHECKS_BATCH).map((p) => p.id);
        const data: { nodes: (Partial<GqlPr> | null)[] } = await gh.graphql(CHECKS_QUERY, { ids });
        for (const n of data.nodes) {
            if (n?.id) {
                checks.set(n.id, n);
            }
        }
    }
    return { open: listed.map((p) => ({ ...p, ...(p.id ? checks.get(p.id) : undefined) })), complete };
}

/**
 * Pull requests (4.2): the open ones and those updated since the cursor, their items, stocks and owner waits, the
 * shared failing checks and the superseded runs.
 * @param c - the cycle
 * @param gh - the GitHub client
 */
async function pullRequests(c: Cycle, gh: GitHub): Promise<void> {
    const [owner, name] = c.d.repo.split("/");
    const since = Date.parse((await c.cursor("prs")) ?? iso(c.now - DAY));
    let cursor: string | null = null;
    let firstOpen: PrPage | undefined;
    const recentSeen: GqlPr[] = [];
    for (let page = 0; page < 20; page++) {
        const data: { repository: { open: PrPage; recent: PrPage } } = await gh.graphql(PR_QUERY, {
            owner,
            name,
            cursor,
            withOpen: page === 0,
        });
        firstOpen ??= data.repository.open;
        const { recent } = data.repository;
        const newer = recent.nodes.filter((p) => Date.parse(p.updatedAt) >= since - 5 * MIN);
        recentSeen.push(...newer);
        if (newer.length < recent.nodes.length || !recent.pageInfo.hasNextPage) {
            break;
        }
        cursor = recent.pageInfo.endCursor;
    }
    const { open, complete } = await openWithChecks(gh, owner, name, firstOpen as PrPage);
    await failureSignatures(c, gh, open);
    await pendingPrRuns(c, gh, [...open, ...recentSeen]);
    for (const p of recentSeen) {
        c.items.push(await withStages(c, toPrItem(p, c.d.repo)));
    }
    c.approvalMerges = recentSeen
        .filter((p) => p.mergedAt && p.headRefName?.startsWith("visual/approve-"))
        .map((p) => Date.parse(p.mergedAt as string));
    for (const p of open) {
        c.items.push(toPrItem(p, c.d.repo));
    }
    c.openPrs = open;
    c.openComplete = complete;
    await ownerWaits(c, gh, open);
    const masterFailing = await masterFailingChecks(c);
    const s = prStocks(open, c.now, masterFailing);
    c.o("pr.open", s.open);
    c.o("pr.oldest_open_ms", s.oldestOpenMs);
    c.o("pr.automerge_green_stuck", s.autoMergeGreenStuck);
    c.o("pr.automerge_armed_long", s.autoMergeArmedLong);
    c.o("pr.screenshot_backlog_ms", s.screenshotBacklogMs);
    c.o("pr.max_failing_same_check", s.maxFailingSameCheck);
    await c.setJson("pr-stocks", s.prs);
    const prevShared = await c.json<SharedSnapshot | undefined>(SNAPSHOT.shared, undefined);
    await c.setJson(SNAPSHOT.shared, nextShared(prevShared, open, recentSeen, c.now, masterFailing));
    if (c.openRuns) {
        const sup = supersededRuns(c.openRuns, open, c.now);
        await c.setJson(SNAPSHOT.superseded, sup);
        c.o("ci.superseded_running", sup.rows.length);
    }
    await setCursor(c.d.store, "prs", iso(c.now), c.now);
}

/**
 * The open pull requests waiting on the owner, with the CODEOWNERS paths their files touch (one query).
 * @param c - the cycle
 * @param gh - the GitHub client
 * @param open - the open pull requests
 */
async function ownerWaits(c: Cycle, gh: GitHub, open: GqlPr[]): Promise<void> {
    const waiting = open.filter((p) => p.state === "OPEN" && !p.isDraft && waitsOnOwner(p));
    const [owner, name] = c.d.repo.split("/");
    const files = new Map<number, string[]>();
    if (waiting.length) {
        const data = await gh.graphql<{ repository: Record<string, { files: { nodes: { path: string }[] } } | null> }>(
            ownerFilesQuery(waiting.map((p) => p.number)),
            { owner, name },
        );
        for (const p of waiting) {
            files.set(p.number, data.repository[`p${p.number}`]?.files.nodes.map((f) => f.path) ?? []);
        }
    }
    const codeowners = await c.json<string[]>("codeowners", []);
    const list: OwnerWait[] = waiting.map((p) => ownerWaitOf(p, files.get(p.number) ?? [], codeowners));
    await c.setJson("owner-wait", list);
}

/**
 * CODEOWNERS, the committed quarantine list (only without the results store), ci.yml's jobs and those allowed to fail, from master (one query;
 * hourly, and once before any exists).
 * @param c - the cycle
 * @param gh - the GitHub client
 */
async function repoFiles(c: Cycle, gh: GitHub): Promise<void> {
    const [owner, name] = c.d.repo.split("/");
    type Blob = { text: string } | null;
    const data = await gh.graphql<{
        repository: { quarantine: Blob; codeowners: Blob; ci?: Blob; advisory?: Blob };
    }>(REPO_FILES_QUERY, { owner, name });
    const ci = data.repository.ci?.text;
    if (ci) {
        const advisory = data.repository.advisory?.text;
        const jobs = advisory
            ? ((JSON.parse(advisory) as { advisory?: { job: string; step?: string }[] }).advisory ?? [])
                  .filter((a) => !a.step)
                  .map((a) => a.job)
            : [];
        await c.setJson("non-gating", nonGatingJobs(ci, jobs));
        await c.setJson("ci-jobs", definedJobs(ci));
    }
    await c.setJson("codeowners", codeownerPatterns(data.repository.codeowners?.text ?? ""));
    if (c.d.readQuarantine) {
        return;
    } // the store's quarantine is read every cycle (storeQuarantine)
    const q = data.repository.quarantine?.text;
    const list = q ? ((JSON.parse(q) as { quarantine?: QuarantineEntry[] }).quarantine ?? []) : [];
    await c.setJson("quarantine", list.map(quarantineEntry));
}

const quarantineEntry = ({ file, name, family, issue, since, expires }: QuarantineEntry): QuarantineEntry => ({
    file,
    name,
    family,
    issue,
    since,
    expires,
});

/**
 * The quarantine in force from the results store, where CI's retry step reads it since the committed
 * tools/test-quarantine.json was emptied (results-service.md 6.1); every cycle, since a test enters it within one.
 * @param c the cycle
 * @param read the store's quarantine
 */
async function storeQuarantine(c: Cycle, read: () => Promise<QuarantineEntry[]>): Promise<void> {
    await c.setJson("quarantine", (await read()).map(quarantineEntry));
}

/**
 * The oldest open "Release held" issue's creation time (0 for none); records the nightly screenshot-review wait.
 * @param c - the cycle
 * @param held - the `held` search's issues
 * @param nightly - the `nightly` search's issues
 * @returns epoch ms of the oldest open hold, or 0
 */
function readHolds(c: Cycle, held: (GqlIssue | null)[], nightly: (GqlHoldIssue | null)[]): number {
    let heldSince = 0;
    for (const i of held) {
        if (i?.title.startsWith("Release held") && i.state === "OPEN") {
            heldSince = Math.min(heldSince || Infinity, Date.parse(i.createdAt));
        }
    }
    // The held nightly waiting only on the owner's screenshot review (section 13's reminder).
    const review = screenshotReview(nightly);
    c.o("release.review_wait_ms", review ? c.now - review.since : 0);
    c.o("release.review_issue", review?.issue ?? 0);
    return heldSince;
}

/**
 * Issues updated since the cursor, GitHub's count of open issues, the open "Release held" issues (their age is a hold's age), the nightly hold.
 * @param c - the cycle
 * @param gh - the GitHub client
 * @returns epoch ms of the oldest open "Release held" issue, or 0
 */
async function issues(c: Cycle, gh: GitHub): Promise<number> {
    const [owner, name] = c.d.repo.split("/");
    const since = Date.parse((await c.cursor("issues")) ?? iso(c.now - DAY));
    let cursor: string | null = null;
    let heldSince = 0;
    for (let page = 0; page < 20; page++) {
        type Page = { nodes: GqlIssue[]; pageInfo: { hasNextPage: boolean; endCursor: string } };
        const data: {
            repository: { recent: Page; openTotal?: { totalCount: number } };
            held: { nodes: (GqlIssue | null)[] };
            nightly?: { nodes: (GqlHoldIssue | null)[] };
        } = await gh.graphql(ISSUE_QUERY, {
            owner,
            name,
            cursor,
            held: `repo:${c.d.repo} is:issue is:open in:title "Release held"`,
            nightly: `repo:${c.d.repo} is:issue is:open in:title "Nightly held on"`,
        });
        if (page === 0) {
            heldSince = readHolds(c, data.held.nodes, data.nightly?.nodes ?? []);
            if (data.repository.openTotal) {
                c.o("issues.open_github", data.repository.openTotal.totalCount);
            }
        }
        const { recent } = data.repository;
        const newer = recent.nodes.filter((i) => Date.parse(i.updatedAt) >= since - 5 * MIN);
        for (const i of newer) {
            c.items.push(toIssueItem(i, c.d.repo));
        }
        if (newer.length < recent.nodes.length || !recent.pageInfo.hasNextPage) {
            break;
        }
        cursor = recent.pageInfo.endCursor;
    }
    await setCursor(c.d.store, "issues", iso(c.now), c.now);
    return heldSince;
}

/**
 * The release attempts to read: every attempt of a finished run, since the runs list shows only the newest, so an
 * attempt a re-run replaced before this cycle (release-rerun.yml re-runs a red full run at once) is read through
 * runs/<id>/attempts/<n>. An attempt seen before lanes were kept is read once more. Fills in the mode of attempts
 * seen before modes were kept.
 * @param runs - release.yml's newest runs
 * @param seen - the attempts read before, by `<run id>.<attempt>`
 * @returns the attempts to read, each with its run and path
 */
function releaseTodo(runs: GhRun[], seen: Record<string, ReleaseSeen>): { newest: GhRun; path: string }[] {
    const todo: { newest: GhRun; path: string }[] = [];
    for (const r of runs.filter((x) => x.status === "completed")) {
        for (const [key, s] of Object.entries(seen)) {
            if (key.startsWith(`${r.id}.`)) {
                s.mode ??= releaseMode(r.display_title);
            }
        }
        for (let n = 1; n <= r.run_attempt; n++) {
            if (!seen[`${r.id}.${n}`]?.lanes || seen[`${r.id}.${n}`].nightly === undefined) {
                todo.push({ newest: r, path: n === r.run_attempt ? `${r.id}` : `${r.id}/attempts/${n}` });
            }
        }
    }
    return todo;
}

/**
 * Reads one release attempt (`<run id>` or `<run id>/attempts/<n>`) into `seen`; a failure is read next cycle.
 * @param c - the cycle
 * @param gh - the GitHub client
 * @param seen - the attempts read so far, added to
 * @param root0 - the attempt to read
 * @param root0.newest - the run's newest attempt, as listed
 * @param root0.path - `<run id>` or `<run id>/attempts/<n>`
 */
async function readReleaseAttempt(
    c: Cycle,
    gh: GitHub,
    seen: Record<string, ReleaseSeen>,
    { newest, path }: { newest: GhRun; path: string },
): Promise<void> {
    const { repo } = c.d;
    let r: GhRun | undefined;
    let jobs: GhJob[];
    try {
        r = path.includes("/") ? await gh.rest<GhRun>(`repos/${repo}/actions/runs/${path}`) : newest;
        if (!r) {
            return;
        }
        jobs = await allJobs(gh, repo, path);
    } catch (e) {
        c.skipped.push(`jobs of release run ${path}: ${message(e)}`); // not seen: read again next cycle
        return;
    }
    const a = releaseAttempt(r, jobs);
    seen[`${r.id}.${r.run_attempt}`] = {
        sha: r.head_sha,
        at: Date.parse(r.updated_at),
        tested: a.tested,
        red: a.red,
        ciFailed: a.lanes.ci === "failed",
        run: r.id,
        mode: a.mode,
        created: Date.parse(r.run_started_at ?? r.created_at),
        ok: r.conclusion === "success",
        lanes: a.lanes,
        jobs: a.jobs,
        ...(a.failedJob ? { failedJob: a.failedJob } : {}),
        nightly: a.nightly,
        coverage: a.coverage,
        ...(r.conclusion ? { conclusion: r.conclusion } : {}),
    };
    c.items.push(toRunItem(r, repo, { tested: a.tested }));
}

/**
 * Release lanes (4.5) from release.yml's job conclusions, the release workflows, untested master age.
 * @param c - the cycle
 * @param gh - the GitHub client
 * @param heldSince - epoch ms of the oldest open "Release held" issue, or 0
 */
async function releases(c: Cycle, gh: GitHub, heldSince: number): Promise<void> {
    const { repo } = c.d;
    const runs =
        (await gh.rest<RunsPage>(`repos/${repo}/actions/workflows/release.yml/runs?per_page=12`))?.workflow_runs ?? [];
    const seen = await c.json<Record<string, ReleaseSeen>>("release", {});
    await withHalfTime(gh, () => mapPool(releaseTodo(runs, seen), 4, (t) => readReleaseAttempt(c, gh, seen, t)));
    const attempts = Object.values(seen).sort((a, b) => b.at - a.at);
    await c.setJson(
        "release",
        Object.fromEntries(
            Object.entries(seen)
                .sort((a, b) => b[1].at - a[1].at)
                .slice(0, 40),
        ),
    );
    const candidate = attempts.find((a) => a.tested);
    const newest = attempts[0];
    c.o("release.lanes_red", candidate?.red.length ?? 0);
    const holdSince = Math.min(candidate?.red.length ? candidate.at : Infinity, heldSince || Infinity);
    c.o("release.hold_open_ms", Number.isFinite(holdSince) ? c.now - holdSince : 0);
    c.o("release.train_skipped", trainSkipped(attempts, runs) ? 1 : 0);
    c.o("master.full_run_failed", candidate?.ciFailed ? 1 : 0);
    // Since the newest scheduled slot started (the release scheduler dispatches mode full every 6 h). With none in
    // the 12 runs (a dead scheduler while agents dispatch restarts), look back 100 runs, so the age is not that of
    // the oldest restart. Section 13 pages on it.
    const slot = await newestSlot(gh, repo, runs);
    if (slot) {
        c.o("release.since_slot_ms", c.now - Date.parse(slot.created_at));
    }
    await releaseWorkflows(c, gh, runs);

    // Untested master age: the oldest master commit after the newest tested candidate.
    if (candidate) {
        const cmp = await gh.rest<{ commits: CompareCommit[] }>(`repos/${repo}/compare/${candidate.sha}...master`);
        const oldest = oldestUntested(cmp?.commits ?? []);
        c.o("master.untested_age_ms", oldest === undefined ? 0 : c.now - oldest);
    }
    if (newest) {
        await recordSource(c.d.store, "release", newest.at, { ok: true });
    }
}

/**
 * The newest scheduled (mode full) release run, looking back 100 runs when the newest 12 hold none.
 * @param gh - the GitHub client
 * @param repo - owner/name of the repository
 * @param runs - release.yml's newest runs
 * @returns the newest full run, else the oldest run looked at, or undefined with no runs
 */
async function newestSlot(gh: GitHub, repo: string, runs: GhRun[]): Promise<GhRun | undefined> {
    const full = (rs: GhRun[]): GhRun | undefined => rs.find((r) => releaseMode(r.display_title) === "full");
    const slot = full(runs);
    if (slot || !runs.length) {
        return slot;
    }
    const more =
        (await gh.rest<RunsPage>(`repos/${repo}/actions/workflows/release.yml/runs?per_page=100`))?.workflow_runs ??
        runs;
    return full(more) ?? more.at(-1);
}

/**
 * Each release workflow's failure streak, and how many are failing.
 * @param c - the cycle
 * @param gh - the GitHub client
 * @param runs - release.yml's newest runs
 */
async function releaseWorkflows(c: Cycle, gh: GitHub, runs: GhRun[]): Promise<void> {
    const { repo } = c.d;
    let failing = 0;
    let maxInRow = 0;
    const wfs: WorkflowState[] = [];
    for (const wf of Object.keys(RELEASE_WORKFLOW_EVENTS)) {
        const list =
            wf === "release.yml"
                ? runs
                : ((
                      await gh.rest<RunsPage>(
                          `repos/${repo}/actions/workflows/${wf}/runs?per_page=10&event=${RELEASE_WORKFLOW_EVENTS[wf][0]}`,
                      )
                  )?.workflow_runs ?? []);
        const w = workflowState(wf, list, c.now);
        wfs.push(w);
        if (w.inRow > 0) {
            failing++;
        }
        maxInRow = Math.max(maxInRow, w.inRow);
    }
    await c.setJson("release-workflows", wfs);
    c.o("release.workflows_failing", failing);
    c.o("release.max_failed_in_row", maxInRow);
}

/**
 * The release channels (#4460): canary's deploy-pages.yml runs on master, production's promote.yml runs (each
 * finished run's jobs read once) and what channel/nightly and channel/production hold. Nightly's attempts are the
 * release attempts above.
 * @param c - the cycle
 * @param gh - the GitHub client
 */
async function channels(c: Cycle, gh: GitHub): Promise<void> {
    const { repo } = c.d;
    const list = async (q: string): Promise<GhRun[]> =>
        (await gh.rest<RunsPage>(`repos/${repo}/actions/workflows/${q}`))?.workflow_runs ?? [];
    const deploys = await list("deploy-pages.yml/runs?per_page=30&branch=master&event=workflow_run");
    const promotes = await list("promote.yml/runs?per_page=30&event=workflow_dispatch");
    const prev = await c.json<ChannelsSnapshot | undefined>("channels", undefined);
    const promotions: Record<string, ChannelAttempt | null> = {};
    for (const r of promotes.filter((x) => x.status === "completed")) {
        const key = `${r.id}.${r.run_attempt}`;
        const old = prev?.promotions[key];
        promotions[key] = old === undefined ? promotion(r, await allJobs(gh, repo, r.id)) : old;
    }
    const [owner, name] = repo.split("/");
    type Ref = { target: { oid: string } } | null;
    const refs = (
        await gh.graphql<{ repository: { nightly: Ref; production: Ref } }>(CHANNEL_REFS_QUERY, { owner, name })
    ).repository;
    const snap: ChannelsSnapshot = {
        canary: canaryAttempts(deploys).slice(0, CHANNEL_ATTEMPTS),
        promotions,
        refs: {
            ...(refs.nightly ? { nightly: refs.nightly.target.oid } : {}),
            ...(refs.production ? { production: refs.production.target.oid } : {}),
        },
    };
    await c.setJson("channels", snap);
}

/**
 * The weekly stress run (4.7), hourly: its newest run's filing, and three weeks finding nothing.
 * @param c - the cycle
 * @param gh - the GitHub client
 */
async function stress(c: Cycle, gh: GitHub): Promise<void> {
    const { repo } = c.d;
    const listed = (
        (await gh.rest<RunsPage>(`repos/${repo}/actions/workflows/restricted-cpu-stress.yml/runs?per_page=10`))
            ?.workflow_runs ?? []
    ).filter((r) => r.status === "completed");
    if (!listed.length) {
        return;
    }
    // The runs of the last three weeks (re-runs and dispatches can put three runs in one week), at least the newest.
    const runs = listed.filter((r, i) => i === 0 || c.now - Date.parse(r.created_at) <= STRESS_WEEKS * WEEK);
    // The Data sources page's stress table (views/sections.ts `stressTable`) reads this cursor: newest first.
    const cache = await c.json<Record<string, StressCursorRun>>("stress", {});
    for (const r of runs) {
        // a run read before stressJobs was kept is read again: it may be a broken run cached as "found nothing" (#12052)
        if (cache[r.id]?.at === undefined || cache[r.id].stressJobs === undefined) {
            cache[r.id] = {
                ...stressRunState(await allJobs(gh, repo, r.id)),
                at: Date.parse(r.created_at),
                runId: r.id,
            };
        }
    }
    await c.setJson("stress", Object.fromEntries(runs.map((r) => [r.id, cache[r.id]])));
    const newest = cache[runs[0].id];
    const seen = runs.map((r) => cache[r.id]);
    let state = stressQuiet(seen, c.now) ? 1 : 0;
    if (newest.state === 2) {
        state = 2;
    }
    c.o("stress.state", state);
    await recordSource(c.d.store, "stress", Date.parse(runs[0].created_at), { ok: true });
}

/**
 * The host matrix's freshness: its workflow's newest completed run.
 * @param c - the cycle
 * @param gh - the GitHub client
 */
async function hosts(c: Cycle, gh: GitHub): Promise<void> {
    const runs =
        (await gh.rest<RunsPage>(`repos/${c.d.repo}/actions/workflows/hosts.yml/runs?per_page=5&status=completed`))
            ?.workflow_runs ?? [];
    if (runs[0]) {
        await recordSource(c.d.store, "hosts", Date.parse(runs[0].updated_at), { ok: true });
    }
}

const etags = new Map<string, { etag: string; time: Record<string, string> }>();

/**
 * One packument's `time`, revalidated by ETag (a 304 has no body); undefined when npm has no such package.
 * @param f - the fetch to use
 * @param pkg - the npm package name
 * @returns the version-to-publish-time record, or undefined
 */
async function npmTimes(f: Fetch, pkg: string): Promise<Record<string, string> | undefined> {
    const url = `https://registry.npmjs.org/${pkg.replaceAll("/", "%2F")}`;
    const old = etags.get(pkg);
    const res = await f(url, {
        headers: old ? { "if-none-match": old.etag } : {},
        signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 304 && old) {
        return old.time;
    }
    if (res.status === 404) {
        return undefined;
    }
    if (!res.ok) {
        throw new Error(`npm ${pkg}: HTTP ${res.status}`);
    }
    const body = (await res.json()) as { time?: Record<string, string> };
    const time = body.time ?? {};
    const etag = res.headers.get("etag");
    if (etag) {
        etags.set(pkg, { etag, time });
    }
    return time;
}

/**
 * npm (4.5): tagged `{project}@{version}` releases of the last 30 days that npm does not list.
 * @param c - the cycle
 * @param gh - the GitHub client
 */
async function npm(c: Cycle, gh: GitHub): Promise<void> {
    const [owner, name] = c.d.repo.split("/");
    const data = await gh.graphql<{
        repository: {
            refs: { nodes: { name: string; target: { committedDate?: string; tagger?: { date: string } } }[] };
        };
    }>(TAG_QUERY, { owner, name });
    const tags: Tag[] = releaseTags(data.repository.refs.nodes).filter((t) => c.now - t.taggedAt <= 30 * DAY);
    const pkgs = [...new Set(tags.map((t) => npmName(t.project)))];
    const times = new Map<string, Record<string, string> | undefined>();
    await mapPool(pkgs, 4, async (p) => times.set(p, await npmTimes(c.d.fetch, p)));
    const missing = taggedNotOnNpm(tags, times);
    for (const t of tags) {
        const published = times.get(npmName(t.project))?.[t.version];
        c.items.push({
            kind: "npm",
            id: `${npmName(t.project)}@${t.version}`,
            attempt: 1,
            pkg: npmName(t.project),
            version: t.version,
            taggedAt: t.taggedAt,
            ...(published ? { publishedAt: Date.parse(published) } : {}),
        });
    }
    c.o("npm.tagged_missing", missing.length);
    c.o("npm.tagged_missing_oldest_ms", missing.length ? c.now - Math.min(...missing.map((t) => t.taggedAt)) : 0);
    await recordSource(c.d.store, "npm", c.now, { ok: true });
}

/** Builds started for one tools/pipeline-health tree before a failure is left for a person. */
const DEPLOY_ATTEMPTS = 3;

export const DEPLOY_QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    tree: object(expression: "master:tools/pipeline-health") { oid }
    budgets: object(expression: "master:ci-budgets.json") { oid }
    head: object(expression: "master") { oid }
  }
}`;

/**
 * Redeploys the health stack: when master's tools/pipeline-health tree (or ci-budgets.json) differs from the one the last build was
 * started for, starts the deploy build at master's head, unless the last build is still running. A failed build
 * is retried for the same tree up to DEPLOY_ATTEMPTS times and stays an error on the deploy source until one passes.
 * @param c - the cycle
 * @param gh - the GitHub App client
 * @param builds - the deploy build
 */
async function deploy(c: Cycle, gh: GitHub, builds: DeployBuilds): Promise<void> {
    const [owner, name] = c.d.repo.split("/");
    const data = await gh.graphql<{
        repository: { tree: { oid: string } | null; budgets?: { oid: string } | null; head: { oid: string } | null };
    }>(DEPLOY_QUERY, { owner, name });
    // ci-budgets.json is bundled into the Lambda (metrics.ts), so a budget change redeploys like a folder change.
    const folder = data.repository.tree?.oid;
    const tree = folder && data.repository.budgets ? `${folder}+${data.repository.budgets.oid}` : folder;
    const head = data.repository.head?.oid;
    if (!tree || !head) {
        throw new Error("master has no tools/pipeline-health");
    }
    const last = await c.json<{ tree?: string; buildId?: string; attempt?: number }>("deploy", {});
    const status = last.buildId ? await builds.status(last.buildId) : undefined;
    if (status === "IN_PROGRESS") {
        await recordSource(c.d.store, "deploy", c.now, { ok: true });
        return;
    }
    // STOPPED is someone stopping the build on purpose: never started again for the same tree.
    const failed = status !== undefined && status !== "SUCCEEDED" && status !== "STOPPED";
    const attempt = last.tree === tree ? (last.attempt ?? 1) : 0;
    // A new tree starts a build; a failed build of the same tree is retried up to DEPLOY_ATTEMPTS times in all.
    if (last.tree !== tree || (failed && attempt < DEPLOY_ATTEMPTS)) {
        const buildId = await builds.start(head);
        await c.setJson("deploy", { tree, buildId, commit: head, attempt: attempt + 1 });
        if (last.tree === tree) {
            throw new Error(`deploy build ${String(last.buildId)} ${String(status)}; attempt ${attempt + 1} started`);
        }
    } else if (failed) {
        throw new Error(`deploy build ${String(last.buildId)} ${status} after ${attempt} attempts`);
    } else if (status === "STOPPED") {
        // Not restarted, but not healthy either: the stack runs older code than master until a new tree deploys.
        throw new Error(`deploy build ${String(last.buildId)} STOPPED; not restarted for the same tree`);
    }
    await recordSource(c.d.store, "deploy", c.now, { ok: true });
}

// ---------------------------------------------------------------------------------------------------------------
// Parts that need no GitHub App.

/**
 * Coverage freshness: the newest Coveralls build on master (yellow past 24 h, red past 48 h), judged against the
 * last full run that reached its Coverage job (coverageAsOf), so a red full run is not a second alarm.
 * @param c - the cycle
 */
async function coverage(c: Cycle): Promise<void> {
    const res = await c.d.fetch(`https://coveralls.io/github/${c.d.repo}.json?branch=master`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
        throw new Error(`coveralls: HTTP ${res.status}`);
    }
    const body = (await res.json()) as { created_at?: string };
    if (!body.created_at) {
        throw new Error("coveralls: no build");
    }
    const seen = await c.json<Record<string, ReleaseSeen>>("release", {});
    await recordSource(c.d.store, "coverage", coverageAsOf(Date.parse(body.created_at), Object.values(seen)), {
        ok: true,
    });
}

/**
 * Money lines by day for this month: AWS from Cost Explorer (with its split by service), the fixed plans spread over
 * the month.
 * @param c - the cycle
 */
async function costs(c: Cycle): Promise<void> {
    const monthStart = Date.UTC(new Date(c.now).getUTCFullYear(), new Date(c.now).getUTCMonth(), 1);
    const lines: CostItem[] = [];
    for (let t = monthStart; t <= c.now; t += DAY) {
        lines.push(...fixedCosts(c.d.rates, t));
    }
    if (c.d.awsCosts) {
        for (const r of await c.d.awsCosts(day(monthStart), day(c.now + DAY))) {
            lines.push({
                kind: "cost",
                id: `aws#${r.day}`,
                attempt: 1,
                line: "aws",
                day: Date.parse(r.day),
                usd: r.usd,
                ...(r.services ? { services: r.services } : {}),
            });
        }
    }
    // Cloudflare past its plan, priced from the measured usage the hourly usage part keeps.
    const over = cloudflareOverage(
        await c.json<UsageDays>("usage", {}),
        c.d.rates.cloudflareUsage ?? {},
        monthStart,
        c.now,
    );
    for (const [d, usd] of Object.entries(over)) {
        const line = lines.find((l) => l.line === "cloudflare" && l.id === `cloudflare#${d}`);
        if (line) {
            line.usd += usd;
        } else {
            lines.push({
                kind: "cost",
                id: `cloudflare#${d}`,
                attempt: 1,
                line: "cloudflare",
                day: Date.parse(d),
                usd,
            });
        }
    }
    c.items.push(...lines);
    await recordSource(c.d.store, "billing", c.now, { ok: true });
}

/**
 * Measured cloud usage (usage.ts): the last three days from each reader merged into the kept 36, then yesterday's
 * value of every metric and its growth as observations.
 * @param c - the cycle
 */
async function usage(c: Cycle): Promise<void> {
    const readers = c.d.usage ?? {};
    let days = await c.json<UsageDays>("usage", {});
    const from = day(c.now - 2 * DAY);
    const to = day(c.now);
    for (const [name, source] of [
        ["cloudflare", "cloudflare-token"],
        ["aws", "aws-usage"],
    ] as const) {
        const read = readers[name];
        if (!read) {
            continue;
        }
        const ok = await c.part(`usage-${name}`, source, async () => {
            days = mergeUsage(days, await read(from, to), c.now);
        });
        if (ok) {
            await recordSource(c.d.store, source, c.now, { ok: true });
        }
    }
    await c.setJson("usage", days);
    const per = allowances(c.d.rates.cloudflareUsage, c.d.rates.awsUsage);
    for (const [metric, value] of usageObservations(days, per, c.now)) {
        c.o(metric, value);
    }
}

// ---------------------------------------------------------------------------------------------------------------

/**
 * Items whose stored home differs from them. The npm tags and the month's cost lines are read again every hour or
 * day; rewriting unchanged ones would mark a month of buckets dirty for nothing.
 * @param store - the table holding the stored items
 * @param items - the cycle's items
 * @returns the items that are new or differ from what is stored
 */
async function changed(store: Store, items: RawItem[]): Promise<RawItem[]> {
    const keep = await mapPool(items, 16, async (r) => {
        if (r.kind === "obs") {
            return true;
        }
        // A stale copy costs one needless write at worst: half the read units of a strongly consistent get (#11436).
        const old = await store.get(homeKey(r), { eventual: true });
        return !old || Object.entries(r).some(([k, v]) => JSON.stringify(old[k]) !== JSON.stringify(v));
    });
    return items.filter((_, i) => keep[i]);
}

/**
 * The rolling screenshot slice dispatcher (slices.ts): records this cycle's runner sample and the runner-minutes of
 * slice runs that finished, decides, and makes at most one dispatch. The store is read when nothing else stops a
 * slice, and every 15 minutes, when an overdue set may start one anyway.
 * @param c - the cycle
 * @param xs - the collected runs with their jobs
 */
async function slices(c: Cycle, xs: Collected[]): Promise<void> {
    const s = c.d.slices;
    if (!s) {
        return;
    }
    const runs = xs.filter((x) => x.repo === c.d.repo && workflowFile(x.run.path) === s.cfg.workflow);
    const finished = runs.filter((x) => x.run.status === "completed").map((x) => ({ run: x.run, jobs: x.jobs ?? [] }));
    const state: SliceState = nextState(
        await c.json<SliceState>("slices", { samples: [], spent: [] }),
        c.now,
        c.runnerSample,
        finished,
    );
    const d = state.dispatched;
    if (d && runs.some((x) => Date.parse(x.run.created_at) >= d.at - MIN)) {
        d.seen = true;
    }
    const input = {
        now: c.now,
        cfg: s.cfg,
        state,
        running: runs.some((x) => x.run.status !== "completed"),
        ...(c.newestGreen ? { newestGreen: c.newestGreen } : {}),
    };
    let decision = decideSlice({ ...input, store: null });
    const needed = decision.action === "none" && decision.reason === "store-unavailable";
    let read = false;
    // The dashboard reads the store every 15 minutes too, so the set's age and the review lag stay current.
    if (s.readStore && (needed || (await c.due("capture-read", 15 * MIN)))) {
        const body = await s.readStore().catch((e: unknown) => {
            c.errors.slicesStore = message(e);
            return undefined;
        });
        if (body) {
            await captureMetrics(c, body);
        }
        // Decide again with the store whenever it was read: an overdue set dispatches even when the pool is busy.
        if (needed || body) {
            decision = decideSlice({ ...input, store: body && storeSummary(body, c.now) });
        }
        read = !!body;
    }
    // Pull requests are read every cycle and the store every 15 minutes: keep this cycle's approval merges for the next read.
    if (!read && c.approvalMerges.length) {
        const prev = await c.json<ReviewState>("review-lag", { pending: {}, approvals: [] });
        await c.setJson("review-lag", { ...prev, approvals: [...new Set([...prev.approvals, ...c.approvalMerges])] });
    }
    c.slice = { ...decision, dispatched: false };
    const share = budgetShares(state.spent, c.now, s.cfg);
    c.o("slices.base_cap_share", share.base);
    c.o("slices.idle_cap_share", share.idle);
    c.o("slices.idle_hour_cap_share", share.idleHour);
    await c.setJson("slices", state);
    if (decision.action !== "dispatch" || !s.dispatch) {
        return;
    }
    await s.dispatch(decision.sha, decision.mode);
    c.slice.dispatched = true;
    await c.setJson("slices", { ...state, dispatched: { at: c.now, sha: decision.sha, mode: decision.mode } });
}

/**
 * The set's age and the review lag from one read of the story captures (source story-slices).
 * @param c - the cycle
 * @param body - the story captures read from the store
 */
async function captureMetrics(c: Cycle, body: StoryCaptures): Promise<void> {
    const age = setAge(body, c.now);
    if (age.oldestAt !== null) {
        c.o("slices.set_age_ms", c.now - age.oldestAt);
    }
    c.o("slices.units_dropped", age.dropped);
    const review = reviewLags(
        await c.json<ReviewState | undefined>("review-lag", undefined),
        body.captures ?? [],
        c.approvalMerges,
        c.now,
    );
    review.lags.forEach((lag, k) =>
        c.items.push({ ...obs("release.review_lag_ms", lag, c.now), id: `release.review_lag_ms#${c.now}.${k}` }),
    );
    await c.setJson("review-lag", review.state);
    await setCursor(c.d.store, "capture-read", String(c.now), c.now);
    await recordSource(c.d.store, "story-slices", c.now, { ok: true });
}

/** The source of the GitHub parts other than the runs read. */
const PARTS = "collector-parts";

/**
 * Every GitHub part of one cycle. The collector source is OK when the runs were read: its age is how long the
 * dashboard has been blind (data.collector pages on it), and its error is the runs read's. The other parts are the
 * collector-parts source, OK when the pull requests, runners and issues were: one of them failing is agent work and
 * never pages.
 * @param c - the cycle
 * @param gh - the GitHub client
 * @param elapsed - ms since the last cycle, at most 5 minutes
 * @param hourly - true when the hourly parts are due
 */
async function collectGitHub(c: Cycle, gh: GitHub, elapsed: number, hourly: boolean): Promise<void> {
    const { d } = c;
    // First, before the other parts can spend the run's GitHub time: run last, it was skipped every cycle once slow
    // job pages spent that time (2026-12-04), and the stack ran code master had already fixed (#11558).
    const builds = d.deploy;
    if (builds) {
        await c.part("deploy", "deploy", () => deploy(c, gh, builds));
    }
    let collected: Collected[] | undefined;
    const ok = await c.part("github", "collector", async () => {
        const repos = await activeRepos(c, gh);
        const masterList = (
            (
                await gh.rest<RunsPage>(
                    `repos/${d.repo}/actions/workflows/ci.yml/runs?branch=master&event=push&per_page=20`,
                )
            )?.workflow_runs ?? []
        ).map((run) => ({ run, repo: d.repo }));
        const xs = await collectRuns(c, gh, repos, []);
        // Pending is persisted now, before putRaw stores the runs complete at the end of the cycle.
        await prRuns(c, xs);
        const cancels = await classify(gh, [...xs, ...masterList]);
        await writeRuns(c, gh, xs, cancels);
        collected = xs;
        c.openRuns = xs.filter((x) => x.run.status !== "completed").map((x) => x.run);
        await master(c, masterList, cancels, elapsed);
        // the newest verdict, however many canceled builds came after it: the 20 above rarely miss it, else 100
        c.newestMasterRun =
            newestVerdict(masterList.map((x) => x.run)) ??
            newestVerdict(
                (
                    await gh.rest<RunsPage>(
                        `repos/${d.repo}/actions/workflows/ci.yml/runs?branch=master&event=push&status=completed&per_page=100`,
                    )
                )?.workflow_runs ?? [],
            );
        const green = newestGreen(masterList.map((x) => x.run));
        if (green) {
            c.newestGreen = green;
        }
    });
    const missing = async (name: string): Promise<boolean> => (await c.cursor(name)) === undefined;
    if (
        hourly ||
        (!d.readQuarantine && (await missing("quarantine"))) ||
        (await missing("non-gating")) ||
        (await missing("ci-jobs"))
    ) {
        await c.part("repo files", PARTS, () => repoFiles(c, gh));
    }
    const { readQuarantine } = d;
    if (readQuarantine) {
        await c.part("quarantine", undefined, () => storeQuarantine(c, readQuarantine));
    }
    let parts = await c.part("pull requests", PARTS, () => pullRequests(c, gh));
    const xs = collected;
    if (xs) {
        parts = (await c.part("runners", PARTS, () => runners(c, xs, elapsed))) && parts;
    }
    let heldSince = 0;
    const readIssues = async (): Promise<void> => {
        heldSince = await issues(c, gh);
    };
    parts = (await c.part("issues", PARTS, readIssues)) && parts;
    await c.part("releases", "release", () => releases(c, gh, heldSince));
    await c.part("channels", undefined, () => channels(c, gh));
    const open = c.openPrs;
    if (open) {
        await c.part("flaky", PARTS, async () => {
            const { obs, untracked, blocked } = await flakyMembers(d.store, gh, d.repo, open, c.now);
            await c.setJson("flaky-no-issue", untracked);
            await c.setJson("flaky-blocked", blocked);
            for (const [metric, value] of Object.entries(obs)) {
                c.o(metric, value);
            }
        });
    }
    await c.part("jobs", PARTS, async () => {
        const { list, obs: o } = await jobMembers(d.store, gh, d.repo, c.now);
        await c.setJson("chronic-jobs", list);
        for (const [metric, value] of Object.entries(o)) {
            c.o(metric, value);
        }
    });
    if (hourly) {
        await c.part("stress", "stress", () => stress(c, gh));
        await c.part("hosts", "hosts", () => hosts(c, gh));
        await c.part("npm", "npm", () => npm(c, gh));
    }
    if (xs) {
        await c.part("slices", undefined, () => slices(c, xs));
    }
    if (gh.rate) {
        c.o("github.rate_remaining_share", gh.rate.remaining / gh.rate.limit);
    }
    const partial = c.skipped.join("; ").slice(0, 300);
    if (ok) {
        await recordSource(d.store, "collector", d.now, { ok: true, ...(partial ? { partial } : {}) });
    }
    if (parts) {
        await recordSource(d.store, PARTS, d.now, { ok: true });
    }
}

/**
 * One collector cycle: every part that is due, then the changed items and the cursors written.
 * @param d - the store, clients, clock and settings of the cycle
 * @returns what was collected, and the errors and skipped items
 */
export async function collect(d: Deps): Promise<CycleReport> {
    const c = new Cycle(d);
    const prev = Number((await c.cursor("cycle")) ?? 0);
    const elapsed = prev ? Math.min(5 * MIN, d.now - prev) : 5 * MIN;
    const hourly = await c.due("hourly", HOUR);
    const daily = await c.due("daily", DAY);

    if (hourly) {
        await c.part("coverage", "coverage", () => coverage(c));
        await c.part("usage", undefined, () => usage(c));
    }
    if (daily) {
        await c.part("costs", "billing", () => costs(c));
    }

    await c.part("benchmarks", undefined, async () => {
        const benches = await readBenches(d.store, d.now);
        c.o("ci.bench_regressions", benches.filter((b) => trend(b.points).regressed).length);
        // no recorded input latency run: no observation, so the member reads "no data", never green
        const slowest = slowestInput(benches);
        if (slowest !== undefined) {
            c.o("ci.input_latency_ms", slowest);
        }
    });
    const { gh } = d;
    if (gh) {
        await collectGitHub(c, gh, elapsed, hourly);
    }

    const items = await changed(d.store, c.items);
    // An observation's id holds this cycle's time (obs()), so none is stored yet: reading its home row was most of a
    // cycle's store reads (#11723).
    await putRaw(d.store, items, d.now, { unstored: (r) => r.kind === "obs" });
    await setCursor(d.store, "cycle", String(d.now), d.now);
    if (hourly) {
        await setCursor(d.store, "hourly", String(d.now), d.now);
    }
    if (daily && !c.errors.costs) {
        await setCursor(d.store, "daily", String(d.now), d.now);
    }
    return {
        github: gh ? "collected" : "not set up",
        items: items.length,
        calls: gh?.calls ?? 0,
        errors: c.errors,
        skipped: c.skipped,
        ...(c.slice ? { slice: c.slice } : {}),
    };
}
