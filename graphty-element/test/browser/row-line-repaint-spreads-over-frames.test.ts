/**
 * @file Under `renderPath: "batched"`, a repaint of edges drawn as row lines (no `Edge` each) keeps to a frame's share
 * once the frame's time is up, as a repaint of `Edge`s does (issue #11470).
 *
 * WHAT WENT WRONG. A frame paints at least a `REPAINT_FRAMES`-th of the edges whatever the clock says, and counted
 * that share in `Edge`s. A row line comes back with no `Edge`, so the count never reached the share and the frame
 * painted every waiting row line: showing a layer over the 100,000 edges of the 50k staff file spent about 290 ms of
 * its first frame on them.
 *
 * The clock moves on at every read, so every frame here is past its time as soon as it starts.
 */

import { afterEach, assert, beforeEach, describe, it, vi } from "vitest";

import { Graph } from "../../src/Graph";
import { REPAINT_FRAMES } from "../../src/managers/UpdateManager";

// Enough nodes that every edge joins two different nodes, and no two edges the same pair one way.
const NODES = 129;
// A share (EDGES / REPAINT_FRAMES) well under all of them, and several batches of 1,024 rows.
const EDGES = 128 * REPAINT_FRAMES;

describe("a repaint of row lines", () => {
    let container: HTMLElement;
    let graph: Graph;

    beforeEach(async () => {
        container = document.createElement("div");
        container.style.width = "480px";
        container.style.height = "320px";
        document.body.appendChild(container);
        graph = new Graph(container);
        await graph.init();
        graph.setRenderPath("batched");
        await graph.setLayout("fixed", { dim: 3 });
    });

    afterEach(() => {
        graph.dispose();
        container.remove();
    });

    it("paints a frame's share of them, not every one, once the frame's time is up", async () => {
        await graph.addNodes(
            Array.from({ length: NODES }, (_unused, index) => ({
                id: index,
                position: { x: (index % 12) * 2, y: Math.floor(index / 12) * 2, z: 0 },
            })),
        );
        await graph.addEdges(
            Array.from({ length: EDGES }, (_unused, index) => ({
                src: index % NODES,
                dst: ((index % NODES) + 1 + Math.floor(index / NODES)) % NODES,
            })),
        );
        await graph.waitForPainted();
        assert.equal(graph.rowCounts.objectEdges, 0, "every edge is a row line");

        const painter = graph.getStylePainter();
        // every edge waits to be drawn again, as after a layer over all of them is shown
        painter.invalidate(0, EDGES);
        let clockAt = performance.now();
        const clock = vi.spyOn(performance, "now").mockImplementation(() => (clockAt += 1000));
        try {
            graph.getUpdateManager().update(16);
        } finally {
            clock.mockRestore();
        }

        const painted = EDGES - painter.pendingEdgeCount;
        assert.isAtLeast(painted, EDGES / REPAINT_FRAMES, "a frame paints at least its share");
        assert.isAbove(
            painter.pendingEdgeCount,
            0,
            `a frame past its time leaves the rest (painted ${String(painted)})`,
        );

        await graph.waitForPainted();
        assert.equal(painter.pendingEdgeCount, 0, "the frames after paint the rest");
        assert.equal(graph.rowCounts.objectEdges, 0, "and every edge is still a row line");
    });
});
