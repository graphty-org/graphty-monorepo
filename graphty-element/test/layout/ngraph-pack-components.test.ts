/**
 * The force layout's `packComponents` option sets the connected components of a settled layout in rows, largest
 * first, where the forces alone let small pieces drift far from the rest (issue #11110: Cytoscape desktop packs them,
 * and a CX file it drew was laid out by graphty-element half again as wide). Off by default.
 */
import { assert, describe, it, vi } from "vitest";

import { layoutEngineInternals } from "../../src/layout/LayoutEngine";
import { NGraphEngine } from "../../src/layout/NGraphLayoutEngine";
import type { Node } from "../../src/Node";
import { fakeEdge, fakeNode } from "../helpers/layout-fakes";

/** A ring of twelve nodes and twenty-four separate pairs: twenty-five components. */
function graph(): { nodes: Node[]; edges: ReturnType<typeof fakeEdge>[] } {
    const nodes = Array.from({ length: 60 }, (_, index) => fakeNode(`n${String(index)}`, { index }));
    const ring = Array.from({ length: 12 }, (_, i) => fakeEdge(nodes[i], nodes[(i + 1) % 12]));
    const pairs = Array.from({ length: 24 }, (_, i) => fakeEdge(nodes[12 + 2 * i], nodes[13 + 2 * i]));
    return { nodes, edges: [...ring, ...pairs] };
}

/**
 * Lay the graph out flat until it settles.
 * @param packComponents - the option
 * @returns each node's place, and the diagonal of the box round them all
 */
function settle(packComponents?: boolean): { at: (i: number) => [number, number]; diagonal: number } {
    const { nodes, edges } = graph();
    const engine = new NGraphEngine({ seed: 1, dim: 2, ...(packComponents === undefined ? {} : { packComponents }) });
    layoutEngineInternals.addNodes(engine, nodes);
    layoutEngineInternals.addEdges(engine, edges);
    do {
        engine.step();
    } while (!engine.isSettled);
    const at = (i: number): [number, number] => {
        const p = layoutEngineInternals.positionOf(engine, nodes[i]);
        return [p?.x ?? Number.NaN, p?.y ?? Number.NaN];
    };
    const points = nodes.map((_, i) => at(i));
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    return { at, diagonal: Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) };
}

describe("the force layout's packComponents option", () => {
    it("draws the components closer together than the forces leave them, and leaves them be by default", () => {
        const loose = settle();
        assert.deepEqual(settle(false).diagonal, loose.diagonal, "off is the default");
        const packed = settle(true);
        assert.isBelow(packed.diagonal, loose.diagonal, `${String(packed.diagonal)} against ${String(loose.diagonal)}`);
    });

    it("keeps each component's own shape and puts the largest in the top row", () => {
        const loose = settle();
        const packed = settle(true);
        // a component moves whole: the ring's nodes keep their distances
        for (let i = 1; i < 12; i++) {
            const d = (s: typeof loose): number => Math.hypot(s.at(i)[0] - s.at(0)[0], s.at(i)[1] - s.at(0)[1]);
            assert.closeTo(d(packed), d(loose), 1e-4);
        }
        const ringTop = Math.max(...Array.from({ length: 12 }, (_, i) => packed.at(i)[1]));
        const allTop = Math.max(...Array.from({ length: 60 }, (_, i) => packed.at(i)[1]));
        assert.strictEqual(ringTop, allTop, "the largest component starts the top row");
    });

    it("packs a 150,000-node component in linear work, without spreading it into a call (#11874)", () => {
        const size = 150_000;
        const nodes = Array.from({ length: size + 2 }, (_, index) => fakeNode(`n${String(index)}`, { index }));
        // a chain: the longest path through the components' parent links
        const edges = Array.from({ length: size - 1 }, (_, i) => fakeEdge(nodes[i], nodes[i + 1]));
        edges.push(fakeEdge(nodes[size], nodes[size + 1]));
        const engine = new NGraphEngine({ seed: 1, dim: 2, packComponents: true });
        layoutEngineInternals.addNodes(engine, nodes);
        layoutEngineInternals.addEdges(engine, edges);

        // pack() runs when the layout settles; settling 150,000 nodes is not what is measured here
        const lookups = vi.spyOn(Map.prototype, "get");
        (engine as unknown as { pack: () => void }).pack();
        const counted = lookups.mock.calls.length;
        lookups.mockRestore();

        assert.isBelow(counted, 20 * nodes.length, "map lookups grow with the nodes, not their square");
        const placed = nodes.filter((n) => Number.isFinite(layoutEngineInternals.positionOf(engine, n)?.x));
        assert.strictEqual(placed.length, nodes.length, "every node keeps a place");
    });
});
