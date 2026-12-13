/**
 * W285 Packaging a Layout or Algorithm as a Plugin: a developer packages a layout or algorithm for
 * graphty-element so it runs like a built-in. The plugin contract and its registration have no path
 * in the app, so the test keeps only the built-in reference a plugin is measured against: the seeded
 * force layout settled, and a score derived from PageRank on every node.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W285.
 */
import assert from "node:assert/strict";

import { run } from "../fixtures/prepared-state.mjs";

export default {
    id: "W285",
    name: "Packaging a Layout or Algorithm as a Plugin",
    data: "Sample 'Zachary's karate club' (34 nodes, 78 edges)",

    async prepare(p) {
        await p.openSample("Zachary's karate club");
        // apply-a-layout: force with the app's starting seed, settled
        await p.session(async (s) => {
            await s.layout.set("force", { options: { seed: 1 } });
            await s.layout.settle();
        });
        await run(p, "pagerank", "PageRank");
        await run(p, "degree", "Degree");
        // combine-results-into-a-score
        await p.session((s) =>
            s.data.deriveScore("plugin parity", [{ path: s.results.path("pagerank"), weight: 1 }], { kind: "node" }),
        );
    },

    // every runnable step of this workflow is element-only or pending
    async walk() {},

    checks: {
        "the built-in force layout settled with every node placed": async (g) => {
            const { id, motion, placed, nodes } = await g.session((s) => ({
                id: s.layout.id,
                motion: s.layout.motion,
                placed: s.data.nodes().filter((n) => Number.isFinite(s.positions.get(n.id)?.x)).length,
                nodes: s.data.nodes().length,
            }));
            assert.equal(id, "force");
            assert.notEqual(motion, "running", `the layout is not still moving (${JSON.stringify(motion)})`);
            assert.equal(placed, nodes);
            assert.equal(nodes, 34);
        },
        "the score derived from PageRank is on every node and follows PageRank": async (g) => {
            const rows = await g.session((s) => {
                const result = s.results.get("pagerank");
                return s.data.nodes().map((n) => [result.node(n.id)?.value, n["plugin parity"]]);
            });
            assert.equal(rows.length, 34);
            for (const [rank, score] of rows) assert.equal(typeof score, "number", `a score beside PageRank ${rank}`);
            const byRank = [...rows].sort((a, b) => a[0] - b[0]).map(([, score]) => score);
            for (let i = 1; i < byRank.length; i++)
                assert.ok(byRank[i] >= byRank[i - 1], "the score rises with PageRank");
        },
    },

    pending: [
        {
            step: 1,
            action: "Implement the layout or algorithm contract and register it",
            reason: "element-only (plugin-layout-algorithm-contract): defineLayout and defineAlgorithm have no app path",
        },
        {
            step: 2,
            action: "See the registered plugin listed under Layout > Other",
            reason: "element-only: an app user cannot register a plugin; runnable only when a page registers one before load",
        },
        {
            step: 3,
            action: "Add a custom item to the node menu",
            reason: "capability ui-widget-extension-points (partial): the node menu is fixed",
        },
    ],
    knownBugs: [],
};
