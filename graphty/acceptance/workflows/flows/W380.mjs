/**
 * W380 County Migration Flow Map from a Federal Release: the flows between 12 places on a map,
 * narrowed to one place's (P01's) neighborhood and to flows of 5 or more, width by count and
 * opacity by margin of error. The walk clicks the P01 -> P05 flow to read its count and margin of
 * error, then shows the legend. Net and gross flows and shaded county areas are missing.
 *
 * Data: fixtures/od-flows.csv (From from, To to, Weight trips) with the design studio's
 * pantries.csv (Key id), directed; P13 left out, the repeated P03 -> P10 row merged.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W380.
 */
import assert from "node:assert/strict";

import { bindStyle, hideSelfLoops } from "../prepare-data.mjs";
import { declareLocation, mapLayout } from "../prepare-analysis.mjs";
import { card, edgePoint } from "../fixtures/process-map-state.mjs";
import {
    binding,
    clickAt,
    edgeId,
    inspectorRows,
    layoutNow,
    legendByKey,
    legendLists,
    openFlows,
    shownPairs,
    unplaced,
} from "../fixtures/survey-flow-genetics-state.mjs";

let target = null;

export default {
    id: "W380",
    name: "County Migration Flow Map from a Federal Release",
    data: "fixtures/od-flows.csv (From from, To to, Weight trips) with design/ui/studio/tool/files/pantries.csv (Key id), directed, unknown ends left out: 12 places, 17 flows after the repeated row is merged",

    async prepare(p) {
        await openFlows(p);
        await hideSelfLoops(p, "No self-flows");
        await declareLocation(p);
        await mapLayout(p);
        await p.session((s) =>
            s.visibility.addCondition({
                effect: "keep",
                name: "Around P01",
                rule: { kind: "neighborhood", seeds: ["P01"], depth: 1 },
            }),
        );
        await card(p, "Large flows", "edges", [
            { op: "keep", rule: { kind: "range", attribute: "data.trips", min: 5 } },
        ]);
        await bindStyle(p, "edge.width", "trips");
        await bindStyle(p, "edge.opacity", "moe");
        target = await edgePoint(p, [await edgeId(p, "P01", "P05")]);
        assert.ok(target, "the P01 -> P05 flow can be pointed at");
    },

    async walk(u) {
        await u.step("2. Click the P01->P05 flow and read its count and margin of error", async () => {
            await clickAt(u, target);
            await u.page.getByRole("complementary", { name: "Inspector" }).getByText("moe").first().waitFor();
        });
        await u.step("4. Show the legend (L)", () => legendByKey(u));
    },

    checks: {
        "the inspector shows the P01 -> P05 flow's trips 20 and moe 6": async (g) => {
            const r = await g.session(
                (s, id) => ({ selected: s.selection.edges.map(String), record: s.data.edge(id) }),
                target.id,
            );
            assert.deepEqual(r.selected, [target.id]);
            assert.deepEqual([Number(r.record.trips), Number(r.record.moe)], [20, 6]);
            await inspectorRows(g, { trips: "20", moe: "6" });
        },
        "the Legend lists the trips width scale and the moe opacity scale": async (g) =>
            legendLists(
                g,
                [],
                [
                    ["edge.width", "trips"],
                    ["edge.opacity", "moe"],
                ],
            ),
        "no data issue is left": async (g) => assert.deepEqual(await g.session((s) => s.data.issues().length), 0),
        "the map placed every place": async (g) => {
            assert.equal((await layoutNow(g)).id, "location-map");
            assert.deepEqual(await unplaced(g), []);
        },
        "the shown flows are P01's six and P05 -> P08, all of 5 or more": async (g) =>
            assert.deepEqual(await shownPairs(g), [
                "P01>P02",
                "P01>P03",
                "P01>P05",
                "P01>P06",
                "P01>P07",
                "P01>P08",
                "P05>P08",
            ]),
        "width binds trips and opacity binds moe": async (g) => {
            assert.match(JSON.stringify((await binding(g, "edge.width"))?.by), /trips/);
            assert.match(JSON.stringify((await binding(g, "edge.opacity"))?.by), /moe/);
        },
    },

    pending: [
        {
            step: 1,
            action: "Compute net and gross flow per place and per pair",
            reason: "flow-arithmetic (missing): no weighted in, out, net or gross flow",
        },
        {
            step: 3,
            action: "Shade counties by net migration rate (choropleth)",
            reason: "geographic-layout (missing): no polygon layers or filled regions",
        },
    ],
    knownBugs: [],
};
