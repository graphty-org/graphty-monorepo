/**
 * @file A camera view frames a row drawn with no `Node` (renderPath "batched") by the box it is drawn in, as it frames
 * the same node drawn as an object (issue #10875). It used to box each such row as a cube of its widest half, so a
 * flat shape framed taller through a camera view than through zoom-to-fit.
 */

import "../../src/graphty-element";

import { afterAll, afterEach, assert, describe, it } from "vitest";

import { type CameraViewInput, clearRegisteredCamerasForTesting, registerCameraView } from "../../extend";
import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";

const NODES = [
    { id: "a", position: { x: -100, y: 0, z: 0 } },
    { id: "b", position: { x: 100, y: 0, z: 0 } },
];

const seen: CameraViewInput[] = [];

registerCameraView({
    descriptor: {
        id: "acme-row-box",
        plainName: "Look",
        description: "Looks at the middle of the box from straight ahead.",
        modes: ["3d"],
        options: [],
    },
    compute(input) {
        seen.push(input);
        const { center, maxDimension } = input.bounds;
        return {
            type: "arcRotate",
            target: { ...center },
            position: { x: center.x, y: center.y, z: center.z - maxDimension * 2 },
        };
    },
});

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

afterAll(() => {
    clearRegisteredCamerasForTesting();
});

/**
 * The box a registered camera view is handed for two big flat nodes, on one render path.
 * @param path - The render path.
 * @returns The box.
 */
async function framedOn(path: "objects" | "batched"): Promise<CameraViewInput["bounds"]> {
    const element: Graphty = document.createElement("graphty-element");
    element.renderPath = path;
    element.style.display = "block";
    element.style.width = "480px";
    element.style.height = "360px";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await operationQueueOf(element.graph).waitForCompletion();
    await element.session.styles.add({
        name: "big flat nodes",
        target: "node",
        selector: { match: "everything" },
        set: { "node.size": 40, "node.shape": "torus" },
    });
    await element.session.data.addNodes(NODES);
    await element.graph.setLayout("fixed", { dim: 3 });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();

    seen.length = 0;
    await element.applyCameraView("acme-row-box", { animate: false, extent: "drawn" });
    const input = seen[0];
    assert.isDefined(input);
    return input.bounds;
}

describe("a camera view frames a batched row by its drawn box", () => {
    it("hands a view the same box on batched as on objects, for a flat shape", async () => {
        const objects = await framedOn("objects");
        const batched = await framedOn("batched");

        assert.isBelow(objects.size.y, objects.size.z, "the shape is flat: thinner in y than deep in z");
        for (const axis of ["x", "y", "z"] as const) {
            assert.closeTo(batched.size[axis], objects.size[axis], 0.01, `the box's ${axis} size`);
            assert.closeTo(batched.center[axis], objects.center[axis], 0.01, `the box's ${axis} center`);
        }
    });
});
