/**
 * The style tree's rows as the Graph place reads them, from graphty-element's `styles.tree()`.
 * The element owns the order, the pins, the locks and the eyes; nothing here orders layers or
 * counts over the graph. The helpers only find a row, read the state its folders pass down, and
 * turn the tree control's top-first move into the element's bottom-first place.
 */

import {
    type GraphSession,
    type Layer,
    type LayerId,
    RESULT_SHAPE_CONTRACTS,
    type RowTarget,
    type Run,
    type StyleRow,
    type StyleRowPlace,
} from "@graphty/graphty-element/session";

import { count } from "../inspector/words";

/**
 * A run's kind, the one the inspector's header reads: a grouping, or a run whose primary field is
 * not one value per element (a path, a set), is a run row; one value per element is a measure row.
 * @param run - the run.
 * @returns the kind.
 */
export function runRowKind(run: Run): "measure-row" | "run-row" {
    if (run.record.summary?.groups !== undefined) {
        return "run-row";
    }
    return RESULT_SHAPE_CONTRACTS[run.shape].primaryField === "value" ? "measure-row" : "run-row";
}

/**
 * The tree row of the layer a run paints one group with (a run that paints each group as a layer
 * of its own, in the run's folder), or undefined when the run paints none for it.
 * @param session - the element's session.
 * @param run - the grouping run.
 * @param group - the group's value.
 * @returns the row's id.
 */
export function groupRowOf(session: GraphSession, run: string, group: string | number): string | undefined {
    const owned = session.runs.bindings(run);
    const own = session.styles
        .list()
        .find(
            (layer) =>
                owned.includes(layer.id) &&
                layer.selector.match === "rule" &&
                layer.selector.where.kind === "categories" &&
                layer.selector.where.values.includes(String(group)),
        );
    return own === undefined ? undefined : (own.row ?? own.id);
}

/**
 * The run and group a layer paints, when it is one a grouping run made for one of its groups (the
 * layer `groupRowOf` finds), else undefined.
 * @param session - the element's session.
 * @param layer - the layer.
 * @returns the run and the group, as the run's summary spells it.
 */
export function layerGroupOf(
    session: GraphSession,
    layer: Layer,
): { readonly run: Run; readonly group: string | number } | undefined {
    const { selector } = layer;
    if (selector.match !== "rule" || selector.where.kind !== "categories" || selector.where.values.length !== 1) {
        return undefined;
    }
    const [value] = selector.where.values;
    const run = session.runs.list().find((r) => session.runs.bindings(r.id).includes(layer.id));
    const group = run?.result?.summary().groups?.find((g) => String(g.group) === value)?.group;
    return run === undefined || group === undefined ? undefined : { run, group };
}

/** A row found in the tree, with the folders holding it, outermost first. */
export interface FoundRow {
    readonly row: StyleRow;
    readonly folders: readonly StyleRow[];
}

/**
 * Finds a row anywhere in the tree.
 * @param rows - the rows (either order).
 * @param id - the row's id.
 * @param folders - the folders holding `rows`, outermost first.
 * @returns the row and the folders holding it, or undefined.
 */
export function findTreeRow(
    rows: readonly StyleRow[],
    id: string,
    folders: readonly StyleRow[] = [],
): FoundRow | undefined {
    for (const row of rows) {
        if (row.id === id) {
            return { row, folders };
        }
        const inner = findTreeRow(row.children, id, [...folders, row]);
        if (inner !== undefined) {
            return inner;
        }
    }
    return undefined;
}

/**
 * Whether a row paints nothing because it, or a folder holding it, is hidden.
 * @param found - the row.
 * @returns true when hidden.
 */
export function isHidden(found: FoundRow): boolean {
    return found.row.hidden || found.folders.some((folder) => folder.hidden);
}

/**
 * Whether a row refuses edits because it, or a folder holding it, is locked.
 * @param found - the row.
 * @returns true when locked.
 */
export function isLocked(found: FoundRow): boolean {
    return found.row.locked || found.folders.some((folder) => folder.locked);
}

/**
 * How many layer rows a folder holds, at any depth.
 * @param row - the folder.
 * @returns the count.
 */
export function layerCount(row: StyleRow): number {
    return row.children.reduce((sum, child) => sum + (child.kind === "layer" ? 1 : layerCount(child)), 0);
}

/** A move as the tree control reports it: `index` counts the new parent's rows top first, without the row. */
export interface TopFirstMove {
    readonly id: string;
    readonly parentId: string | null;
    readonly index: number;
}

/**
 * Where a move the tree control reports lands in the element's terms (bottom first), or
 * undefined for a move it would refuse or clamp: into a layer, or out of the row's pin band. An
 * unpinned row may not land among rows pinned to the top or the bottom, and a pinned row stays in
 * its own band, so a drop is either exactly where the element puts it or no drop at all.
 * @param tree - the element's tree, bottom first.
 * @param move - the move, top first.
 * @returns the place, or undefined.
 */
export function placeOf(tree: readonly StyleRow[], move: TopFirstMove): StyleRowPlace | undefined {
    const moving = findTreeRow(tree, move.id);
    const parent = move.parentId === null ? undefined : findTreeRow(tree, move.parentId);
    if (moving === undefined || (move.parentId !== null && parent?.row.kind !== "folder")) {
        return undefined;
    }
    const others = (parent?.row.children ?? tree).filter((row) => row.id !== move.id);
    const index = others.length - move.index;
    const bottom = others.filter((row) => row.pin === "bottom").length;
    const top = others.filter((row) => row.pin === "top").length;
    const { pin } = moving.row;
    let fits: boolean;
    if (pin === "bottom") {
        fits = index <= bottom;
    } else if (pin === "top") {
        fits = index >= others.length - top;
    } else {
        fits = index >= bottom && index <= others.length - top;
    }
    return fits && index >= 0 && index <= others.length ? { parent: move.parentId, index } : undefined;
}

/**
 * The layers a layer row paints with: both parts of a row on nodes and edges, else its one layer.
 * @param session - the element's session.
 * @param id - the row's id.
 * @returns the layer ids, or empty when the stack holds no such row.
 */
export function rowLayers(session: GraphSession, id: string): string[] {
    const parts = session.styles.parts(id);
    if (parts === undefined) {
        return [];
    }
    return [parts.node, parts.edge].filter((layer): layer is string => layer !== undefined);
}

/**
 * The words heading the panel of several rows: how many layers an edit there reaches, through
 * folders at every depth, as the panel's scope line counts them ("11 layers").
 * @param session - the element's session.
 * @param ids - the rows' ids.
 * @returns the words.
 */
export function rowsHeading(session: GraphSession, ids: readonly string[]): string {
    const tree = session.styles.tree();
    const known = ids.filter((id) => findTreeRow(tree, id) !== undefined);
    return count(known.length === 0 ? 0 : session.styles.layersUnder(known).length, "layer");
}

/**
 * A tree row's name, or "Gone".
 * @param session - the element's session.
 * @param id - the row's id.
 * @returns the name.
 */
export function rowName(session: GraphSession, id: string): string {
    const found = findTreeRow(session.styles.tree(), id);
    if (found === undefined) {
        return "Gone";
    }
    return found.row.name;
}

/**
 * The halves of a layer row that paint: those that set or encode at least one property. A half
 * that is on but writes nothing ("Edges: 0 styles") paints nothing, so it is left out.
 * @param session - the element's session.
 * @param id - the row's id.
 * @returns the painting halves' layer ids.
 */
export function paintingParts(session: GraphSession, id: string): { node?: LayerId; edge?: LayerId } {
    const parts = session.styles.parts(id);
    const writes = (layer: LayerId | undefined): layer is LayerId => {
        const found = layer === undefined ? undefined : session.styles.get(layer);
        return Object.keys(found?.set ?? {}).length + Object.keys(found?.encode ?? {}).length > 0;
    };
    return {
        ...(writes(parts?.node) ? { node: parts.node } : {}),
        ...(writes(parts?.edge) ? { edge: parts.edge } : {}),
    };
}

/**
 * The halves of a layer row the reader is building: those that write a property, and those
 * narrowed by a condition (a layer whose edge card is filled is an edge layer before it sets
 * anything, and stays one when a node look is added); with neither, every half it is on, so a new
 * layer still says what it will paint.
 * @param session - the element's session.
 * @param id - the row's id.
 * @returns the halves' layer ids, empty for a row the stack does not hold.
 */
function builtParts(session: GraphSession, id: string): { node?: LayerId; edge?: LayerId } {
    const painting = paintingParts(session, id);
    const parts = session.styles.parts(id);
    const built = (layer: LayerId | undefined, writes: LayerId | undefined): layer is LayerId =>
        layer !== undefined && (writes !== undefined || session.styles.get(layer)?.selector.match !== "everything");
    const chosen = {
        ...(built(parts?.node, painting.node) ? { node: parts.node } : {}),
        ...(built(parts?.edge, painting.edge) ? { edge: parts.edge } : {}),
    };
    if (chosen.node !== undefined || chosen.edge !== undefined) {
        return chosen;
    }
    return {
        ...(parts?.node === undefined ? {} : { node: parts.node }),
        ...(parts?.edge === undefined ? {} : { edge: parts.edge }),
    };
}

/**
 * What a layer row paints: nodes, edges or both, counting the halves the reader is building
 * (`builtParts`).
 * @param session - the element's session.
 * @param id - the row's id.
 * @returns the kinds, or undefined for a row the stack does not hold.
 */
export function paintedTarget(session: GraphSession, id: string): RowTarget | undefined {
    const target = session.styles.parts(id)?.target;
    const { node, edge } = builtParts(session, id);
    if (target === undefined || (node === undefined && edge === undefined)) {
        return target;
    }
    if (node !== undefined && edge !== undefined) {
        return "both";
    }
    return node === undefined ? "edge" : "node";
}

/**
 * A layer's kind in words, from what it paints: "Node layer", "Edge layer" or "Node and edge
 * layer". Never where it came from: every layer is equal.
 * @param session - the element's session.
 * @param id - the row's id.
 * @returns the words, or undefined for a row the stack does not hold.
 */
export function layerKindWords(session: GraphSession, id: string): string | undefined {
    const target = paintedTarget(session, id);
    if (target === undefined) {
        return undefined;
    }
    return { node: "Node layer", edge: "Edge layer", both: "Node and edge layer" }[target];
}

/**
 * What a row's kind glyph stands for, as its tooltip says it.
 * @param session - the element's session.
 * @param row - the row.
 * @returns the words.
 */
export function kindGlyphWords(session: GraphSession, row: StyleRow): string {
    if (row.kind === "folder") {
        return "Folder";
    }
    const target = paintedTarget(session, row.id);
    return target === undefined
        ? "Layer"
        : { node: "Paints nodes", edge: "Paints edges", both: "Paints nodes and edges" }[target];
}

/** What one layer row paints, read from the element's counts. */
export interface Paints {
    readonly nodes: number | undefined;
    readonly edges: number | undefined;
    /** Every property it writes is painted over by rows above (and it is shown). */
    readonly paintedOver: boolean;
    /** The names of the layers the picture shows instead, the most elements first. */
    readonly paintedBy: readonly string[];
}

/**
 * What a layer row paints: how many of the nodes and edges drawn its parts match, and whether
 * every property it writes is painted over above it (`styles.counts`).
 * @param session - the element's session.
 * @param row - the layer row.
 * @returns the facts.
 */
export function paintsOf(session: GraphSession, row: StyleRow): Paints {
    // Only the halves the reader is building count: those that write, else those with a condition.
    const parts = builtParts(session, row.id);
    const read = (layer: string | undefined): ReturnType<GraphSession["styles"]["counts"]> | undefined =>
        layer === undefined ? undefined : session.styles.counts(layer);
    const node = read(parts.node);
    const edge = read(parts.edge);
    const painted = [node, edge].flatMap((c) => (c === undefined ? [] : Object.values(c.painted)));
    // A row that matches nothing paints nothing, so nothing of it is painted over.
    const matched = (node?.matched ?? 0) + (edge?.matched ?? 0);
    const by = [node, edge].flatMap((c) => c?.paintedBy ?? []).map((id) => session.styles.get(id)?.name ?? id);
    // Counted over the graph the filter leaves drawn, the base Which nodes and the key count over.
    return {
        nodes: node === undefined ? undefined : (node.visible?.matched ?? node.matched),
        edges: edge === undefined ? undefined : (edge.visible?.matched ?? edge.matched),
        paintedOver: matched > 0 && painted.length > 0 && painted.every((n) => n === 0),
        paintedBy: [...new Set(by)],
    };
}

/**
 * The words for what a layer paints: "5 nodes, 4 edges".
 * @param paints - the facts.
 * @returns the words.
 */
export function paintsWords(paints: Paints): string {
    const words = [
        ...(paints.nodes === undefined ? [] : [count(paints.nodes, "node")]),
        ...(paints.edges === undefined ? [] : [count(paints.edges, "edge")]),
    ];
    return words.length === 0 ? "paints nothing" : words.join(", ");
}
