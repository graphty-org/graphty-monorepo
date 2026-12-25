/**
 * W397 Identity-by-Descent Network at Company Scale: 14 people linked by the centimorgans they
 * share, segments under 10 cM filtered out and isolated people hidden, Louvain clusters as
 * colors, placed on a map at their birthplaces. The walk opens the Table and clicks a person's row
 * to select them, then shows the legend. The scale (tens of millions of edges) and recursive
 * community runs are missing; the small stand-in proves the steps, not the scale.
 *
 * Where this differs from the plan: it expects c1 and c2 hidden as isolated once their 5 cM edge is
 * filtered out, but graphty-element's isolated rule reads the whole graph, not what other cards
 * show (common.json, add-a-filter-card), so c1 and c2 are not isolated and stay shown.
 *
 * Data: fixtures/ibd-edges.csv (15 edges) with fixtures/ibd-people.csv (14 people).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W397.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import { declareLocation, mapLayout, runFor } from "../prepare-analysis.mjs";
import { card, shown } from "../fixtures/process-map-state.mjs";
import {
    groupsOf,
    layoutNow,
    legendByKey,
    legendLists,
    openTables,
    shownPairs,
    tableRow,
} from "../fixtures/survey-flow-genetics-state.mjs";

export default {
    id: "W397",
    name: "Identity-by-Descent Network at Company Scale",
    data: "fixtures/ibd-edges.csv (From source, To target, Weight cm) with fixtures/ibd-people.csv (Key id), undirected: 14 people, 15 edges",

    async prepare(p) {
        const counts = await openTables(p, {
            edges: "ibd-edges.csv",
            edge: { source: "source", target: "target", weight: "cm" },
            nodes: "ibd-people.csv",
            directed: false,
        });
        assert.deepEqual(counts, { nodes: 14, edges: 15 });
        await card(p, "At least 10 cM", "edges", [
            { op: "keep", rule: { kind: "range", attribute: "data.cm", min: 10 } },
        ]);
        await card(p, "Largest components", "nodes", [{ op: "except", rule: { kind: "isolated" } }]);
        const louvain = await runFor(p, "louvain", "Louvain");
        await bindStyle(p, "node.color", { run: louvain });
        await declareLocation(p);
        await mapLayout(p);
    },

    async walk(u) {
        await u.step("4. Open the Table dock (Shift+T) and click a row to select it on the graph", () =>
            tableRow(u, "a4"),
        );
        await u.step("5. Show the legend (L)", () => legendByKey(u));
    },

    checks: {
        "the Table lists the people with their birthplace": async (g) => {
            const rows = await g.page
                .getByRole("region", { name: "Table" })
                .getByRole("grid", { name: "Nodes" })
                .getByRole("row")
                .allInnerTexts();
            assert.ok(
                rows.some((r) => r.includes("a4") && r.includes("Galway")),
                rows.join(" | "),
            );
        },
        "the clicked row's person a4 is selected": async (g) =>
            assert.deepEqual(await g.session((s) => [...s.selection.nodes].map(String)), ["a4"]),
        "the Legend lists the Louvain group colors": async (g) => legendLists(g, ["Louvain"], ["node.color"]),
        "the 3 weak edges are gone; c1 and c2 stay, not isolated in the whole graph": async (g) => {
            const pairs = await shownPairs(g);
            assert.equal(pairs.length, 12, JSON.stringify(pairs));
            for (const weak of ["a2>a6", "b1>b6", "c1>c2"]) assert.ok(!pairs.includes(weak), weak);
            assert.equal((await shown(g)).length, 14);
        },
        "Louvain finds the Irish and the Italian clusters": async (g) => {
            const groups = (await groupsOf(g, "louvain")).filter((m) => !m.some((id) => id.startsWith("c")));
            for (const m of groups) assert.equal(new Set(m.map((id) => id[0])).size, 1, JSON.stringify(groups));
            const covered = groups.flat().sort();
            assert.deepEqual(covered, ["a1", "a2", "a3", "a4", "a5", "a6", "b1", "b2", "b3", "b4", "b5", "b6"]);
        },
        "the map places the 14 shown people": async (g) => {
            assert.equal((await layoutNow(g)).id, "location-map");
            const placed = await g.session(
                (s) =>
                    s.data.nodes({ scope: "visible" }).filter((n) => Number.isFinite(s.positions.get(n.id)?.x)).length,
            );
            assert.equal(placed, 14);
        },
    },

    pending: [
        {
            step: 1,
            action: "Build a network from a distance or similarity matrix (k nearest neighbors or a threshold)",
            reason: "similarity-graph-construction (missing): capability similarity-graph-construction is missing in the app",
        },
        {
            step: 2,
            action: "Load a network of hundreds of thousands of people and hundreds of millions of pairs",
            reason: "large-graph-rendering (missing): far above the app's default limits",
        },
        {
            step: 3,
            action: "Split the largest clusters again (recursive Louvain)",
            reason: "community-detection (missing): no recursive or hierarchical community runs",
        },
    ],
    knownBugs: [],
};
