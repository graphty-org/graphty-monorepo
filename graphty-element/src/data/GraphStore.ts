import {
    type Column,
    type ColumnDeclPatch,
    type ColumnHandle,
    type DerivedGraph,
    edgeIsDirected,
    type EdgeListView,
    type FreezeReport,
    GraphBuilder,
    type GraphSnapshot,
    INVALID_INDEX,
    type NodeId,
    type U32,
} from "@graphty/graph-format";

import { hashEdgeEnds, hashNodeId } from "../catalog/sets/hash";
import type { EdgeId } from "../catalog/types";
import { type InputCounters, inputCountersOf } from "../session/attributes";
import { retainArray } from "../session/project/strict";
import type { DirectionProvenance } from "../session/types";
import {
    completeLoad,
    createEdgeCounter,
    DEFERRED_HASH_COLUMN,
    EDGE_ID_CEILING,
    EDGE_ID_COLUMN,
    type EdgeCounter,
    edgeCounterOf,
    IDENTITY_COLUMNS,
    type IdentityGraph,
    mintedEdgeId,
    PAIRS_ORDERED_ATTRIBUTE,
    resumeEdgeCounter,
    sessionEdgeHash,
    withNodeHashes,
} from "./edgeIdentity";
import { ElementPositions, isStorableCoordinate, POSITION_COMPONENTS } from "./positions";

/** An edge's stable-identity cells: its hash lanes, its ordinal and its pair's count. */
export interface EdgeIdentityCells {
    readonly hash: readonly [number, number];
    readonly ordinal: number;
    readonly among: number;
}

/** The payload of `snapshot-replaced` (graph-format design 14.4 rule 11). */
export interface SnapshotReplacement {
    /** The snapshot this one supersedes; null on the first freeze. */
    readonly previous: GraphSnapshot | null;
    /** The snapshot every consumer must switch to. */
    readonly next: GraphSnapshot;
    /** freezeWithReport's report, relative to the PREVIOUS freeze of this builder. */
    readonly report: FreezeReport;
}

export interface GraphStoreOptions {
    /**
     * config.data.directed. "auto" leaves the builder unlocked (14.4 rule 1). Given as a thunk it
     * is read again whenever the graph is emptied, so a cleared graph takes the setting in force
     * then, as a freshly built store would.
     */
    readonly directed: boolean | "auto" | (() => boolean | "auto");
    /**
     * config.data.knownFields.positionScale: record units -> scene units, read THROUGH A THUNK on
     * every seeding pass rather than captured once.
     *
     * The element mutates `config.data.knownFields` in place at runtime for every other known field
     * (graphty-element.ts writes them with `setDeep`), so a scale captured at construction would be
     * the one known field that silently ignored a later change while the rest followed the config.
     */
    readonly positionScale: () => number;
    /** Called INSIDE getSnapshot, after the position column is attached. */
    readonly onReplaced: (replacement: SnapshotReplacement) => void;
    /** Called before onReplaced when the freeze renumbered nodes, so Node.index can be walked. */
    readonly onNodeRemap: (remap: U32) => void;
    /** Called before onReplaced when the freeze renumbered edges, so edgesByIndex can be re-keyed. */
    readonly onEdgeRemap: (remap: U32) => void;
    /**
     * The edge counter `nextEdgeId()` draws from. Its owner (`DataManager`, a headless
     * `GraphSession`) hands the same object to every store it builds, so a Clear or a replacing
     * import never rewinds it and no edge id is issued twice in a session. A store built without
     * one counts from 0 on its own.
     */
    readonly edgeCounter?: EdgeCounter;
    /**
     * The input counters every freeze advances the tick of (design/sets 6.2). Handed in by the
     * same owner, for the same reason, as the edge counter; a store built without them keys its
     * own under itself, which is what a headless session reads.
     */
    readonly inputs?: InputCounters;
    /**
     * Whether a fresh builder may index its edge ids by offset: while ids are stamped in row
     * order, the row is the id less one offset and no per-edge map entry is kept. Read once per
     * fresh builder; absent reads false. The element turns it on for the "batched" render path.
     */
    readonly denseEdgeIds?: () => boolean;
    /**
     * Whether the builder may be let go once a load has frozen and nothing is waiting, and rebuilt
     * from the snapshot on the next write (one rebuild per builder: once rebuilt it is kept). The
     * snapshot answers every read meanwhile, so a graph loaded and only looked at holds one copy of
     * its structure and columns, not two. Absent reads false. The element turns it on for the
     * "batched" render path.
     */
    readonly releaseBuilder?: () => boolean;
}

/** What reads of the graph's structure need, answered by the builder or, while it is let go, by the snapshot. */
export interface BuilderReads {
    readonly directed: boolean;
    readonly nodeCount: number;
    readonly edgeCount: number;
    indexOf(id: NodeId): number;
    idOf(index: number): NodeId;
    hasNode(id: NodeId): boolean;
    hasEdge(edge: number): boolean;
    edgeEndpoints(edge: number): readonly [source: number, target: number];
}

/**
 * The logical edges at the given nodes, read from a snapshot's adjacency: out-arcs, and in-arcs when directed.
 * @param snapshot - The snapshot.
 * @param nodeIds - The nodes; one it does not hold is skipped.
 * @returns The edge rows, each once.
 */
function snapshotEdgeRowsAt(snapshot: GraphSnapshot, nodeIds: readonly NodeId[]): Set<number> {
    const edges = new Set<number>();
    const { rowPtr, arcToEdge } = snapshot;
    const reverse = snapshot.directed ? snapshot.reverse() : null;
    for (const id of nodeIds) {
        const row = snapshot.ids.indexOf(id);
        if (row === INVALID_INDEX) {
            continue;
        }

        for (let arc = rowPtr[row]; arc < rowPtr[row + 1]; arc++) {
            edges.add(arcToEdge[arc]);
        }

        if (reverse !== null) {
            for (let arc = reverse.rowPtr[row]; arc < reverse.rowPtr[row + 1]; arc++) {
                edges.add(arcToEdge[reverse.fwdArc[arc]]);
            }
        }
    }

    return edges;
}

/**
 * The reads a let-go builder would have answered, from the snapshot frozen from it: the same rows,
 * as a builder holds exactly its last freeze's rows until its next write.
 * @param snapshot - The snapshot.
 * @param directed - The builder's direction.
 * @returns The reads.
 */
function snapshotReads(snapshot: GraphSnapshot, directed: boolean): BuilderReads {
    // Ends by two array reads, as the builder answers them: `edgeSource` alone searches the rows.
    let list: EdgeListView | null = null;
    return {
        directed,
        nodeCount: snapshot.nodeCount,
        edgeCount: snapshot.edgeCount,
        indexOf: (id) => snapshot.ids.indexOf(id),
        idOf: (index) => snapshot.ids.idOf(index),
        hasNode: (id) => snapshot.ids.has(id),
        hasEdge: (edge) => Number.isInteger(edge) && edge >= 0 && edge < snapshot.edgeCount,
        edgeEndpoints: (edge) => {
            list ??= snapshot.edgeList();
            return [list.src[edge], list.dst[edge]];
        },
    };
}

/** Stands in for a let-go builder in the keys that name a builder, so none keeps it reachable. */
const RELEASED_BUILDER = new GraphBuilder({ directed: false });

/** What a let-go builder answered that is not in its snapshot. */
interface ReleasedBuilder {
    readonly directed: boolean;
    readonly directedLocked: boolean;
    /** Whether {@link GraphStore.restoredFrom} named it, with its count. */
    readonly restored: boolean;
    /** Its row bounds: the index space a walk out of it is sized by. */
    readonly nodeBound: number;
    readonly edgeBound: number;
}

/** The node column an importer seeds file coordinates into; deleted from every snapshot by the attach. */
const SEED_COLUMN = "graphty.importPosition";

/** Where the data placed one node: its id and coordinates, times `positionScale`. */
export interface SeedEntry {
    readonly id: NodeId;
    readonly x: number;
    readonly y: number;
    readonly z: number;
}

/**
 * The node column every frozen snapshot carries the reader's pins in.
 *
 * One byte per node, 1 while the reader has fixed that node in place. The OWNER is
 * `positions.pinnedView()`, the lane beside the coordinates; this column is that lane attached to
 * the snapshot, exactly as the position column is, so anything that reads or serializes a snapshot
 * carries the pins with the coordinates they pin rather than losing them at the freeze.
 */
const PINNED_COLUMN = "graphty.pinned";

/**
 * The edge column holding each edge's flow capacity, read from its record at ingest by
 * `resolveEdgeCapacity`. A flow algorithm reads it at the edge's declared row and hands it to the
 * port as a per-arc override (`expandEdges`), so the capacity is an exact f64 and never passes
 * through the f32 weight array. Unset rows read 1, a record's missing capacity.
 */
export const CAPACITY_COLUMN = "graphty.capacity";

/**
 * The edge column holding an edge's own direction, read from its record at ingest by
 * `resolveEdgeDirected`, with graph-format's role `"directed"`: a set cell overrides the graph's
 * direction for that edge, an unset one takes it. Declared the first time an edge states one, so a
 * graph whose edges never do carries no such column.
 */
export const EDGE_DIRECTED_COLUMN = "graphty.edgeDirected";

/** What the tests read: how many undirected views the stores have derived (one per snapshot at most). */
export const storeCounters = { undirectedDerivations: 0 };

/**
 * A freeze already committed to the store whose consumer callbacks have not all returned yet.
 *
 * `stage` is the NEXT callback to deliver, so a retry after a consumer threw resumes there instead
 * of re-delivering what already succeeded. See `publish()`.
 */
interface PendingPublish {
    /** The event payload, built once when the freeze was committed. */
    readonly replacement: SnapshotReplacement;
    /** The next callback to deliver. */
    stage: "node-remap" | "edge-remap" | "replaced";
}

/**
 * The position work a committed freeze still owes, resumable stage by stage.
 *
 * `stage` is the NEXT step to run, so a retry after a step threw resumes there instead of repeating
 * one that already landed -- repeating them is not harmless: a second `remap()` would slide every
 * surviving row down a second time, and a second `seedUnplaced()` would ask for a seed column the
 * attach has already deleted from this snapshot's table. See `applyPositions()`.
 */
interface PendingPositions {
    /** The snapshot the coordinates belong to. */
    readonly snapshot: GraphSnapshot;
    /** The freeze report's nodeRemap, or null when the freeze renumbered nothing. */
    readonly nodeRemap: U32 | null;
    /** The next step to run. */
    stage: "remap" | "seed" | "attach";
}

/** Every registered builder column's value in one row, by column name; unset cells are absent. */
type RowValues = ReadonlyMap<string, unknown>;

/** The renumbering a rebuild carries into the next freeze (see `GraphStore.materialize`), or null. */
type Carried = { readonly node: U32; readonly edge: U32; readonly hashed?: number } | null;

/**
 * An edge's stable-identity cells in a snapshot.
 * @param snapshot - The snapshot.
 * @param edgeId - The element-assigned counter.
 * @returns The cells, or undefined when the snapshot holds no such edge or it was never completed.
 */
function identityIn(snapshot: GraphSnapshot, edgeId: number): EdgeIdentityCells | undefined {
    const row = snapshot.edgeIndexOf(edgeId);
    return row === INVALID_INDEX
        ? undefined
        : identityOf(
              new Map(
                  [
                      IDENTITY_COLUMNS.edgeHash,
                      IDENTITY_COLUMNS.edgeOrdinal,
                      IDENTITY_COLUMNS.edgeAmong,
                      DEFERRED_HASH_COLUMN,
                  ]
                      .filter((name) => snapshot.edges.has(name))
                      .map((name) => [name, snapshot.edges.value(name, row)]),
              ),
          );
}

/**
 * An edge's stable-identity cells from its column values.
 * @param values - The values, by column name.
 * @returns The cells, or undefined when it has no hash yet.
 */
function identityOf(values: RowValues): EdgeIdentityCells | undefined {
    // A session edge whose hash was deferred (renderPath "batched") is completed again, from its
    // counter, like a new one. Unset reads undefined from a row's values and null from a snapshot.
    const deferred = values.get(DEFERRED_HASH_COLUMN);
    const hash = values.get(IDENTITY_COLUMNS.edgeHash) as readonly number[] | undefined;
    if (hash === undefined || (deferred !== undefined && deferred !== null)) {
        return undefined;
    }

    return {
        hash: [hash[0], hash[1]],
        ordinal: values.get(IDENTITY_COLUMNS.edgeOrdinal) as number,
        among: values.get(IDENTITY_COLUMNS.edgeAmong) as number,
    };
}

/** A node row a removal took out, with what putting it back needs. */
interface RemovedNode {
    /** Its id. */
    readonly id: NodeId;
    /** Its row in the graph it was removed from. */
    readonly index: number;
    /** Its value in every registered column: the seed coordinate, and any column added later. */
    readonly values: RowValues;
}

/** An edge row a removal took out: resolved endpoints and weight, never re-read through ingest. */
interface RemovedEdge {
    /** The element-assigned id. */
    readonly edgeId: number;
    /** Its row in the graph it was removed from. */
    readonly index: number;
    /** The source id. */
    readonly source: NodeId;
    /** The target id. */
    readonly target: NodeId;
    /** The weight. */
    readonly weight: number;
    /** Its value in every registered column except the edge id. */
    readonly values: RowValues;
}

/** The rows one removal took out, each list in ascending row order. */
export interface RemovedRows {
    readonly nodes: readonly RemovedNode[];
    readonly edges: readonly RemovedEdge[];
}

/** Where rows the graph took out were in the positions lane, by id. */
interface LaneRows {
    readonly ids: readonly NodeId[];
    readonly coords: Float32Array;
}

/** A whole graph a replace set aside, for its undo. */
export interface KeptGraph {
    /** The graph, frozen fresh so it still carries every builder column and no positions lane. */
    readonly snapshot: GraphSnapshot;
    /** How its direction had been settled. */
    readonly direction: DirectionProvenance;
    /** The direction it had before a `data.directed` setting took it over, if one had. */
    readonly unconfigured: { readonly directed: boolean; readonly direction: DirectionProvenance } | null;
}

/**
 * A structural change not applied to the builder yet (design/undo/undo-design.md section 3.4,
 * "Structural inverses are applied lazily"): rows put back or taken out again, or the whole graph
 * swapped for a kept one (`restore`) or for an empty one.
 */
type Structural =
    | { readonly kind: "insert" | "drop"; readonly rows: RemovedRows }
    | { readonly kind: "replace"; readonly kept: KeptGraph; readonly restore: boolean };

/** One freeze that renumbered rows: which one, and its remaps from the snapshot before it. */
export interface Renumbering {
    /** Its {@link GraphStore.renumberCount}. */
    readonly count: number;
    /** Node rows of the snapshot before it to rows of its own, or null when nodes kept their rows. */
    readonly node: U32 | null;
    /** Edge rows likewise. */
    readonly edge: U32 | null;
}

/**
 * A builder and everything the store keeps beside it that names its rows: what a replace sets
 * aside so that undoing the replace can take the builder back instead of rebuilding it.
 */
interface BuilderState {
    readonly builder: GraphBuilder;
    readonly handles: readonly ColumnHandle[];
    readonly edgeIdByIndex: number[];
    readonly denseRows: number;
    readonly indexByEdgeId: Map<number, number>;
    readonly denseOffset: number | null;
    readonly risingRows: number;
    readonly pairsOrdered: boolean | null;
}

/** One row of a rebuild: a row of the graph it starts from, or a recorded row put back. */
type Row<R> = number | R;

/**
 * Merge recorded rows back into a list at the rows they were removed from.
 * @param list - The rows now, in order.
 * @param inserts - The recorded rows, ascending by `index`.
 * @returns The merged list.
 */
function mergeAt<R extends { readonly index: number }>(list: readonly Row<R>[], inserts: readonly R[]): Row<R>[] {
    const out: Row<R>[] = [];
    let at = 0;
    for (const row of inserts) {
        while (out.length < row.index && at < list.length) {
            out.push(list[at++]);
        }

        out.push(row);
    }

    while (at < list.length) {
        out.push(list[at++]);
    }

    return out;
}

/**
 * The graph a rebuild starts from: the builder now, frozen (with the walk from its rows to the
 * frozen ones), the kept graph a restore puts back, or none for a replace that empties it.
 * @param old - The builder now; null only for a replace, while it is let go.
 * @param replace - The replace the rebuild starts from, or null to start from the builder now.
 * @param nodeBound - The builder's node row bound.
 * @param edgeBound - The builder's edge row bound.
 * @returns The base snapshot, and the builder's rows in it when it was frozen from the builder.
 */
function rebuildBase(
    old: GraphBuilder | null,
    replace: Extract<Structural, { kind: "replace" }> | null,
    nodeBound: number,
    edgeBound: number,
): { base: GraphSnapshot | null; oldNodes: U32 | null; oldEdges: U32 | null } {
    if (replace === null) {
        if (old === null) {
            throw new Error("GraphStore: a rebuild from the builder now needs the builder");
        }

        // The rebuild reads the base's edge list; prepared from the builder's rows, not a walk of the core.
        const frozen = old.freezeWithReport({ label: "graphty-element rebuild", prepare: ["edgeList"] });
        return {
            base: frozen.snapshot,
            oldNodes: frozen.report.nodeRemap ?? identityWalk(nodeBound),
            oldEdges: frozen.report.edgeRemap ?? identityWalk(edgeBound),
        };
    }

    return { base: replace.restore ? replace.kept.snapshot : null, oldNodes: null, oldEdges: null };
}

/**
 * The walk that keeps every row where it is.
 * @param rows - The row count.
 * @returns `walk[row] === row` for every row.
 */
function identityWalk(rows: number): U32 {
    const walk = new Uint32Array(rows);
    for (let row = 0; row < rows; row++) {
        walk[row] = row;
    }

    return walk;
}

/**
 * A rebuild row's node id.
 * @param base - The graph the rebuild starts from.
 * @param row - A base row or a recorded row.
 * @returns The id.
 */
function nodeIdOfRow(base: GraphSnapshot | null, row: Row<RemovedNode>): NodeId {
    return typeof row === "number" ? (base as GraphSnapshot).ids.idOf(row) : row.id;
}

/**
 * A rebuild row's edge id.
 * @param base - The graph the rebuild starts from.
 * @param row - A base row or a recorded row.
 * @returns The id.
 */
function edgeIdOfRow(base: GraphSnapshot | null, row: Row<RemovedEdge>): unknown {
    return typeof row === "number" ? (base as GraphSnapshot).edges.value(EDGE_ID_COLUMN, row) : row.edgeId;
}

/**
 * The rows a rebuild writes: every row of its base, with the waiting inserts merged in at their
 * recorded rows and the waiting drops taken out, in order.
 * @param base - The graph the rebuild starts from, or null for none.
 * @param changes - The inserts and removals after it, in order.
 * @returns The node rows and the edge rows.
 */
function pendingRows(
    base: GraphSnapshot | null,
    changes: readonly Structural[],
): { nodeRows: Row<RemovedNode>[]; edgeRows: Row<RemovedEdge>[] } {
    let nodeRows: Row<RemovedNode>[] = [...identityWalk(base?.nodeCount ?? 0)];
    let edgeRows: Row<RemovedEdge>[] = [...identityWalk(base?.edgeCount ?? 0)];
    for (const change of changes) {
        if (change.kind === "insert") {
            nodeRows = mergeAt(nodeRows, change.rows.nodes);
            edgeRows = mergeAt(edgeRows, change.rows.edges);
        } else if (change.kind === "drop") {
            const nodes = new Set(change.rows.nodes.map((each) => each.id));
            const edges = new Set(change.rows.edges.map((each) => each.edgeId));
            nodeRows = nodeRows.filter((row) => !nodes.has(nodeIdOfRow(base, row)));
            edgeRows = edgeRows.filter((row) => !edges.has(edgeIdOfRow(base, row) as number));
        }
    }

    return { nodeRows, edgeRows };
}

/**
 * The row of an edge id among the first `rows` rows of an array whose ids rise with the row.
 * @param ids - The ids by row.
 * @param rows - How many rows rise.
 * @param edgeId - The id.
 * @returns The row, or INVALID_INDEX.
 */
function risingRowOf(ids: readonly number[], rows: number, edgeId: number): number {
    let low = 0;
    let high = rows - 1;
    while (low <= high) {
        const middle = (low + high) >>> 1;
        const id = ids[middle];
        if (id === edgeId) {
            return middle;
        }

        if (id < edgeId) {
            low = middle + 1;
        } else {
            high = middle - 1;
        }
    }

    return INVALID_INDEX;
}

/**
 * Copy a snapshot's rows into an empty builder so each lands on its own row: nodes (ids that are
 * their own rows as anonymous nodes, as a load adds them, so no id map is built), every edge in one
 * call by node index, then the cells a column at a time.
 * @param builder - The empty builder.
 * @param base - The snapshot.
 * @param nodeColumns - Its node columns as frozen, before the position lane replaced the seed column.
 * @param edgeIdHandle - The builder's edge id column.
 */
function copyBaseRows(
    builder: GraphBuilder,
    base: GraphSnapshot,
    nodeColumns: readonly Column[],
    edgeIdHandle: ColumnHandle,
): void {
    // Ids that are their own rows go in as anonymous nodes, as the load added them: no id map.
    let anonymous = 0;
    while (anonymous < base.nodeCount && base.ids.idOf(anonymous) === anonymous) {
        anonymous++;
    }

    builder.addAnonymousNodes(anonymous);
    for (let row = anonymous; row < base.nodeCount; row++) {
        builder.addNode(base.ids.idOf(row));
    }

    const list = base.edgeList();
    builder.addEdges(list.src, list.dst, list.weights ?? undefined);
    for (const column of nodeColumns) {
        if (!copyColumnWhole(builder, "node", column)) {
            copyColumnCells(column, (row, value) => {
                builder.setNodeValue(column.meta.name, row, value);
            });
        }
    }

    for (const column of base.edges) {
        if (column.meta.role !== "weight" && !copyColumnWhole(builder, "edge", column)) {
            const handle = column.meta.name === EDGE_ID_COLUMN ? edgeIdHandle : column.meta.name;
            copyColumnCells(column, (row, value) => {
                builder.setEdgeValue(handle, row, value);
            });
        }
    }
}

/**
 * The columns the store declares itself, the only ones {@link copyColumnWhole} copies whole. A column a
 * write auto-declared is inferred and must stay so: copied whole under its frozen metadata it became a
 * declared column of fixed dtype, and a later value of another type threw E_COLUMN_TYPE instead of
 * widening it.
 * ponytail: a consumer's numeric columns still go cell by cell; a whole copy that stays inferred needs
 * graph-format to stage a typed array as an inferred column.
 */
const STORE_DECLARED_COLUMNS: ReadonlySet<string> = new Set([
    SEED_COLUMN,
    EDGE_ID_COLUMN,
    CAPACITY_COLUMN,
    DEFERRED_HASH_COLUMN,
    ...Object.values(IDENTITY_COLUMNS),
]);

/**
 * Copy a numeric column with every row set into a builder in one bulk write, under the metadata it
 * had: a million-edge column cell by cell was most of the quarter second the first edit after a
 * load spent bringing the builder back (issue #9164).
 * @param builder - The builder, holding as many rows as the column.
 * @param domain - Node or edge.
 * @param column - The frozen column.
 * @param moved - Each column row's row in the builder, INVALID_INDEX for one dropped; omitted for the
 *     same rows, when the builder holds exactly the column's rows.
 * @returns False, writing nothing, when the column is not of that kind.
 */
function copyColumnWhole(builder: GraphBuilder, domain: "node" | "edge", column: Column, moved?: U32): boolean {
    const { meta } = column;
    const numeric = ["f32", "f64", "i32", "u32", "u8"].includes(column.dtype);
    const rows = domain === "node" ? builder.nodeBound : builder.edgeBound;
    const length = moved?.length ?? rows;
    if (
        !numeric ||
        !STORE_DECLARED_COLUMNS.has(meta.name) ||
        column.nullCount !== 0 ||
        meta.refersTo !== null ||
        column.length !== length
    ) {
        return false;
    }

    const from = (column as unknown as { data: Float64Array<ArrayBuffer> }).data;
    const width = meta.components;
    const data = moved === undefined ? from.slice(0, rows * width) : scatterRows(from, width, moved, rows);
    // Its own metadata as the declaration: every field it has, less the two the call names and the
    // ones it holds none of.
    const decl = Object.fromEntries(
        Object.entries(meta).filter(([key, value]) => key !== "name" && key !== "domain" && value !== null),
    ) as ColumnDeclPatch;
    if (domain === "node") {
        builder.setNodeColumn(meta.name, data, decl);
    } else {
        builder.setEdgeColumn(meta.name, data, decl);
    }

    return true;
}

/**
 * A column's values moved onto new rows, in a new array of the same type.
 * @param from - The values, `width` per row.
 * @param width - Values per row.
 * @param moved - Each row's new row, or INVALID_INDEX.
 * @param rows - The new row count.
 * @returns The new array; rows nothing moved onto hold 0.
 */
function scatterRows(
    from: Float64Array<ArrayBuffer>,
    width: number,
    moved: U32,
    rows: number,
): Float64Array<ArrayBuffer> {
    const data = new (from.constructor as Float64ArrayConstructor)(rows * width);
    // By runs of rows that keep their order, one `copyWithin`-sized `set` each: an undo that puts one row
    // back moves two runs, not a million rows one `subarray` at a time.
    let row = 0;
    while (row < moved.length) {
        const to = moved[row];
        let end = row + 1;
        if (to !== INVALID_INDEX) {
            while (end < moved.length && moved[end] === to + (end - row)) {
                end++;
            }

            data.set(from.subarray(row * width, end * width), to * width);
        }

        row = end;
    }

    return data;
}

/**
 * Hand every set cell of a column to a writer, row by row.
 * @param column - The column.
 * @param write - Writes one cell.
 */
function copyColumnCells(column: Column, write: (row: number, value: unknown) => void): void {
    for (let row = 0; row < column.length; row++) {
        if (column.isSet(row)) {
            write(row, column.value(row));
        }
    }
}

/**
 * The edge ids of a rebuild's base rows, by their rows in the new builder: read from the id column's array
 * where its cell is set, where reading each through the table was a call per edge.
 * @param base - The graph the rebuild starts from.
 * @param baseEdge - Each base edge row's row in the new builder, INVALID_INDEX for one dropped.
 * @param rows - The new builder's edge row bound.
 * @returns The ids; the rows put back are left for the caller.
 */
function baseEdgeIds(base: GraphSnapshot, baseEdge: U32, rows: number): number[] {
    const ids = new Array<number>(rows);
    const stamped = base.edges.typed(EDGE_ID_COLUMN, "u32");
    for (let row = 0; row < baseEdge.length; row++) {
        const index = baseEdge[row];
        if (index !== INVALID_INDEX) {
            ids[index] =
                stamped?.isSet(row) === true ? stamped.data[row] : (base.edges.value(EDGE_ID_COLUMN, row) as number);
        }
    }

    return ids;
}

/**
 * Add a rebuild's edge rows to its builder in order: each run of base rows as whole arrays, and each
 * row put back on its own.
 * @param builder - The new builder, holding the nodes.
 * @param list - The base's edge list.
 * @param baseNode - Each base node row's row in the builder.
 * @param edgeRows - The rows, in order: a base row by number, or a row put back.
 * @param baseEdge - Filled with each base edge row's row in the builder.
 * @returns The rows put back, with their rows in the builder.
 */
function addEdgeRuns(
    builder: GraphBuilder,
    list: EdgeListView,
    baseNode: U32,
    edgeRows: readonly Row<RemovedEdge>[],
    baseEdge: Uint32Array,
): [number, RemovedEdge][] {
    const recorded: [number, RemovedEdge][] = [];
    // The run is base rows [start, end): rows go back in their base order, so a run is a range.
    let start = 0;
    let end = 0;
    const flush = (): void => {
        const count = end - start;
        if (count === 0) {
            return;
        }

        const src = new Uint32Array(count);
        const dst = new Uint32Array(count);
        for (let at = 0; at < count; at++) {
            src[at] = baseNode[list.src[start + at]];
            dst[at] = baseNode[list.dst[start + at]];
        }

        const given = list.weights;
        const first = builder.addEdges(src, dst, given === null ? undefined : given.subarray(start, end));
        for (let at = 0; at < count; at++) {
            baseEdge[start + at] = first + at;
        }

        start = end;
    };
    for (const row of edgeRows) {
        if (typeof row !== "number") {
            flush();
            recorded.push([builder.addEdge(row.source, row.target, row.weight), row]);
        } else if (row === end) {
            end++;
        } else {
            flush();
            start = row;
            end = row + 1;
        }
    }

    flush();
    return recorded;
}

/**
 * Copy the columns of a rebuild's base into its new builder, each base row onto its new row: a
 * numeric column with every row set, and set in every recorded row too, as one array scattered in
 * a typed pass; any other cell by cell. The recorded rows' slots are left for their own writes. An
 * undo that puts one node back between a million edges wrote every cell one call at a time, for
 * most of a second (issue #9164).
 * @param builder - The new builder, holding every row already.
 * @param domain - Node or edge.
 * @param columns - The base's columns of that domain, less any the caller writes itself.
 * @param moved - Each base row's new row, or INVALID_INDEX.
 * @param recorded - The values of the rows put back, which decide whether a column can go whole.
 * @param cell - Writes one cell by column, for a column copied cell by cell.
 */
function copyColumnsByRow(
    builder: GraphBuilder,
    domain: "node" | "edge",
    columns: readonly Column[],
    moved: U32,
    recorded: readonly RowValues[],
    cell: (column: Column, row: number, value: unknown) => void,
): void {
    for (const column of columns) {
        // Whole only when every row put back writes the column too: a row put back with no value in it
        // would otherwise read as set.
        const whole =
            recorded.every((values) => values.has(column.meta.name)) && copyColumnWhole(builder, domain, column, moved);
        if (!whole) {
            copyColumnCells(column, (row, value) => {
                const to = moved[row] ?? INVALID_INDEX;
                if (to !== INVALID_INDEX) {
                    cell(column, to, value);
                }
            });
        }
    }
}

/**
 * Compose two walks: `target[row] = second[first[row]]`, INVALID_INDEX wherever either has none.
 * @param target - The composed walk, written in place.
 * @param first - The first walk.
 * @param second - The second walk.
 */
function chainWalk(target: U32, first: U32, second: U32): void {
    for (let row = 0; row < target.length; row++) {
        const at = first[row] ?? INVALID_INDEX;
        target[row] = at === INVALID_INDEX ? INVALID_INDEX : (second[at] ?? INVALID_INDEX);
    }
}

/**
 * The builder rows a run of removals has taken out, as a Fenwick tree over the rows the builder
 * had when the run began: marking a row and counting the marked rows below one are both
 * O(log rows), so a run of k one-row removals costs O(k log rows) rather than the O(k^2) of
 * keeping a sorted list and inserting into it (issue #2788).
 */
class RowsTaken {
    /** One-based: entry i covers the rows (i - lowbit(i), i]. */
    private readonly tree: Int32Array;

    /**
     * An empty set over the rows below a bound.
     * @param bound - One past the highest row the run can take out.
     */
    constructor(bound: number) {
        // ponytail: allocated once per run, O(rows); the freeze that starts a run is O(rows) too.
        this.tree = new Int32Array(bound + 1);
    }

    /**
     * Mark rows taken out.
     * @param rows - The rows; none marked before.
     */
    add(rows: readonly number[]): void {
        for (const row of rows) {
            for (let at = row + 1; at < this.tree.length; at += at & -at) {
                this.tree[at]++;
            }
        }
    }

    /**
     * Where a builder row lands once the rows taken out before it are compacted away: the row less
     * how many of those sit below it.
     * @param row - The builder row, itself not taken out.
     * @returns The row in the compacted graph.
     */
    compacted(row: number): number {
        let below = 0;
        for (let at = row; at > 0; at -= at & -at) {
            below += this.tree[at];
        }

        return row - below;
    }
}

/** The removals {@link GraphStore.removeRows} has run since the last freeze, and what they read. */
interface RemovalRun {
    /** The builder and its `mutationCount` right after the last removal of the run. */
    readonly builder: GraphBuilder;
    readonly count: number;
    readonly snapshot: GraphSnapshot;
    /** The node rows taken out; the next removal of the run adds to it in place. */
    readonly nodes: RowsTaken;
    /** The edge rows taken out; likewise. */
    readonly edges: RowsTaken;
}

/**
 * Follow one remap with another.
 * @param first - old index -> middle index.
 * @param second - middle index -> new index, or null for none.
 * @returns old index -> new index.
 */
function compose(first: U32, second: U32 | null): U32 {
    if (second === null) {
        return first;
    }

    return first.map((middle) => (middle === INVALID_INDEX ? INVALID_INDEX : (second[middle] ?? INVALID_INDEX)));
}

/**
 * The element's ONE graph-format builder and the snapshot it freezes to (graph-format design 14.4).
 *
 * DataManager owns one of these for the life of the Graph. Nothing else freezes: `getSnapshot()` is
 * the only freeze site and it is LAZY, so however many mutations a burst contains -- through the
 * operation queue, through `skipQueue`, or through `addDataFromSource`, which bypasses the queue
 * entirely (Graph.ts:332-334) -- the first reader after the burst pays for exactly one freeze and
 * every later reader until the builder's next mutation gets the cached object.
 *
 * The element -- not the snapshot -- owns node coordinates: after every freeze `positions.view()` is
 * attached as the snapshot's `role: "position"` column BY REFERENCE, so a re-freeze never loses a
 * coordinate and every reader of the snapshot sees the live array.
 *
 * THE TRANSFER HAZARD (DEP-M6-D). A snapshot's own transfer list claims that live buffer as
 * exclusively transferable, because `AttributeTable.set` claims one holder of it and graph-format
 * exports no way for a consumer to say it still holds the buffer too. So NOTHING in the element
 * calls a snapshot's transfer-list or wire-form methods, and `test/data/no-transfer.test.ts` pins
 * that for the whole of `src/` -- which is why this note spells none of those method names in the
 * dotted form the guard greps for. Handing that list to `postMessage` would DETACH the array the
 * render loop reads every frame, and the symptom is a blank canvas with nothing in the console.
 */
export class GraphStore {
    /** The element-owned node coordinates, lent to every snapshot. */
    readonly positions = new ElementPositions();

    private readonly options: GraphStoreOptions;
    /**
     * The builder now, or null while it is let go ({@link GraphStoreOptions.releaseBuilder}).
     * Replaced only by a rebuild; see {@link GraphStore.builder}.
     */
    private held: GraphBuilder | null = null;
    /**
     * Whether the builder may be let go: true from the store's start, from each load that
     * replaces the graph and from the end of a load that has paid for the rebuilds so far (see
     * {@link GraphStore.rowsLoaded}), false from the first rebuild after a release (of a builder
     * holding edges) until then, so editing a loaded graph rebuilds it once, not after every quiet
     * moment.
     */
    private releasable = true;
    /**
     * Rows (nodes plus edges) the loads since the graph was last replaced added, and rows the
     * rebuilds in that time copied. A load lets the builder go again only while the first is at
     * least the second, so the rows rebuilds copy stay within the rows loaded plus one graph:
     * many pages or sources rebuild a few times, never once per page.
     */
    private rowsLoaded = 0;
    private rowsCopied = 0;
    /** The graph's rows when the outermost open load opened. */
    private rowsAtOpen = 0;
    /** The builder let go, while it is. */
    private released: ReleasedBuilder | null = null;
    /** How many times a let-go builder was rebuilt. */
    private revivals = 0;
    /** The snapshot's answers for the let-go builder, made once per release. */
    private readsOf: {
        readonly snapshot: GraphSnapshot;
        readonly released: ReleasedBuilder;
        readonly reads: BuilderReads;
    } | null = null;
    private seedHandle: ColumnHandle;
    private edgeIdHandle: ColumnHandle;
    private capacityHandle: ColumnHandle;
    /** Structural changes waiting to be applied, already folded to their net effect. */
    private structural: Structural[] = [];
    /** Every column of the last freeze, taken before the positions lane replaced the seed column. */
    private frozenColumns: { readonly node: readonly Column[]; readonly edge: readonly Column[] } = {
        node: [],
        edge: [],
    };
    private rebuilds = 0;
    /**
     * Strict: the resident snapshot last sealed. Each dispatch checks its arrays; a snapshot no
     * longer resident is checked by the sweep after each test.
     */
    sealedResident: GraphSnapshot | null = null;
    private readonly counter: EdgeCounter;
    private nodeHashColumn: ColumnHandle;
    private edgeHashColumn: ColumnHandle;
    private edgeOrdinalColumn: ColumnHandle;
    private edgeAmongColumn: ColumnHandle;
    /** Node rows below this have their hash; rows from here to `nodeBound` are new. */
    private nodeMark = 0;
    /** Edges ingested outside a load and not yet completed: row, counter, file id. */
    private sessionEdges: { row: number; counter: number; fileId: string | number | undefined }[] = [];
    /**
     * Whether a session edge was left uncompleted since the last completion pass (renderPath
     * "batched", see {@link GraphStore.recordIngestedEdge}): the pass still latches for it, as it
     * would had it hashed the edge.
     */
    private mintedDeferred = false;
    /** The {@link DEFERRED_HASH_COLUMN} handle and the builder it belongs to, declared on first use. */
    private deferredHash: { builder: GraphBuilder; handle: ColumnHandle } | null = null;
    /** The {@link EDGE_DIRECTED_COLUMN} handle and the builder it belongs to, declared on first use. */
    private edgeDirection: { builder: GraphBuilder; handle: ColumnHandle } | null = null;
    /** Rows of the open load, in ingest order, remapped by every compacting freeze. */
    private loadRows = new Uint32Array(64);
    private loadLength = 0;
    /** File ids of the open load's edges, aligned with `loadRows`; sparse. */
    private loadFileIds: (string | number | undefined)[] = [];
    /** Open `openLoad()` calls; loads that overlap are completed as one. */
    private loadDepth = 0;
    /** Whether edge pairs are ordered, latched when the first edge is completed. */
    private pairsOrdered: boolean | null = null;
    /** The counters whose tick every freeze advances; the graph primitives bump its fields. */
    readonly inputs: InputCounters;
    private readonly undirectedCache = new WeakMap<GraphSnapshot, DerivedGraph>();
    /** The direction setting {@link GraphStore.withSettingHeld} read for the work it is running, else null. */
    private heldSetting: { readonly directed: boolean | "auto" } | null = null;
    private cache: GraphSnapshot | null = null;
    /**
     * The builder the cache was frozen from and its `mutationCount` just after that freeze: the
     * cache key. graph-format counts every change that makes the next freeze differ, so no write
     * path has to remember to invalidate the cache.
     */
    private cachedFrom: {
        readonly builder: GraphBuilder;
        readonly count: number;
        readonly records: number;
    } | null = null;
    /** Moved by {@link GraphStore.recordsChanged}: record writes the builder cannot count. */
    private records = 0;
    /**
     * The edge-id column, mirrored by builder row: what {@link GraphStore.edgeIdAt} reads. Empty
     * while {@link GraphStore.denseRows} stands in for it.
     */
    private edgeIdByIndex: number[] = [];
    /**
     * While every edge was stamped in row order from the first (`denseEdgeIds`), how many rows
     * were: row `i` below it holds id `i + denseOffset`, and no array is kept (8 MB a million
     * edges). Zero once {@link GraphStore.edgeIdByIndex} holds the ids.
     */
    private denseRows = 0;
    /**
     * Builder row by edge id: what {@link GraphStore.edgeIndexOf} reads. A map, not an array, as
     * counters only grow; every compacting freeze rebuilds it from the live rows, so it holds the
     * live edges plus at most the ones removed since the last freeze.
     */
    private indexByEdgeId = new Map<number, number>();
    /**
     * With `denseEdgeIds`, the id less the row of the first edge stamped into this builder: an
     * edge stamped where id - row equals it has no entry in {@link indexByEdgeId}. Null when off.
     */
    private denseOffset: number | null = null;
    /**
     * After a compacting freeze, how many rows of {@link GraphStore.edgeIdByIndex} hold ids that
     * rise with the row (counters stamped in order stay in order through a removal): those rows are
     * found by binary search and have no entry in {@link GraphStore.indexByEdgeId}, so a removal at a
     * million edges rebuilds no map. Zero when off.
     */
    private risingRows = 0;
    /**
     * The kept graph the builder was last restored from, with the builder and its mutation count
     * once that restore settled. While the count still matches, the builder holds exactly that
     * kept graph. Held weakly, so it never keeps a step's graph alive after the history drops it.
     */
    private restoredFrom: {
        readonly kept: WeakRef<KeptGraph>;
        readonly builder: GraphBuilder;
        readonly count: number;
    } | null = null;
    /** A restore just materialized, recorded in {@link GraphStore.restoredFrom} once it has frozen. */
    private restoring: KeptGraph | null = null;
    /**
     * The builder a replace swapped out while it still held exactly the graph that replace set
     * aside, so the replace's undo takes it back rather than rebuilding the same graph from the
     * kept snapshot: a redo and an undo of a replacing import cost no rebuild (issue #1253). Keyed
     * weakly by the kept graph, so it goes when the history drops the step; one at a time.
     */
    private readonly setAside = new WeakMap<KeptGraph, { readonly state: BuilderState; readonly count: number }>();
    private setAsideKey: WeakRef<KeptGraph> | null = null;
    private renumbers = 0;
    private renumbering: Renumbering | null = null;
    private pending: PendingPublish | null = null;
    private pendingPositions: PendingPositions | null = null;
    /**
     * The builder rows {@link GraphStore.removeRows} has taken out since the cached snapshot was
     * frozen, each list ascending, while nothing else has written the graph or frozen it: the
     * builder state the last of those removals left, and the snapshot they were all read against.
     */
    private removedSinceFreeze: RemovalRun | null = null;
    /**
     * Where the rows each removal and each kept graph took out were in the lane, read again at
     * every redo: the lane half of a removed row, so undoing the removal puts the node back where
     * it was rather than where its file seeded it.
     */
    private readonly heldLane = new WeakMap<RemovedRows | KeptGraph, LaneRows>();
    /** Rows put back since the last freeze, by what put them back; written once they have rows. */
    private readonly laneToRestore = new Map<RemovedRows | KeptGraph, LaneRows>();
    private publishing = false;
    private disposed = false;
    /** The builder and its `mutationCount` after the last write the store accounted for. */
    private accounted: { builder: GraphBuilder; count: number };
    /** Builder mutations found unaccounted for before a write of the store's own. */
    private drift = 0;

    /**
     * Build the empty store: one builder, one position array, the two element columns.
     * @param options - the store's configuration and its three freeze callbacks
     */
    constructor(options: GraphStoreOptions) {
        this.options = options;
        this.direction = this.emptyDirection();
        this.current = this.createBuilder(this.emptyDirected());
        this.seedHandle = this.current.nodeColumn(SEED_COLUMN);
        this.edgeIdHandle = this.current.edgeColumn(EDGE_ID_COLUMN);
        this.capacityHandle = this.current.edgeColumn(CAPACITY_COLUMN);
        this.nodeHashColumn = this.current.nodeColumn(IDENTITY_COLUMNS.nodeHash);
        this.edgeHashColumn = this.current.edgeColumn(IDENTITY_COLUMNS.edgeHash);
        this.edgeOrdinalColumn = this.current.edgeColumn(IDENTITY_COLUMNS.edgeOrdinal);
        this.edgeAmongColumn = this.current.edgeColumn(IDENTITY_COLUMNS.edgeAmong);
        this.counter = options.edgeCounter ?? createEdgeCounter();
        this.inputs = options.inputs ?? inputCountersOf(this);
        this.accounted = { builder: this.current, count: this.current.mutationCount };
    }

    /**
     * The one builder. Reading it first applies any structural change still waiting, so a reader
     * never sees rows in an order the graph does not hold. A rebuild replaces the object: hold the
     * store, not the builder.
     * @returns the builder
     */
    get builder(): GraphBuilder {
        this.settle();
        return this.current;
    }

    /**
     * Reads of the graph's structure, settled as {@link GraphStore.builder} is, that do not bring a
     * let-go builder back: the snapshot answers them while it is let go.
     * @returns the builder, or the snapshot's answers for it
     */
    get reads(): BuilderReads {
        this.settle();
        const { held, released, cache } = this;
        if (held !== null) {
            return held;
        }

        // One reads object per snapshot: a paint asks once per row.
        if (this.readsOf?.snapshot !== cache || this.readsOf.released !== released) {
            this.readsOf = {
                snapshot: cache as GraphSnapshot,
                released: released as ReleasedBuilder,
                reads: snapshotReads(cache as GraphSnapshot, (released as ReleasedBuilder).directed),
            };
        }

        return this.readsOf.reads;
    }

    /**
     * Whether the builder is let go now, and how many times one was rebuilt after a release.
     * @returns the state
     */
    get builderRelease(): { readonly released: boolean; readonly revivals: number } {
        return { released: this.held === null, revivals: this.revivals };
    }

    /**
     * The graph's rows (nodes plus edges), read without rebuilding a let-go builder.
     * @returns the row count
     */
    private rowCount(): number {
        const graph = this.held ?? this.cache;
        return graph === null ? 0 : graph.nodeCount + graph.edgeCount;
    }

    /**
     * The builder now, rebuilt from the snapshot first when it was let go.
     * @returns the builder
     */
    private get current(): GraphBuilder {
        return this.held ?? this.revive();
    }

    /**
     * The builder's row bounds, without rebuilding a let-go one.
     * @returns The bounds.
     */
    private bounds(): { readonly nodeBound: number; readonly edgeBound: number } {
        return this.held ?? (this.released as ReleasedBuilder);
    }

    private set current(builder: GraphBuilder) {
        this.held = builder;
        this.released = null;
    }

    /**
     * Let the builder go, when the option is on, this builder was never rebuilt from a release, its
     * last freeze is current and nothing is waiting that would write it: the snapshot holds the same
     * rows, and {@link GraphStore.revive} builds it again from there on the next write. The session
     * calls it once no command is running and every pass has run, so a load's own reads between
     * its writes never let it go.
     */
    releaseIdle(): void {
        const builder = this.held;
        const from = this.cachedFrom;
        if (
            builder === null ||
            !this.releasable ||
            // An empty builder holds nothing worth letting go, and rebuilding it would use up the one rebuild.
            builder.nodeCount === 0 ||
            this.options.releaseBuilder?.() !== true ||
            this.cache === null ||
            from?.builder !== builder ||
            from.count !== builder.mutationCount ||
            from.records !== this.records ||
            this.structural.length > 0 ||
            this.loadDepth > 0 ||
            this.loadLength > 0 ||
            this.sessionEdges.length > 0 ||
            this.mintedDeferred ||
            this.pending !== null ||
            this.pendingPositions !== null ||
            this.publishing ||
            this.restoring !== null ||
            (this.pairsOrdered === null && builder.edgeCount > 0) ||
            this.accounted.builder !== builder ||
            this.accounted.count !== builder.mutationCount ||
            this.directionOutOfStep()
        ) {
            return;
        }

        const restored = this.restoredFrom;
        this.released = {
            directed: builder.directed,
            directedLocked: builder.directedLocked,
            restored: restored?.builder === builder && restored.count === builder.mutationCount,
            nodeBound: builder.nodeBound,
            edgeBound: builder.edgeBound,
        };
        // Nothing may keep the builder reachable: each key that names it is rewritten on revive.
        this.held = null;
        this.cachedFrom = { builder: RELEASED_BUILDER, count: 0, records: from.records };
        this.accounted = { builder: RELEASED_BUILDER, count: 0 };
        if (restored?.builder === builder) {
            this.restoredFrom = { kept: restored.kept, builder: RELEASED_BUILDER, count: 0 };
        }

        this.removedSinceFreeze = null;
        this.deferredHash = null;
        this.edgeDirection = null;
    }

    /**
     * Build the let-go builder again from the snapshot it was frozen to: every node row with its
     * cells as frozen (the seed column as it was before the attach replaced it), every edge row with
     * its endpoints, weight, cells and edge id, in row order, so every row and edge id is where it
     * was and the snapshot still answers for it. Kept from then on.
     * @returns the builder
     */
    private revive(): GraphBuilder {
        const base = this.cache;
        const { released } = this;
        if (base === null || released === null) {
            throw new Error("GraphStore: the builder was let go with no snapshot to rebuild it from");
        }

        // Locked as it was let go, not as the setting is now: a `data.directed` set while it was let
        // go is still to be followed, which reads the direction the graph had before the setting.
        const builder = this.createBuilder(released.directed, released.directedLocked);
        this.held = builder;
        // A rebuild before any edge is in is still the load (nodes, then edges in a second
        // command), so the builder may go again once the edges are in.
        // ponytail: a graph that never gets edges rebuilds on every edit after a quiet moment; count
        // rebuilds per load if node-only editing shows up in a profile.
        this.releasable = base.edgeCount === 0;
        this.rowsCopied += base.nodeCount + base.edgeCount;
        this.released = null;
        this.readsOf = null;
        this.revivals++;
        if (base.edges.has(EDGE_DIRECTED_COLUMN)) {
            // Declared before the cells are copied by name, so the column keeps its role.
            this.edgeDirectedHandle();
        }

        if (this.pairsOrdered !== null) {
            builder.setGraphValue(PAIRS_ORDERED_ATTRIBUTE, this.pairsOrdered ? 1 : 0, { dtype: "u8" });
        }

        copyBaseRows(builder, base, this.frozenColumns.node, this.edgeIdHandle);

        const count = builder.mutationCount;
        this.cachedFrom = { builder, count, records: this.cachedFrom?.records ?? this.records };
        this.accounted = { builder, count };
        const restored = this.restoredFrom;
        if (released.restored && restored !== null) {
            this.restoredFrom = { kept: restored.kept, builder, count };
        }

        return builder;
    }

    /**
     * Handle of the importer seed column; `setNodeValue(seedColumn, i, [x, y, z])` seeds a node.
     * @returns the handle of the current builder
     */
    get seedColumn(): ColumnHandle {
        this.settle();
        return this.seedHandle;
    }

    /**
     * Handle of the element-assigned edge counter column.
     * @returns the handle of the current builder
     */
    get edgeIdColumn(): ColumnHandle {
        this.settle();
        return this.edgeIdHandle;
    }

    /**
     * Handle of the edge capacity column ({@link CAPACITY_COLUMN}).
     * @returns the handle of the current builder
     */
    get capacityColumn(): ColumnHandle {
        this.settle();
        return this.capacityHandle;
    }

    /**
     * How many times a structural change rebuilt the builder rather than appending to it.
     * @returns the count
     */
    get rebuildCount(): number {
        return this.rebuilds;
    }

    /**
     * How many published freezes renumbered rows: a compaction after a removal, or a rebuild.
     * Between two reads with the same count, every row kept its index and new rows were appended.
     * @returns the count
     */
    get renumberCount(): number {
        return this.renumbers;
    }

    /**
     * The last freeze that renumbered rows: its place in {@link GraphStore.renumberCount} and its
     * remaps from the snapshot before it.
     * @returns The renumbering, or null before any.
     */
    get lastRenumbering(): Renumbering | null {
        return this.renumbering;
    }

    /**
     * Run `work` with the direction setting read once, at its start, instead of at every read of the graph. Every
     * read of {@link GraphStore.reads} or {@link GraphStore.builder} checks the setting, because a change to it
     * rebuilds the graph; on a graph the element draws that check reads the whole configuration document, and a
     * frame that places 120,000 edges reads the graph several times per edge (about 44 ms a frame, issue #9420). For
     * work that changes no setting, such as placing the edges for a frame. Nested calls share the outer one's reading.
     * @param work - The work.
     * @returns What it returns.
     */
    withSettingHeld<T>(work: () => T): T {
        if (this.heldSetting !== null) {
            return work();
        }

        this.heldSetting = { directed: this.directedSetting() };
        try {
            return work();
        } finally {
            this.heldSetting = null;
        }
    }

    /**
     * The direction setting now.
     * @returns config.data.directed
     */
    private directedSetting(): boolean | "auto" {
        if (this.heldSetting !== null) {
            return this.heldSetting.directed;
        }

        const { directed } = this.options;
        return typeof directed === "function" ? directed() : directed;
    }

    /**
     * The direction an empty graph starts with: the configured one, or directed until a file says.
     * @returns Whether it is directed.
     */
    private emptyDirected(): boolean {
        const setting = this.directedSetting();
        return typeof setting === "boolean" ? setting : true;
    }

    /**
     * Whether the builder was made under a direction setting other than the one in force now.
     * @returns True when it must be rebuilt to follow the setting.
     */
    private directionOutOfStep(): boolean {
        const builder = this.held ?? (this.released as ReleasedBuilder);
        const setting = this.directedSetting();
        return typeof setting === "boolean"
            ? builder.directed !== setting || !builder.directedLocked
            : builder.directedLocked || this.unconfigured !== null;
    }

    /**
     * Settle the direction a rebuild that follows the setting gives the graph, and how it was
     * settled: the configured one, or under "auto" the one the graph had before a setting took it
     * over -- what its file declared, or directed when nothing did -- so taking a setting back
     * puts the graph back as it was.
     * @returns Whether it is directed.
     */
    private followSetting(): boolean {
        const setting = this.directedSetting();
        if (typeof setting === "boolean") {
            if (!this.current.directedLocked) {
                this.unconfigured = { directed: this.current.directed, direction: this.direction };
            }

            this.direction = this.emptyDirection();
            return setting;
        }

        const before = this.unconfigured;
        this.unconfigured = null;
        this.direction = before?.direction ?? this.emptyDirection();
        return before?.directed ?? true;
    }

    /**
     * How an empty graph's direction is settled: by a consumer who named one, and no file can
     * overrule them, or not yet.
     * @returns The provenance.
     */
    private emptyDirection(): DirectionProvenance {
        return typeof this.directedSetting() === "boolean"
            ? { by: "configuration", statedBy: null }
            : { by: "unsettled", statedBy: null };
    }

    /**
     * A builder with the element's two columns declared.
     * @param directed - Its direction.
     * @param locked - Whether to lock it; by default when the configuration named one.
     * @returns the builder
     */
    private createBuilder(directed: boolean, locked = typeof this.directedSetting() === "boolean"): GraphBuilder {
        const builder = new GraphBuilder({ directed, addMissingNodes: true });
        if (locked) {
            // Free only while the builder is empty (graph-format/src/builder/graph-builder.ts);
            // once edges exist, directed -> undirected throws E_DIRECTED. "auto" deliberately does
            // NOT lock (PLAN DECISION 2): an importer that learns the direction from the file it is
            // parsing sets it later, which a lock here would turn into E_DIRECTED.
            builder.lockDirected();
        }

        this.seedHandle = builder.declareNodeColumn({
            name: SEED_COLUMN,
            dtype: "f32",
            components: POSITION_COMPONENTS,
            role: "position",
            mutable: false,
        });
        this.edgeIdHandle = builder.declareEdgeColumn({
            name: EDGE_ID_COLUMN,
            dtype: "u32",
            role: "id",
            unique: true,
        });
        this.capacityHandle = builder.declareEdgeColumn({
            name: CAPACITY_COLUMN,
            dtype: "f64",
            default: 1,
            nullable: false,
        });
        // The stable-identity columns (design/sets/sets-design.md 12.2, 12.3), beside the counter
        // they are derived from, filled by the completion pass at freeze. 8 bytes per node, 16 per
        // edge. Ordinal and among default to -1, the reading of a session edge and of a row the
        // pass has not reached yet.
        this.nodeHashColumn = builder.declareNodeColumn({
            name: IDENTITY_COLUMNS.nodeHash,
            dtype: "u32",
            components: 2,
        });
        this.edgeHashColumn = builder.declareEdgeColumn({
            name: IDENTITY_COLUMNS.edgeHash,
            dtype: "u32",
            components: 2,
        });
        this.edgeOrdinalColumn = builder.declareEdgeColumn({
            name: IDENTITY_COLUMNS.edgeOrdinal,
            dtype: "i32",
            default: -1,
        });
        this.edgeAmongColumn = builder.declareEdgeColumn({
            name: IDENTITY_COLUMNS.edgeAmong,
            dtype: "i32",
            default: -1,
        });
        return builder;
    }

    /**
     * Whether a reader would get anything other than a settled, fully published snapshot.
     *
     * True when the cache is out of date -- the next `getSnapshot()` will freeze -- and ALSO while
     * a committed freeze still owes position work or still has callbacks to deliver, which are the
     * two states a throw leaves behind. The cache and its key commit BEFORE either of
     * those runs (see `getSnapshot`), so without those terms a caller that gates work on
     * `stale === false` would conclude every consumer had switched over while `onNodeRemap` had not
     * been delivered and `Node.index` was still in the OLD index space, or while the cached
     * snapshot did not yet carry a role-position column at all.
     * @returns true when the store is not settled
     */
    get stale(): boolean {
        return this.structural.length > 0 || !this.fresh || this.pending !== null || this.pendingPositions !== null;
    }

    /**
     * Whether the cached snapshot was frozen from the builder as it is now.
     * @returns true when a freeze now would give the cached snapshot again
     */
    private get fresh(): boolean {
        const from = this.cachedFrom;
        if (this.held === null) {
            // A let-go builder has had no write: only a record write moves the key.
            return this.cache !== null && from?.records === this.records;
        }

        return (
            this.cache !== null &&
            from !== null &&
            from.builder === this.current &&
            from.count === this.current.mutationCount &&
            from.records === this.records
        );
    }

    /**
     * Whether dispose() has run. A disposed store is TERMINAL: `recordsChanged()`, `nextEdgeId()`,
     * `getSnapshot()` and `undirected()` throw afterwards, so a caller may guard with this and
     * trust the answer. `stale` and the readonly fields stay readable; see `dispose()`.
     * @returns true once dispose() ran
     */
    get isDisposed(): boolean {
        return this.disposed;
    }

    /**
     * How many times the builder was mutated with nobody accounting for it: a write that reached
     * `builder` directly, without the graph primitives. Every legitimate write ends in
     * {@link GraphStore.account}, which accounts for it, and begins with {@link GraphStore.audit},
     * which keeps what it finds. Strict state fails the next dispatch when this is not zero.
     * @returns The count.
     */
    get mutationDrift(): number {
        const { builder, count } = this.accounted;
        const { held } = this;
        return this.drift + (held !== null && builder === held ? held.mutationCount - count : 0);
    }

    /**
     * Keep the unaccounted mutations found now, before a write of the graph primitives or of the
     * store itself would account for them.
     */
    audit(): void {
        this.drift = this.mutationDrift;
        this.account();
    }

    /**
     * Say that node, edge or graph records changed. Records live in the session's graph slice, not
     * in the builder, so `mutationCount` cannot see a write that changes only a record (an
     * attribute edit, a merge of a known id, the undo of either); this makes the next read freeze
     * again, so every reader keyed on the snapshot, and every set watch, asks again. Builder
     * writes need no call: the cache follows `mutationCount` by itself. Accounts as
     * {@link GraphStore.account} does.
     * @throws Error when the store has been disposed
     */
    recordsChanged(): void {
        this.requireAlive("recordsChanged");
        this.records++;
        this.account();
    }

    /**
     * Account for every mutation of the builder so far: the graph primitives call this after each
     * write of their own. It has nothing to do with the snapshot cache, which follows the
     * builder's `mutationCount` by itself.
     */
    account(): void {
        const { held } = this;
        if (held === null) {
            // A let-go builder has had no write to account for.
            return;
        }

        this.accounted = { builder: held, count: held.mutationCount };
    }

    /**
     * Take the next element-assigned edge id, written into the graphty.edgeId column at addEdge time.
     * @returns the id, one higher than the last
     * @throws Error when the store has been disposed
     */
    nextEdgeId(): number {
        this.requireAlive("nextEdgeId");
        return this.counter.next++;
    }

    /**
     * The id for an edge being added: `wanted` when it is one no live edge holds -- an id given
     * back to an edge removed earlier, or one a save file recorded -- else the next one from the
     * counter. The counter continues past a wanted id it has not issued yet, so it never issues
     * that id again.
     * @param wanted - the counter asked for, if any
     * @returns the id to stamp
     * @throws Error when the store has been disposed
     */
    takeEdgeId(wanted?: number): number {
        if (
            wanted === undefined ||
            !Number.isSafeInteger(wanted) ||
            wanted < 0 ||
            wanted >= EDGE_ID_CEILING ||
            this.edgeIndexOf(wanted) !== INVALID_INDEX
        ) {
            return this.nextEdgeId();
        }

        this.requireAlive("takeEdgeId");
        resumeEdgeCounter(this.counter, wanted);
        return wanted;
    }

    /**
     * Continue the counter past every id named, so no edge added later is given one of them fresh:
     * ids a save file names for edges not added yet, or for a source that could not be fetched.
     * An id {@link takeEdgeId} would not take is skipped.
     * @param ids - The edge ids.
     * @throws Error when the store has been disposed
     */
    reserveEdgeIds(ids: readonly EdgeId[]): void {
        this.requireAlive("reserveEdgeIds");
        for (const id of ids) {
            const counter = edgeCounterOf(id);
            if (counter < EDGE_ID_CEILING) {
                resumeEdgeCounter(this.counter, counter);
            }
        }
    }

    /**
     * Record an ingested edge for the completion pass. `ingestEdge` calls this for every edge it
     * stamps; an edge added to the builder directly (a test fixture) gets no identity values.
     * @param row - the edge row
     * @param counter - the counter stamped into its `graphty.edgeId` cell
     * @param fileId - the file id read at the configured `edgeIdPath`, if any
     * @param deferMinted - true (renderPath "batched") to leave a session edge with no file id
     *   uncompleted: its ordinal and among already read -1, and it is marked in
     *   `DEFERRED_HASH_COLUMN` so `identityColumnsOf` computes its hash from the counter on first
     *   read, and a freeze hashes no minted id
     */
    recordIngestedEdge(row: number, counter: number, fileId?: string | number, deferMinted = false): void {
        if (this.loadDepth === 0) {
            if (deferMinted && fileId === undefined) {
                this.mintedDeferred = true;
                this.current.setEdgeValue(this.deferredHashHandle(), row, 1);
            } else {
                this.sessionEdges.push({ row, counter, fileId });
            }

            return;
        }

        if (this.loadLength === this.loadRows.length) {
            const grown = new Uint32Array(this.loadRows.length * 2);
            grown.set(this.loadRows);
            this.loadRows = grown;
        }

        if (fileId !== undefined) {
            this.loadFileIds[this.loadLength] = fileId;
        }

        this.loadRows[this.loadLength++] = row;
    }

    /**
     * Open a load: every edge ingested until the matching `closeLoad()` belongs to it, and its
     * ordinals are counted over it as a whole however many chunks and freezes it spans
     * (design 12.3: a load is one import). Edges ingested with no load open are session edges.
     */
    openLoad(): void {
        if (this.loadDepth === 0) {
            this.rowsAtOpen = this.rowCount();
        }

        this.loadDepth++;
    }

    /**
     * Close a load. When the last open load closes, it is completed there and then. A disposed
     * store ignores this, so a load's cleanup may run after a Clear replaced its store.
     */
    closeLoad(): void {
        if (this.disposed || this.loadDepth === 0) {
            return;
        }

        // Structural changes still waiting would renumber the load's rows under the pass.
        this.settle();
        this.loadDepth--;
        if (this.loadDepth === 0) {
            // Completed now rather than at the next freeze: the load is over, so an edit made
            // before that freeze (a removal, or a second load opened straight after) belongs to
            // no load and must not move this one's ordinals or merge into it.
            this.completeIdentity();
            // The pass's column writes are the store's own.
            this.account();
            // A load, merging or not, may let a rebuilt builder go again: a graph built from several
            // sources is one load after another, and keeping the builder after the second would
            // hold a second copy of the whole graph for the rest of the session. Only while the
            // loads have paid for the rebuilds, or paging would copy the graph once per page.
            this.rowsLoaded += Math.max(0, this.rowCount() - this.rowsAtOpen);
            if (this.rowsLoaded >= this.rowsCopied) {
                this.releasable = true;
            }
        }
    }

    /**
     * Stamp an element-assigned edge id into a builder row's `graphty.edgeId` column, and index it
     * both ways so the graph primitives can find a row by its id without freezing.
     *
     * The counter is never wound back: a redone edge gets the id it had, stamped here again.
     * @param edgeIndex - the builder row
     * @param edgeId - the counter
     */
    stampEdgeId(edgeIndex: number, edgeId: number): void {
        this.builder.setEdgeValue(this.edgeIdHandle, edgeIndex, edgeId);
        const unstamped = this.edgeIdByIndex.length === 0;
        if (unstamped && this.denseRows === 0 && this.options.denseEdgeIds?.() === true) {
            this.denseOffset = edgeId - edgeIndex;
        }

        // In row order, as a load stamps: the rows' ids need no array.
        if (unstamped && edgeId - edgeIndex === this.denseOffset && edgeIndex <= this.denseRows) {
            this.denseRows = Math.max(this.denseRows, edgeIndex + 1);
            return;
        }

        this.materializeEdgeIds();
        if (edgeIndex < this.risingRows) {
            // A row the binary search covers is written again: index every row by the map again.
            this.indexRisingRows();
        }

        this.edgeIdByIndex[edgeIndex] = edgeId;
        if (edgeId - edgeIndex !== this.denseOffset) {
            this.indexByEdgeId.set(edgeId, edgeIndex);
        }
    }

    /**
     * The stable-identity cells an edge was given, read from the last freeze without settling:
     * what an undone add keeps so its redo gives the edge back the identity it had.
     * @param edgeId - the element-assigned counter
     * @returns the hash, ordinal and among, or undefined when the last freeze holds no such edge
     */
    frozenEdgeIdentity(edgeId: number): EdgeIdentityCells | undefined {
        // An undo that runs several steps in one go never freezes between them, so the edge may
        // be in the graph only by a structural change still waiting -- a removal undone in the
        // same restore -- whose recorded row holds the cells the last freeze does not. The newest
        // waiting change that names the edge decides.
        for (let at = this.structural.length - 1; at >= 0; at--) {
            const change = this.structural[at];
            if (change.kind === "replace") {
                return change.restore ? identityIn(change.kept.snapshot, edgeId) : undefined;
            }

            const edge = change.rows.edges.find((each) => each.edgeId === edgeId);
            if (edge !== undefined) {
                return change.kind === "insert" ? identityOf(edge.values) : undefined;
            }
        }

        return this.cache === null ? undefined : identityIn(this.cache, edgeId);
    }

    /**
     * Give a re-added edge the identity cells it had, instead of completing it as a new edge.
     * @param row - the builder row
     * @param cells - what {@link GraphStore.frozenEdgeIdentity} returned for it
     */
    restoreEdgeIdentity(row: number, cells: EdgeIdentityCells): void {
        // The hashes were made under the latch; a graph emptied and refilled by a redo takes it
        // again, from the direction the redo has already put back.
        this.latchPairsOrdered();
        const builder = this.current;
        builder.setEdgeValue(this.edgeHashColumn, row, [...cells.hash]);
        builder.setEdgeValue(this.edgeOrdinalColumn, row, cells.ordinal);
        builder.setEdgeValue(this.edgeAmongColumn, row, cells.among);
    }

    /**
     * Give a held edge the stable identity its file id names, or with none the one it had without
     * one: what a held edge takes when `data.knownFields.edgeIdPath` changes (#11997).
     * ponytail: an edge still uncompleted (an open load, or a deferred session hash) is skipped.
     * @param edgeId - the element-assigned counter
     * @param fileId - its file id at the configured path, or undefined
     * @returns its cells before and after, or undefined when they did not change
     */
    rekeyEdge(
        edgeId: number,
        fileId?: string | number,
    ): { prior: EdgeIdentityCells; next: EdgeIdentityCells } | undefined {
        const prior = this.frozenEdgeIdentity(edgeId);
        const row = this.edgeIndexOf(edgeId);
        if (prior === undefined || row === INVALID_INDEX) {
            return undefined;
        }

        const builder = this.current;
        const [u, v] = builder.edgeEndpoints(row);
        // A load edge without a file id is told apart by its ordinal; a session edge by its minted id.
        const id = fileId ?? (prior.ordinal >= 0 ? undefined : mintedEdgeId(edgeId));
        const { a, b } = hashEdgeEnds(
            hashNodeId(builder.idOf(u)),
            hashNodeId(builder.idOf(v)),
            this.latchPairsOrdered(),
            id,
            prior.ordinal,
            prior.among,
        );
        if (a === prior.hash[0] && b === prior.hash[1]) {
            return undefined;
        }

        const next: EdgeIdentityCells = { ...prior, hash: [a, b] };
        this.restoreEdgeIdentity(row, next);
        return { prior, next };
    }

    /**
     * The builder row a live edge occupies.
     * @param edgeId - the element-assigned counter
     * @returns the row, or INVALID_INDEX when no live edge has that id
     */
    edgeIndexOf(edgeId: number): number {
        // First, so the index below is not read from before a structural change still waiting.
        this.settle();
        const index = this.indexByEdgeId.get(edgeId);
        if (index !== undefined && this.liveEdgeAt(index, edgeId)) {
            return index;
        }

        const rising = risingRowOf(this.edgeIdByIndex, this.risingRows, edgeId);
        if (rising !== INVALID_INDEX && this.liveEdgeAt(rising, edgeId)) {
            return rising;
        }

        // An edge stamped in row order has no map entry; a stale entry falls through to it too.
        const dense = this.denseOffset === null ? -1 : edgeId - this.denseOffset;
        return dense >= 0 && this.liveEdgeAt(dense, edgeId) ? dense : INVALID_INDEX;
    }

    /** Put the rows the binary search covered into {@link GraphStore.indexByEdgeId}, and stop searching. */
    private indexRisingRows(): void {
        for (let row = 0; row < this.risingRows; row++) {
            this.indexByEdgeId.set(this.edgeIdByIndex[row], row);
        }

        this.risingRows = 0;
    }

    /**
     * Whether a builder row holds the live edge with this id.
     * @param index - the row
     * @param edgeId - the id
     * @returns true when it does
     */
    private liveEdgeAt(index: number, edgeId: number): boolean {
        return this.stampedIdAt(index) === edgeId && this.reads.hasEdge(index);
    }

    /**
     * The id stamped into a builder row, live or not.
     * @param index - the row
     * @returns the id, or undefined when none was stamped there
     */
    private stampedIdAt(index: number): number | undefined {
        if (this.denseRows === 0) {
            return this.edgeIdByIndex[index];
        }

        return index >= 0 && index < this.denseRows ? index + (this.denseOffset ?? 0) : undefined;
    }

    /** Write the rows {@link GraphStore.denseRows} stands in for into {@link GraphStore.edgeIdByIndex}. */
    private materializeEdgeIds(): void {
        if (this.denseRows > 0) {
            const offset = this.denseOffset ?? 0;
            this.edgeIdByIndex = Array.from({ length: this.denseRows }, (_, row) => row + offset);
            this.denseRows = 0;
        }
    }

    /**
     * The element-assigned id of the edge in one builder row.
     * @param edgeIndex - the row
     * @returns the counter, or INVALID_INDEX when the row is not a live edge
     */
    edgeIdAt(edgeIndex: number): number {
        this.settle();
        const edgeId = this.stampedIdAt(edgeIndex);
        return edgeId !== undefined && this.reads.hasEdge(edgeIndex) ? edgeId : INVALID_INDEX;
    }

    /**
     * Put back how the direction was settled, when the write that settled it is undone.
     * @param provenance - what it was before
     */
    restoreDirection(provenance: DirectionProvenance): void {
        this.direction = provenance;
    }

    /**
     * The current snapshot, freezing first when the graph has changed since the last one.
     *
     * A FREEZE IS PUBLISHED EXACTLY ONCE, and the store's own state commits before ANY other step
     * can throw. `freezeWithReport` reports relative to the PREVIOUS freeze, so a report that is
     * dropped is gone: the next freeze would report `nodeRemap: null` while `positions` is already
     * remapped, leaving a half-walked `Node.index` with nothing left to reconcile it. So the cache,
     * its key and the two resumable work items are assigned IMMEDIATELY after the freeze, with
     * nothing between them that can fail, and everything that can fail is a resumable stage
     * afterwards: `applyPositions()` remaps, seeds and attaches the position column, and `publish()`
     * delivers the three callbacks. Each of those resumes at the stage that threw on the next call
     * instead of letting the caller's retry re-freeze past the report.
     *
     * RE-ENTRANT CALLS are answered from that committed freeze. A consumer callback asking the
     * store for the current snapshot is the obvious thing to write, and `publish()` advances a
     * stage only AFTER its callback returns, so a re-entrant call that went through `publish()`
     * again would deliver the same un-advanced stage forever: a stack overflow, with `onReplaced`
     * run thousands of times for the one freeze the class promises to publish exactly once. A
     * write of the builder from inside a callback is NOT served by this freeze; it moves the
     * builder's `mutationCount`, and the next top-level call freezes it.
     * @returns the snapshot; the same object until the builder is next mutated
     * @throws Error when the store has been disposed
     */
    getSnapshot(): GraphSnapshot {
        this.requireAlive("getSnapshot");
        const inFlight = this.pending;
        if (inFlight !== null && this.publishing) {
            return inFlight.replacement.next;
        }

        // A let-go builder has had no write, so with nothing waiting the snapshot is still current.
        if (this.held === null && this.structural.length === 0 && this.fresh && !this.directionOutOfStep()) {
            return this.cache as GraphSnapshot;
        }

        // A step threw on an earlier call: finish THAT freeze before anything else. The position
        // work comes first, because its remap has to land before the next freeze grows the array,
        // and because a listener must never be handed a snapshot whose position column is missing.
        this.applyPositions();
        this.publish();
        this.audit();
        const carried = this.followDirectionAndLatch(this.materialize());
        this.account();
        if (carried === null && this.fresh) {
            return this.cache as GraphSnapshot;
        }

        const previous = this.cache;
        // Before the freeze, so the columns ride in the snapshot. Idempotent: a throw here leaves
        // the marks unmoved and the next call writes the same values again.
        if (carried !== null) {
            this.followRebuild(carried.edge, carried.hashed ?? 0);
        }

        this.completeIdentity();
        // The pass's column writes are the store's own.
        this.account();
        // The edge list prepared from the builder's own rows: every consumer reads it, and computing it from
        // the new core walks every arc, a tenth of a second of each edit at a million edges (issue #9164).
        const frozen = this.current.freezeWithReport({ label: "graphty-element", prepare: ["edgeList"] });
        const { snapshot } = frozen;
        if (this.restoring !== null) {
            this.restoredFrom = {
                kept: new WeakRef(this.restoring),
                builder: this.current,
                count: this.current.mutationCount,
            };
            this.restoring = null;
        }

        this.remapEdgeIds(frozen.report.edgeRemap);
        // A rebuild renumbered from the old builder's index space into the new one's before this
        // freeze; consumers are handed the whole walk, old index to snapshot index.
        const report: FreezeReport =
            carried === null
                ? frozen.report
                : {
                      ...frozen.report,
                      nodeRemap: compose(carried.node, frozen.report.nodeRemap),
                      edgeRemap: compose(carried.edge, frozen.report.edgeRemap),
                  };
        if (report.nodeRemap !== null || report.edgeRemap !== null) {
            this.renumbers++;
            this.renumbering = { count: this.renumbers, node: report.nodeRemap, edge: report.edgeRemap };
        }

        // Before the attach below deletes the seed column from this snapshot's table: a removal
        // reads every column of the rows it takes out from here.
        this.frozenColumns = { node: [...snapshot.nodes], edge: [...snapshot.edges] };

        // COMMIT FIRST, with nothing between the freeze and these four assignments that can throw.
        // freezeWithReport reports against the PREVIOUS freeze, so any step that both follows the
        // freeze and precedes this commit can lose the report for good: the caller's retry
        // re-freezes, reports `nodeRemap: null`, and every surviving node is served at its
        // predecessor's coordinates with no remap left to reconcile Node.index. The remap itself is
        // the worst offender, not the safest -- `remapArray` allocates, and allocation on a large
        // graph is exactly where a failure comes from -- which is why it is a resumable stage below
        // rather than a step up here.
        this.cache = snapshot;
        // Read after the freeze, which does not count, so the identity pass's writes are in it.
        this.cachedFrom = { builder: this.current, count: this.current.mutationCount, records: this.records };
        this.pending = { replacement: { previous, next: snapshot, report }, stage: "node-remap" };
        this.pendingPositions = { snapshot, nodeRemap: report.nodeRemap, stage: "remap" };
        // Allocation-free, so it cannot throw between the commit and the resumable stages.
        this.inputs.tick.advance();
        // Allocation-free, so it cannot throw between the commit and the resumable stages.
        this.followIdentityRemap(frozen.report.edgeRemap);

        this.applyPositions();
        this.publish();
        return snapshot;
    }

    /**
     * The rebuild {@link GraphStore.getSnapshot} owes before a freeze when the direction setting
     * moved or the last edge went (so the latch comes off), or the latch an undo's edges owe.
     * @param carried - The renumbering {@link GraphStore.materialize} carried, or null
     * @returns The renumbering to carry into the freeze, composed with any rebuild's
     */
    private followDirectionAndLatch(carried: Carried): Carried {
        const unlatch = this.pairsOrdered !== null && this.current.edgeCount === 0;
        // The direction setting changed since the builder was made (`config.set`, or its undo). A
        // locked builder takes a new direction only by a rebuild, which keeps every row, every
        // edge in its declared orientation and every parallel edge, so going back is lossless.
        const following = this.directionOutOfStep() ? this.followSetting() : null;
        if (unlatch || following !== null) {
            // A graph holding no edges has not latched: the latch describes how its edges were
            // hashed. So removing the last edge, forward or by undo, takes it off again, and the
            // next edge completed latches afresh. graph-format has no removal of a graph value,
            // so the builder is rebuilt without it. A graph that keeps its edges keeps its latch,
            // whatever its direction becomes, so their hashes still say how they were made.
            if (unlatch) {
                this.pairsOrdered = null;
            }

            // A builder rebuilt to another direction or latch is no longer the kept graph as kept.
            this.restoring = null;
            const again = this.rebuild(null, [], following ?? undefined);
            return carried === null
                ? again
                : { node: compose(carried.node, again.node), edge: compose(carried.edge, again.edge) };
        }

        if (this.pairsOrdered === null && this.current.edgeCount > 0 && this.loadDepth === 0) {
            // Edges put back by an undo carry the hashes they were made with, and no pass latches
            // for them: latch now, from the direction the undo put back with them.
            this.latchPairsOrdered();
        }

        return carried;
    }

    /**
     * The run of removals {@link GraphStore.removeRows} can carry on from, or null after freezing
     * the graph when anything other than those removals has written it or frozen it since.
     * @returns The run so far, or null when a new one starts from a fresh snapshot.
     */
    private continuedRemovalRun(): RemovalRun | null {
        const chain = this.removedSinceFreeze;
        if (
            chain?.builder !== this.current ||
            chain.count !== this.current.mutationCount ||
            chain.snapshot !== this.cache ||
            this.fresh ||
            this.structural.length > 0 ||
            this.pending !== null ||
            this.pendingPositions !== null
        ) {
            this.getSnapshot();
            return null;
        }

        return chain;
    }

    /**
     * The builder rows of the nodes the graph holds, of those asked for.
     * @param nodeIds - The node ids; one the graph does not hold is skipped.
     * @returns Their rows.
     */
    private nodeRowsOf(nodeIds: readonly NodeId[]): Set<number> {
        // `reads`, not `current`: a hover's incident-edge lookup must not rebuild a let-go builder (#9834).
        const { reads } = this;
        const nodeRows = new Set<number>();
        for (const id of nodeIds) {
            const row = reads.indexOf(id);
            if (row !== INVALID_INDEX) {
                nodeRows.add(row);
            }
        }

        return nodeRows;
    }

    /**
     * The element-assigned ids of every live edge attached to the given nodes, read from the
     * builder's incidence lists: O(degree), never a walk of every edge.
     * @param nodeIds - The node ids; one the graph does not hold is skipped.
     * @returns The edge ids.
     */
    incidentEdgeIds(nodeIds: readonly NodeId[]): number[] {
        this.settle();
        const rows = this.held === null && this.cache !== null ? snapshotEdgeRowsAt(this.cache, nodeIds) : null;
        // A let-go builder is answered from the snapshot it was frozen to, as `reads` is: a style pass checking the
        // edges at the rows it repainted brought the builder back after every load.
        return Array.from(rows ?? this.edgeRowsOf([], this.nodeRowsOf(nodeIds)), (row) => this.edgeIdAt(row));
    }

    /**
     * The builder rows of the edges asked for, and of every edge attached to the given nodes.
     * @param edgeIds - The element-assigned edge ids; one the graph does not hold is skipped.
     * @param nodeRows - The rows of nodes being removed.
     * @returns The edge rows.
     */
    private edgeRowsOf(edgeIds: readonly number[], nodeRows: ReadonlySet<number>): Set<number> {
        const edgeRows = new Set<number>();
        for (const edgeId of edgeIds) {
            const row = this.edgeIndexOf(edgeId);
            if (row !== INVALID_INDEX) {
                edgeRows.add(row);
            }
        }

        const builder = this.held;
        if (builder === null) {
            this.snapshotIncidentRows(nodeRows, edgeRows);
            return edgeRows;
        }

        for (const row of nodeRows) {
            for (const edge of builder.outEdgesOf(row)) {
                edgeRows.add(edge);
            }

            if (builder.directed) {
                for (const edge of builder.inEdgesOf(row)) {
                    edgeRows.add(edge);
                }
            }
        }

        return edgeRows;
    }

    /**
     * The edge rows attached to the given node rows, read from the snapshot while the builder is let
     * go: the snapshot holds the same rows, so its adjacency answers without a rebuild (#9834).
     * @param nodeRows - The node rows.
     * @param into - Where the edge rows go.
     */
    private snapshotIncidentRows(nodeRows: ReadonlySet<number>, into: Set<number>): void {
        const snapshot = this.cache as GraphSnapshot;
        for (const view of snapshot.directed ? [snapshot, snapshot.reverse()] : [snapshot]) {
            const { rowPtr, arcToEdge } = view;
            for (const row of nodeRows) {
                for (let arc = rowPtr[row]; arc < rowPtr[row + 1]; arc++) {
                    into.add(arcToEdge[arc]);
                }
            }
        }
    }

    /**
     * Take rows out of the graph, recording everything that putting them back needs: their rows,
     * every registered column's value, and an edge's resolved endpoints and weight. Pins are the
     * session's `pins` slice, which the removal's own draft records.
     * Removing a node removes every edge attached to it.
     * @param nodeIds - The nodes to remove; one the graph does not hold is skipped.
     * @param edgeIds - The element-assigned ids of edges to remove; likewise.
     * @returns What was removed.
     */
    removeRows(nodeIds: readonly NodeId[], edgeIds: readonly number[]): RemovedRows {
        // Settled and compacted, so a builder row is a snapshot row and every column is readable --
        // UNLESS the only writes since the last freeze were earlier removals. Those leave every
        // other builder row, every column value and the lane where the freeze put them, so this
        // reads them unfrozen and only renumbers what it records (`compacted` below). A run of
        // removals then costs one freeze at the next read rather than one each: a freeze compacts
        // every row of the graph, which at the render ceiling is most of what a one-node removal
        // costs. Anything else written, or any freeze, ends the run.
        const chain = this.continuedRemovalRun();
        const builder = this.current;
        const earlierNodes = chain?.nodes ?? new RowsTaken(builder.nodeBound);
        const earlierEdges = chain?.edges ?? new RowsTaken(builder.edgeBound);
        const nodeRows = this.nodeRowsOf(nodeIds);
        const edgeRows = this.edgeRowsOf(edgeIds, nodeRows);

        const edges = [...edgeRows]
            .sort((a, b) => a - b)
            .map((row): RemovedEdge => {
                const [source, target] = builder.edgeEndpoints(row);
                return {
                    edgeId: this.edgeIdAt(row),
                    index: earlierEdges.compacted(row),
                    source: builder.idOf(source),
                    target: builder.idOf(target),
                    weight: builder.edgeWeight(row),
                    values: this.rowValues(this.frozenColumns.edge, row),
                };
            });
        const nodes = [...nodeRows]
            .sort((a, b) => a - b)
            .map((row): RemovedNode => ({
                id: builder.idOf(row),
                index: earlierNodes.compacted(row),
                values: this.rowValues(this.frozenColumns.node, row),
            }));
        const nodeRowList = [...nodeRows].sort((a, b) => a - b);
        const edgeRowList = [...edgeRows].sort((a, b) => a - b);
        const lane = this.positions.view(this.positions.count);
        const coords = new Float32Array(3 * nodes.length);
        nodeRowList.forEach((row, at) => {
            coords.set(lane.subarray(POSITION_COMPONENTS * row, POSITION_COMPONENTS * row + 3), 3 * at);
        });
        for (const row of edgeRowList) {
            builder.removeEdge(row);
        }

        if (nodeRowList.length > 0) {
            // Rows added row-numbered (no id map) keep their ids through the freeze that compacts them.
            builder.keepIds();
        }
        for (const row of nodeRowList) {
            builder.removeNodeByIndex(row);
        }

        this.account();

        earlierNodes.add(nodeRowList);
        earlierEdges.add(edgeRowList);
        this.removedSinceFreeze = {
            builder,
            count: builder.mutationCount,
            snapshot: this.cache as GraphSnapshot,
            nodes: earlierNodes,
            edges: earlierEdges,
        };

        const removed = { nodes, edges };
        this.heldLane.set(removed, { ids: nodes.map((node) => node.id), coords });
        return removed;
    }

    /**
     * Whether the graph holds no node rows, answered without freezing: a clear still waiting to be
     * applied empties it, and any other structural change still waiting is taken to leave rows.
     * @returns True when it holds none.
     */
    get holdsNoRows(): boolean {
        const last = this.structural.at(-1);
        if (last !== undefined) {
            return last.kind === "replace" && !last.restore;
        }

        return (this.held ?? (this.cache as GraphSnapshot)).nodeCount === 0;
    }

    /**
     * Whether structural changes are waiting for the next read. While they are, a write that
     * would read the builder rebuilds it first; {@link GraphStore.dropAdded} waits with them.
     * @returns True when some are.
     */
    get deferring(): boolean {
        return this.structural.length > 0;
    }

    /**
     * Take rows an add appended out again -- the undo of an add -- at the next read, with the
     * structural changes waiting before it, so that undoing adds and removals in one run rebuilds
     * the graph once rather than once per add.
     * @param nodes - The nodes the add created.
     * @param edges - The element-assigned ids of the edges it added.
     */
    dropAdded(nodes: readonly NodeId[], edges: readonly number[]): void {
        const none: RowValues = new Map();
        this.defer({
            kind: "drop",
            rows: {
                nodes: nodes.map((id) => ({ id, index: INVALID_INDEX, values: none })),
                edges: edges.map((edgeId) => ({
                    edgeId,
                    index: INVALID_INDEX,
                    source: "",
                    target: "",
                    weight: 1,
                    values: none,
                })),
            },
        });
    }

    /**
     * Put removed rows back where they were: the undo of {@link GraphStore.removeRows}. Applied at
     * the next read, folded with whatever else is waiting.
     * @param rows - What the removal recorded.
     */
    insertRows(rows: RemovedRows): void {
        this.putBack(rows);
        this.defer({ kind: "insert", rows });
    }

    /**
     * Take recorded rows out again: the redo of {@link GraphStore.removeRows}. Applied at the next read.
     * @param rows - What the removal recorded.
     */
    dropRows(rows: RemovedRows): void {
        this.laneToRestore.delete(rows);
        this.holdLane(
            rows,
            rows.nodes.map((node) => node.id),
        );
        this.defer({ kind: "drop", rows });
    }

    /**
     * Forget the cached snapshot without freezing a replacement, once its holders have been told
     * the dataset is gone: the next freeze then reports no previous snapshot, so nothing releases
     * the forgotten one a second time.
     */
    forgetSnapshot(): void {
        this.cache?.dropCaches();
        this.cache = null;
        this.cachedFrom = null;
    }

    /**
     * Set the whole graph aside for a replace: every row, every column and the direction.
     * @returns What was set aside.
     */
    keep(): KeptGraph {
        const current = this.getSnapshot();
        // A second freeze of a builder about to be replaced: its report chain no longer matters,
        // and unlike the cached snapshot this one still carries the seed column. A let-go builder
        // is not rebuilt for it: the cached snapshot holds the same rows.
        const kept = {
            snapshot:
                this.held === null && this.cache !== null
                    ? this.keptFromCache(this.cache)
                    : this.current.freeze({ label: "graphty-element kept" }),
            direction: this.direction,
            unconfigured: this.unconfigured,
        };
        // History holds it until the step is evicted: nothing may write it meanwhile.
        seal(kept.snapshot, "a kept graph's snapshot");
        this.heldLane.set(kept, { ids: current.ids.toArray(), coords: this.positions.view(current.nodeCount).slice() });
        return kept;
    }

    /**
     * What a fresh freeze of the let-go builder would hold: the cached snapshot's core and columns,
     * with the seed column as frozen in place of the positions lane and the pins.
     * @param cache - The cached snapshot.
     * @returns A new snapshot sharing the cache's core.
     */
    private keptFromCache(cache: GraphSnapshot): GraphSnapshot {
        const kept = cache.withColumns();
        kept.nodes.remove(PINNED_COLUMN);
        const seed = this.frozenColumns.node.find((column) => column.meta.name === SEED_COLUMN);
        if (seed === undefined) {
            kept.nodes.remove("position");
        } else {
            // The seed holds the position role, so it evicts the lane.
            kept.nodes.set(SEED_COLUMN, seed, undefined, { replaceRole: true });
        }

        return kept;
    }

    /**
     * Swap the whole graph for an empty one (`restore` false), or back to a kept one (`restore`
     * true). Applied at the next read; the last replace waiting wins over everything before it.
     * @param kept - The graph {@link GraphStore.keep} set aside.
     * @param restore - Whether to go back to it.
     */
    replace(kept: KeptGraph, restore: boolean): void {
        this.direction = restore ? kept.direction : this.emptyDirection();
        this.unconfigured = restore ? kept.unconfigured : null;
        // Whatever was put back before the replace is gone with the graph it was put back into.
        this.laneToRestore.clear();
        if (restore) {
            this.putBack(kept);
        } else if (this.cache !== null) {
            this.holdLane(kept, this.cache.ids.toArray());
        }

        this.defer({ kind: "replace", kept, restore });
    }

    /**
     * Read again where rows about to be taken out are in the lane, for those it holds now.
     * @param taken - The removal or the kept graph.
     * @param ids - Its node ids.
     */
    private holdLane(taken: RemovedRows | KeptGraph, ids: readonly NodeId[]): void {
        const snapshot = this.cache;
        const held = this.heldLane.get(taken);
        // With structural changes still waiting, the rows were never put back into the lane, so
        // nothing has moved them since they were read.
        if (
            snapshot === null ||
            held === undefined ||
            this.structural.length > 0 ||
            snapshot.nodeCount > this.positions.count
        ) {
            return;
        }

        const lane = this.positions.view(snapshot.nodeCount);
        const coords = new Float32Array(3 * ids.length).fill(Number.NaN);
        ids.forEach((id, at) => {
            const row = snapshot.ids.indexOf(id);
            if (row !== INVALID_INDEX) {
                coords.set(lane.subarray(POSITION_COMPONENTS * row, POSITION_COMPONENTS * row + 3), 3 * at);
            }
        });
        this.heldLane.set(taken, { ids, coords });
    }

    /**
     * Queue the coordinates rows being put back had in the lane, for the next freeze.
     * @param taken - The removal or the kept graph.
     */
    private putBack(taken: RemovedRows | KeptGraph): void {
        const held = this.heldLane.get(taken);
        if (held !== undefined) {
            this.laneToRestore.set(taken, held);
        }
    }

    /**
     * Give rows put back the coordinates they had when they were taken out, before anything seeds
     * them. Not a move of the arrangement, so it writes the array directly.
     * @param snapshot - The snapshot just frozen, its lane already remapped.
     */
    private restoreLane(snapshot: GraphSnapshot): void {
        if (this.laneToRestore.size === 0) {
            return;
        }

        const lane = this.positions.view(snapshot.nodeCount);
        for (const { ids, coords } of this.laneToRestore.values()) {
            ids.forEach((id, at) => {
                const row = snapshot.ids.indexOf(id);
                if (row !== INVALID_INDEX && !this.positions.isPlaced(row) && isStorableCoordinate(coords[3 * at])) {
                    lane.set(coords.subarray(3 * at, 3 * at + 3), POSITION_COMPONENTS * row);
                }
            });
        }

        this.laneToRestore.clear();
    }

    /**
     * Queue a structural change, canceling it against the one before when they undo each other.
     * @param change - The change.
     */
    private defer(change: Structural): void {
        this.requireAlive("defer");
        const last = this.structural.at(-1);
        const cancels =
            last !== undefined &&
            (last.kind === "replace"
                ? change.kind === "replace" && last.kept === change.kept && last.restore !== change.restore
                : change.kind !== "replace" && last.kind !== change.kind && last.rows === change.rows);
        if (cancels) {
            this.structural.pop();
        } else {
            this.structural.push(change);
        }
    }

    /** Apply the structural changes waiting, if any, by freezing. */
    private settle(): void {
        if (!this.disposed && (this.structural.length > 0 || this.directionOutOfStep())) {
            this.getSnapshot();
        }
    }

    /**
     * Apply the waiting structural changes to the builder. Appends and removals go straight into
     * it; anything that must land mid-row rebuilds it once, however many changes are waiting.
     * @returns The walk from the old builder's rows to the new one's when it rebuilt, else null.
     */
    private materialize(): { readonly node: U32; readonly edge: U32; readonly hashed?: number } | null {
        const changes = this.structural;
        if (changes.length === 0) {
            return null;
        }

        this.structural = [];
        let from = changes.length - 1;
        while (from >= 0 && changes[from].kind !== "replace") {
            from--;
        }

        if (from >= 0) {
            const replace = changes[from] as Extract<Structural, { kind: "replace" }>;
            const last = from === changes.length - 1;
            const back = last && replace.restore ? this.takeBack(replace.kept) : null;
            if (back !== null) {
                return back;
            }

            const walk = this.rebuild(replace, changes.slice(from + 1));
            // Only a restore with nothing after it leaves the builder holding exactly the kept graph.
            this.restoring = last && replace.restore ? replace.kept : null;
            return walk;
        }

        let at = 0;
        while (at < changes.length && this.applyDirect(changes[at])) {
            at++;
        }

        return at === changes.length ? null : this.rebuild(null, changes.slice(at));
    }

    /**
     * Apply one change straight to the builder when that keeps row order: a removal always, an
     * insert only when every row it puts back belongs at the end.
     * @param change - The change.
     * @returns False when it needs a rebuild.
     */
    private applyDirect(change: Structural): boolean {
        const builder = this.current;
        if (change.kind === "replace") {
            return false;
        }

        const { nodes, edges } = change.rows;
        if (change.kind === "drop") {
            this.dropDirect(builder, nodes, edges);
            return true;
        }

        const atEnd =
            builder.nodeBound === builder.nodeCount &&
            builder.edgeBound === builder.edgeCount &&
            nodes.every((node, at) => node.index === builder.nodeCount + at) &&
            edges.every((edge, at) => edge.index === builder.edgeCount + at);
        if (!atEnd) {
            return false;
        }

        for (const node of nodes) {
            this.writeNode(builder.addNode(node.id), node.values);
        }

        for (const edge of edges) {
            this.writeEdge(builder.addEdge(edge.source, edge.target, edge.weight), edge.edgeId, edge.values);
        }

        return true;
    }

    /**
     * Remove a drop's rows straight from the builder: its edges first, then its nodes, each only
     * while it is still there.
     * @param builder - The current builder.
     * @param nodes - The node rows the drop takes out.
     * @param edges - The edge rows the drop takes out.
     */
    private dropDirect(builder: GraphBuilder, nodes: readonly RemovedNode[], edges: readonly RemovedEdge[]): void {
        for (const edge of edges) {
            const row = this.edgeIndexOf(edge.edgeId);
            if (row !== INVALID_INDEX) {
                builder.removeEdge(row);
            }
        }

        for (const node of nodes) {
            if (builder.hasNode(node.id)) {
                builder.keepIds();
                builder.removeNode(node.id);
            }
        }
    }

    /**
     * Keep the builder a replace is about to swap out when it holds exactly the graph that replace
     * sets aside -- it was restored from it and nothing has written it since -- so the replace's
     * undo can take it back. Any other replace drops what was kept for an earlier one.
     * @param kept - The graph the replace sets aside.
     * @param old - The builder it swaps out.
     */
    private setAsideIfRestored(kept: KeptGraph, old: GraphBuilder | null): void {
        const earlier = this.setAsideKey?.deref();
        if (earlier !== undefined) {
            this.setAside.delete(earlier);
        }

        this.setAsideKey = null;
        const restored = this.restoredFrom;
        if (
            old === null ||
            restored?.kept.deref() !== kept ||
            restored.builder !== old ||
            old.mutationCount !== restored.count
        ) {
            return;
        }

        this.setAside.set(kept, {
            state: {
                builder: old,
                handles: [
                    this.seedHandle,
                    this.edgeIdHandle,
                    this.capacityHandle,
                    this.nodeHashColumn,
                    this.edgeHashColumn,
                    this.edgeOrdinalColumn,
                    this.edgeAmongColumn,
                ],
                edgeIdByIndex: this.edgeIdByIndex,
                denseRows: this.denseRows,
                indexByEdgeId: this.indexByEdgeId,
                denseOffset: this.denseOffset,
                risingRows: this.risingRows,
                pairsOrdered: this.pairsOrdered,
            },
            count: old.mutationCount,
        });
        this.setAsideKey = new WeakRef(kept);
    }

    /**
     * Restore a kept graph by taking back the builder its replace set aside, when one was and
     * nothing has written it since: the same rows, columns and edge ids a rebuild from the kept
     * snapshot would produce, without the rebuild.
     * @param kept - The graph to restore.
     * @returns The walk from the builder swapped out, none of whose rows survive, or null when
     *   nothing was set aside for it.
     */
    private takeBack(kept: KeptGraph): { node: U32; edge: U32; hashed: number } | null {
        const aside = this.setAside.get(kept);
        if (aside === undefined || aside.state.builder.mutationCount !== aside.count) {
            return null;
        }

        this.setAside.delete(kept);
        this.setAsideKey = null;
        const old = this.bounds();
        const { builder, handles, edgeIdByIndex, denseRows, indexByEdgeId, denseOffset, risingRows, pairsOrdered } =
            aside.state;
        this.current = builder;
        [
            this.seedHandle,
            this.edgeIdHandle,
            this.capacityHandle,
            this.nodeHashColumn,
            this.edgeHashColumn,
            this.edgeOrdinalColumn,
            this.edgeAmongColumn,
        ] = handles;
        this.edgeIdByIndex = edgeIdByIndex;
        this.denseRows = denseRows;
        this.indexByEdgeId = indexByEdgeId;
        this.denseOffset = denseOffset;
        this.risingRows = risingRows;
        this.pairsOrdered = pairsOrdered;
        // Recorded again once it has frozen, so a further redo can set it aside once more.
        this.restoring = kept;
        return {
            node: new Uint32Array(old.nodeBound).fill(INVALID_INDEX),
            edge: new Uint32Array(old.edgeBound).fill(INVALID_INDEX),
            hashed: builder.nodeBound,
        };
    }

    /**
     * Build a new builder in one pass, in the style of `GraphBuilder.from`: the rows of the graph
     * it starts from, with the waiting changes merged in at their recorded rows.
     * @param replace - The replace it starts from, or null to start from the builder now.
     * @param changes - The inserts and removals after it, in order.
     * @param directed - The direction to build it with; the graph's own when absent.
     * @returns The walk from the old builder's rows to the new one's.
     */
    private rebuild(
        replace: Extract<Structural, { kind: "replace" }> | null,
        changes: readonly Structural[],
        directed?: boolean,
    ): { node: U32; edge: U32 } {
        // A replace reads the old builder only for its bounds: a let-go one is not rebuilt for that.
        const old = replace === null ? this.current : this.held;
        const { nodeBound, edgeBound } = old ?? this.bounds();
        const node = new Uint32Array(nodeBound).fill(INVALID_INDEX);
        const edge = new Uint32Array(edgeBound).fill(INVALID_INDEX);
        const { base, oldNodes, oldEdges } = rebuildBase(old, replace, node.length, edge.length);
        const { nodeRows, edgeRows } = pendingRows(base, changes);
        if (replace !== null && !replace.restore) {
            this.setAsideIfRestored(replace.kept, old);
        }

        const builder = this.startRebuild(replace, base, directed);
        const baseNode = this.copyNodeRows(builder, base, nodeRows);
        const baseEdge = this.copyEdgeRows(builder, base, edgeRows, baseNode);
        if (oldNodes !== null && oldEdges !== null) {
            chainWalk(node, oldNodes, baseNode);
            chainWalk(edge, oldEdges, baseEdge);
        }

        this.rebuilds++;
        return { node, edge };
    }

    /**
     * Make the rebuild's new builder current, with the pairs-ordered latch and fresh edge-id maps.
     * @param replace - The replace it starts from, or null.
     * @param base - The graph it starts from, or null for none.
     * @param directed - The direction to build it with; the graph's own when absent.
     * @returns The new builder.
     */
    private startRebuild(
        replace: Extract<Structural, { kind: "replace" }> | null,
        base: GraphSnapshot | null,
        directed: boolean | undefined,
    ): GraphBuilder {
        const builder = this.createBuilder(directed ?? base?.directed ?? this.emptyDirected());
        this.current = builder;
        if (base?.edges.has(EDGE_DIRECTED_COLUMN) === true) {
            // Declared before the base's cells are copied by name, so the column keeps its role.
            this.edgeDirectedHandle();
        }
        if (replace !== null && !replace.restore) {
            this.releasable = true;
            this.rowsLoaded = 0;
            this.rowsCopied = 0;
            this.rowsAtOpen = 0;
        }

        if (replace !== null) {
            // A graph put back keeps the latch its edge hashes were made under; an emptied one
            // latches afresh, as a new dataset does.
            const latch = base?.graph.typed(PAIRS_ORDERED_ATTRIBUTE, "u8") ?? null;
            this.pairsOrdered = latch === null ? null : latch.data[0] === 1;
        }

        if (this.pairsOrdered !== null) {
            builder.setGraphValue(PAIRS_ORDERED_ATTRIBUTE, this.pairsOrdered ? 1 : 0, { dtype: "u8" });
        }

        this.edgeIdByIndex = [];
        this.denseRows = 0;
        // A new map, not cleared: a builder set aside for an undo keeps the one it had.
        this.indexByEdgeId = new Map();
        this.denseOffset = null;
        this.risingRows = 0;
        return builder;
    }

    /**
     * Add the rebuild's node rows to the new builder: a base row with its set cells, a recorded
     * row with its recorded values.
     * @param builder - The new builder.
     * @param base - The graph the rebuild starts from, or null.
     * @param nodeRows - The rows, in order.
     * @returns Each base row's row in the new builder, INVALID_INDEX for a row dropped.
     */
    private copyNodeRows(
        builder: GraphBuilder,
        base: GraphSnapshot | null,
        nodeRows: readonly Row<RemovedNode>[],
    ): U32 {
        const baseNode = new Uint32Array(base?.nodeCount ?? 0).fill(INVALID_INDEX);
        const recorded: [number, RemovedNode][] = [];
        for (const row of nodeRows) {
            const index = builder.addNode(nodeIdOfRow(base, row));
            if (typeof row === "number") {
                baseNode[row] = index;
            } else {
                recorded.push([index, row]);
            }
        }

        if (base !== null) {
            copyColumnsByRow(
                builder,
                "node",
                [...base.nodes],
                baseNode,
                recorded.map(([, row]) => row.values),
                (column, index, value) => {
                    builder.setNodeValue(column.meta.name, index, value);
                },
            );
        }

        for (const [index, row] of recorded) {
            this.writeNode(index, row.values);
        }

        return baseNode;
    }

    /**
     * Add the rebuild's edge rows to the new builder: a base row with its endpoints, weight, set
     * cells and edge id, a recorded row with its recorded ones.
     * @param builder - The new builder.
     * @param base - The graph the rebuild starts from, or null.
     * @param edgeRows - The rows, in order.
     * @param baseNode - Each base node row's row in the new builder, from {@link GraphStore.copyNodeRows}.
     * @returns Each base row's row in the new builder, INVALID_INDEX for a row dropped.
     */
    private copyEdgeRows(
        builder: GraphBuilder,
        base: GraphSnapshot | null,
        edgeRows: readonly Row<RemovedEdge>[],
        baseNode: U32 | null,
    ): U32 {
        const baseEdge = new Uint32Array(base?.edgeCount ?? 0).fill(INVALID_INDEX);
        if (base === null || baseNode === null) {
            for (const row of edgeRows) {
                if (typeof row !== "number") {
                    this.writeEdge(builder.addEdge(row.source, row.target, row.weight), row.edgeId, row.values);
                }
            }

            return baseEdge;
        }

        // The base rows go in as runs of whole arrays between the rows put back, and their ids and
        // cells as whole columns: a million edges one `addEdge` and one stamp at a time was most of
        // a second of an undo (issue #9164).
        const recorded = addEdgeRuns(builder, base.edgeList(), baseNode, edgeRows, baseEdge);
        const ids = baseEdgeIds(base, baseEdge, builder.edgeBound);
        for (const [index, row] of recorded) {
            ids[index] = row.edgeId;
        }

        copyColumnsByRow(
            builder,
            "edge",
            [...base.edges].filter((column) => column.meta.role !== "weight"),
            baseEdge,
            recorded.map(([, row]) => new Map([...row.values, [EDGE_ID_COLUMN, row.edgeId]])),
            (column, index, value) => {
                builder.setEdgeValue(
                    column.meta.name === EDGE_ID_COLUMN ? this.edgeIdHandle : column.meta.name,
                    index,
                    value,
                );
            },
        );
        for (const [index, row] of recorded) {
            for (const [name, value] of row.values) {
                builder.setEdgeValue(name === EDGE_DIRECTED_COLUMN ? this.edgeDirectedHandle() : name, index, value);
            }

            builder.setEdgeValue(this.edgeIdHandle, index, row.edgeId);
        }

        this.adoptEdgeIds(ids);
        return baseEdge;
    }

    /**
     * Take a rebuild's edge ids, one per row, as the store's own: in row order with no gap under
     * `"batched"`, as a load stamps them; rising, found by binary search; or by a map.
     * @param ids - The ids by row.
     */
    private adoptEdgeIds(ids: number[]): void {
        const offset = ids.length === 0 ? 0 : ids[0];
        let dense = this.options.denseEdgeIds?.() === true;
        let rising = true;
        for (let row = 0; row < ids.length && (dense || rising); row++) {
            dense &&= ids[row] - row === offset;
            rising &&= row === 0 || ids[row] > ids[row - 1];
        }

        this.indexByEdgeId = new Map();
        this.denseOffset = dense ? offset : null;
        this.denseRows = dense ? ids.length : 0;
        this.edgeIdByIndex = dense ? [] : ids;
        this.risingRows = !dense && rising ? ids.length : 0;
        if (!dense && !rising) {
            for (const [row, edgeId] of ids.entries()) {
                this.indexByEdgeId.set(edgeId, row);
            }
        }
    }

    /**
     * Write a recorded node row's column values back.
     * @param index - The row.
     * @param values - The values.
     */
    private writeNode(index: number, values: RowValues): void {
        for (const [name, value] of values) {
            this.current.setNodeValue(name, index, value);
        }
    }

    /**
     * Write a recorded edge row's id and column values back.
     * @param index - The row.
     * @param edgeId - Its element-assigned id.
     * @param values - The values.
     */
    private writeEdge(index: number, edgeId: number, values: RowValues): void {
        for (const [name, value] of values) {
            // By handle, so a builder that has not declared the direction column yet declares it
            // with its role rather than inferring a plain bool from the name.
            this.current.setEdgeValue(name === EDGE_DIRECTED_COLUMN ? this.edgeDirectedHandle() : name, index, value);
        }

        this.stampEdgeId(index, edgeId);
    }

    /**
     * Every set cell of one row of the last freeze.
     * @param columns - The columns of that freeze.
     * @param row - The row.
     * @returns The values by column name, the edge id and weight excepted.
     */
    private rowValues(columns: readonly Column[], row: number): RowValues {
        const values = new Map<string, unknown>();
        for (const column of columns) {
            if (column.meta.role !== "weight" && column.meta.name !== EDGE_ID_COLUMN && column.isSet(row)) {
                values.set(column.meta.name, column.value(row));
            }
        }

        return values;
    }

    /**
     * The undirected view of a snapshot, cached per snapshot (14.4 rule 8).
     *
     * Returns the whole DerivedGraph, not just its snapshot, because edge-result adapters need
     * `edgeRemap` to write both halves of a collapsed reciprocal pair. `toUndirected()` shares the
     * node AttributeTable INSTANCE with its source (graph-format C8), so the position column is
     * already on the view.
     * @param s - a snapshot this store produced
     * @returns the cached DerivedGraph
     * @throws Error when the store has been disposed
     */
    undirected(s: GraphSnapshot): DerivedGraph {
        this.requireAlive("undirected");
        let derived = this.undirectedCache.get(s);
        if (derived === undefined) {
            storeCounters.undirectedDerivations++;
            derived = s.directed
                ? s.toUndirected()
                : {
                      snapshot: s,
                      nodeOrigin: null,
                      edgeOrigin: null,
                      nodeRemap: null,
                      edgeRemap: null,
                      blockSizes: null,
                      report: { droppedEdges: 0, mergedEdges: 0 },
                  };
            this.undirectedCache.set(s, derived);
        }

        return derived;
    }

    /**
     * The undirected view of a snapshot if one was derived, deriving none: what an accelerator can
     * have been handed, and so all there is to release.
     * @param s - a snapshot this store produced
     * @returns the cached DerivedGraph, or undefined when none was derived
     */
    peekUndirected(s: GraphSnapshot): DerivedGraph | undefined {
        return this.undirectedCache.get(s);
    }

    /**
     * Drop the cached snapshot and make the store TERMINAL: `getSnapshot()`, `recordsChanged()`,
     * `nextEdgeId()` and `undirected()` throw afterwards.
     *
     * Terminal rather than merely cache-dropping because the callbacks in `options` point into a
     * DataManager that is being torn down: a freeze served after this one would emit
     * `snapshot-replaced` with `previous: null`, which the contract defines as "the FIRST freeze",
     * to listeners still holding the real previous snapshot. `undirected()` is in that list because
     * it would otherwise build and cache a fresh DerivedGraph over a snapshot the store has just
     * told the world it released.
     *
     * What stays readable, deliberately: `isDisposed` and `stale`, so a teardown path can ask; and
     * the readonly `builder`, `positions`, `seedColumn` and `edgeIdColumn`, which are plain fields
     * no accessor can guard. The builder is not reset. The `undirected()` cache is a WeakMap keyed
     * by the snapshots themselves, so dropping the snapshot is what releases it -- there is nothing
     * here to clear. Calling this twice is harmless.
     */
    dispose(): void {
        if (this.held === null) {
            // Nothing is left to rebuild a let-go builder from: an empty one keeps `builder` readable.
            this.current = new GraphBuilder({ directed: (this.released as ReleasedBuilder).directed });
        }

        this.cache?.dropCaches();
        this.cache = null;
        this.cachedFrom = null;
        this.pending = null;
        this.pendingPositions = null;
        this.structural = [];
        this.disposed = true;
    }

    /**
     * Finish the position work a committed freeze owes, resuming at the step that threw last time.
     *
     * Three steps, each advanced only AFTER it returns, because none of them is safe to repeat:
     *
     * - REMAP (or grow). `remapArray` allocates and can throw E_INDEX_RANGE, and a second remap
     *   would slide every surviving row down a second time, serving each node its successor's
     *   coordinates. It runs in the same resumable unit as the rest -- and AFTER the cache commit
     *   in `getSnapshot()` -- so a throw here cannot take the freeze report with it.
     * - SEED. In BOTH freeze branches (PLAN DECISION 4): one burst can remove a node AND add a
     *   seeded one, so the freeze that renumbers is also a freeze that has rows to seed. It is
     *   idempotent in itself (`fillUnplaced` refuses a placed row) but it must not run after the
     *   attach, which DELETES the seed column from this snapshot's table.
     * - ATTACH, last: `replaceRole` is what deletes that seed column (AttributeTable.set ->
     *   checkRole). PLAN DECISION 3.
     *
     * Retrying rather than giving up matters because the alternative is silent: a snapshot cached
     * and published with no role-position column answers every later `getSnapshot()` until the
     * builder next changes, without an error, and the first consumer to read the column fails far
     * from the cause. Until this returns, `stale` stays true.
     */
    private applyPositions(): void {
        const work = this.pendingPositions;
        if (work === null) {
            return;
        }

        const { snapshot } = work;
        if (work.stage === "remap") {
            if (work.nodeRemap !== null) {
                this.positions.remap(work.nodeRemap, snapshot.nodeCount);
            } else {
                this.positions.grow(snapshot.nodeCount);
            }

            work.stage = "seed";
        }

        if (work.stage === "seed") {
            this.restoreLane(snapshot);
            this.seedUnplaced(snapshot);
            work.stage = "attach";
        }

        snapshot.nodes.set(
            "position",
            this.positions.view(snapshot.nodeCount),
            { dtype: "f32", components: POSITION_COMPONENTS, role: "position", mutable: true },
            { replaceRole: true },
        );
        // The pins ride with the coordinates, through the same lane object and on the same
        // schedule: re-attached on EVERY freeze, because a remap or a growth replaces the array
        // and a column attached to the old one would answer for a graph that no longer exists.
        snapshot.nodes.set(PINNED_COLUMN, this.positions.pinnedView(snapshot.nodeCount), {
            dtype: "u8",
            mutable: true,
        });
        // The resident snapshot is complete: from here its column set is fixed, and a consumer
        // that tries to attach, remove or rename a column gets E_FROZEN.
        seal(snapshot, "the resident snapshot");
        this.sealedResident = snapshot;
        this.pendingPositions = null;
    }

    /**
     * Deliver a committed freeze to the consumer, resuming at the callback that threw last time.
     *
     * Each stage advances only AFTER its callback returns, and `this.pending` is cleared only after
     * the last one, so a consumer that throws leaves the publication pending and the next
     * `getSnapshot()` finishes it. A callback that already returned is never called twice.
     *
     * `publishing` is raised for the whole delivery, including the failure path, so that a callback
     * which calls back into `getSnapshot()` is answered from the committed freeze instead of
     * re-entering this un-advanced stage. See `getSnapshot`.
     *
     * A callback that DISPOSES the store abandons the rest of the delivery. `dispose()` is defined
     * as "no freeze event reaches a listener afterwards", and this method holds its own reference
     * to the pending publication, so without the check a `dispose()` from inside `onNodeRemap`
     * would still run `onEdgeRemap` and `onReplaced` against a DataManager that has already been
     * torn down -- and then re-clear a `pending` that `dispose()` had already cleared.
     */
    private publish(): void {
        const { pending } = this;
        if (pending === null) {
            return;
        }

        this.publishing = true;
        try {
            const { replacement } = pending;
            if (pending.stage === "node-remap") {
                if (replacement.report.nodeRemap !== null) {
                    this.options.onNodeRemap(replacement.report.nodeRemap);
                }

                if (this.disposed) {
                    return;
                }

                pending.stage = "edge-remap";
            }

            if (pending.stage === "edge-remap") {
                if (replacement.report.edgeRemap !== null) {
                    this.options.onEdgeRemap(replacement.report.edgeRemap);
                }

                if (this.disposed) {
                    return;
                }

                pending.stage = "replaced";
            }

            this.options.onReplaced(replacement);
            if (this.disposed) {
                return;
            }

            this.pending = null;
            // Last, once every stage has landed: a session re-resolves its live sets from here.
            this.inputs.tick.announce({ kind: "snapshot", serial: replacement.next.serial });
        } finally {
            this.publishing = false;
        }
    }

    /**
     * Follow a compacting freeze with the edge-id index: the builder's rows are the snapshot's
     * from here on.
     * @param remap - the freeze report's edgeRemap, or null when nothing was renumbered
     */
    private remapEdgeIds(remap: U32 | null): void {
        if (remap === null) {
            return;
        }

        this.materializeEdgeIds();
        const moved: number[] = [];
        const ids = this.edgeIdByIndex;
        // Rebuilt from the surviving rows: the entries of removed edges go with their rows.
        let rising = true;
        let rows = 0;
        for (let index = 0; index < ids.length; index++) {
            const edgeId = ids[index];
            const next = remap[index] ?? INVALID_INDEX;
            if (edgeId === undefined || next === INVALID_INDEX) {
                continue;
            }

            // In row order with no row left out, as a removal leaves a load's counters.
            rising &&= next === rows && (rows === 0 || edgeId > moved[rows - 1]);
            moved[next] = edgeId;
            rows = Math.max(rows, next + 1);
        }

        this.edgeIdByIndex = moved;
        this.indexByEdgeId = new Map();
        this.risingRows = rising ? rows : 0;
        if (!rising) {
            for (const [index, edgeId] of moved.entries()) {
                if (edgeId !== undefined) {
                    this.indexByEdgeId.set(edgeId, index);
                }
            }
        }

        // Every row moved has its entry now; the offset no longer describes them.
        this.denseOffset = null;
    }

    /**
     * Hash every node row added since the last completion into the node hash column.
     * @returns The hashes as one typed array when this is the store's first freeze and they were
     * written as a whole column, or null when they were written cell by cell.
     */
    private hashNewNodes(): Uint32Array | null {
        const builder = this.current;
        // Every node row at once (the first freeze of a store): one typed array and one bulk
        // column write instead of a checked cell write per node.
        const bulkNodes = this.nodeMark === 0 && builder.nodeBound > 0 ? new Uint32Array(2 * builder.nodeBound) : null;
        for (let i = this.nodeMark; i < builder.nodeBound; i++) {
            let id;
            try {
                id = builder.idOf(i);
            } catch {
                // A row added and removed again before any freeze. graph-format offers no
                // liveness test by index, and such rows are rare.
                continue;
            }

            const { a, b } = hashNodeId(id);
            if (bulkNodes === null) {
                builder.setNodeValue(this.nodeHashColumn, i, [a, b]);
            } else {
                bulkNodes[2 * i] = a;
                bulkNodes[2 * i + 1] = b;
            }
        }

        if (bulkNodes !== null) {
            builder.setNodeColumn(IDENTITY_COLUMNS.nodeHash, bulkNodes, { dtype: "u32", components: 2 });
        }

        return bulkNodes;
    }

    /**
     * Complete the session edges when they are every live edge in the store (a graph added
     * through a door rather than a load): the three columns are written whole, as typed arrays,
     * as a covering load's are, instead of three checked cell writes per edge.
     * @param graph - where endpoints and ids are read
     * @param ordered - whether pairs are ordered
     * @param completingLoad - whether a load's edges are being completed too
     * @returns false, writing nothing, when a load or another edge is live beside them
     */
    private writeSessionColumnsWhole(graph: IdentityGraph, ordered: boolean, completingLoad: boolean): boolean {
        if (completingLoad) {
            return false;
        }

        const builder = this.current;
        let live = 0;
        for (const { row } of this.sessionEdges) {
            if (builder.hasEdge(row)) {
                live++;
            }
        }

        if (live !== builder.edgeCount) {
            return false;
        }

        const bound = builder.edgeBound;
        const hashes = new Uint32Array(2 * bound);
        const minusOnes = new Int32Array(bound).fill(-1);
        const ends = withNodeHashes(graph, builder.nodeBound);
        for (const { row, counter, fileId } of this.sessionEdges) {
            if (builder.hasEdge(row)) {
                const { a, b } = sessionEdgeHash(ends, row, counter, fileId, ordered);
                hashes[2 * row] = a;
                hashes[2 * row + 1] = b;
            }
        }

        this.sessionEdges = [];
        builder.setEdgeColumn(IDENTITY_COLUMNS.edgeHash, hashes, { dtype: "u32", components: 2 });
        builder.setEdgeColumn(IDENTITY_COLUMNS.edgeOrdinal, minusOnes, { dtype: "i32", default: -1 });
        builder.setEdgeColumn(IDENTITY_COLUMNS.edgeAmong, minusOnes.slice(), { dtype: "i32", default: -1 });
        return true;
    }

    /**
     * The current builder's {@link DEFERRED_HASH_COLUMN}, declared the first time it is needed.
     * @returns the handle
     */
    private deferredHashHandle(): ColumnHandle {
        const builder = this.current;
        if (this.deferredHash?.builder !== builder) {
            // A rebuild copies the column by name, which declares it inferred: reuse it as it is.
            const known = builder.edgeColumn(DEFERRED_HASH_COLUMN);
            const handle =
                known === INVALID_INDEX
                    ? builder.declareEdgeColumn({ name: DEFERRED_HASH_COLUMN, dtype: "u8" })
                    : known;
            this.deferredHash = { builder, handle };
        }

        return this.deferredHash.handle;
    }

    /**
     * Latch the pair order for the session edges left uncompleted since the last pass, as the pass
     * would had it hashed them.
     */
    private latchForDeferred(): void {
        if (this.mintedDeferred) {
            this.mintedDeferred = false;
            this.latchPairsOrdered();
        }
    }

    /**
     * The completion pass (design 12.2, 12.3): hash new nodes, complete session edges, and, when
     * no load is open, complete the load's edges -- ordinal and among per pair over the load's
     * surviving edges, and the edge hash, in one sorted pass.
     */
    private completeIdentity(): void {
        const builder = this.current;
        const bulkNodes = this.hashNewNodes();

        this.latchForDeferred();
        const completingLoad = this.loadDepth === 0 && this.loadLength > 0;
        if (this.sessionEdges.length === 0 && !completingLoad) {
            return;
        }

        const graph: IdentityGraph = {
            endpoints: (edge) => builder.edgeEndpoints(edge),
            idOf: (node) => builder.idOf(node),
            ...(bulkNodes === null
                ? {}
                : { hashOf: (node: number) => ({ a: bulkNodes[2 * node], b: bulkNodes[2 * node + 1] }) }),
        };
        const ordered = this.latchPairsOrdered();
        const noSessionEdges = this.sessionEdges.length === 0;
        if (this.writeSessionColumnsWhole(graph, ordered, completingLoad)) {
            return;
        }

        for (const { row, counter, fileId } of this.sessionEdges) {
            if (builder.hasEdge(row)) {
                builder.setEdgeValue(this.edgeOrdinalColumn, row, -1);
                builder.setEdgeValue(this.edgeAmongColumn, row, -1);
                const { a, b } = sessionEdgeHash(graph, row, counter, fileId, ordered);
                builder.setEdgeValue(this.edgeHashColumn, row, [a, b]);
            }
        }

        this.sessionEdges = [];
        if (!completingLoad) {
            return;
        }

        // Only surviving edges count: a row removed during the load takes no ordinal.
        let kept = 0;
        for (let i = 0; i < this.loadLength; i++) {
            if (builder.hasEdge(this.loadRows[i])) {
                this.loadFileIds[kept] = this.loadFileIds[i];
                this.loadRows[kept++] = this.loadRows[i];
            }
        }

        const fileIds = this.loadFileIds;
        const rows = this.loadRows.subarray(0, kept);
        if (noSessionEdges && kept === builder.edgeCount) {
            // The load covers every edge in the store (a first load, or one that replaced it): the
            // three columns are written whole, as typed arrays, instead of three checked cell
            // writes per edge. Rows no live edge holds keep ordinal and among -1.
            const bound = builder.edgeBound;
            const hashes = new Uint32Array(2 * bound);
            const ordinals = new Int32Array(bound).fill(-1);
            const amongs = new Int32Array(bound).fill(-1);
            completeLoad(
                rows,
                graph,
                ordered,
                (position) => fileIds[position],
                (row, ordinal, among, hash) => {
                    ordinals[row] = ordinal;
                    amongs[row] = among;
                    hashes[2 * row] = hash.a;
                    hashes[2 * row + 1] = hash.b;
                },
            );
            builder.setEdgeColumn(IDENTITY_COLUMNS.edgeHash, hashes, { dtype: "u32", components: 2 });
            builder.setEdgeColumn(IDENTITY_COLUMNS.edgeOrdinal, ordinals, { dtype: "i32", default: -1 });
            builder.setEdgeColumn(IDENTITY_COLUMNS.edgeAmong, amongs, { dtype: "i32", default: -1 });
        } else {
            completeLoad(
                rows,
                graph,
                ordered,
                (position) => fileIds[position],
                (row, ordinal, among, hash) => {
                    builder.setEdgeValue(this.edgeOrdinalColumn, row, ordinal);
                    builder.setEdgeValue(this.edgeAmongColumn, row, among);
                    builder.setEdgeValue(this.edgeHashColumn, row, [hash.a, hash.b]);
                },
            );
        }
        this.loadLength = 0;
        this.loadFileIds = [];
        this.loadRows = new Uint32Array(64);
    }

    /**
     * Whether pairs are ordered, latched the first time an edge is completed: ordered only when the
     * graph was declared directed by then. Recorded as a graph attribute so every snapshot says
     * which rule its edge hashes follow.
     * @returns the latched value
     */
    private latchPairsOrdered(): boolean {
        if (this.pairsOrdered === null) {
            this.pairsOrdered = this.direction.by !== "unsettled" && this.current.directed;
            this.current.setGraphValue(PAIRS_ORDERED_ATTRIBUTE, this.pairsOrdered ? 1 : 0, { dtype: "u8" });
        }

        return this.pairsOrdered;
    }

    /**
     * Move the edges waiting for the completion pass into a rebuilt builder's rows, before the
     * pass reads them: a rebuild renumbers rows the way a compacting freeze does.
     * @param edgeRemap - old builder row to new builder row, INVALID_INDEX for a row dropped
     * @param hashed - Node rows below this already carry their hash: zero for a rebuilt builder.
     */
    private followRebuild(edgeRemap: U32, hashed: number): void {
        this.sessionEdges = this.sessionEdges.flatMap((edge) => {
            const row = edgeRemap[edge.row] ?? INVALID_INDEX;
            return row === INVALID_INDEX ? [] : [{ ...edge, row }];
        });
        this.followIdentityRemap(edgeRemap);
        // Rows added since the last freeze were carried over without their hash: hash every row,
        // unless the builder was taken back whole.
        this.nodeMark = hashed;
    }

    /**
     * Move the pass's marks and the open load's rows into the index space of a freeze just
     * committed. Allocation-free.
     * @param edgeRemap - the freeze's edge remap, or null when nothing was renumbered
     */
    private followIdentityRemap(edgeRemap: U32 | null): void {
        this.nodeMark = this.current.nodeBound;
        if (edgeRemap === null) {
            return;
        }

        let kept = 0;
        for (let i = 0; i < this.loadLength; i++) {
            const moved = edgeRemap[this.loadRows[i]] ?? INVALID_INDEX;
            if (moved !== INVALID_INDEX) {
                this.loadFileIds[kept] = this.loadFileIds[i];
                this.loadRows[kept++] = moved;
            }
        }

        this.loadFileIds.length = Math.min(this.loadFileIds.length, kept);
        this.loadLength = kept;
    }

    /**
     * Refuse a call on a store that has been disposed.
     * @param what - the method name, for the message
     * @throws Error when the store has been disposed
     */
    private requireAlive(what: string): void {
        if (this.disposed) {
            throw new Error(`GraphStore: ${what}() after dispose(); a disposed store is terminal`);
        }
    }

    /**
     * Copy importer-seeded coordinates into the element array for rows that are still unplaced.
     * Idempotent, so it is safe in both freeze branches, and it never overwrites a coordinate a
     * layout or a drag produced.
     * @param snapshot - the freshly frozen snapshot, BEFORE the position column is attached
     */
    /**
     * Record that a file settled the direction, and with what words.
     *
     * Called only when the declaration was actually taken -- a file whose direction was refused
     * because the configuration had already settled it, or because edges were already loaded, did
     * not settle anything and must not claim to have.
     * @param statedBy - the text in the file that said so
     */
    recordDirectionFromFile(statedBy: string): void {
        this.direction = { by: "file", statedBy };
    }

    /**
     * Whether the graph is directed, read from the builder without settling or freezing it, so
     * it is cheap enough to ask once per edge drawn.
     * @returns the builder's direction
     */
    get directed(): boolean {
        return (this.held ?? (this.released as ReleasedBuilder)).directed;
    }

    /**
     * Whether one edge is directed: its own direction when its record stated one, the graph's
     * otherwise. Cheap while no edge has stated a direction, which is every graph but a mixed one.
     * @param row - The edge's row in the snapshot.
     * @returns true when the edge is directed
     */
    edgeDirected(row: number): boolean {
        const { held } = this;
        if (held === null) {
            const snapshot = this.getSnapshot();
            return snapshot.edges.has(EDGE_DIRECTED_COLUMN) ? edgeIsDirected(snapshot, row) : this.directed;
        }

        if (held.edgeColumn(EDGE_DIRECTED_COLUMN) === INVALID_INDEX) {
            return held.directed;
        }

        return edgeIsDirected(this.getSnapshot(), row);
    }

    /**
     * Write one edge's own direction, or unset it so the edge takes the graph's.
     * @param row - The edge's builder row.
     * @param directed - The direction its record states, or undefined for none.
     */
    writeEdgeDirected(row: number, directed: boolean | undefined): void {
        if (directed === undefined && this.current.edgeColumn(EDGE_DIRECTED_COLUMN) === INVALID_INDEX) {
            return;
        }

        this.current.setEdgeValue(this.edgeDirectedHandle(), row, directed ?? null);
    }

    /**
     * The current builder's {@link EDGE_DIRECTED_COLUMN}, declared the first time it is needed.
     * @returns the handle
     */
    private edgeDirectedHandle(): ColumnHandle {
        const builder = this.current;
        if (this.edgeDirection?.builder !== builder) {
            const known = builder.edgeColumn(EDGE_DIRECTED_COLUMN);
            const handle =
                known === INVALID_INDEX
                    ? builder.declareEdgeColumn({ name: EDGE_DIRECTED_COLUMN, dtype: "bool", role: "directed" })
                    : known;
            this.edgeDirection = { builder, handle };
        }

        return this.edgeDirection.handle;
    }

    /**
     * How the direction of this store's graph was settled. Reading it first follows a
     * `data.directed` changed since the graph was last read, as {@link GraphStore.builder} does,
     * so a boolean set a moment ago already reads as `configuration`.
     * @returns the provenance, which is `"unsettled"` until a file or the configuration says
     */
    get directionSettledBy(): DirectionProvenance {
        this.settle();
        return this.direction;
    }

    /**
     * How many nodes the DATA arrived carrying a position for.
     *
     * THE DISTINCTION THAT MATTERS, and the one `positions.placedCount` cannot make. The position
     * array is written by the importer AND by every running layout, so a moment after a file with
     * no coordinates finishes loading, every node "carries a position" -- the layout put it there.
     * Anything deciding what to do BECAUSE the file placed the nodes must not read that number:
     * one animation frame after a load it says the file placed everything, for a file that placed
     * nothing, and the graph gets pinned to whatever the first step of a force layout reached.
     *
     * COUNTED DURING THE FREEZE rather than on demand, because the importer's seed column exists
     * only for that moment: attaching the live position array deletes it from the snapshot's
     * table. This is the one place it can be read.
     * @returns how many nodes arrived with a coordinate, zero before the first freeze
     */
    get seededNodeCount(): number {
        // Freezing is lazy, so asking before anything has been frozen must not answer from a
        // stale count -- it answers from the freeze this call performs.
        this.getSnapshot();

        return this.seeded;
    }

    /**
     * For data that placed SOME nodes and not others: the ids of the nodes it arrived without a
     * coordinate for, and where it put each of the others (times `positionScale`, as seeded),
     * whatever a layout has done to them since. Read off the last freeze, like
     * {@link GraphStore.seededNodeCount}.
     * @returns both, or null when the data placed every node or none
     */
    partialSeeds(): { readonly unseeded: NodeId[]; readonly placed: SeedEntry[] } | null {
        const snapshot = this.getSnapshot();
        const { partial } = this;
        if (partial?.rows.length !== snapshot.nodeCount) {
            return null;
        }

        const unseeded: NodeId[] = [];
        const placed: SeedEntry[] = [];
        const { rows, coords } = partial;
        for (let i = 0; i < snapshot.nodeCount; i++) {
            const id = snapshot.ids.idOf(i);
            if (rows[i] === 1) {
                const base = POSITION_COMPONENTS * i;
                placed.push({ id, x: coords[base], y: coords[base + 1], z: coords[base + 2] });
            } else {
                unseeded.push(id);
            }
        }

        return { unseeded, placed };
    }

    /** How many rows the importer's own column carried, as of the last freeze. */
    private seeded = 0;
    /**
     * Kept only when the last freeze's data placed some rows and not others: 1 per row it placed,
     * and its coordinates times `positionScale`.
     */
    private partial: { readonly rows: Uint8Array; readonly coords: Float32Array } | null = null;
    /**
     * How the direction was settled. Written by the constructor for an explicit configuration and
     * by {@link GraphStore.recordDirectionFromFile} for a declaration that was taken.
     */
    private direction: DirectionProvenance = { by: "unsettled", statedBy: null };
    /**
     * The direction the graph had, and how it was settled, before a `data.directed` set to a
     * boolean took it over; null while the setting is "auto". What setting it back to "auto"
     * returns the graph to.
     */
    private unconfigured: { readonly directed: boolean; readonly direction: DirectionProvenance } | null = null;

    private seedUnplaced(snapshot: GraphSnapshot): void {
        // requireTyped, not the `Column | null` from get(): `Column` is a union and DictColumn has
        // no `data`, so reading `.data` off the union does not typecheck. requireTyped narrows to
        // F32Column AND asserts the dtype, which is the check a cast would have skipped. It also
        // throws for an absent column, which is right: the column is declared in the constructor
        // and re-materialized by every freeze -- the attach deletes it from the SNAPSHOT's table,
        // never from the builder -- so a miss here is a graph-format regression, not a normal state.
        const seed = snapshot.nodes.requireTyped(SEED_COLUMN, "f32");
        const { data } = seed;
        const scale = this.options.positionScale();
        let seeded = 0;
        const rows = new Uint8Array(snapshot.nodeCount);
        for (let i = 0; i < snapshot.nodeCount; i++) {
            // Counted for EVERY seeded row, including one already placed and skipped below: the
            // question this answers is what the data carried, not what still needed seeding.
            if (seed.isSet(i)) {
                seeded++;
                rows[i] = 1;
            }

            // The narrowed column's own isSet(i), which costs no lookup; `snapshot.nodes.isSet(name,
            // i)` is the same call through `require(name)` and would pay one map lookup per node per
            // freeze. NEVER write `column.isSet?.(i)`: under an optional call the expression is
            // `undefined` for a missing method, `!undefined` is true, and every row with any x would
            // be seeded -- the exact inverse of this guard, silently.
            if (this.positions.isPlaced(i) || !seed.isSet(i)) {
                continue;
            }

            // The `?? NaN` fallbacks are unreachable -- the column data is exactly 3 * nodeCount
            // long -- and they are NaN rather than 0 so that a change which made them reachable
            // would leave the row UNPLACED instead of placing the node at the origin.
            const base = POSITION_COMPONENTS * i;
            // SCALED FIRST, then checked: the scale is only `z.number().positive()`, so a seed of
            // 1e30 at a scale of 1e10 is a finite double and an f32 infinity, and it is the scaled
            // triple that gets stored. Checking the raw seed would wave that through.
            const x = (data[base] ?? Number.NaN) * scale;
            const y = (data[base + 1] ?? Number.NaN) * scale;
            const z = (data[base + 2] ?? Number.NaN) * scale;
            // ALL THREE components, not just x. A 2D importer that writes no z, or one that divides
            // by a zero extent, produces a row like (3, 4, NaN) or (Infinity, 0, 0); stored, that
            // row reports PLACED, so fillUnplaced() will never repair it and a layout that seeds
            // from NaN treats it as fixed. In Babylon the mesh then vanishes and the scene bounds
            // and camera framing are poisoned, with nothing in the console. Leaving the row unplaced
            // instead hands the node to the layout, which is what an unseeded node gets anyway.
            //
            // `continue`, not a throw from inside `write()`: this pass runs between the remap and
            // the cache commit in getSnapshot(), and one bad coordinate in an imported file must
            // not be able to tear a freeze in half.
            if (!isStorableCoordinate(x) || !isStorableCoordinate(y) || !isStorableCoordinate(z)) {
                continue;
            }

            this.positions.fillUnplaced(i, x, y, z);
        }

        this.seeded = seeded;
        this.partial = null;
        if (seeded > 0 && seeded < snapshot.nodeCount) {
            const coords = new Float32Array(data.length);
            for (let k = 0; k < coords.length; k++) {
                coords[k] = data[k] * scale;
            }
            this.partial = { rows, coords };
        }
    }
}

/** The two columns the positions lane backs: a running layout writes them every frame. */
const LANE_COLUMNS: ReadonlySet<string> = new Set(["position", PINNED_COLUMN]);

/**
 * Seal a snapshot's column set, and under strict state sum its topology arrays and the typed arrays
 * its columns hold, the lane columns excepted, so a write to one in place is found (design/undo/undo-design.md 12.1).
 * @param snapshot - The snapshot.
 * @param what - What holds it, for the message.
 */
function seal(snapshot: GraphSnapshot, what: string): void {
    snapshot.seal();
    for (const [name, data] of [
        ["rowPtr", snapshot.rowPtr],
        ["colIdx", snapshot.colIdx],
        ["weights", snapshot.weights],
    ] as const) {
        if (data !== null) {
            retainArray(data, `the graph slice's ${what} ${name}`, snapshot);
        }
    }
    for (const [domain, table] of [
        ["node", snapshot.nodes],
        ["edge", snapshot.edges],
    ] as const) {
        for (const column of table) {
            const data = "data" in column ? column.data : null;
            if (!LANE_COLUMNS.has(column.meta.name) && ArrayBuffer.isView(data)) {
                retainArray(data, `the graph slice's ${what} ${domain} column "${column.meta.name}"`, snapshot);
            }
        }
    }
}
