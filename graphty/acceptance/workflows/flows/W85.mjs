/**
 * W85 Find and Remove Dependency Cycles and Layer Violations: a module dependency graph in DOT
 * (dependency-cruiser's output, each module with a folder attribute). A developer finds the cycle
 * with the strongly connected components, picks its lightest edge in the Table, and filters to the
 * edges between the data and ui folders.
 *
 * Where the plan differs from the app: the plan names the edge-end choices "Edges leaving" and
 * "Edges touching". A node-column step on an edge card offers Edge ends "Both" or "Either"; each of
 * the two steps here uses Either (an edge with a data end, then of those an edge with a ui end).
 * The folder role is the DOT file's folder attribute, a node column, so no Kind role is prepared.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W85.
 */
import assert from "node:assert/strict";

import {
    edgeEnds,
    filterDone,
    filterStep,
    filterValues,
    newFilter,
    strongComponents,
    table,
    tableSort,
} from "../steps.mjs";

export default {
    id: "W85",
    name: "Find and Remove Dependency Cycles and Layer Violations",
    data: "fixtures/module-deps.dot (30 modules in ui/, domain/ and data/, edge attribute count)",

    async prepare(p) {
        await p.openFile("module-deps.dot");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [30, 48]);
    },

    async walk(u) {
        await u.step("1. Find the strongly connected components", () => strongComponents(u));
        await u.step("2. Choose the lightest edge in the cycle", async () => {
            const grid = (await table(u, "Edges")).getByRole("grid", { name: "Edges" });
            await tableSort(u, "count", "ascending");
            // the first row once sorted: the Table later follows the violation filter
            await grid
                .getByRole("row")
                .nth(1)
                .and(grid.getByRole("row", { name: "domain/b domain/c 1" }))
                .waitFor();
        });
        await u.step("3. Find layer violations: edges between the data and ui folders", async () => {
            await newFilter(u, "edges");
            await filterStep(u, "folder");
            await filterValues(u, "folder", ["data"]);
            await edgeEnds(u, "folder", "Either");
            await filterStep(u, "folder", "Keep");
            await filterValues(u, "folder", ["ui"]);
            await edgeEnds(u, "folder", "Either");
            await filterDone(u);
        });
    },

    checks: {
        "the strong components hold one group of 3, the domain cycle": async (g) =>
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
                ["domain/a", "domain/b", "domain/c"],
            ),
        "the lightest edge of the cycle, and of the graph, is domain/b to domain/c": async (g) => {
            const edges = await g.session((s) =>
                s.data.edges({ scope: "graph" }).map((e) => [e.source, e.target, e.count]),
            );
            const lightest = edges.toSorted((a, b) => a[2] - b[2]);
            assert.deepEqual(lightest[0], ["domain/b", "domain/c", 1]);
            assert.ok(lightest[1][2] >= 2, "every other edge has count 2 or more");
        },
        "the violation filter shows the 2 edges from data to ui": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .edges({ scope: "visible" })
                        .map((e) => `${e.source} -> ${e.target}`)
                        .sort(),
                ),
                ["data/m3 -> ui/m10", "data/m8 -> ui/m9"],
            ),
    },

    pending: [
        {
            step: 4,
            action: "Express a one-way layer rule (from data to ui only)",
            reason: "filtering (an edge step reads node values at both ends, either end or one end, but not a named source end and target end)",
        },
        { step: 5, action: "Collapse folders into one node", reason: "group-collapse (assistant only)" },
        {
            step: 6,
            action: "Dependency structure matrix view",
            reason: "matrix-view (missing): shared step show-an-adjacency-matrix is pending",
        },
    ],
    knownBugs: [],
};
