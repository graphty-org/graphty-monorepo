/**
 * @file The fit hands on only the curve points that can lie on the outline the camera sees, and frames exactly as it
 * does with all of them (issue #11330).
 *
 * On a flat circle of curved edges almost no curve point lies inside the hull of the nodes in space, so the framing
 * walk kept them all: a 10,000-node graph handed the fit about 1,370,000 points. Seen from the camera, almost all
 * lie inside the outline of the nodes, and only what reaches out of it can move a fit.
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import {
    centeringWork,
    type OrbitCameraController,
    outlinePointPruning,
} from "../../src/cameras/OrbitCameraController";
import { operationQueueOf } from "../../src/Graph";
import { framingBox } from "../../src/managers/UpdateManager";

const cleanups: (() => void)[] = [];

afterEach(() => {
    outlinePointPruning.enabled = true;
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * A ring of 120 nodes, each joined to its next and to the one 7 along by a curved edge.
 * @returns The element.
 */
async function mounted(): Promise<Graphty> {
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
    await element.session.styles.add({
        name: "curved",
        target: "edge",
        selector: { match: "everything" },
        set: { "edge.curvature": true },
    } as never);
    const count = 120;
    await element.session.data.addNodes(Array.from({ length: count }, (_, id) => ({ id })));
    await element.session.data.addEdges(
        Array.from({ length: count }, (_, id) => [
            { src: id, dst: (id + 1) % count },
            { src: id, dst: (id + 7) % count },
        ]).flat(),
    );
    return element;
}

describe("the fit drops the curve points inside the outline it sees (issue #11330)", () => {
    it.each([
        ["circular", { dim: 3 }],
        ["grid", {}],
        ["ngraph", { dim: 3, seed: 7 }],
    ] as const)("frames a %s layout the same as with every point", async (type, options) => {
        const element = await mounted();
        const { graph } = element;
        await graph.setLayout(type, options);
        await operationQueueOf(graph).waitForCompletion();
        await element.waitForStableFrame();
        const layout = graph.getLayoutManager();
        const camera = graph.camera.getActiveController() as unknown as OrbitCameraController;
        const box = framingBox(layout.nodes, layout.edges, undefined, graph.getUpdateManager().columnFraming());
        assert.isDefined(box);
        const points = box.points ?? [];
        assert.isAbove(points.length, 0, "the curves reach out of the nodes' hull");
        const fit = (prune: boolean): { framed: number[]; walked: number } => {
            outlinePointPruning.enabled = prune;
            const before = centeringWork.walked;
            camera.zoomToBoundingBox(box.min, box.max, box.spots, false, points);
            return {
                framed: [
                    ...camera.pivot.position.asArray(),
                    camera.cameraDistance,
                    ...camera.camera.position.asArray(),
                ],
                walked: centeringWork.walked - before,
            };
        };

        const all = fit(false);
        const pruned = fit(true);
        assert.deepEqual(pruned.framed, all.framed);
        assert.isBelow(pruned.walked, all.walked, "the centering walks fewer blocks");
    });
});
