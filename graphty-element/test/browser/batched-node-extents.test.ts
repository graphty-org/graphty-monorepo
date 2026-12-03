/**
 * @file A node's stretched or turned shape stays on the batched render path, and is drawn there as the objects path
 * draws it (issue #11060).
 *
 * A node's width, height, depth, `planar`, `relativeExtents`, `sizeMode`, rotation and polygon points are all built
 * into its source mesh's vertices, which a batch copies, so a batch draws them. Each look below is set by a style
 * layer on a graph already drawn with no `Node` per row; `rowCounts` then says whether every node is still drawn by
 * a batch, and the node ink read from the canvas is compared with the objects path's: the same pixel count (within
 * antialiasing) inside the same box.
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import { blue } from "../helpers/drawn-invariants";
import { type CanvasFrame, readCanvas } from "../helpers/whole-canvas";

type Path = "objects" | "batched";

const N = 6;

/** Each look a layer sets, every key of which a batch draws. */
const LOOKS: Readonly<Record<string, Record<string, unknown>>> = {
    // the fixture itself: a shape a batch has always drawn
    "node.shape box": { "node.shape": "box" },
    "node.width and node.height": { "node.shape": "box", "node.width": 2, "node.height": 0.6 },
    "node.depth": { "node.shape": "box", "node.depth": 0.2 },
    "node.planar": { "node.shape": "sphere", "node.planar": true },
    "node.relativeExtents": { "node.shape": "box", "node.width": 2, "node.relativeExtents": true },
    "node.sizeMode diameter": { "node.shape": "box", "node.sizeMode": "diameter" },
    "node.shapeRotation": { "node.shape": "rectangle", "node.width": 2, "node.height": 0.6, "node.shapeRotation": 30 },
    "node.shapePoints": { "node.shape": "polygon", "node.shapePoints": "0,1 1,-1 -1,-1" },
    "node.shapeStretchPoints false": {
        "node.shape": "polygon",
        "node.shapePoints": "0,0.5 0.5,-0.5 -0.5,-0.5",
        "node.shapeStretchPoints": false,
    },
};

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * An element already drawn with plain nodes, then given a look by a layer.
 * @param path - The render path.
 * @param view - 2D or 3D.
 * @param look - The layer's values.
 * @returns The element, settled.
 */
async function mount(path: Path, view: "2d" | "3d", look: Record<string, unknown>): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.renderPath = path;
    element.style.display = "block";
    element.style.width = "400px";
    element.style.height = "300px";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await element.setViewMode(view);
    await element.session.styles.add({
        name: "Node ink",
        target: "node",
        selector: { match: "everything" },
        set: { "node.color": "#2040ff", "node.size": 0.8 },
    });
    await element.session.data.addNodes(
        Array.from({ length: N }, (_, i) => ({
            id: String(i),
            position: { x: (i % 3) * 4 - 4, y: i < 3 ? 2 : -2, z: 0 },
        })),
    );
    await element.graph.setLayout("fixed", { dim: 2 });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    await element.session.styles.add({ name: "Look", target: "node", selector: { match: "everything" }, set: look });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    return element;
}

/**
 * The node ink of a frame: how many pixels, and their box.
 * @param frame - The canvas.
 * @returns The count and box.
 */
function ink(frame: CanvasFrame): { count: number; box: [number, number, number, number] } {
    let count = 0;
    const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (let y = 0; y < frame.height; y++) {
        for (let x = 0; x < frame.width; x++) {
            const at = (y * frame.width + x) * 4;
            if (blue([frame.pixels[at], frame.pixels[at + 1], frame.pixels[at + 2]])) {
                count++;
                box[0] = Math.min(box[0], x);
                box[1] = Math.min(box[1], y);
                box[2] = Math.max(box[2], x);
                box[3] = Math.max(box[3], y);
            }
        }
    }

    return { count, box };
}

describe.each(["2d", "3d"] as const)("a stretched or turned node on the batched path, %s", (view) => {
    it.for(Object.entries(LOOKS))("%s keeps every node on a batch, drawn as objects draws it", async ([name, look]) => {
        const objects = await mount("objects", view, look);
        const want = ink(await readCanvas(objects.graph));
        objects.remove();

        const batched = await mount("batched", view, look);
        const { batchedNodes, objectNodes } = batched.rowCounts;
        assert.deepEqual({ batchedNodes, objectNodes }, { batchedNodes: N, objectNodes: 0 }, `${name}: rows`);
        const got = ink(await readCanvas(batched.graph));
        assert.isAbove(want.count, 0, `${name}: the objects path draws the nodes`);
        assert.isBelow(Math.abs(got.count - want.count) / want.count, 0.03, `${name}: ${got.count} vs ${want.count}`);
        for (let i = 0; i < 4; i++) {
            assert.isAtMost(Math.abs(got.box[i] - want.box[i]), 2, `${name}: box ${got.box} vs ${want.box}`);
        }
    });
});
