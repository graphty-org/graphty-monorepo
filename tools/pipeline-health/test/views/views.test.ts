import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { DAY, type IssueItem, type RawItem, type ShardRunItem, type TestItem } from "../../src/model/items.js";
import { oldestAt, putRaw, recordSource, setCursor } from "../../src/model/raw.js";
import { recompute } from "../../src/model/rollup.js";
import { MemoryStore } from "../../src/model/store.js";
import { SLAS } from "../../src/sla/config.js";
import { categoryOf, evaluate } from "../../src/sla/engine.js";
import { buildViews, MAX_VIEW_BYTES, readViewJson, type View, viewKey, writeViews } from "../../src/views/index.js";
import type {
    Member,
    OverviewResponse,
    PageResponse,
    SectionResponse,
    StatusResponse,
} from "../../web/src/contract.js";
import { HOUR, job, MIN, obs, T0 } from "../model/helpers.js";

const LIVE = ["collector", "ci-results", "release", "npm", "billing", "stress", "hosts"];

async function world(items: RawItem[], now = T0, fresh = LIVE) {
    const store = new MemoryStore();
    for (const s of fresh) {
        await recordSource(store, s, now - 7 * HOUR, { ok: true });
        await recordSource(store, s, now, { ok: true });
    }
    await putRaw(store, items, now);
    await recompute(store, now);
    return store;
}

const views = async (store: MemoryStore, now = T0) => buildViews(store, now, await evaluate(store, now));

/** The fixture file the page reads for the same route. */
function fixtureName(v: View): string {
    const r = v.route;
    if (r.kind === "status") {
        return "status";
    }
    if (r.kind === "page") {
        return `${r.page}.${r.range}`;
    }
    return `${r.page}.${r.section}${r.runKind ? `.${r.runKind}` : ""}.${r.range}`;
}
const fixture = (name: string): Record<string, unknown> =>
    JSON.parse(readFileSync(new URL(`../../web/fixtures/${name}.json`, import.meta.url), "utf8"));

/** Keys present whatever the state: setBy and driver appear only when a category is not OK. */
const keysOf = (o: object) =>
    Object.keys(o)
        .filter((k) => k !== "setBy" && k !== "driver")
        .sort();

const pages = (vs: View[]) =>
    vs.filter((v) => v.route.kind === "page" && v.route.page !== "overview").map((v) => v.body as PageResponse);
const allMembers = (vs: View[]): Member[] => [
    ...pages(vs).flatMap((p) => p.members),
    ...vs
        .filter((v) => v.route.kind === "status" || (v.route.kind === "page" && v.route.page === "overview"))
        .flatMap((v) => (v.body as StatusResponse).categories.map((c) => c.headline)),
];

/** Members whose value is a fact about the dashboard's own store (rows today, sources' ages), not a source's data. */
const SELF_IDS = new Set([
    "data-sources.write_budget",
    "data-sources.read_budget",
    "data-sources.past_age",
    "data-sources.sources_not_ok",
    "data-sources.thin",
    "data-sources.collector",
]);

describe("views", () => {
    it("an empty store gives gray states, never a judged zero, for every member on every page", async () => {
        const vs = await views(new MemoryStore());
        const gray = new Set(["nodata", "notsetup", "few", "partial", "idle", "info"]);
        for (const m of allMembers(vs)) {
            if (SELF_IDS.has(m.id)) {
                continue;
            }
            expect(gray.has(m.state), `${m.id} is ${m.state}`).toBe(true);
            if (m.state !== "info") {
                expect(m.value, m.id).toBeNull();
            }
        }
        const status = vs[0].body as StatusResponse;
        expect(status.categories.map((c) => c.id)).toEqual([
            "master",
            "pull-requests",
            "ci",
            "flaky",
            "releases",
            "costs",
            "data-sources",
        ]);
        expect(status.sources.every((s) => s.lastWrite === null)).toBe(true);
    });

    it("a seeded hour gives the engine's OK, WARNING and FAILING on the page", async () => {
        const hangs = (k: number) =>
            Array.from({ length: k }, (_, i) =>
                job(100 + i, { hang: true, startedAt: T0 - 21 * MIN, completedAt: T0 - 20 * MIN }),
            );
        const ci = async (items: RawItem[]) => {
            const p = (await views(await world(items))).find(
                (v) => v.route.kind === "page" && v.route.page === "ci" && v.route.range === "1h",
            )!.body as PageResponse;
            return p.members.find((m) => m.id === "ci.hangs")!;
        };
        expect((await ci([job(1)])).state).toBe("ok");
        expect((await ci(hangs(1))).state).toBe("warn");
        const red = await ci(hangs(2));
        expect(red).toMatchObject({
            state: "bad",
            value: { n: 2 },
            sla: { target: { op: "<=", n: 0 }, red: { op: ">=", n: 2 } },
        });
        expect(red.spark?.trend).toHaveLength(24);
        expect(red.spark?.ctx).toHaveLength(18);
        expect(red.spark?.breach).toContain("bad");

        // A stock in minutes, judged now, with the category naming it.
        const store = await world([obs("master.red_span_ms", 20 * MIN, T0 - 2 * MIN)]);
        const vs = await views(store);
        const master = (vs[0].body as StatusResponse).categories.find((c) => c.id === "master")!;
        expect(master.state).toBe("bad");
        expect(master.setBy).toMatchObject({ member: "master.red_now", state: "bad", value: { n: 20, unit: "min" } });
        // The member that set the color is sent as a full row, so the overview shows its number, target and trend.
        expect(master.headline.id).toBe("master.green_time");
        expect(master.driver).toMatchObject({ id: "master.red_now", state: "bad", value: { n: 20, unit: "min" } });
        expect(master.driver?.sla).toBeTruthy();
        expect(
            (vs[0].body as StatusResponse).episodes.some((e) => e.member === "master.red_now" && e.end === null),
        ).toBe(true);
    });

    it("an episode still open while its member cannot be judged now is not called ongoing", async () => {
        const store = await world([obs("master.red_span_ms", 20 * MIN, T0 - 2 * MIN)]);
        const ev = await evaluate(store, T0);
        const ongoing = (vs: View[]) =>
            (vs[0].body as StatusResponse).episodes.find((e) => e.member === "master.red_now" && e.end === null)!;
        expect(ongoing(await buildViews(store, T0, ev)).notJudgedNow).toBeUndefined();
        // The same open episode, with the member gray now (as after a source stops for under an hour).
        const gray = {
            ...ev,
            members: ev.members.map((m) =>
                m.id === "master.red_now" ? { ...m, state: "NO DATA" as const, judged: true } : m,
            ),
        };
        expect(ongoing(await buildViews(store, T0, gray)).notJudgedNow).toBe(true);
    });

    it("every payload has the keys, section ids and member ids of its fixture", async () => {
        // An open critical bug, so the Issues pages hold every section (the oldest table among them).
        const bug: IssueItem = {
            kind: "issue",
            id: "o/r#1",
            attempt: 1,
            repo: "o/r",
            number: 1,
            labels: ["bug", "priority:critical"],
            createdAt: T0 - 3 * DAY,
        };
        const vs = await views(await world([job(1), obs("pr.open", 4, T0 - MIN), bug]));
        expect(vs).toHaveLength(2 + 3 * 9 + 2 * 4 + 6);
        for (const v of vs) {
            const name = fixtureName(v);
            const fx = fixture(name);
            expect(keysOf(v.body), name).toEqual(keysOf(fx));
            if ("sections" in v.body) {
                const ids = (s: { id: string }[]) => s.map((x) => x.id).sort();
                expect(ids(v.body.sections), name).toEqual(ids(fx.sections as { id: string }[]));
                const mids = (m: { id: string }[]) => m.map((x) => x.id).sort();
                expect(mids(v.body.members), name).toEqual(mids(fx.members as { id: string }[]));
            }
            if ("section" in v.body) {
                expect(v.body.section.id).toBe((fx.section as { id: string }).id);
            }
            if (v.route.kind === "page" && v.route.page === "overview") {
                const o = v.body as OverviewResponse;
                expect(o.categories.map((c) => c.headline.id)).toEqual(
                    (fx.categories as { headline: { id: string } }[]).map((c) => c.headline.id),
                );
            }
        }
    });

    it("writes one gzipped item per view under viewKey, each under DynamoDB's 400 KB with a dense 24 h", async () => {
        const items: RawItem[] = [];
        for (let t = T0 - DAY; t < T0; t += 5 * MIN) {
            for (const m of [
                "master.red_ms",
                "pr.open",
                "ci.jobs_running",
                "ci.jobs_queued",
                "ci.longest_queued_ms",
                "flaky.blocked_prs",
            ]) {
                items.push(obs(m, (t / MIN) % 97, t + MIN));
            }
        }
        for (let i = 0; i < 600; i++) {
            const at = T0 - ((i * 7919) % 7) * DAY - ((i * 104729) % DAY);
            const run: ShardRunItem = {
                kind: "shard_run",
                id: `inv-${i}`,
                attempt: 1,
                source: "ci",
                variant: `shard-${i % 40}`,
                family: `family-${i % 12}`,
                bin: i % 2 === 0,
                full: i % 2 === 1,
                sha: "abc",
                outcome: "passed",
                startedAt: at - 600_000,
                endedAt: at,
                secs: 300 + (i % 400),
                files: [["a.test.ts", 3, 0, 0, 1000]],
            };
            items.push(run);
        }
        for (let i = 0; i < 1500; i++) {
            const test: TestItem = {
                kind: "test",
                id: `t-${i}`,
                attempt: 1,
                source: "ci",
                invocation: `inv-${i}`,
                family: `family-${i % 12}`,
                file: `packages/some/deep/path/file-${i % 300}.test.ts`,
                name: `a fairly long descriptive test name number ${i}`,
                outcome: "flaky",
                status: "fail",
                signature: "x",
                seenAt: T0 - ((i * 7919) % 6) * DAY - ((i * 104729) % DAY),
            };
            items.push(test);
        }
        const store = await world(items);
        const out = await writeViews(store, T0);
        expect(out.views).toBe(2 + 3 * 9 + 2 * 4 + 6);
        expect(out.largest.bytes).toBeLessThan(MAX_VIEW_BYTES);
        expect(viewKey({ kind: "page", page: "ci", range: "6h" })).toEqual({ pk: "PAGE#ci#6h", sk: "-" });
        const item = await store.get(
            viewKey({ kind: "section", page: "ci", section: "shards", range: "7d", runKind: "full" }),
        );
        expect(item?.pk).toBe("PAGE#ci/shards#7d#full");
        const shards = JSON.parse(gunzipSync(item!.gz as Uint8Array).toString("utf8")) as SectionResponse;
        expect(shards.section.kind).toBe("shards");
        const flaky = (await readViewJson(store, {
            kind: "section",
            page: "flaky",
            section: "hotspots",
            range: "28d",
        })) as SectionResponse;
        expect(flaky.section.kind).toBe("tree");
        const runners = (await readViewJson(store, { kind: "page", page: "runners", range: "24h" })) as PageResponse;
        expect(runners.sections[0]).toMatchObject({ kind: "jobs", step: "1h" });
    });

    it("CI and Releases show the rolling screenshot measures with their targets, gray until story-slices writes", async () => {
        const items = [
            obs("slices.set_age_ms", 2 * HOUR, T0 - DAY),
            obs("slices.set_age_ms", 8 * HOUR, T0 - 10 * MIN),
            obs("slices.idle_cap_share", 0.4, T0 - 10 * MIN),
            obs("slices.contended_min", 10, T0 - 2 * DAY),
            obs("slices.contended_min", 5, T0 - HOUR),
            obs("release.review_lag_ms", 2 * HOUR, T0 - 3 * HOUR),
            obs("release.review_lag_ms", 4 * HOUR, T0 - 2 * HOUR),
            obs("release.review_lag_ms", 30 * HOUR, T0 - HOUR),
            ...[1, 0, 0, 1].map((v, k) => obs("release.green_clean", v, T0 - (k + 1) * 6 * HOUR)),
            ...[1, 1, 1, 0].map((v, k) => obs("release.slot_unreviewed", v, T0 - (k + 1) * 6 * HOUR)),
            // Three promotions: release.yml's "Deploy the nightly site" passed (a called workflow's job is named
            // "<job> / <job>"); a skipped one and a ci.yml job of the same name are none (#5125).
            ...[1, 2, 3].map((k) =>
                job(900 + k, {
                    workflow: "release.yml",
                    name: k === 1 ? "Deploy the nightly site / Deploy the nightly site" : "Deploy the nightly site",
                    completedAt: T0 - k * DAY,
                }),
            ),
            job(905, { workflow: "release.yml", name: "Deploy the nightly site", conclusion: "skipped" }),
            job(906, { workflow: "ci.yml", name: "Deploy the nightly site", completedAt: T0 - DAY }),
        ];
        const member = async (fresh: string[], page: string, id: string) => {
            const vs = await views(await world(items, T0, fresh));
            const p = vs.find((v) => v.route.kind === "page" && v.route.page === page && v.route.range === "1h")!
                .body as PageResponse;
            return p.members.find((m) => m.id === id)!;
        };
        const live = [...LIVE, "story-slices"];
        expect(await member(LIVE, "ci", "ci.screenshot_set_age")).toMatchObject({ state: "notsetup", value: null });
        // 8 h is past its 6 h target: judged like any other member, so it reads WARNING.
        expect(await member(live, "ci", "ci.screenshot_set_age")).toMatchObject({
            state: "warn",
            value: { n: 8, unit: "h" },
            sla: { target: { op: "<=", n: 6, unit: "h" }, red: { op: ">", n: 12, unit: "h" } },
        });
        expect(await member(live, "ci", "ci.slice_idle_budget")).toMatchObject({ value: { n: 40, unit: "pct" } });
        expect(await member(live, "ci", "ci.slice_contended")).toMatchObject({ value: { n: 15, unit: "min" } });
        expect(await member(live, "releases", "releases.review_lag")).toMatchObject({ n: 3 });
        expect(await member(live, "releases", "releases.green_clean")).toMatchObject({
            value: { n: 50, unit: "pct" },
            n: 4,
        });
        expect(await member(live, "releases", "releases.slots_unreviewed")).toMatchObject({
            value: { n: 75, unit: "pct" },
        });
        const promotions = await member(live, "releases", "releases.nightly_promotions");
        expect(promotions.value).toMatchObject({ n: 0.43 });
    });

    it("Lanes red at 0 that is red for a held candidate says what holds it (#5125)", async () => {
        const member = async (items: RawItem[], id: string) => {
            const vs = await views(await world(items));
            const p = vs.find((v) => v.route.kind === "page" && v.route.page === "releases" && v.route.range === "1h")!
                .body as PageResponse;
            return p.members.find((m) => m.id === id)!;
        };
        const at = T0 - 5 * MIN;
        const quiet = [obs("release.lanes_red", 0, at), obs("release.hold_open_ms", 0, at)];
        const held = await member(
            [obs("release.lanes_red", 0, at), obs("release.hold_open_ms", 9 * HOUR, at)],
            "releases.lanes_red",
        );
        expect(held).toMatchObject({ state: "bad", note: { code: "releases.held.note", params: { h: 9 } } });
        // A green-images hold waiting on the screenshot review is its own member, never "lanes red" at 0 (#5294).
        const waiting = [...quiet, obs("release.review_wait_ms", 7 * HOUR, at), obs("release.review_issue", 5065, at)];
        expect((await member(waiting, "releases.lanes_red")).state).toBe("ok");
        expect(await member(waiting, "releases.review_wait")).toMatchObject({
            state: "bad",
            value: { n: 7, unit: "h" },
            note: { code: "releases.review_wait.note", params: { h: 7, issue: 5065 } },
        });
        const ok = await member([...quiet, obs("release.review_wait_ms", HOUR, at)], "releases.review_wait");
        expect(ok.state).toBe("ok");
        expect(ok.note).toBeUndefined();
    });

    it("Flaky shows every flaky source: CI detections, the quarantine list, the stress run and the rerun rate", async () => {
        const store = await world([]);
        await writeViews(store, T0);
        const page = (await readViewJson(store, { kind: "page", page: "flaky", range: "1h" })) as PageResponse;
        expect(page.sections.map((s) => s.id)).toEqual(expect.arrayContaining(["hotspots", "quarantine", "stress"]));
        expect(page.members.map((m) => m.id)).toEqual(
            expect.arrayContaining(["flaky.flake_rate", "ci.reruns", "data-sources.stress_run"]),
        );
        // The stress run is judged here, on one page only: Data sources lists data sources.
        const ds = (await readViewJson(store, { kind: "page", page: "data-sources", range: "1h" })) as PageResponse;
        expect(ds.members.map((m) => m.id)).not.toContain("data-sources.stress_run");
        expect(ds.sections.map((s) => s.id)).not.toContain("stress");
    });

    it("Local runs: an informational page is IDLE, and a posted backlog fills the 24 h trend", async () => {
        const run = (id: string, at: number): RawItem => ({
            kind: "local_run",
            id,
            attempt: 1,
            what: "gate",
            outcome: "passed",
            startedAt: at - 10 * MIN,
            endedAt: at,
        });
        const items = [run("a", T0 - 20 * HOUR), run("b", T0 - 10 * HOUR), run("c", T0 - 30 * MIN)];
        const store = await world([]);
        await putRaw(store, items, T0);
        await recordSource(store, "local", T0, { ok: true }, oldestAt(items));
        await recompute(store, T0);
        const page = pages(await views(store)).find((p) => p.page === "local-runs" && p.range === "24h");
        expect(page?.state).toBe("idle");
        const m = page?.members.find((x) => x.id === "local-runs.local_vs_ci");
        expect(m?.state).toBe("info");
        // One point per hour with a run: the backlog's hours (20 h and 10 h ago) are history, not "no history".
        const points = (m?.spark?.trend ?? []).flatMap((v, i) => (v === null ? [] : [i]));
        expect(points).toEqual([3, 13, 22]);
    });

    it("a 7-day member past its red line sets its category's color and reads FAILING on its row", async () => {
        const store = new MemoryStore();
        const ev = await evaluate(store, T0);
        const gc = ev.members.find((m) => m.id === "release.green_clean")!;
        Object.assign(gc, { state: "FAILING", value: 0.17, judged: true, excess: 0.3 });
        ev.categories = SLAS.categories.map((c) => categoryOf(c, ev.members));
        const vs = await buildViews(store, T0, ev);
        const status = vs[0].body as StatusResponse;
        const releases = status.categories.find((c) => c.id === "releases")!;
        // A block is never OK while a row under it is past its red line.
        expect(releases.state).toBe("bad");
        expect(releases.setBy).toMatchObject({ member: "releases.green_clean", state: "bad" });
        const page = pages(vs).find((p) => p.page === "releases" && p.range === "1h")!;
        expect(page.state).toBe("bad");
        expect(page.members.find((m) => m.id === "releases.green_clean")).toMatchObject({ state: "bad", window: "7d" });
    });

    it("says a 7-day member within its target is, so its row reads OK rather than blank", async () => {
        const store = new MemoryStore();
        const ev = await evaluate(store, T0);
        const su = ev.members.find((m) => m.id === "release.slots_unreviewed")!;
        Object.assign(su, { state: "OK", value: 0.1, judged: true });
        const page = pages(await buildViews(store, T0, ev)).find((p) => p.page === "releases" && p.range === "1h")!;
        expect(page.members.find((m) => m.id === "releases.slots_unreviewed")).toMatchObject({ state: "ok" });
    });

    it("a money line's target is its projection and its red line what is spent, never one comparison", async () => {
        const vs = await views(new MemoryStore());
        const costs = pages(vs).find((p) => p.page === "costs")!;
        const t4 = costs.members.find((m) => m.id === "costs.t4")!;
        expect(t4.sla?.target).toMatchObject({ code: "sla.projected_within", params: { usd: expect.any(Number) } });
        expect(t4.sla?.red).toMatchObject({ code: "sla.spent_over" });
        // AWS is judged on what is spent, not a projection.
        expect(costs.members.find((m) => m.id === "costs.aws")!.sla?.target).toMatchObject({ op: "<=" });
    });

    it("a source that writes on time says OK in its state cell, never a blank", async () => {
        const vs = await views(await world([job(1)]));
        const ds = pages(vs).find((p) => p.page === "data-sources" && p.range === "1h")!;
        const sources = ds.sections.find((x) => x.id === "sources");
        if (sources?.kind !== "table") {
            throw new Error(String(sources?.kind));
        }
        const collector = sources.rows.find((r) => JSON.stringify(r.cells.source).includes("source.collector"));
        expect(collector?.cells.state).toEqual({ t: "state", state: "ok" });
    });

    it("a rolling screenshot cap is read now, not over 7 days", async () => {
        const store = new MemoryStore();
        const ev = await evaluate(store, T0);
        Object.assign(
            ev.members.find((m) => m.id === "slices.idle_hour_budget")!,
            { state: "OK", value: 0.5 },
        );
        const ci = pages(await buildViews(store, T0, ev)).find((p) => p.page === "ci" && p.range === "1h")!;
        expect(ci.members.find((m) => m.id === "ci.slice_idle_hour_budget")?.window).toBe("now");
        expect(ci.members.find((m) => m.id === "ci.runner_minutes")?.window).toBe("7d");
    });

    it("names the pull requests behind a PR count, and the chronic jobs with no issue that turn CI red", async () => {
        const store = new MemoryStore();
        await setCursor(store, "pr-stocks", JSON.stringify({ oldest: 1234, greenStuck: [], armedLong: [7, 8] }), T0);
        await setCursor(store, "flaky-no-issue", JSON.stringify(["a.test.ts > flips"]), T0);
        await setCursor(
            store,
            "flaky-blocked",
            JSON.stringify([{ pr: 41, tests: ["a.test.ts > flips", "b.test.ts > flops"] }]),
            T0,
        );
        const ev = await evaluate(store, T0);
        const set = (id: string, v: Partial<(typeof ev.members)[number]>) =>
            Object.assign(
                ev.members.find((m) => m.id === id)!,
                { state: "WARNING", judged: true, ...v },
            );
        set("pr.oldest_open", { value: 60 * HOUR });
        set("pr.automerge_armed_long", { value: 2 });
        set("pr.automerge_green_stuck", { value: 0, state: "OK" });
        set("ci.chronic_jobs", { value: 3, state: "FAILING", facts: { "ci.chronic_no_issue": 1 } });
        set("flaky.no_issue", { value: 1 });
        set("flaky.blocked", { value: 1, state: "FAILING" });
        set("flaky.net_new", { value: -1, state: "OK", facts: { "flaky.net_added": 2, "flaky.net_resolved": 3 } });
        const vs = await buildViews(store, T0, ev);
        const row = (page: string, id: string) =>
            pages(vs)
                .find((p) => p.page === page && p.range === "1h")!
                .members.find((m) => m.id === id)!;
        expect(row("pull-requests", "pull-requests.oldest_open").note).toEqual({
            code: "note.oldest_pr",
            params: { pr: 1234, h: 60 },
        });
        expect(row("pull-requests", "pull-requests.automerge_armed_long").note).toEqual({
            code: "note.prs",
            params: { prs: [7, 8] },
        });
        expect(row("pull-requests", "pull-requests.automerge_green_stuck").note).toBeUndefined();
        expect(row("ci", "ci.chronic_jobs").note).toEqual({ code: "note.chronic_no_issue", params: { n: 1 } });
        expect(row("flaky", "flaky.net_new").note).toEqual({
            code: "flaky.net_new.note",
            params: { added: 2, resolved: 3 },
        });
        // #8795: the row names the tests it counts
        expect(row("flaky", "flaky.no_issue").note).toEqual({
            code: "note.flaky_no_issue",
            params: { tests: ["a.test.ts > flips"] },
        });
        // #12051: the row names the pull requests it counts and the flaky tests holding each
        expect(row("flaky", "flaky.blocked").note).toEqual({
            code: "note.flaky_blocked",
            params: { prs: [41, 41], tests: ["a.test.ts > flips", "b.test.ts > flops"] },
        });
    });

    it("a page's state names only members the page shows", async () => {
        for (const store of [new MemoryStore(), await world([], T0, ["collector"])]) {
            for (const p of pages(await views(store))) {
                const ids = p.members.map((m) => m.id);
                for (const r of [...(p.setBy ? [p.setBy] : []), ...p.others]) {
                    expect(ids, `${p.page} ${p.range} names ${r.member}`).toContain(r.member);
                }
            }
        }
    });
});
