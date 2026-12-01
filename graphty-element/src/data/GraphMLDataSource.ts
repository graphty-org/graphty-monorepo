import type { Column, GraphSnapshot } from "@graphty/graph-format";
import { GRAPHML_ISSUE, graphmlImporter } from "@graphty/graph-io/graphml";

import type { AdHocData } from "../config";
import { BaseDataSourceConfig, DataSource, DataSourceChunk } from "./DataSource.js";
import {
    aggregateErrors,
    attributeKey,
    attributeTitle,
    cell,
    importDocument,
    type RecordMapping,
    toRecords,
} from "./graph-io-import.js";
import { earlyRecordsAllowed, noteLateRecords } from "./lateRecords.js";
import type { SourceInput } from "./source-bytes.js";

// GraphML has no additional config currently, so just use the base config
type GraphMLDataSourceConfig = BaseDataSourceConfig;

/**
 * The record key a column lands under unchanged, or null when the records leave it out.
 *
 * A key the file declared lands under its `attr.name`. A column graph-io derived from an extension's
 * markup (its origin names a namespace and the column is named `<namespace>.<field>`) lands under
 * its field, as `label`, `width` or `color`; the extension's markup tree itself is left out. The stored
 * position is written by `toRecords`, as for every format.
 * @param kind - node or edge
 * @param column - the column
 * @returns the key, or null
 */
function keyOf(kind: "node" | "edge", column: Column): string | null {
    const { name, origin, role } = column.meta;
    if (role === "id" || role === "position" || typeof origin?.id !== "string") {
        return null;
    }

    // An extension's own markup tree, kept whole, is not a field: its readable parts are columns of their own.
    if (typeof origin.namespace === "string") {
        const prefix = `${origin.namespace}.`;
        return name.startsWith(prefix) ? name.slice(prefix.length) : null;
    }

    return attributeKey(kind, attributeTitle(name, origin.id), origin.id);
}

/**
 * Copy a row's columns onto its record, each under {@link keyOf}'s key.
 * @param kind - node or edge
 * @param table - the node or edge table
 * @param row - the row
 * @param record - the record being built
 */
function writeRow(kind: "node" | "edge", table: Iterable<Column>, row: number, record: Record<string, unknown>): void {
    for (const column of table) {
        const key = column.isSet(row) ? keyOf(kind, column) : null;
        if (key !== null) {
            record[key] = cell(column, row);
        }
    }
}

/**
 * The record mapping for GraphML: each key under its name, and an edge's own `directed` when it
 * differs from the graph's `edgedefault`.
 * @param snapshot - the imported graph
 * @param graphDirected - the direction the graph declared, or null when it declared none
 * @returns the mapping
 */
function graphmlMapping(snapshot: GraphSnapshot, graphDirected: boolean | null): RecordMapping {
    const directed = snapshot.edges.byRole("directed");
    return {
        node(row, record): void {
            writeRow("node", snapshot.nodes, row, record);
        },
        edge(row, record): void {
            if (directed?.isSet(row) && directed.value(row) !== graphDirected) {
                record.directed = directed.value(row);
            }

            writeRow("edge", snapshot.edges, row, record);
        },
        path: keyOf,
    };
}

/**
 * The direction the `<graph>` element declared, or null when it declared none it could read.
 *
 * `edgedefault` is required by GraphML, so a file without it -- or with a value that is neither
 * `directed` nor `undirected` -- is malformed rather than silent, and the element reads no
 * direction out of it. Every edge whose own `directed` attribute disagrees is counted.
 * @param snapshot - the imported graph
 * @param codes - the issue codes the import recorded
 * @returns the declaration, or null
 */
function readDirection(
    snapshot: GraphSnapshot,
    codes: ReadonlySet<string>,
): { directed: boolean; statedBy: string; conflicts: number } | null {
    const graphml = snapshot.meta.extra.graphml as { edgedefault?: unknown } | undefined;
    const edgedefault = graphml?.edgedefault;
    if (
        typeof edgedefault !== "string" ||
        codes.has(GRAPHML_ISSUE.EDGEDEFAULT_MISSING) ||
        codes.has(GRAPHML_ISSUE.INVALID_EDGEDEFAULT)
    ) {
        return null;
    }

    const isDirected = edgedefault === "directed";
    const perEdge = snapshot.edges.byRole("directed");
    const pair = snapshot.edges.byRole("pair");
    let conflicts = 0;
    if (perEdge !== null) {
        for (let e = 0; e < snapshot.edgeCount; e++) {
            const mirror = pair?.isSet(e) && (pair.value(e) as number) < e;
            if (!mirror && perEdge.isSet(e) && perEdge.value(e) !== isDirected) {
                conflicts++;
            }
        }
    }

    return { directed: isDirected, statedBy: `edgedefault="${edgedefault}"`, conflicts };
}

/**
 * Data source for loading graph data from GraphML files, read by `@graphty/graph-io`'s GraphML
 * importer. Supports key definitions and data elements, and the graphics of an extension graph-io
 * reads (the yFiles `ShapeNode` and `PolyLineEdge`).
 *
 * Each record holds the keys the file declared under their names, a node's `position` and `label`,
 * an edge's `directed`, and each field an extension's graphics give (a yFiles `width`, `color`,
 * `borderColor`, `shape` and so on) under its field name, as the file has it. A load with
 * `styles: "file"` draws the file's look with style layers instead, over the data columns the load
 * writes for them, as every format's load does.
 */
export class GraphMLDataSource extends DataSource {
    static readonly type = "graphml";

    private readonly config: GraphMLDataSourceConfig;

    /**
     * Creates a new GraphMLDataSource instance.
     * @param config - Configuration options for GraphML parsing and data loading
     */
    constructor(config: GraphMLDataSourceConfig) {
        super(config.errorLimit ?? 100, config.chunkSize);
        this.config = config;
    }

    protected getConfig(): BaseDataSourceConfig {
        return this.config;
    }

    /**
     * Fetches and parses GraphML format data into graph chunks.
     * @yields DataSourceChunk objects containing parsed nodes and edges
     */
    async *sourceFetchData(): AsyncGenerator<DataSourceChunk, void, unknown> {
        const input = await this.getInput();
        const options = { errorLimit: this.config.errorLimit ?? 100 };
        // The first nodes, read from the head of the file and drawn while the rest is read.
        const early =
            this.config.styles === "file" || !earlyRecordsAllowed(this)
                ? null
                : await headNodes(input, this.chunkSize, options);
        if (early !== null) {
            yield { nodes: early, edges: [], moreToRead: true };
        }

        const imported = await importDocument(graphmlImporter, input, options);
        aggregateErrors(imported.report, this.errorAggregator);

        const direction = readDirection(imported.snapshot, new Set(imported.report.issues.map((issue) => issue.code)));
        if (direction !== null) {
            this.declareDirection(direction.directed, direction.statedBy, direction.conflicts);
        }

        const { nodes, edges } = toRecords(
            imported,
            graphmlMapping(imported.snapshot, direction?.directed ?? null),
            this,
            this.config.styles,
        );
        yield* this.chunkData(early === null ? nodes : this.afterEarly(early, nodes), edges);
    }

    /**
     * The node records the whole file holds after the ones yielded early. An early record the
     * whole file reads differently (a node the file repeats further on) is kept for the load to
     * write again.
     * @param early - The records yielded early.
     * @param nodes - Every node record of the whole file, in order.
     * @returns The rest.
     */
    private afterEarly(early: readonly AdHocData[], nodes: AdHocData[]): AdHocData[] {
        const byId = new Map(early.map((record) => [record.id as unknown, record]));
        const late: AdHocData[] = [];
        const rest: AdHocData[] = [];
        for (const record of nodes) {
            const before = byId.get(record.id);
            if (before === undefined) {
                rest.push(record);
            } else if (!sameValue(before, record)) {
                late.push(record);
            }
        }

        noteLateRecords(this, late);
        return rest;
    }
}

/** The byte order marks of UTF-16, whose text holds no ASCII tag as plain bytes. */
const UTF16_MARKS: readonly (readonly [number, number])[] = [
    [0xff, 0xfe],
    [0xfe, 0xff],
];

/** What closes a node, and what closes the document cut short after one. */
const NODE_END = "</node>";
const DOCUMENT_END = "</graph></graphml>";

/**
 * Where the `count`-th `</node>` of a file ends, when more nodes or edges follow it.
 * @param input - The file's text or bytes.
 * @param count - How many nodes to cut after.
 * @returns The offset just past it, or -1 when the file holds fewer nodes or nothing after them.
 */
function nodesEnd(input: SourceInput, count: number): number {
    const text = typeof input === "string";
    const find = (what: string, from: number): number =>
        text ? input.indexOf(what, from) : indexOfAscii(input, what, from);
    let at = 0;
    for (let found = 0; found < count; found++) {
        const next = find(NODE_END, at);
        if (next < 0) {
            return -1;
        }
        at = next + NODE_END.length;
    }

    return find("<node", at) >= 0 || find("<edge", at) >= 0 ? at : -1;
}

/**
 * Where an ASCII string first occurs in bytes, from an offset.
 * @param bytes - The bytes.
 * @param what - The string, ASCII only.
 * @param from - Where to start.
 * @returns The offset, or -1.
 */
function indexOfAscii(bytes: Uint8Array, what: string, from: number): number {
    const first = what.codePointAt(0) ?? -1;
    for (let at = bytes.indexOf(first, from); at >= 0; at = bytes.indexOf(first, at + 1)) {
        let k = 1;
        while (k < what.length && bytes[at + k] === what.codePointAt(k)) {
            k++;
        }
        if (k === what.length) {
            return at;
        }
    }

    return -1;
}

/**
 * The records of the first nodes of a large file, read from its head alone: the file up to the
 * `count`-th node, closed as a document. Null when the head cannot stand for the file -- a short
 * file, a UTF-16 one, a head that does not read on its own (a node inside a nested graph, a
 * prefixed root element), or one with stored positions, which are placed by the whole file.
 * @param input - The file's text or bytes.
 * @param count - How many nodes to read.
 * @param options - The importer's options.
 * @param options.errorLimit - How many errors the importer tolerates.
 * @returns The records, or null.
 */
async function headNodes(
    input: SourceInput,
    count: number,
    options: { readonly errorLimit: number },
): Promise<AdHocData[] | null> {
    if (typeof input !== "string" && UTF16_MARKS.some(([a, b]) => input[0] === a && input[1] === b)) {
        return null;
    }

    const end = nodesEnd(input, count);
    if (end < 0) {
        return null;
    }

    const head =
        typeof input === "string"
            ? input.slice(0, end) + DOCUMENT_END
            : concatBytes(input.subarray(0, end), new TextEncoder().encode(DOCUMENT_END));
    try {
        const imported = await importDocument(graphmlImporter, head, options);
        const { nodes } = toRecords(imported, graphmlMapping(imported.snapshot, null));
        return nodes.some((record) => "position" in record) ? null : nodes;
    } catch {
        // The head does not read alone; the whole file says why, if anything is wrong with it.
        return null;
    }
}

/**
 * Two byte arrays, one after the other.
 * @param a - The first.
 * @param b - The second.
 * @returns Both.
 */
function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
    const out = new Uint8Array(a.length + b.length);
    out.set(a);
    out.set(b, a.length);
    return out;
}

/**
 * Whether two record values are the same: plain data compared member by member.
 * @param a - One value.
 * @param b - The other.
 * @returns True when they hold the same.
 */
function sameValue(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) {
        return true;
    }
    if (a instanceof Date && b instanceof Date) {
        return a.getTime() === b.getTime();
    }
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
        return false;
    }
    if (Array.isArray(a) !== Array.isArray(b)) {
        return false;
    }

    const keys = Object.keys(a);
    return (
        keys.length === Object.keys(b).length &&
        keys.every(
            (key) =>
                Object.hasOwn(b, key) &&
                sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
        )
    );
}
