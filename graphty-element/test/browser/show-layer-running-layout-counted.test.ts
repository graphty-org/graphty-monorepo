/**
 * @file Showing a hidden layer while the layout runs places each edge a bounded number of times, not once per frame
 * of the show's repaint (issue #10730).
 *
 * WHAT WENT WRONG. A repaint of every node is spread over frames. While the layout ran, each of those frames stepped
 * it, moved every node and so placed every edge again. Hidden edges cost nothing to place, so hiding the Everything
 * layer was quick; showing it again placed every edge on every frame of the repaint: about 2.2 s at 50,000 nodes on
 * "objects". Now the layout waits while a repaint is still spread over frames, and steps on once it is drawn. The
 * minimum-work mode splits the repaint into many frames, so the count shows.
 */

import "../../src/graphty-element";

import { afterAll, afterEach, assert, beforeAll, describe, it, vi } from "vitest";

import { Edge } from "../../src/Edge";
import { operationQueueOf } from "../../src/Graph";
import { MINIMUM_PAINT_BATCH, setMinimumWorkPerFrame } from "../../src/managers/minimumWork";

const SIZE = 200;
const NODES = Array.from({ length: SIZE }, (_unused, index) => ({ id: `n${String(index)}` }));
// A ring with chords: every node has edges, and the force layout takes many frames to come to rest.
const EDGES = NODES.flatMap((_node, index) => [
    { source: `n${String(index)}`, target: `n${String((index + 1) % SIZE)}` },
    { source: `n${String(index)}`, target: `n${String((index + 17) % SIZE)}` },
]);

beforeAll(() => {
    setMinimumWorkPerFrame(true);
});

afterAll(() => {
    setMinimumWorkPerFrame(false);
});

afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe("showing a hidden layer while the layout runs, objects", () => {
    it("places each edge a bounded number of times while the repaint is drawn", async () => {
        const element = document.createElement("graphty-element");
        element.renderPath = "objects";
        element.style.display = "block";
        element.style.width = "400px";
        element.style.height = "400px";
        document.body.append(element);
        await element.updateComplete;
        const { session, graph } = element;
        await session.config.set({ startingRows: true, editableBase: true });
        await session.data.addNodes(NODES);
        await session.data.addEdges(EDGES);
        // Seeded, so the layout runs the same steps on every run and is still running when the layer comes back.
        await graph.setLayout("force", { seed: 7 });
        await operationQueueOf(graph).waitForCompletion();
        const everything = session.styles.tree().find((row) => row.name === "Everything");
        assert.isDefined(everything, "a project with starting rows has an Everything row");

        const painter = graph.getStylePainter();
        const drawn = async (hidden: boolean): Promise<void> => {
            await session.styles.settled();
            await vi.waitFor(() => {
                assert.isFalse(painter.hasPendingNodes || painter.hasPendingEdges, "the repaint is drawn");
                for (const node of graph.getDataManager().nodes.values()) {
                    assert.strictEqual(node.hiddenByStyle, hidden, "every node is drawn as the layer says");
                }
                for (const edge of graph.getDataManager().edges.values()) {
                    assert.strictEqual(edge.isRenderVisible(), !hidden, "every edge is drawn as the layer says");
                }
            });
        };
        await session.styles.hideRow(everything.id, true);
        await drawn(true);
        assert.isTrue(graph.getLayoutManager().running, "the layout still runs when the layer is shown again");

        // Each update pass is one frame of the frame loop.
        const passes = vi.spyOn(graph.getUpdateManager() as unknown as { runUpdatePass: () => void }, "runUpdatePass");
        // The measured part of `Edge.update`, run only for an edge whose ends moved or were measured again.
        const placed = vi.spyOn(Edge.prototype as unknown as { followLayout: () => void }, "followLayout");
        const updates = vi.spyOn(Edge.prototype, "update");
        await session.styles.hideRow(everything.id, false);
        await drawn(false);

        const placements = placed.mock.calls.length;
        const frames = passes.mock.calls.length;
        const visits = updates.mock.calls.length;
        vi.restoreAllMocks();
        assert.isAtLeast(frames, SIZE / MINIMUM_PAINT_BATCH / 2, "the repaint was spread over many frames");
        // An edge is placed when it is painted, or by a frame that moved its nodes. Placed on every frame of the
        // repaint, it was about the frame count times the edges.
        assert.isAtMost(placements, 3 * EDGES.length, `edge placements over ${String(frames)} frames`);
        // Every edge visited on each frame the layout stepped: about 36 visits an edge before.
        assert.isAtMost(visits, 6 * EDGES.length, `edge visits over ${String(frames)} frames`);
    });
});
