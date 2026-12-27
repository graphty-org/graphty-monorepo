/**
 * W80 Root Cause After a Data Break: on the lineage graph of W79 (with a run_state column), a data
 * engineer traces upstream of a failing model, finds the path back to the failing source, and lists
 * what must be rebuilt downstream of it.
 *
 * Where the plan differs from the fixture: the path from raw_payments to fct_revenue passes
 * stg_payments too (raw_payments -> stg_payments -> int_payments -> fct_revenue), as a dbt source
 * always feeds a staging model; the plan's check named only the three failing nodes.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W80.
 */
import assert from "node:assert/strict";

import { routeOf } from "../prepare.mjs";

import { loadTables, styleLayer } from "../prepare-data.mjs";
import { filterCard, filterDone, find, newFilter, pathTo, place, relativeStep, table } from "../steps.mjs";

const REBUILD = [
    "exp_finance_report",
    "fct_revenue",
    "int_payments",
    "raw_payments",
    "rpt_monthly_revenue",
    "stg_payments",
];

export default {
    id: "W80",
    name: "Root Cause After a Data Break",
    data: "fixtures/lineage-models.csv (with test_status and run_state) and fixtures/lineage-edges.csv",

    async prepare(p) {
        await loadTables(p, {
            nodes: "lineage-models.csv",
            edges: "lineage-edges.csv",
            roles: { nodes: { key: "id" }, edges: { source: { column: "parent" }, target: { column: "child" } } },
            directed: true,
        });
        await p.session(async (s) => {
            await s.layout.set("graphviz-dot", {});
            await s.layout.settle();
        });
        await styleLayer(p, {
            name: "Failing",
            target: "node",
            selector: { match: "expression", where: "data.test_status == 'fail' || data.run_state == 'FAIL'" },
            set: { "node.color": "#d62728" },
        });
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [50, 37]);
    },

    async walk(u) {
        await u.step("1. Trace upstream of the failing model", async () => {
            await find(u, "fct_revenue");
            await newFilter(u, "nodes");
            await relativeStep(u, "Upstream of", "Selected");
            await filterDone(u);
            // fct_revenue and its 6 ancestors; the card changes to Downstream of in step 3
            await u.page.getByRole("group", { name: "Upstream of fct_revenue, 7 of 50 nodes" }).waitFor();
        });
        await u.step("2. Highlight the path back to the root", async () => {
            await find(u, "raw_payments");
            await pathTo(u, "fct_revenue");
        });
        await u.step("3. List the downstream rebuild set from the root cause", async () => {
            await find(u, "raw_payments");
            await place(u, "Data");
            await filterCard(u, "Upstream of fct_revenue").getByRole("button", { name: "Edit" }).click();
            const editor = u.page.getByRole("dialog", { name: /^Filters/ });
            await editor.getByRole("button", { name: "Value: Upstream of" }).click();
            await u.page
                .getByRole("listbox", { name: "Attributes" })
                .getByRole("option", { name: /^Downstream of/ })
                .click();
            await editor
                .getByRole("button", { name: /^Reference/ })
                .last()
                .click();
            await u.page
                .getByRole("listbox", { name: "References" })
                .getByRole("option", { name: /^Selected/ })
                .click();
            await filterDone(u);
            await table(u, "Nodes");
        });
    },

    checks: {
        "the Failing layer paints exactly the three failing models": async (g) =>
            // the path's layer is drawn over two of them, so the Failing layer is read as a contributor
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes({ scope: "graph" })
                        .filter((n) => s.styles.explain({ node: n.id }).contributions.some((c) => c.name === "Failing"))
                        .map((n) => n.id)
                        .sort(),
                ),
                ["fct_revenue", "int_payments", "raw_payments"],
            ),
        "the path from raw_payments to fct_revenue is found and painted": async (g) => {
            const path = await routeOf(g);
            assert.deepEqual(path, ["raw_payments", "stg_payments", "int_payments", "fct_revenue"]);
        },
        "the rebuild list is raw_payments and its descendants": async (g) => {
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes({ scope: "visible" })
                        .map((n) => n.id)
                        .sort(),
                ),
                REBUILD,
            );
            const rows = await g.page.getByRole("region", { name: "Table" }).getByRole("rowheader").allInnerTexts();
            assert.deepEqual(rows.map((r) => r.trim()).sort(), REBUILD);
        },
    },

    pending: [
        {
            step: 4,
            action: "Read the SQL and run history on an edge",
            reason: "dependency-format-import (no process or run facets)",
        },
        { step: 5, action: "Follow lineage at column level", reason: "group-collapse (no table-to-column expansion)" },
    ],
    knownBugs: [],
};
