import type { NodeBatches } from "./meshes/NodeBatch";
import type { Node } from "./Node";

/**
 * One edge end: its `Node` while one draws it, else its node row, read with no `Node` built.
 */
export type EdgeEnd = Node | number;

/** What an end with no `Node` is read from. */
export interface EdgeEndHost {
    is2D(): boolean;
    getNodeBatches?(): NodeBatches | null;
}

/** Which node rows their own style hides (`UpdateManager.rowHiddenByStyle`). */
export interface StyleHiddenRows {
    rowHiddenByStyle(row: number): boolean;
}

/**
 * Whether an end's own style hides it (`node.visible` false), not a filter: drawn at w = 0, which a pulled or row line
 * reads as no end, while the object path still draws the edge.
 * @param end - The end.
 * A row is read from `hidden`, so its answer is only as current as that set (`UpdateManager.styleHiddenRows` is kept by
 * row index and not remapped by a renumbering freeze until the next repaint).
 * @param hidden - The rows their style hides; none when absent.
 * @returns True when it does.
 */
export function endHiddenByStyle(end: EdgeEnd, hidden: StyleHiddenRows | undefined): boolean {
    return typeof end === "number" ? hidden?.rowHiddenByStyle(end) === true : end.hiddenByStyle;
}

/**
 * Whether an end is drawn behind every edge (`Node.isDrawnBehindEdges`), so a line ends at its outline: a row with no
 * `Node` is never a group, so it is behind only as a 2D node below z-index 0, read from its batch's paint.
 * @param end - The end.
 * @param host - Where a row is read from.
 * @returns True while it is.
 */
export function endBehindEdges(end: EdgeEnd, host: EdgeEndHost): boolean {
    if (typeof end !== "number") {
        return end.isDrawnBehindEdges;
    }

    // No row painted behind edges, the common case, reads no look: 2M map reads at 100k + 1M.
    const batches = host.getNodeBatches?.() ?? null;
    if (batches?.paintedBehindEdges !== true || !host.is2D()) {
        return false;
    }

    // a row not painted yet holds the bootstrap paint, as its `Node` would, which is never behind edges
    return (batches.lookOf(end)?.paint.style.shape?.zIndex ?? 0) < 0;
}

/**
 * Whether an end is drawn at opacity 0 (`Node.drawnOpacity`) or hidden by its own style, so a line ends at its outline
 * (`Edge.bareEnd`), which a pulled or row line, drawn center to center, does not.
 * @param end - The end.
 * @param host - Where a row is read from.
 * @param hidden - The rows their style hides.
 * @param shownByPendingPaint - The end's style hid it, but the paint it has not been drawn with yet shows it again
 *     (`UpdateManager.endShownByPendingPaint`, #10774): its style no longer counts as hiding it.
 * @returns True while it is.
 */
export function endInvisible(
    end: EdgeEnd,
    host: EdgeEndHost,
    hidden: StyleHiddenRows | undefined,
    shownByPendingPaint = false,
): boolean {
    if (!shownByPendingPaint && endHiddenByStyle(end, hidden)) {
        return true;
    }

    if (typeof end !== "number") {
        return end.drawnOpacity <= 0;
    }

    const batches = host.getNodeBatches?.() ?? null;
    const column = batches?.columnRowOf(end);
    return column !== undefined && batches !== null && batches.columnOpacityOf(column) <= 0;
}

/**
 * Whether an end keeps its edge off the batched fast path (a pulled line or a row line) and on the objects path: it is
 * drawn behind edges or invisible, so the line ends at its outline rather than its center (#8822, #9675).
 * @param end - The end.
 * @param host - Where a row is read from.
 * @param hidden - The rows their style hides.
 * @param shownByPendingPaint - See {@link endInvisible}.
 * @returns True when it does.
 */
export function endForcesObjects(
    end: EdgeEnd,
    host: EdgeEndHost,
    hidden: StyleHiddenRows | undefined,
    shownByPendingPaint = false,
): boolean {
    return endBehindEdges(end, host) || endInvisible(end, host, hidden, shownByPendingPaint);
}
