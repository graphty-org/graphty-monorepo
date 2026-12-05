/**
 * @file A frame at rest asks no node where it is drawn and no mesh whether it is shown (issue #10582): finding out
 * whether a node moved (`UpdateManager.nodesMoved`), whether a label changed (`LabelDeclutter.labelsChanged`) and
 * whether a mesh was shown or hidden (`shownMeshesChecksum`) each walked the whole graph on every frame. Counted on
 * labeled nodes on the objects path at two sizes, never timed.
 */
import "../../src/graphty-element";

import { Node as SceneNode } from "@babylonjs/core/node.js";
import { assert, describe, it, vi } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import { Node } from "../../src/Node";
import { dispatcherOf } from "../../src/session/GraphSession";

type Graph = Graphty["graph"];

async function settled(graph: Graph): Promise<void> {
    await graph.waitForSettled();
    await operationQueueOf(graph).waitForCompletion();
    await dispatcherOf(graph.getSession()).lane.settled();
}

/**
 * Mount `size` labeled nodes on a path, a static layout, the render loop stopped and the list of what is drawn
 * frozen, so the next frame starts at rest.
 * @param size - The node count.
 * @returns The element.
 */
async function mount(size: number): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.style.width = "400px";
    element.style.height = "300px";
    element.style.display = "block";
    document.body.appendChild(element);
    await element.updateComplete;
    await vi.waitFor(() => {
        assert.isTrue(element.graph.initialized, "the element initialised its graph");
    });
    const { graph } = element;
    graph.engine.stopRenderLoop();
    await graph.setLayout("random");
    const ids = Array.from({ length: size }, (_, at) => `n${String(at)}`);
    await graph.addNodes(ids.map((id) => ({ id })));
    await graph.addEdges(ids.slice(1).map((id, at) => ({ source: ids[at], target: id })));
    await graph
        .getSession()
        .styles.add({ name: "Labels", selector: { match: "everything" }, set: { "node.label": "x" } });
    await settled(graph);
    const manager = graph.getUpdateManager();
    manager.renderFrames(3);
    while (!graph.scene._activeMeshesFrozen) {
        manager.renderFrames(1);
        await new Promise((resolve) => requestAnimationFrame(resolve));
    }

    // At rest includes work spread over frames, such as the labels' textures fitted to their size on screen.
    await vi.waitFor(() => {
        graph.update();
        graph.render();
        assert.isTrue(manager.frameIsStable, manager.whyFrameIsNotStable());
    });
    // two more quiet frames: the first after a change still looks once, and notes what it saw
    manager.renderFrames(2);
    return element;
}

/**
 * Count the reads of where a node is drawn and of whether a scene node is enabled across three frames at rest.
 * @param size - The node count.
 * @returns The counts.
 */
async function walksAtRest(size: number): Promise<{ positions: number; enabled: number; labels: number }> {
    const element = await mount(size);
    const positionDescriptor = Object.getOwnPropertyDescriptor(Node.prototype, "drawnPosition");
    const isEnabled = Object.getOwnPropertyDescriptor(SceneNode.prototype, "isEnabled");
    assert(positionDescriptor?.get, "drawnPosition is a getter");
    assert(typeof isEnabled?.value === "function", "isEnabled is a method");
    const counts = { positions: 0, enabled: 0, labels: 0 };
    const readPosition = positionDescriptor.get;
    const readEnabled = isEnabled.value as (this: SceneNode, ancestors?: boolean) => boolean;
    Object.defineProperty(Node.prototype, "drawnPosition", {
        ...positionDescriptor,
        get(this: Node) {
            counts.positions++;
            return readPosition.call(this) as unknown;
        },
    });
    Object.defineProperty(SceneNode.prototype, "isEnabled", {
        ...isEnabled,
        value(this: SceneNode, ancestors?: boolean) {
            counts.enabled++;
            return readEnabled.call(this, ancestors);
        },
    });
    try {
        const { graph } = element;
        counts.labels = [...graph.getDataManager().nodes.values()].filter((node) => node.label !== undefined).length;
        const frames = graph.getUpdateManager().getRenderFrameCount();
        counts.positions = 0;
        counts.enabled = 0;
        graph.getUpdateManager().renderFrames(3);
        assert.strictEqual(graph.getUpdateManager().getRenderFrameCount(), frames + 3, "three passes ran");
        assert.isTrue(graph.scene._activeMeshesFrozen, "and the list of what is drawn stayed frozen");
        return { ...counts };
    } finally {
        Object.defineProperty(Node.prototype, "drawnPosition", positionDescriptor);
        Object.defineProperty(SceneNode.prototype, "isEnabled", isEnabled);
        element.remove();
    }
}

describe("a frame at rest", () => {
    it("reads no node's position and asks no mesh whether it is shown, at any size", async () => {
        const small = await walksAtRest(100);
        const large = await walksAtRest(400);
        assert.strictEqual(small.labels, 100, "every node draws a label");
        assert.strictEqual(large.labels, 400, "every node draws a label");
        const seen = `100 nodes: ${JSON.stringify(small)}, 400: ${JSON.stringify(large)}`;
        assert.deepStrictEqual([small.positions, large.positions], [0, 0], `no node asked where it is (${seen})`);
        assert.deepStrictEqual([small.enabled, large.enabled], [0, 0], `no mesh asked whether it is shown (${seen})`);
    });
});
