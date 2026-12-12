/**
 * W280 Selecting a Graph Visualization Library: an engineer judges graphty at 10,000 nodes for a
 * build-or-buy decision: the file loads and settles under force, colors by a category, and keeps every
 * node across a switch between 2D and 3D. Timing the first render is a measurement and belongs in a
 * bench project, not here. The data is fixtures/product-10k.graphml (10,000 nodes, 20,000 edges, a
 * category column of 10 values), written by fixtures/make-product-10k.py, which this test runs when
 * the file is missing (git ignores the file).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W280.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

import { canvasTool } from "../steps.mjs";
import { fileOf } from "../fixtures/prepared-state.mjs";

/**
 * Mode on the canvas toolbar, then one of its modes.
 * @param u the user's hands
 * @param mode "2D" or "3D"
 */
async function mode(u, mode) {
    await u.click(canvasTool(u, "Mode"));
    await u.page.getByRole("dialog", { name: /^Mode/ }).getByText(mode, { exact: true }).click();
    await canvasTool(u, `Mode, ${mode}`).waitFor();
}

export default {
    id: "W280",
    name: "Selecting a Graph Visualization Library",
    data: "fixtures/product-10k.graphml (10,000 nodes, 20,000 edges), made by fixtures/make-product-10k.py",

    async prepare(p) {
        if (!existsSync(fileOf("product-10k.graphml")))
            execFileSync("/usr/bin/python3", [fileOf("make-product-10k.py")], { stdio: "inherit" });
        await p.openFile("product-10k.graphml");
        // the open shows the Everything row once some nodes are in, while the file still streams (nodes
        // first, then edges); wait, as a reader does, for the status bar to count the whole file, so the
        // layout is set and settled over the whole graph rather than while the stream still adds to it
        await p.page
            .getByRole("contentinfo", { name: "Status" })
            .getByRole("status")
            .filter({ hasText: /^10,?000 nodes, 20,?000 edges$/ })
            .waitFor();
        await p.session(async (s) => {
            // apply-a-layout: force with the app's starting seed, settled
            await s.layout.set("force", { options: { seed: 1 } });
            await s.layout.settle();
            // bind-a-node-style-to-a-column: color by category
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const proposal = s.styles.proposeEncoding({
                column: { kind: "node", name: "category" },
                channel: "node.color",
            });
            if (!proposal.ok) throw new Error(`no color binding for category: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
        });
    },

    async walk(u) {
        // the graph opens in 3D: the switch is to 2D, to 3D, and back to 2D
        await u.step("1. Switch between 2D and 3D on the 10k graph and check the view keeps drawing", async () => {
            await mode(u, "2D");
            await mode(u, "3D");
            await mode(u, "2D");
        });
    },

    checks: {
        "the graph is drawn in 2D after the switches": async (g) =>
            assert.equal(await g.session((s) => s.layout.dimension), "2d"),
        "10,000 nodes and 20,000 edges, all kept": async (g) => {
            const st = await g.session((s) => {
                const all = s.data.statistics({ scope: "all" });
                return [all.nodeCount, all.edgeCount, s.data.nodes().length];
            });
            assert.deepEqual(st, [10000, 20000, 10000]);
        },
        "every node is placed by the force layout": async (g) => {
            const { id, placed } = await g.session((s) => ({
                id: s.layout.id,
                placed: s.data.nodes().filter((n) => Number.isFinite(s.positions.get(n.id)?.x)).length,
            }));
            assert.equal(id, "force");
            assert.equal(placed, 10000);
        },
        "the 10 categories have 10 distinct colors": async (g) => {
            const colors = await g.session((s) => {
                const by = {};
                for (const n of s.data.nodes().slice(0, 50))
                    by[n.category] = JSON.stringify(s.styles.explain({ node: n.id }).merged["node.color"]);
                return by;
            });
            assert.equal(Object.keys(colors).length, 10);
            assert.equal(new Set(Object.values(colors)).size, 10, JSON.stringify(colors));
        },
        "no error notice is shown over the canvas": async (g) =>
            assert.equal(await g.page.getByRole("alert").count(), 0),
    },

    pending: [],
    knownBugs: [],
};
