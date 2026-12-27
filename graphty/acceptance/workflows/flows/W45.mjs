/**
 * W45 Percolation and Robustness to Failure and Attack: the single-removal part of a robustness
 * study on Les Miserables. Degree and Betweenness are measured, the three most connected characters
 * are selected, and the removal-impact algorithm reports what removing them does to the graph.
 * Every runnable step of this workflow is a shared step, so the walk is empty and the test is the
 * prepared state plus the plan's deliverable check; the removal sweep and its curve are pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W45.
 */
import assert from "node:assert/strict";

export default {
    id: "W45",
    name: "Percolation and Robustness to Failure and Attack",
    data: "Sample: Les Miserables (77 nodes, 254 edges): Valjean is a cut node, so removing the top-degree nodes splits the graph",

    async prepare(p) {
        await p.openSample("Les Miserables");
        await p.session(async (s) => {
            // run-an-algorithm, with the style the app's Run passes (graphty/src/workspace/analyze/run.ts)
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
            await s.runs.start("degree", {}, { style: style("Degree") });
            await s.runs.start("betweenness", {}, { style: style("Betweenness") });
            // select-nodes-on-the-canvas: the three highest-Degree nodes, read from the result
            const degree = s.results.get("degree");
            const top = s.data
                .nodes()
                .map((n) => n.id)
                .sort((a, b) => degree.node(b).value - degree.node(a).value)
                .slice(0, 3);
            await s.selection.apply({ nodes: top }, "replace", { cause: "user" });
            // simulate-removing-nodes: removal impact of the selection
            await s.runs.start("removal-impact", { nodes: top });
        });
    },

    // every runnable step of this workflow is a shared step, prepared above
    async walk() {},

    checks: {
        "the graph is one component before any removal": async (g) =>
            assert.equal(await g.session((s) => s.data.statistics({ scope: "all" }).components.count), 1),
        "the selection is the three highest-Degree characters": async (g) => {
            const { selected, top } = await g.session((s) => {
                const degree = s.results.get("degree");
                const sorted = s.data
                    .nodes()
                    .map((n) => [n.id, degree.node(n.id).value])
                    .sort((a, b) => b[1] - a[1]);
                return {
                    selected: [...s.selection.nodes].sort(),
                    top: sorted
                        .slice(0, 3)
                        .map(([id]) => id)
                        .sort(),
                };
            });
            assert.deepEqual(selected, top);
            assert.ok(selected.includes("Valjean"), `Valjean is among them: ${JSON.stringify(selected)}`);
        },
        "removing them splits the graph: more than one component, the largest under 74 nodes": async (g) => {
            const graph = await g.session((s) => {
                const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "removal-impact");
                return { status: run.status, graph: s.results.get(run.id).graph };
            });
            assert.equal(graph.status, "succeeded");
            const { componentsBefore, componentsAfter, largestAfter } = graph.graph;
            assert.equal(componentsBefore, 1);
            assert.ok(componentsAfter > 1, `more than one component after removal: ${JSON.stringify(graph.graph)}`);
            assert.ok(largestAfter < 74, `the largest component is under 74 nodes: ${JSON.stringify(graph.graph)}`);
        },
        "every node carries its Degree and Betweenness values": async (g) => {
            const missing = await g.session((s) =>
                s.data
                    .nodes()
                    .filter(
                        (n) =>
                            typeof s.results.get("degree").node(n.id)?.value !== "number" ||
                            typeof s.results.get("betweenness").node(n.id)?.value !== "number",
                    )
                    .map((n) => n.id),
            );
            assert.deepEqual(missing, []);
        },
    },

    pending: [
        {
            step: 7,
            action: "Sweep removal fractions (random and targeted, with/without recomputation) and plot the giant-component curve",
            reason: "missing: no removal sweep (random and targeted fractions, with or without recomputation) and no giant-component curve, robustness R or critical fraction; shared pending step run-a-removal-sweep names the same gap",
        },
    ],
    knownBugs: [],
};
