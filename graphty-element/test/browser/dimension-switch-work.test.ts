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
 * - the new dimension's simulation measured each row's spacing through an extent object built per row, about 7 ms
 *   at 100k rows; it now reads the row table's floats.
 * - framing the switched graph built an extent object for every row, twice in the first frame; it now reads each
 *   row's box into one reused array.
 * - refilling a node batch built a four-float color array for every row, wrapped every row in an object and sorted
 *   them all; the rows now go in a look at a time, in draw order, straight into the batch's floats.
 * - settling a node batch handed each row with no `Node` over one at a time, though it has no scene node to hand.
 * - drawing the rows on the new dimension's sources wrote every row's measure again, though the switch left most
 *   rows the size they were.
 */
import "../../src/graphty-element";

import { Mesh } from "@babylonjs/core";
import { afterEach, assert, describe, it, vi } from "vitest";

import type { Graphty } from "../../index.js";
import { ElementPositions } from "../../src/data/positions";
import { operationQueueOf } from "../../src/Graph";
import { RandomLayout } from "../../src/layout/RandomLayoutEngine";
import { LayoutManager } from "../../src/managers/LayoutManager";
import { ColumnRow } from "../../src/meshes/NodeBatch";
import { RowTable } from "../../src/render/RowTable";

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
            odd: i % 2 === 1,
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

    it("measures the new simulation's row spacing from the row table, with no extent built per row", async () => {
        const element = await batchedGraph("forceatlas2");
        const built = vi.spyOn(LayoutManager.prototype as unknown as { rowExtent(row: number): unknown }, "rowExtent");
        const limits = element.graph.getDataManager().renderLimits;
        assert.isNotNull(limits, "the graph set its render limits");
        const asked = vi.spyOn(limits, "batched");

        await switchDimension(element);

        assert.strictEqual(built.mock.calls.length, 0, "no row's extent was built to space the new simulation");
        assert.isBelow(
            asked.mock.calls.length,
            NODES,
            `the render path was looked up once per measure, not once for each of ${String(NODES)} rows`,
        );
    });

    it("frames the switched rows without building an extent object per row", async () => {
        const element = await batchedGraph();
        const built = vi.spyOn(RowTable.prototype, "extentOf");

        await switchDimension(element);

        assert.isBelow(built.mock.calls.length, NODES, `fewer extents built than the ${String(NODES)} rows framed`);
    });

    it("fills each node batch with no color array built per row", async () => {
        const element = await batchedGraph();
        let built = 0;
        const real = Float32Array.prototype.set;
        vi.spyOn(Float32Array.prototype, "set").mockImplementation(function (
            this: Float32Array,
            source: ArrayLike<number>,
            offset?: number,
        ) {
            built += Array.isArray(source) && source.length === 4 ? 1 : 0;
            real.call(this, source, offset);
        });

        await switchDimension(element);

        assert.strictEqual(built, 0, `no color array built for any of the ${String(NODES)} rows drawn again`);
    });

    it("sorts no list of every row to refill node batches whose rows joined in row order", async () => {
        const element = await batchedGraph();
        let sorted = 0;
        const real = Array.prototype.sort;
        vi.spyOn(Array.prototype, "sort").mockImplementation(function <T>(this: T[], compare?: (a: T, b: T) => number) {
            sorted += this.length >= NODES ? 1 : 0;
            return real.call(this, compare) as T[];
        });

        await switchDimension(element);

        assert.strictEqual(sorted, 0, `no list of ${String(NODES)} rows was sorted`);
    });

    it("sorts no list of rows to refill a node batch drawing two looks of one source, interleaved by row", async () => {
        const element = await batchedGraph();
        // every other row in another color: one source, two looks, whose rows alternate
        await element.session.styles.add({
            name: "Odd rows",
            target: "node",
            selector: { match: "expression", where: "data.odd == `true`" },
            set: { "node.color": "#ff0000" },
        });
        await operationQueueOf(element.graph).waitForCompletion();
        await element.waitForStableFrame();
        let sorted = 0;
        const real = Array.prototype.sort;
        vi.spyOn(Array.prototype, "sort").mockImplementation(function <T>(this: T[], compare?: (a: T, b: T) => number) {
            sorted += this.length >= NODES / 2 ? 1 : 0;
            return real.call(this, compare) as T[];
        });

        await switchDimension(element);

        assert.strictEqual(sorted, 0, `no list of ${String(NODES / 2)} or more rows was sorted`);
    });

    it("refills node batches without asking each row with no node of its own for its scale and color", async () => {
        const element = await batchedGraph();
        const scale = vi.spyOn(ColumnRow.prototype, "wholeScale", "get");
        const depth = vi.spyOn(ColumnRow.prototype, "wholeDepthScale", "get");
        const color = vi.spyOn(ColumnRow.prototype, "drawnInstanceColor", "get");

        await switchDimension(element);

        assert.strictEqual(scale.mock.calls.length + depth.mock.calls.length, 0, "no row asked for its scale");
        assert.strictEqual(color.mock.calls.length, 0, "no row asked for its color");
    });

    it("hands no scene node over for a row a batch draws with no node of its own", async () => {
        const element = await batchedGraph();
        const handed = vi.spyOn(ColumnRow.prototype, "drawInBatch");

        await switchDimension(element);

        assert.strictEqual(handed.mock.calls.length, 0, "no row with no node of its own was handed over one at a time");
    });

    it("writes the measure of no row whose measure the switch left as it was", async () => {
        const element = await batchedGraph();
        const written = vi.spyOn(RowTable.prototype as unknown as { writeExtent(row: number): void }, "writeExtent");

        await switchDimension(element);

        assert.strictEqual(
            written.mock.calls.length,
            0,
            `no measure written for the ${String(NODES)} rows of one size`,
        );
    });
});
