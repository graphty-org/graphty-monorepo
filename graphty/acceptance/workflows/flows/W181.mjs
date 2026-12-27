/**
 * W181 Compare Character Networks Across a Corpus of Plays (DraCor Style): the single-play half of the
 * comparison. Les Miserables stands in for one play's co-occurrence network; the measures a
 * comparison tabulates per play (degree, betweenness, clustering) and the reread with the central
 * character removed are prepared through graphty-element, and the checks read them back. The corpus
 * itself, the per-genre table and the scene records behind a tie are missing in the app, so this
 * workflow has no step of its own to walk.
 *
 * The sample's edge column is shared_chapters (graphty/dist/samples/les-miserables.gml), not weight as
 * the plan's data line says; the strongest tie is read from it.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W181.
 */
import assert from "node:assert/strict";

export default {
    id: "W181",
    name: "Compare Character Networks Across a Corpus of Plays (DraCor Style)",
    data: "Sample 'Les Miserables' (77 nodes, 254 edges, undirected, edge column weight = chapters shared)",

    async prepare(p) {
        await p.openSample("Les Miserables");
        // run-an-algorithm, three times, with the style the app's Run passes (graphty/src/workspace/analyze/run.ts)
        await p.session(
            async (s, runs) => {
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
            },
            [
                ["degree", "Degree"],
                ["betweenness", "Betweenness"],
                ["clustering-coefficient", "Clustering coefficient"],
            ],
        );
        // select-nodes-on-the-canvas (Valjean), then simulate-removing-nodes on the selection
        await p.session(async (s) => {
            await s.selection.apply({ nodes: ["Valjean"] }, "replace", { cause: "user" });
            await s.runs.start("removal-impact", { nodes: ["Valjean"] });
        });
    },

    // Every step this workflow has of its own is pending (below): the corpus is missing in the app.
    async walk() {},

    checks: {
        "Degree, Betweenness and Clustering coefficient finished, each with a value on all 77 nodes": async (g) => {
            const runs = await g.session((s) =>
                ["degree", "betweenness", "clustering-coefficient"].map((key) => {
                    const run = s.runs.list().find((r) => r.algorithm === key);
                    const result = run && s.results.get(run.id);
                    return {
                        key,
                        status: run?.status,
                        measured: s.data.nodes().filter((n) => typeof result?.node(n.id)?.value === "number").length,
                    };
                }),
            );
            for (const run of runs) assert.deepEqual(run, { key: run.key, status: "succeeded", measured: 77 });
        },
        "the highest betweenness is Valjean, then Myriel": async (g) => {
            const top = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "betweenness");
                return s.results
                    .get(run.id)
                    .ranking("value", 2)
                    .map((entry) => entry.id);
            });
            assert.deepEqual(top, ["Valjean", "Myriel"]);
        },
        "the strongest tie is Valjean - Cosette, 31 chapters shared": async (g) => {
            const strongest = await g.session((s) => {
                const edges = [...s.data.edges()].sort((a, b) => Number(b.shared_chapters) - Number(a.shared_chapters));
                return { ends: [edges[0].source, edges[0].target].sort(), weight: Number(edges[0].shared_chapters) };
            });
            assert.deepEqual(strongest, { ends: ["Cosette", "Valjean"], weight: 31 });
        },
        "removing Valjean, simulated, splits the graph into 7 pieces and changes nothing": async (g) => {
            const impact = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "removal-impact");
                const st = s.data.statistics({ scope: "all" });
                return {
                    status: run?.status,
                    graph: run && s.results.get(run.id)?.graph,
                    nodes: st.nodeCount,
                    edges: st.edgeCount,
                };
            });
            assert.equal(impact.status, "succeeded");
            assert.equal(impact.graph.componentsBefore, 1);
            assert.equal(impact.graph.componentsAfter, 7, "61, 10 and five single characters");
            assert.equal(impact.graph.largestAfter, 61);
            assert.equal(impact.graph.removedNodes, 1);
            assert.deepEqual([impact.nodes, impact.edges], [77, 254], "the graph itself keeps every node and edge");
        },
    },

    pending: [
        {
            step: 1,
            action: "Open a corpus of 30 or more play networks with genre and year metadata as one collection",
            reason: "missing capability: no graph collection with per-graph metadata",
        },
        {
            step: 10,
            action: "Tabulate per-play metrics by genre and compare their distributions on shared scales",
            reason: "missing capability: no per-graph metrics table or grouped distribution chart",
        },
        {
            step: 12,
            action: "List the speaker, scene and line records behind a tie",
            reason: "missing capability: no records behind an edge",
        },
    ],
    knownBugs: [],
};
