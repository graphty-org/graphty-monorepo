/**
 * W3057 Compare Evidence Networks Across Outcomes Side by Side: one outcome's evidence network
 * drawn at fixed treatment positions (the X and Y roles, baked into the project, then kept
 * positions), node size by participants and edge width by studies. Both of the workflow's own
 * steps (small multiples with one scale, a multi-panel export) are pending, so the walk is empty
 * and the checks read the one panel the app can draw today.
 *
 * Data: fixtures/nma-positions.csv (6 treatments with x, y, participants) and
 * fixtures/nma-outcome-a.csv (10 comparisons), built into fixtures/nma-outcome-a.graphty.json by
 * fixtures/build-law-genealogy-evidence-projects.mjs; fixtures/nma-outcome-b.csv (outcome B, without
 * A-D) is the file a reader would replace it with for the second panel.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-16.json, W3057.
 */
import assert from "node:assert/strict";

import { bindStyle, csvRows } from "../prepare-data.mjs";

const POSITIONS = csvRows("nma-positions.csv");

export default {
    id: "W3057",
    name: "Compare Evidence Networks Across Outcomes Side by Side",
    data: "fixtures/nma-outcome-a.graphty.json: 6 treatments at fixed x, y and outcome A's 10 comparisons",

    async prepare(p) {
        await p.openProject("nma-outcome-a.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [6, 10]);
        await p.session(async (s) => {
            await s.layout.set("fixed");
            await s.layout.settle();
        });
        await bindStyle(p, "node.size", "participants");
        await bindStyle(p, "edge.width", "studies");
    },

    // both of the workflow's own steps are pending
    async walk() {},

    checks: {
        "every treatment sits at its x and y, up to one scale": async (g) => {
            const at = await g.session((s) =>
                Object.fromEntries(s.data.nodes().map((n) => [n.id, s.positions.get(n.id)])),
            );
            const [p, a, b] = ["P", "A", "B"].map((id) => POSITIONS.find((r) => r.id === id));
            const sx = (at.A.x - at.P.x) / (a.x - p.x);
            const sy = (at.B.y - at.P.y) / (b.y - p.y);
            assert.ok(Math.abs(sx) > 0 && Math.abs(Math.abs(sx) - Math.abs(sy)) < 1e-3 * Math.abs(sx), "one scale");
            for (const r of POSITIONS) {
                assert.ok(Math.abs(at.P.x + (r.x - p.x) * sx - at[r.id].x) < 1e-3 * Math.abs(sx * 100), `${r.id} x`);
                assert.ok(Math.abs(at.P.y + (r.y - p.y) * sy - at[r.id].y) < 1e-3 * Math.abs(sy * 100), `${r.id} y`);
            }
        },
        "node size is bound to participants and edge width to studies": async (g) => {
            const encode = await g.session((s) =>
                Object.fromEntries(
                    s.styles
                        .list()
                        .filter((l) => l.name === "Everything")
                        .map((l) => [l.target, JSON.stringify(l.encode ?? {})]),
                ),
            );
            assert.match(encode.node, /"node\.size".*participants/);
            assert.match(encode.edge, /"edge\.width".*studies/);
        },
    },

    pending: [
        {
            step: 1,
            action: "Show the outcome networks as small multiples with one scale",
            reason: "pending shared step compare-networks-side-by-side (missing)",
        },
        {
            step: 2,
            action: "Export one multi-panel figure with one legend",
            reason: "missing: export is one image of one network",
        },
    ],
    knownBugs: [],
};
