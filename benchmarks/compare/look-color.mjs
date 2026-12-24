// The latency suite's page helpers: the color finder (how many pixels of a canvas readback are drawn in a look's
// color) and the edge-target merge. Kept apart from interaction-latency.mjs so its tests can import them; the suite
// puts these functions into every page beside its probe, so each must stand alone (no imports, nothing from module
// scope but the others).

/**
 * Hue (degrees), saturation and value (0 to 1) of an RGB color.
 * @param {number} r - Red, 0 to 255.
 * @param {number} g - Green, 0 to 255.
 * @param {number} b - Blue, 0 to 255.
 * @returns {[number, number, number]} hue, saturation, value
 */
export function hsv(r, g, b) {
    const mx = Math.max(r, g, b),
        mn = Math.min(r, g, b),
        d = mx - mn;
    let h = 0;
    if (d && mx === r) h = ((g - b) / d) % 6;
    else if (d && mx === g) h = (b - r) / d + 2;
    else if (d) h = (r - g) / d + 4;
    return [(h * 60 + 360) % 360, mx ? d / mx : 0, mx / 255];
}

/**
 * How many pixels of RGBA bytes `a` are drawn in `rgb`. A saturated color is matched by hue (within 25 degrees), so 3D
 * shading that darkens a lit node still matches, and so does a pale tint of it: a node smaller than a pixel (50,000
 * nodes fitted into the view) is drawn only as its color blended into the background, (241, 185, 185) for red over the
 * light canvas, at a saturation near 0.2 (issue #10930). The floor of 0.12 keeps gray, white and the background out. A
 * gray color is matched by distance (within 70 levels).
 * @param {Uint8ClampedArray | number[]} a - RGBA bytes.
 * @param {[number, number, number]} rgb - The color looked for.
 * @returns {number} the count
 */
export function near(a, [r0, g0, b0]) {
    const [h0, s0] = hsv(r0, g0, b0);
    let n = 0;
    for (let i = 0; i < a.length; i += 4) {
        if (a[i + 3] === 0) continue;
        if (s0 > 0.35) {
            const [h, sat, v] = hsv(a[i], a[i + 1], a[i + 2]);
            const dh = Math.min(Math.abs(h - h0), 360 - Math.abs(h - h0));
            if (dh < 25 && sat > 0.12 && v > 0.15) n++;
        } else if (Math.hypot(a[i] - r0, a[i + 1] - g0, a[i + 2] - b0) < 70) n++;
    }
    return n;
}

/**
 * Two lists taken in turn (a[0], b[0], a[1], b[1], ...), then what is left of the longer one. Built with concat, never
 * push(...rest): a 100k-node graph seen from the side leaves over 100k points beside its edges, too many arguments for
 * one call (RangeError: Maximum call stack size exceeded, issue #11315).
 * @template T
 * @param {T[]} a - The first list.
 * @param {T[]} b - The second list.
 * @returns {T[]} the merged list
 */
export function interleave(a, b) {
    const out = [];
    for (let i = 0; i < Math.min(a.length, b.length); i++) out.push(a[i], b[i]);
    return out.concat(a.slice(b.length), b.slice(a.length));
}
