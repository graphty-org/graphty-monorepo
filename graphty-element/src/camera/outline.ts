/**
 * @file The convex outline of a cloud of points seen along one screen axis and in depth, which is all a fit needs:
 * every quantity a fit weighs over the points (the widest place along the axis, the widest tangent at any depth) is
 * widest at a corner of their outline. NOTHING HERE NAMES A BABYLON TYPE.
 */

/**
 * The corners on the outline of all of them, as seen along one screen axis and in depth: the convex hull of the
 * points `(x, depth)`. A fit's centering needs no other corner: its tangent `(x - offset) / depth`, with every depth
 * positive, is widest over the corners at a corner of their hull, and so are the smallest and largest `x` and
 * the greatest depth. A fit of a moving 20,000-node graph halved over all 160,000 corners some 60 times on each axis,
 * every frame (issue #9420); the outline holds tens of corners.
 * @param corners - The corners.
 * @param corners.xs - Each one's place along the axis.
 * @param corners.depths - Each one's depth.
 * @returns The hull's corners, collinear ones kept.
 */
export function outline(corners: { xs: Float64Array; depths: Float64Array }): { x: number; depth: number }[] {
    type Corner = { x: number; depth: number };
    const { xs, depths } = corners;
    const count = xs.length;
    const at = (i: number): Corner => ({ x: xs[i], depth: depths[i] });
    // drop every corner strictly inside a polygon of extreme corners first, which is most of them, so the sort below
    // sees few (Akl and Toussaint). Extremes in RING_DIRECTIONS directions, not only the four along the axes: a round
    // cloud of 800,000 corners kept a third of them outside the four's quadrilateral, and sorting those was most of
    // a Fit at 100,000 nodes (#10801).
    const ring = extremeRing(xs, depths);
    const turnAt = (ox: number, oz: number, ax: number, az: number, bx: number, bz: number): number =>
        (ax - ox) * (bz - oz) - (az - oz) * (bx - ox);
    const turn = (o: Corner, a: Corner, b: Corner): number => turnAt(o.x, o.depth, a.x, a.depth, b.x, b.depth);
    // each edge of the polygon once, as `turnAt` reads it: where it starts and which way it runs
    const sides = ring.length;
    const [fromX, fromZ, alongX, alongZ] = [0, 0, 0, 0].map(() => new Float64Array(sides));
    for (let r = 0; r < sides; r++) {
        const [o, a] = [ring[r], ring[(r + 1) % sides]];
        [fromX[r], fromZ[r], alongX[r], alongZ[r]] = [xs[o], depths[o], xs[a] - xs[o], depths[a] - depths[o]];
    }
    const kept: Corner[] = [];
    for (let i = 0; i < count; i++) {
        const [x, z] = [xs[i], depths[i]];
        let inside = sides >= 3;
        for (let r = 0; r < sides && inside; r++) {
            inside = alongX[r] * (z - fromZ[r]) - alongZ[r] * (x - fromX[r]) > 0;
        }

        if (!inside) {
            kept.push(at(i));
        }
    }

    kept.sort((a, b) => a.x - b.x || a.depth - b.depth);
    // boxes share corners' places: a repeated corner makes every turn after it 0, so nothing behind it is dropped
    const distinct = kept.filter((c, i) => i === 0 || c.x !== kept[i - 1].x || c.depth !== kept[i - 1].depth);

    // Andrew's monotone chain; a corner is dropped only on a strict turn the wrong way
    const chain = (from: Corner[]): Corner[] => {
        const out: Corner[] = [];
        for (const c of from) {
            while (out.length >= 2 && turn(out.at(-2) as Corner, out.at(-1) as Corner, c) < 0) {
                out.pop();
            }

            out.push(c);
        }

        return out;
    };
    return [...chain(distinct), ...chain([...distinct].reverse())];
}

/** How many directions the polygon {@link outline} drops the inner corners with has its extremes in. */
const RING_DIRECTIONS = 16;

/**
 * The corners furthest out in each of {@link RING_DIRECTIONS} directions, counterclockwise, each once: a convex
 * polygon inside the outline. The directions are spread over the cloud's own spans, so a cloud far wider than it is
 * deep still gets a round polygon.
 * @param xs - Each corner's place along the axis.
 * @param depths - Each one's depth.
 * @returns The corners' indices, no two in a row the same.
 */
function extremeRing(xs: Float64Array, depths: Float64Array): number[] {
    const count = xs.length;
    let [minX, maxX, minZ, maxZ] = [Infinity, -Infinity, Infinity, -Infinity];
    for (let i = 0; i < count; i++) {
        minX = Math.min(minX, xs[i]);
        maxX = Math.max(maxX, xs[i]);
        minZ = Math.min(minZ, depths[i]);
        maxZ = Math.max(maxZ, depths[i]);
    }

    const spanX = maxX - minX || 1;
    const spanZ = maxZ - minZ || 1;
    const dx = new Float64Array(RING_DIRECTIONS);
    const dz = new Float64Array(RING_DIRECTIONS);
    for (let k = 0; k < RING_DIRECTIONS; k++) {
        // starting at -x and turning toward -depth, so the polygon runs the way the quadrilateral of the four axis
        // extremes did: left, near, right, far
        const angle = Math.PI + (2 * Math.PI * k) / RING_DIRECTIONS;
        dx[k] = Math.cos(angle) / spanX;
        dz[k] = Math.sin(angle) / spanZ;
    }

    const best = new Int32Array(RING_DIRECTIONS);
    const far = new Float64Array(RING_DIRECTIONS).fill(-Infinity);
    for (let i = 0; i < count; i++) {
        for (let k = 0; k < RING_DIRECTIONS; k++) {
            const reach = xs[i] * dx[k] + depths[i] * dz[k];
            if (reach > far[k]) {
                far[k] = reach;
                best[k] = i;
            }
        }
    }

    const ring = [...best].filter((index, k) => index !== best[(k + RING_DIRECTIONS - 1) % RING_DIRECTIONS]);
    // two corners that differ in index but stand in one place make an edge of no length, which nothing is inside
    return ring.filter((index, k) => {
        const next = ring[(k + 1) % ring.length];
        return xs[index] !== xs[next] || depths[index] !== depths[next];
    });
}
