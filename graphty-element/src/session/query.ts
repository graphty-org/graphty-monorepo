/**
 * @file The session's one query engine: `{ where }` predicates and text search.
 *
 * A scope, a selection, a visibility filter and an edge filter all accept an expression, and a
 * selection also accepts typed text. Every one of them reaches THIS object, and this object
 * evaluates an expression with the compiler the style layers use (`./styles/predicate`) over the
 * selector source the style layers read (`./styles/sources`). That is the point of it: a layer
 * selector and a scope with the same text match the same elements, because they are the same
 * code reading the same values. A second evaluator would drift from the first in exactly the
 * places nobody tests -- JMESPath truthiness, a column default, an edge's endpoints.
 *
 * A path nothing answers matches nothing and is REPORTED through `unresolvedPathsOf`, never
 * swallowed: "0 matched" and "you misspelled the attribute" must not look the same. The same holds
 * per kind: `data.phone == \`null\`` is about nodes, so when no edge can carry the column no edge
 * matches, though every edge lacks the value. A layer's own selector is compiled for one kind and
 * does not pass through here.
 *
 * Nothing here reaches Babylon.js, Lit or the DOM.
 */

import type { GraphSnapshot } from "@graphty/graph-format";

import type { EdgeId, NodeId, Path, Query, ScopeInput } from "../catalog/types";
import { RevisionCache } from "./revision";
import type { SelectionMatch, SelectionSearchHit, SelectionTextMode } from "./selection";
import { searchOf, type SelectionTarget } from "./selection/targets";
import {
    columnsFor,
    compileExpressionPredicate,
    compileExpressionValue,
    rulePath,
    type SelectorSource,
    type SelectorTarget,
} from "./styles/predicate";
import { isPlainText, matchText, normalizeText, textMatcher } from "./text";
import type {
    FindAtLeastRow,
    FindContainsRow,
    FindEnd,
    FindHit,
    FindKind,
    FindNamedRow,
    FindResult,
    FindValueRow,
    RecordMatch,
    RecordMatchRank,
} from "./types";

/** Everything the engine reads. */
interface QueryEngineParts {
    /**
     * The snapshot the dense indices address, read on every query.
     * @returns The snapshot as it stands now.
     */
    readonly snapshot: () => GraphSnapshot;
    /**
     * The input revision: the find index is rebuilt when it moves.
     * @returns Any value; a change means the data changed.
     */
    readonly revision: () => unknown;
    /** Where values are read: the same source the style layers read. */
    readonly elements: Required<Pick<SelectorSource, "edgeIdOf" | "nodeIdOf">> & SelectorSource;
    /**
     * Whether this session answers a path for one kind of element. Absent, no path is reported.
     * @param path - The path as the query spelled it.
     * @param target - Which kind of element.
     * @returns True when something in the session answers it.
     */
    readonly answers?: (path: Path, target: SelectorTarget) => boolean;
    /**
     * The node attribute paths a text search reads, beside the id.
     * @returns The paths, such as `data.label`.
     */
    readonly searchPaths: () => readonly Path[];
    /**
     * The edge attribute paths a find reads. Absent, a find lists no edges.
     * @returns The paths, such as `data.kind`.
     */
    readonly edgeSearchPaths?: () => readonly Path[];
    /**
     * The catalog names of a searched value, which a find matches as well as its values: typing
     * "degree" finds the Connections a Degree run published.
     * @param path - The path, such as `results.degree.value`.
     * @param kind - Which kind of element carries it.
     * @returns The names, or undefined when the value has none beyond its path.
     */
    readonly wordsOf?: (
        path: Path,
        kind: FindKind,
    ) => { readonly plainName: string; readonly technicalName: string } | undefined;
    /**
     * The path that names a node, such as `data.name`, or null when only the id names one.
     * @returns The path.
     */
    readonly labelPath?: () => Path | null;
    /**
     * The node attribute path that carries the id itself, such as `data.id`: a find reads the id
     * once, as `"id"`, and lists no value row for it.
     * @returns The path, or null.
     */
    readonly idPath?: () => Path | null;
    /**
     * Whether the visibility filter or the time window leaves an element out. Absent, none is.
     * @param target - Which kind of element.
     * @param index - Its dense index.
     * @returns True when it is left out.
     */
    readonly excluded?: (target: SelectorTarget, index: number) => boolean;
}

/** The session's query engine. */
export interface QueryEngine {
    /**
     * The nodes an expression matches.
     * @param where - The expression.
     * @returns The node ids, in index order.
     */
    nodes(where: Query): NodeId[];
    /**
     * The edges an expression matches.
     * @param where - The expression.
     * @returns The edge ids, in index order.
     */
    edges(where: Query): EdgeId[];
    /**
     * Both halves an expression matches, and the paths it names that nothing answers.
     * @param where - The expression.
     * @returns The match.
     */
    select(where: Query): SelectionMatch;
    /**
     * The paths an expression names that no node and no edge in this session answers.
     * @param where - The expression.
     * @returns The unresolved paths.
     */
    unresolvedPathsOf(where: Query): readonly Path[];
    /**
     * Every path an expression reads, as its node compile sees them: what a cached answer over it
     * is keyed on.
     * @param where - The expression.
     * @returns The paths.
     */
    pathsOf(where: Query): readonly Path[];
    /**
     * The nodes a text search finds.
     * @param text - What was typed.
     * @param mode - How to match it.
     * @returns The hits, in index order.
     */
    find(text: string, mode: SelectionTextMode): SelectionSearchHit[];
    /**
     * Whether one element matches a text search, by dense index: what `find` asks of every node,
     * for nodes or edges. An edge is read by its id, its two endpoints' ids and its attribute values.
     * @param text - What was typed, its mode prefix already read.
     * @param mode - How to match it.
     * @param target - Nodes or edges.
     * @param only - The value paths to look in besides the ids, in place of every searchable path.
     *   When none of them names a column the graph holds (a graph file's `label` on a file with no
     *   label column), every searchable path is read, as without them.
     * @returns The test.
     * @throws A `GraphtyError` coded `E_BAD_COMMAND` for a regular expression that does not parse.
     */
    textTest(
        text: string,
        mode: SelectionTextMode,
        target: SelectorTarget,
        only?: readonly Path[],
    ): (index: number) => boolean;
    /**
     * Which field of one element a text search matches best, by dense index: {@link textTest}, also
     * saying where and how well. Every field is read, and the best rank wins; among equals, the id
     * first, then the paths in order.
     * @param text - What was typed, its mode prefix already read.
     * @param mode - How to match it.
     * @param target - Nodes or edges.
     * @param only - The value paths to look in besides the ids, as {@link textTest} reads them.
     * @returns The best match of each element, or undefined for one that does not match.
     * @throws A `GraphtyError` coded `E_BAD_COMMAND` for a regular expression that does not parse.
     */
    textMatch(
        text: string,
        mode: SelectionTextMode,
        target: SelectorTarget,
        only?: readonly Path[],
    ): (index: number) => RecordMatch | undefined;
    /**
     * What a find box lists: nodes and edges whose id or values contain the text, ranked, and the
     * matched values with their counts. Reads only; selects nothing.
     * @param text - What was typed.
     * @param request - The limit and the kinds.
     * @returns The hits, the value rows and the total.
     */
    search(text: string, request: SearchRequest): SearchAnswer;
    /**
     * Build the find index for this revision now, with the edge names of every joiner a find has
     * used, so the next `search` reads it rather than walking the graph. Only for the first data, or
     * when a find has run since the last prepare.
     */
    prepare(): void;
    /**
     * What an expression reads for every element of one kind, by dense index: a computed column's
     * values (`session.data.derive`). A path nothing answers reads null.
     * @param where - The expression.
     * @param target - Nodes or edges.
     * @param overlay - Values to read in place of the session's, by path and dense index: the
     *   computed columns worked out earlier in the same pass.
     * @returns One value per element, null for nothing.
     * @throws A `GraphtyError` coded `E_BAD_SELECTOR` for an expression that does not parse.
     */
    values(where: Query, target: SelectorTarget, overlay?: ReadonlyMap<Path, readonly unknown[]>): unknown[];
}

/**
 * Build the query engine over a session's selector source.
 * @param parts - The snapshot, the value source, the path directory and the searchable paths.
 * @returns The engine.
 */
export function createQueryEngine(parts: QueryEngineParts): QueryEngine {
    const { elements } = parts;
    const findIndex = new RevisionCache<FindIndex>(parts.revision);
    const indexNow = (): FindIndex =>
        findIndex.get(`${parts.labelPath?.() ?? ""}\0${parts.idPath?.() ?? ""}`, () => buildIndex(parts));
    /** The edge-name joiners finds have used, built ahead by `prepare`. */
    const joiners = new Set<string>();
    // Whether a find has run since the last `prepare`, or none has prepared yet: an edit nobody finds
    // after must not rebuild an index over every element (test/browser/single-edit-counted-work.test.ts).
    let searched = true;

    const compile = (where: Query, target: SelectorTarget): ReturnType<typeof compileExpressionPredicate> =>
        compileExpressionPredicate(where, columnsFor(elements, target));

    const matching = (test: (index: number) => boolean, target: SelectorTarget): number[] => {
        const graph = parts.snapshot();
        const count = target === "node" ? graph.nodeCount : graph.edgeCount;
        const hits: number[] = [];

        for (let index = 0; index < count; index++) {
            if (test(index)) {
                hits.push(index);
            }
        }

        return hits;
    };

    // Answered by the directory, or carried by some element: a run's field need not be declared,
    // and a rule may read a file column by its bare name ("minutes").
    const halfTest = ({ paths, test }: ReturnType<typeof compile>, target: SelectorTarget): typeof test => {
        const { answers } = parts;
        if (answers === undefined) {
            return test;
        }

        const graph = parts.snapshot();
        const count = target === "node" ? graph.nodeCount : graph.edgeCount;
        const { has } = columnsFor(elements, target);
        const carried = (path: Path): boolean => {
            for (let index = 0; index < count; index++) {
                if (has(index, path)) {
                    return true;
                }
            }

            return false;
        };

        return paths.some((path) => answers(path, target) || carried(path)) ? test : () => false;
    };

    const nodesOf = (test: (index: number) => boolean): NodeId[] =>
        matching(test, "node").map((index) => elements.nodeIdOf(index));
    const edgesOf = (test: (index: number) => boolean): EdgeId[] =>
        matching(test, "edge").map((index) => elements.edgeIdOf(index));

    const unresolvedOf = (paths: readonly Path[]): readonly Path[] => {
        const { answers } = parts;

        if (answers === undefined) {
            return [];
        }

        return Object.freeze([...new Set(paths)].filter((path) => !answers(path, "node") && !answers(path, "edge")));
    };

    const textMatch = (
        text: string,
        mode: SelectionTextMode,
        target: SelectorTarget,
        only: readonly Path[] | undefined,
        best: boolean,
    ): ((index: number) => RecordMatch | undefined) => {
        const graph = parts.snapshot();
        // A label path is a bare column name ("label") or a value path ("data.label").
        const answers = (path: Path): boolean =>
            parts.answers === undefined || parts.answers(path, target) || parts.answers(`data.${path}`, target);
        const held = only?.length === 0 || only?.some(answers) === true;
        const every = target === "node" ? parts.searchPaths : (): readonly Path[] => parts.edgeSearchPaths?.() ?? [];
        const searched = held && only !== undefined ? only : every();
        let accepts: (value: string) => boolean;
        let paths: readonly Path[] = searched;
        let readsId = true;
        let needle = text;
        let fold: ((value: string) => string) | null = null;

        const attribute = mode === "attribute" ? attributeOf(text, searched) : null;
        const lower = (value: string): string => value.toLowerCase();

        if (attribute !== null) {
            accepts = textMatcher(attribute.value, "exact", lower);
            readsId = attribute.path === "id";
            paths = readsId ? [] : [attribute.path];
            needle = attribute.value;
            fold = lower;
        } else if (mode === "exact" || mode === "regex") {
            accepts = textMatcher(text, mode, null);
        } else {
            // Substring, starts and ends with, and an attribute search whose prefix names no
            // attribute: that text is just text, so a pasted URL still finds the node that carries it.
            accepts = textMatcher(text, mode === "attribute" ? "substring" : mode, lower);
            fold = lower;
        }

        const same = fold ?? ((value: string): string => value);
        const wanted = same(needle);
        // A regular expression is a pattern, not a text a value could equal or start with.
        const rankOf = (value: string): RecordMatchRank => {
            if (mode === "regex") {
                return "contains";
            }
            const folded = same(value);
            if (folded === wanted) {
                return "exact";
            }
            return folded.startsWith(wanted) ? "starts-with" : "contains";
        };
        const order: Record<RecordMatchRank, number> = { exact: 0, "starts-with": 1, contains: 2 };
        const idFields = target === "node" ? ["id"] : ["id", "source", "target"];
        const ids =
            target === "node"
                ? (index: number): readonly unknown[] => [elements.nodeIdOf(index)]
                : (index: number): readonly unknown[] => [
                      elements.edgeIdOf(index),
                      graph.ids.idOf(graph.edgeSource(index)),
                      graph.ids.idOf(graph.edgeTarget(index)),
                  ];
        const valueAt = target === "node" ? elements.nodeValue : elements.edgeValue;

        return (index) => {
            let found: RecordMatch | undefined;
            const consider = (field: Path, value: string): boolean => {
                if (!accepts(value)) {
                    return false;
                }
                const rank = rankOf(value);
                if (found === undefined || order[rank] < order[found.rank]) {
                    found = { field, rank };
                }
                // Stop at the first hit, or, ranking, at the best rank there is.
                return !best || rank === "exact";
            };
            const idValues = readsId ? ids(index) : [];
            for (let at = 0; at < idValues.length; at++) {
                if (consider(idFields[at] ?? "id", String(idValues[at]))) {
                    return found;
                }
            }

            for (const path of paths) {
                const value = valueAt(index, path);
                if ((typeof value === "string" || typeof value === "number") && consider(path, String(value))) {
                    return found;
                }
            }

            return found;
        };
    };

    const textTest = (
        text: string,
        mode: SelectionTextMode,
        target: SelectorTarget,
        only?: readonly Path[],
    ): ((index: number) => boolean) => {
        const match = textMatch(text, mode, target, only, false);
        return (index) => match(index) !== undefined;
    };

    const find = (text: string, mode: SelectionTextMode): SelectionSearchHit[] => {
        const test = textTest(text, mode, "node");
        const hits: SelectionSearchHit[] = [];

        for (let index = 0; index < parts.snapshot().nodeCount; index++) {
            if (test(index)) {
                hits.push({ id: elements.nodeIdOf(index), kind: "node" });
            }
        }

        return hits;
    };

    const values = (
        where: Query,
        target: SelectorTarget,
        overlay?: ReadonlyMap<Path, readonly unknown[]>,
    ): unknown[] => {
        const columns = columnsFor(elements, target);
        const read =
            overlay === undefined || overlay.size === 0
                ? columns
                : {
                      ...columns,
                      value: (index: number, path: Path): unknown =>
                          overlay.has(path) ? overlay.get(path)?.[index] : columns.value(index, path),
                      has: (index: number, path: Path): boolean => {
                          const held = overlay.get(path);
                          return held === undefined ? columns.has(index, path) : (held[index] ?? null) !== null;
                      },
                  };
        const { value } = compileExpressionValue(where, read);
        const graph = parts.snapshot();
        const count = target === "node" ? graph.nodeCount : graph.edgeCount;
        return Array.from({ length: count }, (_unused, index) => value(index) ?? null);
    };

    return {
        values,
        nodes: (where) => nodesOf(halfTest(compile(where, "node"), "node")),
        edges: (where) => edgesOf(halfTest(compile(where, "edge"), "edge")),
        // One compile per target: the node compile's paths are the expression's paths.
        select: (where) => {
            const node = compile(where, "node");

            return {
                nodes: nodesOf(halfTest(node, "node")),
                edges: edgesOf(halfTest(compile(where, "edge"), "edge")),
                unresolvedPaths: unresolvedOf(node.paths),
            };
        },
        unresolvedPathsOf: (where) => unresolvedOf(compile(where, "node").paths),
        pathsOf: (where) => compile(where, "node").paths,
        find,
        textTest,
        textMatch: (text, mode, target, only) => textMatch(text, mode, target, only, true),
        search: (text, request) => {
            searched = true;
            if (request.edgeNameJoiner !== undefined) {
                joiners.add(request.edgeNameJoiner);
            }
            return search(parts, indexNow(), text, request);
        },
        prepare: () => {
            if (!searched) {
                return;
            }
            searched = false;
            const index = indexNow();
            for (const joiner of joiners) {
                edgeNameColumn(index, joiner);
            }
        },
    };
}

/** One distinct value of one column, with the elements that carry it. */
interface IndexedValue {
    /** The value as the column holds it. */
    readonly value: string | number | boolean;
    /** The value as the matcher compares it. */
    readonly norm: string;
    /** Whether only a whole match counts: true for numbers and booleans. */
    readonly wholeOnly: boolean;
    /** The dense indices of the elements carrying it, in graph order. */
    readonly members: number[];
    /** The selection target naming every member, built on first use. */
    target?: SelectionTarget;
}

/** One searched column of one kind. */
interface IndexedColumn {
    /** `"id"`, or the attribute's literal column key. */
    readonly path: Path;
    /** Whether this column names the element (its id or its label): it ranks above the rest. */
    readonly names: boolean;
    /** The value's catalog names, matched against the text; absent for the id. */
    readonly words?: { readonly plainName: string; readonly technicalName: string };
    /** Its distinct values. */
    readonly values: IndexedValue[];
}

/** One kind's half of the find index. */
interface IndexedKind {
    /** The searched columns, the id first, then `attributes()` order. */
    readonly columns: readonly IndexedColumn[];
    /** Each element's id, by dense index. */
    readonly ids: readonly (NodeId | EdgeId)[];
}

/** The find index: built once per revision, then read by every call. */
interface FindIndex {
    readonly node: IndexedKind;
    readonly edge: IndexedKind;
    /** Each node's name, by dense index. */
    readonly names: readonly string[];
    /** Each node's name, normalized when it is plain text (see `isPlainText`), else null. */
    readonly plainNames: readonly (string | null)[];
    /** Each edge's ends, as node indices: the source at twice its index, the target after it. */
    readonly ends: Uint32Array;
    /** Each joiner's edge-name column, built on first use. */
    readonly edgeNames: Map<string, IndexedColumn>;
}

/** What {@link QueryEngine.search} reads beside the text, already checked. */
export interface SearchRequest {
    /** The first hit to return. */
    readonly offset: number;
    /** The most hits to return. */
    readonly limit: number;
    /** What to list. */
    readonly kinds: ReadonlySet<FindKind>;
    /**
     * The elements in scope, or null for the whole graph. With its counts, a scope that holds
     * every element of a kind is read as the whole graph, and its member set is never built.
     */
    readonly scope: {
        readonly nodes: ReadonlySet<NodeId>;
        readonly edges: ReadonlySet<EdgeId>;
        readonly nodeCount?: number;
        readonly edgeCount?: number;
    } | null;
    /** `FindOptions.edgeNameJoiner`: absent, an edge is not found by its name. */
    readonly edgeNameJoiner?: string;
    /** The scope as the caller named it, carried on a row's `atLeast` target. */
    readonly scopeInput?: ScopeInput;
    /** `FindOptions.booleanWords`: absent, a boolean is found by "true" and "false" only. */
    readonly booleanWords?: { readonly true: string; readonly false: string };
}

/** What {@link QueryEngine.search} answers; the caller adds the window and the revision. */
export type SearchAnswer = Pick<
    FindResult,
    "records" | "total" | "totals" | "values" | "atLeast" | "contains" | "named" | "notSearchable"
>;

/** Where a match fell, in rank order within a tier. */
const MATCH_ORDER = ["whole", "word-start", "anywhere"] as const;

/** No match yet, in a rank array. */
const NO_RANK = 255;

/** How many value rows a find lists. */
const VALUE_ROWS = 3;

/**
 * Counted work, read by tests: `indexBuilds` is how many find indexes were built.
 */
export const findCounters = { indexBuilds: 0 };

/**
 * Build the find index: one walk of each kind's searched columns.
 * @param parts - What the engine reads.
 * @returns The index.
 */
function buildIndex(parts: QueryEngineParts): FindIndex {
    findCounters.indexBuilds++;
    const graph = parts.snapshot();
    const { elements } = parts;
    const labelPath = parts.labelPath?.() ?? null;
    const idPath = parts.idPath?.() ?? null;

    const column = (
        path: Path,
        names: boolean,
        count: number,
        read: (index: number) => unknown,
        kind: FindKind = "node",
        each?: (index: number, value: unknown) => void,
    ): IndexedColumn => {
        const byValue = new Map<string | number | boolean, IndexedValue>();
        for (let index = 0; index < count; index++) {
            const value = read(index);
            each?.(index, value);
            if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
                continue;
            }

            let entry = byValue.get(value);
            if (entry === undefined) {
                // An id is text the reader types, whatever its type; a number or boolean value is not.
                const wholeOnly = path !== "id" && typeof value !== "string";
                entry = { value, norm: normalizeText(String(value)), wholeOnly, members: [] };
                byValue.set(value, entry);
            }

            entry.members.push(index);
        }

        const words = path === "id" ? undefined : parts.wordsOf?.(path, kind);
        return { path, names, values: [...byValue.values()], ...(words === undefined ? {} : { words }) };
    };

    const nodeIds = Array.from({ length: graph.nodeCount }, (_, index) => elements.nodeIdOf(index));
    // A node's name is its label, else its id; the label column, when searched, is read once for both.
    const labels: unknown[] = [];
    const keepLabel = (index: number, value: unknown): void => {
        labels[index] = value;
    };
    const searched = parts.searchPaths().filter((path) => path !== idPath);
    const nodeColumns = [
        column("id", true, graph.nodeCount, (index) => nodeIds[index]),
        ...searched.map((path) =>
            column(
                path,
                path === labelPath,
                graph.nodeCount,
                (index) => elements.nodeValue(index, path),
                "node",
                path === labelPath ? keepLabel : undefined,
            ),
        ),
    ];
    const labelRead = labelPath !== null && searched.includes(labelPath);
    const labelOf = (index: number): unknown => {
        if (labelPath === null) {
            return undefined;
        }
        return labelRead ? labels[index] : elements.nodeValue(index, labelPath);
    };
    const names = nodeIds.map((id, index) => {
        const label = labelOf(index);
        return typeof label === "string" || typeof label === "number" ? String(label) : String(id);
    });
    const plainNames = names.map((name) => (name !== "" && isPlainText(name) ? name.toLowerCase() : null));
    const edgeIds = Array.from({ length: graph.edgeCount }, (_, index) => elements.edgeIdOf(index));
    // An edge's id is a counter the element assigned, which no reader typed: it is not searched.
    const edgeColumns = (parts.edgeSearchPaths?.() ?? []).map((path) =>
        column(path, false, graph.edgeCount, (index) => elements.edgeValue(index, path), "edge"),
    );
    const ends = new Uint32Array(graph.edgeCount * 2);
    for (let index = 0; index < graph.edgeCount; index++) {
        ends[index * 2] = graph.edgeSource(index);
        ends[index * 2 + 1] = graph.edgeTarget(index);
    }

    return {
        node: { columns: nodeColumns, ids: nodeIds },
        edge: { columns: edgeColumns, ids: edgeIds },
        names,
        plainNames,
        ends,
        edgeNames: new Map(),
    };
}

/**
 * The edge-name column for one joiner: each edge's source name, the joiner, its target name.
 * It names the edge, so it ranks with node names; its path is `"ends"`.
 * @param index - The index for this revision.
 * @param joiner - The text between the two names.
 * @returns The column, cached on the index.
 */
function edgeNameColumn(index: FindIndex, joiner: string): IndexedColumn {
    let column = index.edgeNames.get(joiner);
    if (column === undefined) {
        // Two plain names joined by plain text are plain, and normalizing it only lowers its
        // case: the names' own lower case is reused rather than normalizing 200,000 edge names
        // at 100k nodes (#10801).
        const plainJoiner = isPlainText(`x${joiner}x`) ? joiner.toLowerCase() : null;
        const values: IndexedValue[] = [];
        for (let at = 0; at < index.ends.length / 2; at++) {
            const source = index.ends[at * 2];
            const target = index.ends[at * 2 + 1];
            const value = `${index.names[source]}${joiner}${index.names[target]}`;
            const plainSource = index.plainNames[source];
            const plainTarget = index.plainNames[target];
            const norm =
                plainJoiner !== null && plainSource !== null && plainTarget !== null
                    ? `${plainSource}${plainJoiner}${plainTarget}`
                    : normalizeText(value);
            values.push({ value, norm, wholeOnly: false, members: [at] });
        }
        column = { path: "ends", names: true, values };
        index.edgeNames.set(joiner, column);
    }

    return column;
}

/** One matched value row before it is cut to {@link VALUE_ROWS}. */
interface MatchedRow {
    readonly kind: FindKind;
    readonly column: IndexedColumn;
    readonly entry: IndexedValue;
    readonly members: number[];
}

/** One kind's best match so far: each element's rank (NO_RANK for none) and the value it came from. */
interface BestMatch {
    readonly rank: Uint8Array;
    /**
     * The column and value of each element's best rank, by dense index. Two flat arrays, not a
     * pair per element: a one-letter find at 100k claimed 300,000 pairs per keystroke (#10801).
     */
    readonly column: IndexedColumn[];
    readonly entry: IndexedValue[];
}

/** What the typed text asks for, once its prefix is read. */
interface ParsedFind {
    /** The normalized text to match. */
    readonly wanted: string;
    /** The text to match as typed, after its prefix: what a `contains` row's rule tests. */
    readonly typed: string;
    /** Whether only a whole value counts. */
    readonly exact: boolean;
    /** The one column per kind an `<attribute>:` prefix names; absent kinds read every column. */
    readonly only: ReadonlyMap<FindKind, Path | null>;
    /** The words a boolean is found by beside "true" and "false", normalized; absent for none. */
    readonly booleanWords?: { readonly true: string; readonly false: string };
}

/**
 * Read the typed text's prefix.
 * @param index - The index for this revision.
 * @param typed - What was typed, trimmed.
 * @returns What to match, or which pattern find does not run.
 */
function parseFind(index: FindIndex, typed: string): ParsedFind | "regex" | "expression" {
    if (typed.startsWith("=")) {
        return "expression";
    }

    const parsed = searchOf(typed);
    if (parsed.mode === "regex") {
        return "regex";
    }

    // `<attribute>:` names one column per kind; a prefix neither kind holds is plain text.
    const only = new Map<FindKind, Path | null>();
    let query = parsed.text;
    if (parsed.mode === "attribute") {
        const node = attributeOf(typed, ["id", ...index.node.columns.map((c) => c.path)]);
        const edge = attributeOf(
            typed,
            index.edge.columns.map((c) => c.path),
        );
        if (node !== null || edge !== null) {
            only.set("node", node?.path ?? null);
            only.set("edge", edge?.path ?? null);
            query = (node ?? edge)?.value ?? "";
        }
    }

    return { wanted: normalizeText(query), typed: query.trim(), exact: parsed.mode === "exact", only };
}

/**
 * Match one kind's columns, recording each element's best rank and every value row.
 * @param index - The index for this revision.
 * @param kind - The kind to match.
 * @param find - What to match.
 * @param request - The scope.
 * @param rows - Where value rows are added.
 * @returns Each element's best rank and the value it came from.
 */
function matchKind(
    index: FindIndex,
    kind: FindKind,
    find: ParsedFind,
    request: SearchRequest,
    rows: MatchedRow[],
): BestMatch {
    const { ids } = index[kind];
    const columns =
        kind === "edge" && request.edgeNameJoiner !== undefined
            ? [edgeNameColumn(index, request.edgeNameJoiner), ...index.edge.columns]
            : index[kind].columns;
    const best: BestMatch = { rank: new Uint8Array(ids.length).fill(NO_RANK), column: [], entry: [] };
    if (!request.kinds.has(kind)) {
        return best;
    }

    const inScope = scopeOf(request, kind, index);
    const searched = find.only.has(kind) ? columns.filter((c) => c.path === find.only.get(kind)) : columns;
    for (const column of searched) {
        for (const entry of column.values) {
            const rank = rankOf(find, column, entry);
            if (rank === null) {
                continue;
            }
            const members = inScopeOnly(entry.members, ids, inScope);
            claim(best, members, rank, column, entry);
            if (!column.names && members.length > 0) {
                rows.push({ kind, column, entry, members });
            }
        }
    }

    return best;
}

/**
 * The scope's members of one kind.
 * @param request - The request.
 * @param kind - The kind.
 * @param index - The index for this revision: a scope holding as many of the kind as it does is
 *     the whole graph, so no member set is built or tested (#10801: a "visible" scope with every
 *     node shown built a 100,000-id set on each keystroke).
 * @returns Its members, or undefined for the whole graph.
 */
function scopeOf(request: SearchRequest, kind: FindKind, index: FindIndex): ReadonlySet<NodeId | EdgeId> | undefined {
    const { scope } = request;
    if (scope === null) {
        return undefined;
    }

    if ((kind === "node" ? scope.nodeCount : scope.edgeCount) === index[kind].ids.length) {
        return undefined;
    }

    return kind === "node" ? scope.nodes : scope.edges;
}

/**
 * How well one value matches, lower is better.
 * @param find - What to match.
 * @param column - The value's column.
 * @param entry - The value.
 * @returns The rank, or null for no match.
 */
function rankOf(find: ParsedFind, column: IndexedColumn, entry: IndexedValue): number | null {
    const words = typeof entry.value === "boolean" ? find.booleanWords : undefined;
    let where = matchText(find.wanted, entry.norm);
    if (where === null && words !== undefined) {
        where = matchText(find.wanted, entry.value ? words.true : words.false);
    }

    if (where === null) {
        return null;
    }

    if ((entry.wholeOnly || find.exact) && where !== "whole") {
        return null;
    }

    const tier = column.names ? 0 : MATCH_ORDER.length;
    return tier + MATCH_ORDER.indexOf(where);
}

/**
 * The members in scope.
 * @param members - Dense indices.
 * @param ids - Each element's id.
 * @param inScope - The scope, or undefined for all.
 * @returns The members in scope, the same array when there is no scope.
 */
function inScopeOnly(
    members: number[],
    ids: readonly (NodeId | EdgeId)[],
    inScope: ReadonlySet<NodeId | EdgeId> | undefined,
): number[] {
    return inScope === undefined ? members : members.filter((at) => inScope.has(ids[at]));
}

/**
 * Record a rank for each member that has no better one.
 * @param best - The kind's best matches.
 * @param members - The members.
 * @param rank - The rank.
 * @param column - The column it came from.
 * @param entry - The value it came from.
 */
function claim(best: BestMatch, members: number[], rank: number, column: IndexedColumn, entry: IndexedValue): void {
    for (const at of members) {
        if (rank < best.rank[at]) {
            best.rank[at] = rank;
            best.column[at] = column;
            best.entry[at] = entry;
        }
    }
}

/**
 * The find box's search over the index.
 * @param parts - What the engine reads.
 * @param index - The index for this revision.
 * @param text - What was typed.
 * @param request - The window, the kinds and the scope.
 * @returns The hits, the value rows and the total.
 */
function search(parts: QueryEngineParts, index: FindIndex, text: string, request: SearchRequest): SearchAnswer {
    const nothing = { records: [], total: 0, totals: { node: 0, edge: 0 }, values: [] };
    const parsed = parseFind(index, text.trim());
    if (typeof parsed === "string") {
        return { ...nothing, notSearchable: parsed };
    }
    const words = request.booleanWords;
    const find: ParsedFind =
        words === undefined
            ? parsed
            : { ...parsed, booleanWords: { true: normalizeText(words.true), false: normalizeText(words.false) } };

    if (find.wanted === "") {
        return nothing;
    }

    const rows: MatchedRow[] = [];
    const best = {
        node: matchKind(index, "node", find, request, rows),
        edge: matchKind(index, "edge", find, request, rows),
    };

    const { records, totals } = rankedHits(parts, index, best, request);
    // Two rows holding the same elements are one offer: the first, the commonest, is kept.
    const offered: Offered = new Map();
    const values = commonestOffers(rows, offered);

    const atLeast = atLeastRows(index, text.trim(), request);
    const contains = find.exact ? [] : containsRows(index, find, request, offered);
    const named = namedRows(index, find, request);
    return {
        records,
        total: totals.node + totals.edge,
        totals,
        values: values.map((row) => valueRowOf(index, row, request)),
        ...(atLeast.length > 0 ? { atLeast } : {}),
        ...(contains.length > 0 ? { contains } : {}),
        ...(named.length > 0 ? { named } : {}),
    };
}

/**
 * The window of hits in rank order -- rank first, then nodes before edges, then graph order --
 * and how many of each kind matched. Ranks are a handful of small numbers, so the hits are read
 * rank by rank in one pass each rather than sorted: a one-letter find at 100k sorted 300,000
 * keys per keystroke (#10801).
 * @param parts - What the engine reads.
 * @param index - The index for this revision.
 * @param best - Each kind's best matches.
 * @param request - The window.
 * @returns The window's hits and the totals.
 */
function rankedHits(
    parts: QueryEngineParts,
    index: FindIndex,
    best: Record<FindKind, BestMatch>,
    request: SearchRequest,
): { records: FindHit[]; totals: { node: number; edge: number } } {
    const counts = { node: rankCounts(best.node.rank), edge: rankCounts(best.edge.rank) };
    const records: FindHit[] = [];
    const end = request.offset + request.limit;
    let seen = 0;
    for (let rank = 0; rank < NO_RANK && seen < end; rank++) {
        for (const kind of ["node", "edge"] as const) {
            const held = counts[kind][rank];
            // A bucket wholly before the window is counted, not read.
            if (held === 0 || seen + held <= request.offset) {
                seen += held;
                continue;
            }
            for (const at of holding(best[kind].rank, rank, end - seen)) {
                if (seen >= request.offset) {
                    records.push(hitOf(parts, index, best[kind], kind, at));
                }
                seen++;
            }
        }
    }

    const total = (ranks: number[]): number => ranks.reduce((sum, each) => sum + each, 0);
    return { records, totals: { node: total(counts.node), edge: total(counts.edge) } };
}

/**
 * How many elements hold each rank.
 * @param ranks - Each element's rank, NO_RANK for none.
 * @returns The count per rank, NO_RANK left out.
 */
function rankCounts(ranks: Uint8Array): number[] {
    const counts = new Array<number>(NO_RANK).fill(0);
    for (const rank of ranks) {
        if (rank !== NO_RANK) {
            counts[rank]++;
        }
    }

    return counts;
}

/**
 * The first elements holding one rank, in graph order.
 * @param ranks - Each element's rank.
 * @param rank - The rank.
 * @param most - How many to return at most.
 * @returns Their dense indices.
 */
function holding(ranks: Uint8Array, rank: number, most: number): number[] {
    const found: number[] = [];
    for (let at = 0; at < ranks.length && found.length < most; at++) {
        if (ranks[at] === rank) {
            found.push(at);
        }
    }

    return found;
}

/**
 * The value rows a find lists: the commonest first, ties in the order they were matched, no two
 * holding the same elements, at most {@link VALUE_ROWS}. Picked one at a time rather than by
 * sorting and offering every row: a one-letter find over a column of 100,000 distinct names
 * matched 100,000 rows, and keying each as an offer took 200 ms of a keystroke (#10801).
 * @param rows - Every matched row.
 * @param offered - The sets offered so far; the listed rows' sets are added.
 * @returns The rows to list.
 */
function commonestOffers(rows: readonly MatchedRow[], offered: Offered): MatchedRow[] {
    const listed: MatchedRow[] = [];
    const passed = new Uint8Array(rows.length);
    while (listed.length < VALUE_ROWS) {
        let next = -1;
        for (let at = 0; at < rows.length; at++) {
            if (passed[at] === 0 && (next < 0 || rows[at].members.length > rows[next].members.length)) {
                next = at;
            }
        }
        if (next < 0) {
            break;
        }
        passed[next] = 1;
        const row = rows[next];
        if (firstOffer(offered, row.kind, row.members)) {
            listed.push(row);
        }
    }

    return listed;
}

/** The sets of elements offered so far, by a short key; the sets under one key are compared whole. */
type Offered = Map<string, (readonly number[])[]>;

/**
 * Whether a set of elements is offered for the first time, recording it.
 * @param offered - The sets offered so far.
 * @param kind - The elements' kind.
 * @param members - Their dense indices, ascending.
 * @returns True the first time a kind's set is seen.
 */
function firstOffer(offered: Offered, kind: FindKind, members: readonly number[]): boolean {
    // A key of numbers, not of the whole set: joining a 100,000-member set into a string took
    // 70 ms of a keystroke (#10801). Sets sharing a key are compared member by member.
    let sum = 0;
    for (const at of members) {
        sum = (sum + at) % 2147483647;
    }
    const key = `${kind}:${String(members.length)}:${String(members[0])}:${String(members.at(-1))}:${String(sum)}`;
    const seen = offered.get(key);
    if (seen === undefined) {
        offered.set(key, [members]);
        return true;
    }

    if (seen.some((other) => other.every((at, i) => at === members[i]))) {
        return false;
    }

    seen.push(members);
    return true;
}

/**
 * The values whose catalog name the text matched ("degree" finds Connections), in column order,
 * each number carrying the elements at or above the value its top quarter reaches.
 * @param index - The index for this revision.
 * @param find - What was typed, read.
 * @param request - The kinds and the scope.
 * @returns At most {@link VALUE_ROWS} rows.
 */
function namedRows(index: FindIndex, find: ParsedFind, request: SearchRequest): FindNamedRow[] {
    const rows: FindNamedRow[] = [];
    for (const kind of ["node", "edge"] as const) {
        if (!request.kinds.has(kind)) {
            continue;
        }

        for (const column of index[kind].columns) {
            const { words } = column;
            if (
                rows.length === VALUE_ROWS ||
                words === undefined ||
                (find.only.has(kind) && column.path !== find.only.get(kind)) ||
                (matchText(find.wanted, normalizeText(words.plainName)) === null &&
                    matchText(find.wanted, normalizeText(words.technicalName)) === null)
            ) {
                continue;
            }

            const cut = topQuarterOf(column.values);
            rows.push({
                kind,
                path: column.path,
                plainName: words.plainName,
                technicalName: words.technicalName,
                ...(cut === undefined
                    ? {}
                    : { atLeast: { value: cut, ...atLeastOf(index, column.path, cut, request) } }),
            });
        }
    }

    return rows;
}

/**
 * The value the top quarter of a number column's elements reach: the largest value at or above
 * which a quarter of the elements or more carry.
 * @param values - The column's distinct values.
 * @returns The value, or undefined when the column holds anything but numbers.
 */
function topQuarterOf(values: readonly IndexedValue[]): number | undefined {
    if (values.length === 0 || values.some((entry) => typeof entry.value !== "number")) {
        return undefined;
    }

    const descending = [...values].sort((a, b) => (b.value as number) - (a.value as number));
    const total = values.reduce((sum, entry) => sum + entry.members.length, 0);
    let seen = 0;
    for (const entry of descending) {
        seen += entry.members.length;
        if (seen * 4 >= total) {
            return entry.value as number;
        }
    }

    return undefined;
}

/**
 * The "contains" rows: one per searched column where the text matched, with every element in
 * scope whose value there contains it, most elements first. A column holding numbers or yes-or-no
 * values is left out: find matches those only whole, and a "contains" rule would not.
 * @param index - The index for this revision.
 * @param find - What was typed, read.
 * @param request - The kinds and the scope.
 * @param offered - The sets the value rows already offer; a row holding one of them is left out.
 * @returns At most {@link VALUE_ROWS} rows, no two holding the same elements.
 */
function containsRows(index: FindIndex, find: ParsedFind, request: SearchRequest, offered: Offered): FindContainsRow[] {
    const rows: (FindContainsRow & { readonly members: number[] })[] = [];
    for (const kind of ["node", "edge"] as const) {
        if (!request.kinds.has(kind)) {
            continue;
        }

        const { ids } = index[kind];
        const inScope = scopeOf(request, kind, index);
        const only = find.only.get(kind);
        for (const column of index[kind].columns) {
            if ((find.only.has(kind) && column.path !== only) || column.values.some((entry) => entry.wholeOnly)) {
                continue;
            }

            const members = containedMembers(column, find.wanted, ids, inScope);
            if (members.length === 0) {
                continue;
            }

            const named = members.map((at) => ids[at]);
            rows.push({
                members,
                kind,
                path: column.path,
                text: find.typed,
                count: members.length,
                target: kind === "node" ? { nodes: named } : { edges: named.map(String) },
                rule: { kind: "text", reads: column.path, mode: "substring", text: find.typed },
            });
        }
    }

    // Most elements first; between equals the node id last, so a column with a name is the one kept.
    rows.sort((a, b) => b.count - a.count || Number(a.path === "id") - Number(b.path === "id"));
    return rows
        .filter((row) => firstOffer(offered, row.kind, row.members))
        .slice(0, VALUE_ROWS)
        .map(({ members: _members, ...row }) => row);
}

/**
 * The elements in scope whose value in one column contains the text, ascending. Marked in one
 * array and read back in order rather than gathered and sorted: a one-letter find over a 100k
 * name column sorted 100,000 members per keystroke (#10801).
 * @param column - The column.
 * @param wanted - The normalized text.
 * @param ids - Each element's id.
 * @param inScope - The scope, or undefined for all.
 * @returns Their dense indices, ascending.
 */
function containedMembers(
    column: IndexedColumn,
    wanted: string,
    ids: readonly (NodeId | EdgeId)[],
    inScope: ReadonlySet<NodeId | EdgeId> | undefined,
): number[] {
    const matched = column.values.filter((entry) => matchText(wanted, entry.norm) !== null);
    if (matched.length === 1) {
        // One value's members are already ascending.
        return inScopeOnly(matched[0].members, ids, inScope);
    }

    const marked = new Uint8Array(ids.length);
    for (const entry of matched) {
        for (const at of entry.members) {
            marked[at] = 1;
        }
    }
    const members: number[] = [];
    for (let at = 0; at < marked.length; at++) {
        if (marked[at] === 1 && (inScope === undefined || inScope.has(ids[at]))) {
            members.push(at);
        }
    }

    return members;
}

/**
 * The "or more" rows for a typed number: one per number column whose lowest and highest values
 * enclose it when it is not itself a value there, in column order, nodes first.
 * @param index - The index for this revision.
 * @param typed - What was typed, trimmed.
 * @param request - The kinds and the scope.
 * @returns At most {@link VALUE_ROWS} rows; none when the text is not a whole number.
 */
function atLeastRows(index: FindIndex, typed: string, request: SearchRequest): FindAtLeastRow[] {
    // Digits, signs and points only, then a finite number: "1e3", "0x10" and "1.2.3" are not.
    const value = Number(typed);
    if (!/^[-+.\d]+$/.test(typed) || !Number.isFinite(value)) {
        return [];
    }

    const rows: FindAtLeastRow[] = [];
    const seen = new Set<Path>();
    for (const kind of ["node", "edge"] as const) {
        if (!request.kinds.has(kind)) {
            continue;
        }

        for (const column of index[kind].columns) {
            if (rows.length === VALUE_ROWS || column.path === "id" || seen.has(column.path)) {
                continue;
            }

            if (!encloses(column.values, value)) {
                continue;
            }

            seen.add(column.path);
            rows.push({ kind, path: column.path, value, ...atLeastOf(index, column.path, value, request) });
        }
    }

    return rows;
}

/**
 * Whether a column holds only numbers, none of them `value`, with some below it and some above.
 * @param values - The column's distinct values.
 * @param value - The typed number.
 * @returns True when the column's range encloses `value` without holding it.
 */
function encloses(values: readonly { value: unknown }[], value: number): boolean {
    let below = false;
    let above = false;
    for (const { value: held } of values) {
        if (typeof held !== "number" || held === value) {
            return false;
        }
        below ||= held < value;
        above ||= held > value;
    }

    return below && above;
}

/**
 * One hit, read from the index.
 * @param parts - What the engine reads.
 * @param index - The index for this revision.
 * @param best - The kind's best matches.
 * @param kind - The hit's kind.
 * @param at - Its dense index.
 * @returns The hit.
 */
function hitOf(parts: QueryEngineParts, index: FindIndex, best: BestMatch, kind: FindKind, at: number): FindHit {
    const column = best.column[at];
    const entry = best.entry[at];
    const id = index[kind].ids[at];
    const base = {
        match: { path: column.path, value: entry.value },
        ...(parts.excluded?.(kind, at) === true ? { excludedBy: { kind: "filter" as const } } : {}),
    };
    if (kind === "node") {
        return { kind: "node", id, name: index.names[at], ...base, target: { nodes: [id] } };
    }

    const source = index.ends[at * 2];
    const target = index.ends[at * 2 + 1];
    const end = (node: number): FindEnd => ({ id: index.node.ids[node], name: index.names[node] });
    return {
        kind: "edge",
        id: String(id),
        ends: { source: end(source), target: end(target) },
        ...base,
        target: { edges: [String(id)] },
    };
}

/**
 * One value row, its target naming exactly the members in scope.
 * @param index - The index for this revision.
 * @param row - The matched row.
 * @param request - The scope.
 * @returns The value row.
 */
function valueRowOf(index: FindIndex, row: MatchedRow, request: SearchRequest): FindValueRow {
    const { kind, column, entry, members } = row;
    // ponytail: a value many elements carry makes a long id list; a where-target limited to
    // one kind replaces it when the target grammar can say "nodes only".
    const named = (): SelectionTarget => {
        const ids = members.map((at) => index[kind].ids[at]);
        return kind === "node" ? { nodes: ids } : { edges: ids.map(String) };
    };
    // The whole graph's row is cached on the entry; a scoped row is built each time.
    const whole = members === entry.members;
    const target = whole ? (entry.target ?? named()) : named();
    if (whole) {
        entry.target = target;
    }

    const rule = {
        kind: "text" as const,
        reads: column.path,
        mode: "exact" as const,
        text: String(entry.value),
        caseSensitive: true,
    };
    const exact = { kind, path: column.path, value: entry.value, count: members.length, target, rule };
    return typeof entry.value === "number" && Number.isFinite(entry.value)
        ? { ...exact, atLeast: atLeastOf(index, column.path, entry.value, request) }
        : exact;
}

/**
 * The "or more" answer for a number: the rule `<column> >= value` and how many it selects. The
 * rule reads both kinds, so both kinds' columns of that path are counted, in scope.
 * @param index - The index for this revision.
 * @param path - The column key.
 * @param value - The number.
 * @param request - The scope.
 * @returns The count and the rule's target.
 */
function atLeastOf(
    index: FindIndex,
    path: Path,
    value: number,
    request: SearchRequest,
): NonNullable<FindValueRow["atLeast"]> {
    let count = 0;
    for (const kind of ["node", "edge"] as const) {
        const inScope = scopeOf(request, kind, index);
        for (const entry of index[kind].columns.find((c) => c.path === path)?.values ?? []) {
            if (typeof entry.value === "number" && entry.value >= value) {
                count += inScopeOnly(entry.members, index[kind].ids, inScope).length;
            }
        }
    }

    const text = `=${rulePath(path)} >= \`${JSON.stringify(value)}\``;
    return {
        count,
        target: request.scopeInput === undefined ? { text } : { text, scope: request.scopeInput },
    };
}

/**
 * Split `key:value` into the path it names and the value wanted.
 * @param text - What was typed.
 * @param searched - The node attribute paths this session holds.
 * @returns The path and the value, or null when the prefix names no attribute and no id.
 */
function attributeOf(text: string, searched: readonly Path[]): { path: Path; value: string } | null {
    const colon = text.indexOf(":");

    if (colon <= 0) {
        return null;
    }

    const key = text.slice(0, colon);
    const value = text.slice(colon + 1);

    if (key === "id") {
        return { path: "id", value };
    }

    const path = key.startsWith("data.") ? key : `data.${key}`;

    return searched.includes(path) ? { path, value } : null;
}
