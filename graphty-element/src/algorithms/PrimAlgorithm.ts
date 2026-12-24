/**
 * @file Prim's Minimum Spanning Tree Algorithm wrapper
 *
 * This algorithm finds the minimum spanning tree of an undirected graph using Prim's
 * algorithm (the maximum one over a strength; see `SpanningTreeAlgorithm`). It returns an edge set:
 * every edge says whether it is in the tree, and the run publishes what the tree weighs in total.
 *
 * Unlike Kruskal's which processes edges globally, Prim's grows the tree
 * from a starting node, which can be optionally configured.
 */

import { z } from "zod";

import { defineOptions, type OptionsSchema as ZodOptionsSchema } from "../config";
import { Algorithm } from "./Algorithm";
import { type GrownTree, SpanningTreeAlgorithm, type TreeWeights } from "./SpanningTreeAlgorithm";
import type { OptionsSchema } from "./types/OptionSchema";

/**
 * Zod-based options schema for Prim algorithm
 */
const primOptionsSchema = defineOptions({
    startNode: {
        schema: z.union([z.string(), z.number()]).nullable().default(null),
        meta: {
            label: "Start Node",
            description: "Starting node for MST growth (uses first node if not set)",
        },
    },
});

/**
 * Options for Prim algorithm
 */
interface PrimOptions extends Record<string, unknown> {
    /** Optional starting node for the algorithm */
    startNode: number | string | null;
}

/**
 * Prim's algorithm for finding minimum spanning trees
 *
 * Computes the minimum spanning tree of an undirected graph by growing
 * the tree from a starting node.
 */
export class PrimAlgorithm extends SpanningTreeAlgorithm<PrimOptions> {
    static readonly namespace: string = "graphty";
    static readonly type: string = "prim";

    static readonly zodOptionsSchema: ZodOptionsSchema = primOptionsSchema;

    static readonly optionsSchema: OptionsSchema = {
        startNode: {
            type: "nodeId",
            default: null,
            label: "Start Node",
            description: "Starting node for MST growth (uses first node if not set)",
            required: false,
        },
    };

    /**
     * Legacy options set via configure() for backward compatibility
     */
    private legacyOptions: PrimOptions | null = null;

    /**
     * Configure the algorithm with an optional start node
     * @param options - Configuration options
     * @param options.startNode - The optional start node ID
     * @returns This algorithm instance for chaining
     * @deprecated Use constructor options instead. This method is kept for backward compatibility.
     */
    configure(options: { startNode?: number | string }): this {
        this.legacyOptions = { startNode: options.startNode ?? null };
        return this;
    }

    /**
     * Grow the tree outwards from the start node, always taking the cheapest edge out of it.
     * @param weights - The per-arc weights to grow over, from the snapshot's own.
     * @returns The tree.
     */
    protected async grow(weights: TreeWeights): Promise<GrownTree> {
        // Get startNode from legacy options, schema options, or use undefined (algorithm will pick first node)
        // Legacy configure() takes precedence for backward compatibility
        const startNode = this.legacyOptions?.startNode ?? this._schemaOptions.startNode ?? undefined;

        /* Undirected: a spanning tree is a set of unordered pairs, chosen over the undirected view,
           whose edge space merged every reciprocal pair and parallel group into one edge. A scope
           often cuts a component, so the tree is a forest: one tree per piece, the start node's
           grown from it and every other piece's from its first node. No accelerator grows a Prim
           tree, so this is the CPU port's decision. */
        const { snapshot, edgeRemap, run } = this.accelerated("primMST", "undirected");
        const start = startNode === undefined ? undefined : this.nodeIndex(snapshot, "startNode", startNode);
        const override = weights(snapshot.weights);
        const { value, precision } = await run((dispatch, s) =>
            dispatch.primMST(s, { start, forest: true, weights: override }),
        );
        return { edges: value.edges, totalWeight: value.totalWeight, edgeRemap, precision };
    }
}

// Auto-register this algorithm when the module is imported
Algorithm.register(PrimAlgorithm);
