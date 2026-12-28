/**
 * @file A repaint too large for one frame paints the nodes in view first (issue #10800), and of those only the
 * nearest twice a batch's worth are ever checked. Ranking them sorted every node in view with a comparison of its
 * own: about 25 ms of the first frame of the PageRank layer's repaint at 100,000 nodes in the graphty app (issue
 * #11868). Counted: the comparisons every sort makes while the repaint is drawn.
 */

import { afterEach, assert, it } from "vitest";

import { Graph } from "../../src/Graph";

/** Every node in view, many more than one frame paints (a REPAINT_FRAMES-th, at least 128). */
const NODES = 3000;

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

it("ranks only the nearest nodes in view, not every one", async () => {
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
    await graph.setViewMode("2d");
    const side = Math.ceil(Math.sqrt(NODES));
    await graph.addNodes(
        Array.from({ length: NODES }, (_unused, index) => ({
            id: `n${String(index)}`,
            position: { x: (index % side) * 2, y: Math.floor(index / side) * 2, z: 0 },
        })),
    );
    await graph.setLayout("fixed", { dim: 2 });
    graph.zoomToFit();
    await graph.waitForStableFrame();

    const { sort } = Array.prototype;
    let comparisons = 0;
    Array.prototype.sort = function <T>(this: T[], compare?: (a: T, b: T) => number): T[] {
        return sort.call(
            this,
            compare &&
                ((a: T, b: T): number => {
                    comparisons++;
                    return compare(a, b);
                }),
        ) as T[];
    };
    try {
        // A new color for every node: a repaint that spans frames.
        await graph.getSession().styles.add({
            name: "recolored",
            target: "node",
            selector: { match: "everything" },
            set: { "node.color": "#ff8800" },
        });
        await graph.waitForPainted();
    } finally {
        Array.prototype.sort = sort;
    }

    // Before the fix every node in view was sorted: 27,530 comparisons for 3,000 nodes.
    assert.isBelow(
        comparisons,
        10000,
        `comparisons while ${String(NODES)} nodes were repainted: ${String(comparisons)}`,
    );
});
