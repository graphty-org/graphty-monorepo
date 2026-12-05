/**
 * W2030 Page Through Generated Small Graphs to Find and Draw a Counterexample: the Petersen graph
 * drawn in a circle, an independent set painted, ids as labels and node 0 pinned off the circle.
 * The walk draws it in Rings by group, picks it again (it reads Applied) and tries No crossings, which the Petersen graph
 * cannot have. Reading graph6 files, a collection browser, exact invariants and TikZ export are
 * pending.
 *
 * Differences from the plan, from the source: a walk cannot read the element, so "applying Rings by
 * group twice gives the same positions" is checked by applying the layout's own settings once more
 * through graphty-element and comparing; the No crossings row's state is read during the walk;
 * Rings by group places each group on a ring and graphty-element refuses it with no grouping
 * (layout.needs-grouping, the row says "run Louvain in Analyze first"), so the prepare also runs
 * Louvain, the grouping the app names.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W2030.
 */
import assert from "node:assert/strict";

import { applyLayout, bindStyle, styleLayer } from "../prepare-data.mjs";
import { layerMembers, runFor } from "../prepare-analysis.mjs";
import { canvasTool } from "../steps.mjs";

const EDGES = [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 4],
    [4, 0],
    [0, 5],
    [1, 6],
    [2, 7],
    [3, 8],
    [4, 9],
    [5, 7],
    [7, 9],
    [9, 6],
    [6, 8],
    [8, 5],
];

/** What the prepare read: the circle's positions and where node 0 was pinned. */
const seen = { circle: null, pinned: null };

const positions = (p) =>
    p.session((s) =>
        Object.fromEntries(
            s.data.nodes().map((n) => [String(n.id), [s.positions.get(n.id).x, s.positions.get(n.id).y]]),
        ),
    );

export default {
    id: "W2030",
    name: "Page Through Generated Small Graphs to Find and Draw a Counterexample",
    data: "fixtures/w2030-petersen.csv (the Petersen graph: 10 nodes, 15 edges)",

    async prepare(p) {
        await p.openFile("w2030-petersen.csv");
        await applyLayout(p, "circular");
        await styleLayer(p, {
            name: "Independent set",
            target: "node",
            selector: { match: "rule", where: { kind: "text", reads: "id", mode: "regex", text: "^(0|2|8|9)$" } },
            set: { "node.color": "#D62728" },
        });
        await bindStyle(p, "node.label", "id");
        // the groups Rings by group draws on its rings
        await runFor(p, "louvain", "Louvain");
        seen.pinned = await p.session(async (s) => {
            const at = s.positions.get("0");
            await s.positions.set([{ id: "0", x: at.x + 20, y: at.y, z: at.z ?? 0 }]);
            await s.positions.pin(["0"]);
            return [at.x + 20, at.y];
        });
        seen.circle = await positions(p);
    },

    async walk(u) {
        await u.step("3. Draw it in shells and no-crossings layouts as well as a circle", async () => {
            const layouts = u.page.getByRole("listbox", { name: "Layouts" });
            await canvasTool(u, "Layout").click();
            await layouts.getByRole("option", { name: /^Rings by group/ }).click();
            await u.click("Apply");
            await layouts.waitFor({ state: "hidden" });
            // picked again, the layout the graph is drawn in offers no second Apply: its button
            // reads Applied and is disabled (the check applies its settings again and compares)
            await canvasTool(u, "Layout").click();
            await layouts.getByRole("option", { name: /^Rings by group/ }).click();
            const applied = u.page
                .getByRole("dialog", { name: "Rings by group" })
                .getByRole("button", { name: "Applied", exact: true });
            if (!(await applied.isDisabled())) throw new Error("Rings by group, applied, offers Apply again");
            const row = layouts.getByRole("option", { name: /^No crossings/ });
            // the row is unavailable and says why, and a click on it offers no Apply, or the step fails
            const disabled = await row.getAttribute("aria-disabled");
            const why = (await row.getAttribute("aria-description")) ?? "";
            if (disabled !== "true" || !/planar|cross/i.test(why))
                throw new Error(`No crossings: aria-disabled ${disabled}, description "${why}"`);
            await row.click({ force: true });
            if (await u.page.getByRole("button", { name: "Apply", exact: true }).isVisible())
                throw new Error("No crossings offers Apply");
            await u.key("Escape");
        });
    },

    checks: {
        "Rings by group moved the nodes off the circle, and its settings draw the same positions again": async (g) => {
            const { id, now, again } = await g.session(async (s) => {
                const read = () =>
                    Object.fromEntries(
                        s.data.nodes().map((n) => [String(n.id), [s.positions.get(n.id).x, s.positions.get(n.id).y]]),
                    );
                const now = read();
                const id = s.layout.id;
                await s.layout.set(id, {
                    ...(s.layout.engine ? { engine: s.layout.engine } : {}),
                    options: { ...s.layout.options },
                });
                await s.layout.settle();
                return { id, now, again: read() };
            });
            assert.equal(id, "shell");
            const moved = Object.keys(now).filter(
                (n) => n !== "0" && Math.hypot(now[n][0] - seen.circle[n][0], now[n][1] - seen.circle[n][1]) > 1e-3,
            );
            assert.ok(moved.length > 0, "the rings moved the nodes");
            for (const n of Object.keys(now))
                assert.ok(Math.hypot(now[n][0] - again[n][0], now[n][1] - again[n][1]) < 1e-6, `${n} moved again`);
        },
        "10 nodes and 15 edges, every degree 3, one component": async (g) => {
            const st = await g.session((s) => {
                const all = s.data.statistics({ scope: "all" });
                const degree = {};
                for (const e of s.data.edges())
                    for (const end of [e.source, e.target]) degree[end] = (degree[end] ?? 0) + 1;
                return [all.nodeCount, all.edgeCount, all.components.count, [...new Set(Object.values(degree))]];
            });
            assert.deepEqual(st, [10, 15, 1, [3]]);
        },
        "the 'Independent set' layer paints 4 nodes, no two adjacent": async (g) => {
            const set = await layerMembers(g, "Independent set");
            assert.deepEqual(set, ["0", "2", "8", "9"]);
            for (const [a, b] of EDGES) assert.ok(!(set.includes(String(a)) && set.includes(String(b))), `${a}-${b}`);
        },
        "every node is labeled with its id": async (g) => {
            const labels = await g.session((s) =>
                s.data
                    .nodes()
                    .map((n) => [String(n.id), String(s.styles.explain({ node: n.id }).merged["node.label"])]),
            );
            for (const [id, label] of labels) assert.equal(label, id);
        },
        "node 0 stays pinned at its moved position after the relayout": async (g) => {
            const { pinned, at } = await g.session((s) => ({
                pinned: s.positions.pinned.has("0"),
                at: [s.positions.get("0").x, s.positions.get("0").y],
            }));
            assert.equal(pinned, true);
            assert.ok(Math.hypot(at[0] - seen.pinned[0], at[1] - seen.pinned[1]) < 1e-6, `node 0 is at ${at}`);
        },
    },

    pending: [
        {
            step: 1,
            action: "Load a graph6 or sparse6 file, one graph per line, with the count read",
            reason: "small-graph-code-import (pending: missing; shared step open-an-unsupported-format): no graph6, sparse6 or planar code reader",
        },
        {
            step: 2,
            action: "Page through the graphs as a grid of small drawings with invariants",
            reason: "graph-collection-browser (pending: missing; shared step compare-networks-side-by-side): no collection browser",
        },
        {
            step: 4,
            action: "Read girth, chromatic and independence numbers and automorphism group order",
            reason: "exact-graph-invariants (missing): no exact invariants beyond distances",
        },
        {
            step: 5,
            action: "Export TikZ and the graph6 string",
            reason: "tikz-figure-export (missing): no TikZ or graph6 writer",
        },
    ],
    knownBugs: [],
};
