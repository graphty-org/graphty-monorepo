/**
 * W379 Response Item Network (ResIN) for Belief Systems and Polarization: one node per answer to
 * 4 attitude questions, linked by how often they are endorsed together, colored by the side of
 * the spectrum, with Louvain communities and Betweenness and Closeness for the bridges. The walk
 * shows the legend. Building the network from raw answers, the principal-axis rotation, exporting
 * coordinates and the per-wave comparison are missing; the force layout is the stand-in figure.
 *
 * Data: fixtures/resin-edges.csv (12 edges) with fixtures/resin-items.csv (8 responses).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W379.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import { hideRunLayers, runFor } from "../prepare-analysis.mjs";
import { rowsOf } from "../fixtures/process-map-state.mjs";
import {
    binding,
    groupsOf,
    layout,
    legendByKey,
    legendLists,
    openTables,
    runValues,
} from "../fixtures/survey-flow-genetics-state.mjs";

const SIDE = Object.fromEntries(rowsOf("resin-items.csv").map((r) => [r.id, r.side]));

export default {
    id: "W379",
    name: "Response Item Network (ResIN) for Belief Systems and Polarization",
    data: "fixtures/resin-edges.csv (From source, To target, Weight weight) with fixtures/resin-items.csv (Key id), undirected: 8 responses, 12 edges",

    async prepare(p) {
        const counts = await openTables(p, {
            edges: "resin-edges.csv",
            edge: { source: "source", target: "target", weight: "weight" },
            nodes: "resin-items.csv",
            directed: false,
        });
        assert.deepEqual(counts, { nodes: 8, edges: 12 });
        await layout(p, "force", { seed: 1 });
        const louvain = await runFor(p, "louvain", "Louvain");
        const betweenness = await runFor(p, "betweenness", "Betweenness");
        const closeness = await runFor(p, "closeness", "Closeness");
        // each run's color layers sit above the Everything layer and paint over the side colors, and
        // the key shows one block per channel, the one drawn on top: the reader switches the runs'
        // layers off to read the side colors (the runs stay, read as values and communities)
        await hideRunLayers(p, [louvain, betweenness, closeness]);
        await bindStyle(p, "node.color", "side");
    },

    async walk(u) {
        await u.step("5. Show the legend (L)", () => legendByKey(u));
    },

    checks: {
        // the Louvain communities are read through the run below: their color layers would cover
        // the side colors, and the key lists only the color drawn on top
        "the Legend lists the left and right side colors": async (g) =>
            legendLists(g, ["left", "right"], [["node.color", "side"]]),
        "no Louvain community mixes left and right responses": async (g) => {
            const groups = await groupsOf(g, "louvain");
            assert.ok(groups.length >= 2, JSON.stringify(groups));
            for (const members of groups)
                assert.equal(new Set(members.map((id) => SIDE[id])).size, 1, JSON.stringify(groups));
        },
        "node color binds side": async (g) =>
            assert.match(JSON.stringify((await binding(g, "node.color"))?.by), /side/),
        "Betweenness ranks a bridge end highest": async (g) => {
            const { values } = await runValues(g, "betweenness");
            const top = Object.entries(values).sort((a, b) => b[1] - a[1])[0][0];
            assert.ok(["tax_yes", "tax_no", "imm_yes", "guns_no"].includes(top), top);
        },
        "Closeness holds a value for every response and the force layout settled": async (g) => {
            assert.equal(Object.keys((await runValues(g, "closeness")).values).length, 8);
            assert.equal(await g.session((s) => s.layout.id), "force");
        },
    },

    pending: [
        {
            step: 1,
            action: "Recode survey responses so each item option is a node and build phi-correlation edges",
            reason: "similarity-graph-construction (missing): capability similarity-graph-construction is missing in the app",
        },
        {
            step: 2,
            action: "Rotate the drawing so the main dimension lies on the x axis with a chosen option on the left",
            reason: "interpretable-distance-layout (missing): no principal-axis rotation",
        },
        {
            step: 3,
            action: "Export node coordinates as data columns",
            reason: "data-export (missing): no export of layout coordinates as node columns",
        },
        {
            step: 4,
            action: "Show one network per survey wave side by side on one shared layout with linked cameras",
            reason: "shared-fixed-layout (missing): no side-by-side or overlaid comparison",
        },
    ],
    knownBugs: [],
};
