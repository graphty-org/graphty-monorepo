/**
 * @file A label hidden for its node's size on screen (`minNodeScreenSize`) and shown by a zoom is drawn from a texture
 * fitted to its size on screen in that zoom, the same as a label made at that zoom (issue #10737).
 *
 * The texture sweep checks every label once after the camera moves, before the frame is drawn. A label hidden for
 * its size was skipped as hidden, and the per-frame switch that shows it ran after the sweep in the same frame, so
 * it was shown with the texture fitted to the earlier zoom (blurry when zoomed in) and never checked again until
 * the camera moved once more.
 */

import { afterEach, assert, beforeEach, describe, it } from "vitest";

import { Graph, operationQueueOf } from "../../src/Graph";
import { renderPathDefault } from "../../src/meshes/NodeBatch";
import { readFrame } from "../helpers/paint-assertions";

describe("a label shown by a zoom", () => {
    let container: HTMLElement;
    let graph: Graph;

    beforeEach(async () => {
        container = document.createElement("div");
        container.style.width = "480px";
        container.style.height = "360px";
        document.body.appendChild(container);
        graph = new Graph(container);
        await graph.init();
        await graph.addNodes([
            { id: "a", position: { x: -4, y: 0, z: 0 } },
            { id: "b", position: { x: 4, y: 0, z: 0 } },
        ]);
        await graph.setLayout("fixed");
        await operationQueueOf(graph).waitForCompletion();
    });

    afterEach(() => {
        graph.dispose();
        container.remove();
    });

    /**
     * Put the camera at a distance from its target, along the line it looks down.
     * @param distance - The distance.
     */
    async function cameraAt(distance: number): Promise<void> {
        const { position, target } = graph.getCameraState();
        assert.exists(position);
        assert.exists(target);
        const dx = position.x - target.x;
        const dy = position.y - target.y;
        const dz = position.z - target.z;
        const k = distance / Math.hypot(dx, dy, dz);
        await graph.setCameraState({
            position: { x: target.x + dx * k, y: target.y + dy * k, z: target.z + dz * k },
            target,
        });
        await graph.waitForStableFrame();
    }

    it("is drawn the same as a label made at that zoom", async () => {
        const labels = {
            name: "labels",
            target: "node",
            selector: { match: "everything" },
            set: { "node.label": "Ab", "node.labelStyle": { location: "top", minNodeScreenSize: 40 } },
        } as const;
        await cameraAt(200);
        const layer = await graph.getSession().styles.add(labels);
        await graph.waitForStableFrame();
        const hidden = graph.getNodes().map((node) => node.label?.labelMesh?.visibility);
        assert.deepStrictEqual(hidden, [0, 0], "both labels are hidden for their nodes' size");

        await cameraAt(12);
        const shown = graph.getNodes().map((node) => node.label?.labelMesh?.visibility);
        assert.deepStrictEqual(shown, [1, 1], "the zoom shows both");
        if (renderPathDefault.value === "batched") {
            assert.equal(graph.rowCounts.batchedNodes, 2, "both nodes are still drawn by a batch");
        }
        const zoomed = await readFrame(graph);

        await graph.getSession().styles.remove(layer.id);
        await graph.waitForStableFrame();
        await graph.getSession().styles.add(labels);
        const fresh = await readFrame(graph);
        let differ = 0;
        for (let i = 0; i < zoomed.pixels.length; i += 4) {
            if (
                zoomed.pixels[i] !== fresh.pixels[i] ||
                zoomed.pixels[i + 1] !== fresh.pixels[i + 1] ||
                zoomed.pixels[i + 2] !== fresh.pixels[i + 2]
            ) {
                differ++;
            }
        }
        assert.strictEqual(differ, 0, "pixels that differ from the labels made at this zoom");
    });
});
