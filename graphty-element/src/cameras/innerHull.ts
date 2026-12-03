import type { FramingSpot } from "./OrbitCameraController";

/**
 * The 26 directions a hull is found in: every one of -1, 0 and 1 on each axis but none.
 */
const DIRECTIONS: readonly (readonly [number, number, number])[] = [-1, 0, 1]
    .flatMap((x) => [-1, 0, 1].flatMap((y) => [-1, 0, 1].map((z) => [x, y, z] as const)))
    .filter(([x, y, z]) => x !== 0 || y !== 0 || z !== 0);

/**
 * A convex solid inside what a fit already frames: its faces, four numbers each (an outward unit normal and the
 * plane's distance along it), and how far inside every face a point must be to count as inside.
 */
export interface InnerHull {
    readonly faces: Float64Array;
    readonly margin: number;
}

type Point = readonly [number, number, number];

/**
 * The outermost point of the spots' blocks in each of the 26 directions, repeats dropped.
 * @param spots - The spots.
 * @returns The points.
 */
function outermostPoints(spots: readonly FramingSpot[]): Point[] {
    const reach = new Float64Array(DIRECTIONS.length).fill(-Infinity);
    const best: Point[] = DIRECTIONS.map(() => [0, 0, 0]);
    for (const { pos, half } of spots) {
        for (let k = 0; k < DIRECTIONS.length; k++) {
            const [dx, dy, dz] = DIRECTIONS[k];
            const r = dx * pos.x + dy * pos.y + dz * pos.z + half * (Math.abs(dx) + Math.abs(dy) + Math.abs(dz));
            if (r > reach[k]) {
                reach[k] = r;
                best[k] = [pos.x + dx * half, pos.y + dy * half, pos.z + dz * half];
            }
        }
    }

    return [...new Map(best.map((p) => [p.join(","), p])).values()];
}

/**
 * The face of the points' hull through three of them, if their plane has every point on one side.
 * @param points - The points.
 * @param a - One of the three.
 * @param b - Another.
 * @param c - The third.
 * @param span - How far the points span: a point a billionth of it off a plane counts as on it.
 * @returns The face (outward unit normal, then distance), null when it is no face, or "flat" when every point is
 *   on the plane.
 */
function faceThrough(points: readonly Point[], a: Point, b: Point, c: Point, span: number): number[] | null | "flat" {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const length = Math.hypot(n[0], n[1], n[2]);
    const flat = span * 1e-9;
    // three points in a line span no plane
    if (length <= flat * span) {
        return null;
    }

    const [nx, ny, nz] = [n[0] / length, n[1] / length, n[2] / length];
    const d = nx * a[0] + ny * a[1] + nz * a[2];
    let above = -Infinity;
    let below = Infinity;
    for (const p of points) {
        const s = nx * p[0] + ny * p[1] + nz * p[2] - d;
        above = Math.max(above, s);
        below = Math.min(below, s);
    }

    if (above <= flat && below >= -flat) {
        return "flat";
    }

    if (above <= flat) {
        return [nx, ny, nz, d];
    }

    return below >= -flat ? [-nx, -ny, -nz, -d] : null;
}

/**
 * The faces of the points' hull: every plane through three of them with all the others on one side; their inner
 * sides meet in the hull. ponytail: every triple of at most 26 points, about 68,000 products; gift wrapping if the
 * directions grow.
 * @param points - The points.
 * @param span - How far they span.
 * @returns Four numbers a face, or null when every point is on one plane.
 */
function hullFaces(points: readonly Point[], span: number): number[] | null {
    const faces: number[] = [];
    for (let i = 0; i < points.length; i++) {
        for (let j = i + 1; j < points.length; j++) {
            for (let k = j + 1; k < points.length; k++) {
                const face = faceThrough(points, points[i], points[j], points[k], span);
                if (face === "flat") {
                    return null;
                }

                if (face !== null) {
                    faces.push(...face);
                }
            }
        }
    }

    return faces;
}

/**
 * The hull of the outermost point of the spots in each of 26 directions (each a point of a spot's block, so inside
 * what a fit frames). Whatever lies strictly inside it lies inside the hull of the spots, so no fit -- the box's
 * corners, the outline the centering weighs, the turning fit's reach -- is moved by it: each is widest at a corner of
 * that hull. Null when the spots span no volume (a flat layout of points), which nothing lies strictly inside.
 * @param spots - The spots, each a node's center and half its size.
 * @returns The hull, or null.
 */
export function innerHull(spots: readonly FramingSpot[]): InnerHull | null {
    if (spots.length < 4) {
        return null;
    }

    const points = outermostPoints(spots);
    const span = Math.max(
        ...[0, 1, 2].map((a) => Math.max(...points.map((p) => p[a])) - Math.min(...points.map((p) => p[a]))),
    );
    if (span <= 0 || !Number.isFinite(span)) {
        return null;
    }

    const faces = hullFaces(points, span);
    return faces === null || faces.length === 0 ? null : { faces: Float64Array.from(faces), margin: span * 1e-6 };
}

/**
 * Whether a box lies strictly inside a hull: all eight of its corners inside every face by the hull's margin.
 * @param hull - The hull, or null (nothing is inside).
 * @param min - The box's smallest corner.
 * @param min.x - Its x.
 * @param min.y - Its y.
 * @param min.z - Its z.
 * @param max - Its largest corner.
 * @param max.x - Its x.
 * @param max.y - Its y.
 * @param max.z - Its z.
 * @returns True when inside.
 */
export function boxInsideHull(
    hull: InnerHull | null,
    min: { x: number; y: number; z: number },
    max: { x: number; y: number; z: number },
): boolean {
    if (hull === null) {
        return false;
    }

    const { faces, margin } = hull;
    for (let f = 0; f < faces.length; f += 4) {
        // the corner furthest along the face's normal
        const x = faces[f] > 0 ? max.x : min.x;
        const y = faces[f + 1] > 0 ? max.y : min.y;
        const z = faces[f + 2] > 0 ? max.z : min.z;
        if (faces[f] * x + faces[f + 1] * y + faces[f + 2] * z > faces[f + 3] - margin) {
            return false;
        }
    }

    return true;
}
