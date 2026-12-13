/**
 * @file A deselected node keeps no selection ring (issue #11208), on both render paths.
 *
 * On pixels, threshold 0: select then deselect, select then switch view, and select then restyle a node each end on
 * exactly the canvas drawn with no selection. A ring left behind fails it.
 *
 * All input is real mouse input (test/helpers/real-input.ts); what is asserted is the canvas and the public API.
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import type { RenderPath } from "../../src/meshes/NodeBatch";
import { click, hover, type Point } from "../helpers/real-input";
import { type CanvasFrame, png, readCanvas } from "../helpers/whole-canvas";

const WIDTH = 400;
const HEIGHT = 300;
/** A corner no node reaches, where the pointer rests and a click clears the selection. */
const AWAY: Point = { x: 6, y: 6 };
const PATHS: readonly RenderPath[] = ["objects", "batched"];

const mountedElements: Graphty[] = [];

afterEach(() => {
    for (const element of mountedElements.splice(0)) {
        element.remove();
    }
});

/**
 * An element on a render path in 2D, with three nodes and two edges at fixed places, drawn.
 * @param path - The render path.
 * @returns The element.
 */
async function mounted(path: RenderPath): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.style.cssText = `display:block;width:${String(WIDTH)}px;height:${String(HEIGHT)}px`;
    element.renderPath = path;
    element.viewMode = "2d";
    document.body.appendChild(element);
    mountedElements.push(element);
    await element.updateComplete;
    await element.session.data.addNodes([
        { id: "a", kind: 1, position: { x: -4, y: 0, z: 0 } },
        { id: "b", kind: 2, position: { x: 0, y: 0, z: 0 } },
        { id: "c", kind: 3, position: { x: 4, y: 0, z: 0 } },
    ]);
    await element.session.data.addEdges([
        { src: "a", dst: "b" },
        { src: "b", dst: "c" },
    ]);
    await element.graph.setLayout("fixed", { dim: 2 });
    await drawn(element);
    await element.zoomToNodes(["a", "b", "c"]);
    await drawn(element);
    return element;
}

/**
 * Wait until what was asked is drawn.
 * @param element - The element.
 */
async function drawn(element: Graphty): Promise<void> {
    await element.session.styles.settled();
    await element.waitForSettled();
    await element.waitForStableFrame();
}

/**
 * The whole canvas once what was asked is drawn.
 * @param element - The element.
 * @returns The frame.
 */
async function frame(element: Graphty): Promise<CanvasFrame> {
    await drawn(element);
    return readCanvas(element.graph);
}

/**
 * A node's center on screen.
 * @param element - The element.
 * @param id - The node.
 * @returns The point.
 */
function centerOf(element: Graphty, id: string): Point {
    const at = element.nodeScreenPosition(id);
    if (at?.visible !== true) {
        throw new Error(`node ${id} is not on screen`);
    }

    return { x: at.x, y: at.y };
}

/**
 * Assert two frames are equal pixel for pixel, threshold 0; on a difference, log both frames as PNGs.
 * @param before - The frame with no hover and no selection.
 * @param after - The frame after the action and its undoing.
 * @param message - What a difference means.
 */
function assertExactlySame(before: CanvasFrame, after: CanvasFrame, message: string): void {
    assert.strictEqual(after.pixels.length, before.pixels.length, "the canvas kept its size");
    let differ = 0;
    let first = "";
    for (let i = 0; i < before.pixels.length; i += 4) {
        if ([0, 1, 2, 3].some((c) => before.pixels[i + c] !== after.pixels[i + c])) {
            if (differ === 0) {
                const p = i / 4;
                first = `(${String(p % before.width)},${String(Math.floor(p / before.width))}) ${before.pixels
                    .subarray(i, i + 4)
                    .join(",")} vs ${after.pixels.subarray(i, i + 4).join(",")}`;
            }

            differ++;
        }
    }

    if (differ > 0) {
        console.log(`${message}: before ${png(before)}`);
        console.log(`${message}: after ${png(after)}`);
    }

    assert.strictEqual(differ, 0, `${message}; first differing pixel (x,y as read) ${first}`);
}

/**
 * Click a point and let the selection land.
 * @param element - The element.
 * @param point - Where.
 */
async function clickAt(element: Graphty, point: Point): Promise<void> {
    await click(element, point);
    await element.waitForStableFrame();
}

describe("deselecting leaves no selection ring", () => {
    for (const path of PATHS) {
        it(`select then deselect, ${path} path`, async () => {
            const element = await mounted(path);
            await hover(element, AWAY);
            const before = await frame(element);
            await clickAt(element, centerOf(element, "b"));
            assert.deepEqual([...element.session.selection.nodes], ["b"], "b is selected");
            await clickAt(element, AWAY);
            assert.deepEqual([...element.session.selection.nodes], [], "nothing is selected");
            assert.strictEqual(element.session.selection.hovered ?? null, null, "nothing is hovered");
            assertExactlySame(before, await frame(element), "deselecting left a mark");
        });

        it(`select then switch view, ${path} path`, async () => {
            const element = await mounted(path);
            await hover(element, AWAY);
            await element.setViewMode("3d");
            const before = await frame(element);
            await element.setViewMode("2d");
            await drawn(element);
            await clickAt(element, centerOf(element, "b"));
            assert.deepEqual([...element.session.selection.nodes], ["b"], "b is selected");
            await element.setViewMode("3d");
            await drawn(element);
            await clickAt(element, AWAY);
            assert.deepEqual([...element.session.selection.nodes], [], "nothing is selected");
            assert.strictEqual(element.session.selection.hovered ?? null, null, "nothing is hovered");
            assertExactlySame(before, await frame(element), "a selection carried across a view switch left a mark");
        });

        it(`select then restyle the node, ${path} path`, async () => {
            const element = await mounted(path);
            await hover(element, AWAY);
            const restyle = {
                name: "restyle",
                target: "node" as const,
                selector: { match: "ids" as const, nodes: ["b"] },
                set: { "node.color": "#FF8000", "node.shape": "diamond", "node.size": 1.5 },
            };
            const first = await element.session.styles.add(restyle);
            const before = await frame(element);
            await element.session.styles.remove(first.id);
            await drawn(element);
            await clickAt(element, centerOf(element, "b"));
            assert.deepEqual([...element.session.selection.nodes], ["b"], "b is selected");
            await element.session.styles.add(restyle);
            await drawn(element);
            await clickAt(element, AWAY);
            assert.deepEqual([...element.session.selection.nodes], [], "nothing is selected");
            assert.strictEqual(element.session.selection.hovered ?? null, null, "nothing is hovered");
            assertExactlySame(before, await frame(element), "a restyle of the selected node left a mark");
        });
    }
});
