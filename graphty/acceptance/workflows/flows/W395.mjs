/**
 * W395 Gene-Tree Sets, Conflict and Tree Comparison: the species tree (an edge-list stand-in)
 * laid out top to bottom with support labels. The walk clicks the weakly supported branch n2 -> n6
 * to read its support, then shows the legend. Tree files, conflict pies, the gene-tree overlay,
 * tanglegrams and Robinson-Foulds distances are missing.
 *
 * The hierarchical (Tree) layout is given its required start node, R: the plan passes no
 * options, which the layout refuses (common.json, apply-a-layout).
 *
 * Data: fixtures/tree-edges.csv (From parent, To child, Weight length), directed.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W395.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import { edgePoint, looks } from "../fixtures/process-map-state.mjs";
import {
    clickAt,
    edgeId,
    inspectorShows,
    layout,
    layoutNow,
    legendByKey,
    openTree,
} from "../fixtures/survey-flow-genetics-state.mjs";

let target = null;

export default {
    id: "W395",
    name: "Gene-Tree Sets, Conflict and Tree Comparison",
    data: "fixtures/tree-edges.csv (From parent, To child, Weight length), directed: 15 nodes, 14 branches",

    async prepare(p) {
        await openTree(p);
        await layout(p, "hierarchical", { start: "R" });
        await bindStyle(p, "edge.label", "support");
        target = await edgePoint(p, [await edgeId(p, "n2", "n6")]);
        assert.ok(target, "the branch n2 -> n6 can be pointed at");
    },

    async walk(u) {
        await u.step("6. Click branch n2->n6 and read its support", async () => {
            await clickAt(u, target);
            await u.page.getByRole("complementary", { name: "Inspector" }).getByText("support").first().waitFor();
        });
        await u.step("7. Show the legend (L)", () => legendByKey(u));
    },

    checks: {
        "the inspector shows n2 -> n6's support 55": async (g) => {
            const r = await g.session(
                (s, id) => ({ selected: s.selection.edges.map(String), record: s.data.edge(id) }),
                target.id,
            );
            assert.deepEqual(r.selected, [target.id]);
            assert.equal(Number(r.record.support), 55);
            await inspectorShows(g, ["55"]);
        },
        "the Legend is shown and graphty-element's legend holds the support labels": async (g) => {
            // The tree's one style is the support label. The app's key leaves out every channel that
            // writes text onto the drawing (the text is its own key: keyBlocks in
            // graphty/src/workspace/canvas/legendWords.ts), so the card reads "No styles" while
            // graphty-element's legend has the edge.label block by support.
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is shown");
            assert.equal((await region.innerText()).trim(), "No styles");
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => ({ channel: b.channel, field: JSON.stringify(b.field?.path ?? null) })),
            );
            assert.ok(
                blocks.some((b) => b.channel === "edge.label" && b.field.includes("support")),
                JSON.stringify(blocks),
            );
        },
        "the hierarchical layout settled and support labels read the values": async (g) => {
            assert.equal((await layoutNow(g)).id, "hierarchical");
            const labels = await looks(g, "edge", "edge.label");
            assert.equal(String(labels[target.id]), "55");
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
            action: "Draw each node as a pie of concordant, top alternative, other conflict and uninformative genes",
            reason: "node-glyph-charts (in-development): needs the file-styles experiment and an open pull request",
        },
        {
            step: 3,
            action: "Overlay hundreds of gene trees on the species tree",
            reason: "tree-set-overlay (missing): capability tree-set-overlay is missing in the app",
        },
        {
            step: 4,
            action: "Draw two trees as a tanglegram with crossing minimization",
            reason: "tanglegram-comparison (missing): capability tanglegram-comparison is missing in the app",
        },
        {
            step: 5,
            action: "Compute Robinson-Foulds distances between trees",
            reason: "tanglegram-comparison (missing): capability tanglegram-comparison is missing in the app",
        },
    ],
    knownBugs: [],
};
