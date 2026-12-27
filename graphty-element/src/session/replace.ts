/**
 * @file Replacing one load with a newer copy of it: which of the load's nodes and edges go, which
 * stay with new values, and which the newer copy adds. Pure planning over plain rows; `SessionData`
 * reads the graph, dispatches the plan as one batch and reports what it counted.
 */

import type { DuplicatePolicy } from "@graphty/graph-format";

import type { EdgeId, NodeId } from "../catalog/types";
import { decideRepeat } from "../data/edgeIdentity";
import { readEndpoint } from "../data/endpoints";
import type { HeldRows } from "./commands/data";
import type { JoinRecord, ReplaceCounts, RowUpdate } from "./types";

/** One of the load's rows as the graph holds it now. */
interface HeldRow<Id> {
    readonly id: Id;
    readonly data: Readonly<Record<string, unknown>>;
}

/** One edge as the graph holds it now. */
interface HeldEdge extends HeldRow<EdgeId> {
    readonly source: NodeId;
    readonly target: NodeId;
}

/** What the plan reads: the load's rows now, the graph around them, and the newer copy's rows. */
export interface ReplaceInput {
    /** The nodes the load supplied that the graph holds. */
    readonly nodes: readonly HeldRow<NodeId>[];
    /** The edges the load supplied that the graph holds. */
    readonly edges: readonly HeldEdge[];
    /** The load's nodes and edges another load also supplied: they stay whatever the copy says. */
    readonly shared: { readonly nodes: ReadonlySet<NodeId>; readonly edges: ReadonlySet<EdgeId> };
    /**
     * For a node another load also supplied, the columns whose value is that other load's (a keep
     * merge left it to an earlier load, or a later update merge wrote over it): the copy's value
     * for them is not written (issue #11507).
     */
    readonly othersColumns?: ReadonlyMap<NodeId, ReadonlySet<string>>;
    /** Every edge the graph holds, by {@link edgeKeyOf}: a copy's edge another load holds is not added. */
    readonly graphPairs: ReadonlySet<string>;
    /** Whether the graph holds a node. */
    readonly hasNode: (id: NodeId) => boolean;
    /** Whether the graph's edges are directed. */
    readonly directed: boolean;
    /** The newer copy's rows, as a draft holds them. */
    readonly held: HeldRows;
    /**
     * The expressions a row's id and ends are read with when the held rows name none, and an edge's
     * own id (`data.knownFields.edgeIdPath` as the copy is read), null or absent when none is.
     */
    readonly paths: {
        readonly nodeId: string;
        readonly source: string;
        readonly target: string;
        readonly edgeId?: string | null;
    };
    /**
     * The rule the load folds a repeated pair of its own by, as its first read did
     * (`data.knownFields.repeatedEdges`); the held rows' own rule wins. `"first"` when absent.
     */
    readonly repeated?: DuplicatePolicy;
    /** `"leave-out"`: an edge naming an end neither the graph nor the copy's node rows hold is left out, as the load leaves it. */
    readonly unmatched?: "add" | "leave-out";
}

/** What replacing does to the graph, and what it counted. */
export interface ReplacePlan {
    readonly removeNodes: readonly NodeId[];
    readonly removeEdges: readonly EdgeId[];
    readonly nodeRows: readonly RowUpdate<NodeId>[];
    readonly edgeRows: readonly RowUpdate<EdgeId>[];
    readonly nodes: ReplaceCounts;
    readonly edges: ReplaceCounts;
}

/**
 * An endpoint pair as a key: both orders are one pair when the graph is undirected.
 * @param source - one end
 * @param target - the other
 * @param directed - whether order counts
 * @returns the key
 */
export function pairKey(source: string | number, target: string | number, directed: boolean): string {
    const ends = [String(source), String(target)];
    // Undirected: the pair in code-unit order, so both orders give one key.
    if (!directed && ends[1] < ends[0]) {
        ends.reverse();
    }

    return ends.join("\u0000");
}

/**
 * An edge as the ingest names a repeat: by its own id at the edge id path when it has one, else
 * by its endpoint pair.
 * @param row - the edge's record
 * @param ends - its ends
 * @param ends.source - its source
 * @param ends.target - its target
 * @param directed - whether order counts
 * @param idPath - the edge id path, or null
 * @returns the key
 */
export function edgeKeyOf(
    row: Readonly<Record<string, unknown>>,
    ends: { readonly source: string | number; readonly target: string | number },
    directed: boolean,
    idPath: string | null,
): string {
    const id = idPath === null ? undefined : readEndpoint(row, idPath);
    // The ids the ingest keys an edge by (`isStorableRecordId`); the \u0001 keeps them apart from pairs.
    return typeof id === "string" || (typeof id === "number" && Number.isFinite(id))
        ? `\u0001${typeof id}:${String(id)}`
        : pairKey(ends.source, ends.target, directed);
}

/**
 * An id read from a row, as text, or null when the row gives none.
 * @param value - what the row gave
 * @returns the text
 */
function idText(value: unknown): string | null {
    return typeof value === "string" || typeof value === "number" || typeof value === "bigint" ? String(value) : null;
}

/**
 * The column an expression reads, quoted (`"from"`) or plain (`from`).
 * @param expression - the expression
 * @returns the column's name
 */
function columnOf(expression: string): string {
    return expression.startsWith('"') && expression.endsWith('"') ? (JSON.parse(expression) as string) : expression;
}

/**
 * Whether a newer row says something other than the record the graph holds, over the row's own
 * columns less the ones that name it (the graph keeps an edge's ends apart from its record).
 * @param row - the newer row
 * @param held - the record held
 * @param naming - the columns that name the row
 * @returns true when a value differs
 */
function differs(
    row: Readonly<Record<string, unknown>>,
    held: Readonly<Record<string, unknown>>,
    naming: ReadonlySet<string>,
): boolean {
    return Object.entries(row).some(
        ([name, value]) => !naming.has(name) && JSON.stringify(value) !== JSON.stringify(held[name]),
    );
}

/** The newer copy's rows: its node rows and edge rows by key, and every id it names. */
interface Copy {
    readonly newNodes: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
    readonly newEdges: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
    /** The ends each of {@link Copy.newEdges} names, by {@link pairKey}. */
    readonly newPairs: ReadonlyMap<string, string>;
    readonly named: ReadonlySet<string>;
}

/**
 * Read the newer copy: its node rows by id (the first of an id), its edge rows by endpoint pair
 * (the first of a pair, or the last when the load's repeat rule replaces the record), and every id
 * a node row or a kept edge names.
 * @param held - the copy's rows
 * @param paths - the expressions a row's id and ends are read with
 * @param paths.nodePath - a node row's id
 * @param paths.sourcePath - an edge row's source
 * @param paths.targetPath - an edge row's target
 * @param paths.edgeIdPath - an edge row's own id, or null
 * @param directed - whether the graph's edges are directed
 * @param repeated - the load's repeat rule
 * @param unmatched - whether an edge to an end nothing holds is left out, and whether the graph holds a node
 * @param unmatched.leaveOut - the load leaves such an edge out
 * @param unmatched.hasNode - whether the graph holds a node
 * @returns the copy
 */
function readCopy(
    held: HeldRows,
    paths: {
        readonly nodePath: string;
        readonly sourcePath: string;
        readonly targetPath: string;
        readonly edgeIdPath: string | null;
    },
    directed: boolean,
    repeated: DuplicatePolicy,
    unmatched: { readonly leaveOut: boolean; readonly hasNode: (id: NodeId) => boolean },
): Copy {
    const newNodes = new Map<string, Readonly<Record<string, unknown>>>();
    const named = new Set<string>();
    for (const row of held.nodes) {
        const id = idText(readEndpoint(row, paths.nodePath));
        if (id !== null) {
            named.add(id);
            if (!newNodes.has(id)) {
                newNodes.set(id, row);
            }
        }
    }

    const newEdges = new Map<string, Readonly<Record<string, unknown>>>();
    const newPairs = new Map<string, string>();
    // The rule the ingest folds a repeat by: only a rule that replaces the record keeps the later row.
    const decision = decideRepeat(repeated, 0, 0);
    const later = decision.kind === "merge" && decision.replaceRecord;
    // An end the row names, and one the load keeps an edge to.
    const kept = (id: string | null): id is string =>
        id !== null && (!unmatched.leaveOut || newNodes.has(id) || unmatched.hasNode(id));
    for (const row of held.edges) {
        const source = idText(readEndpoint(row, paths.sourcePath));
        const target = idText(readEndpoint(row, paths.targetPath));
        if (!kept(source) || !kept(target)) {
            continue;
        }

        named.add(source);
        named.add(target);
        const key = edgeKeyOf(row, { source, target }, directed, paths.edgeIdPath);
        if (later || !newEdges.has(key)) {
            newEdges.set(key, row);
            newPairs.set(key, pairKey(source, target, directed));
        }
    }

    return { newNodes, newEdges, newPairs, named };
}

/**
 * The load's edges: gone, moved, changed or kept, and how many of the copy's edges are new. An edge
 * whose row keeps its id but names other ends is moved: it goes, and the merge that follows adds it
 * at the new ends (#12000), so it counts as changed, not as removed and added.
 * @param input - the load's rows, the graph and the newer copy
 * @param copy - the copy as read
 * @param ends - the columns that name an edge's ends
 * @returns the edges to remove (the moved ones among them), the rows to update, the count added and the count moved
 */
function planEdges(
    input: ReplaceInput,
    copy: Copy,
    ends: ReadonlySet<string>,
): { removeEdges: EdgeId[]; edgeRows: RowUpdate<EdgeId>[]; edgesAdded: number; edgesMoved: number } {
    let edgesMoved = 0;
    const removeEdges: EdgeId[] = [];
    const edgeRows: RowUpdate<EdgeId>[] = [];
    const oldPairs = new Set<string>();
    for (const edge of input.edges) {
        const key = edgeKeyOf(edge.data, edge, input.directed, input.paths.edgeId ?? null);
        oldPairs.add(key);
        const row = copy.newEdges.get(key);
        if (row === undefined) {
            if (!input.shared.edges.has(edge.id)) {
                removeEdges.push(edge.id);
            }
        } else if (
            !input.shared.edges.has(edge.id) &&
            copy.newPairs.get(key) !== pairKey(edge.source, edge.target, input.directed)
        ) {
            removeEdges.push(edge.id);
            edgesMoved++;
        } else if (differs(row, edge.data, ends)) {
            edgeRows.push({ id: edge.id, values: row });
        }
    }

    const edgesAdded = [...copy.newEdges.keys()].filter(
        (key) => !oldPairs.has(key) && !input.graphPairs.has(key),
    ).length;
    return { removeEdges, edgeRows, edgesAdded, edgesMoved };
}

/**
 * The load's nodes: gone, changed or kept.
 * @param input - the load's rows, the graph and the newer copy
 * @param copy - the copy as read
 * @param ids - the columns that name a node
 * @returns the nodes to remove and the rows to update
 */
function planNodes(
    input: ReplaceInput,
    copy: Copy,
    ids: ReadonlySet<string>,
): { removeNodes: NodeId[]; nodeRows: RowUpdate<NodeId>[] } {
    const removeNodes: NodeId[] = [];
    const nodeRows: RowUpdate<NodeId>[] = [];
    for (const node of input.nodes) {
        const copied = copy.newNodes.get(String(node.id));
        const others = input.othersColumns?.get(node.id);
        const row =
            copied === undefined || others === undefined
                ? copied
                : Object.fromEntries(Object.entries(copied).filter(([name]) => ids.has(name) || !others.has(name)));
        if (!copy.named.has(String(node.id))) {
            if (!input.shared.nodes.has(node.id)) {
                removeNodes.push(node.id);
            }
        } else if (row !== undefined && differs(row, node.data, ids)) {
            nodeRows.push({ id: node.id, values: row });
        }
    }

    return { removeNodes, nodeRows };
}

/**
 * Plan a replacement. Edges match by their own id when the edge id path gives one, else by their
 * endpoint pair (a repeated pair is one edge, folded by the load's repeat rule as its first read
 * folded it); nodes match by id.
 * @param input - the load's rows, the graph and the newer copy
 * @returns what goes, what changes and the counts
 */
export function planReplace(input: ReplaceInput): ReplacePlan {
    const { held, paths, directed, repeated } = input;
    const nodePath = held.idPath ?? paths.nodeId;
    const sourcePath = held.source ?? paths.source;
    const targetPath = held.target ?? paths.target;
    // The load's own nodes are not the graph's for leave-out: the replace removes those the copy's
    // node rows drop, so only a node another load also supplied keeps an edge to it.
    const own = new Set(input.nodes.filter((node) => !input.shared.nodes.has(node.id)).map((node) => String(node.id)));
    const edgeIdPath = paths.edgeId ?? null;
    const copy = readCopy(
        held,
        { nodePath, sourcePath, targetPath, edgeIdPath },
        directed,
        held.repeated ?? repeated ?? "first",
        {
            leaveOut: input.unmatched === "leave-out",
            hasNode: (id) => !own.has(String(id)) && input.hasNode(id),
        },
    );
    const { removeEdges, edgeRows, edgesAdded, edgesMoved } = planEdges(
        input,
        copy,
        new Set([columnOf(sourcePath), columnOf(targetPath)]),
    );
    const { removeNodes, nodeRows } = planNodes(input, copy, new Set([columnOf(nodePath)]));

    // A node that goes is one the copy does not name, so every named id the graph lacks is new.
    const nodesAdded = [...copy.named].filter((id) => !input.hasNode(id)).length;

    return {
        removeNodes,
        removeEdges,
        nodeRows,
        edgeRows,
        nodes: { added: nodesAdded, removed: removeNodes.length, changed: nodeRows.length },
        edges: { added: edgesAdded, removed: removeEdges.length - edgesMoved, changed: edgeRows.length + edgesMoved },
    };
}

/**
 * A joined table of edges as its newer copy has it: the copy's rows, and how many of them match
 * two nodes the graph holds. Only a join of edges is replaced row by row; replaceSource joins a
 * newer copy of any other join again (`replaceJoined`), so its record is returned unchanged.
 * ponytail: an end only this join made counts as matched; subtract the join's own nodes if the
 * count must match `joinReport` exactly.
 * @param join - the join as recorded
 * @param held - the newer copy's rows
 * @param hasNode - whether the graph holds a node
 * @param paths - the expressions a row's ends are read with when the held rows name none
 * @returns the join, recounted
 */
export function rejoined(
    join: JoinRecord,
    held: HeldRows,
    hasNode: (id: NodeId) => boolean,
    paths: Pick<ReplaceInput["paths"], "source" | "target">,
): JoinRecord {
    if (join.shape !== "edges") {
        return join;
    }

    const sourcePath = held.source ?? paths.source;
    const targetPath = held.target ?? paths.target;
    const found = (row: Readonly<Record<string, unknown>>, path: string): boolean => {
        const id = idText(readEndpoint(row, path));
        return id !== null && hasNode(id);
    };
    const matched = held.edges.filter((row) => found(row, sourcePath) && found(row, targetPath)).length;
    const columns = [...new Set(held.edges.flatMap((row) => Object.keys(row)))];
    // The ends the newer copy makes join the ones the join made already.
    const ends = held.edges.flatMap((row) => [
        idText(readEndpoint(row, sourcePath)),
        idText(readEndpoint(row, targetPath)),
    ]);
    const made =
        join.made === undefined
            ? undefined
            : [...new Set([...join.made, ...ends.filter((id): id is string => id !== null && !hasNode(id))])];
    return Object.freeze({
        ...join,
        ...(made === undefined ? {} : { made: Object.freeze(made) }),
        rows: held.edges.length,
        matched,
        table: Object.freeze({
            name: join.table.name,
            columns: Object.freeze(columns),
            rows: Object.freeze([...held.edges]),
        }),
    });
}
