/**
 * W2066 Spatial Neighbor Graph and Cell-Type Neighborhoods over a Tissue Image: 600 cells of two
 * tissue sections placed at their measured x and y (the X and Y roles, kept positions) and colored
 * by cell type, all prepared through graphty-element; the walk shows the legend for the figure.
 * The tissue image underneath, the spatial neighbor graph, cell-type pair statistics,
 * neighborhood clustering and selecting a region of the tissue are pending.
 *
 * Data: fixtures/tissue-cells.csv (600 cells, five types, sections S1 and S2, no edges; from
 * fixtures/make-law-genealogy-evidence-files.mjs), built into fixtures/tissue-cells.graphty.json by
 * fixtures/build-law-genealogy-evidence-projects.mjs.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-16.json, W2066.
 */
import assert from "node:assert/strict";

import { legendNames } from "../prepare-analysis.mjs";
import { bindStyle, csvRows, legendShows } from "../prepare-data.mjs";
import { legend } from "../steps.mjs";

const CELLS = csvRows("tissue-cells.csv");
const TYPES = ["T cell", "B cell", "Macrophage", "Tumor", "Stromal"];

export default {
    id: "W2066",
    name: "Spatial Neighbor Graph and Cell-Type Neighborhoods over a Tissue Image",
    data: "fixtures/tissue-cells.graphty.json: 600 cells with x, y, cell_type, section and marker_cd3, no edges",

    async prepare(p) {
        await p.openProject("tissue-cells.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [600, 0]);
        await p.session(async (s) => {
            await s.data.setRole({ kind: "node", name: "x" }, "x");
            await s.data.setRole({ kind: "node", name: "y" }, "y");
            await s.layout.set("fixed");
            await s.layout.settle();
        });
        await bindStyle(p, "node.color", "cell_type");
    },

    async walk(u) {
        await u.step("6. Show the legend for the figure", () => legend(u));
    },

    checks: {
        "the key card lists the five cell types": async (g) => {
            await legendShows(g, [["node.color", "cell_type"]]);
            await legendNames(g, TYPES);
        },
        "every cell sits at its x and y, up to one scale": async (g) => {
            const at = await g.session((s) =>
                Object.fromEntries(s.data.nodes().map((n) => [n.id, s.positions.get(n.id)])),
            );
            assert.equal(Object.keys(at).length, 600);
            // the drawing's offset and scale from two far-apart cells, then every cell checked against them
            const [a, b] = [
                CELLS[0],
                CELLS.reduce((far, c) => (Math.abs(c.x - CELLS[0].x) > Math.abs(far.x - CELLS[0].x) ? c : far)),
            ];
            const [c, d] = [
                CELLS[0],
                CELLS.reduce((far, e) => (Math.abs(e.y - CELLS[0].y) > Math.abs(far.y - CELLS[0].y) ? e : far)),
            ];
            const sx = (at[b.id].x - at[a.id].x) / (b.x - a.x);
            const sy = (at[d.id].y - at[c.id].y) / (d.y - c.y);
            assert.ok(sx !== 0 && sy !== 0, "the cells are spread out");
            for (const cell of CELLS) {
                assert.ok(
                    Math.abs(at[a.id].x + (cell.x - a.x) * sx - at[cell.id].x) < 1e-3 * Math.abs(sx * 1000),
                    `${cell.id} x`,
                );
                assert.ok(
                    Math.abs(at[c.id].y + (cell.y - c.y) * sy - at[cell.id].y) < 1e-3 * Math.abs(sy * 1000),
                    `${cell.id} y`,
                );
            }
            assert.ok(Math.abs(Math.abs(sx) - Math.abs(sy)) < 1e-3 * Math.abs(sx), "x and y share one scale");
        },
        "node color is bound to cell_type on the Everything layer": async (g) => {
            const encode = await g.session(
                (s) => s.styles.list().find((l) => l.name === "Everything" && l.target === "node").encode,
            );
            assert.match(JSON.stringify(encode["node.color"]), /cell_type/);
        },
    },

    pending: [
        {
            step: 1,
            action: "Put the section's tissue image underneath in the same coordinate frame",
            reason: "missing capability raster-image-underlay",
        },
        {
            step: 2,
            action: "Build the spatial neighbor graph per section (Delaunay with a maximum length, kNN or radius)",
            reason: "missing capability spatial-neighbor-graph",
        },
        {
            step: 3,
            action: "Count edges for every cell-type pair against seeded label permutations and read a z-score heat map",
            reason: "missing capability label-pair-enrichment",
        },
        {
            step: 4,
            action: "Compute each cell's neighborhood composition and cluster the profiles into cellular neighborhoods",
            reason: "missing capability neighborhood-composition-clustering",
        },
        {
            step: 5,
            action: "Select the cells in one region of the tissue",
            reason: "element-only: select-a-map-area (box and lasso selection are never turned on in the app)",
        },
    ],
    knownBugs: [],
};
