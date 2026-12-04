/**
 * @file Hiding and showing the Everything layer on the batched render path does not wake a settled
 * layout that keeps nodes apart by their drawn size (`nodeGap`).
 *
 * A row a style hides is drawn by nothing. Shown again at the size it had, it is not resized, as a
 * hidden `Node` keeps its mesh and size: so the layout, at rest, is not stepped again and no node
 * moves. Before, every row shown again reported itself resized, which woke the layout and placed
 * every edge of every row again (issue #10730).
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";

const SIDE = 8;
const COUNT = SIDE * SIDE;

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * Wait for the queue, the styles and a stable frame.
 * @param element - The element.
 */
async function settled(element: Graphty): Promise<void> {
    await operationQueueOf(element.graph).waitForCompletion();
    await element.session.styles.settled();
    await element.waitForStableFrame();
}

/**
 * Where every node is.
 * @param element - The element.
 * @returns Each node's position, in id order.
 */
function positions(element: Graphty): number[][] {
    return Array.from({ length: COUNT }, (_, id) => {
        const at = element.session.positions.get(id);
        assert.isDefined(at, `node ${String(id)} has a position`);
        return [at?.x ?? 0, at?.y ?? 0, at?.z ?? 0];
    });
}

describe("hiding and showing a layer on the batched path", () => {
    it("leaves a settled nodeGap layout at rest", async () => {
        const element = document.createElement("graphty-element");
        element.renderPath = "batched";
        element.style.display = "block";
        element.style.width = "400px";
        element.style.height = "300px";
        document.body.appendChild(element);
        cleanups.push(() => {
            element.remove();
        });
        await element.updateComplete;
        await operationQueueOf(element.graph).waitForCompletion();
        await element.session.config.set({ startingRows: true, editableBase: true });
        await element.session.data.addNodes(Array.from({ length: COUNT }, (_, id) => ({ id })));
        await element.session.data.addEdges(Array.from({ length: COUNT - 1 }, (_, id) => ({ src: id, dst: id + 1 })));
        await element.graph.setLayout("ngraph", { seed: 5, dim: 2, nodeGap: 1 });
        await settled(element);
        assert.equal(element.rowCounts.batchedNodes, COUNT, "a batch draws every node");
        assert.isFalse(element.graph.getLayoutManager().running, "the layout came to rest");

        const layer = element.session.styles
            .list()
            .find((each) => each.name === "Everything" && each.target === "node");
        assert.isDefined(layer, "the starting rows include Everything");
        const id = layer?.id ?? "";
        const before = positions(element);
        for (let cycle = 0; cycle < 2; cycle++) {
            await element.session.styles.hideRow(id, true);
            await settled(element);
            await element.session.styles.hideRow(id, false);
            await settled(element);
        }

        assert.deepEqual(positions(element), before, "no node moved");
        assert.equal(element.rowCounts.batchedNodes, COUNT, "a batch draws every node again");
    });
});
