/**
 * W383 Print-Quality Flow Map in QGIS or ArcGIS: a print flow map of 12 places with color, width
 * and opacity all by count and curved flow lines. The walk shows the legend, then exports the
 * map's style as a style file for the next dataset (Export, Styles), caught as the browser's
 * download. Net and gross flows, a title and source note on the figure and SVG or PDF export are
 * missing.
 *
 * The download is saved under tmp/workflow-acceptance/downloads/W383/.
 *
 * Data: fixtures/od-flows.csv (From from, To to, Weight trips) with the design studio's
 * pantries.csv (Key id), directed, unknown ends left out.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W383.
 */
import assert from "node:assert/strict";

import { bindStyle, hideSelfLoops } from "../prepare-data.mjs";
import { declareLocation, mapLayout } from "../prepare-analysis.mjs";
import { looks } from "../fixtures/process-map-state.mjs";
import {
    binding,
    exportStyles,
    layoutNow,
    legendByKey,
    legendLists,
    openFlows,
    styleDownload,
    unplaced,
} from "../fixtures/survey-flow-genetics-state.mjs";

export default {
    id: "W383",
    name: "Print-Quality Flow Map in QGIS or ArcGIS",
    data: "fixtures/od-flows.csv (From from, To to, Weight trips) with design/ui/studio/tool/files/pantries.csv (Key id), directed, unknown ends left out: 12 places, 18 flows",

    async prepare(p) {
        await openFlows(p, false);
        await hideSelfLoops(p, "No self-flows");
        await declareLocation(p);
        await mapLayout(p);
        await bindStyle(p, "edge.color", "trips");
        await bindStyle(p, "edge.width", "trips");
        await bindStyle(p, "edge.opacity", "trips");
        await p.session(async (s) => {
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
            await s.styles.update(own.id, { set: { ...own.set, "edge.curvature": true } });
        });
    },

    async walk(u) {
        await u.step("2. Show the legend (L)", () => legendByKey(u));
        await u.step("5. Export the flow map's style as a style file for the next dataset", () =>
            exportStyles(u, "W383"),
        );
    },

    checks: {
        "the Legend lists the trips color and width scales": async (g) =>
            legendLists(
                g,
                [],
                [
                    ["edge.color", "trips"],
                    ["edge.width", "trips"],
                ],
            ),
        "the style file's layers are the project's, with the trips bindings on color, width and opacity": async (g) => {
            const { name, style } = styleDownload("W383");
            assert.match(name, /\.style\.json$/);
            // graphty-element's own base layers (Node defaults, Edge defaults) are in every session,
            // not the project's, and a style file leaves them out: they are told apart by their source
            const names = await g.session((s) =>
                s.styles
                    .list()
                    .filter((l) => l.source?.by !== "element")
                    .map((l) => l.name),
            );
            assert.deepEqual(
                style.layers.map((l) => l.name),
                names,
            );
            const edges = style.layers.find((l) => l.name === "Everything" && l.target === "edge");
            for (const c of ["edge.color", "edge.width", "edge.opacity"])
                assert.match(JSON.stringify(edges.encode?.[c]), /trips/, c);
        },
        "color, width and opacity all bind trips, and every flow curves": async (g) => {
            for (const c of ["edge.color", "edge.width", "edge.opacity"])
                assert.match(JSON.stringify((await binding(g, c))?.by), /trips/, c);
            assert.ok(Object.values(await looks(g, "edge", "edge.curvature")).every((v) => v === true));
        },
        "the map placed every place and the edges are directed": async (g) => {
            assert.equal((await layoutNow(g)).id, "location-map");
            assert.deepEqual(await unplaced(g), []);
            assert.equal(await g.session((s) => s.config.data.directed), true);
        },
    },

    pending: [
        {
            step: 1,
            action: "Compute net and gross flow per place and per pair",
            reason: "flow-arithmetic (missing): no weighted in, out, net or gross flow",
        },
        {
            step: 3,
            action: "Add a title and source note to the figure",
            reason: "annotation (missing): no text, arrows or callouts drawn on the canvas",
        },
        {
            step: 4,
            action: "Export the figure as SVG or PDF for the manuscript",
            reason: "export-image (element-only): graphty-element can write SVG and PDF, the app exports PNG only",
        },
    ],
    knownBugs: [],
};
