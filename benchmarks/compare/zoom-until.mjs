// The latency suite's zoom-in search, kept apart from interaction-latency.mjs so its tests can import it.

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
