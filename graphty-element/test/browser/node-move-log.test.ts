/**
 * @file The edge walk learns from one log whether a node is drawn somewhere new since its last walk (issue #10871).
 *
 * A graph at rest places no edge, however many more frames it draws, and a `Node` built for a row a batch draws, put
 * where its row already is, still has its edges placed. The other writers each have their own edges-follow test: a
 * running layout and a drag (edges-follow-running-layout.test.ts), a transition (edges-follow-through-a-transition and
 * transitions/layout-transition.test.ts) and a GPU landing (gpu-landing-arrowed-edges.test.ts).
 *
 * Counted in `Edge.update` calls, never timed. The fixture adds its data after the first frame, so on the batched path
 * rows are stored with no `Node` (the graphty app's state).
 */

import { afterEach, assert, describe, it, vi } from "vitest";

import { Edge } from "../../src/Edge";
import { dataManagerInternals } from "../../src/managers/DataManager";
import { drawnFrames } from "../helpers/drawn-frames";
import { assertLazy, cleanUp, IDS, JOINS, mounted } from "../helpers/edges-follow";

afterEach(() => {
    vi.restoreAllMocks();
    cleanUp();
});

/** Frames drawn after the picture is final. */
const FRAMES = 5;

describe.each(["objects", "batched"] as const)("on the %s path", (path) => {
    it.each([
        { view: "2d", kind: "arrow" },
        { view: "3d", kind: "arrow" },
        { view: "2d", kind: "curved" },
    ] as const)("a graph of $kind edges at rest in $view places no edge on its next frames", async ({ view, kind }) => {
        const element = await mounted(path, view, kind);
        assertLazy(element);
        const updates = vi.spyOn(Edge.prototype, "update");
        await drawnFrames(element.graph.getScene(), FRAMES);
        assert.strictEqual(updates.mock.calls.length, 0, "no edge is placed again while nothing moves");
    });
});

describe("a Node built for a row a batch draws", () => {
    it("has its edges placed on the next frame", async () => {
        const element = await mounted("batched", "2d", "curved");
        assertLazy(element);
        const manager = element.graph.getDataManager();
        // a node whose row has no Node yet; a curved edge is drawn by its `Edge` object
        const built = new Set(Array.from(dataManagerInternals.builtNodes(manager), (node) => String(node.id)));
        const edgesOf = (of: string): Edge[] => [...dataManagerInternals.builtEdgesAt(manager, of)];
        const id = IDS.find((candidate) => !built.has(candidate));
        assert.isDefined(id, "a row has no Node");
        const updates = vi.spyOn(Edge.prototype, "update");
        const count = dataManagerInternals.nodesBuilt(manager);
        const log = element.graph.getRowTable()?.moveLog;
        assert.isDefined(log, "the batched path has a row table");
        assert.isFalse(log.take().moved, "nothing moved at rest");
        assert.isDefined(element.graph.getNode(id), "the Node is built");
        // the build itself marks a move: the place the Node is put at comes only on the next frame (#9739)
        assert.isTrue(log.take().moved, "building the Node marks a move");
        assert.strictEqual(dataManagerInternals.nodesBuilt(manager), count + 1, "exactly that Node was built");
        assert.isAbove(element.rowCounts.batchedNodes, 0, "a batch still draws the other rows");
        await drawnFrames(element.graph.getScene(), 2);
        const placed = new Set<unknown>(updates.mock.contexts);
        const own = edgesOf(id);
        assert.isAbove(own.length, 0, "the node's edges are built");
        assert.isTrue(
            own.every((edge) => placed.has(edge)),
            `every edge of ${id} is placed (${String(JOINS.filter((pair) => pair.includes(id)).length)} joins)`,
        );
    });
});
