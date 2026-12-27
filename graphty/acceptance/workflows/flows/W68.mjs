/**
 * W68 Sharing a Tree with Epidemiologists: the tree of W67, its tips placed by latitude and
 * longitude, drawn as a Tree from n01. An epidemiologist selects tips in the Table, sees the same
 * nodes on a map and back on the tree, and confirms the data stays local before sharing.
 *
 * What the checks cannot read: where the tips sat while the Map layout was on. A check reads the end
 * state, after the walk has gone back to the Tree, so the checks read the history's two layout
 * changes (Map, then Tree) and that the selection survived both; where the Map puts each node is
 * proven by apply-a-layout's map variant.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W68.
 */
import assert from "node:assert/strict";

import { timeField } from "../prepare.mjs";
import { applyLayout, loadTables } from "../prepare-data.mjs";
import { canvasTool, table } from "../steps.mjs";

const PICKED = ["tip03", "tip04", "tip05", "tip06", "tip07"];

/**
 * Canvas toolbar Layout, one layout, then its form's Apply.
 * @param u the user's hands
 * @param name the layout, as the list names it
 */
async function layout(u, name) {
    await canvasTool(u, "Layout").click();
    await u.page
        .getByRole("listbox", { name: "Layouts" })
        .getByRole("option", { name: new RegExp(`^${name} `) })
        .click();
    await u.page.getByRole("form", { name }).getByRole("button", { name: "Apply" }).click();
}

export default {
    id: "W68",
    name: "Sharing a Tree with Epidemiologists",
    data: "fixtures/phylo-nodes.csv (with lat and lon on the 16 tips) and fixtures/phylo-edges.csv",

    async prepare(p) {
        await loadTables(p, {
            nodes: "phylo-nodes.csv",
            edges: "phylo-edges.csv",
            roles: { nodes: { key: "id" }, edges: { source: { column: "parent" }, target: { column: "child" } } },
            directed: true,
        });
        // declare-a-field-role: Latitude and Longitude
        await p.session(async (s) => {
            await s.data.setRole({ kind: "node", name: "lat" }, "latitude");
            await s.data.setRole({ kind: "node", name: "lon" }, "longitude");
        });
        await timeField(p, "date");
        await applyLayout(p, "hierarchical", { options: { start: "n01" } });
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [31, 30]);
    },

    async walk(u) {
        await u.step("2. Select tips in the Table and see them on the tree", async () => {
            const grid = (await table(u, "Nodes")).getByRole("grid", { name: "Nodes" });
            await grid.getByRole("rowheader", { name: "tip03", exact: true }).click();
            await grid.getByRole("rowheader", { name: "tip07", exact: true }).click({ modifiers: ["Shift"] });
        });
        await u.step("3. Switch the same nodes to their map positions and back", async () => {
            await layout(u, "Map");
            await layout(u, "Tree");
        });
        await u.step("4. Confirm the data stays local before sharing", async () => {
            await u.page
                .getByRole("contentinfo", { name: "Status" })
                .getByRole("button", { name: "Local only" })
                .click();
        });
    },

    checks: {
        "the five rows picked in the Table are selected, after both layout changes": async (g) =>
            assert.deepEqual(await g.session((s) => [...s.selection.nodes].sort()), PICKED),
        "the selection layer paints them": async (g) => {
            const painted = await g.session((s) =>
                s.data
                    .nodes()
                    .filter((n) => s.styles.explain({ node: n.id }).contributions.some((c) => c.name === "Selected"))
                    .map((n) => n.id)
                    .sort(),
            );
            assert.deepEqual(painted, PICKED);
        },
        "the walk applied the Map layout, then the Tree": async (g) => {
            // the history is cleared after prepare, so these are the walk's two Apply clicks; the first
            // time a map is drawn the app sets the Map again with its chosen base map (graphty/src/
            // workspace/canvas/CanvasOverlays.tsx, useDetailedMapForSmallData), so repeats of one
            // layout in a row are read as one change
            const layouts = await g.session((s) =>
                s.history.steps.filter((h) => h.fact.code === "layout.set").map((h) => h.fact.params.layout),
            );
            assert.deepEqual(
                layouts.filter((id, at) => id !== layouts[at - 1]),
                ["location-map", "hierarchical"],
                JSON.stringify(layouts),
            );
        },
        "the graph is drawn as the Tree again": async (g) =>
            assert.equal(await g.session((s) => s.layout.id), "hierarchical"),
        "the privacy chip reads Local only and Settings opens on Privacy": async (g) => {
            assert.ok(
                await g.page
                    .getByRole("contentinfo", { name: "Status" })
                    .getByRole("button", { name: "Local only" })
                    .isVisible(),
            );
            const settings = g.page.getByRole("dialog", { name: "Settings" });
            assert.ok(await settings.getByRole("region", { name: "Privacy" }).isVisible());
            assert.match(await settings.getByRole("region", { name: "Privacy" }).innerText(), /never uploaded/);
        },
    },

    pending: [
        {
            step: 1,
            action: "Add the tree as Newick matched to the metadata by leaf label",
            reason: "tree-import-and-axes (missing)",
        },
        {
            step: 5,
            action: "Share a permanent link with a visibility setting",
            reason: "share-a-link (missing): shared step share-a-link is pending",
        },
        { step: 6, action: "Lasso select on the map or tree", reason: "linked-views-selection (no lasso in the app)" },
    ],
    knownBugs: [],
};
