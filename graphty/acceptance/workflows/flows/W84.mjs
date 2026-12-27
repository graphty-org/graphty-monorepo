/**
 * W84 What Does This Change Affect in the Build Graph: a build graph in DOT (each edge from a target
 * to what it depends on). A developer selects the changed target's reverse closure, explains why
 * one app is affected with every route between them, and marks the dependency cycle with the
 * strongly connected components.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W84.
 */
import assert from "node:assert/strict";

import {
    everyRouteOut,
    filterDone,
    find,
    findAndPick,
    newFilter,
    place,
    relativeStep,
    strongComponents,
} from "../steps.mjs";

// the 12 targets that depend on //lib:core, directly or through others (fixtures/build-graph.dot)
const DEPENDENTS = [
    "//app:admin",
    "//app:cli",
    "//app:mobile",
    "//app:web",
    "//lib:db",
    "//lib:net",
    "//lib:util",
    "//svc:a",
    "//svc:auth",
    "//svc:b",
    "//svc:search",
    "//test:core_test",
];

export default {
    id: "W84",
    name: "What Does This Change Affect in the Build Graph",
    data: "fixtures/build-graph.dot (40 targets, //lib:core changed, a cycle between //svc:a and //svc:b)",

    async prepare(p) {
        await p.openFile("build-graph.dot");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.statistics().directedness]), [
            40,
            "directed",
        ]);
    },

    async walk(u) {
        await u.step("1. Select the changed target and its reverse closure", async () => {
            await find(u, "//lib:core");
            await newFilter(u, "nodes");
            await relativeStep(u, "Upstream of", "Selected");
            await filterDone(u);
        });
        await u.step("2. Explain why one target is affected", async () => {
            await place(u, "Graph");
            await findAndPick(u, "//app:web");
            await findAndPick(u, "//lib:core", "Nodes", true);
            await everyRouteOut(u);
        });
        await u.step("3. Mark cycles", () => strongComponents(u));
    },

    checks: {
        "what is shown is //lib:core and its 12 dependents": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes({ scope: "visible" })
                        .map((n) => n.id)
                        .sort(),
                ),
                [...DEPENDENTS, "//lib:core"].sort(),
            ),
        "every route from //app:web to //lib:core: 4 routes, 2 to 4 hops": async (g) => {
            const r = await g.session((s) => {
                const run = s.runs.list().find((x) => x.algorithm === "all-paths");
                const { found, shortest, longest, paths } = s.results.get(run.id).graph;
                return { found, shortest, longest, ends: paths.map((p) => [p.nodes[0], p.nodes.at(-1)]) };
            });
            assert.deepEqual([r.found, r.shortest, r.longest], [4, 2, 4]);
            for (const ends of r.ends) assert.deepEqual(ends, ["//app:web", "//lib:core"]);
        },
        "the strong components hold one group of 2, //svc:a and //svc:b": async (g) =>
            assert.deepEqual(
                await g.session((s) => {
                    const run = s.runs.list().find((x) => x.algorithm === "components");
                    const result = s.results.get(run.id);
                    return s.data
                        .nodes()
                        .filter((n) => result.node(n.id)?.groupSize > 1)
                        .map((n) => n.id)
                        .sort();
                }),
                ["//svc:a", "//svc:b"],
            ),
    },

    pending: [{ step: 4, action: "Limit the closure to a depth", reason: "directed-closure (no depth limit)" }],
    knownBugs: [],
};
