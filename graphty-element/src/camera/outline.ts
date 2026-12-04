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
 *
 * With `halves`, each entry stands for a square seen side on: its four corners `x +- half`, `depth +- half` (the
 * entry alone when its half is 0). A square wholly inside the polygon the inner corners are dropped with is dropped
 * with one test, not four, and only the squares on the rim are taken apart into corners: a Fit of 50,000 nodes
 * listed and tested 200,000 corners on each screen axis to keep a few dozen (issue #10557).
 * @param corners - The corners.
 * @param corners.xs - Each one's place along the axis.
 * @param corners.depths - Each one's depth.
 * @param corners.halves - Each one's half width, when it is a square; absent when every entry is one corner.
 * @returns The hull's corners, collinear ones kept.
 */
export function outline(corners: { xs: Float64Array; depths: Float64Array; halves?: Float64Array }): {
    x: number;
    depth: number;
}[] {
    type Corner = { x: number; depth: number };
    const { xs, depths, halves } = corners;
    const count = xs.length;
    // drop every corner strictly inside a polygon of extreme corners first, which is most of them, so the sort below
    // sees few (Akl and Toussaint). Extremes in RING_DIRECTIONS directions, not only the four along the axes: a round
    // cloud of 800,000 corners kept a third of them outside the four's quadrilateral, and sorting those was most of
    // a Fit at 100,000 nodes (#10801).
    const ring = extremeRing(xs, depths, halves);
    const turnAt = (ox: number, oz: number, ax: number, az: number, bx: number, bz: number): number =>
        (ax - ox) * (bz - oz) - (az - oz) * (bx - ox);
    const turn = (o: Corner, a: Corner, b: Corner): number => turnAt(o.x, o.depth, a.x, a.depth, b.x, b.depth);
    // each edge of the polygon once, as `turnAt` reads it: where it starts, which way it runs, and how far a square's
    // corner can stand on the outer side of its middle (|alongX| + |alongZ| for each unit of half)
    const sides = ring.length;
    const [fromX, fromZ, alongX, alongZ, reach] = [0, 0, 0, 0, 0].map(() => new Float64Array(sides));
    for (let r = 0; r < sides; r++) {
        const [o, a] = [ring[r], ring[(r + 1) % sides]];
        [fromX[r], fromZ[r], alongX[r], alongZ[r]] = [o.x, o.depth, a.x - o.x, a.depth - o.depth];
        reach[r] = Math.abs(alongX[r]) + Math.abs(alongZ[r]);
    }
    // strictly inside when every side has it on its inner side, its farthest corner too. A square is judged by its
    // middle, which rounds differently from its corner: one whose corner is on a side (a corner of the polygon itself)
    // could read a hair inside, so a square must clear each side by more than that rounding before it is dropped whole.
    const inside = (x: number, z: number, half: number): boolean => {
        let within = sides >= 3;
        for (let r = 0; r < sides && within; r++) {
            const [a, b] = [alongX[r] * (z - fromZ[r]), alongZ[r] * (x - fromX[r])];
            const room = half * reach[r];
            within = a - b - room > (half === 0 ? 0 : ROUNDING * (Math.abs(a) + Math.abs(b) + room));
        }

        return within;
    };
    const kept: Corner[] = [];
    const keep = (x: number, z: number): void => {
        if (!inside(x, z, 0)) {
            kept.push({ x, depth: z });
        }
    };
    for (let i = 0; i < count; i++) {
        const [x, z, half] = [xs[i], depths[i], halves?.[i] ?? 0];
        if (half === 0) {
            keep(x, z);
        } else if (!inside(x, z, half)) {
            // the order screenPlaces once wrote a square's corners in
            for (const sz of [-1, 1]) {
                for (const sx of [-1, 1]) {
                    keep(x + sx * half, z + sz * half);
                }
            }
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

/** How far past a side, relative to the terms that put it there, a square must stand to be dropped whole. */
const ROUNDING = 1e-9;

/** How many directions the polygon {@link outline} drops the inner corners with has its extremes in. */
const RING_DIRECTIONS = 16;

/**
 * The corners furthest out in each of {@link RING_DIRECTIONS} directions, counterclockwise, each once: a convex
 * polygon inside the outline. The directions are spread over the cloud's own spans, so a cloud far wider than it is
 * deep still gets a round polygon.
 * @param xs - Each entry's place along the axis.
 * @param depths - Each one's depth.
 * @param halves - Each one's half width when it is a square (see {@link outline}).
 * @returns The corners, no two in a row in one place.
 */
function extremeRing(
    xs: Float64Array,
    depths: Float64Array,
    halves: Float64Array | undefined,
): { x: number; depth: number }[] {
    const count = xs.length;
    let [minX, maxX, minZ, maxZ] = [Infinity, -Infinity, Infinity, -Infinity];
    for (let i = 0; i < count; i++) {
        const half = halves?.[i] ?? 0;
        minX = Math.min(minX, xs[i] - half);
        maxX = Math.max(maxX, xs[i] + half);
        minZ = Math.min(minZ, depths[i] - half);
        maxZ = Math.max(maxZ, depths[i] + half);
    }

    const spanX = maxX - minX || 1;
    const spanZ = maxZ - minZ || 1;
    const dx = new Float64Array(RING_DIRECTIONS);
    const dz = new Float64Array(RING_DIRECTIONS);
    // how far a square's farthest corner stands past its middle in each direction, for each unit of half
    const lean = new Float64Array(RING_DIRECTIONS);
    for (let k = 0; k < RING_DIRECTIONS; k++) {
        // starting at -x and turning toward -depth, so the polygon runs the way the quadrilateral of the four axis
        // extremes did: left, near, right, far
        const angle = Math.PI + (2 * Math.PI * k) / RING_DIRECTIONS;
        dx[k] = Math.cos(angle) / spanX;
        dz[k] = Math.sin(angle) / spanZ;
        lean[k] = Math.abs(dx[k]) + Math.abs(dz[k]);
    }

    const best = new Int32Array(RING_DIRECTIONS);
    const far = new Float64Array(RING_DIRECTIONS).fill(-Infinity);
    for (let i = 0; i < count; i++) {
        const half = halves?.[i] ?? 0;
        for (let k = 0; k < RING_DIRECTIONS; k++) {
            const out = xs[i] * dx[k] + depths[i] * dz[k] + half * lean[k];
            if (out > far[k]) {
                far[k] = out;
                best[k] = i;
            }
        }
    }

    // each direction's corner: the entry's own place, or its square's corner farthest that way
    const corners = [...best].map((i, k) => {
        const half = halves?.[i] ?? 0;
        return { x: xs[i] + (dx[k] < 0 ? -half : half), depth: depths[i] + (dz[k] < 0 ? -half : half) };
    });
    const same = (a: { x: number; depth: number }, b: { x: number; depth: number }): boolean =>
        a.x === b.x && a.depth === b.depth;
    const ring = corners.filter((c, k) => !same(c, corners[(k + RING_DIRECTIONS - 1) % RING_DIRECTIONS]));
    // two corners that stand in one place make an edge of no length, which nothing is inside
    return ring.filter((c, k) => !same(c, ring[(k + 1) % ring.length]));
}
