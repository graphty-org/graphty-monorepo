/**
 * @file Turning labels on for a large graph builds them over many frames, not in one.
 *
 * WHAT WENT WRONG. A frame's node batch is sized from how fast the last batch painted. After a color pass, which
 * paints a node in microseconds, that speed said every node fits in the frame, and the batch then built a label for
 * each of them (about half a millisecond each): 10,000 labels in one 7 s task, with the page frozen and no frame
 * drawn until it ended. A batch that rebuilds no mesh now looks at the clock as it goes and leaves the rest for the
 * next frame once it has painted a REPAINT_FRAMES-th of the graph.
 *
 * Counted, not timed: the labels each frame adds. Before the fix one frame added all of them.
 *
 * Spread over frames in row order, the label of the node a reader zoomed in on waited for every row before it: a node
 * in the middle of 10,000 got its label 16 frames, seconds, after labels were turned on (issue #10800). The nodes in
 * view, nearest first, now go first. Counted: the frame the zoomed-in node's label is built on.
 */

import { afterEach, assert, describe, it } from "vitest";

import { Graph } from "../../src/Graph";
import { dataManagerInternals } from "../../src/managers/DataManager";
import type { Node } from "../../src/Node";

/**
 * The nodes built so far, building none: under "batched" reading `getNodes()` would build every row a `Node`.
 * @param graph - The graph.
 * @returns They.
 */
function built(graph: Graph): Node[] {
    return [...dataManagerInternals.builtNodes(graph.getDataManager())];
}

const COUNT = 10_000;
const SIDE = Math.ceil(Math.sqrt(COUNT));
const NODES = Array.from({ length: COUNT }, (_unused, index) => ({
    id: `n${String(index)}`,
    position: { x: (index % SIDE) * 2, y: Math.floor(index / SIDE) * 2, z: 0 },
}));

/**
 * The most labels one frame may add: far below every node, and well above a REPAINT_FRAMES-th of them plus what a
 * slow software-rendered frame's budget fits.
 */
const MOST_PER_FRAME = COUNT / 4;

const cleanups: (() => void)[] = [];

/**
 * Label every node, and wait for the labels to be drawn.
 * @param graph - The graph.
 */
async function turnLabelsOn(graph: Graph): Promise<void> {
    await graph.getSession().styles.add({
        name: "labels",
        target: "node",
        selector: { match: "everything" },
        set: { "node.label": "label" },
    });
    await graph.waitForPainted();
    await graph.waitForStableFrame();
}

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

// Both render paths: under "batched" a row's label was built when the batch's row builds ended, out of the clock's
// sight, so one frame built every label (0.5 s at 1,000 nodes in the graphty app), and a row has no `Node` to rank
// by view until its label builds one.
describe.each(["objects", "batched"] as const)("turning labels on for nodes drawn %s", (path) => {
    it("builds the labels over several frames after a cheap color pass", async () => {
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
        graph.setRenderPath(path);
        await graph.addNodes(NODES);
        await graph.setLayout("fixed", { dim: 3 });
        await graph.waitForStableFrame();

        // A cheap repaint first: its speed is what sized the label build's batch.
        const { styles } = graph.getSession();
        await styles.add({
            name: "every node red",
            target: "node",
            selector: { match: "everything" },
            set: { "node.color": "#ff0000" },
        });
        await graph.waitForPainted();

        const labeled = (): number => built(graph).filter((node) => node.label !== undefined).length;
        const perFrame: number[] = [];
        let before = labeled();
        const observer = graph.scene.onAfterRenderObservable.add(() => {
            const now = labeled();
            if (now > before) {
                perFrame.push(now - before);
            }

            before = now;
        });

        try {
            await styles.add({
                name: "labels",
                target: "node",
                selector: { match: "everything" },
                set: { "node.label": "label" },
            });
            await graph.waitForPainted();
            await graph.waitForStableFrame();
        } finally {
            graph.scene.onAfterRenderObservable.remove(observer);
        }

        assert.strictEqual(labeled(), COUNT, "every node has its label in the end");
        assert.isAtMost(Math.max(...perFrame), MOST_PER_FRAME, `labels added per frame: ${JSON.stringify(perFrame)}`);
    });

    // Under "batched" a labeled row builds its `Node` in the batch that paints it, and the build queued the row to be
    // painted again: the queue stayed at every row but one for the whole label build, and every row was then painted a
    // second time (issue #11649). Counted: the rows the repaint takes.
    it("paints each node once when labels are turned on", async () => {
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
        graph.setRenderPath(path);
        const few = NODES.slice(0, 2000);
        await graph.addNodes(few);
        await graph.setLayout("fixed", { dim: 3 });
        await graph.waitForStableFrame();

        const painter = graph.getStylePainter();
        let taken = 0;
        const take = painter.takeNodes.bind(painter);
        painter.takeNodes = (limit) => {
            const rows = take(limit);
            taken += rows.length;
            return rows;
        };

        try {
            await turnLabelsOn(graph);
        } finally {
            painter.takeNodes = take;
        }

        assert.strictEqual(
            built(graph).filter((node) => node.label !== undefined).length,
            few.length,
            "every node has its label",
        );
        assert.strictEqual(taken, few.length, "rows the label repaint painted");
    });

    it("builds the label of the node a reader zoomed in on first", async () => {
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
        graph.setRenderPath(path);
        await graph.addNodes(NODES);
        await graph.setLayout("fixed", { dim: 3 });
        await graph.waitForStableFrame();
        // A node in the middle of the rows: in row order half the graph's labels come before its own.
        const target = `n${String(COUNT / 2 + SIDE / 2)}`;
        await graph.zoomToNodes([target]);
        await graph.waitForStableFrame();

        const labeled = (): number => built(graph).filter((node) => node.label !== undefined).length;
        const targetLabeled = (): boolean => built(graph).find((node) => node.id === target)?.label !== undefined;
        const perFrame: number[] = [];
        let framesBeforeTarget = -1;
        const observer = graph.scene.onAfterRenderObservable.add(() => {
            const now = labeled();
            if (now > 0) {
                perFrame.push(now);
            }
            if (framesBeforeTarget < 0 && targetLabeled()) {
                framesBeforeTarget = perFrame.length - 1;
            }
        });

        try {
            await turnLabelsOn(graph);
        } finally {
            graph.scene.onAfterRenderObservable.remove(observer);
        }

        assert.strictEqual(labeled(), COUNT, "every node has its label in the end");
        assert.isAbove(perFrame.length, 1, `the build is spread over frames: ${JSON.stringify(perFrame)}`);
        assert.strictEqual(
            framesBeforeTarget,
            0,
            `the zoomed-in node's label is built on the first frame that builds labels (labels so far by frame: ${JSON.stringify(perFrame)})`,
        );
    });
});

// Labels kept off the nodes and edges they cover (`labels.avoidNodesAndEdges`, on in the graphty app) are placed
// against every node and edge on screen. Read through the graph's node and edge maps, that built a `Node` (with its
// label) for every batched row, and an `Edge` for every edge, in one frame: 0.7 s at 1,000 rows and 2 s at 5,000 the
// first time labels were turned on. Counted: the Nodes built to label one row.
describe("labels avoiding nodes and edges, on nodes drawn batched", () => {
    it("builds no Node for a row it does not label", async () => {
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
        graph.setLayoutBehavior({ labels: { declutter: false, avoidNodesAndEdges: true } });
        const few = NODES.slice(0, 1000);
        await graph.addNodes(few);
        await graph.addEdges(few.slice(1).map((node, at) => ({ src: few[at].id, dst: node.id })));
        await graph.setLayout("fixed", { dim: 3 });
        await graph.waitForStableFrame();
        const manager = graph.getDataManager();
        assert.strictEqual(dataManagerInternals.nodesBuilt(manager), 0, "every row is drawn with no Node");

        await graph.getSession().styles.add({
            name: "one label",
            target: "node",
            selector: { match: "ids", nodes: ["n0"] },
            set: { "node.label": "label" },
        });
        await graph.waitForPainted();
        await graph.waitForStableFrame();

        assert.strictEqual(built(graph).find((node) => node.id === "n0")?.label !== undefined, true, "n0 is labeled");
        assert.isAtMost(dataManagerInternals.nodesBuilt(manager), 1, "Nodes built to label one row");
        assert.strictEqual(dataManagerInternals.edgesBuilt(manager), 0, "Edges built to label one row");
    });
});
