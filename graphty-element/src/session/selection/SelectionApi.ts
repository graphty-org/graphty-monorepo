/**
 * @file Selection: two sets, five verbs, one owner.
 *
 * A selection is a set of nodes and a set of edges, and it belongs to the SESSION rather than to
 * a view. Every view of one dataset, the data table, the inspector and a headset all read and
 * write the same two sets, and none of that is expressible if the selection lives on the thing
 * that draws it.
 *
 * THE SETS ARE MASKS, one byte per element, addressed by the dense index every node and edge
 * already carries. That is what makes selecting forty thousand nodes cost forty thousand bytes
 * rather than forty thousand ids, and it is what makes `has()` an array read a render loop can
 * afford to do once per element per frame. The id arrays are a lazy materialization of the masks
 * and are identity-stable: the same frozen array comes back until the contents change, so a
 * consumer can hold the previous answer and test `previous === next`.
 *
 * WHAT THIS REPLACES. Selection used to be one node, nodes only, expressed by writing a flag onto
 * result bags and letting a style layer whose selector read that flag paint it. Three things were
 * wrong with that and all three are structural: a second node could not be selected, an edge
 * could not be selected at all, and the highlight competed for precedence with the layers a
 * reader had actually asked for. Selection is state, styling is a view of state, and the two are
 * separated here.
 *
 * EVERY MUTATION ANSWERS WITH A DELTA. A consumer reacting to a selection change needs to know
 * what changed, and the alternative -- holding the previous id array and diffing it -- is work
 * the element has already done while walking the masks, done again with less information.
 *
 * THE CAP IS A REFUSAL TO DO SOMETHING WORSE. Selecting every node of a two-million-node graph is
 * a memory problem and a rendering problem, and doing it silently is worse than doing less and
 * saying so. Past the cap the selection is truncated in index order and `truncated` says it
 * happened, on the API and on the delta.
 *
 * Nothing here reaches Babylon.js, Lit or the DOM.
 */

import { type GraphSnapshot, INVALID_INDEX, maskTest, type U8, type U32 } from "@graphty/graph-format";

import type { EdgeId, NodeId, Path, Query, ScopeId, ScopeInput, Selector } from "../../catalog/types";
import { GraphtyError } from "../../errors";
import { edgeAttributeOf } from "../edgeAttribute";
import { deepFreeze } from "../project/draft";
import { arrayColumn, computeColumnStatistics } from "../results/statistics";
import type { ResultsApi } from "../results/types";
import { ElementMask, type MaskIdSpace } from "../scope/ElementMask";
import { edgeSpaceOf, nodeSpaceOf, type ScopeResolver } from "../scope/ScopeApi";
import { createSetAs } from "../sets/SetsApi";
import { deepEquals } from "../styles/predicate";
import { ATTRIBUTE_UNIQUE_CAP, type HoverDrawn, type SessionRecordSource } from "../types";
import {
    resolveTarget,
    type SelectionMatch,
    type SelectionSearchHit,
    type SelectionTarget,
    type SelectionTextMode,
    type TargetContext,
} from "./targets";

/** The most elements one selection holds before it is truncated, when nothing says otherwise. */
export const DEFAULT_SELECTION_CAP = 5000;

/** The prefix of a path that reads a record's own attributes, such as `data.date`. */
const ATTRIBUTE_PREFIX = "data.";

/** The byte a mask carries for a member, which is what a captured copy is compared against. */
const MEMBER = 1;

/** The frozen empty list handed back wherever there is nothing to report. */
const EMPTY_STRINGS: readonly string[] = Object.freeze([]);

/** The frozen empty path list handed back wherever every path resolved. */
const EMPTY_PATHS: readonly Path[] = Object.freeze([]);

/** A rule that reads nothing unknown. */
const NOTHING_UNKNOWN: RuleCheck = Object.freeze({ unknown: Object.freeze([]) });

// ---------------------------------------------------------------------------------------------
// The surface
// ---------------------------------------------------------------------------------------------

/** What a selection change does with the elements a target named. */
export type SelectionOp = "replace" | "add" | "remove" | "toggle" | "intersect";

/** Every set operation, for a caller that wants to check one before passing it on. */
export const SET_OPS: readonly SelectionOp[] = Object.freeze(["replace", "add", "remove", "toggle", "intersect"]);

/**
 * Who asked for a selection change.
 *
 * A consumer reacts differently to each: a change a person made with the mouse should move the
 * camera and open the inspector, and the identical change made by a script replaying a saved
 * document should do neither. `history` is an undo, a redo or a restore selecting the elements
 * it changed.
 */
export type SelectionCause = "user" | "api" | "command" | "history";

/**
 * How a call to {@link SelectionApi.apply} or {@link SelectionApi.clear} is made.
 * @since 3.34.0
 */
export interface SelectionApplyOptions {
    /**
     * Who made the change: `"user"` when a reader made it by hand outside the canvas -- a row
     * clicked in a table, a node picked from a list, Escape pressed to clear -- so it acts exactly
     * like a click on the canvas (a filter's select conditions switch off, and a listener reads
     * `cause: "user"`). `"api"`, the default, is a script's change.
     */
    readonly cause?: "user" | "api";
}

/** What one mutation changed. */
export interface SelectionDelta {
    /**
     * The elements that joined the selection, nodes first and then edges.
     *
     * Node ids and edge ids share one list because one type covers both: an edge id is a string
     * and a node id is a string or a number.
     */
    readonly added: readonly NodeId[];
    /** The elements that left the selection, nodes first and then edges. */
    readonly removed: readonly NodeId[];
    /** How many nodes the selection holds now. */
    readonly nodes: number;
    /** How many edges the selection holds now. */
    readonly edges: number;
    /** Whether this mutation dropped elements it would otherwise have selected, to stay in cap. */
    readonly truncated: boolean;
    /** The pasted ids that named nothing in this graph. Absent when every id named something. */
    readonly unmatched?: readonly string[];
    /**
     * The paths the target named that nothing in this session answers.
     *
     * Matching nothing is a legitimate answer for a selection, so an unanswerable path is
     * reported rather than thrown -- otherwise "nothing matched" and "you misspelled the run id"
     * are the same empty selection.
     */
    readonly unresolvedPaths: readonly Path[];
    /**
     * For a `{ note }` target: how many of the note's targets are not in the graph and so were not
     * selected. Absent for every other target.
     */
    readonly skipped?: number;
    /** Who asked. */
    readonly cause: SelectionCause;
    /**
     * How the canvas input that caused this change was made: `"click"` (a click or tap on a node,
     * an edge or empty canvas), `"box"` (a region drawn on the canvas) or `"keys"` (a graph key,
     * such as Escape through `attachKeymap`). Absent for an API call, including one made with
     * `cause: "user"`.
     *
     * OPEN UNION: values may be added in a minor release; handle one you do not know.
     * @since 3.40.0
     */
    readonly via?: "click" | "box" | "keys";
}

/** How a reader's canvas input changed the selection: {@link SelectionDelta.via}. */
export type SelectionVia = NonNullable<SelectionDelta["via"]>;

/**
 * A path a rule reads that nothing in this session answers, and the readable values it may have
 * meant. See {@link SelectionApi.checkRule}.
 * @since 3.32.0
 */
export interface UnknownRulePath {
    /** The path as the rule reads it: a bare column name such as `degree`, or a dotted path. */
    readonly path: Path;
    /**
     * The `data.readableValues()` paths whose catalog name (`plainName` or `technicalName`) is the
     * path's last name, ignoring case: `degree` names a Degree run's `results.<run>.value`. When
     * none is, the node structure value of that name, which a rule reads with no run:
     * `graphty.degree` for `degree`, and on a directed graph `graphty.inDegree` and
     * `graphty.outDegree` for `indegree` and `outdegree`.
     */
    readonly candidates: readonly Path[];
}

/**
 * What a rule reads that this session cannot answer. See {@link SelectionApi.checkRule}.
 * @since 3.32.0
 */
export interface RuleCheck {
    /** The paths nothing answers, in the order the rule names them. Empty when every one is answered. */
    readonly unknown: readonly UnknownRulePath[];
    /**
     * The rule with every unknown path written as its one candidate, everything else as it was
     * typed. Absent when nothing is unknown, or when an unknown path has no candidate or several.
     */
    readonly suggestion?: Query;
}

/** One attribute of the selected nodes, summarized against the same attribute across the graph. */
export interface SelectionAttributeStatistics {
    /** The attribute's published path, such as "data.department". */
    readonly path: Path;
    /** What to call it in front of a person. */
    readonly plainName: string;
    /**
     * How many of the selected nodes carry a value for it (empty text counts as none), so a column
     * only some of them fill, or one whose values are all different, still says how far it reaches.
     */
    readonly count: number;
    /** The average across the selected nodes that carry a number. */
    readonly mean?: number;
    /** The middle value across the selected nodes that carry a number. */
    readonly median?: number;
    /** The total across the selected nodes that carry a number. */
    readonly sum?: number;
    /** The lowest value across the selected nodes. */
    readonly min?: number;
    /** The highest value across the selected nodes. */
    readonly max?: number;
    /**
     * How the selected nodes divide between the values of a non-numeric attribute, commonest
     * first. Absent for a numeric attribute, and for one with more distinct values than a legend
     * could hold.
     */
    readonly distribution?: readonly {
        /** One value of the attribute, as text. */
        readonly value: string;
        /** How many selected nodes hold it. */
        readonly count: number;
    }[];
    /** The same average across every node in the graph, so the selection can be compared to it. */
    readonly graphMean?: number;
    /** Whether the selection sits above, below or exactly on the graph's average. */
    readonly direction?: "above" | "below" | "equal";
}

/** What {@link SelectionApi.statistics} summarizes. */
export interface SelectionStatisticsOptions {
    /**
     * Summarize this scope's nodes and edges instead of the selection: `"visible"`, `"graph"`, a
     * kept set `{ set: id }` or any other scope a selection target takes. The selection when absent.
     */
    readonly scope?: ScopeInput;
}

/** What the current selection, or a scope, adds up to. */
export interface SelectionStatistics {
    /** How many nodes are selected. */
    readonly nodes: number;
    /** How many edges are selected. */
    readonly edges: number;
    /** Edges of the graph whose endpoints are both selected nodes, selected or not themselves. */
    readonly inducedEdges: number;
    /** Edges of the graph with exactly one endpoint selected, which is what a subgraph cuts. */
    readonly cutEdges: number;
    /**
     * One entry per attribute the selected nodes carry.
     *
     * Node attributes only: the entries carry no kind, so a node's `data.weight` and an edge's
     * `data.weight` would be indistinguishable in one list. The edges' are in `edgeAttributes`.
     */
    readonly attributes: readonly SelectionAttributeStatistics[];
    /**
     * One entry per attribute the selected edges carry, each compared with the same attribute
     * across every edge of the graph. The fields read as {@link SelectionStatistics.attributes}'
     * do, with "edges" in place of "nodes".
     */
    readonly edgeAttributes: readonly SelectionAttributeStatistics[];
    /**
     * The lowest and highest degree among the selected nodes: how many edges touch each, the
     * value a rule reads as `graphty.degree`. Absent while no node is selected.
     */
    readonly degree?: {
        /** The lowest degree of a selected node. */
        readonly min: number;
        /** The highest degree of a selected node. */
        readonly max: number;
    };
}

/**
 * The one selection a session holds.
 *
 * A consumer that only needs to know whether an element is selected calls {@link SelectionApi.has}
 * and touches no array at all; {@link SelectionApi.nodes} and {@link SelectionApi.edges} exist for
 * a consumer that wants to iterate, and are not the boundary type, because a list of every
 * selected id is unbounded in a way the masks are not.
 */
export interface SelectionApi {
    /**
     * The selected node ids, in ascending index order.
     *
     * Frozen and IDENTITY-STABLE: the same array object comes back until the contents change, so
     * `previous === next` is a valid staleness test and a read of an unchanged selection costs
     * nothing.
     */
    readonly nodes: readonly NodeId[];
    /** The selected edge ids, frozen and identity-stable in the same way. */
    readonly edges: readonly EdgeId[];
    /** How many elements are selected, counting nodes and edges together. */
    readonly size: number;
    /** The most elements this selection will hold. */
    readonly cap: number;
    /** Whether the last mutation dropped elements to stay within the cap. */
    readonly truncated: boolean;
    /**
     * The target the selection was made from, as it was passed to `apply`, while the selection is
     * still exactly that target: `{ neighborsOf: ["Javert"] }` after a neighborhood was selected,
     * so a panel that did not make the call can tell a neighborhood from any other set of nodes.
     * A frozen copy: changing the object you passed does not change it.
     *
     * Null before anything was selected, after an `apply` that adds to, removes from, toggles or
     * intersects the selection, after a replace the cap cut short, and once anything else changes
     * the selection or the graph -- a click, an undo or redo, `clear()`, or any edit to the
     * graph's nodes, edges or data (the target might name something different now).
     *
     * ```ts
     * const origin = session.selection.origin;
     * if (origin !== null && "neighborsOf" in origin && origin.neighborsOf?.length === 1) {
     *     showNeighbors(origin.neighborsOf[0]);
     * }
     * ```
     */
    readonly origin: SelectionTarget | null;
    /**
     * The paths the rule the selection was made from tests, while the selection is still exactly
     * that rule: `["data.minutes"]` after `apply({ text: "=minutes > \`5\`" })` or
     * `apply({ where: "minutes > \`5\`" })`, so a panel can show each selected element's value
     * for what was tested. Empty when {@link SelectionApi.origin} is null or is not a rule.
     *
     * ```ts
     * const [tested] = session.selection.originPaths; // "data.minutes"
     * ```
     */
    readonly originPaths: readonly Path[];
    /**
     * A style layer selector that holds what is selected: the rule the selection was made from,
     * while the selection is still exactly that rule and it names no scope (`{ where }`, or text
     * starting with `=`), as `{ match: "expression" }`, so a layer made from it follows the data;
     * else the selected nodes and edges by id, `{ match: "ids" }`.
     *
     * ```ts
     * await session.styles.add({ name: "Picked", target: "node", selector: session.selection.layerSelector,
     *     set: { "node.color": "#e63946" } });
     * ```
     * @since 3.26.0
     */
    readonly layerSelector: Selector;
    /**
     * Whether one element is selected.
     *
     * One array read, and no allocation at all, so a render loop can ask once per element per
     * frame. It reads the masks as they stand and never walks or rebuilds anything, which is why
     * it is the only member that does not first reconcile with the current graph.
     * @param id - The node or edge id.
     * @returns True when the element is selected.
     */
    has(id: NodeId | EdgeId): boolean;
    /**
     * The selected nodes as one byte per node, for a worker.
     * @returns A detached copy, one byte per node of the current graph.
     */
    nodeMask(): Uint8Array;
    /**
     * The selected edges as one byte per edge, for a worker.
     * @returns A detached copy, one byte per edge of the current graph.
     */
    edgeMask(): Uint8Array;
    /**
     * Change the selection.
     * @param target - What to select.
     * @param op - What to do with it. Replaces the selection when absent, which is what a click
     *     does.
     * @param options - Who made the change; a script (`"api"`) when absent. Pass
     *     `{ cause: "user" }` for a selection a reader made by hand, such as a click on a table row.
     * @returns What changed.
     * @throws A `GraphtyError` coded `E_BAD_COMMAND` when the cause is not `"user"` or `"api"`.
     */
    apply(target: SelectionTarget, op?: SelectionOp, options?: SelectionApplyOptions): Promise<SelectionDelta>;
    /**
     * How many nodes and edges `apply(target)` would select, without changing the selection. It
     * reads the target exactly as `apply` does, so a rule `apply` refuses is refused here too,
     * and a rule over an edge column counts the edges it matches.
     *
     * ```ts
     * const { nodes, edges } = await session.selection.count({ text: "=minutes >= `10`" });
     * ```
     * @param target - What `apply` would select.
     * @returns How many nodes and how many edges it names, before the selection's cap.
     * @throws The same `GraphtyError` as `apply` for a target it refuses, such as `E_BAD_SELECTOR`
     *   for a rule it cannot read.
     */
    count(target: SelectionTarget): Promise<{
        /** How many nodes the target names. */
        readonly nodes: number;
        /** How many edges the target names. */
        readonly edges: number;
    }>;
    /**
     * Which nodes and edges `apply(target)` would select, without changing the selection: the ids
     * behind {@link SelectionApi.count}, read the same way, so a consumer can list or narrow to a
     * target's elements (a table showing only an answer's rows) and leave the selection alone.
     *
     * ```ts
     * const { nodes } = await session.selection.members({ where: "data.group == `3`" });
     * session.data.nodePage({ scope: { nodes } });
     * ```
     * @param target - What `apply` would select.
     * @returns The node ids and edge ids it names, before the selection's cap.
     * @throws The same `GraphtyError` as `apply` for a target it refuses.
     * @since 3.36.0
     */
    members(target: SelectionTarget): Promise<{
        /** The ids of the nodes the target names. */
        readonly nodes: readonly NodeId[];
        /** The ids of the edges the target names. */
        readonly edges: readonly EdgeId[];
    }>;
    /**
     * Which paths a rule reads that nothing in this session answers, before it is applied: a rule
     * over a misspelt column matches nothing, which reads like a correct answer of zero. Each
     * unknown path carries the readable values whose name it is, and when each has exactly one,
     * the rule rewritten to read them.
     *
     * ```ts
     * // After a Degree run, with no file column named degree:
     * session.selection.checkRule("degree > `16`");
     * // { unknown: [{ path: "degree", candidates: ["results.degree.value"] }],
     * //   suggestion: "results.degree.value > `16`" }
     * ```
     * Before any run, the same rule suggests the degree every node carries:
     * `` graphty.degree > `16` ``.
     * @param where - The rule, as a `where` target or a text target after its "=" reads it.
     * @returns The unknown paths and the suggestion.
     * @throws A `GraphtyError` with `E_BAD_SELECTOR` for a rule `apply` refuses.
     * @since 3.32.0
     */
    checkRule(where: Query): RuleCheck;
    /**
     * Empty the selection.
     * @param options - Who made the change; a script (`"api"`) when absent. Pass
     *     `{ cause: "user" }` for a clear a reader made by hand, such as pressing Escape.
     * @returns What changed.
     * @throws A `GraphtyError` coded `E_BAD_COMMAND` when the cause is not `"user"` or `"api"`.
     */
    clear(options?: SelectionApplyOptions): SelectionDelta;
    /**
     * The selection the last emptying took away: what was selected before `clear()`, a click on
     * empty canvas, or any other change that left nothing selected. Only the elements still in
     * the graph: one removed since is left out, and null once none is left, or before anything
     * selected was emptied. A new selection does not change it; the next emptying does.
     *
     * ```ts
     * session.selection.clear();
     * session.selection.previous(); // { nodes: ["a", "b"], edges: [] }
     * ```
     * @returns The node ids and edge ids, or null.
     * @since 3.40.0
     */
    previous(): {
        /** The ids of the nodes the last emptying took away that are still in the graph. */
        readonly nodes: readonly NodeId[];
        /** The ids of the edges the last emptying took away that are still in the graph. */
        readonly edges: readonly EdgeId[];
    } | null;
    /**
     * Select {@link SelectionApi.previous} again, in place of whatever is selected now: the "bring
     * it back" after a clear. Like every selection change it adds no undo step. With nothing to
     * bring back it changes nothing.
     *
     * ```ts
     * session.selection.clear({ cause: "user" });
     * session.selection.restore({ cause: "user" }); // selected again
     * ```
     * @param options - Who made the change; a script (`"api"`) when absent.
     * @returns What changed.
     * @throws A `GraphtyError` coded `E_BAD_COMMAND` when the cause is not `"user"` or `"api"`.
     * @since 3.40.0
     */
    restore(options?: SelectionApplyOptions): SelectionDelta;
    /**
     * The node under the pointer now, or null. Not part of the selection and never a step: the
     * element writes it as the pointer moves, and a `{ match: "state", state: "hovered" }` or a
     * `{ match: "hover" }` style layer paints it.
     * @since 3.26.0
     */
    readonly hovered: NodeId | null;
    /**
     * Say which node is under the pointer, or null for none. The element calls it as the pointer
     * moves over its canvas; a consumer pointing at a node elsewhere (a table row) may call it too.
     * @param id - The node, or null.
     * @since 3.26.0
     */
    hover(id: NodeId | null): void;
    /**
     * Whether every selected node reads as hovered: see {@link SelectionApi.previewHover}.
     * @since 3.26.0
     */
    readonly hoverPreview: boolean;
    /**
     * Preview what a `{ match: "state", state: "hovered" }` layer paints on the selection: while on,
     * every selected node reads as hovered to a state selector, beside the node under the pointer.
     * View-only, like the pointer: never a step, never saved, and a selection change while it is on
     * repaints the new members.
     *
     * ```ts
     * session.selection.previewHover(true); // the hover look on every selected node
     * ```
     * @param on - True to preview, false to read only the pointer again.
     * @since 3.26.0
     */
    previewHover(on: boolean): void;
    /**
     * The elements a {@link SelectionApi.peek} is showing now, or null.
     */
    readonly peeked: {
        /** How many nodes the peek shows. */
        readonly nodes: number;
        /** How many edges the peek shows. */
        readonly edges: number;
    } | null;
    /**
     * Point at some elements for a moment: they are in the state `"peeked"` until it clears, and an
     * ordinary layer selecting `{ match: "state", state: "peeked" }` draws them (the default rows'
     * Peeked row, a slate ring outside the node's border (`node.outerBorder*`) and edge outline, with
     * the `startingRows` setting on). It adds no undo step, changes neither the selection nor the
     * camera, and is never saved. `null` clears it; so does a change to the graph, and the session's end.
     *
     * ```ts
     * await session.selection.peek({ where: "data.group == `3`" });
     * await session.selection.peek(null);
     * ```
     * @param target - What to point at, read as `apply` reads it; null for nothing.
     * @returns How many nodes and edges it names.
     * @throws The same error as `apply` for a target it refuses.
     */
    peek(target: SelectionTarget | null): Promise<{
        /** How many nodes the peek shows; 0 after a clear. */
        readonly nodes: number;
        /** How many edges the peek shows; 0 after a clear. */
        readonly edges: number;
    }>;
    /**
     * Keep this selection under a name, as a kept set created from the selection, so it can be
     * named as `{ set: id }` later.
     *
     * The kept set holds the selected nodes and the selected edges. With nodes selected it reads
     * `induced`: every edge between its nodes comes with it, and the selected edges are kept
     * beside them. With edges alone it reads `listed`: those edges and their endpoints.
     * @deprecated Use {@link SetsApi.createFrom | session.sets.createFrom("selection")}, which keeps
     * the same members and also takes a reading; this verb keeps working.
     * @param name - The name to save it under.
     * @returns The minted set id.
     */
    promote(name: string): ScopeId;
    /**
     * What the current selection adds up to: counts, and the sum, mean, median and range of every
     * attribute its nodes and edges carry, each beside the same average over the whole graph.
     *
     * ```ts
     * const { attributes } = await session.selection.statistics();
     * const cost = attributes.find((a) => a.path === "data.cost");
     * console.log(cost?.sum, cost?.min, cost?.max);
     * ```
     * @param options - What to summarize instead of the selection, such as `{ scope: "visible" }`.
     * @returns The statistics.
     * @throws A `GraphtyError` (as a rejection) when the scope is not one this session holds.
     */
    statistics(options?: SelectionStatisticsOptions): Promise<SelectionStatistics>;
}

/**
 * The selection a session owns: {@link SelectionApi} plus the doors only the session uses.
 *
 * The synchronous door exists for the same reason the scope resolver's does -- `apply` is a
 * promise so that the published surface keeps its shape when a session is hosted in a worker,
 * while everything under it is synchronous and a gesture handler cannot await. The two remap
 * doors exist because a freeze that renumbers elements moves every dense index, and a mask that
 * did not follow would go on selecting whatever now sits at the old index.
 */
export interface SelectionOwner extends SelectionApi {
    /**
     * Change the selection without a promise, recording who asked.
     * @param target - What to select.
     * @param op - What to do with it; replace when absent.
     * @param cause - Who asked; the API itself when absent.
     * @returns What changed.
     */
    applyNow(target: SelectionTarget, op?: SelectionOp, cause?: SelectionCause): SelectionDelta;
    /**
     * Change the selection at the next read instead of now, so a change made while the graph has
     * edits not yet frozen does not freeze it: how an undo selects what it changed without paying
     * for a rebuild nobody asked for. A later call replaces one still waiting.
     * @param target - What to select.
     * @param op - What to do with it.
     * @param cause - Who asked.
     */
    applyAtNextRead(target: SelectionTarget, op: SelectionOp, cause: SelectionCause): void;
    /**
     * Run `fn` as the handling of one canvas input: every change it makes with `cause: "user"`,
     * synchronously, carries `via` on its delta.
     * @param via - How the input was made.
     * @param fn - The input's handling.
     * @returns What `fn` returned.
     */
    byInput<T>(via: SelectionVia, fn: () => T): T;
    /**
     * Whether taking edges out of the selection would change nothing: no edge is selected (or,
     * given the edges, none of them is), no change is waiting, and the cap has truncated nothing.
     * Answered without reading the graph, so a removal that selects no edge does not freeze it to
     * find that out.
     * @param ids - The edges about to be taken out; absent, any selected edge counts.
     * @returns True when it would change nothing.
     */
    edgeRemovalChangesNothing(ids?: readonly EdgeId[]): boolean;
    /** Clear a peek without a promise or a check: the session's end. */
    endPeek(): void;
    /**
     * {@link SelectionApi.hover} from the pointer, with where the node was drawn in the frame the
     * pointer found it in, which `selection:hover-changed` carries.
     * @param id - The node, or null.
     * @param drawn - Where it was drawn, when the pick says.
     */
    hoverAt(id: NodeId | null, drawn: HoverDrawn | undefined): void;
    /**
     * The node mask itself, for the scope resolver's `selection` source.
     * @returns The live mask, which the caller must not mutate.
     */
    nodeMembers(): ElementMask<NodeId>;
    /**
     * The edge mask itself.
     * @returns The live mask, which the caller must not mutate.
     */
    edgeMembers(): ElementMask<EdgeId>;
    /**
     * Follow a freeze that renumbered the nodes.
     * @param remap - The freeze report's node remap.
     * @param count - The new node count.
     */
    remapNodes(remap: U32, count: number): void;
    /**
     * Follow a freeze that renumbered the edges.
     * @param remap - The freeze report's edge remap.
     * @param count - The new edge count.
     */
    remapEdges(remap: U32, count: number): void;
}

/**
 * Where the selection reads everything it does not hold itself.
 *
 * Each optional member is a capability, and its absence is a REFUSAL rather than an empty answer:
 * a selection that covered nothing because the session has no query engine looks exactly like a
 * predicate that matched nothing, and no consumer can tell those apart after the fact.
 */
export interface SelectionSources {
    /**
     * The snapshot the selection is addressed against.
     * @returns The current snapshot.
     */
    snapshot(): GraphSnapshot;
    /**
     * The most elements one selection may hold. {@link DEFAULT_SELECTION_CAP} when absent.
     * @returns The cap.
     */
    readonly cap?: () => number;
    /** Resolves a scope, and keeps a promoted selection. Absent refuses both. */
    readonly scope?: ScopeResolver;
    /** Reads finished runs. Absent refuses selecting by a run's ranking. */
    readonly results?: ResultsApi;
    /**
     * Evaluates a predicate. Absent refuses a `where` target.
     * @param where - The predicate.
     * @returns What it matched.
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
     * The paths a predicate reads. Absent leaves `originPaths` empty.
     * @param where - The predicate.
     * @returns The paths.
     */
    readonly pathsOf?: (where: Query) => readonly Path[];
    /**
     * What a rule reads that nothing answers. Absent reports nothing unknown.
     * @param where - The rule.
     * @returns The check.
     */
    readonly checkRule?: (where: Query) => RuleCheck;
    /** The scope a `where` or `text` target naming none reads. Absent, the whole graph. */
    readonly defaultScope?: TargetContext["defaultScope"];
    /** What the filter keeps, which every target is narrowed to. Absent, nothing is narrowed. */
    readonly filterKeeps?: TargetContext["filterKeeps"];
    /**
     * The edges the session's working graph shows, one bit per row of the snapshot, or null when
     * it reads the whole graph. The statistics count only these. Absent, every edge.
     */
    readonly shownEdges?: () => U32 | null;
    /** What a note's targets select. Absent refuses a `note` target. */
    readonly note?: TargetContext["note"];
    /** What a style layer's rule matches. Absent refuses a `layer` target. */
    readonly layer?: TargetContext["layer"];
    /** The drawn nodes inside a polygon on the canvas. Absent refuses a `region` target. */
    readonly region?: TargetContext["region"];
    /** Where the attribute bags are read. Absent leaves the attribute statistics empty. */
    readonly records?: SessionRecordSource;
    /**
     * Called whenever the membership actually moves, so a host can mirror it onto an event.
     *
     * One hook for every verb -- `apply`, `applyNow` and `clear` all arrive here -- because a
     * consumer watching the selection has to see a click, a pasted list and a programmatic clear
     * in the same way, and must not learn about them in three.
     *
     * It fires only when something joined or left. Replacing a selection with the same elements
     * changes nothing a listener could act on, and a selection surface that re-rendered on every
     * click of an already-selected node would be doing work for no reason.
     * @param delta - What joined, what left, what the selection holds now, and who asked.
     */
    readonly onChange?: (delta: SelectionDelta) => void;
    /**
     * Called when {@link Selection.origin} changes while the membership does not -- a rule that
     * selects exactly what is already selected -- so a host can tell its own subscribers without
     * publishing a membership event that moved nothing.
     * @param origin - The origin now.
     */
    readonly onOriginChange?: (origin: SelectionTarget | null) => void;
    /** Called on every version bump of either mask, which is what advances the session input tick. */
    readonly onMaskVersion?: () => void;
    /**
     * Called when the node under the pointer changes.
     * @param before - The node that was hovered, or null.
     * @param after - The node hovered now, or null.
     * @param drawn - Where `after` was drawn when the pointer found it, when the pointer says.
     */
    readonly onHover?: (before: NodeId | null, after: NodeId | null, drawn: HoverDrawn | undefined) => void;
    /**
     * Called when a peek starts, ends or moves, with the elements whose peeked state moved.
     * @param dirty - Their dense indices, by kind.
     * @param dirty.node - Nodes.
     * @param dirty.edge - Edges.
     * @param peeked - What it shows now, or null.
     */
    readonly onPeek?: (
        dirty: { readonly node: readonly number[]; readonly edge: readonly number[] },
        peeked: { readonly nodes: readonly NodeId[]; readonly edges: readonly EdgeId[] } | null,
    ) => void;
    /**
     * Called when the hover preview turns on or off, with the nodes whose hovered state it moved.
     * @param nodes - The selected nodes.
     */
    readonly onHoverPreview?: (nodes: readonly NodeId[]) => void;
}

// ---------------------------------------------------------------------------------------------
// Inside
// ---------------------------------------------------------------------------------------------

/**
 * The snapshot and its two identity spaces, replaced as one object.
 *
 * One object rather than three variables so that replacing it is atomic: a selection holding the
 * new snapshot and the previous snapshot's edge index would address edges by endpoints that have
 * moved, and would do it in silence.
 */
interface SelectionFrame {
    /** The snapshot the spaces were built from. */
    readonly graph: GraphSnapshot;
    /** The node identity space, one object for the life of the frame. */
    readonly nodeSpace: MaskIdSpace<NodeId>;
    /** The edge identity space, one object for the life of the frame. */
    readonly edgeSpace: MaskIdSpace<EdgeId>;
}

/** The membership as it stood before a mutation, for working out what changed. */
interface CapturedMembership {
    /** One byte per node. */
    readonly nodes: U8;
    /** One byte per edge. */
    readonly edges: U8;
}

/**
 * Add to `added` each element a mask holds now that a captured membership did not, and to
 * `removed` each it held that the mask does not, in index order.
 * @param mask - The membership now.
 * @param mask.count - How many elements it spans.
 * @param mask.has - Whether it holds the element at an index.
 * @param before - The captured membership, one byte per element.
 * @param idOf - The id of the element at an index.
 * @param added - Where the added ids go.
 * @param removed - Where the removed ids go.
 */
function diffMembership(
    mask: { readonly count: number; has(index: number): boolean },
    before: U8,
    idOf: (index: number) => NodeId,
    added: NodeId[],
    removed: NodeId[],
): void {
    for (let index = 0; index < mask.count; index++) {
        const was = index < before.length && before[index] === MEMBER;
        const is = mask.has(index);

        if (is && !was) {
            added.push(idOf(index));
        } else if (was && !is) {
            removed.push(idOf(index));
        }
    }
}

/**
 * The ids a captured membership held, among the rows the graph still has.
 * @param before - The captured bytes.
 * @param count - The live row count.
 * @param space - The ids of the rows.
 * @returns The member ids, in row order.
 */
function membersOf<TId>(before: U8, count: number, space: MaskIdSpace<TId>): TId[] {
    const ids: TId[] = [];
    const end = Math.min(before.length, count);
    for (let index = 0; index < end; index++) {
        if (before[index] === MEMBER) {
            ids.push(space.idOf(index));
        }
    }

    return ids;
}

/** What one attribute looked like as a walk accumulated it. */
interface AttributeAccumulator {
    /** The finite numbers seen, in index order. */
    readonly numbers: number[];
    /** How many elements carried each distinct value, written as text. */
    readonly counts: Map<string, number>;
    /** Whether any present value was something other than a finite number. */
    nonNumeric: boolean;
    /** Whether there were more distinct values than a legend could hold. */
    tooMany: boolean;
    /** How many elements carried a value that is not empty text. */
    count: number;
}

/**
 * Build a frame around one snapshot.
 * @param graph - The snapshot.
 * @returns The frame.
 */
function frameOf(graph: GraphSnapshot): SelectionFrame {
    return { graph, nodeSpace: nodeSpaceOf(graph), edgeSpace: edgeSpaceOf(graph) };
}

/**
 * Fold one value into its attribute's accumulator.
 * @param accumulator - The accumulator for this attribute.
 * @param value - The value one record carried.
 */
function accumulate(accumulator: AttributeAccumulator, value: unknown): void {
    if (value !== "") {
        accumulator.count++;
    }

    if (typeof value === "number" && Number.isFinite(value)) {
        accumulator.numbers.push(value);
    } else {
        accumulator.nonNumeric = true;
    }

    if (accumulator.tooMany) {
        return;
    }

    const text = String(value);
    const seen = accumulator.counts.get(text);

    if (seen === undefined && accumulator.counts.size >= ATTRIBUTE_UNIQUE_CAP) {
        // Past the cap the counts are dropped rather than kept: holding every distinct value of a
        // free-text column is a second copy of the column, and nothing renders it.
        accumulator.tooMany = true;
        accumulator.counts.clear();

        return;
    }

    accumulator.counts.set(text, (seen ?? 0) + 1);
}

/**
 * Fold every present value of one record's attribute bag into the accumulators, adding one for
 * each attribute name seen first here.
 * @param accumulators - The accumulators by attribute name.
 * @param bag - The record's attributes.
 */
function accumulateBag(accumulators: Map<string, AttributeAccumulator>, bag: Readonly<Record<string, unknown>>): void {
    for (const [key, value] of Object.entries(bag)) {
        if (value === null || value === undefined) {
            continue;
        }

        let accumulator = accumulators.get(key);

        if (accumulator === undefined) {
            accumulator = newAccumulator();
            accumulators.set(key, accumulator);
        }

        accumulate(accumulator, value);
    }
}

/**
 * A fresh accumulator.
 * @returns The accumulator.
 */
function newAccumulator(): AttributeAccumulator {
    return { numbers: [], counts: new Map<string, number>(), nonNumeric: false, tooMany: false, count: 0 };
}

/**
 * The distribution of one non-numeric attribute, commonest first.
 * @param counts - How many elements carried each value.
 * @returns The rows, commonest first and then in value order, so two reads agree.
 */
function distributionOf(counts: ReadonlyMap<string, number>): readonly { value: string; count: number }[] {
    const rows = [...counts].map(([value, count]) => ({ value, count }));
    rows.sort((left, right) => right.count - left.count || left.value.localeCompare(right.value));

    return Object.freeze(rows.map((row) => Object.freeze(row)));
}

/**
 * Whether the selection's average sits above, below or exactly on the graph's.
 * @param mean - The selection's average.
 * @param graphMean - The graph's average.
 * @returns Which side it is on.
 */
function directionOf(mean: number, graphMean: number): "above" | "below" | "equal" {
    if (mean > graphMean) {
        return "above";
    }

    return mean < graphMean ? "below" : "equal";
}

// ---------------------------------------------------------------------------------------------
// The selection
// ---------------------------------------------------------------------------------------------

/** Two masks, five set operations, and the bookkeeping that makes a change reportable. */
class Selection implements SelectionOwner {
    readonly #sources: SelectionSources;

    readonly #nodes: ElementMask<NodeId>;

    readonly #edges: ElementMask<EdgeId>;

    #frame: SelectionFrame;

    /**
     * Whether a freeze has renumbered the elements since the frame was built.
     *
     * A remap arrives from inside the freeze, where asking the store for the new snapshot would
     * re-enter it, so the frame cannot be rebuilt at that moment. It is marked instead, and the
     * next read rebuilds it. Without this, {@link Selection.has} -- which deliberately skips the
     * sync to stay free of allocation -- would keep looking ids up in the PREVIOUS snapshot's id
     * map and test the wrong row, so a selected node could report itself unselected.
     */
    #frameStale = false;

    #truncated = false;

    /** The node under the pointer. */
    #hovered: NodeId | null = null;
    #hoverPreview = false;
    /** What a peek is showing, as masks over the frame it was read against. */
    #peek: { readonly nodes: ElementMask<NodeId>; readonly edges: ElementMask<EdgeId> } | null = null;

    /** The target the selection is exactly, while nothing else has changed it. */
    #origin: SelectionTarget | null = null;

    /** What the last emptying took away, by id; see {@link SelectionApi.previous}. */
    #previous: { readonly nodes: readonly NodeId[]; readonly edges: readonly EdgeId[] } | null = null;

    /** The canvas input being handled, while {@link Selection.byInput} runs. */
    #via: SelectionVia | undefined = undefined;

    /** A change {@link Selection.applyAtNextRead} is holding for the next read. */
    #pending: { readonly target: SelectionTarget; readonly op: SelectionOp; readonly cause: SelectionCause } | null =
        null;

    /**
     * Build a selection over one session's sources, with nothing selected.
     * @param sources - Where to read the graph and the capabilities a target needs.
     */
    constructor(sources: SelectionSources) {
        this.#sources = sources;
        const graph = sources.snapshot();
        this.#frame = frameOf(graph);
        this.#nodes = new ElementMask<NodeId>(
            () => this.#frame.nodeSpace,
            Math.max(1, graph.nodeCount),
            sources.onMaskVersion,
        );
        this.#edges = new ElementMask<EdgeId>(
            () => this.#frame.edgeSpace,
            Math.max(1, graph.edgeCount),
            sources.onMaskVersion,
        );
        this.#nodes.grow(graph.nodeCount);
        this.#edges.grow(graph.edgeCount);
    }

    /**
     * The selected node ids, frozen and identity-stable.
     * @returns The ids, in ascending index order.
     */
    get nodes(): readonly NodeId[] {
        this.#sync();

        return this.#nodes.ids();
    }

    /**
     * The selected edge ids, frozen and identity-stable.
     * @returns The ids, in ascending index order.
     */
    get edges(): readonly EdgeId[] {
        this.#sync();

        return this.#edges.ids();
    }

    /**
     * How many elements are selected.
     * @returns The nodes and the edges added together.
     */
    get size(): number {
        this.#sync();

        return this.#nodes.size + this.#edges.size;
    }

    /**
     * The most elements this selection will hold.
     * @returns The cap.
     */
    get cap(): number {
        return this.#cap();
    }

    /**
     * Whether the last mutation dropped elements to stay within the cap.
     * @returns True when it did.
     */
    get truncated(): boolean {
        return this.#truncated;
    }

    /**
     * The target the selection was made from, while it is still exactly that target.
     * @returns The target as it was passed, or null.
     */
    get origin(): SelectionTarget | null {
        this.#sync();

        return this.#origin;
    }

    /**
     * A style layer selector that holds what is selected.
     * @returns The origin rule as an expression, or the selected ids.
     */
    get layerSelector(): Selector {
        const { origin } = this;
        if (origin !== null && !("scope" in origin)) {
            if ("where" in origin) {
                return { match: "expression", where: origin.where };
            }
            if ("text" in origin && origin.mode === undefined && origin.text.startsWith("=")) {
                return { match: "expression", where: origin.text.slice(1) };
            }
        }

        return { match: "ids", nodes: [...this.nodes], edges: [...this.edges] };
    }

    /**
     * The paths the rule the selection was made from tests.
     * @returns The paths, or none when the origin is not a rule.
     */
    get originPaths(): readonly Path[] {
        const { origin } = this;
        const { pathsOf } = this.#sources;
        if (origin === null || pathsOf === undefined) {
            return EMPTY_PATHS;
        }
        if ("where" in origin) {
            return pathsOf(origin.where);
        }

        return "text" in origin && origin.mode === undefined && origin.text.startsWith("=")
            ? pathsOf(origin.text.slice(1))
            : EMPTY_PATHS;
    }

    /**
     * Whether one element is selected, without allocating anything.
     *
     * The node half is asked first, and the edge half only when the id could be an edge id at all
     * -- an edge is addressed by its two endpoints joined by a colon, which is always a string, so
     * a numeric id is never one. An empty half is skipped outright, which is what keeps the first
     * call on a node-only selection from building the edge index it would never read.
     * @param id - The node or edge id.
     * @returns True when the element is selected.
     */
    has(id: NodeId | EdgeId): boolean {
        // One boolean in the common case. The frame is marked stale only by a freeze that
        // renumbered the elements, so this rebuilds once per freeze rather than once per call,
        // and the render loop's per-element test stays free of allocation.
        if (this.#frameStale || this.#pending !== null) {
            this.#sync();
        }

        if (this.#nodes.size > 0 && this.#nodes.hasId(id)) {
            return true;
        }

        // An edge id is text; the number it spells names the same edge.
        return this.#edges.size > 0 && this.#edges.hasId(String(id));
    }

    /**
     * The selected nodes as one byte per node.
     * @returns A detached copy.
     */
    nodeMask(): Uint8Array {
        this.#sync();

        return this.#nodes.bytes();
    }

    /**
     * The selected edges as one byte per edge.
     * @returns A detached copy.
     */
    edgeMask(): Uint8Array {
        this.#sync();

        return this.#edges.bytes();
    }

    /**
     * The node mask itself, for the scope resolver's `selection` source.
     * @returns The live mask.
     */
    nodeMembers(): ElementMask<NodeId> {
        this.#sync();

        return this.#nodes;
    }

    /**
     * The edge mask itself.
     * @returns The live mask.
     */
    edgeMembers(): ElementMask<EdgeId> {
        this.#sync();

        return this.#edges;
    }

    /**
     * Follow a freeze that renumbered the nodes.
     * @param remap - The freeze report's node remap.
     * @param count - The new node count.
     */
    remapNodes(remap: U32, count: number): void {
        this.#movePeek(null);
        this.#nodes.remap(remap, count);
        this.#frameStale = true;
        this.#origin = null;
    }

    /**
     * Follow a freeze that renumbered the edges.
     * @param remap - The freeze report's edge remap.
     * @param count - The new edge count.
     */
    remapEdges(remap: U32, count: number): void {
        this.#movePeek(null);
        this.#edges.remap(remap, count);
        this.#frameStale = true;
        this.#origin = null;
    }

    /**
     * Change the selection.
     * @param target - What to select.
     * @param op - What to do with it; replace when absent.
     * @param options - Who made the change; the API itself when absent.
     * @returns What changed.
     */
    apply(target: SelectionTarget, op?: SelectionOp, options?: SelectionApplyOptions): Promise<SelectionDelta> {
        const cause = callerCause(options);
        // The caller named this target, so it is the selection's origin whoever made it.
        return Promise.resolve(this.#change(target, op ?? "replace", cause, true));
    }

    /**
     * Change the selection without a promise.
     *
     * The target is resolved to a pair of masks and the operation is set algebra between that
     * pair and the pair already held, in both halves. A target that names no edges names an EMPTY
     * edge set, which is why replacing the selection with a list of nodes leaves no edges
     * selected: anything else would be an operation no set algebra performs.
     * @param target - What to select.
     * @param op - What to do with it; replace when absent, which is what a click does.
     * @param cause - Who asked; the API itself when absent.
     * @returns What changed.
     * @throws A `GraphtyError` coded `E_BAD_COMMAND` when the target or the operation is not one,
     *   `E_UNSUPPORTED` when the target names a capability this session lacks, or
     *   `E_OPTION_RANGE` when one of the target's options is outside the permitted range.
     */
    applyNow(target: SelectionTarget, op: SelectionOp = "replace", cause: SelectionCause = "api"): SelectionDelta {
        // A click or an undo reselects a plain id list nobody passed, so only the API names an origin.
        return this.#change(target, op, cause, cause === "api");
    }

    /**
     * The one change every verb makes.
     * @param target - What to select.
     * @param op - What to do with it.
     * @param cause - Who asked.
     * @param named - Whether a caller named the target, so a whole replace records it as the origin.
     * @returns What changed.
     */
    #change(target: SelectionTarget, op: SelectionOp, cause: SelectionCause, named: boolean): SelectionDelta {
        this.#sync();
        assertOp(op);
        // The cap is read BEFORE anything is mutated: a session configured with a cap that is not
        // a whole number of elements refuses the call rather than leaving the selection half
        // changed with an exception on its way out.
        const cap = this.#cap();
        const members = resolveTarget(target, this.#context());
        const before = this.#capture();
        const originBefore = this.#origin;

        if (op === "replace") {
            this.#nodes.clear();
            this.#edges.clear();
        }

        if (op === "replace" || op === "add") {
            this.#nodes.union(members.nodes);
            this.#edges.union(members.edges);
        } else if (op === "remove") {
            this.#nodes.subtract(members.nodes);
            this.#edges.subtract(members.edges);
        } else if (op === "toggle") {
            this.#nodes.symmetricDifference(members.nodes);
            this.#edges.symmetricDifference(members.edges);
        } else {
            this.#nodes.intersect(members.nodes);
            this.#edges.intersect(members.edges);
        }

        this.#truncated = this.#enforceCap(cap);
        // Only a whole replace a caller asked for leaves the selection exactly what the target named.
        this.#origin = op === "replace" && named && !this.#truncated ? deepFreeze(structuredClone(target)) : null;

        return this.#delta(before, originBefore, members.unmatched, members.unresolvedPaths, cause, members.skipped);
    }

    count(target: SelectionTarget): Promise<{ readonly nodes: number; readonly edges: number }> {
        this.#sync();
        const members = resolveTarget(target, this.#context());
        return Promise.resolve({ nodes: members.nodes.size, edges: members.edges.size });
    }

    members(
        target: SelectionTarget,
    ): Promise<{ readonly nodes: readonly NodeId[]; readonly edges: readonly EdgeId[] }> {
        try {
            this.#sync();
            const members = resolveTarget(target, this.#context());
            return Promise.resolve({ nodes: members.nodes.ids(), edges: members.edges.ids() });
        } catch (error) {
            return Promise.reject(error);
        }
    }

    checkRule(where: Query): RuleCheck {
        return this.#sources.checkRule?.(where) ?? NOTHING_UNKNOWN;
    }

    applyAtNextRead(target: SelectionTarget, op: SelectionOp, cause: SelectionCause): void {
        this.#pending = { target, op, cause };
    }

    byInput<T>(via: SelectionVia, fn: () => T): T {
        const outer = this.#via;
        this.#via = via;
        try {
            return fn();
        } finally {
            this.#via = outer;
        }
    }

    edgeRemovalChangesNothing(ids?: readonly EdgeId[]): boolean {
        if (this.#pending !== null || this.#truncated) {
            return false;
        }

        if (this.#edges.size === 0) {
            return true;
        }

        // The masks as they stand, as `has` reads them: one lookup per edge, no freeze. A frame a
        // renumbering freeze left stale cannot answer, so that case takes the full path.
        if (ids === undefined || this.#frameStale) {
            return false;
        }

        for (const id of ids) {
            if (this.#edges.hasId(id)) {
                return false;
            }
        }

        return true;
    }

    /**
     * Empty the selection.
     * @returns What changed.
     */
    get hovered(): NodeId | null {
        return this.#hovered;
    }

    hover(id: NodeId | null): void {
        this.hoverAt(id, undefined);
    }

    hoverAt(id: NodeId | null, drawn: HoverDrawn | undefined): void {
        const before = this.#hovered;
        if (before === id) {
            return;
        }

        this.#hovered = id;
        this.#sources.onHover?.(before, id, id === null ? undefined : drawn);
    }

    get hoverPreview(): boolean {
        return this.#hoverPreview;
    }

    previewHover(on: boolean): void {
        if (this.#hoverPreview === on) {
            return;
        }

        this.#sync();
        this.#hoverPreview = on;
        this.#sources.onHoverPreview?.(this.#nodes.ids());
    }

    get peeked(): { readonly nodes: number; readonly edges: number } | null {
        const peek = this.#peek;
        return peek === null ? null : { nodes: peek.nodes.size, edges: peek.edges.size };
    }

    peek(target: SelectionTarget | null): Promise<{ readonly nodes: number; readonly edges: number }> {
        try {
            this.#sync();
            const members = target === null ? null : resolveTarget(target, this.#context());
            this.#movePeek(members === null ? null : { nodes: members.nodes, edges: members.edges });
            return Promise.resolve({ nodes: members?.nodes.size ?? 0, edges: members?.edges.size ?? 0 });
        } catch (error) {
            return Promise.reject(error);
        }
    }

    endPeek(): void {
        this.#movePeek(null);
    }

    /**
     * Show a peek in place of the one showing.
     * @param next - What to show, or null.
     */
    #movePeek(next: { readonly nodes: ElementMask<NodeId>; readonly edges: ElementMask<EdgeId> } | null): void {
        const before = this.#peek;
        if (before === null && next === null) {
            return;
        }

        this.#peek = next;
        const node: number[] = [];
        const edge: number[] = [];
        for (const peek of [before, next]) {
            peek?.nodes.forEachMember((index) => node.push(index));
            peek?.edges.forEachMember((index) => edge.push(index));
        }

        this.#sources.onPeek?.({ node, edge }, next && { nodes: next.nodes.ids(), edges: next.edges.ids() });
    }

    clear(options?: SelectionApplyOptions): SelectionDelta {
        const cause = callerCause(options);
        this.#sync();
        const before = this.#capture();
        const originBefore = this.#origin;
        this.#nodes.clear();
        this.#edges.clear();
        this.#truncated = false;
        this.#origin = null;

        return this.#delta(before, originBefore, EMPTY_STRINGS, EMPTY_PATHS, cause);
    }

    previous(): { readonly nodes: readonly NodeId[]; readonly edges: readonly EdgeId[] } | null {
        this.#sync();
        const kept = this.#previous;
        if (kept === null) {
            return null;
        }

        // Ids, not rows, so a renumbering freeze cannot point it at another element; one the
        // graph no longer holds is dropped for good.
        const { nodeSpace, edgeSpace } = this.#frame;
        const nodes = kept.nodes.filter((id) => nodeSpace.indexOf(id) !== INVALID_INDEX);
        const edges = kept.edges.filter((id) => edgeSpace.indexOf(id) !== INVALID_INDEX);
        if (nodes.length === 0 && edges.length === 0) {
            this.#previous = null;
        } else if (nodes.length < kept.nodes.length || edges.length < kept.edges.length) {
            this.#previous = Object.freeze({ nodes: Object.freeze(nodes), edges: Object.freeze(edges) });
        }

        return this.#previous;
    }

    restore(options?: SelectionApplyOptions): SelectionDelta {
        const cause = callerCause(options);
        const previous = this.previous();
        if (previous === null) {
            return this.#delta(this.#capture(), this.#origin, EMPTY_STRINGS, EMPTY_PATHS, cause);
        }

        return this.#change({ nodes: [...previous.nodes], edges: [...previous.edges] }, "replace", cause, false);
    }

    /**
     * Keep this selection under a name, as a kept set of its nodes and edges, created from the
     * selection.
     * @param name - The name to save it under.
     * @returns The minted set id.
     * @throws A `GraphtyError` coded `E_UNSUPPORTED` when no scope resolver is attached, or
     *   `E_SCOPE_EMPTY` when nothing is selected.
     */
    promote(name: string): ScopeId {
        this.#sync();
        const { scope } = this.#sources;

        if (scope === undefined) {
            throw new GraphtyError({
                code: "E_UNSUPPORTED",
                message: "This session cannot keep a selection under a name, because it holds no saved scopes.",
                source: "run",
                details: { name },
            });
        }

        if (this.#nodes.size === 0 && this.#edges.size === 0) {
            throw new GraphtyError({
                code: "E_SCOPE_EMPTY",
                message: `Nothing is selected, so there is nothing to save as "${name}".`,
                source: "run",
                details: { name },
            });
        }

        const reading = this.#nodes.size === 0 ? "listed" : "induced";

        return createSetAs(
            scope.sets,
            { kind: "fixed", nodes: this.#nodes.ids(), edges: this.#edges.ids(), reading },
            name,
            { kind: "selection" },
        );
    }

    /**
     * What the current selection, or a scope, adds up to.
     * @param options - What to summarize instead of the selection.
     * @returns The statistics.
     */
    statistics(options?: SelectionStatisticsOptions): Promise<SelectionStatistics> {
        // The executor turns a refused scope into a rejection rather than a synchronous throw.
        return new Promise((resolve) => {
            resolve(this.#statisticsNow(options));
        });
    }

    /**
     * What the selection, or a scope, adds up to, now.
     * @param options - What to summarize instead of the selection.
     * @returns The statistics.
     */
    #statisticsNow(options: SelectionStatisticsOptions | undefined): SelectionStatistics {
        this.#sync();
        const { nodes, edges } =
            options?.scope === undefined
                ? { nodes: this.#nodes, edges: this.#edges }
                : resolveTarget({ scope: options.scope }, this.#context());
        const { graph } = this.#frame;
        const list = graph.edgeList();
        // With the working graph on, an edge it hides is neither counted nor part of a degree.
        const shown = this.#sources.shownEdges?.() ?? null;
        const degrees = shown === null ? graph.degree() : new Uint32Array(graph.nodeCount);
        let induced = 0;
        let cut = 0;

        for (let edge = 0; edge < graph.edgeCount; edge++) {
            if (shown !== null && !maskTest(shown, edge)) {
                continue;
            }

            if (shown !== null) {
                degrees[list.src[edge]] += 1;
                degrees[list.dst[edge]] += 1;
            }

            const source = nodes.has(list.src[edge]);
            const target = nodes.has(list.dst[edge]);

            if (source && target) {
                induced += 1;
            } else if (source || target) {
                cut += 1;
            }
        }

        let min = Infinity;
        let max = -Infinity;

        for (let node = 0; node < nodes.count; node++) {
            if (nodes.has(node)) {
                min = Math.min(min, degrees[node]);
                max = Math.max(max, degrees[node]);
            }
        }

        return Object.freeze({
            nodes: nodes.size,
            edges: edges.size,
            inducedEdges: induced,
            cutEdges: cut,
            attributes: this.#attributeStatistics(nodes, "node"),
            edgeAttributes: this.#attributeStatistics(edges, "edge"),
            ...(nodes.size === 0 ? {} : { degree: Object.freeze({ min, max }) }),
        });
    }

    /**
     * Reconcile the masks with the graph as it stands.
     *
     * Growth is prefix-stable, so a node that arrived since the last call is simply not selected,
     * and a shrink drops the rows that no longer exist. A freeze that RENUMBERED elements is not
     * visible here -- only the remap carries that -- which is why the session delivers it through
     * {@link Selection.remapNodes} and {@link Selection.remapEdges}.
     */
    #sync(): void {
        const graph = this.#sources.snapshot();

        if (graph !== this.#frame.graph) {
            this.#frame = frameOf(graph);
            // The target may name something else in the changed graph: a neighborhood that grew.
            this.#origin = null;
            this.#movePeek(null);
        }

        this.#frameStale = false;

        if (this.#nodes.count !== graph.nodeCount) {
            this.#nodes.grow(graph.nodeCount);
        }

        if (this.#edges.count !== graph.edgeCount) {
            this.#edges.grow(graph.edgeCount);
        }

        const pending = this.#pending;
        if (pending !== null) {
            this.#pending = null;
            this.applyNow(pending.target, pending.op, pending.cause);
        }
    }

    /**
     * What a target resolution reads.
     * @returns The context, built around the frame the selection is synchronized to.
     */
    #context(): TargetContext {
        const { scope, results, match, find, note, layer, region, defaultScope, filterKeeps, records } = this.#sources;

        return {
            graph: this.#frame.graph,
            nodeSpace: this.#frame.nodeSpace,
            edgeSpace: this.#frame.edgeSpace,
            selectedNodes: this.#nodes,
            selectedEdges: this.#edges,
            ...(scope === undefined ? {} : { scope }),
            ...(results === undefined ? {} : { results }),
            ...(match === undefined ? {} : { match }),
            ...(find === undefined ? {} : { find }),
            ...(note === undefined ? {} : { note }),
            ...(layer === undefined ? {} : { layer }),
            ...(region === undefined ? {} : { region }),
            ...(defaultScope === undefined ? {} : { defaultScope }),
            ...(filterKeeps === undefined ? {} : { filterKeeps }),
            ...(records === undefined
                ? {}
                : {
                      edgeValue: (edge: number, path: Path): unknown =>
                          edgeAttributeOf(
                              records,
                              edge,
                              path.startsWith(ATTRIBUTE_PREFIX) ? path.slice(ATTRIBUTE_PREFIX.length) : path,
                          ),
                  }),
        };
    }

    /**
     * The cap this session applies.
     * @returns The cap, as a non-negative whole number of elements.
     * @throws A `GraphtyError` coded `E_OPTION_RANGE` when the session's cap is not one.
     */
    #cap(): number {
        const cap = this.#sources.cap?.() ?? DEFAULT_SELECTION_CAP;

        if (!Number.isInteger(cap) || cap < 0) {
            throw new GraphtyError({
                code: "E_OPTION_RANGE",
                message: `A selection cap is a whole number of elements, not ${String(cap)}.`,
                source: "config",
                details: { option: "selectionCap", value: cap, min: 0 },
            });
        }

        return cap;
    }

    /**
     * Drop members past the cap, nodes kept before edges and each in index order.
     *
     * The order is fixed rather than arbitrary so that selecting the same thing twice truncates
     * to the same elements: a cap that kept a different half each time would make a truncated
     * selection unreproducible, and everything computed from it unrepeatable.
     * @param cap - The most elements to keep.
     * @returns True when anything was dropped.
     */
    #enforceCap(cap: number): boolean {
        if (this.#nodes.size + this.#edges.size <= cap) {
            return false;
        }

        let kept = 0;

        for (let index = 0; index < this.#nodes.count; index++) {
            if (this.#nodes.has(index)) {
                if (kept < cap) {
                    kept += 1;
                } else {
                    this.#nodes.delete(index);
                }
            }
        }

        for (let index = 0; index < this.#edges.count; index++) {
            if (this.#edges.has(index)) {
                if (kept < cap) {
                    kept += 1;
                } else {
                    this.#edges.delete(index);
                }
            }
        }

        return true;
    }

    /**
     * The membership as it stands, detached from the masks.
     * @returns The copy.
     */
    #capture(): CapturedMembership {
        return { nodes: this.#nodes.bytes(), edges: this.#edges.bytes() };
    }

    /**
     * What changed between a captured membership and the one held now.
     *
     * A row that the graph itself dropped is not reported: it has no id any more, and naming the
     * element that now sits at its index would be a lie.
     * @param before - The membership before the mutation.
     * @param originBefore - The origin before the mutation.
     * @param unmatched - The pasted ids that named nothing.
     * @param unresolvedPaths - The paths nothing in this session answers.
     * @param cause - Who asked.
     * @param skipped - A note target's targets not in the graph; undefined for any other target.
     * @returns The delta.
     */
    #delta(
        before: CapturedMembership,
        originBefore: SelectionTarget | null,
        unmatched: readonly string[],
        unresolvedPaths: readonly Path[],
        cause: SelectionCause,
        skipped?: number,
    ): SelectionDelta {
        const added: NodeId[] = [];
        const removed: NodeId[] = [];
        const { nodeSpace, edgeSpace } = this.#frame;

        diffMembership(this.#nodes, before.nodes, (index) => nodeSpace.idOf(index), added, removed);
        diffMembership(this.#edges, before.edges, (index) => edgeSpace.idOf(index), added, removed);

        // Whatever emptied it -- clear(), a click on empty canvas, an undo -- keeps what it took.
        if (removed.length > 0 && this.#nodes.size === 0 && this.#edges.size === 0) {
            this.#previous = Object.freeze({
                nodes: Object.freeze(membersOf(before.nodes, this.#nodes.count, nodeSpace)),
                edges: Object.freeze(membersOf(before.edges, this.#edges.count, edgeSpace)),
            });
        }

        const delta: SelectionDelta = Object.freeze({
            added: Object.freeze(added),
            removed: Object.freeze(removed),
            nodes: this.#nodes.size,
            edges: this.#edges.size,
            truncated: this.#truncated,
            ...(unmatched.length === 0 ? {} : { unmatched: Object.freeze([...unmatched]) }),
            unresolvedPaths: Object.freeze([...unresolvedPaths]),
            ...(skipped === undefined ? {} : { skipped }),
            cause,
            ...(cause === "user" && this.#via !== undefined ? { via: this.#via } : {}),
        });

        if (added.length > 0 || removed.length > 0) {
            this.#sources.onChange?.(delta);
        } else if (!deepEquals(originBefore, this.#origin)) {
            this.#sources.onOriginChange?.(this.#origin);
        }

        return delta;
    }

    /**
     * One entry per attribute the members carry, each compared with the whole graph.
     *
     * The graph-wide average is computed the same way as the members' -- the same function over
     * the values in the same order -- so a selection of every element reports `"equal"` rather than
     * a direction invented by the last bits of two different summations.
     * @param members - The nodes or the edges to summarize.
     * @param kind - Which of the two they are.
     * @returns The entries, in the order the attribute names were first seen.
     */
    #attributeStatistics(
        members: ElementMask<NodeId> | ElementMask<EdgeId>,
        kind: "node" | "edge",
    ): readonly SelectionAttributeStatistics[] {
        const { records } = this.#sources;

        if (records === undefined || members.size === 0) {
            return Object.freeze([]);
        }

        const { graph } = this.#frame;
        const bagOf = (index: number): Readonly<Record<string, unknown>> | undefined =>
            kind === "node" ? records.nodeAttributes(index, graph.ids.idOf(index)) : records.edgeAttributes(index);
        const selected = new Map<string, AttributeAccumulator>();

        for (let index = 0; index < members.count; index++) {
            if (!members.has(index)) {
                continue;
            }

            const bag = bagOf(index);

            if (bag === undefined) {
                continue;
            }

            accumulateBag(selected, bag);
        }

        const numeric = new Set<string>();

        for (const [key, accumulator] of selected) {
            if (!accumulator.nonNumeric && accumulator.numbers.length > 0) {
                numeric.add(key);
            }
        }

        const graphValues = this.#graphValues(bagOf, kind === "node" ? graph.nodeCount : graph.edgeCount, numeric);
        const described: SelectionAttributeStatistics[] = [];

        for (const [key, accumulator] of selected) {
            described.push(Object.freeze(describeAttribute(key, accumulator, graphValues.get(key))));
        }

        return Object.freeze(described);
    }

    /**
     * Every graph-wide value of the attributes the selection summarized numerically.
     * @param bagOf - Reads one element's attribute bag by row.
     * @param count - How many elements of that kind the graph holds.
     * @param wanted - The attribute names to gather.
     * @returns The values by attribute name, in row order.
     */
    #graphValues(
        bagOf: (index: number) => Readonly<Record<string, unknown>> | undefined,
        count: number,
        wanted: ReadonlySet<string>,
    ): ReadonlyMap<string, number[]> {
        const values = new Map<string, number[]>();

        if (wanted.size === 0) {
            return values;
        }

        for (const key of wanted) {
            values.set(key, []);
        }

        for (let index = 0; index < count; index++) {
            const bag = bagOf(index);

            if (bag === undefined) {
                continue;
            }

            for (const key of wanted) {
                const value = bag[key];

                if (typeof value === "number" && Number.isFinite(value)) {
                    values.get(key)?.push(value);
                }
            }
        }

        return values;
    }
}

/**
 * One attribute's entry, numeric or categorical.
 * @param name - The attribute's key.
 * @param accumulator - What the walk over the selection saw.
 * @param graphValues - Every value of the same attribute across the graph, when it is numeric.
 * @returns The entry.
 */
function describeAttribute(
    name: string,
    accumulator: AttributeAccumulator,
    graphValues: readonly number[] | undefined,
): SelectionAttributeStatistics {
    const base = { path: `data.${name}`, plainName: name, count: accumulator.count };

    if (accumulator.nonNumeric || accumulator.numbers.length === 0) {
        return accumulator.tooMany ? base : { ...base, distribution: distributionOf(accumulator.counts) };
    }

    const selected = computeColumnStatistics(arrayColumn(accumulator.numbers));
    const whole = computeColumnStatistics(arrayColumn(graphValues ?? accumulator.numbers));

    return {
        ...base,
        mean: selected.mean,
        median: selected.median,
        sum: compensatedSum(accumulator.numbers),
        min: selected.min,
        max: selected.max,
        graphMean: whole.mean,
        direction: directionOf(selected.mean, whole.mean),
    };
}

/**
 * The total of some numbers, compensated so a long column of small values does not drift.
 * @param numbers - The numbers.
 * @returns Their sum.
 */
function compensatedSum(numbers: readonly number[]): number {
    let sum = 0;
    let compensation = 0;

    for (const value of numbers) {
        const adjusted = value - compensation;
        const total = sum + adjusted;
        compensation = total - sum - adjusted;
        sum = total;
    }

    return sum;
}

/**
 * Who a public call says made the change.
 * @param options - The call's options.
 * @returns `"user"` or `"api"`, the API when absent.
 * @throws A `GraphtyError` coded `E_BAD_COMMAND` for any other cause.
 */
function callerCause(options: SelectionApplyOptions | undefined): "user" | "api" {
    const cause = options?.cause ?? "api";
    if (cause !== "user" && cause !== "api") {
        throw new GraphtyError({
            code: "E_BAD_COMMAND",
            message: `A selection is changed by "user" or "api", not by "${String(cause)}".`,
            source: "run",
            details: { cause, available: ["user", "api"] },
        });
    }
    return cause;
}

/**
 * Check a value is one of the five set operations.
 * @param op - The value to check.
 * @throws A `GraphtyError` coded `E_BAD_COMMAND` when it is not.
 */
function assertOp(op: SelectionOp): void {
    if (!SET_OPS.includes(op)) {
        throw new GraphtyError({
            code: "E_BAD_COMMAND",
            message: `A selection is changed by ${SET_OPS.join(", ")}, not by "${op}".`,
            source: "run",
            details: { op, available: SET_OPS },
        });
    }
}

/**
 * Build the selection one session owns.
 * @param sources - Where to read the graph and the capabilities a target needs.
 * @returns The selection, with nothing selected.
 */
export function createSelectionApi(sources: SelectionSources): SelectionOwner {
    return new Selection(sources);
}

/**
 * Run `fn` as the handling of one canvas input on a session's selection, so its reader changes
 * carry `via`: {@link SelectionOwner.byInput} when the selection is a session's own, else `fn`
 * as it is.
 * @param selection - The selection, as a public session hands it out.
 * @param via - How the input was made.
 * @param fn - The input's handling.
 * @returns What `fn` returned.
 */
export function selectByInput<T>(selection: SelectionApi, via: SelectionVia, fn: () => T): T {
    return selection instanceof Selection ? selection.byInput(via, fn) : fn();
}
