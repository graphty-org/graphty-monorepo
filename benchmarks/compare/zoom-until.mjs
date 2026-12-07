// The latency suite's target search and the guarded reads of what it found, kept apart from interaction-latency.mjs so
// its tests can import them.

/**
 * Zooms in a tick at a time until `find` gives at least one target, up to `ticks` ticks. A drawing of 50,000 or more
 * nodes has no stretch of an edge clear of nodes at the framed zoom; closer in, the nodes draw apart faster than they
 * grow, and stretches of edge between them come clear (issue #11312).
 * @param {() => Promise<unknown[]>} find - The search at the current camera.
 * @param {() => Promise<void>} zoomIn - One tick of zoom.
 * @param {number} ticks - The most ticks to zoom.
 * @returns {Promise<{found: unknown[], ticks: number}>} What the search found, and how many ticks it took.
 */
export async function zoomUntilFound(find, zoomIn, ticks) {
    let found = await find();
    let i = 0;
    for (; !found.length && i < ticks; i++) {
        await zoomIn();
        found = await find();
    }
    return { found, ticks: i };
}

/**
 * A point of empty canvas: `find` looks at the current camera, and when it finds none, the camera zooms out a tick at
 * a time until it does, up to `ticks` ticks. Looked for again before any zoom: a point found missing at one camera is
 * never kept as missing for the next (a search made mid-glide, or at a view a case left zoomed in, found none and was
 * kept, so every later case failed its set-up at a camera with empty canvas in plain view: issue #11711). Zoomed out
 * far enough, the whole drawing is a small part of the canvas and the rest is empty.
 * @param {() => Promise<object | null>} find - The search at the current camera.
 * @param {() => Promise<void>} zoomOut - One tick of zoom out.
 * @param {number} ticks - The most ticks to zoom.
 * @returns {Promise<{point: object | null, ticks: number}>} The point (null when none came clear), and the ticks.
 */
export async function emptyOrZoomOut(find, zoomOut, ticks) {
    const { found, ticks: n } = await zoomUntilFound(
        async () => {
            const p = await find();
            return p ? [p] : [];
        },
        zoomOut,
        ticks,
    );
    return { point: found[0] ?? null, ticks: n };
}

/**
 * The case's node target `i` (0 or 1), or a set-up error naming it. A camera that shows too little of the graph has
 * fewer than two pickable nodes, and a case reading `ctx.nodes[i]` then failed with a TypeError instead of saying
 * which target it could not reach (issue #11756).
 * @param {{nodes: object[]}} ctx - The page's targets.
 * @param {number} i - Which node target.
 * @returns {object} The node target.
 */
export function nodeAt(ctx, i) {
    const t = ctx.nodes?.[i];
    if (!t)
        throw new Error(`set-up: no node target ${i} at this camera (${ctx.nodes?.length ?? 0} pickable nodes found)`);
    return t;
}

/** Both node targets, in the repetition's order (swapped on odd repetitions when `swap`), or a set-up error. */
export const nodePair = (ctx, rep = 0, swap = false) =>
    swap && rep % 2 ? [nodeAt(ctx, 1), nodeAt(ctx, 0)] : [nodeAt(ctx, 0), nodeAt(ctx, 1)];

/**
 * The case's point of empty canvas, or a set-up error naming it (see {@link nodeAt}).
 * @param {{empty: object | null}} ctx - The page's targets.
 * @returns {{x: number, y: number}} The point.
 */
export function emptyAt(ctx) {
    if (!ctx.empty) throw new Error("set-up: no point of empty canvas at this camera");
    return ctx.empty;
}
