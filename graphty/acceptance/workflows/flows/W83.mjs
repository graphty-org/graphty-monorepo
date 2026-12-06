/**
 * W83 Network Troubleshooting and Site Documentation: a network inventory (devices on two sites,
 * links tagged L1, L2 or L3 with an up or down status), with cards keeping the Layer 2 links and
 * site A. An engineer finds the hosts behind a down link, switches the view between layers, and
 * traces the path between two hosts.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W83.
 */
import assert from "node:assert/strict";

import { routeOf } from "../prepare.mjs";

import { bindStyle, filterCard as addCard, loadTables } from "../prepare-data.mjs";
import { filterCard, filterDone, filterValues, find, inspectorAction, pathTo, place } from "../steps.mjs";

/**
 * Data place > Filters, the Layer 2 card's Edit, one layer value unticked and another ticked, Done.
 * @param u the user's hands
 * @param from the value to untick
 * @param to the value to tick
 */
async function switchLayer(u, from, to) {
    await place(u, "Data");
    await filterCard(u, "Layer 2").getByRole("button", { name: /^Edit/ }).click();
    await filterValues(u, "layer", [from, to]);
    await filterDone(u);
}

export default {
    id: "W83",
    name: "Network Troubleshooting and Site Documentation",
    data: "fixtures/netinv-devices.csv (30 devices on sites A and B) and fixtures/netinv-links.csv (layer, status, ports)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "netinv-devices.csv",
            edges: "netinv-links.csv",
            // declare-a-field-role: layer is the edges' Kind
            roles: {
                nodes: { key: "id" },
                edges: { source: { column: "source" }, target: { column: "target" }, kind: "layer" },
            },
            directed: false,
        });
        await bindStyle(p, "node.shape", "role");
        await addCard(p, {
            name: "Layer 2",
            side: "edges",
            steps: [{ op: "keep", rule: { kind: "categories", attribute: "data.layer", values: ["L2"] } }],
        });
        await addCard(p, {
            name: "Site A",
            side: "nodes",
            steps: [{ op: "keep", rule: { kind: "categories", attribute: "data.site", values: ["A"] } }],
        });
        assert.deepEqual(
            await p.session((s) => [s.data.nodes({ scope: "graph" }).length, s.data.edges({ scope: "graph" }).length]),
            [30, 32],
        );
    },

    async walk(u) {
        await u.step("1. Find the hosts behind a down link", async () => {
            await place(u, "Graph");
            await u.page.getByRole("combobox", { name: "Find" }).click();
            await u.type("acc-05");
            await u.page
                .getByRole("listbox", { name: "Find results" })
                .getByRole("option", { name: /^dist-02 .* acc-05$/ })
                .click();
            await inspectorAction(u, "Simulate removing", "Edge actions");
        });
        await u.step("2. Switch between physical, Layer 2 and Layer 3 views", async () => {
            await switchLayer(u, "L2", "L3");
            // the card now keeps the 5 L3 links, read before step 3 switches it back
            await filterCard(u, "Layer 2")
                .and(u.page.getByRole("group", { name: /, 5 of 32 edges/ }))
                .waitFor();
        });
        await u.step("3. Trace the path between two hosts", async () => {
            await switchLayer(u, "L3", "L2");
            await find(u, "host-a");
            await pathTo(u, "host-b");
        });
    },

    checks: {
        "removing the down link cuts off acc-05 and the hosts behind it, h-11 and h-12": async (g) =>
            assert.deepEqual(
                await g.session((s) => {
                    const result = s.results.get(s.runs.list().find((r) => r.algorithm === "removal-impact").id);
                    return s.data
                        .nodes({ scope: "graph" })
                        .filter((n) => result.node(n.id)?.in === true)
                        .map((n) => n.id)
                        .sort();
                }),
                ["acc-05", "h-11", "h-12"],
            ),
        "the path layer paints host-a, acc-01, dist-01, acc-02, host-b": async (g) =>
            assert.deepEqual(await routeOf(g), ["host-a", "acc-01", "dist-01", "acc-02", "host-b"]),
        "the Layer 2 card keeps L2 links again after the switch to L3 and back": async (g) => {
            const layers = await g.session((s) => [...new Set(s.data.edges({ scope: "visible" }).map((e) => e.layer))]);
            assert.deepEqual(layers, ["L2"]);
        },
    },

    pending: [
        {
            step: 4,
            action: "Emulate forwarding through routing tables and ACLs",
            reason: "shortest-path (no forwarding emulation)",
        },
        { step: 5, action: "Compare the live path with a cached baseline", reason: "graph-diff (element-only)" },
        {
            step: 6,
            action: "Orthogonal routing with ports",
            reason: "orthogonal-port-layout (no orthogonal routing in the UI)",
        },
        { step: 7, action: "Export draw.io XML", reason: "export-image (raster only; vector element-only)" },
    ],
    knownBugs: [],
};
