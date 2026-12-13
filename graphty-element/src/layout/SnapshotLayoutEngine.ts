import { type F32, type GraphSnapshot, makeMask, maskSet, maskTest, type NodeMask } from "@graphty/graph-format";
import type { LayoutResult } from "@graphty/layout";

import type { AuthoredLayoutDescriptor } from "../catalog/types";
import type { RankSet } from "../data/groups";
import { type PositionAxes, readSeedPosition } from "../data/seedPosition";
import type { Edge } from "../Edge";
import { GraphtyError } from "../errors";
import type { GraphtyWarningCode } from "../errors/codes";
import type { Node } from "../Node";
import type { WorkingSnapshot } from "../session/working/graphs";
import {
    edgeEndsAreNodeRows,
    edgeEndsFollowNodes,
    type EdgePosition,
    layoutDim,
    LayoutEngine,
    type Position,
    type RowPositions,
    simpleLayoutInternals,
    StaticLayoutEngine,
} from "./LayoutEngine";
import type { LocationDesignation } from "./locationMap/source";

/** How far an arrangement has got, as a layout reports it. */
export interface SnapshotLayoutProgress {
    /** Between 0 and 1, or null when the layout cannot say. */
    readonly fraction: number | null;
    /** What it is doing, in a reader's words. */
    readonly message?: string;
}

/**
 * What a layout on the snapshot contract is handed each time the element asks for an arrangement.
 *
 * Every coordinate array here and in the answer is in SCENE UNITS, `dimensions` numbers per row,
 * and row `i` is the node whose `index` is `i`. A row with no coordinate is NaN.
 */
export interface SnapshotLayoutInput {
    /** The graph to arrange, undirected: one edge per connected pair, in the element's node rows. */
    readonly graph: GraphSnapshot;
    /**
     * The same graph as the element stores it: directed or not, every parallel and reciprocal edge,
     * and the edge weights (`stored.edges.byRole("weight")`, or `stored.edgeList().weights`). Read
     * it for what making the graph undirected loses.
     */
    readonly stored: GraphSnapshot;
    /**
     * True until an answer of this layout has been published since it was chosen with `setLayout`:
     * the run that turns the graph into this layout's arrangement, rather than one that keeps it up
     * to date after a change.
     */
    readonly firstRun: boolean;
    /** 2 or 3, from the element's view mode or the consumer's `dim` option. */
    readonly dimensions: 2 | 3;
    /** The consumer's options, validated and defaulted against the descriptor's options. */
    readonly options: Readonly<Record<string, unknown>>;
    /**
     * For a scoped layout run over a set of nodes, the rows it places; null for the whole graph.
     * The rows outside it are in `fixed`.
     */
    readonly scope: NodeMask | null;
    /**
     * The rows the layout cannot move, with their current coordinates: pinned nodes, nodes outside
     * the scope, and after an add every node that was already laid out. The element keeps them
     * where they are whatever the answer says.
     */
    readonly fixed: {
        /** The rows the layout cannot move. */
        readonly rows: NodeMask;
        /** `dimensions` numbers per row: the fixed rows' coordinates, NaN for every other row. */
        readonly positions: F32;
    };
    /** Every row's current coordinates; NaN for a node nothing has placed yet. */
    readonly initial: F32;
    /**
     * When the graph only grew since the last arrangement: the new rows. Every other row is kept
     * where it is (it is in `fixed`), so a layout that can start from `initial` places the newcomers
     * among their neighbors. Null for a fresh arrangement.
     */
    readonly added: NodeMask | null;
    /**
     * The values of the node attribute an option names, one per row, `undefined` where a node has
     * none. The option's value is a path into the node's data, dot separated (`"geo.lat"`), an
     * attribute as `data.<key>`, or a run's result field as `results.<run>.<field>`.
     * @param optionName - the option naming the attribute
     * @returns the values, or null when the option is not set to a path
     */
    column(optionName: string): readonly unknown[] | null;
    /**
     * Where each node's own data places it: its `position` field (`{ x, y, z }` or `[x, y, z]`),
     * scaled by the element's `positionScale`. NaN for a node whose data gives none.
     * @returns the coordinates
     */
    dataPositions(): F32;
    /**
     * How wide the element draws each node, in scene units: the largest extent of its mesh. NaN
     * for a row no node answers. A layout that keeps nodes from overlapping reads it.
     * @returns one size per row
     * @since 3.29.0
     */
    nodeSizes?(): F32;
    /**
     * How wide and how tall the element draws each node, in scene units: its mesh's extent along
     * x and along y, two per row. NaN for a row no node answers. A layout that spaces nodes by
     * their boxes rather than by one size reads it.
     * @returns two sizes per row
     * @since 3.30.0
     */
    nodeExtents?(): F32;
    /**
     * What the stored edge weights mean, for a layout that reads them: `"strength"` (a larger
     * weight is a stronger connection, drawn shorter), `"distance"` (a larger weight is a longer
     * edge), or null to leave them unread. Read from `data.knownFields.edgeWeightMeaning`; an
     * unstated meaning reads as a strength. When the meaning was assumed or cannot be read, the
     * element emits a `layout-warning` (`W_WEIGHT_MEANING_ASSUMED`, `W_WEIGHT_MEANING_MISMATCH`).
     * @returns the meaning
     * @since 3.34.0
     */
    weightMeaning?(): "strength" | "distance" | null;
    /** Aborted when the answer is no longer wanted: the graph changed, the layout was replaced or the element was disposed. */
    readonly signal: AbortSignal;
    /** Tell the consumer how far the arrangement has got; the element emits it as `layout-progress`. */
    report(progress: SnapshotLayoutProgress): void;
    /**
     * Tell the consumer the data kept the layout from placing every node as asked, as a code and
     * its parameters; the element emits it as `layout-warning`.
     */
    warn(warning: SnapshotLayoutWarning): void;
}

/** What a layout reports through `warn`: a warning code and its parameters, never a sentence. */
export interface SnapshotLayoutWarning {
    /** The warning code. */
    readonly code: GraphtyWarningCode;
    /** The code's parameters. */
    readonly params: Readonly<Record<string, unknown>>;
}

/**
 * The answer: `dimensions` numbers per row of `input.graph`, in scene units; NaN leaves a row
 * unplaced. Returned directly, the element places the nodes in the same frame; returned as a
 * promise, the layout stays unsettled until it resolves.
 */
export type SnapshotLayoutAnswer = F32 | Promise<F32>;

/** A layout on the snapshot contract: a descriptor, and a function from the graph to coordinates. */
export interface SnapshotLayoutRegistration {
    /**
     * What the catalog publishes. `honorsWeights` and `scoped` are declared here, since there is
     * no class to carry them as statics. `honoursWeights` is the deprecated British spelling of
     * `honorsWeights`, still read (and preferred) when set, and removed in the next major.
     */
    readonly descriptor: AuthoredLayoutDescriptor & {
        /** Whether the layout reads edge weights, so the catalog offers a weight control. Default false. */
        readonly honorsWeights?: boolean;
        /** @deprecated Use `honorsWeights`. Removed in the next major. */
        readonly honoursWeights?: boolean;
        /** Whether the layout accepts a scope: a run over a set of nodes, the rest held in `fixed`. Default false. */
        readonly scoped?: boolean;
    };
    /** Arrange the graph. */
    readonly compute: (input: SnapshotLayoutInput) => SnapshotLayoutAnswer;
}

/** Where a snapshot layout's progress and asynchronous failures go: the element's layout manager. */
interface SnapshotLayoutHost {
    progress(progress: SnapshotLayoutProgress): void;
    warn(warning: SnapshotLayoutWarning): void;
    /** The answer failed after the call that started it had returned. */
    fail(error: unknown): void;
    /** An asynchronous answer has arrived and wants a frame to be published in. */
    arrived(): void;
    /**
     * The values at a `data.<key>` or `results.<run>.<field>` path, by row of `graph`.
     * @returns the values, or null when nothing carries the path
     */
    column?(graph: GraphSnapshot, path: string): readonly unknown[] | null;
    /** Draw the style paint that has arrived, so the node sizes read next are the painted ones. */
    drawPaint(): void;
    /** What the stored edge weights mean; see {@link SnapshotLayoutInput.weightMeaning}. */
    weightMeaning?(): "strength" | "distance" | null;
    /** The data of a row drawn with no `Node` (renderPath "batched"), which the engine holds none for. */
    rowData?(row: number): Record<string | number, unknown> | undefined;
    /**
     * The drawn half extents of a row drawn with no `Node` (renderPath "batched"), as the row table measured it;
     * null before it is measured.
     */
    rowHalfExtents?(row: number): Readonly<{ x: number; y: number; z: number }> | null;
    /**
     * How far past {@link rowHalfExtents} a row drawn with no `Node` reaches with its border, as the row table measured
     * it; 0 before it is measured.
     */
    rowBorderReach?(row: number): number;
    /** The element's `data.knownFields.positionScale`; undefined before the element is attached. */
    positionScale?(): number | undefined;
    /** The element's `data.knownFields`; undefined before the element is attached. */
    knownFields?(): (LocationDesignation & PositionAxes) | undefined;
    /** The data manager's rank subgraphs, which a graph whose rows have no `Node` (renderPath "batched") reaches no other way. */
    rankSets?(): readonly RankSet[];
}

/** The element's reach into a snapshot engine. No entry point exports it. */
export const snapshotLayoutInternals = {} as {
    connect(engine: SnapshotLayoutEngine, host: SnapshotLayoutHost): void;
};

/**
 * Resolve a dotted path in a node's data.
 * @param data - the node's data
 * @param path - the path
 * @returns the value, or undefined
 */
export function atPath(data: unknown, path: string): unknown {
    let value = data;
    for (const key of path.split(".")) {
        if (value === null || typeof value !== "object") {
            return undefined;
        }

        value = (value as Record<string, unknown>)[key];
    }

    return value;
}

/**
 * The static engine every layout on the snapshot contract runs in, the element's own and a third
 * party's alike: it hands the layout a {@link SnapshotLayoutInput} and publishes the answer through
 * `StaticLayoutEngine`, which keeps pinned rows, holds existing rows after an add and carries the
 * newcomers into their frame.
 */
export abstract class SnapshotLayoutEngine extends StaticLayoutEngine {
    static {
        snapshotLayoutInternals.connect = (engine, host) => {
            engine.#host = host;
        };
    }

    /** The contract speaks scene units, so nothing is scaled on the way out. */
    override scalingFactor = 1;

    #host: SnapshotLayoutHost | null = null;
    /** The answer being computed, and how to call it off. */
    #pending: { readonly controller: AbortController; readonly stored: GraphSnapshot } | null = null;
    /** An asynchronous answer that has arrived and not been published yet. */
    #ready: { readonly stored: GraphSnapshot; readonly positions: F32 } | null = null;
    /** Whether an answer has been published. */
    #published = false;

    /** How many coordinates a row has, in the input and in the answer. */
    protected abstract readonly dimensions: 2 | 3;

    /** The options handed to the layout. */
    protected abstract readonly options: Readonly<Record<string, unknown>>;

    /**
     * Arrange the graph.
     * @param input - the graph and everything the element knows about where its nodes are
     * @returns the coordinates
     */
    protected abstract compute(input: SnapshotLayoutInput): SnapshotLayoutAnswer;

    /**
     * Unsettled while an asynchronous answer is being computed or has not been published yet.
     * @returns whether the arrangement is final
     */
    override get isSettled(): boolean {
        return this.#pending === null && this.#ready === null;
    }

    /** Run the layout, or publish the asynchronous answer that has arrived for this graph. */
    doLayout(): void {
        this.stale = false;
        const stored = this.sourceGraph;
        // The undirected graph has the stored node rows. It is read only by a layout that reads
        // it, so the fixed layout never makes the graph undirected.
        const n = stored.nodeCount;
        const graph = (): WorkingSnapshot => super.graph;

        const ready = this.#ready;
        this.#ready = null;
        if (ready !== null && ready.stored === stored) {
            this.result = this.#resultOf(ready.positions, n);
            this.#published = true;
            return;
        }

        this.#abort();
        const controller = new AbortController();
        const answer = this.compute(this.#input(graph, stored, controller));
        if (!(answer instanceof Promise)) {
            this.result = this.#resultOf(answer, n);
            this.#published = true;
            return;
        }

        this.#pending = { controller, stored };
        simpleLayoutInternals.waiting.add(this);
        answer.then(
            (positions) => {
                if (this.#pending?.controller !== controller) {
                    return;
                }

                this.#settle();
                try {
                    this.#resultOf(positions, n);
                } catch (error) {
                    this.#host?.fail(error);
                    return;
                }

                this.#ready = { stored, positions };
                this.stale = true;
                this.#host?.arrived();
            },
            (error: unknown) => {
                if (this.#pending?.controller !== controller) {
                    return;
                }

                this.#settle();
                this.#host?.fail(error);
            },
        );
    }

    /** An emptied graph has nothing to arrange, so an answer still being computed for it is called off. */
    protected override refresh(): void {
        if (this.stale && simpleLayoutInternals.empty(this)) {
            this.#abort();
            this.#ready = null;
        }

        super.refresh();
        // Published, and the base class's column keeps the answer in scene units: the answer as
        // computed is read only by the next refresh, so a layout that has finished holds one copy
        // of its coordinates. (A third party's `SimpleLayoutEngine` keeps `result`, which its
        // documented contract lets it read.)
        this.result = null;
    }

    /**
     * A node's coordinates, for the frame drawing it; see {@link SnapshotLayoutEngine.refreshForFrame}.
     * @param n - The node.
     * @returns Its coordinates.
     */
    override getNodePosition(n: Node): Position {
        this.refreshForFrame();
        return super.getNodePosition(n);
    }

    /**
     * An edge's endpoints, for the frame drawing it; see {@link SnapshotLayoutEngine.refreshForFrame}.
     * @param e - The edge.
     * @returns Its endpoints' coordinates.
     */
    override getEdgePosition(e: Edge): EdgePosition {
        this.refreshForFrame();
        return super.getEdgePosition(e);
    }

    /**
     * Recompute a stale layout for a frame's node or edge update, reporting a refusal instead of
     * throwing it. A frame that reads a node or an edge of a graph the layout refuses (planar over
     * an edge that made it K5) would otherwise abort its whole update pass with the layout
     * package's uncoded error, which never reached the error event. Reported through the layout
     * manager, it arrives as the coded refusal; the refused run places nothing, so every node is
     * then read where it already was. An engine nobody connected throws, as before.
     */
    private refreshForFrame(): void {
        const host = this.#host;
        if (host === null || !this.stale) {
            return;
        }

        try {
            this.refresh();
        } catch (error) {
            host.fail(error);
        }
    }

    /** Call off an answer still being computed, which aborts its signal. */
    override dispose(): void {
        this.#abort();
        super.dispose();
    }

    /** Call off the answer being computed, if any. */
    #abort(): void {
        const pending = this.#pending;
        this.#settle();
        pending?.controller.abort();
    }

    /** Forget the answer being computed without calling it off. */
    #settle(): void {
        this.#pending = null;
        simpleLayoutInternals.waiting.delete(this);
    }

    /**
     * Check an answer's shape and hand it to `StaticLayoutEngine` as a layout result.
     * @param positions - the answer
     * @param nodeCount - the rows of the graph it arranges
     * @returns the result
     */
    #resultOf(positions: F32, nodeCount: number): LayoutResult {
        const expected = this.dimensions * nodeCount;
        if (!(positions instanceof Float32Array) || positions.length !== expected) {
            const answered =
                positions instanceof Float32Array
                    ? `${positions.length} numbers`
                    : "something other than a Float32Array";
            throw new GraphtyError({
                code: "E_INTERNAL",
                message:
                    `the layout "${this.type}" answered with ${answered}; ` +
                    `it must answer with a Float32Array of ${expected} (${this.dimensions} per node)`,
                source: "layout",
                details: { layout: this.type, expected },
            });
        }

        return { positions, dim: this.dimensions, n: nodeCount };
    }

    /**
     * Assemble what the layout is handed.
     * @param graph - reads the undirected graph, which is built on its first read
     * @param stored - the graph as stored
     * @param controller - the run's abort controller
     * @returns the input
     */
    #input(graph: () => WorkingSnapshot, stored: WorkingSnapshot, controller: AbortController): SnapshotLayoutInput {
        const n = stored.nodeCount;
        const dim = this.dimensions;
        const positions = simpleLayoutInternals.positions(this);
        const initial = positions === null ? new Float32Array(dim * n).fill(Number.NaN) : this.#current(positions, n);

        const kept = simpleLayoutInternals.kept(this);
        // A scope's hold, or a group that follows its members: either way the row is not arranged.
        // The hold is in the element's rows; a working graph is arranged in its own.
        const held = this.holdsAny;
        const origin = this.#originFor(stored);
        const scope = held ? makeMask(n) : null;
        const rows = makeMask(n);
        const fixedAt = new Float32Array(dim * n).fill(Number.NaN);
        for (let row = 0; row < n; row++) {
            const isHeld = held && this.isHeld(origin?.[row] ?? row);
            if (scope !== null && !isHeld) {
                maskSet(scope, row, true);
            }

            if (isHeld || (kept !== null && maskTest(kept, row)) || positions?.isPinned(row) === true) {
                maskSet(rows, row, true);
                fixedAt.set(initial.subarray(dim * row, dim * row + dim), dim * row);
            }
        }

        let added: NodeMask | null = null;
        if (kept !== null) {
            added = makeMask(n);
            for (let row = 0; row < n; row++) {
                maskSet(added, row, !maskTest(kept, row));
            }
        }

        const nodes = this.#nodesByRow(n);
        const dataOf = (row: number): Record<string | number, unknown> | undefined =>
            (nodes[row]?.data as Record<string | number, unknown> | undefined) ?? this.#host?.rowData?.(row);
        const { options } = this;
        return {
            get graph(): GraphSnapshot {
                return graph();
            },
            stored,
            firstRun: !this.#published,
            weightMeaning: () => {
                const host = this.#host;
                return host?.weightMeaning === undefined ? "strength" : host.weightMeaning();
            },
            dimensions: dim,
            options,
            scope,
            fixed: { rows, positions: fixedAt },
            initial,
            added,
            column: (optionName) => {
                const path = options[optionName];
                if (typeof path !== "string" || path === "") {
                    return null;
                }

                // A run's result, or an attribute named the way an algorithm's option names one,
                // is read through the session; a bare path is read from each node's own data.
                if (path.startsWith("results.") || path.startsWith("data.")) {
                    const read = this.#host?.column?.(graph(), path);
                    if (read !== undefined) {
                        return read;
                    }
                }

                return Array.from(nodes, (_, row) => {
                    const data = dataOf(row);
                    return data === undefined ? undefined : atPath(data, path);
                });
            },
            dataPositions: () => {
                const out = new Float32Array(dim * n).fill(Number.NaN);
                const axes = this.knownFields();
                for (let row = 0; row < n; row++) {
                    const data = dataOf(row);
                    const seed = data === undefined ? null : readSeedPosition(data, axes);
                    if (seed !== null) {
                        const scale =
                            this.#host?.positionScale?.() ??
                            nodes[row]?.parentGraph?.getStyles?.().config.data.knownFields.positionScale ??
                            1;
                        for (let k = 0; k < dim; k++) {
                            out[dim * row + k] = seed[k] * scale;
                        }
                    }
                }
                return out;
            },
            // The sizes as the nodes are about to be drawn: paint that has arrived is drawn first.
            // ponytail: a style pass still running is not waited for; its sizes are read as drawn
            // now. Wait for it here if a layout is ever seen starting mid-pass.
            // Under renderPath "batched" every measured row is read from the row table, `Node` or none, border included as
            // `Node.layoutRadius` counts it: whether a row has its `Node` when a layout reads the sizes is no fixed point
            // in a load, and two answers (one without the border, one in doubles) had Graphviz route round two sizes.
            // A border drawn in screen pixels is left out, as `layoutRadius` leaves it out (`RowTable.extentOf`).
            nodeSizes: () => {
                this.#host?.drawPaint();
                return Float32Array.from({ length: n }, (_, row) => {
                    const half = this.#host?.rowHalfExtents?.(row);
                    if (half) {
                        return 2 * (Math.max(half.x, half.y, half.z) + (this.#host?.rowBorderReach?.(row) ?? 0));
                    }

                    const node = nodes[row];
                    return node === undefined ? Number.NaN : 2 * node.layoutRadius;
                });
            },
            nodeExtents: () => {
                this.#host?.drawPaint();
                const out = new Float32Array(2 * n).fill(Number.NaN);
                for (let row = 0; row < n; row++) {
                    const half = this.#host?.rowHalfExtents?.(row) ?? nodes[row]?.drawnHalfExtents;
                    if (half) {
                        out[2 * row] = 2 * half.x;
                        out[2 * row + 1] = 2 * half.y;
                    }
                }
                return out;
            },
            signal: controller.signal,
            report: (progress) => {
                if (!controller.signal.aborted) {
                    this.#host?.progress(progress);
                }
            },
            warn: (warning) => {
                if (!controller.signal.aborted) {
                    this.#host?.warn(warning);
                }
            },
        };
    }

    /**
     * The element row of each row of the graph being arranged, when it is a working graph's.
     * @param stored - The graph being arranged, as stored.
     * @returns View row -> element row, or null when the rows are the element's own.
     */
    #originFor(stored: GraphSnapshot): Uint32Array | null {
        const view = this.shownView;
        return view?.snapshot === stored ? view.nodeOrigin : null;
    }

    /**
     * Every row's coordinates in the element's array, `dimensions` per row.
     * @param positions - the array
     * @param n - the number of rows
     * @returns the coordinates
     */
    #current(positions: RowPositions, n: number): F32 {
        const dim = this.dimensions;
        const out = new Float32Array(dim * n).fill(Number.NaN);
        const at = { x: 0, y: 0, z: 0 };
        for (let row = 0; row < n && row < positions.count; row++) {
            if (positions.isPlaced(row)) {
                positions.read(row, at);
                out.set(dim === 3 ? [at.x, at.y, at.z] : [at.x, at.y], dim * row);
            }
        }

        return out;
    }

    /**
     * The engine's nodes by row of the graph being arranged.
     * @param n - the number of rows
     * @returns the node of each row, or undefined for a row no node answers
     */
    /**
     * Each row's data: its `Node`'s, or, for a row stored with no `Node` (the batched path), its stored record.
     * Reading it builds no `Node`.
     * @param n - The number of rows.
     * @returns The records, by row.
     */
    protected rowRecords(n: number): (Record<string | number, unknown> | undefined)[] {
        const nodes = this.#nodesByRow(n);
        return Array.from(
            { length: n },
            (_, row) =>
                (nodes[row]?.data as Record<string | number, unknown> | undefined) ?? this.#host?.rowData?.(row),
        );
    }

    /**
     * The element's `data.knownFields`: from the element, so a graph whose rows have no `Node` (the batched
     * path) still reads what was designated; else through the first `Node`, for an engine the element did not connect.
     * @returns The fields, or undefined before the element is attached.
     */
    protected knownFields(): (LocationDesignation & PositionAxes) | undefined {
        return this.#host?.knownFields?.() ?? this._nodes[0]?.parentGraph?.getStyles?.().config.data.knownFields;
    }

    /**
     * The element's `data.knownFields.positionScale`, which `dataPositions` multiplies by.
     * @returns The scale, 1 before the element is attached.
     */
    protected positionScale(): number {
        return (
            this.#host?.positionScale?.() ??
            this._nodes[0]?.parentGraph?.getStyles?.().config.data.knownFields.positionScale ??
            1
        );
    }

    /**
     * The data manager's rank subgraphs: from the element, so a graph whose rows have no `Node` (the batched path)
     * still reads them; else through the first `Node`, for an engine the element did not connect.
     * @returns The rank sets; none before the element is attached.
     */
    protected rankSets(): readonly RankSet[] {
        const graph: { getDataManager?: () => { readonly rankSets: readonly RankSet[] } } | undefined =
            this._nodes[0]?.parentGraph;
        return this.#host?.rankSets?.() ?? graph?.getDataManager?.().rankSets ?? [];
    }

    #nodesByRow(n: number): (Node | undefined)[] {
        const out = new Array<Node | undefined>(n);
        // The stored graph's ids: the undirected graph has the same rows, and is not built for this.
        const { ids } = this.sourceGraph;
        for (const node of this._nodes) {
            const row = ids.indexOf(node.id);
            if (row >= 0 && row < n) {
                out[row] = node;
            }
        }

        return out;
    }
}

/**
 * Register a layout on the snapshot contract: the element builds its engine from the
 * registration, publishes the descriptor to the catalog and answers `setLayout(descriptor.id)`.
 * @param registration - the descriptor and the compute function
 * @throws what `LayoutEngine.register` throws for a missing, mismatched or taken name
 */
export function registerSnapshotLayout(registration: SnapshotLayoutRegistration): void {
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- reading the alias is what keeps old registrations working
    const { honorsWeights = false, honoursWeights, scoped = false, ...descriptor } = registration.descriptor;
    const { compute } = registration;

    class RegisteredSnapshotLayout extends SnapshotLayoutEngine {
        static override readonly type = descriptor.id;
        static readonly maxDimensions = descriptor.maxDimensions;
        static override readonly honorsWeights = honoursWeights ?? honorsWeights;
        static override readonly scoped = scoped;
        static override readonly descriptor: AuthoredLayoutDescriptor = descriptor;

        protected readonly dimensions: 2 | 3;
        protected readonly options: Readonly<Record<string, unknown>>;

        /**
         * Build the engine for one `setLayout`.
         * @param opts - the consumer's options, validated against the descriptor, and `dim`
         */
        constructor(opts: object = {}) {
            super({});
            const { dim, ...rest } = opts as Record<string, unknown>;
            this.dimensions = Math.min(layoutDim(Number(dim ?? 2)), descriptor.maxDimensions) as 2 | 3;
            this.options = rest;
        }

        protected compute(input: SnapshotLayoutInput): SnapshotLayoutAnswer {
            return compute(input);
        }
    }

    LayoutEngine.register(RegisteredSnapshotLayout);
}

/**
 * A `@graphty/layout` result in scene units: the answer a layout on the snapshot contract returns.
 * @param result - the result, in layout units
 * @param scale - scene units per layout unit
 * @returns the coordinates, `result.dim` per row
 */
export function sceneUnits(result: LayoutResult, scale: number): F32 {
    return Float32Array.from(result.positions, (v) => v * scale);
}

/**
 * The start positions a `@graphty/layout` layout takes, in layout units: every row's current
 * coordinates when the run follows an add (`input.added`), otherwise null.
 * @param input - the run's input
 * @param dim - components per row the layout reads; must be `input.dimensions`
 * @param scale - scene units per layout unit
 * @returns the rows, or null
 */
export function startFrom(input: SnapshotLayoutInput, dim: 2 | 3, scale: number): F32 | null {
    return input.added === null || dim !== input.dimensions ? null : Float32Array.from(input.initial, (v) => v / scale);
}

edgeEndsFollowNodes(SnapshotLayoutEngine);
edgeEndsAreNodeRows(SnapshotLayoutEngine);
