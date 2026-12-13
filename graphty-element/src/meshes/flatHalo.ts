import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";

import type { GraphSelectionStyleConfig } from "../config/GraphStyle";
import type { NodeStyleConfig } from "../config/NodeStyle";
import { mitredEdges, outlineOfTriangles, type Point2, signedArea } from "./shapeOutlines";

/**
 * How far in front of the plane the edges lie on a 2D halo is drawn, in scene units, at most
 * (issue #7453): half a `drawOrder` step (`NodeMesh`), about five times the depth buffer's
 * resolution at the 2D camera's range, so the halo wins every pixel it shares with an edge and
 * still lies behind the front of the node it rings.
 */
const FLAT_HALO_LIFT = 0.003;

/**
 * How far in front of the plane the edges lie on a 2D arrowhead is drawn, in scene units (issue
 * #10126): past a flat halo's lift ({@link FLAT_HALO_LIFT}) by about two and a half times the
 * depth buffer's resolution, so the arrowhead of an edge ending at a selected node is drawn over
 * its halo's band, and still behind the front of a node of the default size (`NodeMesh`'s
 * `drawOrder` step, 0.00625), so a node lying over an arrowhead still covers it.
 */
export const FLAT_CAP_LIFT = 1.5 * FLAT_HALO_LIFT;

/**
 * Build a 2D halo's geometry from its node's shape: the outline the shape shows the camera, grown by the halo's band
 * ({@link mitredEdges}, as a border's ring and the node's shadow, underlay and overlay are grown), filled as one sheet:
 * the shape's camera-facing triangles, flattened, and the band round them.
 *
 * In 2D the node, its halo and the edges share one plane, and a halo that is a scaled copy of a
 * solid node shows only its far side, behind that plane, so every edge was drawn across it. As a
 * sheet it can be lifted just in front of the edges ({@link flatHaloLift}) while the node, whose
 * front reaches further toward the camera, still covers its middle. One sheet is drawn once over
 * each pixel, so a translucent halo is not doubled.
 *
 * GROWN, NOT SCALED. A copy of the shape stretched on each axis moved a star's tips out further than its notches and a
 * triangle's corners further than its sides, so the band was uneven all round (issue #10949). Grown from the outline
 * the band is `band` wide everywhere, as the node's shadow, underlay and outer border are.
 * @param source - The halo's source mesh, which takes the geometry.
 * @param shape - The node's source mesh.
 * @param band - How far the halo reaches past the shape's outline, in the shape's own units.
 * @returns The node's nearest depth along the 2D camera's view (it looks along +z), in its own
 *     units: negative when the node reaches in front of the edges' plane.
 */
export function applyFlatHalo(source: Mesh, shape: Mesh, band = 0): number {
    const positions = shape.getVerticesData(VertexBuffer.PositionKind) ?? [];
    const normals = shape.getVerticesData(VertexBuffer.NormalKind);
    const indices = shape.getIndices() ?? Array.from({ length: positions.length / 3 }, (_, i) => i);
    let front = Infinity;
    for (let z = 2; z < positions.length; z += 3) {
        front = Math.min(front, positions[z]);
    }

    const facing: number[] = [];
    for (let i = 0; i + 2 < indices.length; i += 3) {
        const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]];
        if (normals === null || normals[a * 3 + 2] + normals[b * 3 + 2] + normals[c * 3 + 2] < 0) {
            facing.push(a, b, c);
        }
    }

    // A node behind the edges' plane (a negative `zIndex`) keeps its halo on its own front, where
    // the halo material's depth offset puts it just behind the node, as it is behind the edges.
    const plane = Math.max(front, 0);
    const face = facing.length > 0 ? facing : Array.from(indices);
    const flat = Array.from(positions, (value, i) => (i % 3 === 2 ? plane : value));
    const triangles = [...face];
    if (band > 0) {
        const points = Array.from({ length: positions.length / 3 }, (_, i): Point2 => [flat[i * 3], flat[i * 3 + 1]]);
        const outline = boundaryOf(points, face) ?? outlineOfTriangles(points, face);
        // the band, a ring from the outline out to the outline grown by it, point for point as a border's ring is
        const [inner, outer] = mitredEdges(outline, [0, band]);
        const first = flat.length / 3;
        flat.push(...inner.flatMap(([x, y]) => [x, y, plane]), ...outer.flatMap(([x, y]) => [x, y, plane]));
        inner.forEach((_, k) => {
            const next = (k + 1) % inner.length;
            const [a, b, c, d] = [first + k, first + next, first + inner.length + next, first + inner.length + k];
            triangles.push(a, b, c, a, c, d);
        });
    }
    const data = new VertexData();
    data.positions = flat;
    data.indices = triangles;
    data.applyToMesh(source);

    return Number.isFinite(front) ? front : 0;
}

/**
 * The outline of a set of triangles that face one way, exactly: the sides only one triangle has, chained into one
 * loop, with points a rounding error apart taken as one (a sphere's seam). A star's front face gives the star, a
 * sphere's front half its rim.
 * @param points - The triangles' corners, projected.
 * @param triangles - Each triangle's three corners, as indices into `points`.
 * @returns The outline, counter-clockwise, or null when the sides do not make one loop.
 */
function boundaryOf(points: readonly Point2[], triangles: readonly number[]): Point2[] | null {
    const { welded, next } = boundarySides(points, triangles);
    const [start] = next.keys();
    const loop: Point2[] = [];
    let at: number | undefined = start;
    while (at !== undefined && loop.length < next.size) {
        loop.push(welded[at]);
        at = next.get(at);
        if (at === start) {
            break;
        }
    }
    if (at !== start || loop.length !== next.size || loop.length < 3) {
        return null;
    }
    return signedArea(loop) < 0 ? loop.reverse() : loop;
}

/**
 * The sides only one of a set of triangles has, each from its start to its end, with points a rounding error apart
 * taken as one.
 * @param points - The triangles' corners, projected.
 * @param triangles - Each triangle's three corners, as indices into `points`.
 * @returns The welded points, and each outer side's end by its start (empty when two outer sides start at one point).
 */
function boundarySides(
    points: readonly Point2[],
    triangles: readonly number[],
): { welded: Point2[]; next: Map<number, number> } {
    const span = points.reduce((most, [x, y]) => Math.max(most, Math.abs(x), Math.abs(y)), 0) || 1;
    const ids = new Map<string, number>();
    const welded: Point2[] = [];
    const idOf = (i: number): number => {
        const key = points[i].map((v) => Math.round((v / span) * 1e6)).join(",");
        const id = ids.get(key) ?? welded.length;
        if (id === welded.length) {
            ids.set(key, id);
            welded.push(points[i]);
        }
        return id;
    };
    const sideKey = (a: number, b: number): string => [Math.min(a, b), Math.max(a, b)].join(":");
    const uses = new Map<string, number>();
    const sides: [number, number][] = [];
    for (let t = 0; t + 2 < triangles.length; t += 3) {
        const corners = [idOf(triangles[t]), idOf(triangles[t + 1]), idOf(triangles[t + 2])];
        if (new Set(corners).size === 3) {
            corners.forEach((from, k) => {
                const to = corners[(k + 1) % 3];
                uses.set(sideKey(from, to), (uses.get(sideKey(from, to)) ?? 0) + 1);
                sides.push([from, to]);
            });
        }
    }
    const next = new Map<number, number>();
    for (const [from, to] of sides.filter(([a, b]) => uses.get(sideKey(a, b)) === 1)) {
        if (next.has(from)) {
            return { welded, next: new Map() };
        }
        next.set(from, to);
    }
    return { welded, next };
}

/**
 * How far toward the 2D camera a halo is moved from its node's position: a flat halo
 * ({@link applyFlatHalo}) in front of the edges' plane by {@link FLAT_HALO_LIFT}, or by half the
 * node's own reach when that is less, so the node's front stays nearer than its halo. A node
 * behind the edges' plane, and any other halo, lifts none.
 * @param halo - The drawn halo, an instance of its source mesh.
 * @param depthScale - The node's scaling along the view.
 * @returns The lift, in scene units.
 */
export function flatHaloLift(halo: AbstractMesh, depthScale: number): number {
    return halo instanceof InstancedMesh ? sourceHaloLift(halo.sourceMesh, depthScale) : 0;
}

/**
 * {@link flatHaloLift} for a halo drawn from its source mesh by a batch.
 * @param source - The halo's source mesh.
 * @param depthScale - The node's scaling along the view.
 * @returns The lift, in scene units.
 */
export function sourceHaloLift(source: Mesh, depthScale: number): number {
    const front = haloFrontOf(source);
    return front !== undefined && front < 0 ? Math.min(FLAT_HALO_LIFT, (-front * Math.abs(depthScale)) / 2) : 0;
}

/**
 * The look a node's halo is drawn in, or null when it draws none.
 *
 * ONE HALO, TWO SOURCES. The selection draws one on a selected node, in the configured selection style; a layer
 * draws one on any node through the `node.halo*` channels. A node with both shows one halo: each value the layer
 * set wins and the selection style gives the rest, and a layer's `node.halo: false` takes the halo off even a
 * selected node.
 * @param layer - The halo the layers painted, if any.
 * @param base - The selection style.
 * @param selectionDraws - Whether the selection itself draws a halo on the node.
 * @returns The color, scale and opacity, or null.
 */
export function haloLookOf(
    layer: NonNullable<NodeStyleConfig["effect"]>["halo"] | undefined,
    base: GraphSelectionStyleConfig,
    selectionDraws: boolean,
): GraphSelectionStyleConfig | null {
    const color = layer?.color;
    const scale = layer?.scale !== undefined && layer.scale > 0 ? layer.scale : undefined;
    const opacity = layer?.opacity;
    const lookSet = color !== undefined || scale !== undefined || opacity !== undefined;
    if (!(layer?.enabled ?? (lookSet || selectionDraws))) {
        return null;
    }

    return lookSet
        ? { ...base, color: color ?? base.color, scale: scale ?? base.scale, opacity: opacity ?? base.opacity }
        : base;
}

/**
 * Whether a halo is grown from its node's outline in its source ({@link applyFlatHalo}), so it is drawn at the node's
 * own scale, not stretched by {@link haloAxisScale}.
 * @param halo - A halo, or its source mesh.
 * @returns True for a 2D halo.
 */
export function isGrownHalo(halo: AbstractMesh): boolean {
    return haloFrontOf(halo instanceof InstancedMesh ? halo.sourceMesh : (halo as Mesh)) !== undefined;
}

/**
 * The node's nearest depth a flat halo source was built with, or undefined for any other halo.
 * @param source - A halo's source mesh.
 * @returns The depth from {@link applyFlatHalo}, or undefined.
 */
function haloFrontOf(source: Mesh): number | undefined {
    return (source.metadata as { flatHaloFront?: number } | null)?.flatHaloFront;
}

/**
 * How much a halo stretches its node's shape on each axis so its band is one width all round.
 *
 * Scaling the shape by `scale` on every axis moves each side out by `scale - 1` times that side's
 * own half-extent, so an oval 2 to 1 got a band twice as wide at the sides as at the top and bottom
 * (issue #10116). Here the band is `scale - 1` times the smallest half-extent across the face, and
 * each axis grows by that one band: a sphere's halo is unchanged, a box's sides are offset evenly,
 * and an oval's band matches at its four extremes. A depth too thin to measure (a flat shape, a star
 * or a slab) keeps the node's own depth: grown, its side walls reached through the border's front
 * face and drew halo-colored lines across the band (issue #10494). A border drawn past the outline is stepped over first, so the band shows
 * beyond it rather than under it: on a node with a wide border the whole band was hidden.
 * @param extent - The halo geometry's half-extents, in its own units.
 * @param extent.x - Across.
 * @param extent.y - Up.
 * @param extent.z - In depth.
 * @param scale - The look's multiplier.
 * @param border - How far the node's border reaches past its outline, in the geometry's units.
 * @returns The scaling per axis.
 */
export function haloAxisScale(
    extent: { x: number; y: number; z: number },
    scale: number,
    border = 0,
): { x: number; y: number; z: number } {
    const face = Math.min(extent.x, extent.y);
    if (face <= 0 || Number.isNaN(face)) {
        return { x: scale, y: scale, z: scale };
    }
    const band = (scale - 1) * face + border;
    const grow = (half: number): number => 1 + band / half;
    return { x: grow(extent.x), y: grow(extent.y), z: extent.z > face / 4 ? grow(extent.z) : 1 };
}
