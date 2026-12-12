/**
 * W81 Why Is This Package Installed and Which Version Wins: an npm dependency tree flattened to an
 * edge list (npm ls --json does not read). A developer lists every chain from the root to the old
 * lodash, sees both lodash versions together, then replaces the tree with the one after an override
 * and lists the chains again: there are none.
 *
 * Where the plan differs from the app: the plan loads the package table and the tree as one source.
 * Replace with file takes a whole source, and the after-override tree is an edge list only, so
 * replacing a combined source would take lodash@4.17.15 (which no edge reaches any more) out of the
 * graph, and the second Every route could not pick it. The packages open first (the base open) and
 * the tree is added as a second source, so Replace with file swaps only the edges.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W81.
 */
import assert from "node:assert/strict";

import { addSource, applyLayout } from "../prepare-data.mjs";
import { canvasTool, everyRouteOut, find, findAndPick, place, replaceSource } from "../steps.mjs";

/**
 * Select the root and the old lodash.
 * @param u the user's hands
 */
async function pickRootAndOldCopy(u) {
    await place(u, "Graph");
    await findAndPick(u, "root@1.0.0");
    await findAndPick(u, "lodash@4.17.15", "Nodes", true);
}

/**
 * Every route again, Follow edges Out, after the data changed. Analyze names its button for the
 * run it already holds ("Update Every route layers", graphty/src/workspace/analyze/run.ts runPlan),
 * and graphty-element answers the same settings again under that run's id rather than adding a
 * second run.
 * @param u the user's hands
 */
async function updateRoutesOut(u) {
    await u.key("Escape");
    await canvasTool(u, "Analyze").click();
    await u.type("every route");
    await u.key("Enter");
    await u.page.getByRole("button", { name: /^Settings for Every route/ }).click();
    await u.click("More settings");
    await u.page.getByRole("radiogroup", { name: "Follow edges" }).getByText("Out", { exact: true }).click();
    await u.click("Close Advanced");
    await u.click("Close Every route");
    await u.click("Update Every route layers");
}

export default {
    id: "W81",
    name: "Why Is This Package Installed and Which Version Wins",
    data: "fixtures/npm-packages.csv (name@version, name, version), fixtures/npm-tree.csv and fixtures/npm-tree-after.csv",

    async prepare(p) {
        await p.openFile("npm-packages.csv");
        await addSource(p, "npm-tree.csv");
        await p.session(async (s) => {
            await s.config.set({ data: { directed: true } });
        });
        await applyLayout(p, "graphviz-dot");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [9, 10]);
    },

    async walk(u) {
        await u.step("2. List every chain from the root to the old copy", async () => {
            await pickRootAndOldCopy(u);
            await everyRouteOut(u);
            // the three chains (via express and body-parser, via webpack, via async) cover 6 nodes and 7 edges
            await u.page
                .getByRole("treeitem", { name: /^Every route, node and edge layer, 6 nodes, 7 edges$/ })
                .waitFor();
        });
        await u.step("3. See all versions of the package together", async () => {
            await find(u, "= name == 'lodash'");
            // the Selected layer counts both versions
            await u.page.getByRole("treeitem", { name: /^Selected, .*\b2 nodes\b/ }).waitFor();
        });
        await u.step("4. Verify after the override by replacing the tree", async () => {
            await replaceSource(u, "npm-tree-after.csv", "npm-tree.csv");
            await pickRootAndOldCopy(u);
            await updateRoutesOut(u);
        });
    },

    checks: {
        // before the override, step 2 waited for the Every route layer to hold the three chains
        "after the override Every route finds no route to lodash@4.17.15": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.runs
                        .list()
                        .filter((x) => x.algorithm === "all-paths")
                        .map((x) => s.results.get(x.id).graph.found),
                ),
                [0],
            ),
        "after the replace lodash@4.17.15 has no incoming edge and its former parents depend on lodash@4.17.21": async (
            g,
        ) => {
            const st = await g.session((s) => ({
                old: s.data.nodes().some((n) => n.id === "lodash@4.17.15"),
                intoOld: s.data.edges().filter((e) => e.target === "lodash@4.17.15").length,
                into: s.data
                    .edges()
                    .filter((e) => e.target === "lodash@4.17.21")
                    .map((e) => e.source)
                    .sort(),
            }));
            assert.deepEqual(st, {
                old: true,
                intoOld: 0,
                into: ["async@2.6.3", "body-parser@1.19.0", "root@1.0.0", "webpack@4.44.0"],
            });
        },
    },

    pending: [
        { step: 1, action: "Open npm ls --json or a lockfile", reason: "dependency-format-import (missing)" },
        { step: 5, action: "Compare the before and after path sets side by side", reason: "path-set-diff (missing)" },
        { step: 6, action: "Collapse repeated subtrees", reason: "group-collapse (assistant only)" },
    ],
    knownBugs: [],
};
