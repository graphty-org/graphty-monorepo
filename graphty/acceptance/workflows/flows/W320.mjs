/**
 * W320 Cybersecurity Attack-Path Findings and Exposure Tracking: attack paths from the internet to
 * the domain controller. Prepared: the asset and attack-path tables loaded (directed), the shortest
 * path from internet to dc01, every route between them, app02's removal simulated and the node label
 * taken off the Everything layer. Every runnable step is a shared step, so the test is the prepared
 * state and the deliverable check; diffing two collections, a coverage gate and STIX export are
 * missing in the app.
 *
 * Data: fixtures/assets.csv (9 assets) and fixtures/attack-paths.csv (11 techniques). Every route
 * from internet to dc01 is internet>web02>app02>admin>dc01 or internet>vpn01>app02>admin>dc01.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W320.
 */
import assert from "node:assert/strict";

import { cutOff, removalImpact } from "../prepare-analysis.mjs";
import { csvRows, loadTables, simpleRoutes } from "../prepare-data.mjs";

const EDGES = csvRows("attack-paths.csv").map((e) => [e.source, e.target]);

export default {
    id: "W320",
    name: "Cybersecurity Attack-Path Findings and Exposure Tracking",
    data: "fixtures/assets.csv (9 assets) and fixtures/attack-paths.csv (11 directed techniques)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "assets.csv",
            edges: "attack-paths.csv",
            roles: { nodes: { key: "id", label: "name" }, edges: { source: "source", target: "target" } },
            directed: true,
        });
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [9, 11]);
        await p.session(async (s) => {
            await s.runs.start(
                "shortest-path",
                { source: "internet", target: "dc01", direction: "out" },
                { style: { name: "Shortest path" } },
            );
            await s.selection.apply({ nodes: ["internet", "dc01"] }, "replace");
            await s.runs.start(
                "all-paths",
                { source: "internet", target: "dc01", direction: "out" },
                { style: { name: "Every route" } },
            );
        });
        await removalImpact(p, { nodes: ["app02"] });
        await p.session(async (s) => {
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.label"));
            const encode = Object.fromEntries(Object.entries(own.encode ?? {}).filter(([c]) => c !== "node.label"));
            await s.styles.update(own.id, { set, encode });
        });
    },

    async walk() {},

    checks: {
        "no node label is drawn": async (g) => {
            const labels = await g.session((s) =>
                s.data.nodes().map((n) => s.styles.explain({ node: n.id }).merged["node.label"] ?? ""),
            );
            assert.ok(
                labels.every((l) => l === "" || l === null),
                JSON.stringify(labels),
            );
        },
        "the shortest path from internet to dc01 is 4 hops": async (g) => {
            const onPath = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
                const result = s.results.get(run.id);
                return s.data.nodes().filter((n) => result.node(n.id)?.onPath === true).length;
            });
            assert.equal(onPath, 5);
        },
        "every route is internet>web02>app02>admin>dc01 or internet>vpn01>app02>admin>dc01": async (g) => {
            const routes = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "all-paths");
                return s.results
                    .get(run.id)
                    .graph.paths.map((p) => p.nodes.map(String).join(" "))
                    .sort();
            });
            assert.deepEqual(routes, ["internet vpn01 app02 admin dc01", "internet web02 app02 admin dc01"]);
            assert.deepEqual(routes, simpleRoutes(EDGES, "internet", "dc01", 8, true));
        },
        "removing app02 cuts admin and dc01 off, and leaves the counts unchanged": async (g) => {
            assert.deepEqual(await cutOff(g), ["admin", "dc01"]);
            assert.deepEqual(await g.session((s) => [s.data.nodes().length, s.data.edges().length]), [9, 11]);
        },
    },

    pending: [
        {
            step: 9,
            action: "Diff two collections to show exposure change",
            reason: "graph-diff (element-only): graphty-element has a graph diff; the app shows only the replace receipt counts",
        },
        {
            step: 11,
            action: "Gate comparisons on collection coverage",
            reason: "comparison-coverage-gate (missing): no coverage gate",
        },
        {
            step: 12,
            action: "Export STIX bundles and blocklists",
            reason: "structured-findings-export (partial): no STIX export",
        },
    ],
    knownBugs: [],
};
