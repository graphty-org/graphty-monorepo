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

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

// The "objects" path: under "batched" a row's label is built when the batch's row builds end, out of the clock's sight.
describe("turning labels on for nodes drawn as objects", () => {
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
        graph.setRenderPath("objects");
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

        const labeled = (): number => graph.getNodes().filter((node) => node.label !== undefined).length;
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
        graph.setRenderPath("objects");
        await graph.addNodes(NODES);
        await graph.setLayout("fixed", { dim: 3 });
        await graph.waitForStableFrame();
        // A node in the middle of the rows: in row order half the graph's labels come before its own.
        const target = `n${String(COUNT / 2 + SIDE / 2)}`;
        await graph.zoomToNodes([target]);
        await graph.waitForStableFrame();

        const labeled = (): number => graph.getNodes().filter((node) => node.label !== undefined).length;
        const targetLabeled = (): boolean => graph.getNodes().find((node) => node.id === target)?.label !== undefined;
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
            await graph.getSession().styles.add({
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
        assert.isAbove(perFrame.length, 1, `the build is spread over frames: ${JSON.stringify(perFrame)}`);
        assert.strictEqual(
            framesBeforeTarget,
            0,
            `the zoomed-in node's label is built on the first frame that builds labels (labels so far by frame: ${JSON.stringify(perFrame)})`,
        );
    });
});

/**
 * Turn labels on for a graph on the "batched" path, zoomed in on a node in the middle of the rows, and count what the
 * first frame that builds labels builds.
 * @param count - How many nodes.
 * @returns The labels built on that frame, and whether the zoomed-in node's label is one of them.
 */
async function firstBatchedLabelFrame(count: number): Promise<{ built: number; target: boolean; frames: number[] }> {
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
    const manager = graph.getDataManager();
    assert.strictEqual(dataManagerInternals.nodesBuilt(manager), 0, "every row is drawn with no Node");
    const target = `n${String(Math.floor(count / 2 + side / 2))}`;
    await graph.zoomToNodes([target]);
    await graph.waitForStableFrame();

    // Read from the built nodes only: listing every node would build a Node for each row.
    const labeled = (): Node[] =>
        [...dataManagerInternals.builtNodes(manager)].filter((node) => node.label !== undefined);
    const frames: number[] = [];
    let first: { built: number; target: boolean } | null = null;
    const engine = graph.scene.getEngine();
    const observer = engine.onEndFrameObservable.add(() => {
        const now = labeled();
        if (now.length > 0) {
            frames.push(now.length);
        }
        if (first === null && now.length > 0) {
            first = { built: now.length, target: now.some((node) => node.id === target) };
        }
    });

    try {
        // Each node's own text, as the graphty app's Label binding reads a column: one look per node.
        await graph.getSession().styles.add({
            name: "labels",
            target: "node",
            selector: { match: "everything" },
            encode: { "node.label": { by: "data.id", scale: "passthrough" } },
        } as never);
        await graph.waitForPainted();
        await graph.waitForStableFrame();
    } finally {
        engine.onEndFrameObservable.remove(observer);
    }

    assert.strictEqual(labeled().length, count, "every node has its label in the end");
    assert.isNotNull(first, "some frame built labels");
    return { ...(first as unknown as { built: number; target: boolean }), frames };
}

// Issue #10557: at 50,000 nodes on "batched" the label of the node a reader zoomed in on came seconds after the click,
// after the rows before it, 1,563 labels a frame. The nodes in view now go first there too, and the first frame builds
// only those, however large the graph.
describe("turning labels on for nodes drawn by batches", () => {
    it("builds the zoomed-in node's label on the first frame, which builds as many labels at 2,500 nodes as at 10,000", async () => {
        const small = await firstBatchedLabelFrame(2500);
        const large = await firstBatchedLabelFrame(10_000);
        const said = `first frame at 2,500: ${JSON.stringify(small)}; at 10,000: ${JSON.stringify(large)}`;
        assert.isTrue(small.target && large.target, `the zoomed-in node's label is on the first frame. ${said}`);
        assert.strictEqual(large.built, small.built, `labels the first frame builds. ${said}`);
    });
});
