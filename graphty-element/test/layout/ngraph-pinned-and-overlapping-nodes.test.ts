/**
 * The ngraph force layout at the edges of its options: `packComponents` over a graph it must
 * leave alone (a pinned node, one component), `nodeGap` over pinned nodes that overlap, over box
 * nodes placed on one point and over nodes with no size, a placement with no depth in 3D, and
 * taking out a node or an edge it never held. Driven directly with stand-in nodes and edges, as
 * the other engine tests are.
 */
import { assert, describe, it } from "vitest";

import { layoutEngineInternals } from "../../src/layout/LayoutEngine";
import { NGraphEngine } from "../../src/layout/NGraphLayoutEngine";
import type { Node } from "../../src/Node";
import { fakeEdge, fakeNode } from "../helpers/layout-fakes";

type Point = [number, number, number];

/** A node `nodeGap` sizes: a sphere of radius 1, or with `box` a 2 x 2 x 2 box. */
function sized(id: string, index: number, box = false): Node {
    return fakeNode(id, {
        index,
        layoutRadius: 1,
        roundRadius: box ? null : 1,
        drawnHalfExtents: { x: 1, y: 1, z: 1 },
    });
}

function settle(engine: NGraphEngine): void {
    do {
        engine.step();
    } while (!engine.isSettled);
}

function at(engine: NGraphEngine, n: Node): Point {
    const p = layoutEngineInternals.positionOf(engine, n);
    return [p?.x ?? Number.NaN, p?.y ?? Number.NaN, p?.z ?? Number.NaN];
}

/** Two pieces, a triangle and a pair, settled flat; with `pinned` the triangle's first node is pinned. */
function twoPieces(options: Record<string, unknown>, pinned = false): Point[] {
    const nodes = Array.from({ length: 5 }, (_, index) => fakeNode(`n${String(index)}`, { index }));
    const engine = new NGraphEngine({ seed: 3, dim: 2, ...options });
    layoutEngineInternals.addNodes(engine, nodes);
    layoutEngineInternals.addEdges(engine, [
        fakeEdge(nodes[0], nodes[1]),
        fakeEdge(nodes[1], nodes[2]),
        fakeEdge(nodes[2], nodes[0]),
        fakeEdge(nodes[3], nodes[4]),
    ]);
    if (pinned) {
        layoutEngineInternals.pin(engine, nodes[0]);
    }
    settle(engine);
    return nodes.map((n) => at(engine, n));
}

/** A chain of four, one component, settled flat. */
function oneChain(options: Record<string, unknown>): Point[] {
    const nodes = Array.from({ length: 4 }, (_, index) => fakeNode(`c${String(index)}`, { index }));
    const engine = new NGraphEngine({ seed: 5, dim: 2, ...options });
    layoutEngineInternals.addNodes(engine, nodes);
    layoutEngineInternals.addEdges(
        engine,
        nodes.slice(1).map((n, i) => fakeEdge(nodes[i], n)),
    );
    settle(engine);
    return nodes.map((n) => at(engine, n));
}

describe("packComponents over a graph it leaves alone", () => {
    it("moves no piece while a node is pinned", () => {
        assert.deepEqual(twoPieces({ packComponents: true }, true), twoPieces({}, true));
    });

    it("moves nothing in a graph of one component", () => {
        assert.deepEqual(oneChain({ packComponents: true }), oneChain({}));
    });
});

describe("nodeGap over nodes it cannot or need not push", () => {
    // Overlapping, never on one point: ngraph's own quadtree nudges a body off a point another holds.
    for (const box of [false, true]) {
        it(`leaves two pinned ${box ? "boxes" : "spheres"} that overlap where they were pinned`, () => {
            const a = sized("a", 0, box);
            const b = sized("b", 1, box);
            const engine = new NGraphEngine({ seed: 1, dim: 2, nodeGap: 1 });
            layoutEngineInternals.addNodes(engine, [a, b]);
            layoutEngineInternals.setNodePosition(engine, a, { x: 4, y: -2, z: 0 });
            layoutEngineInternals.setNodePosition(engine, b, { x: 4.5, y: -2, z: 0 });
            layoutEngineInternals.pin(engine, a);
            layoutEngineInternals.pin(engine, b);
            settle(engine);

            assert.deepEqual(at(engine, a), [4, -2, 0]);
            assert.deepEqual(at(engine, b), [4.5, -2, 0]);
        });
    }

    it("pushes a box placed over a pinned box clear of it, and leaves the pinned one", () => {
        const pinned = sized("p", 0, true);
        const free = sized("f", 1, true);
        const engine = new NGraphEngine({ seed: 1, dim: 2, nodeGap: 1 });
        layoutEngineInternals.addNodes(engine, [pinned, free]);
        layoutEngineInternals.addEdges(engine, [fakeEdge(pinned, free)]);
        layoutEngineInternals.setNodePosition(engine, pinned, { x: 0, y: 0, z: 0 });
        layoutEngineInternals.pin(engine, pinned);
        layoutEngineInternals.setNodePosition(engine, free, { x: 0.5, y: 0, z: 0 });
        settle(engine);

        assert.deepEqual(at(engine, pinned), [0, 0, 0]);
        const [x, y] = at(engine, free);
        // Two half-widths of 1 and the gap of 1 between them: 3 apart on at least one axis.
        assert.isAtLeast(Math.max(Math.abs(x), Math.abs(y)), 3 - 1e-9, `the free box is at ${String([x, y])}`);
    });

    it("lays out nodes with no size and no gap as it does with nodeGap unset", () => {
        const run = (options: Record<string, unknown>): Point[] => {
            const nodes = ["a", "b", "c"].map((id, index) =>
                fakeNode(id, { index, layoutRadius: 0, roundRadius: 0, drawnHalfExtents: null }),
            );
            const engine = new NGraphEngine({ seed: 9, dim: 2, ...options });
            layoutEngineInternals.addNodes(engine, nodes);
            layoutEngineInternals.addEdges(engine, [fakeEdge(nodes[0], nodes[1]), fakeEdge(nodes[1], nodes[2])]);
            settle(engine);
            return nodes.map((n) => at(engine, n));
        };

        assert.deepEqual(run({ nodeGap: 0 }), run({}));
    });
});

describe("placing and taking out", () => {
    it("puts a node placed with no depth on z = 0 in a 3D layout", () => {
        const n = fakeNode("a", { index: 0 });
        const engine = new NGraphEngine({ seed: 1, dim: 3 });
        layoutEngineInternals.addNodes(engine, [n]);
        layoutEngineInternals.setNodePosition(engine, n, { x: 5, y: 6 });

        assert.deepEqual(at(engine, n), [5, 6, 0]);
    });

    it("takes out a node, an edge and rows it never held without changing what it holds", () => {
        const nodes = ["a", "b"].map((id, index) => fakeNode(id, { index }));
        const held = fakeEdge(nodes[0], nodes[1], { id: "held" });
        const engine = new NGraphEngine({ seed: 2, dim: 2 });
        layoutEngineInternals.addNodes(engine, nodes);
        layoutEngineInternals.addEdges(engine, [held]);

        const stranger = fakeNode("x", { index: 2 });
        layoutEngineInternals.removeNode(engine, stranger);
        layoutEngineInternals.removeEdge(engine, fakeEdge(nodes[0], stranger, { id: "never" }));
        layoutEngineInternals.rowTaker(engine)?.removeRows(["x", "y"]);

        assert.deepEqual(layoutEngineInternals.edgeProblems(engine, new Map([["held", held]])), []);
        settle(engine);
        assert.isTrue(nodes.every((n) => at(engine, n).every(Number.isFinite)));
    });
});
