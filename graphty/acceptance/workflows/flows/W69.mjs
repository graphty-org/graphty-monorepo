/**
 * W69 Placing Local Genomes in a National Tree: a balanced ternary tree of 29,524 nodes stands in for
 * the national tree (ids numbered breadth first from the root, 0), with a local column joined onto
 * 12 leaves: 6 under node 1193 and 6 under node 1593, two depth-7 ancestors. A genomic
 * epidemiologist finds the local tips and frames them, then reads whether they fall under the two
 * ancestors.
 *
 * The checks read the second ancestor's neighborhood at the end; the walk reads the first one's
 * (the Local layer counting 6 nodes) and the 12-node selection before later steps change them.
 * Where Fit selection put the camera is not read: step 3's filters move what is drawn before any
 * check runs, and Fit selection itself is proven by zoom-pan-and-fit.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W69.
 */
import assert from "node:assert/strict";

import { applyLayout, joinOntoNodes, styleLayer } from "../prepare-data.mjs";
import { canvasTool, filterCard, filterDone, find, newFilter, place, relativeStep } from "../steps.mjs";

const TIPS = [10741, 10742, 10743, 10744, 10745, 10746, 14341, 14342, 14343, 14344, 14345, 14346];

/**
 * Data place > a "Within hops of" card on the selected node, at most 2 hops.
 * @param u the user's hands
 */
async function withinTwoHops(u) {
    await newFilter(u, "nodes", "No", "balanced-tree");
    await relativeStep(u, "Within hops of", "Selected");
    await u.page
        .getByRole("dialog", { name: /^Filters/ })
        .getByRole("textbox", { name: "Hops" })
        .last()
        .click();
    await u.key("Control+a");
    await u.type("2");
    await u.key("Tab");
    await filterDone(u);
}

export default {
    id: "W69",
    name: "Placing Local Genomes in a National Tree",
    data: "Generated balanced-tree (branching 3, height 9: 29,524 nodes) and fixtures/local-tips.csv (id, local on 12 leaves)",

    async prepare(p) {
        // open-a-generated-graph: a sample opens the project, then the generator replaces its data
        await p.openSample("Florentine families");
        await p.session(async (s) => {
            await s.data.generate("balanced-tree", { branching: 3, height: 9 }, { mode: "replace" });
        });
        // add-a-second-source and join-columns-onto-nodes: local joined onto the node ids
        await joinOntoNodes(p, "local-tips.csv", "id", ["local"]);
        await applyLayout(p, "hierarchical", { options: { start: "0" } });
        await styleLayer(p, {
            name: "Local",
            target: "node",
            selector: { match: "expression", where: "data.local == `true`" },
            set: { "node.color": "#d62728", "node.size": 3 },
        });
    },

    async walk(u) {
        await u.step("2. Find the local tips and frame them", async () => {
            await find(u, "= local == `true`");
            await canvasTool(u, "Camera").click();
            await u.page.getByRole("menuitem", { name: /^Fit selection/ }).click();
            await place(u, "Graph");
            await u.page.getByRole("treeitem", { name: /^Selected, .*\b12 nodes\b/ }).waitFor();
        });
        await u.step("3. Read whether the local tips fall under two recent common ancestors", async () => {
            await find(u, "1193");
            await withinTwoHops(u);
            // 1193's 6 tips are shown; the card goes before 1593, which it hides, can be found
            await place(u, "Graph");
            await u.page.getByRole("treeitem", { name: /^Local, node layer, 6 nodes/ }).waitFor();
            await place(u, "Data");
            await filterCard(u, "Within 2 hops of 1193")
                .getByRole("button", { name: /^More for / })
                .click();
            await u.page.getByRole("menuitem", { name: "Delete", exact: true }).click();
            await find(u, "1593");
            await withinTwoHops(u);
        });
    },

    checks: {
        "the 12 local tips are leaves of the tree, under the two planted ancestors": async (g) => {
            const tips = await g.session((s) =>
                s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => n.local === true || n.local === "true")
                    .map((n) => ({
                        id: n.id,
                        parents: s.data.edges({ scope: "graph" }).filter((e) => e.target === n.id).length,
                    })),
            );
            assert.deepEqual(
                tips.map((t) => t.id).sort((a, b) => a - b),
                TIPS,
                "the local column sits on the tree's own leaves",
            );
            assert.ok(
                tips.every((t) => t.parents === 1),
                JSON.stringify(tips),
            );
        },
        "within 2 hops of 1593 the visible nodes hold its 6 local tips": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes({ scope: "visible" })
                        .filter((n) => n.local === true || n.local === "true")
                        .map((n) => n.id)
                        .sort((a, b) => a - b),
                ),
                TIPS.slice(6),
            ),
    },

    pending: [
        {
            step: 1,
            action: "Place local genomes onto a mutation-annotated tree",
            reason: "tree-import-and-axes (missing)",
        },
        {
            step: 4,
            action: "Search by mutation with AND, OR, NOT and descendant counts",
            reason: "pattern-search (missing): shared step search-for-a-pattern is pending",
        },
        { step: 5, action: "Overview minimap and per-axis zoom", reason: "overview-minimap (element-only)" },
    ],
    knownBugs: [],
};
