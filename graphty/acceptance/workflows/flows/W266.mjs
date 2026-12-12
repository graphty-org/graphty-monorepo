/**
 * W266 Table to Graph to Quick Look in a Notebook: a 1,000-row interaction table
 * (fixtures/interactions.csv: 400 ids in 3 components, 10 self-pairs, 20 repeated pairs and an
 * artifact hub test_user linked to 150 ids) loaded undirected with its weight, repeats merged, and
 * the usual first metrics run. The walk reads the Overview, checks the top hub, filters it out as
 * an artifact and reads the Overview again. Step 5's Overview and step 15's Degree row are read
 * inside their steps, before the filter changes what the inspector shows. While a filter is on,
 * the Overview shows only the counts showing, not their components (bug #11398).
 * The hub is filtered out as a reader does it: a Node id step takes the selected test_user, then
 * the card is switched to start with all nodes and the step to Except.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W266.
 */
import assert from "node:assert/strict";

import { applyLayout, bindStyle, fixIssues, loadTables, runAlgorithm } from "../prepare-data.mjs";
import { filterDone, filterStep, findNode, graphValues, newFilter, place, stepExcept } from "../steps.mjs";

let componentsBefore = null;
// the Overview's rows at step 5, as the full graph's statistics give them (checked against them)
const OVERVIEW_AT_5 = [
    ["Nodes", "400"],
    ["Edges", "980"],
    ["Components", "3"],
];

/**
 * One number of a section of the graph's Values, as the inspector shows it.
 * @param section the section ("Overview" or "Full graph")
 * @param name the row ("Nodes", "Edges", "Components", ...)
 * @returns the number
 */
async function overviewRow(section, name) {
    const row = section.getByRole("group", { name, exact: true }).first();
    if ((await row.count()) === 0) throw new Error(`the ${name} row is not shown`);
    return Number((await row.innerText()).replace(name, "").replaceAll(",", "").trim().split(/\s/)[0]);
}

/**
 * One number of the Overview at the end of the walk.
 * @param g the readers
 * @param name the row
 * @returns the number
 */
const overview = (g, name) => overviewRow(g.page.getByRole("group", { name: "Overview", exact: true }), name);

export default {
    id: "W266",
    name: "Table to Graph to Quick Look in a Notebook",
    data: "fixtures/interactions.csv (1,000 rows over 400 ids: 3 components, 10 self-pairs, 20 repeated pairs, hub test_user with 150 links)",

    async prepare(p) {
        await loadTables(p, {
            edges: "interactions.csv",
            roles: { edges: { source: "src", target: "dst", weight: "weight" } },
            directed: false,
        });
        await fixIssues(p, { "repeated-edge": "merge" });
        await runAlgorithm(p, "components", "Connected components");
        await runAlgorithm(p, "degree", "Degree");
        const pagerank = await runAlgorithm(p, "pagerank", "PageRank");
        await runAlgorithm(p, "betweenness", "Betweenness");
        await runAlgorithm(p, "louvain", "Louvain");
        await bindStyle(p, "node.size", { run: pagerank, field: "value" });
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        componentsBefore = await p.session((s) => s.data.statistics({ scope: "all" }).components.count);
    },

    async walk(u) {
        await u.step("5. Read counts, components and the degree histogram", async () => {
            await graphValues(u);
            // read here, before the filter changes the Overview: 400 nodes, 980 edges, 3 components, 10 self-loops
            const section = u.page.getByRole("group", { name: "Overview", exact: true });
            for (const [name, value] of OVERVIEW_AT_5)
                await section.getByRole("group", { name, exact: true }).getByText(value, { exact: true }).waitFor();
            await section.getByText("10 edges from a node to itself", { exact: true }).waitFor();
        });
        await u.step("15. Check the top hub, then filter it out as an artifact and see the shape change", async () => {
            await findNode(u, "test_user");
            await u.page.getByRole("tab", { name: "Values", exact: true }).click();
            // the inspector's Degree row for test_user ("150, #1 of 400"), read before the filter
            await u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("group", { name: "Degree", exact: true })
                .getByRole("button", { name: /^Degree 150, #1 of / })
                .waitFor();
            await newFilter(u, "nodes");
            await filterStep(u, "Node id");
            await u.click("Use the selected nodes");
            // the card now starts with all nodes, and the step takes them out. Picked ids are a
            // picked-by-hand rule, read back with no field (graphty-element conditions.ts textLeaf), so
            // the step's verb control is named for "Rule", not "Node id" (selection/words.ts ruleStepWords)
            await stepExcept(u, "nodes", "Rule");
            await filterDone(u);
            await u.key("Escape");
            await place(u, "Graph");
            await graphValues(u);
        });
    },

    checks: {
        "the full graph is 400 nodes, 980 edges with 10 self-loops, in 3 components, as the Overview read": async (
            g,
        ) => {
            const st = await g.session((s) => s.data.statistics({ scope: "all" }));
            assert.deepEqual(
                { nodes: st.nodeCount, edges: st.edgeCount, loops: st.selfLoopCount, components: componentsBefore },
                { nodes: 400, edges: 980, loops: 10, components: 3 },
            );
        },
        "after the filter 399 nodes are shown": async (g) => {
            const shown = await g.session((s) => s.data.statistics({ scope: "visible" }));
            assert.equal(shown.nodeCount, 399);
            assert.equal(await overview(g, "Nodes showing"), 399);
        },
        "after the filter the Overview's component count rises": async (g) => {
            const shown = await g.session((s) => s.data.statistics({ scope: "visible" }).components.count);
            assert.ok(shown > componentsBefore, `${shown} > ${componentsBefore}`);
            assert.equal(await overview(g, "Components"), shown);
        },
        "test_user is the top hub: degree 150 and the top Degree and PageRank": async (g) => {
            const hub = await g.session((s) => {
                const result = (k) => s.results.get(s.runs.list().find((r) => r.algorithm === k).id);
                // the whole graph's nodes: the filter hides test_user
                const top = (k) =>
                    s.data
                        .nodes({ scope: "graph" })
                        .reduce((a, n) => (result(k).node(n.id).value > result(k).node(a.id).value ? n : a)).id;
                return {
                    degree: result("degree").node("test_user").value,
                    topDegree: top("degree"),
                    topRank: top("pagerank"),
                };
            });
            assert.deepEqual(hub, { degree: 150, topDegree: "test_user", topRank: "test_user" });
        },
        "the Degree result is out of date after the filter": async (g) =>
            assert.notEqual(
                await g.session((s) => s.runs.list().find((r) => r.algorithm === "degree")?.stale ?? null),
                null,
            ),
        "Components, Degree, PageRank, Betweenness and Louvain are on every node; size follows PageRank": async (g) => {
            const missing = await g.session((s) =>
                ["components", "degree", "pagerank", "betweenness", "louvain"].flatMap((k) => {
                    const result = s.results.get(s.runs.list().find((r) => r.algorithm === k)?.id);
                    return s.data
                        .nodes({ scope: "graph" })
                        .filter((n) => result?.node(n.id) === undefined)
                        .map((n) => `${k}:${n.id}`);
                }),
            );
            assert.deepEqual(missing, []);
            const pairs = await g.session((s) =>
                s.data
                    .nodes()
                    .map((n) => [
                        s.results.get(s.runs.list().find((r) => r.algorithm === "pagerank").id).node(n.id).value,
                        s.styles.explain({ node: n.id }).merged["node.size"],
                    ]),
            );
            const sorted = pairs.sort((a, b) => a[0] - b[0]);
            for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i][1] >= sorted[i - 1][1]);
        },
    },

    pending: [
        {
            step: 5,
            action: "Read the degree histogram's far-right bar (test_user)",
            reason: "partial: the Overview's degree section is not read as bars through the accessibility tree; the hub's degree is read in step 15 instead",
        },
        { step: 2, action: "Load Parquet", reason: "missing: capability columnar-table-import: no Parquet reader" },
        {
            step: 19,
            action: "Show the graph inside a notebook cell",
            reason: "missing: capability notebook-widget: no notebook widget",
        },
    ],
    knownBugs: [
        {
            check: "after the filter the Overview's component count rises",
            bug: 11398,
        },
    ],
};
