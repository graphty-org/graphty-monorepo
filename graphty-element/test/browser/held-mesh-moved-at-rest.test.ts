/**
 * A consumer that holds node meshes (`node.mesh`) moves them at rest, including a swap of two that leaves the sum
 * of their positions the same: the edge is placed again at its new ends (issue #10582).
 */
import "../../src/graphty-element";

import { assert, describe, it, vi } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import { dispatcherOf } from "../../src/session/GraphSession";

type Graph = Graphty["graph"];

async function settled(graph: Graph): Promise<void> {
    await graph.waitForSettled();
    await operationQueueOf(graph).waitForCompletion();
    await dispatcherOf(graph.getSession()).lane.settled();
}

async function mount(): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.style.width = "400px";
    element.style.height = "300px";
    element.style.display = "block";
    document.body.appendChild(element);
    await element.updateComplete;
    await vi.waitFor(() => {
        assert.isTrue(element.graph.initialized);
    });
    const { graph } = element;
    graph.engine.stopRenderLoop();
    await graph.setLayout("random");
    await graph.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);
    await graph.addEdges([{ source: "a", target: "b" }]);
    await settled(graph);
    return element;
}

function edgeCenter(graph: Graph): { x: number; y: number; z: number } {
    const edge = [...graph.getDataManager().edges.values()][0];
    const line = edge.drawnLine;
    assert.isNotNull(line);
    if (line === null) {
        throw new Error("no line");
    }
    return { x: line.center.x, y: line.center.y, z: line.center.z };
}

async function atRest(graph: Graph): Promise<void> {
    const manager = graph.getUpdateManager();
    manager.renderFrames(3);
    await vi.waitFor(() => {
        graph.update();
        graph.render();
        assert.isTrue(manager.frameIsStable, manager.whyFrameIsNotStable());
    });
    manager.renderFrames(3);
}

describe("held meshes moved at rest", () => {
    for (const how of ["one held node moved", "two held nodes swapped"] as const) {
        it(`places the edge again: ${how}`, async () => {
            const element = await mount();
            try {
                const { graph } = element;
                const { nodes } = graph.getDataManager();
                const a = nodes.get("a");
                const c = nodes.get("c");
                assert(a && c);
                const meshA = a.mesh;
                const meshC = c.mesh;
                await atRest(graph);
                const pa = meshA.position.clone();
                const pc = meshC.position.clone();
                const before = edgeCenter(graph);
                if (how === "one held node moved") {
                    meshA.position.copyFrom(pc);
                } else {
                    meshA.position.copyFrom(pc);
                    meshC.position.copyFrom(pa);
                }

                graph.getUpdateManager().renderFrames(3);
                const b = nodes.get("b");
                assert(b);
                const pb = b.drawnPosition;
                const expected = { x: (pc.x + pb.x) / 2, y: (pc.y + pb.y) / 2, z: (pc.z + pb.z) / 2 };
                const after = edgeCenter(graph);
                const msg = `before ${JSON.stringify(before)} after ${JSON.stringify(after)} expected ${JSON.stringify(expected)}`;
                const moved = Math.hypot(after.x - before.x, after.y - before.y, after.z - before.z);
                const near = Math.hypot(after.x - expected.x, after.y - expected.y, after.z - expected.z);
                assert.isAbove(moved, 1, `the edge was placed again (${msg})`);
                assert.isBelow(near, 1, `at its new ends (${msg})`);
            } finally {
                element.remove();
            }
        });
    }
});
