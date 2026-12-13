/**
 * W307 Per-Window Metrics and Animation from an Event Log: Degree and Clustering coefficient over a
 * growing time window, restricted to the buyers. Prepared: the actor and event tables loaded with
 * their roles, the events' time declared, a one-day window on 2024-03-01 in Grow mode, a "Buyers"
 * card, a seeded ForceAtlas2 layout, Degree and Clustering coefficient. The walk opens the Timeline,
 * sets 'When window moves' to Rerun and steps forward twice. A tidy per-window CSV, reachability in
 * event order, small multiples and video export are missing in the app.
 *
 * Data: fixtures/events.csv (64 timed events between p01..p08, 8 a day from 2024-03-01) and
 * fixtures/event-actors.csv (the plan's actors.csv: that name holds another table in fixtures/); the
 * buyers are p01..p04.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W307.
 */
import assert from "node:assert/strict";

import { runFor } from "../prepare-analysis.mjs";
import { applyLayout, csvRows, loadTables } from "../prepare-data.mjs";
import { canvasTool } from "../steps.mjs";

const BUYERS = ["p01", "p02", "p03", "p04"];

/**
 * Each buyer's events with another buyer before an instant, worked out from the fixture.
 * @param before the instant
 * @returns buyer to count
 */
function buyerDegrees(before) {
    const out = Object.fromEntries(BUYERS.map((id) => [id, 0]));
    for (const e of csvRows("events.csv"))
        if (Date.parse(e.time) < before && BUYERS.includes(e.source) && BUYERS.includes(e.target)) {
            out[e.source] += 1;
            out[e.target] += 1;
        }
    return out;
}

export default {
    id: "W307",
    name: "Per-Window Metrics and Animation from an Event Log",
    data: "fixtures/event-actors.csv (8 actors, 4 buyers) and fixtures/events.csv (64 timed events), directed",

    async prepare(p) {
        await loadTables(p, {
            nodes: "event-actors.csv",
            edges: "events.csv",
            roles: {
                nodes: { key: "id", label: "name" },
                edges: { source: "source", target: "target", time: "time", weight: "amount" },
            },
            directed: true,
        });
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [8, 64]);
        await p.session(async (s) => {
            await s.time.setField({ edges: { start: "data.time" } }, { asDates: true });
            await s.time.setSettings({ step: "day", mode: "cumulative" });
            await s.time.window({ from: "2024-03-01T00:00:00Z", to: "2024-03-02T00:00:00Z" });
            await s.visibility.addCondition({
                effect: "keep",
                name: "Buyers",
                rule: { kind: "categories", attribute: "data.role", values: ["buyer"] },
            });
        });
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        await runFor(p, "degree", "Degree");
        await runFor(p, "clustering-coefficient", "Clustering coefficient");
    },

    async walk(u) {
        const dock = u.page.getByRole("region", { name: "Timeline" });
        await u.step("8. Make Degree and Clustering coefficient rerun for every window", async () => {
            // the canvas toolbar's Timeline (T), pressed unless the dock is open
            const timeline = canvasTool(u, "Timeline");
            if ((await timeline.getAttribute("aria-pressed")) !== "true") await u.click(timeline);
            await dock.waitFor();
            await u.click(dock.getByRole("button", { name: "Timeline settings" }));
            await u.page.getByText("Rerun", { exact: true }).click();
            await u.key("Escape");
            await u.click(dock.getByRole("button", { name: "Step forward" }));
        });
        await u.step("9. Play the window forward one more step and re-check", () =>
            u.click(dock.getByRole("button", { name: "Step forward" })),
        );
    },

    checks: {
        "the results policy is Rerun and the window grew to 2024-03-01 up to 2024-03-04": async (g) => {
            const t = await g.session((s) => [
                s.time.settings.results,
                s.time.settings.mode,
                Number(s.time.current.from),
                Number(s.time.current.to),
            ]);
            assert.deepEqual(t, [
                "rerun",
                "cumulative",
                Date.parse("2024-03-01T00:00:00Z"),
                Date.parse("2024-03-04T00:00:00Z"),
            ]);
        },
        "both runs reran for the window and are not stale": async (g) => {
            const runs = await g.session((s) =>
                ["degree", "clustering-coefficient"].map((key) => {
                    const run = s.runs.list().findLast((r) => r.algorithm === key);
                    return [run.status, run.stale ?? null, Number(run.record?.scope?.live?.visible?.window?.to)];
                }),
            );
            const to = Date.parse("2024-03-04T00:00:00Z");
            assert.deepEqual(runs, [
                ["succeeded", null, to],
                ["succeeded", null, to],
            ]);
        },
        "each buyer's degree equals its events with other buyers in the window (it only grows)": async (g) => {
            const { degrees, windowed } = await g.session((s, ids) => {
                const run = s.runs.list().findLast((r) => r.algorithm === "degree");
                const path = s.results.path(run.id);
                return {
                    degrees: Object.fromEntries(ids.map((id) => [id, s.styles.valueAt({ node: id }, path)])),
                    windowed: run.caveats?.windowScope ?? null,
                };
            }, BUYERS);
            // on this data the window's buyer degrees (distinct neighbors) equal the whole graph's,
            // so this check cannot tell a windowed run from a whole-graph one; the next check can
            assert.equal(windowed, true, "the run's caveats say the time window narrowed it");
            const now = buyerDegrees(Date.parse("2024-03-04T00:00:00Z"));
            assert.deepEqual(degrees, now);
            const earlier = buyerDegrees(Date.parse("2024-03-03T00:00:00Z"));
            for (const id of BUYERS) assert.ok(now[id] >= earlier[id], id);
        },
        "the window's buyer-to-buyer events are what the runs' visible scope holds: 6, not the graph's 12": async (
            g,
        ) => {
            const to = Date.parse("2024-03-04T00:00:00Z");
            const inWindow = csvRows("events.csv").filter(
                (e) => Date.parse(e.time) < to && BUYERS.includes(e.source) && BUYERS.includes(e.target),
            ).length;
            assert.equal(inWindow, 6, "the fixture's buyer-to-buyer events from 2024-03-01 up to 2024-03-04");
            assert.equal(await g.session((s) => s.data.statistics({ scope: "visible" }).edgeCount), inWindow);
        },
        "the Degree run's record names its algorithm and params (the methods text)": async (g) => {
            const record = await g.session((s) => {
                const run = s.runs.list().findLast((r) => r.algorithm === "degree");
                return { algorithm: run.record?.algorithm, params: run.record?.params !== undefined };
            });
            assert.deepEqual(record, { algorithm: "degree", params: true });
        },
    },

    pending: [
        {
            step: 10,
            action: "Export one row of metrics per window as a tidy CSV",
            reason: "per-window-metrics (partial): results rerun per window but no export collects them across all windows",
        },
        {
            step: 11,
            action: "Find who could reach whom in event order",
            reason: "time-respecting-paths (partial): the path's edges have increasing timestamps",
        },
        {
            step: 12,
            action: "Small multiples: one panel per window",
            reason: "network-collection-small-multiples (missing): no small-multiple view or export",
        },
        {
            step: 13,
            action: "Export the animation as video",
            reason: "playback-video-export (missing): timeline playback cannot be recorded",
        },
    ],
    knownBugs: [
        {
            // an algorithm run's caveats never carry windowScope (or filterScope): only the visibility
            // filter's own run sets them (VisibilityApi caveatsFor); null, not false, is that gap
            check: "each buyer's degree equals its events with other buyers in the window (it only grows)",
            bug: 11469,
        },
        {
            check: "the window's buyer-to-buyer events are what the runs' visible scope holds: 6, not the graph's 12",
            bug: 11098,
        },
    ],
};
