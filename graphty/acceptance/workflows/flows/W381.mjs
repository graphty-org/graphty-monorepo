/**
 * W381 Commuting Flows from LEHD LODES: commuting flows between 12 places on a map, only those of
 * 5 or more shown, width by count and place size by families served. The walk shows the legend.
 * Rolling places up into larger areas (collapse by a column) is missing: only the AI assistant can
 * collapse groups.
 *
 * Data: fixtures/od-flows.csv (From from, To to, Weight trips) with the design studio's
 * pantries.csv (Key id), directed; P13 left out, the repeated P03 -> P10 row merged.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W381.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import { declareLocation, mapLayout } from "../prepare-analysis.mjs";
import { card, looks } from "../fixtures/process-map-state.mjs";
import {
    binding,
    layoutNow,
    legendByKey,
    legendLists,
    openFlows,
    unplaced,
} from "../fixtures/survey-flow-genetics-state.mjs";

export default {
    id: "W381",
    name: "Commuting Flows from LEHD LODES",
    data: "fixtures/od-flows.csv (From from, To to, Weight trips) with design/ui/studio/tool/files/pantries.csv (Key id), directed, unknown ends left out: 12 places, 17 flows after the repeated row is merged",

    async prepare(p) {
        await openFlows(p);
        await card(p, "Commutes of 5 or more", "edges", [
            { op: "keep", rule: { kind: "range", attribute: "data.trips", min: 5 } },
        ]);
        await declareLocation(p);
        await mapLayout(p);
        await bindStyle(p, "edge.width", "trips");
        await bindStyle(p, "node.size", "families");
    },

    async walk(u) {
        await u.step("2. Show the legend (L)", () => legendByKey(u));
    },

    checks: {
        "the Legend lists the trips width scale and the families size scale": async (g) =>
            legendLists(
                g,
                [],
                [
                    ["edge.width", "trips"],
                    ["node.size", "families"],
                ],
            ),
        "the graph is directed and only flows of 5 or more are shown": async (g) => {
            const r = await g.session((s) => ({
                directed: s.config.data.directed,
                trips: s.data.edges({ scope: "visible" }).map((e) => Number(e.trips)),
                all: s.data.edges().filter((e) => Number(e.trips) >= 5).length,
            }));
            assert.equal(r.directed, true);
            assert.ok(r.trips.length > 0 && r.trips.every((t) => t >= 5), JSON.stringify(r.trips));
            assert.equal(r.trips.length, r.all);
        },
        "the map placed all 12 places": async (g) => {
            assert.equal((await layoutNow(g)).id, "location-map");
            assert.deepEqual(await unplaced(g), []);
        },
        "width binds trips; size binds families, larger for more": async (g) => {
            assert.match(JSON.stringify((await binding(g, "edge.width"))?.by), /trips/);
            assert.match(JSON.stringify((await binding(g, "node.size"))?.by), /families/);
            const size = await looks(g, "node", "node.size");
            assert.ok(size.P05 > size.P09, `P05 (210) ${size.P05}, P09 (40) ${size.P09}`);
        },
    },

    pending: [
        {
            step: 1,
            action: "Roll census blocks into tracts up into one node per group, summing edges",
            reason: "spatial-aggregation (partial): only the AI assistant can collapse groups",
        },
    ],
    knownBugs: [],
};
