/**
 * W235 Python Problem Set in a Notebook (NetworkX): the problem set's random graph, kept to its
 * largest component, with the measures the students compute (clustering coefficient, degree,
 * eigenvector, betweenness, Louvain), checked against NetworkX's density and transitivity for that
 * component. The notebook widget is missing, so the test plays the student's checks in the app.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W235.
 * fixtures/problem-set.csv is written by fixtures/make-problem-set.mjs (seed 235), which prints the
 * density and transitivity below. The load is the base open itself (the CSV opens with its roles
 * guessed, then is read again with them set), not a project fixture.
 */
import assert from "node:assert/strict";

import { applyLayout, filterCard, loadTables } from "../prepare-data.mjs";
import { resultValues, runFor } from "../prepare-analysis.mjs";

// printed by fixtures/make-problem-set.mjs for the largest component (289 nodes, 890 edges)
const LARGEST = { nodes: 289, edges: 890, density: 0.021386005382545176, transitivity: 0.015041782729805013 };

export default {
    id: "W235",
    name: "Python Problem Set in a Notebook (NetworkX)",
    data: "fixtures/problem-set.csv (300 nodes, 900 edges, written by fixtures/make-problem-set.mjs)",

    async prepare(p) {
        await loadTables(p, { edges: "problem-set.csv", roles: { edges: { weight: "weight" } }, directed: false });
        await filterCard(p, {
            name: "Largest component",
            side: "nodes",
            steps: [{ op: "keep", rule: { kind: "member", of: "largest-component" } }],
        });
        await runFor(p, "clustering-coefficient", "Clustering coefficient");
        await runFor(p, "degree", "Degree");
        await runFor(p, "eigenvector", "Eigenvector");
        await runFor(p, "betweenness", "Betweenness");
        await runFor(p, "louvain", "Louvain");
        await p.session((s) => s.config.set({ data: { knownFields: { edgeWeightMeaning: "strength" } } }));
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
    },

    // every runnable part of this workflow is prepared; its one own step is pending
    async walk() {},

    checks: {
        "the file loads as 300 nodes and 900 edges": async (g) =>
            // the whole graph, not only what the Largest component filter shows
            assert.deepEqual(
                await g.session((s) => [
                    s.data.nodes({ scope: "graph" }).length,
                    s.data.edges({ scope: "graph" }).length,
                ]),
                [300, 900],
            ),
        "the shown graph is the largest component, with NetworkX's density and transitivity": async (g) => {
            // statistics().transitivity is an estimate from sampled wedges (within about 0.01), so the
            // exact value is the Clustering coefficient run's graph transitivity, counted over the
            // run's scope: the shown largest component
            const st = await g.session((s) => {
                const v = s.data.statistics({ scope: "visible" });
                const run = s.runs.list().find((r) => r.algorithm === "clustering-coefficient");
                const transitivity = s.results.get(run.id).graph.transitivity;
                return { nodes: v.nodeCount, edges: v.edgeCount, density: v.density, transitivity };
            });
            assert.equal(st.nodes, LARGEST.nodes);
            assert.equal(st.edges, LARGEST.edges);
            assert.ok(Math.abs(st.density - LARGEST.density) < 1e-9, `density ${st.density}`);
            assert.ok(Math.abs(st.transitivity - LARGEST.transitivity) < 1e-9, `transitivity ${st.transitivity}`);
        },
        "every shown node carries the five measures": async (g) => {
            const visible = await g.session((s) => s.data.nodes({ scope: "visible" }).map((n) => n.id));
            for (const key of ["clustering-coefficient", "degree", "eigenvector", "betweenness", "louvain"]) {
                const values = await resultValues(g, key);
                const missing = visible.filter((id) => values[id] === undefined || values[id] === null);
                assert.deepEqual(missing, [], `${key} on every shown node`);
            }
        },
    },

    pending: [
        {
            step: 1,
            action: "Display the graph inside a Jupyter or Colab notebook",
            reason: "show-the-graph-in-a-notebook is missing",
        },
    ],
    knownBugs: [],
};
