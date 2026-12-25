/**
 * W76 Incident Triage on a Service Map: services and the hosts they run on, with call edges
 * (caller -> callee) and host edges (host -> service). An on-call engineer opens on the alerting
 * service, steps through unhealthy callees to the faulty database, walks the blast radius upstream
 * over call edges only, and lists the affected customer-facing services.
 *
 * The planted fault: db-07 fails, and the unhealthy callers svc-11 to svc-15 chain up to gw-01,
 * web-02 and api-03. svc-22 calls web-02, so it is upstream of db-07 too.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W76.
 */
import assert from "node:assert/strict";

import { bindStyle, loadTables, styleLayer } from "../prepare-data.mjs";
import {
    filterDone,
    filterToNeighbors,
    find,
    follow,
    followOnly,
    layeredLayout,
    newFilter,
    place,
    relativeStep,
    table,
    tableColumns,
    tableSort,
    useFilter,
} from "../steps.mjs";

const UPSTREAM = ["api-03", "db-07", "gw-01", "svc-11", "svc-12", "svc-13", "svc-14", "svc-15", "svc-22", "web-02"];

/**
 * The inspector's neighbor list: one neighbor's button.
 * @param u the user's hands
 * @param name the neighbor
 * @returns the button
 */
const neighbor = (u, name) =>
    u.page.getByRole("complementary", { name: "Inspector" }).getByRole("button", { name: new RegExp(`^${name}( |$)`) });

export default {
    id: "W76",
    name: "Incident Triage on a Service Map",
    data: "fixtures/services.csv (40 services on 6 hosts) and fixtures/service-calls.csv (call and host edges)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "services.csv",
            edges: "service-calls.csv",
            // declare-a-field-role: edge_type is the edges' Kind
            roles: {
                nodes: { key: "id" },
                edges: { source: { column: "source" }, target: { column: "target" }, kind: "edge_type" },
            },
            directed: true,
        });
        await styleLayer(p, {
            name: "Unhealthy",
            target: "node",
            selector: { match: "expression", where: "data.error_5xx > `0.05`" },
            set: { "node.color": "#d62728" },
        });
        await bindStyle(p, "node.size", "rate");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [46, 68]);
    },

    async walk(u) {
        await u.step("1. Open on the alerting service and see callers and callees", async () => {
            await find(u, "web-02");
            await u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("button", { name: /^Degree/ })
                .click();
            await follow(u, "All");
            await filterToNeighbors(u);
            await layeredLayout(u, "TB");
            // web-02, its callers svc-22 and its host, and its callees svc-13 and svc-20
            await u.page.getByRole("button", { name: /^Filter: 5 of 46 nodes/ }).waitFor();
        });
        await u.step("2. Step toward the cause through unhealthy callees", async () => {
            await place(u, "Data");
            await useFilter(u, null, false);
            await follow(u, "Out");
            await neighbor(u, "svc-13").click();
            await u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("button", { name: /^Degree/ })
                .click();
            await follow(u, "Out");
            await neighbor(u, "svc-12").click();
            await u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("button", { name: /^Degree/ })
                .click();
            await follow(u, "Out");
            await neighbor(u, "db-07").click();
            await u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("heading", { name: "db-07", level: 2 })
                .waitFor();
        });
        await u.step("3. Walk the blast radius upstream over call edges only", async () => {
            await find(u, "db-07");
            await newFilter(u, "nodes");
            await relativeStep(u, "Upstream of", "Selected");
            await followOnly(u, "Upstream of", "edge_type", ["call"]);
            await filterDone(u);
        });
        await u.step("4. List the affected customer-facing services", async () => {
            await table(u, "Nodes");
            await tableColumns(u, ["customer_facing"]);
            await tableSort(u, "customer_facing", "descending");
        });
    },

    checks: {
        "in the layered drawing web-02's callers sit above it and its callees below": async (g) => {
            const y = await g.session((s) =>
                Object.fromEntries(
                    ["svc-22", "host-2", "web-02", "svc-13", "svc-20"].map((id) => [id, s.positions.get(id).y]),
                ),
            );
            for (const caller of ["svc-22", "host-2"])
                assert.ok(y[caller] > y["web-02"], `${caller} above web-02: ${JSON.stringify(y)}`);
            for (const callee of ["svc-13", "svc-20"])
                assert.ok(y[callee] < y["web-02"], `${callee} below web-02: ${JSON.stringify(y)}`);
        },
        "the walk ended on db-07, whose callees are healthy": async (g) => {
            const st = await g.session((s) => ({
                selected: [...s.selection.nodes],
                callees: s.data
                    .edges({ scope: "graph" })
                    .filter((e) => e.source === "db-07" && e.edge_type === "call")
                    .map((e) => s.data.node(e.target).error_5xx),
            }));
            assert.deepEqual(st.selected, ["db-07"]);
            assert.ok(st.callees.length > 0 && st.callees.every((v) => v <= 0.05), JSON.stringify(st.callees));
        },
        "upstream of db-07 over call edges is exactly the planted callers": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes({ scope: "visible" })
                        .map((n) => n.id)
                        .sort(),
                ),
                UPSTREAM,
            ),
        "the customer-facing services among them are gw-01, web-02 and api-03": async (g) => {
            const rows = await g.page.getByRole("region", { name: "Table" }).getByRole("row").allInnerTexts();
            const facing = rows
                .map((r) => r.split(/\s+/))
                .filter((cells) => cells.includes("Yes"))
                .map((cells) => cells[0])
                .sort();
            assert.deepEqual(facing, ["api-03", "gw-01", "web-02"]);
        },
    },

    pending: [
        {
            step: 5,
            action: "A focus view with callers on one side and callees on the other that re-centers on each step",
            reason: "focus-caller-callee-view (partial: no dedicated focus view)",
        },
        {
            step: 6,
            action: "Show the topology at an earlier time beside the current one",
            reason: "graph-diff (element-only): shared step diff-two-graph-versions is pending",
        },
        {
            step: 7,
            action: "Collapse a host's services into one node",
            reason: "group-collapse: collapse-a-group is assistant-only",
        },
        { step: 8, action: "Mark edges with no traffic data as unknown", reason: "unknown-edge-marking (partial)" },
    ],
    knownBugs: [],
};
