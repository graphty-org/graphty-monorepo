/**
 * W389 Air or Maritime Network Hubs and Robustness: the hubs of a route network of 12 places:
 * Degree, Betweenness, Closeness and Louvain, the impact of removing the biggest hub (P01), routes
 * of 4 or more shown on a map, colored by Louvain group. Every runnable step is a shared step, so
 * the walk is empty and the checks read the deliverable. Rolling airports into city markets, the
 * one-at-a-time robustness curve and sizing by weighted strength are missing.
 *
 * The prepared layout is the plan's globe: the 3D dimension first, then the location map.
 *
 * Data: fixtures/od-flows.csv (From from, To to, Weight trips) with the design studio's
 * pantries.csv (Key id), directed; P13 left out, the repeated P03 -> P10 row merged.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W389.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import { declareLocation, removalImpact, runFor } from "../prepare-analysis.mjs";
import { card } from "../fixtures/process-map-state.mjs";
import { binding, layoutNow, openFlows, runValues, unplaced } from "../fixtures/survey-flow-genetics-state.mjs";

export default {
    id: "W389",
    name: "Air or Maritime Network Hubs and Robustness",
    data: "fixtures/od-flows.csv (From from, To to, Weight trips) with design/ui/studio/tool/files/pantries.csv (Key id), directed, unknown ends left out: 12 places, 17 flows after the repeated row is merged",

    async prepare(p) {
        await openFlows(p);
        await runFor(p, "degree", "Degree");
        await runFor(p, "betweenness", "Betweenness");
        await runFor(p, "closeness", "Closeness");
        const louvain = await runFor(p, "louvain", "Louvain");
        await removalImpact(p, { nodes: ["P01"] });
        await card(p, "Large routes", "edges", [
            { op: "keep", rule: { kind: "range", attribute: "data.trips", min: 4 } },
        ]);
        await declareLocation(p);
        await p.session(async (s) => {
            await s.layout.setDimension("3d");
            await s.layout.set("location-map", { options: { mapScale: 6, flatNodeScale: 2 } });
            await s.layout.settle();
        });
        await bindStyle(p, "node.color", { run: louvain });
    },

    async walk() {},

    checks: {
        "Degree, Betweenness, Closeness and Louvain finished": async (g) => {
            for (const key of ["degree", "betweenness", "closeness", "louvain"])
                assert.equal((await runValues(g, key)).status, "succeeded", key);
        },
        "P01 ranks first by degree and by betweenness": async (g) => {
            for (const key of ["degree", "betweenness"]) {
                const { values } = await runValues(g, key);
                const top = Object.entries(values).sort((a, b) => b[1] - a[1])[0][0];
                assert.equal(top, "P01", `${key}: ${JSON.stringify(values)}`);
            }
        },
        "removing P01 splits the one piece into 3": async (g) => {
            const r = await g.session((s) => {
                const run = [...s.runs.list()].reverse().find((x) => x.algorithm === "removal-impact");
                return { status: run?.status, params: run?.params?.nodes, graph: s.results.get(run.id)?.graph };
            });
            assert.equal(r.status, "succeeded");
            assert.deepEqual(r.params, ["P01"]);
            assert.deepEqual([r.graph?.componentsBefore, r.graph?.componentsAfter], [1, 3], JSON.stringify(r));
        },
        "the globe placed every place and color binds the Louvain group": async (g) => {
            assert.equal((await layoutNow(g)).id, "location-map");
            assert.equal(await g.session((s) => s.layout.dimension), "3d");
            assert.deepEqual(await unplaced(g), []);
            assert.match(JSON.stringify((await binding(g, "node.color"))?.by), /louvain/i);
        },
    },

    pending: [
        {
            step: 1,
            action: "Roll airports into city markets up into one node per group, summing edges",
            reason: "spatial-aggregation (partial): only the AI assistant can collapse groups",
        },
        {
            step: 2,
            action: "Remove airports one at a time in rank order and plot the largest component",
            reason: "removal-impact-analysis (missing): no one-at-a-time removal curve",
        },
        {
            step: 3,
            action: "Size nodes by strength (passengers)",
            reason: "visual-encoding-nodes (missing): no weighted strength result",
        },
    ],
    knownBugs: [],
};
