/**
 * @file Kruskal's Minimum Spanning Tree Algorithm wrapper
 *
 * This algorithm finds the minimum spanning tree of an undirected graph using Kruskal's
 * algorithm (the maximum one over a strength; see `SpanningTreeAlgorithm`). It returns an edge set:
 * every edge says whether it is in the tree, and the run publishes what the tree weighs in total.
 */

import { Algorithm } from "./Algorithm";
import { type GrownTree, SpanningTreeAlgorithm, type TreeWeights } from "./SpanningTreeAlgorithm";

/**
 * Kruskal's minimum spanning tree: the cheapest edges that join the graph, or the run's scope (the
 * strongest, over a strength; see `SpanningTreeAlgorithm`).
 */
export class KruskalAlgorithm extends SpanningTreeAlgorithm {
    static readonly namespace: string = "graphty";
    static readonly type: string = "kruskal";

    /**
     * Take the cheapest edge that does not close a loop, until none is left.
     * @param weights - The per-arc weights to grow over, from the snapshot's own.
     * @returns The tree.
     */
    protected async grow(weights: TreeWeights): Promise<GrownTree> {
        // Undirected: a spanning tree is a set of unordered pairs, and the tree is chosen over the
        // undirected view, whose edge space merged every reciprocal pair into one edge. An
        // accelerator spans only the snapshot's own weights, so a strength stays on the CPU.
        const { snapshot, edgeRemap, run } = this.accelerated("minimumSpanningTree", "undirected", {
            accelerable: !this.readsStrength(),
        });
        const override = weights(snapshot.weights);
        const { value, precision } = await run((dispatch, s) => dispatch.minimumSpanningTree(s, { weights: override }));
        return { edges: value.edges, totalWeight: value.totalWeight, edgeRemap, precision };
    }
}

// Auto-register this algorithm when the module is imported
Algorithm.register(KruskalAlgorithm);
