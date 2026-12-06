/**
 * W153 Threshold Sweep and Graph Metrics Across Densities: one subject's weighted brain network,
 * thresholded by two filter cards to its 6 strongest edges, with Degree, Clustering coefficient,
 * Betweenness and Louvain run on what the cards show. The sweep over thresholds, the null ensemble,
 * the subject set and the global measures are missing in the app, so the test proves one subject at
 * one threshold and has no step of its own to walk.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W153.
 * Correction to the plan, from the source: "Open a file" reads a CSV edge list as directed until
 * the reader says otherwise, so the prepare sets it undirected as the Fields panel does
 * (s.config.set({ data: { directed: false } })).
 */
import assert from "node:assert/strict";

const RUNS = [
    ["degree", "Degree"],
    ["clustering-coefficient", "Clustering coefficient"],
    ["betweenness", "Betweenness"],
    ["louvain", "Louvain"],
];

export default {
    id: "W153",
    name: "Threshold Sweep and Graph Metrics Across Densities",
    data: "fixtures/brain-edges.csv (12 regions, 34 edges, columns source,target,weight,length), opened as an undirected weighted edge list",

    async prepare(p) {
        await p.openFile("brain-edges.csv");
        await p.session(async (s) => {
            // load-tables-with-column-roles: From, To and Weight are guessed; the graph is undirected
            await s.config.set({ data: { directed: false } });
            // add-a-filter-card, twice
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "range", attribute: "data.weight", min: 0 },
                name: "Positive",
            });
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "range", attribute: "data.weight", min: 0.5 },
                name: "Threshold 0.5",
            });
        });
        // run-an-algorithm, after the cards, with the style the app's Run passes (graphty/src/workspace/analyze/run.ts)
        await p.session(async (s, runs) => {
            const palettes = s.catalog
                .palettes()
                .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                .map((palette) => palette.id);
            for (const [key, name] of runs)
                await s.runs.start(
                    key,
                    {},
                    {
                        style: {
                            name,
                            groups: "layers",
                            groupName: ({ rank, taken }) => {
                                let n = rank;
                                while (taken.includes(`Group ${n}`)) n += 1;
                                return `Group ${n}`;
                            },
                            groupPalettes: palettes,
                        },
                    },
                );
        }, RUNS);
    },

    // Every runnable step of this workflow is a shared step, proven in its own test.
    async walk() {},

    checks: {
        "the thresholded graph is 12 regions, 6 edges and 6 components": async (g) => {
            const st = await g.session((s) => {
                const v = s.data.statistics({ scope: "visible" });
                return { nodes: v.nodeCount, edges: v.edgeCount, components: v.components.count, density: v.density };
            });
            assert.deepEqual(
                { nodes: st.nodes, edges: st.edges, components: st.components },
                { nodes: 12, edges: 6, components: 6 },
            );
            assert.ok(Math.abs(st.density - 6 / 66) < 1e-9, `density ${st.density}`);
        },
        "each of the four runs has a value for every shown node and ran on the 6 shown edges": async (g) => {
            const runs = await g.session(
                (s, keys) =>
                    keys.map((key) => {
                        const run = s.runs.list().find((r) => r.algorithm === key);
                        const result = run && s.results.get(run.id);
                        return {
                            key,
                            status: run?.status,
                            edges: run?.record.scope.edges,
                            missing: s.data
                                .nodes({ scope: "visible" })
                                .filter((n) => !result?.node(n.id))
                                .map((n) => n.id),
                        };
                    }),
                RUNS.map(([key]) => key),
            );
            for (const r of runs) assert.deepEqual(r, { key: r.key, status: "succeeded", edges: 6, missing: [] });
        },
    },

    pending: [
        {
            step: 1,
            action: "Load one matrix per subject with group ids",
            reason: "pending: missing (shared step load-a-graph-set): a project holds one combined graph; no per-subject graph set",
        },
        {
            step: 2,
            action: "Sweep thresholds 0.05 to 0.5 in steps and recompute metrics at each",
            reason: "missing: capability threshold-sweep; no automatic sweep; each threshold is set by hand",
        },
        {
            step: 3,
            action: "Generate degree-preserving random networks for normalized clustering and small-worldness",
            reason: "pending: missing (shared step generate-a-null-ensemble): only an Erdos-Renyi Generator exists; no degree-preserving rewiring or ensembles",
        },
        {
            step: 4,
            action: "Read global efficiency, rich club and assortativity",
            reason: "missing: capability statistics-panel; these measures are not in the app, graphty-element or algorithms",
        },
    ],
    knownBugs: [],
};
