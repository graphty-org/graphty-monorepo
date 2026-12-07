/**
 * Appending to a sorted core: the freeze after nodes and edges were only added since the last one
 * (design section 6.3 steps 3-6, 8). Only the appended edges are counting-sorted; the old core is
 * then merged with them in one forward pass over the rows. The result is what {@link sortIntoCore}
 * returns for the whole input, array for array.
 *
 * The sort work is the appended edges' alone. The merge still writes a new core as long as the old
 * one (a snapshot is immutable, invariant I17, and an inserted arc moves every arc after it), but in
 * one sequential pass rather than the random scatters of a full sort.
 */

import { type F32, type U32 } from "../types/index.js";
import { allocateCoreArrays, type CoreArrays } from "./arena.js";
import { type SortInput, sortIntoCore, type SortResult, weightPredicates } from "./counting-sort.js";

/** The old core with its counts. */
interface OldCore {
    /** The old core arrays. */
    readonly core: CoreArrays;
    /** Its node count. */
    readonly nodes: number;
    /** Its arc count. */
    readonly arcs: number;
    /** Its edge count: the first appended edge. */
    readonly edges: number;
}

/**
 * Copy the old arcs `[from, end)` to `to` onward and record where each went. A plain loop, not
 * `subarray().set()`: most runs between two new arcs are a few arcs long, and four views per run cost
 * more than the copy.
 * @param old - the old core
 * @param core - the new core
 * @param moved - old arc -> new arc, written
 * @param from - the first old arc
 * @param end - one past the last
 * @param to - where the first one goes
 */
function copyOldArcs(old: CoreArrays, core: CoreArrays, moved: U32, from: number, end: number, to: number): void {
    const shift = to - from;
    const oldColIdx = old.colIdx;
    const oldArcToEdge = old.arcToEdge as U32;
    const { colIdx } = core;
    const arcToEdge = core.arcToEdge as U32;
    for (let o = from; o < end; o++) {
        colIdx[o + shift] = oldColIdx[o];
        arcToEdge[o + shift] = oldArcToEdge[o];
        moved[o] = o + shift;
    }
    if (core.weights !== null && old.weights !== null) {
        copyOldWeights(old.weights, core.weights, from, end, shift);
    }
}

/**
 * Copy the old arc weights `[from, end)`, moved by `shift`.
 * @param oldWeights - the old weights
 * @param weights - the new weights
 * @param from - the first old arc
 * @param end - one past the last
 * @param shift - how far they move
 */
function copyOldWeights(oldWeights: F32, weights: F32, from: number, end: number, shift: number): void {
    for (let o = from; o < end; o++) {
        weights[o + shift] = oldWeights[o];
    }
}

/**
 * The first old arc of `[from, rowEnd)` whose target is above `target`: where a new arc to it goes. A scan,
 * not a binary search: a row is short and the scanned arcs are copied next anyway.
 * @param colIdx - the old targets
 * @param from - the first arc to look at
 * @param rowEnd - one past the row's last arc
 * @param target - the new arc's target
 * @returns the old arc to insert before
 */
function arcsUpTo(colIdx: U32, from: number, rowEnd: number, target: number): number {
    let place = from;
    while (place < rowEnd && colIdx[place] <= target) {
        place++;
    }
    return place;
}

/**
 * Write the fresh sort's arc `i` at arc `to` of the new core, its edge numbered after the old ones.
 * @param fresh - the sort of the appended edges alone
 * @param i - its arc
 * @param core - the new core
 * @param to - where it goes
 * @param oldEdges - the old edge count
 */
function writeFreshArc(fresh: CoreArrays, i: number, core: CoreArrays, to: number, oldEdges: number): void {
    // A null permutation is the identity: the fresh sort's arc i is its edge i.
    const local = fresh.arcToEdge === null ? i : fresh.arcToEdge[i];
    core.colIdx[to] = fresh.colIdx[i];
    (core.arcToEdge as U32)[to] = oldEdges + local;
    if (core.weights !== null && fresh.weights !== null) {
        core.weights[to] = fresh.weights[i];
    }
    if (fresh.edgeToArc === null || fresh.edgeToArc[local] === i) {
        (core.edgeToArc as U32)[oldEdges + local] = to;
    }
}

/**
 * Merge the old core with the sorted appended arcs into the new core: each new arc goes after every old
 * arc of its row with a lower or equal target (its edge index is higher than theirs, invariant I4), the
 * new arcs keep their own sorted order, and the old arcs between two new ones move as one run. The old
 * edges' declared arcs follow theirs in {@link moveDeclaredArcs}.
 * @param old - the old core
 * @param fresh - the sort of the appended edges alone, edges numbered from 0
 * @param core - the new core
 * @param moved - old arc -> its arc in the new core, written
 * @returns whether a new arc sits beside an arc of the same row and target
 */
function mergeRows(old: OldCore, fresh: CoreArrays, core: CoreArrays, moved: U32): boolean {
    const { rowPtr: oldRowPtr, colIdx: oldColIdx } = old.core;
    const { rowPtr: freshRowPtr, colIdx: freshColIdx } = fresh;
    const { colIdx } = core;
    let multigraph = false;
    let from = 0;
    let to = 0;
    for (let u = 0; u + 1 < freshRowPtr.length; u++) {
        const first = freshRowPtr[u];
        const last = freshRowPtr[u + 1];
        const rowStart = u < old.nodes ? oldRowPtr[u] : old.arcs;
        const rowEnd = u < old.nodes ? oldRowPtr[u + 1] : old.arcs;
        const newRowStart = rowStart + first;
        for (let i = first; i < last; i++) {
            const target = freshColIdx[i];
            const place = arcsUpTo(oldColIdx, Math.max(rowStart, from), rowEnd, target);
            copyOldArcs(old.core, core, moved, from, place, to);
            to += place - from;
            from = place;
            writeFreshArc(fresh, i, core, to, old.edges);
            multigraph ||= to > newRowStart && colIdx[to - 1] === target;
            to++;
        }
    }
    copyOldArcs(old.core, core, moved, from, old.arcs, to);
    return multigraph;
}

/**
 * Point every old edge at where its declared arc moved: a sequential pass over the edges whose one random
 * read no branch depends on (a check of each arc against its edge inside the merge cost a dependent random
 * load per arc, slower than the full sort).
 * @param oldEdgeToArc - the old edge -> declared arc
 * @param moved - old arc -> new arc
 * @param edgeToArc - the new edge -> arc, written for the old edges
 */
function moveDeclaredArcs(oldEdgeToArc: U32, moved: U32, edgeToArc: U32): void {
    for (let e = 0; e < oldEdgeToArc.length; e++) {
        edgeToArc[e] = moved[oldEdgeToArc[e]];
    }
}

/**
 * The core of a graph made by appending nodes and edges to one already sorted, built from that sort
 * rather than sorting every edge again: only the appended edges are sorted, then merged into the old
 * core. The result is what {@link sortIntoCore} returns for `input`, array for array.
 * @param previous - the sort of the first `previousEdges` edges over `previousNodes` nodes
 * @param previousNodes - its node count
 * @param previousEdges - its edge count
 * @param input - the same edges with more appended, over the same or more nodes
 * @param useArena - allocate the core in an arena
 * @returns the sort, or null when appending does not apply (an identity core, or more edges appended
 * than were sorted, where one full sort is cheaper)
 */
export function appendIntoCore(
    previous: SortResult,
    previousNodes: number,
    previousEdges: number,
    input: SortInput,
    useArena: boolean,
): SortResult | null {
    const old = previous.core;
    const added = input.edgeCount - previousEdges;
    if (
        old.arcToEdge === null ||
        old.edgeToArc === null ||
        input.nodeCount < previousNodes ||
        added < 0 ||
        added > Math.max(1, previousEdges) ||
        (old.weights === null) !== (input.weights === null)
    ) {
        return null;
    }

    // Throws E_INVALID_WEIGHT naming the edge for a NaN, as the full sort does, before anything is allocated.
    const { allOne, nonNegative, finite } = weightPredicates(input.weights, input.edgeCount);
    const fresh = sortIntoCore(
        {
            directed: input.directed,
            nodeCount: input.nodeCount,
            edgeCount: added,
            src: input.src.subarray(previousEdges, input.edgeCount),
            dst: input.dst.subarray(previousEdges, input.edgeCount),
            weights: input.weights === null ? null : input.weights.subarray(previousEdges, input.edgeCount),
        },
        false,
    );
    const arcCount = previous.arcCount + fresh.arcCount;
    const core = allocateCoreArrays(
        {
            nodeCount: input.nodeCount,
            arcCount,
            edgeCount: input.edgeCount,
            weighted: old.weights !== null,
            identity: false,
        },
        useArena,
    );
    const moved = new Uint32Array(previous.arcCount);
    const multigraph = mergeRows(
        { core: old, nodes: previousNodes, arcs: previous.arcCount, edges: previousEdges },
        fresh.core,
        core,
        moved,
    );
    moveDeclaredArcs(old.edgeToArc, moved, core.edgeToArc as U32);
    // Each row starts where it did, moved by the appended arcs of the rows before it.
    for (let u = 0; u < core.rowPtr.length; u++) {
        core.rowPtr[u] = (u <= previousNodes ? old.rowPtr[u] : previous.arcCount) + fresh.core.rowPtr[u];
    }

    const selfLoopCount = previous.selfLoopCount + fresh.selfLoopCount;
    return {
        core,
        arcCount,
        selfLoopCount,
        flags: Object.freeze({
            multigraph: previous.flags.multigraph || multigraph,
            hasSelfLoops: selfLoopCount > 0,
            arcToEdgeIsIdentity: false,
            weighted: core.weights !== null,
            allWeightsOne: allOne,
            nonNegativeWeights: nonNegative,
            finiteWeights: finite,
        }),
    };
}
