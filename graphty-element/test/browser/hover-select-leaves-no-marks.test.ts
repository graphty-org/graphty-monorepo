/**
 * @file Hover and selection leave nothing behind and color only their own node (issue #11056), on both render paths.
 *
 * On pixels, threshold 0: hover then unhover, select then deselect, select then switch view, and select then restyle
 * a node each end on exactly the canvas drawn with no hover and no selection. A ring, a halo or a hover tint left
 * behind fails it.
 *
 * Layers on the hovered and selected states color on the hovered or selected node's pixels and on no other node's,
 * for a node colored by a data-driven layer, a picture node, a model node and a 2D flat shape.
 *
 * All input is real mouse input (test/helpers/real-input.ts); what is asserted is the canvas and the public API.
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import type { RenderPath } from "../../src/meshes/NodeBatch";
import { click, hover, type Point } from "../helpers/real-input";
import { type CanvasFrame, png, readCanvas } from "../helpers/whole-canvas";
import { drawModel } from "./models/helpers";

const WIDTH = 400;
const HEIGHT = 300;
/** A corner no node reaches, where the pointer rests and a click clears the selection. */
const AWAY: Point = { x: 6, y: 6 };
const PATHS: readonly RenderPath[] = ["objects", "batched"];
/** The colors the Hovered and Selected layers are set to here: no node is drawn in either. */
const HOVER_COLOR = "#00FF00";
const SELECT_COLOR = "#00FFFF";

/**
 * Cases known to fail, each naming its issue; such a case runs as `it.fails` until its issue is fixed.
 */
const KNOWN_DEFECTS: ReadonlyMap<string, string> = new Map<string, string>([
    ["select then deselect, objects path", "#11208: a node's selection ring stays drawn after it is deselected"],
    ["select then deselect, batched path", "#11208: a node's selection ring stays drawn after it is deselected"],
    ["select then switch view, objects path", "#11208: a node's selection ring stays drawn after it is deselected"],
    ["select then switch view, batched path", "#11208: a node's selection ring stays drawn after it is deselected"],
    [
        "select then restyle the node, objects path",
        "#11208: a node's selection ring stays drawn after it is deselected",
    ],
    [
        "select then restyle the node, batched path",
        "#11208: a node's selection ring stays drawn after it is deselected",
    ],
]);

const mountedElements: Graphty[] = [];

afterEach(() => {
    for (const element of mountedElements.splice(0)) {
        element.remove();
    }
});

/**
 * Run a case as `it`, or as `it.fails` when it is a known defect.
 * @param name - The case.
 * @param body - The test.
 */
function test(name: string, body: () => Promise<void>): void {
    (KNOWN_DEFECTS.has(name) ? it.fails : it)(name, body);
}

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

describe("hover and selection leave no marks", () => {
    for (const path of PATHS) {
        test(`hover then unhover, ${path} path`, async () => {
            const element = await mounted(path);
            await hover(element, AWAY);
            const before = await frame(element);
            await hover(element, centerOf(element, "b"));
            await drawn(element);
            assert.strictEqual(element.session.selection.hovered, "b", "b is hovered");
            await hover(element, AWAY);
            assert.strictEqual(element.session.selection.hovered ?? null, null, "nothing is hovered");
            assertExactlySame(before, await frame(element), "unhovering left a mark");
        });

        test(`select then deselect, ${path} path`, async () => {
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

        test(`select then switch view, ${path} path`, async () => {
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

        test(`select then restyle the node, ${path} path`, async () => {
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

/** A solid square picture. */
const PICTURE = `data:image/svg+xml;utf8,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#804000"/></svg>',
)}`;

/** The kinds of node whose hover and selection colors are checked, each set on node b. */
const KINDS: readonly { name: string; style: (element: Graphty) => Promise<void> }[] = [
    {
        name: "a node colored by a data-driven layer",
        style: async (element) => {
            await element.session.styles.add({
                name: "by kind",
                target: "node",
                selector: { match: "everything" },
                encode: { "node.color": { by: "data.kind", scale: "linear", domain: [1, 3], palette: "viridis" } },
            });
        },
    },
    {
        name: "a picture node",
        style: async (element) => {
            await element.session.styles.add({
                name: "picture",
                target: "node",
                selector: { match: "ids", nodes: ["b"] },
                set: { "node.image": PICTURE, "node.size": 1.5 },
            });
        },
    },
    {
        name: "a model node",
        style: async (element) => {
            await drawModel(element, "gltf-animated", []);
        },
    },
    {
        name: "a 2D flat shape",
        style: async (element) => {
            await element.session.styles.add({
                name: "flat",
                target: "node",
                selector: { match: "everything" },
                set: { "node.shape": "hexagon" },
            });
        },
    },
];

/**
 * Whether a pixel is one color, within the drawing's blending.
 * @param pixels - The frame's bytes.
 * @param i - The pixel's first byte.
 * @param hex - The color.
 * @returns True when every channel is within 40 levels.
 */
function isColor(pixels: Uint8Array, i: number, hex: string): boolean {
    const rgb = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
    return rgb.every((value, c) => Math.abs(pixels[i + c] - value) <= 40);
}

/**
 * How many pixels of a color lie nearest each node, by its screen center (rows of a read frame count from the bottom).
 * @param element - The element.
 * @param shot - The frame.
 * @param hex - The color.
 * @returns The count per node.
 */
function colorByNearestNode(element: Graphty, shot: CanvasFrame, hex: string): Map<string, number> {
    const scale = shot.width / WIDTH;
    const centers = ["a", "b", "c"].map((id) => ({ id, ...centerOf(element, id) }));
    const counts = new Map(centers.map(({ id }) => [id, 0]));
    for (let i = 0; i < shot.pixels.length; i += 4) {
        if (!isColor(shot.pixels, i, hex)) {
            continue;
        }

        const p = i / 4;
        const x = (p % shot.width) / scale;
        const y = (shot.height - 1 - Math.floor(p / shot.width)) / scale;
        let nearest = centers[0];
        for (const center of centers) {
            if (Math.hypot(center.x - x, center.y - y) < Math.hypot(nearest.x - x, nearest.y - y)) {
                nearest = center;
            }
        }

        counts.set(nearest.id, (counts.get(nearest.id) ?? 0) + 1);
    }

    return counts;
}

/**
 * Draw hover and selection in this file's colors, through layers on the hovered and selected states.
 * @param element - The element.
 */
async function colorStateLayers(element: Graphty): Promise<void> {
    for (const [state, color] of [
        ["hovered", HOVER_COLOR],
        ["selected", SELECT_COLOR],
    ] as const) {
        await element.session.styles.add({
            name: state,
            target: "node",
            selector: { match: "state", state },
            set: { "node.haloColor": color, "node.haloOpacity": 1, "node.haloScale": 1.5 },
        });
    }
}

describe("hover and selection color only their own node", () => {
    for (const path of PATHS) {
        for (const kind of KINDS) {
            test(`${kind.name}, ${path} path`, async () => {
                const element = await mounted(path);
                await kind.style(element);
                await colorStateLayers(element);
                await hover(element, AWAY);
                await drawn(element);

                await hover(element, centerOf(element, "b"));
                await drawn(element);
                assert.strictEqual(element.session.selection.hovered, "b", "b is hovered");
                const hovered = colorByNearestNode(element, await frame(element), HOVER_COLOR);
                assert.isAbove(hovered.get("b") ?? 0, 0, "the Hovered layer's color is drawn on b");
                assert.strictEqual(hovered.get("a"), 0, "and not on a");
                assert.strictEqual(hovered.get("c"), 0, "and not on c");

                await clickAt(element, centerOf(element, "b"));
                await hover(element, AWAY);
                assert.deepEqual([...element.session.selection.nodes], ["b"], "b is selected");
                const selected = colorByNearestNode(element, await frame(element), SELECT_COLOR);
                assert.isAbove(selected.get("b") ?? 0, 0, "the Selected layer's color is drawn on b");
                assert.strictEqual(selected.get("a"), 0, "and not on a");
                assert.strictEqual(selected.get("c"), 0, "and not on c");
            });
        }
    }
});
