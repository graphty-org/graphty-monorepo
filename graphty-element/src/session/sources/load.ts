/**
 * @file Loading from a network source through `session.data`: `import({ source, config })`, the
 * probe and the search, `more`, and the waiting loads of an opened project.
 *
 * A load reads the source HERE, outside any command, with the credential, then dispatches
 * `data.import-source` carrying the rows it read. So undo and redo replay rows and never fetch,
 * and the credential reaches no command, history step, journal entry, event or project file: the
 * ledger records only who the credential was (design section 14.2).
 */

import type { DuplicatePolicy } from "@graphty/graph-format";
import {
    type Credential,
    credentials,
    type ImportReport,
    type LoadFromSourceOptions,
    registry,
    SOURCE_FORMAT_PREFIX,
    sourceEndpoint,
    type SourceListing,
    type SourceListQuery,
    type SourceProbe,
    type SourceReportInfo,
} from "@graphty/graph-io";

import type { EdgeId, NodeId, SourceKey } from "../../catalog/types";
import { fixedIdsOf } from "../../data/declaredPins";
import { ErrorAggregator } from "../../data/ErrorAggregator";
import { aggregateErrors, columnsMapping, sourceGraph, toRecords } from "../../data/graph-io-import";
import { GraphtyError } from "../../errors/GraphtyError";
import { describeRows } from "../attributes";
import type { HeldRows } from "../commands/data";
import { type DataImportSourceCommand, importSourceMark } from "../commands/source-load";
import { DEFAULT_LIMITS, tooLargeError } from "../limits";
import { historyMark, supersededError } from "../loadLine";
import type { SessionCommand } from "../planning";
import { pairKey, planReplace } from "../replace";
import type { CodedFact } from "../shared";
import type { RowUpdate } from "../types";
import { originOf, resolve, slotNameOf, slotOf } from "./credentialLookup";
import { notYetRun, toGraphtyError } from "./errors";
import { factParams } from "./expand";
import type { LoadRows, SourceHost } from "./host";
import { isSourceFactKey, SOURCE_ATTR, sourceLoadsOf } from "./ids";
import { descriptorOf } from "./pending";
import { refreshReport } from "./refreshReport";
import type {
    SourceCheck,
    SourceInput,
    SourceLoadOptions,
    SourceLoadRecord,
    SourceMoreOptions,
    SourcePreview,
    SourcePreviewOptions,
    SourceRead,
    SourceRefreshReport,
} from "./types";

/** How many refused rows a source read keeps before it stops counting. */
const ERROR_LIMIT = 100;

/** How many nodes a preview shows when the caller names no cap. */
const PREVIEW_NODES = 25;

/**
 * The most pages a refresh or a waiting load reads again, whatever the record says it read: a
 * received file's `pages` must not make one refresh read a whole service.
 * ponytail: a fixed ceiling; derive it from the saved `limits.maxNodes` if 100 pages ever runs short.
 */
const MAX_PAGES = 100;

/** What one read of a source settled: the credential it used, its slot and whether it was remembered. */
interface Access {
    readonly endpoint: string | null;
    readonly credential: Credential | undefined;
    /** The credential slot the credential fills: the source's, else `default`. */
    readonly slot: string;
    readonly stored: boolean;
}

/**
 * The endpoint and the credential a call uses: the caller's, else the remembered one for the
 * source, the endpoint's origin and the source's credential slot. A source whose slot is required
 * and gets none is refused before any request, with `E_SOURCE_AUTH` (`slot`, `stored: false`); an
 * optional slot with none runs without.
 * @param host - the session pieces
 * @param id - the source id
 * @param options - the caller's options
 * @param params - the load's params, which pick an example's published login among several at one origin
 * @returns the access
 */
async function accessFor(
    host: SourceHost,
    id: string,
    options: SourceLoadOptions,
    params?: Readonly<Record<string, unknown>>,
): Promise<Access> {
    const descriptor = descriptorOf(id);
    // The `url` source's address is its endpoint, so a credential is found by that address's origin.
    const found = sourceEndpoint(descriptor, params ?? {}, options.endpoint);
    const endpoint = found === null ? null : String(found);
    const slot = slotNameOf(id);
    if (options.credential !== undefined) {
        return { endpoint, credential: options.credential, slot, stored: false };
    }

    const remembered = endpoint === null ? undefined : await resolve(host.owner, id, originOf(endpoint), params);
    if (remembered === undefined && (descriptor?.authRequired === "required" || slotOf(id)?.required === true)) {
        throw new GraphtyError({
            code: "E_SOURCE_AUTH",
            message: `The ${id} source needs a credential and none was given or remembered.`,
            source: "data",
            details: {
                origin: endpoint === null ? null : originOf(endpoint),
                status: null,
                scheme: descriptor?.auth?.[0] ?? null,
                serverCode: null,
                slot,
                stored: false,
            },
        });
    }

    return { endpoint, credential: remembered, slot, stored: remembered !== undefined };
}

/**
 * graph-io's options for a call: never `write` unless asked, never anything recorded.
 * @param access - the endpoint and the credential
 * @param options - the caller's options
 * @returns the options
 */
function ioOptions(access: Access, options: SourceLoadOptions): LoadFromSourceOptions {
    return {
        ...(access.endpoint === null ? {} : { endpoint: access.endpoint }),
        ...(access.credential === undefined ? {} : { credential: access.credential }),
        ...(options.limits === undefined ? {} : { limits: options.limits }),
        ...(options.retry === undefined ? {} : { retry: options.retry }),
        ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    };
}

/**
 * Run a graph-io call, turning its coded failure into the element's error.
 * @param access - whether the credential was a remembered one
 * @param work - the call
 * @returns what it returned
 */
async function coded<T>(access: Access, work: () => Promise<T>): Promise<T> {
    try {
        return await work();
    } catch (error) {
        throw toGraphtyError(error, { slot: access.slot, stored: access.stored });
    }
}

/** What reading a source produced: the rows and graph-io's facts about the read. */
interface Read {
    readonly held: HeldRows;
    readonly info: SourceReportInfo | undefined;
    /** graph-io's issues, as codes and params. */
    readonly issues: readonly CodedFact[];
    /** The nodes the source marks fixed (graph-io's `fixed` role), which a `pins: "data"` load pins. */
    readonly fixed: readonly NodeId[];
}

/** graph-io's report of a CSV table whose rows no column keys: they were numbered. */
const NO_UNIQUE_ID = "W_CSV_NO_UNIQUE_ID";

/** graph-io's report of a CSV table whose header names nothing, its rows read as nodes. */
const ROWS_AS_NODES = "W_CSV_ROWS_AS_NODES";

/** graph-io's code for a node row whose id an earlier row gave. */
const DUPLICATE_NODE = "W_DUPLICATE_NODE";

/**
 * The node rows a read left out for repeating an earlier row's id, which graph-io gives with the
 * issue (a key it guessed from the values), as rows the load then leaves out itself: so the first
 * row stands and the reader is told, as when the same file is opened. ponytail: the cells are the
 * file's text, and a read past graph-io's 1,000 warnings of one code gives only the first 1,000.
 * @param report - graph-io's report
 * @param idColumn - the column the rows were keyed by
 * @returns the rows, each under its id
 */
function leftOutRows(report: Pick<ImportReport, "issues">, idColumn: string | undefined): Record<string, unknown>[] {
    return report.issues.flatMap((issue) => {
        const record = issue.params?.record;
        if (
            issue.code !== DUPLICATE_NODE ||
            typeof record !== "object" ||
            record === null ||
            typeof issue.element !== "string"
        ) {
            return [];
        }
        return [
            {
                ...(record as Record<string, unknown>),
                id: issue.element,
                ...(idColumn === undefined ? {} : { [idColumn]: issue.element }),
            },
        ];
    });
}

/**
 * The file's own column its nodes were keyed by, which graph-io reads into the node's id: the records
 * carry it again, under its own name.
 * @param params - The params the read was made with, its CSV id column worked out.
 * @param nodes - The node records.
 * @returns The column, or undefined when the read names none, names it `id`, or a record holds it already.
 */
function ownIdColumn(
    params: Readonly<Record<string, unknown>>,
    nodes: readonly Record<string, unknown>[],
): string | undefined {
    const column = params.idColumn;
    return typeof column === "string" &&
        column !== "" &&
        column !== "id" &&
        !/^\d+$/.test(column) &&
        nodes.every((row) => !(column in row))
        ? column
        : undefined;
}

/**
 * A node record with its id under the file's own column too.
 * @param row - The record.
 * @param column - The column.
 * @returns The record.
 */
function withOwnId(row: Readonly<Record<string, unknown>>, column: string): Record<string, unknown> {
    const { id } = row;
    return { id, [column]: id, ...row };
}

/**
 * Read a source into rows, outside any command.
 * @param id - the source id
 * @param config - its params
 * @param access - the endpoint and the credential
 * @param options - the caller's options
 * @returns the rows
 */
async function readRows(
    id: string,
    config: Readonly<Record<string, unknown>>,
    access: Access,
    options: SourceLoadOptions,
): Promise<Read> {
    const loaded = await coded(access, () => registry.loadFromSource(id, config, ioOptions(access, options)));
    const { snapshot, report } = loaded;
    const { nodes, edges } = toRecords(sourceGraph(loaded), columnsMapping(snapshot));
    const errors = new ErrorAggregator(ERROR_LIMIT);
    aggregateErrors(report, errors);
    const columns = report.issues.find((issue) => issue.code === ROWS_AS_NODES)?.params?.columns;
    const idColumn = ownIdColumn({ ...config, ...report.source?.params }, nodes);
    return {
        held: {
            nodes: [
                ...(idColumn === undefined ? nodes : nodes.map((row) => withOwnId(row, idColumn))),
                ...leftOutRows(report, idColumn),
            ],
            edges,
            // ponytail: the direction a source declares is not passed on yet; add it once a source
            // states one in its report.
            declaredDirection: null,
            errors: errors.getErrors(),
            errorLimit: ERROR_LIMIT,
            idPath: "id",
            ...(idColumn === undefined ? {} : { idColumn }),
            ...(report.issues.some((issue) => issue.code === NO_UNIQUE_ID) ? { numbered: true as const } : {}),
            ...(Array.isArray(columns) ? { unnamed: columns as readonly string[] } : {}),
            source: "source",
            target: "target",
        },
        info: report.source,
        issues: report.issues.map((issue) => ({ code: issue.code, params: factParams(issue.params) })),
        fixed: fixedIdsOf(snapshot),
    };
}

/**
 * Dispatch the rows as one undoable step.
 * @param host - the session pieces
 * @param key - the key of the load the rows belong to
 * @param input - the source and its params
 * @param read - the rows
 * @param options - the load choices
 * @param callerKey - the caller's key, stamped with `trigger: "load"` on the step's journal entry
 * @returns settles once they are drawn
 */
function dispatchRows(
    host: SourceHost,
    key: string,
    input: SourceInput,
    read: Read,
    options: SourceLoadOptions,
    callerKey: string | undefined,
): Promise<unknown> {
    return host.dispatch(importCommand(host, key, input, read, options), {
        trigger: "load",
        ...(callerKey === undefined ? {} : { callerKey }),
    });
}

/**
 * The choices of a merge that adds to a load the graph lists already (a next page, a refresh, a
 * waiting load run again), so its rows count under that load's `data.sources()` entry.
 * @param host - the session pieces
 * @param load - the load's key
 * @returns the entry's key, when the graph lists one for the load
 */
function sameEntry(host: SourceHost, load: string): { sourceKey?: SourceKey } {
    const sourceKey = host.sourceKeyOf(load);
    return sourceKey === undefined ? {} : { sourceKey };
}

/**
 * The step that loads a read's rows, each stamped with the load that brought it.
 * @param host - the session pieces
 * @param key - the key of the load the rows belong to
 * @param input - the source and its params
 * @param read - the rows
 * @param options - the load choices
 * @returns the command
 */
function importCommand(
    host: SourceHost,
    key: string,
    input: SourceInput,
    read: Read,
    options: SourceLoadOptions & { readonly sourceKey?: SourceKey; readonly repeated?: DuplicatePolicy },
): DataImportSourceCommand {
    // Every row names the load that brought it, so expand, collapse and refresh can find its source.
    // A merge joins a held node's `_source.loads` to this key (ingest's withHeldLoads). ponytail: an
    // edge the graph holds keeps its own keys; join them too if an edge must answer to both loads.
    const stamp = (row: Record<string, unknown>): Record<string, unknown> => ({ ...row, [SOURCE_ATTR.loads]: [key] });
    const merge = options.mode === "merge";
    // A node no expansion has fetched around reads "none" (design section 14.4); a merge keeps
    // what an earlier expansion found about a node already there.
    const stampNode = (row: Record<string, unknown>): Record<string, unknown> => ({
        [SOURCE_ATTR.expansion]: (merge ? host.node(row.id as NodeId)?.[SOURCE_ATTR.expansion] : undefined) ?? "none",
        ...stamp(row),
    });
    const held: HeldRows = {
        ...read.held,
        nodes: read.held.nodes.map(stampNode),
        edges: read.held.edges.map(stamp),
        // A merge re-reads edges the graph may already hold (a next page, a rerun of a saved load):
        // one per pair, as an expansion does, unless the caller names the rule (a refresh folds by
        // its load's). ponytail: also folds a real parallel edge the source returns again; match on
        // the source's edge id instead if parallel edges matter.
        ...(merge ? { repeated: options.repeated ?? "first" } : {}),
    };
    const command: DataImportSourceCommand = {
        op: "data.import-source",
        source: {
            type: `${SOURCE_FORMAT_PREFIX}${input.source}`,
            config: read.info?.params ?? input.config,
            ...(input.name === undefined ? {} : { name: input.name }),
        },
        mode: options.mode ?? "replace",
        held,
        ...(options.layout === undefined ? {} : { layout: options.layout }),
        // Pinned in the load's own step, as a file's or a dataset's are; left off when none is marked.
        ...(options.pins === undefined ? {} : { pins: options.pins }),
        ...(read.fixed.length === 0 ? {} : { fixed: read.fixed }),
        ...(options.existing === undefined ? {} : { existing: options.existing }),
        ...(options.unmatched === undefined ? {} : { unmatched: options.unmatched }),
        ...(options.duplicateIds === undefined ? {} : { duplicateIds: options.duplicateIds }),
        ...(options.sourceKey === undefined ? {} : { key: options.sourceKey }),
        ...historyMark(options),
    };
    return command;
}

/**
 * How many nodes and edges the source holds for a read: what the source counted, else what it
 * read when the read is complete, else what the caller knew.
 * @param read - the read
 * @param known - what the caller knew of the nodes
 * @param knownEdges - what the caller knew of the edges
 * @returns `{ total, totalEdges }`, each left out when nothing tells
 */
function totalOf(read: Read, known: number | undefined, knownEdges?: number): { total?: number; totalEdges?: number } {
    const complete = (read.info?.next ?? null) === null;
    const nodes = read.info?.total?.nodes ?? (complete ? read.held.nodes.length : known);
    const edges = read.info?.total?.edges ?? (complete ? read.held.edges.length : knownEdges);
    return {
        ...(nodes === undefined ? {} : { total: nodes }),
        ...(edges === undefined ? {} : { totalEdges: edges }),
    };
}

/** What `SourceRead.rows` holds: the read, and what it was read with, for the load that takes it. */
interface HeldRead {
    readonly access: Access;
    readonly read: Read;
    readonly options: SourceLoadOptions;
    /** How many nodes the source holds, when the caller knew (a sample's count). */
    readonly known?: number;
    /** The example's id, for a read of one of the source's examples (`readExample`). */
    readonly exampleId?: string;
}

/**
 * Refuses a count past what the renderer can draw, as a load into an empty graph would be.
 * @param of - what is counted
 * @param count - how many were read
 * @param limit - the most the renderer can draw
 * @throws A `GraphtyError` with `E_TOO_LARGE` when the count is past the limit
 */
function refuseAboveCeiling(of: "nodes" | "edges", count: number, limit: number): void {
    if (count > limit) {
        throw tooLargeError(of, 0, count, limit, { nodes: 0, edges: 0 });
    }
}

/**
 * Read a source without loading it, for a `data.import` that may run in another session.
 * @param host - the session pieces
 * @param input - the source and its params
 * @param options - the load options; the import that takes the read keeps them
 * @param known - how many nodes the source holds, when the caller knows (a sample's count)
 * @param exampleId - the example's id, for a read of one of the source's examples
 * @returns the read
 */
export async function readSource(
    host: SourceHost,
    input: SourceInput,
    options: SourceLoadOptions,
    known?: number,
    exampleId?: string,
): Promise<SourceRead> {
    const access = await accessFor(host, input.source, options, input.config);
    const read = await readRows(input.source, input.config, access, options);
    const { renderCeiling, edgesDrawn } = host.ceilings?.() ?? DEFAULT_LIMITS;
    refuseAboveCeiling("nodes", read.held.nodes.length, renderCeiling);
    refuseAboveCeiling("edges", read.held.edges.length, edgesDrawn);
    const rows: HeldRead = {
        access,
        read,
        options,
        ...(known === undefined ? {} : { known }),
        ...(exampleId === undefined ? {} : { exampleId }),
    };
    return { ...input, nodes: read.held.nodes.length, edges: read.held.edges.length, rows };
}

/**
 * What the ledger records of a finished read.
 * @param input - the source and its params
 * @param read - the rows and graph-io's facts
 * @param access - the endpoint and the credential
 * @param options - the load options
 * @param known - how many nodes the source holds, when the caller knows
 * @returns the facts
 */
function loadFacts(
    input: SourceInput,
    read: Read,
    access: Access,
    options: SourceLoadOptions,
    known?: number,
): Parameters<SourceHost["ledger"]["addLoad"]>[0] {
    return {
        source: input.source,
        version: read.info?.version ?? descriptorOf(input.source)?.version ?? 1,
        // What the read worked out from the data (a CSV's id column) is saved with the params, so a
        // reopened project, a refresh or a next page reads the data the same way.
        config: read.info?.params ?? input.config,
        endpoint: read.info?.endpoint ?? access.endpoint,
        // The ledger keeps only the recordable choices; the credential and `write` never reach it.
        // The mode is the one the load ran with, as an opened project's record says it.
        options: { ...options, mode: options.mode ?? "replace" },
        next: read.info?.next ?? null,
        validators: read.info?.validators ?? {},
        credential: access.credential ?? null,
        credentialSlot: access.slot,
        ...totalOf(read, known),
        ...(options.expand === undefined ? {} : { expand: options.expand }),
    };
}

/** What `replaceSource` needs from a read of a network source, before it plans. */
export interface NetworkDraft {
    /** The new load's key; the rows are stamped with it. */
    readonly key: string;
    /** The rows as read, unstamped, to compare with the graph's. */
    readonly held: HeldRows;
    /** The step that merges the rows. */
    readonly command: DataImportSourceCommand;
    /** Takes the new load's record back, when its step failed. */
    rollback(): void;
}

/**
 * Read a source to replace a load with, outside any command, and record the new load. A new record
 * and never an edit of the old one: the ledger is outside undo, so undoing the replace brings the
 * old rows back and they name the old record, whose query a refresh then uses.
 * @param host - the session pieces
 * @param input - the source and its params
 * @param options - the load options
 * @param sourceKey - the `data.sources()` entry the rows go under
 * @param mode - what the record says the load ran with: the replaced load's mode
 * @returns the draft
 */
export async function networkDraft(
    host: SourceHost,
    input: SourceInput,
    options: SourceLoadOptions,
    sourceKey: SourceKey,
    mode: SourceLoadOptions["mode"],
): Promise<NetworkDraft> {
    const access = await accessFor(host, input.source, options, input.config);
    const read = await readRows(input.source, input.config, access, options);
    const before = host.ledger.toMember();
    const record = host.ledger.addLoad(loadFacts(input, read, access, { ...options, mode }));
    return {
        key: record.key,
        held: read.held,
        command: importCommand(host, record.key, input, read, { ...options, mode: "merge", sourceKey }),
        rollback: () => {
            host.ledger.fromMember(before);
        },
    };
}

/**
 * Load from a source as one undoable step, and record the load.
 * @param host - the session pieces
 * @param input - the source and its params, or what `readExample` read, which loads without a fetch
 * @param given - the load options
 * @param total - how many nodes the source holds, when the caller knows (a sample's count)
 * @param exampleId - the example's id, for a load of one of the source's examples
 * @returns the load's record
 */
export async function importSource(
    host: SourceHost,
    input: SourceInput | SourceRead,
    given: SourceLoadOptions,
    total?: number,
    exampleId?: string,
): Promise<SourceLoadRecord> {
    const held = "rows" in input ? (input.rows as HeldRead) : undefined;
    const options = held === undefined ? given : { ...held.options, ...given };
    const access = held?.access ?? (await accessFor(host, input.source, options, input.config));
    const read = held?.read ?? (await readRows(input.source, input.config, access, options));
    // A load asked for earlier dispatches first, however long it spends reading (issue #3382).
    await host.waitTurn?.();
    // Recorded as the step is dispatched, so a consumer that hears the step finds the record; put
    // back as it was when the step fails.
    const before = host.ledger.toMember();
    const pendingBefore = [...host.pending];
    if ((options.mode ?? "replace") === "replace") {
        host.pending.clear();
    }

    // The ledger keeps every record; `data.loads()` lists the ones whose rows the graph holds, so
    // undoing this load (or the load it replaces) takes its record away (or back) with the rows.
    const record = host.ledger.addLoad(loadFacts(input, read, access, options, total ?? held?.known));
    const listed = host.sourceKeys?.() ?? new Set<SourceKey>();
    try {
        // Stamped with this call's own key, never one a read was made with.
        await dispatchRows(host, record.key, input, read, options, given.callerKey);
    } catch (error) {
        host.ledger.fromMember(before);
        host.pending.clear();
        for (const key of pendingBefore) {
            host.pending.add(key);
        }

        throw error;
    }

    // The caller's key is this call's own, never one a read was made with.
    const example = exampleId ?? held?.exampleId;
    host.loaded?.(listed, options.mode ?? "replace", {
        sourceId: input.source,
        ...(example === undefined ? {} : { sample: { exampleId: example } }),
        ...(given.callerKey === undefined ? {} : { callerKey: given.callerKey }),
    });
    return record;
}

/**
 * What reading one of a source's examples takes: its params, endpoint, published login and first page.
 * @param source - the source id
 * @param id - the example's id within the source
 * @param options - the load options; a credential or endpoint given here wins
 * @returns the source's input, the options and how many nodes the example holds
 * @throws A `GraphtyError` with `E_SOURCE_UNKNOWN` when the source lists no such example
 */
function exampleRead(
    source: string,
    id: string,
    options: SourceLoadOptions,
): { input: SourceInput; options: SourceLoadOptions; known: number | undefined } {
    const examples = descriptorOf(source)?.examples ?? [];
    const example = examples.find((each) => each.id === id);
    if (example === undefined) {
        throw new GraphtyError({
            code: "E_SOURCE_UNKNOWN",
            message: `The ${JSON.stringify(source)} source lists no example with id ${JSON.stringify(id)}.`,
            source: "data",
            details: { source, id, known: examples.map((each) => each.id) },
        });
    }

    const login = example.publicLogin;
    // An example too big to load whole starts with the first page its descriptor names; `more` reads on.
    const firstPage =
        example.firstPage === undefined ? {} : { limits: { maxNodes: example.firstPage, onLimit: "stop" as const } };
    return {
        input: { source, config: example.params, name: example.plainName },
        options: {
            ...(example.endpoint === undefined ? {} : { endpoint: example.endpoint }),
            ...(login === undefined ? {} : { credential: credentials.basic(login.username, login.password) }),
            ...firstPage,
            ...options,
        },
        known: example.counts?.nodes,
    };
}

/**
 * Load one of a source's examples.
 * @param host - the session pieces
 * @param source - the source id
 * @param id - the example's id within the source
 * @param options - the load options; a credential or endpoint given here wins
 * @returns the load's record
 */
export async function loadExample(
    host: SourceHost,
    source: string,
    id: string,
    options: SourceLoadOptions,
): Promise<SourceLoadRecord> {
    const example = exampleRead(source, id, options);
    return importSource(host, example.input, example.options, example.known, id);
}

/**
 * Read one of a source's examples without loading it, for a `data.import` that may run in another session.
 * @param host - the session pieces
 * @param source - the source id
 * @param id - the example's id within the source
 * @param options - the load options; a credential or endpoint given here wins
 * @returns the read
 */
export async function readExample(
    host: SourceHost,
    source: string,
    id: string,
    options: SourceLoadOptions,
): Promise<SourceRead> {
    const example = exampleRead(source, id, options);
    return readSource(host, example.input, example.options, example.known, id);
}

/**
 * Check a source's params and credential.
 * @param host - the session pieces
 * @param input - the source and its params
 * @param options - the credential and endpoint
 * @returns what the service said
 */
export async function testSource(
    host: SourceHost,
    input: SourceInput,
    options: SourceLoadOptions,
): Promise<SourceProbe> {
    const access = await accessFor(host, input.source, options, input.config);
    return coded(access, () => registry.probeSource(input.source, input.config, ioOptions(access, options)));
}

/**
 * Search what a source holds.
 * @param host - the session pieces
 * @param input - the source and its params
 * @param query - the search
 * @param options - the credential and endpoint
 * @returns one page of neutral rows
 */
export async function listSource(
    host: SourceHost,
    input: SourceInput,
    query: Omit<SourceListQuery<Record<string, unknown>>, "params">,
    options: SourceLoadOptions,
): Promise<SourceListing> {
    const access = await accessFor(host, input.source, options, input.config);
    return coded(access, () =>
        registry.listFromSource(input.source, { ...query, params: input.config }, ioOptions(access, options)),
    );
}

/** The fetches running per session (keyed by its ledger), by verb and load key. */
const running = new WeakMap<object, Map<string, Promise<void>>>();

/**
 * Run a fetch for one load, or join the one already running for it, so two quick calls make one
 * request and count one page.
 * @param host - the session pieces
 * @param key - the verb and the load's key
 * @param run - the fetch
 * @returns settles when the running fetch does
 */
function joinRunning(host: SourceHost, key: string, run: () => Promise<void>): Promise<void> {
    let calls = running.get(host.ledger);
    if (calls === undefined) {
        calls = new Map();
        running.set(host.ledger, calls);
    }
    const ahead = calls.get(key);
    if (ahead !== undefined) {
        return ahead;
    }
    const call = run().finally(() => calls.delete(key));
    calls.set(key, call);
    return call;
}

/**
 * Throw `E_SUPERSEDED` when the load was removed (a replacing load, a clear, an undo) or its cursor
 * moved while its page was read, so rows of a dead load are never merged.
 * @param host - the session pieces
 * @param key - the load's key
 * @param cursor - the cursor the page was read from, or undefined to check only that the load is there
 */
function requireUnchanged(host: SourceHost, key: string, cursor?: SourceLoadRecord["next"]): void {
    const now = host.ledger.loads().find((r) => r.key === key);
    // `loads()` hands out copies, so the cursor is compared by value.
    if (now === undefined || (cursor !== undefined && JSON.stringify(now.next) !== JSON.stringify(cursor))) {
        throw supersededError(now?.source ?? "source");
    }
}

/**
 * Load the next page after a capped load, merged in: the chosen load, else the newest load that
 * has more and is not waiting to run. The load's own caps apply again unless the caller gives others.
 * A call made while the same load's page is still being read joins that read.
 * @param host - the session pieces
 * @param options - the load options and the load; `mode` is always "merge"
 * @returns settles once the page is drawn, or at once when the load has no more
 * @throws A `GraphtyError` with `E_SUPERSEDED` when the load was removed while its page was read.
 */
export async function more(host: SourceHost, options: SourceMoreOptions): Promise<void> {
    const { load } = options;
    const loads = host.loads();
    const record =
        load === undefined
            ? [...loads].reverse().find((r) => r.next !== null && !host.pending.has(r.key))
            : requireLoad(host, load);
    if (!record?.next) {
        return;
    }

    await joinRunning(host, `more:${record.key}`, () => readMore(host, record, options));
}

/**
 * Read and merge one more page of a load.
 * @param host - the session pieces
 * @param record - the load, which has more
 * @param options - the load options
 */
async function readMore(host: SourceHost, record: SourceLoadRecord, options: SourceMoreOptions): Promise<void> {
    const { load: _load, ...rest } = options;
    const cursor = record.next;
    if (cursor === null) {
        return;
    }
    const saved = record.options as Pick<SourceLoadOptions, "limits">;
    const config = currentParams(record);
    const access = await accessFor(
        host,
        record.source,
        {
            ...rest,
            endpoint: rest.endpoint ?? record.endpoint ?? undefined,
        },
        record.config,
    );
    const read = await readRows(record.source, config, access, {
        ...(saved.limits === undefined ? {} : { limits: saved.limits }),
        ...rest,
        cursor,
    });
    await host.waitTurn?.();
    requireUnchanged(host, record.key, cursor);
    await host.dispatch(
        importCommand(host, record.key, { source: record.source, config }, read, {
            ...rest,
            mode: "merge",
            ...sameEntry(host, record.key),
        }),
    );
    host.ledger.refreshLoad(record.key, {
        pages: 1,
        next: read.info?.next ?? null,
        ...(read.info?.validators === undefined ? {} : { validators: read.info.validators }),
        credential: access.credential ?? null,
        credentialSlot: access.slot,
        endpoint: access.endpoint,
        // A count the source ran replaces the total; a page read on from a cursor counts nothing,
        // so the total is kept. A capped Cypher query reruns from the start, so its last page
        // holds every row.
        ...((read.info?.next ?? null) === null && cursor.rows !== undefined ? { total: read.held.nodes.length } : {}),
        ...(read.info?.total?.nodes === undefined ? {} : { total: read.info.total.nodes }),
        ...(read.info?.total?.edges === undefined ? {} : { totalEdges: read.info.total.edges }),
    });
    host.emit("source:refreshed", { load: record.key });
}

/**
 * A load the graph holds that may fetch, by its key in `data.loads()` or its entry's key in
 * `data.sources()`.
 * @param host - the session pieces
 * @param key - the load's key, or its `sources()` entry's
 * @returns the record
 * @throws A `GraphtyError` with `E_LOAD_UNKNOWN` for a key neither lists, and `E_SOURCE_PENDING`
 *     for a load an opened project holds that has not run since it opened.
 */
function requireLoad(host: SourceHost, key: string): SourceLoadRecord {
    const loads = host.loads();
    const record = loads.find((r) => r.key === key) ?? loads.find((r) => host.sourceKeyOf(r.key) === key);
    if (record !== undefined && host.pending.has(record.key)) {
        throw notYetRun(record.key);
    }

    if (record === undefined) {
        throw new GraphtyError({
            code: "E_LOAD_UNKNOWN",
            message: `No source load the graph holds has key ${JSON.stringify(key)}.`,
            source: "data",
            details: { key, known: loads.map((r) => r.key) },
        });
    }

    return record;
}

/**
 * Read a few rows of a source, loading nothing: at most `maxNodes` nodes (the cap is sent to the
 * source, so a database returns no more), the edges between them, their columns, whether there is
 * more, the server's facts and the read's issues.
 * @param host - the session pieces
 * @param input - the source and its params
 * @param options - the cap, the credential and the endpoint
 * @returns the preview
 */
export async function previewSource(
    host: SourceHost,
    input: SourceInput,
    options: SourcePreviewOptions,
): Promise<SourcePreview> {
    const { maxNodes: asked = PREVIEW_NODES, ...rest } = options;
    // The caller's own cap holds here as it would on a load: the preview reads no more than either.
    const callerCap = rest.limits?.maxNodes;
    const maxNodes = callerCap === undefined ? asked : Math.min(asked, callerCap);
    const access = await accessFor(host, input.source, rest, input.config);
    const readUpTo = (cap: number): Promise<Read> =>
        readRows(input.source, input.config, access, {
            ...rest,
            limits: { ...rest.limits, maxNodes: cap, onLimit: "stop" },
        });
    // A source that cannot cut its answer short (a whole network file) refuses a cap below its size,
    // before its first byte. It is read as a load would be, and the slice below is the preview.
    const read = await readUpTo(maxNodes).catch((error: unknown) => {
        if (!(error instanceof GraphtyError) || error.code !== "E_SOURCE_LIMIT") {
            throw error;
        }
        return readUpTo(rest.limits?.maxNodes ?? (host.ceilings?.() ?? DEFAULT_LIMITS).renderCeiling);
    });
    // The `_source.` facts are the element's bookkeeping, not the source's data.
    const nodes = read.held.nodes.slice(0, maxNodes).map(withoutSourceFacts);
    const kept = new Set(nodes.map((row) => String(row.id)));
    const edges = read.held.edges
        .filter((row) => kept.has(String(row.source)) && kept.has(String(row.target)))
        .map(withoutSourceFacts);
    const facts = { ...read.info?.server };
    const labelPath = host.labelPath();
    return Object.freeze({
        nodes: Object.freeze(nodes),
        rows: Object.freeze(nodes.map((row) => Object.freeze({ id: row.id as NodeId, name: nameOf(row, labelPath) }))),
        edges: Object.freeze(edges),
        columns: Object.freeze([...describeRows(nodes, "node"), ...describeRows(edges, "edge")]),
        more: (read.info?.next ?? null) !== null || read.held.nodes.length > maxNodes,
        serverFacts: Object.freeze(
            Object.entries(facts).map(([name, value]) => Object.freeze({ code: `source.${name}`, params: { value } })),
        ),
        // A cap the preview set for itself is `more`, not the caller's cap: only the caller's warns.
        issues: Object.freeze(
            maxNodes === callerCap ? read.issues : read.issues.filter((issue) => !isNodeCapWarning(issue)),
        ),
    });
}

/**
 * Whether an issue is graph-io's warning that the node cap was reached.
 * @param issue - the issue
 * @returns true for `W_SOURCE_LIMIT` on `maxNodes`
 */
function isNodeCapWarning(issue: CodedFact): boolean {
    return issue.code === "W_SOURCE_LIMIT" && issue.params.limit === "maxNodes";
}

/**
 * A row without the element's `_source.` facts.
 * @param row - the row
 * @returns a copy without them
 */
function withoutSourceFacts(row: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
    return Object.freeze(Object.fromEntries(Object.entries(row).filter(([name]) => !isSourceFactKey(name))));
}

/**
 * A row's name as `data.name` reads a loaded node's: the value at the label path, as text, else
 * the id.
 * @param row - the row
 * @param path - `data.knownFields.nodeLabelPath`, or null for none
 * @returns the name
 */
function nameOf(row: Readonly<Record<string, unknown>>, path: string | null): string {
    const value = path === null ? undefined : row[path];
    if (typeof value === "string" && value !== "") {
        return value;
    }

    return typeof value === "number" || typeof value === "boolean" || typeof value === "bigint"
        ? String(value)
        : String(row.id);
}

/**
 * Ask the source whether a load's data changed, loading nothing. A source that cannot tell (no
 * `validate`, or validators it cannot compare) answers null.
 * @param host - the session pieces
 * @param key - the load's key, or its `sources()` entry's
 * @param options - the credential and the endpoint
 * @returns whether it changed
 */
export async function checkSource(host: SourceHost, key: string, options: SourceLoadOptions): Promise<SourceCheck> {
    const record = requireLoad(host, key);
    if (descriptorOf(record.source)?.features?.includes("validate") !== true) {
        return Object.freeze({ changed: null });
    }

    const access = await accessFor(
        host,
        record.source,
        {
            ...options,
            endpoint: options.endpoint ?? record.endpoint ?? undefined,
        },
        record.config,
    );
    const freshness = await coded(access, () =>
        registry.validateSource(record.source, currentParams(record), record.validators, ioOptions(access, options)),
    );
    return Object.freeze({ changed: freshness.status === "unverifiable" ? null : freshness.status === "changed" });
}

/**
 * Read a load again -- as many pages as it read -- and apply only the difference as one undoable
 * step: what the source dropped goes (unless another load also supplied it), what it changed
 * takes the new values, and what it added arrives. Nothing is dispatched when nothing differs.
 * ponytail: the load's expansions are not fetched again, so what they brought stays as it is;
 * re-run each expansion here if a refresh must also drop what an expansion's source dropped.
 * @param host - the session pieces
 * @param key - the load's key, or its `sources()` entry's
 * @param options - the credential and the endpoint
 * @returns the counts
 */
export async function refreshSource(
    host: SourceHost,
    key: string,
    options: SourceLoadOptions,
): Promise<SourceRefreshReport> {
    const record = requireLoad(host, key);
    const loadKey = record.key;
    const config = currentParams(record);
    const { write: _write, ...readOnly } = options;
    const saved = record.options as Pick<SourceLoadOptions, "limits">;
    const access = await accessFor(
        host,
        record.source,
        {
            ...readOnly,
            endpoint: options.endpoint ?? record.endpoint ?? undefined,
        },
        record.config,
    );
    const read = await readPages(record, config, access, {
        ...(saved.limits === undefined ? {} : { limits: saved.limits }),
        ...readOnly,
    });

    if (host.refreshSteps !== undefined) {
        // Stamped as a load's rows are, so the copy matches the one the load kept.
        const command = importCommand(host, loadKey, { source: record.source, config }, read, { mode: "merge" });
        const stepsReport = await host.refreshSteps(loadKey, command);
        if (stepsReport !== undefined) {
            settleRefresh(host, record, read, access);
            return stepsReport;
        }
    }

    const directed = host.directed();
    const repeated = repeatRuleOf(host, record);
    const elsewhere = (row: Readonly<Record<string, unknown>> | undefined): boolean =>
        sourceLoadsOf(row).some((k) => k !== loadKey);
    // A node another load would make stays, as replaceSource keeps it (issue #11968): an edge table
    // that adds its unmatched ends makes the nodes it links, though it stamps none of them.
    const sourceKey = host.sourceKeyOf(loadKey);
    const makers = host.nodeMakers();
    const madeElsewhere = (id: NodeId): boolean => makers.get(id)?.some((k) => k !== sourceKey) === true;
    const { nodes, edges } = ownRows(host, loadKey);
    const allEdges = host.edges();
    const graphPairs = new Set(allEdges.map((edge) => pairKey(edge.source, edge.target, directed)));
    const plan = planReplace({
        nodes,
        edges,
        shared: {
            nodes: new Set(
                nodes.filter((each) => elsewhere(each.data) || madeElsewhere(each.id)).map((each) => each.id),
            ),
            edges: new Set(edges.filter((each) => elsewhere(each.data)).map((each) => each.id)),
        },
        graphPairs,
        hasNode: (id) => host.node(id) !== undefined,
        directed,
        held: read.held,
        paths: { nodeId: "id", source: "source", target: "target" },
        repeated,
    });
    const report = refreshReport({
        added: { nodes: plan.nodes.added, edges: plan.edges.added },
        removed: { nodes: plan.nodes.removed, edges: plan.edges.removed },
        updated: { nodes: plan.nodes.changed, edges: plan.edges.changed },
    });
    const changed = report.fact.code === "I_SOURCE_REFRESHED";

    // The columns the load read and the newer copy lacks come off the rows it keeps (issue #11978).
    const dropped = host.droppedColumns(loadKey, nodes, edges, read.held, plan);
    if (changed || dropped.length > 0) {
        await host.dispatch(refreshBatch(host, record, config, read, plan, report, { repeated, dropped }));
    }

    settleRefresh(host, record, read, access);
    return report;
}

/**
 * The nodes and edges a load's key stamps, each with its record.
 * @param host - the session pieces
 * @param loadKey - the load
 * @returns its rows
 */
function ownRows(
    host: SourceHost,
    loadKey: string,
): {
    readonly nodes: LoadRows<NodeId>;
    readonly edges: readonly { id: EdgeId; source: NodeId; target: NodeId; data: Readonly<Record<string, unknown>> }[];
} {
    const own = (row: Readonly<Record<string, unknown>> | undefined): boolean => sourceLoadsOf(row).includes(loadKey);
    const nodes = host.nodeIds().flatMap((id) => {
        const row = host.node(id);
        return row !== undefined && own(row) ? [{ id, data: row }] : [];
    });
    const edges = host
        .edges()
        .filter((edge) => own(edge.record))
        .map((edge) => ({ id: edge.id, source: edge.source, target: edge.target, data: edge.record }));
    return { nodes, edges };
}

/**
 * The rule a load folded a repeated edge pair by: a merge keeps the first (see `importCommand`),
 * a replacing load the graph's `data.knownFields.repeatedEdges`.
 * @param host - the session pieces
 * @param record - the load
 * @returns the rule
 */
function repeatRuleOf(host: SourceHost, record: SourceLoadRecord): DuplicatePolicy {
    return record.options?.mode === "merge" ? "first" : host.repeatedEdges();
}

/**
 * Record a refresh in the ledger and announce it.
 * @param host - the session pieces
 * @param record - the load
 * @param read - what the source holds now
 * @param access - the endpoint and the credential it was read with
 */
function settleRefresh(host: SourceHost, record: SourceLoadRecord, read: Read, access: Access): void {
    host.ledger.refreshLoad(record.key, {
        next: read.info?.next ?? null,
        ...(read.info?.validators === undefined ? {} : { validators: read.info.validators }),
        credential: access.credential ?? null,
        credentialSlot: access.slot,
        endpoint: access.endpoint,
        ...totalOf(read, record.total, record.totalEdges),
    });
    host.emit("source:refreshed", { load: record.key });
}

/**
 * Read as many pages of a load as it read before.
 * @param record - the load
 * @param config - its params, as the source takes them now
 * @param access - the endpoint and the credential
 * @param options - the read options
 * @returns every page's rows together, and the last page's facts
 */
async function readPages(
    record: SourceLoadRecord,
    config: Readonly<Record<string, unknown>>,
    access: Access,
    options: SourceLoadOptions,
): Promise<Read> {
    let read = await readRows(record.source, config, access, options);
    for (let page = 1; page < Math.min(record.pages, MAX_PAGES) && read.info?.next; page++) {
        const next = await readRows(record.source, config, access, { ...options, cursor: read.info.next });
        // ponytail: a capped Cypher query's next page holds every earlier row again; the repeats
        // match by id and pair and change nothing.
        read = {
            held: {
                ...next.held,
                nodes: [...read.held.nodes, ...next.held.nodes],
                edges: [...read.held.edges, ...next.held.edges],
            },
            info: next.info,
            issues: [...read.issues, ...next.issues],
            fixed: [...read.fixed, ...next.fixed],
        };
    }

    return read;
}

/**
 * The one step a refresh dispatches: the removals, the new values, and the new rows merged in
 * under the load's key.
 * @param host - the session pieces
 * @param record - the load
 * @param config - its params
 * @param read - what the source holds now
 * @param plan - what differs
 * @param report - the counts
 * @param how - how it applies
 * @param how.repeated - the rule the load folds a repeated pair by
 * @param how.dropped - the steps that take the columns the newer copy lacks off the kept rows
 * @returns the batch
 */
function refreshBatch(
    host: SourceHost,
    record: SourceLoadRecord,
    config: Readonly<Record<string, unknown>>,
    read: Read,
    plan: ReturnType<typeof planReplace>,
    report: SourceRefreshReport,
    { repeated, dropped }: { readonly repeated: DuplicatePolicy; readonly dropped: readonly SessionCommand[] },
): SessionCommand {
    const directed = host.directed();
    const graphPairs = new Set(host.edges().map((edge) => pairKey(edge.source, edge.target, directed)));
    const newNodes = read.held.nodes.filter((row) => host.node(row.id as NodeId) === undefined);
    const newEdges = read.held.edges.filter(
        (row) => !graphPairs.has(pairKey(String(row.source), String(row.target), directed)),
    );
    const update = (target: "node" | "edge", rows: readonly RowUpdate<NodeId | EdgeId>[]): SessionCommand[] =>
        rows.length === 0 ? [] : [{ op: "data.apply", mutation: { kind: "update-rows", target, rows: [...rows] } }];
    const steps: SessionCommand[] = [
        ...(plan.removeEdges.length === 0
            ? []
            : [{ op: "data.apply", mutation: { kind: "remove-edges", ids: [...plan.removeEdges] } } as const]),
        ...(plan.removeNodes.length === 0
            ? []
            : [{ op: "data.apply", mutation: { kind: "remove-nodes", ids: [...plan.removeNodes] } } as const]),
        // Before the new values, as a replace orders them: each strip writes its row whole.
        ...dropped,
        ...update("edge", plan.edgeRows),
        ...update("node", plan.nodeRows),
    ];
    if (newNodes.length > 0 || newEdges.length > 0) {
        steps.push(
            importCommand(
                host,
                record.key,
                { source: record.source, config },
                { ...read, held: { ...read.held, nodes: newNodes, edges: newEdges } },
                { mode: "merge", repeated, ...sameEntry(host, record.key) },
            ),
        );
    }

    const name = typeof record.config.name === "string" ? record.config.name : record.source;
    return {
        op: "batch",
        label: `Refreshed ${name}`,
        // A refresh is a replacement of the load by its newer copy, so it reports as one.
        fact: {
            code: "data.replace-source",
            params: {
                key: record.key,
                name,
                added: report.added.nodes + report.added.edges,
                removed: report.removed.nodes + report.removed.edges,
                changed: report.updated.nodes + report.updated.edges,
            },
        },
        steps,
    };
}

/**
 * A saved record's params for the source as registered now: the same version as is, an older one
 * through the descriptor's `migrateParams`, anything else refused (`E_SOURCE_PARAM`,
 * `reason: "stale-params"`).
 * @param record - the saved record
 * @returns the params
 */
function currentParams(record: SourceLoadRecord): Readonly<Record<string, unknown>> {
    const descriptor = descriptorOf(record.source);
    const version = descriptor?.version ?? 1;
    if (record.version === version) {
        return record.config;
    }

    if (record.version < version && descriptor?.migrateParams !== undefined) {
        return descriptor.migrateParams({ ...record.config }, record.version);
    }

    throw new GraphtyError({
        code: "E_SOURCE_PARAM",
        message: `The saved ${record.source} load is version ${String(record.version)}; the source is version ${String(version)}.`,
        source: "data",
        details: { name: "version", reason: "stale-params", found: record.version, needs: version },
    });
}

/**
 * Run one waiting load of an opened project, read-only: it fetches again and merges, updating the
 * nodes already there, and keeps its key.
 * @param host - the session pieces
 * @param id - the load's key
 * @param options - the credential, and anything else a load takes except `write`
 * @returns settles once it is loaded
 */
export async function runPendingSourceLoad(host: SourceHost, id: string, options: SourceLoadOptions): Promise<void> {
    return joinRunning(host, `pending:${id}`, () => readPending(host, id, options));
}

/**
 * Fetch and merge one waiting load.
 * @param host - the session pieces
 * @param id - the load's key
 * @param options - the credential, and anything else a load takes except `write`
 */
async function readPending(host: SourceHost, id: string, options: SourceLoadOptions): Promise<void> {
    const record = host.ledger.loads().find((r) => r.key === id);
    if (record === undefined || !host.pending.has(id)) {
        throw new GraphtyError({
            code: "E_SOURCE_PARAM",
            message: `No waiting source load has the key ${id}.`,
            source: "data",
            details: { name: "id", reason: "unknown", value: id },
        });
    }

    const config = currentParams(record);
    const { write: _write, ...readOnly } = options;
    const saved = record.options as Pick<SourceLoadOptions, "limits">;
    const access = await accessFor(
        host,
        record.source,
        {
            ...readOnly,
            endpoint: options.endpoint ?? record.endpoint ?? undefined,
        },
        record.config,
    );
    // As many pages as the load read, as a refresh does, so a later `more` continues past them.
    const read = await readPages(record, config, access, {
        ...(saved.limits === undefined ? {} : { limits: saved.limits }),
        ...readOnly,
    });
    await host.waitTurn?.();
    requireUnchanged(host, id);
    // Under the source-steps experiment a load a step reads already has its source: the rows read
    // now become its copy, as a refresh's do, rather than a second source beside it. A load no step
    // reads (a file saved without the experiment) is merged as before.
    let swapped = false;
    if (host.refreshSteps !== undefined) {
        const command = importCommand(host, record.key, { source: record.source, config }, read, { mode: "merge" });
        const report = await host.refreshSteps(record.key, command);
        swapped = report !== undefined;
    }
    if (!swapped) {
        const command = importCommand(host, record.key, { source: record.source, config }, read, {
            ...readOnly,
            mode: "merge",
            existing: "update",
            ...sameEntry(host, record.key),
        });
        // The columns the saved load read and the source no longer has come off the rows it keeps,
        // in the load's own step, as a refresh takes them off (issue #11982). A merge removes no row,
        // so only the rows the newer copy supplies again lose them; a row it no longer returns stays
        // as saved.
        const { nodes, edges } = ownRows(host, id);
        const directed = host.directed();
        const heldIds = new Set(read.held.nodes.map((row) => String(row.id)));
        const heldPairs = new Set(
            read.held.edges.map((row) => pairKey(String(row.source), String(row.target), directed)),
        );
        const dropped = host.droppedColumns(
            id,
            nodes.filter((row) => heldIds.has(String(row.id))),
            edges.filter((row) => heldPairs.has(pairKey(row.source, row.target, directed))),
            read.held,
            { removeNodes: [], removeEdges: [] },
        );
        await host.dispatch(
            dropped.length === 0
                ? command
                : {
                      op: "batch",
                      ...importSourceMark(command),
                      steps: [...dropped, command],
                      ...historyMark(readOnly),
                  },
        );
    }
    host.pending.delete(id);
    host.ledger.refreshLoad(id, {
        next: read.info?.next ?? null,
        ...(read.info?.validators === undefined ? {} : { validators: read.info.validators }),
        credential: access.credential ?? null,
        credentialSlot: access.slot,
        endpoint: access.endpoint,
        ...totalOf(read, record.total, record.totalEdges),
    });
    host.emit("source:refreshed", { load: id });
}

/** A load's endpoint, for references.ts, which loads this module only when it reads a network load again. */
export { targetOf } from "./pending";
