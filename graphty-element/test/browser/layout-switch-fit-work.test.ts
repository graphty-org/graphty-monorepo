/**
 * @file The fit a layout switch takes settles almost every curve point with a comparison or two, at any size
 * (issue #11330).
 *
 * Switching a 10,000-node graph of curved edges to a circle hands the fit about 1,300,000 curve points. Each was
 * searched for in the polygon of the outline, about 80 ms of the switch; the polygon is now cut into slices, and only
 * a point too near the outline for its slice's range gets the search.
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { centeringWork, type OrbitCameraController } from "../../src/cameras/OrbitCameraController";
import { operationQueueOf } from "../../src/Graph";
import { framingBox } from "../../src/managers/UpdateManager";

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * A ring of `count` nodes on the objects path, each joined to its next and to the one 7 along by a curved edge, laid
 * out in a 3D circle.
 * @param count - How many nodes.
 * @returns The element.
 */
async function circle(count: number): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.style.display = "block";
    element.style.width = "400px";
    element.style.height = "300px";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await operationQueueOf(element.graph).waitForCompletion();
    element.graph.setRenderPath("objects");
    await element.session.styles.add({
        name: "curved",
        target: "edge",
        selector: { match: "everything" },
        set: { "edge.curvature": true },
    } as never);
    await element.session.data.addNodes(Array.from({ length: count }, (_, id) => ({ id })));
    await element.session.data.addEdges(
        Array.from({ length: count }, (_, id) => [
            { src: id, dst: (id + 1) % count },
            { src: id, dst: (id + 7) % count },
        ]).flat(),
    );
    await element.graph.setLayout("circular", { dim: 3 });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    return element;
}

describe("the fit of a circle of curves (issue #11330)", () => {
    it("searches the outline for almost no curve point at 1,000 and 4,000 nodes", async () => {
        for (const count of [1000, 4000]) {
            const element = await circle(count);
            const { graph } = element;
            const layout = graph.getLayoutManager();
            const camera = graph.camera.getActiveController() as unknown as OrbitCameraController;
            const box = framingBox(layout.nodes, layout.edges, undefined, graph.getUpdateManager().columnFraming());
            assert.isDefined(box);
            const points = (box.points?.length ?? 0) / 3;
            assert.isAbove(points, 100 * count, "the curves' points are handed to the fit");

            centeringWork.walked = 0;
            centeringWork.searched = 0;
            camera.zoomToBoundingBox(box.min, box.max, box.spots, false, box.points);
            assert.isAtLeast(centeringWork.walked, points, `the fit walked the points at ${String(count)} nodes`);
            assert.isAtMost(
                centeringWork.searched,
                points / 100,
                `points searched for in the outline at ${String(count)} nodes, of ${String(points)}`,
            );
            element.remove();
        }
    });
});
