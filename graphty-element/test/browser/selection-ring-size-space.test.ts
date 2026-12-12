/**
 * @file The ring that marks a selected node (`node.outerBorder*`) stands the same width past the node's border
 * whatever `node.sizeSpace` the node is drawn in, and follows a screen-pixel border a zoom rebuilds (issue #10617).
 * The selection halo these cases were first found on (#10404, #10496) is gone; the ring draws the selection now.
 *
 * Measured on mesh geometry: the ring's, the border's and the fill's world bounding boxes. The size-space cases are
 * drawn in 2D, where those boxes are the drawing: in a perspective view a solid's ring is drawn in by the perspective
 * of its back face (NodeMesh.followView), so a node shrunk to its size on screen, seen with less perspective, has a
 * ring a little wider against it in world units, and the same on screen.
 */

import type { AbstractMesh } from "@babylonjs/core";
import { afterEach, assert, it } from "vitest";

import { Graph, operationQueueOf } from "../../src/Graph";
import { type Node, nodeInternals } from "../../src/Node";

let container: HTMLElement | undefined;
let graph: Graph | undefined;

afterEach(() => {
    graph?.dispose();
    container?.remove();
    graph = undefined;
    container = undefined;
});

/**
 * A graph of the given nodes, each a box, all selected, with a layer of channels for each node.
 * @param mode - The view mode.
 * @param nodes - Each node's id, place and own channels.
 * @returns The graph.
 */
async function selectedBoxes(
    mode: "2d" | "3d",
    nodes: { id: string; x: number; set: Record<string, unknown> }[],
): Promise<Graph> {
    container = document.createElement("div");
    container.style.width = "480px";
    container.style.height = "360px";
    document.body.appendChild(container);
    const g = new Graph(container);
    graph = g;
    await g.init();
    await g.setViewMode(mode);
    await g.addNodes(nodes.map(({ id, x }) => ({ id, label: id, position: { x, y: 0, z: 0 } })));
    await g.setLayout("fixed");
    for (const { id, set } of nodes) {
        await g.getSession().styles.add({
            name: id,
            target: "node",
            selector: { match: "ids", nodes: [id] },
            set: { "node.shape": "box", ...set },
        });
    }
    await g.select({ nodes: nodes.map(({ id }) => id) });
    await settle(g);
    return g;
}

/**
 * Wait until the graph has drawn what it was given.
 * @param g - The graph.
 */
async function settle(g: Graph): Promise<void> {
    await operationQueueOf(g).waitForCompletion();
    await g.waitForStableFrame();
}

const halfWidth = (mesh: AbstractMesh): number => {
    mesh.computeWorldMatrix(true);
    const box = mesh.getBoundingInfo().boundingBox;
    return (box.maximumWorld.x - box.minimumWorld.x) / 2;
};

/**
 * A selected node's drawn parts, in world half-widths.
 * @param g - The graph.
 * @param id - The node.
 * @returns The fill's, the border's (the fill's when it has none) and the ring's, and the node.
 */
function widths(g: Graph, id: string): { fill: number; border: number; ring: number; node: Node } {
    const node = g.getNode(id);
    assert.isDefined(node);
    assert.isTrue(node.isSelected(), `${id} is selected`);
    const { border, outerBorder } = nodeInternals.drawn(node);
    assert.isNotNull(outerBorder, `${id}'s ring is built`);
    assert.isTrue(outerBorder.isEnabled(), `${id}'s ring is drawn`);
    const fill = halfWidth(node.mesh);
    return { fill, border: border === null ? fill : halfWidth(border), ring: halfWidth(outerBorder), node };
}

it("keeps the ring the same size against its node under screen sizing", async () => {
    const g = await selectedBoxes("2d", [
        { id: "scene", x: -3, set: {} },
        { id: "screen", x: 3, set: { "node.sizeSpace": "screen" } },
    ]);
    const scene = widths(g, "scene");
    const screen = widths(g, "screen");
    assert.isBelow(screen.node.drawnScale, 0.95, "screen sizing changed the node's drawn scale");
    assert.closeTo(
        screen.ring / screen.fill,
        scene.ring / scene.fill,
        0.01,
        "the ring stays the same against its node",
    );
});

it("stands the ring past a border by its own width under screen sizing, as under scene sizing", async () => {
    const border = { "node.borderWidth": 0.3, "node.borderColor": "#202020" };
    const g = await selectedBoxes("2d", [
        { id: "scene", x: -3, set: border },
        { id: "screen", x: 3, set: { ...border, "node.sizeSpace": "screen" } },
    ]);
    const scene = widths(g, "scene");
    const screen = widths(g, "screen");
    assert.isBelow(screen.node.drawnScale, 0.95, "screen sizing changed the node's drawn scale");
    assert.isAbove(screen.border, screen.fill, "the border reaches past the fill");
    // the band past the border, in units of the fill: the ring's width, the same in both size spaces
    assert.closeTo(
        (screen.ring - screen.border) / screen.fill,
        (scene.ring - scene.border) / scene.fill,
        0.01,
        "the ring stands past the border by the same share of the node",
    );
    assert.closeTo(
        (screen.border - screen.fill) / screen.fill,
        (scene.border - scene.fill) / scene.fill,
        0.01,
        "the border is the same share of the node",
    );
});

it("starts the ring on a screen-pixel border when a zoom rebuilds the border wider", async () => {
    const g = await selectedBoxes("3d", [
        { id: "a", x: 0, set: { "node.borderScreenWidth": 6, "node.borderColor": "#202020" } },
    ]);
    await g.setCameraState({ position: { x: 0, y: 0, z: 20 }, target: { x: 0, y: 0, z: 0 } });
    await settle(g);
    const near = widths(g, "a");
    // further away, six pixels are more of the scene: the border is rebuilt wider
    await g.setCameraState({ position: { x: 0, y: 0, z: 80 }, target: { x: 0, y: 0, z: 0 } });
    await settle(g);
    const far = widths(g, "a");
    assert.isAbove(far.border - far.fill, (near.border - near.fill) * 2, "the zoom rebuilt the border wider");
    assert.closeTo(
        (far.ring - far.border) / far.fill,
        (near.ring - near.border) / near.fill,
        0.01,
        "the ring still starts on the rebuilt border",
    );
});
