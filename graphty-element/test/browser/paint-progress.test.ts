/**
 * @file A repaint drawn over several frames reports its progress as `progress:changed` with `task: "paint"`.
 *
 * Turning labels on at 10,000 nodes drew for seconds and nothing said so, so an application had nothing to draw a
 * progress bar from (issue #11309). A repaint that spans frames now sends a change on each frame that leaves rows
 * waiting, and an end once every row is drawn; one drawn in a single frame sends nothing.
 *
 * Counted, not timed: the changes the session publishes.
 */

import { afterEach, assert, describe, it } from "vitest";

import { Graph } from "../../src/Graph";
import type { ProgressChange } from "../../src/session/shared";

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * A graph of `count` nodes on a grid, drawn as objects, at rest.
 * @param count - How many nodes.
 * @returns The graph.
 */
async function graphOf(count: number): Promise<Graph> {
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
    graph.setRenderPath("objects");
    await graph.addNodes(
        Array.from({ length: count }, (_unused, index) => ({
            id: `n${String(index)}`,
            position: { x: (index % side) * 2, y: Math.floor(index / side) * 2, z: 0 },
        })),
    );
    await graph.setLayout("fixed", { dim: 3 });
    await graph.waitForStableFrame();
    return graph;
}

/**
 * Turn labels on for every node and collect the paint progress published until the picture is final.
 * @param graph - The graph.
 * @returns The `task: "paint"` changes, in order.
 */
async function labelsOn(graph: Graph): Promise<ProgressChange[]> {
    const session = graph.getSession();
    const changes: ProgressChange[] = [];
    const off = session.on("progress:changed", (change) => {
        if (change.task === "paint") {
            changes.push(change);
        }
    });
    try {
        await session.styles.add({
            name: "labels",
            target: "node",
            selector: { match: "everything" },
            set: { "node.label": "label" },
        });
        await graph.waitForPainted();
        await graph.waitForStableFrame();
    } finally {
        off();
    }
    return changes;
}

describe("paint progress", () => {
    it("reports a label build spread over frames, and its end", async () => {
        const graph = await graphOf(10_000);
        const changes = await labelsOn(graph);

        const steps = changes.filter((change) => change.phase === "progress");
        const ends = changes.filter((change) => change.phase === "end");
        assert.isAtLeast(steps.length, 1, `a change while rows wait: ${JSON.stringify(changes)}`);
        assert.strictEqual(ends.length, 1, "one end");
        assert.strictEqual(changes.at(-1)?.phase, "end", "the end comes last");
        for (const [at, step] of steps.entries()) {
            assert.isNotNull(step.total);
            assert.isBelow(step.completed, step.total ?? 0, "a step leaves rows waiting");
            assert.strictEqual(step.fraction, step.completed / (step.total ?? 1));
            if (at > 0) {
                assert.isAtLeast(step.completed, steps[at - 1].completed, "completed never goes back");
            }
        }
        const end = ends[0];
        assert.strictEqual(end.completed, end.total);
        assert.strictEqual(end.fraction, 1);
    });

    it("reports nothing for a repaint drawn in one frame", async () => {
        const graph = await graphOf(10);
        assert.deepStrictEqual(await labelsOn(graph), []);
    });
});
