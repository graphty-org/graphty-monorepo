/**
 * W79 Pre-Merge Impact on a Lineage Graph: a dbt project flattened to an edge list (manifest.json
 * does not read). A reviewer selects the downstream closure of a changed model, reads its direct
 * children, and lists the exposures and their owners.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W79.
 */
import assert from "node:assert/strict";

import { bindStyle, loadTables } from "../prepare-data.mjs";
import { filterDone, find, newFilter, relativeStep, table, tableColumns, tableSort } from "../steps.mjs";

// stg_orders and its 9 descendants (fixtures/lineage-edges.csv)
const CLOSURE = [
    "dim_order_status",
    "exp_finance_report",
    "exp_sales_dashboard",
    "fct_orders",
    "fct_revenue",
    "int_order_items",
    "int_orders_enriched",
    "rpt_monthly_revenue",
    "rpt_weekly_orders",
    "stg_orders",
];

export default {
    id: "W79",
    name: "Pre-Merge Impact on a Lineage Graph",
    data: "fixtures/lineage-models.csv (50 models) and fixtures/lineage-edges.csv (parent, child)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "lineage-models.csv",
            edges: "lineage-edges.csv",
            roles: { nodes: { key: "id" }, edges: { source: { column: "parent" }, target: { column: "child" } } },
            directed: true,
        });
        // apply-a-layout: Layered (Graphviz dot), rank direction LR
        await p.session(async (s) => {
            await s.layout.set("graphviz-dot", { options: { rankdir: "LR" } });
            await s.layout.settle();
        });
        await bindStyle(p, "node.color", "resource_type");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [50, 37]);
    },

    async walk(u) {
        await u.step("2. Select the downstream closure of the changed model", async () => {
            await find(u, "stg_orders");
            await newFilter(u, "nodes");
            await relativeStep(u, "Downstream of", "Selected");
            await filterDone(u);
        });
        await u.step("3. Read the closure bounded to one degree", async () => {
            await find(u, "stg_orders");
            await u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("button", { name: /^Degree/ })
                .click();
            await u.page.getByRole("radiogroup", { name: "Follow" }).getByText("Out", { exact: true }).click();
        });
        await u.step("5. List exposures and their owners", async () => {
            await table(u, "Nodes");
            await tableColumns(u, ["owner", "resource_type"]);
            await tableSort(u, "resource_type", "ascending");
        });
    },

    checks: {
        "what is shown is stg_orders and its 9 descendants": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes({ scope: "visible" })
                        .map((n) => n.id)
                        .sort(),
                ),
                CLOSURE,
            ),
        "the neighbor list names stg_orders' two direct children only": async (g) => {
            const list = g.page.getByRole("group", { name: /^stg_orders and \d+ connections/ });
            const names = (await list.getByRole("button").allInnerTexts())
                .map((t) => t.trim())
                .filter((t) => t !== "Filter to neighbors");
            assert.deepEqual(names.sort(), ["int_order_items", "int_orders_enriched"]);
        },
        "the Table's exposure rows show owner team-bi": async (g) => {
            const rows = g.page.getByRole("region", { name: "Table" }).getByRole("row", { name: /^exp_/ });
            const texts = await rows.allInnerTexts();
            assert.equal(texts.length, 2, `two exposure rows: ${JSON.stringify(texts)}`);
            for (const t of texts) assert.match(t, /team-bi/);
        },
        "the two exposures in the closure carry owner team-bi": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes({ scope: "visible" })
                        .filter((n) => n.resource_type === "exposure")
                        .map((n) => [n.id, n.owner])
                        .sort(),
                ),
                [
                    ["exp_finance_report", "team-bi"],
                    ["exp_sales_dashboard", "team-bi"],
                ],
            ),
    },

    pending: [
        {
            step: 1,
            action: "Open dbt manifest.json or OpenLineage events",
            reason: "dependency-format-import (missing readers)",
        },
        {
            step: 4,
            action: "Bounded closure both ways in one rule (3+model+4)",
            reason: "directed-closure (no depth limit on Upstream/Downstream steps)",
        },
        {
            step: 6,
            action: "Expand a table into its columns and keep the changed column's downstream columns",
            reason: "group-collapse and dependency-format-import (no nested table-to-column expansion)",
        },
        { step: 7, action: "Diff values between the base and the pull request", reason: "graph-diff (element-only)" },
    ],
    knownBugs: [],
};
