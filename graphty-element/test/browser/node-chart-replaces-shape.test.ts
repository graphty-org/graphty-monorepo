/**
 * A chart in place of the node's shape (`node.chartPlace` "replace"): the node's body becomes the chart's box, so
 * nothing of the shape it replaced sticks out from under the chart, and the border, the edges' ends and the chart's
 * own pieces all follow that box. "over", the default, draws the chart over the shape as it always has.
 */
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { afterEach, assert, describe, test } from "vitest";

import type { StaticStyle } from "../../src/catalog/types";
import { type Edge, edgeInternals } from "../../src/Edge";
import { Graph, operationQueueOf } from "../../src/Graph";
import { NodeMesh } from "../../src/meshes/NodeMesh";
import { type Node, nodeInternals } from "../../src/Node";
import { asData, edgeBetween, styleEveryNode } from "../helpers/testSetup";

let container: HTMLElement | undefined;
let graph: Graph | undefined;

afterEach(() => {
    graph?.dispose();
    container?.remove();
    graph = undefined;
    container = undefined;
});

/**
 * Two round nodes with a chart 1.5 times as wide as the node, side by side, joined by an edge.
 * @param set - more of the nodes' style
 * @returns the edge
 */
async function charted(set: StaticStyle): Promise<Edge> {
    container = document.createElement("div");
    container.style.width = "800px";
    container.style.height = "600px";
    document.body.append(container);
    graph = new Graph(container);
    await graph.init();
    await graph.setViewMode("2d");
    await graph.setLayout("fixed", { dim: 2 });
    await graph.addNode(asData({ id: "A", position: { x: 0, y: 0, z: 0 } }));
    await graph.addNode(asData({ id: "B", position: { x: 20, y: 0, z: 0 } }));
    await graph.addEdge(asData({ id: "A:B", source: "A", target: "B" }), { source: "source", target: "target" });
    await styleEveryNode(graph, {
        "node.shape": "ellipse",
        "node.size": 2,
        "node.borderWidth": 0.2,
        "node.chartValues": "1 3",
        "node.chartColors": "#ff0000 #0000ff",
        "node.chartWidth": 1.5,
        "node.chartBackgroundColor": "#ffffff",
        ...set,
    });
    await operationQueueOf(graph).waitForCompletion();
    await graph.waitForStableFrame();
    const edge = edgeBetween(graph, "A", "B");
    assert(edge, "the edge is drawn");
    return edge;
}

/**
 * A mesh's half width and half height in the world, from its world matrix.
 * @param mesh - the mesh
 * @returns the half extents
 */
function worldHalf(mesh: AbstractMesh): { x: number; y: number } {
    mesh.computeWorldMatrix(true);
    const { minimumWorld: lo, maximumWorld: hi } = mesh.getBoundingInfo().boundingBox;
    return { x: (hi.x - lo.x) / 2, y: (hi.y - lo.y) / 2 };
}

/**
 * The box every chart piece covers together, in the node's plane.
 * @param node - the node
 * @returns the box
 */
function chartBox(node: Node): { x0: number; x1: number; y0: number; y1: number } {
    const boxes = node.decorationPieces.map((p) => p.box);
    assert.isNotEmpty(boxes, "the chart is drawn");
    return {
        x0: Math.min(...boxes.map((b) => b.x0)),
        x1: Math.max(...boxes.map((b) => b.x1)),
        y0: Math.min(...boxes.map((b) => b.y0)),
        y1: Math.max(...boxes.map((b) => b.y1)),
    };
}

const per = NodeMesh.extentPerSize({ type: "ellipse" });
// the chart: 1.5 times the node's 2 across, as tall as the node; the circle it replaces is 2 across
const [halfWidth, halfHeight, radius, ring] = [1.5 * per, 1 * per, 1 * per, 0.2 * per];

describe("a chart in place of the node's shape", () => {
    test("makes the node's body the chart's box: no circle, the chart where the fill was", async () => {
        const edge = await charted({ "node.chartPlace": "replace" });
        const node = edge.srcNode;
        const fill = worldHalf(node.mesh);
        assert.approximately(fill.x, halfWidth, 1e-3);
        assert.approximately(fill.y, halfHeight, 1e-3);
        const box = chartBox(node);
        assert.approximately(box.x0, -halfWidth, 1e-6);
        assert.approximately(box.x1, halfWidth, 1e-6);
        assert.approximately(box.y0, -halfHeight, 1e-6);
        assert.approximately(box.y1, halfHeight, 1e-6);
    });

    test("rings the chart's box with the border", async () => {
        const edge = await charted({ "node.chartPlace": "replace" });
        const { border } = nodeInternals.drawn(edge.srcNode);
        assert(border, "the border is drawn");
        const half = worldHalf(border);
        assert.approximately(half.x, halfWidth + ring, 1e-3);
        assert.approximately(half.y, halfHeight + ring, 1e-3);
    });

    test("ends its edges at the chart's box", async () => {
        const edge = await charted({ "node.chartPlace": "replace" });
        const node = edge.srcNode;
        assert.approximately(node.borderReach, ring, 1e-6);
        const leaves = edgeInternals.leaveNode(edge, node, node.mesh.position, edge.dstNode.mesh.position);
        assert.approximately(leaves.x, halfWidth + ring, 1e-3);
    });
});

describe("a chart over the node's shape (the default)", () => {
    test("draws over the circle as before: the fill stays round, the chart's box reaches past it", async () => {
        const edge = await charted({});
        const node = edge.srcNode;
        const fill = worldHalf(node.mesh);
        assert.approximately(fill.x, radius, 1e-3);
        assert.approximately(fill.y, radius, 1e-3);
        const box = chartBox(node);
        assert.approximately(box.x1, halfWidth, 1e-6);
        const leaves = edgeInternals.leaveNode(edge, node, node.mesh.position, edge.dstNode.mesh.position);
        assert.approximately(leaves.x, radius + ring, 1e-3);
    });
});
