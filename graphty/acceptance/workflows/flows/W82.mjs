/**
 * W82 Discover Dependencies and Form Migration Move Groups: server-to-server connections from a
 * discovery tool, with Degree already run. A migration planner sets aside the shared-service hubs,
 * proposes move groups with Louvain, and names one group as a migration wave.
 *
 * The plant: ad-01, dns-01 and mon-01 connect to every other server; without them the rest splits
 * into 4 groups (web, bill, crm and hr servers, 15, 14, 14 and 14 of them).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W82.
 */
import assert from "node:assert/strict";

import { bindStyle, loadTables, runAlgorithm } from "../prepare-data.mjs";
import { analyze, filterDone, filterStep, inspectorAction, layerAction, newFilter, stepExcept } from "../steps.mjs";

const HUBS = ["ad-01", "dns-01", "mon-01"];

export default {
    id: "W82",
    name: "Discover Dependencies and Form Migration Move Groups",
    data: "fixtures/migrate-servers.csv (60 servers) and fixtures/migrate-conns.csv (connections)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "migrate-servers.csv",
            edges: "migrate-conns.csv",
            roles: {
                nodes: { key: "id" },
                edges: { source: { column: "source" }, target: { column: "target" }, weight: "connections" },
            },
            directed: true,
        });
        await runAlgorithm(p, "degree", "Degree");
        await bindStyle(p, "edge.width", "connections");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [60, 399]);
    },

    async walk(u) {
        await u.step("1. Set aside the shared-service hubs", async () => {
            await newFilter(u, "nodes");
            await filterStep(u, "Degree");
            await u.page.getByRole("button", { name: "Settings for Degree", exact: true }).click();
            await u.page.getByRole("radiogroup", { name: "Test" }).getByText("By position", { exact: true }).click();
            await u.click("Close Degree");
            await u.page.getByRole("textbox", { name: "Degree: how many" }).click();
            await u.type("3");
            await u.key("Tab");
            await stepExcept(u, "nodes", "Degree");
            await filterDone(u);
        });
        await u.step("2. Propose move groups with community detection on the remainder", () => analyze(u, "Louvain"));
        await u.step("3. Tag a cluster as an application by turning the selection into a named layer", async () => {
            await layerAction(u, "Group 2", "Select what it paints", "Louvain");
            await inspectorAction(u, "New layer from selection", "Selection actions");
            await inspectorAction(u, "Rename", "Layer actions");
            await u.page.getByRole("textbox", { name: "Layer name" }).waitFor();
            await u.key("Control+a");
            await u.type("Wave 1 - billing");
            await u.key("Enter");
        });
    },

    checks: {
        "the three hubs are hidden": async (g) => {
            const shown = await g.session((s) => s.data.nodes({ scope: "visible" }).map((n) => n.id));
            assert.equal(shown.length, 57);
            for (const hub of HUBS) assert.ok(!shown.includes(hub), `${hub} is hidden`);
        },
        "Louvain on the rest returns the 4 planted groups": async (g) => {
            const groups = await g.session((s) => {
                const result = s.results.get(s.runs.list().find((r) => r.algorithm === "louvain").id);
                const by = {};
                for (const n of s.data.nodes({ scope: "visible" })) {
                    const group = result.node(n.id).group;
                    by[group] ??= [];
                    by[group].push(n.owner);
                }
                return Object.values(by).map((owners) => [...new Set(owners)]);
            });
            assert.equal(groups.length, 4, JSON.stringify(groups));
            for (const owners of groups) assert.equal(owners.length, 1, `one planted group per community: ${owners}`);
        },
        "the layer named 'Wave 1 - billing' paints exactly group 2's servers": async (g) => {
            const st = await g.session((s) => {
                const wave = s.styles.list().find((l) => l.name === "Wave 1 - billing");
                const group2 = s.styles.list().find((l) => l.name === "Group 2");
                const painted = s.data
                    .nodes({ scope: "visible" })
                    .map((n) => [n.id, s.styles.explain({ node: n.id }).contributions.map((c) => c.layerId)]);
                const members = (layer) =>
                    painted
                        .filter(([, layers]) => layers.includes(layer.id))
                        .map(([id]) => id)
                        .sort();
                return { wave: [...(wave?.selector.nodes ?? [])].sort(), group: members(group2) };
            });
            assert.equal(st.wave.length, 14);
            assert.deepEqual(st.wave, st.group);
            assert.ok(
                await g.page.getByRole("treeitem", { name: "Wave 1 - billing, node layer, 14 nodes" }).isVisible(),
            );
        },
    },

    pending: [
        {
            step: 4,
            action: "Write the group into an editable tag attribute on the servers",
            reason: "manual-grouping (no write of a selection into a node column)",
        },
        { step: 5, action: "Box or lasso select servers", reason: "manual-grouping (no lasso in the app)" },
        { step: 6, action: "Cap community size", reason: "manual-grouping (no size cap on proposed groups)" },
        {
            step: 7,
            action: "Drill a server connection into process-to-process connections",
            reason: "group-collapse (no nested expansion)",
        },
    ],
    knownBugs: [],
};
