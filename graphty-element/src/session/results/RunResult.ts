/**
 * @file The result object: a column of numbers turned into something a reader can act on.
 *
 * A run produces values. A reader wants a ranking, a distribution, a range and one bounded object
 * small enough to put on a card, in a tool response or in a saved document. Those are not the
 * algorithm's job and they are not the consumer's either: the element already walks every value
 * on its way out, it knows which elements were in scope, which of them were measured, how the
 * metric was scaled and what qualifies the numbers, and a consumer reconstructing any of that
 * from per-element values is doing the same work again with less to go on.
 *
 * So the statistics live here, computed once and cached, and the fields a shape declares are
 * FILLED here rather than restated by every algorithm: a metric that publishes a value per
 * element gets its `rank` and `percentile` and its graph-level range without asking, a partition
 * gets its group sizes, and a set gets its count. Nothing already published is overwritten -- an
 * algorithm that computed a real `modularity` or a weighted `cost` keeps it -- so this is the
 * floor under the contract in `./types`, never a second opinion about it.
 *
 * Nothing here reaches Babylon.js, Lit or the DOM: a result is plain data plus arithmetic,
 * published from the Node-safe `./session` entry point.
 */

import type { GraphSnapshot } from "@graphty/graph-format";

import type { EdgeId, FieldBand, FieldDescriptor, NodeId, ResultShape, RunId } from "../../catalog/types";
import { otherIdSpelling } from "../../data/nodeIdSpelling";
import { GraphtyError } from "../../errors/GraphtyError";
import { retainedChanged } from "../project/retained";
import type { Caveats } from "../runs/types";
import { edgeSpaceOf } from "../scope/spaces";
import type { CodedFact } from "../shared";
import { ATTRIBUTE_SAMPLE_CAP, ATTRIBUTE_UNIQUE_CAP } from "../types";
import { englishReading, readingFactOf } from "./reading";
import { nearestNames } from "./ResultsApi";
import {
    analyzeColumn,
    type AnalyzedColumn,
    arrayColumn,
    buildHistogram,
    isNormalization,
    type NumericColumnSource,
    rankedPrefix,
    rankOrder,
    rankOrderHead,
    ranksOf,
    topOfRanking,
} from "./statistics";
import {
    bindResultPath,
    compareGroupKeys,
    type Histogram,
    type HistogramOptions,
    type Normalization,
    type NumericColumnView,
    type RankingEntry,
    type ReadingCode,
    type ReadingOptions,
    resultShapeContract,
    type ResultSummary,
    type RunResult,
    type SummaryEntry,
    type SummaryGroup,
    type TopRanking,
} from "./types";

// ---------------------------------------------------------------------------------------------
// The bounds on a summary
// ---------------------------------------------------------------------------------------------

/**
 * How many ranked elements a summary carries.
 *
 * A summary is what an agent tool returns and what a result card reads, and the rule behind it is
 * that a tool result is a summary and never a list with one entry per node. The bound is applied
 * inside `summary()`, and `summary()` takes no arguments, so no call returns the whole column by
 * accident.
 */
export const SUMMARY_TOP_LIMIT = 10;

/** How many groups a summary carries, for a result that partitions rather than measures. */
export const SUMMARY_GROUP_LIMIT = 10;

// ---------------------------------------------------------------------------------------------
// What a run hands over
// ---------------------------------------------------------------------------------------------

/** One element's published fields, as the run machinery hands them over. */
export interface ResultElementValues<Id extends NodeId = NodeId> {
    /** The element's id, exactly as the graph holds it. */
    readonly id: Id;
    /** The fields the run published for it, keyed by the shape's field names. */
    readonly values: Readonly<Record<string, unknown>>;
}

/**
 * Numeric fields published as columns: row `i` of every column belongs to `ids[i]`, and every
 * element carries every column.
 *
 * The form a run with one number per element hands over. A {@link ResultElementValues} entry is
 * two objects per element, which costs more than the arithmetic of a cheap metric, and how much
 * more depends on the garbage collector's state when the run starts: degree on 800,000 nodes took
 * 27 to 87 ms from one process to the next, nearly all of it the objects.
 */
export interface ResultColumns<Id extends NodeId = NodeId> {
    /** The elements' ids, exactly as the graph holds them. */
    readonly ids: readonly Id[];
    /** The fields, keyed by the shape's field names, each as long as `ids`. */
    readonly columns: Readonly<Record<string, Float64Array>>;
}

/** One row of the `sizes` table a grouping result publishes, largest first. */
interface ResultSizeRow {
    /** The group, or the level for a layered grouping. */
    readonly group: string | number;
    /** How many elements are in it. */
    readonly size: number;
}

/** One row of the `categories` table a category result publishes, largest first. */
interface ResultCategoryRow {
    /** The category's name. */
    readonly category: string;
    /** How many elements fell into it. */
    readonly count: number;
}

/**
 * Writes the one plain-language sentence {@link RunResult.reading} returns.
 *
 * This is the seam the reading generator attaches to. It is installed through
 * {@link RunResultInit.reading}, it is handed the finished result, and it reads that result's own
 * statistics. Nothing in this module writes prose, and a result built without a generator throws
 * `E_UNSUPPORTED` from `reading()` rather than returning an empty sentence a consumer would print
 * under a heading.
 */
type ResultReadingGenerator = (result: RunResult, options: ReadingOptions) => string;

/** Everything a result is built from. */
export interface RunResultInit {
    /** The run that produced it. */
    readonly runId: RunId;
    /** The shape, which fixes the field names. */
    readonly shape: ResultShape;
    /** Every field this run actually published, with its path and its plain name. */
    readonly fields: readonly FieldDescriptor[];
    /** How many nodes and edges the run looked at. */
    readonly measured: {
        /** Nodes in the run's scope. */
        readonly nodes: number;
        /** Edges in the run's scope. */
        readonly edges: number;
    };
    /** The graph-level fields the algorithm published, keyed by field name. */
    readonly graph?: Readonly<Record<string, unknown>>;
    /** What the run published per node, in the order a column reads them. */
    readonly nodes?: readonly ResultElementValues[] | ResultColumns;
    /**
     * The node id index of the snapshot the run computed over. When the published nodes are
     * exactly its ids in its order -- every run over the whole graph -- the result reads through
     * it and builds no index of its own.
     */
    readonly snapshotIds?: ResultIdIndex;
    /** What the run published per edge, in the order a column reads them. */
    readonly edges?: readonly ResultElementValues<EdgeId>[];
    /**
     * The edge id index of the snapshot the run computed over ({@link snapshotEdgeIds}), read
     * through, as {@link RunResultInit.snapshotIds} is for nodes, when the published edges match it.
     */
    readonly snapshotEdgeIds?: ResultIdIndex;
    /** What qualifies the numbers. */
    readonly caveats: Caveats;
    /** How long the run took, in milliseconds. */
    readonly durationMs: number;
    /**
     * What to call one element in a summary row.
     *
     * A result holds values, not labels, so the label comes from the session that holds the
     * attributes. A summary entry falls back to the printed id when this is absent or answers
     * nothing.
     */
    readonly labelOf?: (id: NodeId) => string | undefined;
    /** The plain-language generator, when one is installed. */
    readonly reading?: ResultReadingGenerator;
}

// ---------------------------------------------------------------------------------------------
// Element storage
// ---------------------------------------------------------------------------------------------

/** Marks, in a column that is not all numbers, an element that carries no value for the field. */
const MISSING: unique symbol = Symbol("missing");

/**
 * One field of one half: a `Float64Array` when every element carries a number for it, otherwise
 * one slot per element holding the value or {@link MISSING}.
 */
type Column = Float64Array | unknown[];

/**
 * Where each element of one half sits: position to id, and id to position. A graph-format node id
 * map is one, which is what lets a result share the snapshot's instead of building its own.
 */
export interface ResultIdIndex {
    /** How many elements it holds. */
    readonly size: number;
    /**
     * The id at a position.
     * @param position - The position, from 0 to `size - 1`.
     * @returns The id.
     */
    idOf(position: number): NodeId;
    /**
     * The position of an id, by SameValueZero.
     * @param id - The id.
     * @returns The position, or a number outside `[0, size)` when it holds no such id.
     */
    indexOf(id: NodeId): number;
}

/** An id index a result built for itself. */
class OwnIndex implements ResultIdIndex {
    readonly ids: NodeId[] = [];
    readonly positions = new Map<NodeId, number>();

    get size(): number {
        return this.ids.length;
    }

    idOf(position: number): NodeId {
        return this.ids[position];
    }

    indexOf(id: NodeId): number {
        return this.positions.get(id) ?? -1;
    }
}

/**
 * What an id index costs, estimated: an id slot and a map entry per element.
 * @param index - The index.
 * @returns Bytes.
 */
function indexBytes(index: ResultIdIndex): number {
    return 64 * index.size;
}

/**
 * The published elements of one half of a result, as columns over one id index.
 *
 * Edge ids are strings and node ids are strings or numbers, so one table type holds both halves:
 * an edge id is a node id that happens never to be a number.
 */
interface ElementTable {
    /** Where each element sits; swapped for the snapshot's own when {@link shareNodeIndex} matches it. */
    index: ResultIdIndex;
    /** The graph token of the snapshot the index belongs to, or null when the result owns it. */
    token: number | null;
    /** How many elements. */
    readonly length: number;
    /** The fields, in the order they were first published. */
    readonly columns: Map<string, Column>;
    /**
     * The `rank` (and `percentile`) columns the shape declares and the run left to the element,
     * filled from this field's order on their first read rather than when the result is built:
     * the sort is most of a cheap metric's result, and most results are never ranked.
     */
    pendingRanks: { readonly field: string; readonly percentile: boolean } | null;
    /** Each ranked field's order, as positions, computed on its first read and kept. */
    readonly orders: Map<string, Uint32Array>;
}

/**
 * Copy what a run published into the columns a result reads.
 *
 * The values are copied rather than referenced, because a result is immutable once built and the
 * caller's objects are not. An id that arrives twice merges into the row it already has: two rows
 * for one element would make a column longer than the set of elements it measures.
 * @param entries - What the run published, or undefined when this half is empty.
 * @param shared - The snapshot's id index, read through when it holds exactly the published ids.
 * @returns The table; its columns stay plain arrays until {@link sealTable}.
 */
function buildTable(
    entries: readonly ResultElementValues[] | ResultColumns | undefined,
    shared?: ResultIdIndex,
): ElementTable {
    if (entries !== undefined && "columns" in entries) {
        return columnTable(entries, shared);
    }

    const { index, positions } = indexIds(
        (entries ?? []).map((entry) => entry.id),
        shared,
    );
    const table = emptyTable(index);
    (entries ?? []).forEach((entry, at) => {
        for (const [name, value] of Object.entries(entry.values)) {
            (columnFor(table, name) as unknown[])[positions === null ? at : positions[at]] = value;
        }
    });

    return table;
}

/**
 * {@link buildTable} for a run that published columns. Each is copied, as an entry's values are.
 * @param published - The ids and their columns.
 * @param shared - The snapshot's id index, read through when it holds exactly the published ids.
 * @returns The table, its columns already `Float64Array`s.
 */
function columnTable(published: ResultColumns, shared?: ResultIdIndex): ElementTable {
    const { ids, columns } = published;
    const { index, positions } = indexIds(ids, shared);
    const table = emptyTable(index);
    for (const [name, values] of Object.entries(columns)) {
        let column: Float64Array;
        if (positions === null) {
            column = Float64Array.from(values);
        } else {
            column = new Float64Array(table.length);
            positions.forEach((position, at) => (column[position] = values[at]));
        }

        table.columns.set(name, column);
    }

    return table;
}

/**
 * A table with no columns yet, over an index.
 * @param index - Where each element sits.
 * @returns The table.
 */
function emptyTable(index: ResultIdIndex): ElementTable {
    return { index, token: null, length: index.size, columns: new Map(), pendingRanks: null, orders: new Map() };
}

/**
 * Whether an index holds exactly these ids, in this order.
 * @param index - The index.
 * @param ids - The ids.
 * @returns True when row `i` of the index is `ids[i]` for every row.
 */
function holdsInOrder(index: ResultIdIndex, ids: readonly NodeId[]): boolean {
    if (index.size !== ids.length) {
        return false;
    }

    for (let position = 0; position < ids.length; position++) {
        if (index.idOf(position) !== ids[position]) {
            return false;
        }
    }

    return true;
}

/**
 * Give each id a position: the shared index's own when it holds exactly these ids in this order,
 * else a new index where an id seen before keeps the position it has.
 * @param ids - The ids, in the order the run published them.
 * @param shared - An index to read through instead of building one, when it matches.
 * @returns The index, and each published row's position in it, or null positions when row `i`
 *   sits at position `i`.
 */
function indexIds(
    ids: readonly NodeId[],
    shared?: ResultIdIndex,
): { index: ResultIdIndex; positions: readonly number[] | null } {
    if (shared !== undefined && holdsInOrder(shared, ids)) {
        return { index: shared, positions: null };
    }

    const index = new OwnIndex();
    const positions: number[] = [];
    for (const id of ids) {
        let position = index.positions.get(id);
        if (position === undefined) {
            position = index.ids.length;
            index.positions.set(id, position);
            index.ids.push(id);
        }

        positions.push(position);
    }

    return { index, positions };
}

/**
 * A field's column, created empty when the table has none yet. Only while the table is filled.
 * @param table - The table.
 * @param field - The field.
 * @returns The column.
 */
function columnFor(table: ElementTable, field: string): Column {
    let column = table.columns.get(field);
    if (column === undefined) {
        column = new Array<unknown>(table.length).fill(MISSING);
        table.columns.set(field, column);
    }

    return column;
}

/**
 * Turn every column whose elements all carry a number into a `Float64Array`.
 * @param table - The filled table.
 */
function sealTable(table: ElementTable): void {
    for (const name of table.columns.keys()) {
        sealColumn(table, name);
    }
}

/**
 * Turn one column into a `Float64Array` when every element carries a number for it.
 * @param table - The table.
 * @param name - The field.
 */
function sealColumn(table: ElementTable, name: string): void {
    const column = table.columns.get(name);
    if (Array.isArray(column) && column.every((value): value is number => typeof value === "number")) {
        table.columns.set(name, Float64Array.from(column));
    }
}

/**
 * One field's column, filling the pending ranks first when it is one of them.
 * @param table - The table.
 * @param field - The field.
 * @returns The column, or undefined when no element carries the field.
 */
function columnOf(table: ElementTable, field: string): Column | undefined {
    const pending = table.pendingRanks;
    if (pending !== null && (field === "rank" || (field === "percentile" && pending.percentile))) {
        fillPendingRanks(table, pending.field, pending.percentile);
    }

    return table.columns.get(field);
}

/**
 * One element's value for one field.
 * @param table - The table.
 * @param field - The field.
 * @param position - The element's position.
 * @returns The value, or undefined when it carries none.
 */
function valueAt(table: ElementTable, field: string, position: number): unknown {
    const value = columnOf(table, field)?.[position];
    return value === MISSING ? undefined : value;
}

/**
 * Where a table holds an element, trying the id's other spelling when the first finds nothing.
 * @param table - The table.
 * @param id - The element's id.
 * @returns The element's position, or undefined when the table holds no such id.
 */
function heldPositionOf(table: ElementTable, id: NodeId): number | undefined {
    const held = (at: number): boolean => at >= 0 && at < table.length;
    const position = table.index.indexOf(id);
    if (held(position)) {
        return position;
    }

    // An integer id may be written either way: `"34"` finds node `34`, `17` finds edge `"17"`.
    const other = otherIdSpelling(id);
    const otherPosition = other === undefined ? -1 : table.index.indexOf(other);
    return held(otherPosition) ? otherPosition : undefined;
}

/**
 * One element's fields, built from the columns.
 * @param table - The table.
 * @param id - The element's id.
 * @returns A frozen record, or undefined when the table holds no such id.
 */
function recordOf(table: ElementTable, id: NodeId): Readonly<Record<string, unknown>> | undefined {
    const position = heldPositionOf(table, id);
    if (position === undefined) {
        return undefined;
    }

    const pending = table.pendingRanks;
    // A run that published some ranks of its own has them in place among the columns: fill the
    // rest now, so the record's fields keep the order they always had.
    if (pending !== null && (table.columns.has("rank") || table.columns.has("percentile"))) {
        fillPendingRanks(table, pending.field, pending.percentile);
    }

    const record: Record<string, unknown> = {};
    for (const [name, column] of table.columns) {
        const value = column[position];
        if (value !== MISSING) {
            record[name] = value;
        }
    }

    // The ranks still pending go last, where filling them would put them, and only on an element
    // that has a place: one whose ranked value is a finite number. Reading one sorts, once.
    if (
        table.pendingRanks !== null &&
        Number.isFinite(numberOf(table.columns.get(table.pendingRanks.field)?.[position]))
    ) {
        const names = table.pendingRanks.percentile ? ["rank", "percentile"] : ["rank"];
        for (const name of names) {
            Object.defineProperty(record, name, {
                enumerable: true,
                get: (): unknown => columnOf(table, name)?.[position],
            });
        }
    }

    return Object.freeze(record);
}

/**
 * What a table's columns and orders hold, in bytes: eight per slot, typed or not.
 * @param table - The table.
 * @returns Bytes; the id index is not counted (see {@link retentionOf}).
 */
function columnBytes(table: ElementTable): number {
    let bytes = 0;
    for (const column of table.columns.values()) {
        bytes += column instanceof Float64Array ? column.byteLength : 8 * column.length;
    }

    for (const order of table.orders.values()) {
        bytes += order.byteLength;
    }

    // Ranks still to be filled are charged as if filled: the undo history charges a result once,
    // when its step is recorded, and a reader may fill them at any time after.
    const pending = table.pendingRanks;
    if (pending !== null) {
        for (const name of pending.percentile ? ["rank", "percentile"] : ["rank"]) {
            if (!table.columns.has(name)) {
                bytes += Float64Array.BYTES_PER_ELEMENT * table.length;
            }
        }
    }

    return bytes;
}

/**
 * Read one field of a table as a numeric column, without building an array of numbers.
 * @param table - The elements to read.
 * @param field - The field name.
 * @returns A source over the table's own storage.
 */
function tableColumn(table: ElementTable, field: string): NumericColumnSource {
    const column = columnOf(table, field);

    return {
        length: table.length,
        get: (position: number): number => numberOf(column?.[position]),
    };
}

/**
 * A table's field in ranking order, sorted on the first ask and kept, so the rank column and a
 * ranking read later share one sort.
 * @param table - The elements to rank.
 * @param field - The field name.
 * @returns The ranked positions, best first.
 */
function orderOf(table: ElementTable, field: string): Uint32Array {
    let order = table.orders.get(field);
    if (order === undefined) {
        const column = tableColumn(table, field);
        order = rankOrder(
            table.length,
            (position) => column.get(position),
            (position) => table.index.idOf(position),
        );
        table.orders.set(field, order);
    }

    return order;
}

/**
 * Read an unknown published value as a number.
 * @param value - The published value.
 * @returns The number, or NaN when the element carries none.
 */
function numberOf(value: unknown): number {
    return typeof value === "number" ? value : Number.NaN;
}

/**
 * Tell whether a published value can be a group, a level or a category key.
 * @param value - The published value.
 * @returns True when it is a string or a number.
 */
function isGroupKey(value: unknown): value is string | number {
    return typeof value === "string" || typeof value === "number";
}

/**
 * Tell whether a field carries numbers.
 * @param field - The field descriptor.
 * @returns True when its values can be read as a column.
 */
function isNumericField(field: FieldDescriptor): boolean {
    return field.type === "number" || field.type === "integer";
}

// ---------------------------------------------------------------------------------------------
// Filling in what the shape declares
// ---------------------------------------------------------------------------------------------

/**
 * Publish a graph-level field the algorithm did not publish itself.
 * @param graph - The graph half, still mutable.
 * @param field - The field name.
 * @param value - What to publish.
 */
function fillGraph(graph: Record<string, unknown>, field: string, value: unknown): void {
    if (graph[field] === undefined) {
        graph[field] = value;
    }
}

/**
 * Publish an element-level field the algorithm did not publish itself.
 * @param table - The table, still being filled.
 * @param field - The field name.
 * @param position - The element's position.
 * @param value - What to publish.
 */
function fillElement(table: ElementTable, field: string, position: number, value: unknown): void {
    const column = columnFor(table, field) as unknown[];
    if (column[position] === MISSING || column[position] === undefined) {
        column[position] = value;
    }
}

/**
 * Count how many elements each key was seen on.
 * @param table - The elements to walk.
 * @param field - The field holding the key.
 * @returns The counts by key.
 */
function countByKey(table: ElementTable, field: string): Map<string | number, number> {
    const counts = new Map<string | number, number>();

    for (let position = 0; position < table.length; position++) {
        const key = valueAt(table, field, position);
        if (isGroupKey(key)) {
            counts.set(key, (counts.get(key) ?? 0) + 1);
        }
    }

    return counts;
}

/**
 * Turn key counts into the `sizes` table, largest first.
 * @param counts - The counts by key.
 * @returns The rows.
 */
function sizeRows(counts: ReadonlyMap<string | number, number>): readonly ResultSizeRow[] {
    const rows: ResultSizeRow[] = [...counts.entries()].map(([group, size]) => ({ group, size }));
    rows.sort((left, right) => right.size - left.size || compareGroupKeys(left.group, right.group));

    return Object.freeze(rows.map((row) => Object.freeze(row)));
}

/**
 * Read how a field declares its values were scaled.
 * @param fields - The fields the run published.
 * @param name - The field to ask about.
 * @returns The declared normalization, or "none" when the field declares none the element knows.
 */
function declaredNormalization(fields: readonly FieldDescriptor[], name: string): Normalization {
    const declared = fields.find((field) => field.name === name)?.normalization;

    return isNormalization(declared) ? declared : "none";
}

/**
 * Leave every ranked element's rank, and optionally its percentile, to be filled on first read.
 * A run that published every one of them already leaves nothing to fill.
 * @param table - The table, still being filled.
 * @param field - The field ranked on.
 * @param percentile - Whether to fill the percentile too.
 */
function deferRanks(table: ElementTable, field: string, percentile: boolean): void {
    const complete = (name: string): boolean => {
        const column = table.columns.get(name);
        return column?.every((value) => value !== MISSING && value !== undefined) ?? false;
    };

    if (!complete("rank") || (percentile && !complete("percentile"))) {
        table.pendingRanks = { field, percentile };
    }
}

/**
 * Give every ranked element its rank, and optionally its percentile, where it has none.
 * @param table - The sealed table.
 * @param field - The field ranked on.
 * @param percentile - Whether to fill the percentile too.
 */
function fillPendingRanks(table: ElementTable, field: string, percentile: boolean): void {
    rankFillCounters.fills++;
    table.pendingRanks = null;
    // Numbered without ordering the elements: only a ranking read later needs their order. The
    // ranked column is found once, not once per element (issue #11868).
    const values = table.columns.get(field);
    const { ranks, measured } = ranksOf(table.length, (position) => numberOf(values?.[position]));
    const fill = (name: string, of: (rank: number) => number): void => {
        const column = table.columns.get(name);
        // Sealed full of the run's own numbers: it has no place left to fill.
        if (column instanceof Float64Array) {
            return;
        }
        // None of its own and every element ranked: written whole, with no slot per element to seal
        // (issue #11868: a PageRank at 100,000 nodes built, filled and sealed two such columns).
        if (column === undefined && measured === table.length) {
            // A plain loop: a typed array's `from` with a mapping function walks an iterator.
            const whole = new Float64Array(ranks.length);
            for (let position = 0; position < ranks.length; position++) {
                whole[position] = of(ranks[position] ?? 0);
            }
            table.columns.set(name, whole);
            return;
        }
        ranks.forEach((rank, position) => {
            if (rank !== 0) {
                fillElement(table, name, position, of(rank));
            }
        });
        sealColumn(table, name);
    };

    fill("rank", (rank) => rank);
    if (percentile) {
        fill("percentile", (rank) => (measured - rank + 1) / measured);
    }
}

/**
 * How often a result filled its pending rank and percentile columns, for tests that count the work.
 * @internal
 */
export const rankFillCounters = { fills: 0 };

/** What a walk of a rank or percentile column would see: see {@link pendingRankFigures}. */
export interface RankFigures {
    /** How many elements the result's half holds. */
    readonly length: number;
    readonly present: number;
    readonly types: readonly ("integer" | "number")[];
    readonly distinct: readonly number[] | null;
    readonly min: number;
    readonly max: number;
    readonly samples: readonly number[];
}

/**
 * The figures of a pending rank or percentile column, read from the ranked values without filling
 * it: describing a run's columns filled both only to describe them, a sort of every element (about
 * 15 ms of the PageRank click at 100,000 nodes, issue #11868). A rank is one more than how many
 * values beat the element's, so it is known for the few values the figures name.
 * @param table - The table.
 * @param name - "rank" or "percentile".
 * @returns The figures, or undefined when the column is not pending or holds ranks of its own.
 */
function rankFigures(table: ElementTable, name: string): RankFigures | undefined {
    const pending = table.pendingRanks;
    if (
        pending === null ||
        table.columns.has(name) ||
        !(name === "rank" || (name === "percentile" && pending.percentile))
    ) {
        return undefined;
    }
    const seen = rankedWalk(table, pending);
    const { measured, counts } = seen;
    const beaten = (asked: readonly number[]): number[] =>
        asked.map((each) => {
            let beat = 0;
            for (const [value, count] of counts ?? []) {
                beat += value > each ? count : 0;
            }
            return beat;
        });
    const of =
        name === "rank" ? (rank: number): number => rank : (rank: number): number => (measured - rank + 1) / measured;
    const lastRank = measured - seen.atLowest + 1;
    return {
        length: table.length,
        present: measured,
        types: name === "rank" || lastRank === 1 ? ["integer"] : ["integer", "number"],
        distinct: counts === null ? null : beaten([...counts.keys()]).map((beat) => of(beat + 1)),
        min: Math.min(of(1), of(lastRank)),
        max: Math.max(of(1), of(lastRank)),
        samples: seen.samplesBeaten.map((beat) => of(beat + 1)),
    };
}

/** What one walk of a table's ranked values saw ({@link rankedValues}). */
interface RankedWalk {
    readonly measured: number;
    readonly atLowest: number;
    readonly samplesBeaten: readonly number[];
    readonly counts: ReadonlyMap<number, number> | null;
}

/** Each pending table's walk of its ranked values, kept while the ranks stay pending. */
const rankedWalks = new WeakMap<ElementTable, { pending: object; seen: RankedWalk }>();

/**
 * Walks of a table's ranked values ({@link rankedValues}), for a test that counts them.
 * @internal
 */
export const rankedValueWalks = { walks: 0 };

/**
 * The table's ranked values walked once for its pending rank and percentile columns both: a run's
 * columns described at 100,000 nodes walked them four times (issue #11868).
 * @param table - The table.
 * @param pending - Its pending ranks.
 * @returns What the walk saw.
 */
function rankedWalk(table: ElementTable, pending: NonNullable<ElementTable["pendingRanks"]>): RankedWalk {
    const kept = rankedWalks.get(table);
    if (kept?.pending === pending) {
        return kept.seen;
    }
    const values = table.columns.get(pending.field);
    const seen = rankedValues(table.length, (position) => numberOf(values?.[position]));
    rankedWalks.set(table, { pending, seen });
    return seen;
}

/**
 * One walk of the ranked values: how many are measured, how many share the lowest, how many beat
 * each of the first few, and how many carry each distinct value while there are few enough to count.
 * @param length - How many positions there are.
 * @param valueAt - The value at a position.
 * @returns What the walk saw.
 */
function rankedValues(length: number, valueAt: (position: number) => number): RankedWalk {
    rankedValueWalks.walks++;
    let measured = 0;
    let lowest = Number.POSITIVE_INFINITY;
    let atLowest = 0;
    let counts: Map<number, number> | null = new Map();
    const samples: number[] = [];
    const samplesBeaten: number[] = [];
    for (let position = 0; position < length; position++) {
        const value = valueAt(position);
        if (!Number.isFinite(value)) {
            continue;
        }
        measured++;
        if (value <= lowest) {
            atLowest = value === lowest ? atLowest + 1 : 1;
            lowest = value;
        }
        tallySamples(samples, samplesBeaten, value);
        counts?.set(value, (counts.get(value) ?? 0) + 1);
        if (counts !== null && counts.size > ATTRIBUTE_UNIQUE_CAP) {
            counts = null;
        }
    }
    return { measured, atLowest, samplesBeaten, counts };
}

/**
 * Count one measured value against the first few, and keep it as one while there is room. The
 * samples are the first values measured, so what beats a new one before it is among the samples
 * before it, and what beats it after is counted here as it comes.
 * @param samples - The first values measured, added to.
 * @param beaten - How many values beat each sample, by place, updated.
 * @param value - The value.
 */
function tallySamples(samples: number[], beaten: number[], value: number): void {
    samples.forEach((sample, at) => {
        beaten[at] = (beaten[at] ?? 0) + (value > sample ? 1 : 0);
    });
    if (samples.length < ATTRIBUTE_SAMPLE_CAP) {
        beaten.push(samples.filter((sample) => sample > value).length);
        samples.push(value);
    }
}

/**
 * The figures of a result's rank or percentile column while it is still pending, without filling
 * it ({@link rankFigures}).
 * @param result - The result.
 * @param half - Nodes or edges.
 * @param field - The field.
 * @returns The figures, or undefined when the field is not a pending rank column.
 */
export function pendingRankFigures(result: RunResult, half: "node" | "edge", field: string): RankFigures | undefined {
    return result instanceof Result ? result.pendingRankFigures(half, field) : undefined;
}

/**
 * Fill in what a metric shape declares: a place for every element, and the range for the graph.
 *
 * The range is published only when something was measured. A `min` of 0 over a run that measured
 * nothing is a number a reader would go looking for in their own data and never find.
 * @param table - The measured elements.
 * @param graph - The graph half, still mutable.
 * @param fields - The fields the run published, read for the value field's declared scaling.
 */
function fillMetric(table: ElementTable, graph: Record<string, unknown>, fields: readonly FieldDescriptor[]): void {
    const { statistics } = analyzeColumn(tableColumn(table, "value"));

    deferRanks(table, "value", true);

    if (statistics.measured > 0) {
        fillGraph(graph, "min", statistics.min);
        fillGraph(graph, "max", statistics.max);
        fillGraph(graph, "median", statistics.median);
        fillGraph(graph, "mean", statistics.mean);
    }

    fillGraph(graph, "measured", statistics.measured);
    fillGraph(graph, "tiedAtMin", statistics.tiedAtMin);
    fillGraph(graph, "normalization", declaredNormalization(fields, "value"));
}

/**
 * Fill in what a grouping shape declares: the size of each element's group, and the group table.
 * @param table - The grouped elements.
 * @param graph - The graph half, still mutable.
 * @param keyField - The per-element field holding the group, which is "group" or "level".
 * @param sizeField - The per-element field holding its size.
 * @param countField - The graph-level field holding how many groups there are.
 */
function fillGrouping(
    table: ElementTable,
    graph: Record<string, unknown>,
    keyField: string,
    sizeField: string,
    countField: string,
): void {
    const counts = countByKey(table, keyField);

    for (let position = 0; position < table.length; position++) {
        const key = valueAt(table, keyField, position);
        if (isGroupKey(key)) {
            fillElement(table, sizeField, position, counts.get(key));
        }
    }

    fillGraph(graph, countField, counts.size);
    fillGraph(graph, "sizes", sizeRows(counts));
}

/**
 * Fill in what a category shape declares: a place for every element, and the category table.
 * @param table - The sorted elements.
 * @param graph - The graph half, still mutable.
 */
function fillCategories(table: ElementTable, graph: Record<string, unknown>): void {
    deferRanks(table, "score", false);

    const rows: ResultCategoryRow[] = [...countByKey(table, "category").entries()].map(([category, count]) => ({
        category: String(category),
        count,
    }));
    rows.sort((left, right) => right.count - left.count || compareGroupKeys(left.category, right.category));

    fillGraph(graph, "categories", Object.freeze(rows.map((row) => Object.freeze(row))));
}

/**
 * Count the elements a boolean field is true for.
 * @param table - The elements to walk.
 * @param field - The boolean field.
 * @returns How many carry true.
 */
function countTrue(table: ElementTable, field: string): number {
    let total = 0;

    for (let position = 0; position < table.length; position++) {
        if (valueAt(table, field, position) === true) {
            total++;
        }
    }

    return total;
}

/**
 * Count the elements that carry a field at all.
 * @param table - The elements to walk.
 * @param field - The field to look for.
 * @returns How many carry a value for it.
 */
function countDefined(table: ElementTable, field: string): number {
    let total = 0;

    for (let position = 0; position < table.length; position++) {
        if (valueAt(table, field, position) !== undefined) {
            total++;
        }
    }

    return total;
}

/**
 * Fill in every field the result's shape declares and the algorithm left to the element.
 * @param shape - The result's shape.
 * @param nodes - The published nodes.
 * @param edges - The published edges.
 * @param graph - The graph half, still mutable.
 * @param fields - The fields the run published.
 */
function fillShapeFields(
    shape: ResultShape,
    nodes: ElementTable,
    edges: ElementTable,
    graph: Record<string, unknown>,
    fields: readonly FieldDescriptor[],
): void {
    switch (shape) {
        case "node-metric":
            fillMetric(nodes, graph, fields);
            break;
        case "edge-metric":
            fillMetric(edges, graph, fields);
            break;
        case "community":
            fillGrouping(nodes, graph, "group", "groupSize", "groupCount");
            break;
        case "layered-grouping":
            fillGrouping(nodes, graph, "level", "levelSize", "levelCount");
            break;
        case "category-table":
            fillCategories(nodes, graph);
            break;
        case "path":
            fillGraph(graph, "length", countTrue(nodes, "onPath"));
            fillGraph(graph, "hops", countTrue(edges, "onPath"));
            break;
        case "node-set":
            fillGraph(graph, "count", countTrue(nodes, "in"));
            break;
        case "edge-set":
            fillGraph(graph, "count", countTrue(edges, "in"));
            break;
        // A pair list, a temporal series and a bag of facts publish tables and scalars the
        // algorithm computed and the element cannot infer. There is nothing to fill.
        case "pair-list":
        case "temporal":
        case "fact":
        default:
            break;
    }
}

// ---------------------------------------------------------------------------------------------
// Summaries
// ---------------------------------------------------------------------------------------------

/**
 * The numeric field a shape's summary describes.
 *
 * A summary carries one range, so a shape that measures something says which of its fields that
 * is. A shape that measures no number -- a path, a set, a partition, a bag of facts -- has no
 * range, and its summary says so with nulls rather than with zeros.
 * @param shape - The result's shape.
 * @returns The field name, or null when the shape measures no number.
 */
function summaryValueField(shape: ResultShape): string | null {
    switch (shape) {
        case "node-metric":
        case "edge-metric":
            return "value";
        case "category-table":
            return "score";
        case "layered-grouping":
            return "level";
        case "community":
        case "path":
        case "node-set":
        case "edge-set":
        case "pair-list":
        case "temporal":
        case "fact":
        default:
            return null;
    }
}

/**
 * Read the `sizes` or `categories` table a result published as summary groups.
 * @param value - The published table.
 * @param limit - How many rows a summary may carry.
 * @param named - Whether each group gets its rank, which a partition into
 *   groups does and a table of levels or of named categories does not.
 * @returns The groups, bounded, and how many the whole table holds, or undefined when the value is
 *   not a table this can read.
 */
function toSummaryGroups(
    value: unknown,
    limit: number,
    named: boolean,
): { readonly groups: readonly SummaryGroup[]; readonly groupCount: number } | undefined {
    if (!Array.isArray(value)) {
        return undefined;
    }

    const groups: SummaryGroup[] = [];
    let groupCount = 0;

    const rows: readonly unknown[] = value;
    for (const row of rows) {
        if (typeof row !== "object" || row === null) {
            continue;
        }

        const record = row as Record<string, unknown>;
        const group = record.group ?? record.category;
        const size = record.size ?? record.count;
        if (isGroupKey(group) && typeof size === "number") {
            groupCount++;
            if (groups.length < limit) {
                const rank = groupCount;
                groups.push(Object.freeze(named ? { group, size, rank } : { group, size }));
            }
        }
    }

    return { groups: Object.freeze(groups), groupCount };
}

// ---------------------------------------------------------------------------------------------
// The result
// ---------------------------------------------------------------------------------------------

/**
 * What a run produced, with the statistics already computed.
 *
 * Build one with {@link createRunResult} rather than with `new`: the factory is what fills in the
 * fields the shape declares before the object is frozen, and a result built around a half-filled
 * record would publish a contract it does not keep.
 */
class Result implements RunResult {
    readonly runId: RunId;
    readonly shape: ResultShape;
    readonly fields: readonly FieldDescriptor[];
    readonly measured: { readonly nodes: number; readonly edges: number };
    readonly graph: Readonly<Record<string, unknown>>;

    readonly #init: RunResultInit;
    readonly #nodes: ElementTable;
    readonly #edges: ElementTable;
    readonly #caveats: Caveats;
    readonly #durationMs: number;
    readonly #labelOf: (id: NodeId) => string | undefined;
    readonly #reading: ResultReadingGenerator;
    readonly #columns = new Map<string, AnalyzedColumn>();
    readonly #tops = new Map<string, TopRanking>();
    #summary: ResultSummary | undefined;
    #readingFact: CodedFact<ReadingCode> | undefined;

    /**
     * Build a result around storage that has already been filled and frozen.
     * @param init - What the run published.
     * @param nodes - The published nodes.
     * @param edges - The published edges.
     * @param graph - The graph half, frozen.
     */
    constructor(
        init: RunResultInit,
        nodes: ElementTable,
        edges: ElementTable,
        graph: Readonly<Record<string, unknown>>,
    ) {
        this.#init = init;
        this.runId = init.runId;
        this.shape = init.shape;
        // An algorithm declares its fields before any run exists, as "results.$.value"; the
        // result a consumer reads names its own run, the path a layer selects on.
        this.fields = Object.freeze(
            init.fields.map((field) => ({ ...field, path: bindResultPath(field.path, init.runId) })),
        );
        this.measured = Object.freeze({ nodes: init.measured.nodes, edges: init.measured.edges });
        this.graph = graph;
        this.#nodes = nodes;
        this.#edges = edges;
        this.#caveats = init.caveats;
        this.#durationMs = init.durationMs;
        this.#labelOf = init.labelOf ?? ((): undefined => undefined);
        // The element's own generator unless a host supplied one. It used to be left undefined,
        // which made `reading()` throw on every run of the shipped element: a published verb that
        // could not be called. A host that wants different words still supplies its own.
        this.#reading = init.reading ?? englishReading;
    }

    /**
     * One node's fields.
     * @param id - The node id.
     * @returns The fields, or undefined when the run produced nothing for that node.
     */
    node(id: NodeId): Readonly<Record<string, unknown>> | undefined {
        return recordOf(this.#nodes, id);
    }

    /**
     * One edge's fields.
     * @param id - The edge id.
     * @returns The fields, or undefined when the run produced nothing for that edge.
     */
    edge(id: EdgeId): Readonly<Record<string, unknown>> | undefined {
        return recordOf(this.#edges, id);
    }

    /**
     * One numeric field as a column.
     *
     * The view reads straight through to the result's own storage and its four figures were
     * computed on the first call, so a histogram, a color ramp's domain and a summary all walk
     * one column rather than three copies of it.
     * @param field - The field name.
     * @returns A view over the values, without an object per element.
     * @throws A GraphtyError coded E_UNKNOWN_ATTRIBUTE when the run published no such field, or
     *   E_BAD_COMMAND when the field is not a number published per element.
     */
    column(field: string): NumericColumnView {
        return this.#analyze(field).view;
    }

    /**
     * The element at each position of {@link Result.column}'s view of one field.
     * @param field - The field name.
     * @returns The ids, in column order.
     * @throws A GraphtyError coded E_UNKNOWN_ATTRIBUTE when the run published no such field.
     */
    ids(field: string): readonly NodeId[] {
        return this.elementIds(this.#descriptorFor(field).kind === "edge" ? "edge" : "node");
    }

    /**
     * The highest-ranked elements on one field.
     *
     * Elements with equal values share a rank and come back in printed-id order, so the top of a
     * ranking does not reshuffle between two runs that measured the same thing.
     * @param field - The field to rank on.
     * @param limit - How many entries to return; the whole ranking when absent.
     * @returns The entries, best first.
     * @throws A GraphtyError coded E_OPTION_RANGE when the limit is not a whole number of
     *   entries, E_UNKNOWN_ATTRIBUTE when the run published no such field, or E_BAD_COMMAND when
     *   the field is not a number published per element.
     */
    ranking(field: string, limit?: number): readonly RankingEntry[] {
        if (limit !== undefined) {
            this.#checkLimit(limit, "limit");
        }

        const table = this.#tableFor(field);
        const column = tableColumn(table, field);
        const valueOf = (position: number): number => column.get(position);
        const idOf = (position: number): NodeId => table.index.idOf(position);
        // A few of the best, with no ranking kept yet, rank only as far as the few reach.
        if (limit !== undefined && limit < table.length && !table.orders.has(field)) {
            const head = rankOrderHead(table.length, limit, valueOf, idOf);
            return rankedPrefix(head.order, limit, valueOf, idOf, head.measured);
        }
        const order = orderOf(table, field);

        return rankedPrefix(order, limit ?? order.length, valueOf, idOf);
    }

    /**
     * The top `n` elements on one field, cut only between tie groups: a group of equal values is
     * taken whole, and only when all of it fits inside `n`. Kept per field and `n`, because a
     * top selector asks once per element it paints.
     * @param field - The field to rank on.
     * @param n - The most elements the top may hold.
     * @returns The elements taken, and the tie group left out when there was one.
     * @throws A GraphtyError coded E_OPTION_RANGE when n is not a whole number of entries,
     *   E_UNKNOWN_ATTRIBUTE when the run published no such field, or E_BAD_COMMAND when the
     *   field is not a number published per element.
     */
    top(field: string, n: number): TopRanking {
        const key = `${String(n)}:${field}`;
        const cached = this.#tops.get(key);
        if (cached !== undefined) {
            return cached;
        }

        const limit = this.#checkLimit(n, "n");
        const table = this.#tableFor(field);
        const order = orderOf(table, field);
        const column = tableColumn(table, field);
        // Only the entries the cut can reach: up to n, and on through the tie group n falls in.
        let end = Math.min(limit, order.length);
        if (end < order.length) {
            const tied = column.get(order[end]);
            while (end < order.length && column.get(order[end]) === tied) {
                end++;
            }
        }

        const top = topOfRanking(
            rankedPrefix(
                order,
                end,
                (position) => column.get(position),
                (position) => table.index.idOf(position),
            ),
            limit,
        );
        this.#tops.set(key, top);
        retainedChanged();

        return top;
    }

    /**
     * Refuse a count of entries that is not a whole number.
     * @param limit - The count.
     * @param option - What the caller called it, for the refusal.
     * @returns The count.
     * @throws A GraphtyError coded E_OPTION_RANGE when it is not a whole number of entries.
     */
    #checkLimit(limit: number, option: string): number {
        if (!Number.isInteger(limit) || limit < 0) {
            throw new GraphtyError({
                code: "E_OPTION_RANGE",
                source: "run",
                message: `A ranking limit is a whole number of entries, not ${String(limit)}.`,
                details: { option, value: limit, min: 0 },
                target: { kind: "run", id: this.runId },
            });
        }

        return limit;
    }

    /**
     * The distribution of one numeric field.
     *
     * Whether the field counts things is read off its own descriptor rather than passed in, so a
     * count metric gets whole-number band edges without the caller knowing that it should.
     * @param field - The field to bin.
     * @param options - How to cut the bins.
     * @returns The distribution, carrying the scale that was applied as well as the bars.
     * @throws A GraphtyError coded E_OPTION_RANGE when the bin count is outside the permitted
     *   range, E_UNKNOWN_ATTRIBUTE when the run published no such field, or E_BAD_COMMAND when
     *   the field is not a number published per element.
     */
    histogram(field: string, options?: HistogramOptions): Histogram {
        const descriptor = this.#descriptorFor(field);
        const table = descriptor.kind === "edge" ? this.#edges : this.#nodes;

        return buildHistogram(tableColumn(table, field), {
            ...options,
            integerValued: descriptor.type === "integer",
        });
    }

    /**
     * The distribution of the group sizes, read from the full `sizes` table.
     * @param options - How to cut the bins.
     * @returns The distribution, one count per group.
     * @throws A GraphtyError coded E_BAD_COMMAND when the result publishes no `sizes` table, or
     *   E_OPTION_RANGE when the bin count is outside the permitted range.
     */
    groupSizes(options?: HistogramOptions): Histogram {
        const { sizes } = this.graph;
        if (!Array.isArray(sizes)) {
            throw new GraphtyError({
                code: "E_BAD_COMMAND",
                message: `Run "${this.runId}" is a ${this.shape} result, which publishes no groups to count.`,
                source: "run",
                details: { runId: this.runId, shape: this.shape },
            });
        }

        const values = (sizes as readonly { readonly size?: unknown }[]).map((row) =>
            typeof row.size === "number" ? row.size : Number.NaN,
        );

        return buildHistogram(arrayColumn(values), { ...options, integerValued: true });
    }

    /**
     * The bounded form of this result.
     *
     * Everything on it is either a single figure or a list the element cut to a fixed length, so
     * the object is the same size for a graph of a hundred nodes and a graph of a million.
     * @returns The summary.
     */
    summary(): ResultSummary {
        this.#summary ??= this.#buildSummary();

        return this.#summary;
    }

    groupRanks(): ReadonlyMap<string, number> | undefined {
        const { sizes } = this.graph;
        if (this.shape !== "community" || !Array.isArray(sizes)) {
            return undefined;
        }

        // `sizes` is largest first, ties broken as the summary and the legend break them.
        this.#groupRanks ??= new Map(
            (sizes as readonly { readonly group: unknown }[]).map((row, position) => [String(row.group), position + 1]),
        );
        return this.#groupRanks;
    }

    #groupRanks: ReadonlyMap<string, number> | undefined;

    groups(): readonly SummaryGroup[] | undefined {
        if (this.shape !== "community") {
            return undefined;
        }
        this.#groups ??= toSummaryGroups(this.graph.sizes, Number.POSITIVE_INFINITY, true)?.groups;
        return this.#groups;
    }

    #groups: readonly SummaryGroup[] | undefined;

    /**
     * What this result means, in one sentence of plain language.
     * @param options - The locale and how technical to be.
     * @returns The sentence.
     */
    reading(options?: ReadingOptions): string {
        return this.#reading(this, options ?? {});
    }

    /**
     * What this result means, as a code and the figures it is about.
     * @returns The fact.
     */
    readingFact(): CodedFact<ReadingCode> {
        if (this.#readingFact === undefined) {
            const { code, params } = readingFactOf(this);
            this.#readingFact = Object.freeze({ code, params: Object.freeze(params) });
        }

        return this.#readingFact;
    }

    /**
     * Which band of its interpretation scale a graph-level field's value falls in.
     * @param field - The graph-level field, such as "modularity".
     * @returns The band, or undefined when the field has no interpretation or no finite value.
     */
    band(field: string): FieldBand | undefined {
        const value = this.graph[field];
        const interpretation = this.fields.find(
            (candidate) => candidate.name === field && candidate.kind === "graph",
        )?.interpretation;

        if (interpretation === undefined || typeof value !== "number" || !Number.isFinite(value)) {
            return undefined;
        }

        return interpretation.bands.find(
            (band) =>
                (band.above === undefined || value > band.above) &&
                (band.atLeast === undefined || value >= band.atLeast),
        );
    }

    /**
     * The result as tab-separated text at full stored precision.
     * @returns The text.
     */
    toTsv(): string {
        const cell = (value: unknown): string => {
            if (value === undefined || value === null) {
                return "";
            }
            const text =
                typeof value === "string" || typeof value === "number" || typeof value === "boolean"
                    ? String(value)
                    : JSON.stringify(value);
            return text.replaceAll(/[\t\r\n]/g, " ");
        };
        const perElement = (kind: "node" | "edge"): string[] =>
            this.fields.filter((field) => field.kind === kind && field.type !== "table").map((field) => field.name);
        const halves = (["node", "edge"] as const)
            .map((kind) => ({ kind, names: perElement(kind) }))
            .filter((half) => half.names.length > 0);
        if (halves.length === 0) {
            const names = this.fields
                .filter((field) => field.kind === "graph" && field.type !== "table")
                .map((field) => field.name);
            return [names.join("\t"), names.map((name) => cell(this.graph[name])).join("\t")].join("\n");
        }

        const names = [...new Set(halves.flatMap((half) => half.names))];
        const both = halves.length > 1;
        const lines = [[...(both ? ["kind"] : []), "id", ...names].join("\t")];
        for (const { kind } of halves) {
            for (const id of this.elementIds(kind)) {
                const record = recordOf(kind === "node" ? this.#nodes : this.#edges, id) ?? {};
                lines.push([...(both ? [kind] : []), cell(id), ...names.map((name) => cell(record[name]))].join("\t"));
            }
        }

        return lines.join("\n");
    }

    /**
     * The ids of the elements the result picks out.
     * @returns The ids.
     */
    memberIds(): readonly NodeId[] {
        const flagged = (table: ElementTable, field: string): NodeId[] => {
            const ids: NodeId[] = [];
            for (let position = 0; position < table.length; position++) {
                if (valueAt(table, field, position) === true) {
                    ids.push(table.index.idOf(position));
                }
            }
            return ids;
        };
        switch (this.shape) {
            case "node-set":
                return flagged(this.#nodes, "in");
            case "edge-set":
                return flagged(this.#edges, "in");
            case "path":
                return [...flagged(this.#nodes, "onPath"), ...flagged(this.#edges, "onPath")];
            default:
                return [...this.elementIds("node"), ...this.elementIds("edge")];
        }
    }

    /**
     * The descriptor of one numeric per-element field, without complaining when there is none.
     *
     * A summary asks this rather than {@link Result.#descriptorFor} because a summary must not
     * throw: a run whose field list does not declare the field its shape calls primary is a
     * defect in that run, and the summary's job is to say what it can about the result rather
     * than to refuse to describe it at all.
     * @param field - The field name.
     * @returns Its descriptor, or null when the run published no numeric field under that name.
     */
    #findNumeric(field: string): FieldDescriptor | null {
        const declared = this.fields.find((candidate) => candidate.name === field && candidate.kind !== "graph");

        return declared !== undefined && isNumericField(declared) ? declared : null;
    }

    /**
     * The descriptor of one numeric field the run published per element.
     * @param field - The field name.
     * @returns Its descriptor.
     * @throws A GraphtyError naming what went wrong, with the readable fields in its details.
     */
    #descriptorFor(field: string): FieldDescriptor {
        const declared = this.fields.filter((candidate) => candidate.name === field);
        const perElement = declared.find((candidate) => candidate.kind !== "graph");
        const available = this.fields
            .filter((candidate) => candidate.kind !== "graph" && isNumericField(candidate))
            .map((candidate) => candidate.name);

        if (perElement === undefined) {
            if (declared.length > 0) {
                throw new GraphtyError({
                    code: "E_BAD_COMMAND",
                    source: "run",
                    message: `"${field}" is a graph-level field of run "${this.runId}"; read it from result.graph.`,
                    details: { field, kind: "graph", available },
                    target: { kind: "run", id: this.runId },
                });
            }

            throw new GraphtyError({
                code: "E_UNKNOWN_ATTRIBUTE",
                source: "run",
                message: `Run "${this.runId}" published no field named "${field}".`,
                details: { field, available, candidates: nearestNames(field, available) },
                target: { kind: "run", id: this.runId },
            });
        }

        if (!isNumericField(perElement)) {
            throw new GraphtyError({
                code: "E_BAD_COMMAND",
                source: "run",
                message: `"${field}" is typed "${perElement.type}", which is not a column of numbers.`,
                details: { field, type: perElement.type, available },
                target: { kind: "run", id: this.runId },
            });
        }

        return perElement;
    }

    /**
     * The half of the result a per-element field belongs to.
     * @param field - The field name.
     * @returns The nodes or the edges.
     * @throws A GraphtyError naming what went wrong.
     */
    #tableFor(field: string): ElementTable {
        return this.#descriptorFor(field).kind === "edge" ? this.#edges : this.#nodes;
    }

    /**
     * One field's column and statistics, computed on the first ask and kept.
     * @param field - The field name.
     * @returns The view and the statistics behind it.
     * @throws A GraphtyError naming what went wrong.
     */
    #analyze(field: string): AnalyzedColumn {
        const cached = this.#columns.get(field);
        if (cached !== undefined) {
            return cached;
        }

        const analyzed = analyzeColumn(tableColumn(this.#tableFor(field), field));
        this.#columns.set(field, analyzed);

        return analyzed;
    }

    /**
     * What this result retains, in bytes: its columns and every cache it has built. Its id
     * indexes are not counted; see {@link retentionOf}.
     * @returns Bytes.
     */
    get byteSize(): number {
        let bytes = columnBytes(this.#nodes) + columnBytes(this.#edges);

        for (const top of this.#tops.values()) {
            bytes += 64 * top.entries.length;
        }

        return bytes;
    }

    /**
     * This result with some node fields' values renamed and other caveats: the same ids, the same
     * other columns, and group size rows that follow the new names.
     * @param renames - For each node field, each old value's new one; a value not listed stays.
     * @param more - Facts the copy's caveats carry past this one's.
     * @returns The copy.
     */
    renumbered(renames: ReadonlyMap<string, ReadonlyMap<unknown, unknown>>, more: AddedFacts): Result {
        const from = this.#nodes;
        const nodes: ElementTable = { ...from, columns: new Map(from.columns), orders: new Map() };
        const rename = (map: ReadonlyMap<unknown, unknown>, value: unknown): unknown =>
            map.has(value) ? map.get(value) : value;
        for (const [field, map] of renames) {
            const column = from.columns.get(field);
            if (column !== undefined) {
                nodes.columns.set(
                    field,
                    Array.from(column as ArrayLike<unknown>, (value) =>
                        value === MISSING ? value : rename(map, value),
                    ),
                );
                sealColumn(nodes, field);
            }
        }
        const graph: Record<string, unknown> = { ...this.graph };
        const groups = renames.get("group");
        if (groups !== undefined && Array.isArray(graph.sizes)) {
            const rows = (graph.sizes as readonly ResultSizeRow[]).map((row) =>
                Object.freeze({ ...row, group: rename(groups, row.group) as ResultSizeRow["group"] }),
            );
            rows.sort((left, right) => right.size - left.size || compareGroupKeys(left.group, right.group));
            graph.sizes = Object.freeze(rows);
        }
        const caveats: Caveats = Object.freeze({
            ...this.#caveats,
            facts: Object.freeze([...this.#caveats.facts, ...more.facts]),
        });
        return new Result({ ...this.#init, caveats }, nodes, this.#edges, Object.freeze(graph));
    }

    /**
     * How many elements one half publishes values for: the positions {@link fieldAtPosition} reads.
     * @param half - Nodes or edges.
     * @returns The count.
     */
    elementCount(half: "node" | "edge"): number {
        return (half === "node" ? this.#nodes : this.#edges).length;
    }

    /**
     * One field's value at a position of the result's own order, read from its column without
     * finding the element by id or building its record.
     * @param half - Nodes or edges.
     * @param position - The position, below {@link elementCount}.
     * @param field - The field.
     * @returns The value, or undefined when the element carries none.
     */
    fieldAtPosition(half: "node" | "edge", position: number, field: string): unknown {
        return valueAt(half === "node" ? this.#nodes : this.#edges, field, position);
    }

    /**
     * One field's whole column in the result's own order, found once: a walk of every element
     * reads it by position with no lookup of the field per element (issue #11868).
     * @param half - Nodes or edges.
     * @param field - The field.
     * @returns The value at a position, undefined where the element carries none.
     */
    fieldReader(half: "node" | "edge", field: string): (position: number) => unknown {
        const column = columnOf(half === "node" ? this.#nodes : this.#edges, field);
        if (column === undefined) {
            return (): undefined => undefined;
        }
        return (position) => {
            const value = column[position];
            return value === MISSING ? undefined : value;
        };
    }

    /**
     * See {@link pendingRankFigures}.
     * @param half - Nodes or edges.
     * @param field - The field.
     * @returns The figures, or undefined.
     */
    pendingRankFigures(half: "node" | "edge", field: string): RankFigures | undefined {
        return rankFigures(half === "node" ? this.#nodes : this.#edges, field);
    }

    /**
     * The ids of the elements one half publishes values for, in the result's own order.
     * @param half - Nodes or edges.
     * @returns The ids.
     */
    elementIds(half: "node" | "edge"): NodeId[] {
        const table = half === "node" ? this.#nodes : this.#edges;
        const ids: NodeId[] = [];
        for (let position = 0; position < table.length; position++) {
            ids.push(table.index.idOf(position));
        }

        return ids;
    }

    /**
     * One element's value for one field, read straight from its column: what `node(id)?.[field]`
     * answers, without building the element's whole record.
     * @param half - Nodes or edges.
     * @param id - The element's id.
     * @param field - The field.
     * @returns The value, or undefined when the element carries none.
     */
    fieldValue(half: "node" | "edge", id: NodeId, field: string): unknown {
        const table = half === "node" ? this.#nodes : this.#edges;
        const position = heldPositionOf(table, id);
        return position === undefined ? undefined : valueAt(table, field, position);
    }

    /**
     * {@link fieldValue} for the element at a position of an id index: read straight from that
     * position when this half reads through the same index, with no id lookup.
     * @param half - Nodes or edges.
     * @param ids - The id index the position is in.
     * @param position - The element's position in it.
     * @param field - The field.
     * @returns The value, or undefined when the element carries none.
     */
    fieldAt(half: "node" | "edge", ids: ResultIdIndex, position: number, field: string): unknown {
        const table = half === "node" ? this.#nodes : this.#edges;
        if (table.index === ids) {
            return position >= 0 && position < table.length ? valueAt(table, field, position) : undefined;
        }

        return this.fieldValue(half, ids.idOf(position), field);
    }

    /**
     * The id indexes this result reads through, for whoever charges for them.
     * @returns One per half that holds elements.
     */
    indexes(): readonly RetainedIndex[] {
        return [this.#nodes, this.#edges]
            .filter((table) => table.length > 0)
            .map((table) => ({ index: table.index, token: table.token, bytes: indexBytes(table.index) }));
    }

    /**
     * Read the nodes through a snapshot's id index instead of this result's own, when the two hold
     * the same ids in the same order.
     * @param index - The snapshot's node id index.
     * @param token - The graph token of that snapshot.
     */
    shareNodeIndex(index: ResultIdIndex, token: number): void {
        const table = this.#nodes;
        if (table.index === index && table.token === token) {
            return;
        }

        if (table.index !== index) {
            if (index.size !== table.length) {
                return;
            }

            for (let position = 0; position < table.length; position++) {
                if (index.idOf(position) !== table.index.idOf(position)) {
                    return;
                }
            }

            table.index = index;
        }

        table.token = token;
        retainedChanged();
    }

    /**
     * Build the bounded form of this result.
     * @returns The summary.
     */
    #buildSummary(): ResultSummary {
        const declared = summaryValueField(this.shape);
        const valueField = declared === null || this.#findNumeric(declared) === null ? null : declared;
        const statistics = valueField === null ? null : this.#analyze(valueField).statistics;
        const range = statistics !== null && statistics.measured > 0 ? statistics : null;
        const top: SummaryEntry[] =
            valueField === null
                ? []
                : this.ranking(valueField, SUMMARY_TOP_LIMIT).map((entry) =>
                      Object.freeze({
                          id: entry.id,
                          label: this.#labelOf(entry.id) ?? String(entry.id),
                          value: entry.value,
                          rank: entry.rank,
                          percentile: entry.percentile,
                      }),
                  );

        const summary: ResultSummary = {
            count: this.#scopeCount(),
            measured: statistics === null ? this.#countPrimary() : statistics.measured,
            min: range === null ? null : range.min,
            max: range === null ? null : range.max,
            median: range === null ? null : range.median,
            mean: range === null ? null : range.mean,
            tiedAtMin: statistics === null ? 0 : statistics.tiedAtMin,
            normalization: this.#normalization(valueField),
            top: Object.freeze(top),
            caveats: this.#caveats,
            durationMs: this.#durationMs,
        };

        const table = this.graph.sizes ?? this.graph.categories;
        const grouped = toSummaryGroups(table, SUMMARY_GROUP_LIMIT, this.shape === "community");

        return Object.freeze(grouped === undefined ? summary : { ...summary, ...grouped });
    }

    /**
     * How many elements this result was computed over.
     *
     * A shape publishes per-element fields for nodes, for edges or for neither, and the scope a
     * summary reports is the half or halves it actually measures. A shape that publishes nothing
     * per element reports none, rather than borrowing the graph's size to look busy.
     * @returns The count.
     */
    #scopeCount(): number {
        const contract = resultShapeContract(this.shape);
        const nodes = contract.nodeFields.length > 0 ? this.measured.nodes : 0;
        const edges = contract.edgeFields.length > 0 ? this.measured.edges : 0;

        return nodes + edges;
    }

    /**
     * How many elements carry the shape's primary field, for a shape that measures no number.
     * @returns The count.
     */
    #countPrimary(): number {
        const contract = resultShapeContract(this.shape);
        const { primaryField } = contract;
        if (primaryField === null) {
            return 0;
        }

        const nodes = contract.nodeFields.includes(primaryField) ? countDefined(this.#nodes, primaryField) : 0;
        const edges = contract.edgeFields.includes(primaryField) ? countDefined(this.#edges, primaryField) : 0;

        return nodes + edges;
    }

    /**
     * How this result's values were scaled.
     * @param valueField - The field a summary describes, or null when the shape measures no
     *   number.
     * @returns The normalization the run published, the one its field declares, or "none".
     */
    #normalization(valueField: string | null): Normalization {
        const published = this.graph.normalization;
        if (isNormalization(published)) {
            return published;
        }

        return valueField === null ? "none" : declaredNormalization(this.fields, valueField);
    }
}

/**
 * Build the result a run publishes.
 *
 * Every field the result's shape declares and the algorithm did not publish is filled in here,
 * once, before the object is frozen -- the per-element `rank` and `percentile`, a metric's
 * graph-level range, a partition's group sizes, a set's count. An algorithm that published its
 * own value for any of them keeps it, so a weighted `cost` or a measured `modularity` is never
 * replaced by an inference.
 * @param init - What the run published, and what qualifies it.
 * @returns The result, immutable.
 */
export function createRunResult(init: RunResultInit): RunResult {
    const nodes = buildTable(init.nodes, init.snapshotIds);
    const edges = buildTable(init.edges, init.snapshotEdgeIds);
    const graph: Record<string, unknown> = { ...init.graph };

    fillShapeFields(init.shape, nodes, edges, graph, init.fields);
    sealTable(nodes);
    sealTable(edges);

    return new Result(init, nodes, edges, Object.freeze(graph));
}

/** One id index a result reads through, as the undo history charges for it. */
interface RetainedIndex {
    /** The index object: charged once however many results share it. */
    readonly index: object;
    /** The graph token of the snapshot it belongs to, or null when the result owns it. */
    readonly token: number | null;
    /** What it costs, estimated. */
    readonly bytes: number;
}

/**
 * What a result retains: its columns and caches, and the id indexes it reads through. The
 * indexes are apart because whether one costs anything depends on what else is alive: one shared
 * with the resident snapshot costs nothing extra (design/undo/undo-design.md section 7).
 * @param result - The result; one this module did not build retains nothing it can see.
 * @returns The bytes and the indexes.
 */
export function retentionOf(result: RunResult): { readonly bytes: number; readonly indexes: readonly RetainedIndex[] } {
    return result instanceof Result ? { bytes: result.byteSize, indexes: result.indexes() } : { bytes: 0, indexes: [] };
}

/**
 * The ids of the elements one half of a result publishes values for.
 * @param result - The result; one this module did not build publishes none it can list.
 * @param half - Nodes or edges.
 * @returns The ids.
 */
export function elementIdsOf(result: RunResult, half: "node" | "edge"): readonly NodeId[] {
    return result instanceof Result ? result.elementIds(half) : [];
}

/**
 * One field of one half of a result, read by position in the result's own order: how many
 * elements it holds and each one's value, with no record built per element. A result this module
 * did not build holds none it can read this way.
 * @param result - The result.
 * @param half - Nodes or edges.
 * @param field - The field.
 * @returns The count, and the value at a position.
 */
export function resultFieldColumn(
    result: RunResult,
    half: "node" | "edge",
    field: string,
): { readonly length: number; readonly at: (position: number) => unknown } {
    if (!(result instanceof Result)) {
        return { length: 0, at: (): undefined => undefined };
    }

    return { length: result.elementCount(half), at: result.fieldReader(half, field) };
}

/**
 * One element's value for one field of a result, without building the element's record (a style
 * layer reads one field per element, and a record per read cost about 300 ms over 10,000 nodes).
 * @param result - The result.
 * @param half - Nodes or edges.
 * @param id - The element's id.
 * @param field - The field.
 * @returns The value, or undefined when the element carries none.
 */
export function resultFieldOf(result: RunResult, half: "node" | "edge", id: NodeId, field: string): unknown {
    if (result instanceof Result) {
        return result.fieldValue(half, id, field);
    }

    return (half === "node" ? result.node(id) : result.edge(String(id)))?.[field];
}

/**
 * {@link resultFieldOf} for the element at a position of an id index (a snapshot's node ids, or
 * {@link snapshotEdgeIds}): a result that reads through that same index answers with no id lookup.
 * @param result - The result.
 * @param half - Nodes or edges.
 * @param ids - The id index.
 * @param position - The element's position in it.
 * @param field - The field.
 * @returns The value, or undefined when the element carries none.
 */
export function resultFieldAt(
    result: RunResult,
    half: "node" | "edge",
    ids: ResultIdIndex,
    position: number,
    field: string,
): unknown {
    if (result instanceof Result) {
        return result.fieldAt(half, ids, position, field);
    }

    return resultFieldOf(result, half, ids.idOf(position), field);
}

/** Each snapshot's edge id index, one object per snapshot so a reader can tell a result shares it. */
const edgeIdIndexes = new WeakMap<GraphSnapshot, ResultIdIndex>();

/**
 * A snapshot's edge ids as an id index: position is the edge's row. The same object for the same
 * snapshot, so a result built over it and a reader of that snapshot's rows can tell they share it.
 * @param snapshot - The snapshot.
 * @returns The index.
 */
export function snapshotEdgeIds(snapshot: GraphSnapshot): ResultIdIndex {
    let index = edgeIdIndexes.get(snapshot);
    if (index === undefined) {
        const space = edgeSpaceOf(snapshot);
        index = {
            size: snapshot.edgeCount,
            idOf: (row) => space.idOf(row),
            indexOf: (id) => space.indexOf(String(id)),
        };
        edgeIdIndexes.set(snapshot, index);
    }

    return index;
}

/**
 * A result's values by dense index over one graph, as a predicate's reader reads them.
 * @param result - The result.
 * @param graph - The graph whose dense indexes the reader is given.
 * @returns One reader for nodes and one for edges.
 */
export function indexedValuesOf(
    result: RunResult,
    graph: GraphSnapshot,
): {
    nodeValue: (index: number, field: string) => unknown;
    edgeValue: (index: number, field: string) => unknown;
} {
    const space = edgeSpaceOf(graph);

    return {
        nodeValue: (index, field) => resultFieldOf(result, "node", graph.ids.idOf(index), field),
        edgeValue: (index, field) => result.edge(space.idOf(index))?.[field],
    };
}

/** Caveat facts added to a result. */
export interface AddedFacts {
    readonly facts: Caveats["facts"];
}

/**
 * Whether a value is a result this module built, so it can be renumbered and listed.
 * @param value - Anything.
 * @returns True for a built result.
 */
export function isBuiltResult(value: unknown): value is RunResult {
    return value instanceof Result;
}

/**
 * A result with some node fields' values renamed (a partition's group numbers) and other caveats.
 * @param result - The result; one this module did not build is handed back unchanged.
 * @param renames - For each node field, each old value's new one; a value not listed stays.
 * @param more - Facts the copy's caveats carry past the result's.
 * @returns The copy.
 */
export function renumberResult(
    result: RunResult,
    renames: ReadonlyMap<string, ReadonlyMap<unknown, unknown>>,
    more: AddedFacts,
): RunResult {
    return result instanceof Result ? result.renumbered(renames, more) : result;
}

/**
 * Let a result read its nodes through a snapshot's id index, dropping its own, when the two hold
 * the same ids in the same order. Nothing observable changes.
 * @param result - The result.
 * @param index - The snapshot's node id index.
 * @param token - The graph token of that snapshot.
 */
export function shareNodeIndex(result: RunResult, index: ResultIdIndex, token: number): void {
    if (result instanceof Result) {
        result.shareNodeIndex(index, token);
    }
}
