/**
 * W375 Confirmatory Models, Bayesian Edge Evidence and Predictability: the symptom network's
 * edges sorted by their Bayes factor into Included (bf10 above 10, solid), Excluded (below 0.1,
 * dashed and faint) and Inconclusive (between, dotted), colored on a diverging scale by weight,
 * with each item's predictability joined on. The walk shows the legend, then clicks the edge
 * I4 - I6 to read its evidence in the inspector. A square-matrix reader, a predictability ring and
 * the exploratory-versus-confirmatory comparison are missing.
 *
 * Data: fixtures/symptom-edges.csv, then predictability joined from fixtures/symptom-item-roles.csv
 * (the plan's symptom-items.csv; that name holds another workflow's table).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W375.
 */
import assert from "node:assert/strict";

import { bindStyle, joinOntoNodes } from "../prepare-data.mjs";
import { conditionLayer, edgePoint, layerCount, looks } from "../fixtures/process-map-state.mjs";
import {
    clickAt,
    edgeId,
    inspectorShows,
    layout,
    legendByKey,
    legendKind,
    legendLists,
    openSymptoms,
} from "../fixtures/survey-flow-genetics-state.mjs";

let target = null;

export default {
    id: "W375",
    name: "Confirmatory Models, Bayesian Edge Evidence and Predictability",
    data: "fixtures/symptom-edges.csv (From source, To target, Weight weight), undirected, with predictability joined from fixtures/symptom-item-roles.csv on id",

    async prepare(p) {
        await openSymptoms(p);
        await joinOntoNodes(p, "symptom-item-roles.csv", "id", ["predictability"]);
        await conditionLayer(p, "Included", "edge", "data.bf10 > `10`", { "edge.style": "solid" });
        await conditionLayer(p, "Excluded", "edge", "data.bf10 < `0.1`", { "edge.style": "dash", "edge.opacity": 0.3 });
        await conditionLayer(p, "Inconclusive", "edge", "data.bf10 >= `0.1` && data.bf10 <= `10`", {
            "edge.style": "dot",
        });
        await bindStyle(p, "edge.color", "weight", { midpoint: 0 });
        await layout(p, "force", { seed: 1 });
        target = await edgePoint(p, [await edgeId(p, "I4", "I6")]);
        assert.ok(target, "the edge I4 - I6 can be pointed at");
    },

    async walk(u) {
        await u.step("3. Show the legend (L)", () => legendByKey(u));
        await u.step("4. Click edge I4-I6 and read its Bayes factor and weight in the inspector", async () => {
            await clickAt(u, target);
            await u.page.getByRole("complementary", { name: "Inspector" }).getByText("bf10").first().waitFor();
        });
    },

    checks: {
        "the Legend lists the three evidence layers and the weight scale": async (g) =>
            legendLists(g, ["Included", "Excluded", "Inconclusive"], [["edge.color", "weight"]]),
        "the inspector shows I4 - I6's bf10 0.05 and weight -0.12, as the record holds": async (g) => {
            const r = await g.session(
                (s, id) => ({ selected: s.selection.edges.map(String), record: s.data.edge(id) }),
                target.id,
            );
            assert.deepEqual(r.selected, [target.id]);
            assert.deepEqual([Number(r.record.bf10), Number(r.record.weight)], [0.05, -0.12]);
            await inspectorShows(g, ["0.05", "-0.12"]);
        },
        "Included holds 9 edges, Excluded 1 and Inconclusive 2, each with its line style": async (g) => {
            assert.deepEqual(
                [await layerCount(g, "Included"), await layerCount(g, "Excluded"), await layerCount(g, "Inconclusive")],
                [9, 1, 2],
            );
            const style = await looks(g, "edge", "edge.style");
            const bf = await g.session((s) => s.data.edges().map((e) => [String(e.id), Number(e.bf10)]));
            const want = (v) => {
                if (v > 10) return "solid";
                return v < 0.1 ? "dash" : "dot";
            };
            for (const [id, v] of bf) assert.equal(style[id], want(v), id);
        },
        "every item carries its predictability": async (g) =>
            assert.deepEqual(
                await g.session((s) => s.data.nodes().filter((n) => typeof n.predictability !== "number").length),
                0,
            ),
        "edge color is diverging on weight": async (g) => assert.equal(await legendKind(g, "edge.color"), "diverging"),
    },

    pending: [
        {
            step: 1,
            action: "Load the weights matrix as a square weights matrix",
            reason: "matrix-import (partial): the app has no square-matrix reader",
        },
        {
            step: 2,
            action: "Draw a ring around each node filled to its predictability (0-1)",
            reason: "node-ring-glyph (missing): no ring gauge driven by one 0-1 value",
        },
        {
            step: 5,
            action: "Show the exploratory and confirmatory structures side by side on one shared layout",
            reason: "comparison-view (missing): no side-by-side or overlaid comparison of two networks",
        },
    ],
    knownBugs: [{ check: "edge color is diverging on weight", bug: 11483 }],
};
