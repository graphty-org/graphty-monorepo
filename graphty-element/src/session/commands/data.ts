/**
 * @file The data ops, each one undoable step:
 *
 * - `data.apply`: one change to the graph's rows or records. The kinds that grow or patch the
 *   graph, `add-nodes`, `add-edges`, `set-attributes` and `update-rows`, and the removals and
 *   `clear`: `remove-nodes`, `remove-edges`, `clear`.
 * - `data.import`: a load through a registered data source, replacing the graph or adding to it.
 * - `data.expand`: the neighborhood a double-click fetched, added as one step. The fetched
 *   records are in the command, so redo never fetches again.
 * - `data.declare`: what a column measures, kept in the `attributes` slice under
 *   `<kind>:<name>` so it is saved and undone like any other project change.
 * - `data.setSource`: the source the graph was loaded from, the `source` graph value
 *   `data.source()` reads: a new name for it, or the source a project file recorded.
 * - `data.columns`: the column settings -- hidden columns, value types, renames -- kept as the
 *   `columns` graph value, and with a rename the column's declaration moved to its new name.
 *
 * Each reads its records through ingest (id and endpoint extraction, the repeated-edge policy,
 * weights) and writes through the graph primitives in its draft, which record the resolved values,
 * so undo and redo never pass through ingest, a data source or a fetcher again. See
 * design/undo/undo-design.md sections 3.3, 3.4, 4.7 and 11.1.
 *
 * `data.apply` and `data.import` take their turn on the queue, so an add is ordered against the
 * loads, layouts and runs dispatched before it, and one still waiting is pending work that undo
 * cancels. A synchronous door starts its `data.apply` beside the queue instead. `data.import`
 * holds the whole graph while it reads. `data.expand` runs on the immediate lane: the write is
 * visible as soon as `dispatch` returns.
 */

import type { DuplicatePolicy } from "@graphty/graph-format";
import type { RequestedLayout } from "@graphty/graph-io";

import type { EdgeId, EdgeMember, LayerId, MeasurementDeclaration, NodeId, Path, SourceKey } from "../../catalog/types";
import type { DeclaredDirection } from "../../data/DataSource";
import { declaredPinsOf } from "../../data/declaredPins";
import type { RepeatGroup } from "../../data/edgeIdentity";
import { searchRecord } from "../../data/endpoints";
import type { DataLoadingError } from "../../data/ErrorAggregator";
import { GraphtyError } from "../../errors/GraphtyError";
import { featureOff } from "../../features/resolve";
import { GRAPHVIZ_ENGINES, graphvizLayoutId } from "../../layout/graphviz/engines";
import { POINTS_PER_UNIT } from "../../layout/graphviz/toDot";
import { GraphtyLogger } from "../../logging/GraphtyLogger.js";
import { isValueType, VALUE_TYPES } from "../columns";
import { designateDeclaredKinds } from "../kinds";
import type { DispatchFunction, UndoableContext, UndoableDefinition } from "../project/Dispatcher";
import { type Draft, frozenRecord } from "../project/draft";
import { edgeKey, nodeKey } from "../project/graphOps";
import { isRowsView } from "../project/recordMap";
import type { CodedFact } from "../shared";
import { type Provenance, PROVENANCE_VALUE } from "../sources/provenance";
import { applyFileStyles, asksFileStyles, type ImportOutcome } from "../styles/fileStyles/apply";
import type { FileStyleOptions } from "../styles/fileStyles/translate";
import { deepEquals } from "../styles/predicate";
import type { Selector } from "../styles/selector";
import { columnsOf, layersAReloadReplaces } from "../styles/staleLayers";
import { designateDeclaredTime } from "../time/declared";
import type {
    DraftTable,
    HistoryCode,
    JoinRecord,
    LoadedChoices,
    LoadedSource,
    LoadedSourceKind,
    LoadMappingRead,
    NodeRecordInput,
    RowUpdate,
    ValueType,
} from "../types";
import { valueLabelKey } from "../valueLabels";
import { refreshDerivedAfter } from "./derive";
import type { BatchCommand } from "./index";
import type { DataImportSourceCommand } from "./source-load";

/** A record to add; its id, or its endpoints, are read through the configured paths. */
type RecordInput = NodeRecordInput;

/** One change `data.apply` makes. */
export type DataMutation =
    | {
          readonly kind: "add-nodes";
          readonly records: readonly RecordInput[];
          /** The id path for this call, overriding `data.knownFields.nodeIdPath`. */
          readonly idPath?: string;
      }
    | {
          readonly kind: "add-edges";
          readonly records: readonly RecordInput[];
          /** The source endpoint path for this call. */
          readonly source?: string;
          /** The target endpoint path for this call. */
          readonly target?: string;
          /** The repeated-edge policy for this call. */
          readonly repeated?: DuplicatePolicy;
          /**
           * The element-assigned ids to give the edges, by position in `records`: for edges removed
           * earlier and added again, or opened from a save file that recorded their ids, so what is
           * keyed by their ids (a run's edge values) still finds them. An id a live edge holds, or
           * one that is not an element-assigned id, gets a fresh one; the counter continues past
           * every id given, so none is issued twice. Default: every edge gets a fresh id.
           */
          readonly ids?: readonly (EdgeId | undefined)[];
          /**
           * Ids no edge given a fresh id may take: the counter continues past them before any edge
           * is added (the ids a save file names, including those of a source it could not fetch).
           * Default: none.
           */
          readonly reserve?: readonly EdgeId[];
          /** The record key weights are read from for this call, overriding `data.knownFields.edgeWeightPath`. */
          readonly weight?: string;
          /**
           * The graph's direction, declared the way a node-link JSON file's `"directed"` key
           * declares it, and taken on the same terms: only while the graph holds no edges, and
           * never over a `data.directed` the configuration set to a boolean. On a graph that
           * already holds edges it changes nothing, not even where the direction came from; a
           * value that disagrees is logged. Undo takes it back with the edges. Default: leave
           * the direction as it is.
           */
          readonly directed?: boolean;
      }
    | {
          /** The same values on many rows: "set type to hub on these nodes". */
          readonly kind: "set-attributes";
          readonly target: "node" | "edge";
          readonly ids: readonly (NodeId | EdgeId)[];
          readonly values: Readonly<Record<string, unknown>>;
      }
    | {
          /** Values of its own for each row. */
          readonly kind: "update-rows";
          readonly target: "node" | "edge";
          readonly rows: readonly RowUpdate<NodeId | EdgeId>[];
          /** Each row's values become its whole record instead of patching it. Default: patch. */
          readonly replace?: boolean;
      }
    | {
          /** Remove nodes, and every edge attached to one. */
          readonly kind: "remove-nodes";
          readonly ids: readonly NodeId[];
      }
    | {
          /** Remove edges, by the element-assigned edge id. */
          readonly kind: "remove-edges";
          readonly ids: readonly EdgeId[];
      }
    | {
          /** Remove every node, edge, record and graph-level value. */
          readonly kind: "clear";
      };

/**
 * The refusal of a data door's malformed argument (issue #5504).
 * @param door - The door's mutation kind.
 * @param field - What is wrong: the argument itself, or the field of one row.
 * @param index - The row's position, when one row is at fault.
 * @returns An `E_BAD_COMMAND` error.
 */
function badArgument(door: DataMutation["kind"], field: string, index?: number): GraphtyError {
    const where = index === undefined ? "" : ` (row ${String(index)})`;
    return new GraphtyError({
        code: "E_BAD_COMMAND",
        source: "data",
        message: `The ${door} argument is malformed: ${field}${where}.`,
        details: { door, field, ...(index === undefined ? {} : { index }) },
    });
}

/**
 * Whether a value is a plain record: an object that is neither null nor an array.
 * @param value - The value.
 * @returns True when it is.
 */
function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether a value can be a node or edge id.
 * @param value - The value.
 * @returns True for a string or a number.
 */
function isId(value: unknown): value is NodeId {
    return typeof value === "string" || typeof value === "number";
}

/**
 * Check the rows a data door was handed, so a malformed one is refused with `E_BAD_COMMAND`
 * before anything is written, instead of failing deep inside the write with a TypeError.
 * @param kind - The door's mutation kind.
 * @param rows - What it was handed in place of its row list.
 * @param check - What each row must be, naming the field that is wrong, or null when it is fine.
 * @throws `E_BAD_COMMAND` naming the door, the field and the row.
 */
export function checkRows(kind: DataMutation["kind"], rows: unknown, check: (row: unknown) => string | null): void {
    if (!Array.isArray(rows)) {
        throw badArgument(kind, "not an array");
    }

    rows.forEach((row: unknown, index) => {
        const field = check(row);
        if (field !== null) {
            throw badArgument(kind, field, index);
        }
    });
}

/**
 * What a record handed to an add, or to an element-level update, must be.
 * @param row - The record.
 * @returns The fault, or null.
 */
export function recordFault(row: unknown): string | null {
    return isRecord(row) ? null : "a record is not an object";
}

/**
 * What a row handed to `data.updateNodes` or `data.updateEdges` must be: `{ id, values }`.
 * @param row - The row.
 * @returns The fault, or null.
 */
function rowUpdateFault(row: unknown): string | null {
    if (!isRecord(row)) {
        return "a row is not an object";
    }

    if (!isId(row.id)) {
        return "id is not a string or a number";
    }

    return isRecord(row.values) ? null : "values is not an object";
}

/**
 * Refuse a malformed mutation from a public data door with `E_BAD_COMMAND` (issue #5504).
 * @param mutation - The mutation, as a caller built it.
 * @throws `E_BAD_COMMAND` naming the door, the field and the row.
 */
export function checkMutation(mutation: DataMutation): void {
    switch (mutation.kind) {
        case "add-nodes":
        case "add-edges":
            checkRows(mutation.kind, mutation.records, recordFault);
            return;
        case "update-rows":
            checkRows(mutation.kind, mutation.rows, rowUpdateFault);
            return;
        case "set-attributes":
            checkRows(mutation.kind, mutation.ids, (id) => (isId(id) ? null : "an id is not a string or a number"));
            if (!isRecord(mutation.values)) {
                throw badArgument(mutation.kind, "values is not an object");
            }

            return;
        case "remove-nodes":
        case "remove-edges":
            checkRows(mutation.kind, mutation.ids, (id) => (isId(id) ? null : "an id is not a string or a number"));
            return;
        default:
    }
}

/** `data.apply`. */
interface DataApplyCommand {
    readonly op: "data.apply";
    readonly mutation: DataMutation;
}

/**
 * Where a load comes from: a registered data source's name and its options. The element's
 * `dataSource` / `dataSourceConfig` pair may be half assigned, so either may be absent; a source
 * missing either is recorded and nothing is loaded.
 */
export interface ImportSource {
    readonly type?: string;
    readonly config?: Readonly<Record<string, unknown>>;
    /** What the reader calls the data; see `DataSourceInput.name`. */
    readonly name?: string;
    /** The file's size in bytes, when a file was read. */
    readonly size?: number;
    /** The name of the file it was read from. */
    readonly fileName?: string;
}

/** `data.import`. */
export interface DataImportCommand {
    readonly op: "data.import";
    readonly source: ImportSource;
    /** `"replace"` (the default) empties the graph first, in the same step; `"merge"` adds to it. */
    readonly mode?: "replace" | "merge";
    /**
     * `"recommended"` also chooses a layout for what was loaded, in the same step; `"placed"` draws
     * it where its data placed every node (the fixed layout), else with the layout the data asks for
     * (a DOT file's Graphviz program), else leaves the layout as it is.
     */
    readonly layout?: "recommended" | "placed" | "keep";
    /** `"data"` also pins the nodes the file marks fixed, in the same step; `"keep"` (the default) pins nothing. */
    readonly pins?: "data" | "keep";
    /** Rows a draft already read: loaded in place of reading the source again, on redo too. */
    readonly held?: HeldRows;
    /**
     * The nodes the source marks fixed when no reader parses it (a sample dataset's `fixed`
     * column); read from the reader when absent.
     */
    readonly fixed?: readonly NodeId[];
    /** An edge naming a node no node record holds: made (the default), or left out. */
    readonly unmatched?: "add" | "leave-out";
    /** A node record repeating an id an earlier one gave; see `LoadChoices.duplicateIds`. */
    readonly duplicateIds?: "first" | "merge" | "refuse";
    /** For `"merge"`: a node already in the graph keeps its attributes (the default) or takes the incoming ones. */
    readonly existing?: "keep" | "update";
    /**
     * Count the load instead of refusing it: a limit it passes is recorded in the report, and
     * the graph `present` describes counts as already there. Only a draft's scratch session sends it.
     * `pairs` holds the graph's edges by `pairKey(source, target)` (both ways on an undirected
     * graph), each with its type and weight meaning, so a record repeating one is counted as the
     * real merge counts it.
     */
    readonly measure?: {
        readonly nodes: ReadonlySet<NodeId>;
        readonly edges: number;
        readonly pairs?: ReadonlyMap<string, readonly RepeatGroup[]>;
    };
    /** Declared at construction: while the baseline window is open it becomes the baseline. */
    readonly setup?: boolean;
    /** Starts the history: see `ImportOptions.history`. */
    readonly startsHistory?: boolean;
    /**
     * Imports with the same key coalesce while the first waits its turn: the element's two
     * properties assigned one after the other are one load.
     */
    readonly coalesce?: string;
    /** The names of the tables a draft read, kept with the load in `data.sources()`. */
    readonly tables?: readonly string[];
    /** What each of `tables` held, in the same order, kept with the load in `data.sources()`. */
    readonly tableRows?: readonly ("nodes" | "edges")[];
    /** How a CSV load's file was split into columns, kept with the load in `data.sources()`. */
    readonly delimiter?: DraftTable["delimiter"];
    /**
     * `"file"` draws the file's own styles as layers, in the same step; `"none"` leaves them out.
     * Absent, the source's `styles` option decides, and without one the file's styles are left out.
     * @experimental file-styles
     */
    readonly styles?: "file" | "none";
    /**
     * How the file's styles are turned into layers; the source's `styleOptions` when absent.
     * @experimental file-styles
     */
    readonly styleOptions?: FileStyleOptions;
    /** Where the load came from, for its `data.sources()` entry; read from the source's type when absent. */
    readonly origin?: LoadedSourceKind;
    /** For a joined table: the load it was joined onto. */
    readonly joinedOnto?: SourceKey;
    /** For a joined table: the join, kept with the load in `data.sources()`. */
    readonly join?: JoinRecord;
    /** The load's key, in place of the next one: a next page or refresh adds to its entry, an edited join keeps it. */
    readonly key?: SourceKey;
    /**
     * The choices the rows were read with, as given: `data.sources()` lists them with the unmatched
     * choice resolved, so a load (or a saved one) that named none still says how it was read.
     */
    readonly choices?: Partial<LoadedChoices>;
    /** The roles each table was read with, the element's own reading included, kept with the load. */
    readonly mapping?: LoadMappingRead;
    /**
     * A token for what the rows were read from, kept with the load; only the session that read
     * them can resolve it, so `data.reloadSource` can read them again.
     */
    readonly input?: string;
}

/** What `LoadDraft` holds and hands the ingest: the rows, and how to read them. */
export interface HeldRows {
    /** Node records. */
    readonly nodes: readonly Record<string, unknown>[];
    /** Edge records. */
    readonly edges: readonly Record<string, unknown>[];
    /** Each edge record's line, as `DraftRow.line` numbers it; its position from 1 when absent. */
    readonly edgeLines?: readonly number[] | null;
    /** Each node record's line, as `DraftRow.line` numbers it; its position from 1 when absent. */
    readonly nodeLines?: readonly number[] | null;
    /** The direction the file declared, read when the rows were. */
    readonly declaredDirection: DeclaredDirection | null;
    /** The rows reading the source refused. */
    readonly errors: readonly DataLoadingError[];
    /** How many refused rows end a read: the source's error limit. */
    readonly errorLimit: number;
    /** The expression a node record's id is read with; the configured one when absent. */
    readonly idPath?: string;
    /** The node records named no id and were numbered under `idPath`, a column they did not hold. */
    readonly numbered?: true;
    /** The columns of a table whose header named neither an edge's ends nor an id, so its rows are nodes. */
    readonly unnamed?: readonly string[];
    /**
     * The file's own column its node records' ids were read from, which the records carry beside the
     * `idPath` the reader put them under.
     */
    readonly idColumn?: string;
    /** The expression an edge's source is read with; probed when absent. */
    readonly source?: string;
    /** The expression an edge's target is read with; probed when absent. */
    readonly target?: string;
    /** The record key weights are read from, with no `value` fallback; null reads none; configured when absent. */
    readonly weight?: string | null;
    /** What a row naming a pair the graph already holds does; `data.knownFields.repeatedEdges` when absent. */
    readonly repeated?: DuplicatePolicy;
    /** `"held"`: `repeated` covers only pairs held before this load; its own repeats follow the configuration. */
    readonly repeatedScope?: "held";
}

/** The load choices a `data.import` command carries. */
export type ImportChoices = Pick<
    DataImportCommand,
    "mode" | "layout" | "pins" | "existing" | "styles" | "styleOptions" | "unmatched" | "duplicateIds"
>;

/**
 * The one `data.import` command `session.data.import` and `LoadDraft.load` both send, so a file
 * loads the same whichever of the two loads it.
 * @param source - Where the rows come from.
 * @param choices - The load choices; one left out is left out of the command.
 * @param held - The rows a draft already read, loaded in place of reading the source again.
 * @returns The command.
 */
export function importCommand(source: ImportSource, choices: ImportChoices, held?: HeldRows): DataImportCommand {
    const optional = Object.fromEntries(
        (["layout", "pins", "existing", "styles", "styleOptions", "unmatched", "duplicateIds"] as const)
            .filter((key) => choices[key] !== undefined)
            .map((key) => [key, choices[key]]),
    );
    return {
        op: "data.import",
        source,
        mode: choices.mode ?? "replace",
        ...optional,
        ...(held === undefined ? {} : { held }),
    };
}

/**
 * Whether a command adds rows, and so starts the load-time algorithm list once it is recorded: an
 * add of nodes or edges, or an import naming both a source type and its options.
 * @param command - Any dispatched command.
 * @param command.op - What it does.
 * @returns True when it does.
 */
export function addsRows(command: { readonly op: string }): boolean {
    if (command.op === "data.apply") {
        const { kind } = (command as DataApplyCommand).mutation;
        return kind === "add-nodes" || kind === "add-edges";
    }

    if (command.op === "data.import") {
        const { source } = command as DataImportCommand;
        return source.type !== undefined && source.config !== undefined;
    }

    return false;
}

/** `data.expand`: what a double-click on `seed` fetched, captured so redo does not fetch again. */
interface DataExpandCommand {
    readonly op: "data.expand";
    readonly seed: NodeId;
    readonly nodes: readonly RecordInput[];
    readonly edges: readonly RecordInput[];
    /** The expression naming each edge's source, resolved once for the fetched edges. */
    readonly source?: string;
    /** The expression naming each edge's target. */
    readonly target?: string;
}

/** `data.declare`: what a column measures, overriding what the element inferred. */
interface DataDeclareCommand {
    readonly op: "data.declare";
    readonly column: { readonly kind: "node" | "edge"; readonly name: string };
    readonly declaration: MeasurementDeclaration;
}

/**
 * `data.setSource`: describe the source the graph was loaded from -- a new name for it, or the
 * source a project file recorded.
 */
interface DataSetSourceCommand {
    readonly op: "data.setSource";
    readonly source: ImportSource;
    /** Every load still in the graph, as `data.sources()` reports them; left as they are when absent. */
    readonly sources?: readonly LoadedSource[];
    /** What each load supplied; left as it is when absent. */
    readonly provenance?: Provenance;
}

/**
 * `data.label`: the name one value of a path is shown by (a community's "Group 3" called
 * "Students"), or `null` to take the name away. A name is not a data edit: rules, bindings and
 * exports still read the value itself.
 */
interface DataLabelCommand {
    readonly op: "data.label";
    /** The value path: `data.<column>` or `results.<run>.<field>`. */
    readonly path: Path;
    /** The value, compared as the legend spells it, so `3` and `"3"` are one value. */
    readonly value: string | number | boolean;
    /** The name, or null to remove it. */
    readonly label: string | null;
}

/**
 * The column settings the `columns` graph value holds, each column by `<kind>:<name>`
 * ({@link declarationKey}).
 */
export interface ColumnSettings {
    /** The hidden columns. */
    readonly hidden: readonly string[];
    /** The type each converted column was given. */
    readonly types: Readonly<Record<string, ValueType>>;
    /** Each renamed column's new name, by its old key: what a finished run's weight column follows. */
    readonly renamed: Readonly<Record<string, string>>;
}

/** The graph value holding the {@link ColumnSettings}. */
export const COLUMNS_VALUE = "columns";

/** The settings of a graph no column setting was made on. */
export const NO_COLUMN_SETTINGS: ColumnSettings = Object.freeze({
    hidden: Object.freeze([]),
    types: Object.freeze({}),
    renamed: Object.freeze({}),
});

/**
 * `data.columns`: replace the column settings, and with `move`, move a renamed column's
 * declaration to its new name.
 */
interface DataColumnsCommand {
    readonly op: "data.columns";
    readonly settings: ColumnSettings;
    readonly move?: { readonly kind: "node" | "edge"; readonly from: string; readonly to: string };
}

/** Every data op. */
export type DataCommand =
    | DataApplyCommand
    | DataImportCommand
    | DataImportSourceCommand
    | DataExpandCommand
    | DataDeclareCommand
    | DataSetSourceCommand
    | DataLabelCommand
    | DataColumnsCommand;

/** The measurements every declaration may name. */
const DECLARABLE: ReadonlySet<string> = new Set(["categorical", "ordinal", "quantitative", "time"]);

/**
 * The `attributes` slice key one column's declaration is kept under.
 * @param column - The column.
 * @param column.kind - Nodes or edges.
 * @param column.name - Its literal name.
 * @returns The key.
 */
export function declarationKey(column: { readonly kind: string; readonly name: string }): string {
    return `${column.kind}:${column.name}`;
}

/** How a session applies a data mutation: its ingest and its store. Set by whoever owns them. */
export interface DataService {
    /**
     * The loads under way, for a reader that waits for the rows to stop arriving.
     * @returns Settles once every load running or waiting has; null when none is.
     */
    loading?(): Promise<void> | null;
    /**
     * Apply one mutation, writing through the graph primitives in `draft`.
     * @param mutation - The mutation.
     * @param draft - The command's draft.
     * @param after - Starts work once the command's step is recorded, as its deferred members:
     *     the on-load runs of a command that adds rows.
     */
    apply(mutation: DataMutation, draft: Draft, after?: UndoableContext["after"]): void;
    /**
     * Apply one mutation that is large enough to be written as a load is, in slices with a frame
     * between them and load progress after each; see `Ingest.applyPaced`.
     * @param mutation - The mutation.
     * @param draft - The command's draft.
     * @param signal - Fires when the command is canceled.
     * @param after - As for {@link DataService.apply}.
     * @returns Settles once it is written; null when it is not written this way, and `apply` writes it.
     */
    applyPaced?(
        mutation: DataMutation,
        draft: Draft,
        signal: AbortSignal,
        after?: UndoableContext["after"],
    ): Promise<void> | null;
    /**
     * Carry out one import, writing through the graph primitives in `draft`.
     * @param command - The import.
     * @param draft - The command's draft.
     * @param signal - Fires when the import is canceled; it stops before the next chunk.
     * @param after - Starts work once the import's step is recorded, as its deferred members.
     * @returns Settles once the last chunk is written.
     */
    import(
        command: DataImportCommand,
        draft: Draft,
        signal: AbortSignal,
        after?: UndoableContext["after"],
    ): Promise<ImportOutcome | null | undefined>;
    /**
     * The weight meaning an edge was stored under, for a draft's report of a merge.
     * @param counter - The edge's counter.
     * @returns The meaning, or undefined when unknown.
     */
    edgeMeaning?(counter: number): string | null | undefined;
    /**
     * Set graph-level values through `draft`: what a plugin algorithm wrote to `graphResults`, or
     * the data source's new name.
     * @param values - The values by name.
     * @param draft - The command's draft.
     */
    values?(values: Readonly<Record<string, unknown>>, draft: Draft): void;
    /**
     * Take the direction a file declares, as an import of it does: kept only while the graph holds
     * no edges and the configuration has not settled one.
     * @param directed - Whether the file declares a directed graph.
     * @param statedBy - The part of the file that said so.
     * @param draft - The command's draft.
     */
    direct(directed: boolean, statedBy: string, draft: Draft): void;
}

/** A session's stable edge identity, read from its current snapshot. */
export interface EdgeIdentityService {
    /**
     * An edge's stable identity: its file id, else its ordinal among its pair's edges in its load.
     * @param id - The session edge id.
     * @returns The member, or undefined when the graph holds no such edge.
     */
    member(id: EdgeId): EdgeMember | undefined;
    /**
     * The session ids of the edges stable members name now.
     * @param members - The members.
     * @returns One entry per member: its edge's id, or undefined when it binds no single edge.
     */
    idsOf(members: readonly EdgeMember[]): (EdgeId | undefined)[];
    /**
     * An edge's own `id` value, as its record arrived: the record a session read gives carries the
     * element's edge id under `id` instead, so a writer saving the record reads the file's here.
     * @param id - The session edge id.
     * @returns The value, or undefined when the record holds none or the graph no such edge.
     */
    ownId(id: EdgeId): unknown;
}

/** The graph value naming where the graph was last loaded from. */
export const SOURCE_VALUE = "source";

/** The graph value listing every load still in the graph, oldest first. */
export const SOURCES_VALUE = "sources";

/**
 * The graph value holding the layout the graph asks to be drawn with: a graphty layout id and its
 * options (`{ layout: "graphviz-neato", options: { ... } }`), as graph-io's `requestedLayout()`
 * gives it. A load writes the request its reader declared; any caller may write one. A load that
 * asks for the recommended layout reads it.
 */
export const REQUESTED_LAYOUT_VALUE = "requestedLayout";

/** What {@link REQUESTED_LAYOUT_VALUE} holds. */
export type RequestedLayoutValue = RequestedLayout;

/**
 * A source as the graph keeps it: without the inline text or the file, which the loaded rows
 * already hold and which history must not keep alive.
 * @param source - The source.
 * @returns The descriptor.
 */
export function describeSource(source: ImportSource): ImportSource {
    const config =
        source.config === undefined
            ? undefined
            : Object.freeze(
                  Object.fromEntries(Object.entries(source.config).filter(([key]) => key !== "data" && key !== "file")),
              );

    const fileName = (source.config?.file as { readonly name?: unknown } | undefined)?.name;
    return Object.freeze({
        ...(source.type === undefined ? {} : { type: source.type }),
        ...(source.name === undefined ? {} : { name: source.name }),
        ...(source.size === undefined ? {} : { size: source.size }),
        ...(typeof fileName === "string" ? { fileName } : {}),
        ...(config === undefined ? {} : { config }),
    });
}

/** How new edges are read: the endpoint expressions and the repeated-edge policy. */
interface EdgeReadOptions {
    readonly source?: string;
    readonly target?: string;
    readonly repeated?: DuplicatePolicy;
}

/**
 * The step replacing the graph's edges: remove the edges it holds, add the new ones.
 * @param held - The ids of the edges it holds, read when the step is about to run.
 * @param records - The edges it should hold afterwards.
 * @param options - Endpoint expressions and the repeated-edge policy for the new edges.
 * @param setup - Declared at construction.
 * @returns The command.
 */
export function replaceEdgesCommand(
    held: readonly EdgeId[],
    records: readonly RecordInput[],
    options: EdgeReadOptions = {},
    setup = false,
): BatchCommand {
    const steps: DataApplyCommand[] = [];
    if (held.length > 0) {
        steps.push({ op: "data.apply", mutation: { kind: "remove-edges", ids: [...held] } });
    }

    steps.push({
        op: "data.apply",
        mutation: {
            kind: "add-edges",
            records,
            ...(options.source === undefined ? {} : { source: options.source }),
            ...(options.target === undefined ? {} : { target: options.target }),
            ...(options.repeated === undefined ? {} : { repeated: options.repeated }),
        },
    });
    return {
        op: "batch",
        label: "Replaced the edges",
        fact: { code: "data.replace-edges", params: {} },
        steps,
        ...(setup ? { setup } : {}),
    };
}

/**
 * The step replacing the graph's nodes: remove the nodes it holds that the new records do not
 * name, with their edges, give every node named again the record it was just handed (it keeps its
 * row, its position and its edges), and add the new ones.
 * @param held - The records of the nodes it holds by id, read when the step is about to run.
 * @param records - The nodes it should hold afterwards.
 * @param idPath - Where a record's id is, `data.knownFields.nodeIdPath`.
 * @param setup - Declared at construction.
 * @returns The command.
 */
export function replaceNodesCommand(
    held: ReadonlyMap<NodeId, Readonly<Record<string, unknown>>>,
    records: readonly RecordInput[],
    idPath: string,
    setup = false,
): BatchCommand {
    const named = new Map(records.map((record) => [searchRecord(record, idPath), record]));
    const gone = [...held.keys()].filter((id) => !named.has(id));
    const changed: RowUpdate<NodeId>[] = [];
    for (const [id, prior] of held) {
        const record = named.get(id);
        if (record !== undefined && !deepEquals(prior, record)) {
            changed.push({ id, values: record });
        }
    }

    const steps: DataApplyCommand[] = [];
    if (gone.length > 0) {
        steps.push({ op: "data.apply", mutation: { kind: "remove-nodes", ids: gone } });
    }

    if (changed.length > 0) {
        steps.push({
            op: "data.apply",
            mutation: { kind: "update-rows", target: "node", rows: changed, replace: true },
        });
    }

    steps.push({ op: "data.apply", mutation: { kind: "add-nodes", records, idPath } });
    return {
        op: "batch",
        label: "Replaced the nodes",
        fact: { code: "data.replace-nodes", params: {} },
        steps,
        ...(setup ? { setup } : {}),
    };
}

/**
 * The step replacing both the graph's nodes and its edges: one step, so the graph never shows the
 * new nodes without their edges. The held edges go first, so removing a node removes none twice.
 * @param heldNodes - The records of the nodes it holds by id, read when the step is about to run.
 * @param heldEdges - The ids of the edges it holds, read then too.
 * @param nodes - The nodes it should hold afterwards.
 * @param edges - The edges it should hold afterwards.
 * @param idPath - Where a record's id is, `data.knownFields.nodeIdPath`.
 * @param setup - Declared at construction.
 * @returns The command.
 */
export function replaceGraphCommand(
    heldNodes: ReadonlyMap<NodeId, Readonly<Record<string, unknown>>>,
    heldEdges: readonly EdgeId[],
    nodes: readonly RecordInput[],
    edges: readonly RecordInput[],
    idPath: string,
    setup = false,
): BatchCommand {
    const removeEdges: DataApplyCommand[] =
        heldEdges.length > 0 ? [{ op: "data.apply", mutation: { kind: "remove-edges", ids: [...heldEdges] } }] : [];
    return {
        op: "batch",
        label: "Set the graph data",
        fact: { code: "data.set", params: {} },
        steps: [
            ...removeEdges,
            ...replaceNodesCommand(heldNodes, nodes, idPath).steps,
            ...replaceEdgesCommand([], edges).steps,
        ],
        ...(setup ? { setup } : {}),
    };
}

/** The keys a moved edge record names its endpoints by, as `add-edges` reads them. */
export interface MovedEndpoints {
    readonly source: string;
    readonly target: string;
}

/**
 * The step merging nodes into one: the kept node takes the chosen values, every edge of a merged
 * node is added again with that end on the kept node, and the merged nodes are removed with
 * their own edges. Undo takes back all three as one step.
 * @param kept - The node the others merge into.
 * @param values - The values the kept node takes; none when it keeps its record as it is.
 * @param merged - The nodes merged away.
 * @param moved - Their edges' records, with each end already on the kept node.
 * @param endpoints - The keys `moved` names its ends by.
 * @param ids - Each moved edge's own id, by position in `moved`: an edge keeps its id, so the loads
 * that supplied it and a run's edge values still find it (issue #11680).
 * @returns The command.
 */
export function mergeNodesCommand(
    kept: NodeId,
    values: Readonly<Record<string, unknown>> | undefined,
    merged: readonly NodeId[],
    moved: readonly RecordInput[],
    endpoints: MovedEndpoints,
    ids: readonly EdgeId[],
): BatchCommand {
    const steps: DataApplyCommand[] = [];
    if (values !== undefined && Object.keys(values).length > 0) {
        steps.push({
            op: "data.apply",
            mutation: { kind: "update-rows", target: "node", rows: [{ id: kept, values }] },
        });
    }

    steps.push({ op: "data.apply", mutation: { kind: "remove-nodes", ids: [...merged] } });
    if (moved.length > 0) {
        steps.push({
            op: "data.apply",
            mutation: {
                kind: "add-edges",
                records: moved,
                source: endpoints.source,
                target: endpoints.target,
                ids,
            },
        });
    }

    const count = merged.length + 1;
    return {
        op: "batch",
        label: `Merged ${String(count)} nodes`,
        fact: { code: "data.merge-nodes", params: { count } },
        steps,
    };
}

/** Above this many rows a command holds the whole `graph` slice instead of each id. */
const MAX_HELD_IDS = 1024;

/**
 * The ids a patching mutation names.
 * @param mutation - A `set-attributes` or `update-rows` mutation.
 * @returns The ids, each once.
 */
function patchedIds(mutation: Extract<DataMutation, { kind: "set-attributes" | "update-rows" }>): (NodeId | EdgeId)[] {
    return mutation.kind === "set-attributes" ? [...mutation.ids] : mutation.rows.map((row) => row.id);
}

/**
 * How many rows a mutation names, for its label.
 * @param mutation - The mutation.
 * @returns The count.
 */
function sizeOf(mutation: Exclude<DataMutation, { kind: "clear" }>): number {
    switch (mutation.kind) {
        case "add-nodes":
        case "add-edges":
            return mutation.records.length;
        case "remove-nodes":
        case "remove-edges":
            return mutation.ids.length;
        default:
            return patchedIds(mutation).length;
    }
}

/**
 * The step's label.
 * @param mutation - The mutation.
 * @returns "Added 3 nodes" and the like.
 */
export function labelOf(mutation: DataMutation): string {
    if (mutation.kind === "clear") {
        return "Cleared the graph";
    }

    const count = sizeOf(mutation);
    switch (mutation.kind) {
        case "add-nodes":
            return count === 1 ? "Added a node" : `Added ${String(count)} nodes`;
        case "add-edges":
            return count === 1 ? "Added an edge" : `Added ${String(count)} edges`;
        case "remove-nodes":
            return count === 1 ? "Removed a node" : `Removed ${String(count)} nodes`;
        case "remove-edges":
            return count === 1 ? "Removed an edge" : `Removed ${String(count)} edges`;
        default:
            return `Edited ${String(count)} ${mutation.target}${count === 1 ? "" : "s"}`;
    }
}

/**
 * The step's fact.
 * @param mutation - The mutation.
 * @returns `data.add-nodes` with its count, and the like.
 */
export function factOf(mutation: DataMutation): CodedFact<HistoryCode> {
    if (mutation.kind === "clear") {
        return { code: "data.clear", params: {} };
    }

    const count = sizeOf(mutation);
    switch (mutation.kind) {
        case "add-nodes":
        case "add-edges":
        case "remove-nodes":
        case "remove-edges":
            return { code: `data.${mutation.kind}`, params: { count } };
        default:
            return { code: "data.edit", params: { target: mutation.target, count } };
    }
}

const dataApply: UndoableDefinition<DataApplyCommand> = {
    op: "data.apply",
    undo: {
        kind: "undoable",
        label: (command) => labelOf(command.mutation),
        fact: (command) => factOf(command.mutation),
    },
    moves: false,
    // A clear begins a new dataset, whose step keeps the arrangement it replaced.
    movesWhen: (command) => command.mutation.kind === "clear",
    draws: true,
    variants: ["add-nodes", "add-edges", "set-attributes", "update-rows", "remove-nodes", "remove-edges", "clear"],
    // An add's ids are not known before it runs (an edge's id is assigned, a record's id is read
    // through a path), nor are the edges a node removal takes with it, and a removal renumbers
    // every row after it, so these hold the whole slice; a small patch holds only the ids it names.
    keys: (command) => {
        const { mutation } = command;
        if (mutation.kind !== "set-attributes" && mutation.kind !== "update-rows") {
            return ["graph"];
        }

        const ids = patchedIds(mutation);
        if (ids.length > MAX_HELD_IDS) {
            return ["graph"];
        }

        return ids.map((id) => `graph/${mutation.target === "node" ? nodeKey(id) : edgeKey(String(id))}`);
    },
    lane: { kind: "queued", category: "data-add", categoryOf: (command) => categoryOf(command.mutation) },
    // The records are not structured-cloned at dispatch: `kept` freezes them once, when the job
    // runs, into the copy the graph slice keeps (ingest's `frozenRecord` keeps a frozen record as
    // it is), so the step, the journal and the graph share one copy and the caller's objects are
    // let go. A `rowsView` (the batched `importColumns`) is kept as it is, its records built when
    // read.
    byReference: ["records"],
    kept: (command) => {
        const { mutation } = command;
        if (!("records" in mutation) || isRowsView(mutation.records)) {
            return command;
        }

        const records = Object.freeze(mutation.records.map((record) => frozenRecord(record)));
        return Object.freeze({ ...command, mutation: Object.freeze({ ...mutation, records }) });
    },
    execute: (command, ctx) => {
        const service = serviceOf(ctx.services.data);
        // A large edge add is written in slices with a frame between them, so its progress shows (issue #11646).
        const paced = service.applyPaced?.(command.mutation, ctx.draft, ctx.signal, ctx.after) ?? null;
        if (paced === null) {
            service.apply(command.mutation, ctx.draft, ctx.after);
            refreshDerivedAfter(ctx);
            return undefined;
        }

        return paced.then(() => {
            refreshDerivedAfter(ctx);
        });
    },
};

/**
 * The queue category of a mutation, which decides what it obsoletes on the element's queue.
 * @param mutation - The mutation.
 * @returns `data-add`, `data-update` or `data-remove`.
 */
function categoryOf(mutation: DataMutation): "data-add" | "data-update" | "data-remove" {
    switch (mutation.kind) {
        case "add-nodes":
        case "add-edges":
            return "data-add";
        case "set-attributes":
        case "update-rows":
            return "data-update";
        default:
            return "data-remove";
    }
}

/**
 * The data service, or the refusal of a session that has none.
 * @param service - The session's data service.
 * @returns It.
 */
export function serviceOf(service: DataService | undefined): DataService {
    if (service === undefined) {
        throw new GraphtyError({
            code: "E_UNSUPPORTED",
            message: "This session holds no graph store it can write, so it cannot apply data.",
            source: "data",
        });
    }

    return service;
}

/**
 * What an import's step is called.
 * @param command - The import.
 * @returns "Loaded flights.csv" and the like.
 */
function importLabel(command: DataImportCommand): string {
    const { name, type } = importFact(command).params;
    if (name !== null) {
        return `Loaded ${String(name)}`;
    }

    return type === null ? "Set the data source" : `Loaded ${String(type)}`;
}

/**
 * The fact of an import's step: the name `data.source()` reports and the data source.
 * @param command - The import.
 * @returns `data.import` with `name` and `type`, each null when unknown.
 */
export function importFact(command: DataImportCommand): CodedFact<"data.import"> {
    const { type, config, name } = command.source;
    const file = config?.file as { name?: unknown } | undefined;
    const url = typeof config?.url === "string" && !config.url.startsWith("data:") ? config.url : undefined;
    // The same name `data.source()` reports: the one given, the file's, or the URL's last part.
    const named = [name, config?.filename, file?.name, url?.split(/[?#]/)[0]?.split("/").pop()].find(
        (each): each is string => typeof each === "string" && each !== "",
    );
    return { code: "data.import", params: { name: named ?? null, type: type ?? null } };
}

/**
 * The import's `layout` choice: the command's own, else the one its source config names (a load
 * call's options and `dataSourceConfig` carry it there, beside the reader's options).
 * @param command - the import
 * @returns `"recommended"`, `"placed"` or `"keep"`
 * @throws A `GraphtyError` with `E_BAD_COMMAND` when the config names any other value.
 */
function layoutChoiceOf(command: DataImportCommand): "recommended" | "placed" | "keep" {
    const layout = command.layout ?? command.source.config?.layout ?? "keep";
    if (layout !== "recommended" && layout !== "placed" && layout !== "keep") {
        throw new GraphtyError({
            code: "E_BAD_COMMAND",
            message: `A load's layout is "recommended", "placed" or "keep", not ${JSON.stringify(layout)}.`,
            source: "data",
            details: { reason: "bad-layout-choice", layout: JSON.stringify(layout) },
        });
    }

    return layout;
}

/**
 * The import's `pins` choice: the command's own, else the one its source config names.
 * @param command - the import
 * @returns `"data"` or `"keep"`
 * @throws A `GraphtyError` with `E_BAD_COMMAND` when it names any other value.
 */
function pinsChoiceOf(command: DataImportCommand): "data" | "keep" {
    const pins = command.pins ?? command.source.config?.pins ?? "keep";
    if (pins !== "data" && pins !== "keep") {
        throw new GraphtyError({
            code: "E_BAD_COMMAND",
            message: `A load's pins is "data" or "keep", not ${JSON.stringify(pins)}.`,
            source: "data",
            details: { reason: "bad-pins-choice", pins: JSON.stringify(pins) },
        });
    }

    return pins;
}

/**
 * Pin nodes, in the import's step; nothing for none.
 * @param ids - The nodes the file marks fixed.
 * @param dispatch - Where to dispatch the pin.
 * @returns Settles once they are pinned.
 */
function pinAll(ids: readonly NodeId[], dispatch: DispatchFunction): Promise<unknown> {
    return ids.length === 0 ? Promise.resolve() : dispatch({ op: "positions.pin", ids, pinned: true });
}

export const dataImport: UndoableDefinition<DataImportCommand> = {
    op: "data.import",
    undo: { kind: "undoable", label: importLabel, fact: importFact },
    // A chunked writer: a layout can move the lane between its chunks, so it takes the
    // arrangement it began from, and a replacing one begins a new dataset.
    moves: true,
    draws: true,
    variants: ["replace", "merge"],
    // A load writes rows it cannot name before it has read them, so it holds the whole slice.
    keys: () => ["graph"],
    lane: { kind: "queued", category: "data-add", coalesce: (command) => command.coalesce ?? null },
    // The options can carry a `File` and a whole file's text, and a draft's held rows a whole
    // file's records, an error tally and the graph a measured merge counts; none is copied.
    byReference: ["config", "held", "measure", "fixed"],
    closesBaseline: true,
    execute: async (command, ctx) => {
        // Refused before anything is read: drawing a file's styles is the file styles experiment.
        if (asksFileStyles(command) && ctx.services.fileStyles?.() === false) {
            throw featureOff("file-styles", "styles");
        }

        // The scene units one unit of the file's lengths is drawn as, once its styles are drawn:
        // the stored drawing a recommended fixed layout keeps takes the same unit (issue #2322).
        let sceneScale: number | null = null;
        const choice = layoutChoiceOf(command);
        const pins = pinsChoiceOf(command);
        // The nodes the file marks fixed, read once it is loaded. With a layout chosen for the
        // load they are pinned only once that layout has placed them, in its unit: pinned first,
        // they would keep the file's raw coordinates while the layout scaled the rest.
        let fixed: readonly NodeId[] = [];
        if (choice !== "keep") {
            adviseLayout(
                ctx,
                () => sceneScale,
                choice === "placed",
                (dispatch) => pinAll(fixed, dispatch),
            );
        }

        const replacing = command.mode !== "merge" && command.measure === undefined;
        const picked = replacing ? pickedEdges(ctx) : [];
        // A replacing load removes every earlier source: what the earlier graph and stack held, read
        // before, so the layers it leaves without purpose go once the load is in.
        const wipes = replacing && command.source.type !== undefined && command.source.config !== undefined;
        const earlier = wipes ? earlierOf(ctx) : null;

        const outcome = await serviceOf(ctx.services.data).import(command, ctx.draft, ctx.signal, ctx.after);
        refreshDerivedAfter(ctx);
        if (outcome !== null && outcome !== undefined) {
            await repickEdges(picked, ctx);
        }

        // The time field the file declares, designated in this same step.
        await designateDeclaredTime(outcome?.reader?.declaredTime, ctx);
        // The kind columns the file declares, in this same step.
        await designateDeclaredKinds(outcome?.reader, ctx);
        const reader = outcome?.reader;
        const declared = reader === null || reader === undefined ? [] : declaredPinsOf(reader);
        fixed = pins === "data" ? (command.fixed ?? declared) : [];
        if (choice === "keep") {
            await pinAll(fixed, ctx.inline);
        }
        // The file's styles, in this same step.
        const applied = await applyFileStyles(command, outcome ?? null, ctx);
        ({ sceneScale } = applied);
        requestLayout(applied.layout, ctx);
        if (earlier !== null) {
            await settleEarlierLayers(earlier, ctx);
        }

        if (choice !== "keep") {
            // Whether a Graphviz engine can draw the file is a question for a Worker, so it is
            // asked here, before the step seals and the recommendation is read.
            await ctx.services.layoutPrepare?.();
        }
    },
};

/**
 * Records the layout the drawn styles ask for, unless the reader asked for its own.
 * @param layout - The layout the file's styles ask for, or null.
 * @param ctx - The import's context.
 */
function requestLayout(layout: Awaited<ReturnType<typeof applyFileStyles>>["layout"], ctx: UndoableContext): void {
    if (layout !== null && !ctx.state.graph.values.has(REQUESTED_LAYOUT_VALUE)) {
        ctx.services.data?.values?.({ [REQUESTED_LAYOUT_VALUE]: layout }, ctx.draft);
    }
}

/** What a replacing load reads of the graph and stack before it loads. */
interface Earlier {
    readonly columns: Readonly<Record<"node" | "edge", Set<string>>>;
    readonly layers: ReadonlySet<LayerId>;
}

/**
 * The columns and layers held before a replacing load.
 * @param ctx - The import's context.
 * @returns Them.
 */
function earlierOf(ctx: UndoableContext): Earlier {
    return {
        columns: { node: columnsOf(ctx.state.graph.nodes.values()), edge: columnsOf(ctx.state.graph.edges.values()) },
        layers: new Set(ctx.state.styles.map(({ layer }) => layer.id)),
    };
}

/**
 * Remove, in the load's step, the earlier layers the load left without purpose: one that reads only
 * columns the new graph lacks, or one that paints the same channels of the same elements from the
 * same columns as a layer the load added. Any other layer whose columns remain stays, whoever made it.
 * @param earlier - What {@link earlierOf} read before the load.
 * @param ctx - The import's context.
 */
async function settleEarlierLayers(earlier: Earlier, ctx: UndoableContext): Promise<void> {
    const after = {
        node: columnsOf(ctx.state.graph.nodes.values()),
        edge: columnsOf(ctx.state.graph.edges.values()),
    };
    const gone = {
        node: new Set([...earlier.columns.node].filter((column) => !after.node.has(column))),
        edge: new Set([...earlier.columns.edge].filter((column) => !after.edge.has(column))),
    };
    for (const id of layersAReloadReplaces(ctx.state.styles, earlier.layers, gone)) {
        await ctx.inline({ op: "style.patch", action: "remove", id });
    }
}

/** A user layer naming edges by id, with each edge's stable identity before a replacing load. */
interface PickedEdges {
    readonly id: LayerId;
    readonly selector: Extract<Selector, { match: "ids" }>;
    readonly members: readonly (EdgeMember | undefined)[];
}

/**
 * The user layers whose `ids` selector names edges, read before a replacing load: a session edge
 * id is a counter that never rewinds, so the same file loaded again issues new ids.
 * @param ctx - The import's context.
 * @returns Each such layer with its edges' stable identities.
 */
function pickedEdges(ctx: UndoableContext): PickedEdges[] {
    const identity = ctx.services.edgeIdentity;
    if (identity === undefined) {
        return [];
    }

    const picked: PickedEdges[] = [];
    for (const { layer } of ctx.state.styles) {
        const { selector } = layer;
        if (layer.locked || selector.match !== "ids" || selector.edges === undefined || selector.edges.length === 0) {
            continue;
        }

        picked.push({ id: layer.id, selector, members: selector.edges.map((edge) => identity.member(edge)) });
    }

    return picked;
}

/**
 * Point each hand-picked layer at the ids the replacing load gave the same edges, in the load's
 * step, so loading the same file again keeps the layer's members. An edge the new graph does not
 * hold keeps its old id, which matches nothing.
 * @param picked - What {@link pickedEdges} read before the load.
 * @param ctx - The import's context.
 */
async function repickEdges(picked: readonly PickedEdges[], ctx: UndoableContext): Promise<void> {
    const identity = ctx.services.edgeIdentity;
    if (identity === undefined) {
        return;
    }

    for (const { id, selector, members } of picked) {
        const bound = members.filter((member): member is EdgeMember => member !== undefined);
        const ids = identity.idsOf(bound);
        let at = 0;
        const edges = (selector.edges ?? []).map((edge, k) => (members[k] === undefined ? edge : (ids[at++] ?? edge)));
        if (edges.some((edge, k) => edge !== selector.edges?.[k])) {
            await ctx.inline({ op: "style.patch", action: "update", id, patch: { selector: { ...selector, edges } } });
        }
    }
}

/**
 * Choose the layout recommended for what an import loads, once it is loaded, merged into the
 * import's step.
 * @param ctx - The import's context.
 * @param sceneScale - The scene units one unit of the file's lengths was drawn as, read once the
 *     import is done: a fixed layout draws the file's stored positions in the same unit.
 * @param placedOnly - Apply only the drawing the data gives: the fixed layout, which keeps where it placed every
 *     node, or the layout it asks for ({@link REQUESTED_LAYOUT_VALUE}: a DOT file's Graphviz program); any other
 *     advice leaves the layout as it is.
 * @param then - Work that waits for the layout: run once it is applied, or at once when none is.
 */
function adviseLayout(
    ctx: UndoableContext,
    sceneScale: () => number | null,
    placedOnly: boolean,
    then: (dispatch: DispatchFunction) => Promise<unknown>,
): void {
    const advise = ctx.services.layoutAdvice;
    ctx.after("layout:recommended", (dispatch) => {
        const advice = advise?.();
        const requested = ctx.state.graph.values.get(REQUESTED_LAYOUT_VALUE) as RequestedLayoutValue | undefined;
        if (advice === undefined || (placedOnly && advice.id !== "fixed" && advice.id !== requested?.layout)) {
            void then(dispatch).catch(logUnapplied("none"));
            return;
        }

        const { unplaced, placed = [] } = advice;
        const graphviz = GRAPHVIZ_ENGINES.some((engine) => graphvizLayoutId(engine) === advice.id);
        const scale = advice.id === "fixed" || graphviz || unplaced !== undefined ? sceneScale() : null;
        // A file that placed only some nodes: every placed node goes back where the file put it,
        // in the unit the fixed layout would draw it in (a layout may have moved it since), and
        // the advised layout runs over the unplaced ones, holding the rest still.
        const resize = scale ?? 1;
        // A Graphviz engine lays the file out in inches, and the file's lengths (its node sizes)
        // are points, 72 to the inch: drawn at the scale its styles were, so its nodes keep their
        // size against the spaces Graphviz leaves between them (with `lengths: "file"`, one point is
        // one scene unit, so an inch is 72).
        const unit = graphviz && scale !== null ? POINTS_PER_UNIT * scale : scale;
        // With no unit (the file's styles are not drawn, or size nothing) the element draws its own node size, not the
        // size Graphviz gives the file's nodes, so Graphviz lays the nodes out at their drawn size (issue #5293).
        const sized =
            graphviz && unit === null && advice.options?.nodeSize === "label"
                ? { ...advice.options, nodeSize: "drawn" }
                : advice.options;
        const options = (advice.id === "fixed" || graphviz) && unit !== null ? { ...sized, scale: unit } : sized;
        const layout = dispatch({
            op: "layout.set",
            id: advice.id,
            engine: advice.engine,
            ...(unplaced === undefined ? {} : { scope: { nodes: unplaced } }),
            ...(options === undefined ? {} : { options }),
        });
        // Once the new layout holds the placed nodes, put them back: the layout running before
        // it may have moved them.
        const placedAgain =
            unplaced === undefined
                ? layout
                : layout.then(() =>
                      dispatch({
                          op: "positions.set",
                          entries: placed.map(({ id, x, y, z = 0 }) => ({
                              id,
                              x: x * resize,
                              y: y * resize,
                              z: z * resize,
                          })),
                      }),
                  );
        // A layout computed asynchronously (fixed routing its edges through Graphviz) publishes its
        // answer after `layout.set` settles: the work waits for it, as a pin made sooner would
        // hold its node where the layout before put it.
        void placedAgain
            .then(() => ctx.services.layout?.answered?.())
            .then(() => then(dispatch))
            .catch(logUnapplied(advice.id));
    });
}

/**
 * What logs a layout an import promised and did not apply.
 * @param layout - The layout's id.
 * @returns The rejection handler.
 */
function logUnapplied(layout: string): (error: unknown) => void {
    return (error) => {
        // An undo that took the import away cancels this too; anything else is a
        // layout the import promised and did not apply.
        if ((error as { name?: unknown } | null)?.name !== "AbortError") {
            GraphtyLogger.getLogger(["graphty", "data"]).error(
                "The layout recommended for the imported data could not be applied",
                error instanceof Error ? error : new Error(String(error)),
                { layout },
            );
        }
    };
}

const dataExpand: UndoableDefinition<DataExpandCommand> = {
    op: "data.expand",
    undo: {
        kind: "undoable",
        label: (command) => `Expanded ${String(command.seed)}`,
        fact: (command) => ({ code: "data.expand", params: { node: command.seed } }),
    },
    // A slot-holding writer (design section 6.4).
    moves: true,
    draws: true,
    keys: () => ["graph"],
    lane: { kind: "immediate" },
    byReference: ["nodes", "edges"],
    execute: (command, ctx) => {
        const service = serviceOf(ctx.services.data);
        refreshDerivedAfter(ctx);
        service.apply({ kind: "add-nodes", records: command.nodes }, ctx.draft, ctx.after);
        // `first`, because a neighborhood legitimately names edges the graph already holds: the
        // edge the reader followed to get here is in both of its endpoints' neighborhoods.
        service.apply(
            {
                kind: "add-edges",
                records: command.edges,
                repeated: "first",
                ...(command.source === undefined ? {} : { source: command.source }),
                ...(command.target === undefined ? {} : { target: command.target }),
            },
            ctx.draft,
            ctx.after,
        );
    },
};

const dataDeclare: UndoableDefinition<DataDeclareCommand> = {
    op: "data.declare",
    undo: {
        kind: "undoable",
        label: (command) => `Declare ${command.column.name}`,
        fact: (command) => ({
            code: "data.declare",
            params: { kind: command.column.kind, column: command.column.name },
        }),
    },
    // A declaration repaints nothing: a layer keeps the binding it was created with.
    moves: false,
    keys: (command) => [`attributes/${declarationKey(command.column)}`],
    lane: { kind: "immediate" },
    execute: (command, ctx) => {
        const { declaration } = command;
        const { order } = declaration as { order?: unknown };
        const valid =
            DECLARABLE.has(declaration.measurement) &&
            (declaration.measurement === "ordinal"
                ? Array.isArray(order) &&
                  order.length > 0 &&
                  order.every((value) => typeof value === "string" || typeof value === "number")
                : order === undefined);
        if (!valid) {
            throw new GraphtyError({
                code: "E_BAD_COMMAND",
                message: `A declaration names one of ${[...DECLARABLE].join(", ")}, and an ordinal one lists its values in order.`,
                source: "data",
                details: { column: command.column, declaration, available: [...DECLARABLE] },
            });
        }

        const stored: MeasurementDeclaration =
            declaration.measurement === "ordinal"
                ? { measurement: "ordinal", order: Object.freeze([...declaration.order]) }
                : { measurement: declaration.measurement };
        ctx.draft.attributes.set(declarationKey(command.column), Object.freeze(stored));
    },
};

const dataSetSource: UndoableDefinition<DataSetSourceCommand> = {
    op: "data.setSource",
    undo: {
        kind: "undoable",
        label: (command) => `Name the source ${command.source.name ?? ""}`,
        fact: (command) => ({ code: "data.set-source", params: { name: command.source.name ?? null } }),
    },
    moves: false,
    keys: () => [`graph/v:${SOURCE_VALUE}`, `graph/v:${SOURCES_VALUE}`, `graph/v:${PROVENANCE_VALUE}`],
    lane: { kind: "immediate" },
    execute: (command, ctx) => {
        const { source } = command;
        if (typeof source !== "object" || source === null || Array.isArray(source)) {
            throw new GraphtyError({
                code: "E_BAD_COMMAND",
                message: "A data source is described by an object: its type, name, size and options.",
                source: "data",
                details: { reason: "not-a-source", source },
            });
        }

        const service = serviceOf(ctx.services.data);
        if (service.values === undefined) {
            throw new GraphtyError({
                code: "E_UNSUPPORTED",
                message: "This session cannot write graph values, so it cannot describe the data source.",
                source: "data",
            });
        }

        service.values(
            {
                [SOURCE_VALUE]: describeSource(source),
                ...(command.sources === undefined ? {} : { [SOURCES_VALUE]: Object.freeze([...command.sources]) }),
                ...(command.provenance === undefined ? {} : { [PROVENANCE_VALUE]: command.provenance }),
            },
            ctx.draft,
        );
    },
};

const dataLabel: UndoableDefinition<DataLabelCommand> = {
    op: "data.label",
    undo: {
        kind: "undoable",
        label: (command) =>
            command.label === null
                ? `Remove the name of ${String(command.value)}`
                : `Name ${String(command.value)} ${command.label}`,
        fact: (command) => ({
            code: "data.label",
            params: { path: command.path, value: command.value, label: command.label },
        }),
    },
    // A name repaints nothing: what an element is drawn as reads the value, never its name.
    moves: false,
    keys: (command) => [`valueLabels/${valueLabelKey(command.path, command.value)}`],
    lane: { kind: "immediate" },
    execute: (command, ctx) => {
        const { path, value, label } = command;
        const valid =
            typeof path === "string" &&
            (path.startsWith("data.") || path.startsWith("results.")) &&
            ["string", "number", "boolean"].includes(typeof value) &&
            (label === null || typeof label === "string");
        if (!valid) {
            throw new GraphtyError({
                code: "E_BAD_COMMAND",
                message:
                    'A value is named on a path ("data.<column>" or "results.<run>.<field>"), with text or null to remove the name.',
                source: "data",
                details: { path, value, label },
            });
        }

        const key = valueLabelKey(path, value);
        const name = label?.trim() ?? "";
        if (name === "") {
            ctx.draft.valueLabels.delete(key);
        } else {
            ctx.draft.valueLabels.set(key, name);
        }
    },
};

/**
 * Whether a value is column settings, as a project file may hold them.
 * @param value - The value.
 * @returns True when every part has its shape.
 */
function isColumnSettings(value: unknown): value is ColumnSettings {
    const { hidden, types, renamed } = (typeof value === "object" && value !== null ? value : {}) as Record<
        string,
        unknown
    >;
    const isMap = (map: unknown, valid: (each: unknown) => boolean): boolean =>
        typeof map === "object" && map !== null && !Array.isArray(map) && Object.values(map).every(valid);
    return (
        Array.isArray(hidden) &&
        hidden.every((each) => typeof each === "string") &&
        isMap(types, isValueType) &&
        isMap(renamed, (each) => typeof each === "string")
    );
}

const dataColumns: UndoableDefinition<DataColumnsCommand> = {
    op: "data.columns",
    undo: {
        kind: "undoable",
        label: () => "Change the column settings",
        fact: () => ({ code: "data.columns", params: {} }),
    },
    // Hiding, a type and a rename's bookkeeping repaint nothing: the rows' own edits do.
    moves: false,
    keys: (command) => [
        `graph/v:${COLUMNS_VALUE}`,
        ...(command.move === undefined
            ? []
            : [
                  `attributes/${declarationKey({ kind: command.move.kind, name: command.move.from })}`,
                  `attributes/${declarationKey({ kind: command.move.kind, name: command.move.to })}`,
              ]),
    ],
    lane: { kind: "immediate" },
    execute: (command, ctx) => {
        if (!isColumnSettings(command.settings)) {
            throw new GraphtyError({
                code: "E_BAD_COMMAND",
                message: "Column settings list the hidden columns, each converted column's type and each rename.",
                source: "data",
                details: { settings: command.settings, types: [...VALUE_TYPES] },
            });
        }

        const service = serviceOf(ctx.services.data);
        if (service.values === undefined) {
            throw new GraphtyError({
                code: "E_UNSUPPORTED",
                message: "This session cannot write graph values, so it cannot keep column settings.",
                source: "data",
            });
        }

        const { hidden, types, renamed } = command.settings;
        const empty = hidden.length === 0 && Object.keys(types).length === 0 && Object.keys(renamed).length === 0;
        service.values(
            {
                [COLUMNS_VALUE]: empty
                    ? undefined
                    : Object.freeze({
                          hidden: Object.freeze([...hidden]),
                          types: Object.freeze({ ...types }),
                          renamed: Object.freeze({ ...renamed }),
                      }),
            },
            ctx.draft,
        );

        const { move } = command;
        if (move !== undefined) {
            const from = declarationKey({ kind: move.kind, name: move.from });
            const declared = ctx.state.attributes.get(from);
            if (declared !== undefined) {
                ctx.draft.attributes.delete(from);
                ctx.draft.attributes.set(declarationKey({ kind: move.kind, name: move.to }), declared);
            }
        }
    },
};

/** The data ops' definitions. */
export const DATA_DEFINITIONS = [
    dataApply,
    dataImport,
    dataExpand,
    dataDeclare,
    dataSetSource,
    dataLabel,
    dataColumns,
] as const;
