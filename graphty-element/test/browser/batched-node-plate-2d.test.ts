/**
 * @file A node a batch draws gets a plate (underlay) round its own outline when a layer gives it one in 2D. The batch
 * leaves the node an anchor with no geometry, and a plate built round that anchor would have no outline to grow, so
 * nothing would be drawn beneath the node. Measured from the plate's mesh: it has vertices and spans the node.
 */

import "../../src/graphty-element";

import { type InstancedMesh, VertexBuffer } from "@babylonjs/core";
import { afterEach, assert, describe, it } from "vitest";

import { operationQueueOf } from "../../src/Graph";
import { nodeInternals } from "../../src/Node";

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

describe("a batched node given a plate in 2D", () => {
    it("is built round the node's shape, not its empty anchor", async () => {
        const element = document.createElement("graphty-element");
        element.style.display = "block";
        element.style.width = "400px";
        element.style.height = "300px";
        document.body.appendChild(element);
        cleanups.push(() => {
            element.remove();
        });
        await element.updateComplete;
        const { graph } = element;
        graph.setRenderPath("batched");
        await element.setViewMode("2d");
        await element.session.styles.add({
            name: "sphere",
            target: "node",
            selector: { match: "everything" },
            set: { "node.shape": "sphere", "node.size": 2 },
        } as never);
        await element.session.data.addNodes([{ id: "a", position: { x: 0, y: 0, z: 0 } }]);
        await graph.setLayout("fixed", { dim: 3 });
        await operationQueueOf(graph).waitForCompletion();
        await element.waitForStableFrame();
        assert.isAbove(graph.rowCounts.batchedNodes, 0, "the node is drawn by a batch");

        // the plate is built while the node is still the batch's anchor
        await element.session.styles.add({
            name: "plate",
            target: "node",
            selector: { match: "everything" },
            set: { "node.underlayColor": "#ff0000", "node.underlayOpacity": 1, "node.underlayPadding": 0.2 },
        } as never);
        await operationQueueOf(graph).waitForCompletion();
        await element.waitForStableFrame();

        const node = graph.getNode("a");
        assert.isDefined(node);
        const plate = nodeInternals.drawn(node).underlay as InstancedMesh | null;
        assert.isNotNull(plate, "the node has a plate");
        const positions = plate.sourceMesh.getVerticesData(VertexBuffer.PositionKind) ?? [];
        assert.isAbove(positions.length, 0, "the plate has geometry");
        plate.computeWorldMatrix(true);
        const { extendSizeWorld } = plate.getBoundingInfo().boundingBox;
        assert.isAbove(extendSizeWorld.x * 2, 1, "the plate spans the node");
    });
});
