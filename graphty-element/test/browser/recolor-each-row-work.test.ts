/**
 * @file A recolor that gives every node a color of its own (a PageRank result's color scale over 100,000 nodes) does
 * per row only what the row needs, on the "batched" render path (issue #11868):
 *
 * - the visibility mask is read once for a chunk of rows, not once a row: each read checks the mask is up to date;
 * - a row the batches draw keeps no paint for the rest of the frame: only a row that needs a `Node` built reads its
 *   paint again;
 * - ranking the rows in view to paint them first selects the nearest without sorting every row's distance.
 *
 * Counted, never timed.
 */
import "../../src/graphty-element";

import { afterEach, assert, describe, it, vi } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import { dispatcherOf } from "../../src/session/GraphSession";
import type { ElementSession } from "../../src/session/types";

/** Enough rows that a repaint spans the rows in view ranked first. */
const ROWS = 20_000;

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }

    vi.restoreAllMocks();
});

/**
 * Let every queued write and pass finish, and the frames that draw them come to rest.
 * @param element - The element.
 */
async function settle(element: Graphty): Promise<void> {
    await operationQueueOf(element.graph).waitForCompletion();
    await dispatcherOf(element.graph.getSession()).lane.settled();
    await element.session.styles.settled();
    await element.waitForStableFrame();
}

/**
 * A mounted element on the batched path, its nodes on a grid in view, each carrying its own value.
 * @returns The element.
 */
async function mounted(): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.renderPath = "batched";
    element.layout = "fixed";
    element.style.display = "block";
    element.style.width = "400px";
    element.style.height = "300px";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.waitForStableFrame();
    const side = Math.ceil(Math.sqrt(ROWS));
    await element.session.data.addNodes(
        Array.from({ length: ROWS }, (_, at) => ({
            id: `n${String(at)}`,
            v: at,
            position: { x: (at % side) * 2, y: Math.floor(at / side) * 2, z: 0 },
        })),
    );
    await settle(element);
    element.zoomToFit();
    await settle(element);
    return element;
}

describe("recoloring every node each in its own color on the batched render path", () => {
    it("reads the mask once a chunk, keeps no paint for a row the batches draw, and sorts no distance list", async () => {
        const element = await mounted();
        const batches = element.graph.getNodeBatches();
        assert.isNotNull(batches, "the batched path draws the rows");
        const masks = (element.session as ElementSession).visibility.drawnMasks;
        const maskReads = vi.spyOn(masks, "nodes");
        const set = vi.spyOn(Map.prototype, "set");
        // A sort the render loop asks for, not the color scale's own walk of the values.
        const realSort = Float64Array.prototype.sort;
        let renderSorts = 0;
        vi.spyOn(Float64Array.prototype, "sort").mockImplementation(function (
            this: Float64Array,
            ...args: Parameters<Float64Array["sort"]>
        ) {
            if (this.length >= ROWS / 10 && (new Error().stack ?? "").includes("UpdateManager")) {
                renderSorts++;
            }
            return realSort.apply(this, args);
        });
        const recoloredBefore = batches.recolored;

        await element.session.styles.add({
            name: "Value",
            target: "node",
            selector: { match: "everything" },
            encode: { "node.color": { by: "data.v", scale: "linear", palette: "viridis" } },
        });
        await settle(element);

        assert.isAtLeast(batches.recolored - recoloredBefore, ROWS / 2, "the rows took their colors as colors alone");
        assert.isBelow(maskReads.mock.calls.length, ROWS / 100, "the mask is read once a chunk, not once a row");
        const keptPaints = set.mock.calls.filter(
            ([key, value]) =>
                typeof key === "number" && typeof value === "object" && value !== null && "meshKey" in value,
        );
        assert.isBelow(keptPaints.length, ROWS / 10, "a row the batches draw keeps no paint for the frame");
        assert.strictEqual(renderSorts, 0, "no list of every row's distance is sorted");
        const first = batches.columnRowOf(0)?.paint.color;
        const last = batches.columnRowOf(ROWS - 1)?.paint.color;
        assert.isDefined(first);
        assert.notDeepEqual(first, last, "each row is drawn in its own color");
    });
});
