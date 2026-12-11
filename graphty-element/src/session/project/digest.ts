/**
 * @file The canonical state digest: one string that is equal for two states exactly when they
 * hold the same project. The round-trip and random-sequence tests compare it before and after
 * undo and redo.
 *
 * Canonical means order-free where order carries no meaning: map and set entries are sorted, and
 * object keys are sorted. Functions (a compiled selector's predicate) are left out, because they
 * are derived from data that is hashed.
 *
 * The graph part hashes the `graph` slice (the records by id and the graph-level values), and,
 * given the snapshot, the rows behind it: node ids in row order, edges in row order
 * with their endpoints and weights, and every column of the snapshot's tables except the two the
 * positions lane lends it. With `arrangement`, those two are hashed as well: the coordinates and
 * pin bytes the lane holds now, which is the arrangement undo and redo restore. The `arrangement`
 * slice itself is not hashed: it names the last capture, a record of how the lane got there.
 */

import type { GraphSnapshot } from "@graphty/graph-format";

import { DEFERRED_HASH_COLUMN, EDGE_ID_COLUMN, IDENTITY_COLUMNS, identityColumnsOf } from "../../data/edgeIdentity";
import { derivedColumnsOf } from "../commands/derive";
import { DigestHasher, stableDigest } from "../runs/runId";
import { SOURCE_COPIES_VALUE, SOURCE_STEPS_VALUE, type SourceSteps } from "../sources/steps/project";
import { expressionPaths } from "../styles/predicate";
import { ownRows, palettesOf } from "../styles/tree";
import type { ProjectState } from "./state";

/** Which optional parts a digest includes. */
interface DigestOptions {
    /** Hash the positions lane too: its coordinates and pin bytes. Needs `snapshot`. */
    readonly arrangement?: boolean;
    /** The snapshot of the graph the state holds, whose rows are hashed with the slice. */
    readonly snapshot?: GraphSnapshot;
}

/**
 * The columns the positions lane lends every snapshot (coordinates, not rows), and the marker a
 * "batched" freeze writes on a deferred edge hash (bookkeeping, so both render paths digest alike).
 */
const LANE_COLUMNS: ReadonlySet<string> = new Set(["position", "graphty.pinned", DEFERRED_HASH_COLUMN]);

/** What a data digest leaves out besides the lane: the edge ids the element assigns per load. */
const NOT_DATA: ReadonlySet<string> = new Set([...LANE_COLUMNS, EDGE_ID_COLUMN]);

/** Nothing left out but the deferred-hash marker. */
const NO_COLUMNS: ReadonlySet<string> = new Set([DEFERRED_HASH_COLUMN]);

/**
 * The canonical text of a value.
 * @param value - Any value state holds.
 * @param path - The objects being written, to cut a cycle instead of recursing forever.
 * @returns Its text; equal for equal values whatever their insertion order.
 */
function canonical(value: unknown, path: WeakSet<object>): string {
    if (typeof value === "number") {
        return Object.is(value, -0) ? "0" : String(value);
    }

    if (typeof value === "bigint") {
        return `${value}n`;
    }

    if (typeof value === "symbol") {
        return value.toString();
    }

    if (typeof value !== "object" || value === null) {
        return value === undefined ? "undefined" : JSON.stringify(value);
    }

    if (path.has(value)) {
        return "[cycle]";
    }

    path.add(value);
    try {
        if (ArrayBuffer.isView(value)) {
            const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);

            return `${value.constructor.name}(${bytes.join(",")})`;
        }

        if (Array.isArray(value)) {
            return `[${value.map((entry: unknown) => canonical(entry, path)).join(",")}]`;
        }

        if (value instanceof Map) {
            const entries = [...value].map(([key, entry]) => `${canonical(key, path)}:${canonical(entry, path)}`);

            entries.sort((a, b) => (a < b ? -1 : Number(a > b)));
            return `Map{${entries.join(",")}}`;
        }

        if (value instanceof Set) {
            return `Set{${[...value]
                .map((entry: unknown) => canonical(entry, path))
                .sort()
                .join(",")}}`;
        }

        if (value instanceof Date) {
            return `Date(${value.getTime()})`;
        }

        const entries = Object.entries(value)
            .filter(([, entry]) => entry !== undefined && typeof entry !== "function")
            .sort(([left], [right]) => (left < right ? -1 : 1))
            .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry, path)}`);

        return `{${entries.join(",")}}`;
    } finally {
        path.delete(value);
    }
}

/**
 * The canonical digest of a project state.
 * @param state - The state.
 * @param options - Which optional parts to include.
 * @returns A digest, equal for equal states.
 */
export function stateDigest(state: ProjectState, options: DigestOptions = {}): string {
    const path = new WeakSet();
    const parts = [
        // The records and graph values; the token and epoch name rows, they are not content, and
        // a rollback takes a fresh token for rows that are the same.
        `graph=${canonical({ nodes: state.graph.nodes, edges: state.graph.edges, values: state.graph.values }, path)}`,
        `pins=${canonical(state.pins, path)}`,
        `config=${canonical(state.config, path)}`,
        `layout=${canonical(state.layout, path)}`,
        `runs=${canonical(state.runs, path)}`,
        `styles=${canonical(state.styles, path)}`,
        // The style tree rides on the stack array, out of an array walk's reach; written only when
        // it says more than the stack, so a stack with no folder, pin, lock or hidden row digests
        // as it always did.
        ...(ownRows(state.styles) === undefined ? [] : [`styleRows=${canonical(ownRows(state.styles), path)}`]),
        // Likewise the saved palettes, only when there are any.
        ...(palettesOf(state.styles).length === 0
            ? []
            : [`stylePalettes=${canonical(palettesOf(state.styles), path)}`]),
        `visibility=${canonical(state.visibility, path)}`,
        // Each set by its revision, the canonical hash of its definition: a fixed set's edge
        // members are typed columns that a walk would materialize at 72 bytes a member.
        `sets=${canonical(
            new Map(
                [...state.sets].map(([id, set]) => [
                    id,
                    {
                        id: set.id,
                        name: set.name,
                        order: set.order,
                        createdFrom: set.createdFrom,
                        revision: set.revision,
                    },
                ]),
            ),
            path,
        )}`,
        `views=${canonical(state.views, path)}`,
        // The order the views are kept in; a canonical map sorts its keys.
        `viewOrder=${canonical(state.viewOrder, path)}`,
        // Only when a tour is saved, so a digest of a state without tours is as it was.
        ...(state.tours.length === 0 ? [] : [`tours=${canonical(state.tours, path)}`]),
        `notes=${canonical(state.notes, path)}`,
        `attributes=${canonical(state.attributes, path)}`,
        // Only when some value is named, so a digest of a state without names is as it was.
        ...(state.valueLabels.size === 0 ? [] : [`valueLabels=${canonical(state.valueLabels, path)}`]),
        // Likewise for pasted shaders.
        ...(state.shaders.size === 0 ? [] : [`shaders=${canonical(state.shaders, path)}`]),
        // And for the models' own settings.
        ...(state.modelDefaults.size === 0 ? [] : [`modelDefaults=${canonical(state.modelDefaults, path)}`]),
        // And for uploaded fonts.
        ...(state.fonts.size === 0 ? [] : [`fonts=${canonical(state.fonts, path)}`]),
    ];
    if (options.snapshot !== undefined) {
        parts.push(
            `rows=${rowsDigest(options.snapshot, path, options.arrangement === true ? NO_COLUMNS : LANE_COLUMNS)}`,
        );
    }

    return stableDigest(parts.join("\n"));
}

/**
 * Under the source-steps experiment, the build stamp and the copy ids the graph was built from
 * (8.6): a later build, or other rows read, make the data another one even when the graph comes
 * out the same. Empty with the experiment off.
 * @param graph - The `graph` slice.
 * @returns The digest's suffix.
 */
function buildsOf(graph: ProjectState["graph"]): string {
    const steps = graph.values.get(SOURCE_STEPS_VALUE) as SourceSteps | undefined;
    if (steps === undefined) {
        return "";
    }
    const copies = Object.keys((graph.values.get(SOURCE_COPIES_VALUE) as object | undefined) ?? {}).sort(); // eslint-disable-line sonarjs/no-alphabetical-sort -- code-unit order, stable in every locale
    return `\nbuild=${steps.build ?? ""}\ncopies=${copies.join(",")}`;
}

/** Columns a data digest leaves out, per table. */
interface Skips {
    readonly nodes: ReadonlySet<string>;
    readonly edges: ReadonlySet<string>;
}

/**
 * The computed columns whose values come from run results, directly or through an earlier
 * computed column: the element rewrites them when a run finishes, so they are not data a run
 * read. A computed column over data columns alone stays in the digest: it changes only when its
 * definition or the data does.
 * @param graph - The `graph` slice.
 * @returns Their names, per table.
 */
function resultColumnsOf(graph: ProjectState["graph"]): Skips {
    const out = { node: new Set<string>(), edge: new Set<string>() };
    for (const column of derivedColumnsOf(graph.values)) {
        let paths: readonly string[];
        try {
            paths = column.score?.map((term) => term.path) ?? expressionPaths(column.expression);
        } catch {
            continue;
        }
        const own = out[column.kind];
        if (paths.some((path) => path.startsWith("results.") || own.has(path.slice("data.".length)))) {
            own.add(column.name);
        }
    }
    return { nodes: out.node, edges: out.edge };
}

/**
 * A record without the given keys.
 * @param record - The record.
 * @param skip - The keys left out.
 * @returns The record, or a copy without them.
 */
function without(record: object, skip: ReadonlySet<string>): object {
    if (skip.size === 0) {
        return record;
    }
    return Object.fromEntries(Object.entries(record).filter(([key]) => !skip.has(key)));
}

/** No columns left out of either table. */
const NO_SKIPS: Skips = { nodes: new Set(), edges: new Set() };

/** The data digest of each graph slice. */
const dataDigests = new WeakMap<object, string>();

/**
 * Whether the data digest of a `graph` slice is made (memoized), so reading it hashes nothing.
 * @param graph - The `graph` slice.
 * @returns True once it is made.
 */
export function hasDataDigest(graph: ProjectState["graph"]): boolean {
    return dataDigests.has(graph);
}

/**
 * How many data digests were started (`dataBuilds`) and finished (`dataMade`), not read from the
 * memo: what a counted-work test reads.
 */
export const digestCounters = { dataBuilds: 0, dataMade: 0 };

/** Entries a sliced digest writes between two turns it hands back. */
const SLICE = 4096;

/** A digest's work, pausing (`yield`) between slices; {@link finish} runs it in one go. */
type Slices<T> = Generator<undefined, T, undefined>;

/**
 * Run a digest's work to its end in one go.
 * @param work - The work.
 * @returns What it returns.
 */
function finish<T>(work: Slices<T>): T {
    let step = work.next();
    while (step.done !== true) {
        step = work.next();
    }

    return step.value;
}

/**
 * Write each item, pausing after every slice of them.
 * @param items - The items.
 * @param write - Writes one.
 * @returns What each was written as, in order.
 */
function* writeEach<T>(items: Iterable<T>, write: (item: T) => string): Slices<string[]> {
    const out: string[] = [];
    for (const item of items) {
        out.push(write(item));
        if (out.length % SLICE === 0) {
            yield;
        }
    }

    return out;
}

/**
 * Add a list's text to a digest's pieces, as `canonical` writes a list of already written entries:
 * between `open` and `close`, joined by commas.
 * @param pieces - The digest's pieces.
 * @param open - What starts the list.
 * @param entries - The entries, written.
 * @param close - What ends it.
 */
function listInto(pieces: string[], open: string, entries: readonly string[], close: string): void {
    pieces.push(open);
    for (let at = 0; at < entries.length; at += SLICE) {
        pieces.push((at === 0 ? "" : ",") + entries.slice(at, at + SLICE).join(","));
    }
    pieces.push(close);
}

/**
 * The text of a snapshot's rows, as pieces, the way {@link rowsDigest} writes it.
 * @param pieces - The digest's pieces, added to.
 * @param snapshot - The snapshot.
 * @param path - The cycle guard of the digest being written.
 * @param skip - The columns left out.
 * @param also - Further columns left out of the node and edge tables.
 * @yields Between slices of entries.
 * @returns Done once the pieces are added.
 */
function* rowsInto(
    pieces: string[],
    snapshot: GraphSnapshot,
    path: WeakSet<object>,
    skip: ReadonlySet<string>,
    also: Skips = NO_SKIPS,
): Slices<void> {
    const { ids, weights, edgeToArc } = snapshot;
    pieces.push(`directed=${String(snapshot.directed)}|nodes=`);
    listInto(pieces, "[", yield* writeEach(ids.toArray(), (id) => canonical(id, path)), "]");
    pieces.push("|edges=");
    const edgeRows = Array.from({ length: snapshot.edgeCount }, (_, edge) => edge);
    const edges = yield* writeEach(
        edgeRows,
        (edge) =>
            `[${canonical(ids.idOf(snapshot.edgeSource(edge)), path)},${canonical(ids.idOf(snapshot.edgeTarget(edge)), path)},${canonical(weights === null ? 1 : weights[edgeToArc[edge]], path)}]`,
    );
    listInto(pieces, "[", edges, "]");
    const tables = { nodes: snapshot.nodes, edges: snapshot.edges, graph: snapshot.graph };
    for (const [table, columns] of Object.entries(tables)) {
        pieces.push("|");
        const extra: ReadonlySet<string> = table === "graph" ? new Set() : also[table as keyof Skips];
        const names = [...columns.names()].filter((name) => !skip.has(name) && !extra.has(name)).sort(); // eslint-disable-line sonarjs/no-alphabetical-sort -- code-unit order, the same in every locale, so the digest is stable
        for (const [at, name] of names.entries()) {
            const values = Array.from({ length: columns.rowCount }, (_, row) => columns.value(name, row));
            if (name === IDENTITY_COLUMNS.edgeHash) {
                mintedHashesInto(snapshot, values);
            }
            pieces.push(`${at === 0 ? "" : ";"}${table}.${name}=`);
            listInto(pieces, "[", yield* writeEach(values, (value) => canonical(value, path)), "]");
        }
    }
}

/**
 * The digest of the graph's data alone: its node and edge records, and its rows (ids, endpoints,
 * weights and columns). Equal for two loads of the same data, whatever else the project holds, so
 * a run can tell that the numbers it was computed from have changed under it.
 *
 * Memoized per `graph` slice, which is replaced, never edited, when data moves. The snapshot is
 * read only on a miss: a layout replaces it every frame (positions are lane columns, which the
 * digest leaves out), so keying on it re-hashed the whole graph on every frame of a layout.
 * @param graph - The `graph` slice.
 * @param readSnapshot - Reads the snapshot of its rows.
 * @returns The digest.
 */
export function dataDigest(graph: ProjectState["graph"], readSnapshot: () => GraphSnapshot): string {
    return finish(dataDigestInSlices(graph, readSnapshot));
}

/**
 * {@link dataDigest}, made a slice at a time: it pauses (`yield`) between slices of a few thousand
 * entries, so a caller can hand the thread back between them. A pass over a graph of 100k nodes is
 * about half a second, too long to hold the page in one piece. Memoized as `dataDigest` is.
 * @param graph - The `graph` slice.
 * @param readSnapshot - Reads the snapshot of its rows, once, at the start.
 * @yields Between slices of entries.
 * @returns The digest.
 */
export function* dataDigestInSlices(graph: ProjectState["graph"], readSnapshot: () => GraphSnapshot): Slices<string> {
    const held = dataDigests.get(graph);
    if (held !== undefined) {
        return held;
    }

    digestCounters.dataBuilds++;
    const snapshot = readSnapshot();
    const path = new WeakSet();
    const computed = resultColumnsOf(graph);
    // The text `canonical({ nodes, edges })` writes for the slice, in pieces. Edge records by value:
    // the element assigns an edge id per load, so a reload of the same file names the same edges afresh.
    const edges = (yield* writeEach(graph.edges.values(), (edge) =>
        canonical(without(edge, computed.edges), path),
    )).sort(); // eslint-disable-line sonarjs/no-alphabetical-sort -- code-unit order, the same in every locale, so the digest is stable
    const pieces: string[] = ['graph={"edges":'];
    listInto(pieces, "[", yield* writeEach(edges, (edge) => JSON.stringify(edge)), "]");
    pieces.push(',"nodes":');
    const nodes = yield* writeEach(
        graph.nodes,
        ([id, node]) => `${canonical(id, path)}:${canonical(without(node, computed.nodes), path)}`,
    );
    nodes.sort((a, b) => (a < b ? -1 : Number(a > b)));
    listInto(pieces, "Map{", nodes, "}");
    pieces.push("}\nrows=");
    yield* rowsInto(pieces, snapshot, path, NOT_DATA, computed);
    pieces.push(buildsOf(graph));

    const hasher = new DigestHasher();
    for (const piece of pieces) {
        hasher.update(piece);
        if (piece.length > SLICE) {
            yield;
        }
    }
    const digest = hasher.digest();
    dataDigests.set(graph, digest);
    digestCounters.dataMade++;

    return digest;
}

/**
 * Read the hash of every session edge a "batched" freeze marked deferred as the hash it is
 * computed to on first read, so the digest is the one the "objects" path, which hashes at the
 * freeze, gives for the same graph.
 * @param snapshot - The snapshot.
 * @param values - The edge hash column's values by row, filled in place.
 */
function mintedHashesInto(snapshot: GraphSnapshot, values: unknown[]): void {
    const counter = snapshot.edges.typed(EDGE_ID_COLUMN, "u32");
    const deferred = snapshot.edges.get(DEFERRED_HASH_COLUMN) ?? null;
    if (deferred === null || counter === null) {
        return;
    }

    const { edgeHash } = identityColumnsOf(snapshot);
    for (let row = 0; row < values.length; row++) {
        if (deferred.isSet(row) && counter.isSet(row)) {
            values[row] = edgeHash.subarray(2 * row, 2 * row + 2);
        }
    }
}

/**
 * The canonical text of a snapshot's rows: row order is meaningful here, so nothing is sorted
 * except the column names.
 * @param snapshot - The snapshot.
 * @param path - The cycle guard of the digest being written.
 * @param skip - The columns left out.
 * @returns Its text.
 */
function rowsDigest(snapshot: GraphSnapshot, path: WeakSet<object>, skip: ReadonlySet<string>): string {
    const pieces: string[] = [];
    finish(rowsInto(pieces, snapshot, path, skip));

    return pieces.join("");
}
