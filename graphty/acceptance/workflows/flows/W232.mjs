/**
 * W232 Algorithms Learner - Draw a Graph, Step Through an Algorithm, Check the Hand Trace: a
 * learner's 8-vertex weighted graph with its weights labeled, the shortest path from A to H and the
 * minimum spanning tree, checked against the hand trace. Drawing by hand, stepping through the
 * algorithm and the matrix view are missing, so the comparison is only the final results.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W232.
 * fixtures/hand-trace.csv: the unique shortest path A-C-E-G-F-H has length 9, and the unique
 * minimum spanning tree is A-B, A-C, C-E, E-D, E-G, G-F, F-H (every edge left out is the strict
 * maximum of a cycle).
 */
import assert from "node:assert/strict";

import { bindStyle, loadTables } from "../prepare-data.mjs";
import { runFor, selectNodes } from "../prepare-analysis.mjs";

const TREE = ["A B", "A C", "C E", "D E", "E G", "F G", "F H"];
const pair = (a, b) => [String(a), String(b)].sort().join(" ");

export default {
    id: "W232",
    name: "Algorithms Learner - Draw a Graph, Step Through an Algorithm, Check the Hand Trace",
    data: "fixtures/hand-trace.csv (8 vertices A-H, 12 undirected weighted rows)",

    async prepare(p) {
        // paste-data's prepared form: the same text opened as a file
        // the weights are distances: a weight whose meaning is not stated is read only by algorithms
        // that read a strength, so the spanning tree and the shortest path would ignore it
        await loadTables(p, {
            edges: "hand-trace.csv",
            roles: { edges: { weight: "weight", weightMeaning: "distance" } },
            directed: false,
        });
        await bindStyle(p, "edge.label", "weight");
        await selectNodes(p, ["A"]);
        await p.session(async (s) => {
            const run = s.runs.start(
                "shortest-path",
                { source: "A", target: "H" },
                { style: { name: "Shortest path" } },
            );
            await run;
        });
        await runFor(p, "kruskal", "Minimum spanning tree");
    },

    // every runnable part of this workflow is prepared; its own steps are pending
    async walk() {},

    checks: {
        "the graph is the hand trace's 8 vertices and 12 edges": async (g) =>
            assert.deepEqual(await g.session((s) => [s.data.nodes().length, s.data.edges().length]), [8, 12]),
        "the minimum spanning tree marks exactly the 7 tree edges": async (g) => {
            const chosen = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "kruskal");
                const result = s.results.get(run.id);
                return s.data
                    .edges()
                    .filter((e) => result.edge(e.id)?.in === true)
                    .map((e) => [e.source, e.target]);
            });
            assert.deepEqual(chosen.map(([a, b]) => pair(a, b)).sort(), TREE);
        },
        "the shortest path from A to H has length 9 along A, C, E, G, F, H": async (g) => {
            const path = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
                const result = s.results.get(run.id);
                const order = s.data
                    .nodes()
                    .filter((n) => result.node(n.id)?.onPath === true)
                    .sort((a, b) => result.node(a.id).order - result.node(b.id).order)
                    .map((n) => String(n.id));
                return { cost: result.graph.cost, order };
            });
            assert.deepEqual(path, { cost: 9, order: ["A", "C", "E", "G", "F", "H"] });
        },
        "every edge is labeled with its weight": async (g) => {
            const labels = await g.session((s) =>
                s.data
                    .edges()
                    .map((e) => [String(s.styles.explain({ edge: e.id }).merged["edge.label"]), String(e.weight)]),
            );
            for (const [label, weight] of labels) assert.equal(label, weight);
        },
    },

    pending: [
        {
            step: 1,
            action: "Click to add vertices and drag to connect them",
            reason: "draw-a-graph-by-hand is missing: only the Assistant or Paste add nodes and edges; no canvas authoring",
        },
        {
            step: 2,
            action: "Step through the algorithm: previous, next, play; distances, queue and visited order",
            reason: "step-through-an-algorithm is missing",
        },
        {
            step: 3,
            action: "Show the adjacency matrix beside the drawing",
            reason: "show-an-adjacency-matrix is missing: no matrix view in the app or graphty-element",
        },
    ],
    knownBugs: [],
};
