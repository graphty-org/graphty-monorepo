// The SLA engine's members as the page's Member rows (web/src/contract.ts): ids, units, SLAs, values at a range,
// sparklines and reasons. States are the engine's; this file only translates them and reads values for the range.

import type {
    CategoryId,
    Cmp,
    Fact,
    Member,
    MemberId,
    MemberState,
    MemberWindow,
    Range,
    Route,
    Sla,
    SourceAge,
    Spark,
    Unit,
    Value,
    WordValue,
} from "../../web/src/contract.js";
import { type BenchItem, readBenches } from "../model/benchmarks.js";
import { type Bucket, DAY, floorTo, HOUR, type IssueItem, ISSUES_PK, MIN, type Step, STEP_MS } from "../model/items.js";
import { loadSeries, type MetricWindow, type WindowName, windowValue } from "../model/rollup.js";
import { type PrStockPrs, readSnapshot } from "../model/snapshots.js";
import { isLive, type Store } from "../model/store.js";
import type { Measure, MemberConfig, SlaConfig, Threshold } from "../sla/config.js";
import {
    type Evaluation,
    hit,
    measureValue,
    type MemberStatus,
    type Reason,
    type SourceStatus,
    thresholds,
} from "../sla/engine.js";

/** How one engine member is shown: its contract id, the unit and multiplier of its values, its link. */
interface Spec {
    id: MemberId;
    unit?: Unit;
    /** Engine value (ms, fraction) times k is the shown value. */
    k?: number;
    link: Route;
    word?: (v: number) => WordValue;
    ago?: boolean;
    signed?: boolean;
    /** A target or red threshold that is not a plain comparison (catalog codes in web/src/text.ts). */
    target?: Fact;
    red?: Fact;
    /** A slow member whose value is read now (a cap share, an age), not over 7 days: its window says "now". */
    now?: boolean;
    /** The note for a member its own value passes but an `also` metric fails: that metric's value as a fact. */
    also?: Record<string, (v: number, facts: Record<string, number>) => Fact>;
}

const PCT = 100;
const toMin = 1 / MIN;
const toH = 1 / HOUR;
const f = (code: string, params?: Fact["params"]): Fact => (params ? { code, params } : { code });

const STRESS_WORD: WordValue[] = [{ word: "passed" }, { word: "quiet" }, { word: "failed" }];

/** Engine member id -> its row. The six channel members share one row (all not set up until #3418). */
export const SPEC: Record<string, Spec> = {
    "master.red_now": { id: "master.red_now", unit: "min", k: toMin, link: "/master/red", red: f("sla.red_now") },
    "master.green_time": { id: "master.green_time", unit: "pct", k: PCT, link: "/master/red" },
    "master.red_same_check": { id: "master.same_check", link: "/master/shared" },
    "master.last_full_run": {
        id: "master.full_run_verdict",
        link: "/releases/lanes",
        word: (v) => ({ word: v >= 1 ? "failed" : "passed" }),
        target: f("sla.word", { word: "passed" }),
        red: f("sla.word", { word: "failed" }),
    },
    "master.untested_age": { id: "master.untested_age", unit: "h", k: toH, link: "/releases/trains" },
    "master.reverts": { id: "master.reverts", unit: "pct", k: PCT, link: "/master" },
    "pr.time_to_merge": { id: "pull-requests.time_to_merge", unit: "min", k: toMin, link: "/pull-requests" },
    "pr.open": { id: "pull-requests.open", link: "/pull-requests" },
    "pr.oldest_open": { id: "pull-requests.oldest_open", unit: "h", k: toH, link: "/pull-requests" },
    "pr.merge_ratio": { id: "pull-requests.merge_ratio", unit: "ratio", link: "/pull-requests" },
    "pr.caused_failures": { id: "pull-requests.caused_failures", unit: "pct", k: PCT, link: "/pull-requests" },
    // Issue grouping (design/ci/issue-grouping.md section 9).
    "pr.issues_per_merge": { id: "pull-requests.issues_per_merge", unit: "ratio", link: "/pull-requests" },
    "pr.multi_issue_share": { id: "pull-requests.multi_issue_share", unit: "pct", k: PCT, link: "/pull-requests" },
    "pr.runner_minutes_per_issue": {
        id: "pull-requests.runner_minutes_per_issue",
        unit: "min",
        link: "/ci/runner-minutes",
    },
    "pr.group_released_share": {
        id: "pull-requests.group_released_share",
        unit: "pct",
        k: PCT,
        link: "/pull-requests",
        now: true,
    },
    "pr.groups_ready": { id: "pull-requests.groups_ready", link: "/pull-requests", now: true },
    "pr.groups_combinable": { id: "pull-requests.groups_combinable", link: "/pull-requests", now: true },
    "pr.automerge_green_stuck": { id: "pull-requests.automerge_green_stuck", link: "/pull-requests" },
    "pr.automerge_armed_long": { id: "pull-requests.automerge_armed_long", link: "/pull-requests" },
    "pr.screenshot_backlog": {
        id: "pull-requests.screenshot_backlog",
        unit: "h",
        k: toH,
        // The owner reviews a changed picture on the held candidate (Releases), not per pull request.
        link: "/releases",
    },
    "ci.runner_wait": { id: "ci.runner_wait", unit: "min", k: toMin, link: "/ci/runners" },
    "ci.longest_queued": { id: "ci.longest_queued", unit: "min", k: toMin, link: "/ci/runners" },
    "ci.saturated_time": { id: "ci.saturated", unit: "min", k: toMin, link: "/ci/runners" },
    "ci.runners_not_assigned": {
        id: "ci.not_assigned",
        unit: "min",
        k: toMin,
        link: "https://www.githubstatus.com/",
    },
    "ci.first_attempt": { id: "ci.first_attempt", unit: "pct", k: PCT, link: "/ci/causes" },
    "ci.hangs": { id: "ci.hangs", link: "/ci/runners" },
    "ci.pr_check_duration": { id: "ci.pr_duration", unit: "x", link: "/ci" },
    "ci.bins_over_8": { id: "ci.bins_over", unit: "pct", k: PCT, link: "/ci/shards" },
    "ci.reruns": { id: "ci.reruns", unit: "pct", k: PCT, link: "/ci" },
    "ci.full_shards_over_budget": { id: "ci.shards_over", link: "/ci/shards" },
    "ci.full_group_deadline": { id: "ci.group_deadline", unit: "pct", k: PCT, link: "/ci/shards" },
    "ci.runner_minutes_per_merge": { id: "ci.runner_minutes", unit: "min", link: "/ci/runner-minutes" },
    "ci.superseded_running": { id: "ci.superseded", link: "/ci/runners/superseded" },
    "ci.chronic_jobs": {
        id: "ci.chronic_jobs",
        link: "/ci/chronic",
        target: f("sla.none"),
        red: f("sla.any_no_issue"),
    },
    "ci.bench_regressions": { id: "ci.bench_regressions", link: "/ci/benchmarks" },
    "ci.input_latency": { id: "ci.input_latency", unit: "ms", link: "/ci/benchmarks" },
    // Rolling screenshot capture (design/visual-testing/early-capture.md, plan step 6).
    "slices.set_age": { id: "ci.screenshot_set_age", unit: "h", k: toH, link: "/ci", now: true },
    "slices.base_budget": { id: "ci.slice_base_budget", unit: "pct", k: PCT, link: "/ci", now: true },
    "slices.idle_budget": { id: "ci.slice_idle_budget", unit: "pct", k: PCT, link: "/ci", now: true },
    "slices.idle_hour_budget": { id: "ci.slice_idle_hour_budget", unit: "pct", k: PCT, link: "/ci", now: true },
    "slices.contended": { id: "ci.slice_contended", unit: "min", link: "/ci/runners" },
    "slices.queue_wait": { id: "ci.slice_queue_wait", unit: "min", link: "/ci/runners" },
    "flaky.rate": { id: "flaky.flake_rate", unit: "per1000", link: "/flaky/hotspots" },
    "flaky.blocked": { id: "flaky.blocked", link: "/flaky/hotspots", red: f("sla.blocked") },
    "flaky.no_issue": { id: "flaky.no_issue", link: "/flaky/hotspots" },
    "flaky.net_new": { id: "flaky.net_new", link: "/flaky", signed: true },
    "flaky.detected_to_fixed": { id: "flaky.detected_to_fixed", unit: "d", k: 1 / DAY, link: "/flaky" },
    "release.lanes_red": {
        id: "releases.lanes_red",
        link: "/releases/lanes",
        red: f("sla.lanes_open", { h: 6 }),
        also: {
            "release.hold_open_ms": (v) => f("releases.held.note", { h: round(v * toH) }),
        },
    },
    "release.review_wait": {
        id: "releases.review_wait",
        unit: "h",
        k: toH,
        link: "/releases/lanes",
        also: {
            "release.review_wait_ms": (v, facts) =>
                f("releases.review_wait.note", { h: round(v * toH), issue: facts["release.review_issue"] ?? 0 }),
        },
    },
    "release.workflows_failing": {
        id: "releases.workflows_failing",
        link: "/releases/workflows",
        red: f("sla.failed_in_a_row", { runs: 3 }),
    },
    "release.train_skipped": {
        id: "releases.train_skipped",
        link: "/releases/trains",
        word: (v) => ({ word: v >= 1 ? "yes" : "no" }),
        target: f("sla.word", { word: "no" }),
        red: f("sla.word", { word: "yes" }),
    },
    "release.review_lag": { id: "releases.review_lag", unit: "h", k: toH, link: "/releases" },
    "release.slots_unreviewed": { id: "releases.slots_unreviewed", unit: "pct", k: PCT, link: "/releases/trains" },
    "release.green_clean": { id: "releases.green_clean", unit: "pct", k: PCT, link: "/releases/trains" },
    "release.nightly_promotions": { id: "releases.nightly_promotions", link: "/releases" },
    "release.tagged_not_on_npm": { id: "releases.tagged_not_npm", link: "/releases", red: f("sla.after", { min: 30 }) },
    "release.train_first_attempt": { id: "releases.train_first_pass", unit: "pct", k: PCT, link: "/releases/trains" },
    "release.canary_age": {
        id: "releases.channels",
        unit: "h",
        k: toH,
        link: "/data-sources/not-set-up",
        target: f("sla.canary_age", { h: 6 }),
    },
    "cost.spend": { id: "costs.spend", unit: "usd", link: "/costs" },
    "cost.t4": { id: "costs.t4", unit: "usd", link: "/costs" },
    "cost.llm": { id: "costs.llm", unit: "usd", link: "/costs" },
    "cost.aws": { id: "costs.aws", unit: "usd", link: "/costs" },
    "cost.cloudflare": { id: "costs.cloudflare", unit: "usd", link: "/costs" },
    "cost.usage_cf_requests": {
        id: "costs.usage_cf_requests",
        unit: "pct",
        k: PCT,
        link: "/costs",
        now: true,
        also: { "usage.cf_requests_growth": (v) => f("cost.usage_growth.note", { x: round(v * 100) / 100 }) },
    },
    "cost.usage_cf_d1_rows_read": {
        id: "costs.usage_cf_d1_rows_read",
        unit: "pct",
        k: PCT,
        link: "/costs",
        now: true,
        also: { "usage.cf_d1_rows_read_growth": (v) => f("cost.usage_growth.note", { x: round(v * 100) / 100 }) },
    },
    "cost.usage_cf_d1_rows_written": {
        id: "costs.usage_cf_d1_rows_written",
        unit: "pct",
        k: PCT,
        link: "/costs",
        now: true,
        also: { "usage.cf_d1_rows_written_growth": (v) => f("cost.usage_growth.note", { x: round(v * 100) / 100 }) },
    },
    "cost.usage_cf_r2_class_a": {
        id: "costs.usage_cf_r2_class_a",
        unit: "pct",
        k: PCT,
        link: "/costs",
        now: true,
        also: { "usage.cf_r2_class_a_growth": (v) => f("cost.usage_growth.note", { x: round(v * 100) / 100 }) },
    },
    "cost.usage_cf_r2_class_b": {
        id: "costs.usage_cf_r2_class_b",
        unit: "pct",
        k: PCT,
        link: "/costs",
        now: true,
        also: { "usage.cf_r2_class_b_growth": (v) => f("cost.usage_growth.note", { x: round(v * 100) / 100 }) },
    },
    "cost.usage_cf_r2_storage_bytes": {
        id: "costs.usage_cf_r2_storage_bytes",
        unit: "pct",
        k: PCT,
        link: "/costs",
        now: true,
        also: { "usage.cf_r2_storage_bytes_growth": (v) => f("cost.usage_growth.note", { x: round(v * 100) / 100 }) },
    },
    "cost.usage_aws_dynamo_write_units": {
        id: "costs.usage_aws_dynamo_write_units",
        unit: "pct",
        k: PCT,
        link: "/costs",
        now: true,
        also: {
            "usage.aws_dynamo_write_units_growth": (v) => f("cost.usage_growth.note", { x: round(v * 100) / 100 }),
        },
    },
    "cost.usage_aws_dynamo_read_units": {
        id: "costs.usage_aws_dynamo_read_units",
        unit: "pct",
        k: PCT,
        link: "/costs",
        now: true,
        also: { "usage.aws_dynamo_read_units_growth": (v) => f("cost.usage_growth.note", { x: round(v * 100) / 100 }) },
    },
    "cost.usage_aws_lambda_invocations": {
        id: "costs.usage_aws_lambda_invocations",
        unit: "pct",
        k: PCT,
        link: "/costs",
        now: true,
        also: {
            "usage.aws_lambda_invocations_growth": (v) => f("cost.usage_growth.note", { x: round(v * 100) / 100 }),
        },
    },
    "cost.usage_aws_api_requests": {
        id: "costs.usage_aws_api_requests",
        unit: "pct",
        k: PCT,
        link: "/costs",
        now: true,
        also: { "usage.aws_api_requests_growth": (v) => f("cost.usage_growth.note", { x: round(v * 100) / 100 }) },
    },
    "cost.cloudflare_usage": { id: "costs.cloudflare_usage", unit: "pct", k: PCT, link: "/data-sources/not-set-up" },
    "cost.sentry_usage": { id: "costs.sentry_usage", unit: "pct", k: PCT, link: "/data-sources/not-set-up" },
    "data.stress_run": {
        // Judged on Flaky tests since 2026-10-30; the id keeps its old prefix so pages built before then still read.
        id: "data-sources.stress_run",
        link: "/flaky/stress",
        // stress.state: 0 passed and filed, 1 found nothing three weeks running, 2 filing failed or the run broke.
        word: (v) => STRESS_WORD[Math.min(2, Math.max(0, Math.round(v)))],
        target: f("sla.passed_and_filed"),
        red: f("sla.filing_failed"),
    },
    "data.sources_age": { id: "data-sources.past_age", link: "/data-sources/sources", red: f("sla.past_2x") },
    "data.sources_thin": { id: "data-sources.thin", unit: "ratio", link: "/data-sources/sources" },
    "data.collector": { id: "data-sources.collector", unit: "min", k: toMin, ago: true, link: "/data-sources/sources" },
    "data.rate_limit": { id: "data-sources.app_rate", unit: "pct", k: PCT, link: "/data-sources/sources" },
    "data.write_budget": { id: "data-sources.write_budget", unit: "pct", k: PCT, link: "/data-sources/sources" },
    "data.read_budget": { id: "data-sources.read_budget", unit: "pct", k: PCT, link: "/data-sources/sources" },
};

/**
 * The Local runs members (section 9): informational, never judged, so they have no SLA member; their values are
 * read from the local writer's rollups here.
 */
export const LOCAL: Record<string, { measure: Measure; spec: Spec }> = {
    "local-runs.local_vs_ci": {
        measure: { type: "rate", metric: "local.runs" },
        spec: { id: "local-runs.local_vs_ci", unit: "pct", k: PCT, link: "/ci/local-runs" },
    },
    "local-runs.shard_time": {
        measure: { type: "median", metric: "local.shard_time" },
        spec: { id: "local-runs.shard_time", unit: "min", k: toMin, link: "/ci/local-runs" },
    },
    "local-runs.slot_waits": {
        measure: { type: "p90", metric: "local.slot_wait" },
        spec: { id: "local-runs.slot_waits", unit: "min", k: toMin, link: "/ci/local-runs" },
    },
};

/** The engine's category ids, which the config spells with underscores. */
export const CATEGORY: Record<string, CategoryId> = {
    master: "master",
    pull_requests: "pull-requests",
    ci: "ci",
    flaky: "flaky",
    releases: "releases",
    costs: "costs",
    data_sources: "data-sources",
};

const BREACH: Partial<Record<MemberStatus["state"], "warn" | "bad">> = { WARNING: "warn", FAILING: "bad" };

const STATE: Record<MemberStatus["state"], MemberState> = {
    OK: "ok",
    WARNING: "warn",
    FAILING: "bad",
    "NO DATA": "nodata",
    "NOT SET UP": "notsetup",
    "TOO FEW SAMPLES": "few",
    "PARTIAL WINDOW": "partial",
    IDLE: "idle",
};

const round = (x: number): number => (Math.abs(x) >= 100 ? Math.round(x) : Math.round(x * 100) / 100);
export const iso = (ms: number): string => new Date(ms).toISOString();
const RANGE_MS: Record<Range, number> = { "1h": HOUR, "6h": 6 * HOUR, "24h": DAY };

/** Reads shared by every member and section of one build, each store query made once. */
export class Reads {
    readonly store: Store;
    readonly now: number;
    readonly ev: Evaluation;
    readonly cfg: SlaConfig;
    private readonly cache = new Map<string, Promise<unknown>>();

    /**
     * Reads over one store at one moment, for one evaluation.
     * @param store - the table to read
     * @param now - the current time in epoch milliseconds
     * @param ev - this cycle's evaluation
     * @param cfg - the SLA definitions
     */
    constructor(store: Store, now: number, ev: Evaluation, cfg: SlaConfig) {
        this.store = store;
        this.now = now;
        this.ev = ev;
        this.cfg = cfg;
    }

    private once<T>(key: string, load: () => Promise<T>): Promise<T> {
        let p = this.cache.get(key) as Promise<T> | undefined;
        if (!p) {
            p = load();
            this.cache.set(key, p);
        }
        return p;
    }

    /**
     * One metric's rollup over a named window ending now, read once.
     * @param metric - the metric name
     * @param w - the window name
     * @returns the metric's window
     */
    window(metric: string, w: WindowName): Promise<MetricWindow> {
        return this.once(`w:${metric}:${w}`, () => windowValue(this.store, metric, w, this.now));
    }

    /**
     * One metric's buckets at a step over a time span, read once.
     * @param metric - the metric name
     * @param step - the bucket size
     * @param from - the span start in epoch milliseconds
     * @param to - the span end in epoch milliseconds
     * @returns the buckets by start time
     */
    series(metric: string, step: Step, from: number, to: number): Promise<Map<number, Bucket>> {
        return this.once(`s:${metric}:${step}:${from}:${to}`, () =>
            loadSeries(this.store, metric, step, from, to, this.now),
        );
    }

    /**
     * Every live benchmark, read once: the CI page's three ranges share one read of the partition (#6813).
     * @returns the live benchmark items
     */
    benches(): Promise<BenchItem[]> {
        return this.once("benches", () => readBenches(this.store, this.now));
    }

    /**
     * The pull requests behind the PR stocks, as the collector last wrote them.
     * @returns the snapshot, or undefined before the collector wrote one
     */
    prStocks(): Promise<PrStockPrs | undefined> {
        return this.once("snapshot:pr-stocks", () => readSnapshot(this.store, "pr-stocks"));
    }

    /**
     * Every stored issue (the ISSUES partition, about 3,000 items), read once.
     * @returns the issues, in number order
     */
    issues(): Promise<IssueItem[]> {
        return this.once("issues", async () =>
            (await this.store.query(ISSUES_PK, { eventual: true }))
                .filter((i) => isLive(i, this.now))
                .map((i) => i as unknown as IssueItem),
        );
    }

    /**
     * GitHub's count of open issues as the collector last recorded it this hour, or undefined when it has not.
     * @returns the count, or undefined
     */
    async githubOpen(): Promise<number | undefined> {
        return (await this.window("issues.open_github", "1h")).total.last;
    }

    /**
     * One member's SLA configuration; throws when the config has no such member.
     * @param id - the engine member id
     * @returns the member's configuration
     */
    config(id: string): MemberConfig {
        const c = this.cfg.members.find((m) => m.id === id);
        if (!c) {
            throw new Error(`no SLA member ${id}`);
        }
        return c;
    }

    /**
     * When every source of a member has written: before it, a bucket is "no history", not zero.
     * @param c - the member's configuration
     * @returns the time the last of its sources first wrote, or undefined before all have
     */
    historyStart(c: MemberConfig): number | undefined {
        let start = -Infinity;
        for (const id of c.sources) {
            const s = this.ev.sources.find((x) => x.id === id);
            if (s?.firstAt === undefined) {
                return undefined;
            }
            start = Math.max(start, s.firstAt);
        }
        return start;
    }
}

const cmp = ([op, n]: Threshold, spec: Spec): Cmp => ({
    op: op === "=" ? "==" : op,
    n: round(n * (spec.k ?? 1)),
    ...(spec.unit ? { unit: spec.unit } : {}),
});

/**
 * A member's target and red line as catalog facts.
 * @param c - the member's configuration
 * @param spec - how the member is shown
 * @returns the SLA lines, or null when the member has no target
 */
export function slaOf(c: MemberConfig, spec: Spec): Sla | null {
    // A money line red only on real spend: its target is the projection, its red line what is spent (section 7).
    if (c.measure.type === "month" && c.measure.redOnSpent && c.fail) {
        const usd = round(c.fail[1] * (spec.k ?? 1));
        return { target: f("sla.projected_within", { usd }), red: f("sla.spent_over", { usd }) };
    }
    const target = spec.target ?? (c.ok ? cmp(c.ok, spec) : undefined);
    if (!target) {
        return null;
    }
    const red = spec.red ?? (c.fail ? cmp(c.fail, spec) : undefined);
    return { target, ...(red ? { red } : {}), ...(c.window === "1h+6h" ? { needs6h: true } : {}) };
}

/**
 * An engine value as the shown value: scaled, rounded and with its unit, or as a word.
 * @param v - the engine value
 * @param spec - how the member is shown
 * @returns the shown value, or null when there is no finite value
 */
export function valueOf(v: number | undefined, spec: Spec): Value {
    if (v === undefined || !Number.isFinite(v)) {
        return null;
    }
    if (spec.word) {
        return spec.word(v);
    }
    return {
        n: round(v * (spec.k ?? 1)),
        ...(spec.unit ? { unit: spec.unit } : {}),
        ...(spec.ago ? { ago: true } : {}),
        ...(spec.signed ? { signed: true } : {}),
    };
}

/**
 * An engine reason as a catalog fact; undefined where the state chip already says it (few, partial).
 * @param r - the engine's reason, when it gave one
 * @param reads - the store reads shared by this build
 * @returns the reason as a fact, or undefined
 */
export function reasonFact(r: Reason | undefined, reads: Reads): Fact | undefined {
    if (!r) {
        return undefined;
    }
    const source = String(r.params.source ?? "");
    switch (r.code) {
        case "not_set_up": {
            const unblock: Record<string, Fact> = {
                "cloudflare-token": f("unblock.cloudflare_token"),
                "sentry-token": f("unblock.sentry_token"),
                "flaky-feed": f("unblock.flaky_feed"),
            };
            const issue = /#(\d+)/.exec(String(r.params.why ?? ""))?.[1];
            if (source === "channels" && issue) {
                return f("unblock.channels", { issue: Number(issue) });
            }
            return unblock[source] ?? f("reason.not_set_up", { source });
        }
        case "stale": {
            const ok = reads.ev.sources.find((s) => s.id === source)?.lastOkAt;
            return ok === undefined
                ? f("reason.no_write", { source })
                : f("nodata.source_late", { source, h: round((reads.now - ok) / HOUR) });
        }
        case "error":
            return f("nodata.source_error", {
                source,
                error: String(r.params.error ?? ""),
                since: iso(Number(r.params.since)),
            });
        case "idle":
            return f("reason.idle", { source });
        case "thin":
            return f("reason.thin", { source, ratio: round(Number(r.params.ratio)) });
        case "no_value":
            return f("reason.no_value");
        default:
            return undefined;
    }
}

const MEMBER_WINDOW: Record<MemberConfig["window"], MemberWindow> = {
    "1h": "1h",
    "1h+6h": "1h6h",
    now: "now",
    slow: "7d",
    info: "now",
};

/**
 * A member's state as the page draws it; an informational member is info.
 * @param s - the member's status
 * @returns the page state
 */
export function stateOf(s: MemberStatus): MemberState {
    if (s.reason?.code === "informational") {
        return "info";
    }
    return STATE[s.state];
}

const GRAY = new Set<MemberState>(["nodata", "notsetup", "idle", "info"]);
const BUCKETED = new Set(["rate", "median", "p90", "sum", "share", "last"]);
const windowed = (c: MemberConfig): boolean => c.window === "1h" || c.window === "1h+6h";

function covered(start: number | undefined, now: number, spanMs: number): { h: number; of: number } | undefined {
    if (start === undefined || now - start >= spanMs) {
        return undefined;
    }
    return { h: round(Math.max(0, now - start) / HOUR), of: spanMs / HOUR };
}

/**
 * A member's sparkline (section 2.3): 6 h in 15-minute buckets with 18 faint hours before, or 24 hours at 24 h.
 * @param reads - the store reads shared by this build
 * @param c - the member's configuration
 * @param spec - how the member is shown
 * @param range - the page range to build for
 * @returns the sparkline, or undefined when the member has none
 */
async function sparkOf(reads: Reads, c: MemberConfig, spec: Spec, range: Range): Promise<Spark | undefined> {
    const m = c.measure;
    if (!BUCKETED.has(m.type) || !("metric" in m) || spec.word) {
        return undefined;
    }
    const hs = reads.historyStart(c) ?? Infinity;
    const k = spec.k ?? 1;
    const point = (start: number, b: Bucket | undefined, stepMs: number): number | null => {
        if (start + stepMs <= hs) {
            return null;
        }
        const v = measureValue(m, b ?? { n: 0, sum: 0 }, stepMs);
        return v === undefined ? null : round(v * k);
    };
    const judge = (start: number, b: Bucket, stepMs: number): "warn" | "bad" | null => {
        const v = start + stepMs <= hs ? undefined : measureValue(m, b, stepMs);
        if (v === undefined) {
            return null;
        }
        return BREACH[thresholds(c, v, v).state] ?? null;
    };
    const target = c.ok ? round(c.ok[1] * k) : undefined;
    const main = await reads.window(m.metric, range === "24h" ? "24h" : "6h");
    const stepMs = STEP_MS[main.step];
    const trend = main.series.map((s) => point(s.start, s.bucket, stepMs));
    const breach = main.series.map((s) => judge(s.start, s.bucket, stepMs));
    let ctx: (number | null)[] = [];
    if (range !== "24h") {
        const end = floorTo(main.from, "1h");
        const from = end - 18 * HOUR;
        const hours = await reads.series(m.metric, "1h", from, end - HOUR);
        ctx = Array.from({ length: 18 }, (_, i) => point(from + i * HOUR, hours.get(from + i * HOUR), HOUR));
    }
    return {
        step: range === "24h" ? "1h" : "15m",
        ctx,
        trend,
        breach,
        ...(target === undefined ? {} : { target }),
    };
}

/**
 * The tests flaky.no_issue counts, by name (#8795).
 * @param reads - the store reads shared by this build
 * @param s - the member's status
 * @returns the note, or undefined when it counts none
 */
async function untrackedNote(reads: Reads, s: MemberStatus): Promise<Fact | undefined> {
    const tests = s.value ? await readSnapshot(reads.store, "flaky-no-issue") : undefined;
    return tests?.length ? f("note.flaky_no_issue", { tests }) : undefined;
}

/**
 * The pull requests flaky.blocked counts and the flaky tests holding each, as parallel lists, one entry per test.
 * @param reads - the store reads shared by this build
 * @param s - the member's status
 * @returns the note, or undefined when it counts none
 */
async function blockedNote(reads: Reads, s: MemberStatus): Promise<Fact | undefined> {
    const list = s.value ? await readSnapshot(reads.store, "flaky-blocked") : undefined;
    const pairs = (list ?? []).flatMap((b) => b.tests.map((t) => [b.pr, t] as const));
    return pairs.length
        ? f("note.flaky_blocked", { prs: pairs.map(([pr]) => pr), tests: pairs.map(([, t]) => t) })
        : undefined;
}

/**
 * What is known about a member now, under its definition: the pull requests behind a PR count, and how many
 * chronically failing jobs have no open issue (that, not the count, turns the row red).
 * @param reads - the store reads shared by this build
 * @param s - the member's status
 * @returns the note as a fact, or undefined when there is none
 */
async function noteOf(reads: Reads, s: MemberStatus): Promise<Fact | undefined> {
    if (s.id === "ci.chronic_jobs") {
        const n = s.facts?.["ci.chronic_no_issue"];
        return n ? f("note.chronic_no_issue", { n }) : undefined;
    }
    if (s.id === "pr.groups_combinable") {
        return combinableNote(reads);
    }
    if (s.id === "flaky.no_issue") {
        return untrackedNote(reads, s);
    }
    if (s.id === "flaky.blocked") {
        return blockedNote(reads, s);
    }
    if (s.id === "flaky.net_new") {
        const added = s.facts?.["flaky.net_added"];
        const resolved = s.facts?.["flaky.net_resolved"];
        return added === undefined || resolved === undefined ? undefined : f("flaky.net_new.note", { added, resolved });
    }
    if (!s.value || !["pr.oldest_open", "pr.automerge_green_stuck", "pr.automerge_armed_long"].includes(s.id)) {
        return undefined;
    }
    const prs = await reads.prStocks();
    if (s.id === "pr.oldest_open") {
        return prs?.oldest === undefined
            ? undefined
            : f("note.oldest_pr", { pr: prs.oldest, h: round(s.value / HOUR) });
    }
    const list = (s.id === "pr.automerge_green_stuck" ? prs?.greenStuck : prs?.armedLong) ?? [];
    return list.length ? f("note.prs", { prs: list }) : undefined;
}

/**
 * The branches the combinable families hold, from the ledger's newest daily reading in 7 days.
 * @param reads - the store reads shared by this build
 * @returns the note, or undefined when no reading carries the count
 */
async function combinableNote(reads: Reads): Promise<Fact | undefined> {
    const today = floorTo(reads.now, "1d");
    const days = await reads.series("issues.groups_combinable_branches", "1d", today - 6 * DAY, today);
    const newest = [...days.values()]
        .filter((b) => b.lastAt !== undefined)
        .sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0))[0];
    return newest?.last === undefined ? undefined : f("note.combinable_branches", { n: newest.last });
}

/**
 * Why a red or yellow member is so when an `also` metric set it (lanes red at 0 while the candidate is held, #5125).
 * @param c the member's configuration
 * @param spec how it is shown
 * @param s its status
 * @returns `{ note }`, or nothing when its own value set the state
 */
function alsoNote(c: MemberConfig, spec: Spec, s: MemberStatus): { note?: Fact } {
    if (!spec.also || (s.state !== "FAILING" && s.state !== "WARNING")) {
        return {};
    }
    for (const a of c.also ?? []) {
        const v = s.facts?.[a.metric];
        const note = spec.also[a.metric];
        if (note && v !== undefined && a.fail && hit(v, a.fail)) {
            return { note: note(v, s.facts ?? {}) };
        }
    }
    return {};
}

/** What building one member's row reads: the store, its status, configuration and spec, the range, and history start. */
interface RowContext {
    reads: Reads;
    s: MemberStatus;
    c: MemberConfig;
    spec: Spec;
    range: Range;
    hs: ReturnType<Reads["historyStart"]>;
}

/**
 * A windowed member's value, n and coverage over the picked 6 h or 24 h range, read from its buckets.
 * @param ctx - the row being built
 * @param m - the member's bucketed measure
 * @returns the row's value fields
 */
async function rangeValues(ctx: RowContext, m: MemberConfig["measure"] & { metric: string }): Promise<Partial<Member>> {
    const { reads, spec, range } = ctx;
    const w = await reads.window(m.metric, range);
    const out: Partial<Member> = {
        value: valueOf(measureValue(m, w.total, reads.now - w.from), spec),
        n: w.total.n,
    };
    const cov = covered(ctx.hs, reads.now, RANGE_MS[range]);
    if (cov) {
        out.covered = cov;
    }
    return out;
}

/**
 * A member's value, n and coverage as the engine judged them.
 * @param ctx - the row being built
 * @param state - the member's page state
 * @returns the row's value fields
 */
function engineValues(ctx: RowContext, state: MemberState): Partial<Member> {
    const { s, c, spec } = ctx;
    const out: Partial<Member> = { value: state === "few" ? null : valueOf(s.value, spec) };
    if (s.n !== undefined && (s.minN !== undefined || windowed(c))) {
        out.n = s.n;
    }
    if (state === "partial" && s.reason) {
        out.covered = { h: Number(s.reason.params.hours), of: Number(s.reason.params.of) };
    }
    if (s.reason?.code === "partial" && s.reason.params.days !== undefined) {
        out.coveredDays = { d: Number(s.reason.params.days), of: Number(s.reason.params.of) };
    }
    return out;
}

/**
 * A windowed member's 6 h value and coverage, read from its buckets when the engine has none.
 * @param ctx - the row being built
 * @returns the row's 6 h fields
 */
async function sixHourValues(ctx: RowContext): Promise<Partial<Member>> {
    const { reads, s, c, spec } = ctx;
    const m = c.measure;
    let v6 = s.value6h;
    if (v6 === undefined && BUCKETED.has(m.type) && "metric" in m) {
        const w6 = await reads.window(m.metric, "6h");
        v6 = measureValue(m, w6.total, reads.now - w6.from);
    }
    const out: Partial<Member> = {};
    const value6h = valueOf(v6, spec);
    if (value6h) {
        out.value6h = value6h;
    }
    const cov6 = covered(ctx.hs, reads.now, 6 * HOUR);
    if (cov6) {
        out.covered6h = cov6;
    }
    return out;
}

/**
 * One engine member as the page's row at a range: the state is the engine's; at 6 h and 24 h a windowed member's
 * value, n and coverage cover the range (section 8), and the 1 h value stays the judged one.
 * @param reads - the store reads shared by this build
 * @param s - the member's status
 * @param range - the page range to build for
 * @param id - the contract id to show it under, when not its own
 * @returns the member's row
 */
export async function memberAt(reads: Reads, s: MemberStatus, range: Range, id?: MemberId): Promise<Member> {
    const c = reads.config(s.id);
    const spec = SPEC[s.id];
    const state = stateOf(s);
    const m = c.measure;
    const reason = reasonFact(s.reason, reads);
    const slowWindow = spec.now ? "now" : (c.slowWindow ?? "7d");
    const out: Member = {
        id: id ?? spec.id,
        window: c.window === "slow" ? slowWindow : MEMBER_WINDOW[c.window],
        state,
        value: null,
        sla: slaOf(c, spec),
        link: spec.link,
        ...(s.minN === undefined ? {} : { minN: s.minN }),
        ...(reason ? { reason } : {}),
        ...(s.clearedAt === undefined ? {} : { cleared: iso(s.clearedAt) }),
        ...alsoNote(c, spec, s),
    };
    if (GRAY.has(state) && state !== "info") {
        return out;
    }
    const note = await noteOf(reads, s);
    if (note) {
        out.note = note;
    }
    const ctx: RowContext = { reads, s, c, spec, range, hs: reads.historyStart(c) };
    if (windowed(c) && BUCKETED.has(m.type) && "metric" in m && range !== "1h") {
        Object.assign(out, await rangeValues(ctx, m));
    } else {
        Object.assign(out, engineValues(ctx, state));
    }
    if (windowed(c)) {
        Object.assign(out, await sixHourValues(ctx));
    }
    const spark = await sparkOf(reads, c, spec, range);
    if (spark) {
        out.spark = spark;
    }
    return out;
}

/**
 * One Local runs member at a range: its value, n and sparkline from the local writer's rollups, in the given state.
 * @param reads - the store reads shared by this build
 * @param id - a key of LOCAL
 * @param range - the page range to build for
 * @param state - the local source's state as a member state; a value is read only when it is "info"
 * @param reason - why the local source is not OK, as a fact, when it is not
 * @returns the member's row
 */
export async function localMember(
    reads: Reads,
    id: string,
    range: Range,
    state: MemberState,
    reason?: Fact,
): Promise<Member> {
    const { measure, spec } = LOCAL[id];
    const out: Member = {
        id: spec.id,
        window: "1h",
        state,
        value: null,
        sla: null,
        link: spec.link,
        ...(reason ? { reason } : {}),
    };
    if (state !== "info" || !("metric" in measure)) {
        return out;
    }
    const w = await reads.window(measure.metric, range);
    out.value = valueOf(measureValue(measure, w.total, reads.now - w.from), spec);
    out.n = w.total.n;
    const c: MemberConfig = { id, category: "local", label: id, window: "1h", measure, sources: ["local"] };
    const spark = await sparkOf(reads, c, spec, range);
    if (spark) {
        out.spark = spark;
    }
    return out;
}

/**
 * A source's state as the page draws it: stale is yellow, red past twice its age limit (section 9).
 * @param s - the source's status
 * @returns the page state of the source
 */
export function sourceState(s: SourceStatus): SourceAge["state"] {
    switch (s.state) {
        case "ok":
            return "ok";
        case "not set up":
            return "notsetup";
        case "idle":
            return "idle";
        case "thin":
            return "warn";
        case "error":
            return "bad";
        case "stale":
            if (s.lastOkAt === undefined) {
                return "nodata";
            }
            return (s.ageRatio ?? 0) > 2 ? "bad" : "warn";
        default:
            throw new Error(`unknown source state ${JSON.stringify(s.state satisfies never)}`);
    }
}
