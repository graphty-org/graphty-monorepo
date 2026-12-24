/**
 * @file A node with a border or a corner radius stays on the batched path and looks the same as on the
 * objects path (issue #10928).
 *
 * A node batch drew neither, so a file whose nodes all carry a border (yEd's black stroke, a round
 * rectangle's corners) put the whole graph back on the objects path, even with `renderPath = "batched"`. A
 * batch now draws a row's fill from its source and its border from a second batch of the border's source,
 * and a corner radius is in the source's geometry.
 *
 * How to run, from graphty-element (part of the render-parity project):
 *   npx vitest run --project=render-parity test/render-parity/batched-node-borders.test.ts
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import { assertSameFrame, type CanvasFrame, readCanvas } from "../helpers/whole-canvas";

type Path = "objects" | "batched";

/** Three shapes across, two sizes down, apart enough that no border touches another node. */
const SHAPES = ["rectangle", "round-rectangle", "ellipse"] as const;
const NODES = SHAPES.flatMap((shape, column) =>
    [1, 1.6].map((size, line) => ({
        id: `${shape}-${String(size)}`,
        shape,
        size,
        position: { x: column * 3 - 3, y: line * 3 - 1.5, z: 0 },
    })),
);

afterEach(() => {
    document.body.replaceChildren();
});

/**
 * An element drawing the nodes, each in its shape and size, with a border at a position and two edges
 * across the grid.
 * @param path - The render path.
 * @param view - 2D or 3D.
 * @param position - Where the border sits against the outline.
 * @returns The element, settled.
 */
async function mount(path: Path, view: "2d" | "3d", position: "outside" | "center" | "inside"): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.renderPath = path;
    element.style.display = "block";
    element.style.width = "480px";
    element.style.height = "320px";
    document.body.append(element);
    await element.updateComplete;
    await element.setViewMode(view);
    await element.session.data.addNodes(NODES.map(({ id, position: at }) => ({ id, position: at })));
    await element.session.data.addEdges([
        { source: NODES[0]?.id ?? "", target: NODES[2]?.id ?? "", directed: false },
        { source: NODES[1]?.id ?? "", target: NODES[5]?.id ?? "", directed: false },
    ]);
    await element.graph.setLayout("fixed", { dim: 3 });
    await element.session.styles.add({
        name: "edges",
        target: "edge",
        selector: { match: "everything" },
        set: { "edge.color": "#ff00ff", "edge.width": 3 },
    });
    for (const { id, shape, size } of NODES) {
        await element.session.styles.add({
            name: id,
            target: "node",
            selector: { match: "ids", nodes: [id] },
            set: {
                "node.shape": shape,
                "node.size": size,
                "node.color": "#ffd166",
                "node.borderColor": "#1d3557",
                "node.borderWidth": 0.12,
                "node.borderPosition": position,
                ...(shape === "round-rectangle" ? { "node.cornerRadius": 0.3 } : {}),
            },
        });
    }

    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    return element;
}

/**
 * Ink: pixels that differ from the background, so a blank frame cannot pass.
 * @param frame - The frame.
 * @returns How many.
 */
function ink(frame: CanvasFrame): number {
    const background = frame.pixels.subarray(0, 4).join();
    let drawn = 0;
    for (let i = 0; i < frame.pixels.length; i += 4) {
        drawn += frame.pixels.subarray(i, i + 4).join() === background ? 0 : 1;
    }

    return drawn;
}

/**
 * Pixels of one color, near enough.
 * @param frame - The frame.
 * @param rgb - The color.
 * @returns How many.
 */
function pixelsOf(frame: CanvasFrame, rgb: readonly [number, number, number]): number {
    let count = 0;
    for (let i = 0; i < frame.pixels.length; i += 4) {
        const near = rgb.every((value, c) => Math.abs((frame.pixels[i + c] ?? 0) - value) <= 8);
        count += near ? 1 : 0;
    }

    return count;
}

describe("a bordered node on the batched path", () => {
    for (const view of ["2d", "3d"] as const) {
        it.for(["outside", "center", "inside"] as const)(
            `is drawn by a batch, border and corners as on the objects path, in ${view}, border %s`,
            async (position) => {
                const objects = await readCanvas((await mount("objects", view, position)).graph);
                document.body.replaceChildren();
                const batched = await mount("batched", view, position);
                assert.deepInclude(
                    batched.graph.rowCounts,
                    { batchedNodes: NODES.length, objectNodes: 0 },
                    "every bordered node is drawn by a batch",
                );
                assert.isAbove(ink(objects), 3000, "the frame holds the graph");
                assert.isAbove(pixelsOf(objects, [0x1d, 0x35, 0x57]), 100, "the frame holds the borders");
                assertSameFrame(objects, await readCanvas(batched.graph), "the batch draws the border differently");
            },
        );
    }
});
