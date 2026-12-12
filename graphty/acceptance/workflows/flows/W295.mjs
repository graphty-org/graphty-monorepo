/**
 * W295 Matrix Input -- Adjacency, Similarity and Distance Matrices to a Thresholded Network: a
 * similarity matrix thresholded at 0.5, with the cutoff recorded and its edge count, density and
 * components visible. The app has no matrix import, so the data is the matrix's upper triangle as an
 * edge table, fixtures/similarity-edges.csv (6 items A-F, 15 pairs; exactly A-B, A-C, B-C and D-E
 * reach 0.5); opening the square matrix itself and comparing two cutoffs are pending. Every runnable
 * step is shared, so the test is the prepared state and the deliverable check.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W295.
 */
import assert from "node:assert/strict";

import { run } from "../fixtures/prepared-state.mjs";

export default {
    id: "W295",
    name: "Matrix Input - Adjacency, Similarity and Distance Matrices to a Thresholded Network",
    data: "fixtures/similarity-edges.csv (From: source, To: target, Weight: similarity), undirected",

    async prepare(p) {
        // load-tables-with-column-roles: "Open a file" guesses these roles; the check below holds it to them
        await p.openFile("similarity-edges.csv");
        const mapping = await p.session((s) => s.data.sources()[0].mapping.tables.rows);
        assert.deepEqual(
            [mapping.rowsAre, mapping.source.column, mapping.target.column, mapping.weight],
            ["edges", "source", "target", "similarity"],
            "the file loads with the plan's roles",
        );
        await p.session(async (s) => {
            await s.config.set({ data: { directed: false } });
            // add-a-filter-card: keep the edges at or above the cutoff. A keep rule on an edge value
            // keeps only the nodes at the ends of the kept edges unless it says otherwise; a
            // thresholded network keeps every item (F stays as an isolate), so it reads "all".
            const similarity = "data.similarity";
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "range", attribute: similarity, min: 0.5, nodes: "all" },
                name: "Cutoff 0.5",
            });
        });
        // run-an-algorithm: components, after the filter
        await run(p, "components", "Connected components");
    },

    async walk() {},

    checks: {
        "with the cutoff on, 4 of the 15 edges and all 6 items show": async (g) => {
            const st = await g.session((s) => {
                const v = s.data.statistics({ scope: "visible" });
                return {
                    nodes: v.nodeCount,
                    edges: v.edgeCount,
                    density: v.density,
                    all: s.data.edges({ scope: "graph" }).length,
                };
            });
            assert.equal(st.all, 15);
            assert.equal(st.edges, 4);
            assert.equal(st.nodes, 6);
            assert.ok(Math.abs(st.density - 4 / 15) < 1e-9, `density ${st.density} is 4 of 15 possible pairs`);
        },
        "components reports 3: A-B-C, D-E and F alone": async (g) => {
            const groups = await g.session((s) => {
                const result = s.results.get(s.runs.list().find((r) => r.algorithm === "components").id);
                const by = {};
                for (const n of s.data.nodes({ scope: "graph" })) {
                    const key = JSON.stringify(result.node(n.id)?.group);
                    by[key] ??= [];
                    by[key].push(String(n.id));
                }
                return Object.values(by)
                    .map((ids) => ids.sort().join(""))
                    .sort();
            });
            assert.deepEqual(groups, ["ABC", "DE", "F"]);
        },
        "the filter card records the cutoff in its name": async (g) => {
            const cards = await g.session((s) => s.visibility.conditions.map((c) => ({ name: c.name, on: c.on })));
            assert.deepEqual(cards, [{ name: "Cutoff 0.5", on: true }]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Open a square matrix directly",
            reason: "shared step import-an-adjacency-matrix is pending (capability matrix-import missing); the fixture is the matrix already as an edge table",
        },
        {
            step: 2,
            action: "Compare two cutoffs side by side",
            reason: "shared step compare-networks-side-by-side is pending (missing)",
        },
    ],
    knownBugs: [],
};
