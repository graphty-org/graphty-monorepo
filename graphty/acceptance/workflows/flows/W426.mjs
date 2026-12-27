/**
 * W426 Build, Learn, Query and Validate a Bayesian Network: the causal DAG of W423, whose kind column
 * (decision, utility, chance) stands in for a Bayesian network's structure. Prepared: node shape by
 * kind, Layered top to bottom, removing Tar simulated, and a saved camera "Model". The walk reads the
 * legend. Drawing the network by hand, BIF import, grouping into submodels (reached only through the
 * Assistant) and inference with belief bars are missing in the app.
 *
 * Data: fixtures/causal-dag.gml (made by fixtures/make-research-network-files.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W426.
 */
import assert from "node:assert/strict";

import { legendNames, removalImpact, showLegend } from "../prepare-analysis.mjs";
import { applyLayout, bindStyle, legendShows, look } from "../prepare-data.mjs";

export default {
    id: "W426",
    name: "Build, Learn, Query and Validate a Bayesian Network",
    data: "fixtures/causal-dag.gml (8 variables with a kind column, 10 directed edges)",

    async prepare(p) {
        await p.openFile("causal-dag.gml");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [8, 10]);
        await bindStyle(p, "node.shape", "kind");
        await applyLayout(p, "graphviz-dot", { options: { rankdir: "TB" } });
        await removalImpact(p, { nodes: ["Tar"] });
        await p.session((s) => s.views.save([{ name: "Model" }]));
    },

    async walk(u) {
        await u.step("5. Read the Legend card for the deliverable", () => showLegend(u));
    },

    checks: {
        "three node shapes, one per kind": async (g) => {
            const nodes = await g.session((s) => s.data.nodes());
            const shapes = await look(g, "node", "node.shape");
            const by = {};
            for (const n of nodes) {
                by[n.kind] ??= new Set();
                by[n.kind].add(shapes[n.id]);
            }
            assert.deepEqual(Object.keys(by).sort(), ["chance", "decision", "utility"]);
            for (const set of Object.values(by)) assert.equal(set.size, 1, JSON.stringify(shapes));
            assert.equal(new Set(Object.values(by).map((set) => [...set][0])).size, 3);
        },
        "Layered top to bottom puts every edge's source above its target": async (g) => {
            const drops = await g.session((s) =>
                s.data.edges().map((e) => s.positions.get(e.source).y - s.positions.get(e.target).y),
            );
            assert.ok(
                drops.every((d) => d > 0),
                `every source is higher than its target: ${JSON.stringify(drops)}`,
            );
        },
        "the removal-impact result for Tar is there and the graph is unchanged": async (g) =>
            assert.deepEqual(
                await g.session((s) => ({
                    run: s.runs.list().some((r) => r.algorithm === "removal-impact" && r.status === "succeeded"),
                    counts: [s.data.nodes().length, s.data.edges().length],
                })),
                { run: true, counts: [8, 10] },
            ),
        "the camera Model is saved": async (g) => assert.ok(await g.session((s) => s.views.has("Model"))),
        "the Legend card shows the shape by kind: decision, utility and chance": async (g) => {
            await legendShows(g, [["node.shape", "kind"]]);
            await legendNames(g, ["decision", "utility", "chance"]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Draw the causal web by hand",
            reason: "draw-a-graph-by-hand (pending: missing): Only the Assistant or Paste add nodes and edges; no canvas authoring. 'New project' itself exists.",
        },
        {
            step: 2,
            action: "Or open a BIF network",
            reason: "missing (causal-model-formats): No BIF reader; test opens GML",
        },
        {
            step: 3,
            action: "Group parts into submodels",
            reason: "collapse-a-group (pending: assistant only): only the AI Assistant reaches group collapse; graphty-element has session.groups.collapse, which a prepare could call, but no form or menu does",
        },
        {
            step: 4,
            action: "Compile and show belief bars; enter evidence and update",
            reason: "missing (probabilistic-inference): No inference engine",
        },
    ],
    knownBugs: [],
};
