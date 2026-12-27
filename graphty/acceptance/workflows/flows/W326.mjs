/**
 * W326 Orphan and Dead-End Note Sweep: a note vault as a directed link graph, Degree counted in and
 * out, an "Orphans" card (notes nobody links to) on and a "Dead ends" card (notes linked to that link
 * nowhere) off. The walk clicks each orphan on the canvas and reads its values in the inspector,
 * which is how the reader decides what to do with it.
 *
 * Data: fixtures/notes-nodes.csv (21 rows: notes, daily notes, tags, an attachment and an unresolved
 * page) and fixtures/notes-links.csv (24 typed links). The orphans are n13 and n14, the only dead
 * end is n09, the only broken link is n10>u01.
 *
 * The walk finds each node by its title, which puts it in the middle of the drawing, then clicks it
 * there (steps.mjs, centerNode).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W326.
 */
import assert from "node:assert/strict";

import { loadTables } from "../prepare-data.mjs";
import { centerNode, clickCanvasCenter } from "../steps.mjs";
import { runFor } from "../prepare-analysis.mjs";

const NOTES = {
    nodes: "notes-nodes.csv",
    edges: "notes-links.csv",
    roles: { nodes: { key: "id", label: "title" }, edges: { source: "source", target: "target", kind: "kind" } },
    directed: true,
};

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
        .filter({ hasText: "ideas" })
        .waitFor({ state: "attached" });
}

export default {
    id: "W326",
    name: "Orphan and Dead-End Note Sweep",
    data: "fixtures/notes-nodes.csv (21 rows) and fixtures/notes-links.csv (24 typed links), directed",

    async prepare(p) {
        await loadTables(p, NOTES);
        assert.deepEqual(
            await p.session((s) => [s.data.nodes({ scope: "graph" }).length, s.data.edges({ scope: "graph" }).length]),
            [21, 24],
            "the vault loads 21 nodes and 24 links",
        );
        const degreeIn = await runFor(p, "degree", "Degree (In)", { direction: "in" });
        const degreeOut = await runFor(p, "degree", "Degree (Out)", { direction: "out" });
        await p.session(
            async (s, o) => {
                const note = { kind: "categories", attribute: "data.kind", values: ["note"] };
                const inPath = s.results.path(o.degreeIn);
                const outPath = s.results.path(o.degreeOut);
                await s.visibility.addCondition({
                    effect: "keep",
                    name: "Orphans",
                    rule: { kind: "all", of: [note, { kind: "range", attribute: inPath, min: 0, max: 0 }] },
                });
                const deadEnds = await s.visibility.addCondition({
                    effect: "keep",
                    name: "Dead ends",
                    rule: {
                        kind: "all",
                        of: [
                            note,
                            { kind: "range", attribute: outPath, min: 0, max: 0 },
                            { kind: "range", attribute: inPath, min: 1 },
                        ],
                    },
                });
                await s.visibility.updateCondition(deadEnds.id, { on: false });
            },
            { degreeIn, degreeOut },
        );
    },

    async walk(u) {
        await u.step("8. Read each orphan's details to decide what to do with it", async () => {
            // the Orphans card leaves the two orphans on the canvas, as the top bar's filter count reads
            // once the bar names the Orphans card alone (the Dead ends card is off)
            const count = u.page.getByRole("button", {
                name: /^Filter: \d+ of 21 nodes, .* filtered by "kind is note and Connections is between 0 and 0"$/,
            });
            assert.match(await count.innerText(), /^2 of 21 nodes\b/);
            await readNode(u, "Stray thought");
            await readNode(u, "Old draft");
        });
    },

    checks: {
        "the inspector shows n14, Old draft, folder ideas, as its record reads": async (g) => {
            const record = await g.session((s) => s.data.nodes({ scope: "graph" }).find((n) => String(n.id) === "n14"));
            assert.deepEqual([record.title, record.folder], ["Old draft", "ideas"]);
            const panel = g.page.getByRole("complementary", { name: "Inspector" });
            assert.equal(await panel.getByRole("heading", { name: "Old draft", level: 2 }).count(), 1);
            assert.match(await panel.getByRole("group", { name: "folder", exact: true }).innerText(), /\bideas\b/);
        },
        "n13 and n14 have Degree (In) 0 in the results": async (g) => {
            const values = await g.session((s) => {
                const run = s.runs
                    .list()
                    .find((r) => r.record?.params?.direction === "in" || r.params?.direction === "in");
                const path = s.results.path(run.id);
                return ["n13", "n14"].map((id) => s.styles.valueAt({ node: id }, path));
            });
            assert.deepEqual(values, [0, 0]);
        },
        "with Orphans on, the shown nodes are n13 and n14 (the orphan list has 2 rows)": async (g) =>
            assert.deepEqual(await g.session((s) => [...s.visibility.nodes].map(String).sort()), ["n13", "n14"]),
        "with Dead ends on instead, the shown node is n09": async (g) => {
            const shown = await g.session(async (s) => {
                const card = (name) => s.visibility.conditions.find((c) => c.name === name);
                await s.visibility.updateCondition(card("Orphans").id, { on: false });
                await s.visibility.updateCondition(card("Dead ends").id, { on: true });
                return [...s.visibility.nodes].map(String).sort();
            });
            assert.deepEqual(shown, ["n09"]);
        },
        "the broken link n10>u01 ends at the node of kind unresolved": async (g) => {
            const end = await g.session((s) => {
                const edge = s.data
                    .edges({ scope: "graph" })
                    .find((e) => String(e.source) === "n10" && String(e.target) === "u01");
                return [edge?.kind, s.data.nodes({ scope: "graph" }).find((n) => String(n.id) === "u01")?.kind];
            });
            assert.deepEqual(end, ["unresolved", "unresolved"]);
        },
    },

    pending: [],
    knownBugs: [
        {
            step: "8. Read each orphan's details to decide what to do with it",
            bug: 11465,
        },
    ],
};
