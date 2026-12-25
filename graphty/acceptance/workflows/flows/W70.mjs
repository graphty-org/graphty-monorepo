/**
 * W70 Enteric Cluster Detection from Allele Profiles: pairwise allele differences computed outside the
 * app are drawn as a minimum spanning tree, cut at the organism's allele cutoff and a collection-date
 * window, and checked for chaining with a shortest path.
 *
 * Where the plan differs from the app: the plan narrows the nodes with an "Except Isolated" card and
 * draws the date window on the Timeline. graphty-element's Isolated rule reads the whole graph (a node
 * whose edges another card hides is not isolated), and the Timeline window changes only the drawing,
 * so neither narrows what is shown. The walk narrows the nodes with a node card on collection_date
 * instead: the date window as a filter.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W70.
 */
import assert from "node:assert/strict";

import { routeOf, timeField, weightMeaning } from "../prepare.mjs";
import { loadTables } from "../prepare-data.mjs";
import { analyze, filterDone, filterRange, filterStep, find, newFilter, pathTo } from "../steps.mjs";

const CLUSTER = ["i20", "i21", "i22", "i23", "i24", "i25"];

export default {
    id: "W70",
    name: "Enteric Cluster Detection from Allele Profiles",
    data: "fixtures/isolates.csv (30 isolates) and fixtures/allele-pairs.csv (pairwise allele differences)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "isolates.csv",
            edges: "allele-pairs.csv",
            roles: {
                nodes: { key: "id" },
                edges: { source: { column: "source" }, target: { column: "target" }, weight: "allele_diff" },
            },
            directed: false,
        });
        await weightMeaning(p, "distance");
        await timeField(p, "collection_date");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [30, 41],
            "the fixture is 30 isolates and 41 pairs",
        );
    },

    async walk(u) {
        await u.step("2. Run Minimum spanning tree over the allele differences", () =>
            analyze(u, "Minimum spanning tree"),
        );
        await u.step("3. Apply the organism's cutoff and time window", async () => {
            await newFilter(u, "edges");
            await filterStep(u, "allele_diff");
            await filterRange(u, "allele_diff", { to: 10 });
            await filterDone(u);
            await newFilter(u, "nodes");
            await filterStep(u, "collection_date");
            await u.page.getByRole("combobox", { name: "collection_date: how to match" }).click();
            await u.page.getByRole("option", { name: "After", exact: true }).click();
            await u.page.getByRole("combobox", { name: "collection_date after, a date or a year" }).click();
            await u.type("2026-04-01");
            await u.key("Enter");
            await filterDone(u);
        });
        await u.step("4. Check for chaining in the candidate", async () => {
            await find(u, "i20");
            await pathTo(u, "i22");
        });
    },

    checks: {
        "the spanning tree marks 29 edges, a tree over the 30 isolates": async (g) =>
            assert.equal(
                await g.session(
                    (s) => s.results.get(s.runs.list().find((r) => r.algorithm === "kruskal").id).graph.count,
                ),
                29,
            ),
        "what is shown is the planted cluster, 6 isolates in one piece": async (g) => {
            const st = await g.session((s) => {
                const v = s.data.statistics({ scope: "visible" });
                return {
                    nodes: v.nodeCount,
                    components: v.components.count,
                    ids: s.data
                        .nodes({ scope: "visible" })
                        .map((n) => n.id)
                        .sort(),
                };
            });
            assert.deepEqual(st, { nodes: 6, components: 1, ids: CLUSTER });
        },
        "the chaining path is i20, i21, i22, costing 11 against the direct 14": async (g) => {
            const path = await routeOf(g);
            assert.deepEqual(path, ["i20", "i21", "i22"]);
            assert.match(
                await g.page
                    .getByRole("complementary", { name: "Inspector" })
                    .getByRole("group", { name: /^Total allele_diff/ })
                    .innerText(),
                /\b11\b/,
            );
        },
    },

    pending: [
        {
            step: 1,
            action: "Call alleles and count pairwise differences inside the app",
            reason: "minimum-spanning-tree-layout (no allele profile import) and distance-threshold-network",
        },
        {
            step: 5,
            action: "Lay the graph out along the spanning tree and collapse identical profiles into sized nodes",
            reason: "minimum-spanning-tree-layout (no layout along the tree, no identical-profile collapse)",
        },
        {
            step: 6,
            action: "Compare the SNP tree with the allele dendrogram side by side",
            reason: "comparison-view: shared step compare-networks-side-by-side is pending",
        },
        { step: 7, action: "Export one file set per cluster", reason: "export-by-cluster (missing)" },
    ],
    knownBugs: [],
};
