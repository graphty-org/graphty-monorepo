/**
 * W393 Root and Annotate a Tree for Publication: a rooted tree (an edge-list stand-in for a Newick
 * file) laid out top to bottom, inner branches labeled with their support, tips colored by clade,
 * and tip t5 found and selected. The walk shows the legend, then exports the tree's style as a
 * style file for the next tree (Export, Styles), caught as the browser's download. Reading tree
 * files, rerooting, collapsing clades, phylogram or circular layouts, tip tracks and vector export
 * are missing.
 *
 * The download is saved under tmp/workflow-acceptance/downloads/W393/.
 *
 * The hierarchical (Tree) layout is given its required start node, R: the plan passes no
 * options, which the layout refuses (common.json, apply-a-layout).
 *
 * Data: fixtures/tree-edges.csv (14 branches), then clade, host and phylum joined from
 * fixtures/tree-tips.csv on id.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W393.
 */
import assert from "node:assert/strict";

import { bindStyle, joinOntoNodes } from "../prepare-data.mjs";
import { looks } from "../fixtures/process-map-state.mjs";
import {
    exportStyles,
    layout,
    layoutNow,
    legendByKey,
    legendLists,
    openTree,
    select,
    styleDownload,
} from "../fixtures/survey-flow-genetics-state.mjs";

export default {
    id: "W393",
    name: "Root and Annotate a Tree for Publication",
    data: "fixtures/tree-edges.csv (From parent, To child, Weight length), directed, with clade, host and phylum joined from fixtures/tree-tips.csv on id: 15 nodes, 14 branches",

    async prepare(p) {
        await openTree(p);
        await joinOntoNodes(p, "tree-tips.csv", "id", ["clade", "host", "phylum"]);
        await layout(p, "hierarchical", { start: "R" });
        await bindStyle(p, "edge.label", "support");
        // find-a-node: t5
        await select(p, ["t5"]);
        await bindStyle(p, "node.color", "clade");
    },

    async walk(u) {
        await u.step("6. Show the legend (L)", () => legendByKey(u));
        await u.step("7. Export the tree's style as a style file for the next tree", () => exportStyles(u, "W393"));
    },

    checks: {
        "the Legend lists the clade colors": async (g) => legendLists(g, [], [["node.color", "clade"]]),
        "the style file's layers are the project's, the clade binding among them": async (g) => {
            const { name, style } = styleDownload("W393");
            assert.match(name, /\.style\.json$/);
            // the element's own layers (Node defaults, Edge defaults: locked) come with the element
            // and a style file leaves them out (StylesApi.toDocument)
            const names = await g.session((s) =>
                s.styles
                    .list()
                    .filter((l) => !l.locked)
                    .map((l) => l.name),
            );
            assert.deepEqual(
                style.layers.map((l) => l.name),
                names,
            );
            const nodes = style.layers.find((l) => l.name === "Everything" && l.target === "node");
            assert.match(JSON.stringify(nodes.encode?.["node.color"]), /clade/);
        },
        "15 nodes and 14 directed branches; inner branches label their support": async (g) => {
            const r = await g.session((s) => ({
                counts: [s.data.nodes().length, s.data.edges().length],
                directed: s.config.data.directed,
                inner: s.data
                    .edges()
                    .filter((e) => e.support !== "" && e.support !== null && e.support !== undefined)
                    .map((e) => [String(e.id), String(e.support)]),
            }));
            assert.deepEqual([...r.counts, r.directed], [15, 14, true]);
            assert.equal(r.inner.length, 6);
            const labels = await looks(g, "edge", "edge.label");
            for (const [id, support] of r.inner) assert.equal(String(labels[id]), support, id);
        },
        "the 8 tips carry a clade and color by it: 2 colors": async (g) => {
            const tips = await g.session((s) =>
                s.data
                    .nodes()
                    .filter((n) => n.clade)
                    .map((n) => String(n.id)),
            );
            assert.equal(tips.length, 8);
            const colors = await looks(g, "node", "node.color");
            assert.equal(new Set(tips.map((id) => colors[id])).size, 2);
        },
        "the layout is hierarchical and t5 is selected": async (g) => {
            assert.equal((await layoutNow(g)).id, "hierarchical");
            assert.deepEqual(await g.session((s) => [...s.selection.nodes].map(String)), ["t5"]);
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
            action: "Root the tree by an outgroup or midpoint, keeping support on its branch",
            reason: "tree-editing-operations (missing): capability tree-editing-operations is missing in the app",
        },
        {
            step: 3,
            action: "Collapse clades below a support threshold",
            reason: "tree-editing-operations (missing): capability tree-editing-operations is missing in the app",
        },
        {
            step: 4,
            action: "Switch to circular, fan or unrooted tree layouts with aligned tips",
            reason: "phylogenetic-tree-layout (missing): no phylogram, circular, fan or unrooted tree layout",
        },
        {
            step: 5,
            action: "Add color strips or bars aligned beside the tips",
            reason: "tip-annotation-tracks (missing): no tracks aligned beside tree tips",
        },
        {
            step: 8,
            action: "Export the figure as SVG or PDF for the manuscript",
            reason: "export-image (element-only): graphty-element can write SVG and PDF, the app exports PNG only",
        },
    ],
    knownBugs: [],
};
