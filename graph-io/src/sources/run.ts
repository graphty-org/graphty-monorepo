/**
 * Running a source (design sections 2, 3 and 5): the checks before any request, the three read
 * paths (`records` through the record methods, `file` through the format importers, `import`
 * straight into the sink), the caps between pages, `idPrefix`, the versioned cursor, and the
 * report's `source` member. graph-io keeps no state between calls.
 */

import { type GraphSink, INVALID_INDEX, type NodeId, type U32 } from "@graphty/graph-format";

import { MISSING_ID_CODE } from "../common/codes.js";
import { readBytes, throwIfAborted } from "../common/input.js";
import { ImportReportBuilder } from "../common/report.js";
import { readZipDirectory, readZipEntry, ZipError } from "../common/zip.js";
import { DEFAULT_MAX_UNCOMPRESSED, MAX_RATIO } from "../formats/cys/constants.js";
import { type FormatRegistry } from "../registry.js";
import { SNIFF_HEAD_BYTES } from "../sniff.js";
import { type CommonImportOptions, ImportError, type ImportInput, type ImportReport } from "../types.js";
import { type CreatedContext, createSourceContext, detectRuntime, LimitStop } from "./context.js";
import { credentialQuery, endpointOrigin } from "./credentials.js";
import { checkParams, sourceEndpoint } from "./define.js";
import { failOn, warnOn } from "./fail.js";
import { SOURCE_FORMAT_PREFIX } from "./ids.js";
import {
    type GraphSource,
    type LoadFromSourceOptions,
    type RecordBatch,
    type SourceCursor,
    type SourceFile,
} from "./types.js";

/** The cursor key graph-io adds, holding the source's descriptor version. */
const CURSOR_VERSION_KEY = "~v";

/**
 * The cursor key graph-io adds when a cap stopped a load inside a page: how many of that page's
 * records (nodes, then edges) were read, so the next load reads the page again and skips them.
 */
const CURSOR_RECORDS_KEY = "~r";

/** The options that belong to the source functions, never to an importer. */
const SOURCE_OPTION_KEYS: ReadonlySet<string> = new Set([
    "endpoint",
    "credential",
    "cursor",
    "limits",
    "retry",
    "idPrefix",
    "allowInsecure",
    "fetch",
    "userAgent",
    "builder",
    "freeze",
    "onProgress",
    "signal",
]);

/** The statuses whose failure on a later page keeps the pages before it. */
const AUTH_CODES: ReadonlySet<string> = new Set(["E_SOURCE_AUTH", "E_SOURCE_FORBIDDEN"]);

/** What a call needs set up before the source runs. */
interface Prepared {
    /** The load's report. */
    readonly report: ImportReportBuilder;
    /** The context and its controls. */
    readonly created: CreatedContext;
    /** The params with the descriptor's defaults. */
    readonly params: Record<string, unknown>;
    /** The sink wrapper's counters, set once the sink is known. */
    readonly counts: { nodes: Set<number>; edgesAtStart: number; sink: GraphSink | null };
    /** The query parameter the call's credential is sent in, which a cursor never keeps; null for none. */
    readonly secretQuery: string | null;
    /** The records of the first page a capped load already read, which this load skips. */
    readonly skip: number;
}

/**
 * The report format name of a source load.
 * @param id - the source id
 * @returns `"source:<id>"`
 */
export function sourceFormat(id: string): string {
    return `${SOURCE_FORMAT_PREFIX}${id}`;
}

/**
 * The cursor handed back to the caller: the source's own, with its version added.
 * @param next - the source's cursor
 * @param version - the descriptor version
 * @returns the caller's cursor
 */
export function wrapCursor(next: SourceCursor | null | undefined, version: number): SourceCursor | null {
    return next === null || next === undefined ? null : Object.freeze({ ...next, [CURSOR_VERSION_KEY]: version });
}

/**
 * Check every rule that holds before a request is sent and build the context.
 * @param source - the loaded source
 * @param rawParams - the caller's params
 * @param options - the caller's options
 * @param unit - what progress counts
 * @returns the report, context and params
 */
function prepare(
    source: GraphSource<never>,
    rawParams: Readonly<Record<string, unknown>>,
    options: LoadFromSourceOptions,
    unit: "items" | "bytes",
): Prepared {
    const { descriptor } = source;
    const version = descriptor?.version ?? 1;
    const report = new ImportReportBuilder(sourceFormat(source.id), options.errorLimit ?? 100);
    checkRuntime(source, report);
    checkParams(rawParams, descriptor, report);
    const params: Record<string, unknown> = {};
    for (const p of descriptor?.params ?? []) {
        if (p.default !== undefined) {
            params[p.name] = p.default;
        }
    }
    Object.assign(params, rawParams);

    const endpoint = resolveEndpoint(sourceEndpoint(descriptor, params, options.endpoint), report);
    if (options.credential?.origins.length === 0 && endpoint === null) {
        failOn(report, "E_SOURCE_PARAM", "a credential needs an endpoint or its own origins", {
            name: "credential",
            reason: "credential-unbound",
        });
    }
    const { cursor, skip } = splitRecords(resumeCursor(options.cursor, version, report));

    const counts: Prepared["counts"] = { nodes: new Set<number>(), edgesAtStart: 0, sink: null };
    const created = createSourceContext({
        id: source.id,
        descriptor,
        options,
        report,
        endpoint,
        cursor,
        unit,
        counts: () => ({
            nodes: counts.nodes.size,
            edges: counts.sink === null ? 0 : counts.sink.edgeCount - counts.edgesAtStart,
        }),
    });
    const secretQuery = options.credential === undefined ? null : credentialQuery(options.credential);
    return { report, created, params, counts, secretQuery, skip };
}

/**
 * Refuse a source that cannot run here: a runtime it does not support, or a secure context it needs.
 * @param source - the loaded source
 * @param report - the load's report
 */
function checkRuntime(source: GraphSource<never>, report: ImportReportBuilder): void {
    const { descriptor } = source;
    const runtime = detectRuntime();
    const support = descriptor?.runtimes?.[runtime];
    if (support?.supported === false) {
        failOn(report, "E_SOURCE_RUNTIME", `source ${source.id} cannot run in ${runtime}`, {
            runtime,
            reason: support.reason ?? "unsupported",
        });
    }
    if (
        descriptor?.needs?.secureContext === true &&
        runtime === "browser" &&
        (globalThis as { isSecureContext?: boolean }).isSecureContext === false
    ) {
        failOn(report, "E_SOURCE_RUNTIME", `source ${source.id} needs a secure context`, {
            runtime,
            reason: "needs-secure-context",
        });
    }
}

/**
 * The endpoint as a URL, refusing one that is not a URL or carries a user name or password.
 * @param given - the endpoint given, if any
 * @param report - the load's report
 * @returns the URL, or null without one
 */
function resolveEndpoint(given: string | URL | null, report: ImportReportBuilder): URL | null {
    if (given === null) {
        return null;
    }
    let endpoint: URL;
    try {
        endpoint = new URL(given);
    } catch {
        failOn(report, "E_SOURCE_PARAM", "the endpoint is not a URL", { name: "endpoint", reason: "type" });
    }
    if (endpoint.username !== "" || endpoint.password !== "") {
        failOn(report, "E_SOURCE_PARAM", "the endpoint may not carry a user name or password", {
            name: "endpoint",
            reason: "credentials-in-url",
        });
    }
    return endpoint;
}

/**
 * The source's own cursor from the caller's, refusing one another descriptor version made.
 * @param given - the caller's cursor, if any
 * @param version - the descriptor version
 * @param report - the load's report
 * @returns the source's cursor, or null
 */
function resumeCursor(
    given: SourceCursor | null | undefined,
    version: number,
    report: ImportReportBuilder,
): SourceCursor | null {
    if (given === undefined || given === null) {
        return null;
    }
    const { [CURSOR_VERSION_KEY]: recorded, ...rest } = given;
    // the cursor is the caller's, and need not carry the version
    const own: Readonly<Partial<SourceCursor>> = given;
    if (own[CURSOR_VERSION_KEY] !== undefined && recorded !== version) {
        failOn(report, "E_SOURCE_PARAM", "the cursor was made by another version of the source", {
            name: "cursor",
            reason: "stale-cursor",
        });
    }
    return Object.freeze(rest);
}

/**
 * Take graph-io's record count off a resumed cursor; the source never sees it.
 * @param resumed - the source's cursor with the count, if any
 * @returns the source's own cursor (null when a load was cut inside its first page, which had no
 * cursor of its own) and the records to skip
 */
function splitRecords(resumed: SourceCursor | null): { cursor: SourceCursor | null; skip: number } {
    if (resumed === null || !(CURSOR_RECORDS_KEY in resumed)) {
        return { cursor: resumed, skip: 0 };
    }
    const { [CURSOR_RECORDS_KEY]: skipped, ...own } = resumed;
    const skip = typeof skipped === "number" && Number.isSafeInteger(skipped) && skipped > 0 ? skipped : 0;
    return { cursor: Object.keys(own).length === 0 ? null : Object.freeze(own), skip };
}

/**
 * Wrap a sink so every node id gets the prefix and the caps can count the distinct nodes written.
 * @param sink - the caller's sink or the builder
 * @param prepared - the call's counters
 * @param prefix - the idPrefix, if any
 * @returns the wrapped sink
 */
export function wrapSink(sink: GraphSink, prepared: Prepared, prefix: string | undefined): GraphSink {
    prepared.counts.sink = sink;
    prepared.counts.edgesAtStart = sink.edgeCount;
    const seen = prepared.counts.nodes;
    const id = (value: NodeId): NodeId => (prefix === undefined || prefix === "" ? value : `${prefix}${String(value)}`);
    const node = (index: number): number => {
        seen.add(index);
        return index;
    };
    // an edge may add its end nodes (addMissingNodes)
    const ends = (edge: number): number => {
        const [a, b] = sink.edgeEndpoints(edge);
        seen.add(a);
        seen.add(b);
        return edge;
    };
    return new Proxy(sink, {
        get(target, key): unknown {
            switch (key) {
                case "addNode":
                    return (v: NodeId): number => node(target.addNode(id(v)));
                case "addNodeRecord":
                    return (v: NodeId, attrs: Readonly<Record<string, unknown>>): number =>
                        node(target.addNodeRecord(id(v), attrs));
                case "addNodes":
                    return (ids: Iterable<NodeId>, out?: U32): U32 => {
                        const result = target.addNodes(Array.from(ids, id), out);
                        result.forEach((i) => seen.add(i));
                        return result;
                    };
                case "addEdge":
                    return (s: NodeId, t: NodeId, w?: number): number => ends(target.addEdge(id(s), id(t), w));
                case "addEdgeRecord":
                    return (
                        s: NodeId,
                        t: NodeId,
                        attrs: Readonly<Record<string, unknown>>,
                        weightKey?: string | null,
                    ): number => ends(target.addEdgeRecord(id(s), id(t), attrs, weightKey));
                case "indexOf":
                    return (v: NodeId): number => target.indexOf(id(v));
                default: {
                    const value = Reflect.get(target, key, target) as unknown;
                    return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
                }
            }
        },
    });
}

/**
 * The options a format importer gets from a file source's load.
 * @param options - the caller's options
 * @param signal - the context's signal
 * @returns the importer options
 */
function importerOptions(options: LoadFromSourceOptions, signal: AbortSignal): CommonImportOptions {
    const out: Record<string, unknown> = { signal };
    for (const [key, value] of Object.entries(options)) {
        if (!SOURCE_OPTION_KEYS.has(key)) {
            out[key] = value;
        }
    }
    return out;
}

/**
 * Write graph facts: `name`, `description` and `modified` strings to the graph's meta, any other
 * scalar (but `directed`) as a graph value.
 * @param sink - the sink
 * @param meta - the facts
 */
function writeMeta(sink: GraphSink, meta: Readonly<Record<string, unknown>>): void {
    const patch: Record<string, string> = {};
    for (const [key, value] of Object.entries(meta)) {
        if ((key === "name" || key === "description" || key === "modified") && typeof value === "string") {
            patch[key] = value;
        } else if (
            key !== "directed" &&
            (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
        ) {
            sink.setGraphValue(key, value);
        }
    }
    if (Object.keys(patch).length > 0) {
        sink.setMeta(patch);
    }
}

/**
 * Write one page of records into the sink, stopping before a record that would pass maxNodes or
 * maxEdges.
 * @param batch - the page
 * @param sink - the wrapped sink
 * @param source - the source (for its record keys)
 * @param prepared - the call
 * @param first - whether this is the first page
 * @returns how many of the page's records (nodes, then edges) were read when a cap stopped it,
 * or null when the whole page was written
 */
function writeBatch(
    batch: RecordBatch,
    sink: GraphSink,
    source: GraphSource<never>,
    prepared: Prepared,
    first: boolean,
): number | null {
    const idKey = source.idKey ?? "id";
    const sourceKey = source.sourceKey ?? "source";
    const targetKey = source.targetKey ?? "target";
    const meta = batch.meta ?? {};
    if (first && typeof meta.directed === "boolean" && sink.edgeCount === 0) {
        sink.setDirected(meta.directed);
    }
    writeMeta(sink, meta);
    const skip = first ? prepared.skip : 0;
    const nodes = batch.nodes ?? [];
    const stop = writeNodes(nodes, sink, idKey, prepared, skip);
    return stop ?? writeEdges(batch.edges ?? [], sink, sourceKey, targetKey, prepared, nodes.length, skip);
}

/**
 * Whether a record that adds this many nodes and edges would pass a cap; warns W_SOURCE_LIMIT
 * (or throws E_SOURCE_LIMIT) when it would. The first record of a load always fits, so a load
 * resumed inside a page moves on.
 * @param prepared - the call
 * @param newNodes - the nodes the record adds
 * @param newEdges - the edges the record adds
 * @returns true when the load stops before the record
 */
function overCap(prepared: Prepared, newNodes: number, newEdges: number): boolean {
    const { maxNodes, maxEdges } = prepared.created.ctx.limits;
    const nodes = prepared.counts.nodes.size;
    const edges = prepared.counts.sink === null ? 0 : prepared.counts.sink.edgeCount - prepared.counts.edgesAtStart;
    if (nodes === 0 && edges === 0) {
        return false;
    }
    if (maxNodes !== undefined && nodes + newNodes > maxNodes) {
        return prepared.created.stopFor("maxNodes", nodes);
    }
    if (maxEdges !== undefined && edges + newEdges > maxEdges) {
        return prepared.created.stopFor("maxEdges", edges);
    }
    return false;
}

/**
 * The nodes writing these ids would add.
 * @param sink - the wrapped sink
 * @param ids - the ids
 * @returns how many are not in the sink yet
 */
function newNodes(sink: GraphSink, ...ids: NodeId[]): number {
    return new Set(ids.filter((id) => sink.indexOf(id) === INVALID_INDEX)).size;
}

/**
 * Write a page's node records.
 * @param records - the page's node records
 * @param sink - the wrapped sink
 * @param idKey - the record key holding the id
 * @param prepared - the call
 * @param skip - the records a previous load already read
 * @returns the record index a cap stopped at, or null
 */
function writeNodes(
    records: NonNullable<RecordBatch["nodes"]>,
    sink: GraphSink,
    idKey: string,
    prepared: Prepared,
    skip: number,
): number | null {
    const { report } = prepared;
    const { signal } = prepared.created.ctx;
    for (let n = skip; n < records.length; n++) {
        if (n % 64 === 0) {
            throwIfAborted(signal);
        }
        const { [idKey]: id, ...attrs } = records[n];
        if (typeof id !== "string" && typeof id !== "number") {
            report.error("missing-value", MISSING_ID_CODE, `a node record has no ${idKey}`);
            report.counts.skippedNodes++;
            continue;
        }
        if (overCap(prepared, newNodes(sink, id), 0)) {
            return n;
        }
        try {
            sink.addNodeRecord(id, attrs);
            report.counts.nodes++;
        } catch (err) {
            report.recordError(err, { element: String(id) });
            report.counts.skippedNodes++;
        }
    }
    return null;
}

/**
 * Write a page's edge records.
 * @param records - the page's edge records
 * @param sink - the wrapped sink
 * @param sourceKey - the record key holding the source id
 * @param targetKey - the record key holding the target id
 * @param prepared - the call
 * @param start - the page's node records, which come first in its record index
 * @param skip - the records a previous load already read
 * @returns the record index a cap stopped at, or null
 */
function writeEdges(
    records: NonNullable<RecordBatch["edges"]>,
    sink: GraphSink,
    sourceKey: string,
    targetKey: string,
    prepared: Prepared,
    start: number,
    skip: number,
): number | null {
    const { report } = prepared;
    const { signal } = prepared.created.ctx;
    let edgeIds: ReturnType<GraphSink["declareEdgeColumn"]> | null = null;
    for (let i = Math.max(0, skip - start); i < records.length; i++) {
        if ((start + i) % 64 === 0) {
            throwIfAborted(signal);
        }
        const record = records[i];
        const s = record[sourceKey];
        const t = record[targetKey];
        const edgeId = record.id;
        const fields = Object.fromEntries(
            Object.entries(record).filter(([k]) => k !== sourceKey && k !== targetKey && k !== "id"),
        );
        if ((typeof s !== "string" && typeof s !== "number") || (typeof t !== "string" && typeof t !== "number")) {
            report.error("missing-value", MISSING_ID_CODE, `an edge record has no ${sourceKey} or ${targetKey}`);
            report.counts.skippedEdges++;
            continue;
        }
        if (overCap(prepared, newNodes(sink, s, t), 1)) {
            return start + i;
        }
        try {
            const e = sink.addEdgeRecord(s, t, fields);
            if (typeof edgeId === "string" || typeof edgeId === "number") {
                edgeIds ??= edgeIdColumn(sink);
                sink.setEdgeValue(edgeIds, e, String(edgeId));
            }
            report.counts.edges++;
        } catch (err) {
            report.recordError(err, { element: `${String(s)} -> ${String(t)}` });
            report.counts.skippedEdges++;
        }
    }
    return null;
}

/**
 * The edge id column, declared on first use.
 * @param sink - the sink
 * @returns its handle
 */
function edgeIdColumn(sink: GraphSink): ReturnType<GraphSink["declareEdgeColumn"]> {
    const existing = sink.edgeColumn("id");
    return existing === INVALID_INDEX
        ? sink.declareEdgeColumn({ name: "id", dtype: "string", role: "id", nullable: true })
        : existing;
}

/**
 * The page iterator of a records source: its async iterable, or its one batch.
 * @param out - what `records()` returned
 * @returns an iterator over the pages
 */
function pages(out: Promise<RecordBatch> | AsyncIterable<RecordBatch>): AsyncIterator<RecordBatch> {
    if (Symbol.asyncIterator in out) {
        return out[Symbol.asyncIterator]();
    }
    let done = false;
    return {
        async next(): Promise<IteratorResult<RecordBatch>> {
            if (done) {
                return { done: true, value: undefined };
            }
            done = true;
            return { done: false, value: await out };
        },
    };
}

/**
 * Decide what a failed page means: a cap reached or a later page needing a credential stops the
 * load and keeps what was read (warning for the credential); anything else is rethrown.
 * @param err - what the page threw
 * @param page - how many pages were written before it
 * @param prepared - the call
 */
function stopOrThrow(err: unknown, page: number, prepared: Prepared): void {
    if (err instanceof LimitStop) {
        return;
    }
    if (page > 0 && err instanceof ImportError && AUTH_CODES.has(String(err.issue?.code))) {
        const p = err.issue?.params ?? {};
        warnOn(prepared.report, "W_SOURCE_AUTH", "a later page needs a credential; the pages before it are kept", {
            origin: typeof p.origin === "string" ? p.origin : (endpointOrigin(prepared.created.ctx.endpoint) ?? ""),
            status: typeof p.status === "number" ? p.status : null,
        });
        return;
    }
    throw err;
}

/**
 * Run a records source into a sink.
 * @param source - the source
 * @param sink - the wrapped sink
 * @param prepared - the call
 * @returns where to resume, as the source gave it
 */
async function runRecords(
    source: GraphSource<never>,
    sink: GraphSink,
    prepared: Prepared,
): Promise<SourceCursor | null> {
    const { ctx } = prepared.created;
    const records = source.records as (p: unknown, c: typeof ctx) => Promise<RecordBatch> | AsyncIterable<RecordBatch>;
    const iterator = pages(records(prepared.params, ctx));
    let next: SourceCursor | null = ctx.cursor;
    let page = 0;
    let stopped = false;
    try {
        for (;;) {
            let step: IteratorResult<RecordBatch>;
            try {
                step = await iterator.next();
            } catch (err) {
                stopOrThrow(err, page, prepared);
                stopped = true;
                return next;
            }
            if (step.done === true) {
                return page === 0 ? null : next;
            }
            const cut = writeBatch(step.value, sink, source, prepared, page === 0);
            page++;
            const readWith = next;
            if (cut !== null) {
                // a cap stopped the load inside this page: the next load reads it again from here
                stopped = true;
                return { ...readWith, [CURSOR_RECORDS_KEY]: cut };
            }
            next = step.value.next ?? null;
            if (repeatsCursor(next, readWith)) {
                // a server repeating its cursor would be read forever, a duplicate page each time
                stopped = true;
                failOn(prepared.report, "E_SOURCE_RESPONSE", "the source returned the cursor it was read with", {
                    origin: endpointOrigin(ctx.endpoint),
                    expected: "advancing-cursor",
                    contentType: null,
                });
            }
            ctx.progress(prepared.report.counts.nodes + prepared.report.counts.edges, undefined, "items");
            if (ctx.limits.reached()) {
                stopped = true;
                return next;
            }
        }
    } finally {
        if (stopped) {
            await iterator.return?.().catch(() => undefined);
        }
    }
}

/**
 * Whether a page's cursor is the one it was read with.
 * @param next - the page's cursor
 * @param readWith - the cursor it was read with
 * @returns true when both are set and hold the same values
 */
function repeatsCursor(next: SourceCursor | null, readWith: SourceCursor | null): boolean {
    return next !== null && readWith !== null && sameCursor(next, readWith);
}

/**
 * Whether two cursors hold the same values.
 * @param a - one cursor
 * @param b - the other
 * @returns true when every key has the same value in both
 */
function sameCursor(a: SourceCursor, b: SourceCursor): boolean {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && a[k] === b[k]);
}

/**
 * The importer input of a file source's body, gunzipped or unzipped when its name says so. What a
 * .gz or .zip inflates to is held to `maxBytes`, or to 2 GiB when it is unset, so a small bomb
 * cannot fill memory.
 * @param file - what the source returned
 * @param formats - the registry, for choosing a zip entry
 * @param prepared - the call
 * @returns the input and its hints
 */
async function fileInput(
    file: SourceFile,
    formats: FormatRegistry,
    prepared: Prepared,
): Promise<{ input: ImportInput; filename: string | undefined; mimeType: string | undefined }> {
    const { signal, limits, endpoint } = prepared.created.ctx;
    const budget = limits.maxBytes ?? DEFAULT_MAX_UNCOMPRESSED;
    let input: ImportInput = file.body instanceof Response ? (file.body.body ?? new Uint8Array(0)) : file.body;
    let { filename } = file;
    let mimeType =
        file.mimeType ??
        (file.body instanceof Response ? (file.body.headers.get("content-type") ?? undefined) : undefined);
    const gzip = /\.gz$/i.test(filename ?? "") || /gzip/i.test(mimeType ?? "");
    const zip = /\.zip$/i.test(filename ?? "") || /\/(x-)?zip\b/i.test(mimeType ?? "");
    if (gzip) {
        const stream =
            input instanceof ReadableStream
                ? input
                : new Response((await bytesOf(input, signal)) as Uint8Array<ArrayBuffer>).body;
        let inflated = 0;
        input = (stream ?? new Response("").body ?? new ReadableStream())
            .pipeThrough(new DecompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>)
            .pipeThrough(
                new TransformStream<Uint8Array, Uint8Array>({
                    transform: (chunk, ctrl): void => {
                        inflated += chunk.byteLength;
                        if (inflated > budget) {
                            throw new LimitStop("maxBytes", inflated);
                        }
                        ctrl.enqueue(chunk);
                    },
                }),
            );
        filename = filename?.replace(/\.gz$/i, "");
        mimeType = undefined;
    } else if (zip) {
        const bytes = await bytesOf(input, signal);
        const zipFailed = (message: string): never =>
            failOn(prepared.report, "E_SOURCE_RESPONSE", message, {
                origin: endpointOrigin(endpoint),
                expected: "graph-file",
                contentType: mimeType ?? null,
            });
        try {
            const entry = readZipDirectory(bytes).find(
                (e) => !e.directory && formats.sniff({ filename: e.name }) !== null,
            );
            if (entry === undefined) {
                return zipFailed("the zip holds no graph file");
            }
            if (entry.size > budget) {
                throw new LimitStop("maxBytes", entry.size);
            }
            input = await readZipEntry(bytes, entry, { signal, maxBytes: budget, maxRatio: MAX_RATIO });
            filename = entry.name;
            mimeType = undefined;
        } catch (err) {
            if (err instanceof ZipError) {
                zipFailed(err.message);
            }
            throw err;
        }
    }
    return { input, filename, mimeType };
}

/**
 * The bytes of an input.
 * @param input - the input
 * @param signal - the signal
 * @returns the bytes
 */
async function bytesOf(input: ImportInput, signal: AbortSignal): Promise<Uint8Array> {
    return (await readBytes(input, { signal })) ?? new TextEncoder().encode(typeof input === "string" ? input : "");
}

/**
 * Run a file source into a sink through the format importers.
 * @param source - the source
 * @param sink - the wrapped sink
 * @param prepared - the call
 * @param formats - the registry
 * @param options - the caller's options
 * @returns the format the file was read as, and the params its `settle` gave
 */
async function runFile(
    source: GraphSource<never>,
    sink: GraphSink,
    prepared: Prepared,
    formats: FormatRegistry,
    options: LoadFromSourceOptions,
): Promise<{ format: string; params: Readonly<Record<string, unknown>> | undefined }> {
    const { ctx } = prepared.created;
    const read = source.file as (p: unknown, c: typeof ctx) => Promise<SourceFile>;
    const file = await read(prepared.params, ctx);
    const { input, filename, mimeType } = await fileInput(file, formats, prepared);
    let { format } = file;
    let body: ImportInput = input;
    if (format === undefined) {
        const bytes = await bytesOf(input, ctx.signal);
        format = formats.sniff({ filename, mimeType, head: bytes.subarray(0, SNIFF_HEAD_BYTES) })?.format;
        body = bytes;
        if (format === undefined) {
            failOn(prepared.report, "E_SOURCE_RESPONSE", "the file is in no format graph-io reads", {
                origin: endpointOrigin(ctx.endpoint),
                expected: "graph-file",
                contentType: mimeType ?? null,
            });
        }
    }
    const importer = formats.importer(format);
    const own = { ...file.importOptions, ...file.formatOptions?.[format] };
    const report = await importer.import(body, sink, { ...own, ...importerOptions(options, ctx.signal) });
    prepared.report.include(report);
    writeMeta(sink, file.meta ?? {});
    return { format, params: file.settle?.(report.resolved ?? {}) };
}

/** What a run into a sink produced. */
interface SinkRun {
    /** The report, with its `source` member. */
    readonly report: ImportReport;
    /** The format: `source:<id>`, or the format a file source resolved to. */
    readonly format: string;
}

/**
 * Run a source's read method into a sink.
 * @param source - the loaded source
 * @param params - the caller's params
 * @param sink - where to write
 * @param options - the caller's options
 * @param formats - the registry, for file sources
 * @returns the report and the format
 */
export async function runIntoSink(
    source: GraphSource<never>,
    params: Readonly<Record<string, unknown>>,
    sink: GraphSink,
    options: LoadFromSourceOptions,
    formats: FormatRegistry,
): Promise<SinkRun> {
    const prepared = prepare(source, params, options, typeof source.file === "function" ? "bytes" : "items");
    const { ctx } = prepared.created;
    const version = source.descriptor?.version ?? 1;
    const wrapped = wrapSink(sink, prepared, options.idPrefix);
    try {
        if (typeof source.records === "function") {
            const next = await runRecords(source, wrapped, prepared);
            throwIfAborted(ctx.signal);
            return {
                report: withSource(prepared.report.finish(), prepared, wrapCursor(next, version)),
                format: sourceFormat(source.id),
            };
        }
        if (typeof source.file === "function") {
            const { format, params } = await runFile(source, wrapped, prepared, formats, options);
            const report = withSource(prepared.report.finish(), prepared, null);
            return {
                report:
                    params === undefined || report.source === undefined
                        ? report
                        : Object.freeze({ ...report, source: Object.freeze({ ...report.source, params }) }),
                format,
            };
        }
        const run = source.import as (p: unknown, s: GraphSink, c: typeof ctx) => Promise<ImportReport>;
        const report = await stopAtLimit(run(prepared.params, wrapped, ctx), prepared);
        throwIfAborted(ctx.signal);
        return {
            report: withSource(report, prepared, wrapCursor(prepared.created.state.finish?.next, version)),
            format: sourceFormat(source.id),
        };
    } catch (err) {
        throw settle(err, prepared);
    } finally {
        prepared.created.dispose();
    }
}

/**
 * Run an optional method of a source (expand, probe, list, validate) with a context.
 * @param source - the loaded source
 * @param feature - the method name
 * @param params - the params checked against the descriptor
 * @param options - the caller's options
 * @param call - calls the method with the context
 * @returns what the method returned, and the call's state
 */
export async function runMethod<T>(
    source: GraphSource<never>,
    feature: "expand" | "probe" | "list" | "validate",
    params: Readonly<Record<string, unknown>>,
    options: LoadFromSourceOptions,
    call: (prepared: Prepared) => Promise<T>,
): Promise<T> {
    if (typeof source[feature] !== "function") {
        failOn(
            new ImportReportBuilder(sourceFormat(source.id), 0),
            "E_SOURCE_UNSUPPORTED",
            `source ${source.id} has no ${feature}`,
            {
                feature,
            },
        );
    }
    const prepared = prepare(source, params, options, "items");
    try {
        const out = await call(prepared);
        throwIfAborted(prepared.created.ctx.signal);
        return out;
    } catch (err) {
        throw settle(err, prepared);
    } finally {
        prepared.created.dispose();
    }
}

/**
 * Add the `source` member to a report.
 * @param report - the report
 * @param prepared - the call
 * @param next - where to resume, as the caller sees it
 * @returns the report with its source member
 */
export function withSource(report: ImportReport, prepared: Prepared, next: SourceCursor | null): ImportReport {
    const own = prepared.report.finish();
    const cursor = prepared.secretQuery === null || next === null ? next : withoutParam(next, prepared.secretQuery);
    // issues the context recorded (retries, limits) that a source's own report does not hold
    const missing = own.issues.filter((i) => !report.issues.includes(i));
    return Object.freeze({
        ...report,
        issues: missing.length === 0 ? report.issues : Object.freeze([...report.issues, ...missing]),
        warningCount: report.warningCount + missing.filter((i) => i.severity === "warning").length,
        errorCount: report.errorCount + missing.filter((i) => i.severity === "error").length,
        source: prepared.created.info(cursor),
    });
}

/**
 * A cursor without a query parameter in any URL it holds: a next-page link a service returns
 * repeats the API key the request carried, and a cursor is saved where a credential never is.
 * The credential is sent again with every request, so the next page does not need it there.
 * @param value - the cursor, or a value inside it
 * @param name - the parameter
 * @returns the value without it
 */
function withoutParam<T>(value: T, name: string): T {
    if (typeof value === "string" && /^https?:\/\//i.test(value)) {
        const url = new URL(value);
        if (!url.searchParams.has(name)) {
            return value;
        }
        url.searchParams.delete(name);
        return url.href as T;
    }
    if (Array.isArray(value)) {
        return Object.freeze(value.map((each: unknown) => withoutParam(each, name))) as T;
    }
    if (typeof value === "object" && value !== null) {
        return Object.freeze(
            Object.fromEntries(Object.entries(value).map(([key, each]) => [key, withoutParam(each, name)])),
        ) as T;
    }
    return value;
}

/**
 * What a failed call throws: the signal's reason when it aborted, an ImportError with the source
 * info attached, or the error itself.
 * @param err - what was thrown
 * @param prepared - the call
 * @returns the error to throw
 */
function settle(err: unknown, prepared: Prepared): unknown {
    const { signal } = prepared.created.ctx;
    if (signal.aborted) {
        return signal.reason as unknown;
    }
    if (err instanceof LimitStop) {
        // a cap reached where nothing can be kept (a file cut short): the load fails with the cap
        return settle(limitError(err, prepared), prepared);
    }
    if (err instanceof ImportError && err.report.source === undefined) {
        const withInfo = new ImportError(
            err.message,
            { ...err.report, source: prepared.created.info(null) },
            err.details,
        );
        withInfo.stack = err.stack;
        return withInfo;
    }
    return err;
}

/**
 * The E_SOURCE_LIMIT error of a cap that stopped a load which can keep nothing.
 * @param stop - the cap reached
 * @param prepared - the call
 * @returns the error
 */
function limitError(stop: LimitStop, prepared: Prepared): unknown {
    try {
        return failOn(prepared.report, "E_SOURCE_LIMIT", stop.message, { limit: stop.limit, value: stop.value });
    } catch (err) {
        return err;
    }
}

/**
 * The report of an import or expand source, or, when a cap stopped it under "stop" (a LimitStop
 * raised by ctx.fetch that the source did not catch), the report of what it wrote so far.
 * @param run - the source's call
 * @param prepared - the call
 * @returns the report
 */
export async function stopAtLimit(run: Promise<ImportReport>, prepared: Prepared): Promise<ImportReport> {
    try {
        return await run;
    } catch (err) {
        if (err instanceof LimitStop) {
            return prepared.report.finish();
        }
        throw err;
    }
}
