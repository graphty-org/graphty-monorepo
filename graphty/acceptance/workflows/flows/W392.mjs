/**
 * W392 Median-Joining Network in Network and TCS with tcsBU: a median-joining haplotype network
 * checked for being one connected piece, edges labeled with their mutation counts. The walk shows
 * the legend. Median-joining inference, pies and SVG output are missing, so the test proves only
 * the network part of the figure.
 *
 * Data: fixtures/hap-edges.csv (8 edges) with fixtures/hap-nodes.csv (8 haplotypes).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W392.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import { runFor } from "../prepare-analysis.mjs";
import { looks } from "../fixtures/process-map-state.mjs";
import { groupsOf, layout, legendByKey, legendLists, openHaplotypes } from "../fixtures/survey-flow-genetics-state.mjs";

export default {
    id: "W392",
    name: "Median-Joining Network in Network and TCS with tcsBU",
    data: "fixtures/hap-edges.csv (From source, To target) with fixtures/hap-nodes.csv (Key id), undirected: 8 haplotypes (1 inferred), 8 edges",

    async prepare(p) {
        await openHaplotypes(p);
        await runFor(p, "components", "Connected components");
        await bindStyle(p, "edge.label", "mutations");
        await layout(p, "force", { seed: 1 });
    },

    async walk(u) {
        await u.step("3. Show the legend (L)", () => legendByKey(u));
    },

    checks: {
        "the Legend lists the Connected components groups": async (g) => legendLists(g, ["Connected components"]),
        "8 nodes, 8 edges, one component, and the components run puts all 8 in one group": async (g) => {
            const st = await g.session((s) => s.data.statistics());
            assert.deepEqual([st.nodeCount, st.edgeCount, st.components.count], [8, 8, 1]);
            const groups = await groupsOf(g, "components");
            assert.equal(groups.length, 1, JSON.stringify(groups));
            assert.equal(groups[0].length, 8);
        },
        "every edge label reads its mutation count": async (g) => {
            const labels = await looks(g, "edge", "edge.label");
            const records = await g.session((s) => s.data.edges().map((e) => [String(e.id), String(e.mutations)]));
            for (const [id, m] of records) assert.equal(String(labels[id]), m, id);
        },
    },

    pending: [
        {
            step: 1,
            action: "Compute a median-joining or TCS network from sequence data",
            reason: "haplotype-network-inference (missing): capability haplotype-network-inference is missing in the app",
        },
        {
            step: 2,
            action: "Draw each node as a pie of group counts",
            reason: "node-glyph-charts (in-development): needs the file-styles experiment and an open pull request",
        },
        {
            step: 4,
            action: "Export the figure as SVG or PDF for the manuscript",
            reason: "export-image (element-only): graphty-element can write SVG and PDF, the app exports PNG only",
        },
    ],
    knownBugs: [],
};
