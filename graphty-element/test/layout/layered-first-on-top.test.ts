/**
 * The layered layouts (bfs, bipartite, multipartite) with `align: "horizontal"` draw their first layer as the top
 * row: a Tree grows down from its start node. graphty-element's y runs up, and `@graphty/layout` gives the first
 * layer the smallest y, so the start node's row used to be drawn at the bottom and the tree grew upward (issue
 * #11402). `vertical` keeps each layer a column, the first on the left.
 */
import "../../src/layout";

import { assert, describe, it } from "vitest";

import { LayoutEngine, layoutEngineInternals } from "../../src/layout/LayoutEngine";
import { fakeEdge, fakeNode } from "../helpers/layout-fakes";

const ids = ["u1", "u2", "u3", "u4"];

/**
 * Run an engine on the path u1-u2-u3-u4 and read back each node's x and y.
 * @param type - the registered engine name
 * @param opts - the engine options
 * @returns x and y per node, in path order
 */
function run(type: string, opts: object): { x: number; y: number }[] {
    const engine = LayoutEngine.get(type, opts);
    assert.isNotNull(engine, `"${type}" is a registered engine`);
    if (engine === null) {
        return [];
    }
    const nodes = ids.map((id) => fakeNode(id));
    layoutEngineInternals.addNodes(engine, nodes);
    layoutEngineInternals.addEdges(
        engine,
        nodes.slice(1).map((dst, i) => fakeEdge(nodes[i], dst)),
    );
    engine.step();
    return nodes.map((n) => {
        const p = engine.getNodePosition(n);
        return { x: p.x, y: p.y };
    });
}

/**
 * Assert that each value is strictly below the one before it.
 * @param values - the values, in order
 * @param what - what they are, for the message
 */
function assertFalling(values: number[], what: string): void {
    for (let i = 1; i < values.length; i++) {
        assert.isBelow(values[i], values[i - 1], `${what}: ${JSON.stringify(values)}`);
    }
}

describe("layered layouts: the first layer", () => {
    it("bfs horizontal: the start node's row is on top and each later layer below it", () => {
        const points = run("bfs", { start: "u1", align: "horizontal" });
        assertFalling(
            points.map((p) => p.y),
            "y by layer",
        );
        assert.isTrue(
            points.every((p) => Math.abs(p.x - points[0].x) < 1e-6),
            "a chain has one node per row, all in one column",
        );
    });

    it("bfs horizontal keeps the center it was asked for", () => {
        const ys = run("bfs", { start: "u1", align: "horizontal", center: [3, 5], scalingFactor: 1 }).map((p) => p.y);
        assert.approximately((Math.max(...ys) + Math.min(...ys)) / 2, 5, 1e-5);
        assertFalling(ys, "y by layer");
    });

    it("bfs vertical: the start node's column is on the left", () => {
        const xs = run("bfs", { start: "u1" }).map((p) => -p.x);
        assertFalling(xs, "-x by layer");
    });

    it("multipartite horizontal: the first group is the top row", () => {
        const points = run("multipartite", {
            subsetKey: { first: ["u1"], second: ["u2", "u3"], third: ["u4"] },
            align: "horizontal",
        });
        assert.isAbove(points[0].y, points[1].y);
        assert.approximately(points[1].y, points[2].y, 1e-6);
        assert.isAbove(points[2].y, points[3].y);
    });

    it("bipartite horizontal: the first set is the top row", () => {
        const points = run("bipartite", { nodes: ["u1", "u3"], align: "horizontal" });
        assert.isAbove(points[0].y, points[1].y);
        assert.approximately(points[0].y, points[2].y, 1e-6);
        assert.approximately(points[1].y, points[3].y, 1e-6);
    });
});
