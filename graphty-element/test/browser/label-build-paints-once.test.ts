/**
 * @file Turning labels on for a large batched graph paints each row once and builds each row one label (issue #11695).
 *
 * The label build is spread over frames, with the rows in view first. While it ran, the queue of rows waiting to be
 * painted stayed near every row for many frames as each frame took thousands, so rows looked painted more than once,
 * each time building a label (a canvas, a texture and an upload). Counted, not timed: how often each row is taken
 * from the queue, how many labels are built, how often a row's paint is read and how many `Node`s are placed in the
 * view by their bounds, with the camera zoomed in on one node so the build starts with the rows in view, and again
 * after labels were turned off, when every row has its `Node`.
 *
 * What the frames before the first drawn label spent at 50,000 nodes: reading the paints of the 1,563 rows a batch
 * planned when the first frame paints 32 of them (about 113 ms), putting every `Node` through its bounds to rank the
 * view (about 55 ms), and reading each built row's paint a second time in its build.
 */

import { afterEach, assert, describe, it } from "vitest";

import { Graph, operationQueueOf } from "../../src/Graph";
import { dataManagerInternals } from "../../src/managers/DataManager";
import { paintCounters } from "../../src/managers/StylePainter";
import { REPAINT_FRAMES } from "../../src/managers/UpdateManager";
import { RichTextLabel } from "../../src/meshes/RichTextLabel";
import { Node } from "../../src/Node";

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

describe.each([2500, 10_000])("turning labels on at %i batched nodes", (count) => {
    it("paints each row once and builds each row one label", async () => {
        const side = Math.ceil(Math.sqrt(count));
        // The least a frame of the repaint paints: a REPAINT_FRAMES-th of the graph, never under 128.
        const least = Math.max(128, Math.ceil(count / REPAINT_FRAMES));
        const container = document.createElement("div");
        container.style.width = "480px";
        container.style.height = "320px";
        document.body.appendChild(container);
        const graph = new Graph(container);
        cleanups.push(() => {
            graph.dispose();
            container.remove();
        });
        await graph.init();
        graph.setRenderPath("batched");
        await graph.addNodes(
            Array.from({ length: count }, (_unused, index) => ({
                id: `n${String(index)}`,
                name: `node ${String(index)}`,
                position: { x: (index % side) * 2, y: Math.floor(index / side) * 2, z: 0 },
            })),
        );
        await graph.setLayout("fixed", { dim: 3 });
        await graph.waitForStableFrame();
        // A node in the middle of the rows, so the rows in view go ahead of the rest.
        await graph.zoomToNodes([`n${String(Math.floor(count / 2 + side / 2))}`]);
        await graph.waitForStableFrame();

        const painter = graph.getStylePainter();
        const takes = new Map<number, number>();
        const take = painter.takeNodes.bind(painter);
        painter.takeNodes = (limit) => {
            const rows = take(limit);
            for (const row of rows) {
                takes.set(row, (takes.get(row) ?? 0) + 1);
            }
            return rows;
        };
        const labels = RichTextLabel.prototype as unknown as { _create: () => void };
        const create = labels._create;
        let built = 0;
        labels._create = function (this: RichTextLabel) {
            built++;
            create.call(this);
        };
        // Paints read: each read builds a row's look, and a batch read the paints of every row it planned whether it
        // took them or not.
        let reads = 0;
        const nodePaint = painter.nodePaint.bind(painter);
        painter.nodePaint = (row) => {
            reads++;
            return nodePaint(row);
        };
        // Nodes placed in the view by their bounds, each computing its world matrix.
        const nodes = Node.prototype;
        const inFrustum = nodes.isDrawnInFrustum;
        let bounded = 0;
        nodes.isDrawnInFrustum = function (this: Node, planes) {
            bounded++;
            return inFrustum.call(this, planes);
        };
        cleanups.unshift(() => {
            painter.takeNodes = take;
            painter.nodePaint = nodePaint;
            labels._create = create;
            nodes.isDrawnInFrustum = inFrustum;
        });

        const { styles } = graph.getSession();
        const layer = {
            name: "labels",
            target: "node" as const,
            selector: { match: "everything" as const },
            // Read from each node's name, as the app's labels are: every row's words differ.
            encode: { "node.label": { by: "data.name" } },
        };
        // Twice: the second time every row already has the `Node` its first label built, as when a reader turns
        // labels off and on again.
        for (const round of ["first", "again"]) {
            takes.clear();
            built = 0;
            reads = 0;
            bounded = 0;
            const wordsBefore = paintCounters.wordsWritten;
            const { id } = await styles.add(layer);
            await graph.waitForPainted();
            await graph.waitForStableFrame();

            const twice = [...takes].filter(([, times]) => times > 1).length;
            assert.strictEqual(takes.size, count, `${round}: rows the label repaint painted`);
            assert.strictEqual(twice, 0, `${round}: rows the label repaint painted more than once`);
            assert.strictEqual(built, count, `${round}: labels built`);
            const labeled = [...dataManagerInternals.builtNodes(graph.getDataManager())].filter(
                (node) => node.label !== undefined,
            ).length;
            assert.strictEqual(labeled, count, `${round}: every node has its label`);
            // Each row's paint read once, and once more for the nearest rows the view ranking checked (at most twice
            // a frame's least share). Before: every built row read twice, and a batch read every row it planned.
            assert.isAtMost(reads, count + 2 * least, `${round}: row paints read`);
            // Rows a batch draws are ranked by their row, built `Node` or not: before, a second build put each of the
            // 50,000 `Node`s through its bounds, a world matrix each.
            assert.strictEqual(bounded, 0, `${round}: Nodes placed in the view by their bounds`);
            // Rows a batch draws are ranked by their look's mesh key, which their words do not change: each row's words
            // are written into its paint once, when it is painted. Before, the ranking wrote them for the 2 * least
            // rows it checked as well, and the frames that painted them wrote them again (issue #11695).
            if (round === "first") {
                assert.isAtMost(paintCounters.wordsWritten - wordsBefore, count, `${round}: row words written`);
            }

            await styles.remove(id);
            await graph.waitForPainted();
            await graph.waitForStableFrame();
        }
    });
});

// A frame pumped by hand with no frame time (`Graph.update()`, and a layout that reads node sizes) applies the whole
// repaint: the first frame's cut to the nearest rows, and the stop before a chunk that rebuilds a mesh, are for frames
// the render loop keeps short.
it("applies the whole label repaint in one unbounded frame, shapes changed late in the rows included", async () => {
    const count = 2500;
    const side = Math.ceil(Math.sqrt(count));
    const container = document.createElement("div");
    container.style.width = "480px";
    container.style.height = "320px";
    document.body.appendChild(container);
    const graph = new Graph(container);
    cleanups.push(() => {
        graph.dispose();
        container.remove();
    });
    await graph.init();
    graph.setRenderPath("batched");
    await graph.addNodes(
        Array.from({ length: count }, (_unused, index) => ({
            id: `n${String(index)}`,
            position: { x: (index % side) * 2, y: Math.floor(index / side) * 2, z: 0 },
        })),
    );
    await graph.setLayout("fixed", { dim: 3 });
    await graph.waitForStableFrame();
    graph.engine.stopRenderLoop();

    const { styles } = graph.getSession();
    await styles.add({
        name: "labels",
        target: "node",
        selector: { match: "everything" },
        set: { "node.label": "label" },
    });
    // Rows far past the first frame's share, whose new shape rebuilds their mesh.
    const late = Array.from({ length: 8 }, (_unused, at) => `n${String(count - 1 - at)}`);
    await styles.add({
        name: "late boxes",
        target: "node",
        selector: { match: "ids", nodes: late },
        set: { "node.shape": "box" },
    });
    await operationQueueOf(graph).waitForCompletion();
    await styles.settled();
    graph.update();

    assert.strictEqual(graph.getStylePainter().pendingNodeCount, 0, "rows left waiting after one unbounded frame");
    const labeled = [...dataManagerInternals.builtNodes(graph.getDataManager())].filter(
        (node) => node.label !== undefined,
    ).length;
    assert.strictEqual(labeled, count, "every node has its label");
});
