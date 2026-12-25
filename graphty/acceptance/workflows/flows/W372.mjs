/**
 * W372 Comparing Psychological Networks Across Groups or Time Points: group A's network on the
 * positions both groups share, ready to sit beside group B's. Prepared: the item table with x / y
 * (the X and Y roles, drawn at those positions) and group A's weights, edge width by weight
 * against a maximum fixed over both groups' files, and a "Different" layer marking the 6 edges
 * whose group difference test is under 0.05 in black dashes. Side-by-side panels with synced zoom
 * are missing.
 *
 * Data: fixtures/symptom-items-xy.csv (s01..s15 with x, y) and fixtures/symptom-weights-a.csv
 * (105 pairs with diff_p); fixtures/symptom-weights-b.csv is group B, read only for the shared
 * maximum.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W372.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import { conditionLayer, layerCount, loadWithRoles, rowsOf } from "../fixtures/process-map-state.mjs";

// x and y are the last two fields: rowsOf splits on every comma, so a quoted item_text holding one
// ("Feeling down, depressed or hopeless") shifts the later columns' names
const XY = Object.fromEntries(
    rowsOf("symptom-items-xy.csv").map((r) => [r.id, Object.values(r).slice(-2).map(Number)]),
);
const MAX = Math.max(
    ...["symptom-weights-a.csv", "symptom-weights-b.csv"].flatMap((f) =>
        rowsOf(f).map((r) => Math.abs(Number(r.weight))),
    ),
);

export default {
    id: "W372",
    name: "Comparing Psychological Networks Across Groups or Time Points",
    data: "fixtures/symptom-items-xy.csv (Key id, X x, Y y) and fixtures/symptom-weights-a.csv (From item_a, To item_b, Weight weight), undirected",

    async prepare(p) {
        await p.openFile("symptom-weights-a.csv");
        await loadWithRoles(p, {
            nodes: "symptom-items-xy.csv",
            edges: "symptom-weights-a.csv",
            node: { key: "id" },
            edge: { source: "item_a", target: "item_b", weight: "weight" },
            directed: false,
            positions: { x: "x", y: "y" },
        });
        await bindStyle(p, "edge.width", "weight", { domain: [0, MAX] });
        await conditionLayer(p, "Different", "edge", "data.diff_p < `0.05`", {
            "edge.color": "#000000",
            "edge.style": "dash",
        });
    },

    async walk() {},

    checks: {
        "the items sit at the x / y both groups share": async (g) => {
            const at = await g.session((s) =>
                Object.fromEntries(
                    s.data.nodes().map((n) => [n.id, [s.positions.get(n.id).x, s.positions.get(n.id).y]]),
                ),
            );
            // positions are held as 32-bit floats, so 91.4 reads back as Math.fround(91.4)
            for (const [id, [x, y]] of Object.entries(XY))
                assert.deepEqual(at[id], [Math.fround(x), Math.fround(y)], `${id}: ${at[id]} vs ${[x, y]}`);
            assert.equal(await g.session((s) => s.layout.id), "fixed");
        },
        "the Different layer marks the 6 edges with diff_p under 0.05": async (g) =>
            assert.equal(await layerCount(g, "Different"), 6),
        "edge width reads weight against the maximum of both groups": async (g) => {
            const binding = await g.session(
                (s) => s.styles.list().find((l) => l.name === "Everything" && l.target === "edge").encode["edge.width"],
            );
            assert.deepEqual(binding.domain, [0, MAX]);
        },
    },

    pending: [
        {
            step: 4,
            action: "Show side by side with synced zoom",
            reason: "shared step compare-networks-side-by-side is pending: no side-by-side view",
        },
    ],
    knownBugs: [],
};
