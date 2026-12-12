/**
 * @file `edge.route` "bundled" draws its bundle on both render paths, in 2D and 3D (issue #11987): on six near-parallel
 * edges, writing "bundled" over "straight" changes the picture. On the batched path a plain edge is drawn as a row line,
 * which is always straight, so a bundled edge must be left to an edge object that follows its bundle.
 */
import { afterEach, assert, describe, it } from "vitest";

import type { Graph } from "../../src/Graph";
import { measurePaint, mountProbeGraph, PIXEL_CHANGE } from "../helpers/channel-paints";

for (const renderPath of ["objects", "batched"] as const) {
    for (const view of ["2d", "3d"] as const) {
        describe(`edge.route "bundled" on the ${renderPath} path in ${view}`, () => {
            let container: HTMLElement | undefined;
            let graph: Graph | undefined;

            afterEach(() => {
                graph?.dispose();
                container?.remove();
            });

            it("draws the edges differently from straight", async () => {
                const mounted = await mountProbeGraph(view, renderPath, true);
                ({ container, graph } = mounted);
                const measure = await measurePaint(graph, mounted.session, "edge", "edge.route", "bundled", {
                    "edge.route": "straight",
                });
                assert.isAbove(measure.changed, PIXEL_CHANGE, `pixels changed: ${String(measure.changed)}`);
            });
        });
    }
}
