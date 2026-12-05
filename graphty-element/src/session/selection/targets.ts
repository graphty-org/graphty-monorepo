/**
 * @file Turning a selection target into the two sets of elements it names.
 *
 * A target is the WHAT of a selection; the set operation beside it is the HOW. Keeping them apart
 * is what makes "shift-click adds the neighbors" and "alt-click removes the top twenty" the same
 * two lines of code as "click replaces this node": every target resolves to a pair of masks, and
 * every operation is set algebra between that pair and the pair the session already holds.
 *
 * EVERY TARGET RESOLVES TO A MASK, never to a list of ids. A target such as "invert" or "every
 * node the predicate matched" can name most of the graph, and materializing that as an array
 * would cost the size of the answer at a moment when the answer is about to be folded into a
 * structure that costs the size of the graph whatever happens. Ids are produced once, at the end,
 * by the caller that asked for them.
 *
 * A TARGET NAMES BOTH HALVES, and a target that names no edges names an EMPTY edge set rather
 * than "leave the edges alone". That is what keeps the operations honest: replacing the selection
 * with the neighbors of a node leaves no edges selected, and intersecting a selection with a set
 * of nodes leaves no edges selected, because in both cases that is what the set algebra says. A
 * target that meant "only touch the half I mentioned" would make `replace` and `intersect` do
 * something no set operation does, and a consumer could not predict either of them.
 *
 * WHAT DOES NOT RESOLVE IS REPORTED, NEVER SWALLOWED. A pasted id that names nothing comes back
 * on `unmatched`, and a result path that this session cannot answer comes back on
 * `unresolvedPaths`. Selecting nothing is a legitimate answer here -- a predicate that matches no
 * node is not an error -- so the reason an answer was empty has to travel with it, or "0 selected"
 * and "you misspelled the run id" look identical.
 *
 * Nothing here reaches Babylon.js, Lit or the DOM.
 */

import { type GraphSnapshot, INVALID_INDEX, maskToIndices } from "@graphty/graph-format";

import type {
    EdgeId,
    LayerId,
    NodeId,
    Path,
    Query,
    Scope,
    ScopeInput,
    SelectionDirection,
    TextMatchMode,
} from "../../catalog/types";
import { GraphtyError } from "../../errors";
import { eachAdjacentArc } from "../adjacency";
import type { NoteMembers } from "../notes/select";
import type { NoteId } from "../notes/types";
import { fieldOfResult } from "../results/ResultsApi";
import type { RankingEntry, ResultsApi, RunRef, RunResult } from "../results/types";
import { ElementMask, type MaskIdSpace } from "../scope/ElementMask";
import { resolutionBehind, type ScopeResolver } from "../scope/ScopeApi";
import type { ResultRef } from "../shared";
import { readInstant } from "../time/parse";

/** How far a neighborhood target reaches when it does not say. */
const DEFAULT_NEIGHBOR_DEPTH = 1;

/** Which way a neighborhood target walks when it does not say. */
const DEFAULT_DIRECTION = "all";

/** The frozen empty list every arm that cannot produce unmatched ids answers with. */
const EMPTY_STRINGS: readonly string[] = Object.freeze([]);

/** The frozen empty list every arm that cannot produce an unresolved path answers with. */
const EMPTY_PATHS: readonly Path[] = Object.freeze([]);

/**
 * How a text target decides whether an element matched.
 *
 * - `substring`: the id or an attribute value contains the text, ignoring case.
 * - `exact`: the id or an attribute value is the text, exactly.
 * - `regex`: the id or an attribute value matches the text as a regular expression.
 * - `starts-with`, `ends-with`: the id or an attribute value starts (ends) with the text, ignoring
 *   case.
 * - `attribute`: the text is `key:value`, and the node's `key` (or its id, for `id`) is the value,
 *   ignoring case. A key no node carries is searched as plain substring text.
 */
export type SelectionTextMode = TextMatchMode | "attribute";

export type { SelectionDirection } from "../../catalog/types";

// ---------------------------------------------------------------------------------------------
// The target grammar
// ---------------------------------------------------------------------------------------------

/** Elements named outright, by the ids a consumer already holds. */
export interface ElementIdTarget {
    /** The nodes. Ids the graph no longer holds are ignored, the way a scope ignores them. */
    readonly nodes?: readonly NodeId[];
    /** The edges, each addressed by its two endpoints joined by a colon. */
    readonly edges?: readonly EdgeId[];
}

/**
 * Everything within a few steps of some nodes.
 *
 * The seeds are IN the neighborhood: a neighborhood that excluded its own center would hide the
 * very nodes the reader is looking at, and "select around this node" would deselect it. With no
 * seeds named the current node selection is the seed set, which is what "grow the selection"
 * means.
 *
 * It names nodes and no edges. Adding the edges among them is a separate target
 * ({@link SelectionTarget} `edgesBetween`), so each target does one thing and the two compose.
 */
export interface NeighborhoodTarget {
    /** The nodes to walk out from; the current node selection when absent. */
    readonly neighborsOf?: readonly NodeId[];
    /**
     * How many steps to walk, counting the seeds as step zero: any whole number from 1. One when
     * absent. A depth past the farthest node reached simply selects everything connected.
     */
    readonly depth?: number;
    /** Which way to follow an edge. Both ways when absent. */
    readonly direction?: SelectionDirection;
    /** Follow only the edges whose time falls inside this window. Every edge when absent. */
    readonly window?: NeighborhoodWindow;
}

/**
 * A span of time an edge must fall inside to be followed by a neighborhood walk.
 *
 * Each edge's time is read from `path` the way a time column reads it: a number as it is, a
 * `Date` as its time, text as an ISO 8601 date-time (UTC when it names no zone). An edge with no
 * readable time is outside every window.
 */
export interface NeighborhoodWindow {
    /** The edge attribute holding each edge's time, such as `"data.date"`. */
    readonly path: Path;
    /** Where the window starts, inclusive: a number, or date-time text such as `"2024-01-01"`. */
    readonly from: number | string;
    /** Where the window ends, exclusive. */
    readonly to: number | string;
}

/**
 * What a selection is being asked to cover.
 *
 * Several of these read a finished run rather than recomputing anything: "the top twenty by
 * betweenness" is a ranking the run already produced, and rebuilding it here would produce a
 * second ranking that could disagree with the one on screen.
 */
export type SelectionTarget =
    | ElementIdTarget
    | NeighborhoodTarget
    /** Every element a predicate matches, narrowed to a scope when one is named. */
    | {
          /** The predicate. */
          readonly where: Query;
          /** Narrows the target to this scope; absent, the whole graph. */
          readonly scope?: ScopeInput;
      }
    /**
     * Every node a text search finds, narrowed to a scope when one is named.
     *
     * With no `mode`, the text may carry one as a prefix: `exact:`, `regex:`, or `<attribute>:`
     * (`id:a17`, `type:person`), and anything else is a case-insensitive substring search over
     * the node's id and its attribute values. See {@link SelectionTextMode}. A leading `=` makes
     * the rest an expression, exactly as `{ where }` reads it, which selects edges as well.
     */
    | {
          /** The text to search for. */
          readonly text: string;
          /** How the text is matched; absent, read from the text's prefix. */
          readonly mode?: SelectionTextMode;
          /** Narrows the target to this scope; absent, the whole graph. */
          readonly scope?: ScopeInput;
      }
    /**
     * A list of ids, which may name nodes, edges, or nothing at all: a pasted column of text, or
     * the ids the element handed out (a neighbor, a table record, a found element), numbers
     * included. An id that names nothing comes back on `unmatched`, as text.
     */
    | {
          /** The ids. */
          readonly ids: readonly NodeId[];
      }
    /** Everything a scope covers. An inline `{ define }` may name edges by session edge id. */
    | {
          /** The scope. */
          readonly scope: ScopeInput;
      }
    /**
     * The highest-ranked elements of a finished run. A tie group is taken whole and only when it
     * fits inside `n`, so this can select fewer than `n` elements, or none. See `TopRanking` in the results types.
     * With no `field`, the run's primary field is ranked.
     */
    | {
          /** The run, and how many elements to take. */
          readonly top: ResultRef & {
              /** The most elements to take. */
              readonly n: number;
          };
      }
    /** Every element of a finished run above a threshold. With no `field`, the run's primary field is read. */
    | {
          /** The run, and the value to pass. */
          readonly above: ResultRef & {
              /** The elements whose value is above this are taken. */
              readonly threshold: number;
          };
      }
    /**
     * Every element of a finished run whose value lies from `min` to `max`, both inclusive, the
     * way a `range` filter reads them. A missing bound is open. A histogram brush passes the first
     * bar's `from` and the last bar's `to`: exact for a per-value or whole-number histogram; on a
     * banded continuous field a value exactly on the last bar's upper edge comes too.
     */
    | {
          /** The run, and the bounds. */
          readonly range: ResultRef & {
              /** The lowest value taken; absent, no lower bound. */
              readonly min?: number;
              /** The highest value taken; absent, no upper bound. */
              readonly max?: number;
          };
      }
    /** The edges whose endpoints are both selected. Names no nodes. */
    | {
          /** Always `true`. */
          readonly edgesBetween: true;
      }
    /** Everything that is not selected, in both halves. */
    | {
          /** Always `true`. */
          readonly invert: true;
      }
    /**
     * What a note is about: its node, edge, set and item targets, or only the one at `target`.
     * A target not in the graph is skipped and counted in `SelectionDelta.skipped`; a `graph` or
     * `result` target names no elements.
     */
    | {
          /** The note. */
          readonly note: NoteId;
          /** The index of the one note target to take; absent, all of them. */
          readonly target?: number;
      }
    /**
     * Every element a style layer's rule matches, whether or not the layer is shown: what
     * `styles.counts(layer).matched` counts. A layer paints one kind, so this names nodes or edges.
     * @since 3.26.0
     */
    | {
          /** The style layer. */
          readonly layer: LayerId;
      }
    /**
     * Every drawn node whose center lies inside a polygon on the canvas: what a rectangle or a
     * lasso drawn over the graph covers. The points are in CSS pixels from the canvas's top-left
     * corner, the pixels `worldToScreen` returns and a pointer's `offsetX` / `offsetY` use; a
     * rectangle is its four corners. A node that is hidden, filtered out or not placed is not
     * selected; a node drawn behind another is. It names nodes and no edges, as a neighborhood
     * does. A session that draws nothing refuses it with `E_UNSUPPORTED`.
     * @since 3.48.0
     */
    | {
          /** The region on the canvas. */
          readonly region: {
              /** The polygon's corners, in order. */
              readonly polygon: readonly {
                  /** CSS pixels from the canvas's left side. */
                  readonly x: number;
                  /** CSS pixels from the canvas's top. */
                  readonly y: number;
              }[];
          };
      };

/** A point on the canvas, in CSS pixels from its top-left corner. */
type RegionPoint = Extract<SelectionTarget, { region: unknown }>["region"]["polygon"][number];

// ---------------------------------------------------------------------------------------------
// What the resolver reads
// ---------------------------------------------------------------------------------------------

/** One element a text search found. */
export interface SelectionSearchHit {
    /** The element's id. */
    readonly id: NodeId | EdgeId;
    /** Which half of the graph it belongs to, because a node and an edge can share a name. */
    readonly kind: "node" | "edge";
}

/**
 * What a predicate matched, and what it could not answer.
 *
 * It carries both halves, unlike the matcher a scope reads: a scope's edges are induced from its
 * nodes, so a scope has no use for an edge answer, while a selection can hold an edge whose
 * endpoints are not selected and an edge predicate is an ordinary thing to write.
 */
export interface SelectionMatch {
    /** The node ids that matched. */
    readonly nodes?: Iterable<NodeId>;
    /** The edge ids that matched. */
    readonly edges?: Iterable<EdgeId>;
    /**
     * The paths the predicate named that nothing in this session answers.
     *
     * A predicate over `results.betwenness.value` parses perfectly and matches nothing, which
     * reads exactly like a correct answer of zero. Reporting the path is what turns that into a
     * sentence a person can act on.
     */
    readonly unresolvedPaths?: readonly Path[];
}

/**
 * Everything one target resolution reads.
 *
 * Each optional capability that is absent is a REFUSAL rather than an empty answer: a selection
 * that quietly covered nothing because the session has no query engine is indistinguishable from
 * a predicate that genuinely matched nothing, and a consumer cannot tell those apart afterwards.
 */
export interface TargetContext {
    /** The snapshot every target resolves against. */
    readonly graph: GraphSnapshot;
    /** The node identity space, one object for the life of the snapshot. */
    readonly nodeSpace: MaskIdSpace<NodeId>;
    /** The edge identity space, one object for the life of the snapshot. */
    readonly edgeSpace: MaskIdSpace<EdgeId>;
    /** The nodes selected right now, which several targets are relative to. */
    readonly selectedNodes: ElementMask<NodeId>;
    /** The edges selected right now. */
    readonly selectedEdges: ElementMask<EdgeId>;
    /** Resolves a scope. Absent refuses a `scope` target. */
    readonly scope?: ScopeResolver;
    /**
     * The scope a `where` or `text` target that names none is narrowed to: what is shown while the
     * session's working graph is on. Absent, or answering undefined, the whole graph.
     * @returns The scope, or undefined for the whole graph.
     */
    readonly defaultScope?: () => ScopeInput | undefined;
    /**
     * What the visibility filter keeps, one byte per row of `graph` (null for a half it keeps
     * whole), while a filter drops what it hides from the selection (the working graph, owner
     * decision B): every target is narrowed to it, so no target selects a node a filter hides. A
     * node the time window alone hides is kept. Absent, or answering null, nothing is narrowed.
     * @returns The bytes, or null.
     */
    readonly filterKeeps?: () => { readonly nodes: Uint8Array | null; readonly edges: Uint8Array | null } | null;
    /** Reads finished runs. Absent refuses a `top`, `above` or `range` target. */
    readonly results?: ResultsApi;
    /**
     * Evaluates a predicate. Absent refuses a `where` target.
     * @param where - The predicate.
     * @returns What it matched, and what it could not answer.
     */
    readonly match?: (where: Query) => SelectionMatch;
    /**
     * Searches text. Absent refuses a `text` target.
     * @param text - What was typed.
     * @param mode - How to match it.
     * @returns The elements found.
     */
    readonly find?: (text: string, mode: SelectionTextMode) => Iterable<SelectionSearchHit>;
    /**
     * What a note's targets select. Absent refuses a `note` target.
     * @param id - The note.
     * @param target - One target's position, or undefined for every target.
     * @returns The rows, the scopes and the skipped count.
     */
    readonly note?: (id: NoteId, target: number | undefined) => NoteMembers;
    /**
     * What a style layer's rule matches. Absent refuses a `layer` target.
     * @param id - The layer.
     * @returns The elements it matches.
     */
    readonly layer?: (id: LayerId) => SelectionMatch;
    /**
     * The drawn nodes inside a polygon on the canvas. Absent refuses a `region` target.
     * @param polygon - At least three points, in CSS pixels.
     * @returns Their ids.
     */
    readonly region?: (polygon: readonly RegionPoint[]) => Iterable<NodeId>;
    /**
     * The value an edge carries at a path. Absent refuses a neighborhood `window`.
     * @param edge - The edge's row.
     * @param path - The path, such as `"data.date"`.
     * @returns The value, or undefined when the edge carries none.
     */
    readonly edgeValue?: (edge: number, path: Path) => unknown;
}

/** The elements one target named. */
export interface TargetMembers {
    /** The nodes, as a mask over the context's node space. */
    readonly nodes: ElementMask<NodeId>;
    /** The edges, as a mask over the context's edge space. */
    readonly edges: ElementMask<EdgeId>;
    /** The pasted ids that named nothing in this graph. */
    readonly unmatched: readonly string[];
    /** The paths this session cannot answer. */
    readonly unresolvedPaths: readonly Path[];
    /** A note target's targets that are not in the graph. Absent for every other target. */
    readonly skipped?: number;
}

// ---------------------------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------------------------

/**
 * The refusal a target this session cannot honor gets, naming what would honor it.
 * @param what - The target, in the words a caller would recognize.
 * @param needs - The capability whose absence is the reason.
 * @returns The error to throw.
 */
function unsupported(what: string, needs: string): GraphtyError {
    return new GraphtyError({
        code: "E_UNSUPPORTED",
        message:
            `This session cannot select by ${what}, because ${needs} is not attached to it. ` +
            "Selecting nothing instead would be indistinguishable from a search that found nothing.",
        source: "run",
        details: { target: what, needs },
    });
}

/**
 * The refusal a value that is not a target at all gets.
 * @param target - What was passed.
 * @returns The error to throw.
 */
function notATarget(target: unknown): GraphtyError {
    return new GraphtyError({
        code: "E_BAD_COMMAND",
        message:
            "A selection target is { nodes, edges }, { where }, { text }, { ids }, { scope }, " +
            "{ neighborsOf }, { top }, { above }, { range }, { note }, { layer }, { region }, { edgesBetween: true } or { invert: true }.",
        source: "run",
        details: { target },
    });
}

/**
 * The refusal a well-named option with an impossible value gets.
 * @param option - The option's name.
 * @param value - What was passed.
 * @param expected - What would have been accepted, in plain words.
 * @returns The error to throw.
 */
function badOption(option: string, value: unknown, expected: string): GraphtyError {
    return new GraphtyError({
        code: "E_OPTION_RANGE",
        message: `A selection's ${option} is ${expected}, not ${String(value)}.`,
        source: "run",
        details: { option, value },
    });
}

// ---------------------------------------------------------------------------------------------
// Filling masks
// ---------------------------------------------------------------------------------------------

/**
 * Put every id a producer named into a mask, ignoring the ones the graph no longer holds.
 *
 * Silently, and for the same reason a scope ignores them: a saved list, a pasted column and a
 * run that finished before a node was deleted all outlive some of their members, and refusing
 * the whole call because one element left would make every one of those unusable.
 * @param mask - The mask to fill.
 * @param ids - The ids to put in it.
 */
function addIds<TId>(mask: ElementMask<TId>, ids: Iterable<TId>): void {
    for (const id of ids) {
        const index = mask.indexOf(id);

        if (index !== INVALID_INDEX) {
            mask.add(index);
        }
    }
}

/**
 * Keep only the members a scope covers, when a target names one.
 * @param context - What the resolution reads.
 * @param scope - The scope, or undefined for the whole graph.
 * @param nodes - The node mask to narrow.
 * @param edges - The edge mask to narrow.
 * @throws A `GraphtyError` coded `E_UNSUPPORTED` when no scope resolver is attached.
 */
function narrowToScope(
    context: TargetContext,
    scope: ScopeInput | undefined,
    nodes: ElementMask<NodeId>,
    edges: ElementMask<EdgeId>,
): void {
    if (scope === undefined) {
        return;
    }

    if (context.scope === undefined) {
        throw unsupported("a scope", "a scope resolver");
    }

    const resolved = context.scope.resolveNow(admitted(context.scope, scope));
    const inScope = emptyMasks(context);
    addIds(inScope.nodes, resolved.nodes);
    addIds(inScope.edges, resolved.edges);
    nodes.intersect(inScope.nodes);
    edges.intersect(inScope.edges);
}

/**
 * The nodes and edges a scope holds, as masks over the context's graph.
 * @param context - What the resolution reads.
 * @param scope - The scope, or undefined for the whole graph.
 * @returns The masks, or null for the whole graph.
 */
function scopeMasks(context: TargetContext, scope: ScopeInput | undefined): ScopeMasks | null {
    if (scope === undefined) {
        return null;
    }

    const { nodes, edges } = emptyMasks(context);
    nodes.fill();
    edges.fill();
    narrowToScope(context, scope, nodes, edges);
    return { nodes, edges };
}

/** The nodes and edges a scope holds. */
interface ScopeMasks {
    nodes: ElementMask<NodeId>;
    edges: ElementMask<EdgeId>;
}

/**
 * A selection target's scope as a write door takes it: session edge ids to stable members, set
 * ids checked as issued, validated.
 * @param resolver - The scope resolver.
 * @param scope - The scope as given.
 * @returns The canonical scope.
 */
function admitted(resolver: ScopeResolver, scope: ScopeInput): Scope {
    return resolver.canonical(resolver.admit(scope));
}

/**
 * Read the mode a search box's text carries as a prefix.
 *
 * `exact:` and `regex:` name a mode; any other `word:` prefix is an attribute search, which the
 * search index answers as plain text when no node carries that attribute.
 * @param text - What was typed.
 * @returns The text to search for and how.
 */
export function searchOf(text: string): { text: string; mode: SelectionTextMode } {
    const prefix = /^([A-Za-z_][\w.]*):/.exec(text);

    if (prefix === null) {
        return { text, mode: "substring" };
    }

    const [whole, word] = prefix;

    if (word === "exact" || word === "regex") {
        return { text: text.slice(whole.length), mode: word };
    }

    return { text, mode: "attribute" };
}

/**
 * An empty node mask and an empty edge mask over one snapshot.
 * @param context - What the resolution reads.
 * @returns The two masks, sized to the graph and with nothing in them.
 */
function emptyMasks(context: TargetContext): { nodes: ElementMask<NodeId>; edges: ElementMask<EdgeId> } {
    const { graph, nodeSpace, edgeSpace } = context;
    const nodes = new ElementMask<NodeId>(() => nodeSpace, Math.max(1, graph.nodeCount));
    const edges = new ElementMask<EdgeId>(() => edgeSpace, Math.max(1, graph.edgeCount));
    nodes.grow(graph.nodeCount);
    edges.grow(graph.edgeCount);

    return { nodes, edges };
}

// ---------------------------------------------------------------------------------------------
// The arms of the grammar
// ---------------------------------------------------------------------------------------------

/**
 * Tell whether a target is the neighborhood arm.
 * @param target - The target to test.
 * @returns True when it names a neighborhood.
 */
function isNeighborhood(target: SelectionTarget): target is NeighborhoodTarget {
    return "neighborsOf" in target || "depth" in target || "direction" in target || "window" in target;
}

/**
 * Tell whether a target names elements outright.
 * @param target - The target to test.
 * @returns True when it names ids.
 */
function isElementIds(target: SelectionTarget): target is ElementIdTarget {
    return "nodes" in target || "edges" in target;
}

/**
 * The reading of one pasted id: a node, an edge, or nothing.
 *
 * A pasted list comes out of a spreadsheet, a log or a chat message, so three readings are tried
 * in a fixed order and the first that names something in this graph wins. The exact text is tried
 * first every time, so an id that genuinely carries a space or that genuinely reads as a number
 * is never lost to a correction. The numeric reading exists because a node loaded under the id
 * 42 is not the node "42", and a person pasting a column of numbers means the former.
 * @param raw - The pasted id.
 * @param nodes - The node mask to fill.
 * @param edges - The edge mask to fill.
 * @returns True when the id named something.
 */
function addPastedId(raw: NodeId, nodes: ElementMask<NodeId>, edges: ElementMask<EdgeId>): boolean {
    if (typeof raw === "number") {
        // An id the element handed out as a number: that node, else the same text as typed.
        const index = nodes.indexOf(raw);
        if (index !== INVALID_INDEX) {
            nodes.add(index);

            return true;
        }

        return addPastedId(String(raw), nodes, edges);
    }

    const trimmed = raw.trim();
    const readings: NodeId[] = [raw];

    if (trimmed !== raw) {
        readings.push(trimmed);
    }

    if (trimmed !== "" && Number.isFinite(Number(trimmed))) {
        readings.push(Number(trimmed));
    }

    for (const reading of readings) {
        const index = nodes.indexOf(reading);

        if (index !== INVALID_INDEX) {
            nodes.add(index);

            return true;
        }
    }

    for (const reading of [raw, trimmed]) {
        const index = edges.indexOf(reading);

        if (index !== INVALID_INDEX) {
            edges.add(index);

            return true;
        }
    }

    return false;
}

/**
 * Check a neighborhood target's depth: a whole number of steps from 1.
 * @param depth - What was passed.
 * @returns The depth to walk.
 * @throws A `GraphtyError` coded `E_OPTION_RANGE` when it is not a whole number from 1.
 */
function neighborDepth(depth: number | undefined): number {
    if (depth === undefined) {
        return DEFAULT_NEIGHBOR_DEPTH;
    }

    if (!Number.isInteger(depth) || depth < 1) {
        throw badOption("depth", depth, "a whole number of steps from 1");
    }

    return depth;
}

/**
 * Walk out from the seeds, adding everything reached within the depth.
 *
 * The mask is the visited set as well as the answer, so a node is expanded once however many
 * paths reach it. Each step is the same adjacency walk `session.data.neighbors` reads.
 * @param nodes - The mask to fill, which already holds the seeds.
 * @param graph - The snapshot to walk.
 * @param seeds - The seed indices, already in the mask.
 * @param depth - How many steps to take.
 * @param direction - Which way to follow an edge.
 * @param follows - Whether an edge, by row, may be followed.
 * @param allowed - The nodes the walk may reach and the edges it may cross (what is shown), or null
 *   for the whole graph.
 */
function walkNeighborhood(
    nodes: ElementMask<NodeId>,
    graph: GraphSnapshot,
    seeds: readonly number[],
    depth: number,
    direction: SelectionDirection,
    follows: (edge: number) => boolean,
    allowed: ScopeMasks | null,
): void {
    let frontier = seeds;

    for (let step = 0; step < depth && frontier.length > 0; step++) {
        const next: number[] = [];

        for (const node of frontier) {
            eachAdjacentArc(graph, node, direction, (other, edge) => {
                if (
                    follows(edge) &&
                    (allowed === null || (allowed.nodes.has(other) && allowed.edges.has(edge))) &&
                    nodes.add(other)
                ) {
                    next.push(other);
                }
            });
        }

        frontier = next;
    }
}

/**
 * One bound of a neighborhood window as a number.
 * @param name - `"from"` or `"to"`, for the refusal.
 * @param bound - The bound as given.
 * @returns The number.
 * @throws A `GraphtyError` coded `E_OPTION_RANGE` when it names no instant.
 */
function windowBound(name: "from" | "to", bound: unknown): number {
    const at = typeof bound === "number" || typeof bound === "string" ? readInstant(bound, "ms").at : Number.NaN;

    if (Number.isNaN(at)) {
        throw badOption(`window.${name}`, bound, "a number or date-time text");
    }

    return at;
}

/**
 * Which edges a neighborhood walk may follow.
 * @param window - The target's window, if any.
 * @param context - What the resolution reads.
 * @returns A test by edge row.
 * @throws A `GraphtyError` coded `E_OPTION_RANGE` for a bound that names no instant or a path
 *   that is not text, `E_UNSUPPORTED` when the session reads no edge values.
 */
function edgeFilter(window: NeighborhoodWindow | undefined, context: TargetContext): (edge: number) => boolean {
    if (window === undefined) {
        return () => true;
    }

    if (typeof window.path !== "string" || window.path === "") {
        throw badOption("window.path", window.path, 'an edge attribute path such as "data.date"');
    }

    const from = windowBound("from", window.from);
    const to = windowBound("to", window.to);
    const { edgeValue } = context;

    if (edgeValue === undefined) {
        throw unsupported("a time window", "an edge value reader");
    }

    return (edge) => {
        const { at } = readInstant(edgeValue(edge, window.path), "ms");

        return at >= from && at < to;
    };
}

/**
 * The elements a neighborhood target names.
 * @param target - The target.
 * @param context - What the resolution reads.
 * @returns The two masks.
 * @throws A `GraphtyError` coded `E_OPTION_RANGE` when the depth is not a whole number from 1 or a window
 *   bound names no instant.
 */
function resolveNeighborhood(target: NeighborhoodTarget, context: TargetContext): TargetMembers {
    const { nodes, edges } = emptyMasks(context);
    const depth = neighborDepth(target.depth);
    const follows = edgeFilter(target.window, context);
    const seeds: number[] = [];
    // The walk stays inside what the default scope shows (the working graph), so it neither
    // reaches a hidden neighbor, passes through one, nor crosses an edge a filter hides.
    const allowed = scopeMasks(context, context.defaultScope?.());
    const seed = (index: number): void => {
        if ((allowed === null || allowed.nodes.has(index)) && nodes.add(index)) {
            seeds.push(index);
        }
    };

    if (target.neighborsOf === undefined) {
        for (let index = 0; index < context.selectedNodes.count; index++) {
            if (context.selectedNodes.has(index)) {
                seed(index);
            }
        }
    } else {
        for (const id of target.neighborsOf) {
            const index = nodes.indexOf(id);

            if (index !== INVALID_INDEX) {
                seed(index);
            }
        }
    }

    walkNeighborhood(nodes, context.graph, seeds, depth, target.direction ?? DEFAULT_DIRECTION, follows, allowed);

    return { nodes, edges, unmatched: EMPTY_STRINGS, unresolvedPaths: EMPTY_PATHS };
}

/**
 * Which half of the graph a run published a field on.
 * @param result - The finished result.
 * @param field - The field name, already known to be one the result publishes.
 * @param path - The published path, for the message.
 * @returns Whether the field is published per node or per edge.
 * @throws A `GraphtyError` coded `E_BAD_COMMAND` when the name is a graph-level field, which is
 *   one number for the whole graph and so names no elements to select.
 */
function elementFieldKind(result: RunResult, field: string, path: Path): "node" | "edge" {
    const descriptor = result.fields.find((candidate) => candidate.name === field);

    if (descriptor === undefined || descriptor.kind === "graph") {
        throw new GraphtyError({
            code: "E_BAD_COMMAND",
            message:
                `"${path}" is one number for the whole graph, so it names no elements to select. ` +
                "Select on a field the run published per node or per edge.",
            source: "run",
            details: { field, runId: result.runId },
        });
    }

    return descriptor.kind;
}

/**
 * The elements a run-ranking target names.
 *
 * The ranking comes from the result rather than from a walk over the values here, because the
 * result already ranked them and a second ranking computed elsewhere can disagree with the one
 * the reader is looking at -- over ties above all, where two orderings of equal values put
 * different elements in the top twenty.
 * @param context - What the resolution reads.
 * @param run - The run to read.
 * @param named - The field to rank on; the run's primary field when absent.
 * @param take - Picks the entries to select out of the run's ranking for a field, best first.
 * @returns The two masks, and the path when this session cannot answer it.
 * @throws A `GraphtyError` coded `E_UNSUPPORTED` when no results are attached.
 */
function resolveRanked(
    context: TargetContext,
    run: RunRef,
    named: string | undefined,
    take: (result: RunResult, field: string) => readonly RankingEntry[],
): TargetMembers {
    const { results } = context;

    if (results === undefined) {
        throw unsupported("a run's result", "a results registry");
    }

    const { nodes, edges } = emptyMasks(context);
    const result = results.get(run);
    const field = fieldOfResult(results, { run, ...(named === undefined ? {} : { field: named }) });

    if (result === undefined || field === undefined || !results.has(run, field)) {
        // Not a throw: a run that has not finished, and a run id read back out of a saved document
        // against a session that never started it, are both ordinary things for a consumer to
        // hold. The path travels back instead, so "0 selected" can say why it was zero.
        const path = field === undefined ? results.path(run) : results.path(run, field);
        return { nodes, edges, unmatched: EMPTY_STRINGS, unresolvedPaths: Object.freeze([path]) };
    }

    const kind = elementFieldKind(result, field, results.path(run, field));

    for (const entry of take(result, field)) {
        if (kind === "edge") {
            const index = edges.indexOf(String(entry.id));

            if (index !== INVALID_INDEX) {
                edges.add(index);
            }
        } else {
            const index = nodes.indexOf(entry.id);

            if (index !== INVALID_INDEX) {
                nodes.add(index);
            }
        }
    }

    return { nodes, edges, unmatched: EMPTY_STRINGS, unresolvedPaths: EMPTY_PATHS };
}

/**
 * The elements a note's targets name.
 * @param id - The note.
 * @param only - One target's position, or undefined for every target.
 * @param context - What the resolution reads.
 * @returns The two masks and how many targets were skipped.
 * @throws A `GraphtyError` coded `E_UNSUPPORTED` when no notes or no scope resolver are attached.
 */
function resolveNote(id: NoteId, only: number | undefined, context: TargetContext): TargetMembers {
    if (context.note === undefined) {
        throw unsupported("a note", "a notes register");
    }

    const members = context.note(id, only);
    const { nodes, edges } = emptyMasks(context);
    let { skipped } = members;
    for (const row of members.nodeRows) {
        nodes.add(row);
    }

    for (const row of members.edgeRows) {
        edges.add(row);
    }

    for (const { scope, emptyIsSkipped } of members.scopes) {
        if (context.scope === undefined) {
            throw unsupported("a note's set or item", "a scope resolver");
        }

        const resolved = context.scope.resolveNow(admitted(context.scope, scope));
        addIds(nodes, resolved.nodes);
        addIds(edges, resolved.edges);
        if (emptyIsSkipped && resolved.nodeCount === 0 && resolved.edgeCount === 0) {
            skipped++;
        }
    }

    return { nodes, edges, unmatched: EMPTY_STRINGS, unresolvedPaths: EMPTY_PATHS, skipped };
}

/**
 * The elements a predicate target names.
 * @param target - The predicate and its optional scope.
 * @param context - What the resolution reads.
 * @returns The two masks and the paths nothing answers.
 * @throws A `GraphtyError` coded `E_UNSUPPORTED` when no query engine is attached.
 */
function resolveWhere(target: Extract<SelectionTarget, { where: unknown }>, context: TargetContext): TargetMembers {
    if (context.match === undefined) {
        throw unsupported("a predicate", "a query engine");
    }

    const { nodes, edges } = emptyMasks(context);
    const matched = context.match(target.where);
    addIds(nodes, matched.nodes ?? []);
    addIds(edges, matched.edges ?? []);
    narrowToScope(context, target.scope ?? context.defaultScope?.(), nodes, edges);

    return {
        nodes,
        edges,
        unmatched: EMPTY_STRINGS,
        unresolvedPaths: Object.freeze([...(matched.unresolvedPaths ?? [])]),
    };
}

/**
 * Sets the bit of the element a search hit names, when the graph holds it.
 * @param hit - The search hit.
 * @param nodes - The node mask to add a node hit to.
 * @param edges - The edge mask to add an edge hit to.
 */
function addSearchHit(hit: SelectionSearchHit, nodes: ElementMask<NodeId>, edges: ElementMask<EdgeId>): void {
    if (hit.kind === "edge") {
        const index = edges.indexOf(String(hit.id));

        if (index !== INVALID_INDEX) {
            edges.add(index);
        }
    } else {
        const index = nodes.indexOf(hit.id);

        if (index !== INVALID_INDEX) {
            nodes.add(index);
        }
    }
}

/**
 * The elements a text search target names.
 * @param target - The text, its optional mode and its optional scope.
 * @param context - What the resolution reads.
 * @returns The two masks.
 * @throws A `GraphtyError` coded `E_UNSUPPORTED` when no search index (or, for an `=` expression,
 *   no query engine) is attached.
 */
function resolveText(target: Extract<SelectionTarget, { text: unknown }>, context: TargetContext): TargetMembers {
    // A search box's `=` prefix: the rest is an expression, so a single text field can offer
    // both without its host parsing anything.
    if (target.mode === undefined && target.text.startsWith("=")) {
        const where = target.text.slice(1);

        return resolveTarget(target.scope === undefined ? { where } : { where, scope: target.scope }, context);
    }

    if (context.find === undefined) {
        throw unsupported("a text search", "a search index");
    }

    const { nodes, edges } = emptyMasks(context);
    const search = target.mode === undefined ? searchOf(target.text) : { text: target.text, mode: target.mode };

    for (const hit of context.find(search.text, search.mode)) {
        addSearchHit(hit, nodes, edges);
    }

    narrowToScope(context, target.scope ?? context.defaultScope?.(), nodes, edges);

    return { nodes, edges, unmatched: EMPTY_STRINGS, unresolvedPaths: EMPTY_PATHS };
}

/**
 * The elements a list of pasted ids names.
 * @param ids - The pasted ids, as the caller passed them.
 * @param context - What the resolution reads.
 * @returns The two masks and the ids that named nothing.
 * @throws A `GraphtyError` coded `E_OPTION_RANGE` when an entry is neither a string nor a finite
 *   number.
 */
function resolvePastedIds(ids: readonly unknown[], context: TargetContext): TargetMembers {
    const { nodes, edges } = emptyMasks(context);
    const unmatched: string[] = [];

    for (const raw of ids) {
        if (typeof raw !== "string" && !(typeof raw === "number" && Number.isFinite(raw))) {
            throw badOption("ids entry", JSON.stringify(raw), "a string or a finite number");
        }

        if (!addPastedId(raw, nodes, edges)) {
            unmatched.push(String(raw));
        }
    }

    return { nodes, edges, unmatched: Object.freeze(unmatched), unresolvedPaths: EMPTY_PATHS };
}

/**
 * The elements a scope names.
 * @param scope - The scope.
 * @param context - What the resolution reads.
 * @returns The two masks.
 * @throws A `GraphtyError` coded `E_UNSUPPORTED` when no scope resolver is attached.
 */
function resolveScope(scope: ScopeInput, context: TargetContext): TargetMembers {
    if (context.scope === undefined) {
        throw unsupported("a scope", "a scope resolver");
    }

    const { nodes, edges } = emptyMasks(context);
    const resolved = context.scope.resolveNow(admitted(context.scope, scope));
    const behind = resolutionBehind(resolved);
    if (behind?.graph === context.graph) {
        // Resolved over this snapshot: its rows are the masks' rows, so no id is spelled out and
        // looked up again (#10801: selecting a 100,000-node component built a set of every id).
        for (const index of maskToIndices(behind.resolution.nodes, context.graph.nodeCount)) {
            nodes.add(index);
        }
        for (const index of maskToIndices(behind.resolution.edges, context.graph.edgeCount)) {
            edges.add(index);
        }
    } else {
        addIds(nodes, resolved.nodes);
        addIds(edges, resolved.edges);
    }

    return { nodes, edges, unmatched: EMPTY_STRINGS, unresolvedPaths: EMPTY_PATHS };
}

/**
 * The elements whose value in a run's field lies above a threshold.
 * @param above - The run, the optional field and the threshold.
 * @param above.run - The run to read.
 * @param above.field - The field to rank on; the run's primary field when absent.
 * @param above.threshold - The value an element must exceed.
 * @param context - What the resolution reads.
 * @returns The two masks, and the path when this session cannot answer it.
 * @throws A `GraphtyError` coded `E_OPTION_RANGE` when the threshold is not finite.
 */
function resolveAbove(
    above: { run: RunRef; field?: string; threshold: number },
    context: TargetContext,
): TargetMembers {
    const { run, threshold } = above;

    if (!Number.isFinite(threshold)) {
        throw badOption("threshold", threshold, "a finite number");
    }

    return resolveRanked(context, run, above.field, (result, field) =>
        result.ranking(field).filter((entry) => entry.value > threshold),
    );
}

/**
 * The elements whose value in a run's field lies within a range.
 * @param range - The run, the optional field and the optional bounds.
 * @param range.run - The run to read.
 * @param range.field - The field to rank on; the run's primary field when absent.
 * @param range.min - The lowest value admitted; unbounded when absent.
 * @param range.max - The highest value admitted; unbounded when absent.
 * @param context - What the resolution reads.
 * @returns The two masks, and the path when this session cannot answer it.
 * @throws A `GraphtyError` coded `E_OPTION_RANGE` when a bound is not finite or min exceeds max.
 */
function resolveRange(
    range: { run: RunRef; field?: string; min?: number; max?: number },
    context: TargetContext,
): TargetMembers {
    const { run, min, max } = range;

    for (const [option, bound] of [
        ["min", min],
        ["max", max],
    ] as const) {
        if (bound !== undefined && !Number.isFinite(bound)) {
            throw badOption(option, bound, "a finite number");
        }
    }

    const low = min ?? Number.NEGATIVE_INFINITY;
    const high = max ?? Number.POSITIVE_INFINITY;

    if (low > high) {
        throw badOption("min", min, `at most its max (${String(max)})`);
    }

    return resolveRanked(context, run, range.field, (result, field) =>
        result.ranking(field).filter((entry) => entry.value >= low && entry.value <= high),
    );
}

/**
 * The edges whose two ends are both selected.
 * @param target - The edges-between target.
 * @param context - What the resolution reads.
 * @returns The two masks, with only edges set.
 * @throws A `GraphtyError` coded `E_BAD_COMMAND` when the flag is not `true`.
 */
function resolveEdgesBetween(
    target: Extract<SelectionTarget, { edgesBetween: unknown }>,
    context: TargetContext,
): TargetMembers {
    // Read through `unknown` on purpose: the type says the flag is `true`, and a caller
    // writing plain JavaScript can still pass `false`, which means nothing and must not be
    // taken for "yes".
    const flag: unknown = target.edgesBetween;

    if (flag !== true) {
        throw notATarget(target);
    }

    const { nodes, edges } = emptyMasks(context);
    const list = context.graph.edgeList();

    for (let edge = 0; edge < context.graph.edgeCount; edge++) {
        if (context.selectedNodes.has(list.src[edge]) && context.selectedNodes.has(list.dst[edge])) {
            edges.add(edge);
        }
    }

    return { nodes, edges, unmatched: EMPTY_STRINGS, unresolvedPaths: EMPTY_PATHS };
}

/**
 * Every element the current selection does not hold.
 * @param target - The invert target.
 * @param context - What the resolution reads.
 * @returns The two masks.
 * @throws A `GraphtyError` coded `E_BAD_COMMAND` when the flag is not `true`.
 */
function resolveInvert(target: Extract<SelectionTarget, { invert: unknown }>, context: TargetContext): TargetMembers {
    const flag: unknown = target.invert;

    if (flag !== true) {
        throw notATarget(target);
    }

    const { nodes, edges } = emptyMasks(context);
    nodes.fill();
    edges.fill();
    // Everything else that the default scope shows (the working graph), never what it hides.
    narrowToScope(context, context.defaultScope?.(), nodes, edges);
    nodes.subtract(context.selectedNodes);
    edges.subtract(context.selectedEdges);

    return { nodes, edges, unmatched: EMPTY_STRINGS, unresolvedPaths: EMPTY_PATHS };
}

/**
 * The elements a node-and-edge id target names.
 * @param target - The node ids and edge ids.
 * @param context - What the resolution reads.
 * @returns The two masks.
 */
function resolveElementIds(target: ElementIdTarget, context: TargetContext): TargetMembers {
    const { nodes, edges } = emptyMasks(context);
    addIds(nodes, target.nodes ?? []);
    addIds(edges, target.edges ?? []);

    return { nodes, edges, unmatched: EMPTY_STRINGS, unresolvedPaths: EMPTY_PATHS };
}

// ---------------------------------------------------------------------------------------------
// The resolver
// ---------------------------------------------------------------------------------------------

/**
 * The elements a style layer selects.
 * @param layer - The layer.
 * @param context - What the resolution reads.
 * @returns The two masks.
 * @throws A `GraphtyError` coded `E_UNSUPPORTED` when the session has no style stack.
 */
function resolveLayer(layer: LayerId, context: TargetContext): TargetMembers {
    if (context.layer === undefined) {
        throw unsupported("a style layer", "a style stack");
    }

    const { nodes, edges } = emptyMasks(context);
    const matched = context.layer(layer);
    addIds(nodes, matched.nodes ?? []);
    addIds(edges, matched.edges ?? []);

    return { nodes, edges, unmatched: EMPTY_STRINGS, unresolvedPaths: EMPTY_PATHS };
}

/**
 * The nodes a region on the canvas covers.
 * @param polygon - The region's corners.
 * @param context - What the resolution reads.
 * @returns The two masks; the edge mask is empty.
 * @throws A `GraphtyError` coded `E_OPTION_RANGE` when the polygon has fewer than three finite
 *   points, or `E_UNSUPPORTED` when the session draws nothing.
 */
function resolveRegion(polygon: readonly RegionPoint[], context: TargetContext): TargetMembers {
    const finite = (point: RegionPoint): boolean => Number.isFinite(point.x) && Number.isFinite(point.y);
    if (!Array.isArray(polygon) || polygon.length < 3 || !polygon.every(finite)) {
        throw badOption("region.polygon", polygon, "at least three points with finite x and y");
    }

    if (context.region === undefined) {
        throw unsupported("a region", "a renderer");
    }

    const { nodes, edges } = emptyMasks(context);
    addIds(nodes, context.region(polygon));

    return { nodes, edges, unmatched: EMPTY_STRINGS, unresolvedPaths: EMPTY_PATHS };
}

/**
 * The elements one target names.
 *
 * Synchronous, because every arm either reads a structure the session already holds or walks the
 * graph once, and because the gesture that produced the target is waiting for the highlight.
 * @param target - What to select.
 * @param context - What the resolution reads.
 * @returns The two masks, the pasted ids that named nothing, and the paths nothing answers.
 * @throws A `GraphtyError` coded `E_BAD_COMMAND` when the value is not a target, `E_UNSUPPORTED`
 *   when it names a capability this session lacks, or `E_OPTION_RANGE` when one of its options is
 *   outside the permitted range.
 */
export function resolveTarget(target: SelectionTarget, context: TargetContext): TargetMembers {
    const members = resolveArm(target, context);
    const keeps = context.filterKeeps?.() ?? null;
    if (keeps !== null) {
        dropUnkept(members.nodes, keeps.nodes);
        dropUnkept(members.edges, keeps.edges);
    }

    return members;
}

/**
 * Drop from a mask every row a filter does not keep.
 * @param mask - The mask.
 * @param keeps - One byte per row, 1 where the filter keeps it; null keeps every row.
 */
function dropUnkept<TId>(mask: ElementMask<TId>, keeps: Uint8Array | null): void {
    if (keeps === null || mask.size === 0) {
        return;
    }

    const drop: number[] = [];
    mask.forEachMember((index) => {
        if (keeps[index] !== 1) {
            drop.push(index);
        }
    });
    for (const index of drop) {
        mask.delete(index);
    }
}

/**
 * The elements one target names, before any filter narrows them. See {@link resolveTarget}.
 * @param target - What to select.
 * @param context - What the resolution reads.
 * @returns The members.
 * @throws A `GraphtyError` as {@link resolveTarget} documents.
 */
function resolveArm(target: SelectionTarget, context: TargetContext): TargetMembers {
    if (typeof target !== "object" || target === null) {
        throw notATarget(target);
    }

    if ("where" in target) {
        return resolveWhere(target, context);
    }

    if ("note" in target) {
        return resolveNote(target.note, target.target, context);
    }

    if ("layer" in target) {
        return resolveLayer(target.layer, context);
    }

    if ("region" in target) {
        return resolveRegion(target.region.polygon, context);
    }

    if ("text" in target) {
        return resolveText(target, context);
    }

    if ("ids" in target) {
        return resolvePastedIds(target.ids, context);
    }

    if ("scope" in target) {
        return resolveScope(target.scope, context);
    }

    if ("top" in target) {
        const { run, n } = target.top;

        return resolveRanked(context, run, target.top.field, (result, field) => result.top(field, n).entries);
    }

    if ("above" in target) {
        return resolveAbove(target.above, context);
    }

    if ("range" in target) {
        return resolveRange(target.range, context);
    }

    if ("edgesBetween" in target) {
        return resolveEdgesBetween(target, context);
    }

    if ("invert" in target) {
        return resolveInvert(target, context);
    }

    if (isNeighborhood(target)) {
        return resolveNeighborhood(target, context);
    }

    if (isElementIds(target)) {
        return resolveElementIds(target, context);
    }

    throw notATarget(target);
}
