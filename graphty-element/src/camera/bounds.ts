/**
 * @file Measuring the box a camera view is asked to frame.
 *
 * A view never measures anything itself: it is handed a {@link GraphBounds} and decides where the
 * viewer stands from that. Putting the measurement here rather than inside each view is what lets
 * a view frame a SUBSET -- the element measures over whatever elements the caller scoped to and
 * hands the smaller box in, and every view, the element's own and a third party's alike, frames
 * the subset with no code of its own.
 *
 * NOTHING HERE NAMES A BABYLON TYPE. The caller reads positions off its meshes and passes plain
 * numbers, so this module -- and therefore every view that reads its output -- stays resolvable
 * in Node.
 */

import type { GraphBounds, Vec3 } from "./types";

/**
 * Half the width of the box an unmeasured graph is framed against.
 *
 * Twenty units square, centered on the origin, is the box the element has always used when there
 * was nothing to measure, and every built-in view's arithmetic is calibrated against it. A view
 * that wants to behave differently for "nothing to frame" reads `measured === 0` rather than
 * recognizing these numbers.
 */
const DEFAULT_EXTENT = 10;

/** The boxes that stand in for a single point: the point is their content, not their corners. */
const pointBoxes = new WeakSet<GraphBounds>();

/**
 * Whether a box is the default box moved onto a single point (one node, or every node in one place).
 * Its corners are not content: a view that centers the picture of the box's corners puts the point
 * off center, because the corners nearer the camera project larger.
 * @param bounds - The box a view was handed.
 * @returns True for a box around a single point.
 */
export function isPointBox(bounds: GraphBounds): boolean {
    return pointBoxes.has(bounds);
}

/** What a box was measured over, kept apart: the points themselves and each drawn box. */
interface Measured {
    readonly points: readonly Vec3[];
    readonly boxes: readonly { readonly min: Vec3; readonly max: Vec3 }[];
}

const measuredOver = new WeakMap<GraphBounds, Measured>();

/**
 * The points a box was measured over and the drawn boxes it was grown by, apart: `points` holds
 * both, each box as its eight corners, which seen from a turned view stand well outside a round
 * node and frame it smaller than it is.
 * @param bounds - The box a view was handed.
 * @returns Both lists, or undefined for a box {@link measureBounds} did not grow.
 */
export function measuredOf(bounds: GraphBounds): Measured | undefined {
    return measuredOver.get(bounds);
}

/**
 * The box around nothing: what an empty graph, and one whose nodes have no positions yet, both
 * get.
 * @returns The element's default bounding box, marked as measured over no elements.
 */
function defaultBounds(): GraphBounds {
    return Object.freeze({
        min: { x: -DEFAULT_EXTENT, y: -DEFAULT_EXTENT, z: -DEFAULT_EXTENT },
        max: { x: DEFAULT_EXTENT, y: DEFAULT_EXTENT, z: DEFAULT_EXTENT },
        center: { x: 0, y: 0, z: 0 },
        size: { x: DEFAULT_EXTENT * 2, y: DEFAULT_EXTENT * 2, z: DEFAULT_EXTENT * 2 },
        maxDimension: DEFAULT_EXTENT * 2,
        measured: 0,
    });
}

/**
 * The axis-aligned box around a set of points, grown to take in the boxes the elements are drawn in.
 * @param points - Where the elements being framed are, in world units.
 * @param boxes - The boxes the elements take up, in world units: a big node at the edge of the
 *   graph reaches past its center. They never shrink the box the points give.
 * @returns The box, its center and its sides. With no points at all this is the element's default
 *   box with `measured` zero, which is what the built-in views have always framed an empty graph
 *   against. When every point is in the same place it is that default box moved onto the point.
 */
export function measureBounds(
    points: Iterable<Vec3>,
    boxes: Iterable<{ readonly min: Vec3; readonly max: Vec3 }> = [],
): GraphBounds {
    const bounds = measurePoints(points);
    if (bounds.measured === 0) {
        return bounds;
    }

    const min = { ...bounds.min };
    const max = { ...bounds.max };
    let grown = false;
    const drawn: { readonly min: Vec3; readonly max: Vec3 }[] = [];
    for (const box of boxes) {
        drawn.push(box);
    }
    // One pass per axis over plain numbers: a loop over the axis names per box was a tenth of a Fit at 100,000 nodes.
    for (const axis of ["x", "y", "z"] as const) {
        let [low, high] = [min[axis], max[axis]];
        for (const box of drawn) {
            low = Math.min(low, box.min[axis]);
            high = Math.max(high, box.max[axis]);
        }
        grown ||= low < min[axis] || high > max[axis];
        min[axis] = low;
        max[axis] = high;
    }

    const kept = (result: GraphBounds): GraphBounds => {
        if (bounds.points === undefined || drawn.length === 0) {
            return Object.freeze(result);
        }

        // The points with every box's corners, listed only when a view reads them: the views that
        // frame a turned picture read the points and the boxes apart (`measuredOf`), and listing
        // 800,000 corners of 100,000 nodes cost a Fit about a tenth of a second.
        const { points } = bounds;
        let spots: Vec3[] | undefined;
        const lazy = Object.defineProperty({ ...result }, "points", {
            enumerable: true,
            get: (): Vec3[] => (spots ??= [...points, ...drawn.flatMap((box) => cornersOf(box))]),
        });
        const frozen = Object.freeze(lazy) as GraphBounds;
        measuredOver.set(frozen, { points, boxes: drawn });
        return frozen;
    };

    if (!grown) {
        return kept(bounds);
    }

    const size = { x: max.x - min.x, y: max.y - min.y, z: max.z - min.z };
    return kept({
        min,
        max,
        center: { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2, z: (min.z + max.z) / 2 },
        size,
        maxDimension: Math.max(size.x, size.y, size.z),
        measured: bounds.measured,
    });
}

/**
 * The eight corners of a box.
 * @param box - The box.
 * @returns Its corners.
 */
function cornersOf(box: Pick<GraphBounds, "min" | "max">): Vec3[] {
    const corners: Vec3[] = [];
    for (const x of [box.min.x, box.max.x]) {
        for (const y of [box.min.y, box.max.y]) {
            for (const z of [box.min.z, box.max.z]) {
                corners.push({ x, y, z });
            }
        }
    }

    return corners;
}

/**
 * The axis-aligned box around a set of points (see {@link measureBounds}).
 * @param points - Where the elements being framed are, in world units.
 * @returns The box.
 */
function measurePoints(points: Iterable<Vec3>): GraphBounds {
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    const list: Vec3[] = [];

    for (const point of points) {
        list.push(point);
        minX = Math.min(minX, point.x);
        minY = Math.min(minY, point.y);
        minZ = Math.min(minZ, point.z);
        maxX = Math.max(maxX, point.x);
        maxY = Math.max(maxY, point.y);
        maxZ = Math.max(maxZ, point.z);
    }

    const measured = list.length;

    if (measured === 0) {
        return defaultBounds();
    }

    if (minX === maxX && minY === maxY && minZ === maxZ) {
        // A box around one point has no size, and every view divides by or scales with it: the
        // 2D zoom came out infinite and the 3D camera stood on the node. Framing one node is
        // what `zoomToNodes(id)` is for, so a point gets the default box, centered on it.
        const center = { x: minX, y: minY, z: minZ };
        const offset = (by: number): Vec3 => ({ x: minX + by, y: minY + by, z: minZ + by });

        const box = Object.freeze({
            min: offset(-DEFAULT_EXTENT),
            max: offset(DEFAULT_EXTENT),
            center,
            size: { x: DEFAULT_EXTENT * 2, y: DEFAULT_EXTENT * 2, z: DEFAULT_EXTENT * 2 },
            maxDimension: DEFAULT_EXTENT * 2,
            measured,
        });
        pointBoxes.add(box);
        return box;
    }

    const size = { x: maxX - minX, y: maxY - minY, z: maxZ - minZ };

    return Object.freeze({
        min: { x: minX, y: minY, z: minZ },
        max: { x: maxX, y: maxY, z: maxZ },
        center: { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 },
        size,
        maxDimension: Math.max(size.x, size.y, size.z),
        measured,
        points: list,
    });
}
