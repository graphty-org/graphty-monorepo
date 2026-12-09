/**
 * Work a 2D/3D switch on renderPath "batched" no longer does, counted (issue #11867):
 * - each node batch is refilled from empty with every row of its look. It grew one doubling at a time and handed
 *   Babylon new buffers at each one, 13 times for 100k rows of one look. It now makes room for every row first.
 * - the layout build gathered every row drawn with no `Node` into a mask three times, about 10 ms each at 100k
 *   rows, though an engine that takes no rows needs none of it and a built `Node` can be asked about its own row.
 * - the rebuilt layout published every row twice: once as its pre-steps returned and again straight after, with
 *   nothing changed between.
 * - a switch to 2D asked every row one call at a time whether it was still off the plane.
 * - a switch to 2D reloaded the 3D engine with the flattened rows just before replacing it with a 2D engine, which
 *   reads them itself (26 ms at 100k rows for the GPU force simulation).
 */
import "../../src/graphty-element";

import { Mesh } from "@babylonjs/core";
import { afterEach, assert, describe, it, vi } from "vitest";

import type { Graphty } from "../../index.js";
import { ElementPositions } from "../../src/data/positions";
import { operationQueueOf } from "../../src/Graph";
import { RandomLayout } from "../../src/layout/RandomLayoutEngine";
import { LayoutManager } from "../../src/managers/LayoutManager";

const NODES = 600;

let mounted: Graphty | null = null;

afterEach(() => {
    vi.restoreAllMocks();
    mounted?.remove();
    mounted = null;
});

/**
 * A batched graph of {@link NODES} rows, drawn.
 * @param layout - The layout it is drawn with.
 * @returns The element.
 */
async function batchedGraph(layout = "fixed"): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.renderPath = "batched";
    element.style.display = "block";
    element.style.width = "400px";
    element.style.height = "300px";
    document.body.appendChild(element);
    mounted = element;
    await element.updateComplete;
    await element.session.data.addNodes(
        Array.from({ length: NODES }, (_, i) => ({
            id: `n${String(i)}`,
            position: { x: i % 30, y: Math.floor(i / 30), z: 0 },
        })),
    );
    await element.graph.setLayout(layout);
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    return element;
}

/**
 * Switch to the dimension the graph is not in, and wait for it to be drawn.
 * @param element - The element.
 * @returns The dimension switched to.
 */
async function switchDimension(element: Graphty): Promise<"2d" | "3d"> {
    const other = element.session.layout.dimension === "2d" ? "3d" : "2d";
    await element.setViewMode(other);
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    assert.strictEqual(element.session.layout.dimension, other, "the view switched");
    return other;
}

describe("a 2D/3D switch on batched", () => {
    it("hands Babylon each node batch's buffers at most twice: when built and when filled", async () => {
        const element = await batchedGraph();
        const handed = new Map<string, number>();
        const real = Mesh.prototype.thinInstanceSetBuffer;
        vi.spyOn(Mesh.prototype, "thinInstanceSetBuffer").mockImplementation(function (this: Mesh, ...args) {
            if (args[0] === "color" && this.name.endsWith("-batch")) {
                handed.set(this.name, (handed.get(this.name) ?? 0) + 1);
            }

            real.apply(this, args);
        });

        await switchDimension(element);

        assert.isAbove(handed.size, 0, "the switch built new node batches");
        for (const [name, times] of handed) {
            assert.isAtMost(times, 2, `${name} took its buffers once built and once filled with ${String(NODES)} rows`);
        }
    });

    it("gathers no mask of rows for a layout that takes no rows", async () => {
        const element = await batchedGraph();
        const gathered = vi.spyOn(LayoutManager.prototype as unknown as { columnRows(): unknown }, "columnRows");

        await switchDimension(element);

        assert.strictEqual(gathered.mock.calls.length, 0, "the fixed layout was rebuilt without a mask of every row");
    });

    it("publishes the rebuilt layout's rows once", async () => {
        const element = await batchedGraph("random");
        const published = vi.spyOn(RandomLayout.prototype, "publishPositions");

        await switchDimension(element);

        assert.strictEqual(published.mock.calls.length, 1, "the new dimension's arrangement was written once");
    });

    it("asks no row one at a time whether it is off the plane when every row is on it", async () => {
        const element = await batchedGraph();
        assert.strictEqual(element.session.layout.dimension, "3d", "the graph starts in 3D");
        const asked = vi.spyOn(ElementPositions.prototype, "isPlaced");

        await switchDimension(element);

        // The fixed layout rebuilt for 2D reads each row it keeps once; nothing else asks row by row.
        assert.isAtMost(asked.mock.calls.length, NODES, `one question per row of ${String(NODES)}, the layout's own`);
    });

    it("leaves the layout it rebuilds for 2D to read the flattened rows, without reloading the one it replaces", async () => {
        const element = await batchedGraph("random");
        assert.strictEqual(element.session.layout.dimension, "3d", "the graph starts in 3D");
        const reloaded = vi.spyOn(RandomLayout.prototype, "loadArrangement");

        await switchDimension(element);

        assert.strictEqual(reloaded.mock.calls.length, 0, "the 3D engine was not handed the rows it is replaced over");
    });
});
