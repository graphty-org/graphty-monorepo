/**
 * W373 Symptom Network Analysis Without Code (JASP-Style): a signed partial-correlation network of
 * 9 questionnaire items drawn with negative and positive edges on a diverging scale, the items
 * colored by subscale, laid out on a circle, with Betweenness and Closeness as the centrality
 * table. Prepared: the edge and item tables loaded with their roles, the two bindings, the force
 * then circle layouts and the two runs. The walk shows the legend. Estimating the network from
 * raw responses, a square-matrix reader, width by absolute weight, signed centrality, bootstrap
 * stability and side-by-side groups are missing.
 *
 * Data: fixtures/symptom-edges.csv (12 edges) and the item table, written from the plan's
 * symptom-items.csv as fixtures/symptom-item-roles.csv because fixtures/symptom-items.csv already
 * holds another workflow's item table.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W373.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import { hideRunLayers, runFor } from "../prepare-analysis.mjs";
import {
    binding,
    layout,
    layoutNow,
    legendByKey,
    legendKind,
    legendLists,
    openSymptoms,
    runValues,
} from "../fixtures/survey-flow-genetics-state.mjs";
import { looks } from "../fixtures/process-map-state.mjs";

export default {
    id: "W373",
    name: "Symptom Network Analysis Without Code (JASP-Style)",
    data: "fixtures/symptom-edges.csv (From source, To target, Weight weight) with fixtures/symptom-item-roles.csv (Key id), undirected: 9 items, 12 signed edges",

    async prepare(p) {
        await openSymptoms(p, true);
        await bindStyle(p, "edge.color", "weight", { midpoint: 0 });
        await bindStyle(p, "node.color", "subscale");
        await layout(p, "force", { seed: 1 });
        await layout(p, "circular");
        const betweenness = await runFor(p, "betweenness", "Betweenness");
        const closeness = await runFor(p, "closeness", "Closeness");
        // the runs' color layers sit above the Everything layer and paint over the subscale colors,
        // so the legend hides their block: the reader switches them off to read the subscales (the
        // runs stay, read as the centrality table)
        await hideRunLayers(p, [betweenness, closeness]);
    },

    async walk(u) {
        await u.step("4. Show the legend (L)", () => legendByKey(u));
    },

    checks: {
        "the Legend lists the weight scale and the subscale colors": async (g) =>
            legendLists(
                g,
                [],
                [
                    ["edge.color", "weight"],
                    ["node.color", "subscale"],
                ],
            ),
        "weights carry both signs, and edge color is a diverging scale on weight": async (g) => {
            const weights = await g.session((s) => s.data.edges().map((e) => Number(e.weight)));
            assert.ok(weights.some((w) => w < 0) && weights.some((w) => w > 0), JSON.stringify(weights));
            assert.match(JSON.stringify((await binding(g, "edge.color"))?.by), /weight/);
            assert.equal(await legendKind(g, "edge.color"), "diverging");
        },
        "a negative edge and a positive edge draw in different colors": async (g) => {
            const colors = await looks(g, "edge", "edge.color");
            const ids = await g.session((s) => {
                const by = (w) => String(s.data.edges().find((e) => Number(e.weight) === w).id);
                return [by(-0.21), by(0.42)];
            });
            assert.notEqual(colors[ids[0]], colors[ids[1]]);
        },
        "nodes color by subscale: 3 colors": async (g) => {
            assert.match(JSON.stringify((await binding(g, "node.color"))?.by), /subscale/);
            assert.equal(new Set(Object.values(await looks(g, "node", "node.color"))).size, 3);
        },
        "the layout is the circle": async (g) => assert.equal((await layoutNow(g)).id, "circular"),
        "Betweenness and Closeness hold a value for all 9 items": async (g) => {
            for (const key of ["betweenness", "closeness"]) {
                const r = await runValues(g, key);
                assert.equal(r.status, "succeeded", key);
                assert.equal(Object.keys(r.values).length, 9, key);
            }
        },
    },

    pending: [
        {
            step: 1,
            action: "Open item-level survey data (CSV or SPSS .sav) and estimate a regularized partial-correlation network (EBICglasso) from chosen item columns",
            reason: "data-import (missing): no reader for respondent-level data and no network estimation; a test starts from the estimated weights (exported by R or JASP) as an edge list",
        },
        {
            step: 2,
            action: "Load the estimated weights matrix as a square weights matrix",
            reason: "matrix-import (partial): the app has no square-matrix reader; its shared step import-an-adjacency-matrix is pending: missing",
        },
        {
            step: 3,
            action: "Set edge width by absolute weight",
            reason: "visual-encoding-edges (partial): width follows the signed value; no absolute-value mapping, so negative edges draw thin",
        },
        {
            step: 5,
            action: "Compute strength and expected influence (signed weighted centrality)",
            reason: "signed-centrality (missing): its shared step compute-signed-centrality is pending: missing",
        },
        {
            step: 6,
            action: "Bootstrap the result to see how stable it is",
            reason: "stability-facts (missing): its shared step check-result-stability is pending: element-only",
        },
        {
            step: 7,
            action: "Show one network per Split-by group side by side on one shared layout with linked cameras",
            reason: "comparison-view (missing): no side-by-side or overlaid comparison of two networks on a shared layout",
        },
    ],
    knownBugs: [
        {
            check: "weights carry both signs, and edge color is a diverging scale on weight",
            bug: 11483,
        },
    ],
};
