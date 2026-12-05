/**
 * @file The parts of the version 1 migration (spec 9.1) that read a version 1 file's own data:
 * plain JSON helpers, the version 1 column encoding, and the data section with the element
 * references every other migrated section names nodes and edges by. Experimental
 *. Pure: no session.
 */

import { sha256HexSync } from "@graphty/graph-io";

import { GraphtyError } from "../../errors/GraphtyError";
import { ANNOTATIONS_VALUE, drawnAnnotationsOf } from "../annotations";
import { withAddedDefaults } from "../project/addedSettings";
import { isLoadedSource, withHeldChoices } from "../sources/listedLoads";
import { type LoadFacts, readSourcesMember, type SourcesRead } from "../sources/member";
import { keylessEdgeKeys } from "../sources/rowKeys";
import { STEPS_MEMBER_FIELDS } from "../sources/steps/saved";
import type { SourceLoadRecord } from "../sources/types";
import { oldLookColumns } from "../styles/fileStyles/oldLooks";
import { DTYPES } from "./basics";
import { addedColumns, canonicalJson as sharedCanonicalJson, READER } from "./codecs/dataRefs";
import { ROLE_FIELDS, rolesOf } from "./codecs/roles";
import { DATA_SETTINGS, VERSION_1, VERSION_1_SOURCES } from "./codecs/settings";
import type { DocumentProblem, EdgeRef, JsonObject, NodeRef } from "./types";

// ---------------------------------------------------------------------------------------------
// Plain JSON
// ---------------------------------------------------------------------------------------------

/**
 * Whether a value is a JSON object.
 * @param value - The value.
 * @returns True for a non-null, non-array object.
 */
export function isObject(value: unknown): value is JsonObject {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A value's objects, or none.
 * @param value - The value.
 * @returns The objects of an array, else an empty list.
 */
export function objectsOf(value: unknown): JsonObject[] {
    return Array.isArray(value) ? value.filter(isObject) : [];
}

/**
 * A number as a document holds it (spec 11): a non-finite number or an integer beyond 2^53 - 1 as
 * its string.
 * @param value - The value.
 * @returns The value to write.
 */
export function documentValue(value: unknown): unknown {
    if (value === undefined) {
        return null;
    }

    if (typeof value !== "number") {
        return value;
    }

    if (!Number.isFinite(value)) {
        return String(value);
    }

    return Number.isInteger(value) && !Number.isSafeInteger(value) ? BigInt(value).toString() : value;
}

/**
 * RFC 8785 canonical JSON, non-finite numbers as their strings (spec 11): the one rule every
 * section uses.
 * @param value - The value.
 * @returns The canonical text.
 */
function canonicalJson(value: unknown): string {
    return sharedCanonicalJson(value);
}

/** Crockford's base 32. */
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/**
 * A ULID derived from a seed: the same seed gives the same ULID, so migrating one version 1 file
 * twice writes the same ids and a section document migrated beside its project file binds.
 * @param seed - The seed.
 * @returns The ULID.
 */
export function ulidOf(seed: string): string {
    const hex = sha256HexSync(seed);
    // The first character holds 3 bits, as a ULID's 128 bits allow.
    return Array.from({ length: 26 }, (_, at) => {
        const digit = Number.parseInt(hex.slice(at * 2, at * 2 + 2), 16);
        return CROCKFORD[at === 0 ? digit % 8 : digit % 32];
    }).join("");
}

/**
 * A node id as key text (spec 6.1): a string as it is, a number as ECMAScript writes it, a boolean
 * as `true` or `false`.
 * @param id - The id.
 * @returns The key.
 */
export function keyText(id: unknown): string {
    if (typeof id === "string") {
        return id;
    }

    return typeof id === "number" || typeof id === "boolean" ? String(id) : canonicalJson(id);
}

// ---------------------------------------------------------------------------------------------
// The version 1 column encoding (projectFile.ts `encodeColumn`)
// ---------------------------------------------------------------------------------------------

/**
 * A version 1 column as plain values: a JSON list as it is, base64 little-endian numbers decoded,
 * the rows it lists as absent null. The same encoding projectFile.ts's `decodeColumn` reads.
 * @param column - The column as the file holds it.
 * @param length - How many rows it must have, or undefined to take what it holds.
 * @returns The values, or undefined for a column of the wrong shape or length.
 */
export function decodeColumn(column: unknown, length?: number): unknown[] | undefined {
    if (Array.isArray(column)) {
        return length === undefined || column.length === length ? (column as unknown[]) : undefined;
    }

    if (!isObject(column) || typeof column.dtype !== "string" || typeof column.data !== "string") {
        return undefined;
    }

    const reader = DTYPES[column.dtype];
    if (reader === undefined) {
        return undefined;
    }

    const [width, read] = reader;
    let binary: string;
    try {
        binary = atob(column.data);
    } catch {
        return undefined;
    }

    const count = binary.length / width;
    if (!Number.isInteger(count) || (length !== undefined && count !== length)) {
        return undefined;
    }

    const view = new DataView(Uint8Array.from(binary, (char) => char.codePointAt(0) ?? 0).buffer);
    const values: unknown[] = Array.from({ length: count }, (_, at) => read(view, at * width));
    for (const at of Array.isArray(column.absent) ? (column.absent as unknown[]) : []) {
        if (Number.isInteger(at) && (at as number) >= 0 && (at as number) < count) {
            values[at as number] = null;
        }
    }

    return values;
}

// ---------------------------------------------------------------------------------------------
// The data section (spec 4.1; design/data/data-store-options.md 4.8, "Version 1 files")
// ---------------------------------------------------------------------------------------------

/** The version 1 members the data section reads. */
export interface DataInputs {
    /** The `graphty-data` member. */
    readonly data: JsonObject;
    /** The `graphty-session` member, if any. */
    readonly session?: JsonObject;
    /** The `graphty-sources` member, if any. */
    readonly sources?: JsonObject;
    /** The writer of the file, for every section's `generator`. */
    readonly generator: JsonObject;
    /** Collects what could not be carried over. */
    readonly problems: DocumentProblem[];
    /** What the open read beside the file, when a session opens it; else the file alone. */
    readonly opened?: Version1Opened;
}

/** What a session's open of a version 1 file read beside it: its references read again, and its catalogs. */
export interface Version1Opened {
    /** The data member's node records, each reference's rows read again. */
    readonly nodes: readonly JsonObject[];
    /** Its link records, likewise. */
    readonly links: readonly JsonObject[];
    /** Where each of the file's links is among `links`, when a changed reference dropped some. */
    readonly linkAt?: readonly (number | undefined)[];
    /** The keys of the references that could not be read, whose entries are kept as the file held them. */
    readonly unread?: ReadonlySet<string>;
    /** The sources member's JSON pointer in the file. */
    readonly pointer?: string;
    /** Whether a source id is registered in this release. */
    readonly isRegistered?: (source: string) => boolean;
    /** Whether a name is one of the catalog's generators. */
    readonly isGenerator?: (name: string) => boolean;
    /**
     * The type of an algorithm's option in the session's catalog (`node-id`, `node-set`, ...), so a
     * run's options that name nodes are written as element references, as a version 2 save writes them.
     */
    readonly optionType?: (algorithm: string, option: string) => string | undefined;
    /**
     * Whether the session has the `source-steps` experiment on, so the sources member's sources and
     * steps are read (and carried in `version1Sources.steps`) as its version 1 open read them.
     */
    readonly steps?: boolean;
}

/** The migrated data: its section, and the references other sections name elements by. */
export interface MigratedData {
    readonly section: JsonObject;
    /** The data section's `id`, every bound section's `bindsTo.data`. */
    readonly dataId: string;
    /** A results run's `bindsTo`: the build stamp and each source's copy id (spec 6.4). */
    readonly binding: { readonly build: string; readonly sources: Readonly<Record<string, string>> };
    /** The reference of a version 1 node id (kept even when the data does not hold it), or undefined for no id. */
    nodeRef(id: unknown): NodeRef | undefined;
    /** The reference of the edge at a position of version 1's `links`. */
    edgeAt(position: number): EdgeRef | undefined;
    /**
     * The reference of an edge a version 1 file names by its ends: by its id when it has one, else
     * by its position among the edges between those ends (`ordinal`).
     */
    edgeBetween(source: unknown, target: unknown, id?: unknown, ordinal?: number): EdgeRef | undefined;
    /**
     * The reference of the edge a version 1 session edge id names (a layer's `ids` selector): the
     * row saved with that id, else the edge a version 1 open gave that id, counting the file's links
     * in order from 0 as a fresh session numbers them.
     */
    edgeOfId(id: unknown): EdgeRef | undefined;
    /** Whether the graph is directed. */
    readonly directed: boolean;
    /** The version 1 `data.knownFields` names the mapping carries as roles (`edgeIdPath`, ...). */
    readonly carried: ReadonlySet<string>;
    /** Each path an older layer read a load's look at, and the `data.` path of the column holding it now. */
    readonly lookPaths: ReadonlyMap<string, string>;
}

/** One table row, by column name, and where it came from. */
interface Row {
    readonly values: Record<string, unknown>;
    /** Its position in the version 1 list. */
    readonly at: number;
}

/** The column a version 1 row names the loads that supplied it in. */
const PROVENANCE = "_source.loads";

/** The node space every migrated row is keyed in, so rows two loads supplied are one node. */
const V1_SPACE = "source:reader";

/** The names of the loads' options and mappings that say the loads used kinds. */
const KIND_CHOICES = new Set(["kindIds", "kindName", "kind", "sourceKind", "targetKind"]);

/** graphty-element's `ValueType`s, and the version 1 spellings that mean one. */
const VALUE_TYPES: Readonly<Record<string, string>> = {
    text: "text",
    string: "text",
    number: "number",
    boolean: "boolean",
    date: "date",
    category: "category",
};

/**
 * Whether a value holds a key naming kinds, at any depth.
 * @param value - The value.
 * @returns True when it does.
 */
function namesKinds(value: unknown): boolean {
    if (Array.isArray(value)) {
        return value.some((entry) => namesKinds(entry));
    }

    return isObject(value) && Object.entries(value).some(([key, entry]) => KIND_CHOICES.has(key) || namesKinds(entry));
}

/**
 * The graph-format dtype of a column's values (graph-format `InferredDtype`, widened in its order).
 * An explicit null makes it json, whose null is literal, as the version 2 writer does.
 * @param values - The values; null for an unset cell.
 * @param explicitNull - Whether a row holds null itself, not merely no value.
 * @returns The dtype.
 */
function dtypeOf(values: readonly unknown[], explicitNull: boolean): string {
    if (explicitNull) {
        return "json";
    }

    const present = values.filter((value) => value !== null && value !== undefined);
    if (present.every((value) => typeof value === "boolean") && present.length > 0) {
        return "bool";
    }

    if (present.every((value) => typeof value === "number")) {
        return present.every((value) => Number.isInteger(value) && Math.abs(value) < 2 ** 31) ? "i32" : "f64";
    }

    return present.every((value) => typeof value === "string") ? "string" : "json";
}

/** The most distinct columns, and cells, a migrated table allocates. */
const MAX_COLUMNS = 4096;
const MAX_CELLS = 64 * 1024 * 1024;

/**
 * One table of the copy: its values by column, and its column declarations.
 * @param rows - The rows, in copy order.
 * @returns The table and its declarations.
 */
function tableOf(rows: readonly Row[]): { table: Record<string, unknown[]>; columns: Record<string, JsonObject> } {
    const names = new Set<string>();
    for (const row of rows) {
        for (const name of Object.keys(row.values)) {
            names.add(name);
        }

        if (names.size > MAX_COLUMNS || names.size * rows.length > MAX_CELLS) {
            // A wide, sparse graph would allocate names x rows cells.
            throw new GraphtyError({
                code: "E_TOO_LARGE",
                message: "The graph has too many distinct columns to migrate.",
                source: "data",
                details: { columns: names.size, rows: rows.length },
            });
        }
    }

    const table: Record<string, unknown[]> = {};
    const columns: Record<string, JsonObject> = {};
    for (const name of names) {
        const values = rows.map((row) => (name in row.values ? documentValue(row.values[name]) : null));
        const dtype = dtypeOf(
            values,
            rows.some((row) => name in row.values && row.values[name] === null),
        );
        const unset = dtype === "json" ? rows.flatMap((row, at) => (name in row.values ? [] : [at])) : [];
        table[name] = values;
        columns[name] = { name, dtype, ...(unset.length === 0 ? {} : { unset }) };
    }

    return { table, columns };
}

/**
 * The key of an edge's ends, as an unordered pair on an undirected graph.
 * @param from - The source's key.
 * @param to - The target's key.
 * @param directed - Whether the graph is directed.
 * @returns The key.
 */
function endsKey(from: string, to: string, directed: boolean): string {
    return directed || from <= to ? `${from}\u0000${to}` : `${to}\u0000${from}`;
}

/**
 * The type registry (spec 4.1.5) a version 1 file's kinds give, when its loads used kinds: one
 * node type per `kind` value, declared by a rule on the `kind` column, its schema holding the
 * measurement, unit and order the session declared for the columns its nodes carry. A declaration
 * on a column no type carries has nowhere to go, and is reported.
 * @param rows - The node rows.
 * @param sourceOf - The id of the source holding each row, by its place in `rows`.
 * @param inputs - The version 1 members, for the declarations and the report.
 * @returns The types, and each row's types.
 */
function typesOf(
    rows: readonly Row[],
    sourceOf: (at: number) => string,
    inputs: DataInputs,
): { types: JsonObject[]; rowTypes: string[][] } {
    const { session } = inputs;
    const usesKinds = namesKinds(inputs.data.sources) || namesKinds(inputs.sources?.loads);
    const names: string[] = [];
    const rowTypes = rows.map((row) => {
        const { kind } = row.values;
        if (!usesKinds || typeof kind !== "string" || kind.length === 0 || kind.includes(":")) {
            return [];
        }

        if (!names.includes(kind)) {
            names.push(kind);
        }

        return [kind];
    });

    const declarations = memberOf(session, "declarations", inputs.problems)
        ? objectsOf(session?.declarations.columns)
        : [];
    const carried = (name: string): Set<string> =>
        new Set(rows.flatMap((row, at) => (rowTypes[at].includes(name) ? Object.keys(row.values) : [])));
    const typed = new Set(names.flatMap((name) => [...carried(name)]));
    const declared = new Map<string, JsonObject>();
    declarations.forEach((column) => {
        const { measurement, unit, order } = column;
        const name = String(column.name);
        // Every declaration is carried as the version 1 open declares it (`version1Sources`); one
        // on a column a type carries is in its schema too.
        if (column.kind !== "node" || !typed.has(name)) {
            return;
        }

        declared.set(name, {
            ...(typeof measurement === "string" ? { measurement } : {}),
            ...(typeof unit === "string" ? { unit } : {}),
            ...(Array.isArray(order) ? { enum: order } : {}),
        });
    });

    const types = names.map((name): JsonObject => {
        const columns = carried(name);
        const properties = Object.fromEntries([...declared].filter(([column]) => columns.has(column)));
        return {
            name,
            kind: "node",
            // One rule per source holding rows of the kind, in source order.
            rules: [...new Set(rows.flatMap((_, at) => (rowTypes[at].includes(name) ? [sourceOf(at)] : [])))].map(
                (source) => ({ source, column: "kind", values: [name] }),
            ),
            schema: { type: "object", ...(Object.keys(properties).length === 0 ? {} : { properties }) },
        };
    });
    return { types, rowTypes };
}

/** The version of the session member's `columns`, `declarations` and `issues` that a version 1 open reads. */
const SESSION_FIELD_VERSION = 1;

/**
 * Whether a version 1 open reads a session member's field: present, and of the version it reads. A
 * field of another version is not read, and is reported.
 * @param session - The session member.
 * @param field - The field.
 * @param problems - Collects the report.
 * @returns True when it is read.
 */
function memberOf(
    session: JsonObject | undefined,
    field: "columns" | "declarations" | "issues",
    problems: DocumentProblem[],
): session is JsonObject & Record<typeof field, JsonObject> {
    const value = session?.[field];
    if (!isObject(value)) {
        return false;
    }

    if (value.version !== SESSION_FIELD_VERSION) {
        // Reported as a version 1 open reports it.
        problems.push({
            code: "E_UNSUPPORTED_VERSION",
            params: { slice: field === "issues" ? "graph" : "attributes", found: value.version as number },
        });
        return false;
    }

    return true;
}

/**
 * The conversions (spec 4.1.6) of a session member's `columns.types`.
 * @param session - The session member.
 * @param problems - Collects a field of a version not read.
 * @returns The conversions.
 */
function conversionsOf(session: JsonObject | undefined, problems: DocumentProblem[]): JsonObject[] {
    const types =
        memberOf(session, "columns", problems) && isObject(session.columns.types) ? session.columns.types : {};
    return Object.entries(types).flatMap(([column, type]) => {
        const at = column.indexOf(":");
        const kind = column.slice(0, at);
        const valueType = VALUE_TYPES[String(type)];
        return (kind === "node" || kind === "edge") && valueType !== undefined
            ? [{ kind, name: column.slice(at + 1), type: valueType }]
            : [];
    });
}

/**
 * A version 1 fixed issue as `issues.fixed` holds it (spec 4.1.7): its known members only, and the
 * load it names, if any, as the source that load became.
 * @param entry - The version 1 entry.
 * @param idOfKey - The id of the source a version 1 load key became.
 * @returns The entry, or undefined when it is not a whole record of a fixed issue.
 */
function fixedOf(entry: unknown, idOfKey: (key: string) => string | undefined): JsonObject | undefined {
    if (
        !isObject(entry) ||
        typeof entry.id !== "string" ||
        entry.id === "" ||
        typeof entry.code !== "string" ||
        entry.code === "" ||
        typeof entry.fixedBy !== "string" ||
        entry.fixedBy === "" ||
        !Number.isSafeInteger(entry.count) ||
        Number(entry.count) < 1 ||
        !isObject(entry.params)
    ) {
        return undefined;
    }

    const { column } = entry;
    const columnOk =
        isObject(column) &&
        (column.kind === "node" || column.kind === "edge") &&
        typeof column.name === "string" &&
        column.name !== "";
    if (column !== undefined && !columnOk) {
        return undefined;
    }

    return {
        id: entry.id,
        code: entry.code,
        ...(columnOk ? { column: { kind: column.kind, name: column.name } } : {}),
        ...(typeof entry.source === "string" && entry.source !== ""
            ? { source: idOfKey(entry.source) ?? entry.source }
            : {}),
        count: entry.count,
        params: entry.params,
        fixedBy: entry.fixedBy,
    };
}

/**
 * The data issues (spec 4.1.7) of a session member's `issues`: the ignored issues by the parts of
 * their ids, the kept pairs as node references, the fixed issues as written.
 * @param inputs - The version 1 members.
 * @param nodeRef - A version 1 node id's reference.
 * @param idOfKey - The id of the source a version 1 load key became, which a fix naming the load names now.
 * @returns The issues, or undefined when the file recorded none.
 */
function issuesOf(
    inputs: DataInputs,
    nodeRef: (id: unknown) => NodeRef | undefined,
    idOfKey: (key: string) => string | undefined,
): JsonObject | undefined {
    if (!memberOf(inputs.session, "issues", [])) {
        return undefined;
    }

    const { issues } = inputs.session;

    const ignored = (Array.isArray(issues.ignored) ? (issues.ignored as unknown[]) : []).flatMap((id) => {
        const [code, kind, ...rest] = typeof id === "string" ? id.split(":") : [];
        const name = rest.join(":");
        return code && (kind === "node" || kind === "edge") ? [{ code, kind, ...(name ? { name } : {}) }] : [];
    });
    const kept = (Array.isArray(issues.kept) ? (issues.kept as unknown[]) : []).flatMap((pair) => {
        let ends: unknown[] = [];
        if (typeof pair === "string") {
            try {
                const parsed = JSON.parse(pair) as unknown;
                ends = Array.isArray(parsed) ? parsed : [];
            } catch {
                ends = pair.split("\u0000");
            }
        }

        const [from, to] = [nodeRef(ends[0]), nodeRef(ends[1])];
        return from === undefined || to === undefined ? [] : [{ from, to }];
    });
    // A fix is a record of what was done (the rows already show it), carried member by member: a
    // load it names is the migrated source now. One that is not a whole record is reported.
    const fixedList = Array.isArray(issues.fixed) ? (issues.fixed as unknown[]) : [];
    const fixed = fixedList.flatMap((entry, at): JsonObject[] => {
        const fix = fixedOf(entry, idOfKey);
        if (fix === undefined) {
            inputs.problems.push({
                code: "W_MEMBER_LEFT_OUT",
                params: { kind: "graphty-session", pointer: `/issues/fixed/${String(at)}` },
            });
            return [];
        }

        return [fix];
    });
    return ignored.length + kept.length + fixed.length === 0
        ? undefined
        : { ignored, kept, ...(fixed.length === 0 ? {} : { fixed }) };
}

/**
 * The merged graph (spec 4.1.9) of the copy: NetworkX node-link JSON, with handles unique in the
 * file, each node's record key and types, and each edge's record key.
 * @param tables - The rows, references and types.
 * @param tables.nodes - The node rows.
 * @param tables.edges - The edge rows.
 * @param tables.space - The node space.
 * @param tables.holders - The id of the source holding each node row and each edge row.
 * @param tables.holders.nodes - Node rows.
 * @param tables.holders.edges - Edge rows.
 * @param tables.rowTypes - Each node row's types.
 * @param tables.edgeKeys - Each edge row's key.
 * @param tables.directed - Whether the graph is directed.
 * @param tables.attributes - The version 1 graph-level attributes.
 * @returns The graph.
 */
function mergedGraph(tables: {
    nodes: readonly Row[];
    edges: readonly Row[];
    space: string;
    holders: { readonly nodes: readonly string[]; readonly edges: readonly string[] };
    rowTypes: readonly string[][];
    edgeKeys: readonly string[];
    directed: boolean;
    attributes: JsonObject;
}): JsonObject {
    const { nodes, edges, space, holders, rowTypes, edgeKeys, directed } = tables;
    const handle = new Map(nodes.map((row, at) => [keyText(row.values.id), at]));
    const columns = (row: Row, leaveOut: readonly (string | undefined)[]): JsonObject =>
        Object.fromEntries(
            Object.entries(row.values)
                .filter(([name, value]) => !leaveOut.includes(name) && value !== undefined && value !== null)
                .map(([name, value]) => [name, documentValue(value)]),
        );
    const pairs = new Set<string>();
    let multigraph = false;
    const links = edges.map((row, at): JsonObject => {
        const [from, to] = [keyText(row.values.source), keyText(row.values.target)];
        const pair = endsKey(from, to, directed);
        multigraph ||= pairs.has(pair);
        pairs.add(pair);
        return {
            source: handle.get(from) ?? from,
            target: handle.get(to) ?? to,
            "graphty.load": holders.edges[at],
            "graphty.key": edgeKeys[at],
            "graphty.types": [],
            ...columns(row, ["source", "target", "key", "id", PROVENANCE]),
            "_source.loads": [holders.edges[at]],
        };
    });
    return {
        directed,
        multigraph,
        graph: tables.attributes,
        nodes: nodes.map((row, at) => ({
            id: at,
            "graphty.space": space,
            "graphty.key": keyText(row.values.id),
            "graphty.types": rowTypes[at],
            ...columns(row, ["id", PROVENANCE]),
            "_source.loads": [holders.nodes[at]],
        })),
        links,
    };
}

/**
 * The column a version 1 known field names, when the table holds it.
 * @param fields - The `knownFields`.
 * @param name - The field.
 * @param table - The table.
 * @returns The column, or undefined.
 */
function knownColumn(fields: JsonObject, name: string, table: Record<string, unknown[]>): string | undefined {
    const column = fields[name];
    return typeof column === "string" && column in table ? column : undefined;
}

/**
 * The mapping (spec 4.1.3) of the one migrated source: node ids the key in its own space, the
 * version 1 known fields as roles where the copy holds the column.
 * @param fields - The `knownFields`.
 * @param tables - The node and edge tables.
 * @param tables.nodes - The node table.
 * @param tables.edges - The edge table.
 * @param space - The space.
 * @returns The mapping, and the edge-id column.
 */
function mappingOf(
    fields: JsonObject,
    tables: { nodes: Record<string, unknown[]>; edges: Record<string, unknown[]> },
    space: string,
): { mapping: { nodes: JsonObject; edges: JsonObject }; edgeId: string | undefined } {
    const edgeId = knownColumn(fields, "edgeIdPath", tables.edges);
    const roles = rolesOf(fields, (table, column) => column in tables[table]);
    return {
        mapping: {
            nodes: { key: "id", space, ...roles.nodes },
            edges: {
                ...(edgeId === undefined ? {} : { edgeId }),
                source: "source",
                sourceSpace: space,
                target: "target",
                targetSpace: space,
                ...roles.edges,
            },
        },
        edgeId,
    };
}

/** What a version 1 open reads of a file's loads. */
interface LoadsRead {
    /** The rows as the open puts them in: a row keeps only the `_source.loads` of loads that can run. */
    readonly nodes: readonly unknown[];
    readonly links: readonly unknown[];
    /** The graph's source, when the file names one. */
    readonly source?: JsonObject;
    /** The loads `data.sources()` lists, when every entry is shaped like one. */
    readonly loads?: readonly JsonObject[];
    /** What each listed load supplied: node ids and link positions. */
    readonly provenance?: Readonly<Record<string, JsonObject>>;
    /** The sources member as read: each network load's record, each load's facts, what waits. */
    readonly read: SourcesRead;
    /** Each load's facts, those of a reference that could not be read kept as the file held them. */
    readonly facts: ReadonlyMap<string, unknown>;
}

/**
 * Read a version 1 file's loads as its version 1 open read them: the sources member joined to the
 * data member's `sources` and `provenance`, the rows' `_source.loads` read (sources.md, "Reading
 * version 1"), each reference's facts kept as the file held them when it could not be read.
 * @param inputs - The version 1 members.
 * @param rows - The data member's rows, each reference's read again.
 * @param rows.nodes - Its node records.
 * @param rows.links - Its link records.
 * @returns What the open read.
 */
function loadsReadOf(
    inputs: DataInputs,
    rows: { nodes: readonly JsonObject[]; links: readonly JsonObject[] },
): LoadsRead {
    const { data, sources: member, opened } = inputs;
    const read = readSourcesMember(member, {
        pointer: opened?.pointer ?? "",
        data,
        nodes: rows.nodes,
        links: rows.links,
        isRegistered: opened?.isRegistered ?? (() => false),
        isGenerator: opened?.isGenerator ?? (() => false),
        now: new Date().toISOString(),
        steps: opened?.steps === true,
    });
    inputs.problems.push(...(read.problems as unknown as DocumentProblem[]));
    const unread = opened?.unread ?? new Set<string>();
    const entries = new Map(objectsOf(member?.loads).map((entry) => [String(entry.id), entry]));
    const facts = new Map(
        [...read.facts].map(([key, each]): [string, unknown] => {
            const entry = entries.get(key);
            return [key, unread.has(key) && entry !== undefined ? { ...each, kept: structuredClone(entry) } : each];
        }),
    );
    const { graph } = read;
    const listed = graph === undefined ? data.sources : withHeldChoices(graph.sources, data.sources);
    // Sources and steps name every source, so the graph's own source is the one the file saved.
    const source = graph === undefined || read.steps !== undefined ? data.source : graph.source;
    const loads =
        isObject(source) && Array.isArray(listed) && listed.every((each) => isLoadedSource(each))
            ? (listed as unknown[]).filter(isObject)
            : undefined;
    const provenance = graph === undefined ? data.provenance : graph.provenance;
    const supplied =
        loads !== undefined &&
        isObject(provenance) &&
        Object.values(provenance).every(
            (each) => isObject(each) && Array.isArray(each.nodes) && Array.isArray(each.edges),
        )
            ? (provenance as Readonly<Record<string, JsonObject>>)
            : undefined;
    return {
        nodes: graph?.nodes ?? rows.nodes,
        links: graph?.links ?? rows.links,
        ...(isObject(source) ? { source } : {}),
        ...(loads === undefined ? {} : { loads }),
        ...(supplied === undefined ? {} : { provenance: supplied }),
        read,
        facts,
    };
}

/**
 * The version 1 load keys a migrated file keeps a source for, in load order: every listed load,
 * every load provenance names, and every load the sources member or the issues kept facts for.
 * @param loadsRead - The loads as read.
 * @param issueFacts - The session member's issue facts, by load key.
 * @returns The keys.
 */
function loadKeysOf(loadsRead: LoadsRead, issueFacts: JsonObject): string[] {
    const keys: unknown[] = [
        ...(loadsRead.loads ?? []).map((load) => load.key),
        ...Object.keys(loadsRead.provenance ?? {}),
        ...loadsRead.read.records.map((record) => record.key),
        ...loadsRead.facts.keys(),
        ...Object.keys(issueFacts),
    ];
    return [...new Set(keys.filter((key): key is string => typeof key === "string" && key !== ""))];
}

/**
 * Which load's source holds each row: the first load, in load order, whose provenance names it or
 * whose key the row's own `_source.loads` names; none (the reader) for a row no load supplied.
 * @param keys - The load keys, in load order.
 * @param provenance - What each load supplied, if the file says.
 * @param rows - The rows as the file holds them.
 * @param rows.nodes - Node rows.
 * @param rows.links - Link rows, by position.
 * @returns Each node row's and each link row's load key, or undefined.
 */
function holdersOf(
    keys: readonly string[],
    provenance: Readonly<Record<string, JsonObject>> | undefined,
    rows: { nodes: readonly (JsonObject | undefined)[]; links: readonly (JsonObject | undefined)[] },
): { nodes: (string | undefined)[]; links: (string | undefined)[] } {
    const supplied = new Map(
        keys.map((key) => {
            const each = provenance?.[key];
            const nodes = new Set((Array.isArray(each?.nodes) ? each.nodes : []).map((id) => keyText(id)));
            const edges = new Set(Array.isArray(each?.edges) ? (each.edges as unknown[]) : []);
            return [key, { nodes, edges }];
        }),
    );
    const own = (row: JsonObject | undefined): unknown[] =>
        Array.isArray(row?.[PROVENANCE]) ? (row[PROVENANCE] as unknown[]) : [];
    return {
        nodes: rows.nodes.map((row) =>
            keys.find((key) => supplied.get(key)?.nodes.has(keyText(row?.id)) === true || own(row).includes(key)),
        ),
        links: rows.links.map((row, at) =>
            keys.find((key) => supplied.get(key)?.edges.has(at) === true || own(row).includes(key)),
        ),
    };
}

/**
 * The version 1 file's own data settings (`config.data`), as its version 1 open sets them, a
 * setting an older file left out at its default read as that default's value then.
 * @param session - The `graphty-session` member, if any.
 * @returns The settings, or undefined when the file saved none.
 */
function dataSettingsOf(session: JsonObject | undefined): JsonObject | undefined {
    const config = withAddedDefaults(session?.config);
    return isObject(config.data) ? config.data : undefined;
}

/**
 * Find a migrated edge's reference by its ends: by the file's id; else by position among the edges
 * between those ends; else, for an id the element minted in a session (`graphty:e<n>`, never in
 * the file), the one edge between those ends.
 * @param edgeRows - The edge rows, in version 1 order.
 * @param refs - Each row's reference.
 * @param edgeId - The edge-id column, if any.
 * @param directed - Whether the graph is directed.
 * @returns The finder.
 */
function edgeFinderOf(
    edgeRows: readonly Row[],
    refs: readonly EdgeRef[],
    edgeId: string | undefined,
    directed: boolean,
): (from: unknown, to: unknown, id?: unknown, ordinal?: number) => EdgeRef | undefined {
    return (from, to, id, ordinal) => {
        const ends = endsKey(keyText(from), keyText(to), directed);
        const between = edgeRows
            .map((row, at) => ({ row, at }))
            .filter(({ row }) => endsKey(keyText(row.values.source), keyText(row.values.target), directed) === ends);
        const byId =
            id === undefined || id === null || edgeId === undefined
                ? undefined
                : between.find(({ row }) => keyText(row.values[edgeId]) === keyText(id));
        const found =
            byId ??
            (ordinal === undefined ? undefined : between[ordinal]) ??
            (between.length === 1 && ordinal === undefined ? between[0] : undefined);
        return found === undefined ? undefined : refs[found.at];
    };
}

/**
 * The version 1 file's `knownFields`, or none.
 * @param session - The `graphty-session` member, if any.
 * @returns The fields.
 */
function knownFieldsOf(session: JsonObject | undefined): JsonObject {
    const config = isObject(session?.config) && isObject(session.config.data) ? session.config.data : {};
    return isObject(config.knownFields) ? config.knownFields : {};
}

/**
 * What a version 1 open restores beside the loads (spec 4.1.12): the graph's source, whether it
 * listed every load and said what each supplied, its sources member and what of it was skipped,
 * whether it named the edges' direction, and its column settings and declarations as the open
 * restores them (the rows already hold the converted values and the new names), and the annotations
 * drawn beside the graph.
 * @param inputs - The version 1 members.
 * @param loadsRead - The loads as read.
 * @returns The `version1Sources` member.
 */
function version1SourcesOf(inputs: DataInputs, loadsRead: LoadsRead): JsonObject {
    const { session } = inputs;
    const graph = isObject(inputs.data.graph) ? inputs.data.graph : {};
    const columns = memberOf(session, "columns", []) ? session.columns : undefined;
    const declared = memberOf(session, "declarations", []) ? objectsOf(session.declarations.columns) : undefined;
    const { skipped } = loadsRead.read;
    // The sources and steps the member carries (the `source-steps` experiment), as the file held
    // them, read again and put back over the graph on open as a version 1 open puts them back.
    const steps =
        loadsRead.read.steps === undefined || inputs.sources === undefined
            ? undefined
            : Object.fromEntries(
                  [...STEPS_MEMBER_FIELDS, "loads"].flatMap((name) =>
                      inputs.sources?.[name] === undefined ? [] : [[name, inputs.sources[name]]],
                  ),
              );
    const annotations = drawnAnnotationsOf(session?.[ANNOTATIONS_VALUE]);
    return {
        ...(loadsRead.source === undefined ? {} : { source: loadsRead.source }),
        ...(loadsRead.loads === undefined ? {} : { loads: true }),
        ...(loadsRead.provenance === undefined ? {} : { provenance: true }),
        ...(inputs.sources === undefined ? {} : { member: true }),
        ...(skipped === undefined ? {} : { skipped }),
        // A version 1 open leaves the edges' direction to the session when the file names none.
        ...(typeof graph.directed === "boolean" ? {} : { directed: null }),
        ...(columns === undefined
            ? {}
            : {
                  columns: {
                      hidden: columns.hidden ?? [],
                      types: columns.types ?? {},
                      renamed: columns.renamed ?? {},
                  },
              }),
        ...(declared === undefined ? {} : { declarations: declared }),
        ...(steps === undefined ? {} : { steps }),
        ...(annotations === null || annotations.annotations.length === 0
            ? {}
            : { annotations: { scale: annotations.scale, annotations: annotations.annotations } }),
    };
}

/**
 * What a version 1 open restores of one load, kept in its source's `metadata` (spec 4.1.12): its
 * key, its listed record, what it supplied (edges as references), its facts, its network record,
 * whether it waits, and what it saw for its issues.
 * @param key - The load's version 1 key.
 * @param loadsRead - The loads as read.
 * @param issueFacts - The session member's issue facts, by load key.
 * @param edgeAt - The reference of the edge at a position of the file's links.
 * @returns What it restores.
 */
function restoresOf(
    key: string,
    loadsRead: LoadsRead,
    issueFacts: JsonObject,
    edgeAt: (position: number) => EdgeRef | undefined,
): JsonObject {
    const supplied = loadsRead.provenance?.[key];
    const load = loadsRead.loads?.find((each) => each.key === key);
    const record = loadsRead.read.records.find((each) => each.key === key);
    const { waiting } = loadsRead.read;
    const edges = Array.isArray(supplied?.edges) ? (supplied.edges as unknown[]) : [];
    const provenance =
        supplied === undefined
            ? undefined
            : {
                  nodes: supplied.nodes,
                  edges: edges.flatMap((at) => (typeof at === "number" ? (edgeAt(at) ?? []) : [])),
                  ...(Array.isArray(supplied.held) ? { held: supplied.held } : {}),
              };
    // A member with no `waiting` list was written before the list existed: everything waits.
    const waits = record !== undefined && (waiting === undefined || waiting.includes(key));
    return {
        key,
        ...(load === undefined ? {} : { load }),
        ...(provenance === undefined ? {} : { provenance }),
        ...(loadsRead.facts.has(key) ? { facts: loadsRead.facts.get(key) } : {}),
        ...(record === undefined ? {} : { record }),
        ...(waits ? { waiting: true } : {}),
        ...(issueFacts[key] === undefined ? {} : { issueFacts: issueFacts[key] }),
    };
}

/**
 * The reader's `add` operations: every row no load supplied, as the version 2 writer writes them.
 * @param rows - The rows and what names them.
 * @param rows.nodeRows - The node rows.
 * @param rows.edgeRows - The edge rows.
 * @param rows.held - The source holding each node row and each edge row.
 * @param rows.held.nodes - Node rows.
 * @param rows.held.edges - Edge rows.
 * @param rows.nodeRef - A node id's reference.
 * @param rows.refs - Each edge row's reference.
 * @param rows.ends - The edge mapping, naming the end columns.
 * @returns The operations, nodes first.
 */
function readerAdds(rows: {
    nodeRows: readonly Row[];
    edgeRows: readonly Row[];
    held: { readonly nodes: readonly string[]; readonly edges: readonly string[] };
    nodeRef: (id: unknown) => NodeRef | undefined;
    refs: readonly EdgeRef[];
    ends: JsonObject;
}): JsonObject[] {
    const { nodeRows, edgeRows, held, nodeRef, refs, ends } = rows;
    const [source, target] = [String(ends.source), String(ends.target)];
    return [
        ...nodeRows.flatMap((row, at) =>
            held.nodes[at] === READER ? [{ op: "add", node: nodeRef(row.values.id), ...addedColumns(row.values) }] : [],
        ),
        ...edgeRows.flatMap((row, at) =>
            held.edges[at] === READER
                ? [
                      {
                          op: "add",
                          edge: refs[at],
                          from: nodeRef(row.values[source]),
                          to: nodeRef(row.values[target]),
                          ...addedColumns(row.values),
                      },
                  ]
                : [],
        ),
    ] as JsonObject[];
}

/**
 * The version 1 data, as its version 1 open reads it: each load its own embedded `derived` source
 * (its rows those whose first supplier it is, in version 1 order, its `metadata` keeping its
 * version 1 key, its listed record, what it supplied and its facts), the rows no load supplied the
 * reader's `add` operations, and what the open restores beside the loads in `version1Sources`
 * (spec 4.1.12). Every row is keyed by its id in one space, so a row two loads supplied is one
 * node. The ids it mints are derived from the file, so migrating the same file twice writes the
 * same ids.
 * @param inputs - The version 1 members.
 * @returns The data section and the references into it.
 */
export function migrateData(inputs: DataInputs): MigratedData {
    const { data, session, opened } = inputs;
    const graph = isObject(data.graph) ? data.graph : {};
    const directed = graph.directed !== false;
    const fileNodes = opened?.nodes ?? objectsOf(graph.nodes);
    const fileLinks = opened?.links ?? objectsOf(graph.links);
    const loadsRead = loadsReadOf(inputs, { nodes: fileNodes, links: fileLinks });
    const issues = memberOf(session, "issues", inputs.problems) ? session.issues : {};
    const issueFacts = isObject(issues.facts) ? issues.facts : {};
    const keys = loadKeysOf(loadsRead, issueFacts);
    const graphSeed = canonicalJson(graph);
    const idOf = new Map(keys.map((key) => [key, `src_${ulidOf(["source", key, graphSeed].join("\u0000"))}`]));
    const holders = holdersOf(keys, loadsRead.provenance, { nodes: fileNodes, links: fileLinks });
    const holderOf = (key: string | undefined): string => idOf.get(key ?? "") ?? READER;
    const nodeRows = loadsRead.nodes.flatMap((node, at): Row[] =>
        isObject(node) ? [{ values: { ...node }, at }] : [],
    );
    const edgeRows = loadsRead.links.flatMap((link, at): Row[] =>
        isObject(link) ? [{ values: { ...link }, at }] : [],
    );
    const held = {
        nodes: nodeRows.map((row) => holderOf(holders.nodes[row.at])),
        edges: edgeRows.map((row) => holderOf(holders.links[row.at])),
    };
    const lookPaths = carryLooks(session, nodeRows, edgeRows, inputs.problems);

    const { mapping, edgeId } = mappingOf(
        knownFieldsOf(session),
        { nodes: tableOf(nodeRows).table, edges: tableOf(edgeRows).table },
        V1_SPACE,
    );
    // A keyless row's key is `<from>|<to>#<n>`, counted over each source's rows in order (spec 6.1),
    // as the version 2 open counts them when it builds that source.
    const ends = { source: String(mapping.edges.source), target: String(mapping.edges.target), edgeId };
    const keyless: (string | undefined)[] = [];
    for (const holder of new Set(held.edges)) {
        const ats = edgeRows.flatMap((_, at) => (held.edges[at] === holder ? [at] : []));
        const keys = keylessEdgeKeys(
            ats.map((at) => edgeRows[at].values),
            ends,
        );
        ats.forEach((at, n) => {
            keyless[at] = keys[n];
        });
    }
    const edgeKeys = edgeRows.map(
        (row, at) => keyless[at] ?? keyText(edgeId === undefined ? undefined : row.values[edgeId]),
    );
    const refs: EdgeRef[] = edgeKeys.map((key, at) => ({ load: held.edges[at], key }));
    const { types, rowTypes } = typesOf(nodeRows, (at) => held.nodes[at], inputs);

    // A node the data does not hold keeps its reference all the same: it binds nowhere, and is kept
    // (spec 6.3).
    const nodeRef = (id: unknown): NodeRef | undefined =>
        typeof id === "string" || typeof id === "number" || typeof id === "boolean"
            ? { space: V1_SPACE, key: keyText(id) }
            : undefined;
    const byPosition = new Map(edgeRows.map((row, at) => [row.at, refs[at]]));
    // A changed reference that dropped rows moves the file's links: each position names the row
    // that took its place.
    const edgeAt = (position: number): EdgeRef | undefined =>
        byPosition.get(opened?.linkAt === undefined ? position : (opened.linkAt[position] ?? -1));
    const edgeBetween = edgeFinderOf(edgeRows, refs, edgeId, directed);

    const operations = readerAdds({ nodeRows, edgeRows, held, nodeRef, refs, ends: mapping.edges });
    const records = keys.map((key) => {
        const id = idOf.get(key) as string;
        const nodes = tableOf(nodeRows.filter((_, at) => held.nodes[at] === id));
        const edges = tableOf(edgeRows.filter((_, at) => held.edges[at] === id));
        const hasEdges = Object.keys(edges.table).length > 0;
        const copy = { nodes: nodes.table, ...(hasEdges ? { edges: edges.table } : {}) };
        // Provenance read from the rows (the sources member read them) names the rows' positions,
        // which a changed reference moved already; the data member's names the file's.
        const restores = restoresOf(
            key,
            loadsRead,
            issueFacts,
            loadsRead.read.graph === undefined ? edgeAt : (position) => byPosition.get(position),
        );
        const { load } = restores;
        const copySeed = `copy\u0000${key}\u0000${canonicalJson(copy)}`;
        return {
            id,
            label: isObject(load) && typeof load.name === "string" && load.name !== "" ? load.name : key,
            kind: "derived",
            origin: { copy: ulidOf(copySeed) },
            mapping,
            settings: { duplicateIds: "first", unmatched: "add" },
            metadata: { [VERSION_1]: restores },
            copy,
            columns: { nodes: nodes.columns, ...(hasEdges ? { edges: edges.columns } : {}) },
        };
    });
    const seed = canonicalJson({ records: records.map((record) => record.copy), operations });
    const readerCopy = ulidOf(`reader\u0000${seed}`);
    const build = ulidOf(`build\u0000${seed}`);
    const dataId = `data_v1_${sha256HexSync(seed).slice(0, 32)}`;
    const reader = {
        id: READER,
        kind: "reader",
        origin: { copy: readerCopy },
        copy: { operations },
    };
    const conversions = conversionsOf(session, inputs.problems);
    const issuesSection = issuesOf(inputs, nodeRef, (key) => idOf.get(key));
    const dataSettings = dataSettingsOf(session);
    const section: JsonObject = {
        $schema: "https://graphty.app/schema/documents/graphty-data/v2.json",
        kind: "graphty-data",
        version: 2,
        id: dataId,
        generator: inputs.generator,
        build,
        directed,
        sources: [reader, ...records],
        types,
        ...(conversions.length === 0 ? {} : { conversions }),
        ...(issuesSection === undefined ? {} : { issues: issuesSection }),
        joins: records.map((record) => ({ op: "join.add", source: record.id })),
        ...(dataSettings === undefined ? {} : { [DATA_SETTINGS]: dataSettings }),
        [VERSION_1_SOURCES]: version1SourcesOf(inputs, loadsRead),
        graph: mergedGraph({
            nodes: nodeRows,
            edges: edgeRows,
            space: V1_SPACE,
            holders: held,
            rowTypes,
            edgeKeys,
            directed,
            attributes: isObject(graph.graph) ? graph.graph : {},
        }),
    };
    return {
        section,
        dataId,
        binding: {
            build,
            sources: {
                [READER]: readerCopy,
                ...Object.fromEntries(records.map((record) => [record.id, record.origin.copy])),
            },
        },
        nodeRef,
        edgeAt,
        edgeBetween,
        edgeOfId: (id) => {
            const text = keyText(id);
            const own = edgeId === undefined ? -1 : edgeRows.findIndex((row) => keyText(row.values[edgeId]) === text);
            // ponytail: an id-less link is numbered by its position among all links, right while no
            // link carries an id of its own; a mixed file would need the session's counter replayed.
            if (own >= 0) {
                return refs[own];
            }

            return text !== undefined && /^\d+$/u.test(text) ? edgeAt(Number(text)) : undefined;
        },
        directed,
        // The known fields written as the edge-id column or a role, each by its own name.
        carried: new Set([
            ...(edgeId === undefined ? [] : ["edgeIdPath"]),
            ...ROLE_FIELDS.filter(({ table, role }) => mapping[table][role] !== undefined).map(({ field }) => field),
        ]),
        lookPaths,
    };
}

/**
 * Write an older session's looks (`fileStyles`, kept beside its data) onto the rows as ordinary
 * columns, named as a load names them, reporting what could not be carried over.
 * @param session - The `graphty-session` member, if any.
 * @param nodeRows - The node rows; written.
 * @param edgeRows - The edge rows, by version 1 position; written.
 * @param problems - Collects what is left out.
 * @returns Each path an older layer read, and the `data.` path that reads its column now.
 */
function carryLooks(
    session: JsonObject | undefined,
    nodeRows: readonly Row[],
    edgeRows: readonly Row[],
    problems: DocumentProblem[],
): ReadonlyMap<string, string> {
    const byId = new Map(nodeRows.map((row) => [keyText(row.values.id), row]));
    const byPosition = new Map(edgeRows.map((row) => [row.at, row]));
    const namesOf = (rows: readonly Row[]): Set<string> => new Set(rows.flatMap((row) => Object.keys(row.values)));
    const looks = oldLookColumns(session, {
        node: (id) => byId.get(keyText(id)),
        edge: (position) => (typeof position === "number" ? byPosition.get(position) : undefined),
        taken: { node: namesOf(nodeRows), edge: namesOf(edgeRows) },
    });
    for (const columns of [looks.node, looks.edge]) {
        for (const [name, cells] of columns) {
            for (const [row, value] of cells) {
                row.values[name] = value;
            }
        }
    }

    for (const pointer of looks.leftOut) {
        // Reported as a version 1 open reports it: a part of the graph that did not come back.
        problems.push({ code: "W_MEMBER_LEFT_OUT", params: { slice: "graph", pointer } });
    }

    return looks.paths;
}

/**
 * What a migrated version 1 file's sources member held, as a version 1 open hands it to the session
 * once the graph is in: each network load's record, each load's facts, the loads still waiting,
 * and the member as the file held it when it was skipped.
 * @param document - The migrated file.
 * @returns What the member held, or undefined when the file held none (or no migration wrote it).
 */
export function version1SourcesRead(document: JsonObject): SourcesRead | undefined {
    const sections = isObject(document.sections) ? document.sections : {};
    const data = isObject(sections.data) ? sections.data : {};
    const own = data[VERSION_1_SOURCES];
    if (!isObject(own) || own.member !== true) {
        return undefined;
    }

    const loads = objectsOf(data.sources).flatMap((source) => {
        const restores = isObject(source.metadata) ? source.metadata[VERSION_1] : undefined;
        return isObject(restores) && typeof restores.key === "string" ? [restores] : [];
    });
    const key = (load: JsonObject): string => String(load.key);
    return {
        problems: [],
        records: loads.flatMap((load) => (isObject(load.record) ? [load.record as unknown as SourceLoadRecord] : [])),
        facts: new Map(
            loads.flatMap((load) =>
                isObject(load.facts) ? [[key(load), load.facts as unknown as LoadFacts] as const] : [],
            ),
        ),
        waiting: loads.filter((load) => load.waiting === true).map((load) => key(load)),
        ...(isObject(own.skipped) ? { skipped: own.skipped } : {}),
    };
}
