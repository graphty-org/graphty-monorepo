// The SLA engine (design/ci/health-dashboard.md, sections 3.1, 4 and 9): every member's state now, each category
// as the worst of its judged members, and the episodes of the last 24 hours, read from the rollups.
//
// Every member is judged on 5-minute buckets: 1 h is the newest twelve, 6 h the newest seventy-two (the same span
// windowValue() reads as twenty-four 15-minute buckets for the page), so the state now and the state at each
// 5-minute step of the last 24 h come from one path. Slow members and costs read daily buckets.

import { groupTimes } from "../model/groups.js";
import { type Agg, type Bucket, DAY, floorTo, HOUR, type SourceItem, sourceKey, STEP_MS } from "../model/items.js";
import { quotaUsed } from "../model/raw.js";
import { aggQuantile, emptyAgg, loadSeries, mergeAgg, mergeBucket } from "../model/rollup.js";
import type { Store } from "../model/store.js";
import { type Measure, type MemberConfig, type SlaConfig, SLAS, type SourceConfig, type Threshold } from "./config.js";

export type MemberState =
    "OK" | "WARNING" | "FAILING" | "NO DATA" | "NOT SET UP" | "TOO FEW SAMPLES" | "PARTIAL WINDOW" | "IDLE";
export type CategoryState = "OK" | "WARNING" | "FAILING" | "NO DATA" | "IDLE";

/** Why a member or source is not simply judged; the page writes the words. */
export interface Reason {
    code: "not_set_up" | "idle" | "stale" | "error" | "thin" | "too_few" | "partial" | "no_value" | "informational";
    params: Record<string, string | number>;
}

export interface MemberStatus {
    id: string;
    category: string;
    label: string;
    window: MemberConfig["window"];
    state: MemberState;
    /** In its category's rollup: OK, WARNING, FAILING or NO DATA (a 7- or 28-day member too). */
    judged: boolean;
    value?: number;
    value6h?: number;
    n?: number;
    n6h?: number;
    minN?: number;
    ok?: Threshold;
    fail?: Threshold;
    reason?: Reason;
    sources: string[];
    headline: boolean;
    /** How far past the threshold that set the state, relative to it: breaks ties between members. */
    excess?: number;
    /** Still past its threshold over the hour, but the newest 5-minute bucket recovered at this time. */
    clearedAt?: number;
    /** When the current bad state began, where the engine can tell without history (sources, collector). */
    since?: number;
    /** Numbers the alerts read: each `also` metric's newest value, month_to_date, credential_error_ms. */
    facts?: Record<string, number>;
    /** What a source member's state comes from: the erroring source and its error. */
    cause?: Reason;
}

export interface CategoryStatus {
    id: string;
    label: string;
    state: CategoryState;
    /** The member that set the state; of two at the same state, the one furthest past its threshold. */
    setBy?: string;
    /** The other judged members not OK. */
    others: string[];
    headline?: string;
}

export interface Episode {
    member: string;
    category: string;
    worst: "WARNING" | "FAILING";
    start: number;
    /** The newest 5-minute bucket recovered (a 1 h member stays past its threshold until its events leave the hour). */
    clearedAt?: number;
    /** The state left WARNING and FAILING; absent while ongoing. */
    endedAt?: number;
    peak?: number;
    /** The start is a bound, not a time: the episode began before the history kept, or when the engine cannot tell. */
    startUnknown?: boolean;
}

export interface SourceStatus {
    id: string;
    label: string;
    state: "ok" | "stale" | "error" | "thin" | "not set up" | "idle";
    firstAt?: number;
    lastOkAt?: number;
    since?: number;
    ageRatio?: number;
    thinRatio?: number;
    reason?: Reason;
    /**
     * Failing, but its last OK write is within its age limit: its members keep the values it wrote, marked stale,
     * and are not grayed until the limit passes.
     */
    holding?: boolean;
}

export interface Evaluation {
    at: number;
    categories: CategoryStatus[];
    members: MemberStatus[];
    episodes: Episode[];
    sources: SourceStatus[];
}

export type { MetricWindow } from "../model/rollup.js";

const STEP = STEP_MS["5m"];
const HOUR_SPAN = 12 * STEP;
const SIX_SPAN = 72 * STEP;
const HISTORY_STEPS = 288;

type Series = Map<number, Bucket>;

interface Ctx {
    now: number;
    cfg: SlaConfig;
    five: Map<string, Series>;
    daily: Map<string, Series>;
    metas: Map<string, SourceItem>;
    quota: number;
    reads: number;
    sources: Map<string, SourceStatus>;
}

/** A point in time: `t` the start of the newest 5-minute bucket, `end` the window's end (now, or t + 5 min). */
interface Point {
    t: number;
    end: number;
}

/**
 * Whether a value meets a threshold.
 * @param v - the value
 * @param root0 - the threshold, an operator and the number it compares with
 * @param root0."0" - the operator; anything other than <, <=, > or >= means equal
 * @param root0."1" - the number compared with
 * @returns true when `v op x` holds
 */
export function hit(v: number, [op, x]: Threshold): boolean {
    switch (op) {
        case "<":
            return v < x;
        case "<=":
            return v <= x;
        case ">":
            return v > x;
        case ">=":
            return v >= x;
        default:
            return v === x;
    }
}

function merged(series: Series | undefined, from: number, to: number): Bucket {
    const out: Bucket = emptyAgg();
    if (series) {
        for (const [s, b] of series) {
            if (s >= from && s <= to) {
                mergeBucket(out, b);
            }
        }
    }
    return out;
}

const metricsOf = (m: Measure): string[] => {
    if (m.type === "rate_per_last") {
        return [m.metric, m.per];
    }
    if (m.type === "last" && m.count !== undefined) {
        return [m.metric, m.count];
    }
    return "metric" in m ? [m.metric] : [];
};

/** Days of spend a month-end projection takes its daily rate from. */
export const PROJECTION_DAYS = 7;

/**
 * A line's month-end projection: what it cost through yesterday plus, for each day left, its average day over the
 * trailing PROJECTION_DAYS whole days (today at least what it has cost so far). The month-to-date average would
 * carry a month's early spend to its end (October's T4 lane ran on triggers removed by its second week).
 * @param daySum one day's cost, by the day's start
 * @param end now
 * @returns the projected month-end total
 */
export function projectMonth(daySum: (day: number) => number, end: number): number {
    const d = new Date(end);
    const monthStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    const monthDays = (Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - monthStart) / DAY;
    const today = floorTo(end, "1d");
    let done = 0;
    for (let t = monthStart; t < today; t += DAY) {
        done += daySum(t);
    }
    let recent = 0;
    for (let i = 1; i <= PROJECTION_DAYS; i++) {
        recent += daySum(today - i * DAY);
    }
    const rate = recent / PROJECTION_DAYS;
    const after = monthDays - (today - monthStart) / DAY - 1;
    return done + Math.max(rate, daySum(today)) + rate * after;
}

function monthValue(ctx: Ctx, m: Extract<Measure, { type: "month" }>, end: number): number | undefined {
    const d = new Date(end);
    const monthStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    const today = floorTo(end, "1d");
    const series = ctx.daily.get(m.metric);
    const sumOf = (b: Bucket | undefined): number => {
        if (b === undefined) {
            return 0;
        }
        return m.dim === undefined ? b.sum : (b.dims?.[m.dim]?.sum ?? 0);
    };
    if (!m.projected) {
        return sumOf(merged(series, monthStart, today));
    }
    return projectMonth((t) => sumOf(series?.get(t)), end);
}

/**
 * A measure's value over one bucket.
 * @param m - the measure
 * @param b - the bucket
 * @param spanMs - the time the bucket covers, for a share of time
 * @returns the value, or undefined when the bucket has nothing to judge
 */
export function measureValue(m: Measure, b: Bucket, spanMs: number): number | undefined {
    const scale = "scale" in m && m.scale !== undefined ? m.scale : 1;
    switch (m.type) {
        case "rate":
            return b.n > 0 ? (b.sum / b.n) * scale : undefined;
        case "median":
        case "p90": {
            const q = aggQuantile(b, m.type === "median" ? 0.5 : 0.9);
            return q === undefined ? undefined : q * scale;
        }
        case "sum":
            return b.sum * scale;
        case "share": {
            const share = b.sum / spanMs;
            return m.complement ? 1 - share : share;
        }
        case "last":
            return b.lastAt === undefined ? undefined : (b.last ?? 0) * scale;
        default:
            return undefined;
    }
}

interface Computed {
    value?: number;
    value6h?: number;
    n?: number;
    n6h?: number;
    failExtra?: boolean;
    /** A `redOnSpent` month member's spend so far: red is judged on it, not on the projection. */
    spent?: number;
    since?: number;
    facts?: Record<string, number>;
    cause?: Reason;
    /** Whole days of a slow window the store holds history for. */
    covered?: number;
}

const slowDays = (c: MemberConfig): number => (c.slowWindow === "28d" ? 28 : 7);

/**
 * Whole days of a slow window with history: from the earliest daily bucket of the member's metrics or the first
 * write of its sources, whichever is older, so a backfill still running shows how far back it has reached.
 * @param ctx - what evaluate loaded
 * @param c - the member
 * @param today - start of today, epoch ms
 * @returns days covered, 0 to the window's length
 */
function coveredDays(ctx: Ctx, c: MemberConfig, today: number): number {
    const days = slowDays(c);
    const starts = [
        ...metricsOf(c.measure).flatMap((m) => [...(ctx.daily.get(m)?.keys() ?? [])]),
        ...c.sources.map((s) => ctx.metas.get(s)?.firstAt ?? Infinity),
    ];
    const first = Math.min(...starts);
    return Number.isFinite(first) ? Math.max(0, Math.min(days, (today - floorTo(first, "1d")) / DAY + 1)) : 0;
}

/**
 * A metric's dimensions merged over the daily buckets from `from` to `today`.
 * @param ctx - what evaluate loaded
 * @param metric - the metric
 * @param from - the first day's start
 * @param today - the last day's start
 * @returns each dimension's merged aggregate
 */
function dimsBetween(ctx: Ctx, metric: string, from: number, today: number): Map<string, Agg> {
    const dims = new Map<string, Agg>();
    for (const [s, b] of ctx.daily.get(metric) ?? new Map<number, Bucket>()) {
        if (s >= from && s <= today) {
            for (const [d, a] of Object.entries(b.dims ?? {})) {
                const into = dims.get(d) ?? emptyAgg();
                dims.set(d, into);
                mergeAgg(into, a);
            }
        }
    }
    return dims;
}

/**
 * The slowest group's newest full run against its test step's deadline: the share as the value, with its total,
 * the deadline and how many members ran slower than their GROUP_MEMBER_SECONDS entry as facts.
 * @param dims - ci.full_group_member_time's dimensions over the window
 * @returns the computed value, n = the groups with a run
 */
function groupDeadline(dims: Map<string, Agg>): Computed {
    const groups = groupTimes(dims);
    const worst = groups[0];
    if (!worst) {
        return { n: 0 };
    }
    return {
        value: worst.newest.share,
        n: groups.length,
        facts: {
            group_total_ms: worst.newest.totalMs,
            limit_ms: worst.limitMs,
            stale_members: groups.reduce((k, g) => k + g.members.filter((x) => x.stale).length, 0),
        },
    };
}

function slowValue(ctx: Ctx, c: MemberConfig, end: number): Computed {
    const days = slowDays(c);
    const today = floorTo(end, "1d");
    const from = today - (days - 1) * DAY;
    const covered = coveredDays(ctx, c, today);
    const m = c.measure;
    if (m.type === "group_deadline") {
        return { ...groupDeadline(dimsBetween(ctx, m.metric, from, today)), covered };
    }
    if (m.type === "dims_median_over") {
        const dims = dimsBetween(ctx, m.metric, from, today);
        const judged = [...dims.values()].filter((a) => a.n >= m.minPerDim);
        return {
            value: judged.filter((a) => (aggQuantile(a, 0.5) ?? 0) > (m.over ?? a.sum / a.n)).length,
            n: judged.length,
            covered,
        };
    }
    const b = merged(ctx.daily.get(metricsOf(m)[0]), from, today);
    if (m.type === "rate_per_last") {
        // Runner-minutes per issue: the 7-day rate per merge over another source's newest per-merge reading.
        const per = merged(ctx.daily.get(m.per), from, today);
        const div = per.lastAt === undefined ? undefined : per.last;
        return { ...(b.n > 0 && div ? { value: b.sum / b.n / div } : {}), n: b.n, covered };
    }
    if (m.type === "last" && m.count !== undefined) {
        // A ratio read elsewhere over its own window (#12049): n is the events the newest reading covers, and none
        // reading at all is none, so an emptied window is too few to judge, never the last reading that had a value.
        const count = merged(ctx.daily.get(m.count), from, today);
        return { value: measureValue(m, b, 0), n: count.lastAt === undefined ? 0 : (count.last ?? 0), covered };
    }
    return { value: measureValue(m, b, (covered || days) * DAY), n: b.n, covered };
}

/** An error only the owner can fix: an expired, rejected or missing credential. */
const CREDENTIAL =
    /\b40[13]\b|AccessDenied|ExpiredToken|Unauthorized|bad credentials|ParameterNotFound|InvalidClientTokenId|UnrecognizedClient|security token/i;
/**
 * Sources that page no credential error of their own: those the collector reads through its GitHub App
 * (data.collector reports that credential), and Coveralls, which is public (a 401 or 403 there is not a key to renew).
 */
const COLLECTOR_WRITES = new Set([
    "collector",
    "collector-parts",
    "release",
    "npm",
    "stress",
    "hosts",
    "deploy",
    "coverage",
]);
/**
 * The sources whose credential only the owner can make (alerts/index.ts CREDENTIALS): one of these erroring is the
 * cause, ahead of an older error on a credential agents can fix, so the owner's page is never masked.
 */
const OWNER_CREDENTIALS = new Set(["cloudflare-token", "sentry-token"]);
/** A credential error this old turns data.sources_age red, even while the source's last good values hold. */
const CREDENTIAL_RED_MS = HOUR;

/**
 * Sources past their age limit or failing, and whether one is past twice it or has had a credential error for an
 * hour (an erroring source has no age ratio, so an expired token would otherwise stay yellow for good).
 * @param ctx - what evaluate loaded
 * @returns how many sources are not OK, with the credential error that is the cause, if any
 */
function sourcesNotOk(ctx: Ctx): Computed {
    const all = [...ctx.sources.values()];
    const bad = all.filter((s) => (s.state === "stale" || s.state === "error") && !s.holding);
    const cred = all
        .filter((s) => s.state === "error" && !COLLECTOR_WRITES.has(s.id))
        .filter((s) => CREDENTIAL.test(String(s.reason?.params.error ?? "")))
        .sort(
            (a, b) =>
                Number(OWNER_CREDENTIALS.has(b.id)) - Number(OWNER_CREDENTIALS.has(a.id)) ||
                (a.since ?? ctx.now) - (b.since ?? ctx.now),
        )[0];
    const credMs = cred ? ctx.now - (cred.since ?? ctx.now) : undefined;
    const credential: Computed =
        cred && credMs !== undefined
            ? {
                  facts: { credential_error_ms: credMs },
                  cause: {
                      code: "error",
                      params: { source: cred.id, label: cred.label, error: String(cred.reason?.params.error) },
                  },
              }
            : { facts: { credential_error_ms: 0 } }; // no credential error: ends its alert (an absent fact is a gap)
    if (!bad.length && !cred) {
        return { value: 0, ...credential };
    }
    return {
        // A holding source with a credential error counts too, so a red member never reads "0 sources".
        value: bad.length + (cred && !bad.includes(cred) ? 1 : 0),
        failExtra: bad.some((s) => (s.ageRatio ?? 0) > 2) || (credMs ?? 0) >= CREDENTIAL_RED_MS,
        since: Math.min(...[...bad, ...(cred ? [cred] : [])].map((s) => s.since ?? ctx.now)),
        ...credential,
    };
}

/**
 * The thinnest source with enough activity in the hour; too few when none has.
 * @param ctx - what evaluate loaded
 * @returns the thinnest source's ratio and activity
 */
function sourcesThin(ctx: Ctx): Computed {
    let best: Computed = { n: 0 };
    for (const s of Object.values(ctx.cfg.sources)) {
        if (!s.thin) {
            continue;
        }
        const r = thinRatios(ctx, s.thin.metric, { t: floorTo(ctx.now, "5m"), end: ctx.now });
        const enough = r.n1 >= s.thin.minActivity;
        if (!enough) {
            best.n = Math.max(best.n ?? 0, r.n1);
        } else if (r.r1 !== undefined && (best.value === undefined || r.r1 < best.value)) {
            best = { value: r.r1, n: r.n1, n6h: r.n6, ...(r.r6 === undefined ? {} : { value6h: r.r6 }) };
        }
    }
    return best;
}

function engineValue(ctx: Ctx, name: Extract<Measure, { type: "engine" }>["name"]): Computed {
    switch (name) {
        case "sources_not_ok":
            return sourcesNotOk(ctx);
        case "sources_thin":
            return sourcesThin(ctx);
        case "collector_age": {
            // A cycle counts once its pages are written too: one that reads GitHub and then fails to write them
            // leaves the dashboard frozen while this age stays fresh.
            const meta = ctx.metas.get("collector");
            const views = ctx.metas.get("views");
            const ok =
                views === undefined || meta?.lastOkAt === undefined || views.lastOkAt === undefined
                    ? meta?.lastOkAt
                    : Math.min(meta.lastOkAt, views.lastOkAt);
            const [source, error] = meta?.error ? ["collector", meta.error] : ["views", views?.error];
            const cause: Computed = error ? { cause: { code: "error", params: { source, error } } } : {};
            return ok === undefined ? cause : { value: ctx.now - ok, since: ok, ...cause };
        }
        case "write_budget":
            return { value: ctx.quota / ctx.cfg.dailyRowLimit };
        case "read_budget":
            return { value: ctx.reads / ctx.cfg.dailyReadLimit };
        default:
            return {};
    }
}

/**
 * Rows per unit of activity in the last 1 h and 6 h, against the last 7 d (section 9).
 * @param ctx - what evaluate loaded
 * @param metric - the source's row metric
 * @param p - the point judged
 * @returns the 1 h and 6 h ratios and their activity counts
 */
function thinRatios(
    ctx: Ctx,
    metric: string,
    p: Point,
): { r1: number | undefined; r6: number | undefined; n1: number; n6: number } {
    const base = merged(ctx.daily.get(metric), floorTo(p.end, "1d") - 6 * DAY, floorTo(p.end, "1d"));
    const perRun = (b: Bucket): number | undefined => (b.n > 0 ? b.sum / b.n : undefined);
    const b1 = merged(ctx.five.get(metric), p.t - HOUR_SPAN + STEP, p.t);
    const b6 = merged(ctx.five.get(metric), p.t - SIX_SPAN + STEP, p.t);
    const baseRate = perRun(base);
    const ratio = (b: Bucket): number | undefined => {
        const r = perRun(b);
        return r === undefined || !baseRate ? undefined : r / baseRate;
    };
    return { r1: ratio(b1), r6: ratio(b6), n1: b1.n, n6: b6.n };
}

/**
 * A month member's value. A projection also gives what is spent so far (the alerts page early in a month only on
 * real spend), and spend so far its projection (the AWS page's forecast is the one the Costs page shows).
 * @param ctx - what evaluate loaded
 * @param m - the month measure
 * @param p - the point judged
 * @returns the value, spend so far and the other figure as a fact
 */
function monthComputed(ctx: Ctx, m: Extract<Measure, { type: "month" }>, p: Point): Computed {
    const value = monthValue(ctx, m, p.end);
    const spent = m.redOnSpent ? monthValue(ctx, { ...m, projected: false }, p.end) : undefined;
    const other = p.end === ctx.now ? monthValue(ctx, { ...m, projected: !m.projected }, p.end) : undefined;
    const fact = m.projected ? "month_to_date" : "projected";
    return {
        value,
        ...(spent === undefined ? {} : { spent }),
        ...(other === undefined ? {} : { facts: { [fact]: other } }),
    };
}

/**
 * The member's values at a point: 1 h and 6 h for windowed members, the newest value for states.
 * @param ctx - what evaluate loaded
 * @param c - the member
 * @param p - the point judged
 * @returns the computed values, or null when they cannot be told at a past point
 */
function compute(ctx: Ctx, c: MemberConfig, p: Point): Computed | null {
    const m = c.measure;
    if (c.window === "slow") {
        return withAlso(ctx, c, p, slowValue(ctx, c, p.end));
    }
    if (m.type === "engine") {
        return p.end === ctx.now ? engineValue(ctx, m.name) : null;
    }
    if (m.type === "month") {
        return monthComputed(ctx, m, p);
    }
    if (m.type === "dims_median_over" || m.type === "group_deadline") {
        return null;
    }
    const series = ctx.five.get(m.metric);
    const b1 = merged(series, p.t - HOUR_SPAN + STEP, p.t);
    const span1 = p.end - (p.t - HOUR_SPAN + STEP);
    const out: Computed = { value: measureValue(m, b1, span1), n: b1.n };
    if (c.window === "1h+6h") {
        const b6 = merged(series, p.t - SIX_SPAN + STEP, p.t);
        out.value6h = measureValue(m, b6, p.end - (p.t - SIX_SPAN + STEP));
        out.n6h = b6.n;
    }
    return withAlso(ctx, c, p, out);
}

/**
 * Adds a member's `also` metrics, read over the last hour: each as a fact at the newest point, and failExtra when one
 * is past its own fail threshold.
 * @param ctx - what evaluate loaded
 * @param c - the member
 * @param p - the point judged
 * @param out - the member's computed values
 * @returns `out`, with the facts and failExtra added
 */
function withAlso(ctx: Ctx, c: MemberConfig, p: Point, out: Computed): Computed {
    for (const a of c.also ?? []) {
        const v = measureValue(
            { type: "last", metric: a.metric },
            merged(ctx.five.get(a.metric), p.t - HOUR_SPAN + STEP, p.t),
            0,
        );
        if (v !== undefined && p.end === ctx.now) {
            out.facts = { ...out.facts, [a.metric]: v };
        }
        if (v !== undefined && a.fail && hit(v, a.fail)) {
            out.failExtra = true;
        }
    }
    return out;
}

/**
 * The thresholds' verdict on computed values, or a gray reason.
 * @param c - the member
 * @param v - its computed values
 * @returns the state, how far past its threshold, and why when gray
 */
function verdict(c: MemberConfig, v: Computed): { state: MemberState; excess?: number; reason?: Reason } {
    if (c.minN !== undefined && (v.n ?? 0) < c.minN) {
        return { state: "TOO FEW SAMPLES", reason: { code: "too_few", params: { n: v.n ?? 0, min: c.minN } } };
    }
    if (v.value === undefined) {
        return { state: v.failExtra ? "FAILING" : "NO DATA", reason: { code: "no_value", params: {} } };
    }
    if (c.measure.type === "month" && c.measure.redOnSpent) {
        return spentVerdict(c, v.value, v.spent ?? 0);
    }
    const out = thresholds(c, v.value, v.value6h);
    return v.failExtra && out.state !== "FAILING" ? { state: "FAILING", excess: out.excess ?? 0 } : out;
}

/**
 * A spending limit: red once what is spent so far passes it, yellow while only the projection does.
 * @param c - the member
 * @param projected - projected month-end spend
 * @param spent - spend so far
 * @returns the state and how far past its threshold
 */
function spentVerdict(c: MemberConfig, projected: number, spent: number): { state: MemberState; excess?: number } {
    const ex = (v: number, thr: Threshold): number => Math.abs(v - thr[1]) / (Math.abs(thr[1]) || 1);
    if (c.fail && hit(spent, c.fail)) {
        return { state: "FAILING", excess: ex(spent, c.fail) };
    }
    const over = c.fail ?? c.ok;
    if (over && (c.fail ? hit(projected, c.fail) : !hit(projected, over))) {
        return { state: "WARNING", excess: ex(projected, over) };
    }
    return thresholds({ ...c, fail: undefined }, projected, undefined);
}

/**
 * Green at or better than the target, red past the red threshold, yellow between.
 * @param c - the member
 * @param value - its 1 h (or only) value
 * @param value6h - its 6 h value, for a 1h+6h member
 * @returns the state and how far past its threshold
 */
export function thresholds(
    c: MemberConfig,
    value: number,
    value6h: number | undefined,
): { state: MemberState; excess?: number } {
    const ex = (thr: Threshold): number => Math.abs(value - thr[1]) / (Math.abs(thr[1]) || 1);
    if (c.fail && hit(value, c.fail)) {
        // A noisy rate turns red only when its 6 h value is past red too (section 4, "1 h, 6 h agrees").
        const agrees = c.window !== "1h+6h" || (value6h !== undefined && hit(value6h, c.fail));
        return { state: agrees ? "FAILING" : "WARNING", excess: ex(c.fail) };
    }
    if (c.ok && !hit(value, c.ok)) {
        return { state: "WARNING", excess: ex(c.ok) };
    }
    return { state: "OK" };
}

function sourceStatus(ctx: Ctx, id: string): SourceStatus {
    const cfg = ctx.cfg.sources[id];
    const meta = ctx.metas.get(id);
    const base: SourceStatus = {
        id,
        label: cfg?.label ?? id,
        state: "ok",
        ...(meta ? { firstAt: meta.firstAt } : {}),
        ...(meta?.lastOkAt === undefined ? {} : { lastOkAt: meta.lastOkAt }),
    };
    if (!cfg || !meta || (cfg.idle && ctx.now - meta.lastAt > (cfg.yellowAfterMs ?? HOUR_SPAN))) {
        return absentSource(id, cfg, base);
    }
    if (meta.error) {
        const since = meta.errorSince ?? meta.lastAt;
        const limit = cfg.yellowAfterMs;
        const holding = limit !== undefined && meta.lastOkAt !== undefined && ctx.now - meta.lastOkAt <= limit;
        return {
            ...base,
            state: "error",
            since,
            reason: { code: "error", params: { source: id, error: meta.error, since } },
            ...(holding ? { holding } : {}),
        };
    }
    return freshness(ctx, id, cfg, meta, base);
}

/**
 * A source with no config, no write yet, or idle by design.
 * @param id - source id
 * @param cfg - its config, if any
 * @param base - the status fields already known
 * @returns the idle, not set up or stale status
 */
function absentSource(id: string, cfg: SourceConfig | undefined, base: SourceStatus): SourceStatus {
    // An idle source is judged again once it writes within its age limit (an hour when it has none).
    if (cfg?.idle) {
        return { ...base, state: "idle", reason: { code: "idle", params: { source: id, why: cfg.idle } } };
    }
    if (cfg?.notSetUp) {
        return {
            ...base,
            state: "not set up",
            reason: { code: "not_set_up", params: { source: id, why: cfg.notSetUp } },
        };
    }
    return { ...base, state: "stale", reason: { code: "stale", params: { source: id } } };
}

/**
 * Past its age limit while it had activity, or thin for its activity (section 9).
 * @param ctx - what evaluate loaded
 * @param id - source id
 * @param cfg - its config
 * @param meta - its stored health record
 * @param base - the status fields already known
 * @returns the stale, thin or ok status
 */
function freshness(ctx: Ctx, id: string, cfg: SourceConfig, meta: SourceItem, base: SourceStatus): SourceStatus {
    const limit = cfg.yellowAfterMs;
    const age = ctx.now - (meta.lastOkAt ?? meta.firstAt);
    if (limit !== undefined && age > limit) {
        const quiet =
            cfg.activity !== undefined && merged(ctx.five.get(cfg.activity), ctx.now - limit, ctx.now).n === 0;
        if (!quiet) {
            const since = (meta.lastOkAt ?? meta.firstAt) + limit;
            return {
                ...base,
                state: "stale",
                since,
                ageRatio: age / limit,
                reason: { code: "stale", params: { source: id, since } },
            };
        }
    }
    if (cfg.thin) {
        const r = thinRatios(ctx, cfg.thin.metric, { t: floorTo(ctx.now, "5m"), end: ctx.now });
        if (r.n1 >= cfg.thin.minActivity && r.r1 !== undefined && r.r1 < 0.5) {
            return {
                ...base,
                state: "thin",
                thinRatio: r.r1,
                reason: { code: "thin", params: { source: id, ratio: r.r1 } },
            };
        }
    }
    return base;
}

/**
 * The gray state a member's sources impose, in order: not set up, informational, idle, NO DATA.
 * @param c - the member
 * @param srcs - the statuses of its sources
 * @returns the gray state and reason, or undefined when the sources allow judging
 */
function sourceGray(
    c: MemberConfig,
    srcs: SourceStatus[],
): { state: MemberState; reason: Reason; judged: boolean } | undefined {
    const first = (...states: SourceStatus["state"][]): Reason | undefined =>
        srcs.find((s) => states.includes(s.state) && !s.holding)?.reason;
    const notSetUp = first("not set up");
    if (notSetUp) {
        return { state: "NOT SET UP", reason: notSetUp, judged: false };
    }
    if (c.window === "info") {
        return { state: "NOT SET UP", reason: { code: "informational", params: {} }, judged: false };
    }
    const idle = first("idle");
    if (idle) {
        return { state: "IDLE", reason: idle, judged: false };
    }
    const broken = first("stale", "error", "thin");
    if (broken) {
        return { state: "NO DATA", reason: broken, judged: true };
    }
    return undefined;
}

/**
 * A windowed member whose sources began writing less than an hour ago.
 * @param ctx - what evaluate loaded
 * @param c - the member
 * @param srcs - the statuses of its sources
 * @returns the partial-window reason, or undefined when the hour is covered
 */
function partialWindow(ctx: Ctx, c: MemberConfig, srcs: SourceStatus[]): Reason | undefined {
    if (c.window !== "1h" && c.window !== "1h+6h") {
        return undefined;
    }
    const covered = (ctx.now - Math.max(...srcs.map((s) => s.firstAt ?? -Infinity))) / HOUR_SPAN;
    return covered < 1 ? { code: "partial", params: { hours: Math.round(covered * 10) / 10, of: 1 } } : undefined;
}

/**
 * The computed fields a status carries, leaving out the ones not computed.
 * @param v - the computed values
 * @returns the status fields
 */
function computedFields(v: Computed): Partial<MemberStatus> {
    return {
        ...(v.value === undefined ? {} : { value: v.value }),
        ...(v.value6h === undefined ? {} : { value6h: v.value6h }),
        ...(v.n === undefined ? {} : { n: v.n }),
        ...(v.n6h === undefined ? {} : { n6h: v.n6h }),
        ...(v.facts ? { facts: v.facts } : {}),
        ...(v.cause ? { cause: v.cause } : {}),
    };
}

function currentStatus(ctx: Ctx, c: MemberConfig): MemberStatus {
    const status: MemberStatus = {
        id: c.id,
        category: c.category,
        label: c.label,
        window: c.window,
        state: "OK",
        judged: false,
        sources: c.sources,
        headline: c.headline === true,
        ...(c.minN === undefined ? {} : { minN: c.minN }),
        ...(c.ok ? { ok: c.ok } : {}),
        ...(c.fail ? { fail: c.fail } : {}),
    };
    const srcs = c.sources.map((s) => ctx.sources.get(s) ?? sourceStatus(ctx, s));
    const gray = sourceGray(c, srcs);
    if (gray) {
        return { ...status, ...gray };
    }
    const v = compute(ctx, c, { t: floorTo(ctx.now, "5m"), end: ctx.now }) ?? {};
    Object.assign(status, computedFields(v));
    // A source failing within its age limit: the value its last good writes give, marked stale with its age.
    const held = srcs.find((s) => s.holding);
    if (held) {
        status.reason = { code: "stale", params: { source: held.id, since: held.lastOkAt ?? ctx.now } };
    }
    const partial = partialWindow(ctx, c, srcs);
    if (partial) {
        return { ...status, state: "PARTIAL WINDOW", reason: partial };
    }
    // A slow window the history does not yet cover still shows its value, labeled with the days it covers,
    // and is never gray only for too few samples while history is short.
    const short = c.window === "slow" && v.value !== undefined && (v.covered ?? 0) < slowDays(c);
    const out = short
        ? {
              ...verdict({ ...c, minN: 0 }, v),
              reason: { code: "partial" as const, params: { days: v.covered ?? 0, of: slowDays(c) } },
          }
        : verdict(c, v);
    // A 7- or 28-day member sets its category's color like any other, so a block is never OK above a red row.
    const judged = ["OK", "WARNING", "FAILING", "NO DATA"].includes(out.state);
    return {
        ...status,
        ...out,
        judged,
        ...(v.since !== undefined && (out.state === "WARNING" || out.state === "FAILING") ? { since: v.since } : {}),
    };
}

const BAD = (s: MemberState | null): s is "WARNING" | "FAILING" => s === "WARNING" || s === "FAILING";

/**
 * The member's state at a past 5-minute step, from buckets alone; null where it cannot be told (gray, engine).
 * @param ctx - what evaluate loaded
 * @param c - the member
 * @param p - the past point
 * @returns the state, value and excess, or a null state
 */
function historicState(
    ctx: Ctx,
    c: MemberConfig,
    p: Point,
): { state: MemberState | null; value?: number; excess?: number } {
    if (c.window === "slow" || c.window === "info") {
        return { state: null };
    }
    const v = compute(ctx, c, p);
    if (!v) {
        return { state: null };
    }
    const out = verdict(c, v);
    if (out.state !== "OK" && !BAD(out.state)) {
        return { state: null };
    }
    return {
        state: out.state,
        ...(v.value === undefined ? {} : { value: v.value }),
        ...(out.excess === undefined ? {} : { excess: out.excess }),
    };
}

/**
 * The newest 5-minute bucket alone is back within the target (section 3.1, "Clearing").
 * @param ctx - what evaluate loaded
 * @param c - the member
 * @param t - start of the newest 5-minute bucket
 * @returns true when that bucket alone meets the target
 */
function recovered(ctx: Ctx, c: MemberConfig, t: number): boolean {
    const m = c.measure;
    // A state has no hour to wait out: it recovers when it is OK again, which ends the episode.
    if (!(c.window === "1h" || c.window === "1h+6h") || !("metric" in m)) {
        return false;
    }
    const b = ctx.five.get(m.metric)?.get(t);
    if (!b || (b.n === 0 && b.sum === 0)) {
        return true;
    }
    const v = measureValue(m, b, STEP);
    return v === undefined || !c.ok || hit(v, c.ok);
}

type StepState = { state: MemberState | null; value?: number; excess?: number };
type OpenEpisode = Episode & { score: number };

/**
 * A bad step: opens the episode or extends it, keeping its worst state and peak, and its clearing.
 * @param open - the open episode, if any
 * @param c - the member
 * @param h - the bad step's state
 * @param start - when an episode opened here starts
 * @returns the open episode
 */
function extend(open: OpenEpisode | undefined, c: MemberConfig, h: StepState, start: number): OpenEpisode {
    const state = h.state as Episode["worst"];
    const e: OpenEpisode = open ?? { member: c.id, category: c.category, worst: state, start, score: -1 };
    if (state === "FAILING") {
        e.worst = "FAILING";
    }
    const score = (state === "FAILING" ? 1e6 : 0) + (h.excess ?? 0);
    if (score > e.score && h.value !== undefined) {
        e.score = score;
        e.peak = h.value;
    }
    return e;
}

const closed = ({ score: _score, ...e }: OpenEpisode): Episode => e;

/** Gray steps in a row after which an open episode ends: an hour the member could not be judged. */
const GRAY_ENDS = HOUR_SPAN / STEP;

/**
 * Ends an open episode: cleared then, unless it cleared earlier, and ended then.
 * @param open - the open episode
 * @param end - when it ends
 * @returns the closed episode
 */
function endAt(open: OpenEpisode, end: number): Episode {
    open.clearedAt ??= end;
    open.endedAt = end;
    return closed(open);
}

/**
 * A failing or warning step: opens the member's episode or extends it, and marks it cleared or not.
 * @param ctx - what evaluate loaded
 * @param c - the member
 * @param current - its status now
 * @param open - its open episode, if any
 * @param step - the step: its state, index back from now (0 is now), start, and the state of the step before
 * @param step.h - the step's state
 * @param step.i - the step's index back from now
 * @param step.t - the step's start
 * @param step.before - the state of the step before it
 * @returns the open episode
 */
function badStep(
    ctx: Ctx,
    c: MemberConfig,
    current: MemberStatus,
    open: OpenEpisode | undefined,
    step: { h: StepState; i: number; t: number; before: MemberState | null },
): OpenEpisode {
    const { h, i, t, before } = step;
    const next = extend(open, c, h, i === 0 ? (current.since ?? t) : t);
    // Opened by the current step after steps that could not be judged, with no time the engine can tell:
    // it may have begun any time in that gray stretch, so its start is unknown.
    if (open === undefined && i === 0 && current.since === undefined && before === null) {
        next.startUnknown = true;
    }
    clearing(next, recovered(ctx, c, t), t);
    return next;
}

/**
 * The member's episodes over the last 24 h. A 7- or 28-day member has none: it has no 5-minute history, so its
 * start would be "now" on every cycle; its rows and blocks show its breach instead. An episode ends after an hour
 * of gray steps, so one the member stopped being judged on (too few samples) does not stay ongoing.
 * @param ctx - what evaluate loaded
 * @param c - the member
 * @param current - its status now
 * @returns its episodes, oldest first
 */
function episodesOf(ctx: Ctx, c: MemberConfig, current: MemberStatus): Episode[] {
    const out: Episode[] = [];
    if (c.window === "slow") {
        return out;
    }
    const now5 = floorTo(ctx.now, "5m");
    let open: OpenEpisode | undefined;
    let gray = 0;
    let prev: MemberState | null = null;
    for (let i = HISTORY_STEPS - 1; i >= 0; i--) {
        const t = now5 - i * STEP;
        const h = i === 0 ? currentStep(current) : historicState(ctx, c, { t, end: t + STEP });
        const before = prev;
        prev = h.state;
        if (h.state === null && open) {
            gray++;
            if (gray >= GRAY_ENDS) {
                out.push(endAt(open, t - (GRAY_ENDS - 1) * STEP));
                open = undefined;
            }
            continue;
        }
        gray = 0;
        if (BAD(h.state)) {
            open = badStep(ctx, c, current, open, { h, i, t, before });
        } else if (h.state === "OK" && open) {
            // Gray or unknown steps (null) neither open nor clear an episode.
            out.push(endAt(open, t));
            open = undefined;
        }
    }
    if (open) {
        out.push(closed(open));
    }
    return out;
}

/**
 * The state now as an episode step: gray states are unknown (null).
 * @param m - the member's status now
 * @returns the step's state, value and excess
 */
const currentStep = (m: MemberStatus): StepState => ({
    state: BAD(m.state) || m.state === "OK" ? m.state : null,
    ...(m.value === undefined ? {} : { value: m.value }),
    ...(m.excess === undefined ? {} : { excess: m.excess }),
});

/**
 * Cleared from the first recovered bucket on; a relapse takes it back.
 * @param open - the open episode
 * @param isRecovered - whether the step's bucket alone meets the target
 * @param t - the step's start
 */
function clearing(open: OpenEpisode, isRecovered: boolean, t: number): void {
    if (!isRecovered) {
        delete open.clearedAt;
    } else {
        open.clearedAt ??= t;
    }
}

const RANK: Record<string, number> = { OK: 0, "NO DATA": 1, WARNING: 2, FAILING: 3 };

/**
 * A category's state: the worst of its judged members, and the member that set it.
 * @param cfg - the category
 * @param cfg.id - category id
 * @param cfg.label - category label
 * @param members - every member's status
 * @returns the category's status
 */
export function categoryOf(cfg: { id: string; label: string }, members: MemberStatus[]): CategoryStatus {
    const mine = members.filter((m) => m.category === cfg.id);
    const judged = mine.filter((m) => m.judged);
    const headline = mine.find((m) => m.headline)?.id;
    const base = { id: cfg.id, label: cfg.label, others: [] as string[], ...(headline ? { headline } : {}) };
    if (!judged.length) {
        return { ...base, state: "IDLE" };
    }
    const worst = Math.max(...judged.map((m) => RANK[m.state]));
    const state = (Object.keys(RANK).find((k) => RANK[k] === worst) ?? "OK") as CategoryState;
    if (state === "OK") {
        return { ...base, state };
    }
    const setBy = judged.filter((m) => RANK[m.state] === worst).sort((a, b) => (b.excess ?? 0) - (a.excess ?? 0))[0];
    return {
        ...base,
        state,
        setBy: setBy.id,
        others: judged.filter((m) => m.state !== "OK" && m !== setBy).map((m) => m.id),
    };
}

/**
 * Every member's state now, the categories, the last 24 h of episodes and the sources.
 * @param store - the table
 * @param nowMs - current time
 * @param cfg - the SLA config
 * @returns the evaluation
 */
export async function evaluate(store: Store, nowMs: number, cfg: SlaConfig = SLAS): Promise<Evaluation> {
    const ctx = await load(store, nowMs, cfg);
    const members: MemberStatus[] = [];
    const episodes: Episode[] = [];
    for (const c of cfg.members) {
        const status = currentStatus(ctx, c);
        const eps = episodesOf(ctx, c, status);
        const ongoing = eps.find((e) => e.endedAt === undefined);
        if (ongoing?.clearedAt !== undefined && BAD(status.state)) {
            status.clearedAt = ongoing.clearedAt;
        }
        members.push(status);
        episodes.push(...eps);
    }
    episodes.sort((a, b) => Number(a.endedAt !== undefined) - Number(b.endedAt !== undefined) || b.start - a.start);
    return {
        at: nowMs,
        categories: cfg.categories.map((k) => categoryOf(k, members)),
        members,
        episodes,
        sources: [...ctx.sources.values()],
    };
}

/**
 * The metrics the members and sources read, at 5 minutes (windows, history) and by day (slow, costs, baselines).
 * @param cfg - the SLA config
 * @returns the metric ids to load at each step
 */
function metricsToLoad(cfg: SlaConfig): { five: Set<string>; daily: Set<string> } {
    const five = new Set<string>();
    const daily = new Set<string>();
    for (const c of cfg.members) {
        const byDay = c.window === "slow" || c.measure.type === "month";
        for (const m of metricsOf(c.measure)) {
            (byDay ? daily : five).add(m);
        }
        for (const a of c.also ?? []) {
            five.add(a.metric);
        }
    }
    for (const s of Object.values(cfg.sources)) {
        if (s.activity) {
            five.add(s.activity);
        }
        if (s.thin) {
            five.add(s.thin.metric);
        }
        if (s.thin) {
            daily.add(s.thin.metric);
        }
    }
    return { five, daily };
}

/**
 * Everything evaluate reads: two single-partition queries per metric, one get per source, the quota.
 * @param store - the table
 * @param nowMs - current time
 * @param cfg - the SLA config
 * @returns the loaded context
 */
async function load(store: Store, nowMs: number, cfg: SlaConfig): Promise<Ctx> {
    const now5 = floorTo(nowMs, "5m");
    const today = floorTo(nowMs, "1d");
    const { five: fiveMetrics, daily: dailyMetrics } = metricsToLoad(cfg);
    const ctx: Ctx = {
        now: nowMs,
        cfg,
        five: new Map(),
        daily: new Map(),
        metas: new Map(),
        quota: 0,
        reads: 0,
        sources: new Map(),
    };
    // The oldest step's 6 h window starts 24 h + 6 h back.
    const fiveFrom = now5 - (HISTORY_STEPS - 1) * STEP - SIX_SPAN;
    for (const m of fiveMetrics) {
        ctx.five.set(m, await loadSeries(store, m, "5m", fiveFrom, now5, nowMs));
    }
    for (const m of dailyMetrics) {
        ctx.daily.set(m, await loadSeries(store, m, "1d", today - 31 * DAY, today, nowMs));
    }
    for (const id of Object.keys(cfg.sources)) {
        const meta = (await store.get(sourceKey(id))) as SourceItem | undefined;
        if (meta) {
            ctx.metas.set(id, meta);
        }
    }
    const used = await quotaUsed(store, nowMs);
    ctx.quota = used.rows;
    ctx.reads = used.reads;
    for (const id of Object.keys(cfg.sources)) {
        ctx.sources.set(id, sourceStatus(ctx, id));
    }
    return ctx;
}
