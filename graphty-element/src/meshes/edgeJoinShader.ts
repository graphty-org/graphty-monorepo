/**
 * @file The shader that draws a bent edge's pieces joined at their corners, and the template
 * geometry each piece is drawn from. Design: `design/edges/sharp-corners.md`.
 *
 * Plain strings and arrays, nothing from Babylon.js, so the prototype harness in
 * `design/edges/prototype/` draws with exactly this text.
 *
 * ONE INSTANCE PER PIECE. A piece reads six points -- the corners two back and one back, its own
 * start and end, and the corners one and two ahead -- and draws its own rectangle with square
 * ends, plus the outer half of the join at each corner it shares: a miter, clipped flat past the
 * miter limit (SVG 2's `miter-clip`) and where it would reach past the shorter of the two pieces,
 * so a corner's point shrinks smoothly as the bend sharpens on screen rather than jumping to a
 * bevel. At a corner within the miter limit whose pieces are long enough, both pieces instead end
 * at the corner's miter line and share that edge exactly (see `miterAt`), so neither discards
 * anything there and a curve is one seamless line under anti-aliasing (issue #5799). A straight
 * edge has no neighbors (its previous point is its start, its next point is its
 * end), so it draws exactly the rectangle it always drew.
 *
 * NO PIXEL IS DRAWN TWICE. Pieces overlap on the inside of a bend, and past a piece shorter than
 * the line is wide the pieces either side of it overlap each other. Of the pieces whose shape (the
 * piece and the joins at its corners) covers a pixel's center, the one whose center line is nearest
 * draws it, the earlier on a tie. Between neighbors that is the corner's bisector; where three
 * pieces overlap, distance orders them, so exactly one draws (issue #3096). Every piece tests the
 * same point -- the center of the pixel being drawn, not a position interpolated a few hundredths
 * of a pixel off, differently in each piece -- with the same numbers, and under the 3D camera's
 * perspective a piece is tested as the trapezoid its triangles draw, so no pixel at the inside of
 * a corner is left to neither piece or taken by both (issue #3114). A translucent line stays one
 * even tint.
 *
 * WIDENED BATCHES (`EDGE_WIDENED`). A batch that draws a shader or a taper reads five more
 * instanced attributes per piece, from a second buffer of static values written on a repaint (the
 * end colors, the varying shader parameters, seed, parameter row, state bits and taper, and the
 * state stamps), and one more dynamic value beside the corners: the whole edge's length, so a
 * piece knows how far along the edge it is. A batch without either define is the plain line,
 * reading exactly the attributes it always read.
 *
 * FADING LONG EDGES (`EDGE_FADE`, line.fade). A widened batch knows the whole edge's length, so the
 * vertex shader folds a fade by its length on screen into the coverage every fragment already
 * multiplies its alpha by. `EDGE_OPAQUE` (line.blending false) writes every fragment at alpha 1.
 *
 * FADING BY AGE (`EDGE_AGED`, the timeline's `ageFade`). One more instanced float per piece, in a
 * buffer of its own: its edge's start normalized over the data's extent. A uniform carries the
 * window and the opacity at its start, so a step writes the uniform and no slot. It folds into the
 * same coverage, since a widened batch already uses all 15 varying rows.
 *
 * THE EDGE-SURFACE HOOK (`EDGE_SHADED`). With it the fragment's color is not the uniform color but
 * `graphty_edgeShade(t, side, lengthPx, widthPx, coverage)`, declared here and defined by the
 * shader runtime after this text (`src/shaders/runtime/edgePrograms.ts`), which fills `EdgeInput`
 * and calls the shader's body. Width, taper, corners and the arrowheads (drawn by their own
 * batches) are unchanged: a surface replaces only the color of the pixels the line already covers.
 *
 * HIDING BY THE VISIBILITY MASK (`edgeHidden`). One more instanced float per piece, in a buffer of
 * its own: 1 while the piece's edge is hidden, so a time window that hides or shows tens of
 * thousands of edges writes and uploads one float each instead of zeroing and restoring twenty
 * (issue #6025). A pulled line has no such attribute: its rows say whether it is drawn.
 *
 * COLOR AND OPACITY PER PIECE (`EDGE_SLOT_COLOR`, `edgeColor`). A plain batch -- not widened, not
 * pulled -- reads its color and opacity from one more instanced vec4 per piece instead of from the
 * `color` and `opacity` uniforms, so edges that differ only in color share one batch and a restyle
 * between two such looks (a time window's ghost look) writes four floats in place rather than moving
 * the edge to another batch (issue #6026). A widened batch has no varying row left for it and keeps
 * the uniforms.
 *
 * DASHES FOLLOW THE WHOLE EDGE. A fragment's distance is measured along its own piece from the
 * edge's start; in the overlap on the inside of a bend it is drawn when either piece's dash covers
 * it, which is what dashing the center line and then stroking each dash would draw.
 */

import {
    EDGE_TRIM_GLSL,
    ROW_END_GLSL,
    ROW_EXTENT_ELLIPSE,
    ROW_EXTENT_ROUND,
    ROW_EXTENT_SEEN_THROUGH,
} from "./edgeTrim";
import { CURVE_STRIDE, curvePointGlsl, PULLED_CURVE_GLSL } from "./pulledCurve";

/** The longest miter drawn, as a multiple of half the line's width (SVG's and Canvas's limit). */
export const EDGE_MITER_LIMIT = 4;

/**
 * Floats per piece: previous corner (3), start (3), end (3), next corner (3), the distance along
 * the edge to the start (1), the pattern's element spacing (1), and the corners two back (3) and
 * two ahead (3).
 */
export const JOIN_FLOATS_PER_PIECE = 20;

/**
 * Floats per piece in a widened batch's dynamic buffer: the plain piece's twenty and the whole
 * edge's length along its pieces.
 */
export const WIDENED_FLOATS_PER_PIECE = 21;

/**
 * The slot attributes a plain line batch binds, at their offsets in its slot: (name, first float, floats). A curve
 * run's program (`EDGE_CURVE_RUN`) reads the same floats under the `slot`-prefixed names ({@link CURVE_RUN_SLOT_NAMES}).
 */
export const JOIN_SLOT_ATTRIBUTES: readonly (readonly [string, number, number])[] = [
    ["pPrev", 0, 3],
    ["pA", 3, 3],
    ["pB", 6, 3],
    ["pNext", 9, 3],
    ["run", 12, 2],
    ["pPrev2", 14, 3],
    ["pNext2", 17, 3],
];

/** The names a curve run's program reads {@link JOIN_SLOT_ATTRIBUTES} under, in the same order. */
export const CURVE_RUN_SLOT_NAMES = ["slotPrev", "slotA", "slotB", "slotNext", "slotRun", "slotPrev2", "slotNext2"];

/**
 * A CURVE RUN (`EDGE_CURVE_RUN`, issue #10046): a curve drawn from ONE slot of a plain line batch, not a slot per
 * piece. The batch's template is then `MAX_PIECES` (64) copies of the join template, each vertex carrying its copy's
 * number (`curvePiece`), and the vertex shader draws piece `curvePiece` of the slot's curve: its six points are points
 * of the curve's cut path, from the slot's two centers and its span, by the very `pulledCurvePoint` a pulled curve
 * batch runs (`meshes/pulledCurve.ts`), so both render paths draw the same float32 points. A curve slot is marked by
 * a run spacing of -1 (a solid line's is 0): (source center, target center, (samples, first, pieces), (startAt,
 * endAt, shape 0), (shape 1, -1), (shape 2, 0, 0)), `curveShape`'s numbers. A straight slot draws as it always did
 * from copy 0, and its other copies draw nothing; a batch with no curve keeps the one-piece template.
 */
const CURVE_RUN_GLSL = `
#ifdef EDGE_CURVE_RUN
${curvePointGlsl(false)}
attribute float curvePiece;
${CURVE_RUN_SLOT_NAMES.map((name, i) => `attribute ${JOIN_SLOT_ATTRIBUTES[i][2] === 2 ? "vec2" : "vec3"} ${name};`).join("\n")}
vec3 pPrev2;
vec3 pPrev;
vec3 pA;
vec3 pB;
vec3 pNext;
vec3 pNext2;
vec2 run;

// Read the slot: a straight piece from copy 0, or piece curvePiece of a curve. False for a copy that draws nothing.
bool readSlot() {
    int j = int(curvePiece + 0.5);
    if (slotRun.y > -0.5) {
        pPrev2 = slotPrev2;
        pPrev = slotPrev;
        pA = slotA;
        pB = slotB;
        pNext = slotNext;
        pNext2 = slotNext2;
        run = slotRun;
        return j == 0;
    }
    vec4 counts = vec4(slotB, slotPrev2.x);
    vec4 cut = vec4(slotNext, slotRun.x);
    int pieces = int(counts.z + 0.5);
    if (j >= pieces) {
        return false;
    }
    // the neighbors EdgeLineBatch.writeFlat picks for a run's piece j, as a pulled curve's piece picks them
    int prev = j == 0 ? 0 : j - 1;
    int prev2 = j < 2 ? prev : j - 2;
    int next = j == pieces - 1 ? j + 1 : j + 2;
    int next2 = j >= pieces - 2 ? next : j + 3;
    pA = pulledCurvePoint(slotPrev, slotA, counts, cut, j);
    pB = pulledCurvePoint(slotPrev, slotA, counts, cut, j + 1);
    pPrev = pulledCurvePoint(slotPrev, slotA, counts, cut, prev);
    pPrev2 = pulledCurvePoint(slotPrev, slotA, counts, cut, prev2);
    pNext = pulledCurvePoint(slotPrev, slotA, counts, cut, next);
    pNext2 = pulledCurvePoint(slotPrev, slotA, counts, cut, next2);
    // a solid line that does not taper never reads its run (as a pulled curve's)
    run = vec2(0.0);
    return true;
}
#endif
`;

/**
 * The static attributes of a widened batch, each a vec4, in their buffer's order: the line color
 * at the source and at the target (alpha the opacity), the shader's varying parameters, then
 * (seed, parameter-set row, state bits, taper) and the (entered, exited, changed) stamps with the
 * source taper.
 */
export const EDGE_STATIC_ATTRIBUTES = ["edgeColorA", "edgeColorB", "edgeParams", "edgeMeta", "edgeTimes"] as const;

/** Floats per piece in a widened batch's static buffer. */
export const EDGE_STATIC_FLOATS = EDGE_STATIC_ATTRIBUTES.length * 4;

/** The state bits an edge shader reads from `edgeMeta.z`. */
export const EDGE_STATE_BITS = { selected: 1, hovered: 2, sourceSelected: 4, targetSelected: 8 } as const;

/**
 * The template every piece is drawn from: seven vertices at each end -- the center, one on each
 * side, and two join vertices per side: where the side's edge meets the clip line, and the clip
 * line's point on the miter direction (both the miter tip when the miter is not clipped). `x` is
 * the end (0 start, 1 end), `y` the side (-1, 0, 1), `z` 1 for the first join vertex, 2 for the
 * second.
 */
export const JOIN_TEMPLATE_POSITIONS: readonly number[] = [
    0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 1, 1, 0, -1, 1, 1, 0, 0, 1, 1, 0, 1, -1, 0, 1, 1, 1, 1, -1, 1, 0, 1, 2, 0, -1, 2, 1,
    1, 2, 1, -1, 2,
];

/**
 * The rectangle, then the join at each end and side: two triangles (center, side, first join
 * vertex) and (center, first join vertex, second join vertex).
 */
export const JOIN_TEMPLATE_INDICES: readonly number[] = [
    1, 2, 7, 1, 7, 6, 0, 1, 3, 0, 2, 4, 5, 6, 8, 5, 7, 9, 0, 3, 10, 0, 4, 11, 5, 8, 12, 5, 9, 13,
];

/** Vertices in the join template, which a pulled piece reads by `gl_VertexID`. */
export const JOIN_TEMPLATE_VERTICES = JOIN_TEMPLATE_POSITIONS.length / 3;

/**
 * The lean program's template (`EDGE_PULLED_LEAN`): the join template's rectangle alone, its
 * vertices 1, 2, 7 and 6, drawn as the same two triangles. A straight piece between node centers
 * has no neighbor, so every join vertex sits on a side vertex and the join's eight triangles have
 * no area: the rectangle is all such a piece draws.
 */
export const LEAN_TEMPLATE_OF: readonly number[] = [1, 2, 7, 6];

/** The lean rectangle's two triangles, (1, 2, 7) and (1, 7, 6) of the join template. */
export const LEAN_TEMPLATE_INDICES: readonly number[] = [0, 1, 2, 0, 2, 3];

/**
 * A GLSL function that reads texel `i` of a pulled batch's table at whatever width the batch made it, a power of two
 * (`PulledLineBatch`'s `tableShape`), read from the texture itself. One function a table: WebGPU's GLSL takes no
 * sampler as an argument.
 * @param table - The table's sampler.
 * @param name - The function's name.
 * @returns The function.
 */
export function pulledTexelGlsl(table: string, name: string): string {
    return `
vec4 ${name}(int i) {
    int width = textureSize(${table}, 0).x;
    // GLSL ES 3.00 has no findMSB: log2 of a power of two, rounded
    return texelFetch(${table}, ivec2(i & (width - 1), i >> int(log2(float(width)) + 0.5)), 0);
}
`;
}

/**
 * A pulled piece's draw slot and the piece it draws (`PulledLineBatch`): the draw is unindexed, so
 * `gl_VertexID / corners` is the slot. While pieces of two widths interleave, `edgeOrder` names the
 * piece each slot draws, four slots to a texel, so they draw in the object path's order; otherwise
 * (`edgeOrdered` 0) a slot draws the piece of its own number and the table is never read.
 */
export const PULLED_ORDER_GLSL = `
uniform float edgeOrdered;
uniform highp sampler2D edgeOrder;
${pulledTexelGlsl("edgeOrder", "pulledOrderTexel")}
// a name in a draw order or slot table: a float whose bits are the name plus 2^23 (PulledLineBatch's NAME_BASE)
int pulledName(vec4 names, int at) {
    return int(floatBitsToUint(names[at & 3]) - 8388608u);
}

int pulledPiece(int slot) {
    if (edgeOrdered < 0.5) {
        return slot;
    }
    return pulledName(pulledOrderTexel(slot >> 2), slot);
}
`;

/**
 * The join template vertex each of a lean piece's six corners draws: `LEAN_TEMPLATE_INDICES` read
 * through `LEAN_TEMPLATE_OF`.
 */
const LEAN_CORNERS = LEAN_TEMPLATE_INDICES.map((i) => LEAN_TEMPLATE_OF[i] ?? 0);

/**
 * PULLED EDGES (`EDGE_PULLED`): a piece's six points are not attributes but read at the top of the
 * vertex stage. `edgeRows` holds two row numbers per piece (a texel holds two pieces), and
 * `rowPosition` (`render/RowTable.ts`) holds each row's place and its w; so moving a node uploads
 * its row and no edge byte. The draw is one unindexed, non-instanced draw of 6 corners a piece:
 * `gl_VertexID / 6` is the draw slot (`pulledPiece` names its piece) and the rest names the corner,
 * which `LEAN_CORNERS` turns into its template vertex (#6389). A straight piece has no neighbor, so
 * the join template's eight join triangles have no area and its rectangle is all it draws, under
 * either program: 6 vertex shader runs a piece, not 30 (#10057). A straight piece between node
 * centers is all this reads, written as `EdgeLineBatch.place` writes it: its neighbors are its
 * own ends and its run is zero. A free piece (rows below 0), a piece flagged in `edgeHidden` (a byte a
 * piece, four to a texel) and a piece with a row of w = 0 and no place get every point at the origin, as
 * a hidden slot does, and draw nothing. A row a style or filter hides keeps its place (`ROW_EXTENT_HIDDEN_PLACED`): its
 * pieces end at its center, as the objects path draws them.
 * Every line after this is the plain line's, so the two draw the same pixels.
 *
 * A piece takes two texels: (source row, target row, width, opacity), then (red, green, blue). So
 * its look is its own, not its material's: `pieceWidth` stands in for the `width` uniform, and the
 * flat varying `vLook` for the `color` and `opacity` uniforms, with the same values a material
 * would hold.
 *
 * The LEAN program (`EDGE_PULLED_LEAN`, straight pieces only) draws the same rectangle with the same
 * vertex shader. Its fragment stage skips the ownership test and the pattern (a lean piece
 * has no neighbor and is solid), so it never discards: the rasterizer's coverage is its shape.
 * With `EDGE_LINE_AA` (antialias "shader", on a canvas with no multisampling) the lean rectangle is
 * half a pixel wider at each side, and the fragment stage multiplies the alpha by the share of the
 * pixel the line covers, a smoothstep of its distance from the center line: the smooth edge with no
 * multisampling and no discard. Its ends stay square at the node centers, under the nodes. The join
 * template smooths a piece the same way under `EDGE_LINE_AA` when it stands alone, joined to no
 * neighbor (a straight line in a curve batch or the object path's batch), so a straight line is
 * drawn the same whichever batch draws it; a corner's pieces stay hard (#10593).
 *
 * A CURVE's entry (`EDGE_PULLED_CURVE`) takes four texels: the second's alpha is its part of its edge's run of
 * entries, and the third and fourth hold the edge's span (`meshes/pulledCurve.ts`). Each draw slot names an entry
 * (`edgeSlots`), and the batch's template holds `CURVE_STRIDE` copies of the join template, each vertex carrying its
 * copy's number j (`curvePiece`, `CustomLineRenderer.setCurveTemplate`): it draws the path's piece k * CURVE_STRIDE + j
 * of part k, so a curve costs one draw slot, as the object path's (`EDGE_CURVE_RUN`, #10046).
 * Its six points are points of that path, picked as `EdgeLineBatch.writeFlat`
 * picks a run's neighbors (they stop at the run's ends), and its run is zero: a solid line that does not taper
 * never reads it (its `perTotal` is 0 and the pattern branch is off). A piece at or past the span's last point
 * draws nothing.
 */
/**
 * A straight pulled piece's ends at translucent rows (#8281): a body drawn under opacity 1 shows the line through it,
 * so the line leaves such a row where `Edge.leaveNode` says, at its drawn outline and border, and leaves any other
 * row at its center, which the body hides. Read per row from `rowExtent` (`RowTable.measure`): the seen-through flag,
 * then the closed forms of `EDGE_TRIM_GLSL` (round, flat ellipse, box) or, for a flat shape with an outline of its
 * own, its sides in `rowOutline`, as `surfaceReach` reads them. Nothing per edge is written on the CPU.
 */
export const PULLED_TRIM_GLSL = `
uniform highp sampler2D rowExtent;
uniform highp sampler2D rowOutline;
${EDGE_TRIM_GLSL}
${ROW_END_GLSL}

// one function a table: WebGPU's GLSL takes no sampler as an argument
vec4 pulledExtent(int i) {
    return texelFetch(rowExtent, ivec2(i & 1023, i >> 10), 0);
}

vec4 pulledSide(int i) {
    return texelFetch(rowOutline, ivec2(i & 1023, i >> 10), 0);
}

// shapeOutlines.rayReach: the farthest crossing of the outline's sides by a ray from its center
float pulledOutlineReach(float code, vec2 u) {
    int named = int(code + 0.5);
    int first = named >> 10;
    int count = named & 1023;
    float far = 0.0;
    for (int i = 0; i < 1023; i++) {
        if (i >= count) {
            break;
        }
        vec4 side = pulledSide(first + i);
        vec2 e = side.zw - side.xy;
        float denom = u.x * e.y - u.y * e.x;
        if (denom != 0.0) {
            float t = (side.x * e.y - side.y * e.x) / denom;
            float s = (side.x * u.y - side.y * u.x) / denom;
            if (s >= 0.0 && s <= 1.0 && t > far) {
                far = t;
            }
        }
    }
    return far;
}

// How far from a row's center a line leaving it along dir starts: Edge.reachOf for a seen-through row, else 0.
float pulledReach(int row, float w, vec3 dir) {
    vec4 a = pulledExtent(row * 3);
    int flags = int(a.w + 0.5);
    if ((flags & ${String(ROW_EXTENT_SEEN_THROUGH)}) == 0) {
        return 0.0;
    }
    vec4 b = pulledExtent(row * 3 + 1);
    vec4 c = pulledExtent(row * 3 + 2);
    vec3 halfSize = b.xyz * w;
    if (c.w > 0.0 && halfSize.x > 0.0 && halfSize.y > 0.0 && (dir.x != 0.0 || dir.y != 0.0)) {
        float reach = pulledOutlineReach(c.w, dir.xy / halfSize.xy);
        if (reach > 0.0) {
            return reach + a.z;
        }
    }
    EdgeTrimEnd end;
    end.radius = (flags & ${String(ROW_EXTENT_ROUND)}) != 0 ? a.y * w : -1.0;
    end.halfSize = halfSize;
    end.ellipse = (flags & ${String(ROW_EXTENT_ELLIPSE)}) != 0 ? 1.0 : 0.0;
    end.border = a.z;
    end.gap = 0.0;
    end.measured = -1.0;
    end.leaves = 0.0;
    end.group = 0.0;
    return edgeTrimReach(dir, end) + a.z;
}

// Edge.transformArrowCap's line under a head pulled from the row table (ArrowCapBatch.setPulled), whose two ends are
// round rows: trimEnds for two round ends, step for step (a struct-returning trim here left WebGPU's frame empty). The
// line runs from the source's outline to capBack, at the head's node scale, before the target's; two ends that overlap
// give the line no ends, and it keeps the centers, as Edge.placeArrowFromCentres leaves it.
void pulledCapTrim(int fromRow, int toRow, float fromW, float toW, float capBack, inout vec3 head, inout vec3 tail) {
    vec4 fa = pulledExtent(fromRow * 3);
    vec4 ta = pulledExtent(toRow * 3);
    float r1 = fa.y * fromW;
    float r2 = ta.y * toW;
    vec3 d = tail - head;
    float span = length(d);
    if (span <= r1 + r2) {
        return;
    }
    vec3 dir = d / span;
    vec3 s = head + dir * r1;
    vec3 e = tail - dir * r2;
    // pastBorders
    vec3 l = e - s;
    float reached = length(l);
    if (!((fa.z == 0.0 && ta.z == 0.0) || reached <= fa.z + ta.z)) {
        vec3 p = l / reached;
        s += p * fa.z;
        e -= p * ta.z;
    }
    vec3 m = e - s;
    float len = length(m);
    vec3 unit = len > 0.0 ? m / len : vec3(0.0);
    float toScale = ta.x * toW;
    head = s;
    tail = e - unit * (capBack * (toScale > 0.0 ? toScale : 1.0));
}

// Edge.leaveNode at both ends: each moves toward the other by its reach, never past the other center. No name here
// may be one WGSL reserves ("from"): WebGPU's translation keeps the names, and its pipeline would be invalid.
void pulledTrim(int fromRow, int toRow, float fromW, float toW, inout vec3 head, inout vec3 tail) {
    vec3 line = tail - head;
    float span = length(line);
    if (span <= 0.0) {
        return;
    }
    vec3 dir = line / span;
    float fromReach = pulledReach(fromRow, fromW, dir);
    float toReach = pulledReach(toRow, toW, -dir);
    vec3 start = head + dir * min(fromReach, span);
    tail = tail - dir * min(toReach, span);
    head = start;
}
`;

const PULLED_EDGE_GLSL = `
#ifdef EDGE_PULLED
uniform highp sampler2D rowPosition;
uniform highp sampler2D edgeRows;
uniform highp sampler2D edgeHidden;
float pieceWidth;
flat varying vec4 vLook;
const vec3 JOIN_TEMPLATE[${String(JOIN_TEMPLATE_VERTICES)}] = vec3[${String(JOIN_TEMPLATE_VERTICES)}](${Array.from(
    { length: JOIN_TEMPLATE_VERTICES },
    (_, i) =>
        `vec3(${JOIN_TEMPLATE_POSITIONS.slice(i * 3, i * 3 + 3)
            .map((v) => v.toFixed(1))
            .join(", ")})`,
).join(", ")});

vec4 pulledRow(int r) {
    return texelFetch(rowPosition, ivec2(r & 1023, r >> 10), 0);
}
${pulledTexelGlsl("edgeRows", "pulledRowsTexel")}
${pulledTexelGlsl("edgeHidden", "pulledHiddenTexel")}

${PULLED_ORDER_GLSL}
// a straight piece's join triangles have no area (pPrev is pA, pNext is pB), so either program draws its rectangle
// alone: 6 vertex shader runs a piece, not the join template's 30 (#10057)
const int PIECE_CORNERS = ${String(LEAN_CORNERS.length)};
const int CORNER_OF[PIECE_CORNERS] = int[PIECE_CORNERS](${LEAN_CORNERS.join(", ")});

#ifdef EDGE_PULLED_CURVE
${PULLED_CURVE_GLSL}

// pieces an entry holds (PulledLineBatch's CURVE_STRIDE), one a copy of the template; a longer line takes a run of entries
const int CURVE_STRIDE = ${String(CURVE_STRIDE)};
// the template copy this vertex is in: the piece of the entry it draws
attribute float curvePiece;
// each draw slot's entry, a name a slot (PulledLineBatch's slot table)
uniform highp sampler2D edgeSlots;
${pulledTexelGlsl("edgeSlots", "pulledSlotsTexel")}
// set by pullEdge for a slot past its own curve's pieces: the vertex is put outside the clip volume
bool pulledSkip = false;
const int PIECE_TEXELS = 4;
uniform highp sampler2D rowExtent;
${ROW_END_GLSL}
#else
const int PIECE_TEXELS = 2;
${PULLED_TRIM_GLSL}
// A capped piece's ends placed on the CPU at rest (PulledLineBatch.placeEnds, restPlacement.ts), two texels a piece:
// the source end and 1, then the line's end. Read only while endsPlaced is 1 and the piece's first w is 1.
uniform highp sampler2D edgeEnds;
uniform float endsPlaced;
${pulledTexelGlsl("edgeEnds", "pulledEndsTexel")}
// A patterned piece's pattern: element length, count and gap (-1 for none), and 1 for a pattern (0 for a solid line).
uniform vec4 pulledPattern;
// The spacing a placed piece's end carries (texel 2's w), or -1 for one the shader trims.
float pulledPlacedSpacing = -1.0;
// EdgeLineBatch's patternSpacing for a piece of one length, as PatternedLineMesh's discreteMeshCount counts elements.
float pulledSpacing(float len) {
    float e = pulledPattern.x;
    if (pulledPattern.w < 0.5) {
        return 0.0;
    }
    if (pulledPattern.z >= 0.0 && pulledPattern.y < 0.0) {
        return max(e + pulledPattern.z, 1e-6);
    }
    float n;
    if (pulledPattern.y >= 0.0) {
        n = min(65536.0, max(2.0, floor(pulledPattern.y)));
    } else {
        float dynamicLength = len - 2.0 * e;
        float period = e + e * 0.5;
        float minSpacing = period - e;
        n = dynamicLength < minSpacing ? 1.0 : min(65536.0, 2.0 + max(0.0, floor((dynamicLength - minSpacing) / period)));
    }
    return n < 2.0 ? 2.0 * (len + e) : max((len - e) / (n - 1.0), 1e-6);
}
#endif

void pullEdge() {
#ifdef EDGE_PULLED_CURVE
    // an instance a draw slot, the join template drawn indexed as the object path's batch draws it, its vertex the
    // position attribute: its 14 vertices run once each, not its 30 corners (#9486)
    int slot = gl_InstanceID;
#else
    int slot = gl_VertexID / PIECE_CORNERS;
    position = JOIN_TEMPLATE[CORNER_OF[gl_VertexID - slot * PIECE_CORNERS]];
#endif
    int piece = pulledPiece(slot);
#ifdef EDGE_PULLED_CURVE
    // the slot names its entry and the entry's piece; a free slot (name -2^23) draws nothing
    int name = pulledName(pulledSlotsTexel(piece >> 2), piece);
    if (name < 0) {
        pulledSkip = true;
        return;
    }
    piece = name;
    int j = int(curvePiece + 0.5);
#endif
    int texel = piece * PIECE_TEXELS;
    vec4 tint = pulledRowsTexel(texel + 1);
#ifdef EDGE_PULLED_CURVE
    // the entry is part tint.a of its edge's run; a piece past its curve's current cut (it shrank) draws nothing
    j += int(tint.a + 0.5) * CURVE_STRIDE;
    vec4 span = pulledRowsTexel(texel + 2);
    int pieces = int(span.z + 0.5);
    if (j >= pieces) {
        pulledSkip = true;
        return;
    }
#endif
    vec4 head = pulledRowsTexel(texel);
    vec4 hiddenFlags = pulledHiddenTexel(piece >> 2);
    // a hidden piece reads as a free one: its flag is the byte (piece & 3) of its texel
    vec2 rows = dot(hiddenFlags, vec4(equal(ivec4(0, 1, 2, 3), ivec4(piece & 3)))) > 0.5 ? vec2(-1.0) : head.xy;
    pieceWidth = head.z;
    vLook = vec4(tint.rgb, head.w);
    pA = vec3(0.0);
    pB = vec3(0.0);
    if (rows.x >= 0.0 && rows.y >= 0.0) {
        vec4 a = pulledRow(int(rows.x + 0.5));
        vec4 b = pulledRow(int(rows.y + 0.5));
#ifdef EDGE_PULLED_CURVE
        vec4 end = pulledRowsTexel(texel + 3);
        if (rowEnds(a, int(rows.x + 0.5)) && rowEnds(b, int(rows.y + 0.5))) {
            vec4 counts = vec4(span.xyz, end.w);
            vec4 cut = vec4(span.w, end.xyz);
            int prev = j == 0 ? 0 : j - 1;
            int prev2 = j < 2 ? prev : j - 2;
            int next = j == pieces - 1 ? j + 1 : j + 2;
            int next2 = j >= pieces - 2 ? next : j + 3;
            pA = pulledCurvePoint(a.xyz, b.xyz, counts, cut, j);
            pB = pulledCurvePoint(a.xyz, b.xyz, counts, cut, j + 1);
            pPrev = pulledCurvePoint(a.xyz, b.xyz, counts, cut, prev);
            pPrev2 = pulledCurvePoint(a.xyz, b.xyz, counts, cut, prev2);
            pNext = pulledCurvePoint(a.xyz, b.xyz, counts, cut, next);
            pNext2 = pulledCurvePoint(a.xyz, b.xyz, counts, cut, next2);
        } else {
            pPrev = pA;
            pPrev2 = pA;
            pNext = pB;
            pNext2 = pB;
        }
    } else {
        pPrev = pA;
        pPrev2 = pA;
        pNext = pB;
        pNext2 = pB;
    }
#else
        if (rowEnds(a, int(rows.x + 0.5)) && rowEnds(b, int(rows.y + 0.5))) {
            pA = a.xyz;
            pB = b.xyz;
            // a straight piece's spare float: how far it stops before a head drawn from the row table
            vec4 placedFrom = endsPlaced > 0.5 ? pulledEndsTexel(piece * 2) : vec4(0.0);
            if (placedFrom.w > 0.5) {
                vec4 placedTo = pulledEndsTexel(piece * 2 + 1);
                pA = placedFrom.xyz;
                pB = placedTo.xyz;
                pulledPlacedSpacing = placedTo.w;
            } else if (tint.a > 0.0) {
                pulledCapTrim(int(rows.x + 0.5), int(rows.y + 0.5), a.w, b.w, tint.a, pA, pB);
            } else {
                pulledTrim(int(rows.x + 0.5), int(rows.y + 0.5), a.w, b.w, pA, pB);
            }
        }
    }
    pPrev = pA;
    pPrev2 = pA;
    pNext = pB;
    pNext2 = pB;
    // a patterned piece's spacing, as EdgeLineBatch.place gives a straight line's slot; 0 for a solid line
    run = vec2(0.0, pulledPlacedSpacing >= 0.0 ? pulledPlacedSpacing : pulledSpacing(length(pB - pA)));
#endif
#ifdef EDGE_PULLED_CURVE
    run = vec2(0.0);
#endif
}
#endif
`;

/**
 * A point behind the camera has a clip w of 0 or less, and dividing by it mirrors the point through
 * the screen's center (or gives Inf at 0), so a line with one end behind the camera would be drawn
 * as a streak across the screen (issue #7126). `nearTrim` moves such an end along its segment, in
 * clip space where the segment is still straight, to the plane z = -w: the near plane under WebGL's
 * depth range, and just behind it under WebGPU's 0 to 1 range. Either way the moved end is in front
 * of the camera (w > 0) on the segment's own line, so its screen point gives the true direction,
 * and the rasterizer clips what lies past the near plane. Both ends behind (`nearBehind`): the
 * segment draws nothing. The same arithmetic on the same two points gives the same result in every
 * piece that reads them, so two pieces sharing a corner still agree on it.
 */
export const NEAR_TRIM_GLSL = `
bool nearBehind(vec4 c) {
    return c.z + c.w < 0.0;
}

vec4 nearTrim(vec4 c, vec4 toward) {
    float dc = c.z + c.w;
    float dt = toward.z + toward.w;
    if (dc >= 0.0 || dt <= 0.0) {
        return c;
    }
    return mix(c, toward, dc / (dc - dt));
}
`;

/**
 * The vertex shader. `WORLD_WIDTH` takes `width` in world units (2D lines, and patterned lines in
 * either mode); without it `width` is the 3D solid line's screen width, drawn as it always was.
 */
export const EDGE_JOIN_VERTEX_SHADER = `
precision highp float;

#ifdef EDGE_PULLED
#ifdef EDGE_PULLED_CURVE
// the join template's vertex, from the curve batch's indexed template as the object path's batch reads it
attribute vec3 position;
#else
vec3 position;
#endif
vec3 pPrev2;
vec3 pPrev;
vec3 pA;
vec3 pB;
vec3 pNext;
vec3 pNext2;
vec2 run;
#else
attribute vec3 position;
#ifndef EDGE_CURVE_RUN
attribute vec3 pPrev2;
attribute vec3 pPrev;
attribute vec3 pA;
attribute vec3 pB;
attribute vec3 pNext;
attribute vec3 pNext2;
attribute vec2 run;
#endif
// 1 while the visibility mask hides the piece's edge, which then draws nothing; 0 (and an unbound
// attribute reads 0) draws it. One float a piece, so hiding or showing an edge writes no point.
attribute float edgeHidden;
#endif

#ifdef EDGE_SLOT_COLOR
// The piece's color and, in alpha, its opacity.
attribute vec4 edgeColor;
varying vec4 vEdgeColor;
#endif

uniform mat4 world;
uniform mat4 viewProjection;
uniform mat4 projection;
uniform vec2 resolution;
uniform float width;
uniform float minWidth;
uniform float miterLimit;

varying vec4 vScreen;
varying vec4 vOwn;
varying vec4 vOwn2;
varying vec4 vNbA;
varying vec4 vEndB;
varying vec4 vNbB;
varying vec4 vPrev2;
varying vec4 vNext2;
varying vec4 vWidth;
varying vec3 vFar;
#ifdef EDGE_LINE_AA
// The pixel's signed distance from the center line and the line's drawn half width there, both in
// pixels and times w, then w: divided by the interpolated w they are linear on screen.
varying vec3 vAcross;
#endif

#ifdef EDGE_WIDENED
attribute float runTotal;
attribute vec4 edgeColorA;
attribute vec4 edgeColorB;
attribute vec4 edgeParams;
attribute vec4 edgeMeta;
attribute vec4 edgeTimes;
// How many times the line's own width this batch draws: an edge effect's reach, 1 otherwise.
uniform float edgeReach;
varying vec4 vEdgeColorA;
varying vec4 vEdgeColorB;
varying vec4 vEdgeParams;
varying vec4 vEdgeMeta;
varying vec4 vEdgeTimes;
varying float vEdgeTotal;
#endif

#ifdef EDGE_FADE
// In CSS pixels on screen: where the fade starts and ends, then what it multiplies the opacity by
// at its end.
uniform vec3 edgeFade;
#endif

#ifdef EDGE_AGED
// The piece's edge's start, and the window's start and end and the opacity at its start, all
// normalized over the data's extent (a float cannot hold an epoch).
attribute float edgeAge;
uniform vec3 edgeAgeWindow;
#endif

const float EPS = 1e-4;
${PULLED_EDGE_GLSL}
${CURVE_RUN_GLSL}
${NEAR_TRIM_GLSL}
vec4 clipOf(vec3 p) {
    return viewProjection * (world * vec4(p, 1.0));
}

vec2 toPx(vec4 c) {
    return c.xy / c.w * 0.5 * resolution;
}

vec2 perpOf(vec2 v) {
    return vec2(-v.y, v.x);
}

// Half the line's width in pixels at a point, before a sub-pixel line is widened: never under
// half of minWidth, the fewest pixels wide the line is drawn (line.minScreenWidth).
float halfWidthAt(vec4 c) {
#ifdef EDGE_PULLED
    float lineWidth = pieceWidth;
#else
    float lineWidth = width;
#endif
#ifdef WORLD_WIDTH
    float hw = lineWidth * length(world[1].xyz) * projection[1][1] * resolution.y * 0.25 / c.w;
#else
    // The 3D line's own scale: an offset of width / 2 over the resolution in clip space, which the
    // perspective divide tapers with distance.
    float hw = lineWidth * 0.25 / c.w;
#endif
    return max(hw, minWidth * 0.5);
}

// A line thinner than one pixel is drawn one pixel wide and fainter, as a canvas draws a hairline.
float drawnHalfWidth(float hw) {
    return hw > 0.0 && hw < 0.5 ? 0.5 : hw;
}

#ifdef EDGE_WIDENED
// The line's width along the whole edge (0 to 1) as a multiple of its width: straight from the
// source's taper (edgeTimes.w) to the target's (edgeMeta.w), or, when both narrow the line, full
// width at the middle and straight down to each end.
float taperAt(float along) {
    float t = clamp(along, 0.0, 1.0);
    float s = edgeTimes.w;
    float e = edgeMeta.w;
    if (s < 1.0 && e < 1.0) {
        return t < 0.5 ? mix(s, 1.0, t * 2.0) : mix(1.0, e, t * 2.0 - 1.0);
    }
    return mix(s, e, t);
}
#endif

// Half the line's drawn width at a point's clip position, along the whole edge (0 to 1) for a
// taper: the width the piece ending there draws it at.
float drawnHalfWidthAt(vec4 c, float along) {
    float raw = halfWidthAt(c);
#ifdef EDGE_WIDENED
    raw *= taperAt(along) * edgeReach;
#endif
    return drawnHalfWidth(raw);
}

// The center line of the piece from p0 to p1: its unit normal and offset (n, c, so a point x is
// dot(x, n) - c from it), and its length. Every piece that reads this piece computes it from the
// same two points with this same arithmetic, so all of them get the same line.
vec4 lineOf(vec2 p0, vec2 p1) {
    vec2 v = p1 - p0;
    float len = length(v);
    vec2 dir = len > EPS ? v / len : vec2(1.0, 0.0);
    vec2 n = vec2(-dir.y, dir.x);
    return vec4(n, dot(p0, n), len);
}

// The corner at p between the piece from q0 and the piece to q1: unit directions in and out, and
// the bisector's normal t. The same arithmetic on the same three points in both pieces.
void cornerAt(vec2 q0, vec2 p, vec2 q1, out vec2 dIn, out vec2 dOut, out vec2 t, out float lenIn, out float lenOut) {
    vec2 a = p - q0;
    vec2 b = q1 - p;
    lenIn = length(a);
    lenOut = length(b);
    dIn = lenIn > EPS ? a / lenIn : vec2(0.0);
    dOut = lenOut > EPS ? b / lenOut : vec2(0.0);
    vec2 s = dIn + dOut;
    float sl = length(s);
    t = sl > 1e-6 ? s / sl : dIn;
}

// Whether the two pieces at a corner end at its miter line -- the line through the two miter
// points -- and so share that edge exactly (issue #5799): within the miter limit, and no further
// along either piece than half the shorter is long, so each piece stays a convex quadrilateral.
// tip is the miter point on the +n side (the other is -tip). Both pieces compute it from the same
// three corners and the same half width with this same arithmetic, so their triangles meet along
// one edge, and the rasterizer splits every pixel on it between them by sample: nothing lost under
// anti-aliasing, nothing drawn twice. A straight run's corner is its square end (tip = n * hw).
bool miterAt(vec2 dIn, vec2 dOut, float lenIn, float lenOut, float hw, out vec2 tip) {
    vec2 sum = perpOf(dIn) + perpOf(dOut);
    float sl = length(sum);
    float cosH = max(sl * 0.5, 1e-6);
    float sinH = sqrt(max(0.0, 1.0 - cosH * cosH));
    tip = sl > 1e-6 ? sum / sl * hw / cosH : vec2(0.0);
    return sl > 1e-6 && 1.0 / cosH <= miterLimit && hw * sinH / cosH <= 0.5 * min(lenIn, lenOut);
}

// The point, offset from the corner p, where the side s (+1 or -1) of the piece from q0 meets the
// same side of the piece to q1, each piece a trapezoid of half widths w0 to w and w to w1 (under
// perspective its sides are not parallel to its center line). Where the two sides run parallel
// (a straight run) it is the miter point. Both pieces call it with the same arguments.
vec2 sideMeet(vec2 q0, float w0, vec2 p, float w, vec2 q1, float w1, vec2 dIn, vec2 dOut, float s, vec2 tip) {
    vec2 a = s * perpOf(dIn) * w;
    vec2 ea = a - (q0 - p + s * perpOf(dIn) * w0);
    vec2 b = s * perpOf(dOut) * w;
    vec2 eb = q1 - p + s * perpOf(dOut) * w1 - b;
    float den = ea.x * eb.y - ea.y * eb.x;
    if (abs(den) <= 1e-4 * length(ea) * length(eb)) {
        return s * tip;
    }
    vec2 ab = b - a;
    return a + ea * ((ab.x * eb.y - ab.y * eb.x) / den);
}

void main() {
#ifdef EDGE_PULLED
    pullEdge();
#ifdef EDGE_PULLED_CURVE
    if (pulledSkip) {
        // Every vertex of the slot at one point outside the clip volume: no triangle, no fragment.
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
    }
#endif
#else
    if (edgeHidden > 0.5) {
        // Every vertex of the piece at one point outside the clip volume: no triangle, no fragment.
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
    }
#ifdef EDGE_CURVE_RUN
    if (!readSlot()) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
    }
#endif
#endif
#ifdef EDGE_SLOT_COLOR
    vEdgeColor = edgeColor;
#endif
    bool atB = position.x > 0.5;
    float side = position.y;
    bool joinVertex = position.z > 0.5;
    bool clipVertex = position.z > 1.5;

    // Every point is trimmed toward its neighbor nearer this piece before it is projected, so a
    // point behind the camera is never divided by its w (issue #7126); a corner behind the camera
    // joins nothing, and its neighbor, reading the same points, agrees.
    vec4 uA = clipOf(pA);
    vec4 uB = clipOf(pB);
    vec4 uPrev = clipOf(pPrev);
    vec4 uNext = clipOf(pNext);
    if (nearBehind(uA) && nearBehind(uB)) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
    }
    vec4 cA = nearTrim(uA, uB);
    vec4 cB = nearTrim(uB, uA);
    vec4 cPrev = nearTrim(uPrev, uA);
    vec4 cNext = nearTrim(uNext, uB);
    vec4 cPrev2 = nearTrim(clipOf(pPrev2), uPrev);
    vec4 cNext2 = nearTrim(clipOf(pNext2), uNext);
    vec2 sA = toPx(cA);
    vec2 sB = toPx(cB);
    vec2 sPrev = nearBehind(uA) ? sA : toPx(cPrev);
    vec2 sNext = nearBehind(uB) ? sB : toPx(cNext);

    vec2 own = sB - sA;
    float lenOwn = length(own);
    vec2 d = lenOwn > EPS ? own / lenOwn : vec2(1.0, 0.0);
    vec2 n = perpOf(d);

    vec2 inA; vec2 outA; vec2 tA; float lenInA; float lenOutA;
    cornerAt(sPrev, sA, sB, inA, outA, tA, lenInA, lenOutA);
    vec2 inB; vec2 outB; vec2 tB; float lenInB; float lenOutB;
    cornerAt(sA, sB, sNext, inB, outB, tB, lenInB, lenOutB);

    bool joinedA = lenInA > EPS && lenOwn > EPS;
    bool joinedB = lenOutB > EPS && lenOwn > EPS;

    float rawA = halfWidthAt(cA);
    float rawB = halfWidthAt(cB);
#ifdef EDGE_WIDENED
    // The taper: the width at each end of the piece, by how far along the whole edge it is.
    float total = runTotal;
    float alongA = total > 0.0 ? clamp(run.x / total, 0.0, 1.0) : 0.0;
    float alongB = total > 0.0 ? clamp((run.x + length(pB - pA)) / total, 0.0, 1.0) : 1.0;
    rawA *= taperAt(alongA) * edgeReach;
    rawB *= taperAt(alongB) * edgeReach;
    vEdgeColorA = edgeColorA;
    vEdgeColorB = edgeColorB;
    vEdgeParams = edgeParams;
    vEdgeMeta = edgeMeta;
    vEdgeTimes = edgeTimes;
    vEdgeTotal = total;
#endif
    float hwA = drawnHalfWidth(rawA);
    float hwB = drawnHalfWidth(rawB);
    vec2 tipA; vec2 tipB;
    bool miterA = joinedA && miterAt(inA, outA, lenInA, lenOutA, hwA, tipA);
    bool miterB = joinedB && miterAt(inB, outB, lenInB, lenOutB, hwB, tipB);

    // The neighbors' far ends, at the widths they are drawn, and the pieces two away.
#ifdef EDGE_WIDENED
    float perTotal = total > 0.0 ? 1.0 / total : 0.0;
#else
    float perTotal = 0.0;
#endif
    float hwPrevFar = drawnHalfWidthAt(cPrev, (run.x - length(pA - pPrev)) * perTotal);
    float hwNextFar = drawnHalfWidthAt(cNext, (run.x + length(pB - pA) + length(pNext - pB)) * perTotal);
    vec2 sPrev2 = nearBehind(uPrev) ? sPrev : toPx(cPrev2);
    vec2 sNext2 = nearBehind(uNext) ? sNext : toPx(cNext2);
    vec4 linePrev2 = lineOf(sPrev2, sPrev);
    vec4 lineNext2 = lineOf(sNext, sNext2);
    float backPrev2 = run.x - length(pA - pPrev) - length(pPrev - pPrev2);
    float aheadNext2 = run.x + length(pB - pA) + length(pNext - pB) + length(pNext2 - pNext);
    // Whether the neighbors' far corners are shared miter lines too: then the piece two away
    // cannot reach this one.
    vec2 i2; vec2 o2; vec2 t2; float li2; float lo2; vec2 tip2;
    cornerAt(sPrev2, sPrev, sA, i2, o2, t2, li2, lo2);
    bool miterPrev = miterA && li2 > EPS && miterAt(i2, o2, li2, lo2, hwPrevFar, tip2);
    cornerAt(sB, sNext, sNext2, i2, o2, t2, li2, lo2);
    bool miterNext = miterB && lo2 > EPS && miterAt(i2, o2, li2, lo2, hwNextFar, tip2);
    // Each corner: 0 the clipped join, 1 a shared miter line, 2 a shared miter line past a
    // neighbor whose other corner is one too.
    float cornerA = miterPrev ? 2.0 : miterA ? 1.0 : 0.0;
    float cornerB = miterNext ? 2.0 : miterB ? 1.0 : 0.0;
    // Both corners in one float (cornerA + 3 cornerB), so the widened batch stays within the 15
    // varying rows WebGL2 guarantees.
    vFar = vec3(
        drawnHalfWidthAt(cPrev2, backPrev2 * perTotal),
        drawnHalfWidthAt(cNext2, aheadNext2 * perTotal),
        cornerA + 3.0 * cornerB
    );

    vec4 cP = atB ? cB : cA;
    vec2 sP = atB ? sB : sA;
    float hw = atB ? hwB : hwA;
    float raw = atB ? rawB : rawA;
    bool joined = atB ? joinedB : joinedA;

#ifdef EDGE_LINE_AA
    // Half a pixel more on each side: the smoothed edge falls off from hw - 0.5 to hw + 0.5. Only a
    // piece that stands alone, joined to no neighbor (a straight line, whichever batch draws it), is
    // smoothed: a corner's pieces keep their hard, shared edges (#10593).
    bool smoothed = !joinedA && !joinedB;
    float across = side * (smoothed ? hw + 0.5 : hw);
    vec2 off = n * across;
#else
    vec2 off = side * n * hw;
#endif
    bool onMiterLine = atB ? miterB : miterA;
    if (lenOwn <= EPS) {
        off = vec2(0.0);
    } else if (onMiterLine && !joinVertex && side != 0.0) {
        // A side vertex on the corner's shared miter line. The two pieces at the corner must put
        // it at exactly the same clip position, or pixel centers on the line fall to neither (or
        // both), so it is computed on one path for either end from the three points around the
        // corner, selected first: both pieces run the same arithmetic on the same values.
        // ponytail: a tapered edge's widths come from distances summed in two ways, so its corners
        // can differ in the last bit; add a per-corner width attribute if that ever shows.
        vec3 q0 = atB ? pA : pPrev;
        vec3 q = atB ? pB : pA;
        vec3 q1 = atB ? pNext : pB;
        float lenQ = length(q - q0);
        float along = atB ? run.x + length(pB - pA) : run.x;
        // A corner on a miter line is in front of the camera; its two other points are trimmed
        // toward it, as both pieces trim them.
        vec4 cq = clipOf(q);
        vec4 cq0 = nearTrim(clipOf(q0), cq);
        vec4 cq1 = nearTrim(clipOf(q1), cq);
        vec2 k0 = toPx(cq0);
        vec2 k = toPx(cq);
        vec2 k1 = toPx(cq1);
        vec2 dIn; vec2 dOut; vec2 t; float lenIn; float lenOut;
        cornerAt(k0, k, k1, dIn, dOut, t, lenIn, lenOut);
        float w = drawnHalfWidthAt(cq, along * perTotal);
        vec2 tip;
        miterAt(dIn, dOut, lenIn, lenOut, w, tip);
        vec2 meet = sideMeet(
            k0, drawnHalfWidthAt(cq0, (along - lenQ) * perTotal),
            k, w,
            k1, drawnHalfWidthAt(cq1, (along + length(q1 - q)) * perTotal),
            dIn, dOut, side, tip
        );
        cP = cq;
        sP = k;
        off = meet;
    } else if (onMiterLine) {
        // The join's triangles fold away to the center.
        off = vec2(0.0);
    } else if (joinVertex && joined) {
        vec2 dIn = atB ? inB : inA;
        vec2 dOut = atB ? outB : outA;
        float lenIn = atB ? lenInB : lenInA;
        float lenOut = atB ? lenOutB : lenOutA;
        float cr = dIn.x * dOut.y - dIn.y * dOut.x;
        float outer = cr > 0.0 ? -1.0 : 1.0;
        if (side * outer > 0.0) {
            vec2 sum = perpOf(dIn) + perpOf(dOut);
            float sl = length(sum);
            float cosH = max(sl * 0.5, 1e-6);
            float sinH = sqrt(max(0.0, 1.0 - cosH * cosH));
            // The miter direction, outwards; a U-turn's is straight on along the line.
            vec2 m = sl > 1e-6 ? outer * sum / sl : dIn;
            // How far past the corner the outer edge runs: to the miter tip, or to the clip line
            // at miterLimit half-widths from the corner (SVG 2's miter-clip), and never further
            // than the shorter piece is long. Measured along the edge, so a U-turn is stable.
            float tMiter = hw * sinH / cosH;
            float tLimit = 1.0 / cosH <= miterLimit ? tMiter : (miterLimit - cosH) * hw / sinH;
            float tMax = min(min(lenIn, lenOut), tLimit);
            if (tMiter <= tMax) {
                off = m * hw / cosH;
            } else if (clipVertex) {
                off = m * (hw * cosH + tMax * sinH);
            } else {
                off = side * n * hw + (atB ? d : -d) * tMax;
            }
        } else {
            off = vec2(0.0);
        }
    }

    gl_Position = cP;
    gl_Position.xy += off * 2.0 / resolution * cP.w;

    vec2 here = sP + off;
    vScreen = vec4(here * cP.w, cP.w, hw);
#ifdef EDGE_LINE_AA
    // a negative half width marks a piece drawn unsmoothed
    vAcross = vec3(lenOwn > EPS ? across * cP.w : 0.0, smoothed ? hw * cP.w : -1.0, cP.w);
#endif

    float worldOwn = length(pB - pA);
    vOwn = vec4(sA, d);
    vOwn2 = vec4(lenOwn, lenOwn > EPS ? worldOwn / lenOwn : 0.0, run.x, run.y);
    vNbA = vec4(-inA, joinedA ? lenInA : 0.0, lenInA > EPS ? length(pA - pPrev) / lenInA : 0.0);
    vEndB = vec4(sB, hwPrevFar, hwNextFar);
    vNbB = vec4(outB, joinedB ? lenOutB : 0.0, lenOutB > EPS ? length(pNext - pB) / lenOutB : 0.0);
    // A piece two away is drawn only past a joined neighbor; its length 0 marks none.
    vPrev2 = vec4(linePrev2.xyz, joinedA && linePrev2.w > EPS ? linePrev2.w : 0.0);
    vNext2 = vec4(lineNext2.xyz, joinedB && lineNext2.w > EPS ? lineNext2.w : 0.0);
    // The coverage is under 1 for a hairline; the last is the own center line's offset, which the
    // pieces two away compute the same way.
    vWidth = vec4(hwA, hwB, raw > 0.0 && raw < 0.5 ? raw * 2.0 : 1.0, lineOf(sA, sB).z);
#ifdef EDGE_FADE
    // The whole edge on screen: its length at this piece's pixels per world unit, which is the
    // exact length of a straight edge.
    float edgePx = worldOwn > EPS ? total * lenOwn / worldOwn : lenOwn;
    float faded = clamp((edgePx - edgeFade.x) / max(edgeFade.y - edgeFade.x, EPS), 0.0, 1.0);
    vWidth.z *= mix(1.0, edgeFade.z, faded);
#endif
#ifdef EDGE_AGED
    // Age: 0 at the window's end, 1 at its start, folded into the coverage as the fade above is.
    float ageSpan = edgeAgeWindow.y - edgeAgeWindow.x;
    float age = ageSpan > 0.0 ? clamp((edgeAgeWindow.y - edgeAge) / ageSpan, 0.0, 1.0) : 0.0;
    vWidth.z *= mix(1.0, edgeAgeWindow.z, age);
#endif
}
`;

/**
 * The fragment shader. `pattern` is (element length along the line, kind, half the line's width),
 * all in world units; kind 0 is solid, 1 dash or box, 2 dot, 3 diamond, 4 star, 5 a dash array (`dashA` then `dashB`,
 * dashes and gaps alternating, in world units).
 */
export const EDGE_JOIN_FRAGMENT_SHADER = `
precision highp float;

uniform vec3 color;
uniform float opacity;
uniform vec3 pattern;
uniform vec4 dashA;
uniform vec4 dashB;
uniform vec2 resolution;
uniform float miterLimit;
// The viewport's size in the pixels being drawn (the canvas's, or a capture's); 0 when unknown.
uniform vec2 fragmentSize;
#ifdef EDGE_HOLLOW
// The share of the line's drawn width, down its middle, left undrawn: a casing around another line.
uniform float hollow;
#endif

#ifdef EDGE_PULLED
// The piece's own color and opacity (PULLED_EDGE_GLSL).
flat varying vec4 vLook;
#endif
varying vec4 vScreen;
varying vec4 vOwn;
varying vec4 vOwn2;
varying vec4 vNbA;
varying vec4 vEndB;
varying vec4 vNbB;
varying vec4 vPrev2;
varying vec4 vNext2;
varying vec4 vWidth;
varying vec3 vFar;
#ifdef EDGE_LINE_AA
varying vec3 vAcross;
#endif

#ifdef EDGE_WIDENED
varying vec4 vEdgeColorA;
varying vec4 vEdgeColorB;
varying vec4 vEdgeParams;
varying vec4 vEdgeMeta;
varying vec4 vEdgeTimes;
varying float vEdgeTotal;
uniform float edgeReach;
#endif

#ifdef EDGE_SLOT_COLOR
varying vec4 vEdgeColor;
#endif

#ifdef EDGE_SHADED
// Defined after this text by the shader runtime: the shader's color for one pixel of the line.
vec4 graphty_edgeShade(float t, float side, float lengthPx, float widthPx, float coverage);
#endif

// How far inside its edges a piece or a join must cover a pixel's center to count, in pixels: more
// than where the rasterizer, which snaps corners to a sub-pixel grid, might put an edge, so a piece
// counted as covering a pixel always draws it.
const float INSIDE = 0.05;
// Pixels of difference between two distances that rounding alone could make.
const float TIE = 1e-3;

// Whether a point u from a piece's near end is inside the piece, by m: dir along it, len long,
// hwNear and hwFar half its width at its ends (a trapezoid under perspective, as its triangles
// draw it).
bool inPiece(vec2 u, vec2 dir, float len, float hwNear, float hwFar, float m) {
    float a = dot(u, dir);
    float c = dot(u, vec2(-dir.y, dir.x));
    return len > 0.0 && a >= m && a <= len - m && abs(c) <= mix(hwNear, hwFar, a / len) - m;
}

// Whether a point u from a corner is inside the join its two pieces draw on the outside of it, by
// m: dIn and dOut the pieces' unit directions, lenIn and lenOut their lengths (0 for none), hw half
// the line's width there. The same miter, clipped the same way, as the vertex shader draws.
bool inJoin(vec2 u, vec2 dIn, vec2 dOut, float lenIn, float lenOut, float hw, float m) {
    if (lenIn <= 0.0 || lenOut <= 0.0 || dot(u, dIn) < m || dot(u, dOut) > -m) {
        return false;
    }
    float outer = dIn.x * dOut.y - dIn.y * dOut.x > 0.0 ? -1.0 : 1.0;
    vec2 nIn = outer * vec2(-dIn.y, dIn.x);
    vec2 nOut = outer * vec2(-dOut.y, dOut.x);
    if (dot(u, nIn) > hw - m || dot(u, nOut) > hw - m) {
        return false;
    }
    vec2 sum = nIn + nOut;
    float sl = length(sum);
    float cosH = max(sl * 0.5, 1e-6);
    float sinH = sqrt(max(0.0, 1.0 - cosH * cosH));
    vec2 mid = sl > 1e-6 ? sum / sl : dIn;
    float tMiter = hw * sinH / cosH;
    float tLimit = 1.0 / cosH <= miterLimit ? tMiter : (miterLimit - cosH) * hw / sinH;
    float tMax = min(min(lenIn, lenOut), tLimit);
    return tMiter <= tMax || dot(u, mid) <= hw * cosH + tMax * sinH - m;
}

// Whether a pattern element covers a point: elements centered r, r + spacing, r + 2 spacing, ...
// along the edge, r half an element's length.
bool patternOn(float dist, float across, float spacing) {
    if (pattern.y < 0.5 || spacing <= 0.0) {
        return true;
    }
    if (pattern.y > 4.5) {
        // a dash array, repeating every spacing from the line's start: which dash or gap the point is in
        float t = mod(max(dist, 0.0), spacing);
        float s = dashA.x;
        if (t < s) { return true; }
        s += dashA.y;
        if (t < s) { return false; }
        s += dashA.z;
        if (t < s) { return true; }
        s += dashA.w;
        if (t < s) { return false; }
        s += dashB.x;
        if (t < s) { return true; }
        s += dashB.y;
        if (t < s) { return false; }
        return t < s + dashB.z;
    }
    float r = pattern.x * 0.5;
    float k = max(0.0, floor((dist - r) / spacing + 0.5));
    float off = dist - r - k * spacing;
    if (pattern.y < 1.5) {
        return abs(off) <= r;
    }
    if (pattern.y < 2.5) {
        return off * off + across * across <= r * r;
    }
    if (pattern.y < 3.5) {
        // a diamond: its points r along the line and half the line's width across it
        return abs(off) / r + abs(across) / max(pattern.z, 1e-6) <= 1.0;
    }
    // a five-pointed star, r to its points and 0.4 r to the corners between them, a point along the line
    // (PatternedLineRenderer.createStarGeometry): fold the angle into half of one point and test the edge from the
    // point to the corner beside it
    float len = length(vec2(off, across));
    float sector = 6.2831853 / 5.0;
    float a = mod(atan(across, off), sector);
    a = min(a, sector - a);
    vec2 q = len * vec2(cos(a), sin(a));
    vec2 tip = vec2(r, 0.0);
    vec2 side = 0.4 * r * vec2(cos(sector * 0.5), sin(sector * 0.5)) - tip;
    return side.x * (q.y - tip.y) - side.y * (q.x - tip.x) >= 0.0;
}

void main() {
    vec2 x = vScreen.xy / vScreen.z;
    float m = INSIDE;
    // The center of the pixel being drawn. Interpolated, the position is off by up to a few
    // hundredths of a pixel, differently in each piece's triangles, so near the inside of a corner
    // -- where both pieces' edges and the bisector meet -- two pieces could each give a pixel to
    // the other, or each keep it (issue #3114). Snapped, every piece tests the same point.
    if (fragmentSize.x > 0.0 && fragmentSize.y > 0.0) {
        vec2 cell = resolution / fragmentSize;
        x = (floor((x + 0.5 * resolution) / cell) + 0.5) * cell - 0.5 * resolution;
        m *= max(cell.x, cell.y);
    }

    // Which piece draws the pixel: of the pieces whose shape -- the piece, and the joins at its
    // corners -- covers its center, the one whose center line is nearest, the earlier on a tie.
    // Between two neighbors that is the bisector of their corner, inside it and out; past a piece
    // shorter than the line is wide it settles the overlap of the pieces either side (issue
    // #3096). In the join at one of this piece's own corners the two pieces' triangles already
    // split it, along the same line. A pixel no shape covers is the line's anti-aliased edge,
    // drawn by whichever piece reaches it. Each pair of pieces is compared from the same point by the same arithmetic in
    // both, so exactly one of them takes the pixel.
    // ponytail: a piece three away (two short pieces in a row) is not read, and can still overlap.
#ifndef EDGE_PULLED_LEAN
    // The lean program's straight solid piece has no neighbor and no pattern: the rasterizer's
    // coverage of its rectangle is its whole shape, with no ownership test and no discard.
    float lenOwn = vOwn2.x;
    vec2 uA = x - vOwn.xy;
    vec2 uB = x - vEndB.xy;
    vec2 u2 = uA - vNbA.xy * vNbA.z;
    vec2 uN2 = uB - vNbB.xy * vNbB.z;
    vec2 back2 = vec2(-vPrev2.y, vPrev2.x);
    vec2 ahead2 = vec2(vNext2.y, -vNext2.x);

    // Coverage is first tested INSIDE the shapes' edges, where every piece agrees with what the
    // rasterizer drew. A pixel that no shape covers by that much -- where two edges cross, or at
    // the line's anti-aliased edge -- is tested again at the edges themselves.
    bool inPrev2 = false;
    bool inPrev = false;
    bool inNext = false;
    bool inNext2 = false;
    // Past a corner the two pieces end at its shared miter line (vFar.z), they do not
    // overlap, and the rasterizer splits the pixels on that line by sample: neither tests the
    // other, nor the piece beyond it, for ownership, so neither discards a pixel the other cannot
    // fully draw. A curve's corners all are, so a solid curve discards nothing (issue #5799). A
    // dash still reads the neighbors: each piece draws its side of the miter line where either
    // piece's dash covers it, so the two halves of the inside overlap make the union they did.
    float corners = floor(vFar.z + 0.5);
    float cornerB = floor((corners + 0.5) / 3.0);
    float cornerA = corners - 3.0 * cornerB;
    bool sharedA = cornerA > 0.5;
    bool sharedB = cornerB > 0.5;
    // The piece two away can still overlap this one unless the neighbor between is shared at
    // both its corners (a U whose middle is short, say).
    bool clearPrev2 = cornerA > 1.5;
    bool clearNext2 = cornerB > 1.5;
    for (int attempt = 0; attempt < 2; attempt++) {
        float mm = attempt == 0 ? m : 0.0;
        bool joinPrev = inJoin(u2, -back2, -vNbA.xy, vPrev2.w, vNbA.z, vEndB.z, mm);
        bool joinA = inJoin(uA, -vNbA.xy, vOwn.zw, vNbA.z, lenOwn, vWidth.x, mm);
        bool joinB = inJoin(uB, vOwn.zw, vNbB.xy, lenOwn, vNbB.z, vWidth.y, mm);
        bool joinNext = inJoin(uN2, vNbB.xy, ahead2, vNbB.z, vNext2.w, vEndB.w, mm);
        inPrev2 = inPiece(u2, back2, vPrev2.w, vEndB.z, vFar.x, mm);
        inPrev = inPiece(uA, vNbA.xy, vNbA.z, vWidth.x, vEndB.z, mm);
        inNext = inPiece(uB, vNbB.xy, vNbB.z, vWidth.y, vEndB.w, mm);
        inNext2 = inPiece(uN2, ahead2, vNext2.w, vEndB.w, vFar.y, mm);
        bool byPrev2 = !clearPrev2 && (inPrev2 || joinPrev);
        bool byPrev = !sharedA && (inPrev || joinPrev || joinA);
        bool byOwn = inPiece(uA, vOwn.zw, lenOwn, vWidth.x, vWidth.y, mm) || joinA || joinB;
        bool byNext = !sharedB && (inNext || joinB || joinNext);
        bool byNext2 = !clearNext2 && (inNext2 || joinNext);

        if (byPrev2 || byPrev || byOwn || byNext || byNext2) {
            // Distances within TIE of each other are a tie, so two pieces along the same line (a
            // U-turn) split their overlap by order, not by rounding. The later piece's distance
            // plus TIE, in both pieces, so the two tests are exact complements.
            vec2 nOwn = vec2(-vOwn.w, vOwn.z);
            float dOwn = abs(dot(x, nOwn) - vWidth.w);
            bool lost = !byOwn
                || (byPrev2 && abs(dot(x, vPrev2.xy) - vPrev2.z) <= dOwn + TIE)
                || (byPrev && !joinA && abs(dot(uA, vec2(vNbA.y, -vNbA.x))) <= abs(dot(uA, nOwn)) + TIE)
                || (byNext && !joinB && abs(dot(uB, vec2(-vNbB.y, vNbB.x))) + TIE < abs(dot(uB, nOwn)))
                || (byNext2 && abs(dot(x, vNext2.xy) - vNext2.z) + TIE < dOwn);
            if (lost) {
                discard;
            }
            break;
        }
    }

    if (pattern.y > 0.5) {
        float spacing = vOwn2.w;
        float acrossScale = vScreen.w > 0.0 ? pattern.z / vScreen.w : 0.0;
        vec2 u = x - vOwn.xy;
        vec2 dir = vOwn.zw;
        float along = clamp(dot(u, dir), 0.0, lenOwn);
        bool on = patternOn(vOwn2.z + along * vOwn2.y, dot(u, vec2(-dir.y, dir.x)) * acrossScale, spacing);
        if (!on && inPrev) {
            float a = dot(uA, vNbA.xy);
            on = patternOn(vOwn2.z - a * vNbA.w, dot(uA, vec2(-vNbA.y, vNbA.x)) * acrossScale, spacing);
        }
        if (!on && inNext) {
            float a = dot(uB, vNbB.xy);
            on = patternOn(vOwn2.z + lenOwn * vOwn2.y + a * vNbB.w, dot(uB, vec2(-vNbB.y, vNbB.x)) * acrossScale, spacing);
        }
        // The pieces two away, measured at their neighbors' scale.
        if (!on && inPrev2) {
            float a = dot(u2, back2);
            on = patternOn(vOwn2.z - vNbA.z * vNbA.w - a * vNbA.w, dot(u2, vec2(-back2.y, back2.x)) * acrossScale, spacing);
        }
        if (!on && inNext2) {
            float a = dot(uN2, ahead2);
            float start = vOwn2.z + lenOwn * vOwn2.y + vNbB.z * vNbB.w;
            on = patternOn(start + a * vNbB.w, dot(uN2, vec2(-ahead2.y, ahead2.x)) * acrossScale, spacing);
        }
        if (!on) {
            discard;
        }
    }

#endif
#ifdef EDGE_HOLLOW
    // A casing leaves its middle to the line it surrounds, drawn there at its own depth: the
    // casing can then stand in front of every other line and still not cover its own.
    // The middle is that line's drawn half width, a pixel wide at least as a hairline is
    // (drawnHalfWidth), and takes a pixel whose center is on its edge.
    float hollowHw = vScreen.w * hollow;
    hollowHw = hollowHw > 0.0 && hollowHw < 0.5 ? 0.5 : hollowHw;
    if (abs(dot(x - vOwn.xy, vec2(-vOwn.w, vOwn.z))) <= hollowHw + TIE) {
        discard;
    }
#endif
#ifdef EDGE_SHADED
    // Where this pixel is on the whole edge: t along it from its source, side across the line's
    // own width (beyond +-1 on an effect's wider ribbon), and the edge's length on screen.
    vec2 uS = x - vOwn.xy;
    float alongS = clamp(dot(uS, vOwn.zw), 0.0, lenOwn);
    float tS = vEdgeTotal > 0.0 ? clamp((vOwn2.z + alongS * vOwn2.y) / vEdgeTotal, 0.0, 1.0) : 0.0;
    float hwLine = max(vScreen.w / max(edgeReach, 1.0), 1e-3);
    float sideS = clamp(dot(uS, vec2(-vOwn.w, vOwn.z)) / hwLine, -edgeReach, edgeReach);
    float pxPerWorld = vOwn2.y > 0.0 ? 1.0 / vOwn2.y : 0.0;
    gl_FragColor = graphty_edgeShade(tS, sideS, vEdgeTotal * pxPerWorld, 2.0 * hwLine, vWidth.z);
#elif defined(EDGE_SLOT_COLOR)
    gl_FragColor = vec4(vEdgeColor.rgb, vEdgeColor.a * vWidth.z);
#else
#ifdef EDGE_PULLED
    gl_FragColor = vec4(vLook.rgb, vLook.a * vWidth.z);
#else
    gl_FragColor = vec4(color, opacity * vWidth.z);
#endif
#endif
#ifdef EDGE_LINE_AA
    // The share of the pixel the line covers, from its distance to the center line: a smoothstep
    // across one pixel at each side (antialias "shader", no multisampling). A line under a pixel
    // wide is drawn a pixel wide and fainter (vWidth.z), so its whole profile still sums to its width.
    if (vAcross.y >= 0.0) {
        float hwAA = vAcross.y / vAcross.z;
        float acrossAA = abs(vAcross.x / vAcross.z);
        gl_FragColor.a *= 1.0 - smoothstep(hwAA - 0.5, hwAA + 0.5, acrossAA);
#ifdef EDGE_LINE_AA_CUT
        // In 3D a fragment writes depth however faint it is, and a farther line drawn after it fails
        // the depth test there: drop the outer half of the fringe (coverage under about 0.16) and any
        // fragment fainter than four levels in 255, so a faint or thin line cuts no hole in a farther one.
        if (acrossAA > hwAA + 0.25 || gl_FragColor.a < 4.0 / 255.0) {
            discard;
        }
#endif
    }
#endif
#ifdef EDGE_OPAQUE
    gl_FragColor.a = 1.0;
#endif
}
`;
