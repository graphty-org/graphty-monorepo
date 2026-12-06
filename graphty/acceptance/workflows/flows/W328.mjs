/**
 * W328 Logseq Journals First, Page Graph Second: a note vault standing in for a Logseq page graph,
 * read around one page. Prepared: the links' kind declared, a "Page references" card keeping only
 * plain links, a "No journals" card taking out the daily notes, Communities found and selected, and
 * the canvas filtered to its one-hop neighborhood. The walk clicks the two linked pages and reads
 * them in the inspector. Importing a Logseq graph is missing in the app.
 *
 * The neighborhood rule walks the whole graph, so n04>a01 makes a01 a neighbor even though the
 * "Page references" card hides that edge (common.json, filter-to-a-neighborhood).
 *
 * Data: fixtures/notes-nodes.csv (21 rows) and fixtures/notes-links.csv (24 typed links), directed.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W328.
 */
import assert from "node:assert/strict";

import { filterCard, loadTables } from "../prepare-data.mjs";
import { centerNode, clickCanvasCenter } from "../steps.mjs";

const inspector = (u) => u.page.getByRole("complementary", { name: "Inspector" });

/**
 * Click a node on the canvas: Find puts it in the middle of the drawing (centerNode), then the
 * click; then wait for the inspector to show its title and folder.
 * @param u the user's hands
 * @param title its title, which Find finds and the inspector's heading shows
 */
async function readNode(u, title) {
    await centerNode(u, title);
    await clickCanvasCenter(u);
    await inspector(u).getByRole("heading", { name: title, level: 2 }).waitFor();
    await inspector(u)
        .getByRole("group", { name: "folder", exact: true })
        .filter({ hasText: "projects" })
        .waitFor({ state: "attached" });
}

export default {
    id: "W328",
    name: "Logseq Journals First, Page Graph Second",
    data: "fixtures/notes-nodes.csv (21 rows) and fixtures/notes-links.csv (24 typed links), directed",

    async prepare(p) {
        await loadTables(p, {
            nodes: "notes-nodes.csv",
            edges: "notes-links.csv",
            roles: {
                nodes: { key: "id", label: "title" },
                edges: { source: "source", target: "target", kind: "kind" },
            },
            directed: true,
        });
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [21, 24]);
        await filterCard(p, {
            name: "Page references",
            side: "edges",
            steps: [{ op: "keep", rule: { kind: "categories", attribute: "data.kind", values: ["link"] } }],
        });
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "exclude",
                name: "No journals",
                rule: { kind: "categories", attribute: "data.kind", values: ["daily"] },
            });
            const hit = s.find("Communities").records.find((r) => r.kind === "node");
            await s.selection.apply({ nodes: [hit.id] }, "replace", { cause: "user" });
            await s.visibility.addCondition({
                effect: "keep",
                name: "Neighbors of Communities",
                rule: { kind: "neighborhood", seeds: ["n04"], depth: 1 },
            });
        });
    },

    async walk(u) {
        await u.step("8. Read the linked pages' details", async () => {
            await readNode(u, "Centrality");
            await readNode(u, "Paths");
        });
    },

    checks: {
        "the inspector shows n05, Paths, folder projects, as its record reads": async (g) => {
            const record = await g.session((s) => s.data.nodes().find((n) => String(n.id) === "n05"));
            assert.deepEqual([record.title, record.folder], ["Paths", "projects"]);
            const panel = g.page.getByRole("complementary", { name: "Inspector" });
            assert.equal(await panel.getByRole("heading", { name: "Paths", level: 2 }).count(), 1);
            assert.match(await panel.getByRole("group", { name: "folder", exact: true }).innerText(), /\bprojects\b/);
        },
        "n03 is Centrality in folder projects": async (g) =>
            assert.deepEqual(
                await g.session((s) => {
                    const n = s.data.nodes().find((x) => String(x.id) === "n03");
                    return [n.title, n.folder];
                }),
                ["Centrality", "projects"],
            ),
        "the shown nodes are n03, n04, n05 and a01, with no daily note": async (g) =>
            assert.deepEqual(await g.session((s) => [...s.visibility.nodes].map(String).sort()), [
                "a01",
                "n03",
                "n04",
                "n05",
            ]),
    },

    pending: [
        {
            step: 1,
            action: "Import a Logseq graph (journal blocks with page references)",
            reason: "note-format-import (missing): no Logseq or Markdown vault importer",
        },
    ],
    knownBugs: [],
};
