/**
 * W274 Graph Features for a Tabular Model: an analyst computes per-node graph features (component,
 * PageRank, closeness, betweenness, degree, community and a combined fraud score) on an account and
 * device graph and inspects the top-scoring fraud ring. Every runnable step is a shared step, so the
 * test is the prepared state and the deliverable check; the hand-back from a notebook is pending.
 * Data: fixtures/fraud-accounts.csv (14 nodes) and fixtures/fraud-links.csv (16 account-device links):
 * a ring of accounts a01-a06 that all share devices d1 and d2, and two small pairs.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W274.
 */
import assert from "node:assert/strict";
import { bind, loadTables, run } from "../fixtures/prepared-state.mjs";
import { hideRunLayers } from "../prepare-analysis.mjs";

const RING = ["a01", "a02", "a03", "a04", "a05", "a06"];
const RUNS = ["components", "pagerank", "closeness", "betweenness", "degree", "louvain"];

export default {
    id: "W274",
    name: "Graph Features for a Tabular Model",
    data: "fixtures/fraud-accounts.csv (Key: id) and fixtures/fraud-links.csv (From: account, To: device), undirected",

    async prepare(p) {
        await p.openFile("fraud-accounts.csv");
        await loadTables(
            p,
            "fraud-accounts.csv",
            "fraud-links.csv",
            { key: "id", source: "account", target: "device" },
            { directed: false },
        );
        const ids = {};
        for (const key of RUNS) ids[key] = await run(p, key, key);
        // combine-results-into-a-score, then filter-to-a-neighborhood around its top node
        await p.session(async (s, runIds) => {
            await s.data.deriveScore(
                "fraud score",
                [
                    { path: s.results.path(runIds.pagerank), weight: 1 },
                    { path: s.results.path(runIds.betweenness), weight: 1 },
                ],
                { kind: "node" },
            );
            const top = [...s.data.nodes()].sort((x, y) => y["fraud score"] - x["fraud score"])[0].id;
            await s.visibility.addCondition({ effect: "keep", rule: { kind: "neighborhood", seeds: [top], depth: 1 } });
        }, ids);
        // the six runs' color layers sit above Everything and paint the whole ring one group color
        await hideRunLayers(p, Object.values(ids));
        await bind(p, { channel: "node.color", column: "known_fraud" });
        const counts = await p.session((s) => [
            s.data.nodes({ scope: "graph" }).length,
            s.data.edges({ scope: "graph" }).length,
        ]);
        assert.deepEqual(counts, [14, 16], "the two tables load as 14 nodes and 16 links");
    },

    // every runnable step of this workflow is a shared step, prepared above
    async walk() {},

    checks: {
        "every node carries the six results and the fraud score": async (g) => {
            const missing = await g.session((s, runs) => {
                const out = [];
                for (const n of s.data.nodes({ scope: "graph" })) {
                    for (const key of runs) {
                        const row = s.runs
                            .list()
                            .find((r) => r.algorithm === key)
                            ?.result?.node(n.id);
                        if (row === undefined || Object.keys(row).length === 0) out.push(`${n.id} ${key}`);
                    }
                    if (typeof n["fraud score"] !== "number") out.push(`${n.id} fraud score`);
                }
                return out;
            }, RUNS);
            assert.deepEqual(missing, []);
        },
        "components finds 3 and the ring is one of them": async (g) => {
            const { ids, ringIds } = await g.session((s, ring) => {
                const result = s.runs.list().find((r) => r.algorithm === "components").result;
                const ids = new Set(
                    s.data.nodes({ scope: "graph" }).map((n) => JSON.stringify(result.node(n.id)?.group)),
                );
                return {
                    ids: ids.size,
                    ringIds: [...new Set(ring.map((id) => JSON.stringify(result.node(id)?.group)))],
                };
            }, RING);
            assert.equal(ids, 3, "three components");
            assert.equal(ringIds.length, 1, "a01-a06 share one component id");
        },
        "the top fraud score is d1 or d2, tied": async (g) => {
            const top = await g.session((s) =>
                [...s.data.nodes({ scope: "graph" })]
                    .sort((x, y) => y["fraud score"] - x["fraud score"])
                    .slice(0, 3)
                    .map((n) => [n.id, n["fraud score"]]),
            );
            assert.deepEqual(
                top
                    .slice(0, 2)
                    .map(([id]) => id)
                    .sort(),
                ["d1", "d2"],
            );
            assert.ok(Math.abs(top[0][1] - top[1][1]) < 1e-9, `d1 and d2 tie: ${JSON.stringify(top)}`);
            assert.ok(top[2][1] < top[1][1], "every other node scores lower");
        },
        "the visible neighborhood is the top device and a01-a06": async (g) => {
            const visible = await g.session((s) =>
                s.data
                    .nodes({ scope: "visible" })
                    .map((n) => n.id)
                    .sort(),
            );
            const devices = visible.filter((id) => id.startsWith("d"));
            assert.equal(devices.length, 1, `one ring device: ${JSON.stringify(visible)}`);
            assert.ok(["d1", "d2"].includes(devices[0]));
            assert.deepEqual(
                visible.filter((id) => id.startsWith("a")),
                RING,
            );
        },
        "a01, a02 and a03 share the known-fraud color, unlike a04-a06": async (g) => {
            const colors = await g.session(
                (s, ring) => ring.map((id) => JSON.stringify(s.styles.explain({ node: id }).merged["node.color"])),
                RING,
            );
            assert.equal(new Set(colors.slice(0, 3)).size, 1, `a01-a03 one color: ${colors}`);
            assert.equal(new Set(colors.slice(3)).size, 1, `a04-a06 one color: ${colors}`);
            assert.notEqual(colors[0], colors[3]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Hand the features back from a notebook widget",
            reason: "capability notebook-widget (missing): no Jupyter or Python widget",
        },
    ],
    knownBugs: [],
};
