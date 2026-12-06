/**
 * W48 Benchmarking Community Methods Against Planted Partitions: an LFR benchmark graph (250 nodes,
 * mixing 0.3, seed 1) whose nodes carry the planted community (the generator's node column
 * "community"), and three community methods run on it with seeds: Louvain, Leiden (re-executed to
 * show it is reproducible) and label propagation. A generated graph needs an open project, so the
 * base open is a sample, replaced by the generated graph as the app's start page does. Every
 * runnable step is a shared step, so the walk is empty; recovery scoring, the mixing grid and the
 * method comparison are pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W48.
 */
import assert from "node:assert/strict";

// the Leiden groups before the re-execution, recorded by the prepare
let leidenBefore = null;

const METHODS = ["louvain", "leiden", "label-propagation"];

export default {
    id: "W48",
    name: "Benchmarking Community Methods Against Planted Partitions",
    data: "Generated graph: LFR benchmark (graph-samples generator 'lfr'), 250 nodes, mixing 0.3, seed 1",

    async prepare(p) {
        await p.openSample("Florentine families");
        leidenBefore = await p.session(async (s) => {
            // open-a-generated-graph: the LFR benchmark, replacing the sample
            await s.data.generate("lfr", { n: 250, mixing: 0.3, seed: 1 }, { mode: "replace" });
            // run-an-algorithm, three methods, with the style the app's Run passes
            const style = (name) => ({
                name,
                groups: "layers",
                groupName: ({ rank, taken }) => {
                    let n = rank;
                    while (taken.includes(`Group ${n}`)) n += 1;
                    return `Group ${n}`;
                },
                groupPalettes: s.catalog
                    .palettes()
                    .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                    .map((palette) => palette.id),
            });
            await s.runs.start("louvain", {}, { seed: 1, style: style("Louvain") });
            const leiden = s.runs.start("leiden", { randomSeed: 1 }, { style: style("Leiden") });
            await leiden;
            await s.runs.start("label-propagation", { randomSeed: 1 }, { style: style("Label propagation") });
            const before = Object.fromEntries(
                s.data.nodes().map((n) => [n.id, s.results.get(leiden.id).node(n.id)?.group]),
            );
            // the same settings re-executed, for the reproducibility check
            await s.runs.get(leiden.id).rerun();
            return before;
        });
    },

    // every runnable step of this workflow is a shared step, prepared above
    async walk() {},

    checks: {
        "the graph is 250 nodes, each carrying its planted community": async (g) => {
            const nodes = await g.nodes();
            assert.equal(nodes.length, 250);
            assert.deepEqual(
                nodes.filter((n) => typeof n.community !== "number").map((n) => n.id),
                [],
            );
        },
        "each of the three methods has a group on every node": async (g) => {
            const missing = await g.session((s, methods) => {
                const out = {};
                for (const algorithm of methods) {
                    const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === algorithm);
                    out[algorithm] = run
                        ? s.data
                              .nodes()
                              .filter((n) => typeof s.results.get(run.id).node(n.id)?.group !== "number")
                              .map((n) => n.id).length
                        : "no run";
                }
                return out;
            }, METHODS);
            assert.deepEqual(missing, { louvain: 0, leiden: 0, "label-propagation": 0 });
        },
        "the Leiden groups are the same after it is re-executed": async (g) => {
            const after = await g.session((s) => {
                const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "leiden");
                return Object.fromEntries(s.data.nodes().map((n) => [n.id, s.results.get(run.id).node(n.id)?.group]));
            });
            assert.deepEqual(after, leidenBefore);
        },
        "each run's record names its seed": async (g) => {
            const seeds = await g.session(
                (s, methods) =>
                    Object.fromEntries(
                        methods.map((algorithm) => {
                            const record = s.runs.get(
                                s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === algorithm).id,
                            ).record;
                            return [algorithm, algorithm === "louvain" ? record.seed : record.params.randomSeed];
                        }),
                    ),
                METHODS,
            );
            assert.deepEqual(seeds, { louvain: 1, leiden: 1, "label-propagation": 1 });
        },
    },

    pending: [
        {
            step: 5,
            action: "Score a result against the planted column (NMI)",
            reason: "element-only: partition agreement (NMI) lives in algorithms; no app control scores a result against a column",
        },
        {
            step: 6,
            action: "Run the grid over mu with error bars",
            reason: "missing: no benchmark runner over a grid of mixing values with error bars",
        },
        {
            step: 7,
            action: "Compare methods side by side",
            reason: "pending shared step compare-networks-side-by-side (missing: no result comparison)",
        },
    ],
    knownBugs: [],
};
