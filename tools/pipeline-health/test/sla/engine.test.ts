import { describe, expect, it } from "vitest";

import { CI_GROUPS, groupMemberDim, groupTimes } from "../../src/model/groups.js";
import {
    type Agg,
    type CostItem,
    DAILY_ROW_LIMIT,
    DAY,
    floorTo,
    type RawItem,
    type ShardRunItem,
} from "../../src/model/items.js";
import { putRaw, recordSource, takeQuota } from "../../src/model/raw.js";
import { recompute, windowValue } from "../../src/model/rollup.js";
import { MemoryStore } from "../../src/model/store.js";
import { type MemberConfig, type SlaConfig, SLAS } from "../../src/sla/config.js";
import { evaluate, measureValue, projectMonth } from "../../src/sla/engine.js";
import { HOUR, job, MIN, obs, pr, run, T0 } from "../model/helpers.js";

const LIVE = ["collector", "views", "ci-results", "release", "npm", "billing", "aws-usage", "coverage"];

/** A store whose sources have written for hours and just now, holding `items`, recomputed. */
async function world(items: RawItem[], now = T0, fresh = LIVE) {
    const store = new MemoryStore();
    for (const s of fresh) {
        await recordSource(store, s, now - 3 * HOUR, { ok: true });
        await recordSource(store, s, now, { ok: true });
    }
    await putRaw(store, items, now);
    await recompute(store, now);
    return store;
}

const only = (...ids: string[]): SlaConfig => ({ ...SLAS, members: SLAS.members.filter((m) => ids.includes(m.id)) });
const member = async (store: MemoryStore, id: string, now = T0, cfg = only(id)) =>
    (await evaluate(store, now, cfg)).members.find((m) => m.id === id)!;

const hangs = (k: number, at = T0 - 20 * MIN) =>
    Array.from({ length: k }, (_, i) => job(100 + i, { hang: true, startedAt: at - MIN, completedAt: at }));

describe("config", () => {
    it("names every member of sections 4.1 to 4.7 once, with known sources and one headline per category", () => {
        const ids = SLAS.members.map((m) => m.id);
        expect(new Set(ids).size).toBe(ids.length);
        for (const c of SLAS.categories) {
            expect(SLAS.members.filter((m) => m.category === c.id && m.headline)).toHaveLength(1);
        }
        for (const m of SLAS.members) {
            for (const s of m.sources) {
                expect(SLAS.sources[s], `${m.id} reads ${s}`).toBeDefined();
            }
        }
        // The noisy rates are the "1 h, 6 h agrees" members of the design's tables.
        expect(
            SLAS.members
                .filter((m) => m.window === "1h+6h")
                .map((m) => m.id)
                .sort(),
        ).toEqual(
            [
                "ci.bins_over_8",
                "ci.first_attempt",
                "ci.pr_check_duration",
                "ci.reruns",
                "data.sources_thin",
                "flaky.rate",
                "pr.merge_ratio",
                "pr.time_to_merge",
            ].sort(),
        );
    });
});

describe("thresholds", () => {
    it("hangs: none OK, one WARNING, two FAILING", async () => {
        expect((await member(await world([job(1)]), "ci.hangs")).state).toBe("OK");
        expect((await member(await world(hangs(1)), "ci.hangs")).state).toBe("WARNING");
        const red = await member(await world(hangs(2)), "ci.hangs");
        expect(red).toMatchObject({ state: "FAILING", value: 2, judged: true });
    });

    it("a state member reads the newest value, and an extra red condition turns it red", async () => {
        const at = T0 - 2 * MIN;
        expect((await member(await world([obs("master.red_span_ms", 0, at)]), "master.red_now")).state).toBe("OK");
        expect((await member(await world([obs("master.red_span_ms", 5 * MIN, at)]), "master.red_now")).state).toBe(
            "WARNING",
        );
        const two = await world([obs("master.red_span_ms", 5 * MIN, at), obs("master.red_builds", 2, at)]);
        expect((await member(two, "master.red_now")).state).toBe("FAILING");
        expect((await member(await world([obs("master.red_span_ms", 20 * MIN, at)]), "master.red_now")).state).toBe(
            "FAILING",
        );
    });

    it("auto-merge: green but not merging is red at 2, armed too long allows 1 and is red at 4", async () => {
        const at = T0 - 2 * MIN;
        const state = async (metric: string, v: number, id: string) =>
            (await member(await world([obs(metric, v, at)]), id)).state;
        expect(await state("pr.automerge_green_stuck", 0, "pr.automerge_green_stuck")).toBe("OK");
        expect(await state("pr.automerge_green_stuck", 1, "pr.automerge_green_stuck")).toBe("WARNING");
        expect(await state("pr.automerge_green_stuck", 2, "pr.automerge_green_stuck")).toBe("FAILING");
        expect(await state("pr.automerge_armed_long", 1, "pr.automerge_armed_long")).toBe("OK");
        expect(await state("pr.automerge_armed_long", 3, "pr.automerge_armed_long")).toBe("WARNING");
        expect(await state("pr.automerge_armed_long", 4, "pr.automerge_armed_long")).toBe("FAILING");
    });

    it("green time is the share of the hour master was not red", async () => {
        const red = (ms: number) => [0, 1, 2, 3].map((i) => obs("master.red_ms", ms / 4, T0 - (5 + i * 5) * MIN));
        expect((await member(await world(red(4 * MIN)), "master.green_time")).state).toBe("OK");
        expect((await member(await world(red(10 * MIN)), "master.green_time")).state).toBe("WARNING");
        expect((await member(await world(red(20 * MIN)), "master.green_time")).state).toBe("FAILING");
    });

    it("a noisy rate is red only when its 6 h value agrees", async () => {
        const hour = Array.from({ length: 10 }, (_, i) => run(i, { conclusion: i < 5 ? "failure" : "success" }));
        const earlier = Array.from({ length: 40 }, (_, i) =>
            run(100 + i, { createdAt: T0 - 4 * HOUR, startedAt: T0 - 4 * HOUR, completedAt: T0 - 3 * HOUR }),
        );
        const both = await member(await world(hour), "ci.first_attempt");
        expect(both).toMatchObject({ state: "FAILING", value: 0.5, value6h: 0.5, n: 10 });
        const burst = await member(await world([...hour, ...earlier]), "ci.first_attempt");
        expect(burst).toMatchObject({ state: "WARNING", value: 0.5, value6h: 0.9, n6h: 50 });
    });

    it("a rate under its minimum n is gray, with its 6 h value", async () => {
        const merged = [1, 2].map((n) => pr(n, { readyAt: T0 - 40 * MIN, mergedAt: T0 - 10 * MIN }));
        const old = [3, 4, 5].map((n) =>
            pr(n, { createdAt: T0 - 5 * HOUR, readyAt: T0 - 5 * HOUR, mergedAt: T0 - 4 * HOUR }),
        );
        const m = await member(await world([...merged, ...old]), "pr.time_to_merge");
        expect(m).toMatchObject({
            state: "TOO FEW SAMPLES",
            judged: false,
            n: 2,
            reason: { code: "too_few", params: { n: 2, min: 5 } },
        });
        expect(m.value6h).toBeGreaterThan(30 * MIN);
    });

    it("projects the month's money lines from the days billed so far", async () => {
        const monthStart = Date.UTC(2026, 9, 1);
        const days = (floorTo(T0, "1d") - monthStart) / DAY; // 24 whole days before the 25th
        const lines: CostItem[] = Array.from({ length: days }, (_, d) => ({
            kind: "cost",
            id: `t4#${d}`,
            attempt: 1,
            line: "t4",
            day: monthStart + d * DAY,
            usd: 11,
        }));
        const store = await world(lines);
        const t4 = await member(store, "cost.t4");
        expect(t4.value).toBeCloseTo(341);
        expect(t4.facts?.month_to_date).toBeCloseTo(264);
        expect(t4.state).toBe("FAILING"); // $264 already spent, past the $240 limit
        expect((await member(store, "cost.llm")).value).toBe(0);
    });

    it("T4: a projection past the 240 USD limit is yellow; red only once spend so far passes it", async () => {
        const monthStart = Date.UTC(2026, 9, 1);
        const days = (floorTo(T0, "1d") - monthStart) / DAY;
        // A flat daily spend projected over 31 days.
        const t4At = async (perDay: number) => {
            const lines: CostItem[] = Array.from({ length: days }, (_, d) => ({
                kind: "cost",
                id: `t4#${d}`,
                attempt: 1,
                line: "t4",
                day: monthStart + d * DAY,
                usd: perDay,
            }));
            return member(await world(lines), "cost.t4");
        };
        expect((await t4At(7)).state).toBe("OK"); // $168 spent, about $217 projected
        const yellow = await t4At(8); // $192 spent, about $248 projected
        expect(yellow.value).toBeGreaterThan(240);
        expect(yellow.state).toBe("WARNING");
        const red = await t4At(10.5); // $252 spent
        expect(red.facts?.month_to_date).toBeGreaterThan(240);
        expect(red.state).toBe("FAILING");
    });

    it("projects from the trailing 7 days, not the month-to-date average", async () => {
        // October's T4 line as the job list prices it: $162 in its first week (the GPU triggers since removed), then
        // a few dollars a day.
        const monthStart = Date.UTC(2026, 9, 1);
        const early = [10.48, 27.11, 24.71, 28.69, 17.0, 53.91];
        const usd = (d: number) => early[d] ?? 2;
        const lines: CostItem[] = Array.from({ length: 24 }, (_, d) => ({
            kind: "cost",
            id: `t4#${d}`,
            attempt: 1,
            line: "t4",
            day: monthStart + d * DAY,
            usd: usd(d),
        }));
        const spent = lines.reduce((a, l) => a + l.usd, 0);
        const t4 = await member(await world(lines), "cost.t4");
        // Spent through the 24th, then 7 days left (the 25th to the 31st) at $2 a day.
        expect(t4.value).toBeCloseTo(spent + 7 * 2);
        // The month-to-date average carried the first week to the month's end.
        expect((spent / 24) * 31).toBeGreaterThan(200);
        expect(projectMonth((t) => (t < monthStart ? 0 : usd((t - monthStart) / DAY)), T0)).toBeCloseTo(spent + 14);
    });

    it("judges full-run shards by the events' median against their budget, not by a histogram bin", async () => {
        const shard = (variant: string, i: number, secs: number): ShardRunItem => ({
            kind: "shard_run",
            id: `40400000000.1.${variant}.${i}`,
            attempt: 1,
            source: "ci",
            variant,
            family: variant.split("|")[0],
            bin: false,
            full: true,
            sha: "abc",
            outcome: "passed",
            startedAt: T0 - (i + 1) * HOUR - secs * 1000,
            endedAt: T0 - (i + 1) * HOUR,
            secs,
            files: [],
        });
        // Under the 900 s budget, but in the histogram bin whose middle is 932 s; and one really over it.
        const under = [861, 870, 880, 885, 890].map((s, i) =>
            shard("webgpu-graph-algorithms-node|flags=off|whole", i, s),
        );
        const over = [940, 950, 960, 980, 990].map((s, i) => shard("graphty-storybook-shots|flags=off|shots", i, s));
        const m = await member(await world([...under, ...over]), "ci.full_shards_over_budget");
        expect(m.value).toBe(1);
    });

    describe("test groups near their deadline (#7855)", () => {
        // A full run's small-browser members, as tools/results/run-group.mjs posts them: one shard run per try.
        const member = (run: number, shard: string, secs: number, attempt = 1): ShardRunItem => ({
            kind: "shard_run",
            id: `${run}.1.test.${shard}.${attempt}`,
            attempt,
            source: "ci",
            variant: `${shard}|flags=off|whole`,
            family: shard,
            bin: false,
            full: true,
            sha: "abc",
            outcome: "passed",
            startedAt: T0 - 2 * HOUR - secs * 1000,
            endedAt: T0 - 2 * HOUR,
            secs,
            files: [],
        });
        const deadline = (store: MemoryStore) => member0(store, "ci.full_group_deadline");
        const member0 = async (store: MemoryStore, id: string) => (await evaluate(store, T0, only(id))).members[0];
        // Every member inside its own 900 s shard budget, 1,270 s together with the 10 s gaps: 81.4% of 1,560 s.
        const near = (run: number) => [
            member(run, "remote-logger", 463),
            member(run, "visual-review", 286),
            member(run, "algorithms-storybook", 135),
            member(run, "webgpu-graph-algorithms-browser", 76),
            member(run, "cytoscape-extensions-storybook", 54),
            member(run, "layout-storybook", 32),
            member(run, "graph-io-browser", 100),
            member(run, "graph-io-browser", 54, 2), // its retry runs in the same step
        ];

        it("adds up a group's members per full run and is not OK past 80% of the test step's deadline", async () => {
            const m = await deadline(await world(near(43547830976)));
            // 463 + 286 + 135 + 76 + 54 + 32 + 154 = 1,200 s, plus 10 s for each of the 7 members
            expect(m.facts).toMatchObject({ group_total_ms: 1_270_000, limit_ms: 1_560_000 });
            expect(m.value).toBeCloseTo(1270 / 1560);
            expect(m.state).toBe("WARNING");
        });

        it("judges the newest full run, not the slowest, so moving a member out clears it", async () => {
            const later = [member(43600000000, "remote-logger", 463), member(43600000000, "layout-storybook", 32)];
            const m = await deadline(await world([...near(43547830976), ...later]));
            expect(m.facts?.group_total_ms).toBe(515_000);
            expect(m.state).toBe("OK");
        });

        it("is FAILING past 90%, and leaves out runs that are not a group member's", async () => {
            const over = [...near(1), member(1, "algorithms-browser", 160)];
            const outside = { ...member(1, "graphty-1", 900), variant: "graphty-1|flags=off|whole" };
            const m = await deadline(await world([...over, outside]));
            expect(m.facts?.group_total_ms).toBe(1_440_000);
            expect(m.state).toBe("FAILING");
        });

        it("flags a member slower than its GROUP_MEMBER_SECONDS entry by more than 10 s", async () => {
            const table = {
                ...CI_GROUPS.memberSeconds,
                "remote-logger": 342,
                "visual-review": 280,
                "graph-io-browser": 150,
            };
            const dims = new Map<string, Agg>();
            for (const s of near(7)) {
                const key = groupMemberDim(s)!;
                dims.set(key, { n: 1, sum: (dims.get(key)?.sum ?? 0) + s.secs * 1000 });
            }
            const [g] = groupTimes(dims, { ...CI_GROUPS, memberSeconds: table });
            const stale = g.members.filter((x) => x.stale).map((x) => x.member);
            // remote-logger is 121 s over its entry; visual-review only 6 s, inside the 10 s a command adds
            expect(stale).toEqual(["remote-logger"]);
            expect(g.members.find((x) => x.member === "graph-io-browser")?.maxMs).toBe(154_000);
            const m = await deadline(await world(near(7)));
            // against today's table remote-logger (463 s, entry 25 s) and graph-io-browser (154 s with its retry,
            // entry 27 s) are flagged
            expect(m.facts?.stale_members).toBe(2);
        });
    });
});

describe("data states", () => {
    it("a stale source makes its members NO DATA, and the category shows NO DATA", async () => {
        const store = new MemoryStore();
        await recordSource(store, "collector", T0 - 3 * HOUR, { ok: true });
        await recordSource(store, "collector", T0 - 30 * MIN, { ok: true });
        const e = await evaluate(store, T0, only("ci.hangs", "data.collector"));
        expect(e.members.find((m) => m.id === "ci.hangs")).toMatchObject({
            state: "NO DATA",
            judged: true,
            reason: { code: "stale", params: { source: "collector", since: T0 - 15 * MIN } },
        });
        expect(e.members.find((m) => m.id === "data.collector")).toMatchObject({ state: "FAILING", value: 30 * MIN });
        expect(e.categories.find((c) => c.id === "ci")).toMatchObject({ state: "NO DATA", setBy: "ci.hangs" });
    });

    it("pages that stop being written age the collector though it still reads GitHub", async () => {
        const store = new MemoryStore();
        await recordSource(store, "collector", T0, { ok: true });
        await recordSource(store, "views", T0 - 30 * MIN, { ok: true });
        await recordSource(store, "views", T0 - 5 * MIN, { ok: false, error: "Error: view too big" });
        const e = await evaluate(store, T0, only("data.collector"));
        expect(e.members.find((m) => m.id === "data.collector")).toMatchObject({
            state: "FAILING",
            value: 30 * MIN,
            cause: { code: "error", params: { source: "views", error: "Error: view too big" } },
        });
    });

    it("a rejected token is NO DATA with its error once its last good write is past the age limit", async () => {
        const store = await world(
            [],
            T0,
            LIVE.filter((s) => s !== "npm"),
        );
        await recordSource(store, "npm", T0 - 4 * HOUR, { ok: true }); // npm's limit is 3 h
        await recordSource(store, "npm", T0, { ok: false, error: "token rejected" });
        const m = await member(store, "release.tagged_not_on_npm");
        expect(m).toMatchObject({ state: "NO DATA", reason: { code: "error", params: { error: "token rejected" } } });
    });

    it("a source error within the age limit keeps the member's value, marked stale since the last good write", async () => {
        // The 2026-10-27 GitHub 502s: one failed collector cycle grayed every member that reads the collector.
        const store = await world(hangs(4));
        await recordSource(store, "collector", T0 + 5 * MIN, { ok: false, error: "GitHub jobs: HTTP 502" });
        const e = await evaluate(store, T0 + 5 * MIN, only("ci.hangs", "data.sources_age"));
        expect(e.members.find((m) => m.id === "ci.hangs")).toMatchObject({
            state: "FAILING",
            judged: true,
            value: 4,
            reason: { code: "stale", params: { source: "collector", since: T0 } },
        });
        expect(e.sources.find((s) => s.id === "collector")).toMatchObject({ state: "error", holding: true });
        expect(e.members.find((m) => m.id === "data.sources_age")).toMatchObject({ state: "OK", value: 0 });
        // Past the collector's 15-minute limit with no good write, the member grays.
        await recordSource(store, "collector", T0 + 20 * MIN, { ok: false, error: "GitHub jobs: HTTP 502" });
        const later = await member(store, "ci.hangs", T0 + 20 * MIN);
        expect(later).toMatchObject({ state: "NO DATA", reason: { code: "error" } });
    });

    it("idle by design is IDLE, out of the rollup, while a broken source is NO DATA", async () => {
        const local: MemberConfig = {
            ...SLAS.members.find((m) => m.id === "ci.hangs")!,
            id: "local.hangs",
            sources: ["local"],
        };
        const cfg = { ...only("ci.hangs"), members: [local] };
        const e = await evaluate(await world([]), T0, cfg);
        expect(e.members[0]).toMatchObject({ state: "IDLE", judged: false, reason: { code: "idle" } });
        expect(e.categories.find((c) => c.id === "ci")?.state).toBe("IDLE");
        // The same member on a source that stopped writing is NO DATA (one that never wrote is not set up).
        const quiet = await world([], T0, []);
        await recordSource(quiet, "collector", T0 - 3 * HOUR, { ok: true });
        const stale = await evaluate(quiet, T0, only("ci.hangs"));
        expect(stale.members[0]).toMatchObject({ state: "NO DATA", reason: { code: "stale" } });
    });

    it("a source not set up keeps its members out of the status until it first writes", async () => {
        const e = await evaluate(
            await world([]),
            T0,
            only("cost.cloudflare_usage", "release.canary_age", "ci.superseded_running"),
        );
        for (const m of e.members) {
            expect(m).toMatchObject({ state: "NOT SET UP", judged: false });
        }
        expect(e.members.find((m) => m.id === "cost.cloudflare_usage")?.reason).toMatchObject({
            code: "not_set_up",
            params: { source: "cloudflare-token" },
        });
        const later = await world([obs("cost.cloudflare_usage_share", 0.95, T0 - MIN)], T0, [
            ...LIVE,
            "cloudflare-token",
        ]);
        expect((await member(later, "cost.cloudflare_usage")).state).toBe("FAILING");
    });

    it("a source younger than the hour is a partial window", async () => {
        const store = new MemoryStore();
        await recordSource(store, "collector", T0 - 24 * MIN, { ok: true });
        await recordSource(store, "collector", T0, { ok: true });
        expect(await member(store, "master.green_time")).toMatchObject({
            state: "PARTIAL WINDOW",
            reason: { code: "partial", params: { hours: 0.4, of: 1 } },
        });
    });

    it("a 7-day window with 2 days of history shows its value, labelled with the days it covers", async () => {
        const store = await world([obs("flaky.net_change", 2, T0 - DAY), obs("flaky.net_change", 0, T0 - HOUR)]);
        expect(await member(store, "flaky.net_new")).toMatchObject({
            state: "OK",
            value: 0,
            reason: { code: "partial", params: { days: 2, of: 7 } },
        });
    });

    it("a 7-day window carries its also metrics as facts: net new flaky's new and resolved counts", async () => {
        const store = await world([
            obs("flaky.net_change", -1, T0 - 10 * MIN),
            obs("flaky.net_added", 2, T0 - 10 * MIN),
            obs("flaky.net_resolved", 3, T0 - 10 * MIN),
        ]);
        expect(await member(store, "flaky.net_new")).toMatchObject({
            value: -1,
            facts: { "flaky.net_added": 2, "flaky.net_resolved": 3 },
        });
    });

    it("a 7-day window the history covers has no coverage label", async () => {
        const store = new MemoryStore();
        await recordSource(store, "ci-results", T0 - 10 * DAY, { ok: true });
        await recordSource(store, "ci-results", T0, { ok: true });
        await putRaw(store, [obs("flaky.net_change", 0, T0 - HOUR)], T0);
        await recompute(store, T0);
        const m = await member(store, "flaky.net_new");
        expect(m).toMatchObject({ state: "OK", value: 0 });
        expect(m.reason).toBeUndefined();
    });

    it("a 7-day window with no data at all stays NO DATA", async () => {
        expect(await member(await world([]), "flaky.net_new")).toMatchObject({
            state: "NO DATA",
            reason: { code: "no_value" },
        });
    });

    it("judges the write budget and the sources past their limit", async () => {
        const store = await world([], T0, [...LIVE, "stress", "hosts"]);
        await takeQuota(store, 0.95 * DAILY_ROW_LIMIT, T0);
        expect(await member(store, "data.write_budget")).toMatchObject({ state: "FAILING", value: 0.95 });
        await recordSource(store, "hosts", T0 - 50 * HOUR, { ok: true }); // 30 h limit: past it, not yet 2x
        expect(await member(store, "data.sources_age")).toMatchObject({ state: "WARNING", value: 1 });
        await recordSource(store, "stress", T0 - 20 * DAY, { ok: true }); // 8 d limit: past 2x
        expect(await member(store, "data.sources_age")).toMatchObject({ state: "FAILING", value: 2 });
    });
});

describe("credential errors (alerts, section 13)", () => {
    it("a credential error an hour old turns data.sources_age red and names the source and error", async () => {
        const store = await world([]);
        await recordSource(store, "billing", T0 - 70 * MIN, {
            ok: false,
            error: "ExpiredTokenException: token expired",
        });
        await recordSource(store, "billing", T0, { ok: false, error: "ExpiredTokenException: token expired" });
        expect(await member(store, "data.sources_age")).toMatchObject({
            state: "FAILING",
            facts: { credential_error_ms: 70 * MIN },
            cause: { params: { source: "billing", error: "ExpiredTokenException: token expired" } },
        });
    });

    it("an owner's credential is the cause ahead of an older one agents can fix", async () => {
        const store = await world([]);
        await recordSource(store, "billing", T0 - 3 * HOUR, { ok: false, error: "ExpiredTokenException" });
        await recordSource(store, "billing", T0, { ok: false, error: "ExpiredTokenException" });
        await recordSource(store, "cloudflare-token", T0 - 70 * MIN, { ok: false, error: "HTTP 403" });
        await recordSource(store, "cloudflare-token", T0, { ok: false, error: "HTTP 403" });
        expect(await member(store, "data.sources_age")).toMatchObject({
            facts: { credential_error_ms: 70 * MIN },
            cause: { params: { source: "cloudflare-token" } },
        });
    });

    it("an ordinary error, a credential error the collector reports, or a public feed's 403 gives no credential error", async () => {
        const store = await world([]);
        await recordSource(store, "billing", T0 - 70 * MIN, { ok: false, error: "Cost Explorer: HTTP 500" });
        await recordSource(store, "npm", T0 - 70 * MIN, { ok: false, error: "HTTP 401" });
        await recordSource(store, "coverage", T0 - 70 * MIN, { ok: false, error: "coveralls: HTTP 403" }); // public
        const m = await member(store, "data.sources_age");
        // Zero, not absent: an absent fact is a gap to the alerts, which would keep a credential page's episode open.
        expect(m.facts?.credential_error_ms).toBe(0);
        expect(m.cause).toBeUndefined();
    });

    it("a projected cost line also gives its month-to-date spend", async () => {
        const store = await world([]);
        expect((await member(store, "cost.t4")).facts).toEqual({ month_to_date: 0 });
    });

    it("a cost line of spend so far also gives its month-end projection, the one the Costs page shows", async () => {
        // A flat $0.3207 a day of AWS through yesterday; billing has nothing for today yet.
        const now = Date.UTC(2026, 9, 30, 19);
        const today = floorTo(now, "1d");
        const days = Array.from({ length: 29 }, (_, i): CostItem => ({
            kind: "cost",
            id: `aws-${i}`,
            attempt: 1,
            line: "aws",
            workflow: "aws",
            day: today - (i + 1) * DAY,
            usd: 0.3207,
        }));
        const m = await member(await world(days, now), "cost.aws", now);
        expect(m.value).toBeCloseTo(9.3, 2);
        expect(m.facts?.projected).toBeCloseTo(
            projectMonth((t) => (t < today ? 0.3207 : 0), now),
            6,
        );
        expect(m.facts?.projected).toBeCloseTo(9.94, 2);
    });
});

describe("categories", () => {
    it("take their worst judged member; gray members never color them", async () => {
        const store = await world([...hangs(1), pr(1, { readyAt: T0 - 40 * MIN, mergedAt: T0 - MIN })]);
        const e = await evaluate(
            store,
            T0,
            only("ci.hangs", "ci.runner_wait", "ci.superseded_running", "pr.time_to_merge"),
        );
        expect(e.categories.find((c) => c.id === "ci")).toMatchObject({
            state: "WARNING",
            setBy: "ci.hangs",
            others: [],
        });
        expect(e.members.find((m) => m.id === "ci.runner_wait")?.state).toBe("TOO FEW SAMPLES");
        expect(e.categories.find((c) => c.id === "pull_requests")).toMatchObject({
            state: "IDLE",
            headline: "pr.time_to_merge",
        });
        expect(e.categories.find((c) => c.id === "master")?.state).toBe("IDLE");
    });

    it("of two members at the same state, the one furthest past its threshold sets it", async () => {
        const at = T0 - MIN;
        const store = await world([obs("pr.open", 40, at), obs("pr.oldest_open_ms", 4 * DAY, at)]);
        const e = await evaluate(store, T0, only("pr.open", "pr.oldest_open"));
        expect(e.categories.find((c) => c.id === "pull_requests")).toMatchObject({
            state: "FAILING",
            setBy: "pr.open",
            others: ["pr.oldest_open"],
        });
    });
});

describe("episodes", () => {
    it("open when a member passes its target, say cleared once the newest bucket recovers, and end with the hour", async () => {
        const store = await world(hangs(2, T0 - 48 * MIN));
        const now = await evaluate(store, T0, only("ci.hangs"));
        expect(now.members[0]).toMatchObject({ state: "FAILING", clearedAt: T0 - 45 * MIN });
        expect(now.episodes).toEqual([
            {
                member: "ci.hangs",
                category: "ci",
                worst: "FAILING",
                start: T0 - 50 * MIN,
                clearedAt: T0 - 45 * MIN,
                peak: 2,
            },
        ]);
        for (const s of ["collector"]) {
            await recordSource(store, s, T0 + 10 * MIN, { ok: true });
        }
        const later = await evaluate(store, T0 + 10 * MIN, only("ci.hangs"));
        expect(later.members[0].state).toBe("OK");
        expect(later.episodes).toEqual([
            {
                member: "ci.hangs",
                category: "ci",
                worst: "FAILING",
                start: T0 - 50 * MIN,
                clearedAt: T0 - 45 * MIN,
                endedAt: T0 + 10 * MIN, // the first step whose hour no longer holds the 5-minute bucket of the hangs
                peak: 2,
            },
        ]);
    });

    it("a state member's episode runs from its first bad step until it is OK again", async () => {
        const items = [
            obs("pr.open", 10, T0 - 3 * HOUR),
            obs("pr.open", 25, T0 - 2 * HOUR),
            obs("pr.open", 35, T0 - 90 * MIN),
            obs("pr.open", 10, T0 - 30 * MIN),
        ];
        const e = await evaluate(await world(items), T0, only("pr.open"));
        expect(e.episodes).toEqual([
            {
                member: "pr.open",
                category: "pull_requests",
                worst: "FAILING",
                start: T0 - 2 * HOUR,
                clearedAt: T0 - 30 * MIN,
                endedAt: T0 - 30 * MIN,
                peak: 35,
            },
        ]);
    });

    it("an episode ends after an hour its member cannot be judged, so a stale incident does not stay ongoing", async () => {
        // 35 open pull requests 3 h ago, then nothing: from an hour later the member has no value to judge.
        const e = await evaluate(await world([obs("pr.open", 35, T0 - 3 * HOUR)]), T0, only("pr.open"));
        expect(e.episodes).toHaveLength(1);
        expect(e.episodes[0]).toMatchObject({ worst: "FAILING", start: T0 - 3 * HOUR });
        expect(e.episodes[0].endedAt).toBeGreaterThan(T0 - 3 * HOUR);
        expect(e.episodes[0].endedAt).toBeLessThanOrEqual(T0 - HOUR);
    });

    it("a 7- or 28-day member has no episodes: its start would be now on every cycle", async () => {
        const cfg = only("flaky.net_new");
        const store = await world([obs("flaky.net_change", 9, T0 - HOUR)]);
        const e = await evaluate(store, T0, cfg);
        expect(e.members[0].state).toBe("FAILING");
        expect(e.episodes).toEqual([]);
    });

    it("evaluates the whole configuration on an empty store without throwing", async () => {
        const e = await evaluate(new MemoryStore(), T0);
        expect(e.members).toHaveLength(SLAS.members.length);
        expect(e.categories).toHaveLength(7);
        expect(e.members.find((m) => m.id === "data.collector")).toMatchObject({
            state: "NO DATA",
            reason: { code: "no_value" },
        });
    });
});

describe("quantiles", () => {
    it("never report a wait longer than the longest one in the window (#11558)", async () => {
        // A histogram bin is about 44 % wide: placed inside its bin, the p90 of 30 waits of 9 min read 11.6 min.
        const waits = Array.from({ length: 30 }, (_, i) =>
            job(200 + i, { createdAt: T0 - 40 * MIN, startedAt: T0 - 31 * MIN, completedAt: T0 - 30 * MIN }),
        );
        const store = await world(waits);
        const m = await member(store, "ci.runner_wait");
        expect(m.n).toBe(30);
        expect(m.value).toBe(9 * MIN);
    });

    describe("ci.runner_wait follows the jobs that started in its window (#11690)", () => {
        // A job that started `ago` before T0 after waiting `wait` for a runner.
        const waited = (id: number, ago: number, wait: number) =>
            job(id, { createdAt: T0 - ago - wait, startedAt: T0 - ago, completedAt: T0 - ago + MIN });
        // Waits spread evenly over [lo, hi], each starting at a time inside [from, from + span) before T0.
        const spread = (id0: number, k: number, lo: number, hi: number, from: number, span: number) =>
            Array.from({ length: k }, (_, i) => waited(id0 + i, from + (i * span) / k, lo + ((hi - lo) * i) / (k - 1)));
        const sixHour = async (store: MemoryStore) => {
            const w = await windowValue(store, "ci.runner_wait", "6h", T0);
            return measureValue({ type: "p90", metric: "ci.runner_wait" }, w.total, T0 - w.from);
        };

        it("the hour and the six hours differ when their history does, even inside one histogram bin", async () => {
            // 2026-12-06: both windows' p90 fell in bin 19 (17.3-24.9 min) and the deployed collector read the bin's
            // middle, 20.75 min, for both, for hours. The hour: 85 short waits and 15 between 18 and 24 min; the six
            // hours add 500 older waits in that bin, which move the 6 h p90 up the bin and leave the hour's alone.
            const hour = [
                ...spread(1000, 85, 20_000, 40_000, 5 * MIN, 50 * MIN),
                ...spread(2000, 15, 18 * MIN, 24 * MIN, 5 * MIN, 50 * MIN),
            ];
            const older = spread(3000, 500, 18 * MIN, 24 * MIN, 70 * MIN, 4 * HOUR);
            const store = await world([...hour, ...older]);
            const m = await member(store, "ci.runner_wait");
            const v6 = await sixHour(store);
            expect(m.n).toBe(100);
            expect(m.value).toBeDefined();
            expect(v6).toBeDefined();
            // Within a bin's width (44 %) of the exact p90s: 19.7 min for the hour, about 23.3 min for the six hours.
            expect(m.value!).toBeGreaterThan(18 * MIN);
            expect(m.value!).toBeLessThan(20 * MIN);
            expect(v6!).toBeGreaterThan(23 * MIN);
        });

        it("falls once the queue drains: old long waits leave the hour, new short ones set it", async () => {
            const older = spread(3000, 300, 20 * MIN, 24 * MIN, 70 * MIN, 4 * HOUR);
            const recent = spread(1000, 40, 10_000, 40_000, 5 * MIN, 50 * MIN);
            const store = await world([...older, ...recent]);
            const m = await member(store, "ci.runner_wait");
            expect(m.n).toBe(40);
            expect(m.state).toBe("OK");
            expect(m.value!).toBeLessThan(MIN);
            expect((await sixHour(store))!).toBeGreaterThan(15 * MIN);
        });

        it("holds no value, not the last one, when no job started in the hour", async () => {
            const store = await world(spread(3000, 300, 20 * MIN, 24 * MIN, 70 * MIN, 4 * HOUR));
            const m = await member(store, "ci.runner_wait");
            expect(m.value).toBeUndefined();
            expect(m.state).not.toBe("FAILING");
            expect((await sixHour(store))!).toBeGreaterThan(15 * MIN);
        });
    });
});
