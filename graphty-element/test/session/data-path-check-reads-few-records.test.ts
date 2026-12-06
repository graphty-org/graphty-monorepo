/**
 * Whether a `data.` path names a column is asked every time a layer or a selector reading one is
 * checked. It used to be answered by describing every column -- a walk of every node and edge
 * record with completeness, distinct values and samples -- and the graph's statistics: 70 ms of a
 * 50,000-node style call (issue #11585). The answer is now asked of the records for one name,
 * stopping at the first record that carries it. Counted, never timed: the records the check reads.
 */

import { assert, describe, it } from "vitest";

import { makeSession } from "./helpers";

const SIZE = 200;

/**
 * A ring of nodes with a weight, and edges with their own weight.
 * @returns The harness and the record reads it counts.
 */
function counted(): { harness: ReturnType<typeof makeSession>; reads: { node: number; edge: number } } {
    const harness = makeSession();
    const nodes = Array.from({ length: SIZE }, (_, at) => ({ id: `n${String(at)}`, weight: at }));
    const edges = nodes.map((node, at) => ({ src: node.id, dst: `n${String((at + 1) % SIZE)}`, w: at }));
    harness.add(nodes, edges);

    const reads = { node: 0, edge: 0 };
    const { nodeAttributes, edgeAttributes } = harness;
    const node = nodeAttributes.get.bind(nodeAttributes);
    nodeAttributes.get = (index) => {
        reads.node++;
        return node(index);
    };
    const edge = edgeAttributes.get.bind(edgeAttributes);
    edgeAttributes.get = (index) => {
        reads.edge++;
        return edge(index);
    };
    return { harness, reads };
}

describe("checking that a data path names a column", () => {
    it("reads one node record and no edge record for a node column", () => {
        const { harness, reads } = counted();

        assert.deepEqual(harness.session.catalog.validate("data.weight > `3`"), { ok: true, unresolvedPaths: [] });
        assert.equal(reads.edge, 0, "a node column reads no edge record");
        assert.isAtMost(reads.node, 1, "the first record carrying it ends the walk");
    });

    it("gives the same answers as the described columns", () => {
        const { harness } = counted();
        const { session } = harness;

        const unresolved = (expression: string): readonly string[] =>
            session.catalog.validate(expression, { kind: "filter" }).unresolvedPaths.map((each) => each.path);
        assert.deepEqual(unresolved("data.weight > `3`"), []);
        assert.deepEqual(unresolved("data.w > `3`"), [], "an edge column is answered on the edges");
        assert.deepEqual(unresolved("data.wieght > `3`"), ["data.wieght"]);

        // With the columns described, the check reads them, and answers alike.
        assert.isAbove(session.data.attributes().length, 0);
        assert.deepEqual(unresolved("data.weight > `3`"), []);
        assert.deepEqual(unresolved("data.w > `3`"), []);
        assert.deepEqual(unresolved("data.wieght > `3`"), ["data.wieght"]);
    });
});
