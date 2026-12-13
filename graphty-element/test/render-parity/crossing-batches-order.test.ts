/**
 * @file Two crossing 2D edges drawn by different line batches stack the same on both render paths (#11165).
 *
 * In 2D every edge lies at one depth, so which of two crossing lines is on top is the order their batches are drawn
 * in. That was the order the batches were made in, and the paths make them in different orders: the objects path
 * builds an `Edge`, and its batch, for an edge a style hides, the batched path makes nothing for it. Here the hidden
 * first edge made the wide batch first on `"objects"` only, so the narrow line was on top there and under on
 * `"batched"`. A batch a hidden edge made is now drawn as made when a shown edge first draws in it.
 */

import "../../src/graphty-element";

import { afterEach, assert, it } from "vitest";

import { operationQueueOf } from "../../src/Graph";
import { type CanvasFrame, pixelsOverBar, readCanvas } from "../helpers/whole-canvas";

afterEach(() => {
    document.body.replaceChildren();
});

/**
 * Draw a hidden wide edge, then a narrow red one crossed by a wide blue one.
 * @param path - The render path.
 * @returns The canvas.
 */
async function draw(path: "objects" | "batched"): Promise<CanvasFrame> {
    const element = document.createElement("graphty-element");
    element.renderPath = path;
    element.style.display = "block";
    element.style.width = "400px";
    element.style.height = "300px";
    document.body.append(element);
    await element.updateComplete;
    await element.setViewMode("2d");
    await element.session.styles.add({
        name: "wide",
        target: "edge",
        selector: { match: "everything" },
        set: { "edge.color": "#2040ff", "edge.width": 10 },
    });
    await element.session.styles.add({
        name: "narrow",
        target: "edge",
        selector: { match: "has", path: "data.narrow" },
        set: { "edge.color": "#ff2020", "edge.width": 3 },
    });
    await element.session.styles.add({
        name: "hidden",
        target: "edge",
        selector: { match: "has", path: "data.hidden" },
        set: { "edge.visible": false },
    });
    await element.session.data.addNodes([
        { id: "w", position: { x: -3, y: 0, z: 0 } },
        { id: "e", position: { x: 3, y: 0, z: 0 } },
        { id: "n", position: { x: 0, y: 2, z: 0 } },
        { id: "s", position: { x: 0, y: -2, z: 0 } },
        { id: "far", position: { x: 3, y: 2, z: 0 } },
    ]);
    await element.session.data.addEdges([
        { source: "far", target: "e", directed: false, hidden: true },
        { source: "w", target: "e", directed: false, narrow: true },
        { source: "n", target: "s", directed: false },
    ]);
    await element.graph.setLayout("fixed", { dim: 2 });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    const frame = await readCanvas(element.graph);
    element.remove();
    return frame;
}

it("stacks crossing edges of two batches the same on both render paths", async () => {
    const objects = await draw("objects");
    const batched = await draw("batched");
    // the crossing is at the canvas's middle: the wide blue line, drawn by the later edge, is on top on both paths
    const at = (objects.height / 2) * objects.width + objects.width / 2;
    const [r, , b] = objects.pixels.subarray(at * 4, at * 4 + 4);
    assert.isAbove(b, r, "the later, wide edge is on top at the crossing");
    assert.equal(pixelsOverBar(objects, batched), 0, "the paths stack the crossing edges differently");
});
