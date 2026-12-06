/**
 * W67 Building and Reading a Time-Scaled Phylogeny: a tree loaded as an edge list (no tree format
 * reads), 15 internal nodes n01 to n15 and 16 tips, rooted at n01, colored by clade. A genomic
 * epidemiologist draws it rooted and drills into one clade in the Table and the Timeline.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W67.
 */
import assert from "node:assert/strict";

import { timeField } from "../prepare.mjs";
import { bindStyle, loadTables } from "../prepare-data.mjs";
import { canvasTool, filterDone, find, newFilter, relativeStep, table } from "../steps.mjs";

// n04's clade: n04, its children n08 and n09, and their tips
const CLADE = ["n04", "n08", "n09", "tip01", "tip02", "tip03", "tip04"];

export default {
    id: "W67",
    name: "Building and Reading a Time-Scaled Phylogeny",
    data: "fixtures/phylo-nodes.csv (31 nodes: date, country, clade) and fixtures/phylo-edges.csv (parent, child, branch_length)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "phylo-nodes.csv",
            edges: "phylo-edges.csv",
            roles: {
                nodes: { key: "id" },
                edges: { source: { column: "parent" }, target: { column: "child" }, weight: "branch_length" },
            },
            directed: true,
        });
        await timeField(p, "date");
        await bindStyle(p, "node.color", "clade");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [31, 30]);
    },

    async walk(u) {
        await u.step("3. Draw the rooted tree from its root", async () => {
            await find(u, "n01");
            await canvasTool(u, "Layout").click();
            await u.page
                .getByRole("listbox", { name: "Layouts" })
                .getByRole("option", { name: /^Tree / })
                .click();
            const form = u.page.getByRole("form", { name: "Tree" });
            await form.getByRole("group", { name: "Start" }).filter({ hasText: "n01" }).waitFor();
            await form.getByRole("button", { name: "Apply" }).click();
        });
        await u.step("5. Select a clade and see it in the Table and the Timeline", async () => {
            await find(u, "n04");
            await newFilter(u, "nodes");
            await relativeStep(u, "Downstream of", "Selected");
            await filterDone(u);
            await table(u, "Nodes");
            await u.key("t");
            await u.page.getByRole("region", { name: /^Timeline/ }).waitFor();
        });
    },

    checks: {
        "the tree is drawn in rows from n01: every child one row farther from the root than its parent": async (g) => {
            const st = await g.session((s) => ({
                layout: s.layout.id,
                edges: s.data
                    .edges({ scope: "graph" })
                    .map((e) => [e.source, e.target, s.positions.get(e.source), s.positions.get(e.target)]),
            }));
            assert.equal(st.layout, "hierarchical");
            // the rows run along one axis from the root (the layout picks which): along it, every
            // parent-to-child step is the same, nonzero distance
            const even = (axis) => {
                const steps = st.edges.map(([, , pa, pb]) => pb[axis] - pa[axis]);
                return Math.abs(steps[0]) > 0.1 && steps.every((d) => Math.abs(d - steps[0]) < 1e-3);
            };
            assert.ok(even("x") || even("y"), JSON.stringify(st.edges.slice(0, 4)));
        },
        "what is shown is n04's clade, and the Table lists only those rows": async (g) => {
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes({ scope: "visible" })
                        .map((n) => n.id)
                        .sort(),
                ),
                CLADE,
            );
            const rows = await g.page.getByRole("region", { name: "Table" }).getByRole("rowheader").allInnerTexts();
            assert.deepEqual(rows.map((r) => r.trim()).sort(), CLADE);
        },
    },

    pending: [
        {
            step: 1,
            action: "Read the tree from Newick, Nexus or Auspice JSON",
            reason: "tree-import-and-axes (missing); shared step import-a-tree-file is pending",
        },
        {
            step: 2,
            action: "Infer, date and annotate the tree inside the app",
            reason: "tree-import-and-axes (missing; no tree inference or molecular clock)",
        },
        {
            step: 4,
            action: "Switch the x axis between divergence and time",
            reason: "tree-import-and-axes (no branch-length or time axis)",
        },
        {
            step: 6,
            action: "Show a map beside the tree with transmission lines",
            reason: "linked-views-selection (no map view beside the network)",
        },
    ],
    knownBugs: [],
};
