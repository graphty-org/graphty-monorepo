/**
 * W400 Phylogenetic Network with Hybrid Edges: a phylogenetic network of 10 nodes with one hybrid
 * node, laid out top to bottom, the two hybrid edges labeled with their inheritance probability
 * and the minor one (gamma under 0.5) drawn blue with an arrowhead. The walk shows the legend.
 * Extended Newick reading, rerooting and comparing candidate networks are missing.
 *
 * The hierarchical (Tree) layout is given its required start node, R: the plan passes no
 * options, which the layout refuses (common.json, apply-a-layout).
 *
 * Data: fixtures/phylonet-edges.csv (From parent, To child, Weight length), directed.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W400.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import { conditionLayer, looks } from "../fixtures/process-map-state.mjs";
import {
    edgeId,
    layout,
    layoutNow,
    legendByKey,
    legendLists,
    openTables,
} from "../fixtures/survey-flow-genetics-state.mjs";

export default {
    id: "W400",
    name: "Phylogenetic Network with Hybrid Edges",
    data: "fixtures/phylonet-edges.csv (From parent, To child, Weight length), directed: 10 nodes, 10 edges, 2 hybrid edges into h1",

    async prepare(p) {
        const counts = await openTables(p, {
            edges: "phylonet-edges.csv",
            edge: { source: "parent", target: "child", weight: "length" },
            directed: true,
        });
        assert.deepEqual(counts, { nodes: 10, edges: 10 });
        await layout(p, "hierarchical", { start: "R" });
        await bindStyle(p, "edge.label", "gamma");
        await conditionLayer(
            p,
            "Minor hybrid edge",
            "edge",
            "(data.hybrid == `true` || data.hybrid == 'true') && data.gamma < `0.5`",
            { "edge.color": "#1E88E5", "edge.arrowHead": "normal" },
        );
    },

    async walk(u) {
        await u.step("4. Show the legend (L)", () => legendByKey(u));
    },

    checks: {
        "the Legend lists the Minor hybrid edge layer": async (g) => legendLists(g, ["Minor hybrid edge"]),
        "the Minor hybrid edge layer paints only n2 -> h1 (gamma 0.28)": async (g) => {
            const minor = await edgeId(g, "n2", "h1");
            const painted = await g.session((s) => {
                const layer = s.styles.list().find((l) => l.name === "Minor hybrid edge");
                return s.data
                    .edges()
                    .filter((e) => s.styles.explain({ edge: e.id }).contributions.some((c) => c.layerId === layer.id))
                    .map((e) => String(e.id));
            });
            assert.deepEqual(painted, [minor]);
            assert.equal((await looks(g, "edge", "edge.color"))[minor], "#1E88E5");
        },
        "the two hybrid edges' labels read 0.72 and 0.28": async (g) => {
            const labels = await looks(g, "edge", "edge.label");
            assert.equal(Number(labels[await edgeId(g, "n1", "h1")]), 0.72);
            assert.equal(Number(labels[await edgeId(g, "n2", "h1")]), 0.28);
        },
        "the layout is hierarchical": async (g) => assert.equal((await layoutNow(g)).id, "hierarchical"),
    },

    pending: [
        {
            step: 1,
            action: "Open the tree file (Newick or NEXUS) with support values and annotations",
            reason: "tree-import-and-axes (missing): capability tree-import-and-axes is missing in the app",
        },
        {
            step: 2,
            action: "Reroot the network on a chosen edge consistent with the hybrid directions",
            reason: "tree-editing-operations (missing): capability tree-editing-operations is missing in the app",
        },
        {
            step: 3,
            action: "Show two candidate networks (h = 1 and h = 2) side by side on one shared layout",
            reason: "comparison-view (missing): no side-by-side or overlaid comparison",
        },
    ],
    knownBugs: [],
};
