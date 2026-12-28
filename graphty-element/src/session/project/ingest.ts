/**
 * @file Ingest: how records become the graph, with no renderer anywhere in reach.
 *
 * Id and endpoint extraction, the repeated-edge policy, weight resolution, the direction a file
 * declares, the import report and the chunked load all live here. What happens to a record once
 * the graph holds it -- a mesh, a place in the layout engine, an event -- is the host's business,
 * reached through {@link IngestHost}. `DataManager` is the element's host and keeps only that
 * render half; a headless session can be another.
 *
 * Nothing here reaches Babylon.js, Lit or the DOM: `test/packaging/node-safe-entries.test.ts`
 * checks it.
 */

import { type DuplicatePolicy, INVALID_INDEX } from "@graphty/graph-format";
import type { RequestedLayout } from "@graphty/graph-io";

import { unknownFormat } from "../../catalog/detect";
import type { EdgeId, NodeId, SourceKey } from "../../catalog/types";
import { CSVDataSource } from "../../data/CSVDataSource";
import {
    DataSource,
    type DataSourceChunk,
    type DeclaredDirection,
    setReaderSignal,
    settledOptionsOf,
} from "../../data/DataSource";
import {
    decideRepeat,
    duplicateEdgeError,
    edgeCounterOf,
    edgeIdOf,
    pairKey,
    recordType,
    reducesInto,
} from "../../data/edgeIdentity";
import { readEndpoint, type ResolvedEndpoints, resolveEndpoints, searchRecord } from "../../data/endpoints";
import { type DataLoadingError, ErrorAggregator } from "../../data/ErrorAggregator";
import { keepSourceMetaExtra, readerMetaExtra } from "../../data/graph-io-import";
import type { GraphStore } from "../../data/GraphStore";
import { containersOf, GROUPS_VALUE, RANK_SETS_VALUE, readGroups, readRankSets, withMembers } from "../../data/groups";
import { JsonDataSource, setKnownEnds } from "../../data/JsonDataSource";
import { allowEarlyRecords, lateRecordsOf, noteNodesAhead, takeNodesAhead } from "../../data/lateRecords";
import { otherIdSpelling } from "../../data/nodeIdSpelling";
import {
    type ImportReport,
    type ImportTally,
    keepRejectedRow,
    keepUnmatchedRow,
    loadErrorOf,
    type LoadPath,
    type LoadPathReason,
    type LoadReport,
    newImportTally,
    sealImportReport,
} from "../../data/report";
import { readSeedPosition } from "../../data/seedPosition";
import { GraphtyError, isGraphtyError } from "../../errors";
import { GraphtyLogger, type Logger } from "../../logging/GraphtyLogger.js";
import type { NodeIdType } from "../../Node";
import type { Styles } from "../../Styles";
import {
    type DataImportCommand,
    type DataMutation,
    describeSource,
    type HeldRows,
    REQUESTED_LAYOUT_VALUE,
    SOURCE_VALUE,
    SOURCES_VALUE,
} from "../commands/data";
import { emptyLoadRefusal } from "../emptyLoad";
import { ISSUES_VALUE, type IssueState, loadFactsOf, withLoadFacts } from "../issues";
import { DEFAULT_LIMITS, type DefaultableLimits, tooLargeError } from "../limits";
import type { ProgressChange } from "../shared";
import { SOURCE_ATTR, sourceLoadsOf } from "../sources/ids";
import { edgeRowsOnly, type Provenance, PROVENANCE_VALUE, provenanceIndex, withSupplied } from "../sources/provenance";
import { asksFileStyles, HELD_READERS, type ImportOutcome } from "../styles/fileStyles/apply";
import type { DataSourceDescriptor, EdgeEnd, LeftOutEdge, LoadedSource, LoadedSourceKind } from "../types";
import { frozenRecord } from "./draft";
import { isRowsView } from "./recordMap";

/** The two ends of an edge, in the order a record names them. */
const EDGE_ENDS = ["source", "target"] as const;

/**
 * A row's line: the draft's, or its position among the load's records when the draft gave none.
 * @param lines - The draft's lines, or null.
 * @param ordinal - The row's position among the load's records of its kind, from 1.
 * @returns The line.
 */
function lineOf(lines: readonly number[] | null, ordinal: number): number {
    return lines?.[ordinal - 1] ?? ordinal;
}

/** How many left-out edge rows a load keeps with its source, so a reader can still see them. */
const LEFT_OUT_KEPT = 100;

/**
 * The records {@link Ingest} gave the nodes an edge made and no node record named. Kept by
 * identity, so undo and redo, which put the same record objects back, keep the answer right.
 */
const MADE_RECORDS = new WeakSet();

/**
 * A node row a merge brings for a node the graph holds, its `_source.loads` joined to the held
 * node's: a node two network loads bring names both, the first load first.
 * @param row - The incoming row.
 * @param held - The node's record, when it has one.
 * @returns The row, its loads joined when it carries any.
 */
function withHeldLoads(
    row: Record<string, unknown>,
    held: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> {
    if (!(SOURCE_ATTR.loads in row)) {
        return row;
    }

    return { ...row, [SOURCE_ATTR.loads]: [...new Set([...sourceLoadsOf(held), ...sourceLoadsOf(row)])] };
}

/**
 * The column an endpoint expression reads: the name itself, or a quoted name unquoted (as a draft
 * writes a column name that is not a plain identifier).
 * @param expression - The JMESPath expression.
 * @returns The column's name, or null for any other expression.
 */
function columnOf(expression: string): string | null {
    if (/^[A-Za-z_]\w*$/.test(expression)) {
        return expression;
    }

    if (/^"(?:[^"\\]|\\.)*"$/.test(expression)) {
        return JSON.parse(expression) as string;
    }

    return null;
}

/**
 * A left-out edge row as its source keeps it: the two ends, its line when a draft gave one, and the
 * row's other values (the columns the ends were read from left out, when they are plain column names).
 * @param edge - the row.
 * @param source - its source end.
 * @param target - its target end.
 * @param endpoints - where the ends were read from.
 * @param line - the row's line, or undefined.
 * @param missingEnds - the ends that name no node.
 * @returns the frozen entry.
 */
function leftOutEdge(
    edge: Readonly<Record<string | number, unknown>>,
    source: NodeIdType,
    target: NodeIdType,
    endpoints: ResolvedEndpoints,
    line: number | undefined,
    missingEnds: readonly EdgeEnd[],
): LeftOutEdge {
    const ends = new Set([columnOf(endpoints.source), columnOf(endpoints.target)]);
    const values = Object.fromEntries(Object.entries(edge).filter(([key]) => !ends.has(key)));
    return Object.freeze({
        source,
        target,
        ...(line === undefined ? {} : { line }),
        values: frozenRecord(values),
        missingEnds: Object.freeze([...missingEnds]),
    });
}
import type { DirectionOutcome, GraphWriter } from "./graphOps";
import type { GraphRecord } from "./state";

/**
 * The kinds a draft gave the rows it hands over, by those rows: the report's `kinds`. Kept beside
 * the rows rather than in them, as `HELD_READERS` keeps their reader.
 */
export const HELD_KINDS = new WeakMap<HeldRows, NonNullable<LoadReport["kinds"]>>();

/**
 * The header columns a draft read a CSV file's one table by, by the rows it hands over: the
 * load's `readBy` when no CSV reader read them. Kept beside the rows, out of the command's shape.
 */
const HELD_READ_BY = new WeakMap<HeldRows, NonNullable<CSVDataSource["readBy"]>>();

/**
 * Keep the header columns a draft read its rows' one CSV table by, beside those rows.
 * @param held - The rows the draft hands over.
 * @param readBy - The columns.
 */
export function holdReadBy(held: HeldRows, readBy: NonNullable<CSVDataSource["readBy"]>): void {
    HELD_READ_BY.set(held, readBy);
}

/**
 * The header columns a load's rows were read by: its CSV reader's, else the ones its draft kept.
 * @param reader - The load's reader.
 * @param held - The rows a draft handed over, if any.
 * @returns The columns, or undefined.
 */
function readByOfLoad(reader: unknown, held: HeldRows | undefined): CSVDataSource["readBy"] {
    return csvReadBy(reader) ?? (held === undefined ? undefined : HELD_READ_BY.get(held));
}

/**
 * A load's input token as its `data.sources()` entry keeps it, out of sight of the entry's type.
 * @param command - The import.
 * @param command.input - The token, when the rows were read from something the session holds.
 * @returns `{ input }`, or nothing.
 */
function inputOf(command: { readonly input?: string }): { readonly input?: string } {
    return command.input === undefined ? {} : { input: command.input };
}

/**
 * The style choices a load was given, as its stored entry keeps them out of sight of the entry's
 * type, so a version 2 save can name them among the options its file is read again with.
 * @param command - The import.
 * @returns `{ drawn }`, or nothing when the load was given no `styles`.
 */
function drawnOf(command: DataImportCommand): { readonly drawn?: Pick<DataImportCommand, "styles" | "styleOptions"> } {
    const { styles, styleOptions } = command;
    return styles === undefined ? {} : { drawn: { styles, ...(styleOptions === undefined ? {} : { styleOptions }) } };
}

/**
 * A load's source with the options its reader settled that the load left out (the sheet a workbook
 * load read), recorded as if the load had named them, so a save reads the file the same way.
 * @param described - The source as the load named it.
 * @param reader - The load's reader.
 * @returns The source.
 */
function withSettled(described: DataSourceDescriptor, reader: unknown): DataSourceDescriptor {
    const settled = settledOptionsOf(reader);
    return settled === undefined
        ? described
        : Object.freeze({ ...described, config: Object.freeze({ ...settled, ...described.config }) });
}

/**
 * The separator a CSV load was split by: the draft's, since a draft's rows reach the load without
 * their reader, or else the reader's.
 * @param command - The import.
 * @param reader - The load's reader.
 * @returns The separator, or undefined.
 */
function csvDelimiter(command: DataImportCommand, reader: unknown): LoadedSource["delimiter"] {
    return command.delimiter ?? (reader instanceof CSVDataSource ? reader.readDelimiter : undefined);
}

/**
 * The columns a CSV reader read its table by, or a JSON reader its collection, if the reader is one.
 * @param reader - The load's reader.
 * @returns The columns, or undefined.
 */
function csvReadBy(reader: unknown): CSVDataSource["readBy"] {
    return reader instanceof CSVDataSource || reader instanceof JsonDataSource ? reader.readBy : undefined;
}

/**
 * Whether a value may be used as a graph-format node id.
 *
 * graph-format accepts a string or a FINITE number and throws `E_INVALID_ID` for anything else
 * (`graph-format/src/ids/node-id-map.ts`). The element is looser: a node id is whatever the
 * configured JMESPath expression returns, which is `null` for a record that does not carry the
 * key at all, and the element has always let such a record through and rendered it. So the id is
 * CHECKED here rather than thrown on -- an unusable id leaves the render object exactly as it is
 * today and keeps it out of the store, which is the one place the id has to be real.
 * @param id - the extracted id
 * @returns true when graph-format will accept it
 */
export function isStorableId(id: unknown): id is string | number {
    return typeof id === "string" || (typeof id === "number" && Number.isFinite(id));
}

/**
 * A load row's key or end cell as a load reads it: an empty string names no node, as a null cell
 * does, so the row is left out and counted, never a node (spec/README.md 6.1).
 * @param id - The cell.
 * @returns The cell, or null for an empty string.
 */
export function loadedKey(id: unknown): unknown {
    return id === "" ? null : id;
}

/** One load as `columnsEligible` judges it. */
export interface ColumnsLoad {
    /** Whether the element draws on the `"batched"` render path. */
    readonly batched: boolean;
    /** The load's records, nodes or edges. */
    readonly records: readonly unknown[];
    /** `session.data.import`'s `duplicateIds` choice; the record doors always use `"first"`. */
    readonly duplicateIds?: string;
    /** For a load of edges: the repeat policy and the weight path in force. */
    readonly edges?: { readonly repeated: string; readonly weight: string | null };
}

/** The column path's answer. */
const PATH_COLUMNS: LoadPath = Object.freeze({ code: "PATH_COLUMNS", params: Object.freeze({}) });

/** The keys an edge record may name its endpoints with (`data/endpoints.ts`). */
const ENDPOINT_KEYS = ["source", "target", "src", "dst", "from", "to"] as const;

/**
 * The records path's answer, with its reason.
 * @param reason - The first condition the load failed.
 * @returns The path.
 */
function recordsPath(reason: LoadPathReason): LoadPath {
    return Object.freeze({ code: "PATH_RECORDS", params: Object.freeze({ reason }) });
}

/**
 * The reason one record keeps a load off the column path, or null.
 * @param record - The record.
 * @param edges - The edge load's choices, for an edge record.
 * @param seen - The endpoint spelling and weight keys the load's records gave so far.
 * @param seen.spelling - The endpoint keys the first record named, as bits.
 * @param seen.weights - The weight keys records gave.
 * @returns The reason, or null.
 */
function recordReason(
    record: unknown,
    edges: ColumnsLoad["edges"],
    seen: { spelling?: number; weights: Set<string> },
): LoadPathReason | null {
    const proto: unknown = typeof record === "object" && record !== null ? Object.getPrototypeOf(record) : undefined;
    if (proto !== Object.prototype && proto !== null) {
        return "records";
    }

    if (edges === undefined) {
        return null;
    }

    const row = record as object;
    // Which endpoint keys the record names, as bits: no array or string per record (stage 127).
    let spelling = 0;
    for (let at = 0; at < ENDPOINT_KEYS.length; at++) {
        if (ENDPOINT_KEYS[at] in row) {
            spelling |= 1 << at;
        }
    }

    seen.spelling ??= spelling;
    if (seen.spelling !== spelling) {
        return "endpoints";
    }

    if (edges.weight !== null && edges.weight in row) {
        seen.weights.add(edges.weight);
    }

    if ("value" in row) {
        seen.weights.add("value");
    }

    return seen.weights.size > 1 ? "weights" : null;
}

/**
 * Whether a load can take the column path (design/rendering/cosmos-gap.md section 6, G8, built
 * in row-renderer.md stage 29): only under `"batched"`, when every choice it uses has a column
 * form and every record is a plain object naming its endpoints, and its weight, the same way.
 * Anything else takes the records path as a whole load, never row by row.
 * @param load - The load.
 * @returns The path, with the first failed condition as the reason.
 */
export function columnsEligible(load: ColumnsLoad): LoadPath {
    if (!load.batched) {
        return recordsPath("objects");
    }

    if (load.duplicateIds !== undefined && load.duplicateIds !== "first" && load.duplicateIds !== "refuse") {
        return recordsPath("duplicateIds");
    }

    const { edges } = load;
    if (edges !== undefined && edges.repeated !== "keep" && edges.repeated !== "sum") {
        return recordsPath("repeatedEdges");
    }

    const seen = { weights: new Set<string>() };
    for (const record of load.records) {
        const reason = recordReason(record, edges, seen);
        if (reason !== null) {
            return recordsPath(reason);
        }
    }

    return PATH_COLUMNS;
}

/**
 * The path a batched push of edge records took, for its report: the column path when the records
 * came through columns, else the reason they could not.
 * @param edges - The records.
 * @param repeated - The repeat policy in force.
 * @param weight - The weight path in force.
 * @returns The path.
 */
function edgesPath(edges: readonly unknown[], repeated: string, weight: string | null): LoadPath {
    if (isRowsView(edges)) {
        return PATH_COLUMNS;
    }

    const path = columnsEligible({ batched: true, records: edges, edges: { repeated, weight } });
    // Records that qualify but reached the load as records (a door that does not read columns).
    return path.code === "PATH_COLUMNS" ? recordsPath("records") : path;
}

/**
 * The options an `add-edges` mutation names, with the ones it leaves out absent.
 * @param mutation - The mutation.
 * @returns The options.
 */
function addEdgesOptions(mutation: Extract<DataMutation, { kind: "add-edges" }>): AddEdgesOptions {
    return {
        ...(mutation.source === undefined ? {} : { source: mutation.source }),
        ...(mutation.target === undefined ? {} : { target: mutation.target }),
        ...(mutation.repeated === undefined ? {} : { repeated: mutation.repeated }),
        ...(mutation.weight === undefined ? {} : { weight: mutation.weight }),
    };
}

/**
 * Whether a weight can be STORED: the snapshot keeps its arc weights as f32, so a finite double
 * above the f32 range (about 3.4e38) would become Infinity there, and every algorithm that needs
 * finite weights would refuse the whole graph. Such a weight is treated like an infinite one.
 * @param value - the candidate weight
 * @returns true when it is a number that stays finite after the round to f32
 */
function isStorableWeight(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(Math.fround(value));
}

/**
 * Resolve an edge weight: the configured path, then the legacy "value" key, then 1.
 *
 * The second probe exists because the conversion this replaced hard-coded a `value` weight key, so
 * every weighted dataset, fixture and story in this repository carries `value` and nothing carries
 * `weight`. Reading only the configured path would silently re-read all of them as unweighted.
 * The probe is removed once nothing ships a `value` key.
 * @param record - the raw edge record
 * @param path - `config.data.knownFields.edgeWeightPath`; null means "do not look"
 * @param legacyFallback - false when the reader named the weight column, so `value` is not read
 * @returns the weight and which probe produced it
 */
export function resolveEdgeWeight(
    record: Record<string | number, unknown>,
    path: string | null,
    legacyFallback = true,
): { weight: number; source: "path" | "legacy" | "default" } {
    const fromPath = path === null || !Object.hasOwn(record, path) ? undefined : record[path];
    if (isStorableWeight(fromPath)) {
        return { weight: fromPath, source: "path" };
    }

    const legacy = legacyFallback ? record.value : undefined;
    if (isStorableWeight(legacy)) {
        return { weight: legacy, source: "legacy" };
    }

    return { weight: 1, source: "default" };
}

/**
 * The number in a load key (`s3` is 3), so the next key is past every key a list holds.
 * @param key - The key, or undefined for an entry saved before loads had keys.
 * @returns The number, or 0.
 */
function serialOf(key: string | undefined): number {
    const match = /^s(\d+)$/.exec(key ?? "");
    return match === null ? 0 : Number(match[1]);
}

/**
 * Where a load came from, when its command does not say: a network source, a URL or a file.
 * @param type - The source's type.
 * @param config - Its configuration.
 * @returns The kind.
 */
function kindOf(type: string, config: Readonly<Record<string, unknown>> | undefined): LoadedSourceKind {
    if (type.startsWith("source:")) {
        return "server";
    }

    return typeof config?.url === "string" ? "url" : "file";
}

/** What a caller may say about one `addEdges` call that the configuration does not already say. */
export interface AddEdgesOptions {
    /** The JMESPath expression naming the source endpoint, overriding the configured one. */
    readonly source?: string;
    /** The JMESPath expression naming the target endpoint, overriding the configured one. */
    readonly target?: string;
    /**
     * What to do with a record naming an ordered pair the graph already holds, overriding
     * `data.knownFields.repeatedEdges` for this call alone. With {@link AddEdgesOptions.repeatedScope}
     * it covers only pairs held before this call.
     *
     * The expand-a-node path passes `"first"`, because "fetch the neighbourhood of this node" is a
     * request that legitimately re-supplies edges the graph already has, and the element knows
     * that about its own call site.
     */
    readonly repeated?: DuplicatePolicy;
    /**
     * The record key weights are read from, overriding `data.knownFields.edgeWeightPath`, with no
     * `value` fallback; null reads none.
     */
    readonly weight?: string | null;
    /** `"held"`: `repeated` covers only pairs held before this call; its own repeats keep the configured rule. */
    readonly repeatedScope?: "held";
}

/** An edge the graph already holds, as the host hands it back; the host may carry more. */
interface KnownEdge {
    /** The edge's index in the builder. */
    readonly edgeIndex: number;
}

/** One edge record the store has just taken. */
export interface StoredEdge {
    /** The raw edge record. */
    readonly record: Record<string | number, unknown>;
    /** The source endpoint id, resolved once for the batch. */
    readonly sourceId: NodeIdType;
    /** The target endpoint id, resolved once for the batch. */
    readonly targetId: NodeIdType;
    /** The edge's index in the builder. */
    readonly edgeIndex: number;
    /** The counter the store stamped into this edge's id column. */
    readonly edgeId: number;
}

/**
 * What ingest needs from whoever draws the graph.
 *
 * Every question about an edge the graph already holds comes here because the host is what knows
 * both halves of it: an edge with a render object and an edge still waiting for its endpoints. A
 * repeat policy has to be able to reach both -- a `sum` that ignored a waiting edge would lose a
 * weight, and a `first` that ignored it would create the second edge it exists to prevent.
 * @template K - the host's own description of an existing edge
 */
export interface IngestHost<K extends KnownEdge> {
    /** The store records are written into; asked each time, because clearing replaces it. */
    store(): GraphStore;
    /** The data configuration; asked each time, because the element edits it in place. */
    dataConfig(): Styles["config"]["data"];
    /** Whether a node with this id is already held, so a re-supplied node is skipped. */
    hasNode(id: NodeIdType): boolean;
    /** How many nodes are held, for the ceiling. */
    nodeCount(): number;
    /** Every edge between one ordered pair, oldest first. */
    edgesBetween(sourceId: NodeIdType, targetId: NodeIdType): readonly K[];
    /** The edge occupying one store row, or null. */
    edgeAt(edgeIndex: number): K | null;
    /** Replace the attributes an existing edge carries (the `last` repeat policy). */
    replaceEdgeRecord(known: K, record: Record<string | number, unknown>): void;
    /** A node the store has just taken; `index` is `INVALID_INDEX` for an id it will not hold. */
    nodeStored(id: NodeIdType, record: Record<string | number, unknown>, index: number): void;
    /** An edge the store has just taken. */
    edgeStored(edge: StoredEdge): void;
    /** A batch of this many edge records is about to be stored, so whatever draws them can make room once. */
    edgesArriving?(count: number): void;
    /** A batch adding this many nodes is about to be stored, so whatever draws them can draw them as the whole graph will be. */
    nodesArriving?(count: number): void;
    /**
     * The load being read will bring the graph to this many nodes, as its reader counted them before its first chunk,
     * so whatever draws the first chunk can draw it as the whole graph will be; 0 once the load's reading ends.
     */
    nodesAhead?(total: number): void;
    /** Rows have been removed from the store; whatever draws them goes. */
    rowsRemoved(nodes: readonly NodeIdType[], edges: readonly EdgeId[]): void;
    /** The graph has been emptied. */
    cleared(): void;
    /** A batch is about to bring the graph to this many nodes: said before the ceiling is checked or any is stored. */
    nodesComing?(total: number): void;
    /** A non-empty batch of node records has been ingested. */
    nodesArrived(count: number): void;
    /** A non-empty batch of edge records has been ingested. */
    edgesArrived(count: number): void;
    /** A chunk of a load has been ingested. */
    loadProgress(progress: LoadProgress): void;
    /** A load finished and its source counted errors along the way. */
    loadErrors(format: string, errors: ErrorAggregator): void;
    /** A load finished. */
    loadComplete(format: string, report: ImportReport, progress: LoadProgress, duration: number, errors: number): void;
    /** A load failed after `progress.chunks` chunks. */
    loadFailed(format: string, error: Error, progress: LoadProgress): void;
    /** Where the session's `progress:changed` is fed from: every chunk, and once at the end. */
    progress?(change: ProgressChange): void;
    /**
     * After a chunk, the pause that lets a frame draw what is in; undefined, or absent, reads on at
     * once (no view, nothing drawing).
     * @param chunks - How many chunks are in.
     */
    betweenChunks?(chunks: number): Promise<void> | undefined;
    /**
     * The ceilings a load is refused above, as plain numbers the element worked out for its render
     * path; absent, or undefined, reads `DEFAULT_LIMITS`.
     */
    ceilings?(): Readonly<Ceilings> | undefined;
    /** Whether the rows are drawn on the `"batched"` render path; absent reads `false`. */
    batched?(): boolean;
}

/** The two ceilings `Ingest` refuses a load above. */
export type Ceilings = Pick<DefaultableLimits, "renderCeiling" | "edgesDrawn">;

/**
 * A load's progress as the session publishes it. A load cannot know its record count in advance,
 * so it reports records read and no total.
 * @param progress - How far the load has got.
 * @param phase - Whether it is still going.
 * @param end - How it ended, on its last change.
 * @returns The change.
 */
function loadProgressChange(
    progress: LoadProgress,
    phase: ProgressChange["phase"],
    end?: Pick<ProgressChange, "outcome" | "error">,
): ProgressChange {
    return {
        task: "load",
        phase,
        completed: progress.nodeRecords + progress.edgeRecords,
        total: null,
        fraction: null,
        ...(progress.source === undefined ? {} : { source: progress.source }),
        ...end,
    };
}

/**
 * What a load's progress names as its source: the name it was given or its file's, and its URL.
 * @param opts - The data source's options.
 * @param name - The name the import was given.
 * @returns The source, or undefined when nothing names it.
 */
export function progressSource(opts: object, name: string | undefined): ProgressChange["source"] {
    const { url, file, filename } = opts as { url?: unknown; file?: { name?: unknown }; filename?: unknown };
    const link = typeof url === "string" && !url.startsWith("data:") ? url : undefined;
    const named = [name, filename, file?.name, link?.split(/[?#]/)[0]?.split("/").pop()].find(
        (each): each is string => typeof each === "string" && each !== "",
    );
    if (named === undefined && link === undefined) {
        return undefined;
    }

    return Object.freeze({
        ...(named === undefined ? {} : { name: named }),
        ...(link === undefined ? {} : { url: link }),
    });
}

/**
 * How a failed load ended, for its last progress change.
 * @param error - What it threw.
 * @param signal - Its cancel signal.
 * @returns The outcome, and the coded error when it carried one.
 */
export function failedEnd(error: unknown, signal: AbortSignal | undefined): Pick<ProgressChange, "outcome" | "error"> {
    if (signal?.aborted === true) {
        return { outcome: "canceled" };
    }

    return isGraphtyError(error)
        ? { outcome: "failed", error: Object.freeze({ code: error.code, details: error.details ?? {} }) }
        : { outcome: "failed" };
}

/**
 * The refusal of a source whose parser could not read it: one that produced no record and
 * reported a parse error. An empty file, or one whose rows were all refused by its schema, is
 * not this; it is `E_EMPTY_LOAD`.
 * @param format - The data source that read it.
 * @param errors - The errors its read reported.
 * @returns `E_PARSE_FAILED` naming the format and, when known, the line; null when no parse error.
 */
export function unreadableSource(format: string, errors: readonly DataLoadingError[]): GraphtyError | null {
    const unreadable = errors.find((each) => each.category === "parse-error");
    if (unreadable === undefined) {
        return null;
    }

    return new GraphtyError({
        code: "E_PARSE_FAILED",
        source: "data",
        message: `The ${format} source could not be read: ${unreadable.message}`,
        details: {
            format,
            rowErrors: errors.length,
            ...(unreadable.line === undefined ? {} : { line: unreadable.line }),
            ...(typeof unreadable.params?.issue === "string" ? { issue: unreadable.params.issue } : {}),
            ...(typeof unreadable.params?.element === "string" ? { element: unreadable.params.element } : {}),
        },
    });
}

/** How far a load has got. */
interface LoadProgress {
    /** The data source being read. */
    readonly format: string;
    /**
     * The file's size in bytes: the size the caller passed, else, once the source has read the
     * file, the bytes it read (a source reads the whole file before its first chunk).
     */
    readonly fileSize: number | undefined;
    /** Bytes the source has read so far. */
    readonly bytesRead: number;
    /** Node RECORDS the source has handed over so far. */
    readonly nodeRecords: number;
    /** Edge RECORDS the source has handed over so far. */
    readonly edgeRecords: number;
    /** Chunks ingested so far. */
    readonly chunks: number;
    /** What is being read, as progress names it. */
    readonly source?: ProgressChange["source"];
}

/**
 * Whether a value read from `knownFields.edgeIdPath` can identify an edge.
 *
 * A Map keyed on anything else would hold one entry per object identity, so every record would be
 * its own edge and the setting would silently do nothing.
 * @param value - what the configured expression returned
 * @returns true when it is usable as a record identifier
 */
function isStorableRecordId(value: unknown): value is string | number {
    return typeof value === "string" || (typeof value === "number" && Number.isFinite(value));
}

/** What one `addEdges` batch is resolved to before its records are added. */
interface EdgeBatch {
    /** The endpoint expressions the batch answers. */
    readonly endpoints: ResolvedEndpoints;
    /** The repeat policy for this call. */
    readonly policy: DuplicatePolicy;
    /** The edges this load made, when {@link EdgeBatch.policy} covers only earlier ones. */
    readonly ownEdges?: Set<number>;
    /** What a repeat of one of this load's own edges does. */
    readonly ownPolicy: DuplicatePolicy;
    /** The weight meaning the batch's edges are read with, `data.knownFields.edgeWeightMeaning`. */
    readonly meaning: string | null;
    /** Where a record's own id is read, or null when none is. */
    readonly recordIdPath: string | null;
    /** Where a record's weight is read, or null when none is. */
    readonly weightPath: string | null;
    /** Whether the legacy `value` key is read when the weight path answers nothing. */
    readonly legacyFallback: boolean;
    /** The counters of the load or call. */
    readonly tally: ImportTally;
    /** The element-assigned ids to give the records back, by position, when the call names them. */
    readonly ids?: readonly (EdgeId | undefined)[];
}

/** The nodes and edges the load in progress supplied, and the nodes it made. */
interface Supplied {
    readonly nodes: Set<NodeId>;
    readonly edges: Set<EdgeId>;
    readonly made: Set<NodeId>;
    /** The nodes its node rows named, the rest of `nodes` only its edges named. */
    readonly rows: Set<NodeId>;
    /** The columns its node rows and its edge rows carried, as {@link LoadedSource.readColumns} keeps them. */
    readonly columns: { readonly nodes: Set<string>; readonly edges: Set<string> };
}

/** The reserved attributes a load stamps on its rows: never a column the load read. */
const STAMPED: ReadonlySet<string> = new Set(Object.values(SOURCE_ATTR));

/**
 * Note a row's columns, less the reserved ones a load stamps and the ones it read as the edge's
 * ends, which name the ends and never a value (a reader may hand them over by either spelling).
 * @param into - The columns so far.
 * @param row - The row.
 * @param ends - Where an edge row's ends are read.
 */
function noteColumns(
    into: Set<string>,
    row: Readonly<Record<string | number, unknown>>,
    ends?: Pick<ResolvedEndpoints, "source" | "target">,
): void {
    for (const name of Object.keys(row)) {
        if (!STAMPED.has(name) && name !== ends?.source && name !== ends?.target) {
            into.add(name);
        }
    }
}

/**
 * What a load's `data.sources()` entry says of its tables: their names, what each held, the
 * choices and column roles it was read with, its input token and, for a joined table, the load
 * it joined onto and the join.
 * @param command - The import.
 * @returns Those members, each only when the import gives it.
 */
function tableFacts(
    command: DataImportCommand,
): Pick<LoadedSource, "tables" | "tableRows" | "mapping" | "joinedOnto" | "join" | "choices"> {
    return {
        ...(command.joinedOnto === undefined ? {} : { joinedOnto: command.joinedOnto }),
        ...(command.join === undefined ? {} : { join: command.join }),
        // The unmatched choice resolved, the default included: a load (or an older saved one) that
        // named none was read with the default, and its record says so.
        ...(command.choices === undefined
            ? {}
            : { choices: Object.freeze({ ...command.choices, unmatched: command.choices.unmatched ?? "add" }) }),
        ...(command.mapping === undefined ? {} : { mapping: command.mapping }),
        ...inputOf(command),
        ...drawnOf(command),
        tables: tablesOf(command),
        ...(command.tableRows === undefined ? {} : { tableRows: Object.freeze([...command.tableRows]) }),
    };
}

/**
 * The columns a load read, sorted, joined to those of the load it continues.
 * @param columns - What this run read.
 * @param columns.nodes - The node rows' columns.
 * @param columns.edges - The edge rows' columns.
 * @param prior - What the load it continues read, when it continues one that kept them.
 * @returns The record.
 */
function readColumnsOf(
    columns: { readonly nodes: ReadonlySet<string>; readonly edges: ReadonlySet<string> },
    prior?: LoadedSource["readColumns"],
): NonNullable<LoadedSource["readColumns"]> {
    const of = (now: ReadonlySet<string>, had: readonly string[] = []): readonly string[] =>
        Object.freeze([...new Set([...had, ...now])].sort((a, b) => a.localeCompare(b)));
    return Object.freeze({ nodes: of(columns.nodes, prior?.nodes), edges: of(columns.edges, prior?.edges) });
}

/**
 * The columns a copy's node rows and edge rows carry, as {@link LoadedSource.readColumns} keeps
 * them: what a refresh records as the load's once its newer copy has replaced the old (issue #11978).
 * @param held - The copy's rows.
 * @param held.nodes - Its node rows.
 * @param held.edges - Its edge rows, whose ends are read at `source` and `target`.
 * @returns The record.
 */
export function copyColumns(held: Pick<HeldRows, "nodes" | "edges">): NonNullable<LoadedSource["readColumns"]> {
    const columns = { nodes: new Set<string>(), edges: new Set<string>() };
    held.nodes.forEach((row) => {
        noteColumns(columns.nodes, row);
    });
    held.edges.forEach((row) => {
        noteColumns(columns.edges, row, { source: "source", target: "target" });
    });
    return readColumnsOf(columns);
}

/**
 * The columns a load that continues an earlier entry (a next page, a refresh) has read, joined to
 * the entry's; an entry listed before the record was kept goes on without one, as part of what it
 * read is unknown.
 * @param columns - What this run read.
 * @param columns.nodes - The node rows' columns.
 * @param columns.edges - The edge rows' columns.
 * @param prior - The entry it continues.
 * @returns `readColumns`, or nothing.
 */
function continuedColumns(
    columns: { readonly nodes: ReadonlySet<string>; readonly edges: ReadonlySet<string> },
    prior: LoadedSource,
): Pick<LoadedSource, "readColumns"> {
    return prior.readColumns === undefined ? {} : { readColumns: readColumnsOf(columns, prior.readColumns) };
}

/**
 * The tables an import names: the draft's, or else the one named source it read, as a draft of it
 * names its one table, so a file loads the same whichever door it came in by.
 * @param command - The import.
 * @returns The table names.
 */
function tablesOf(command: DataImportCommand): readonly string[] {
    return Object.freeze([...(command.tables ?? (command.source.name === undefined ? [] : [command.source.name]))]);
}

/**
 * The fewest records a `data.apply` edge add is written in slices with load progress ({@link Ingest.applyPaced}):
 * about a third of a second of writing on the "objects" path, well under the 1.5 s past which a reader is owed a
 * progress bar (issue #11646).
 */
const PACED_RECORDS = 20_000;

/** How many records {@link Ingest.applyPaced} writes before it publishes progress and asks for a pause. */
const PACED_SLICE = 2000;

/** The ordered pairs a batched load stored; see `Ingest.storedPairs`. */
interface StoredPairs {
    /** The store the edges are in. */
    readonly store: GraphStore;
    /** The load they belong to, or null for one batch outside a load. */
    readonly load: ImportTally | null;
    /** How many edges the store held after the last one stored here. */
    edges: number;
    /** The target ids stored from each source id. */
    readonly bySource: Map<NodeIdType, Set<NodeIdType>>;
}

/**
 * Turns node and edge records, and whole data sources, into the graph a host holds.
 *
 * One per graph. It keeps what outlives a single call: the record identifiers already seen, the
 * last import report, and -- while a load is in progress -- the load's tally and the endpoint
 * spelling its first edge chunk settled on.
 * @template K - the host's own description of an existing edge
 */
export class Ingest<K extends KnownEdge> {
    private readonly logger: Logger = GraphtyLogger.getLogger(["graphty", "data"]);

    /**
     * The store edge index each record identifier has already produced, when
     * `knownFields.edgeIdPath` names one. Empty when it does not, which is the default.
     */
    private readonly edgesByRecordId = new Map<string | number, number>();

    /** The replacing re-import {@link Ingest.edgesByRecordId} was last filled from the held edges for. */
    private indexedFor: object | null = null;

    /**
     * On the "batched" render path, every ordered pair the batch (or the load) in progress stored,
     * kept while those are ALL the edges the store holds. A record whose pair is not in it repeats
     * nothing, so the host is asked for the edges between a pair only for a real repeat, rather
     * than per edge, which walks the builder's adjacency (0.7-1.0 s at 100k nodes + 1M edges).
     * Null on the "objects" path and whenever the store held edges this ingest did not store.
     */
    private storedPairs: StoredPairs | null = null;

    /**
     * The weight meaning each edge was stored under, as runs of edge counters: an edge's meaning is
     * that of the last run starting at or below its counter. Counters only grow, so a meaning
     * change costs one entry, never one per edge. An edge stored before the first run has no
     * known meaning and is read as the repeat's.
     * ponytail: an edge re-added with its old counter (redo) after a later run reads that run's
     * meaning only if no newer run started below it; key by load if that ever matters.
     */
    private readonly meaningRuns: { readonly from: number; readonly meaning: string | null }[] = [];

    /**
     * The endpoint expressions the load in progress resolved, so a chunked load probes ONCE.
     *
     * A file that spells one chunk's edges `source`/`target` and the next chunk's `from`/`to` is a
     * broken file, and letting each chunk decide for itself makes the answer both unreportable and
     * dependent on how the file happened to be split.
     */
    private loadEndpoints: ResolvedEndpoints | null = null;

    /** The tally the load in progress is counting into, or null outside a load. */
    private loadTally: ImportTally | null = null;
    /** The tally of the load that finished last, which `importSource` reads its issue facts from. */
    private sealedTally: ImportTally | null = null;

    /**
     * Endpoints an edge created with no node record to draw them from: of the load in progress,
     * or of the `addEdges` batch in progress outside a load.
     */
    private readonly loadMadeEndpoints = new Set<NodeIdType>();

    /**
     * The edges the load in progress made, so a repeat of one is told from an edge held before the
     * load however its rows were split into chunks; empty outside a load.
     */
    private readonly loadOwnEdges = new Set<number>();

    /** The load in progress drops an edge naming a node no node record holds. */
    private leaveOutUnmatched = false;

    /** The edge rows the load in progress left out, up to {@link LEFT_OUT_KEPT}. */
    private leftOutEdges: LeftOutEdge[] = [];

    /** The columns the load in progress read the left-out rows' ends from, when plain names. */
    private leftOutEnds: { source: string; target: string } | null = null;

    /** Each edge record's line in the draft the load in progress reads, or null when it reads no draft. */
    private loadEdgeLines: readonly number[] | null = null;

    /** Each node record's line in the draft the load in progress reads, or null when it reads no draft. */
    private loadNodeLines: readonly number[] | null = null;

    /**
     * How many of the load's node records are rows of its node table, when its draft says (the
     * rest a draft made for edge ends), or null when every one is.
     */
    private loadNodeRows: number | null = null;

    /** What the load in progress does with a node record repeating an id an earlier one gave. */
    private duplicateIds: NonNullable<DataImportCommand["duplicateIds"]> = "first";
    /** For a merge: whether a node already in the graph takes the incoming attributes; null outside one. */
    private updateExisting: boolean | null = null;

    /** The graph held nodes when the load in progress began, so its edges can name them. */
    private loadBeganWithNodes = false;

    /** While a draft's load is measured: the graph it counts as already there. */
    private measure: NonNullable<DataImportCommand["measure"]> | null = null;

    /** The ids the load in progress named, for its entry in `provenance`; null outside a load. */
    private supplied: Supplied | null = null;

    /** What writes beside a running load added, so the load does not count them as its own. */
    private besideAdded = { nodes: 0, edges: 0 };

    /** The highest load key number handed out, so a key is never handed out twice. */
    private sourceSerial = 0;

    /** Settles once the load running now, and every load waiting behind it, has; null when none runs. */
    private loading: Promise<void> | null = null;

    /**
     * Start with no records seen and no report.
     * @param host - what draws the graph, and knows which edges it already holds
     */
    constructor(private readonly host: IngestHost<K>) {}

    /**
     * Whether a load from a data source is still streaming records in.
     * @returns true between a load's first chunk and its end
     */
    get isLoading(): boolean {
        return this.loadTally !== null;
    }

    /**
     * What to wait on while loads run.
     * @returns Settles once the load running now, and every load waiting behind it, has; null when
     *     none runs.
     */
    get settling(): Promise<void> | null {
        return this.loading;
    }

    /**
     * Run one load at a time: this ingest keeps one load's state in its own fields (what it
     * supplied, its tally, its left-out rows), so a load started while another runs -- two members
     * of a batch started together, or one dispatched inline into a running group -- waits for it
     * (issues #3535, #4439). Started at once when none runs, as a synchronous door expects. Every
     * caller that starts a load (`importSource`, `addDataFromSource`) goes through here, with any
     * per-load state of its own set inside `run`. Never start another load from inside `run`: the
     * inner one waits behind the outer, and the two wait on each other forever.
     * @param run - Starts the load.
     * @returns What `run` returns, once it settles.
     */
    oneAtATime<T>(run: () => Promise<T>): Promise<T> {
        const result = this.loading === null ? run() : this.loading.then(run);
        const settled = result.then(
            () => undefined,
            () => undefined,
        );
        this.loading = settled;
        void settled.then(() => {
            if (this.loading === settled) {
                this.loading = null;
            }
        });
        return result;
    }

    /**
     * How many source nodes the duplicate-pair index holds now, for tests.
     * @returns The count, 0 when none is kept.
     */
    get pairIndexSources(): number {
        return this.storedPairs?.bySource.size ?? 0;
    }

    /** Forget everything about the graph that was: called when the host discards its store. */
    reset(): void {
        this.edgesByRecordId.clear();
        this.indexedFor = null;
        this.storedPairs = null;
    }

    /**
     * Carry out a `data.apply` that adds many edges as a load does: in slices, publishing `task: "load"` progress
     * after each and giving the page a frame between them ({@link IngestHost.betweenChunks}), so a progress bar moves while
     * a million records are written. The graph it leaves is the one {@link apply} leaves: one batch, its records in
     * order, with the same endpoints, repeats and report. It holds the load slot ({@link oneAtATime}) throughout, so
     * no load starts in its pauses.
     * @param mutation - The mutation.
     * @param writer - The command's writer.
     * @param signal - Fires when the command is canceled; it stops before the next slice.
     * @returns Settles once every record is written; null when the mutation is not one written this way (too few
     *   records, not an edge add, no frames to give, or a load already running), and {@link apply} writes it.
     */
    applyPaced(mutation: DataMutation, writer: GraphWriter, signal?: AbortSignal): Promise<void> | null {
        if (
            mutation.kind !== "add-edges" ||
            mutation.records.length < PACED_RECORDS ||
            this.host.betweenChunks === undefined ||
            this.loading !== null
        ) {
            return null;
        }

        return this.oneAtATime(() => this.addEdgesPaced(mutation, writer, signal));
    }

    /**
     * {@link applyPaced}'s write.
     * @param mutation - The edge add.
     * @param writer - The command's writer.
     * @param signal - Fires when the command is canceled.
     */
    private async addEdgesPaced(
        mutation: Extract<DataMutation, { kind: "add-edges" }>,
        writer: GraphWriter,
        signal: AbortSignal | undefined,
    ): Promise<void> {
        const { records } = mutation;
        const total = records.length;
        const change = (
            phase: ProgressChange["phase"],
            completed: number,
            end?: Pick<ProgressChange, "outcome" | "error">,
        ): ProgressChange => ({ task: "load", phase, completed, total, fraction: completed / total, ...end });
        let written = 0;
        this.host.progress?.(change("progress", 0));
        try {
            // Each slice is a write of its own beside any load (`outsideLoad`), carrying over what the batch keeps
            // between records: the endpoints its edges made, and the pair index while it still holds every edge.
            let made: NodeIdType[] = [];
            let pairs: StoredPairs | null = null;
            let rows: { add(edge: Record<string | number, unknown>, at: number): void; end(): void } | null = null;
            const next = records[Symbol.iterator]();
            const slice = (write: () => boolean): boolean => {
                let done = false;
                this.outsideLoad(() => {
                    for (const id of made) {
                        this.loadMadeEndpoints.add(id);
                    }
                    this.storedPairs = pairs !== null && pairs.edges === writer.store.reads.edgeCount ? pairs : null;
                    done = write();
                    made = [...this.loadMadeEndpoints];
                    pairs = this.storedPairs;
                });
                return done;
            };
            let slices = 0;
            for (;;) {
                const done = slice(() => {
                    if (rows === null) {
                        this.prepareEdges(mutation, writer);
                        rows = this.beginEdgeRows(records, addEdgesOptions(mutation), writer, mutation.ids);
                        pairs = this.storedPairs;
                    }

                    for (let taken = 0; taken < PACED_SLICE; taken++) {
                        const step = next.next();
                        if (step.done === true) {
                            rows.end();
                            return true;
                        }

                        rows.add(step.value, written);
                        written++;
                    }

                    return false;
                });
                if (done) {
                    break;
                }

                this.host.progress?.(change("progress", written));
                slices++;
                const pause = this.host.betweenChunks?.(slices);
                if (pause !== undefined) {
                    await pause;
                }
                signal?.throwIfAborted();
            }
        } catch (error) {
            this.host.progress?.(
                change("end", written, signal?.aborted === true ? { outcome: "canceled" } : { outcome: "failed" }),
            );
            throw error;
        }

        this.host.progress?.(change("end", written, { outcome: "succeeded" }));
    }

    /**
     * What an edge add does before its records: take the direction it declares while the graph holds no edges, and
     * reserve the edge ids it names.
     * @param mutation - The edge add.
     * @param writer - The command's writer.
     */
    private prepareEdges(mutation: Extract<DataMutation, { kind: "add-edges" }>, writer: GraphWriter): void {
        // A graph that already holds edges keeps its direction and where it came from; a
        // declaration that disagrees still reaches applyDeclaredDirection, which logs it.
        if (
            mutation.directed !== undefined &&
            (writer.store.builder.edgeCount === 0 || writer.store.builder.directed !== mutation.directed)
        ) {
            const { directed } = mutation;
            const statedBy = `"directed": ${String(directed)}`;
            this.applyDeclaredDirection("data.apply", { directed, statedBy, conflictingEdges: 0 }, writer);
        }

        writer.store.reserveEdgeIds(mutation.reserve ?? []);
    }

    /**
     * Carry out one `data.apply` mutation.
     * @param mutation - The mutation.
     * @param writer - The command's writer.
     * @param resolve - The id a row is held under, for an id the caller may have spelled
     *     differently; by default the other spelling of an integer node id when the graph holds
     *     only that, so `"34"` reaches node `34`. An edge id is read by the edge writer, which
     *     already takes the number it spells.
     */
    apply(
        mutation: DataMutation,
        writer: GraphWriter,
        resolve: (target: "node" | "edge", id: NodeIdType) => NodeIdType = (target, id) => this.heldId(target, id),
    ): void {
        switch (mutation.kind) {
            case "add-nodes":
                this.addNodes(mutation.records, mutation.idPath, writer);
                return;
            case "add-edges":
                this.prepareEdges(mutation, writer);
                this.addEdges(mutation.records, addEdgesOptions(mutation), writer, mutation.ids);
                return;
            case "set-attributes":
                try {
                    for (const id of mutation.ids) {
                        writer.setAttributes(mutation.target, resolve(mutation.target, id), mutation.values);
                    }
                } finally {
                    writer.announce();
                }

                return;
            case "update-rows":
                try {
                    // Values of its own for each row.
                    for (const row of mutation.rows) {
                        writer.setAttributes(
                            mutation.target,
                            resolve(mutation.target, row.id),
                            row.values,
                            mutation.replace,
                        );
                    }
                } finally {
                    writer.announce();
                }

                return;
            case "remove-nodes": {
                const removed = writer.removeNodes(mutation.ids.map((id) => resolve("node", id)));
                this.host.rowsRemoved(removed.nodes, removed.edges);
                return;
            }

            case "remove-edges": {
                const removed = writer.removeEdges(mutation.ids);
                this.host.rowsRemoved(removed.nodes, removed.edges);
                return;
            }

            default:
                // "clear"
                writer.clear();
                this.reset();
                this.host.cleared();
        }
    }

    /**
     * Carry out one `data.import`: empty the graph first unless it merges, record where the rows
     * came from, and load them. A source missing its name or its options is recorded and nothing
     * is loaded.
     * @param command - The import.
     * @param writer - The command's writer.
     * @param signal - Fires when the import is canceled; it stops before the next chunk.
     * @returns Settles once the last chunk is written.
     */
    async importSource(
        command: DataImportCommand,
        writer: GraphWriter,
        signal?: AbortSignal,
    ): Promise<ImportOutcome | null> {
        const { type, config } = command.source;
        const loads = type !== undefined && config !== undefined;
        const listed = (writer.graphValue(SOURCES_VALUE) as readonly LoadedSource[] | undefined) ?? [];
        const earlier = command.mode === "merge" ? listed : [];
        const earlierProvenance =
            command.mode === "merge" ? (writer.graphValue(PROVENANCE_VALUE) as Provenance | undefined) : undefined;
        // Read before a replacing load empties the list, so a key is never reused. An entry saved
        // before loads had keys has its place in the list as its key, as `sources()` reads it (#11099).
        this.sourceSerial = Math.max(
            this.sourceSerial,
            ...listed.map((each, at) => serialOf(each.key ?? `s${String(at + 1)}`)),
        );
        if (loads && command.mode !== "merge") {
            this.apply({ kind: "clear" }, writer);
        }

        const described = describeSource(command.source);
        // A merge under a key the graph already lists (a load's next page, a refresh) adds to that
        // load; it and a joined table leave the graph's own source as it is.
        const same = command.key === undefined ? -1 : earlier.findIndex((each) => each.key === command.key);
        const keepsSource =
            command.mode === "merge" &&
            (same >= 0 || command.origin === "join") &&
            writer.graphValue(SOURCE_VALUE) !== undefined;
        if (!keepsSource) {
            writer.setGraphValues({ [SOURCE_VALUE]: described });
        }

        if (!loads) {
            return null;
        }

        const before = this.heldCounts();
        const beside = this.besideAdded;
        const supplied = this.beginLoad(command);
        try {
            const outcome = await this.addDataFromSource(
                type,
                // The reader leaves style values out of its records when the load draws the file's styles.
                { ...config, styles: asksFileStyles(command) ? "file" : "none" },
                writer,
                signal,
                command.mode !== "merge",
                command.held,
                command.source.name,
            );
            const { report } = outcome;
            const after = this.heldCounts();
            // Less what plain writes beside the load added (issue #5416).
            const added = Object.freeze({
                nodes: after.nodes - before.nodes - (this.besideAdded.nodes - beside.nodes),
                edges: after.edges - before.edges - (this.besideAdded.edges - beside.edges),
            });
            const leftOut: LoadedSource["leftOut"] =
                this.leaveOutUnmatched && report.unmatched.rows > 0
                    ? Object.freeze({
                          ...report.unmatched,
                          ...(this.leftOutEnds === null ? {} : { endColumns: Object.freeze(this.leftOutEnds) }),
                          edges: Object.freeze(this.leftOutEdges),
                      })
                    : undefined;
            this.recordLoad(command, writer, {
                described: withSettled(described, outcome.reader),
                readBy: readByOfLoad(outcome.reader, command.held),
                delimiter: csvDelimiter(command, outcome.reader),
                type,
                added,
                leftOut,
                supplied,
                earlier,
                earlierProvenance,
                same,
            });
            return outcome;
        } finally {
            this.supplied = null;
            this.sealedTally = null;
            this.leaveOutUnmatched = false;
            this.leftOutEdges = [];
            this.leftOutEnds = null;
            this.loadEdgeLines = null;
            this.loadNodeLines = null;
            this.loadNodeRows = null;
            this.duplicateIds = "first";
            this.updateExisting = null;
            this.measure = null;
        }
    }

    /**
     * Set what the load about to run reads: how it treats unmatched ends, repeated ids and nodes
     * the graph holds, what it is measured against, and where it notes what it supplied.
     * @param command - The import.
     * @returns The sets it notes what it supplied in.
     */
    private beginLoad(command: DataImportCommand): Supplied {
        this.leaveOutUnmatched = command.unmatched === "leave-out";
        this.leftOutEdges = [];
        this.leftOutEnds = null;
        this.loadEdgeLines = command.held === undefined ? null : (command.held.edgeLines ?? []);
        this.loadNodeLines = command.held === undefined ? null : (command.held.nodeLines ?? []);
        this.loadNodeRows = command.held?.nodeLines?.length ?? null;
        this.duplicateIds = command.duplicateIds ?? "first";
        this.updateExisting = command.mode === "merge" ? command.existing === "update" : null;
        // A replacing load is measured against an empty graph, which is what it leaves. Set before
        // the graph is counted, so a measured merge matches its edges against the graph it counts
        // as there, as the real merge does (#935).
        this.measure = command.measure === undefined || command.mode === "merge" ? (command.measure ?? null) : EMPTY;
        this.loadBeganWithNodes = command.mode === "merge" && this.heldCounts().nodes > 0;
        const supplied: Supplied = {
            nodes: new Set<NodeId>(),
            edges: new Set<EdgeId>(),
            made: new Set<NodeId>(),
            rows: new Set<NodeId>(),
            columns: { nodes: new Set<string>(), edges: new Set<string>() },
        };
        this.supplied = supplied;
        this.sealedTally = null;
        return supplied;
    }

    /**
     * List a finished load in `data.sources()` with what it supplied: a new entry, or added to the
     * entry it continues (a next page, a refresh).
     * @param command - The import.
     * @param writer - The command's writer.
     * @param load - What the load read and did.
     * @param load.described - Where it came from.
     * @param load.readBy - The header columns a CSV table was read by.
     * @param load.delimiter - The separator a CSV table was split by.
     * @param load.type - The data source that read it.
     * @param load.added - How many nodes and edges it added.
     * @param load.leftOut - The edge rows it left out, when it left any out.
     * @param load.supplied - What it supplied.
     * @param load.earlier - The loads listed before it.
     * @param load.earlierProvenance - What those loads supplied.
     * @param load.same - The position of the entry it continues, or -1.
     */
    private recordLoad(
        command: DataImportCommand,
        writer: GraphWriter,
        load: {
            readonly described: DataSourceDescriptor;
            /** The header columns a CSV table was read by, kept for a version 2 save. */
            readonly readBy: CSVDataSource["readBy"];
            readonly delimiter: LoadedSource["delimiter"];
            readonly type: string;
            readonly added: LoadedSource["added"];
            readonly leftOut: LoadedSource["leftOut"];
            readonly supplied: Supplied;
            readonly earlier: readonly LoadedSource[];
            readonly earlierProvenance: Provenance | undefined;
            readonly same: number;
        },
    ): void {
        const { described, readBy, delimiter, type, added, leftOut, supplied, earlier, earlierProvenance, same } = load;
        const key: SourceKey = command.key ?? `s${String(++this.sourceSerial)}`;
        const kind: LoadedSourceKind = command.origin ?? kindOf(type, command.source.config);
        const loaded: LoadedSource = Object.freeze({
            ...described,
            key,
            kind,
            ...tableFacts(command),
            ...(readBy === undefined ? {} : { readBy }),
            ...(delimiter === undefined ? {} : { delimiter }),
            added,
            ...(leftOut === undefined ? {} : { leftOut }),
            loadedAt: new Date().toISOString(),
            readColumns: readColumnsOf(supplied.columns),
            // What it supplied that the graph holds; `data.sources()` recounts it as the graph changes.
            counts: Object.freeze({ nodes: supplied.nodes.size, edges: supplied.edges.size }),
        });
        // What the load saw that the graph does not keep, for `data.issues()`.
        const facts =
            this.sealedTally === null ? null : loadFactsOf(this.sealedTally, this.leaveOutUnmatched, command.held);
        const prior = same < 0 ? undefined : earlier[same];
        const had = prior === undefined ? undefined : earlierProvenance?.[key];
        // What it supplied, joined to what the load it continues supplied; no copy when it continues none.
        const nodes = had === undefined ? supplied.nodes : new Set([...had.nodes, ...supplied.nodes]);
        const edges = had === undefined ? supplied.edges : new Set([...had.edges, ...supplied.edges]);
        // The nodes it named that were in the graph before it and that no load supplied (a node
        // `addNodes` made): taking it out leaves them (issue #7708). Only the nodes it did not make
        // are looked up, in the earlier loads' node index alone.
        const notMade = [...supplied.nodes].filter((id) => !supplied.made.has(id));
        const earlierNodes = notMade.length === 0 ? null : provenanceIndex(earlierProvenance).nodes;
        const held = [...(had?.held ?? []), ...notMade.filter((id) => earlierNodes?.has(id) !== true)];
        // The nodes only its edges named, in this run and the runs it adds to (design 3.1). A CSV
        // edge table with no node table names every node by its ends, though its reader hands
        // the ends over as node records.
        // A load that read only edge tables, as one from a mapping draft records (issue #11691),
        // names its ends too, though it keeps no `readBy`.
        // ponytail: a CSV pair read without a draft counts the ends its node file lacks as rows.
        const endsOnly =
            edgeRowsOnly(command.tableRows) ||
            (readBy !== undefined && "source" in readBy && command.held?.nodeLines === undefined);
        const rows = endsOnly ? new Set<NodeId>() : supplied.rows;
        const hadNamed = new Set(had?.named ?? []);
        const hadRows = new Set((had?.nodes ?? []).filter((id) => !hadNamed.has(id)));
        const named = [...nodes].filter((id) => !rows.has(id) && !hadRows.has(id));
        const entry: LoadedSource =
            prior === undefined
                ? loaded
                : Object.freeze({
                      ...prior,
                      ...continuedColumns(supplied.columns, prior),
                      added: Object.freeze({
                          nodes: prior.added.nodes + added.nodes,
                          edges: prior.added.edges + added.edges,
                      }),
                      counts: Object.freeze({ nodes: nodes.size, edges: edges.size }),
                  });
        writer.setGraphValues({
            [SOURCES_VALUE]: Object.freeze(
                prior === undefined ? [...earlier, entry] : earlier.map((each, at) => (at === same ? entry : each)),
            ),
            [PROVENANCE_VALUE]: withSupplied(earlierProvenance, key, { nodes, edges, held, named }),
            ...(facts === null
                ? {}
                : {
                      [ISSUES_VALUE]: withLoadFacts(
                          writer.graphValue(ISSUES_VALUE) as IssueState | undefined,
                          key,
                          facts,
                      ),
                  }),
        });
    }

    /**
     * Record an edge, and the two nodes it names, as supplied by the load in progress.
     * @param edge - The edge's id.
     * @param source - Its source node id.
     * @param target - Its target node id.
     * @param row - The edge row, whose columns the load read, and where its ends are read.
     * @param row.record - The row.
     * @param row.ends - Where its ends are read.
     */
    private noteSupplied(
        edge: EdgeId,
        source: NodeIdType,
        target: NodeIdType,
        row: { readonly record: Readonly<Record<string | number, unknown>>; readonly ends: ResolvedEndpoints },
    ): void {
        const { supplied } = this;
        if (supplied === null) {
            return;
        }

        noteColumns(supplied.columns.edges, row.record, row.ends);
        supplied.edges.add(edge);
        supplied.nodes.add(source);
        supplied.nodes.add(target);
    }

    /**
     * Record a node record as supplied by the load in progress, and as one of its rows unless its
     * draft made it for an edge end (design 3.1).
     * @param id - The node's id.
     * @param ordinal - The record's position among the load's node records, from 1.
     * @param record - The node record, whose columns a row the load read carries.
     */
    private noteRow(id: NodeIdType, ordinal: number, record: Readonly<Record<string | number, unknown>>): void {
        if (!isStorableId(id) || this.supplied === null) {
            return;
        }

        this.supplied.nodes.add(id);
        if (this.loadNodeRows === null || ordinal <= this.loadNodeRows) {
            this.supplied.rows.add(id);
            noteColumns(this.supplied.columns.nodes, record);
        }
    }

    /**
     * Record a node as made by the load in progress.
     * @param id - The node's id.
     */
    private noteMade(id: NodeIdType): void {
        if (isStorableId(id)) {
            this.supplied?.made.add(id);
        }
    }

    /**
     * The id the graph holds a row under, for an id that may be the other spelling of an integer.
     * @param target - Node or edge.
     * @param id - The id as given.
     * @returns The id the graph holds, or the one given when it holds neither spelling.
     */
    private heldId(target: "node" | "edge", id: NodeIdType): NodeIdType {
        if (target === "edge") {
            return id;
        }

        const other = this.hasNode(id) ? undefined : otherIdSpelling(id);
        return other !== undefined && this.hasNode(other) ? other : id;
    }

    /**
     * Whether the graph holds a node, counting a measured load's graph as held.
     * @param id - The node id.
     * @returns True when it does.
     */
    private hasNode(id: NodeIdType): boolean {
        return this.host.hasNode(id) || this.measure?.nodes.has(id) === true;
    }

    /**
     * Adds multiple nodes to the graph, as a write of their own: a load running beside it (waiting
     * on its next chunk) does not count them as its rows (issue #5416).
     * @param nodes - Array of node data objects
     * @param idPath - JMESPath expression to extract node ID from data, or undefined for the
     *     configured one
     * @param writer - the graph primitives to write through
     */
    addNodes(
        nodes: readonly Record<string | number, unknown>[],
        idPath: string | undefined,
        writer: GraphWriter,
    ): void {
        this.outsideLoad(() => {
            this.addNodeRows(nodes, idPath, writer);
        });
        this.recordParents(nodes, idPath, writer);
    }

    /**
     * Read a `parent` key on plain node records as containment, as a Cytoscape.js compound node
     * is read: each node joins the group its parent names, which is drawn around its members.
     *
     * ponytail: a parent named before the graph holds it (a later batch) is not read; read it
     * when that group's own record arrives if callers send children first.
     * @param nodes - The records just added.
     * @param idPath - Where a record holds its id, or undefined for the configured path.
     * @param writer - The graph primitives to write through.
     */
    private recordParents(
        nodes: readonly Record<string | number, unknown>[],
        idPath: string | undefined,
        writer: GraphWriter,
    ): void {
        const query = idPath ?? this.host.dataConfig().knownFields.nodeIdPath;
        const joined = new Map<NodeIdType, NodeIdType[]>();
        for (const node of nodes) {
            const { parent } = node;
            if (typeof parent !== "string" && typeof parent !== "number") {
                continue;
            }

            const id = this.heldNode(searchRecord(node, query) as NodeIdType);
            const group = this.heldNode(parent);
            if (id !== undefined && group !== undefined && group !== id) {
                const members = joined.get(group) ?? [];
                members.push(id);
                joined.set(group, members);
            }
        }

        if (joined.size > 0) {
            const groups = withMembers(containersOf(writer.graphValue(GROUPS_VALUE)), joined);
            writer.setGraphValues({ [GROUPS_VALUE]: Object.freeze(groups) });
        }
    }

    /**
     * Run a write that is not the running load's with no load state, and give the load its state
     * back after: the write is synchronous, so nothing of the load runs in between.
     * @param write - The write.
     */
    private outsideLoad(write: () => void): void {
        const inLoad = this.supplied !== null || this.loadTally !== null;
        const held = {
            loadTally: this.loadTally,
            loadEndpoints: this.loadEndpoints,
            made: [...this.loadMadeEndpoints],
            ownEdges: [...this.loadOwnEdges],
            leaveOutUnmatched: this.leaveOutUnmatched,
            leftOutEdges: this.leftOutEdges,
            leftOutEnds: this.leftOutEnds,
            loadEdgeLines: this.loadEdgeLines,
            loadNodeLines: this.loadNodeLines,
            duplicateIds: this.duplicateIds,
            updateExisting: this.updateExisting,
            loadBeganWithNodes: this.loadBeganWithNodes,
            measure: this.measure,
            supplied: this.supplied,
        };
        this.loadTally = null;
        this.storedPairs = null;
        this.loadEndpoints = null;
        this.loadMadeEndpoints.clear();
        this.loadOwnEdges.clear();
        this.leaveOutUnmatched = false;
        this.leftOutEdges = [];
        this.leftOutEnds = null;
        this.loadEdgeLines = null;
        this.loadNodeLines = null;
        this.duplicateIds = "first";
        this.updateExisting = null;
        this.loadBeganWithNodes = false;
        this.measure = null;
        this.supplied = null;
        const before = inLoad ? this.heldCounts() : null;
        try {
            write();
        } finally {
            if (before !== null) {
                // What the load's own count of what it added leaves out.
                const after = this.heldCounts();
                this.besideAdded = {
                    nodes: this.besideAdded.nodes + after.nodes - before.nodes,
                    edges: this.besideAdded.edges + after.edges - before.edges,
                };
            }

            ({
                loadTally: this.loadTally,
                loadEndpoints: this.loadEndpoints,
                leaveOutUnmatched: this.leaveOutUnmatched,
                leftOutEdges: this.leftOutEdges,
                leftOutEnds: this.leftOutEnds,
                loadEdgeLines: this.loadEdgeLines,
                loadNodeLines: this.loadNodeLines,
                duplicateIds: this.duplicateIds,
                updateExisting: this.updateExisting,
                loadBeganWithNodes: this.loadBeganWithNodes,
                measure: this.measure,
                supplied: this.supplied,
            } = held);
            this.loadMadeEndpoints.clear();
            for (const id of held.made) {
                this.loadMadeEndpoints.add(id);
            }
            this.loadOwnEdges.clear();
            for (const edge of held.ownEdges) {
                this.loadOwnEdges.add(edge);
            }
        }
    }

    /**
     * Add node records, counting them as the running load's rows when one runs: the chunk
     * reader's entry, and {@link addNodes}'s with the load state set aside.
     * @param nodes - Array of node data objects
     * @param idPath - JMESPath expression to extract node ID from data, or undefined for the
     *     configured one
     * @param writer - the graph primitives to write through
     */
    private addNodeRows(
        nodes: readonly Record<string | number, unknown>[],
        idPath: string | undefined,
        writer: GraphWriter,
    ): void {
        this.logger.debug("Adding nodes", { count: nodes.length });

        // Records handed over, counted before any of them is skipped as already known, because
        // this is the number a progress bar is driven by and the number the report contrasts with
        // the nodes the graph ends up holding.
        if (this.loadTally !== null) {
            this.loadTally.nodeRecords += nodes.length;
        }

        // create path to node ids
        const query = idPath ?? this.host.dataConfig().knownFields.nodeIdPath;
        const axes = this.host.dataConfig().knownFields;

        // The ids first, so the ceiling is checked against the nodes this batch would ADD (a
        // re-supplied node costs nothing) and checked before any of them is created: a batch
        // the renderer cannot hold is refused whole, not half-applied.
        // A node an earlier edge created is in the builder, and so in `heldCounts`, without a
        // render object yet: its row is not fresh, or the ceiling counts it twice.
        // Read without bringing a let-go builder back: a batch refused here writes nothing.
        const { ids, fresh } = this.freshNodeIds(nodes, query);
        this.refuseNodesAboveCeiling(this.heldCounts().nodes, fresh.size);
        this.host.nodesArriving?.(fresh.size);

        for (const [i, node] of nodes.entries()) {
            const nodeId = ids[i];
            const ordinal = (this.loadTally?.nodeRecords ?? 0) - nodes.length + i + 1;
            if (this.loadTally !== null && this.loadRowSkipped(nodeId, node, writer, this.loadTally, ordinal)) {
                continue;
            }

            this.noteRow(nodeId, ordinal, node);

            if (this.hasNode(nodeId)) {
                if (MADE_RECORDS.has(writer.nodeRecord(nodeId) ?? {})) {
                    // A node an edge made holds only its id: the first record that names it is
                    // its own record, whatever the repeat policy says about a declared one.
                    writer.setAttributes("node", nodeId, frozenRecord(node), true);
                } else if (this.updateExisting === true && this.host.hasNode(nodeId)) {
                    writer.setAttributes("node", nodeId, frozenRecord(withHeldLoads(node, writer.nodeRecord(nodeId))));
                } else {
                    this.keepHeld(nodeId, node, writer);
                }

                continue;
            }

            // The store is what gives the node its dense row; INVALID_INDEX comes back for an id
            // graph-format will not take, and the host draws the node anyway.
            // Frozen once, here, so the render object holds the record the graph slice holds.
            const record = frozenRecord(node);
            const { index } = writer.addNode(nodeId, record, readSeedPosition(node, axes));
            this.noteMade(nodeId);
            this.host.nodeStored(nodeId, record, index);
        }

        // The records this batch merged into nodes already held, after every one is written.
        writer.announce();
        if (nodes.length > 0) {
            this.host.nodesArrived(nodes.length);
        }
    }

    /**
     * A merge keeping a held node (`existing: "keep"`): its values stand, and the row fills only the
     * columns it lacks, as the steps build's `keep` clash rule does (#10898). A kept node still
     * answers to every load that brought it (issue #9705).
     * @param nodeId - The node.
     * @param node - The incoming row.
     * @param writer - The writer.
     */
    private keepHeld(nodeId: NodeIdType, node: Record<string, unknown>, writer: GraphWriter): void {
        const held = writer.nodeRecord(nodeId) ?? {};
        const fill =
            this.updateExisting !== null && this.host.hasNode(nodeId)
                ? Object.entries(node).filter(([name]) => held[name] === undefined || held[name] === null)
                : [];
        const values: Record<string, unknown> = Object.fromEntries(fill);
        if (SOURCE_ATTR.loads in node) {
            values[SOURCE_ATTR.loads] = withHeldLoads(node, held)[SOURCE_ATTR.loads];
        }
        if (Object.keys(values).length > 0) {
            writer.setAttributes("node", nodeId, frozenRecord(values));
        }
    }

    /**
     * Count one node record of a load against the load's tally, and say whether it adds no node:
     * a record with no usable id is rejected, and one repeating an id an earlier record of the
     * same load gave is a duplicate, kept out (`"first"`), folded into the first (`"merge"`) or
     * refused (`"refuse"`, `E_DUPLICATE_ID`; a measured load counts it instead).
     * @param id - The id the record gave.
     * @param record - The record.
     * @param writer - The graph primitives to write through.
     * @param tally - The load's tally.
     * @param ordinal - The record's position among the load's node records, from 1.
     * @returns True when the record adds no node.
     * @throws A `GraphtyError` with `E_DUPLICATE_ID` under `"refuse"`.
     */
    private loadRowSkipped(
        id: NodeIdType,
        record: Record<string | number, unknown>,
        writer: GraphWriter,
        tally: ImportTally,
        ordinal: number,
    ): boolean {
        if (!isStorableId(id)) {
            const frozen = frozenRecord(record);
            tally.rejected++;
            tally.errors.push({ code: "refused-row", params: { rowsAre: "nodes" } });
            tally.refusedRows.push({ rowsAre: "nodes", record: frozen });
            keepRejectedRow(tally, lineOf(this.loadNodeLines, ordinal), frozen, "nodes");
            return true;
        }

        if (!tally.nodeIds.has(id)) {
            tally.nodeIds.add(id);
            return false;
        }

        tally.duplicateRows++;
        tally.duplicateIds.add(id);
        if (this.duplicateIds === "first") {
            tally.droppedRows.push({ id, record: frozenRecord(record) });
        }
        if (this.duplicateIds === "refuse" && this.measure === null) {
            throw new GraphtyError({
                code: "E_DUPLICATE_ID",
                source: "data",
                message: `Two node rows give the id ${JSON.stringify(id)}, and the load refuses duplicate ids.`,
                details: { id },
            });
        }

        if (this.duplicateIds === "merge" && this.measure === null) {
            // The first row's values stand; a repeat only fills a column the first left unset.
            const held = writer.nodeRecord(id) ?? {};
            const unset = Object.entries(record).filter(([name]) => held[name] === undefined || held[name] === null);
            if (unset.length > 0) {
                writer.setAttributes("node", id, frozenRecord(Object.fromEntries(unset)));
            }
        }

        return true;
    }

    /**
     * Add edge records to the graph, resolving their endpoints once for the whole batch.
     *
     * THREE THINGS HAPPEN HERE THAT USED TO HAPPEN ELSEWHERE OR NOT AT ALL.
     *
     * The endpoint spelling is decided once per batch and reported, rather than read from two
     * configured paths whose defaults disagreed with every guide the element ships. A batch whose
     * records answer none of the accepted spellings throws instead of quietly producing a graph
     * with nodes and no edges.
     *
     * A record naming an ordered pair the graph already holds is handed to the repeat policy,
     * which by default KEEPS it as a second edge. It used to be dropped before the store could
     * see it, which is why `statistics().repeatedEdgeCount` has always been zero.
     *
     * A record whose endpoint ids graph-format will not store is REJECTED and counted, rather than
     * becoming a render object with no store row -- which is how an edge ended up permanently
     * visible and unfilterable.
     * @param edges - Array of edge data objects
     * @param options - the endpoint expressions and the repeat policy for this call
     * @param writer - the graph primitives to write through
     * @param ids - the element-assigned ids to give the edges back, by position, when named
     * @throws A `GraphtyError` with `E_EDGE_ENDPOINTS_UNRESOLVED` when no spelling answers, and
     *     with `E_DUPLICATE_EDGE` under the `"error"` repeat policy.
     */
    addEdges(
        edges: readonly Record<string | number, unknown>[],
        options: AddEdgesOptions | undefined,
        writer: GraphWriter,
        ids?: readonly (EdgeId | undefined)[],
    ): void {
        // A write of its own, not the rows of a load running beside it (issue #5416).
        this.outsideLoad(() => {
            this.addEdgeRows(edges, options, writer, ids);
        });
    }

    /**
     * Add edge records, counting them as the running load's rows when one runs: the chunk
     * reader's entry, and {@link addEdges}'s with the load state set aside.
     * @param edges - Array of edge data objects
     * @param options - the endpoint expressions and the repeat policy for this call
     * @param writer - the graph primitives to write through
     * @param ids - the element-assigned ids to give the edges back, by position, when named
     */
    private addEdgeRows(
        edges: readonly Record<string | number, unknown>[],
        options: AddEdgesOptions | undefined,
        writer: GraphWriter,
        ids?: readonly (EdgeId | undefined)[],
    ): void {
        const rows = this.beginEdgeRows(edges, options, writer, ids);
        let at = 0;
        for (const edge of edges) {
            rows.add(edge, at);
            at++;
        }

        rows.end();
    }

    /**
     * Start an {@link addEdgeRows} batch: resolve its endpoints and refuse it above the ceiling, then hand back the
     * write of each record and the batch's end, so a caller may write the records in slices.
     * @param edges - Array of edge data objects
     * @param options - the endpoint expressions and the repeat policy for this call
     * @param writer - the graph primitives to write through
     * @param ids - the element-assigned ids to give the edges back, by position, when named
     * @returns The write of one record at its position in `edges`, and the end of the batch.
     */
    private beginEdgeRows(
        edges: readonly Record<string | number, unknown>[],
        options: AddEdgesOptions | undefined,
        writer: GraphWriter,
        ids?: readonly (EdgeId | undefined)[],
    ): { add(edge: Record<string | number, unknown>, at: number): void; end(): void } {
        this.logger.debug("Adding edges", { count: edges.length });

        const { knownFields } = this.host.dataConfig();
        const endpoints = this.endpointsFor(edges, options);
        const policy = options?.repeated ?? knownFields.repeatedEdges;
        const recordIdPath = knownFields.edgeIdPath;
        if (options?.repeatedScope === "held") {
            this.indexRecordIds(recordIdPath, writer);
        }
        const weightPath = options?.weight === undefined ? knownFields.edgeWeightPath : options.weight;
        const legacyFallback = options?.weight === undefined;
        const tally = this.loadTally ?? newImportTally();
        let legacyWeights = 0;
        this.storedPairs = this.pairsFor();

        // Decided before any record is stored: a batch the renderer cannot hold is refused whole,
        // so a caller never finds the first part of it held and the rest missing.
        this.refuseAboveCeiling(
            "edges",
            this.heldCounts().edges,
            this.edgesAdded(edges, endpoints, policy, writer),
            this.ceilings().edgesDrawn,
        );
        this.refuseNodesAboveCeiling(this.heldCounts().nodes, this.endpointNodesAdded(edges, endpoints));

        const batch: EdgeBatch = {
            endpoints,
            policy,
            recordIdPath,
            weightPath,
            legacyFallback,
            tally,
            // A load's own edges span all its chunks; a lone `addEdges` call's span that call.
            ...(options?.repeatedScope === "held"
                ? { ownEdges: this.loadTally === null ? new Set<number>() : this.loadOwnEdges }
                : {}),
            ownPolicy: knownFields.repeatedEdges,
            meaning: knownFields.edgeWeightMeaning,
            ...(ids === undefined ? {} : { ids }),
        };
        if (this.loadTally === null) {
            // An earlier push that threw mid-batch was rolled back, and the endpoints it noted
            // with it: they are not this batch's to draw.
            this.loadMadeEndpoints.clear();
        }

        this.host.edgesArriving?.(edges.length);
        return {
            add: (edge, at) => {
                if (this.addEdgeRecord(edge, batch, writer, batch.ids?.[at])) {
                    legacyWeights++;
                }
            },
            end: () => {
                this.endEdgeRows(edges, batch, writer, legacyWeights);
            },
        };
    }

    /**
     * End an {@link addEdgeRows} batch once every record is written.
     * @param edges - The batch's records.
     * @param batch - What the batch was resolved to.
     * @param writer - The graph primitives to write through.
     * @param legacyWeights - How many weights were read from the legacy `value` key.
     */
    private endEdgeRows(
        edges: readonly Record<string | number, unknown>[],
        batch: EdgeBatch,
        writer: GraphWriter,
        legacyWeights: number,
    ): void {
        const { endpoints, policy, recordIdPath, weightPath, tally } = batch;
        if (legacyWeights > 0) {
            // One line per burst, not per edge: this is a deprecation signal, not a per-record
            // warning, and a 50k-edge load would otherwise write 50k of them.
            this.logger.debug("edge weight read from the legacy 'value' key; set data.knownFields.edgeWeightPath", {
                count: legacyWeights,
                edgeWeightPath: weightPath,
            });
        }

        if (this.loadTally === null) {
            // A push of records has no enclosing load to draw the endpoints its edges made at
            // its end (#3192): give them their records now, and the pass that draws the graph
            // slice builds them, or the store holds them and nothing draws them.
            this.recordMadeEndpoints(writer);
            this.loadMadeEndpoints.clear();
            // Only a load's next chunk reuses the pair index (`pairsFor`); outside one it is
            // garbage that would hold one Set per source node until the next batch.
            this.storedPairs = null;
            // A push of records rather than a file, so there is no enclosing load to seal the
            // report. Seal one here, or `session.data.lastImport()` would answer about the last
            // FILE for a graph whose edges came from a consumer's own array.
            const sealed = sealImportReport(tally, {
                format: "records",
                endpoints,
                policy,
                idPath: recordIdPath,
                ...this.heldCounts(),
            });
            writer.setGraphValues({
                importReport:
                    this.host.batched?.() === true
                        ? Object.freeze({ ...sealed, path: edgesPath(edges, policy, weightPath) })
                        : sealed,
            });
        }

        if (edges.length > 0) {
            this.host.edgesArrived(edges.length);
        }
    }

    /**
     * Add one edge record of an `addEdges` batch: leave it out, merge it as a repeat, or store it.
     * @param edge - The edge record.
     * @param batch - What the whole batch was resolved to.
     * @param writer - The graph primitives to write through.
     * @param given - The element-assigned id to give it back, when the call names one.
     * @returns True when its weight was read from the legacy `value` key.
     */
    private addEdgeRecord(
        edge: Record<string | number, unknown>,
        batch: EdgeBatch,
        writer: GraphWriter,
        given?: EdgeId,
    ): boolean {
        const { endpoints, tally, weightPath } = batch;
        tally.edgeRecords++;
        const ends = [readEndpoint(edge, endpoints.source), readEndpoint(edge, endpoints.target)];
        const [srcNodeId, dstNodeId] = (
            this.loadTally === null ? ends : ends.map((end) => loadedKey(end))
        ) as NodeIdType[];
        if (this.loadTally !== null && this.isUnmatched(edge, srcNodeId, dstNodeId, this.loadTally)) {
            this.keepLeftOut(edge, srcNodeId, dstNodeId, endpoints, tally.edgeRecords);
            tally.edgeIds.push(null);
            return false;
        }

        const weight = resolveEdgeWeight(edge, weightPath, batch.legacyFallback);
        const legacy = weight.source === "legacy";
        if (weight.source !== "default") {
            tally.weightsResolvedFrom = weight.source;
            tally.weightsAttribute = legacy ? "value" : weightPath;
        }

        const recordId = batch.recordIdPath === null ? undefined : readEndpoint(edge, batch.recordIdPath);
        const record = frozenRecord(edge);
        const repeat = { record, weight: weight.weight, sourceId: srcNodeId, targetId: dstNodeId };
        if (this.repeatConsumed(repeat, recordId, batch, writer)) {
            return legacy;
        }

        // The STORE takes the edge now, whether or not the endpoints have render objects:
        // the builder creates a missing endpoint itself, so the snapshot is complete while
        // the scene is still catching up. Remember which, to draw them once the batch (or, for
        // a load, the whole load) is in.
        this.rememberMadeEndpoints(srcNodeId, dstNodeId);

        const { index: edgeIndex, edgeId } = writer.addEdge(
            srcNodeId,
            dstNodeId,
            weight.weight,
            record,
            isStorableRecordId(recordId) ? recordId : undefined,
            given === undefined ? undefined : edgeCounterOf(given),
        );
        if (edgeIndex === INVALID_INDEX) {
            // graph-format will not hold an edge between these ids -- most often because the
            // record does not answer the endpoint expressions at all, so both came back null.
            // It gets no row, no counter and no render object, which is what makes "every Edge
            // has a store row" an invariant everything downstream can rely on.
            tally.rejected++;
            tally.errors.push({ code: "refused-row", params: { rowsAre: "edges" } });
            tally.refusedRows.push({ rowsAre: "edges", record });
            const unusable = EDGE_ENDS.filter((_, at) => !isStorableId(at === 0 ? srcNodeId : dstNodeId));
            keepRejectedRow(tally, lineOf(this.loadEdgeLines, tally.edgeRecords), record, "edges", unusable);
            tally.edgeIds.push(null);
            return legacy;
        }

        const run = this.meaningRuns.at(-1);
        if (given === undefined && run?.meaning !== batch.meaning) {
            this.meaningRuns.push({ from: edgeId, meaning: batch.meaning });
        }

        if (isStorableRecordId(recordId)) {
            this.edgesByRecordId.set(recordId, edgeIndex);
            tally.edgesById++;
        } else {
            tally.edgesByPosition++;
        }

        batch.ownEdges?.add(edgeIndex);
        this.notePair(srcNodeId, dstNodeId, writer.store);
        tally.edgeIds.push(edgeIdOf(edgeId));
        this.noteSupplied(edgeIdOf(edgeId), srcNodeId, dstNodeId, { record, ends: endpoints });
        this.host.edgeStored({ record, sourceId: srcNodeId, targetId: dstNodeId, edgeIndex, edgeId });
        return legacy;
    }

    /**
     * Hand an edge record naming a pair the graph already holds to the repeat policy.
     * @param repeat - The record, its weight and its endpoints.
     * @param repeat.record - The frozen edge record.
     * @param repeat.weight - Its weight.
     * @param repeat.sourceId - Its source id.
     * @param repeat.targetId - Its target id.
     * @param recordId - The record's own id, when the batch reads one.
     * @param batch - What the whole batch was resolved to.
     * @param writer - The graph primitives to write through.
     * @returns True when the policy consumed the record, so it is not stored as a new edge.
     */
    private repeatConsumed(
        repeat: {
            readonly record: Record<string | number, unknown>;
            readonly weight: number;
            readonly sourceId: NodeIdType;
            readonly targetId: NodeIdType;
        },
        recordId: unknown,
        batch: EdgeBatch,
        writer: GraphWriter,
    ): boolean {
        const { policy, tally } = batch;
        const known = this.knownEdgeFor(
            repeat.sourceId,
            repeat.targetId,
            recordId,
            this.reducesWith(repeat.record, batch, writer),
        );
        if (known !== null && this.foldsRow(known.edgeIndex, recordId, writer)) {
            // Under `duplicateIds: "merge"`, a row repeating an edge id an earlier row of the load
            // gave is that edge: the first row's values stand, the repeat only fills unset columns.
            tally.repeatedSeen++;
            tally.repeatedMerged++;
            const held = writer.edgeRecord(known.edgeIndex) ?? {};
            const unset = Object.entries(repeat.record).filter(
                ([name]) => held[name] === undefined || held[name] === null,
            );
            if (unset.length > 0) {
                writer.setAttributes(
                    "edge",
                    edgeIdOf(writer.store.edgeIdAt(known.edgeIndex)),
                    Object.fromEntries(unset),
                );
            }

            tally.edgeIds.push(null);
            return true;
        }

        if (known !== null) {
            tally.repeatedSeen++;
            const own = batch.ownEdges?.has(known.edgeIndex) === true;
            if (this.mergeRepeat(known, repeat, own ? batch.ownPolicy : policy, batch, writer)) {
                if (!own) {
                    this.keptByReimport(known.edgeIndex, recordId, batch, writer);
                }

                // The edge it repeats is one this load supplied too.
                this.noteSupplied(edgeIdOf(writer.store.edgeIdAt(known.edgeIndex)), repeat.sourceId, repeat.targetId, {
                    record: repeat.record,
                    ends: batch.endpoints,
                });
                tally.edgeIds.push(null);
                return true;
            }

            return false;
        }

        if (!this.measuredRepeat(repeat, recordId, batch)) {
            return false;
        }

        tally.repeatedSeen++;
        return this.countRepeat(policy, tally);
    }

    /**
     * Whether an edge row folds into the edge an earlier row of the same load gave its edge id:
     * the load merges repeated ids, and the row names its edge by id.
     * @param edgeIndex - The edge the row's id names.
     * @param recordId - The row's edge id.
     * @param writer - The graph primitives to write through.
     * @returns True when it folds.
     */
    private foldsRow(edgeIndex: number, recordId: unknown, writer: GraphWriter): boolean {
        return (
            this.duplicateIds === "merge" &&
            this.measure === null &&
            isStorableRecordId(recordId) &&
            this.supplied?.edges.has(edgeIdOf(writer.store.edgeIdAt(edgeIndex))) === true
        );
    }

    /**
     * Remember the endpoints of an edge that the store will create because no node record named
     * them, so the load, or the batch outside a load, draws them at its end.
     * @param ids - The edge's endpoint ids.
     */
    private rememberMadeEndpoints(...ids: NodeIdType[]): void {
        for (const id of ids) {
            if (isStorableId(id) && !this.host.store().builder.hasNode(id)) {
                this.loadMadeEndpoints.add(id);
                this.supplied?.made.add(id);
            }
        }
    }

    /**
     * Count an edge record of a load that names a node no node record holds (nor the graph, for a
     * merge), and say whether the load leaves it out. Checked before the edge is stored, because storing it makes the node.
     * @param edge - The edge record, kept with its reason in the report's `rows`.
     * @param source - The source id.
     * @param target - The target id.
     * @param tally - The load's counters.
     * @returns True when the edge is to be left out.
     */
    private isUnmatched(
        edge: Readonly<Record<string | number, unknown>>,
        source: NodeIdType,
        target: NodeIdType,
        tally: ImportTally,
    ): boolean {
        // With no node records and no graph to name, every node comes from the edges: none is missing.
        if (tally.nodeRecords === 0 && !this.loadBeganWithNodes) {
            return false;
        }

        const missing = EDGE_ENDS.map((end, at) => ({ end, id: at === 0 ? source : target })).filter(
            ({ id }) => isStorableId(id) && (tally.unmatchedValues.has(id) || !this.hasNode(id)),
        );
        if (missing.length === 0) {
            return false;
        }

        tally.unmatchedRows++;
        for (const { id } of missing) {
            tally.unmatchedValues.add(id);
        }

        keepUnmatchedRow(tally, lineOf(this.loadEdgeLines, tally.edgeRecords), frozenRecord(edge), missing);

        return this.leaveOutUnmatched;
    }

    /**
     * How many nodes this batch of edges would create: endpoints the graph does not hold yet,
     * which the builder creates with the edge. None when unmatched edges are being left out,
     * since an edge naming a missing node is then dropped rather than creating it.
     * @param edges - the batch's records
     * @param endpoints - the endpoint expressions
     * @returns the count
     */
    private endpointNodesAdded(
        edges: readonly Record<string | number, unknown>[],
        endpoints: ResolvedEndpoints,
    ): number {
        const tally = this.loadTally;
        if (tally !== null && this.leaveOutUnmatched && (tally.nodeRecords > 0 || this.loadBeganWithNodes)) {
            return 0;
        }

        const { builder } = this.host.store();
        const fresh = new Set<NodeIdType>();
        for (const edge of edges) {
            for (const id of [readEndpoint(edge, endpoints.source), readEndpoint(edge, endpoints.target)]) {
                if (isStorableId(id) && !builder.hasNode(id) && this.measure?.nodes.has(id) !== true) {
                    fresh.add(id);
                }
            }
        }

        return fresh.size;
    }

    /**
     * The ids of some node records, and those of them the graph does not hold yet.
     * @param nodes - The records.
     * @param query - Where a record holds its id.
     * @returns Each record's id, in order, and the set of ids a write of them would add.
     */
    private freshNodeIds(
        nodes: readonly Record<string | number, unknown>[],
        query: string,
    ): { ids: NodeIdType[]; fresh: Set<NodeIdType> } {
        const { reads } = this.host.store();
        const ids = nodes.map(
            (node) =>
                (this.loadTally === null
                    ? searchRecord(node, query)
                    : loadedKey(searchRecord(node, query))) as NodeIdType,
        );
        const fresh = new Set(ids.filter((id) => !this.hasNode(id) && !(isStorableId(id) && reads.hasNode(id))));
        return { ids, fresh };
    }

    /**
     * Refuse a replacement node set the renderer cannot hold, before the caller removes anything:
     * the node half of {@link Ingest.refuseReplacement}, counted against an emptied graph.
     * @param nodes - the nodes the graph should hold afterwards
     * @param idPath - where a record's id is; the configured node id path when unset
     * @throws A `GraphtyError` with `E_TOO_LARGE` when the new set is past the ceiling.
     */
    refuseNodeReplacement(nodes: readonly Record<string | number, unknown>[], idPath?: string): void {
        const query = idPath ?? this.host.dataConfig().knownFields.nodeIdPath;
        const ids = new Set(nodes.map((node) => searchRecord(node, query)));
        this.refuseNodesAboveCeiling(0, ids.size);
    }

    /**
     * Refuse a replacement edge set the renderer cannot hold, before the caller removes anything.
     *
     * Removing first and letting `addEdges` refuse would leave a host that assigned too many edges
     * with its old edges gone and none of the new ones held, which is neither the graph it had nor
     * the one it asked for. The new batch is counted against an emptied graph, since the old edges
     * are what it replaces; a pending edge, whose endpoints have not arrived, survives the replace.
     * @param edges - the edges the graph should hold afterwards
     * @param replaced - how many held edges the replacement removes
     * @param options - the endpoint expressions and the repeat policy for this call
     * @throws A `GraphtyError` with `E_TOO_LARGE` when the new set is past the ceiling.
     */
    refuseReplacement(edges: Record<string | number, unknown>[], replaced: number, options?: AddEdgesOptions): void {
        const surviving = this.host.store().reads.edgeCount - replaced;
        const policy = options?.repeated ?? this.host.dataConfig().knownFields.repeatedEdges;
        this.refuseAboveCeiling(
            "edges",
            surviving,
            this.edgesAdded(edges, this.endpointsFor(edges, options), policy, null),
            this.ceilings().edgesDrawn,
        );
    }

    /**
     * Keep one left-out edge row with its source (the first {@link LEFT_OUT_KEPT}), with its line
     * when the load reads a draft, and note the columns its ends were read from.
     * @param edge - the row.
     * @param source - its source end.
     * @param target - its target end.
     * @param endpoints - where the ends were read from.
     * @param ordinal - the row's position among the load's edge records, from 1.
     */
    private keepLeftOut(
        edge: Readonly<Record<string | number, unknown>>,
        source: NodeIdType,
        target: NodeIdType,
        endpoints: ResolvedEndpoints,
        ordinal: number,
    ): void {
        if (this.leftOutEdges.length >= LEFT_OUT_KEPT) {
            return;
        }

        const line = this.loadEdgeLines === null ? undefined : (this.loadEdgeLines[ordinal - 1] ?? ordinal);
        // The ends `isUnmatched` just counted as missing, by the same test.
        const missingValues = this.loadTally?.unmatchedValues;
        const missingEnds = (["source", "target"] as const).filter((end) => {
            const id = end === "source" ? source : target;
            return isStorableId(id) && (missingValues?.has(id) === true || !this.hasNode(id));
        });
        this.leftOutEdges.push(leftOutEdge(edge, source, target, endpoints, line, missingEnds));
        const [sourceColumn, targetColumn] = [columnOf(endpoints.source), columnOf(endpoints.target)];
        if (this.leftOutEnds === null && sourceColumn !== null && targetColumn !== null) {
            this.leftOutEnds = { source: sourceColumn, target: targetColumn };
        }
    }

    /**
     * The endpoint expressions this batch is read with, resolved once per load rather than once
     * per batch when a load is in progress.
     * @param edges - the batch's records
     * @param options - the caller's overrides, if any
     * @returns the expressions
     */
    private endpointsFor(
        edges: readonly Record<string | number, unknown>[],
        options: AddEdgesOptions | undefined,
    ): ResolvedEndpoints {
        if (options?.source !== undefined && options.target !== undefined) {
            // Through resolveEndpoints so a malformed declared expression is refused with
            // E_OPTION_RANGE instead of reading null for every record.
            const declared = resolveEndpoints(edges, { source: options.source, target: options.target });
            if (this.loadTally !== null && edges.length > 0) {
                // The load's answer too, so its report (and the columns' roles) name the columns
                // the reader chose rather than the configured defaults it never read.
                this.loadEndpoints = declared;
            }
            return declared;
        }

        if (this.loadEndpoints !== null) {
            return this.loadEndpoints;
        }

        const { knownFields } = this.host.dataConfig();
        const resolved = resolveEndpoints(edges, {
            source: options?.source ?? knownFields.edgeSrcIdPath,
            target: options?.target ?? knownFields.edgeDstIdPath,
        });

        if (this.loadTally !== null && edges.length > 0) {
            // A load is in progress and this is the first chunk that carried edge records, so this
            // answer is the load's answer from here on.
            this.loadEndpoints = resolved;
        }

        return resolved;
    }

    /**
     * The pair map a batch starting now may use: the load's own while the store holds exactly the
     * edges it stored, a new one when the store holds no edge, else none.
     * @returns the map, or null to ask the host per pair
     */
    private pairsFor(): StoredPairs | null {
        if (this.host.batched?.() !== true) {
            return null;
        }

        const store = this.host.store();
        const edges = store.reads.edgeCount;
        const held = this.storedPairs;
        // Outside a load each batch starts its own: between two pushes anything may write edges.
        if (
            held !== null &&
            this.loadTally !== null &&
            held.load === this.loadTally &&
            held.store === store &&
            held.edges === edges
        ) {
            return held;
        }

        return edges === 0 ? { store, load: this.loadTally, edges: 0, bySource: new Map() } : null;
    }

    /**
     * Remember the pair an edge was stored between, when a pair map is kept.
     * @param sourceId - its source
     * @param targetId - its target
     * @param store - the store it went into
     */
    private notePair(sourceId: NodeIdType, targetId: NodeIdType, store: GraphStore): void {
        const pairs = this.storedPairs;
        if (pairs === null) {
            return;
        }

        pairs.edges = store.reads.edgeCount;
        let targets = pairs.bySource.get(sourceId);
        if (targets === undefined) {
            targets = new Set();
            pairs.bySource.set(sourceId, targets);
        }

        targets.add(targetId);
    }

    /**
     * A replacing re-import keeps a held edge: it takes the identity its row names under the id path
     * in force, the only place a changed path reaches identity (#11997). Any other ingest leaves it.
     * @param edgeIndex - the held edge's row
     * @param recordId - the row's own id, when the batch reads one
     * @param batch - the batch, a replacing re-import when it keeps its own edges apart
     * @param writer - the graph primitives
     */
    private keptByReimport(edgeIndex: number, recordId: unknown, batch: EdgeBatch, writer: GraphWriter): void {
        if (batch.ownEdges !== undefined) {
            writer.rekeyEdge(edgeIndex, isStorableRecordId(recordId) ? recordId : undefined);
        }
    }

    /**
     * Index the held edges by the record id path in force, once per replacing re-import, so a row of
     * the newer copy finds the held edge its id names even when that edge was ingested under another
     * path (#11997). It re-keys nothing: only the edges the re-import keeps take the new identity,
     * in {@link Ingest.repeatConsumed}, so configuring `edgeIdPath` alone never moves an identity.
     * @param path - `knownFields.edgeIdPath` now
     * @param writer - the graph primitives, to read the held edges
     */
    private indexRecordIds(path: string | null, writer: GraphWriter): void {
        // A load's chunks share its tally; a lone call has none and is indexed on its own.
        const owner = this.loadTally ?? {};
        if (owner === this.indexedFor) {
            return;
        }

        // With no id path the re-import's rows name no id, so the index is left as it is.
        if (path === null) {
            return;
        }

        this.indexedFor = owner;
        this.edgesByRecordId.clear();
        for (const [id, record] of writer.heldEdges()) {
            const recordId = readEndpoint(record, path);
            if (isStorableRecordId(recordId) && !this.edgesByRecordId.has(recordId)) {
                this.edgesByRecordId.set(recordId, writer.store.edgeIndexOf(edgeCounterOf(id)));
            }
        }
    }

    /**
     * The edge a record repeats, or null when it repeats none.
     * @param sourceId - the source endpoint id
     * @param targetId - the target endpoint id
     * @param recordId - the value of `knownFields.edgeIdPath`, when one is configured
     * @param reduces - whether a held edge between the pair is one the record may reduce into
     * @returns the existing edge, or null
     */
    private knownEdgeFor(
        sourceId: NodeIdType,
        targetId: NodeIdType,
        recordId: unknown,
        reduces: (edgeIndex: number) => boolean,
    ): K | null {
        if (isStorableRecordId(recordId)) {
            // A record identifier is a stronger statement than a repeated pair: the consumer said
            // these two records are the same edge.
            const edgeIndex = this.edgesByRecordId.get(recordId);
            return edgeIndex === undefined ? null : this.host.edgeAt(edgeIndex);
        }

        // The oldest edge between the pair is the one a merge policy folds into, so that `first`
        // and `last` mean what they say when three records name one pair.
        // A pair the map has never seen has no edge; one it has is asked of the host, which
        // knows the oldest of them, built or pending. Only a real repeat pays that question.
        if (this.storedPairs !== null && this.storedPairs.bySource.get(sourceId)?.has(targetId) !== true) {
            return null;
        }

        return this.host.edgesBetween(sourceId, targetId).find((known) => reduces(known.edgeIndex)) ?? null;
    }

    /**
     * Which held edges between its pair a record may reduce into (design 3.8): edges of its own
     * type only, and under a policy that combines weights only edges of its own weight meaning.
     * @param record - the record
     * @param batch - its batch's repeat policy and weight meaning
     * @param batch.policy - the repeat policy
     * @param batch.meaning - the weight meaning
     * @param writer - the graph primitives, to read a held edge's record
     * @returns the test, by the held edge's row
     */
    private reducesWith(
        record: Readonly<Record<string | number, unknown>>,
        batch: { readonly policy: DuplicatePolicy; readonly meaning: string | null },
        writer: GraphWriter,
    ): (edgeIndex: number) => boolean {
        const repeat = { type: recordType(record), meaning: batch.meaning };
        return (edgeIndex) =>
            reducesInto(
                {
                    type: recordType(writer.edgeRecord(edgeIndex)),
                    meaning: this.meaningAt(writer.store.edgeIdAt(edgeIndex)),
                },
                repeat,
                batch.policy,
            );
    }

    /**
     * The weight meaning an edge was stored under, from {@link meaningRuns}.
     * @param counter - the edge's counter
     * @returns the meaning, or undefined when the edge predates every run
     */
    meaningAt(counter: number): string | null | undefined {
        for (let at = this.meaningRuns.length - 1; at >= 0; at--) {
            if (this.meaningRuns[at].from <= counter) {
                return this.meaningRuns[at].meaning;
            }
        }

        return undefined;
    }

    /**
     * Whether a measured merge's record repeats an edge of the graph it is measured against, which
     * the scratch session does not hold. Matched by pair, type and weight meaning, as `knownEdgeFor`
     * matches a record with no file id.
     * ponytail: a record with a file id is never matched here, since the graph's file ids are not
     * handed over; hand them over when a consumer reports repeats by id.
     * @param repeat - the repeating record and its ends
     * @param repeat.record - the record
     * @param repeat.sourceId - the source endpoint id
     * @param repeat.targetId - the target endpoint id
     * @param recordId - the record's file id, if any
     * @param batch - its batch's repeat policy and weight meaning
     * @returns true when it repeats one
     */
    private measuredRepeat(
        repeat: {
            readonly record: Readonly<Record<string | number, unknown>>;
            readonly sourceId: NodeIdType;
            readonly targetId: NodeIdType;
        },
        recordId: unknown,
        batch: EdgeBatch,
    ): boolean {
        const held = this.measure?.pairs?.get(pairKey(repeat.sourceId, repeat.targetId));
        const group = { type: recordType(repeat.record), meaning: batch.meaning };
        return (
            held !== undefined &&
            !isStorableRecordId(recordId) &&
            held.some((edge) => reducesInto(edge, group, batch.policy))
        );
    }

    /**
     * Count what the repeat policy would do with a measured repeat, writing nothing: there is no
     * edge here to fold it into, and the weight it would take is not part of a report.
     * @param policy - the repeat policy
     * @param tally - the load's counters
     * @returns true when the repeat would not become an edge of its own
     */
    private countRepeat(policy: DuplicatePolicy, tally: ImportTally): boolean {
        const { kind } = decideRepeat(policy, 0, 0);
        if (kind === "add") {
            tally.repeatedKept++;
            return false;
        }

        if (kind === "drop") {
            tally.repeatedDropped++;
        } else if (kind === "merge") {
            tally.repeatedMerged++;
        }

        // "refuse": a real load refuses with E_DUPLICATE_EDGE; a report counts it in `seen`.
        return true;
    }

    /**
     * The survivor's record with a combined weight in the attribute its weight is read from (the
     * survivor's own, else the repeat's), or null when neither record carries a weight attribute.
     * @param held - the survivor's record
     * @param repeat - the repeating record
     * @param weight - the combined weight
     * @param batch - where the batch's records keep their weight
     * @returns the record to store, or null to leave the survivor's as it is
     */
    private reweighed(
        held: GraphRecord | undefined,
        repeat: Record<string | number, unknown>,
        weight: number,
        batch: EdgeBatch,
    ): GraphRecord | null {
        if (held === undefined) {
            return null;
        }

        const keyOf = (record: Record<string | number, unknown>): string | null => {
            const { source } = resolveEdgeWeight(record, batch.weightPath, batch.legacyFallback);
            if (source === "default") {
                return null;
            }

            return source === "path" ? batch.weightPath : "value";
        };
        const key = keyOf(held) ?? keyOf(repeat);
        return key === null ? null : { ...held, [key]: weight };
    }

    /**
     * Apply the repeat policy to one record that names an edge the graph already holds.
     * @param known - the edge already present
     * @param repeat - the repeating record
     * @param repeat.record - the record itself
     * @param repeat.weight - its resolved weight
     * @param repeat.sourceId - the source endpoint id, for the error message
     * @param repeat.targetId - the target endpoint id, for the error message
     * @param policy - what to do about it
     * @param batch - the batch it belongs to: its counters and where its records keep their weight
     * @param writer - the graph primitives to write through
     * @returns true when the repeat has been dealt with and must not become an edge of its own
     * @throws A `GraphtyError` with `E_DUPLICATE_EDGE` under the `"error"` policy.
     */
    private mergeRepeat(
        known: K,
        repeat: {
            readonly record: Record<string | number, unknown>;
            readonly weight: number;
            readonly sourceId: NodeIdType;
            readonly targetId: NodeIdType;
        },
        policy: DuplicatePolicy,
        batch: EdgeBatch,
        writer: GraphWriter,
    ): boolean {
        const { tally } = batch;
        const { record, weight, sourceId, targetId } = repeat;
        const decision = decideRepeat(policy, writer.store.builder.edgeWeight(known.edgeIndex), weight);
        if (decision.kind === "add") {
            tally.repeatedKept++;
            return false;
        }

        if (decision.kind === "refuse") {
            throw duplicateEdgeError(sourceId, targetId, record, known.edgeIndex);
        }

        if (decision.kind === "drop") {
            tally.repeatedDropped++;
            return true;
        }

        // "the repeat's weight and attributes replace the existing edge's" under `last`. The other
        // three reducers keep the survivor's attributes, because there is no reading of `sum`
        // under which the last record's color is the group's color.
        // The other three write their combined weight into the survivor's weight attribute too, or
        // every reader of that attribute (data.edges, the table, a binding) sees the first row's.
        const next = decision.replaceRecord
            ? record
            : this.reweighed(writer.edgeRecord(known.edgeIndex), record, decision.weight, batch);
        writer.mergeEdge(known.edgeIndex, decision.weight, next);
        if (next !== null) {
            this.host.replaceEdgeRecord(known, next);
        }

        tally.repeatedMerged++;
        return true;
    }

    /**
     * How many edges a batch would add, by the same tests the ingest loop applies.
     *
     * A record whose endpoint ids graph-format will not store adds nothing (the loop rejects it).
     * Under the `keep` policy every other record is an edge. Under a folding policy a record that
     * repeats an edge the graph holds, or a record earlier in the same batch, folds into it and
     * adds nothing; a repeat is named the way `knownEdgeFor` names it, by record id when one is
     * configured and stored, else by the ordered endpoint pair and the edge's type.
     * @param edges - the batch
     * @param endpoints - the batch's endpoint expressions
     * @param policy - the repeat policy the batch is under
     * @param held - the graph primitives the held edges are read through, or null when every held
     *     edge is about to be removed, so none of them can be repeated
     * @returns the number of edges the batch would add
     */
    private edgesAdded(
        edges: readonly Record<string | number, unknown>[],
        endpoints: ResolvedEndpoints,
        policy: DuplicatePolicy,
        held: GraphWriter | null,
    ): number {
        const recordIdPath = this.host.dataConfig().knownFields.edgeIdPath;
        const seenIds = new Set<string | number>();
        const seenPairs = new Map<NodeIdType, Set<string>>();
        let adding = 0;

        for (const edge of edges) {
            const srcNodeId = readEndpoint(edge, endpoints.source);
            const dstNodeId = readEndpoint(edge, endpoints.target);
            if (!isStorableId(srcNodeId) || !isStorableId(dstNodeId)) {
                continue;
            }

            if (
                policy !== "keep" &&
                this.folds(edge, recordIdPath, { srcNodeId, dstNodeId, policy }, held, seenIds, seenPairs)
            ) {
                continue;
            }

            adding++;
        }

        return adding;
    }

    /**
     * Whether an edge record folds into an edge the graph holds or one earlier in the batch, and
     * if not, remember it as seen.
     * @param edge - the record
     * @param recordIdPath - where its record id is, or null when none is configured
     * @param ends - its ends and the batch's repeat policy
     * @param ends.srcNodeId - its source
     * @param ends.dstNodeId - its target
     * @param ends.policy - the repeat policy
     * @param held - the graph primitives held edges are read through, or null when none can repeat
     * @param seenIds - the record ids earlier in the batch
     * @param seenPairs - the endpoint pairs and types earlier in the batch, by source
     * @returns true when it adds nothing
     */
    private folds(
        edge: Record<string | number, unknown>,
        recordIdPath: string | null,
        ends: { readonly srcNodeId: NodeIdType; readonly dstNodeId: NodeIdType; readonly policy: DuplicatePolicy },
        held: GraphWriter | null,
        seenIds: Set<string | number>,
        seenPairs: Map<NodeIdType, Set<string>>,
    ): boolean {
        const { srcNodeId, dstNodeId, policy } = ends;
        const recordId = recordIdPath === null ? undefined : readEndpoint(edge, recordIdPath);
        if (held !== null) {
            const meaning = this.host.dataConfig().knownFields.edgeWeightMeaning;
            const reduces = this.reducesWith(edge, { policy, meaning }, held);
            if (this.knownEdgeFor(srcNodeId, dstNodeId, recordId, reduces) !== null) {
                return true;
            }
        }

        const pairs = seenPairs.get(srcNodeId) ?? new Set<string>();
        seenPairs.set(srcNodeId, pairs);
        // One batch reads one weight meaning, so within it only the type parts repeats.
        const pair = JSON.stringify([dstNodeId, recordType(edge) ?? null]);
        const repeatsBatch = isStorableRecordId(recordId) ? seenIds.has(recordId) : pairs.has(pair);
        if (repeatsBatch) {
            return true;
        }

        if (isStorableRecordId(recordId)) {
            seenIds.add(recordId);
        }

        pairs.add(pair);
        return false;
    }

    /**
     * Adopt the direction a file declared, and say out loud when the element could not.
     *
     * The element reports the direction its DATA declares, so that a file which says it is
     * undirected is not counted, measured or offered algorithms as though it were a digraph. What
     * it must never do is overrule the consumer: `data.directed` set to a boolean settles the
     * question and locks the builder, and this reports that rather than fighting it.
     * @param type - the data source type, for the log line
     * @param declaration - what the file said, or null when it said nothing
     * @param writer - the graph primitives to write through
     * @returns true once the question is settled and need not be asked again this import; false
     *     while the source has still declared nothing
     */
    private applyDeclaredDirection(type: string, declaration: DeclaredDirection | null, writer: GraphWriter): boolean {
        if (declaration === null) {
            return false;
        }

        const { store } = writer;
        const outcome: DirectionOutcome = writer.setDirected(declaration.directed, declaration.statedBy);
        if (outcome === "config-wins") {
            this.logger.info("File declares a direction the configuration has already settled", {
                type,
                fileDeclares: declaration.directed,
                statedBy: declaration.statedBy,
                configuredDirected: store.reads.directed,
            });
        } else if (outcome === "edges-present") {
            // Not a warning a consumer can act on by changing their configuration: it means this
            // file arrived into a graph that already had edges, and the direction of a graph that
            // already holds edges is not something graph-format will reinterpret in place.
            this.logger.warn("File declares a direction the graph has already been built with", {
                type,
                fileDeclares: declaration.directed,
                statedBy: declaration.statedBy,
                graphDirected: store.reads.directed,
            });
        }

        // Logged even when the declaration was adopted, and especially then: the file described a
        // graph the element cannot hold, and these are the edges whose own direction it overrode.
        if (declaration.conflictingEdges > 0) {
            this.logger.warn("File mixes directed and undirected edges; the graph holds one direction", {
                type,
                directed: declaration.directed,
                statedBy: declaration.statedBy,
                overriddenEdges: declaration.conflictingEdges,
            });
        }

        return true;
    }

    /**
     * The id a node is held under, in either spelling of an integer id. A node an edge created has a row but no
     * record: it is held all the same.
     * @param id - The id
     * @returns The id the graph holds it under, or undefined
     */
    private heldNode(id: NodeIdType): NodeIdType | undefined {
        const { builder } = this.host.store();
        const held = (one: NodeIdType): boolean =>
            this.host.hasNode(one) || (isStorableId(one) && builder.hasNode(one));
        if (held(id)) {
            return id;
        }

        const other = otherIdSpelling(id);
        return other !== undefined && held(other) ? other : undefined;
    }

    /**
     * Reads every chunk of a source into the graph, publishing the progress after each.
     * @param reader - The source
     * @param load - The format, the cancel signal, the graph primitives and how records name their ids and endpoints
     * @param load.type - The format
     * @param load.signal - Fires when the load is canceled
     * @param load.writer - The graph primitives to write through
     * @param load.nodeIdPath - Where a node record holds its id, or undefined for the default
     * @param load.endpointOverrides - Where an edge record names its endpoints and weight
     * @param load.onChunk - Told the progress after each chunk
     * @param start - The progress before the first chunk
     */
    private async readChunks(
        reader: ChunkReader,
        load: {
            readonly type: string;
            readonly signal: AbortSignal | undefined;
            readonly writer: GraphWriter;
            readonly nodeIdPath: string | undefined;
            readonly endpointOverrides: AddEdgesOptions;
            readonly onChunk: (progress: LoadProgress) => void;
        },
        start: LoadProgress,
    ): Promise<void> {
        // The caller writes the late records once the reader ends (writeLateRecords), so the
        // reader may yield its first nodes before it has read the whole file.
        allowEarlyRecords(reader);
        try {
            await this.readEachChunk(reader, load, start);
        } finally {
            this.host.nodesAhead?.(0);
        }
    }

    /**
     * {@link Ingest.readChunks}' loop over the reader's chunks.
     * @param reader - As for {@link Ingest.readChunks}.
     * @param load - As for {@link Ingest.readChunks}.
     * @param start - As for {@link Ingest.readChunks}.
     */
    private async readEachChunk(
        reader: ChunkReader,
        load: Parameters<Ingest<K>["readChunks"]>[1],
        start: LoadProgress,
    ): Promise<void> {
        const { type, signal, writer } = load;
        let progress = start;
        // Whether the file's own direction has been dealt with, so the work and the log
        // line happen once per import rather than once per chunk.
        let directionSettled = false;
        // Whether the pause before this chunk was taken already, after the chunk before it.
        let paused = false;
        for await (const chunk of untilAborted(reader.getData(), signal)) {
            // Nothing is written once the load has been canceled: its writes are being
            // taken back, and a chunk written after that would outlive them.
            signal?.throwIfAborted();
            // A frame between chunks, so the first chunk's nodes are drawn before the rest are
            // written. Taken before the next chunk rather than after each one: after the last there
            // is nothing left to draw ahead of, and the load ends at once.
            if (progress.chunks > start.chunks && !paused) {
                await this.pauseBetweenChunks(progress.chunks, signal);
            }
            paused = false;
            // BEFORE this chunk's edges, every time: the builder accepts a direction only
            // while it holds none. Read per chunk rather than once before the loop because
            // a source parses nothing until its first chunk is pulled, so before the loop
            // every source declares null.
            if (!directionSettled) {
                directionSettled = this.applyDeclaredDirection(type, reader.declaredDirection, writer);
            }

            this.announceNodesAhead(reader, load.nodeIdPath);
            this.addNodeRows(chunk.nodes, load.nodeIdPath, writer);
            // The endpoint names a caller passed to the SOURCE are honored here rather
            // than inside each of the seven importers: whatever shape a source produces,
            // the consumer who named the columns named them for the records that come out.
            this.addEdgeRows(chunk.edges, load.endpointOverrides, writer);

            const bytesRead = reader.bytesRead ?? progress.bytesRead;
            progress = {
                ...progress,
                bytesRead,
                fileSize: progress.fileSize ?? (reader.bytesRead === undefined ? undefined : bytesRead),
                nodeRecords: progress.nodeRecords + chunk.nodes.length,
                edgeRecords: progress.edgeRecords + chunk.edges.length,
                chunks: progress.chunks + 1,
            };
            load.onChunk(progress);
            this.host.loadProgress(progress);
            this.host.progress?.(loadProgressChange(progress, "progress"));
            // The reader has more of the file to read before its next chunk: what is in is drawn
            // first, rather than after that read.
            if (chunk.moreToRead === true) {
                await this.pauseBetweenChunks(progress.chunks, signal);
                paused = true;
            }
        }
    }

    /**
     * Once a reader has read every node record it is about to yield, tell the host how many nodes the graph
     * ends with, before the first of them is stored: a host that stores rows another way past a size (the
     * element's `batchedAboveNodes`) decides once for all of them, rather than after the chunks under its
     * threshold were stored the first way (issue #11470).
     * @param reader - The source.
     * @param idPath - Where a node record holds its id, or undefined for the default.
     */
    private announceNodesAhead(reader: ChunkReader, idPath: string | undefined): void {
        const ahead = takeNodesAhead(reader);
        if (ahead === undefined) {
            return;
        }

        const query = idPath ?? this.host.dataConfig().knownFields.nodeIdPath;
        const total = this.heldCounts().nodes + this.freshNodeIds(ahead, query).fresh.size;
        this.host.nodesComing?.(total);
        this.host.nodesAhead?.(total);
    }

    /**
     * Write again the node records a reader yielded before it had read the whole file and that the
     * whole file reads differently, so the load holds what one read of the whole file would.
     * ponytail: data only; a stored position read only from such a node's repeat does not move it.
     * @param reader - The source.
     * @param idPath - Where a node record holds its id, or undefined for the default.
     * @param writer - The graph primitives to write through.
     */
    private writeLateRecords(reader: ChunkReader, idPath: string | undefined, writer: GraphWriter): void {
        const late = lateRecordsOf(reader);
        if (late.length === 0) {
            return;
        }

        const query = idPath ?? this.host.dataConfig().knownFields.nodeIdPath;
        for (const record of late) {
            const id = loadedKey(searchRecord(record, query)) as NodeIdType;
            if (this.hasNode(id)) {
                writer.setAttributes("node", id, frozenRecord(record), true);
            }
        }
        writer.announce();
    }

    /**
     * The pause between two chunks of a load, in which a frame draws what is in.
     * @param chunks - How many chunks are in.
     * @param signal - The load's cancel signal, checked once the pause ends.
     */
    private async pauseBetweenChunks(chunks: number, signal: AbortSignal | undefined): Promise<void> {
        const pause = this.host.betweenChunks?.(chunks);
        if (pause !== undefined) {
            await pause;
            signal?.throwIfAborted();
        }
    }

    /**
     * Report a load that failed while reading and throw what the caller is told.
     * @param type - Data source type identifier
     * @param error - What the read threw
     * @param signal - The load's cancel signal
     * @param progress - How far the load got
     * @throws The error itself when the load was canceled or the error is coded; otherwise an
     *     Error naming the source and how many chunks it read
     */
    private failLoad(type: string, error: unknown, signal: AbortSignal | undefined, progress: LoadProgress): never {
        // A canceled load did not fail: whoever canceled it says why.
        if (signal?.aborted === true) {
            throw error;
        }

        const failure = error instanceof Error ? error : new Error(String(error));
        this.logger.error("Data source loading failed", failure, {
            type,
            chunksProcessed: progress.chunks,
            nodeRecordsLoaded: progress.nodeRecords,
            edgeRecordsLoaded: progress.edgeRecords,
        });

        this.host.loadFailed(type, failure, progress);

        // A coded failure travels out UNCHANGED. Wrapping it in a plain Error destroyed
        // the `code` a caller switches on, so `await graph.addDataFromSource(...)` was
        // the one route where a reader's parse failure arrived as an unclassifiable
        // string while the same failure on the event channel arrived as E_PARSE_FAILED.
        if (isGraphtyError(error)) {
            throw error;
        }

        // A reader that threw without a code could not read its source: the failure is still
        // coded, so a caller never has only an English message to go on.
        throw GraphtyError.wrap(error, {
            code: "E_PARSE_FAILED",
            source: "data",
            message: `Failed to load data from source '${type}' after ${progress.chunks} chunks: ${failure.message}`,
            details: { format: type, chunks: progress.chunks },
        });
    }

    /**
     * Loads data from a registered data source
     * @param type - Data source type identifier
     * @param opts - Options to pass to the data source
     * @param writer - the graph primitives to write through
     * @param signal - Fires when the load is canceled; it stops at once, even while the source
     *     is still waiting for its next chunk
     * @param replacing - Whether the load replaces the graph, so reading only part of the file
     *     is a failure
     * @param held - Rows a draft already read, loaded instead of reading the source
     * @param name - What the import called the data, for its progress
     * @returns What the load left for the step that applies the file's styles, with its report
     */
    async addDataFromSource(
        type: string,
        opts: object,
        writer: GraphWriter,
        signal?: AbortSignal,
        replacing = false,
        held?: HeldRows,
        name?: string,
    ): Promise<ImportOutcome> {
        // The option names only: an inline `data` option holds the whole file.
        this.logger.info("Loading data source", {
            type,
            name: name ?? null,
            url: "url" in opts && typeof opts.url === "string" ? opts.url : null,
            options: Object.keys(opts),
        });

        const startTime = Date.now();
        // Get file size for progress tracking (if available)
        let progress: LoadProgress = {
            format: type,
            fileSize: (opts as { size?: number }).size,
            bytesRead: 0,
            nodeRecords: 0,
            edgeRecords: 0,
            chunks: 0,
            source: progressSource(opts, name),
        };
        // The first change, published before anything is read, so a watcher sees the load from
        // its first moment.
        this.host.progress?.(loadProgressChange(progress, "progress"));
        let ended = false;
        const end = (outcome: Pick<ProgressChange, "outcome" | "error">): void => {
            if (!ended) {
                ended = true;
                this.host.progress?.(loadProgressChange(progress, "end", outcome));
            }
        };

        // One tally and one endpoint decision for the WHOLE load, however many chunks it arrives
        // in. Cleared in the `finally` below so a failed load cannot leave the next one counting
        // into it, or reading its endpoint answer.
        const tally = newImportTally();
        this.loadTally = tally;
        this.loadEndpoints = null;
        this.loadOwnEdges.clear();

        const endpointOverrides = endpointOverridesOf(type, opts, held);
        const nodeIdPath = held?.idPath;

        // Bracketed as ONE load however many chunks it takes, so its edge ordinals are counted
        // over the whole import (design/sets 12.3).
        const { store } = writer;
        store.openLoad();
        try {
            const source = held === undefined ? DataSource.get(type, opts) : null;
            if (source !== null && signal !== undefined) {
                setReaderSignal(source, signal);
            }
            if (source instanceof JsonDataSource) {
                const { knownFields } = this.host.dataConfig();
                setKnownEnds(source, {
                    source: knownFields.edgeSrcIdPath ?? null,
                    target: knownFields.edgeDstIdPath ?? null,
                });
            }
            const reader: ChunkReader | null = held === undefined ? source : heldReader(held);
            if (!reader) {
                throw unknownFormat(type);
            }

            try {
                // the progress is kept current chunk by chunk, so a load that fails partway says how far it got
                const onChunk = (read: LoadProgress): void => {
                    progress = read;
                };
                await this.readChunks(
                    reader,
                    { type, signal, writer, nodeIdPath, endpointOverrides, onChunk },
                    progress,
                );
                this.writeLateRecords(reader, nodeIdPath, writer);

                keepRequestedLayout(reader, writer);
                keepMetaExtra(held === undefined ? source : HELD_READERS.get(held), writer);

                this.drawMadeEndpoints(writer);
                const errors = reader.getErrorAggregator();
                // The source's own problems come first: it read the file before any record was
                // stored. They reach the report whatever the host does with the event below.
                tally.errors.unshift(...errors.getErrors().map(loadErrorOf));
                tally.errorLimit = errors.getErrorLimit();
                if (errors.getErrorCount() > 0) {
                    this.host.loadErrors(type, errors);
                }
                refuseEmptyOrPartial(type, errors, progress, replacing);

                const duration = Date.now() - startTime;
                const errorCount = errors.getErrorCount();

                // The number a consumer is told is the number of edges the graph HOLDS, which is
                // what `edgesLoaded` has always claimed to be and never was: it counted records
                // handed over, so it reported 254 for a file that produced zero edges. The old
                // meaning survives, under its true name, as `report.counts.edgeRecords`.
                const report = this.sealLoad(
                    type,
                    tally,
                    writer,
                    held === undefined ? undefined : HELD_KINDS.get(held), // eslint-disable-line sonarjs/no-empty-collection -- data.ts and draft.ts fill HELD_KINDS; the rule reads one file
                );
                this.sealedTally = tally;
                await this.recordGroups(held === undefined ? source : (HELD_READERS.get(held) ?? null), writer);

                this.logger.info("Data source loading complete", {
                    nodeRecords: progress.nodeRecords,
                    nodesLoaded: report.counts.nodes,
                    edgeRecords: progress.edgeRecords,
                    edgesLoaded: report.counts.edges,
                    endpointsResolvedFrom: report.endpoints.resolvedFrom,
                    duration,
                    chunks: progress.chunks,
                    errors: errorCount,
                });

                this.host.loadComplete(type, report, progress, duration, errorCount);
                end({ outcome: "succeeded" });
                return {
                    reader: held === undefined ? source : (HELD_READERS.get(held) ?? null),
                    edgeIds: Object.freeze([...tally.edgeIds]),
                    report,
                    heldNode: (id) => this.heldNode(id),
                };
            } catch (error) {
                end(failedEnd(error, signal));
                return this.failLoad(type, error, signal, progress);
            }
        } catch (error) {
            end(failedEnd(error, signal));
            throw initFailure(error, type, signal);
        } finally {
            store.closeLoad();
            // Whatever happened, this load is over: the next one probes for itself and counts into
            // its own tally.
            this.loadTally = null;
            this.storedPairs = null;
            this.loadEndpoints = null;
            this.loadMadeEndpoints.clear();
            this.loadOwnEdges.clear();
        }
    }

    /**
     * Draw the nodes the load's (or the batch's) edges created and no node record named, as a node
     * holding only its id, which is what a file of edges alone means by them. A node record that
     * names one later becomes its record. Without this the store holds them and nothing draws
     * them, nor the edges waiting on them.
     * @param writer - the graph primitives to write through
     */
    private drawMadeEndpoints(writer: GraphWriter): void {
        const made = this.recordMadeEndpoints(writer);
        for (const { id, record, index } of made) {
            this.host.nodeStored(id, record, index);
        }

        if (made.length > 0) {
            this.host.nodesArrived(made.length);
        }
    }

    /**
     * Give each node the edges created and no node record named a record holding only its id,
     * leaving the drawing to the caller or to the pass that draws the graph slice.
     * @param writer - the graph primitives to write through
     * @returns The nodes given a record, with their rows.
     */
    private recordMadeEndpoints(writer: GraphWriter): { id: NodeIdType; record: GraphRecord; index: number }[] {
        const made: { id: NodeIdType; record: GraphRecord; index: number }[] = [];
        for (const id of this.loadMadeEndpoints) {
            if (!this.host.hasNode(id)) {
                const record = frozenRecord({ id });
                MADE_RECORDS.add(record);
                made.push({ id, record, index: writer.addNode(id, record, null).index });
            }
        }

        return made;
    }

    /**
     * Record the groups the file read, those with no stored position placed by the layout on their
     * members (see `LayoutManager.placeGroups`), and its rank subgraphs, which a Graphviz layout
     * hands back to Graphviz.
     *
     * ponytail: a merge's groups replace the graph's earlier ones; keep both when merging two
     * nested files matters.
     * @param reader - The reader the load read, or null.
     * @param writer - The graph primitives to write through.
     */
    private async recordGroups(reader: object | null, writer: GraphWriter): Promise<void> {
        const heldId = (id: NodeIdType): NodeIdType | undefined => this.heldNode(id);
        const groups = reader === null ? [] : await readGroups(reader, heldId);
        if (groups.length > 0) {
            writer.setGraphValues({ [GROUPS_VALUE]: Object.freeze(groups) });
        }
        const ranks = reader === null ? [] : await readRankSets(reader, heldId);
        if (ranks.length > 0) {
            writer.setGraphValues({ [RANK_SETS_VALUE]: Object.freeze(ranks) });
        }
    }

    /**
     * Freeze one load's counters into the report a consumer reads, and keep it for `lastImport`.
     * @param format - the data source that read the file
     * @param tally - what the load counted
     * @param writer - the graph primitives to write through
     * @param kinds - the kinds the draft gave the rows, when it gave any
     * @returns the report
     */
    private sealLoad(format: string, tally: ImportTally, writer: GraphWriter, kinds?: LoadReport["kinds"]): LoadReport {
        const { knownFields } = this.host.dataConfig();
        const endpoints = this.loadEndpoints ?? {
            // A file with no edge records at all: nothing was probed, so nothing was decided, and
            // saying "source/target" would be reporting a decision that was never made.
            source: knownFields.edgeSrcIdPath ?? "source",
            target: knownFields.edgeDstIdPath ?? "target",
            resolvedFrom: "source/target" as const,
        };

        const sealed = sealImportReport(tally, {
            format,
            endpoints,
            policy: knownFields.repeatedEdges,
            idPath: knownFields.edgeIdPath,
            ...this.heldCounts(),
        });
        const report = kinds === undefined ? sealed : Object.freeze({ ...sealed, kinds });
        writer.setGraphValues({ importReport: report });
        return report;
    }

    /**
     * What the graph HOLDS right now, as the report and the session's own counts both mean it.
     *
     * Read off the builder rather than off the host's render objects, and that is the whole
     * point: an edge endpoint the file never declared as a node is created by the builder, so it
     * is in the graph and in `session.status.counts.nodes` while having no render `Node`. Counting
     * the render objects made the report say two nodes for a load the session reported three for
     * -- one load, two numbers, disagreeing, which is the defect this report exists to end rather
     * than to repeat one level down.
     * @returns the node and edge counts the graph holds
     */
    heldCounts(): { nodes: number; edges: number } {
        const builder = this.host.store().reads;
        if (this.measure === null) {
            return { nodes: builder.nodeCount, edges: builder.edgeCount };
        }

        // ponytail: a measured merge adds the graph's edges without folding repeats across the
        // two; fold them here if a merge report under a folding policy has to be exact.
        let nodes = builder.nodeCount;
        for (const id of this.measure.nodes) {
            nodes += builder.hasNode(id) ? 0 : 1;
        }

        return { nodes, edges: builder.edgeCount + this.measure.edges };
    }

    /**
     * The ceilings in force: the host's, which the element sets from its `limits` option under
     * `"batched"`, or the shipped defaults.
     * @returns The ceilings.
     */
    private ceilings(): Readonly<Ceilings> {
        return this.host.ceilings?.() ?? DEFAULT_LIMITS;
    }

    /**
     * {@link Ingest.refuseAboveCeiling} for nodes, once the host has heard how many are coming:
     * it may change render path, and with it the ceiling in force.
     * @param held - how many the graph holds already
     * @param adding - how many this call would add
     * @throws A `GraphtyError` with `E_TOO_LARGE` when `held + adding` is past the ceiling
     */
    private refuseNodesAboveCeiling(held: number, adding: number): void {
        this.host.nodesComing?.(held + adding);
        this.refuseAboveCeiling("nodes", held, adding, this.ceilings().renderCeiling);
    }

    /**
     * Refuse to grow past what the renderer can draw, instead of freezing the tab.
     *
     * WHY A REFUSAL AND NOT A DEGRADED DRAW. The design says that above the render ceiling the
     * element draws a smaller render set, and above `edgesDrawn` it hides edges until the view
     * narrows. Neither exists yet. What exists is a renderer that, past these counts, exhausts
     * the renderer process and produces no further frame -- measured for issue #405 at 18,000
     * nodes / 180,000 edges on an RTX 4070 SUPER, where the renderer process reached 4.7 GB and
     * died while 17,000 / 170,000 loaded in 17 s. Until the degraded draw lands, the honest
     * behavior at the ceiling is a coded error the consumer can show, so `DEFAULT_LIMITS` is
     * the number the element enforces rather than a number it merely publishes.
     *
     * `E_TOO_LARGE` is the code because the ceiling is a hard limit of this renderer, and the
     * caller's remedy is the one that code names: load a subset.
     * @param of - what is being counted
     * @param held - how many the graph holds already
     * @param adding - how many this call would add
     * @param limit - the most the renderer can draw
     * @throws A `GraphtyError` with `E_TOO_LARGE` when `held + adding` is past the limit
     */
    private refuseAboveCeiling(of: "nodes" | "edges", held: number, adding: number, limit: number): void {
        if (held + adding <= limit) {
            return;
        }

        const { nodes, edges } = this.heldCounts();
        if (this.measure !== null && this.loadTally !== null) {
            this.loadTally.tooLarge ??= { limit, count: held + adding, of, graph: { nodes, edges } };
            return;
        }

        throw tooLargeError(of, held, adding, limit, { nodes, edges });
    }
}

/** The graph a measured replacing load counts as there: none. */
const EMPTY = { nodes: new Set<NodeIdType>(), edges: 0 } as const;

/**
 * What a load that failed before or around its read throws: a coded or canceled failure
 * unchanged, anything else wrapped in a coded one.
 * @param error - what was thrown
 * @param type - the source type
 * @param signal - fires when the load is canceled
 * @returns the error to throw
 */
function initFailure(error: unknown, type: string, signal: AbortSignal | undefined): unknown {
    // Same rule one level out: a coded failure is the answer, not something to re-word.
    if (isGraphtyError(error) || signal?.aborted === true) {
        return error;
    }

    // A reader that could not even be constructed: coded, keeping a sibling package's own code.
    return GraphtyError.wrap(error, {
        code: "E_INTERNAL",
        source: "data",
        message: `Error initializing data source '${type}': ${error instanceof Error ? error.message : String(error)}`,
        details: { format: type },
    });
}

/**
 * Where an edge record names its endpoints and weight: a draft's own names, else the names the caller passed the
 * source. The CSV source reads its own `edgeSource` / `edgeTarget` columns and hands every edge over as `source` /
 * `target`, so reading those names again would find nothing.
 * @param type - The format
 * @param opts - The source's options
 * @param held - Rows a draft already read, or undefined
 * @returns The overrides
 */
function endpointOverridesOf(type: string, opts: object, held: HeldRows | undefined): AddEdgesOptions {
    const named = (type === "csv" ? {} : opts) as { edgeSource?: unknown; edgeTarget?: unknown };
    const source = held?.source ?? named.edgeSource;
    const target = held?.target ?? named.edgeTarget;
    return {
        ...(typeof source === "string" ? { source } : {}),
        ...(typeof target === "string" ? { target } : {}),
        ...(held?.weight === undefined ? {} : { weight: held.weight }),
        ...(held?.repeated === undefined ? {} : { repeated: held.repeated }),
        ...(held?.repeatedScope === undefined ? {} : { repeatedScope: held.repeatedScope }),
    };
}

/**
 * Refuses a load that loaded nothing, or only part of a file it replaces the graph with. A source that produced no
 * record did not load a graph: it failed, and its draft rolls back rather than recording an empty graph as a load
 * (a file of edges alone is not empty: its endpoints become nodes); a file the parser could not read is not an empty
 * file, since the two have different fixes. The source stops quietly at its error limit, so what was read is only
 * part of the file; a replacing load that swapped a good graph for it did not finish cleanly.
 * @param type - The format
 * @param errors - The source's errors
 * @param progress - What was read
 * @param replacing - Whether the load replaces the graph
 */
function refuseEmptyOrPartial(
    type: string,
    errors: ReturnType<ChunkReader["getErrorAggregator"]>,
    progress: LoadProgress,
    replacing: boolean,
): void {
    const rowErrors = errors.getErrorCount();
    const empty = progress.nodeRecords + progress.edgeRecords === 0;
    const unreadable = empty ? unreadableSource(type, errors.getErrors()) : null;
    if (unreadable !== null) {
        throw unreadable;
    }

    const refusal = emptyLoadRefusal(
        type,
        { nodes: progress.nodeRecords, edges: progress.edgeRecords },
        { count: rowErrors, byCategory: empty ? errors.getSummary().byCategory : {} },
    );
    if (refusal !== null) {
        throw refusal;
    }

    if (replacing && errors.hasReachedLimit()) {
        throw new GraphtyError({
            code: "E_PARSE_FAILED",
            source: "data",
            message:
                `The ${type} source stopped after ${rowErrors} rejected rows, its error limit, ` +
                "so only part of it was read and the current graph was kept.",
            details: { format: type, rowErrors, limit: errors.getErrorLimit() },
        });
    }
}

/**
 * Held rows read like a data source: one chunk, then the errors and direction their read found.
 * @param held - The rows.
 * @returns The reader.
 */
function heldReader(held: HeldRows): ChunkReader {
    const reader: ChunkReader = {
        declaredDirection: held.declaredDirection,
        // The layout the rows ask for, from the source that read them, so a draft's load keeps it
        // as `data.import` of the same file does.
        requestedLayout: HELD_READERS.get(held)?.requestedLayout ?? null,
        getErrorAggregator: () => {
            const errors = new ErrorAggregator(held.errorLimit);
            for (const error of held.errors) {
                errors.addError(error);
            }

            return errors;
        },
        getData: () => heldChunks(held),
    };
    noteNodesAhead(reader, held.nodes);
    return reader;
}

/** How many held rows go in one chunk, so a frame can draw the first ones before the rest are in. */
const HELD_CHUNK_ROWS = 2000;

/**
 * Held rows in chunks: the nodes, then the edges, each a slice of at most {@link HELD_CHUNK_ROWS}.
 * @param held - The rows.
 * @yields Each chunk; one empty chunk for no rows.
 */
function* heldChunks(held: HeldRows): Generator<DataSourceChunk> {
    const { nodes, edges } = held;
    if (nodes.length + edges.length <= HELD_CHUNK_ROWS) {
        yield { nodes, edges } as DataSourceChunk;
        return;
    }
    for (let at = 0; at < nodes.length; at += HELD_CHUNK_ROWS) {
        yield { nodes: nodes.slice(at, at + HELD_CHUNK_ROWS), edges: [] };
    }
    for (let at = 0; at < edges.length; at += HELD_CHUNK_ROWS) {
        yield { nodes: [], edges: edges.slice(at, at + HELD_CHUNK_ROWS) };
    }
}

/**
 * Keep the layout the reader requested with the graph, where a recommended layout reads it.
 * @param reader - The source, once its last chunk is read.
 * @param writer - The command's writer.
 */
function keepRequestedLayout(reader: ChunkReader, writer: GraphWriter): void {
    const layout = reader.requestedLayout;
    if (layout !== null && layout !== undefined) {
        writer.setGraphValues({ [REQUESTED_LAYOUT_VALUE]: layout });
    }
}

/**
 * Keep what the file recorded under `meta.extra` beside the load's `source` value, so an export
 * writes it again (issue #7600).
 * @param read - The data source that read the file; none for held rows that kept no reader.
 * @param writer - The command's writer.
 */
function keepMetaExtra(read: object | null | undefined, writer: GraphWriter): void {
    const extra = read === null || read === undefined ? null : readerMetaExtra(read);
    const source = writer.graphValue(SOURCE_VALUE);
    if (extra !== null && typeof source === "object" && source !== null) {
        keepSourceMetaExtra(source, extra);
    }
}

/** What a load reads its chunks from: a data source, or a draft's held rows. */
interface ChunkReader {
    readonly declaredDirection: DeclaredDirection | null;
    /** Bytes of the file the source has read so far; absent for held rows. */
    readonly bytesRead?: number;
    /** The layout the data asks for, once its last chunk is read. */
    readonly requestedLayout?: RequestedLayout | null;
    getErrorAggregator(): ErrorAggregator;
    getData(): AsyncIterable<DataSourceChunk> | Iterable<DataSourceChunk>;
}

/**
 * A source's chunks, ending with the signal's reason as soon as it aborts, rather than when the
 * source next yields: a canceled load must let go of the queue even when its source is waiting
 * on a slow network or a stalled reader.
 * @param chunks - The source's chunks.
 * @param signal - The load's signal.
 * @yields Each chunk, until the signal aborts.
 */
export async function* untilAborted<T>(
    chunks: AsyncIterable<T> | Iterable<T>,
    signal: AbortSignal | undefined,
): AsyncGenerator<T> {
    if (signal === undefined) {
        yield* chunks;
        return;
    }

    const iterator = Symbol.asyncIterator in chunks ? chunks[Symbol.asyncIterator]() : chunks[Symbol.iterator]();
    let stop: () => void = () => undefined;
    const aborted = new Promise<never>((_, reject) => {
        stop = (): void => {
            const cause: unknown = signal.reason;
            reject(cause instanceof Error ? cause : new Error(String(cause)));
        };
        signal.addEventListener("abort", stop, { once: true });
    });
    // Rejected only when raced; a handler here keeps an abort nobody awaits from being reported.
    aborted.catch(() => undefined);
    try {
        for (;;) {
            signal.throwIfAborted();
            const next = await Promise.race([iterator.next(), aborted]);
            if (next.done === true) {
                return;
            }

            yield next.value;
        }
    } finally {
        signal.removeEventListener("abort", stop);
        // The source is abandoned; let it close what it holds, without waiting on it.
        Promise.resolve(iterator.return?.()).catch(() => undefined);
    }
}
