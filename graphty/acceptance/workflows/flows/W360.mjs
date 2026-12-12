/**
 * W360 What-If Simulation over the Discovered Process: only the removal reading runs. The
 * directly-follows graph fixtures/process-dfg.csv is loaded with its count as the weight, drawn by
 * the Layered engine, and graphty-element's removal impact is run with Check credit selected. The
 * run leaves the graph as it is and reports what removing Check credit would cut: its 9 edges, and
 * no activity cut off, since removal impact reads the graph without direction. Which activities
 * lose every path from Start along edge direction, the simulated throughput and the as-is /
 * scenario overlay are missing.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W360.
 */
import assert from "node:assert/strict";

import { removalImpact } from "../prepare-analysis.mjs";
import { layered, loadProcessMap, waitsForEventLog } from "../fixtures/process-map-state.mjs";

let runId = null;

export default {
    id: "W360",
    name: "What-If Simulation over the Discovered Process",
    data: "fixtures/process-dfg.csv (12 activities, 22 directly-follows edges; From from, To to, Weight count), directed",

    async prepare(p) {
        await loadProcessMap(p);
        await layered(p, "TB");
        runId = await removalImpact(p, { nodes: ["Check credit"] });
    },

    async walk() {},

    checks: {
        "the graph keeps its 12 activities and 22 edges": async (g) =>
            assert.deepEqual(await g.session((s) => s.data.count()), { nodes: 12, edges: 22 }),
        "removing Check credit cuts its 9 edges and cuts off no activity, read without direction": async (g) => {
            const r = await g.session((s, id) => {
                const run = s.runs.get(id);
                const graph = s.results.get(id)?.graph ?? {};
                return {
                    status: run?.status,
                    removedNodes: graph.removedNodes,
                    removedEdges: graph.removedEdges,
                    largestAfter: graph.largestAfter,
                    cutOffShare: graph.cutOffShare,
                    direction: run?.record.caveats.direction,
                };
            }, runId);
            assert.deepEqual(r, {
                status: "succeeded",
                removedNodes: 1,
                removedEdges: 9,
                largestAfter: 11,
                cutOffShare: 0,
                direction: "undirected",
            });
        },
    },

    pending: [
        waitsForEventLog(1, "Create a simulation from a discovered process", "derive-a-process-map"),
        {
            step: 3,
            action: "Read which activities lose every path from Start when Check credit is skipped",
            reason: "removal-impact-analysis partial: graphty-element's removal-impact ignores edge direction and only counts connected pieces (componentsBefore, largestAfter, cutOffShare); it computes no directed reachability from a start node",
        },
        {
            ...waitsForEventLog(4, "Run the scenario simulation and read throughput time with range"),
            reason: "statistics-panel missing: event-log import and process-map derivation are missing in both the app and graphty-element",
        },
        {
            step: 5,
            action: "Show as-is versus scenario on one layout",
            reason: "shared step compare-networks-side-by-side is pending: no overlay of two graph states",
        },
    ],
    knownBugs: [],
};
