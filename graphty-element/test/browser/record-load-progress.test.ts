/**
 * @file A large record load through `nodeData` / `edgeData` shows its progress, and its first paint does no work for
 * edges that were never placed.
 *
 * A load of 100,000 nodes and 1,000,000 edges assigned to `nodeData` / `edgeData` on the "objects" path published no
 * `task: "load"` progress and drew no frame for half a minute: the edges were written in one task (issue #11646). Its
 * first paint then counted every node as resized and walked all 2,000,000 edge ends to measure them again, although
 * none had been placed (issue #11647).
 *
 * Counted, not timed: the changes the session publishes, the frames drawn between them, and the edge ends walked.
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it, vi } from "vitest";

import type { Graphty } from "../../index.js";
import { Edge } from "../../src/Edge";
import { operationQueueOf } from "../../src/Graph";
import { dataManagerInternals } from "../../src/managers/DataManager";
import type { ProgressChange } from "../../src/session/shared";

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/** Nodes in the grid. */
const NODES = 500;
/** Grid columns. */
const COLUMNS = 25;

/**
 * An element on the "objects" path with nothing loaded yet.
 * @returns The element.
 */
async function mounted(): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.renderPath = "objects";
    element.style.display = "block";
    element.style.width = "600px";
    element.style.height = "400px";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await element.setViewMode("2d");
    await operationQueueOf(element.graph).waitForCompletion();
    return element;
}

/**
 * Nodes on a fixed grid.
 * @returns The records.
 */
function nodes(): Record<string, unknown>[] {
    return Array.from({ length: NODES }, (_, i) => ({
        id: `n${String(i)}`,
        position: { x: (i % COLUMNS) * 2, y: Math.floor(i / COLUMNS) * 2, z: 0 },
    }));
}

/**
 * Edges between grid nodes, `count` of them, repeats included.
 * @param count - How many.
 * @returns The records.
 */
function edges(count: number): Record<string, unknown>[] {
    return Array.from({ length: count }, (_, i) => ({
        source: `n${String(i % NODES)}`,
        target: `n${String((i * 7 + 1) % NODES)}`,
        k: i,
    }));
}

/**
 * Assign the records, and wait until the graph is loaded, laid out and drawn.
 * @param element - The element.
 * @param edgeCount - How many edges.
 */
async function load(element: Graphty, edgeCount: number): Promise<void> {
    element.nodeData = nodes();
    element.edgeData = edges(edgeCount);
    await operationQueueOf(element.graph).waitForCompletion();
    await element.graph.setLayout("fixed", { dim: 2 });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForSettled();
    await element.waitForStableFrame();
}

describe("a large edgeData load (issue #11646)", () => {
    it("publishes load progress, with frames drawn between, and writes every record in order", async () => {
        const element = await mounted();
        const count = 25_000;
        const changes: { change: ProgressChange; frame: number }[] = [];
        let frames = 0;
        let counting = true;
        const tick = (): void => {
            frames++;
            if (counting) {
                requestAnimationFrame(tick);
            }
        };
        requestAnimationFrame(tick);
        const off = element.session.on("progress:changed", (change) => {
            if (change.task === "load") {
                changes.push({ change, frame: frames });
            }
        });
        try {
            await load(element, count);
        } finally {
            off();
            counting = false;
        }

        assert.isAbove(changes.length, 2, "a change at the start, at least one along the way, and an end");
        const [first] = changes;
        const last = changes[changes.length - 1];
        assert.deepInclude(first.change, { phase: "progress", completed: 0, total: count, fraction: 0 });
        assert.deepInclude(last.change, {
            phase: "end",
            outcome: "succeeded",
            completed: count,
            total: count,
            fraction: 1,
        });
        const completed = changes.map(({ change }) => change.completed);
        assert.deepEqual(
            completed,
            [...completed].sort((a, b) => a - b),
            "the records written only go up",
        );
        assert.isAbove(last.frame, first.frame, "the page drew a frame while the edges were written");

        // The same graph a write in one task leaves: every record, in the order it was given.
        const held = element.edgeData ?? [];
        assert.strictEqual(held.length, count);
        assert.deepEqual(
            held.map((record) => record.k),
            Array.from({ length: count }, (_, i) => i),
        );
        assert.strictEqual(element.graph.getDataManager().edges.size, count);
    });

    it("publishes nothing for a small one", async () => {
        const element = await mounted();
        const changes: ProgressChange[] = [];
        const off = element.session.on("progress:changed", (change) => {
            if (change.task === "load") {
                changes.push(change);
            }
        });
        try {
            await load(element, 100);
        } finally {
            off();
        }

        assert.deepEqual(changes, []);
        assert.strictEqual(element.edgeData?.length, 100);
    });
});

/**
 * Edges between grid nodes, `count` of them, each joining a pair no other joins: no edge's fan changes as another arrives.
 * @param count - How many; at most fifty for each node.
 * @returns The records.
 */
function distinctEdges(count: number): Record<string, unknown>[] {
    return Array.from({ length: count }, (_, i) => {
        const source = i % NODES;
        return { source: `n${String(source)}`, target: `n${String((source + Math.floor(i / NODES) + 1) % NODES)}` };
    });
}

describe("the frames between the slices of a large edgeData load (issue #11656)", () => {
    // The frame after each slice of a paced write follows an add of thousands of edges to a graph that holds more: it
    // places the edges added since the last frame. Each slice is driven here as its own add, so every one is followed by
    // a frame, however fast the machine writes.
    it("place the edges an add of thousands brought, not every edge of the graph", async () => {
        const element = await mounted();
        const all = distinctEdges(20_000);
        const first = 10_000;
        const slice = 5_000;
        element.nodeData = nodes();
        element.edgeData = all.slice(0, first);
        await operationQueueOf(element.graph).waitForCompletion();
        await element.graph.setLayout("fixed", { dim: 2 });
        await operationQueueOf(element.graph).waitForCompletion();
        await element.waitForSettled();
        await element.waitForStableFrame();

        const update = vi.spyOn(Edge.prototype, "update");
        const placed: number[] = [];
        try {
            for (let at = first; at < all.length; at += slice) {
                update.mockClear();
                await element.session.data.addEdges(all.slice(at, at + slice));
                await operationQueueOf(element.graph).waitForCompletion();
                await element.waitForStableFrame();
                placed.push(update.mock.calls.length);
            }
        } finally {
            update.mockRestore();
        }

        // A walk of every edge after each add placed 15,000, then 20,000: the whole graph each time.
        assert.lengthOf(placed, 2);
        for (const each of placed) {
            assert.isAtMost(each, 2 * slice, "edges placed after an add of 5,000");
        }
        assert.strictEqual(element.graph.getDataManager().edges.size, all.length);
    });
});

describe("the first paint of a record load (issue #11647)", () => {
    it("walks no edge end to measure it again until an edge has been placed", async () => {
        const element = await mounted();
        // A shape other than the default, as the 100,000-node measurement drew: every node is reshaped on its first
        // paint, which is what asked for its edges' ends to be measured again.
        await element.session.styles.add({
            name: "boxes",
            target: "node",
            selector: { match: "everything" },
            set: { "node.shape": "box" },
        });
        const dataManager = element.graph.getDataManager();
        const before = dataManagerInternals.edgesWalkedByEnd(dataManager);
        await load(element, 2_000);
        assert.strictEqual(
            dataManagerInternals.edgesWalkedByEnd(dataManager) - before,
            0,
            "no edge was placed when the nodes were first painted",
        );

        // Placed now: resizing every node measures their edges' ends again.
        const placed = dataManagerInternals.edgesWalkedByEnd(dataManager);
        await element.session.styles.add({
            name: "bigger",
            target: "node",
            selector: { match: "everything" },
            set: { "node.size": 3 },
        });
        await element.graph.waitForPainted();
        await element.waitForStableFrame();
        assert.isAbove(dataManagerInternals.edgesWalkedByEnd(dataManager) - placed, 0);
    });
});
