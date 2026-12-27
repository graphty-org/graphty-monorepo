/**
 * W322 From 3D to a Deliverable (Connectomics): twelve brain regions placed by their x, y, z columns
 * (Keep positions, in 3D), colored by module, edges widthed by weight, two saved cameras and a tour
 * through them. The walk shows the legend; the checks read the figure's state and that it survives
 * a project save. A matrix heatmap and connectogram are missing in the app.
 *
 * Data: fixtures/connectome.graphml (r01..r12 in modules A, B, C; three 4-rings at weight 0.8 and
 * three links between modules at 0.2; 15 edges).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W322.
 */
import assert from "node:assert/strict";

import { legendNames, showLegend } from "../prepare-analysis.mjs";
import { bindStyle } from "../prepare-data.mjs";

export default {
    id: "W322",
    name: "From 3D to a Deliverable (Connectomics)",
    data: "fixtures/connectome.graphml (12 regions, 15 weighted edges; node x, y, z, module)",

    async prepare(p) {
        await p.openFile("connectome.graphml");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [12, 15]);
        await p.session(async (s) => {
            // declare-a-field-role X / Y / Z, then Keep positions, then 3D
            for (const axis of ["x", "y", "z"]) await s.data.setRole({ kind: "node", name: axis }, axis);
            await s.layout.set("fixed");
            await s.layout.settle();
            await s.layout.setDimension("3d");
        });
        await bindStyle(p, "node.color", "module");
        await bindStyle(p, "edge.width", "weight");
        await p.session(async (s) => {
            await s.views.save([{ name: "Lateral" }, { name: "Top" }]);
            await s.tours.save([{ name: "Rotate", tour: { stops: [{ view: "Lateral" }, { view: "Top" }] } }]);
        });
    },

    async walk(u) {
        await u.step("6. Show the legend", () => showLegend(u));
    },

    checks: {
        "the legend shows modules A, B, C and the weight width, as graphty-element's legend lists them": async (g) => {
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => ({ channel: b.channel, values: b.swatches.map((w) => String(w.value)) })),
            );
            assert.deepEqual(blocks.find((b) => b.channel === "node.color")?.values.sort(), ["A", "B", "C"]);
            assert.ok(
                blocks.some((b) => b.channel === "edge.width"),
                JSON.stringify(blocks),
            );
            await legendNames(g, ["A", "B", "C", "weight"]);
        },
        "positions equal the x, y, z columns, at one scale": async (g) => {
            const rows = await g.session((s) =>
                s.data.nodes().map((n) => [n.id, [n.x, n.y, n.z], s.positions.get(n.id)]),
            );
            // Keep positions draws the columns at one scale (shared/apply-a-layout.mjs, "Keep positions")
            const scale = rows.find(([id]) => id === "r02")[2].x / 10;
            assert.ok(scale > 0, "r02 (x 10) is to the right of r01 (x 0)");
            for (const [id, xyz, at] of rows)
                [at.x, at.y, at.z].forEach((v, i) =>
                    assert.ok(Math.abs(v - xyz[i] * scale) <= scale * 0.01, `${id} axis ${i}`),
                );
        },
        "the graph is drawn in 3D": async (g) => assert.equal(await g.session((s) => s.layout.dimension), "3d"),
        "three module colors": async (g) => {
            const rows = await g.session((s) =>
                s.data.nodes().map((n) => [n.module, s.styles.explain({ node: n.id }).merged["node.color"]?.hex]),
            );
            const byModule = new Map(rows);
            for (const [module, color] of rows) assert.equal(color, byModule.get(module), module);
            assert.equal(new Set(byModule.values()).size, 3);
        },
        "within-module edges are wider than between-module ones": async (g) => {
            const rows = await g.session((s) =>
                s.data.edges().map((e) => [e.weight, s.styles.explain({ edge: e.id }).merged["edge.width"]]),
            );
            const within = rows.filter((r) => r[0] === 0.8).map((r) => r[1]);
            const between = rows.filter((r) => r[0] === 0.2).map((r) => r[1]);
            assert.deepEqual([within.length, between.length], [12, 3]);
            assert.ok(Math.min(...within) > Math.max(...between), JSON.stringify(rows));
        },
        "both views and the 'Rotate' tour survive a project save": async (g) => {
            const saved = await g.session(async (s) => (await s.project.save({ format: 1 })).text);
            for (const name of ["Lateral", "Top", "Rotate"]) assert.ok(saved.includes(`"${name}"`), name);
        },
    },

    pending: [
        {
            step: 10,
            action: "Matrix heatmap ordered by module, and connectogram",
            reason: "matrix-view (missing): no matrix view",
        },
    ],
    knownBugs: [],
};
