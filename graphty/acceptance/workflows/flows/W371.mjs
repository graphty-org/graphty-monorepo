/**
 * W371 Edge Accuracy, Centrality Stability and Difference Tests: bootstrapped edges drawn with
 * their uncertainty. Prepared: the interval table loaded (estimate as the weight), edge color
 * diverging around 0, edge opacity by prop_nonzero (how often the edge was not zero), an
 * "Interval crosses 0" layer dashing the edges whose 95% interval holds 0, and an edge tooltip of
 * q025, q975 and prop_nonzero, written through graphty-element (the Style panel offers edge
 * tooltips only with the file-styles experiment). The walk rests the real pointer on the middle of
 * an edge to read its interval. The linked interval strip and the stability flags are missing.
 *
 * Data: fixtures/edge-intervals.csv (40 edges over s01..s17; crosses_zero is yes on 17).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W371.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import {
    conditionLayer,
    edgePoint,
    layerCount,
    listenForHovers,
    loadWithRoles,
    looks,
    neverFalls,
    rowsOf,
    tooltip,
} from "../fixtures/process-map-state.mjs";

const ROWS = rowsOf("edge-intervals.csv");
let edge = null;

export default {
    id: "W371",
    name: "Edge Accuracy, Centrality Stability and Difference Tests",
    data: "fixtures/edge-intervals.csv (From item_a, To item_b, Weight estimate; 40 edges over 17 items), undirected",

    async prepare(p) {
        await p.openFile("edge-intervals.csv");
        await loadWithRoles(p, {
            edges: "edge-intervals.csv",
            edge: { source: "item_a", target: "item_b", weight: "estimate" },
            directed: false,
        });
        await bindStyle(p, "edge.color", "estimate", { midpoint: 0 });
        await bindStyle(p, "edge.opacity", "prop_nonzero");
        await conditionLayer(p, "Interval crosses 0", "edge", "data.crosses_zero == 'yes'", { "edge.style": "dash" });
        await tooltip(p, "edge", ["q025", "q975", "prop_nonzero"]);
        assert.deepEqual(await p.session((s) => s.data.count()), { nodes: 17, edges: 40 });
        await listenForHovers(p);
        edge = await edgePoint(p);
        assert.ok(edge, "an edge's middle can be pointed at");
    },

    async walk(u) {
        await u.step("4. Hover an edge for its interval", async () => {
            await u.page.mouse.move(edge.x - 6, edge.y - 6);
            await u.page.mouse.move(edge.x, edge.y);
        });
    },

    checks: {
        "resting on the edge shows its q025, q975 and prop_nonzero": async (g) => {
            const { heard, record } = await g.session(
                (s, id) => ({ heard: globalThis.heardHovers ?? [], record: s.data.edge(id) }),
                edge.id,
            );
            const hover = heard.find((h) => h.kind === "edge" && h.id === edge.id);
            assert.ok(hover, `${edge.id}: ${JSON.stringify(heard)}`);
            for (const column of ["q025", "q975", "prop_nonzero"])
                assert.ok(
                    String(hover.tooltip).includes(`${column}: ${record[column]}`),
                    `${column} in ${hover.tooltip}`,
                );
        },
        "edge opacity never falls as prop_nonzero rises": async (g) => {
            const opacity = await looks(g, "edge", "edge.opacity");
            const rows = await g.session((s) => s.data.edges().map((e) => [e.id, e.prop_nonzero]));
            neverFalls(
                rows.map(([id, v]) => [v, opacity[id]]),
                "edge opacity by prop_nonzero",
            );
        },
        "the Interval crosses 0 layer dashes the 17 intervals that hold 0": async (g) => {
            assert.equal(
                await layerCount(g, "Interval crosses 0"),
                ROWS.filter((r) => r.crosses_zero === "yes").length,
            );
            const style = await looks(g, "edge", "edge.style");
            const crosses = await g.session((s) => s.data.edges().map((e) => [e.id, e.crosses_zero]));
            for (const [id, c] of crosses)
                assert.equal(style[id] === "dash", c === "yes", `${id}: ${style[id]} (${c})`);
        },
    },

    pending: [
        {
            step: 5,
            action: "Show the edge interval strip linked to the network",
            reason: "uncertainty-encoding missing: no linked strip",
        },
        {
            step: 6,
            action: "Flag indices below the CS threshold",
            reason: "stability-facts missing: no stability facts",
        },
    ],
    knownBugs: [],
};
