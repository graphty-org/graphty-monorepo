/**
 * @file `antialias: "shader"` smooths nodes too (issue #11067). The canvas has no multisampling,
 * and the line shader smooths only plain straight lines, so the element smooths the rest of the
 * picture after it is drawn. Measured on the pixels of the node outlines: `false` draws a hard
 * step there, `true` blends most of them, and `"shader"` must blend at least half as many.
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import type { Antialias } from "../../src/meshes/PulledLineBatch";
import { type CanvasFrame, readCanvas } from "../helpers/whole-canvas";

const ADAPTER = (import.meta.env as Record<string, string | undefined>).GRAPHTY_BROWSER_GPU ?? "";
const RENDERERS = ADAPTER === "" ? (["webgl"] as const) : (["webgl", "webgpu"] as const);

afterEach(() => {
    document.body.replaceChildren();
});

/** A few nodes, no edges: every silhouette on the canvas is a node's. */
const NODES = Array.from({ length: 5 }, (_, id) => ({
    id,
    position: { x: (id % 3) * 1.6 - 1.6, y: Math.floor(id / 3) * 1.6 - 0.8, z: 0 },
}));

/**
 * Draw the nodes with the given `antialias` and read the canvas.
 * @param antialias - The element's `antialias`.
 * @param renderer - The renderer.
 * @param renderPath - The render path.
 * @param view - The view.
 * @returns The canvas.
 */
async function drawn(
    antialias: Antialias,
    renderer: "webgl" | "webgpu",
    renderPath: "objects" | "batched",
    view: "2d" | "3d",
): Promise<CanvasFrame> {
    const element: Graphty = document.createElement("graphty-element");
    element.antialias = antialias;
    element.renderer = renderer;
    element.renderPath = renderPath;
    element.style.display = "block";
    element.style.width = "400px";
    element.style.height = "300px";
    document.body.appendChild(element);
    await element.updateComplete;
    await operationQueueOf(element.graph).waitForCompletion();
    await element.session.data.addNodes(NODES);
    await element.graph.setLayout("fixed", { dim: 3 });
    await element.setViewMode(view);
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    const frame = await readCanvas(element.graph);
    element.remove();
    return frame;
}

/**
 * The pixels on a node's outline in the hard-edged frame: both sides of every step between
 * background (the corner pixel's color) and node. Inside a node, multisampling also changes the
 * seams between a sphere's facets; only the outline is the edge a reader sees as jagged.
 * @param hard - The frame drawn with `antialias` false.
 * @returns The pixel indexes.
 */
function outline(hard: CanvasFrame): number[] {
    const { pixels, width, height } = hard;
    const background = (p: number): boolean =>
        [0, 1, 2].every((c) => Math.abs((pixels[p * 4 + c] ?? 0) - (pixels[c] ?? 0)) <= 1);
    const found: number[] = [];
    for (let y = 1; y < height - 1; y++) {
        for (let x = 1; x < width - 1; x++) {
            const p = y * width + x;
            if ([p - 1, p + 1, p - width, p + width].some((q) => background(q) !== background(p))) {
                found.push(p);
            }
        }
    }

    return found;
}

/** Levels a channel must move for an outline pixel to count as smoothed: well above noise. */
const SMOOTHED_LEVELS = 8;

/**
 * How many of the given pixels a frame draws differently from the hard-edged frame: on an
 * outline, a pixel blended between node and background, where `false` draws a hard step.
 * @param frame - A frame.
 * @param hard - The frame drawn with `antialias` false, the same size.
 * @param at - The pixel indexes.
 * @returns How many.
 */
function smoothed(frame: CanvasFrame, hard: CanvasFrame, at: readonly number[]): number {
    assert.strictEqual(frame.pixels.length, hard.pixels.length);
    return at.filter((p) =>
        [0, 1, 2].some(
            (c) => Math.abs((frame.pixels[p * 4 + c] ?? 0) - (hard.pixels[p * 4 + c] ?? 0)) > SMOOTHED_LEVELS,
        ),
    ).length;
}

describe('antialias "shader" smooths nodes', () => {
    for (const renderer of RENDERERS) {
        for (const renderPath of ["batched", "objects"] as const) {
            for (const view of ["3d", "2d"] as const) {
                it(`${renderer}, ${renderPath}, ${view}`, async () => {
                    const multisampled = await drawn(true, renderer, renderPath, view);
                    const hard = await drawn(false, renderer, renderPath, view);
                    const shader = await drawn("shader", renderer, renderPath, view);

                    const edges = outline(hard);
                    assert.isAbove(edges.length, 100, "the nodes have outlines on the canvas");
                    const byMultisampling = smoothed(multisampled, hard, edges);
                    assert.isAbove(byMultisampling, edges.length / 4, "multisampling smooths the outlines");
                    // Without smoothing after drawing, "shader" draws the nodes exactly as false does: none.
                    assert.isAbove(
                        smoothed(shader, hard, edges),
                        byMultisampling / 2,
                        "under shader the node outlines are smoothed",
                    );
                });
            }
        }
    }
});
