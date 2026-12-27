/**
 * W77 What Breaks If X Fails or Changes in a Graph CMDB: configuration items and their relations,
 * each edge written from the dependency to its dependent. An operator finds the server going
 * offline, simulates removing it, and follows its dependents through dependency relations only.
 *
 * The planted cut-off set when srv-12 goes: app-1, app-2, bs-1 and its three customers, and mon-1
 * with its two dependents (9 items); bs-2 stays reached through srv-13 and app-4.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W77.
 */
import assert from "node:assert/strict";

import { applyLayout, bindStyle, loadTables } from "../prepare-data.mjs";
import { filterDone, find, followOnly, inspectorAction, newFilter, relativeStep } from "../steps.mjs";

const CUT_OFF = ["alert-1", "alert-2", "app-1", "app-2", "bs-1", "cust-1", "cust-2", "cust-3", "mon-1"];
const DEPENDENTS = [
    "app-1",
    "app-2",
    "app-3",
    "bs-1",
    "bs-2",
    "cust-1",
    "cust-2",
    "cust-3",
    "cust-4",
    "cust-5",
    "srv-12",
];

export default {
    id: "W77",
    name: "What Breaks If X Fails or Changes in a Graph CMDB",
    data: "fixtures/cmdb-items.csv (60 items) and fixtures/cmdb-rels.csv (dependency -> dependent, rel_type)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "cmdb-items.csv",
            edges: "cmdb-rels.csv",
            // declare-a-field-role: rel_type is the edges' Kind
            roles: {
                nodes: { key: "id" },
                edges: { source: { column: "source" }, target: { column: "target" }, kind: "rel_type" },
            },
            directed: true,
        });
        await bindStyle(p, "node.shape", "type");
        await applyLayout(p, "graphviz-dot", { options: { rankdir: "LR" } });
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [60, 61]);
    },

    async walk(u) {
        await u.step("1. Find the server going offline", () => find(u, "srv-12"));
        await u.step("2. Simulate removing it and read what is cut off", async () => {
            await inspectorAction(u, "Simulate removing");
            // the inspector names how many are cut off, on its Values tab
            const inspector = u.page.getByRole("complementary", { name: "Inspector" });
            await inspector.getByRole("heading", { name: "Removal impact" }).waitFor();
            // the run has finished once the inspector says when it ran
            await inspector.getByRole("button", { name: /^ran / }).waitFor();
            await inspector.getByRole("tab", { name: "Values", exact: true }).click();
            await inspector
                .getByRole("group", { name: "Holds", exact: true })
                .filter({ hasText: /(^|\D)9 nodes/ })
                .waitFor();
        });
        await u.step("3. Follow dependencies in reverse through dependency edge types only", async () => {
            await newFilter(u, "nodes");
            await relativeStep(u, "Downstream of", "Selected");
            await followOnly(u, "Downstream of", "rel_type", ["INSTALLED_ON", "DELIVERS", "DEPENDS_ON", "USED_BY"]);
            await filterDone(u);
        });
    },

    checks: {
        "srv-12 is selected": async (g) => assert.deepEqual(await g.session((s) => [...s.selection.nodes]), ["srv-12"]),
        "removing srv-12 cuts off the planted 9 items, not bs-2": async (g) => {
            const cut = await g.session((s) => {
                const result = s.results.get(s.runs.list().find((r) => r.algorithm === "removal-impact").id);
                return {
                    count: result.graph.count,
                    ids: s.data
                        .nodes({ scope: "graph" })
                        .filter((n) => result.node(n.id)?.in === true)
                        .map((n) => n.id)
                        .sort(),
                };
            });
            assert.deepEqual(cut, { count: 9, ids: CUT_OFF });
        },
        "what is shown is srv-12's dependents up to the 5 customers, without mon-1": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes({ scope: "visible" })
                        .map((n) => n.id)
                        .sort(),
                ),
                DEPENDENTS,
            ),
    },

    pending: [
        {
            step: 4,
            action: "Propagate severity up the tree and lower it for redundant components",
            reason: "computed-attributes (no neighbor-aggregation formula)",
        },
        {
            step: 5,
            action: "Rank single points of failure by distinct dependents",
            reason: "removal-impact-analysis (no one-at-a-time ranking): shared step run-a-removal-sweep is pending",
        },
        {
            step: 6,
            action: "Collapse clusters in the impact map",
            reason: "group-collapse: collapse-a-group is assistant-only",
        },
    ],
    knownBugs: [],
};
