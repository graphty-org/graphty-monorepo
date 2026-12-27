/**
 * @file `layoutBehavior.edge.arrowMinPixels`: the shortest an arrowhead is drawn on screen (issue #10927).
 *
 * An arrowhead is half a scene unit long, so a graph laid out hundreds of units across draws it a pixel or two. With
 * the option set it is drawn that many CSS pixels long, and the line still runs up to the head's back; unset, it keeps
 * its length in scene units. Measured off the drawn canvas, along the row the edge runs on.
 */

import { Matrix, Vector3 } from "@babylonjs/core";
import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import { EdgeMesh } from "../../src/meshes/EdgeMesh";
import { pixelsPerUnit } from "../../src/meshes/screenSize";
import { leads, rowAt } from "../helpers/canvas-pixels";
import { mountElement, unmountElements } from "../helpers/mount-element";

afterEach(() => {
    unmountElements();
});

/** How far apart the two nodes are, in scene units: far enough that a half-unit head is drawn a few pixels. */
const SPAN = 200;

/**
 * An element drawing one edge from A to B along the x axis in 2D: a blue line and a red head.
 * @returns The element.
 */
async function oneEdge(): Promise<Graphty> {
    const element = await mountElement({ width: 800, height: 400 });
    await element.session.data.addNodes([
        { id: "A", position: { x: 0, y: 0, z: 0 } },
        { id: "B", position: { x: SPAN, y: 0, z: 0 } },
    ]);
    await element.session.data.addEdges([{ source: "A", target: "B" }]);
    await element.graph.setLayout("fixed", { dim: 3 });
    await element.setViewMode("2d");
    await element.session.styles.add({
        name: "Look",
        target: "edge",
        selector: { match: "everything" },
        set: { "edge.color": "#0000ff", "edge.arrowHead": "normal", "edge.arrowHeadColor": "#ff0000" },
    });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    return element;
}

/**
 * The head's drawn length along the edge's row, and how far the line stops short of it, in CSS pixels.
 * @param element - The element.
 * @returns The red run's length and the gap between the last blue pixel and the first red one.
 */
async function drawnHead(element: Graphty): Promise<{ length: number; gap: number }> {
    await element.waitForStableFrame();
    const scene = element.graph.getScene();
    const engine = scene.getEngine();
    const camera = scene.activeCamera;
    assert(camera, "the scene has a camera");
    const viewport = camera.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight());
    const at = Vector3.Project(
        new Vector3(SPAN / 2, 0, 0),
        Matrix.IdentityReadOnly,
        scene.getTransformMatrix(),
        viewport,
    );
    const { row, scale } = await rowAt(element, at.y / (engine.getRenderHeight() / 400));
    const red = row.flatMap((pixel, x) => (leads(pixel, 0) ? [x] : []));
    const blue = row.flatMap((pixel, x) => (leads(pixel, 2) ? [x] : []));
    assert.isAbove(red.length, 0, "the head is drawn on the edge's row");
    assert.isAbove(blue.length, 0, "the line is drawn on the edge's row");
    const first = Math.min(...red);
    return {
        length: (Math.max(...red) - first + 1) / scale,
        gap: (first - Math.max(...blue.filter((x) => x < first)) - 1) / scale,
    };
}

/**
 * Scene units per CSS pixel where the target is drawn.
 * @param element - The element.
 * @returns CSS pixels per scene unit.
 */
function cssPixelsPerUnit(element: Graphty): number {
    const scene = element.graph.getScene();
    const camera = scene.activeCamera;
    assert(camera, "the scene has a camera");
    return pixelsPerUnit(camera, new Vector3(SPAN, 0, 0)) * scene.getEngine().getHardwareScalingLevel();
}

describe("layoutBehavior.edge.arrowMinPixels", () => {
    it("draws the arrowhead that many pixels long, the line running up to it, and unset keeps its scene size", async () => {
        const element = await oneEdge();
        const sceneLength = EdgeMesh.calculateArrowLength() * cssPixelsPerUnit(element);
        assert.isBelow(sceneLength, 5, "the framing draws a half-unit head a few pixels long");
        const unset = await drawnHead(element);
        assert.closeTo(unset.length, sceneLength, 2, "unset, the head keeps its length in scene units");

        element.layoutBehavior = { edge: { arrowMinPixels: 40 } };
        const set = await drawnHead(element);
        assert.closeTo(set.length, 40, 3, "set, the head is drawn 40 CSS pixels long");
        assert.isAtMost(set.gap, 1, "the line runs up to the head's back");

        element.layoutBehavior = { edge: { arrowMinPixels: undefined } };
        const cleared = await drawnHead(element);
        assert.closeTo(cleared.length, sceneLength, 2, "cleared, the head is back to its scene length");
    });
});
