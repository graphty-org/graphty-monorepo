/**
 * W429 Causal Root-Cause Analysis on a Service or Business Graph: six services with every call
 * already reversed into cause -> effect and a precomputed attribution score. Prepared: nodes colored
 * by attribution, Layered top to bottom, the shortest route from db to gateway, removing payments
 * simulated, and gateway's direct causes selected. The walk reads the legend. Reversing every arrow,
 * attribution with confidence intervals and anomaly scoring are missing in the app; the fixture
 * holds the reversed edges and the score.
 *
 * Against the plan's order: simulating a removal selects the removed node first (as the inspector's
 * action does), which would replace the upstream selection the deliverable reads, so the removal is
 * prepared before the upstream selection.
 *
 * Data: fixtures/services.graphty.json (services-nodes.csv and services-causes.csv loaded with their
 * roles, built by fixtures/build-research-network-projects.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W429.
 */
import assert from "node:assert/strict";

import { cutOff, hideRunLayers, removalImpact, showLegend } from "../prepare-analysis.mjs";
import { applyLayout, bindStyle, latestPath, legendShows, look } from "../prepare-data.mjs";

export default {
    id: "W429",
    name: "Causal Root-Cause Analysis on a Service or Business Graph",
    data: "fixtures/services.graphty.json (6 services, 5 cause -> effect edges, attribution scores)",

    async prepare(p) {
        await p.openProject("services.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [6, 5]);
        assert.deepEqual(await p.session((s) => s.data.issues().map((i) => i.code)), []);
        await bindStyle(p, "node.color", "attribution");
        await applyLayout(p, "graphviz-dot", { options: { rankdir: "TB" } });
        const path = await p.session(async (s) => {
            const run = s.runs.start(
                "shortest-path",
                { source: "db", target: "gateway", direction: "out" },
                { style: { name: "Shortest path" } },
            );
            await run;
            return run.id;
        });
        const removal = await removalImpact(p, { nodes: ["payments"] });
        // the runs' own color layers sit above the Everything layer and would paint over the
        // attribution colors, so the reader switches them off
        await hideRunLayers(p, [path, removal]);
        await p.session(async (s) => {
            await s.selection.apply({ neighborsOf: ["gateway"], depth: 1, direction: "in" }, "replace", {
                cause: "user",
            });
        });
    },

    async walk(u) {
        await u.step("4. Read the Legend card for the deliverable", () => showLegend(u));
    },

    checks: {
        "db, with the highest attribution, has a color no other service has": async (g) => {
            const colors = await look(g, "node", "node.color");
            const others = Object.entries(colors)
                .filter(([id]) => id !== "db")
                .map(([, c]) => c);
            assert.ok(!others.includes(colors.db), JSON.stringify(colors));
            assert.ok(new Set(Object.values(colors)).size > 2, JSON.stringify(colors));
        },
        "the route is db, payments, orders, gateway": async (g) =>
            assert.deepEqual((await latestPath(g)).nodes, ["db", "payments", "orders", "gateway"]),
        "the upstream selection holds gateway, auth and orders": async (g) =>
            assert.deepEqual(await g.session((s) => [...s.selection.nodes].map(String).sort()), [
                "auth",
                "gateway",
                "orders",
            ]),
        "removing payments cuts db off from gateway, and the graph stays 6 and 5": async (g) => {
            assert.ok((await cutOff(g)).includes("db"), JSON.stringify(await cutOff(g)));
            assert.deepEqual(await g.session((s) => [s.data.nodes().length, s.data.edges().length]), [6, 5]);
        },
        "the Legend card shows the attribution scale": (g) => legendShows(g, [["node.color", "attribution"]]),
    },

    pending: [
        {
            step: 1,
            action: "Reverse every arrow to make a causal graph",
            reason: "missing (causal-attribution-overlay): No reverse-all action; test prepares reversed edges",
        },
        {
            step: 2,
            action: "Fit mechanisms and attribute the anomaly to nodes with confidence intervals",
            reason: "missing (causal-attribution-overlay): No attribution algorithm",
        },
        {
            step: 3,
            action: "Score anomalies per node",
            reason: "missing (anomaly-detection): No anomaly detection",
        },
    ],
    knownBugs: [],
};
