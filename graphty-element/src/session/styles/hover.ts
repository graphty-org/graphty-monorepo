/**
 * The hovered node's neighborhood, as a `{ match: "hover" }` style layer reads it: the node, its
 * neighbors and the edges that touch it, by dense index over the snapshot the session holds now.
 *
 * Nothing here reaches Babylon.js, Lit or the DOM.
 */

import type { AdjacencyView, GraphSnapshot } from "@graphty/graph-format";

import type { LiveHover } from "./predicate";
import type { ElementIndices } from "./repaint";

/**
 * Sets one node's row of an adjacency: the far end and the edge of each of its arcs.
 * @param adjacency - The forward or reverse adjacency.
 * @param node - The node's dense index.
 * @param hover - The neighborhood being filled or cleared.
 * @param value - 1 to mark the row, 0 to clear it.
 */
function setRow(adjacency: AdjacencyView, node: number, hover: LiveHover, value: 0 | 1): void {
    const { rowPtr, colIdx, arcToEdge } = adjacency;
    for (let arc = rowPtr[node]; arc < rowPtr[node + 1]; arc++) {
        hover.neighbors[colIdx[arc]] = value;
        hover.edges[arcToEdge[arc]] = value;
    }
}

/**
 * Sets the neighborhood of one node: its own row, plus its row in the reverse adjacency when the
 * graph is directed so in-neighbors count as well as out-neighbors. O(degree), not a whole-graph pass.
 * @param graph - The snapshot.
 * @param node - The node's dense index.
 * @param hover - The neighborhood being filled or cleared.
 * @param value - 1 to mark it, 0 to clear it.
 */
function setNeighborhood(graph: GraphSnapshot, node: number, hover: LiveHover, value: 0 | 1): void {
    hover.neighbors[node] = value;
    setRow(graph, node, hover, value);
    if (graph.directed) {
        setRow(graph.reverse(), node, hover, value);
    }
}

/**
 * The hover state a session's style layers read: the neighborhood of the hovered node. The node-
 * and edge-sized arrays are allocated once per snapshot; a hover change clears the previous node's
 * neighborhood and marks the new one, so it costs O(degree), not O(nodes + edges).
 * @param snapshot - The snapshot the session holds now.
 * @param hoveredIndex - The hovered node's dense index now, or undefined.
 * @returns The reader. The neighborhood it returns is valid until the hovered node or the snapshot
 *     changes: read it, do not keep it.
 */
export function createHoverSource(
    snapshot: () => GraphSnapshot,
    hoveredIndex: () => number | undefined,
): () => LiveHover | null {
    let cached: { graph: GraphSnapshot; hover: LiveHover } | null = null;

    return () => {
        const index = hoveredIndex();
        if (index === undefined) {
            return null;
        }

        const graph = snapshot();
        if (cached?.graph !== graph) {
            const hover = {
                node: index,
                neighbors: new Uint8Array(graph.nodeCount),
                edges: new Uint8Array(graph.edgeCount),
            };
            setNeighborhood(graph, index, hover, 1);
            cached = { graph, hover };
        } else if (cached.hover.node !== index) {
            setNeighborhood(graph, cached.hover.node, cached.hover, 0);
            const hover = { ...cached.hover, node: index };
            setNeighborhood(graph, index, hover, 1);
            cached = { graph, hover };
        }

        return cached.hover;
    };
}

/**
 * Collect the rows a `{ match: "hover" }` layer can paint differently when one node gains or loses
 * the pointer: the node, its neighbors and the edges that touch it, as {@link createHoverSource}
 * marks them. O(degree).
 * @param graph - The snapshot.
 * @param node - The node's dense index.
 * @param rows - The node and edge rows collected so far, added to.
 * @param rows.node - Node rows.
 * @param rows.edge - Edge rows.
 */
function collectHoverRows(
    graph: GraphSnapshot,
    node: number,
    rows: { readonly node: Set<number>; readonly edge: Set<number> },
): void {
    rows.node.add(node);
    const adjacencies: AdjacencyView[] = graph.directed ? [graph, graph.reverse()] : [graph];
    for (const { rowPtr, colIdx, arcToEdge } of adjacencies) {
        for (let arc = rowPtr[node]; arc < rowPtr[node + 1]; arc++) {
            rows.node.add(colIdx[arc]);
            rows.edge.add(arcToEdge[arc]);
        }
    }
}

/** The nodes the hover layers follow, by row: the hovered one, and the hovered else a lone selected one. */
export interface HoverFollowed {
    readonly hovered?: number;
    readonly focus?: number;
}

/**
 * The rows the `{ match: "hover" }` layers can paint differently after the followed nodes moved:
 * the old and new node's neighborhoods, for each layer whose followed node moved.
 * @param graph - The snapshot both readings are by.
 * @param selectors - The hover layers' selectors.
 * @param before - What they were last repainted from.
 * @param now - What they follow now.
 * @returns The rows, or null when every element must be repainted (an inverted layer turned on or off).
 */
export function hoverRowsToRepaint(
    graph: GraphSnapshot,
    selectors: readonly { readonly invert?: boolean; readonly orSelected?: boolean }[],
    before: HoverFollowed,
    now: HoverFollowed,
): { node: number[]; edge: number[] } | null {
    const rows = { node: new Set<number>(), edge: new Set<number>() };
    for (const selector of selectors) {
        const followed = selector.orSelected === true ? "focus" : "hovered";
        const was = before[followed];
        const is = now[followed];
        if (was === is) {
            continue;
        }

        if (selector.invert === true && (was === undefined || is === undefined)) {
            return null;
        }

        for (const at of [was, is]) {
            if (at !== undefined) {
                collectHoverRows(graph, at, rows);
            }
        }
    }

    return { node: [...rows.node], edge: [...rows.edge] };
}

/**
 * Coalesce hover repaints: rows asked for while an earlier hover pass is still waiting its turn
 * join that pass, so a run of pointer moves during a long pass costs one more pass, not one per
 * move. The pass reads which rows to paint when it begins, and reads the pointer as it paints.
 * @param start - Queues one pass over the rows it is handed when the pass begins; settles when it ends.
 * @param counts - The element counts now, for a pass over every element.
 * @returns Ask for rows, or null for every element.
 */
export function coalescedHoverRepaint(
    start: (dirty: ElementIndices) => Promise<unknown>,
    counts: () => { readonly nodeCount: number; readonly edgeCount: number },
): (rows: { readonly node: readonly number[]; readonly edge: readonly number[] } | null) => void {
    let waiting: { node: Set<number>; edge: Set<number>; every: boolean } | null = null;

    return (rows) => {
        if (waiting !== null) {
            waiting.every ||= rows === null;
            for (const at of rows?.node ?? []) {
                waiting.node.add(at);
            }
            for (const at of rows?.edge ?? []) {
                waiting.edge.add(at);
            }
            return;
        }

        const pass = { node: new Set(rows?.node), edge: new Set(rows?.edge), every: rows === null };
        waiting = pass;
        let taken: ElementIndices | null = null;
        const take = (): ElementIndices => {
            if (taken === null) {
                if (waiting === pass) {
                    waiting = null;
                }
                const all = (count: number): number[] => Array.from({ length: count }, (_, index) => index);
                const { nodeCount, edgeCount } = counts();
                taken = pass.every
                    ? { node: all(nodeCount), edge: all(edgeCount) }
                    : { node: [...pass.node], edge: [...pass.edge] };
            }
            return taken;
        };
        const settle = (): void => {
            // A pass that ended without beginning (the session closed) takes no more rows.
            if (waiting === pass) {
                waiting = null;
            }
        };
        start({
            get node() {
                return take().node;
            },
            get edge() {
                return take().edge;
            },
        }).then(settle, settle);
    };
}
