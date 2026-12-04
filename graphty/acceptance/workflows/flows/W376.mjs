/**
 * W376 Per-Patient Network Feedback Sheet for Therapy: one patient's symptom network for the
 * therapy sheet: problems drawn as round discs (graphty-element's "ellipse" shape; it has no
 * "circle") and resources as triangles, edges on a diverging scale
 * by weight, short item labels, a radial layout around the most central problem (I2). The walk
 * shows the legend, then the clinician selects I2 and attaches a note to it. A square-matrix
 * reader, width by absolute weight, signed centrality, the daily chart and PDF output are missing.
 *
 * Data: fixtures/symptom-edges.csv, then role, influence and label joined from
 * fixtures/symptom-item-roles.csv (the plan's symptom-items.csv; that name holds another
 * workflow's table).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W376.
 */
import assert from "node:assert/strict";

import { bindStyle, joinOntoNodes, oneNoteOn } from "../prepare-data.mjs";
import { find, noteOnNode } from "../steps.mjs";
import { looks } from "../fixtures/process-map-state.mjs";
import {
    layout,
    layoutNow,
    legendByKey,
    legendKind,
    legendLists,
    openSymptoms,
} from "../fixtures/survey-flow-genetics-state.mjs";

const NOTE = "Most central problem";

export default {
    id: "W376",
    name: "Per-Patient Network Feedback Sheet for Therapy",
    data: "fixtures/symptom-edges.csv (From source, To target, Weight weight), undirected, with role, influence and label joined from fixtures/symptom-item-roles.csv on id",

    async prepare(p) {
        await openSymptoms(p);
        await joinOntoNodes(p, "symptom-item-roles.csv", "id", ["role", "influence", "label"]);
        await bindStyle(p, "node.shape", { column: "role", values: { problem: "ellipse", resource: "triangle" } });
        await bindStyle(p, "edge.color", "weight", { midpoint: 0 });
        await bindStyle(p, "node.label", "label");
        await layout(p, "radial", { root: "I2" });
    },

    async walk(u) {
        await u.step("4. Show the legend (L)", () => legendByKey(u));
        await u.step("5. Attach a note to node I2 for the patient sheet", async () => {
            await find(u, "I2");
            await noteOnNode(u, NOTE);
        });
    },

    checks: {
        "the Legend lists the role shapes and the weight scale": async (g) =>
            legendLists(
                g,
                [],
                [
                    ["node.shape", "role"],
                    ["edge.color", "weight"],
                ],
            ),
        "the one note is on I2": async (g) => oneNoteOn(g, "I2", [], NOTE),
        "I8 and I9 (the resources) are triangles, the 7 problems round discs": async (g) => {
            const shapes = await looks(g, "node", "node.shape");
            for (const [id, shape] of Object.entries(shapes))
                assert.equal(shape, ["I8", "I9"].includes(id) ? "triangle" : "ellipse", id);
        },
        "labels read the short item labels": async (g) => {
            const labels = await looks(g, "node", "node.label");
            assert.equal(labels.I1, "Sad");
            assert.equal(labels.I9, "Friends");
        },
        "edge color is diverging on weight": async (g) => assert.equal(await legendKind(g, "edge.color"), "diverging"),
        "the layout is radial around I2": async (g) => {
            const l = await layoutNow(g);
            assert.deepEqual([l.id, l.options.root], ["radial", "I2"]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Load the patient's graphicalVAR network as a square weights matrix",
            reason: "matrix-import (partial): the app has no square-matrix reader",
        },
        {
            step: 2,
            action: "Set edge width by absolute weight",
            reason: "visual-encoding-edges (partial): no absolute-value width mapping",
        },
        {
            step: 3,
            action: "Compute strength and expected influence (signed weighted centrality)",
            reason: "signed-centrality (missing): capability signed-centrality is missing in the app",
        },
        {
            step: 6,
            action: "Show the daily sleep chart with its mean line and the events by day beside the network",
            reason: "temporal-navigation (missing): no time-series chart of a node's values",
        },
        {
            step: 7,
            action: "Print or save the sheet as one PDF page",
            reason: "report-generation (missing): report output is Markdown only",
        },
    ],
    knownBugs: [],
};
