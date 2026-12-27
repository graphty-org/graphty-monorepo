/**
 * W324 Local Graph Docked Beside the Note Being Written: a note vault read around the note being
 * written. Prepared: the links' kind declared, a "Notes only" card taking out tags and attachments,
 * and the Reading list found and selected. The walk opens its neighborhood (G) following only its
 * outgoing links, reads the list, then clicks the next note (Paper A notes) and reads it in the
 * inspector. Following a note app's active note, filtering the canvas to the outgoing links only and
 * expanding from a filtered set are missing in the app.
 *
 * The neighbor list reads what the filters show, so with the "Notes only" card on it leaves out the tag
 * t01 and names three notes; graphty-element still counts all four in the whole graph.
 *
 * Data: fixtures/notes-nodes.csv (21 rows) and fixtures/notes-links.csv (24 typed links), directed.
 * n06 (Reading list) links out to n07, n09, n10 and t01.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W324.
 */
import assert from "node:assert/strict";

import { loadTables } from "../prepare-data.mjs";
import { centerNode, clickCanvasCenter, follow, setHops } from "../steps.mjs";

const OUT = ["Paper A notes", "Paper C notes", "Paper D notes"];

/**
 * The names the neighborhood view lists for a node, without its own buttons.
 * @param page the page
 * @param name the node's name
 * @returns the names
 */
async function listed(page, name) {
    const list = page.getByRole("group", { name: new RegExp(String.raw`^${name} and \d+ connections?`) });
    return (await list.getByRole("button").allInnerTexts())
        .map((t) => t.trim())
        .filter((t) => t !== "Filter to neighbors");
}

export default {
    id: "W324",
    name: "Local Graph Docked Beside the Note Being Written",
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
        assert.deepEqual(
            await p.session((s) => [s.data.nodes({ scope: "graph" }).length, s.data.edges({ scope: "graph" }).length]),
            [21, 24],
        );
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "exclude",
                name: "Notes only",
                rule: { kind: "categories", attribute: "data.kind", values: ["tag", "attachment"] },
            });
            const hit = s.find("Reading list").records.find((r) => r.kind === "node");
            await s.selection.apply({ nodes: [hit.id] }, "replace", { cause: "user" });
        });
    },

    async walk(u) {
        await u.step("6. Read the note's outgoing links only (choose link direction)", async () => {
            // Neighborhood (G) on the selected node; no Escape first, which would clear the selection
            await u.key("g");
            await u.page.getByRole("group", { name: /^Reading list and \d+ connections?/ }).waitFor();
            await setHops(u, 1);
            await follow(u, "Out");
            await u.page.getByRole("group", { name: /^Reading list and 3 connections/ }).waitFor();
            const names = await listed(u.page, "Reading list");
            if (names.length !== OUT.length || !OUT.every((name) => names.includes(name)))
                throw new Error(`the list names ${JSON.stringify(names)}`);
        });
        await u.step("9. Read the next note's details in the inspector", async () => {
            // Find puts the node in the middle of the drawing, then the click
            await centerNode(u, "Paper A notes");
            await clickCanvasCenter(u);
            await u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("heading", { name: "Paper A notes", level: 2 })
                .waitFor();
        });
    },

    checks: {
        "n06's outgoing neighbors are n07, n09, n10 and t01 in the whole graph, and the shown ones and the selected neighborhood leave out t01":
            async (g) => {
                const { neighbors, shown, members } = await g.session(async (s) => ({
                    neighbors: s.data
                        .neighbors("n06", { direction: "out", scope: "graph" })
                        .records.map((r) => String(r.node.id))
                        .sort(),
                    shown: s.data
                        .neighbors("n06", { direction: "out", scope: "visible" })
                        .records.map((r) => String(r.node.id))
                        .sort(),
                    members: (await s.selection.members({ neighborsOf: ["n06"], depth: 1, direction: "out" })).nodes
                        .map(String)
                        .filter((id) => id !== "n06")
                        .sort(),
                }));
                assert.deepEqual(neighbors, ["n07", "n09", "n10", "t01"]);
                assert.deepEqual(shown, ["n07", "n09", "n10"]);
                // with the app's working graph on, a neighborhood selection stays inside what is shown
                assert.deepEqual(members, shown);
            },
        "the inspector shows Paper A notes, kind note, folder reading, as its record reads": async (g) => {
            const record = await g.session((s) => s.data.nodes({ scope: "graph" }).find((n) => String(n.id) === "n07"));
            assert.deepEqual([record.title, record.kind, record.folder], ["Paper A notes", "note", "reading"]);
            const panel = g.page.getByRole("complementary", { name: "Inspector" });
            assert.equal(await panel.getByRole("heading", { name: "Paper A notes", level: 2 }).count(), 1);
            assert.match(await panel.getByRole("group", { name: "folder", exact: true }).innerText(), /\breading\b/);
            assert.match(await panel.getByRole("group", { name: "kind", exact: true }).innerText(), /\bnote\b/);
        },
        "the 'Notes only' card hides the tags and the attachment": async (g) => {
            const hidden = await g.session((s) =>
                s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => !s.visibility.nodes.has(n.id))
                    .map((n) => String(n.id))
                    .sort(),
            );
            assert.deepEqual(hidden, ["a01", "t01", "t02"]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Read a note app's link index and follow the active note",
            reason: "host-link-index-adapter (missing): the app has no note-app adapter and no host input for the active note (active-item-sync is element-only)",
        },
        {
            step: 6,
            action: "Filter the canvas to the note's outgoing links only",
            reason: "issue #11097: 'Filter to neighbors' ignores the Follow direction. The app shows the button only for Follow 'All' (graphty/src/workspace/inspector/NodeValues.tsx, follow === \"all\"), and graphty-element's neighborhood filter rule has no direction (graphty-element/src/session/visibility/filter.ts neighborhoodTest walks every edge both ways), so a directed neighborhood cannot be filtered to",
        },
        {
            step: 11,
            action: "Filter first, then expand from the filtered set",
            reason: "filter-then-expand (missing): no expansion that respects an active filter",
        },
    ],
    knownBugs: [],
};
