/**
 * A node with a pie and stripes at once: the slices are drawn one depth step over the bands, never level with them, so
 * the two never fight for the same pixels (a pie over stripes shimmered in the Style panel, tmp/style-data-walk/19b).
 */
import { VertexBuffer } from "@babylonjs/core";
import { afterEach, assert, describe, test } from "vitest";

import { Graph, operationQueueOf } from "../../src/Graph";
import { asData, styleEveryNode } from "../helpers/testSetup";

let container: HTMLElement | undefined;
let graph: Graph | undefined;

afterEach(() => {
    graph?.dispose();
    container?.remove();
    graph = undefined;
    container = undefined;
});

describe("a node's pie over its stripes", () => {
    test("draws every slice nearer the camera than every band", async () => {
        container = document.createElement("div");
        container.style.width = "800px";
        container.style.height = "600px";
        document.body.append(container);
        graph = new Graph(container);
        await graph.init();
        await graph.setViewMode("2d");
        await graph.setLayout("fixed", { dim: 2 });
        await graph.addNode(asData({ id: "P", position: { x: 0, y: 0, z: 0 } }));
        await styleEveryNode(graph, {
            "node.stripeColors": "#0000ff #00ff00",
            "node.pieColors": "#ff0000 #ffff00",
        });
        await operationQueueOf(graph).waitForCompletion();
        await graph.waitForStableFrame();
        const node = graph.getDataManager().nodes.get("P");
        assert(node, "the node is drawn");
        const mesh = node.mesh
            .getChildMeshes()
            .map((m) => ("sourceMesh" in m ? (m as { sourceMesh: typeof m }).sourceMesh : m))
            .find((m) => m.name === "node-decoration");
        assert(mesh, "the colored pieces are drawn");
        const positions = mesh.getVerticesData(VertexBuffer.PositionKind) ?? [];
        const colors = mesh.getVerticesData(VertexBuffer.ColorKind) ?? [];
        const depths = { slice: [] as number[], band: [] as number[] };
        for (let at = 0; at < positions.length / 3; at++) {
            const [r, g, b] = [colors[at * 4], colors[at * 4 + 1], colors[at * 4 + 2]];
            // Red and yellow are the pie's, blue and green the stripes'.
            if (r > 0.9) {
                depths.slice.push(positions[at * 3 + 2]);
            } else if (b > 0.9 || (g > 0.9 && r < 0.1)) {
                depths.band.push(positions[at * 3 + 2]);
            }
        }
        assert.isNotEmpty(depths.slice, "slices");
        assert.isNotEmpty(depths.band, "bands");
        // The face looks down -z at the 2D camera: nearer is less.
        assert.isBelow(Math.max(...depths.slice), Math.min(...depths.band), "every slice over every band");
    });
});
