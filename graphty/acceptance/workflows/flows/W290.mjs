/**
 * W290 Data Scientist's Metric to the Browser: a metric computed in NetworkX arrives as a node column,
 * is drawn like a built-in result (color and size), and is checked against the built-in PageRank. The
 * plugin port and the notebook hand-over are pending. The file is fixtures/karate-metric.graphml:
 * Zachary's karate club with a node column nx_pagerank, NetworkX's pagerank (alpha 0.85) to 6 decimals
 * (written by networkx 2.8 from graphty/public/samples/karate.gml).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W290.
 */
import assert from "node:assert/strict";

import { bind, run } from "../fixtures/prepared-state.mjs";

export default {
    id: "W290",
    name: "Data Scientist's Metric to the Browser",
    data: "fixtures/karate-metric.graphml (34 nodes, 78 edges, node column nx_pagerank)",

    async prepare(p) {
        await p.openFile("karate-metric.graphml");
        await bind(p, { channel: "node.color", column: "nx_pagerank" });
        await bind(p, { channel: "node.size", column: "nx_pagerank" });
        await run(p, "pagerank", "PageRank");
        const counts = await p.session((s) => [s.data.nodes().length, s.data.edges().length]);
        assert.deepEqual(counts, [34, 78], "the fixture is the karate club");
    },

    async walk() {},

    checks: {
        "the built-in PageRank equals nx_pagerank on every node, within 1e-4": async (g) => {
            const rows = await g.session((s) => {
                const result = s.results.get("pagerank");
                return s.data.nodes().map((n) => ({ id: n.id, nx: n.nx_pagerank, built: result?.node(n.id)?.value }));
            });
            assert.equal(rows.length, 34);
            for (const r of rows)
                assert.ok(Math.abs(r.built - r.nx) < 1e-4, `node ${r.id}: built-in ${r.built}, NetworkX ${r.nx}`);
        },
        "node size grows with nx_pagerank, as with the result": async (g) => {
            const rows = await g.session((s) =>
                s.data.nodes().map((n) => [n.nx_pagerank, s.styles.explain({ node: n.id }).merged["node.size"]]),
            );
            const sorted = [...rows].sort((a, b) => a[0] - b[0]);
            for (let i = 1; i < sorted.length; i++)
                assert.ok(
                    sorted[i][1] >= sorted[i - 1][1],
                    `size rises with nx_pagerank: ${JSON.stringify(sorted[i - 1])} then ${JSON.stringify(sorted[i])}`,
                );
            assert.ok(sorted.at(-1)[1] > sorted[0][1], "the highest is larger than the lowest");
        },
        "node color by nx_pagerank gives the top and bottom nodes different colors": async (g) => {
            const [low, high] = await g.session((s) => {
                const nodes = [...s.data.nodes()].sort((a, b) => a.nx_pagerank - b.nx_pagerank);
                return [nodes[0], nodes.at(-1)].map((n) =>
                    JSON.stringify(s.styles.explain({ node: n.id }).merged["node.color"]),
                );
            });
            assert.notEqual(low, high);
        },
    },

    pending: [
        {
            step: 1,
            action: "Port the metric as a plugin algorithm",
            reason: "element-only (plugin-layout-algorithm-contract)",
        },
        { step: 2, action: "Hand the dict over from a notebook", reason: "capability service-plugin-bridge (missing)" },
    ],
    knownBugs: [],
};
