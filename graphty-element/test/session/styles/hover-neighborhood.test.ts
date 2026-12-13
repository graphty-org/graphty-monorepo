import { GraphBuilder, type GraphSnapshot } from "@graphty/graph-format";
import { assert, describe, it } from "vitest";

import { createHoverSource } from "../../../src/session/styles/hover";
import type { LiveHover } from "../../../src/session/styles/predicate";

function sampleGraph(directed: boolean): GraphSnapshot {
    const builder = new GraphBuilder({ directed });
    builder.addEdge("a", "b");
    builder.addEdge("c", "b");
    builder.addEdge("b", "d");
    builder.addEdge("d", "e");
    builder.addEdge("b", "b");
    return builder.freeze();
}

function read(graph: GraphSnapshot, hover: LiveHover | null): { nodes: string[]; edges: number[] } {
    assert.isNotNull(hover);
    const nodes = [...hover.neighbors.keys()]
        .filter((i) => hover.neighbors[i] === 1)
        .map((i) => String(graph.ids.idOf(i)));
    const edges = [...hover.edges.keys()].filter((e) => hover.edges[e] === 1);
    return { nodes: nodes.sort(), edges };
}

function neighborhoodOf(directed: boolean, hovered: string): { nodes: string[]; edges: number[] } {
    const graph = sampleGraph(directed);
    return read(
        graph,
        createHoverSource(
            () => graph,
            () => graph.ids.requireIndex(hovered),
        )(),
    );
}

describe("hover neighborhood", () => {
    it("counts in-neighbors and out-neighbors of a directed graph, and only the edges touching the node", () => {
        assert.deepEqual(neighborhoodOf(true, "b"), { nodes: ["a", "b", "c", "d"], edges: [0, 1, 2, 4] });
        assert.deepEqual(neighborhoodOf(true, "d"), { nodes: ["b", "d", "e"], edges: [2, 3] });
    });

    it("gives the same neighborhood for an undirected graph", () => {
        assert.deepEqual(neighborhoodOf(false, "b"), { nodes: ["a", "b", "c", "d"], edges: [0, 1, 2, 4] });
        assert.deepEqual(neighborhoodOf(false, "e"), { nodes: ["d", "e"], edges: [3] });
    });

    it("reuses its arrays across hover changes and clears the previous node's neighborhood", () => {
        const graph = sampleGraph(true);
        let hovered: string | undefined = "b";
        const source = createHoverSource(
            () => graph,
            () => (hovered === undefined ? undefined : graph.ids.requireIndex(hovered)),
        );
        const first = source();
        assert.isNotNull(first);
        hovered = "e";
        assert.deepEqual(read(graph, source()), { nodes: ["d", "e"], edges: [3] });
        hovered = undefined;
        assert.isNull(source());
        hovered = "d";
        const last = source();
        assert.deepEqual(read(graph, last), { nodes: ["b", "d", "e"], edges: [2, 3] });
        assert.strictEqual(last?.neighbors, first.neighbors);
        assert.strictEqual(last?.edges, first.edges);
    });
});
