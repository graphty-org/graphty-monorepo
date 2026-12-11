/**
 * @file Which node pairs gained or lost an edge, by the edge set version each change produced: what
 * lets a cache over the edge set (the parallel-edge bundles, the edges a frame places) follow one
 * edit at the cost of that edit rather than a walk of every edge (issue #9164).
 */
import type { NodeIdType } from "../Node";

/** The fewest changes kept before the log forgets the older ones. */
const KEPT = 4096;

/** A pair of node ids, either way round. */
export type EdgeSetPair = readonly [NodeIdType, NodeIdType];

/**
 * The pairs whose edges changed, each stamped with the edge set version it produced.
 *
 * A CHAIN WITH NO GAP OR NOTHING. A change the log was not told of (a clear, a dispose) breaks the
 * chain, and a reader asking from before the break is told to start over, as it is when the log
 * has forgotten the change it asks from.
 *
 * A reader behind by more changes than half the edges the set holds (at least {@link KEPT}) starts
 * over too: reading them would cost about what a walk of every edge does. A reader behind by fewer
 * is told them, so the frames between the slices of a paced load of a million edges each read the
 * edges written since the last one, not every edge written so far (issue #11656), while an add
 * larger than the graph it joins, or a load in one task, is still read as a whole.
 */
export class EdgeSetLog {
    /** The version the kept changes start after; a reader older than it starts over. */
    private floor = 0;
    /** The version of the last change told; when the edge set's version is past it, an untold change came since. */
    private last = 0;
    /** The most changes a reader may be behind and be told them: half the edge set at the last change, or {@link KEPT}. */
    private most = KEPT;
    /** Each kept change's two ends, the change to version `floor + 1 + at` at `at`. */
    private sources: NodeIdType[] = [];
    private targets: NodeIdType[] = [];

    /**
     * Record one change to the edge set.
     * @param before - The edge set's version before it.
     * @param after - Its version after it.
     * @param pair - The two ends of the edge that came or went.
     * @param edges - How many edges the set holds now.
     */
    record(before: number, after: number, pair: EdgeSetPair, edges = 0): void {
        this.most = Math.max(KEPT, Math.floor(edges / 2));
        if (before !== this.last || after !== before + 1) {
            this.sources = [];
            this.targets = [];
            this.floor = before;
        } else if (this.sources.length >= 2 * this.most) {
            // the changes no reader may be told any more
            const drop = this.sources.length - this.most;
            this.sources.splice(0, drop);
            this.targets.splice(0, drop);
            this.floor += drop;
        }

        this.sources.push(pair[0]);
        this.targets.push(pair[1]);
        this.last = after;
    }

    /**
     * The pairs changed since a version.
     * @param version - The version the reader last followed.
     * @param now - The edge set's version now.
     * @returns The pairs, repeats included; or null when the reader has to start over.
     */
    since(version: number, now: number): EdgeSetPair[] | null {
        if (version === now) {
            return [];
        }

        if (now !== this.last || version < this.floor || version > now || now - version > this.most) {
            return null;
        }

        const changed: EdgeSetPair[] = [];
        for (let at = this.sources.length - 1; at >= version - this.floor; at--) {
            changed.push([this.sources[at], this.targets[at]]);
        }

        return changed;
    }
}
