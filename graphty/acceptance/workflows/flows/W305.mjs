/**
 * W305 Filter and Play a Case with a Time Bar: a timed case network on a map, read through the
 * Timeline. Prepared: the actor and event tables loaded with their roles, the events' time declared,
 * the Map layout at the actors' lat / lon, a one-day sliding window on 2024-03-03 that hides what lies
 * outside, p01 selected, edges widthed by amount and the camera saved. The walk opens the Timeline,
 * hovers its bars, reads p01's "Selection over time" line, steps the window forward one day and shows
 * the legend. Periodicity views and one edge per pair with a count are missing in the app.
 *
 * The time window never hides anything from session.visibility (common.json, move-the-timeline-window),
 * so "the visible edges are that day's 8 rows" is read as the events inside the window.
 *
 * Data: fixtures/events.csv (64 timed events between p01..p08, 8 a day from 2024-03-01; each day p01
 * has 2 events) and fixtures/event-actors.csv (the plan's actors.csv: that name holds another table
 * in fixtures/).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W305.
 */
import assert from "node:assert/strict";

import { declareLocation, legendNames, mapLayout, selectNodes, showLegend } from "../prepare-analysis.mjs";
import { bindStyle, csvRows, loadTables } from "../prepare-data.mjs";
import { canvasTool } from "../steps.mjs";

const EVENTS = csvRows("events.csv");
const DAY = 86_400_000;

// every node's position before the walk, read at the end of the prepare
let before = null;

/**
 * The events inside the current window, as row numbers of events.csv.
 * @param g the readers
 * @returns the row numbers, sorted
 */
async function rowsInside(g) {
    const { from, to } = await g.session((s) => ({ from: Number(s.time.current.from), to: Number(s.time.current.to) }));
    return EVENTS.flatMap((e, i) => (Date.parse(e.time) >= from && Date.parse(e.time) < to ? [i] : []));
}

export default {
    id: "W305",
    name: "Filter and Play a Case with a Time Bar",
    data: "fixtures/event-actors.csv (8 actors with lat / lon) and fixtures/events.csv (64 timed events), directed",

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
        await declareLocation(p);
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [8, 64]);
        await p.session(async (s) => {
            await s.time.setField({ edges: { start: "data.time" } }, { asDates: true });
        });
        await mapLayout(p);
        await p.session(async (s) => {
            await s.time.setSettings({ step: "day", mode: "sliding", outside: "hide" });
            await s.time.window({ from: "2024-03-03T00:00:00Z", to: "2024-03-04T00:00:00Z" });
        });
        await selectNodes(p, ["p01"]);
        await bindStyle(p, "edge.width", "amount");
        await p.session(async (s) => {
            await s.views.save([{ name: "Window 2024-03-03" }]);
        });
        before = await p.session((s) =>
            Object.fromEntries(s.data.nodes().map((n) => [n.id, Object.values(s.positions.get(n.id))])),
        );
    },

    async walk(u) {
        const dock = u.page.getByRole("region", { name: "Timeline" });
        await u.step("3. Read the event histogram to find busy periods", async () => {
            // the canvas toolbar's Timeline (T), pressed unless the dock is open
            const timeline = canvasTool(u, "Timeline");
            if ((await timeline.getAttribute("aria-pressed")) !== "true") await u.click(timeline);
            await dock.waitFor();
            // the window's body sits over 2024-03-03's bars; the bar under the pointer names its count.
            // The bars' width is graphty-element's step for the dock's width (an hour here, not the
            // window's day), so the count is checked bar by bar against graphty-element below.
            // The chart's hover label is Mantine's Tooltip.Floating (ChartTooltip in
            // graphty/src/workspace/time/TimeDock.tsx), which has no tooltip role, so it is found by
            // its Mantine static class (mantine-TooltipFloating-tooltip, not Tooltip's
            // mantine-Tooltip-tooltip); it is drawn outside the dock, so the dock's table of the same
            // words cannot stand in for it.
            await u.page.getByTestId("histogram-brush-body").hover();
            await u.page
                .locator(".mantine-TooltipFloating-tooltip")
                .filter({ hasText: /^Mar 3, 2024.*: \d+ edges?\b/ })
                .waitFor();
        });
        await u.step("7. See when the selected entity was active", async () => {
            await dock.getByRole("img", { name: "Selection over time" }).waitFor();
            await dock.getByText("Selection", { exact: true }).waitFor();
        });
        await u.step("12. Sync the map with the time window", () =>
            u.click(dock.getByRole("button", { name: "Step forward" })),
        );
        await u.step("13. Show the legend", () => showLegend(u));
    },

    checks: {
        "each bar's count equals graphty-element's bin at the same step: 64 in all, 8 a day": async (g) => {
            const rows = g.page.getByRole("region", { name: "Timeline" }).getByRole("row");
            const shown = (await rows.allInnerTexts()).map((t) => t.split(/\t|\n/).map((x) => x.trim()));
            const counts = shown.map((cells) => Number(cells.at(-1).replaceAll(",", "")));
            // the dock asks graphty-element for at most as many bins as fit its width; asked for as
            // many as it drew, graphty-element picks the same step
            const { bins, days } = await g.session(
                (s, n) => ({
                    bins: s.time.bins({ maxCount: n, scope: "all" }).map((b) => b.edges),
                    days: s.time.bins({ step: "day" }).map((b) => b.edges),
                }),
                counts.length,
            );
            assert.deepEqual(days, [8, 8, 8, 8, 8, 8, 8, 8]);
            assert.deepEqual(counts, bins, JSON.stringify(shown));
            assert.equal(
                counts.reduce((a, b) => a + b, 0),
                64,
            );
        },
        "p01's line counts 2 of each day's events, as graphty-element counts them, bar by bar": async (g) => {
            const rows = await g.page.getByRole("region", { name: "Timeline" }).getByRole("row").allInnerTexts();
            const selected = rows.map((r) => Number(/\b(\d+) selected\b/.exec(r)?.[1]));
            const { days, bars } = await g.session(
                (s, n) => ({
                    days: s.time.bins({ step: "day", of: { nodes: ["p01"], incident: true } }).map((b) => b.edges),
                    bars: s.time.bins({ maxCount: n, of: { nodes: ["p01"], incident: true } }).map((b) => b.edges),
                }),
                rows.length,
            );
            assert.deepEqual(days, [2, 2, 2, 2, 2, 2, 2, 2]);
            assert.deepEqual(selected, bars, JSON.stringify(rows));
        },
        "the window moved to 2024-03-04, and holds that day's 8 events": async (g) => {
            const w = await g.session((s) => [
                Number(s.time.current.from),
                Number(s.time.current.to),
                s.time.inside?.edges,
            ]);
            assert.deepEqual(w, [Date.parse("2024-03-04T00:00:00Z"), Date.parse("2024-03-04T00:00:00Z") + DAY, 8]);
            assert.deepEqual(await rowsInside(g), [24, 25, 26, 27, 28, 29, 30, 31]);
        },
        "every node keeps its map position across the step": async (g) => {
            const at = await g.session((s) =>
                Object.fromEntries(s.data.nodes().map((n) => [n.id, Object.values(s.positions.get(n.id))])),
            );
            for (const id of Object.keys(before))
                before[id].forEach((v, i) => assert.ok(Math.abs(v - at[id][i]) <= 1e-6 * Math.max(1, Math.abs(v)), id));
        },
        "the legend shows edge width by amount": async (g) => {
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => `${b.channel} ${JSON.stringify(b.field?.path ?? null)}`),
            );
            assert.ok(
                blocks.some((b) => b.startsWith("edge.width") && b.includes("amount")),
                JSON.stringify(blocks),
            );
            await legendNames(g, ["amount"]);
        },
        "the 'Window 2024-03-03' view is kept and p01 stays selected": async (g) =>
            assert.deepEqual(
                await g.session((s) => [s.views.has("Window 2024-03-03"), s.selection.nodes.map(String)]),
                [true, ["p01"]],
            ),
    },

    pending: [
        {
            step: 8,
            action: "Show periodicity (hour-of-day, day-of-week) views",
            reason: "periodicity-views (missing): no periodicity chart in the app or graphty-element",
        },
        {
            step: 9,
            action: "Aggregate parallel events between a pair into one edge with a count",
            reason: "edge-merge-policy (partial): 'Edges: Per pair' exists only on the join card of a second edge source (source-steps experiment, graphty/src/workspace/source-steps/joinCards.ts); one loaded event table cannot be collapsed to one edge per pair with a count",
        },
    ],
    knownBugs: [],
};
