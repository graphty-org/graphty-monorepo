/**
 * @file Counted-work scaling of the calls that repaint or dispose ONE node or edge: a node
 * repainted onto a new mesh, a node disposed and an edge repainted with a new line color. Each
 * touches one element, so each is run on the middle element of a graph of n and of 4n nodes and
 * the elements it visits (Map, Set and Array iterator steps and array scans, see `visitsDuring`)
 * may grow at most 2x, never 4x (issue #2894). Counted, never timed (issue #1643).
 *
 * A call that still does more work than its reach names the issue that records what is left: its
 * test asserts the growth still exceeds the bound (every correctness check still has to pass), so
 * the fix turns it red and it becomes a normal test.
 *
 * A node's old mesh is hidden at once and freed at the start of the next frame, together with every
 * other one let go before it (issue #2938): each check draws that frame and requires it freed.
 *
 * The render loop is stopped, so no frame runs while a call is counted, and strict state is off,
 * as it is for a consumer (see `data-path-scaling.test.ts`).
 */
import "../../src/graphty-element";

import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { afterAll, assert, beforeAll, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import { dispatcherOf } from "../../src/session/GraphSession";
import { assertScalesLinearly, visitsDuring } from "../helpers/cost";
import { mountElement, unmountElements } from "../helpers/mount-element";

/**
 * The two graph sizes, 16x apart: a call that walks every scene mesh grows past the constant bound even on the batched
 * path, where an arrowed edge adds no mesh, so a fixed cost per call does not hide a walk that grows with the graph.
 * Disposing a node's instance walks two lists of the scene beside a fixed cost of about 430 for a new mesh, so the
 * smaller size is large enough for that walk to show (issue #9164).
 */
const SIZES = [250, 4000] as const;

/**
 * Mount a graphty-element with `size` nodes on a path, its render loop stopped and a static
 * layout, with one frame's update drawn so every edge has been placed once.
 * @param size - The node count.
 * @returns The element.
 */
async function mount(size: number): Promise<Graphty> {
    const element = await mountElement();
    const { graph } = element;
    graph.engine.stopRenderLoop();
    await graph.setLayout("random");
    const ids = Array.from({ length: size }, (_, at) => `n${String(at)}`);
    await graph.addNodes(ids.map((id) => ({ id })));
    await graph.addEdges(ids.slice(1).map((id, at) => ({ source: ids[at], target: id })));
    await operationQueueOf(graph).waitForCompletion();
    await dispatcherOf(graph.getSession()).lane.settled();
    graph.update();
    return element;
}

/**
 * The middle one of a list.
 * @param items - The list.
 * @returns Its middle item.
 */
function middle<T>(items: Iterable<T>): T {
    const all = [...items];
    return all[Math.floor(all.length / 2)];
}

/** One call under test. */
interface Case {
    /** The method, as the cost-coverage registry spells it. */
    readonly method: string;
    /**
     * The issue recording that the call still walks the scene. Its test asserts the growth still
     * exceeds the bound until that issue is fixed, and its method stays out of the registry.
     */
    readonly superlinear?: number;
    /**
     * Build the state the call needs and return the call and a check that it did its work.
     * @param element - A mounted element.
     * @returns The call to count, and the check run after it.
     */
    prepare(element: Graphty): { call: () => unknown; check: () => void };
}

/**
 * Draw the next frame and require a mesh a node let go to be freed by it, out of every scene list.
 * @param element - The element.
 * @param mesh - The mesh.
 */
function assertFreedByNextFrame(element: Graphty, mesh: AbstractMesh): void {
    assert.isFalse(mesh.isEnabled(), "the old mesh is hidden at once");
    assert.isFalse(mesh.isPickable, "and cannot be picked");
    element.graph.scene.render();
    assert.isTrue(mesh.isDisposed(), "the next frame freed the old mesh");
    assert.notInclude(element.graph.scene.meshes, mesh, "and took it out of the scene");
    assert.notInclude(element.graph.scene.getTransformNodeByName("graph-root")?.getChildren() ?? [], mesh);
}

const CASES: readonly Case[] = [
    {
        method: "Node.applySessionPaint",
        prepare: (element) => {
            const node = middle(element.graph.getDataManager().nodes.values());
            const paint = element.graph.getStylePainter().nodePaint(node.index);
            assert.isNotNull(paint);
            const box = {
                ...paint,
                meshKey: `${paint.meshKey}-box`,
                style: { ...paint.style, shape: { ...paint.style.shape, type: "box" as const } },
            };
            const before = node.mesh;
            return {
                call: () => {
                    node.applySessionPaint(box);
                },
                check: () => {
                    assert.notStrictEqual(node.mesh, before, "the node was drawn from a new mesh");
                    assert.isNotNull(node.dragHandler, "the new mesh can be dragged");
                    assertFreedByNextFrame(element, before);
                    assert.isFalse(node.mesh.isDisposed(), "the new mesh stays");
                    assert.include(element.graph.scene.meshes, node.mesh);
                },
            };
        },
    },
    {
        method: "Node.dispose",
        prepare: (element) => {
            const node = middle(element.graph.getDataManager().nodes.values());
            const { mesh } = node;
            return {
                call: () => {
                    node.dispose();
                },
                check: () => {
                    assert.isTrue(node.isDisposed());
                    assertFreedByNextFrame(element, mesh);
                },
            };
        },
    },
    {
        method: "Edge.applySessionPaint",
        prepare: (element) => {
            const edge = middle(element.graph.getDataManager().edges.values());
            const paint = element.graph.getStylePainter().edgePaint(edge.index);
            assert.isNotNull(paint);
            const red = {
                meshKey: `${paint.meshKey}-red`,
                style: { ...paint.style, line: { ...paint.style.line, color: "red" } },
            };
            // A color-only change recolors the edge in its own batch (issue #6026), so the look
            // it is drawn in is read back by name rather than by which mesh holds it.
            const before = edge.drawnLine?.name;
            return {
                call: () => {
                    edge.applySessionPaint(red);
                },
                check: () => {
                    assert.notStrictEqual(edge.drawnLine?.name, before, "the edge was drawn in the new paint's look");
                },
            };
        },
    },
];

describe("repainting or disposing one node or edge costs the same at any graph size", () => {
    const scope = globalThis as { __GRAPHTY_STRICT_STATE__?: boolean };
    let strict: boolean | undefined;

    beforeAll(() => {
        strict = scope.__GRAPHTY_STRICT_STATE__;
        scope.__GRAPHTY_STRICT_STATE__ = false;
    });

    afterAll(() => {
        scope.__GRAPHTY_STRICT_STATE__ = strict;
    });

    for (const { method, superlinear, prepare } of CASES) {
        const name = `${method}: about the same at any size`;
        // A call with an open superlinear issue must still exceed the bound (so its fix turns the test
        // red) and must still pass its check: only the growth assertion is inverted.
        it(superlinear === undefined ? name : `${name} (not yet: #${String(superlinear)})`, async () => {
            await assertScalesLinearly(
                async (size) => {
                    const element = await mount(size);
                    try {
                        const { call, check } = prepare(element);
                        const visits = await visitsDuring(call);
                        check();
                        return visits;
                    } finally {
                        unmountElements();
                    }
                },
                { sizes: SIZES, growth: "constant", counter: `elements visited by ${method}`, superlinear },
            );
        });
    }
});
