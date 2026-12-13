/**
 * @file What Kruskal and Prim share: how a spanning tree reads its weight, and the edge set it
 * returns.
 *
 * A spanning tree reads a distance (a cost) and keeps the cheapest edges: the minimum spanning
 * tree. It also reads a strength (a larger weight is a stronger connection) and keeps the strongest
 * edges: the maximum spanning tree, whose total is the strength it keeps. A tree only orders its
 * weights, so no transform is chosen for the reader the way a shortest path must choose one
 * (Dijkstra's `invertStrength`): the strongest-first order is the one answer. The tree is grown over
 * the strengths negated, and its total negated back.
 */

import { INVALID_INDEX, type NumericVector, type U32 } from "@graphty/graph-format";

import type { AccelerationPrecision } from "../acceleration/types";
import type { EdgeId } from "../catalog/types";
import type { ResultElementValues } from "../session/results";
import { caveat } from "../session/runs/caveatFacts";
import { scopeEdges, type ScopeInputDeclaration } from "./input/ScopedInput";
import { readSkippedStrength, type WeightReading } from "./input/weight";
import {
    type AlgorithmOutput,
    type AlgorithmRunContext,
    DeclaredAlgorithm,
    declaredCaveats,
    forEachChunked,
    setFieldSpecs,
} from "./results";

/** The per-arc weights a tree grows over, from the snapshot's own: undefined keeps them. */
export type TreeWeights = (snapshotWeights: NumericVector | null) => NumericVector | undefined;

/** A tree a subclass grew over the run's undirected input. */
export interface GrownTree {
    /** The chosen edges, as indices into the undirected view. */
    readonly edges: ArrayLike<number>;
    /** The total of the weights the tree grew over. */
    readonly totalWeight: number;
    /** The undirected view's map from declared edge rows, or null when it is the identity. */
    readonly edgeRemap: U32 | null;
    /** The precision the tree was computed at. */
    readonly precision: AccelerationPrecision;
}

/**
 * A spanning tree: the cheapest edges joining every node over a distance, the strongest over a
 * strength.
 * @template TOptions - The options type this algorithm resolves from its schema.
 */
export abstract class SpanningTreeAlgorithm<
    TOptions extends Record<string, unknown> = Record<string, unknown>,
> extends DeclaredAlgorithm<TOptions> {
    /** The weight this algorithm reads; see `Algorithm.weightMeaning`. A strength is read too. */
    static readonly weightMeaning = "distance" as const;
    /** Spans the run's scope: the edge list and the graph both come from the input. */
    static readonly scopeInput: ScopeInputDeclaration = "subgraph";

    /**
     * Grow the tree over the run's undirected input.
     * @param weights - The per-arc weights to grow it over, or undefined for the snapshot's own.
     * @returns The tree.
     */
    protected abstract grow(weights: TreeWeights): Promise<GrownTree>;

    /**
     * The weight this run reads: a distance, or a strength the distance reader would leave unread.
     * @returns What the run reads.
     * @internal
     */
    protected override weightReading(): WeightReading {
        return readSkippedStrength(super.weightReading());
    }

    /**
     * Whether this run reads a strength, which no accelerator's tree takes (it spans the snapshot's
     * own weights, cheapest first).
     * @returns True when it does.
     */
    protected readsStrength(): boolean {
        return this.weightReading().weight?.meaning === "strength";
    }

    /**
     * Find the cheapest set of edges that still joins every node, or the strongest over a strength.
     *
     * A spanning tree is a set of edges, so the result is shaped as one: every edge says whether
     * it is in the network, the element counts how many are, and the run publishes the one number
     * the answer is actually read for -- what the network weighs in total.
     * @param context - What the element gave the run.
     * @returns The edge set, or null when there are no edges to choose from.
     */
    async compute(context: AlgorithmRunContext): Promise<AlgorithmOutput | null> {
        // The declared edges of the run's input: its scope's, or every edge of the graph.
        const graphEdges = scopeEdges(this.input("undirected"));

        if (graphEdges.length === 0) {
            return null;
        }

        // A strength is grown over negated, so the cheapest tree of the negation is the strongest.
        const strength = this.readsStrength();
        context.report({ phase: "choosing-edges", total: null });
        const tree = await this.grow((weights) =>
            strength && weights !== null ? Float64Array.from(weights, (weight) => -weight) : undefined,
        );

        // Read the remap from the edge the reader declared to the edge the tree chose, which is
        // what flags BOTH halves of a merged reciprocal pair and every edge of a parallel group.
        const chosen = new Set<number>(Array.from(tree.edges));
        const { edgeRemap } = tree;

        const edges: ResultElementValues<EdgeId>[] = [];
        await forEachChunked(context, "marking-the-network", graphEdges, (edge) => {
            const merged = edgeRemap === null ? edge.row : (edgeRemap[edge.row] ?? INVALID_INDEX);
            edges.push({ id: edge.id, values: { in: chosen.has(merged) } });
        });

        return {
            shape: "edge-set",
            fields: setFieldSpecs("edge", { name: "totalWeight", type: "number" }),
            edges,
            graph: { totalWeight: strength ? 0 - tree.totalWeight : tree.totalWeight },
            caveats: declaredCaveats({
                method: (this.constructor as typeof SpanningTreeAlgorithm).type,
                direction: "undirected",
                ...this.weightCaveats(),
                precision: tree.precision,
                facts: [caveat("tree.edge-count", { edges: tree.edges.length })],
            }),
        };
    }
}
