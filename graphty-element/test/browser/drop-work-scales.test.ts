/**
 * @file Letting go of a dragged node places what moved, not the graph: the drop writes one node's place, and the
 * nodes the layout takes and the nodes and edges placed on screen, from the release to the next still frame, stay the
 * same on a graph nine times larger. Before, the layout took every node's place again and the redraw placed every
 * node, a walk of the whole graph for one drop at 100,000 nodes (issue #10729). Everything else the drop visits stays
 * the same too: the pick table rewrites the moved node's row instead of every node's, and the shader check asks the
 * meshes that are not instances instead of every node's instance, where each walked the whole graph (issue #11358).
 *
 * Driven with the real mouse, counted, never timed.
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it, vi } from "vitest";

import type { Graphty } from "../../index.js";
import { Edge } from "../../src/Edge";
import { StaticLayoutEngine } from "../../src/layout/LayoutEngine";
import { Node } from "../../src/Node";
import { assertScalesLinearly, visitsDuring, withoutStrictState } from "../helpers/cost";
import { drawnFrames } from "../helpers/drawn-frames";
import { moveHeld, nextFrame, press, release } from "../helpers/real-input";

const SIZE = 400;
const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * A square grid of `count` nodes on the objects path, each joined to its right and lower neighbor, settled, zoomed
 * onto its middle.
 * @param count - The node count, a square.
 * @returns The element and the id of a node in the middle.
 */
async function grid(count: number): Promise<{ element: Graphty; id: string }> {
    const element = document.createElement("graphty-element");
    element.style.cssText = `display:block;width:${String(SIZE)}px;height:${String(SIZE)}px`;
    element.renderPath = "objects";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    const side = Math.sqrt(count);
    const id = (x: number, y: number): string => `n${String(y * side + x)}`;
    await element.session.data.addNodes(
        Array.from({ length: count }, (_, at) => ({
            id: `n${String(at)}`,
            position: { x: (at % side) * 3, y: Math.floor(at / side) * 3, z: 0 },
        })),
    );
    const edges: { src: string; dst: string }[] = [];
    for (let y = 0; y < side; y++) {
        for (let x = 0; x < side; x++) {
            if (x + 1 < side) {
                edges.push({ src: id(x, y), dst: id(x + 1, y) });
            }
            if (y + 1 < side) {
                edges.push({ src: id(x, y), dst: id(x, y + 1) });
            }
        }
    }
    await element.session.data.addEdges(edges);
    await element.graph.setLayout("fixed", { dim: 3 });
    await element.waitForSettled();
    const middle = side / 2;
    await element.zoomToNodes([
        id(middle - 1, middle - 1),
        id(middle, middle - 1),
        id(middle - 1, middle),
        id(middle, middle),
    ]);
    await element.waitForStableFrame();
    return { element, id: id(middle, middle) };
}

/** What a drop did, counted from the release to the next still frame. */
interface DropWork {
    /** Nodes placed on screen (`Node.update`). */
    nodes: number;
    /** Edges placed on screen (`Edge.update`). */
    edges: number;
    /** Nodes the layout took the place of (`StaticLayoutEngine.setNodePosition`). */
    taken: number;
    /** Elements visited (`visitsDuring`). */
    visits: number;
}

/**
 * Drag the middle node of a grid 40 px with the real mouse and let go, counting the work the drop does.
 * @param count - The node count.
 * @returns The nodes and edges placed and the elements visited.
 */
async function dropOn(count: number): Promise<DropWork> {
    const { element, id } = await grid(count);
    const start = element.nodeScreenPosition(id);
    if (start?.visible !== true) {
        throw new Error(`${id} is not on screen`);
    }

    await press(element, start);
    for (let i = 1; i <= 5; i++) {
        await moveHeld(element, { x: start.x + 8 * i, y: start.y });
        await nextFrame();
    }
    await element.waitForStableFrame();

    const nodes = vi.spyOn(Node.prototype, "update");
    const edges = vi.spyOn(Edge.prototype, "update");
    const taken = vi.spyOn(
        StaticLayoutEngine.prototype as unknown as { setNodePosition: () => void },
        "setNodePosition",
    );
    try {
        const visits = await visitsDuring(async () => {
            const dropped = new Promise<void>((resolve) => {
                element.addEventListener(
                    "graphty-node-drag-end",
                    () => {
                        resolve();
                    },
                    { once: true },
                );
            });
            await release(element, { x: start.x + 40, y: start.y });
            await dropped;
            await drawnFrames(element.graph.scene, 2);
            await element.waitForStableFrame();
        });
        const work = {
            nodes: nodes.mock.calls.length,
            edges: edges.mock.calls.length,
            taken: taken.mock.calls.length,
            visits,
        };
        assert.isTrue(element.isPinned(id), "the drop pinned the node");
        const at = element.nodeScreenPosition(id);
        assert.isAbove(at?.x ?? 0, start.x + 30, "the node stays where it was dropped");
        return work;
    } finally {
        nodes.mockRestore();
        edges.mockRestore();
        taken.mockRestore();
    }
}

describe("letting go of a dragged node", () => {
    withoutStrictState();

    it("places as many nodes on a graph nine times larger", async () => {
        const counts = new Map<number, DropWork>();
        const measure = async (count: number): Promise<DropWork> => {
            const work = counts.get(count) ?? (await dropOn(count));
            counts.set(count, work);
            for (const cleanup of cleanups.splice(0)) {
                cleanup();
            }
            return work;
        };
        const counter = (): string => `work of a drop by graph size: ${JSON.stringify([...counts])}`;
        await assertScalesLinearly(
            async (count) => {
                const { nodes, edges, taken } = await measure(count);
                return nodes + edges + taken;
            },
            { sizes: [400, 3600], growth: "constant", counter },
        );
        // Nor does anything else the drop visits: the pick table and the shader check (issue #11358).
        await assertScalesLinearly(async (count) => (await measure(count)).visits, {
            sizes: [400, 3600],
            growth: "constant",
            counter,
        });
    });
});
