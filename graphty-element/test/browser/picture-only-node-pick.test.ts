/**
 * @file A node drawn only as a picture -- shape "none" with an image or a glyph -- is picked by its picture. A reader
 * sees the picture as the node, so a point on it hovers and clicks the node and `elementAt` names it, on both render
 * paths and in 2D and 3D, even where an edge runs behind it (issue #10680). Pointer moves and clicks are real mouse
 * input (test/helpers/real-input.ts).
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import { drawnFrames } from "../helpers/drawn-frames";
import { click, hover, type Point, wheel } from "../helpers/real-input";

/** No wider than the test page's frame (414 px). */
const WIDTH = 400;
const HEIGHT = 300;

type Path = "objects" | "batched";
type View = "2d" | "3d";

const CASES: [Path, View][] = [
    ["objects", "2d"],
    ["objects", "3d"],
    ["batched", "2d"],
    ["batched", "3d"],
];

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * An empty element on a render path and in a view, drawn.
 * @param path - The render path.
 * @param view - 2D or 3D.
 * @returns The element.
 */
async function mounted(path: Path, view: View): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.renderPath = path;
    element.style.display = "block";
    element.style.width = `${String(WIDTH)}px`;
    element.style.height = `${String(HEIGHT)}px`;
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await operationQueueOf(element.graph).waitForCompletion();
    await element.setViewMode(view);
    return element;
}

/**
 * Wait until what was asked is drawn.
 * @param element - The element.
 */
async function settled(element: Graphty): Promise<void> {
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
}

/**
 * Where a node's picture is drawn: centered on the node.
 * @param element - The element.
 * @param id - The node.
 * @returns The point, in CSS pixels from the element's top-left corner.
 */
function pictureCenter(element: Graphty, id: string): Point {
    const point = element.nodeScreenPosition(id);
    assert.isTrue(point?.visible, `node ${id} is drawn on screen`);
    assert.isOk(point);
    assert.isTrue(
        point.x > 0 && point.x < WIDTH && point.y > 0 && point.y < HEIGHT,
        `the picture of ${id} are on screen at ${JSON.stringify(point)}`,
    );
    return { x: point.x, y: point.y };
}

/**
 * Hover, `elementAt` and a click at a point all name one node.
 * @param element - The element.
 * @param point - Where.
 * @param id - The node.
 */
async function picksNode(element: Graphty, point: Point, id: string): Promise<void> {
    assert.deepEqual(element.elementAt(point), { kind: "node", id }, `elementAt on the picture names ${id}`);

    await hover(element, point);
    await drawnFrames(element.graph.getScene(), 3);
    assert.strictEqual(String(element.session.selection.hovered), id, `the pointer on the picture hovers ${id}`);

    await click(element, point);
    await drawnFrames(element.graph.getScene(), 3);
    assert.deepEqual([...element.session.selection.nodes].map(String), [id], `the click on the picture selects ${id}`);
    assert.deepEqual([...element.session.selection.edges], [], "and no edge");
}

/**
 * Lay the nodes out where they were placed, draw s as only its picture, and wait until it is drawn.
 * @param element - The element.
 * @param set - The picture's style.
 */
async function drawnAsPicture(element: Graphty, set: Record<string, unknown>): Promise<void> {
    await element.graph.setLayout("fixed", { dim: 3 });
    await element.session.styles.add({
        name: "picture only",
        selector: { match: "ids", nodes: ["s"] },
        set: { "node.shape": "none", "node.size": 3, ...set },
    });
    await settled(element);
}

/** A solid square picture. */
const PICTURE = `data:image/svg+xml;utf8,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="red"/></svg>',
)}`;

const PICTURES: [string, Record<string, unknown>][] = [
    ["an image", { "node.image": PICTURE }],
    ["a glyph", { "node.glyph": "M" }],
];

describe("a node drawn only as a picture", () => {
    for (const [what, set] of PICTURES) {
        for (const [path, view] of CASES) {
            it(`is picked by ${what} over an edge, ${path} ${view}`, async () => {
                const element = await mounted(path, view);
                await element.session.data.addNodes([
                    { id: "a", position: { x: -6, y: 0, z: 0 } },
                    { id: "s", position: { x: 0, y: 0, z: 0 } },
                    { id: "b", position: { x: 6, y: 0, z: 0 } },
                ]);
                // the edge runs straight through s's center, behind its picture
                await element.session.data.addEdges([{ src: "a", dst: "b" }]);
                await drawnAsPicture(element, set);

                await picksNode(element, pictureCenter(element, "s"), "s");
            });

            it(`keeps the hover on ${what} while the camera moves under a still pointer, ${path} ${view}`, async () => {
                const element = await mounted(path, view);
                await element.session.data.addNodes([{ id: "s", position: { x: 0, y: 0, z: 0 } }]);
                await drawnAsPicture(element, set);

                const point = pictureCenter(element, "s");
                await hover(element, point);
                await drawnFrames(element.graph.getScene(), 3);
                assert.strictEqual(
                    String(element.session.selection.hovered),
                    "s",
                    "the pointer on the picture hovers s",
                );

                // A small zoom in on the picture, which stays under the pointer: the still-pointer check runs.
                await wheel(element, point, -100);
                await settled(element);
                await drawnFrames(element.graph.getScene(), 3);
                assert.deepEqual(element.elementAt(point), { kind: "node", id: "s" }, "the picture is still there");
                assert.strictEqual(String(element.session.selection.hovered), "s", "the hover stays on s");
            });
        }
    }
});
