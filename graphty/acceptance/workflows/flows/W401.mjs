/**
 * W401 Microbiome Tree with Sample Data in EMPress: a microbial tree (an edge-list stand-in)
 * with each tip's phylum and its gut and skin shares joined on, laid out as a tree and then
 * radially around the root, tips colored by phylum, tip t3 found and selected. The walk opens the
 * Table and clicks a tip's row to select it on the graph, then shows the legend. Tree files, tip
 * bar tracks and the linked ordination view are missing.
 *
 * The hierarchical (Tree) layout is given its required start node, R: the plan passes no
 * options, which the layout refuses (common.json, apply-a-layout).
 *
 * Data: fixtures/tree-edges.csv (14 branches), then phylum, share_gut and share_skin joined from
 * fixtures/tree-tips.csv on id.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W401.
 */
import assert from "node:assert/strict";

import { bindStyle, joinOntoNodes } from "../prepare-data.mjs";
import { looks, rowsOf } from "../fixtures/process-map-state.mjs";
import {
    binding,
    layout,
    layoutNow,
    legendByKey,
    legendLists,
    openTree,
    select,
    tableRow,
} from "../fixtures/survey-flow-genetics-state.mjs";

const TIPS = rowsOf("tree-tips.csv");

export default {
    id: "W401",
    name: "Microbiome Tree with Sample Data in EMPress",
    data: "fixtures/tree-edges.csv (From parent, To child, Weight length), directed, with phylum, share_gut and share_skin joined from fixtures/tree-tips.csv on id: 15 nodes, 14 branches",

    async prepare(p) {
        await openTree(p);
        await joinOntoNodes(p, "tree-tips.csv", "id", ["phylum", "share_gut", "share_skin"]);
        await layout(p, "hierarchical", { start: "R" });
        await layout(p, "radial", { root: "R" });
        await bindStyle(p, "node.color", "phylum");
        // find-a-node: t3
        await select(p, ["t3"]);
    },

    async walk(u) {
        await u.step("3. Open the Table dock (Shift+T) and click a row to select it on the graph", () =>
            tableRow(u, "t6"),
        );
        await u.step("5. Show the legend (L)", () => legendByKey(u));
    },

    checks: {
        "the Table lists the 8 tips with phylum and their gut and skin shares": async (g) => {
            const rows = await g.page
                .getByRole("region", { name: "Table" })
                .getByRole("grid", { name: "Nodes" })
                .getByRole("row")
                .allInnerTexts();
            for (const t of TIPS)
                assert.ok(
                    rows.some((r) => r.includes(t.id) && r.includes(t.phylum) && r.includes(t.share_gut)),
                    `${t.id} in ${rows.join(" | ")}`,
                );
        },
        "the clicked row's tip t6 is selected": async (g) =>
            assert.deepEqual(await g.session((s) => [...s.selection.nodes].map(String)), ["t6"]),
        "the Legend lists the phylum colors": async (g) => legendLists(g, [], [["node.color", "phylum"]]),
        "tips carry phylum and shares; color binds phylum: 4 colors on the tips": async (g) => {
            assert.match(JSON.stringify((await binding(g, "node.color"))?.by), /phylum/);
            const tips = await g.session((s) =>
                s.data
                    .nodes()
                    .filter((n) => n.phylum && typeof n.share_gut === "number" && typeof n.share_skin === "number")
                    .map((n) => String(n.id)),
            );
            assert.equal(tips.length, 8);
            const colors = await looks(g, "node", "node.color");
            assert.equal(new Set(tips.map((id) => colors[id])).size, 4);
        },
        "the layout is radial around R": async (g) => {
            const l = await layoutNow(g);
            assert.deepEqual([l.id, l.options.root], ["radial", "R"]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Open the tree file (Newick or NEXUS) with support values and annotations",
            reason: "tree-import-and-axes (missing): capability tree-import-and-axes is missing in the app",
        },
        {
            step: 2,
            action: "Draw stacked bars of each sample category's share beside each tip",
            reason: "tip-annotation-tracks (missing): no tracks beside tree tips",
        },
        {
            step: 4,
            action: "Click a tip or clade to highlight the samples in the PCoA view",
            reason: "linked-views-selection (missing): no linked scatter or ordination view",
        },
    ],
    knownBugs: [],
};
