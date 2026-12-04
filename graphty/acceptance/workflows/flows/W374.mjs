/**
 * W374 Intensive Longitudinal (ESM) Temporal and Contemporaneous Networks: a directed lag-1
 * network of 6 diary items with self-loops, colored and sized by coefficient, non-significant
 * edges dashed, the weakest edge (p 0.40) filtered out, on a circle, with each item's wording as
 * its tooltip. The walk rests the real pointer on E1 to read its wording, then shows the legend.
 * A square-matrix reader, signed centrality and side-by-side networks are missing.
 *
 * Data: fixtures/esm-temporal.csv (12 edges, 5 self-loops) and fixtures/esm-items.csv.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W374.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import { card, conditionLayer, listenForHovers, nodePoint, tooltip } from "../fixtures/process-map-state.mjs";
import {
    layout,
    layoutNow,
    legendByKey,
    legendKind,
    legendLists,
    openTables,
    restAt,
    shownPairs,
} from "../fixtures/survey-flow-genetics-state.mjs";

let e1 = null;

export default {
    id: "W374",
    name: "Intensive Longitudinal (ESM) Temporal and Contemporaneous Networks",
    data: "fixtures/esm-temporal.csv (From source, To target, Weight coef) with fixtures/esm-items.csv (Key id), directed: 6 items, 12 edges, 5 self-loops",

    async prepare(p) {
        const counts = await openTables(p, {
            edges: "esm-temporal.csv",
            edge: { source: "source", target: "target", weight: "coef" },
            nodes: "esm-items.csv",
            directed: true,
        });
        assert.deepEqual(counts, { nodes: 6, edges: 12 });
        await bindStyle(p, "edge.color", "coef", { midpoint: 0 });
        await bindStyle(p, "edge.width", "coef");
        await conditionLayer(p, "Not significant", "edge", "data.p > `0.05`", { "edge.style": "dash" });
        await card(p, "p at most 0.30", "edges", [
            { op: "keep", rule: { kind: "range", attribute: "data.p", min: 0, max: 0.3 } },
        ]);
        await layout(p, "circular");
        await tooltip(p, "node", ["wording"]);
        await listenForHovers(p);
        e1 = await nodePoint(p, "E1");
    },

    async walk(u) {
        await u.step("4. Rest the real pointer on node E1 to read its tooltip", () => restAt(u, e1));
        await u.step("5. Show the legend (L)", () => legendByKey(u));
    },

    checks: {
        "resting on E1 shows 'I feel cheerful' and E1 is the hovered node": async (g) => {
            const r = await g.session((s) => ({ heard: globalThis.heardHovers ?? [], hovered: s.selection.hovered }));
            const hover = r.heard.find((h) => h.kind === "node" && h.id === "E1");
            assert.ok(hover, JSON.stringify(r.heard));
            assert.ok(String(hover.tooltip).includes("I feel cheerful"), hover.tooltip);
            assert.equal(String(r.hovered), "E1");
        },
        "the Legend lists the coefficient scale and the Not significant layer": async (g) =>
            legendLists(g, ["Not significant"], [["edge.color", "coef"]]),
        "the graph is directed and edge color is diverging on coef": async (g) => {
            assert.equal(await g.session((s) => s.config.data.directed), true);
            assert.equal(await legendKind(g, "edge.color"), "diverging");
        },
        "11 edges are shown, the 5 self-loops among them; only E5 -> E1 (p 0.40) is filtered out": async (g) => {
            const pairs = await shownPairs(g);
            assert.equal(pairs.length, 11, JSON.stringify(pairs));
            assert.ok(!pairs.includes("E5>E1"));
            assert.equal(pairs.filter((x) => x.split(">")[0] === x.split(">")[1]).length, 5);
        },
        "Not significant dashes E3 -> E1 and E5 -> E6 shown, 3 edges in all": async (g) => {
            const n = await g.session((s) => {
                const layer = s.styles.list().find((l) => l.name === "Not significant");
                return [
                    s.styles.counts(layer.id, { scope: "visible" }).matched,
                    s.styles.counts(layer.id, { scope: "graph" }).matched,
                ];
            });
            assert.deepEqual(n, [2, 3]);
        },
        "the layout is the circle": async (g) => assert.equal((await layoutNow(g)).id, "circular"),
    },

    pending: [
        {
            step: 1,
            action: "Load the directed temporal (lag-1) coefficient matrix as a square weights matrix",
            reason: "matrix-import (partial): the app has no square-matrix reader; a test starts from the long edge list",
        },
        {
            step: 2,
            action: "Compute strength and expected influence (signed weighted centrality)",
            reason: "signed-centrality (missing): its shared step compute-signed-centrality is pending: missing",
        },
        {
            step: 3,
            action: "Show the temporal, contemporaneous and between-subjects networks side by side on one shared layout",
            reason: "shared-fixed-layout (missing): no side-by-side or overlaid comparison on a shared layout",
        },
    ],
    knownBugs: [
        {
            check: "the graph is directed and edge color is diverging on coef",
            bug: 11483,
        },
    ],
};
