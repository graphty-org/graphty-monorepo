/**
 * The bfs (Tree) layout over a graph with nodes its start cannot reach -- a disconnected graph, or a DAG whose filter
 * hid a node's only edges -- places every node: the reached ones in layers by hops, and the unreached ones together
 * on one extra layer after the last, as the radial layout puts them on one extra ring. It used to refuse the whole
 * graph (issue #11482).
 */
import "../../src/layout";

import { assert, describe, it } from "vitest";

import { LayoutEngine, layoutEngineInternals } from "../../src/layout/LayoutEngine";
import { fakeEdge, fakeNode } from "../helpers/layout-fakes";

describe("bfs layout: nodes the start does not reach", () => {
    it("places them on one extra layer after the last", () => {
        const engine = LayoutEngine.get("bfs", { start: "a" });
        assert.isNotNull(engine);
        if (engine === null) {
            return;
        }
        // a - b - c reached from a; d and e unreached (e alone, as a filter leaves it)
        const nodes = ["a", "b", "c", "d", "e"].map((id) => fakeNode(id));
        const [a, b, c, d, e] = nodes;
        layoutEngineInternals.addNodes(engine, nodes);
        layoutEngineInternals.addEdges(engine, [fakeEdge(a, b), fakeEdge(b, c)]);
        engine.step();

        const at = nodes.map((n) => engine.getNodePosition(n));
        for (const [i, p] of at.entries()) {
            assert.isTrue(Number.isFinite(p.x) && Number.isFinite(p.y), `node ${nodes[i].id} is placed`);
        }
        const x = (n: (typeof nodes)[number]): number => engine.getNodePosition(n).x;
        assert.isBelow(x(a), x(b));
        assert.isBelow(x(b), x(c));
        assert.isBelow(x(c), x(d), "the unreached layer comes after the last reached one");
        assert.approximately(x(d), x(e), 1e-6, "the unreached nodes share one layer");
        assert.notStrictEqual(engine.getNodePosition(d).y, engine.getNodePosition(e).y);
    });
});
