/**
 * W423 Draw a Causal DAG, Mark Roles, Read Adjustment Sets and Report: a small causal DAG (a stand-in
 * for one drawn by hand) with role and time columns. Prepared: the graph directed, every edge with a
 * normal arrowhead, Layered left to right, Every route and the shortest path from Smoking to Cancer
 * following edge direction, one layer per role above them (Exposure, Outcome and Unobserved
 * colored, Adjusted boxed), and an assumption note. The walk reads the legend. Drawing the DAG,
 * classifying causal paths, adjustment sets and the DAGitty export are missing in the app. The role
 * layers are added after the paths (the plan adds them first) so they sit above the paths' layers.
 *
 * Data: fixtures/causal-dag.gml (made by fixtures/make-research-network-files.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W423.
 */
import assert from "node:assert/strict";

import { legendNames, showLegend } from "../prepare-analysis.mjs";
import { applyLayout, latestPath, latestRoutes, look } from "../prepare-data.mjs";

const ROLES = [
    ["Exposure", "exposure", { "node.color": "#2E7D32" }],
    ["Outcome", "outcome", { "node.color": "#1565C0" }],
    ["Unobserved", "unobserved", { "node.color": "#9E9E9E" }],
    ["Adjusted", "adjusted", { "node.shape": "rectangle" }],
];
const NOTE = "Assume no unmeasured confounding of Diet and Cancer";

export default {
    id: "W423",
    name: "Draw a Causal DAG, Mark Roles, Read Adjustment Sets and Report",
    data: "fixtures/causal-dag.gml (8 variables with role and time columns, 10 directed edges)",

    async prepare(p) {
        await p.openFile("causal-dag.gml");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [8, 10]);
        await p.session(async (s) => {
            await s.config.set({ data: { directed: true } });
            const edges = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
            await s.styles.update(edges.id, { set: { ...edges.set, "edge.arrowHead": "normal" } });
        });
        await applyLayout(p, "graphviz-dot", { options: { rankdir: "LR" } });
        await p.session(
            async (s, o) => {
                await s.selection.apply({ nodes: ["Smoking", "Cancer"] }, "replace");
                await s.runs.start(
                    "all-paths",
                    { source: "Smoking", target: "Cancer", direction: "out", maxLength: 8 },
                    { style: { name: "Every route" } },
                );
                await s.runs.start(
                    "shortest-path",
                    { source: "Smoking", target: "Cancer", direction: "out" },
                    { style: { name: "Shortest path" } },
                );
                // The role layers go on top of the paths' layers, as a reader adds them after the
                // analysis: the paths' color would otherwise paint over Smoking and Cancer, and the
                // key names only what is drawn. The paths' edges keep their color.
                await s.styles.settled();
                for (const [name, role, set] of o.roles)
                    await s.styles.add({
                        name,
                        target: "node",
                        selector: { match: "expression", where: `data.role == '${role}'` },
                        set,
                    });
                await s.notes.add({ text: o.text, tags: ["assumption"], targets: [{ graph: true }] });
            },
            { roles: ROLES, text: NOTE },
        );
    },

    async walk(u) {
        await u.step("5. Read the Legend card for the deliverable", () => showLegend(u));
    },

    checks: {
        "each role layer counts exactly its one node": async (g) =>
            assert.deepEqual(
                await g.session(
                    (s, names) =>
                        names.map((name) => s.styles.counts(s.styles.list().find((l) => l.name === name).id).matched),
                    ROLES.map((r) => r[0]),
                ),
                [1, 1, 1, 1],
            ),
        "every edge ends in a normal arrowhead": async (g) => {
            const heads = await look(g, "edge", "edge.arrowHead");
            assert.ok(
                Object.values(heads).every((h) => h === "normal"),
                JSON.stringify(heads),
            );
        },
        "Layered left to right puts each edge's source before its target": async (g) => {
            const pairs = await g.session((s) =>
                s.data
                    .edges()
                    .map((e) => [e.source, e.target, s.positions.get(e.source).x, s.positions.get(e.target).x]),
            );
            for (const [a, b, xa, xb] of pairs) assert.ok(xa < xb, `${a} (${xa}) is left of ${b} (${xb})`);
        },
        "the shortest route following edge direction is Smoking, Tar, Cancer": async (g) =>
            assert.deepEqual((await latestPath(g)).nodes, ["Smoking", "Tar", "Cancer"]),
        "Every route holds Smoking, Tar, Cancer": async (g) => {
            const { routes } = await latestRoutes(g);
            assert.ok(routes.includes("Smoking Tar Cancer"), JSON.stringify(routes));
        },
        "the assumption note is there": async (g) =>
            assert.deepEqual(await g.session((s) => s.notes.list().map((n) => [n.text, [...(n.tags ?? [])]])), [
                [NOTE, ["assumption"]],
            ]),
        "the Legend card names every role layer": (g) =>
            legendNames(
                g,
                ROLES.map((r) => r[0]),
            ),
    },

    pending: [
        {
            step: 1,
            action: "Create a new model",
            reason: "draw-a-graph-by-hand (pending: missing): Only the Assistant or Paste add nodes and edges; no canvas authoring. 'New project' itself exists.",
        },
        {
            step: 2,
            action: "Draw nodes and arrows by keyboard and double-click",
            reason: "draw-a-graph-by-hand (pending: missing): Only the Assistant or Paste add nodes and edges; no canvas authoring. 'New project' itself exists.",
        },
        {
            step: 3,
            action: "Read biasing and causal paths and ancestor classes",
            reason: "missing (causal-path-analysis): No causal path analysis",
        },
        {
            step: 4,
            action: "Get minimal adjustment sets",
            reason: "missing (causal-path-analysis): No adjustment-set computation",
        },
        {
            step: 6,
            action: "Export DAGitty model code",
            reason: "missing (causal-model-formats): No DAGitty or BIF writer",
        },
    ],
    knownBugs: [],
};
