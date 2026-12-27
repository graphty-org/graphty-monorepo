/**
 * W422 Browsing a Note Vault in 3D: a note vault's link graph (8 notes, 8 links, folder and tag
 * columns) in 3D, laid out with ForceAtlas2, Recipes hovered and Soup selected. The walk filters by
 * folder live with a new filter card, without reopening anything. Opening the vault itself and
 * handing a note back to its host are missing in the app.
 *
 * Data: fixtures/note-vault.graphty.json (note-vault-nodes.csv and note-vault-links.csv loaded with
 * their roles, built by fixtures/build-research-network-projects.mjs; the plan calls these files
 * notes-*, names other tests' files already held).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W422.
 */
import assert from "node:assert/strict";

import { applyLayout } from "../prepare-data.mjs";
import { filterDone, filterStep, filterValues, newFilter } from "../steps.mjs";

// the open project's id at the end of the prepare
let project = null;

export default {
    id: "W422",
    name: "Browsing a Note Vault in 3D",
    data: "fixtures/note-vault.graphty.json (8 notes, 8 links, folder and tag columns)",

    async prepare(p) {
        await p.openProject("note-vault.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [8, 8]);
        await p.session((s) => s.layout.setDimension("3d"));
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        project = await p.session(async (s) => {
            s.selection.hover("Recipes");
            await s.selection.apply({ nodes: ["Soup"] }, "replace", { cause: "user" });
            return s.project.id ?? null;
        });
    },

    async walk(u) {
        await u.step("3. Filter by folder live, without reopening", async () => {
            await newFilter(u, "nodes", "All");
            await filterStep(u, "folder", "Keep");
            await filterValues(u, "folder", ["home"]);
            await filterDone(u);
        });
    },

    checks: {
        "the home folder's 5 notes and their 4 links are shown": async (g) =>
            assert.deepEqual(
                await g.session((s) => ({
                    nodes: [...s.visibility.nodes].map(String).sort(),
                    links: s.visibility.edges.size,
                })),
                { nodes: ["Bread", "Garden", "Recipes", "Soup", "Tomatoes"], links: 4 },
            ),
        "the same project is open, still in 3D, with Soup still selected": async (g) =>
            assert.deepEqual(
                await g.session((s) => ({
                    project: s.project.id ?? null,
                    dimension: s.layout.dimension,
                    selected: [...s.selection.nodes].map(String),
                })),
                { project, dimension: "3d", selected: ["Soup"] },
            ),
    },

    pending: [
        {
            step: 1,
            action: "Open a note vault's link graph",
            reason: "missing (data-import): No vault import; the test opens a prepared CSV of note links",
        },
        {
            step: 2,
            action: "Open the note itself",
            reason: "missing (details-on-demand): No hand-back to a host",
        },
    ],
    knownBugs: [],
};
