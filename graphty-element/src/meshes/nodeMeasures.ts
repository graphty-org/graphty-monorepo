/**
 * @file The measures a node is read by -- its round radius, its batch look, its bounding radius, its half-extents --
 * and what a repaint changed, as pure functions of what each reads. A `Node` and a row drawn with no `Node`
 * (`ColumnRow`) both call these, so the two cannot measure the same paint differently (#9522, #10089).
 */

import isEqual from "lodash/isEqual.js";

import type { NodeStyleConfig } from "../config";

/** A bounding sphere: its center, as a vector, and its radius. */
interface Sphere {
    readonly center: { length(): number };
    readonly radius: number;
}

/** Three numbers, one per axis. */
interface Xyz {
    readonly x: number;
    readonly y: number;
    readonly z: number;
}

/**
 * Node shapes whose outline is a circle from every direction.
 *
 * Deliberately short. A cone, a box or a torus looks different from different sides, so there is
 * no single radius that describes where its surface is.
 */
export const ROUND_SHAPES: ReadonlySet<string> = new Set(["sphere", "icosphere"]);

/**
 * The radius a round shape is drawn at, from its mesh's local box and its scaling: its box's half-width, when the box
 * is a cube centered on the mesh's origin and the scaling is the same on every axis.
 *
 * THE NAME IS NOT THE GUARANTEE. A shape drawn under a scale that is not the same in every direction is an ellipsoid,
 * and the shape registry lets a creator be replaced, so the name says what was asked for rather than what was built.
 * The center matters too: the radius is measured out from the mesh's position. All of it is read in LOCAL space,
 * which needs no up-to-date world matrix.
 *
 * THE BOX'S HALF-WIDTH, NOT THE BOUNDING SPHERE'S RADIUS. Babylon fits its bounding sphere around the bounding box, so
 * for a shape drawn at radius 0.75 it reads 1.299 -- the half-diagonal, well outside the surface.
 * @param type - The shape's type.
 * @param box - The mesh's local bounding box.
 * @param box.extendSize - Its half-size.
 * @param box.center - Its center.
 * @param scaling - The mesh's scaling.
 * @param flat - True when the view is 2D: the depth is not scaled with the view, and a line in the drawing's plane
 *     never meets it, so a depth (extent or scale) that differs is ignored.
 * @returns The radius, or null when the shape is not round.
 */
export function roundRadiusOf(
    type: string | undefined,
    box: { readonly extendSize: Xyz; readonly center: Xyz },
    scaling: Xyz,
    flat = false,
): number | null {
    if (type === undefined || !ROUND_SHAPES.has(type)) {
        return null;
    }

    const { extendSize, center } = box;
    const radius = extendSize.x;
    if (radius <= 0) {
        return null;
    }

    const tolerance = radius * 0.01;
    const off = (value: number, to: number): boolean => Math.abs(value - to) > tolerance;
    if (
        off(extendSize.y, radius) ||
        // the 2D view looks straight down: a sphere of any depth is a circle there, and its edges stop at that circle
        (!flat && off(extendSize.z, radius)) ||
        off(center.x, 0) ||
        off(center.y, 0) ||
        off(center.z, 0)
    ) {
        return null;
    }

    const depthDiffers = !flat && Math.abs(scaling.x - scaling.z) > 1e-6;
    if (Math.abs(scaling.x - scaling.y) > 1e-6 || depthDiffers) {
        return null;
    }

    return radius * Math.abs(scaling.x);
}

/**
 * What a batch's material is built from, with the size left out: rows whose looks match share one batch across
 * sizes, each scaled in its matrix.
 * @param style - The drawn style.
 * @param hasImage - Whether a picture is drawn too: while it loads, or when it failed, the row draws the plain
 *     shape's material.
 * @returns The look, as a key.
 */
export function batchLookOf(style: NodeStyleConfig | null | undefined, hasImage: boolean): string {
    return JSON.stringify([style?.shape?.type, style?.shape?.detail, style?.texture, style?.effect, hasImage]);
}

/**
 * The radius of the sphere around a mesh's place that holds the whole mesh: its bounding sphere need not be centered
 * on that place (a tetrahedron's is not), and the largest scale reaches furthest.
 * @param sphere - The mesh's local bounding sphere.
 * @param scaling - The mesh's scaling.
 * @returns The radius.
 */
export function boundingRadiusOf(sphere: Sphere, scaling: Xyz): number {
    const reach = Math.max(Math.abs(scaling.x), Math.abs(scaling.y), Math.abs(scaling.z));
    return (sphere.center.length() + sphere.radius) * reach;
}

/**
 * A mesh's half-size on each axis: its local box's half-size under its scaling. Written into `out`, so a caller that
 * keeps the answer allocates nothing. `out` may be `extend` itself.
 * @param extend - The local box's half-size.
 * @param scaling - The mesh's scaling.
 * @param out - Where to write it.
 * @returns `out`.
 */
export function halfExtentsOf<T extends { x: number; y: number; z: number }>(extend: Xyz, scaling: Xyz, out: T): T {
    out.x = extend.x * Math.abs(scaling.x);
    out.y = extend.y * Math.abs(scaling.y);
    out.z = extend.z * Math.abs(scaling.z);
    return out;
}

/** What one paint of a node or row looked like, for {@link repaintEffect}. A caller passes only what it reads. */
export interface RepaintFacts {
    /** The style's shape. */
    readonly shape?: unknown;
    /** The style's border. */
    readonly border?: unknown;
    /** Anything else its drawn size follows that the caller measures: a label fit, a label a shape fits. */
    readonly size?: unknown;
    /** The opacity its body is painted at (`paintedBodyOpacity`); left out, 1. */
    readonly opacity?: number;
}

/**
 * What a repaint changed that others measure: `"resize"` when its outline moved -- a layout that keeps nodes apart by
 * their size looks again, and its edges measure their ends -- `"edgeEnds"` when only its body turned translucent or
 * opaque, which moves where a plain line leaves it (`Edge.bareEnd`) but wakes no layout, and `"none"` otherwise.
 */
export type RepaintEffect = "none" | "edgeEnds" | "resize";

/**
 * What a repaint from one paint to another changed: see {@link RepaintEffect}. Called by `Node.paintFrom`,
 * `nodeResizedFrom` and `NodeBatches.paintRow`, so the objects path, the batched path and the hand-over from one to
 * the other decide it the same way.
 * @param before - The paint it had.
 * @param after - The paint it has.
 * @param same - Deep equality; a caller comparing many rows passes one that remembers its answers.
 * @returns What changed.
 */
export function repaintEffect(
    before: RepaintFacts,
    after: RepaintFacts,
    same: (a: unknown, b: unknown) => boolean = isEqual,
): RepaintEffect {
    if (!same(before.shape, after.shape) || !same(before.border, after.border) || !same(before.size, after.size)) {
        return "resize";
    }

    return (before.opacity ?? 1) < 1 !== (after.opacity ?? 1) < 1 ? "edgeEnds" : "none";
}
