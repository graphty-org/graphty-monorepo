/**
 * @file The frame's node walk follows only the rows the coordinate lane says changed, which is right while one
 * engine has placed every node. A static engine that takes the nodes over afterwards placed each node from its own
 * answer, and its first publish changed only the rows where that answer differed from the lane: every other node
 * kept where it was first drawn, for good. Under a slow machine the CytoscapeSession story drew half its nodes at
 * the file's unscaled coordinates.
 *
 * Here the new engine's answer is the lane's for every row -- the same static layout asked for again builds a new
 * engine with the same answer -- so its publish changes no row, and only the walk owed to a new engine places them.
 */
import "../../src/graphty-element";

import { afterEach, assert, describe, it, vi } from "vitest";

import type { Graphty } from "../../index.js";
import { Node } from "../../src/Node";

const NODES = 12;

let mounted: Graphty | null = null;

afterEach(() => {
    vi.restoreAllMocks();
    mounted?.remove();
    mounted = null;
});

/**
 * Wait for the last change to reach the picture.
 * @param element - The element.
 */
async function drawn(element: Graphty): Promise<void> {
    await element.waitForSettled();
    await element.waitForStableFrame();
}

describe("a static engine that takes the nodes over", () => {
    it("places every node once, though its publish changed no row of the lane", async () => {
        const element = document.createElement("graphty-element");
        element.renderPath = "objects";
        element.style.width = "400px";
        element.style.height = "300px";
        element.style.display = "block";
        document.body.appendChild(element);
        mounted = element;
        await element.updateComplete;
        await vi.waitFor(() => {
            assert.isTrue(element.graph.initialized, "the element initialised its graph");
        });
        await element.graph.setLayout("circular");
        element.dataSource = "json";
        element.dataSourceConfig = {
            data: JSON.stringify({
                nodes: Array.from({ length: NODES }, (_, at) => ({ id: `n${String(at)}` })),
                edges: [],
            }),
        };
        await drawn(element);

        const nodes = [...element.graph.getDataManager().nodes.values()];
        assert.lengthOf(nodes, NODES);
        const engineBefore = element.graph.getLayoutManager().layoutEngine;
        const update = vi.spyOn(Node.prototype, "update");
        const placed = (): Map<Node, number> => {
            const counts = new Map<Node, number>();
            for (const node of update.mock.contexts as Node[]) {
                counts.set(node, (counts.get(node) ?? 0) + 1);
            }

            return counts;
        };

        // The same layout again: a new engine, whose answer is what the lane already holds.
        await element.graph.setLayout("circular");
        await drawn(element);
        assert.notStrictEqual(element.graph.getLayoutManager().layoutEngine, engineBefore, "a new engine");

        const counts = placed();
        for (const node of nodes) {
            assert.isAtLeast(counts.get(node) ?? 0, 1, `node ${String(node.id)} is placed under the new engine`);
        }

        // From then on a frame with no lane change places nothing.
        update.mockClear();
        await element.waitForStableFrame();
        await element.waitForStableFrame();
        assert.strictEqual(update.mock.calls.length, 0, "a frame with nothing moved places no node");
    });
});
