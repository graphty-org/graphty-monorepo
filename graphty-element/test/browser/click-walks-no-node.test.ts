/**
 * @file A click that selects a node on a graph at rest reads no other node's position (issue #11052).
 *
 * On master the frames after a selection each walked every node (`UpdateManager.nodesMoved`) to ask whether one moved:
 * at 100,000 nodes on the objects path that walk, run on each of the five frames after the click, held the first
 * click's drawn halo back 290 ms on a real GPU. What is asserted is counted work: the reads of `Node.drawnPosition`
 * from the click to the finished frame stay the same whether the graph has 1,000 or 4,000 nodes.
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import { Node } from "../../src/Node";
import { drawn, framedGrid } from "../helpers/first-selection";
import { click } from "./../helpers/real-input";

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * Count the reads of `Node.drawnPosition` while work runs.
 * @param work - The work.
 * @returns How many times it was read.
 */
async function countPositionReads(work: () => Promise<void>): Promise<number> {
    const descriptor = Object.getOwnPropertyDescriptor(Node.prototype, "drawnPosition");
    const read = descriptor?.get;
    assert.isDefined(read, "Node.drawnPosition is a getter");
    let reads = 0;
    Object.defineProperty(Node.prototype, "drawnPosition", {
        ...descriptor,
        get(this: Node) {
            reads++;
            return read.call(this) as unknown;
        },
    });
    try {
        await work();
    } finally {
        Object.defineProperty(Node.prototype, "drawnPosition", descriptor ?? {});
    }

    return reads;
}

/**
 * Click the middle node of a grid at rest and count the position reads until the selection is drawn.
 * @param count - How many nodes.
 * @returns The reads.
 */
async function readsForClick(count: number): Promise<number> {
    const grid = await framedGrid(count, "2d", cleanups);
    const reads = await countPositionReads(async () => {
        await click(grid.element, grid.at);
        await drawn(grid.element);
    });
    assert.deepEqual(grid.element.session.selection.nodes, [grid.id], "the click selected the node");
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }

    return reads;
}

describe("a click on a graph at rest", () => {
    it("reads as many node positions at 4,000 nodes as at 1,000", async () => {
        const small = await readsForClick(1_000);
        const large = await readsForClick(4_000);
        assert.isAtMost(
            large,
            small + 50,
            `position reads for one click: ${String(small)} at 1,000, ${String(large)} at 4,000`,
        );
    });
});
