/**
 * @file The measures a node is read by -- its round radius, its batch look, its bounding radius, its half-extents --
 * and what a repaint changed, as pure functions of what each reads. A `Node` and a row drawn with no `Node`
 * (`ColumnRow`) both call these, so the two cannot measure the same paint differently (#9522, #10089).
 */

import isEqual from "lodash/isEqual.js";

import type { NodeStyleConfig } from "../config";
import { surfaceReach } from "./edgeRoute";
import { type Point2, rayReach } from "./shapeOutlines";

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

/** What {@link borderReachAlong} reads of a node or a row drawn with no `Node`. */
export interface BorderReachFacts {
    /** How far its border reaches past its fill (`borderReach`). */
    readonly reach: number;
    /** How far its fill is drawn in from its outline by a border drawn inside or centered. */
    readonly inset: number;
    /** Its reach outline (`reachOutline`), or null. */
    readonly outline: readonly Point2[] | null;
    /** Its own outline and its drawn-in fill's, in its mesh's units, or null when neither is needed. */
    readonly drawn: { readonly outline: readonly Point2[]; readonly fill: readonly Point2[] } | null;
    /** Its own scale. */
    readonly scaling: Xyz;
    /** Its shape. */
    readonly shapeType: string | undefined;
    /** Its outline's half-extents (`outlineHalfExtents`). */
    readonly outlineHalf: () => Xyz;
    /** Its drawn surface's half-extents (`drawnHalfExtents`). */
    readonly drawnHalf: () => Xyz;
}

/**
 * How far past where a line leaving a node in a direction crosses its drawn fill the line stops: to the outer edge of
 * its border. Its border's whole reach for most nodes; but a polygon under a border drawn in from its outline
 * (inside, or centered) has its fill drawn in by the inset on each side of its box, so at a slanted side the fill lies
 * less than the inset inside the outline along the line, and the line stops on the outline plus what of the border
 * reaches past it, never more than the whole reach. A 27-wide triangle with an inside border of 6 left at its middle
 * 3 beyond the outline before; Cytoscape desktop ends it on the outline (issue #7566). A `Node` and a row drawn with
 * no `Node` both measure by it, so an edge ends in the same place on both render paths (issue #11706).
 * @param dir - The unit direction the line leaves in, in the units the node's position is laid out in.
 * @param facts - What it reads of the node.
 * @returns The distance.
 */
export function borderReachAlong(dir: Xyz, facts: BorderReachFacts): number {
    const { reach, inset, outline, drawn, scaling } = facts;
    if (reach <= 0 || inset <= 0) {
        return reach;
    }

    // the fill as drawn is the outline drawn in by the inset on every side, not the box shrunk by it: the line
    // runs from where it leaves that fill to where it crosses the shape's own outline. An ellipse's too: drawn in,
    // it is not the ellipse in the shrunk box but further in toward the ends of a flat one, and a line run the
    // border's width from where it left the fill stopped short of where it stops on the ellipse in the shrunk box
    // (cx-radiation-bibliography 359 -> 110, issue #10648)
    const [x, y] = [dir.x / Math.abs(scaling.x), dir.y / Math.abs(scaling.y)];
    const fromFill = drawn === null ? 0 : rayReach(drawn.fill, x, y);
    if (drawn !== null && fromFill > 0) {
        const box = facts.outlineHalf();
        // never further than the border's width past the shape drawn in to its box shrunk by the inset, as below
        const flat = outline ?? facts.shapeType === "ellipse";
        const shrunk = surfaceReach(dir, { x: box.x - inset, y: box.y - inset, z: box.z }, null, flat);
        const past = rayReach(drawn.outline, x, y) - fromFill + reach - inset;
        return Math.max(0, Math.min(shrunk + reach - fromFill, past));
    }
    if (outline === null) {
        return reach;
    }

    const toOutline =
        surfaceReach(dir, facts.outlineHalf(), null, outline) - surfaceReach(dir, facts.drawnHalf(), null, outline);
    // never further out than the border's width along the line: across a side the line meets at a shallow
    // angle the outline lies far along it, and Cytoscape desktop's line stops inside it there
    // (cx-radiation-bibliography, a hexagon and two round rectangles met nearly edge on)
    return Math.min(reach, Math.max(0, toOutline + reach - inset));
}
