/**
 * W291 Two-Table Spreadsheet Import (Node Sheet plus Edge Sheet): a node sheet and an edge sheet
 * become one graph where every edge attaches to the right node, with the counts confirmed against
 * the sheets. The node sheet fixtures/people-dup.csv is the studio's people.csv with the row
 * p05,Esther Lin,Finance repeated; the edge sheet is the studio's messages.csv, whose row p11->p13
 * names a person not in the node sheet. Every runnable step is shared (loading with "Unmatched ends:
 * leave out", merging the repeated row, a seeded force layout), so the test is the prepared state and
 * the deliverable check; mapping identifiers between namespaces is pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W291.
 */
import assert from "node:assert/strict";
import { loadTables } from "../fixtures/prepared-state.mjs";

const PEOPLE = Array.from({ length: 12 }, (_, i) => `p${String(i + 1).padStart(2, "0")}`);

export default {
    id: "W291",
    name: "Two-Table Spreadsheet Import (Node Sheet plus Edge Sheet)",
    data: "fixtures/people-dup.csv (Key: id) and design/ui/studio/tool/files/messages.csv (From: from, To: to, Weight: emails)",

    async prepare(p) {
        await p.openFile("people-dup.csv");
        await loadTables(
            p,
            "people-dup.csv",
            "messages.csv",
            { key: "id", source: "from", target: "to", weight: "emails" },
            { directed: false, unmatched: "leave-out" },
        );
        await p.session(async (s) => {
            // fix-a-data-issue: the repeated id p05, with the fix the issue offers
            for (const issue of s.data.issues().filter((i) => i.code === "repeated-id"))
                await s.data.fix(issue, "merge-rows");
            // apply-a-layout: force with the app's starting seed, settled
            await s.layout.set("force", { options: { seed: 1 } });
            await s.layout.settle();
        });
    },

    async walk() {},

    checks: {
        "12 people: the repeated p05 row is one node": async (g) => {
            const ids = await g.session((s) =>
                s.data
                    .nodes()
                    .map((n) => String(n.id))
                    .sort(),
            );
            assert.deepEqual(ids, PEOPLE);
        },
        "22 edges, every end among p01-p12: p11->p13 is left out": async (g) => {
            const ends = await g.session((s) => s.data.edges().map((e) => [String(e.source), String(e.target)]));
            assert.equal(ends.length, 22);
            for (const [a, b] of ends) assert.ok(PEOPLE.includes(a) && PEOPLE.includes(b), `${a}-${b}`);
        },
        "the import report counts 1 unmatched row": async (g) =>
            assert.equal(await g.session((s) => s.data.lastImport()?.unmatched.rows), 1),
        "the graph is undirected": async (g) => {
            const { directed, directedness } = await g.session((s) => ({
                directed: s.config.data.directed,
                directedness: s.data.statistics({ scope: "all" }).directedness,
            }));
            assert.equal(directed, false);
            assert.equal(directedness, "undirected");
        },
        "no repeated-id issue is left": async (g) =>
            assert.deepEqual(await g.session((s) => s.data.issues().map((i) => i.code)), []),
    },

    pending: [
        {
            step: 1,
            action: "Map identifiers between namespaces",
            reason: "shared step map-identifiers is pending (capability identifier-mapping missing)",
        },
    ],
    knownBugs: [],
};
