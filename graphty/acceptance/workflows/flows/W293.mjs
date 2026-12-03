/**
 * W293 Event Table to Weighted Network (Calls, Emails, Transactions, Connections): a call log becomes a
 * who-called-whom network, with direction and identifier normalization chosen and the counts checked.
 * Aggregating events per pair and widthing edges by the count are pending. The data is
 * fixtures/calls.csv: 20 calls among 6 people, where Ann is also written "ann " and "ANN".
 *
 * The plan prepares the normalization with fix-a-data-issue ("trim then merge case"). graphty-element
 * raises no case-variant issue here: its case check skips the id column (common.json, fix-a-data-issue
 * caveats), and an edge list's caller and callee ARE the node ids, while the padded "ann " is trimmed
 * at load. So the three spellings are merged with merge-matching-nodes (s.data.mergeNodes), the
 * shared step for two spellings of one name.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W293.
 */
import assert from "node:assert/strict";

import { run } from "../fixtures/prepared-state.mjs";

export default {
    id: "W293",
    name: "Event Table to Weighted Network (Calls, Emails, Transactions, Connections)",
    data: "fixtures/calls.csv (From: caller, To: callee), directed",

    async prepare(p) {
        // load-tables-with-column-roles: "Open a file" guesses caller and callee; the check below holds it to them
        await p.openFile("calls.csv");
        const mapping = await p.session((s) => s.data.sources()[0].mapping.tables.rows);
        assert.deepEqual(
            [mapping.rowsAre, mapping.source.column, mapping.target.column],
            ["edges", "caller", "callee"],
            "the file loads with the plan's roles",
        );
        await p.session(async (s) => {
            await s.config.set({ data: { directed: true } });
            // merge-matching-nodes: the spellings of Ann are one person
            const ann = s.data
                .nodes()
                .map((n) => n.id)
                .filter((id) => String(id).trim().toLowerCase() === "ann");
            await s.data.mergeNodes(ann);
        });
        await run(p, "degree", "Degree");
    },

    async walk() {},

    checks: {
        "6 people: the spellings of Ann are one node": async (g) => {
            const names = await g.session((s) =>
                s.data
                    .nodes()
                    .map((n) => String(n.id).trim().toLowerCase())
                    .sort(),
            );
            assert.deepEqual(names, ["ann", "bo", "cy", "di", "ed", "flo"]);
        },
        "20 directed calls, Ann to Bo as 5 parallel edges": async (g) => {
            const { edges, directedness, annBo } = await g.session((s) => {
                const name = (id) => String(id).trim().toLowerCase();
                return {
                    edges: s.data.edges().length,
                    directedness: s.data.statistics({ scope: "all" }).directedness,
                    annBo: s.data.edges().filter((e) => name(e.source) === "ann" && name(e.target) === "bo").length,
                };
            });
            assert.equal(edges, 20);
            assert.equal(directedness, "directed");
            assert.equal(annBo, 5);
        },
        "the self-call Cy to Cy is counted": async (g) =>
            assert.equal(await g.session((s) => s.data.statistics({ scope: "all" }).selfLoopCount), 1),
        "degree ranks Ann first": async (g) => {
            const first = await g.session((s) => {
                const result = s.results.get("degree");
                return [...s.data.nodes()].sort((a, b) => result.node(b.id).value - result.node(a.id).value)[0].id;
            });
            assert.equal(String(first).trim().toLowerCase(), "ann");
        },
    },

    pending: [
        {
            step: 1,
            action: "Aggregate events per pair with a count",
            reason: "capability edge-merge-policy (partial): a file's own repeated edges stay parallel; only a join can merge per pair",
        },
        {
            step: 2,
            action: "Width edges by the per-pair count",
            reason: "needs step 1: there is no count column until events are aggregated",
        },
    ],
    knownBugs: [],
};
