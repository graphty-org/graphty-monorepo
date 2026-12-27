/**
 * W382 Phone-Derived Hourly Mobility to an Animated, Clustered Flow Map: hourly flows between 12
 * places on a map, each flow's hour as the edges' time, width by count, each place's name as its
 * tooltip and a saved "Morning flows" camera. The walk opens the Timeline and steps the window
 * forward one step, then finds P01 (the Find box centers it) and rests the real pointer on it to
 * read its name: a point read in the prepare is stale once the Timeline dock shrinks the drawing. Aggregating a very large
 * source and zoom-dependent clustering are missing.
 *
 * Where this differs from the plan: it checks the visible edges after the step, but a time window
 * never hides anything (graphty-element's VisibilityApi; common.json, move-the-timeline-window):
 * the check reads what the window holds (session.time.inside).
 *
 * Data: fixtures/od-flows.csv (From from, To to, Weight trips, hour 08:00 to 11:00) with the
 * design studio's pantries.csv (Key id), directed, unknown ends left out (the repeated row stays:
 * the plan fixes no issue here).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W382.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import { declareLocation, mapLayout } from "../prepare-analysis.mjs";
import { canvasTool, centerNode, hoverCanvasCenter } from "../steps.mjs";
import { listenForHovers, tooltip } from "../fixtures/process-map-state.mjs";
import { layoutNow, openFlows, unplaced } from "../fixtures/survey-flow-genetics-state.mjs";

let windowBefore = null;

export default {
    id: "W382",
    name: "Phone-Derived Hourly Mobility to an Animated, Clustered Flow Map",
    data: "fixtures/od-flows.csv (From from, To to, Weight trips, Time hour) with design/ui/studio/tool/files/pantries.csv (Key id), directed, unknown ends left out: 12 places, 18 flows",

    async prepare(p) {
        await openFlows(p, false);
        await declareLocation(p);
        await p.session((s) => s.time.setField({ edges: { start: "data.hour" } }, { asDates: true }));
        await mapLayout(p);
        await bindStyle(p, "edge.width", "trips");
        await tooltip(p, "node", ["site"]);
        await p.session((s) => s.views.save([{ name: "Morning flows" }]));
        await listenForHovers(p);
        windowBefore = await p.session(
            (s) => s.time.current && [Number(s.time.current.from), Number(s.time.current.to)],
        );
    },

    async walk(u) {
        await u.step("3. Open the Timeline (T) and step the window forward one hour", async () => {
            const dock = u.page.getByRole("region", { name: "Timeline" });
            if (!(await dock.isVisible())) await u.click(canvasTool(u, "Timeline"));
            await u.click(dock.getByRole("button", { name: "Step forward" }));
        });
        await u.step("4. Rest the real pointer on node P01 to read its tooltip", async () => {
            await centerNode(u, "P01");
            await hoverCanvasCenter(u);
        });
    },

    checks: {
        "the window moved forward and is narrower than the whole day": async (g) => {
            const r = await g.session((s) => ({
                field: JSON.stringify(s.time.field ?? null),
                now: s.time.current && [Number(s.time.current.from), Number(s.time.current.to)],
                atStart: s.time.atStart,
                first: Math.min(...s.data.edges().map((e) => s.time.parse(String(e.hour)))),
                day: [s.time.parse("2026-01-05T00:00"), s.time.parse("2026-01-06T00:00")],
            }));
            assert.match(r.field, /hour/);
            assert.ok(r.now, "a window is set");
            if (windowBefore) {
                // a window was open before the walk: the step moved it later
                assert.ok(r.now[0] > windowBefore[0], `${r.now} after ${windowBefore}`);
            } else {
                // no window before the walk: a step forward opens the first window
                assert.equal(r.atStart, true, JSON.stringify(r));
                assert.ok(r.now[0] <= r.first && r.first < r.now[1], `the first hour is in ${JSON.stringify(r)}`);
            }
            assert.ok(r.now[1] - r.now[0] < r.day[1] - r.day[0], JSON.stringify(r));
        },
        "the window holds the flows whose hour is in it": async (g) => {
            const r = await g.session((s) => {
                const { from, to } = s.time.current;
                const inside = (e) => {
                    const t = s.time.parse(String(e.hour));
                    return t >= Number(from) && t < Number(to);
                };
                return { held: s.time.inside?.edges, inside: s.data.edges().filter((e) => inside(e)).length };
            });
            assert.ok(r.inside > 0 && r.inside < 18, JSON.stringify(r));
            assert.equal(r.held, r.inside);
        },
        "resting on P01 shows 'Central Warehouse' and P01 is the hovered node": async (g) => {
            const r = await g.session((s) => ({ heard: globalThis.heardHovers ?? [], hovered: s.selection.hovered }));
            const hover = r.heard.find((h) => h.kind === "node" && h.id === "P01");
            assert.ok(hover, JSON.stringify(r.heard));
            assert.ok(String(hover.tooltip).includes("Central Warehouse"), hover.tooltip);
            assert.equal(String(r.hovered), "P01");
        },
        "the map placed every place and 'Morning flows' is saved": async (g) => {
            assert.equal((await layoutNow(g)).id, "location-map");
            assert.deepEqual(await unplaced(g), []);
            assert.equal(await g.session((s) => s.views.has("Morning flows")), true);
        },
    },

    pending: [
        {
            step: 1,
            action: "Query and aggregate a very large OD table (millions of rows) into daily or hourly flows",
            reason: "large-source-aggregation (missing): capability large-source-aggregation is missing in the app",
        },
        {
            step: 2,
            action: "Cluster places on the map so clusters split as the user zooms",
            reason: "flow-clutter-control (missing): no zoom-dependent clustering",
        },
    ],
    knownBugs: [],
};
