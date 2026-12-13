/**
 * W386 Desire Lines and Corridor Demand: the busiest corridors out of one place: flows of 8 or
 * more around P01 on a map, width by count, the "Top corridors" card kept as a switchable filter.
 * The walk shows the legend. Merging A to B and B to A into one two-way line is missing.
 *
 * Data: fixtures/od-flows.csv (From from, To to, Weight trips) with the design studio's
 * pantries.csv (Key id), directed; P13 left out, the repeated P03 -> P10 row merged.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W386.
 */
import assert from "node:assert/strict";

import { bindStyle, hideSelfLoops } from "../prepare-data.mjs";
import { declareLocation, mapLayout } from "../prepare-analysis.mjs";
import { card } from "../fixtures/process-map-state.mjs";
import { binding, legendByKey, legendLists, openFlows, shownPairs } from "../fixtures/survey-flow-genetics-state.mjs";

export default {
    id: "W386",
    name: "Desire Lines and Corridor Demand",
    data: "fixtures/od-flows.csv (From from, To to, Weight trips) with design/ui/studio/tool/files/pantries.csv (Key id), directed, unknown ends left out: 12 places, 17 flows after the repeated row is merged",

    async prepare(p) {
        await openFlows(p);
        await hideSelfLoops(p, "No self-flows");
        await declareLocation(p);
        await mapLayout(p);
        await card(p, "Top corridors", "edges", [
            { op: "keep", rule: { kind: "range", attribute: "data.trips", min: 8 } },
        ]);
        await bindStyle(p, "edge.width", "trips");
        await p.session((s) =>
            s.visibility.addCondition({
                effect: "keep",
                name: "Around P01",
                rule: { kind: "neighborhood", seeds: ["P01"], depth: 1 },
            }),
        );
    },

    async walk(u) {
        await u.step("2. Show the legend (L)", () => legendByKey(u));
    },

    checks: {
        "the Legend lists the trips width scale": async (g) => legendLists(g, [], [["edge.width", "trips"]]),
        "the shown corridors are P01's six flows of 8 or more": async (g) =>
            assert.deepEqual(await shownPairs(g), ["P01>P02", "P01>P03", "P01>P05", "P01>P06", "P01>P07", "P01>P08"]),
        "the Top corridors card is listed and on": async (g) =>
            assert.equal(
                await g.session((s) => s.visibility.conditions.find((c) => c.name === "Top corridors")?.on),
                true,
            ),
        "width binds trips": async (g) => assert.match(JSON.stringify((await binding(g, "edge.width"))?.by), /trips/),
    },

    pending: [
        {
            step: 1,
            action: "Merge A to B and B to A into one two-way line",
            reason: "flow-arithmetic (missing): no two-way merge of directed pairs",
        },
    ],
    knownBugs: [],
};
