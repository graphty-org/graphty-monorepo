/**
 * @file A curved edge's path, worked out from its two node centers and a few numbers kept per edge, so a
 * shader can draw it from the row table (design/rendering/row-renderer.md, stage 21).
 *
 * The object path draws a lone curve (`line.bezier`) as `EdgeMesh.createBezierLine`'s samples, cut where
 * the run of samples leaves each node (`Edge.placeRoute`: `routeOutside`, then `crossingOf` on the chord
 * between the last sample inside and the first outside). This file is that path again in plain numbers:
 * {@link bezierSamples} gives the same samples, {@link curveSpan} the numbers the cut leaves (which
 * sample is first outside, how many pieces, and how far along each cut chord the line starts and stops),
 * and {@link curvePathPoint} any one point of the cut path from those numbers alone. `PULLED_CURVE_GLSL`
 * is {@link curvePathPoint} for a shader. A curve fanned out of a bundle (`edgeRoute.fanArc`) is the same
 * cut of another path: a quadratic that bows a signed distance to the chord's left, kept in the span. A curve drawn
 * as an arc of a circle through both centers (`line.arcRadius`, `edgeRoute.centerArc`) is the cut of a third, kept as
 * its radius, a raised arc (`line.route` "arc", `edgeRoute.raisedArc`) as its height, and a great-circle arc over a
 * globe (`line.route` "great-circle", `edgeRoute.greatCircleArc`) as its height and the angle it turns through. A
 * self-loop's teardrop (`edgeRoute.loopTeardrop`) is the cut of a cubic from its node's center back to it, kept as
 * its two control points ({@link loopShape}). A curve through a support point (`line.supportModel`, `Edge.bundleRoute`'s
 * `bezierThroughControls`) is the cut of a quadratic through it, kept as the point's share along the chord and across
 * it ({@link viaShare}). Nothing here reads Babylon.js, so it runs in Node.
 */

import { EDGE_CONSTANTS } from "../constants/meshConstants";
import {
    bendPoints,
    BEZIER_STEPS,
    centerCircle,
    fanArcPieces,
    greatCircle,
    LOOP_STEPS,
    loopControls,
    routeOutside,
    type Xyz,
} from "./edgeRoute";

/** How far the two control points stand off the chord, a share of its length. */
const CONTROL_OFFSET = EDGE_CONSTANTS.BEZIER_CONTROL_POINT_OFFSET;

/** Samples per unit of the curve's estimated length. */
const DENSITY = EDGE_CONSTANTS.BEZIER_POINT_DENSITY;

/** The most and fewest pieces a curve is sampled with (`EDGE_CONSTANTS.BEZIER_MAX_SEGMENTS`, and `createBezierLine`'s 10). */
export const MAX_PIECES: number = EDGE_CONSTANTS.BEZIER_MAX_SEGMENTS;

/**
 * Pieces one entry of a curve batch draws (`PulledLineBatch`): every piece of a curve of up to {@link MAX_PIECES}, from
 * one draw slot, as the object path's line batch draws it from one slot (`EdgeLineBatch.placeCurve`, #10046); only a
 * line through more bends takes a run of entries.
 */
// ponytail: the same number as MAX_PIECES, written out so the two read as their own names; keep them equal
export const CURVE_STRIDE = 64;

/**
 * Pieces one slot of a plain line batch draws of a curve (`EdgeLineBatch.placeCurve`): a curve takes a slot for each
 * this many of its pieces, so every slot of a batch holding curves runs this many copies of the join template, not
 * {@link MAX_PIECES} (#10423). A straight slot in that batch costs this many copies, a curve its pieces rounded up to it.
 */
export const CURVE_RUN_COPIES = 8;

/** A route block's first texel is written as (texel % ROUTE_SPLIT, texel / ROUTE_SPLIT): see {@link curveShape}. */
export const ROUTE_SPLIT = 65_536;
const MIN_PIECES = 10;

/** Where a curve's drawn path starts and stops, as {@link curveSpan} finds it. */
export interface CurveSpan {
    /** The pieces the curve is sampled with: samples 0 to `samples`, at t = i / samples. */
    readonly samples: number;
    /** The first sample outside the source node; the path starts on the chord before it. */
    readonly first: number;
    /** The pieces the cut path is drawn with; its last sample kept is `first + pieces - 2`. */
    readonly pieces: number;
    /** How far from sample `first - 1` toward `first` the path starts. */
    readonly startAt: number;
    /** How far from sample `first + pieces - 1` back toward the last sample kept the path stops. */
    readonly endAt: number;
    /**
     * For a fanned arc, how far its middle bows to the left of the chord from source to target in the
     * x-y plane (`fanArc`'s offset, negated for an edge drawn against its bundle's first); null for a
     * lone curve.
     */
    readonly bow: number | null;
    /**
     * For a center arc, the circle's radius as a multiple of the chord in the x-y plane (`line.arcRadius`, at
     * least 0.5); null otherwise.
     */
    readonly radius: number | null;
    /**
     * For a center arc, the angle it turns through from the source to the target, negative clockwise: set by the
     * radius alone; null otherwise. Its cut path goes in the route table ({@link routed}), not to the shader.
     */
    readonly turn: number | null;
    /**
     * For a raised arc (`line.route` "arc", `edgeRoute.raisedArc`), how high it rises toward -z at its middle as a
     * share of the chord in the x-y plane (`line.arcHeight`); null otherwise.
     */
    readonly height: number | null;
    /**
     * For a great-circle arc (`line.route` "great-circle", `edgeRoute.greatCircleArc`), the angle between its two
     * centers' directions from the globe's center, 0 where it is drawn straight; null otherwise. Its lift is `height`.
     */
    readonly angle: number | null;
    /**
     * For the lone curve drawn uncut in place of a route no sample of which clears both nodes, how far along the
     * chord from source to target it starts and stops, when a gap (`line.nodeGap`) moves those ends off the centers
     * (`Edge.bareEnd`); null otherwise. The curve is then the lone curve between those two points of the chord.
     */
    readonly ends: readonly [number, number] | null;
    /**
     * For a self-loop's teardrop, its two control points from the node's center as (x, y, k): their mean (x, y), and
     * how far they stand either side of it, a share k of it turned a quarter left (the first) and right (the
     * second); null otherwise ({@link loopShape}).
     */
    readonly loop: readonly [number, number, number] | null;
    /**
     * For a curve through a support point (`line.supportModel`), the point as (along, across): its share along the chord
     * from source to target and its share of the chord turned a quarter left, in the x-y plane, its z the chord's at
     * `along`, as `supportPoints` places it; null otherwise ({@link viaShare}).
     */
    readonly via: readonly [number, number] | null;
    /**
     * For a straight line through bends (`line.bends`), the bends as `edgeRoute.parseBends` reads them, flat (along,
     * across) pairs placed between the centers as `edgeRoute.bendPoints` places them: sample 0 is the source center,
     * sample `samples` the target's and the samples between are the bends; null otherwise. A shader reads the cut path they place from
     * the batch's route table, not from the span ({@link curveShape}).
     */
    readonly bends: readonly number[] | null;
    /**
     * For a routed path ({@link routed}) cut from its samples, its cut path's points, flat x, y, z, as {@link curvePath}
     * gives them, taken from the samples {@link curveSpan} cut it from so they are not worked out again; unset otherwise.
     */
    readonly points?: readonly number[];
}

/**
 * The curve work done, counted so a test can show a placement works out a lone curve's control points once and
 * samples it with no object a sample: `spans` for {@link curveSpan} calls, `controls` for the control points worked
 * out, `samplers` for the one-sample-at-a-time samplers built ({@link pathSampler}).
 */
export const curveWork = { spans: 0, controls: 0, samplers: 0 };

/**
 * A span's samples, reused from one {@link curveSpan} to the next so a placement allocates none: grown, never shrunk.
 */
let scratch = new Float64Array(3 * (MAX_PIECES + 1));

/**
 * A support point as {@link CurveSpan.via} keeps it, as `supportPoints`' `toRel` has it: an edge of no length in x-y
 * keeps it at its middle.
 * @param src - The source center.
 * @param dst - The target center.
 * @param via - The support point.
 * @returns Its (along, across).
 */
export function viaShare(src: Xyz, dst: Xyz, via: Xyz): [number, number] {
    const dx = dst.x - src.x;
    const dy = dst.y - src.y;
    const l2 = dx * dx + dy * dy;
    if (l2 === 0) {
        return [0.5, 0];
    }

    const qx = via.x - src.x;
    const qy = via.y - src.y;
    return [(qx * dx + qy * dy) / l2, (dx * qy - dy * qx) / l2];
}

/**
 * One sample of a straight line through bends: the source center, a bend, or the target center.
 * @param src - The source center.
 * @param dst - The target center.
 * @param i - The sample, 0 to `samples`.
 * @param samples - The bends plus one.
 * @param bends - The bends, flat (along, across) pairs.
 * @returns The point.
 */
function bendSampleAt(src: Xyz, dst: Xyz, i: number, samples: number, bends: readonly number[]): Xyz {
    if (i <= 0 || i >= samples) {
        return i <= 0 ? src : dst;
    }

    const [x, y, z] = bendPoints(src, dst, bends.slice(2 * i - 2, 2 * i));
    return { x, y, z };
}

/**
 * One sample of a curve through a support point, as `bezierThroughControls` computes it for one control: the quadratic
 * through the point {@link CurveSpan.via} names.
 * @param src - The source center.
 * @param dst - The target center.
 * @param i - The sample, 0 to `samples`.
 * @param samples - The pieces the curve is sampled with.
 * @param via - The point's (along, across).
 * @returns The point.
 */
function viaSampleAt(src: Xyz, dst: Xyz, i: number, samples: number, via: readonly [number, number]): Xyz {
    const [along, across] = via;
    const dx = dst.x - src.x;
    const dy = dst.y - src.y;
    const c = {
        x: src.x + along * dx - across * dy,
        y: src.y + along * dy + across * dx,
        z: src.z + (dst.z - src.z) * along,
    };
    const t = i / samples;
    // de Casteljau, as `bezierThroughControls` interpolates
    const at = (a: number, b: number, d: number): number => {
        const near = a + (b - a) * t;
        return near + (b + (d - b) * t - near) * t;
    };
    return { x: at(src.x, c.x, dst.x), y: at(src.y, c.y, dst.y), z: at(src.z, c.z, dst.z) };
}

/**
 * A self-loop's teardrop as {@link CurveSpan.loop} keeps it, from where `edgeRoute.loopTeardrop` puts its controls.
 * @param rank - The loop's place among the loops on its node, from zero.
 * @param count - How many loops the node has.
 * @param reachAt - How far the node's surface (and border) is from its center in a direction.
 * @returns The loop's (x, y, k).
 */
export function loopShape(rank: number, count: number, reachAt: (dir: Xyz) => number): [number, number, number] {
    const { c1, c2, sweep } = loopControls(rank, count, reachAt);
    return [(c1.x + c2.x) / 2, (c1.y + c2.y) / 2, Math.tan(sweep / 2)];
}

/**
 * One sample of a self-loop's teardrop, as `loopTeardrop` computes it: a cubic from the center back to it, flat in z.
 * @param center - The node's center.
 * @param i - The sample, 0 to `samples`.
 * @param samples - The pieces the teardrop is sampled with.
 * @param loop - Its controls, {@link CurveSpan.loop}.
 * @returns The point.
 */
function loopSampleAt(center: Xyz, i: number, samples: number, loop: readonly [number, number, number]): Xyz {
    const [x, y, k] = loop;
    const t = i / samples;
    const b = 3 * (1 - t) * (1 - t) * t;
    const c = 3 * (1 - t) * t * t;
    return {
        x: center.x + b * (x - k * y) + c * (x + k * y),
        y: center.y + b * (y + k * x) + c * (y - k * x),
        z: center.z,
    };
}

/**
 * How many pieces a curve between two centers is sampled with, as `createBezierLine` counts them.
 * @param src - The source center.
 * @param dst - The target center.
 * @returns The count.
 */
function curvePieces(src: Xyz, dst: Xyz): number {
    const length = Math.hypot(dst.x - src.x, dst.y - src.y, dst.z - src.z) * 1.5;
    return Math.min(MAX_PIECES, Math.max(MIN_PIECES, Math.ceil(length * DENSITY)));
}

/**
 * The curve's two control points, as `EdgeMesh.calculateControlPoints` places them: a quarter and three
 * quarters along the chord, stood off to its left in the x-y plane (sideways for a chord along z).
 * @param src - The source center.
 * @param dst - The target center.
 * @returns The two points.
 */
function controls(src: Xyz, dst: Xyz): [Xyz, Xyz] {
    curveWork.controls++;
    const dx = dst.x - src.x;
    const dy = dst.y - src.y;
    const dz = dst.z - src.z;
    const distance = Math.hypot(dx, dy, dz);
    let side: Xyz = { x: -dy, y: dx, z: 0 };
    if (Math.hypot(side.x, side.y, side.z) < 1e-6 * Math.max(distance, 1e-12)) {
        side = { x: -dz, y: 0, z: dx };
    }

    const length = Math.hypot(side.x, side.y, side.z);
    const scale = length === 0 ? 0 : (1 / length) * distance * CONTROL_OFFSET;
    const lerp = (a: Xyz, b: Xyz, t: number): Xyz => ({
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        z: a.z + (b.z - a.z) * t,
    });
    const mid = lerp(src, dst, 0.5);
    const a = lerp(src, mid, 0.5);
    const b = lerp(mid, dst, 0.5);
    return [
        { x: a.x + side.x * scale, y: a.y + side.y * scale, z: a.z + side.z * scale },
        { x: b.x + side.x * scale, y: b.y + side.y * scale, z: b.z + side.z * scale },
    ];
}

/**
 * The lone curve's samples, its control points worked out once for all of them.
 * @param src - The source center.
 * @param dst - The target center.
 * @param samples - The pieces the curve is sampled with.
 * @returns Sample i, 0 to `samples`.
 */
function loneCurve(src: Xyz, dst: Xyz, samples: number): (i: number) => Xyz {
    const [c1, c2] = controls(src, dst);
    const out = new Float64Array(3);
    return (i) => {
        cubicInto(out, 0, src, c1, c2, dst, i / samples);
        return { x: out[0], y: out[1], z: out[2] };
    };
}

/**
 * The lone curve's samples written straight into a flat array, its control points worked out once: the very numbers
 * {@link loneCurve} gives, with no object a sample.
 * @param flat - Where sample i goes, at 3 * i.
 * @param src - The source center.
 * @param dst - The target center.
 * @param samples - The pieces the curve is sampled with.
 */
function loneCurveInto(flat: Float64Array, src: Xyz, dst: Xyz, samples: number): void {
    const [c1, c2] = controls(src, dst);
    for (let i = 0; i <= samples; i++) {
        cubicInto(flat, 3 * i, src, c1, c2, dst, i / samples);
    }
}

/**
 * One point of a cubic Bezier, written into a flat array.
 * @param out - The array.
 * @param at - Where its x goes.
 * @param p0 - The start.
 * @param p1 - The first control point.
 * @param p2 - The second control point.
 * @param p3 - The end.
 * @param t - How far along, 0 to 1.
 */
function cubicInto(out: Float64Array, at: number, p0: Xyz, p1: Xyz, p2: Xyz, p3: Xyz, t: number): void {
    const u = 1 - t;
    const a = u * u * u;
    const b = 3 * u * u * t;
    const c = 3 * u * t * t;
    const d = t * t * t;
    out[at] = p0.x * a + p1.x * b + p2.x * c + p3.x * d;
    out[at + 1] = p0.y * a + p1.y * b + p2.y * c + p3.y * d;
    out[at + 2] = p0.z * a + p1.z * b + p2.z * c + p3.z * d;
}

/**
 * One sample of a fanned arc, as `fanArc` computes it: the quadratic whose middle is `bow` to the chord's left.
 * @param src - The source center.
 * @param dst - The target center.
 * @param i - The sample, 0 to `samples`.
 * @param samples - The pieces the arc is sampled with.
 * @param bow - The bow.
 * @returns The point.
 */
function arcSampleAt(src: Xyz, dst: Xyz, i: number, samples: number, bow: number): Xyz {
    const dx = dst.x - src.x;
    const dy = dst.y - src.y;
    const length = Math.hypot(dx, dy) || 1;
    const cx = (src.x + dst.x) / 2 - (dy / length) * bow * 2;
    const cy = (src.y + dst.y) / 2 + (dx / length) * bow * 2;
    const cz = (src.z + dst.z) / 2;
    const t = i / samples;
    const a = (1 - t) * (1 - t);
    const b = 2 * (1 - t) * t;
    const c = t * t;
    return { x: a * src.x + b * cx + c * dst.x, y: a * src.y + b * cy + c * dst.y, z: a * src.z + b * cz + c * dst.z };
}

/**
 * One sample of a center arc, as `centerArc` computes it: both ends exactly the centers, z straight between them.
 * @param src - The source center.
 * @param dst - The target center.
 * @param i - The sample, 0 to `samples`.
 * @param samples - The pieces the arc is sampled with.
 * @param radius - The radius, a multiple of the chord in the x-y plane.
 * @returns The point.
 */
function circleSampleAt(src: Xyz, dst: Xyz, i: number, samples: number, radius: number): Xyz {
    const t = i / samples;
    const circle = centerCircle(src, dst, radius);
    if (circle === null) {
        return { x: src.x + (dst.x - src.x) * t, y: src.y + (dst.y - src.y) * t, z: src.z + (dst.z - src.z) * t };
    }

    if (i <= 0 || i >= samples) {
        return i <= 0 ? src : dst;
    }

    const { cx, cy, r, from, turn } = circle;
    const a = from + turn * t;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a), z: src.z + (dst.z - src.z) * t };
}

/**
 * One sample of a raised arc, as `raisedArc` computes it: the chord, lifted toward -z by a parabola.
 * @param src - The source center.
 * @param dst - The target center.
 * @param i - The sample, 0 to `samples`.
 * @param samples - The pieces the arc is sampled with.
 * @param height - Its peak, a share of the chord in the x-y plane.
 * @returns The point.
 */
function raisedSampleAt(src: Xyz, dst: Xyz, i: number, samples: number, height: number): Xyz {
    const peak = height * Math.hypot(dst.x - src.x, dst.y - src.y);
    const t = i / samples;
    const lift = 4 * peak * t * (1 - t);
    return { x: src.x + (dst.x - src.x) * t, y: src.y + (dst.y - src.y) * t, z: src.z + (dst.z - src.z) * t - lift };
}

/**
 * One sample of a great-circle arc, as `greatCircleArc` computes it: both ends exactly the centers, the straight line
 * when its angle is 0.
 * @param src - The source center.
 * @param dst - The target center.
 * @param i - The sample, 0 to `samples`.
 * @param samples - The pieces the arc is sampled with.
 * @param height - Its lift, a share of the straight distance between the centers.
 * @returns The point.
 */
function globeSampleAt(src: Xyz, dst: Xyz, i: number, samples: number, height: number): Xyz {
    if (i <= 0 || i >= samples) {
        return i <= 0 ? src : dst;
    }

    const circle = greatCircle(src, dst, height);
    if (circle === null) {
        return along(src, dst, i / samples);
    }

    const { ra, rb, angle, sin, lift } = circle;
    const t = i / samples;
    const a = Math.sin((1 - t) * angle) / sin / ra;
    const b = Math.sin(t * angle) / sin / rb;
    const r = ra + (rb - ra) * t + lift * Math.sin(Math.PI * t);
    return { x: (a * src.x + b * dst.x) * r, y: (a * src.y + b * dst.y) * r, z: (a * src.z + b * dst.z) * r };
}

/**
 * Which path a span samples: a lone curve, a fanned arc (`bow`), a center arc (`radius`), a raised arc (`height`) or a
 * great-circle arc (`angle`), a self-loop's teardrop (`loop`), or a curve through a support point (`via`).
 */
type Shape = Pick<CurveSpan, "bow" | "radius" | "turn" | "height" | "angle" | "ends" | "loop" | "via" | "bends">;

/**
 * The samples of the path a span's shape names, what they share (a lone curve's control points) worked out once.
 * @param src - The source center.
 * @param dst - The target center.
 * @param samples - The pieces.
 * @param shape - The span's bow, radius and turn.
 * @returns Sample i, 0 to `samples`.
 */
function pathSampler(src: Xyz, dst: Xyz, samples: number, shape: Shape): (i: number) => Xyz {
    curveWork.samplers++;
    const lone = loneEnds(src, dst, shape);
    if (lone !== null) {
        return loneCurve(lone[0], lone[1], samples);
    }

    const { loop, bends } = shape;
    if (bends !== null) {
        return (i) => bendSampleAt(src, dst, i, samples, bends);
    }

    if (loop !== null) {
        return (i) => loopSampleAt(src, i, samples, loop);
    }

    const { angle, height, via, radius, bow } = shape;
    if (angle !== null) {
        return (i) => globeSampleAt(src, dst, i, samples, height ?? 0);
    }

    if (height !== null) {
        return (i) => raisedSampleAt(src, dst, i, samples, height);
    }

    if (via !== null) {
        return (i) => viaSampleAt(src, dst, i, samples, via);
    }

    if (radius !== null) {
        return (i) => circleSampleAt(src, dst, i, samples, radius);
    }

    return (i) => arcSampleAt(src, dst, i, samples, bow ?? 0);
}

/**
 * Where a lone curve a span's shape names starts and ends: the two centers, or with {@link CurveSpan.ends}, the two
 * points of the chord it names; null for any other shape.
 * @param src - The source center.
 * @param dst - The target center.
 * @param shape - The span's shape.
 * @returns The two ends, or null.
 */
function loneEnds(src: Xyz, dst: Xyz, shape: Shape): readonly [Xyz, Xyz] | null {
    const { ends, loop, bends, angle, height, via, radius, bow } = shape;
    if (bends !== null || loop !== null) {
        return null;
    }

    if (ends !== null) {
        return [along(src, dst, ends[0]), along(src, dst, ends[1])];
    }

    return angle === null && height === null && via === null && radius === null && bow === null ? [src, dst] : null;
}

/**
 * Write the samples of the path a span's shape names into a flat array, as {@link pathSampler} gives them one at a time:
 * a lone curve's straight from its cubic, with no object a sample.
 * @param flat - Where sample i goes, at 3 * i; at least 3 * (samples + 1) long.
 * @param src - The source center.
 * @param dst - The target center.
 * @param samples - The pieces.
 * @param shape - The span's shape.
 */
function samplePath(flat: Float64Array, src: Xyz, dst: Xyz, samples: number, shape: Shape): void {
    const lone = loneEnds(src, dst, shape);
    if (lone !== null) {
        loneCurveInto(flat, lone[0], lone[1], samples);
        return;
    }

    const sample = pathSampler(src, dst, samples, shape);
    for (let i = 0; i <= samples; i++) {
        const p = sample(i);
        flat[3 * i] = p.x;
        flat[3 * i + 1] = p.y;
        flat[3 * i + 2] = p.z;
    }
}

/**
 * The point a share of the way along the chord from one center to the other.
 * @param src - The source center.
 * @param dst - The target center.
 * @param t - The share.
 * @returns The point.
 */
function along(src: Xyz, dst: Xyz, t: number): Xyz {
    return { x: src.x + (dst.x - src.x) * t, y: src.y + (dst.y - src.y) * t, z: src.z + (dst.z - src.z) * t };
}

/**
 * The span's shape as the shader's three numbers: (bow or where an uncut curve starts; 0 for no span or a plain lone curve,
 * 1 for a fanned arc, 3 for a lone curve between two points of the chord, 4 for a raised arc
 * (its height first), 5 for a great-circle arc (its height first), or for a self-loop's teardrop (its controls'
 * mean x first) 6 plus its share k, under tan(pi / 5), 7 for a curve through a support point (its share along
 * first), 8 for a straight line through bends or a center arc (the texel its cut path starts
 * at in the route table first, modulo {@link ROUTE_SPLIT}); where that
 * curve stops, a great-circle arc's angle, the teardrop's mean y, or the support point's share across; the routed
 * texel over {@link ROUTE_SPLIT}), the last three
 * of a curve piece's fourth texel.
 * @param span - The span, or null.
 * @param route - For a routed path ({@link routed}), the route table texel its cut path starts at, one point to a texel.
 * @returns The three numbers.
 */
export function curveShape(span: Shape | null, route = 0): [number, number, number] {
    if ((span?.bends ?? null) !== null) {
        // the block's first texel in two floats, as a float names every whole number only up to 2^24
        return [route % ROUTE_SPLIT, 8, Math.floor(route / ROUTE_SPLIT)];
    }

    const loop = span?.loop ?? null;
    if (loop !== null) {
        return [loop[0], 6 + loop[2], loop[1]];
    }

    const ends = span?.ends ?? null;
    if (ends !== null) {
        return [ends[0], 3, ends[1]];
    }

    const via = span?.via ?? null;
    if (via !== null) {
        return [via[0], 7, via[1]];
    }

    const height = span?.height ?? null;
    const angle = span?.angle ?? null;
    if (angle !== null) {
        return [height ?? 0, 5, angle];
    }

    if (height !== null) {
        return [height, 4, 0];
    }

    // a center arc is routed too: the shader's float32 sine and cosine put its points a last bit off the object
    // path's, which flips a multisample on its edge (#6392). A plain lone curve is not (#9456 routed it while the object
    // path placed its pieces in doubles): the object path's line batch now samples it with this same program from the
    // same span (`EdgeLineBatch.placeCurve`, #10046), so both draw the same float32 points
    const bow = span?.bow ?? null;
    if ((span?.turn ?? null) !== null) {
        return [route % ROUTE_SPLIT, 8, Math.floor(route / ROUTE_SPLIT)];
    }

    return bow === null ? [0, 0, 0] : [bow, 1, 0];
}

/**
 * Whether a span's cut path is read from the batch's route table, placed in doubles, rather than worked out by the
 * shader: a line through bends and a center arc ({@link curveShape} kind 8).
 * @param span - The span.
 * @returns True when its points go in the route table.
 */
export function routed(span: Shape): boolean {
    return curveShape(span)[1] === 8;
}

/**
 * The curve's samples, flat x, y, z: `EdgeMesh.createBezierLine` for two different centers.
 * @param src - The source center.
 * @param dst - The target center.
 * @returns The samples.
 */
export function bezierSamples(src: Xyz, dst: Xyz): number[] {
    const samples = curvePieces(src, dst);
    const sample = loneCurve(src, dst, samples);
    const out: number[] = [];
    for (let i = 0; i <= samples; i++) {
        const p = sample(i);
        out.push(p.x, p.y, p.z);
    }

    return out;
}

/**
 * How far along a chord from `inside` to `outside` it crosses a node's outline: `crossingOf`'s halving,
 * answering the fraction in place of the point, so `inside + (outside - inside) * fraction` is its point.
 * @param inside - The chord's end inside the node.
 * @param outside - Its end outside it.
 * @param isOutside - Whether a point is outside the node.
 * @returns The fraction, in (0, 1].
 */
function crossingAlong(inside: Xyz, outside: Xyz, isOutside: (x: number, y: number, z: number) => boolean): number {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 20; i++) {
        const mid = (lo + hi) / 2;
        const outsideAt = isOutside(
            inside.x + (outside.x - inside.x) * mid,
            inside.y + (outside.y - inside.y) * mid,
            inside.z + (outside.z - inside.z) * mid,
        );
        if (outsideAt) {
            hi = mid;
        } else {
            lo = mid;
        }
    }

    return hi;
}

/**
 * The shape and sample count of the path {@link curveSpan} cuts.
 * @param src - The source center.
 * @param dst - The target center.
 * @param path - {@link curveSpan}'s path.
 * @param path.bow - The bow.
 * @param path.radius - The radius.
 * @param path.height - The height.
 * @param path.globe - Whether the height lifts a great-circle arc.
 * @param path.loop - A self-loop's teardrop.
 * @param path.via - A support point.
 * @param path.bends - The bends.
 * @returns The shape and the pieces it is sampled with.
 */
function pathShape(
    src: Xyz,
    dst: Xyz,
    path: {
        bow?: number | null;
        radius?: number | null;
        height?: number | null;
        globe?: boolean;
        loop?: readonly [number, number, number] | null;
        via?: readonly [number, number] | null;
        bends?: readonly number[] | null;
    },
): { shape: Shape; samples: number } {
    const { bow = null, radius = null, height = null, globe = false, loop = null, via = null, bends = null } = path;
    const none: Shape = {
        bow: null,
        radius: null,
        turn: null,
        height: null,
        angle: null,
        ends: null,
        loop: null,
        via: null,
        bends: null,
    };
    if (bends !== null) {
        return { shape: { ...none, bends }, samples: bends.length / 2 + 1 };
    }

    if (loop !== null) {
        return { shape: { ...none, loop }, samples: LOOP_STEPS };
    }

    if (height !== null && globe) {
        // `greatCircleArc`: a straight route is its two ends
        const sphere = greatCircle(src, dst, height);
        return { shape: { ...none, height, angle: sphere?.angle ?? 0 }, samples: sphere?.pieces ?? 1 };
    }

    if (height !== null) {
        // `raisedArc`: a flat route is its two ends
        const chord = Math.hypot(dst.x - src.x, dst.y - src.y);
        return { shape: { ...none, height }, samples: height * chord > 0 ? fanArcPieces(chord, height * chord) : 1 };
    }

    if (via !== null) {
        return { shape: { ...none, via }, samples: BEZIER_STEPS };
    }

    if (radius !== null) {
        const circle = centerCircle(src, dst, radius);
        return { shape: { ...none, radius, turn: circle?.turn ?? 0 }, samples: circle?.pieces ?? 1 };
    }

    if (bow !== null) {
        const chord = Math.hypot(dst.x - src.x, dst.y - src.y, dst.z - src.z);
        return { shape: { ...none, bow }, samples: fanArcPieces(chord, bow) };
    }

    return { shape: none, samples: curvePieces(src, dst) };
}

/**
 * Where the drawn path of a curve starts and stops, cut where its samples leave each node as
 * `Edge.placeRoute` cuts it.
 * @param src - The source center.
 * @param dst - The target center.
 * @param outsideSrc - Whether a point is outside the source node.
 * @param outsideDst - Whether a point is outside the target node.
 * @param path - The path, a lone curve when empty: a fanned arc's bow ({@link CurveSpan.bow}), a center arc's radius
 *     ({@link CurveSpan.radius}), which wins over a bow, or a raised arc's height ({@link CurveSpan.height}), which wins
 *     over both; with `globe`, a great-circle arc's; or a self-loop's teardrop ({@link CurveSpan.loop}), which wins
 *     over all of them, from `src`, which `dst` equals, back to it.
 * @param path.bow - The bow.
 * @param path.radius - The radius.
 * @param path.height - The height.
 * @param path.globe - Whether the height lifts a great-circle arc over a globe centered on the origin (`line.route`
 *     "great-circle") rather than a raised arc over a flat map.
 * @param path.straight - Whether the line is straight (no `line.bezier`): a route no sample of which clears both
 *     nodes is then the straight line between the bare ends, not the lone curve.
 * @param path.loop - The teardrop.
 * @param path.via - A support point ({@link CurveSpan.via}), which a bow and a radius give way to and a height and a
 *     teardrop win over, as `Edge.bundleRoute` draws them.
 * @param path.bends - A straight line's bends ({@link CurveSpan.bends}), which win over every other path.
 * @param bareEnds - Where the line starts and stops when it is not cut (`Edge.bareEnd`: the centers, or with a gap,
 *     off the nodes along the chord), asked only when no sample is outside both nodes; unset, the centers.
 * @returns The span; the lone curve between the bare ends, uncut, when no sample is outside both nodes, as
 *     the object path then draws it; or null when it draws the curve another way: a center outside its own node
 *     (the line then leaves from the center, `Edge.leaveNode`), or bare ends that meet, where `createBezierLine`
 *     draws a self-loop.
 */
export function curveSpan(
    src: Xyz,
    dst: Xyz,
    outsideSrc: (x: number, y: number, z: number) => boolean,
    outsideDst: (x: number, y: number, z: number) => boolean,
    path: {
        bow?: number | null;
        radius?: number | null;
        height?: number | null;
        globe?: boolean;
        straight?: boolean;
        loop?: readonly [number, number, number] | null;
        via?: readonly [number, number] | null;
        bends?: readonly number[] | null;
    } = {},
    bareEnds: (() => readonly [Xyz, Xyz]) | null = null,
): CurveSpan | null {
    curveWork.spans++;
    const { straight = false } = path;
    const { shape, samples } = pathShape(src, dst, path);
    if (scratch.length < 3 * (samples + 1)) {
        scratch = new Float64Array(3 * (samples + 1));
    }
    const flat = scratch.subarray(0, 3 * (samples + 1));
    samplePath(flat, src, dst, samples, shape);

    const span = routeOutside(flat, outsideSrc, outsideDst, (path.bends ?? null) === null);
    if (span === null) {
        // a route no point of which clears both nodes is drawn as the lone curve between its bare ends, uncut
        // (`Edge.placeCurve`), a fanned arc's too; a straight line's as the straight line between them
        return straight ? straightSpan(src, dst, bareEnds?.() ?? null) : uncutSpan(src, dst, bareEnds?.() ?? null);
    }

    if (span.first === 0 || span.last === samples) {
        return null;
    }

    const at = (i: number): Xyz => ({ x: flat[3 * i], y: flat[3 * i + 1], z: flat[3 * i + 2] });
    const cut: CurveSpan = {
        samples,
        first: span.first,
        pieces: span.last - span.first + 2,
        startAt: crossingAlong(at(span.first - 1), at(span.first), outsideSrc),
        endAt: crossingAlong(at(span.last + 1), at(span.last), outsideDst),
        ...shape,
    };
    return routed(shape) ? { ...cut, points: cutPath(flat, cut) } : cut;
}

/**
 * A cut path's points, flat x, y, z: point 0 where it leaves the source, point `pieces` where it meets the target, and
 * the samples between.
 * @param flat - The samples of the path the span cuts, flat x, y, z.
 * @param span - The span.
 * @returns The points.
 */
function cutPath(flat: Float64Array, span: CurveSpan): number[] {
    const { first, pieces } = span;
    // a plain array sized once: a typed array this long is kept off the heap, and costs more to make than to fill
    const out = new Array<number>(3 * (pieces + 1));
    const cut = (to: number, inside: number, outside: number, t: number): void => {
        for (let k = 0; k < 3; k++) {
            const a = flat[3 * inside + k];
            out[to + k] = a + (flat[3 * outside + k] - a) * t;
        }
    };
    cut(0, first - 1, first, span.startAt);
    for (let k = 3; k < 3 * pieces; k++) {
        out[k] = flat[3 * first + k - 3];
    }

    cut(3 * pieces, first + pieces - 1, first + pieces - 2, span.endAt);
    return out;
}

/**
 * Every point of a curve's cut path, flat x, y, z, as {@link curvePathPoint} gives them one at a time: the span's own
 * ({@link CurveSpan.points}) when it keeps them, else worked out from the two centers and the span.
 * @param src - The source center.
 * @param dst - The target center.
 * @param span - The span.
 * @returns The points, `span.pieces + 1` of them.
 */
export function curvePath(src: Xyz, dst: Xyz, span: CurveSpan): readonly number[] {
    if (span.points !== undefined) {
        return span.points;
    }

    const flat = new Float64Array(3 * (span.samples + 1));
    samplePath(flat, src, dst, span.samples, span);
    return cutPath(flat, span);
}

/**
 * A straight line from its source center to its target center, drawn in a curve batch: a flat raised arc of one
 * piece, uncut. A straight line of a width that also draws curves is drawn from their curve batch with this span, so
 * the two draw in one sequence, in the order their pieces were taken, as the object path draws them (#9201).
 */
export const STRAIGHT_SPAN: CurveSpan = {
    samples: 1,
    first: 1,
    pieces: 1,
    startAt: 0,
    endAt: 0,
    bow: null,
    radius: null,
    turn: null,
    height: 0,
    angle: null,
    ends: null,
    loop: null,
    via: null,
    bends: null,
};

/**
 * The span of the straight line drawn between a line's bare ends in place of a raised route that clears neither
 * node, as `Edge.transformEdgeMesh` draws it: a flat raised arc of one piece, cut at the two ends.
 * @param src - The source center.
 * @param dst - The target center.
 * @param bareEnds - The bare ends, both on the chord, or null for the centers.
 * @returns The span, or null when the ends are within 0.01 on every axis, where the line has no length to draw.
 */
function straightSpan(src: Xyz, dst: Xyz, bareEnds: readonly [Xyz, Xyz] | null): CurveSpan | null {
    const lone = uncutSpan(src, dst, bareEnds);
    if (lone === null) {
        return null;
    }

    const [from, to] = lone.ends ?? [0, 1];
    return { ...lone, samples: 1, first: 1, pieces: 1, startAt: from, endAt: 1 - to, height: 0, ends: null };
}

/**
 * The span of the lone curve drawn uncut between a line's bare ends, as `EdgeMesh.createBezierLine` draws it.
 * @param src - The source center.
 * @param dst - The target center.
 * @param bareEnds - The bare ends, both on the chord, or null for the centers.
 * @returns The span, or null when the ends are within 0.01 on every axis, where `createBezierLine` draws a self-loop.
 */
function uncutSpan(src: Xyz, dst: Xyz, bareEnds: readonly [Xyz, Xyz] | null): CurveSpan | null {
    const [from, to] = bareEnds ?? [src, dst];
    if (Math.abs(from.x - to.x) <= 0.01 && Math.abs(from.y - to.y) <= 0.01 && Math.abs(from.z - to.z) <= 0.01) {
        return null;
    }

    const chord = { x: dst.x - src.x, y: dst.y - src.y, z: dst.z - src.z };
    const square = chord.x * chord.x + chord.y * chord.y + chord.z * chord.z;
    const share = (p: Xyz): number =>
        ((p.x - src.x) * chord.x + (p.y - src.y) * chord.y + (p.z - src.z) * chord.z) / square;
    const ends: [number, number] = [share(from), share(to)];
    const moved = ends[0] !== 0 || ends[1] !== 1;
    const lone = curvePieces(from, to);
    return {
        samples: lone,
        first: 1,
        pieces: lone,
        startAt: 0,
        endAt: 0,
        bow: null,
        radius: null,
        turn: null,
        height: null,
        angle: null,
        ends: moved ? ends : null,
        loop: null,
        via: null,
        bends: null,
    };
}

/**
 * One point of a curve's cut path, from the two centers and its span alone: point 0 is where it leaves
 * the source, point `pieces` where it meets the target, and the points between are samples.
 * @param src - The source center.
 * @param dst - The target center.
 * @param span - The span.
 * @param j - The point, 0 to `span.pieces`.
 * @returns The point.
 */
export function curvePathPoint(src: Xyz, dst: Xyz, span: CurveSpan, j: number): Xyz {
    const { samples, first, pieces } = span;
    const sample = pathSampler(src, dst, samples, span);
    const cut = (inside: number, outside: number, t: number): Xyz => {
        const a = sample(inside);
        const b = sample(outside);
        return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
    };
    if (j <= 0) {
        return cut(first - 1, first, span.startAt);
    }

    if (j >= pieces) {
        return cut(first + pieces - 1, first + pieces - 2, span.endAt);
    }

    return sample(first + j - 1);
}

/**
 * {@link curvePathPoint} for a shader: `pulledCurvePoint(src, dst, span, cut, j)`, where `span` is
 * (samples, first, pieces, then {@link curveShape}'s third number) and `cut` is (startAt, endAt, then its first two).
 * With `routes`, a routed path ({@link routed}, kind 8) is read from the batch's route table (`edgeRoutes`); without,
 * the program declares no route table and draws every other kind, as the object path's line batch does
 * (`EdgeLineBatch.placeCurve`).
 * @param routes - Whether the program reads the route table.
 * @returns The GLSL.
 */
export function curvePointGlsl(routes: boolean): string {
    const routed = routes
        ? `
    if (cut.w > 7.5) {
        // a straight line through bends: its cut path's point j, read from the route table from texel cut.z, at the
        // width the batch made it (PulledLineBatch's tableShape)
        int texel = int(cut.z + 0.5) + int(span.w + 0.5) * ${String(ROUTE_SPLIT)} + j;
        int width = textureSize(edgeRoutes, 0).x;
        return texelFetch(edgeRoutes, ivec2(texel & (width - 1), texel >> int(log2(float(width)) + 0.5)), 0).xyz;
    }`
        : "";
    return `${routes ? "uniform highp sampler2D edgeRoutes;\n" : ""}${CURVE_SAMPLE_GLSL}
vec3 pulledCurvePoint(vec3 src, vec3 dst, vec4 span, vec4 cut, int j) {${routed}
    if (abs(cut.w - 3.0) < 0.5) {
        // the lone curve between two points of the chord, where a gap moves an uncut curve's ends
        vec3 start = mix(src, dst, cut.z);
        dst = mix(src, dst, span.w);
        src = start;
        cut = vec4(cut.xy, 0.0, 0.0);
    }
    float samples = span.x;
    float first = span.y;
    int pieces = int(span.z + 0.5);
    // an inner point is sample j - 1 of the path; an end is cut between the outermost sample and the one inside it.
    // Two calls of pulledCurveSample, not five: a compiler inlines every call, every sampler with it (issue #11190).
    float at = first + float(j) - 1.0;
    float toward = at;
    float share = 0.0;
    if (j <= 0) {
        at = first - 1.0;
        toward = first;
        share = cut.x;
    } else if (j >= pieces) {
        at = first + float(pieces) - 1.0;
        toward = at - 1.0;
        share = cut.y;
    }
    vec3 a = pulledCurveSample(src, dst, at, samples, cut, span.w);
    if (j > 0 && j < pieces) {
        return a;
    }
    return a + (pulledCurveSample(src, dst, toward, samples, cut, span.w) - a) * share;
}

// the six points piece j of a cut path is drawn from (EdgeLineBatch.writeFlat's neighbors of a run's piece j): the two
// before it, its two ends and the two after it. From ONE call of pulledCurvePoint in a loop: six calls inlined six
// copies of every sampler, and SwiftShader, the GL of a machine without a GPU, took a second to compile the program
// (issue #11190).
void pulledCurvePoints(vec3 src, vec3 dst, vec4 span, vec4 cut, int j,
        out vec3 prev2Point, out vec3 prevPoint, out vec3 aPoint, out vec3 bPoint, out vec3 nextPoint,
        out vec3 next2Point) {
    int pieces = int(span.z + 0.5);
    int prev = j == 0 ? 0 : j - 1;
    int prev2 = j < 2 ? prev : j - 2;
    int next = j == pieces - 1 ? j + 1 : j + 2;
    int next2 = j >= pieces - 2 ? next : j + 3;
    for (int k = 0; k < 6; k++) {
        int at = k == 0 ? prev2 : k == 1 ? prev : k == 2 ? j : k == 3 ? j + 1 : k == 4 ? next : next2;
        vec3 p = pulledCurvePoint(src, dst, span, cut, at);
        if (k == 0) {
            prev2Point = p;
        } else if (k == 1) {
            prevPoint = p;
        } else if (k == 2) {
            aPoint = p;
        } else if (k == 3) {
            bPoint = p;
        } else if (k == 4) {
            nextPoint = p;
        } else {
            next2Point = p;
        }
    }
}
`;
}

/** The samplers of every path {@link curvePointGlsl} draws (`pulledCurveSample`), shared by both programs. */
const CURVE_SAMPLE_GLSL = `
vec3 pulledArcSample(vec3 src, vec3 dst, float i, float samples, float bow) {
    vec2 d = dst.xy - src.xy;
    float chord = length(d);
    vec2 left = vec2(-d.y, d.x) / (chord == 0.0 ? 1.0 : chord);
    vec3 c = vec3((src.xy + dst.xy) * 0.5 + left * bow * 2.0, (src.z + dst.z) * 0.5);
    float t = i / samples;
    float u = 1.0 - t;
    return src * (u * u) + c * (2.0 * u * t) + dst * (t * t);
}

vec3 pulledLoneSample(vec3 src, vec3 dst, float i, float samples) {
    vec3 d = dst - src;
    float chordLength = length(d);
    vec3 side = vec3(-d.y, d.x, 0.0);
    if (length(side) < 1e-6 * max(chordLength, 1e-12)) {
        side = vec3(-d.z, 0.0, d.x);
    }
    float sideLength = length(side);
    side *= sideLength == 0.0 ? 0.0 : (1.0 / sideLength) * chordLength * ${CONTROL_OFFSET.toFixed(1)};
    vec3 mid = src + d * 0.5;
    vec3 c1 = src + (mid - src) * 0.5 + side;
    vec3 c2 = mid + (dst - mid) * 0.5 + side;
    float t = i / samples;
    float u = 1.0 - t;
    return src * (u * u * u) + c1 * (3.0 * u * u * t) + c2 * (3.0 * u * t * t) + dst * (t * t * t);
}

// sin and cos of an angle within a quarter turn by their Taylor series, to x^15 and x^14 (under 1e-9 off): a GPU's
// built-in sin and cos may be far coarser (SwiftShader's put a circle's samples 4e-3 off at a radius of 40)
vec2 pulledSinCos(float x) {
    float x2 = x * x;
    float s = 1.0 + x2 * (-1.0 / 6.0 + x2 * (1.0 / 120.0 + x2 * (-1.0 / 5040.0 + x2 * (1.0 / 362880.0
        + x2 * (-1.0 / 39916800.0 + x2 * (1.0 / 6227020800.0 + x2 * (-1.0 / 1307674368000.0)))))));
    float c = 1.0 + x2 * (-0.5 + x2 * (1.0 / 24.0 + x2 * (-1.0 / 720.0 + x2 * (1.0 / 40320.0
        + x2 * (-1.0 / 3628800.0 + x2 * (1.0 / 479001600.0 + x2 * (-1.0 / 87178291200.0)))))));
    return vec2(x * s, c);
}

vec3 pulledRaisedSample(vec3 src, vec3 dst, float i, float samples, float height) {
    float t = i / samples;
    vec3 p = src + (dst - src) * t;
    p.z -= 4.0 * height * length(dst.xy - src.xy) * t * (1.0 - t);
    return p;
}

// sin and cos of an angle within a half turn, from the Taylor series of its half
vec2 pulledSinCosHalfTurn(float x) {
    vec2 h = pulledSinCos(x * 0.5);
    return vec2(2.0 * h.x * h.y, 1.0 - 2.0 * h.x * h.x);
}

// the same point as globeSampleAt's slerp, (sin((1-t)a) u + sin(ta) v) / sin(a), written as the turn by t a from u
// toward w, the unit vector of v less its share along u: cos(ta) u + sin(ta) w. Both are exact in real numbers, but in
// float32 the slerp divides by sin(a), a few tenths for ends nearly opposite, and so multiplies the float32 error of
// its sines (from cos(a/2)'s canceling series) by r / sin(a): 1.08e-4 at a radius of 66 on an NVIDIA GPU. The turn
// multiplies nothing by more than r, and sin(a) appears only as the length that makes w a unit vector.
vec3 pulledGlobeSample(vec3 src, vec3 dst, float i, float samples, float height, float angle) {
    float t = i / samples;
    if (angle == 0.0 || i <= 0.0 || i >= samples) {
        return angle == 0.0 ? mix(src, dst, t) : (i <= 0.0 ? src : dst);
    }
    float ra = length(src);
    float rb = length(dst);
    vec3 u = src / ra;
    vec3 v = dst / rb;
    vec3 w = v - u * dot(u, v);
    float wLength = length(w);
    w *= wLength == 0.0 ? 0.0 : 1.0 / wLength;
    vec2 turn = pulledSinCosHalfTurn(t * angle);
    float r = mix(ra, rb, t) + height * length(dst - src) * pulledSinCosHalfTurn(${Math.PI.toFixed(9)} * t).x;
    return (u * turn.y + w * turn.x) * r;
}

// a self-loop's teardrop: the cubic from the center back to it whose controls stand k times their mean p turned a
// quarter either side of p
vec3 pulledLoopSample(vec3 center, float i, float samples, vec2 p, float k) {
    float t = i / samples;
    float u = 1.0 - t;
    vec2 q = vec2(-p.y, p.x) * k;
    return vec3(center.xy + (p + q) * (3.0 * u * u * t) + (p - q) * (3.0 * u * t * t), center.z);
}

// a curve through a support point: the quadratic through the point a share along the chord and across it, its z the
// chord's there, by de Casteljau
vec3 pulledViaSample(vec3 src, vec3 dst, float i, float samples, vec2 via) {
    vec2 d = dst.xy - src.xy;
    vec3 c = vec3(src.xy + via.x * d + via.y * vec2(-d.y, d.x), src.z + (dst.z - src.z) * via.x);
    float t = i / samples;
    vec3 near = src + (c - src) * t;
    return near + (c + (dst - c) * t - near) * t;
}

vec3 pulledCurveSample(vec3 src, vec3 dst, float i, float samples, vec4 cut, float angle) {
    if (cut.w > 6.9) {
        return pulledViaSample(src, dst, i, samples, vec2(cut.z, angle));
    }
    if (cut.w > 5.5) {
        return pulledLoopSample(src, i, samples, vec2(cut.z, angle), cut.w - 6.0);
    }
    if (cut.w > 4.5) {
        return pulledGlobeSample(src, dst, i, samples, cut.z, angle);
    }
    if (cut.w > 3.5) {
        return pulledRaisedSample(src, dst, i, samples, cut.z);
    }
    return cut.w > 0.5 ? pulledArcSample(src, dst, i, samples, cut.z) : pulledLoneSample(src, dst, i, samples);
}

`;

/** The pulled curve batch's {@link curvePointGlsl}: every kind, routed ones from the route table. */
export const PULLED_CURVE_GLSL = curvePointGlsl(true);
