// Installs Mesh.prototype.createInstance, which createModelInstance calls.
import "@babylonjs/core/Meshes/instancedMesh.js";

import type { BaseTexture, ICanvasGradient, ICanvasRenderingContext, InstancedMesh } from "@babylonjs/core";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { Camera } from "@babylonjs/core/Cameras/camera.js";
import { Material } from "@babylonjs/core/Materials/material.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture.js";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import { Scene } from "@babylonjs/core/scene.js";

import { SharedImplementationMap } from "../catalog/pluginRegistry";
import type { NodeStyleConfig } from "../config";
import { PolyhedronType, SHAPE_CONSTANTS } from "../constants/meshConstants";
import type { ModelTemplate } from "../models/ModelCache";
import { addGradientStops } from "./edgeGradient";
import { FLAT_RING_LIFT } from "./flatHalo";
import { shadeInstanceColors } from "./InstanceColorShading";
import { setUpQuietly } from "./LabelBatch";
import type { MeshCache } from "./MeshCache";
import { moveInstance, refreshSharedBounds } from "./moveInstance";
import { isNodeMaterial, lightNodeMaterial, outlineNodeMesh, sceneLighting } from "./NodeLighting";
import {
    bodilessSlab,
    fitNodeMesh,
    type NodeExtents,
    outlineSlab,
    projectedVertices,
    ringSlab,
    ringVertexData,
    setLabelBox,
} from "./NodeShapeGeometry";
import { readColor } from "./readColor";
import { ON_TOP_RENDERING_GROUP } from "./RichTextLabel";
import {
    bandRing,
    borderRing,
    convexHull,
    drawnAgainstBox,
    flatShapeOf,
    flatShapeOutline,
    growOutline,
    insetOutline,
    inUnitBox,
    isFlatShape,
    offsetOutline,
    outlineOfTriangles,
    type Point2,
    type RingPiece,
    sameOutline,
    sharpTwinOf,
    type WaveShape,
} from "./shapeOutlines";

interface NodeMeshOptions {
    styleId: string;
    is2D: boolean;
    size: number;
    /**
     * The shortest one width of a dashed, dotted or dash-dot border's pattern is drawn, in scene units (a screen pixel
     * at the node's zoom, `borderRing`); unset, the pattern is measured in the border's own width. The style id
     * names it, since the ring is cached under that id.
     */
    dashUnit?: number;
}

interface NodeMeshCreateOptions {
    shape?: NodeStyleConfig["shape"];
    texture?: NodeStyleConfig["texture"];
    /** `node.texture`'s picture, loaded: the shape's surface. */
    picture?: BaseTexture | null;
    effect?: NodeStyleConfig["effect"];
    border?: NodeStyleConfig["border"];
    outerBorder?: NodeStyleConfig["outerBorder"];
}

/**
 * How far across the view a fitted node of size 1 is drawn (`NodeMesh.isFitted`: any node under
 * `sizeMode: "uniform"`, and under the default "scale" a flat shape, or one with a width, height,
 * depth or `planar`): the default icosphere's diameter. Width, height, depth and a border's width are in the same units, so a node
 * 4 wide is as wide as a node of size 4.
 */
export const NODE_EXTENT_PER_SIZE = 1.5;

/** The flat shapes an edge ends on without their outline: their box is it, or the ellipse in it is (`surfaceReach`). */
const BOX_OR_ELLIPSE: ReadonlySet<string> = new Set(["rectangle", "none", "ellipse"]);

/**
 * The opacity a node's style draws its body at (`node.opacity`), as its source mesh's visibility.
 * @param texture - The style's texture.
 * @returns The opacity, 1 when the style names none.
 */
function styleOpacity(texture: NodeStyleConfig["texture"]): number {
    const color = texture?.color;
    return typeof color === "object" && "opacity" in color ? (color.opacity ?? 1) : 1;
}

/**
 * The opacity a style paints a node's body at, as a line's end reads it: `node.opacity`, or 0 for a wireframe body,
 * which hides nothing between its lines, so a plain line stops at its outline as at a translucent one (issue #10374).
 * @param style - The resolved style.
 * @returns The opacity.
 */
export function paintedBodyOpacity(style: Pick<NodeStyleConfig, "texture" | "effect"> | null | undefined): number {
    return style?.effect?.wireframe === true ? 0 : styleOpacity(style?.texture);
}

/**
 * Where a node body's source draws in the blended pass (Babylon draws a lower `alphaIndex` first),
 * plus its look's place ({@link lookPlace}): after the node surfaces (`NodeBillboardBatch`, 1e8) and the edges with an
 * index (about 1e9), before every mesh that keeps the default, as the sources' distance once put
 * them. The place orders translucent looks among themselves by when each was first made, on both render
 * paths and after any history of instances: a source parks at one place whose distance its
 * geometry's bounds shift, and ties fell to whichever look's instance `scene.meshes` met first,
 * so removing and adding back a node could reorder whole looks (issues #10029, #10030).
 */
const NODE_BODY_ALPHA_INDEX = 1e12;

/** The `uniqueId` each look's first source had, by what the look draws, per scene. */
const lookPlaces = new WeakMap<Scene, Map<string, number>>();

/**
 * A look's place among translucent looks: the `uniqueId` of the first source made for it. A source
 * no node wears is pruned and made again with a higher id (and often under another cache key, as
 * the style interner numbers a look again), which would move the look over every look made in
 * between; it takes its first place back instead.
 * @param mesh - The new source.
 * @param key - What the look draws: its view, picture and style.
 * @returns The place.
 */
function lookPlace(mesh: Mesh, key: string): number {
    const scene = mesh.getScene();
    let places = lookPlaces.get(scene);
    if (places === undefined) {
        places = new Map();
        lookPlaces.set(scene, places);
    }

    // ponytail: one entry per distinct look the scene ever drew, never dropped; drop entries with the
    // scene's sources if a graph cycles through unbounded looks.
    let place = places.get(key);
    if (place === undefined) {
        place = mesh.uniqueId;
        places.set(key, place);
    }

    return place;
}

/**
 * Where a node decoration's source draws in the blended pass: after every node body
 * ({@link NODE_BODY_ALPHA_INDEX}), back to front by kind (shadow, underlay, outer border, border,
 * overlay, as a flat view stacks them), and within a kind by its look's place ({@link lookPlace}).
 * Every decoration source parks at one place, so two looks of one kind and shape tied on distance
 * and fell to the order their sources were made: removing a style layer and adding it back
 * changed which of two overlapping translucent borders blended over the other (issue #10740).
 */
const NODE_DECORATION_ALPHA_INDEX = 2e12;
/** The span of `alphaIndex` each decoration kind takes, wider than any mesh's `uniqueId`. */
const DECORATION_KIND_SPAN = 1e11;
const DECORATION_KINDS = ["shadow", "underlay", "outer-border", "border", "overlay"] as const;

/**
 * Put a decoration's source in its place in the blended pass.
 * @param mesh - The source.
 * @param kind - What it is.
 * @param look - Everything the look draws, as a key.
 */
function placeDecoration(mesh: Mesh, kind: (typeof DECORATION_KINDS)[number], look: unknown): void {
    mesh.alphaIndex =
        NODE_DECORATION_ALPHA_INDEX +
        DECORATION_KINDS.indexOf(kind) * DECORATION_KIND_SPAN +
        lookPlace(mesh, JSON.stringify([kind, look]));
}

/** How deep a node drawn flat is, as a fraction of its smaller side: thin, but never zero. */
const THIN_DEPTH_RATIO = 0.02;

/** The copies of its outline a node's soft shadow is drawn in, from its blur in to its blur out. */
const SHADOW_LAYERS = 4;

/**
 * How far apart along the 2D camera's view, in scene units, the front faces of two neighboring
 * `zIndex` levels are drawn. Far above the depth buffer's resolution at the 2D camera's range,
 * and far below anything a reader could see in an orthographic view.
 */
const Z_INDEX_STEP = 0.05;

/**
 * The rows a node batch draws a ring for with no instance of it (`NodeBatches.syncRing`): {@link NodeMesh}'s
 * `followView` counts them as drawings beside the ring's instances, and turns and sizes each of them as
 * `faceEachNode` turns an instance, once a view change.
 * @internal
 */
export interface RingRows {
    /** Changes whenever a row joins, leaves or moves, or the world the rows are drawn under changes. */
    readonly version: string;
    /**
     * Visit each row drawn.
     * @param visit - Called with the row, its middle in world space (reused between calls) and its scale.
     */
    forEach(visit: (row: number, middle: Vector3, scale: number) => void): void;
    /**
     * The world matrix every row is drawn under, which a `Node`'s anchor's world stands for.
     * @returns The matrix.
     */
    world(): Matrix;
    /**
     * Draw a row's ring turned and grown as a billboarded instance of it would be.
     * @param row - The row.
     * @param view - The camera's view matrix.
     * @param turn - The turn in the camera's view, or null for none.
     * @param growth - How much larger than the ring it is drawn.
     */
    face(row: number, view: Matrix, turn: Quaternion | null, growth: number): void;
    /** Every row was faced: send them. */
    faced(): void;
    /**
     * The ring's geometry was built again round a new outline.
     * @param data - The new geometry.
     */
    rebuilt(data: VertexData): void;
}

/** The rows a node batch draws for each ring source ({@link RingRows}). */
const RING_ROWS = new WeakMap<Mesh, RingRows>();

/** Each solid's ring source's fit to the view, run now by {@link NodeMesh.followViewNow}. */
const FOLLOW_NOW = new WeakMap<Mesh, () => void>();

/**
 * Have the view's pass over a ring source count a ring batch's rows as drawings, once per source.
 * @param ring - The ring's source mesh.
 * @param rows - The rows, made only when the source has none yet.
 * @internal
 */
export function watchRingRows(ring: Mesh, rows: () => RingRows): void {
    if (!RING_ROWS.has(ring)) {
        RING_ROWS.set(ring, rows());
    }
}

/** The nearest thing drawing a ring: a node's anchor, or a row of a ring batch. */
interface NearestDrawing {
    /** Says which, and for a row the rows' version. */
    readonly id: string;
    /** Its world matrix, whose turn and scale the outline is seen through. */
    readonly world: Matrix;
    /** Its scale. */
    readonly scale: number;
}

/**
 * The nearest node or ring-batch row in front of the camera that draws a ring.
 * @param ring - The ring's source mesh.
 * @param view - The camera's view matrix.
 * @param ahead - 1 where the camera looks along +z in its view, -1 where along -z.
 * @param at - Set to that node's middle in the camera's view.
 * @returns The drawing, or null when none is in front of the camera.
 */
function nearestDrawing(ring: Mesh, view: Matrix, ahead: number, at: Vector3): NearestDrawing | null {
    let nearest: TransformNode | null = null;
    let distance = Infinity;
    forEachDrawn(ring, view, (_instance, node, middle) => {
        if (middle.z * ahead > 0 && middle.z * ahead < distance) {
            [nearest, distance] = [node, middle.z * ahead];
            at.copyFrom(middle);
        }
    });

    const rows = RING_ROWS.get(ring);
    let nearestRow = -1;
    let rowScale = 1;
    const middle = new Vector3();
    rows?.forEach((row, place, scale) => {
        Vector3.TransformCoordinatesToRef(place, view, middle);
        if (middle.z * ahead > 0 && middle.z * ahead < distance) {
            [nearestRow, rowScale, distance] = [row, scale, middle.z * ahead];
            at.copyFrom(middle);
        }
    });
    if (rows !== undefined && nearestRow >= 0) {
        return { id: `row${String(nearestRow)}|${rows.version}`, world: rows.world(), scale: rowScale };
    }

    const node = nearest as TransformNode | null;
    return node === null
        ? null
        : { id: String(node.uniqueId), world: node.getWorldMatrix(), scale: node.absoluteScaling.x };
}

/**
 * Turn and size every row of a ring batch as {@link faceEachNode} turns and sizes an instance: in a 3D perspective
 * view to face the line to the row's middle and grown for its distance, otherwise only billboarded.
 * @param rows - The rows.
 * @param view - The camera's view matrix.
 * @param ahead - 1 where the camera looks along +z in its view, -1 where along -z.
 * @param size - The solid's radius and the ring's back, or null outside a perspective view.
 * @param size.radius - Its radius.
 * @param size.back - How far the ring's far face is behind the node's middle along the view.
 * @param nearest - The nearest drawing's middle in the camera's view.
 * @param nearestScale - Its scale.
 */
function faceEachRow(
    rows: RingRows,
    view: Matrix,
    ahead: number,
    size: { radius: number; back: number } | null,
    nearest: Vector3,
    nearestScale: number,
): void {
    const forward = new Vector3(0, 0, ahead);
    const turn = new Quaternion();
    const middle = new Vector3();
    const unit = size === null ? 1 : seenGrowth(nearest.length(), size.radius * nearestScale, size.back * nearestScale);
    rows.forEach((row, place, scale) => {
        if (size === null) {
            rows.face(row, view, null, 1);
            return;
        }

        Vector3.TransformCoordinatesToRef(place, view, middle);
        const distance = middle.length();
        if (middle.z * ahead <= 0) {
            return;
        }

        Quaternion.FromUnitVectorsToRef(forward, middle.scaleInPlace(1 / distance), turn);
        rows.face(row, view, turn, seenGrowth(distance, size.radius * scale, size.back * scale) / unit);
    });
    rows.faced();
}

/**
 * Visit every enabled instance of a ring that has a node, with that node's middle in the camera's view.
 * @param ring - The ring's source mesh.
 * @param view - The camera's view matrix.
 * @param visit - Called with the instance, its node and the node's middle (reused between calls).
 */
function forEachDrawn(
    ring: Mesh,
    view: Matrix,
    visit: (instance: InstancedMesh, node: TransformNode, middle: Vector3) => void,
): void {
    const middle = new Vector3();
    for (const instance of ring.instances) {
        const node = instance.parent as TransformNode | null;
        if (node === null || !instance.isEnabled()) {
            continue;
        }
        Vector3.TransformCoordinatesToRef(node.getAbsolutePosition(), view, middle);
        visit(instance, node, middle);
    }
}

/**
 * How much larger than its own outline a solid seen from `distance` looks on the plane through its middle, square to
 * the line from the camera: a sphere of `radius` is seen inside the cone that touches it, whose circle on that plane is
 * `distance / sqrt(distance^2 - radius^2)` times the sphere's; and a ring whose far face is `back` behind that plane is
 * built larger by as much as that face is further away, so the face's inner edge is seen on the outline.
 * @param distance - How far the solid's middle is from the camera.
 * @param radius - The solid's radius, in the same units.
 * @param back - How far behind the middle the ring's far face is, in the same units.
 * @returns The factor.
 */
function seenGrowth(distance: number, radius: number, back: number): number {
    const square = Math.max(distance * distance - radius * radius, 1e-6 * distance * distance);

    return (distance / Math.sqrt(square)) * ((distance + back) / distance);
}

/**
 * Whether a mesh is as wide, as tall and as deep: a sphere stretched by `width`, `height` or `depth` is an ellipsoid,
 * whose outline changes with the direction it is seen from (issue #10495).
 * @param mesh - The node's mesh; an instance reads its source's vertices.
 * @returns True when its extents agree within 1%.
 */
function isRound(mesh: AbstractMesh): boolean {
    const { x, y, z } = mesh.getBoundingInfo().boundingBox.extendSize;
    const most = Math.max(x, y, z);

    return most - Math.min(x, y, z) <= 0.01 * most;
}

/**
 * An outline scaled on x and y.
 * @param outline - The outline.
 * @param unit - The scale on x, y and z.
 * @returns The scaled outline.
 */
function scaledOutline(outline: Point2[], unit: readonly [number, number, number]): Point2[] {
    return outline.map(([x, y]): Point2 => [x * unit[0], y * unit[1]]);
}

/**
 * Put a plate built in world units at its depth and scale it back into its node's own units.
 * @param mesh - The plate, built round the origin.
 * @param at - How far along z its middle goes, in world units.
 * @param unit - The scale it was built at ({@link NodeMesh.plateUnit}).
 */
function placePlate(mesh: Mesh, at: number, unit: readonly [number, number, number]): void {
    mesh.bakeTransformIntoVertices(
        Matrix.Compose(
            new Vector3(1 / unit[0], 1 / unit[1], 1 / unit[2]),
            Quaternion.Identity(),
            new Vector3(0, 0, at / unit[2]),
        ),
    );
    mesh.refreshBoundingInfo();
}

/**
 * What a ring's cache key adds so a solid in a 3D view gets a ring of its own per node: a solid shows the camera a
 * different outline from each direction, and in perspective each node is seen from its own direction, so one ring
 * shared by a style fits only the node it was built for (issue #10373). A round sphere's outline is the same from
 * every direction, so a style's round spheres share one ring, each instance turned to its own line of sight
 * (`faceEachNode`); a stretched one is an ellipsoid and gets its own (issue #10495).
 *
 * ponytail: a ring source, a draw call and an outline rebuilt on every camera move per bordered solid that is not a
 * sphere; share rings across nodes seen from near enough the same direction if large graphs of such nodes get slow.
 * @param shape - The node's shape block.
 * @param is2D - Whether the view is 2D.
 * @param fill - The node's own mesh.
 * @returns The suffix: the node's mesh id, or nothing.
 */
function ownRingSuffix(shape: NodeStyleConfig["shape"], is2D: boolean, fill: AbstractMesh): string {
    const type = shape?.type;
    const own = !is2D && type !== undefined && !isFlatShape(type) && (type !== "sphere" || !isRound(fill));

    return own ? `-${String(fill.uniqueId)}` : "";
}

/**
 * Turn every node's instance of a solid's ring to face the camera along the line to that node's own middle, and size
 * it for that node's distance, so each node gets the ring the nearest one was built for, seen as it would see it.
 * A ring turned only with the camera, square to the middle of the view, is round on a node in the middle of the view
 * and stretched toward the edge of it; one ring shared by a style was built for the nearest node, so every other node
 * of the style drew that node's stretch (issue #10373).
 * @param ring - The ring's source mesh, every instance billboarded to the camera.
 * @param view - The camera's view matrix.
 * @param ahead - 1 where the camera looks along +z in its view, -1 where along -z.
 * @param size - The solid's size in its own units.
 * @param size.radius - Its radius.
 * @param size.back - How far the ring's far face is behind the node's middle along the view.
 * @param nearest - The nearest node's middle in the camera's view; its instance is the unit the others are sized by.
 * @param nearestScale - The nearest node's scale.
 * @param turned - Set to the turn the nearest node's instance was given, in the camera's view.
 */
function faceEachNode(
    ring: Mesh,
    view: Matrix,
    ahead: number,
    size: { radius: number; back: number },
    nearest: Vector3,
    nearestScale: number,
    turned: Quaternion,
): void {
    const { radius, back } = size;
    const forward = new Vector3(0, 0, ahead);
    const unit = seenGrowth(nearest.length(), radius * nearestScale, back * nearestScale);
    Quaternion.FromUnitVectorsToRef(forward, nearest.normalizeToNew(), turned);
    forEachDrawn(ring, view, (instance, node, middle) => {
        const distance = middle.length();
        if (middle.z * ahead <= 0) {
            return;
        }
        // applied before the billboard's turn to the camera, so a turn in the camera's view
        instance.rotationQuaternion ??= new Quaternion();
        Quaternion.FromUnitVectorsToRef(forward, middle.scaleInPlace(1 / distance), instance.rotationQuaternion);
        const scale = node.absoluteScaling.x;
        instance.scaling.setAll(seenGrowth(distance, radius * scale, back * scale) / unit);
    });
}

/**
 * The turn that carries a node's own axes into the camera's view, seen along the line to the node's middle when the
 * camera has perspective (the way its ring instance was turned to face it, {@link faceEachNode}).
 * @param world - The node's world matrix.
 * @param view - The camera's view matrix.
 * @param facing - The turn the node's ring instance was given in the camera's view, or null for no perspective.
 * @param scale - Set to the node's scale.
 * @returns The turn, with no translation.
 */
function seenFrom(world: Matrix, view: Matrix, facing: Quaternion | null, scale: Vector3): Matrix {
    const quaternion = new Quaternion();
    world.decompose(scale, quaternion);
    const toView = Matrix.FromQuaternionToRef(quaternion, new Matrix()).multiply(view);
    toView.setTranslationFromFloats(0, 0, 0);
    return facing === null
        ? toView
        : toView.multiply(Matrix.FromQuaternionToRef(Quaternion.Inverse(facing), new Matrix()));
}

/**
 * A ring's vertices, scaled along each axis and moved along z.
 * @param pieces - The ring's pieces.
 * @param depth - How deep the ring is along z.
 * @param scale - What each axis is multiplied by.
 * @param shift - How far along z it is then moved.
 * @param walls - Whether it has walls ({@link ringVertexData}).
 * @returns The vertex data.
 */
function placedRing(
    pieces: readonly RingPiece[],
    depth: number,
    scale: readonly [number, number, number],
    shift: number,
    walls = true,
): VertexData {
    const data = ringVertexData(pieces, depth, walls);
    const positions = data.positions ?? [];
    for (let i = 0; i + 2 < positions.length; i += 3) {
        positions[i] *= scale[0];
        positions[i + 1] *= scale[1];
        positions[i + 2] = positions[i + 2] * scale[2] + shift;
    }
    return data;
}

/**
 * An outline with no point twice: a solid's hull can hold one point several times a hair apart (a cone's tip), and a
 * side that short has no direction to be drawn in along.
 * @param outline - The outline.
 * @returns It without each point that is a hair from the next.
 */
function distinctPoints(outline: readonly Point2[]): Point2[] {
    const across = Math.max(...outline.map(([x, y]) => Math.hypot(x, y)), 0);
    const kept = outline.filter(
        ([x, y], i) =>
            Math.hypot(x - outline[(i + 1) % outline.length][0], y - outline[(i + 1) % outline.length][1]) >
            1e-6 * across,
    );
    return kept.length > 0 ? kept : outline.slice(0, 1);
}

/**
 * Where along the view axis a solid's overlay, underlay or drawn-over border slab is centered: just in front of the
 * solid's nearest vertex toward the camera (a border drawn over its fill's edge), one slab further (an overlay, drawn
 * over that border), or just behind its farthest (an underlay).
 * @param solid - The solid's mesh.
 * @param view - The rotation from the solid's local space into view space.
 * @param ahead - 1 when the camera looks along +z in view space, -1 along -z.
 * @param depth - The slab's depth.
 * @param halo - Which of the three, or an underlay put `behind` further from the camera (a shadow's layers).
 * @returns The slab's center depth.
 */
function haloDepth(
    solid: Mesh,
    view: Matrix,
    ahead: number,
    depth: number,
    halo: FrontOrBack | { behind: number },
): number {
    const positions = solid.getVerticesData(VertexBuffer.PositionKind) ?? [];
    const { m } = view;
    let [near, far] = [Infinity, -Infinity];
    for (let i = 0; i < positions.length; i += 3) {
        const z = positions[i] * m[2] + positions[i + 1] * m[6] + positions[i + 2] * m[10];
        near = Math.min(near, z);
        far = Math.max(far, z);
    }
    const [front, rear] = ahead > 0 ? [near, far] : [far, near];
    const out = depth * 0.01 + depth / 2;
    if (halo === "middle") {
        return (front + rear) / 2 + ahead * out;
    }

    if (halo === "underlay" || typeof halo === "object") {
        return rear + ahead * (out + (typeof halo === "object" ? halo.behind : 0));
    }

    // an overlay clears a border slab (no deeper than it) drawn over the fill
    return front - ahead * (halo === "overlay" ? out + depth * 1.02 : out);
}

/**
 * Where a solid's ring is moved off it in a 3D view: in front of it, over its fill's edge, behind it, or just behind
 * its middle (a ring outside its outline, `node.outerBorder*`: an arrowhead ending at the outline is drawn over it,
 * as over the selection halo it replaced, issue #10126).
 */
type FrontOrBack = "underlay" | "overlay" | "border" | "middle";

/**
 * Move a node mesh's geometry back so its front face sits `-zIndex` steps behind the plane every
 * edge and every node at `zIndex` 0 is drawn on (both views look along +z). Its position stays the
 * node's own, so edges, picking and the layout see no difference; only the depth test does. In a
 * 3D view only a flat shape moves: a group from a file drawn flat around its members at their own
 * depth would otherwise be thicker than they are and hide them, while moving a solid back by its
 * depth would shift it visibly. A node at 0 or with no `zIndex` is left exactly as it was.
 * @param mesh - The source mesh, before any instance is made of it.
 * @param shape - The node's shape block.
 * @param is2D - Whether the graph is drawn in 2D.
 */
function placeByZIndex(mesh: Mesh, shape: NodeStyleConfig["shape"], is2D: boolean): void {
    // `node.onTop`: drawn after the graph with the depth cleared, so no edge or other node covers it in any view.
    if (shape?.onTop === true) {
        mesh.renderingGroupId = ON_TOP_RENDERING_GROUP;
    }

    const zIndex = shape?.zIndex ?? 0;
    if (zIndex >= 0) {
        if (is2D) {
            placeByDrawOrder(mesh, shape?.drawOrder);
        }

        return;
    }

    mesh.refreshBoundingInfo();
    if (!is2D) {
        const { extendSize } = mesh.getBoundingInfo().boundingBox;
        // a flat shape is THIN_DEPTH_RATIO of its smaller side deep; twice that leaves room for rounding
        if (extendSize.z > 2 * THIN_DEPTH_RATIO * Math.min(extendSize.x, extendSize.y)) {
            return;
        }
    }

    const front = mesh.getBoundingInfo().boundingBox.minimum.z;
    mesh.bakeTransformIntoVertices(Matrix.Translation(0, 0, -zIndex * Z_INDEX_STEP - front));
    mesh.refreshBoundingInfo();
}

/**
 * How far apart along the 2D camera's view the front faces of two neighboring `drawOrder`
 * levels are drawn: about ten times the depth buffer's resolution at the 2D camera's range, so
 * the 101 levels together stay well under a unit deep.
 */
const DRAW_ORDER_STEP = Z_INDEX_STEP / 8;

/**
 * In a 2D view, flatten the camera-facing half of a node mesh onto one plane `drawOrder + 1`
 * steps in front of the plane the edges are drawn on, leaving the other half where it is.
 *
 * WHY FLAT. A node drawn in 2D can still be a solid (the default sphere), and two solids that
 * overlap cut through each other: each shows where its own surface is nearer, so neither is on
 * top, and a large node pokes through a small one in front of it. A flat face per order level
 * means that wherever two ordered nodes overlap, the higher order is nearer everywhere. The
 * vertices keep their normals, so the shading seen head-on is unchanged, and the half behind the
 * edges' plane keeps the outline an edge's end is found on. No `drawOrder` leaves the mesh exactly
 * as it was.
 * @param mesh - The source mesh, before any instance is made of it.
 * @param drawOrder - The node's draw order, 0 to 100.
 */
function placeByDrawOrder(mesh: Mesh, drawOrder: number | undefined): void {
    const positions = drawOrder === undefined ? null : mesh.getVerticesData(VertexBuffer.PositionKind);
    if (drawOrder === undefined || positions === null) {
        return;
    }

    const front = -(drawOrder + 1) * DRAW_ORDER_STEP;
    for (let z = 2; z < positions.length; z += 3) {
        if (positions[z] < 0) {
            positions[z] = front;
        }
    }

    mesh.setVerticesData(VertexBuffer.PositionKind, positions);
    mesh.refreshBoundingInfo();
}

/**
 * Makes a plate (an underlay, overlay or shadow layer) unpickable, and turns it to face the camera when it is drawn flat
 * in a 3D scene.
 * @param instance - The plate's instance
 * @param faceCamera - Whether the plate turns to face the camera
 * @returns The same instance
 */
function settlePlate(instance: InstancedMesh, faceCamera: boolean): InstancedMesh {
    instance.sourceMesh.isPickable = false;
    instance.isPickable = false;
    if (faceCamera) {
        instance.billboardMode = TransformNode.BILLBOARDMODE_ALL;
    }

    return instance;
}

/** How finely a round shape is tessellated: the shape's own mesh, the low-detail one, or a count. */
type MeshDetail = NonNullable<NonNullable<NodeStyleConfig["shape"]>["detail"]>;

type ShapeCreator = (size: number, scene?: Scene, detail?: MeshDetail) => Mesh;

/** How many segments "low" draws around a round shape that is not a sphere. */
const LOW_DETAIL_SEGMENTS = 8;

/**
 * The segment count a detail asks for, or undefined for the shape's own.
 * @param detail - The node's `shape.detail`.
 * @param low - The count "low" stands for.
 * @returns The count, or undefined for "full" or unset.
 */
function segmentsOf(detail: MeshDetail | undefined, low = LOW_DETAIL_SEGMENTS): number | undefined {
    if (detail === "low") {
        return low;
    }

    return typeof detail === "number" ? detail : undefined;
}

/**
 * Width and height in pixels of the square canvas a gradient ramp is painted into.
 *
 * Square rather than a 1-pixel strip because a strip cannot carry a vertical ramp -- see
 * `NodeMesh.createGradientTexture`. 128 costs roughly 64 KB of GPU memory per distinct gradient
 * and is ample for a node-sized mesh; raising it multiplies the ceiling described on
 * MAX_GRADIENT_TEXTURES_PER_SCENE by the square of the change.
 */
const GRADIENT_TEXTURE_SIZE = 128;

/** The smallest size a node mesh is built at; a size of 0 draws this, never hidden. */
const MIN_NODE_SIZE = 1e-3;

/**
 * Hard ceiling on how many distinct gradient ramps may be allocated for one scene.
 *
 * This is the guard against the calculated-style hazard documented on
 * `NodeMesh.getGradientTexture`: a `calculatedStyle` expression produces a distinct style value,
 * and therefore a distinct material, per node, so a gradient computed per node would otherwise
 * allocate a texture per node. At 32 the worst case is about 2 MB, which is affordable; past the
 * ceiling the material falls back to the gradient's first stop as a flat color rather than
 * allocating without bound. It counts gradients some material still draws: a texture is disposed
 * and its slot freed when the last material using it is disposed.
 */
const MAX_GRADIENT_TEXTURES_PER_SCENE = 32;

/**
 * Gradient ramps interned per scene, keyed by the gradient VALUE rather than by style id.
 *
 * A WeakMap so the whole table is collected with the scene it belongs to -- textures never leak
 * between scenes, and a test that builds and drops a scene leaves nothing behind. `users` counts
 * the live materials drawing the texture.
 */
const gradientTextureCache = new WeakMap<Scene, Map<string, { texture: DynamicTexture; users: number }>>();

/** A gradient color with an alpha under full: `#rgba` or `#rrggbbaa`. */
const SEE_THROUGH = /^#(?:[0-9a-f]{3}[0-9a-e]|[0-9a-f]{6}(?!ff)[0-9a-f]{2})$/i;

interface ColorObject {
    colorType: string;
    value?: string;
    colors?: string[];
    stops?: number[];
    direction?: number;
    centerX?: number;
    centerY?: number;
    radius?: number;
    opacity?: number;
}

/**
 * A gradient color normalized out of the `AdvancedColorStyle` discriminated union.
 *
 * `radial` distinguishes the two gradient members of that union. `direction` is meaningless for
 * the radial form and is pinned to 0 there so the cache key below stays canonical -- two radial
 * gradients that differ only in a stray direction must not intern as two textures.
 */
interface GradientColor {
    radial: boolean;
    colors: string[];
    /** Where each color sits, one per color; undefined, evenly spaced. */
    stops: number[] | undefined;
    direction: number;
    /** A radial gradient's middle, as fractions of the node's box (0.5, 0.5 is its middle), and its reach in halves of the node's side. */
    circle: { x: number; y: number; r: number };
}

/**
 * Whether a mesh is one of a model template's groups.
 * @param mesh - The mesh.
 * @returns True for a group.
 */
function isModelGroup(mesh: AbstractMesh): boolean {
    return (
        mesh instanceof Mesh &&
        (mesh.metadata as { graphtyModelGroup?: string } | null)?.graphtyModelGroup !== undefined
    );
}

/**
 * The mesh an instance draws, or the mesh itself.
 * @param mesh - The mesh.
 * @returns Its source.
 */
function sourceOf(mesh: AbstractMesh): AbstractMesh {
    return (mesh as { sourceMesh?: Mesh }).sourceMesh ?? mesh;
}

/**
 * Factory class for creating node meshes with various shapes
 *
 * Supports multiple 3D shapes including primitives (box, sphere, cylinder),
 * polyhedra (tetrahedron, octahedron, etc.), and custom shapes. Handles
 * material creation, caching, and 2D/3D rendering modes.
 */
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- Static factory class for node mesh creation
export class NodeMesh {
    // Shared with every other copy of graphty-element on the page, so a shape registered through
    // one reaches them all; each copy still builds its own built-ins with its own Babylon.js.
    /** A solid's drawn width, height and depth at size 1 when it keeps its own proportions, by shape type and detail. */
    private static readonly ownExtents = new Map<string, { x: number; y: number; z: number }>();

    private static readonly shapeCreators = new SharedImplementationMap<ShapeCreator>("shape");

    static {
        // Every creator passes the scene on. Without it Babylon builds the mesh in the scene created
        // last on the page, so with several graphs every graph's mesh lands in one of them (#2257).
        NodeMesh.registerShapeCreator("box", (size, scene) => NodeMesh.createBox(size, scene));
        NodeMesh.registerShapeCreator("sphere", (size, scene, detail) => NodeMesh.createSphere(size, scene, detail));
        NodeMesh.registerShapeCreator("cylinder", (size, scene, detail) =>
            NodeMesh.createCylinder(size, scene, detail),
        );
        NodeMesh.registerShapeCreator("cone", (size, scene, detail) => NodeMesh.createCone(size, scene, detail));
        NodeMesh.registerShapeCreator("capsule", (size, scene, detail) => NodeMesh.createCapsule(size, scene, detail));
        NodeMesh.registerShapeCreator("torus", (size, scene, detail) => NodeMesh.createTorus(size, scene, detail));
        NodeMesh.registerShapeCreator("torus-knot", (size, scene, detail) =>
            NodeMesh.createTorusKnot(size, scene, detail),
        );

        NodeMesh.registerShapeCreator("tetrahedron", (size, scene) =>
            NodeMesh.createPolyhedron(PolyhedronType.TETRAHEDRON, size, scene),
        );
        NodeMesh.registerShapeCreator("octahedron", (size, scene) =>
            NodeMesh.createPolyhedron(PolyhedronType.OCTAHEDRON, size, scene),
        );
        NodeMesh.registerShapeCreator("dodecahedron", (size, scene) =>
            NodeMesh.createPolyhedron(PolyhedronType.DODECAHEDRON, size, scene),
        );
        NodeMesh.registerShapeCreator("icosahedron", (size, scene) =>
            NodeMesh.createPolyhedron(PolyhedronType.ICOSAHEDRON, size, scene),
        );
        NodeMesh.registerShapeCreator("rhombicuboctahedron", (size, scene) =>
            NodeMesh.createPolyhedron(PolyhedronType.RHOMBICUBOCTAHEDRON, size, scene),
        );
        NodeMesh.registerShapeCreator("triangular-prism", (size, scene) =>
            NodeMesh.createPolyhedron(PolyhedronType.TRIANGULAR_PRISM, size, scene),
        );
        NodeMesh.registerShapeCreator("pentagonal-prism", (size, scene) =>
            NodeMesh.createPolyhedron(PolyhedronType.PENTAGONAL_PRISM, size, scene),
        );
        NodeMesh.registerShapeCreator("hexagonal-prism", (size, scene) =>
            NodeMesh.createPolyhedron(PolyhedronType.HEXAGONAL_PRISM, size, scene),
        );
        NodeMesh.registerShapeCreator("square-pyramid", (size, scene) =>
            NodeMesh.createPolyhedron(PolyhedronType.SQUARE_PYRAMID, size, scene),
        );
        NodeMesh.registerShapeCreator("pentagonal-pyramid", (size, scene) =>
            NodeMesh.createPolyhedron(PolyhedronType.PENTAGONAL_PYRAMID, size, scene),
        );
        NodeMesh.registerShapeCreator("triangular-dipyramid", (size, scene) =>
            NodeMesh.createPolyhedron(PolyhedronType.TRIANGULAR_DIPYRAMID, size, scene),
        );
        NodeMesh.registerShapeCreator("pentagonal-dipyramid", (size, scene) =>
            NodeMesh.createPolyhedron(PolyhedronType.PENTAGONAL_DIPYRAMID, size, scene),
        );
        NodeMesh.registerShapeCreator("elongated-square-dipyramid", (size, scene) =>
            NodeMesh.createPolyhedron(PolyhedronType.ELONGATED_SQUARE_DIPYRAMID, size, scene),
        );
        NodeMesh.registerShapeCreator("elongated-pentagonal-dipyramid", (size, scene) =>
            NodeMesh.createPolyhedron(PolyhedronType.ELONGATED_PENTAGONAL_DIPYRAMID, size, scene),
        );
        NodeMesh.registerShapeCreator("elongated-pentagonal-cupola", (size, scene) =>
            NodeMesh.createPolyhedron(PolyhedronType.ELONGATED_PENTAGONAL_CUPOLA, size, scene),
        );

        NodeMesh.registerShapeCreator("goldberg", (size, scene) => NodeMesh.createGoldberg(size, scene));
        NodeMesh.registerShapeCreator("icosphere", (size, scene, detail) =>
            NodeMesh.createIcoSphere(size, scene, detail),
        );
        NodeMesh.registerShapeCreator("geodesic", (size, scene) => NodeMesh.createGeodesic(size, scene));

        // Also register underscore versions for backward compatibility
        NodeMesh.registerShapeCreator("triangular_prism", (size, scene) =>
            NodeMesh.createPolyhedron(PolyhedronType.TRIANGULAR_PRISM, size, scene),
        );
        NodeMesh.registerShapeCreator("pentagonal_prism", (size, scene) =>
            NodeMesh.createPolyhedron(PolyhedronType.PENTAGONAL_PRISM, size, scene),
        );
        NodeMesh.registerShapeCreator("hexagonal_prism", (size, scene) =>
            NodeMesh.createPolyhedron(PolyhedronType.HEXAGONAL_PRISM, size, scene),
        );
        NodeMesh.registerShapeCreator("square_pyramid", (size, scene) =>
            NodeMesh.createPolyhedron(PolyhedronType.SQUARE_PYRAMID, size, scene),
        );
        NodeMesh.registerShapeCreator("pentagonal_pyramid", (size, scene) =>
            NodeMesh.createPolyhedron(PolyhedronType.PENTAGONAL_PYRAMID, size, scene),
        );
        NodeMesh.registerShapeCreator("triangular_dipyramid", (size, scene) =>
            NodeMesh.createPolyhedron(PolyhedronType.TRIANGULAR_DIPYRAMID, size, scene),
        );
        NodeMesh.registerShapeCreator("pentagonal_dipyramid", (size, scene) =>
            NodeMesh.createPolyhedron(PolyhedronType.PENTAGONAL_DIPYRAMID, size, scene),
        );
        NodeMesh.registerShapeCreator("elongated_square_dipyramid", (size, scene) =>
            NodeMesh.createPolyhedron(PolyhedronType.ELONGATED_SQUARE_DIPYRAMID, size, scene),
        );
        NodeMesh.registerShapeCreator("elongated_pentagonal_dipyramid", (size, scene) =>
            NodeMesh.createPolyhedron(PolyhedronType.ELONGATED_PENTAGONAL_DIPYRAMID, size, scene),
        );
        NodeMesh.registerShapeCreator("elongated_pentagonal_cupola", (size, scene) =>
            NodeMesh.createPolyhedron(PolyhedronType.ELONGATED_PENTAGONAL_CUPOLA, size, scene),
        );
    }

    /**
     * Create a node mesh with caching
     * @param cache - Mesh cache for reusing geometry
     * @param options - Node mesh options including styleId and size
     * @param createOptions - Creation options for shape, texture, and effects
     * @param scene - Babylon.js scene
     * @returns Created or cached node mesh
     */
    static create(
        cache: MeshCache,
        options: NodeMeshOptions,
        createOptions: NodeMeshCreateOptions,
        scene?: Scene,
    ): AbstractMesh {
        return cache.get(this.cacheKeyOf(options), () => this.createSource(options, createOptions, scene));
    }

    /**
     * Draw an instance {@link NodeMesh.create} built from the source it would build now, as a new
     * instance of it starts: the 2D/3D switch keeps every node's instance (`keepNodeMeshForDimension`)
     * rather than dispose it and build another. Only the instance's own transform and buffers are
     * reset; the caller builds everything that hangs from it again.
     * @param instance - The instance, off every source.
     * @param cache - As for {@link NodeMesh.create}.
     * @param options - As for {@link NodeMesh.create}.
     * @param createOptions - As for {@link NodeMesh.create}.
     * @param scene - As for {@link NodeMesh.create}.
     * @returns The instance.
     */
    static reuse(
        instance: InstancedMesh,
        cache: MeshCache,
        options: NodeMeshOptions,
        createOptions: NodeMeshCreateOptions,
        scene?: Scene,
    ): InstancedMesh {
        const name = this.cacheKeyOf(options);
        const source = cache.sourceFor(name, () => this.createSource(options, createOptions, scene));
        instance.name = name;
        // What Babylon's constructor and instance factory take from the source.
        instance.position.copyFrom(source.position);
        instance.rotation.copyFrom(source.rotation);
        instance.scaling.copyFrom(source.scaling);
        instance.rotationQuaternion = source.rotationQuaternion?.clone() ?? null;
        instance.infiniteDistance = source.infiniteDistance;
        instance.setPivotMatrix(source.getPivotMatrix());
        if (source.instancedBuffers) {
            instance.instancedBuffers = { ...source.instancedBuffers };
        }

        moveInstance(instance, source);
        return instance;
    }

    /**
     * The source mesh {@link NodeMesh.create} instances, with no instance of it: what a row with
     * no `Node` is drawn from by its batch.
     * @param cache - The mesh cache.
     * @param options - As for {@link NodeMesh.create}.
     * @param createOptions - As for {@link NodeMesh.create}.
     * @param scene - The scene.
     * @returns The source mesh.
     */
    static source(
        cache: MeshCache,
        options: NodeMeshOptions,
        createOptions: NodeMeshCreateOptions,
        scene?: Scene,
    ): Mesh {
        return cache.sourceFor(this.cacheKeyOf(options), () => this.createSource(options, createOptions, scene));
    }

    /**
     * The cache key of a node's source mesh.
     * @param options - Its style id and view.
     * @returns The key.
     */
    private static cacheKeyOf(options: NodeMeshOptions): string {
        return `node-style-${options.styleId}-${options.is2D ? "2d" : "3d"}`;
    }

    /**
     * Build a node's source mesh and its material.
     * @param options - As for {@link NodeMesh.create}.
     * @param createOptions - As for {@link NodeMesh.create}.
     * @param scene - The scene.
     * @returns The mesh.
     */
    private static createSource(options: NodeMeshOptions, createOptions: NodeMeshCreateOptions, scene?: Scene): Mesh {
        const mesh = this.createMeshWithoutCache(options, createOptions, scene);
        placeByZIndex(mesh, createOptions.shape, options.is2D);
        // The file's draw order, which the row scan reads off a row's source to honor it in 3D (PickService).
        if (createOptions.shape?.drawOrder !== undefined) {
            mesh.metadata = { drawOrder: createOptions.shape.drawOrder };
        }

        // `node.flat`: one normal per triangle, so every face is lit as one plane and a sphere
        // reads as a faceted ball. Done on the SOURCE mesh before the cache instances it, so
        // every node sharing this style id shares the faceted geometry; `node.flat` is a mesh
        // column in the style interner, so flat and smooth nodes never share a source mesh.
        // An unindexed mesh (only a registered shape can be one) has no faces to split.
        if (createOptions.effect?.flatShaded && !mesh.isUnIndexed && mesh.getTotalIndices() > 0) {
            mesh.convertToFlatShadedMesh();
        }

        const material = this.createMaterial(createOptions, options.is2D, scene);
        mesh.material = material;
        if (isNodeMaterial(material)) {
            outlineNodeMesh(mesh, sceneLighting(scene));
        }

        if (
            createOptions.texture?.color &&
            typeof createOptions.texture.color === "object" &&
            "opacity" in createOptions.texture.color
        ) {
            mesh.visibility = styleOpacity(createOptions.texture);
        }

        const { picture, ...look } = createOptions;
        mesh.alphaIndex =
            NODE_BODY_ALPHA_INDEX + lookPlace(mesh, JSON.stringify([options.is2D, picture?.name ?? null, look]));
        return mesh;
    }

    /**
     * Draw one node as a model: an instance of the template's first group, which is what the
     * node's position, picking, labels and visibility act on, with one instance of every other
     * group as its children. It is picked by the whole model's bounding box, never by its
     * triangles. Scaled so the model's largest extent is the extent a built-in shape of the same
     * `size` and `sizeMode` is drawn at; `modelFit: "stretch"` fills width, height and depth
     * separately.
     * @param template - The model's template.
     * @param shape - The node's shape block.
     * @param name - A name for the instances.
     * @returns The node's mesh.
     */
    static createModelInstance(template: ModelTemplate, shape: NodeStyleConfig["shape"], name: string): InstancedMesh {
        const [first, ...rest] = template.groups;
        const root = modelInstance(first, name);
        root.isPickable = true;
        root.instancedBuffers.color = new Color4(1, 1, 1, 1);
        // The box only: a pointer move tests no model triangle (design section 3.8).
        const intersects = root.intersects.bind(root);
        root.intersects = (ray, fastCheck, trianglePredicate, _onlyBoundingInfo, worldToUse, skipBoundingInfo) =>
            intersects(ray, fastCheck, trianglePredicate, true, worldToUse, skipBoundingInfo);
        for (const group of rest) {
            const part = modelInstance(group, `${name}-part`);
            part.parent = root;
            part.isPickable = false;
            part.instancedBuffers.color = new Color4(1, 1, 1, 1);
        }

        root.scaling.set(...this.modelScaling(shape));

        return root;
    }

    /**
     * The scale a model node is built at ({@link NodeMesh.createModelInstance}): its largest extent the extent a
     * built-in shape of the same `size` and `sizeMode` is drawn at, or under `modelFit: "stretch"` its width, height
     * and depth.
     * @param shape - The node's shape block.
     * @returns The scale on x, y and z.
     */
    private static modelScaling(shape: NodeStyleConfig["shape"]): [number, number, number] {
        const perSize = this.extentPerSize(shape);
        const size = Math.max(shape?.size ?? 1, MIN_NODE_SIZE);
        if (shape?.modelFit !== "stretch") {
            return [size * perSize, size * perSize, size * perSize];
        }

        const axis = (value: number | undefined): number => Math.max(value ?? size, MIN_NODE_SIZE) * perSize;
        return [axis(shape.width), axis(shape.height), axis(shape.depth)];
    }

    /**
     * The scale a plate (an underlay, overlay or shadow) is built at and scaled back from: a model's
     * ({@link modelScaling}), since a model is drawn scaled from its own unit box and its plate with it, so the plate's
     * padding, offset and depth are laid out in world units (issue #10685); 1 for any other node.
     * @param shape - The node's shape block.
     * @param fill - The node's own mesh.
     * @returns The scale on x, y and z.
     */
    private static plateUnit(shape: NodeStyleConfig["shape"], fill: AbstractMesh): [number, number, number] {
        return this.modelGroups(fill) === null ? [1, 1, 1] : this.modelScaling(shape);
    }

    /**
     * A ring's cache key: its kind, the node's style and view, and for a model node its first group, so a node of
     * one style drawn as its shape while its model loads, then as the model, gets a ring round each rather than the
     * shape's round the model.
     * A solid in a 3D view also gets a ring of its own per node ({@link ownRingSuffix}), unless `perNode` is false
     * (a plate of its own flat shape, the same round every node).
     * @param kind - The ring's kind ("node-border", "node-outer-border", "node-underlay", "node-shadow-0").
     * @param options - The node's mesh options.
     * @param shape - The node's shape block.
     * @param fill - The node's own mesh.
     * @param perNode - Whether a solid in a 3D view gets a ring of its own per node.
     * @returns The key.
     */
    private static ringKey(
        kind: string,
        options: NodeMeshOptions,
        shape: NodeStyleConfig["shape"],
        fill: AbstractMesh,
        perNode = true,
    ): string {
        const own = perNode ? ownRingSuffix(shape, options.is2D, fill) : "";
        return `${kind}-${options.styleId}-${options.is2D ? "2d" : "3d"}${this.modelKey(fill)}${own}`;
    }

    /**
     * What a cache key of a mesh built round a node's own mesh adds for a model node: its first group, so what is
     * built round the shape drawn while the model loads is not reused round the model ("" for any other node).
     * @param fill - The node's own mesh.
     * @returns The suffix.
     */
    static modelKey(fill: AbstractMesh): string {
        const groups = this.modelGroups(fill);
        return groups === null ? "" : `-model-${String(groups[0].uniqueId)}`;
    }

    /**
     * A model node's groups: the source meshes of its own instance and of every part instanced under it, which
     * together draw the model (issue #10376: a ring round the first alone missed the model's other parts). Null
     * for any other node.
     * @param fill - The node's own mesh.
     * @returns The groups, or null.
     */
    private static modelGroups(fill: AbstractMesh): Mesh[] | null {
        return this.modelParts(fill)?.map((part) => sourceOf(part) as Mesh) ?? null;
    }

    /**
     * A model node's drawn parts: its own instance and the instance of every other group under it, which together
     * draw the model (a car's body, wheels and glass). Null for any other node.
     * @param fill - The node's own mesh.
     * @returns The parts, the node's own mesh first, or null.
     * @internal
     */
    static modelParts(fill: AbstractMesh): AbstractMesh[] | null {
        if (!isModelGroup(sourceOf(fill))) {
            return null;
        }

        return [fill, ...fill.getChildMeshes(true).filter((child) => isModelGroup(sourceOf(child)))];
    }

    /**
     * A node's mesh at its plain outline, as {@link NodeMesh.create} builds its geometry with no border: what its
     * halo is grown from, so a border drawn inside the outline does not draw the halo in with the fill.
     * @param options - As for {@link NodeMesh.create}.
     * @param shape - The node's shape block.
     * @param scene - Babylon.js scene.
     * @returns The mesh, with no material, for the caller to dispose.
     */
    static createPlain(options: NodeMeshOptions, shape: NonNullable<NodeStyleConfig["shape"]>, scene?: Scene): Mesh {
        const mesh = this.createMeshWithoutCache(options, { shape }, scene);
        placeByZIndex(mesh, shape, options.is2D);
        return mesh;
    }

    /**
     * Create a node mesh without using cache
     * @param options - Node mesh options including styleId and size
     * @param createOptions - Creation options for shape, texture, and effects
     * @param scene - Babylon.js scene
     * @returns Created node mesh
     */
    static createMeshWithoutCache(options: NodeMeshOptions, createOptions: NodeMeshCreateOptions, scene?: Scene): Mesh {
        if (!createOptions.shape?.type) {
            throw new TypeError("shape with type required to create mesh");
        }

        if (isFlatShape(createOptions.shape.type)) {
            const size = Math.max(createOptions.shape.size ?? options.size, MIN_NODE_SIZE);
            const extents = this.extentsOf(createOptions.shape, size);
            const { inset } = this.borderFit(createOptions.shape, createOptions.border, extents);

            return this.createFlatShape(
                createOptions.shape,
                this.fillExtents(extents, inset),
                scene,
                inset > 0 ? this.fillOutline(createOptions.shape, extents, inset) : undefined,
            );
        }

        const creator = this.shapeCreators.get(createOptions.shape.type);
        if (!creator) {
            throw new TypeError(`unknown shape: ${createOptions.shape.type}`);
        }

        // Babylon's MeshBuilder reads a size of 0 as "not set" and draws a 1-unit mesh, so a node
        // of size 0 used to draw larger than a node of size 0.01. Flooring here keeps size 0 the
        // smallest visible node for every shape creator, built-in or registered (#117).
        const size = Math.max(createOptions.shape.size ?? options.size, MIN_NODE_SIZE);
        const sized = this.extentsOf(createOptions.shape, size);
        const { inset } = this.borderFit(createOptions.shape, createOptions.border, sized);
        const mesh = creator(size, scene, createOptions.shape.detail);
        // a fitted solid is fitted to its plain extents first and drawn in from there: fitting it to the extents less
        // the inset drew a wide cone's or tetrahedron's slanted sides in by less, under the ring (#10500)
        if (this.isFitted(createOptions.shape)) {
            fitNodeMesh(mesh, sized);
            if (createOptions.shape.sizeMode === "diameter" && !this.hasExplicitExtent(createOptions.shape)) {
                NodeMesh.scaleToExtent(mesh, sized.across);
            }
        }
        if (options.is2D) {
            // seen only along z, the solid, fitted or at its own proportions, is drawn in to exactly the edge its ring
            // starts from (#10438): shrinking a fitted one on each axis brought a wide cone's or tetrahedron's slanted
            // sides in by less, under the ring. It is drawn in along z too, unless the node names its depth: kept at
            // its full depth, a cylinder drawn in by most of its width was a sliver ten times as deep as wide, its
            // ridge so steep in depth that the renderer drew it through the overlay just in front of it.
            NodeMesh.insetFill(mesh, inset);
            if (sized.z === undefined) {
                NodeMesh.shrinkDepth(mesh, inset);
            }
            return mesh;
        }

        // in 3D the solid keeps its plain size under a border centered on or inside its outline, and the ring is drawn
        // over its fill's edge, as an inside stroke is drawn over a fill: one solid shrunk to sit inside the ring
        // matches the ring only from some angles, a cone's or a dipyramid's slanted sides from none (#10438, #10500)
        if (inset > 0) {
            this.plainOf.set(mesh, "drawn-over");
        }
        return mesh;
    }

    /**
     * How big a node is drawn along each axis, in world units.
     * @param shape - The node's shape block.
     * @param size - Its size, already floored.
     * @returns The extents to fit its mesh to. A flat shape, or any shape with `planar` set, is
     *   thin along z in every view: a plaque, so its border is a ring on its faces rather than a
     *   wall around a slab.
     */
    static extentsOf(shape: NonNullable<NodeStyleConfig["shape"]>, size: number): NodeExtents {
        const perSize = this.extentPerSize(shape);
        const world = (value: number | undefined): number | undefined =>
            value === undefined ? undefined : Math.max(value, MIN_NODE_SIZE) * perSize;
        const across = size * perSize;
        const x = world(shape.width);
        const y = world(shape.height);
        const thin = shape.planar === true || isFlatShape(shape.type ?? "");
        const z = world(shape.depth) ?? (thin ? THIN_DEPTH_RATIO * Math.min(x ?? across, y ?? across) : undefined);

        return { across, x, y, z };
    }

    /**
     * Shrink a solid fill at its own proportions by an inset on every side: its widest extent across the view less
     * twice the inset, as {@link borderFit} brings a fitted fill in.
     * @param mesh - The fill, at its own size.
     * @param inset - How far in its edge comes.
     */
    private static shrinkBy(mesh: Mesh, inset: number): void {
        mesh.refreshBoundingInfo();
        const { extendSize } = mesh.getBoundingInfo().boundingBox;
        const across = 2 * Math.max(extendSize.x, extendSize.y);
        if (across <= 0) {
            return;
        }

        const k = Math.max(across - 2 * inset, MIN_NODE_SIZE) / across;
        mesh.bakeTransformIntoVertices(Matrix.Scaling(k, k, k));
        mesh.refreshBoundingInfo();
    }

    /**
     * How a border's position fits it to the node's size: how far the fill is drawn in from the
     * size on every side, and how wide the ring outside the fill is, both in world units. Outside
     * (the default), the fill is the size and the ring is the border's width. Centered, the fill
     * comes in by half the width, and the ring reaches half the width past the size (on a node narrower than the
     * width, the fill is a point and the ring is narrower than the width). Inside, by the whole width, so the ring's
     * outer edge is the size;
     * a node no larger than twice its border is all ring, drawn half as wide as the node. A border
     * of opacity 0 is not drawn; the fill reaches the middle of the ring it would be.
     * @param shape - The node's shape block.
     * @param border - The node's border block.
     * @param extents - The node's extents at its size.
     * @returns The inset and the ring's width.
     * @internal
     */
    static borderFit(
        shape: NodeStyleConfig["shape"],
        border: NodeStyleConfig["border"],
        extents: NodeExtents,
    ): { inset: number; ring: number } {
        const width = (border?.width ?? 0) * this.extentPerSize(shape);
        const position = border?.position ?? "outside";
        if (width <= 0 || position === "outside") {
            return { inset: 0, ring: width };
        }

        const half = Math.min(extents.x ?? extents.across, extents.y ?? extents.across) / 2;
        const ring = position === "inside" ? Math.min(width, half) : width;
        // A stroke paints over the fill out to its middle. Under a border that is seen, graphty stops the fill at the
        // ring; under one of opacity 0 nothing covers that inner half, so the fill reaches the ring's middle, as
        // Cytoscape desktop draws a transparent border inside the node's size.
        if ((border?.opacity ?? 1) <= 0) {
            return { inset: position === "inside" ? ring / 2 : 0, ring };
        }

        const inset = Math.min(position === "inside" ? ring : width / 2, half);
        // A centered stroke reaches half its width past the size, however small the node: on a node narrower than
        // the stroke the fill shrinks to a point and the ring is what is left out to that edge (Pajek's x_fact 0
        // vertex, a zero-size ellipse stroked 1 wide, is a dot 1 across)
        return { inset, ring: position === "center" ? width / 2 + inset : ring };
    }

    /**
     * {@link NodeMesh.borderFit} as the node's drawn fill sees it: how far its fill mesh is drawn in, and how far the
     * ring reaches past that mesh. A solid in 3D keeps its plain size under a centered or inside border, its ring drawn
     * over its edge, so its fill is not drawn in and the ring reaches only the border's outer edge past it.
     * @param shape - The node's shape block.
     * @param border - The node's border block.
     * @param extents - The node's extents at its size.
     * @param is2D - Whether the graph is drawn in 2D.
     * @returns The inset and the ring's reach past the fill mesh.
     * @internal
     */
    static drawnFit(
        shape: NodeStyleConfig["shape"],
        border: NodeStyleConfig["border"],
        extents: NodeExtents,
        is2D: boolean,
    ): { inset: number; ring: number } {
        const fit = this.borderFit(shape, border, extents);
        return this.drawnOver(shape, is2D) ? { inset: 0, ring: fit.ring - fit.inset } : fit;
    }

    /**
     * Whether a node's fill keeps its plain size under a centered or inside border, its ring drawn over its edge: a
     * solid (a built-in or registered shape that is not flat) in 3D.
     * @param shape - The node's shape block.
     * @param is2D - Whether the graph is drawn in 2D.
     * @returns Whether it does.
     */
    private static drawnOver(shape: NodeStyleConfig["shape"], is2D: boolean): boolean {
        const type = shape?.type;
        return !is2D && type !== undefined && !isFlatShape(type) && this.shapeCreators.get(type) !== undefined;
    }

    /**
     * A wave border's swing and period in world units (`border.waveAmplitude`, `border.wavePeriod`), or undefined
     * when it has no swing of its own and is drawn within its ring, or is no wave at all: a file's style carries its
     * program's wave settings on every border, and a solid ring that took them for a wave was drawn round the shape
     * scaled to its fill's box rather than as the band out to its own outline (#10535).
     * @param border - The node's border block.
     * @param perSize - World units per unit of border width.
     * @returns The wave, or undefined.
     * @internal
     */
    static waveOf(border: NodeStyleConfig["border"], perSize: number): WaveShape | undefined {
        // A period with no swing of its own swings a quarter of it, the ratio a swing with no period gets: drawn
        // within the ring instead, the period drew nothing.
        const amplitude = border?.waveAmplitude ?? (border?.wavePeriod ? border.wavePeriod / 4 : undefined);
        if (amplitude === undefined || (border?.style !== "zigzag" && border?.style !== "sinewave")) {
            return undefined;
        }

        const period = border?.wavePeriod || 4 * amplitude;
        return period > 0 ? { amplitude: amplitude * perSize, period: period * perSize } : undefined;
    }

    /**
     * A node's extents with its fill drawn in by an inset on every side, never below the smallest
     * size a node is drawn at.
     * @param extents - The extents at the node's size.
     * @param inset - How far in, on each side.
     * @returns The fill's extents.
     */
    private static fillExtents(extents: NodeExtents, inset: number): NodeExtents {
        if (inset <= 0) {
            return extents;
        }

        const shrink = (value: number | undefined): number | undefined =>
            value === undefined ? undefined : Math.max(value - 2 * inset, MIN_NODE_SIZE);

        return {
            ...extents,
            across: Math.max(extents.across - 2 * inset, MIN_NODE_SIZE),
            x: shrink(extents.x),
            y: shrink(extents.y),
        };
    }

    /**
     * How many world units one unit of size, width, height, depth or border width is drawn at:
     * the common node extent under "scale" and "uniform", one unit under "diameter".
     * @param shape - The node's shape block, or none.
     * @returns World units per unit of size.
     * @internal
     */
    static extentPerSize(shape: NodeStyleConfig["shape"]): number {
        return shape?.sizeMode === "diameter" ? 1 : NODE_EXTENT_PER_SIZE;
    }

    /**
     * Whether a solid node's mesh is fitted to its extents. Under the default `sizeMode: "scale"`,
     * a node that names no width, height or depth and is not `planar` keeps its shape's own
     * proportions at `size` (a sphere and a box of size 1 are 1 across, the default icosphere 1.5),
     * as it always has; `sizeMode: "diameter"` and `"uniform"` draw every shape at one extent instead.
     * @param shape - The node's shape block, or none.
     * @returns True when the mesh is scaled to the node's extents.
     * @internal
     */
    static isFitted(shape: NodeStyleConfig["shape"]): boolean {
        if (shape === undefined) {
            return false;
        }

        return (
            shape.sizeMode === "diameter" ||
            shape.sizeMode === "uniform" ||
            shape.planar === true ||
            isFlatShape(shape.type ?? "") ||
            this.hasExplicitExtent(shape)
        );
    }

    /**
     * A node's shape block with the width, height and depth it draws at when it keeps its own proportions
     * (`isFitted` false), in the units of its size: a sphere of size 6 is 6 across, so 4 units at
     * NODE_EXTENT_PER_SIZE. A node that grows to hold its label (`shape.labelFit`) grows from these, as naming
     * its size as its width and height drew it 1.5 times larger (#10703).
     * @param shape - The node's shape block, or none.
     * @param scene - A scene to build the solid in once, to read its own size.
     * @returns The shape with its extents named, or the shape itself when it is fitted or its creator is unknown.
     * @internal
     */
    static ownExtentShape(shape: NodeStyleConfig["shape"], scene: Scene): NodeStyleConfig["shape"] {
        const type = shape?.type;
        if (shape === undefined || type === undefined || this.isFitted(shape)) {
            return shape;
        }

        // keyed by detail too: a low-detail sphere is an icosahedron, 0.85 of its diameter tall (#10732)
        const cacheKey = `${type}|${String(shape.detail ?? "")}`;
        let own = this.ownExtents.get(cacheKey);
        if (own === undefined) {
            const creator = this.shapeCreators.get(type);
            if (!creator) {
                return shape;
            }

            const mesh = creator(1, scene, shape.detail);
            mesh.refreshBoundingInfo();
            const { extendSize } = mesh.getBoundingInfo().boundingBox;
            own = { x: 2 * extendSize.x, y: 2 * extendSize.y, z: 2 * extendSize.z };
            mesh.dispose();
            this.ownExtents.set(cacheKey, own);
        }

        const k = Math.max(shape.size ?? 0, MIN_NODE_SIZE) / NODE_EXTENT_PER_SIZE;
        return { ...shape, width: own.x * k, height: own.y * k, depth: own.z * k };
    }

    /**
     * Whether the node names its own width, height or depth, which then decide its extents.
     * @param shape - The node's shape block.
     * @returns True when any of the three is set.
     */
    private static hasExplicitExtent(shape: NonNullable<NodeStyleConfig["shape"]>): boolean {
        return shape.width !== undefined || shape.height !== undefined || shape.depth !== undefined;
    }

    /**
     * Build a flat shape at its final width and height, so a rounded corner stays round however
     * long and thin the node is.
     * @param shape - The node's shape block; its type is a flat shape.
     * @param extents - The node's extents.
     * @param scene - The scene.
     * @param outline - The fill's outline drawn in from the shape's own by a border's inset, or undefined for the
     *   shape's own at its extents.
     * @returns The mesh.
     */
    private static createFlatShape(
        shape: NonNullable<NodeStyleConfig["shape"]>,
        extents: NodeExtents,
        scene?: Scene,
        outline?: Point2[],
    ): Mesh {
        const type = shape.type ?? "";

        const build = type === "none" ? bodilessSlab : outlineSlab;
        const mesh = build(type, outline ?? this.flatOutline(shape, extents), extents.z ?? extents.across, scene);
        // a rounded polygon's label is placed against its sharp twin's box, the node's own width and height, as
        // Cytoscape.js places it: its rounded apex is lower than the box's top (json-cyjs-synth-nodes round-triangle)
        // the twins named in shapeOutlines' ROUNDED are node shapes too
        const sharp = sharpTwinOf(type) as NonNullable<NodeStyleConfig["shape"]>["type"];
        if (shape.stretchPoints === false) {
            // corners drawn where they say need not reach the box (yEd's star6 is 0.866 of its width): its label is
            // placed against the node's own box, as yEd places it (gml-synthetic-coverage star6 labels)
            const [w, h] = [(extents.x ?? extents.across) / 2, (extents.y ?? extents.across) / 2];
            setLabelBox(mesh, [
                [-w, -h],
                [w, h],
            ]);
        } else if ((shape.rotation ?? 0) % 360 !== 0 || sharp !== undefined) {
            setLabelBox(
                mesh,
                this.unturnedFlatOutline(sharp === undefined ? shape : { ...shape, type: sharp }, extents),
            );
        } else if (outline !== undefined) {
            // a fill drawn in from the outline on every side is off center in its own box (a triangle's sits low, round
            // its incenter): its label is placed against the shape's box at the fill's extents, centered on the node
            setLabelBox(mesh, this.flatOutline(shape, extents));
        }

        return mesh;
    }

    /**
     * Build a node's border and hand back an instance of it, or null when the node has none.
     *
     * The border is its own source mesh, cached beside the node's under the same style key, so
     * every node of one style shares one border mesh and only a node that HAS a border pays for
     * an instance. It is a ring OUTSIDE the node's outline, so it never covers the fill: the flat
     * shape's own outline, or for a solid the outline it shows a camera looking along z, turned to
     * face the camera in a 3D view.
     * @param cache - The mesh cache the node's own mesh came from.
     * @param options - The node's mesh options.
     * @param createOptions - The node's shape and border.
     * @param fill - The node's own mesh, whose outline a solid's border follows.
     * @param scene - The scene.
     * @returns The border instance, or null.
     */
    static createBorder(
        cache: MeshCache,
        options: NodeMeshOptions,
        createOptions: NodeMeshCreateOptions,
        fill: AbstractMesh,
        scene?: Scene,
    ): InstancedMesh | null {
        const ring = this.borderSourceOf(cache, options, createOptions, fill, scene);
        if (ring === null) {
            return null;
        }

        const instance = ring.source.createInstance(ring.key);
        instance.isPickable = false;

        // A solid's outline is the one it shows from the front, so in a 3D view the ring turns
        // with the camera to stay round the node; a flat shape's ring is part of its slab.
        if (!isFlatShape(createOptions.shape?.type ?? "") && !options.is2D) {
            instance.billboardMode = TransformNode.BILLBOARDMODE_ALL;
        }

        return instance;
    }

    /**
     * The source mesh a node's border is an instance of ({@link NodeMesh.createBorder}), with no instance of it: what a
     * node batch draws the border of a row with no `Node` from.
     * @param cache - The mesh cache.
     * @param options - The node's mesh options.
     * @param createOptions - The node's shape and border.
     * @param fill - The node's own mesh, or the source a row is drawn from.
     * @param scene - The scene.
     * @returns The source and its cache key, or null when the node draws no border.
     * @internal
     */
    static borderSourceOf(
        cache: MeshCache,
        options: NodeMeshOptions,
        createOptions: NodeMeshCreateOptions,
        fill: AbstractMesh,
        scene?: Scene,
    ): { source: Mesh; key: string } | null {
        const { border, shape } = createOptions;
        const opacity = border?.opacity ?? 1;

        // A node with no body (shape "none") has no outline to ring either.
        if (shape?.type === undefined || shape.type === "none") {
            return null;
        }

        const sized = this.extentsOf(shape, Math.max(shape.size ?? options.size, MIN_NODE_SIZE));
        const { inset, ring: width } = this.borderFit(shape, border, sized);
        if (width <= 0 || opacity <= 0) {
            return null;
        }

        const flat = isFlatShape(shape.type);
        // in 3D drawn over the fill's edge, in front of the solid from any angle
        const over = !flat && !options.is2D && this.plainOf.get(this.sourceOf(fill)) === "drawn-over";
        // A ring drawn over the fill must sit exactly on the outline its own node shows, a round sphere's too: one
        // ring shared by the style is built round the nearest node's, and a node seen from another direction showed
        // its fill past it. So each node gets its own.
        const key = this.ringKey("node-border", options, shape, fill) + (over ? `-node-${String(fill.uniqueId)}` : "");
        const source = cache.sourceFor(key, () => {
            const extents = this.fillExtents(sized, inset);
            const depth = flat ? (extents.z ?? extents.across) : THIN_DEPTH_RATIO * extents.across;
            const wave = NodeMesh.waveOf(border, this.extentPerSize(shape));
            const style = border?.style ?? "solid";
            // a ring round a drawn-in fill is the band from the shape's own outline drawn in by the inset (the fill's
            // edge) out to that outline (or half the width past it, centered), point for point ({@link bandRing})
            const bandOf = (full: Point2[]): RingPiece[] | null => {
                if (wave !== undefined) {
                    return null;
                }
                // where the shape comes apart drawn in (a figure's head off its neck), the drawn-in edge has a point
                // more than the outline on each side of the cut, paired with the outline's point there
                const drawnIn = insetOutline(full, inset);
                const outer = width > inset ? offsetOutline(full, width - inset) : full;
                return bandRing(
                    drawnIn.points,
                    drawnIn.from.map((i) => outer[i]),
                    style,
                    width,
                    options.dashUnit,
                );
            };
            const band = flat && inset > 0 ? bandOf(this.flatOutline(shape, sized)) : null;
            // ponytail: a stroke or a wave inside the size is still drawn round the shape scaled to the fill's box,
            // off the outline on a pointed shape; along the band's middle if one shows
            let outline = flat ? this.flatOutline(shape, extents) : this.solidOutline(fill);
            if (band !== null) {
                outline = this.fillOutline(shape, sized, inset);
            }
            // a drawn-in solid's outline is the plain solid's (solidOutline): its fill is drawn in from it as the band
            // is ({@link NodeMesh.insetFill}) in 2D, and in 3D is drawn at it, the band over its edge
            const drawnInSolid = !flat && this.plainOf.has(this.sourceOf(fill));
            const piecesOf = (round: Point2[]): RingPiece[] => {
                if (band !== null) {
                    return band;
                }
                if (!drawnInSolid) {
                    return borderRing(round, width, style, wave, options.dashUnit);
                }
                const full = distinctPoints(round);
                return (
                    bandOf(full) ??
                    borderRing(distinctPoints(insetOutline(full, inset).fill), width, style, wave, options.dashUnit)
                );
            };
            const color = border?.color ?? "#000000";

            const ring = { outline, depth, piecesOf, flat, color, opacity, over };

            return this.borderSlab("node-border", ring, shape, options, fill, scene);
        });

        placeDecoration(source, "border", [options.is2D, shape, border]);
        source.isPickable = false;
        return { source, key };
    }

    /**
     * Build a node's outer border (`outerBorder`, Cytoscape.js's outline) and hand back an instance of
     * it, or null when the node has none: a ring of its own width outside the border's outer edge, its
     * offset beyond it, cached beside the border under the node's style key and built the same way.
     * @param cache - The mesh cache the node's own mesh came from.
     * @param options - The node's mesh options.
     * @param createOptions - The node's shape, border and outer border.
     * @param fill - The node's own mesh, whose outline a solid's ring follows.
     * @param scene - The scene.
     * @returns The outer border instance, or null.
     */
    static createOuterBorder(
        cache: MeshCache,
        options: NodeMeshOptions,
        createOptions: NodeMeshCreateOptions,
        fill: AbstractMesh,
        scene?: Scene,
    ): InstancedMesh | null {
        const { border, outerBorder, shape } = createOptions;
        const perSize = this.extentPerSize(shape);
        const width = (outerBorder?.width ?? 0) * perSize;
        const opacity = outerBorder?.opacity ?? 1;
        if (shape?.type === undefined || shape.type === "none" || width <= 0 || opacity <= 0) {
            return null;
        }

        const sized = this.extentsOf(shape, Math.max(shape.size ?? options.size, MIN_NODE_SIZE));
        const { inset, ring } = this.borderFit(shape, border, sized);
        // out past the border's outer edge, wherever the border is drawn (a border at opacity 0 still takes its room)
        const gap = ring + (outerBorder?.offset ?? 0) * perSize;
        const flat = isFlatShape(shape.type);
        // One ring per style, never one per node: a batch draws the rings of rows with no `Node` from that one source,
        // each row turned and grown for its place (faceEachRow), and a `Node`'s ring must be the same one or the two
        // render paths draw different rings (issue #10617).
        // ponytail: a stretched solid's outer ring is the nearest node's outline seen from its own line of sight;
        // a ring per node, as the border gets (ownRingSuffix), if far nodes of one style show the difference.
        // the ring's look is no part of the node's style key (its channels are `content`), so it keys its own source
        const look = { ...options, styleId: `${options.styleId}|outer${JSON.stringify(outerBorder)}` };
        const instance = cache.get(this.ringKey("node-outer-border", look, shape, fill, false), () => {
            const extents = this.fillExtents(sized, inset);
            // a flat shape's ring is offset from its own outline, not from the drawn-in fill's: insetting a star by
            // more than half an arm folds the fill's outline over itself, and the ring offset from it crossed the middle
            const outline = flat ? this.flatOutline(shape, sized) : this.solidOutline(fill);
            // so is a drawn-in solid's (solidOutline)
            const drawnIn = flat || this.plainOf.has(this.sourceOf(fill)) ? inset : 0;
            const depth = flat ? (extents.z ?? extents.across) : THIN_DEPTH_RATIO * extents.across;
            // each further ring (`count`, Graphviz's peripheries) starts the offset beyond the one before
            const step = width + Math.max(0, (outerBorder?.offset ?? 0) * perSize);
            const piecesOf = (round: Point2[]): RingPiece[] =>
                Array.from({ length: Math.floor(outerBorder?.count ?? 1) }, (_, i) => {
                    // out from the fill's edge, which is `drawnIn` inside the outline
                    const at = Math.max(gap + i * step, 0) - drawnIn;
                    // offset as the main ring's edges are, its sharp corners cut square, so it starts on the ring's outer edge
                    let base = at < 0 ? insetOutline(round, -at).points : round;
                    if (at > 0) {
                        base = growOutline(round, at);
                    }
                    return borderRing(base, width, outerBorder?.style ?? "solid", undefined, options.dashUnit);
                }).flat();
            const color = outerBorder?.color ?? "#000000";
            const ring = { outline, depth, piecesOf, flat, color, opacity, middle: true };

            const mesh = this.borderSlab("node-outer-border", ring, shape, options, fill, scene);
            // a 2D ring placed by no z-index or draw order of its own is drawn just in front of the edges, under an
            // arrowhead ending at its node
            if (options.is2D && shape.onTop !== true && (shape.zIndex ?? 0) >= 0 && shape.drawOrder === undefined) {
                const front = mesh.getBoundingInfo().boundingBox.minimum.z;
                mesh.bakeTransformIntoVertices(Matrix.Translation(0, 0, -FLAT_RING_LIFT - front));
                mesh.refreshBoundingInfo();
            }

            return mesh;
        });

        placeDecoration(instance.sourceMesh, "outer-border", [options.is2D, shape, border, outerBorder]);
        return settlePlate(instance, !flat && !options.is2D);
    }

    /**
     * Build a node's underlay or overlay (Cytoscape.js `underlay-*`, `overlay-*`) and hand back an
     * instance of it, or null when the node has none: a filled shape `padding` beyond the node's box
     * on every side, drawn just behind the node's back (underlay) or just before its front (overlay),
     * cached under the node's style key as its outer border is.
     * @param cache - The mesh cache the node's own mesh came from.
     * @param options - The node's mesh options.
     * @param createOptions - The node's shape, and its border, whose inset a solid's fill is drawn in by.
     * @param plate - The underlay or overlay.
     * @param kind - Which of the two.
     * @param fill - The node's own mesh, whose outline and depth it follows.
     * @param scene - The scene.
     * @returns The instance, or null.
     */
    static createPlate(
        cache: MeshCache,
        options: NodeMeshOptions,
        createOptions: Pick<NodeMeshCreateOptions, "shape" | "border">,
        plate: NodeStyleConfig["underlay"],
        kind: "underlay" | "overlay",
        fill: AbstractMesh,
        scene?: Scene,
    ): InstancedMesh | null {
        const { shape, border } = createOptions;
        const opacity = plate?.opacity ?? 0;
        if (shape?.type === undefined || opacity <= 0) {
            return null;
        }

        const perSize = this.extentPerSize(shape);
        const pad = (plate?.padding ?? 0) * perSize;
        const sized = this.extentsOf(shape, Math.max(shape.size ?? options.size, MIN_NODE_SIZE));
        const flat = isFlatShape(shape.type);
        // a fitted solid's fill is drawn in by a centered or inside border (createMeshWithoutCache): grow its outline
        // back out to the box first; a flat shape's and a drawn-in solid's outline is already the plain one
        const reach = pad + this.grownBackInset(shape, border, sized, fill);
        // keyed by the model as a ring is (ringKey): a plate built round a node's shape while its model loads is not
        // the model's plate, whose outline and depth are the model's (issue #10784)
        const perNode = plate?.shape === undefined;
        const instance = cache.get(this.ringKey(`node-${kind}`, options, shape, fill, perNode), () => {
            // a solid shape of its own is drawn as its flat silhouette: a plate is a flat slab
            const own = plate?.shape === undefined ? undefined : flatShapeOf(plate.shape);
            const unit = this.plateUnit(shape, fill);
            const corner = plate?.cornerRadius === undefined ? undefined : plate.cornerRadius * perSize;
            let outline: Point2[];
            const ownOutline = own !== undefined;
            // drawn as a ring from the middle out, so it fills the whole shape
            const piecesOf = (round: Point2[]): RingPiece[] => [
                { inner: round.map((): Point2 => [0, 0]), outer: round, closed: true },
            ];
            if (ownOutline) {
                outline = flatShapeOutline(
                    own,
                    (sized.x ?? sized.across) + 2 * pad,
                    (sized.y ?? sized.across) + 2 * pad,
                    corner,
                );
            } else {
                const nodeOutline = flat ? this.flatOutline(shape, sized) : this.solidOutline(fill);
                outline = growOutline(scaledOutline(nodeOutline, unit), reach);
            }
            fill.computeWorldMatrix(true);
            const box = fill.getBoundingInfo().boundingBox;
            const depth = THIN_DEPTH_RATIO * Math.max(sized.across, MIN_NODE_SIZE);
            // a plate turned to the camera needs no walls (issue #10704), but a flat shape's in 3D stays in the node's
            // plane: seen near edge-on, the line of sight through the node leaves the overlay through its side, so
            // without walls the overlay vanishes there (issue #11075). An underlay or shadow keeps none: its wall
            // behind an opaque fill is #10704's dotted line, and an overlay is in front of the node everywhere.
            const walls = kind === "overlay" && flat && !options.is2D;
            const mesh = ringSlab(`node-${kind}`, piecesOf(outline), depth, scene, walls);
            // just behind the node's back, or just before its front (2D looks along +z)
            const gap = depth * 0.01;
            const [back, front] = [box.maximum.z * unit[2], box.minimum.z * unit[2]];
            placePlate(mesh, kind === "underlay" ? back + gap + depth / 2 : front - gap - depth / 2, unit);
            if (!ownOutline && !flat && !options.is2D) {
                this.followView(mesh, fill, depth, (round) => piecesOf(growOutline(round, reach)), unit, kind, true);
            }
            mesh.material = this.createBorderMaterial(plate?.color ?? "#000000", opacity, scene);
            // drawn in the fill's pass: an onTop fill's later pass, with depth cleared, painted over its own overlay
            mesh.renderingGroupId = fill.renderingGroupId;

            return mesh;
        });

        placeDecoration(instance.sourceMesh, kind, [options.is2D, shape, border, plate]);
        return settlePlate(instance, !flat && !options.is2D);
    }

    /**
     * Build a node's shadow (`shadow`, yEd's drop shadow) and hand back its instances, none when the
     * node draws no shadow: the node's outline moved `offsetX` right and `offsetY` down, behind the
     * node's back. A soft edge (`blur` above 0) is `SHADOW_LAYERS` copies of the outline grown from
     * `blur` in to `blur` out, each a share of the opacity, so where they all overlap the shadow is
     * `opacity` and it fades evenly to nothing across the edge. Each layer is cached under the node's
     * style key, as its underlay is.
     * @param cache - The mesh cache the node's own mesh came from.
     * @param options - The node's mesh options.
     * @param createOptions - The node's shape, and its border, whose inset a solid's fill is drawn in by.
     * @param shadow - The shadow.
     * @param fill - The node's own mesh, whose outline and depth it follows.
     * @param scene - The scene.
     * @returns The layers' instances, outermost first; empty for no shadow.
     */
    static createShadow(
        cache: MeshCache,
        options: NodeMeshOptions,
        createOptions: Pick<NodeMeshCreateOptions, "shape" | "border">,
        shadow: NodeStyleConfig["shadow"],
        fill: AbstractMesh,
        scene?: Scene,
    ): InstancedMesh[] {
        const { shape, border } = createOptions;
        const opacity = shadow?.opacity ?? 0;
        if (shape?.type === undefined || opacity <= 0) {
            return [];
        }

        const perSize = this.extentPerSize(shape);
        const blur = (shadow?.blur ?? 0) * perSize;
        const [dx, dy] = [(shadow?.offsetX ?? 0) * perSize, -(shadow?.offsetY ?? 0) * perSize];
        const sized = this.extentsOf(shape, Math.max(shape.size ?? options.size, MIN_NODE_SIZE));
        const flat = isFlatShape(shape.type);
        // a solid's fill is drawn in by a centered or inside border, fitted or not (createMeshWithoutCache); grow its
        // outline back out to the box first, as the halo's is (createHalo). A drawn-in solid's outline is already the
        // plain one (solidOutline): grown again, its shadow reached the inset past the node on every side
        const inset = this.grownBackInset(shape, border, sized, fill);
        const count = blur > 0 ? SHADOW_LAYERS : 1;
        // a layer drawn alone at `share` and `count` of them over one another make `opacity`
        const share = 1 - (1 - opacity) ** (1 / count);
        // a layer grown inward never passes the node's middle
        const deepest = 0.45 * Math.min(sized.x ?? sized.across, sized.y ?? sized.across);
        const instances: InstancedMesh[] = [];
        for (let layer = 0; layer < count; layer++) {
            // outermost first; layers at the middles of `count` equal steps across the edge
            const pad = count === 1 ? 0 : Math.max(blur * (1 - (2 * layer + 1) / count), -deepest);
            const key = this.ringKey(`node-shadow-${String(layer)}`, options, shape, fill);
            const instance = cache.get(key, () => {
                const unit = this.plateUnit(shape, fill);
                const nodeOutline = scaledOutline(
                    flat ? this.flatOutline(shape, sized) : this.solidOutline(fill),
                    unit,
                );
                const piecesOf = (round: Point2[]): RingPiece[] => {
                    const outline = growOutline(round, pad + inset).map(([x, y]): Point2 => [x + dx, y + dy]);
                    return [{ inner: outline.map((): Point2 => [dx, dy]), outer: outline, closed: true }];
                };
                fill.computeWorldMatrix(true);
                const box = fill.getBoundingInfo().boundingBox;
                const depth = THIN_DEPTH_RATIO * Math.max(sized.across, MIN_NODE_SIZE);
                const mesh = ringSlab("node-shadow", piecesOf(nodeOutline), depth, scene, false);
                // behind the node's back and its underlay (2D looks along +z), the outermost layer furthest
                const gap = depth * 0.01;
                const at = box.maximum.z * unit[2] + (depth + gap) * (1 + count - layer) + depth / 2;
                placePlate(mesh, at, unit);
                if (!flat && !options.is2D) {
                    // behind the solid's farthest point from wherever it is seen, as its underlay is, and as far
                    // behind that as it was placed: a thin solid seen off axis reaches back past a fixed depth and
                    // one end of the shadow was drawn over its fill (issue #10700); in the node's own units, as
                    // followView places it (a model's plate is built in world units, issue #10685)
                    const underlay = box.maximum.z * unit[2] + gap + depth / 2;
                    this.followView(mesh, fill, depth, piecesOf, unit, { behind: (at - underlay) / unit[2] }, true);
                }
                mesh.material = this.createBorderMaterial(shadow?.color ?? "#000000", share, scene);
                mesh.renderingGroupId = fill.renderingGroupId;

                return mesh;
            });
            placeDecoration(instance.sourceMesh, "shadow", [options.is2D, shape, border, shadow, layer]);
            instances.push(settlePlate(instance, !flat && !options.is2D));
        }

        return instances;
    }

    /**
     * The border of a group drawn over its members' box: a ring built at the box's own width and
     * height, so its line is the style's width however far the box is stretched. Not cached, since
     * every box has its own size; the caller gives it the cached border's material.
     * @param createOptions - The group's flat shape and border.
     * @param extents - The box's size, in the units the ring is drawn in.
     * @param extents.x - Its width.
     * @param extents.y - Its height.
     * @param extents.z - Its depth.
     * @param is2D - Whether the view is 2D.
     * @param scene - The scene.
     * @param dashUnit - The shortest one width of a patterned border is drawn, in scene units ({@link borderRing}).
     * @returns The ring, or null when the style draws no border.
     */
    static createGroupBorder(
        createOptions: NodeMeshCreateOptions,
        extents: { x: number; y: number; z: number },
        is2D: boolean,
        scene?: Scene,
        dashUnit?: number,
    ): Mesh | null {
        const { border, shape } = createOptions;
        const width = (border?.width ?? 0) * this.extentPerSize(shape);
        if (width <= 0 || shape?.type === undefined || !isFlatShape(shape.type)) {
            return null;
        }

        const outline = this.flatOutline(shape, { across: Math.max(extents.x, extents.y), ...extents });
        const mesh = ringSlab(
            "node-border",
            borderRing(outline, width, border?.style ?? "solid", undefined, dashUnit),
            extents.z,
            scene,
        );
        placeByZIndex(mesh, shape, is2D);
        mesh.isPickable = false;

        return mesh;
    }

    /**
     * The fill of a group drawn over its members' box, as a source mesh of its own: the shape built at the box's own
     * width and height, as its border is ({@link NodeMesh.createGroupBorder}), then shrunk by the stretch the group's
     * mesh is drawn under, so the stretched instance draws it at the box's size. Stretching the shared fill instead
     * stretched a rounded rectangle's corners into long ellipses (issue #8194). Drawn with the shared source's
     * material, opacity and draw settings; the caller disposes it (never its material).
     * @param from - The shared source the group's instance is drawn from now.
     * @param shape - The group's flat shape.
     * @param extents - The box's drawn size.
     * @param extents.x - Its width.
     * @param extents.y - Its height.
     * @param extents.z - Its depth.
     * @param stretch - The scaling the group's instance is drawn under.
     * @param stretch.x - Across its width.
     * @param stretch.y - Across its height.
     * @param stretch.z - Across its depth.
     * @param is2D - Whether the view is 2D.
     * @returns The source, or null for a shape that is not flat.
     */
    static createGroupFill(
        from: Mesh,
        shape: NodeStyleConfig["shape"],
        extents: { x: number; y: number; z: number },
        stretch: { x: number; y: number; z: number },
        is2D: boolean,
    ): Mesh | null {
        if (shape?.type === undefined || !isFlatShape(shape.type)) {
            return null;
        }

        const scene = from.getScene();
        const mesh = this.createFlatShape(shape, { across: Math.max(extents.x, extents.y), ...extents }, scene);
        mesh.bakeTransformIntoVertices(Matrix.Scaling(1 / stretch.x, 1 / stretch.y, 1 / stretch.z));
        // placed along z in the source's own units, as the shared source was, so it is drawn at the same depth
        placeByZIndex(mesh, shape, is2D);
        mesh.name = `${from.name}-group`;
        mesh.material = from.material;
        mesh.visibility = from.visibility;
        mesh.renderingGroupId = from.renderingGroupId;
        mesh.alphaIndex = from.alphaIndex;
        mesh.renderOutline = from.renderOutline;
        mesh.outlineWidth = from.outlineWidth;
        mesh.outlineColor = from.outlineColor;
        mesh.isPickable = from.isPickable;
        mesh.isVisible = false;
        for (const kind of Object.keys(from.instancedBuffers ?? {})) {
            mesh.registerInstancedBuffer(kind, from.getVertexBuffer(kind)?.getSize() ?? 4);
            mesh.instancedBuffers[kind] = from.instancedBuffers[kind] as unknown;
        }
        mesh.position.copyFrom(from.position);
        mesh.freezeWorldMatrix();

        return mesh;
    }

    /**
     * A hidden instance of a shared source, keeping it alive while nothing drawn instances it: the mesh cache
     * disposes a source with no instance left, and its material with it.
     * @param source - The shared source.
     * @returns The instance; dispose it to let the source go.
     */
    static keepSource(source: Mesh): InstancedMesh {
        const kept = source.createInstance(`${source.name}-kept`);
        kept.setEnabled(false);
        return kept;
    }

    /**
     * The outline a line ends on for a flat shape whose outline is neither its box nor the ellipse in it (a star, a
     * diamond, a cross, Pajek's man and woman): its fill's outline in units of its box's half size.
     * @param createOptions - The node's shape and border.
     * @param size - The node's size, when its shape gives none.
     * @param fill - The node's own mesh, whose outline a solid's face is.
     * @returns The outline, counter-clockwise, or null for a shape whose box or ellipse is its outline, or that is not
     *     flat.
     * @internal
     */
    static reachOutlineOf(createOptions: NodeMeshCreateOptions, size: number, fill: AbstractMesh): Point2[] | null {
        const { shape } = createOptions;
        const type = shape?.type;
        const outlined =
            type !== undefined &&
            isFlatShape(type) &&
            !BOX_OR_ELLIPSE.has(type) &&
            !(type === "polygon" && drawnAgainstBox(shape?.points));
        // the shape's own outline, wherever its border puts the fill: an edge stops on the node, not on its fill
        return outlined ? inUnitBox(this.faceOf({ shape }, size, fill).outline) : null;
    }

    /**
     * The outline of a node's fill as it is drawn, with the fill's width and height: what is drawn
     * over the node's face (`pie`, `stripes`, `image`) is cut to it and sized by it.
     * @param createOptions - The node's shape and border.
     * @param size - The node's size, when its shape gives none.
     * @param fill - The node's own mesh, whose outline a solid's face is.
     * @returns The outline, counter-clockwise, and the fill's width and height, in world units.
     * @internal
     */
    static faceOf(
        createOptions: NodeMeshCreateOptions,
        size: number,
        fill: AbstractMesh,
    ): { outline: Point2[]; width: number; height: number } {
        const shape = createOptions.shape ?? {};
        const sized = this.extentsOf(shape, Math.max(shape.size ?? size, MIN_NODE_SIZE));
        const { inset } = this.borderFit(shape, createOptions.border, sized);
        const extents = this.fillExtents(sized, inset);
        const width = extents.x ?? extents.across;
        const height = extents.y ?? extents.across;
        // a node with no body has its box for a face
        const flat = shape.type !== undefined && isFlatShape(shape.type);
        let outline = flat ? this.fillOutline(shape, sized, inset) : this.solidFace(fill, inset);
        if (shape.type === "none") {
            outline = flatShapeOutline("rectangle", width, height);
        }

        return { outline, width, height };
    }

    /**
     * A flat shape's fill outline: its own outline at its size, drawn in by a border's inset on every side.
     * @param shape - The node's shape block; its type is a flat shape.
     * @param sized - The node's extents at its size.
     * @param inset - How far the fill is drawn in ({@link borderFit}).
     * @returns The outline, counter-clockwise, with no point twice: the corners a rounded arc closed up into are one
     *   point, so it can be cut into triangles.
     */
    private static fillOutline(
        shape: NonNullable<NodeStyleConfig["shape"]>,
        sized: NodeExtents,
        inset: number,
    ): Point2[] {
        const outline = this.flatOutline(shape, sized);

        if (inset <= 0 || outline.length < 3) {
            return outline;
        }

        const drawn = insetOutline(outline, inset).fill;
        const same = (a: Point2, b: Point2): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9;
        const fill = drawn.filter((p, i) => !same(p, drawn[(i + 1) % drawn.length]));
        if (fill.length >= 3) {
            return fill;
        }

        // drawn in past the shape's inscribed radius there is no fill left, but a mesh with no vertices has no
        // sub-meshes and an inside-out box, which placing, readiness, framing and labels all trip on: the fill is
        // the outline shrunk to a point-sized node about its box's center instead (issue #10674)
        const xs = outline.map(([x]) => x);
        const ys = outline.map(([, y]) => y);
        const [cx, cy] = [(Math.max(...xs) + Math.min(...xs)) / 2, (Math.max(...ys) + Math.min(...ys)) / 2];
        const k = MIN_NODE_SIZE / Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 1e-9);

        return outline.map(([x, y]): Point2 => [cx + (x - cx) * k, cy + (y - cy) * k]);
    }

    private static flatOutline(shape: NonNullable<NodeStyleConfig["shape"]>, extents: NodeExtents): Point2[] {
        // turned clockwise (y up) last, once drawn at its width and height (`shape.rotation`)
        const turn = ((shape.rotation ?? 0) * Math.PI) / 180;
        const outline = this.unturnedFlatOutline(shape, extents);
        if (turn === 0) {
            return outline;
        }

        const [c, s] = [Math.cos(turn), Math.sin(turn)];

        return outline.map(([x, y]): Point2 => [x * c + y * s, y * c - x * s]);
    }

    private static unturnedFlatOutline(shape: NonNullable<NodeStyleConfig["shape"]>, extents: NodeExtents): Point2[] {
        // drawn in units of size, where a polygon's lengths (`-1+24`) and the corner radius are, then in world units
        const perSize = this.extentPerSize(shape);
        const outline = flatShapeOutline(
            shape.type ?? "",
            (extents.x ?? extents.across) / perSize,
            (extents.y ?? extents.across) / perSize,
            shape.cornerRadius,
            shape.points,
            shape.stretchPoints !== false,
            { exact: shape.exactCornerRadius === true, fraction: shape.cornerFraction },
        ).map(([x, y]): Point2 => [x * perSize, y * perSize]);
        if (shape.sizeMode !== "diameter" || this.hasExplicitExtent(shape) || outline.length === 0) {
            return outline;
        }

        // "diameter" promises the drawn shape is `size` at its widest, the same for every shape. A
        // rounded polygon is drawn inside its sharp twin's box, as Cytoscape.js draws it, so it is
        // grown back out to the extent here, the one place its fill and its border both read.
        const xs = outline.map(([x]) => x);
        const ys = outline.map(([, y]) => y);
        const drawn = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
        const grow = drawn > 0 ? extents.across / drawn : 1;

        return grow === 1 ? outline : outline.map(([x, y]): Point2 => [x * grow, y * grow]);
    }

    /**
     * A border or outer border ring's source mesh: built round its outline, placed by the node's z-index, in its
     * color, and for a solid in a 3D view kept on the outline the camera sees.
     * @param name - The mesh's name.
     * @param ring - The ring.
     * @param ring.outline - The node's outline the ring is built round first.
     * @param ring.depth - How deep the ring is along z.
     * @param ring.piecesOf - The ring's pieces round an outline.
     * @param ring.flat - Whether the node's shape is flat.
     * @param ring.color - The ring's color.
     * @param ring.opacity - The ring's opacity, 0..1.
     * @param ring.over - Whether a solid's ring is drawn over its fill's edge, in front of it, in a 3D view.
     * @param ring.middle - Whether a solid's ring is drawn just behind its middle in a 3D view (an outer border).
     * @param shape - The node's shape block.
     * @param options - The node's mesh options.
     * @param fill - The node's own mesh.
     * @param scene - The scene.
     * @returns The mesh.
     */
    private static borderSlab(
        name: string,
        ring: {
            outline: Point2[];
            depth: number;
            piecesOf: (outline: Point2[]) => RingPiece[];
            flat: boolean;
            color: string;
            opacity: number;
            over?: boolean;
            middle?: boolean;
        },
        shape: NodeStyleConfig["shape"],
        options: NodeMeshOptions,
        fill: AbstractMesh,
        scene?: Scene,
    ): Mesh {
        // A model is drawn scaled from its own unit box (createModelInstance), and its ring with it, so the ring is
        // built round the outline at the model's drawn size, in world units like its width, then scaled back.
        const unit = this.modelGroups(fill) === null ? undefined : this.modelScaling(shape);
        const outline = unit === undefined ? ring.outline : scaledOutline(ring.outline, unit);
        const mesh = ringSlab(name, ring.piecesOf(outline), ring.depth, scene);
        if (unit !== undefined) {
            mesh.bakeTransformIntoVertices(Matrix.Scaling(1 / unit[0], 1 / unit[1], 1 / unit[2]));
        }
        placeByZIndex(mesh, shape, options.is2D);
        if (!ring.flat && !options.is2D) {
            const at = ring.middle === true ? "middle" : undefined;
            this.followView(mesh, fill, ring.depth, ring.piecesOf, unit, ring.over === true ? "border" : at);
        }
        mesh.material = this.createBorderMaterial(ring.color, ring.opacity, scene);

        return mesh;
    }

    /**
     * A solid's face: the outline it shows along z, drawn in by a border's inset when its fill was drawn in.
     * @param fill - The node's mesh.
     * @param inset - The border's inset.
     * @returns The outline.
     */
    private static solidFace(fill: AbstractMesh, inset: number): Point2[] {
        const outline = this.solidOutline(fill);
        return this.plainOf.has(this.sourceOf(fill)) && inset > 0
            ? distinctPoints(insetOutline(distinctPoints(outline), inset).fill)
            : outline;
    }

    private static solidOutline(
        fill: AbstractMesh,
        view?: Matrix,
        at?: Vector3,
        groups = this.modelGroups(fill),
    ): Point2[] {
        // a fill drawn in along z (insetFill) is seen there at its plain outline
        const drawnIn = groups === null ? this.plainOf.get(this.sourceOf(fill)) : undefined;
        if (Array.isArray(drawnIn) && view === undefined) {
            return [...drawnIn];
        }
        // a model's outline is every part's; a built-in solid's is its source mesh's
        const parts = groups ?? [this.sourceOf(fill)];
        const points: Point2[] = [];
        const triangles: number[] = [];
        for (const part of parts) {
            const base = points.length;
            points.push(...projectedVertices(part, view, at));
            for (const index of part.getIndices() ?? []) {
                triangles.push(base + index);
            }
        }

        // a solid that is not convex (a torus-knot, a person's arms and legs) gets its triangles' own outline
        return outlineOfTriangles(points, triangles);
    }

    /**
     * How far a ring round the fill (a halo, a shadow) grows the fill's outline back out to the box: a fitted
     * solid's fill is drawn in by a centered or inside border (createMeshWithoutCache), while a flat shape's and a
     * drawn-in solid's outline (solidOutline) is already the plain one.
     * @param shape - The node's shape block.
     * @param border - The node's border block.
     * @param sized - The node's extents at its size.
     * @param fill - The node's mesh.
     * @returns The inset to grow back by, 0 when the outline is already the plain one.
     */
    private static grownBackInset(
        shape: NodeStyleConfig["shape"],
        border: NodeStyleConfig["border"],
        sized: NodeExtents,
        fill: AbstractMesh,
    ): number {
        const plain = isFlatShape(shape?.type ?? "") || this.plainOf.has(this.sourceOf(fill));
        return plain ? 0 : this.borderFit(shape, border, sized).inset;
    }

    /**
     * Keep a solid's ring (its border, outer border, underlay, overlay or shadow) on the outline the solid shows the
     * camera. The ring turns to face the camera in a 3D view, but a solid's outline changes shape as the camera goes
     * round it (an icosahedron's is a decagon from one side and a hexagon from another), and with perspective the
     * near half of it is drawn larger than the far half, so a ring built once from the outline seen along z was drawn
     * turned against the solid (issue #9272). The ring is rebuilt, at the depth it was placed at, whenever the
     * outline the camera sees changes. An overlay or underlay is instead moved just in front of the solid's nearest
     * point toward the camera, or just behind its farthest: a box seen off its front reaches further toward the
     * camera than its half-depth, and an overlay kept there sat inside the box, hidden by its fill (issue #10405).
     *
     * ponytail: one ring per style, drawn round the outline the nearest node drawing it shows; a node of the style
     * much further away or across the view shows a slightly different one. A ring per node if that shows.
     * @param mesh - The ring's source mesh, which every node of the style instances.
     * @param fill - The node's mesh, whose source's vertices the outline is the hull of.
     * @param depth - How deep the ring is along z.
     * @param piecesOf - The ring's pieces round an outline of the solid.
     * @param unit - A model's scale (see borderSlab): the ring is built at it and scaled back.
     * @param halo - An overlay or a border drawn over the fill (in front of the solid) or an underlay (behind it);
     *   omitted, the ring keeps its depth. `{ behind }` is an underlay put that much further from the camera (a
     *   shadow's layers), in the node's own units (divided by `unit`).
     * @param plate - A plate filled from its middle (an underlay, overlay or shadow), whose outer edge shows at its face
     * toward the camera, so that face is put on the outline; a ring's inner edge shows at its face away from it.
     */
    private static followView(
        mesh: Mesh,
        fill: AbstractMesh,
        depth: number,
        piecesOf: (outline: Point2[]) => RingPiece[],
        unit?: readonly [number, number, number],
        halo?: FrontOrBack | { behind: number },
        plate = false,
    ): void {
        const scene = mesh.getScene();
        const source = fill instanceof Mesh ? fill : (fill as InstancedMesh).sourceMesh;
        // a model's parts, found once: the node they were found under may go while others still draw the ring
        const groups = this.modelGroups(fill);
        const [scale, at] = [new Vector3(), new Vector3()];
        const facing = new Quaternion();
        let seen = "";
        let rowsSeen = "";
        let drawn: Point2[] = [];
        let drawnShift = Number.NaN;
        let drawnBack = Number.NaN;
        // a ring batch's rows are turned once a view change, not every frame as the instances are
        const turnRows = (
            key: string,
            view: Matrix,
            ahead: number,
            size: Parameters<typeof faceEachRow>[3],
            scaleAt: number,
        ): void => {
            const rows = RING_ROWS.get(mesh);
            const rowsKey = `${key}|${rows?.version ?? ""}|${String(size !== null)}`;
            if (rows !== undefined && rowsKey !== rowsSeen) {
                rowsSeen = rowsKey;
                faceEachRow(rows, view, ahead, size, at, scaleAt);
            }
        };
        let fitted = false;
        const follow = (now = false): void => {
            const camera = scene.activeCamera;
            if (camera === null || source.isDisposed()) {
                return;
            }

            const view = camera.getViewMatrix();
            const ahead = scene.useRightHandedSystem ? -1 : 1;
            const nearest = nearestDrawing(mesh, view, ahead, at);
            if (nearest === null) {
                return;
            }

            const { world } = nearest;
            const box = mesh.getBoundingInfo().boundingBox;
            const perspective = camera.mode === Camera.PERSPECTIVE_CAMERA;
            const backZ = ahead > 0 ? box.maximum.z : box.minimum.z;
            const size = { radius: source.getBoundingInfo().boundingSphere.radius, back: backZ * ahead };
            if (perspective) {
                faceEachNode(mesh, view, ahead, size, at, nearest.scale, facing);
            }
            const key = `${String(view.updateFlag)}|${nearest.id}|${String(world.updateFlag)}`;
            turnRows(key, view, ahead, perspective ? size : null, nearest.scale);
            if (key === seen) {
                return;
            }

            seen = key;
            const seenBy = seenFrom(world, view, perspective ? facing : null, scale);
            // kept at the depth it was placed at (behind the node, by z-index), or a halo moved off the solid
            const [ux, uy, uz] = unit ?? [1, 1, 1];
            const shift =
                halo === undefined
                    ? box.minimum.z + depth / uz / 2
                    : haloDepth(source, seenBy, ahead, depth / uz, halo);
            let back = 1;
            if (perspective) {
                at.set(0, 0, (ahead * at.length()) / scale.x);
                // looking into the ring, its inner wall is seen down to the face away from the camera, drawn smaller
                // than the node's middle by as much: that face's inner edge is put on the solid's outline (a plate's
                // outer edge shows at its face toward the camera, which is put there instead). The whole ring is drawn
                // smaller with it, its width, padding and offset too, so they read true in the node's middle, where the
                // outline was seen (issue #10505: a plate's padding read off by the ratio of the depths)
                back = (at.z + shift + ((plate ? -ahead : ahead) * depth) / uz / 2) / at.z;
            }
            const outline = this.solidOutline(fill, seenBy, perspective ? at : undefined, groups);
            // the box shift is read from moves by float noise on each rebuild: an exact match rebuilt it every frame
            if (
                Math.abs(shift - drawnShift) < 1e-6 &&
                Math.abs(back - drawnBack) < 1e-6 &&
                sameOutline(outline, drawn, 1e-6)
            ) {
                return;
            }

            drawn = outline;
            drawnShift = shift;
            drawnBack = back;
            const pieces = piecesOf(outline.map(([x, y]): Point2 => [x * ux, y * uy]));
            const data = placedRing(pieces, depth, [back / ux, back / uy, 1 / uz], shift, !plate);
            data.applyToMesh(mesh, true);
            // A new submesh and box: a frozen list of what is drawn holds the old submesh, whose counts overrun these
            // buffers, and every instance holds the old box. The first fit made now, as a ring is shown between frames,
            // is in no frozen list yet: the frame draws the ring into it (`UpdateManager.haloTouched`).
            refreshSharedBounds(mesh, fitted || !now);
            fitted = true;
            RING_ROWS.get(mesh)?.rebuilt(data);
        };
        const observer = scene.onBeforeRenderObservable.add(() => {
            follow();
        });
        FOLLOW_NOW.set(mesh, () => {
            follow(true);
        });
        mesh.onDisposeObservable.addOnce(() => {
            scene.onBeforeRenderObservable.remove(observer);
        });
    }

    /**
     * Fit a solid's ring (`node.outerBorder*`) round the view now, as the next frame would: a ring shown between
     * frames is drawn into the frozen list of what is drawn (`UpdateManager.haloTouched`), and fitted only by that
     * frame, its new geometry would thaw the list (`refreshSharedBounds`).
     * @param ring - A ring instance just shown.
     */
    static followViewNow(ring: AbstractMesh): void {
        const source = ring instanceof Mesh ? ring : (ring as InstancedMesh).sourceMesh;
        const follow = FOLLOW_NOW.get(source);
        if (follow !== undefined) {
            ring.computeWorldMatrix(true);
            follow();
        }
    }

    /**
     * Have the shader a ring (`node.outerBorder*`, the Selected row's mark) is drawn with compiled before the first
     * selection needs it: built on first use, its compile held back the frame that drew the first selection (issue
     * #10124). Called once per scene right after the first frame that shows its nodes. Babylon keeps a compiled shader
     * while anything holds it, and the holder submesh below keeps holding it after the mesh is disposed, so a ring
     * material built later finds its shader ready. A ring's shader depends on nothing of its shape or color, only on
     * whether it is see-through, so the two compiles serve every ring of the scene.
     * @param scene - The scene.
     */
    static prepareRingShader(scene: Scene): void {
        if (this.ringShaderPrepared.has(scene)) {
            return;
        }

        this.ringShaderPrepared.add(scene);
        const square: Point2[] = [
            [-1, -1],
            [1, -1],
            [1, 1],
            [-1, 1],
        ];
        const mesh = ringSlab("graphty-ring-shader", borderRing(square, 0.1, "solid"), 0.1, scene);
        mesh.setEnabled(false);
        for (const opacity of [1, 0.5]) {
            const material = this.createBorderMaterial("#000000", opacity, scene);
            // Not added to the mesh, so disposing the mesh leaves the shader it holds alone.
            const holder = new SubMesh(0, 0, 0, 0, 0, mesh, undefined, false, false);
            // Asking starts the compile; the shader finishes compiling on its own, off this call.
            material.isReadyForSubMesh(mesh, holder, true);
            material.dispose();
        }
        mesh.dispose();
    }

    /** The scenes whose ring shader {@link NodeMesh.prepareRingShader} has asked for. */
    private static readonly ringShaderPrepared = new WeakSet<Scene>();

    /**
     * The border's material: its color, unlit, so a border reads as the color a file gave it in
     * 2D and 3D alike, the way an edge's line does.
     * @param color - The border color.
     * @param opacity - The border's opacity, 0..1.
     * @param scene - The scene.
     * @returns The frozen material.
     */
    private static createBorderMaterial(color: string, opacity: number, scene?: Scene): StandardMaterial {
        const mat = new StandardMaterial("node-border", scene);
        mat.disableLighting = true;
        // A color's own alpha multiplies the opacity, as every other color channel's does.
        const { rgb, alpha } = readColor(color, "#000000");
        mat.emissiveColor = rgb;
        mat.alpha = opacity * alpha;
        mat.freeze();

        return mat;
    }

    /**
     * The source mesh a node's mesh draws.
     * @param fill - A node's mesh or an instance of it.
     * @returns The source mesh.
     */
    private static sourceOf(fill: AbstractMesh): Mesh {
        return fill instanceof Mesh ? fill : (fill as InstancedMesh).sourceMesh;
    }

    /**
     * How a solid's fill sits inside its centered or inside border, keyed by its source mesh, so the outline its rings
     * follow is the plain solid's ({@link NodeMesh.solidOutline}): the plain outline along z {@link NodeMesh.insetFill}
     * drew it in from (2D), or "drawn-over" for one kept at its plain size with its ring drawn over its edge (3D).
     */
    private static readonly plainOf = new WeakMap<Mesh, "drawn-over" | Point2[]>();

    /**
     * Draws a solid seen along z (in 2D) in by `inset` on every side of its outline, each side parallel to itself:
     * its outline is drawn in as a flat shape's is ({@link insetOutline}), and every vertex is moved within the view
     * from the plain outline to that one, along the line from the middle, the depth left as it was. The ring's inner
     * edge is the same drawn-in outline, so the two meet by construction. Shrinking the solid on each axis instead drew
     * a cone's, a tetrahedron's or a capsule's slanted or round sides in by less than the inset, under its ring
     * (issue #10438).
     *
     * The outline seen along z only: a 3D view, which goes round the solid, keeps it at its plain size and draws the
     * ring over its edge.
     * @param mesh - The mesh a shape creator returned.
     * @param inset - How far in, on each side, in world units.
     */
    private static insetFill(mesh: Mesh, inset: number): void {
        const positions = mesh.getVerticesData(VertexBuffer.PositionKind);
        const indices = mesh.getIndices();
        if (inset <= 0 || positions === null) {
            return;
        }

        const plain = distinctPoints(convexHull(projectedVertices(mesh)));
        if (plain.length < 3) {
            return;
        }
        const drawnIn = insetOutline(plain, inset);
        // a convex outline never comes apart drawn in: one drawn-in point for each of its points
        const inner: Point2[] = plain.map((_, k) => drawnIn.points[drawnIn.from.indexOf(k)]);
        const mean = (points: readonly Point2[]): Point2 => [
            points.reduce((sum, [x]) => sum + x, 0) / points.length,
            points.reduce((sum, [, y]) => sum + y, 0) / points.length,
        ];
        const [from, to] = [mean(plain), mean(inner)];
        const cross = (a: Point2, b: Point2): number => a[0] * b[1] - a[1] * b[0];
        const count = plain.length;
        const moved = Array.from(positions);
        for (let i = 0; i + 2 < moved.length; i += 3) {
            const v: Point2 = [moved[i] - from[0], moved[i + 1] - from[1]];
            let at: Point2 = to;
            // the side the line from the middle through the vertex leaves the outline by: there the vertex is the
            // fraction 1 / u of the way out, and goes the same fraction of the way out to the drawn-in side
            for (let k = 0; k < count && Math.hypot(v[0], v[1]) > 0; k++) {
                const [a, b] = [plain[k], plain[(k + 1) % count]];
                const side: Point2 = [b[0] - a[0], b[1] - a[1]];
                const w: Point2 = [a[0] - from[0], a[1] - from[1]];
                const turn = cross(v, side);
                const [u, t] = [cross(w, side) / turn, cross(w, v) / turn];
                if (Math.abs(turn) > 1e-12 && u > 0 && t >= -1e-9 && t <= 1 + 1e-9) {
                    const [p, q] = [inner[k], inner[(k + 1) % count]];
                    const edge: Point2 = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
                    at = [to[0] + (edge[0] - to[0]) / u, to[1] + (edge[1] - to[1]) / u];
                    break;
                }
            }
            [moved[i], moved[i + 1]] = at;
        }
        mesh.setVerticesData(VertexBuffer.PositionKind, moved);
        if (indices !== null) {
            const normals: number[] = [];
            VertexData.ComputeNormals(moved, indices, normals);
            mesh.setVerticesData(VertexBuffer.NormalKind, normals);
        }
        mesh.refreshBoundingInfo();
        this.plainOf.set(mesh, plain);
    }

    /**
     * Draws a mesh in by `inset` at its front and its back, along z alone.
     * @param mesh - The mesh.
     * @param inset - How far in, at each end, in world units.
     */
    private static shrinkDepth(mesh: Mesh, inset: number): void {
        mesh.refreshBoundingInfo();
        const { minimum: min, maximum: max } = mesh.getBoundingInfo().boundingBox;
        const depth = max.z - min.z;
        if (inset <= 0 || depth <= 0) {
            return;
        }
        mesh.bakeTransformIntoVertices(Matrix.Scaling(1, 1, Math.max(depth - 2 * inset, MIN_NODE_SIZE) / depth));
        mesh.refreshBoundingInfo();
    }

    /**
     * Rescales a fitted mesh so its largest width, height or depth is `extent`: what
     * `sizeMode: "diameter"` means. `fitNodeMesh` sets the extent across the view; a shape that is
     * deepest front to back (the dodecahedron, the icosahedron) is then scaled down so its depth
     * is `extent` too. Every other shape is already `extent` at its widest and is left as it was.
     * @param mesh - The mesh a shape creator returned
     * @param extent - The largest width, height or depth it should be drawn at, in scene units
     */
    private static scaleToExtent(mesh: Mesh, extent: number): void {
        mesh.computeWorldMatrix(true);
        const { minimumWorld: min, maximumWorld: max } = mesh.getBoundingInfo().boundingBox;
        const drawn = Math.max(max.x - min.x, max.y - min.y, max.z - min.z);
        if (drawn > 0) {
            mesh.scaling.scaleInPlace(extent / drawn);
            mesh.bakeCurrentTransformIntoVertices();
        }
    }

    /**
     * Builds the StandardMaterial for a node mesh.
     *
     * THE DEFECT THIS FIXES: `extractColor` answers only two of the three color forms the zod
     * schema accepts -- a bare hex string and `{colorType: "solid"}`. For `"gradient"` and
     * `"radial-gradient"` it returns undefined, and this function used to read
     * `if (color3) { ... }` with NO else branch. The consequence was not a wrong gradient: the
     * StandardMaterial kept its stock color, so a gradient node rendered flat white/gray with no
     * color applied at all. That is the product owner's report, "gradient color strips don't
     * currently work", and it was made more galling by the fact that the schema accepted the
     * value (see config/common.ts `AdvancedColorStyle`), so `Styles.getNodeIdForStyle` interned a
     * fresh style id and `NodeMesh.create` allocated a whole cached mesh for it. The user paid the
     * full interning cost and got no pixels back. Every color form the schema accepts must now
     * produce a visible color, or the schema and the renderer have drifted again.
     *
     * HOW A GRADIENT IS PAINTED: a canvas-drawn ramp in a `DynamicTexture`, assigned to
     * `diffuseTexture` in 3D and to `emissiveTexture` in 2D (2D sets `disableLighting`, so only
     * the emissive channel is visible there -- the same reason the solid path assigns
     * `emissiveColor` rather than `diffuseColor` when `is2D`).
     *
     * THE TEXTURE IS ASSIGNED BEFORE THE FREEZE (`checkReadyOnlyOnce`). A frozen material ignores later mutation, so
     * assigning a texture after the freeze is a silent no-op. Do not move the freeze up.
     *
     * KNOWN VISUAL DIFFERENCE, deliberately not papered over: the solid 3D path adds
     * `emissiveColor = color * 0.2` as a minimum-brightness floor for shadowed surfaces. The
     * gradient path cannot reuse that trick, because `emissiveTexture` and `diffuseTexture` would
     * be the same shared texture object and `Texture.level` is a property of the texture rather
     * than of the material -- dimming one would dim the other for every material sharing it. A
     * gradient node therefore reads darker on its unlit side than a solid node of the same hue.
     * That is a real difference in appearance, it needs a screenshot review rather than a unit
     * test, and the alternative (a second, pre-dimmed texture per gradient) doubles the GPU memory
     * discussed on `getGradientTexture`.
     * @param createOptions - Creation options carrying the texture color and effects
     * @param is2D - Whether the scene is rendering in 2D mode
     * @param scene - Babylon.js scene, required to allocate a gradient texture
     * @returns The material to attach to the cached node mesh
     */
    private static createMaterial(
        createOptions: NodeMeshCreateOptions,
        is2D: boolean,
        scene?: Scene,
    ): StandardMaterial {
        const mat = new StandardMaterial("defaultMaterial", scene);
        // A material no mesh draws yet: its setters and its freeze mark nothing dirty, so they do
        // not walk every mesh in the scene looking for its users (issue #2894).
        setUpQuietly(mat, () => {
            NodeMesh.setUpMaterial(mat, createOptions, is2D, scene);
        });
        return mat;
    }

    /**
     * Write a new node material's properties; see {@link NodeMesh.createMaterial}.
     * @param mat - The material, which no mesh draws yet.
     * @param createOptions - Creation options carrying the texture color and effects
     * @param is2D - Whether the scene is rendering in 2D mode
     * @param scene - Babylon.js scene, required to allocate a gradient texture
     */
    private static setUpMaterial(
        mat: StandardMaterial,
        createOptions: NodeMeshCreateOptions,
        is2D: boolean,
        scene?: Scene,
    ): void {
        const styleColor = createOptions.texture?.color;
        let color3 = this.extractColor(styleColor);
        const { picture } = createOptions;
        const hasPicture = picture !== undefined && picture !== null;
        const gradient = color3 || hasPicture ? undefined : this.extractGradient(styleColor);
        const gradientTexture = gradient ? this.getGradientTexture(gradient, mat, scene) : undefined;

        if (gradient && !gradientTexture) {
            // The ramp could not be allocated -- no scene, no 2D canvas in this environment, or
            // the per-scene texture budget is spent. Fall back to the first stop so the node still
            // carries a color. This mirrors what Node.ts already does for rich-text label
            // backgrounds, and it is strictly better than the old behavior of drawing nothing:
            // a flat approximation of a gradient is legible, an unstyled default is not.
            const [firstStop] = gradient.colors;
            if (firstStop) {
                // its color, without an alpha Color3 cannot hold
                color3 = Color3.FromHexString(firstStop.length === 9 ? firstStop.slice(0, 7) : firstStop);
            }
        }

        // `node.unlit` draws a 3D node the way 2D draws every node: its own color, no light.
        const unlit = is2D || createOptions.effect?.unlit === true;

        if (hasPicture) {
            this.setUpPictureMaterial(mat, createOptions, picture, is2D, unlit);
        } else {
            this.setUpColorMaterial(mat, gradientTexture, color3, unlit, scene);
        }

        mat.wireframe = createOptions.effect?.wireframe ?? false;

        // What `freeze()` does, less its `markDirty`, which walks every mesh in the scene for the
        // submeshes drawn with this material -- of which a new material has none.
        mat.checkReadyOnlyOnce = true;
    }

    /**
     * Write a node material that draws a picture; see {@link NodeMesh.setUpMaterial}.
     * @param mat - The material, which no mesh draws yet.
     * @param createOptions - Creation options carrying the shape
     * @param picture - The picture the node draws
     * @param is2D - Whether the scene is rendering in 2D mode
     * @param unlit - Whether the node draws its own color with no light
     */
    private static setUpPictureMaterial(
        mat: StandardMaterial,
        createOptions: NodeMeshCreateOptions,
        picture: BaseTexture,
        is2D: boolean,
        unlit: boolean,
    ): void {
        // `node.texture` is the surface: white underneath, so the picture keeps its colors, and
        // its transparent pixels are stored white (TextureCache). A flat node is the picture
        // itself, an icon: its transparent pixels are cut out (alpha test, so instanced nodes
        // need no sorting). A solid keeps its surface whole, white where the picture is clear,
        // so a box never turns into six loose cut-outs.
        mat.diffuseTexture = picture;
        mat.diffuseColor = Color3.White();
        const { shape } = createOptions;
        if (is2D || shape?.planar === true || isFlatShape(shape?.type ?? "")) {
            mat.opacityTexture = picture;
            mat.transparencyMode = Material.MATERIAL_ALPHATEST;
        }
        if (unlit) {
            mat.disableLighting = true;
            mat.emissiveTexture = picture;
        } else {
            mat.emissiveColor = new Color3(0.2, 0.2, 0.2);
        }
    }

    /**
     * Write a node material's gradient or flat color; see {@link NodeMesh.setUpMaterial}.
     * @param mat - The material, which no mesh draws yet.
     * @param gradientTexture - The gradient ramp, when the style has one that could be allocated
     * @param color3 - The flat color, when the style has one
     * @param unlit - Whether the node draws its own color with no light
     * @param scene - Babylon.js scene, whose lighting a lit node material follows
     */
    private static setUpColorMaterial(
        mat: StandardMaterial,
        gradientTexture: DynamicTexture | undefined,
        color3: Color3 | undefined,
        unlit: boolean,
        scene: Scene | undefined,
    ): void {
        if (gradientTexture) {
            if (gradientTexture.hasAlpha) {
                // blended, not alpha-tested: a diffuse texture with an alpha is otherwise cut where it fades
                mat.opacityTexture = gradientTexture;
                mat.transparencyMode = Material.MATERIAL_ALPHABLEND;
            }
            if (unlit) {
                // EMISSIVE ONLY. With lighting off the shader draws the emissive term times the
                // diffuse texture, so the ramp in both drew it squared: a #E8EEF7 to #B7C9E3 fill
                // came out #CAD8EC to #8BA6CF, darker than either end.
                mat.disableLighting = true;
                mat.emissiveTexture = gradientTexture;
            } else {
                mat.diffuseTexture = gradientTexture;
                lightNodeMaterial(mat, sceneLighting(scene));
            }
        } else if (color3) {
            if (unlit) {
                mat.disableLighting = true;
                mat.emissiveColor = color3;
            } else {
                mat.diffuseColor = color3;
                // The emissive floor (minimum brightness on shadowed surfaces), the studio rim, or
                // flat: whatever the scene's lighting asks of a node material.
                lightNodeMaterial(mat, sceneLighting(scene));

                // THE COLOR ABOVE IS USUALLY NEUTRAL WHITE, because nodes that differ only in
                // color share this material and carry their own color in a per-instance buffer
                // instead. Babylon multiplies that buffer in after it clamps the light term, which
                // flattens every surface lit past four fifths into one patch of unshaded color --
                // so the plugin moves the multiply inside the clamp and the node looks round
                // again. On a material whose instances carry no color it changes nothing.
                //
                // BEFORE freeze(): a frozen material stops re-evaluating its shader defines, and a
                // plugin is a define.
                shadeInstanceColors(mat);
            }
        }
    }

    private static extractColor(color: unknown): Color3 | undefined {
        if (typeof color === "string") {
            return Color3.FromHexString(color === "##FFFFFF" ? "#FFFFFF" : color);
        }

        if (typeof color === "object" && color !== null) {
            const colorObj = color as ColorObject;
            if (colorObj.colorType === "solid" && colorObj.value) {
                return Color3.FromHexString(colorObj.value);
            }
        }

        return undefined;
    }

    /**
     * Normalizes the two gradient members of `AdvancedColorStyle` into one shape.
     *
     * Kept separate from `extractColor` on purpose: `extractColor` answers "is there a single flat
     * color here", and several callers rely on it returning undefined for a gradient. Widening it
     * to also mean "or a gradient" would change what undefined means at every call site.
     *
     * A gradient with a single stop is still returned. It cannot be PAINTED -- the stop offsets are
     * `i / (colors.length - 1)`, which is a division by zero for one stop, and a one-stop ramp is a
     * flat color anyway -- so `getGradientTexture` refuses it and `createMaterial` falls back to
     * that one stop. Returning undefined here instead would send the node back to the unstyled
     * default, which is the exact defect this whole change removes.
     * @param color - The `texture.color` value taken straight off the parsed style
     * @returns The normalized gradient, or undefined if this is not a paintable gradient
     */
    private static extractGradient(color: unknown): GradientColor | undefined {
        if (typeof color !== "object" || color === null) {
            return undefined;
        }

        const colorObj = color as ColorObject;
        const isRadial = colorObj.colorType === "radial-gradient";
        if (colorObj.colorType !== "gradient" && !isRadial) {
            return undefined;
        }

        const colors = colorObj.colors?.filter((c): c is string => typeof c === "string") ?? [];
        if (colors.length === 0) {
            return undefined;
        }

        const stops = colorObj.stops?.length === colors.length ? colorObj.stops : undefined;

        return {
            radial: isRadial,
            colors,
            stops,
            // The radial form has no direction in the schema. Pin it to 0 so two radial gradients
            // that are equal in every meaningful way share one cache entry.
            direction: isRadial ? 0 : (colorObj.direction ?? 0),
            // likewise a linear gradient has no circle
            // (a canvas paints nothing for a circle of radius 0, so 0 is drawn as a point: all the last color)
            circle: isRadial
                ? { x: colorObj.centerX ?? 0.5, y: colorObj.centerY ?? 0.5, r: Math.max(colorObj.radius ?? 1, 1e-6) }
                : { x: 0.5, y: 0.5, r: 1 },
        };
    }

    /**
     * Returns the ramp texture for a gradient, interning it so equal gradients share one texture.
     *
     * WHY INTERNING IS NOT OPTIONAL HERE -- the GPU-memory hazard this guards, spelled out because
     * it is easy to reintroduce: `Styles.styleToId` interns a style by DEEP VALUE EQUALITY, so it
     * mints one style id per distinct style VALUE, not one per node. For a gradient written into a
     * style layer by hand that is fine: every node matching the layer shares one style id, one
     * cached mesh, one material and therefore one texture. But a `calculatedStyle` expression
     * computes a style value per node (Node.update merges `styleUpdates` and re-interns), so an
     * expression that derives a gradient from node data yields a DISTINCT style value -- and
     * therefore a distinct style id, mesh and material -- for every node it touches. Keying the
     * texture off the style id would then allocate one texture per node, and at
     * GRADIENT_TEXTURE_SIZE squared RGBA that is roughly 64 KB each: a thousand-node graph would
     * burn 64 MB of GPU memory on ramps nobody can tell apart.
     *
     * The fix is two-layered, and both layers matter:
     *   1. The cache key is the gradient VALUE (form, direction, stops), not the style id. Two
     *      style ids that differ only in shape or size share one texture, and a per-node
     *      calculated gradient that happens to repeat a value shares one too.
     *   2. A hard ceiling of MAX_GRADIENT_TEXTURES_PER_SCENE. Beyond it this returns undefined and
     *      `createMaterial` falls back to the first stop as a flat color. A graph with more than
     *      that many genuinely distinct gradients is a calculated gradient in disguise, and a flat
     *      approximation is a far better outcome than exhausting GPU memory. The ceiling is the
     *      reason this code does not need to know whether a gradient came from a calculated value:
     *      provenance is invisible here, but unbounded allocation is not.
     *
     * The cache is a WeakMap keyed by scene, so the entries die with the scene and never leak
     * across scenes or across tests. Each entry counts the materials drawing it: `MeshCache`
     * disposes a source mesh's material (never its textures), and the last material's disposal
     * disposes the texture and frees its slot, so the ceiling counts gradients in use rather than
     * every gradient the scene has ever seen (issue #7122).
     * @param gradient - The normalized gradient to paint
     * @param mat - The material that will draw the texture, holding it until disposed
     * @param scene - Babylon.js scene that will own the texture
     * @returns The shared texture, or undefined if one cannot or should not be allocated
     */
    private static getGradientTexture(
        gradient: GradientColor,
        mat: StandardMaterial,
        scene?: Scene,
    ): DynamicTexture | undefined {
        // One stop is no ramp: the caller paints it flat, which needs no texture.
        if (!scene || gradient.colors.length < 2) {
            return undefined;
        }

        const key = `${gradient.radial ? "radial" : "linear"}|${gradient.direction}|${gradient.colors.join(",")}|${gradient.stops?.join(",") ?? ""}|${gradient.circle.x},${gradient.circle.y},${gradient.circle.r}`;

        let sceneCache = gradientTextureCache.get(scene);
        if (!sceneCache) {
            sceneCache = new Map();
            gradientTextureCache.set(scene, sceneCache);
        }

        let entry = sceneCache.get(key);
        if (!entry) {
            if (sceneCache.size >= MAX_GRADIENT_TEXTURES_PER_SCENE) {
                return undefined;
            }
            const texture = this.createGradientTexture(gradient, scene, key);
            if (!texture) {
                return undefined;
            }
            entry = { texture, users: 0 };
            sceneCache.set(key, entry);
        }

        const held = entry;
        const cache = sceneCache;
        held.users++;
        mat.onDisposeObservable.addOnce(() => {
            held.users--;
            if (held.users === 0 && cache.get(key) === held) {
                cache.delete(key);
                held.texture.dispose();
            }
        });
        return held.texture;
    }

    /**
     * Paints a gradient ramp into a DynamicTexture.
     *
     * WHY THE CANVAS IS SQUARE RATHER THAN A 256x1 STRIP: a one-pixel-tall strip cannot represent
     * a gradient whose direction has any vertical component. At direction 90 the endpoint maths
     * below reduces to y1 = 0, y2 = 1, so the entire ramp is squeezed into a single row of pixels
     * and the node renders as one flat color -- exactly the defect this whole change exists to
     * remove, reintroduced for half the directions. A square canvas costs more memory per texture,
     * which is why the count is capped in `getGradientTexture` rather than the size shaved here.
     *
     * The linear endpoint maths is deliberately identical to the rich-text label background
     * painter (see RichTextLabel's `_fillBackground`), so a gradient reads the same on a node as it
     * does behind a label. Keep them in step.
     *
     * Everything is wrapped in a try/catch because `DynamicTexture` allocates a 2D canvas through
     * the engine, and there is no canvas in a plain Node.js test process (Babylon falls back to
     * `OffscreenCanvas`, which Node does not define). Throwing there would take down node creation
     * for a style that the schema says is valid; returning undefined lets `createMaterial` paint
     * the first stop instead.
     * @param gradient - The normalized gradient to paint
     * @param scene - Babylon.js scene that will own the texture
     * @param key - The interning key, reused as the texture name so it is identifiable in the
     * Babylon inspector
     * @returns The painted texture, or undefined if no 2D canvas is available
     */
    private static createGradientTexture(
        gradient: GradientColor,
        scene: Scene,
        key: string,
    ): DynamicTexture | undefined {
        const size = GRADIENT_TEXTURE_SIZE;
        let texture: DynamicTexture | undefined;

        try {
            texture = new DynamicTexture(`node-gradient-${key}`, { width: size, height: size }, scene, false);
            const ctx = texture.getContext();

            const { x, y, r } = gradient.circle;
            const ramp = gradient.radial
                ? ctx.createRadialGradient(x * size, y * size, 0, x * size, y * size, (r * size) / 2)
                : this.createLinearRamp(ctx, gradient.direction, size);

            const { colors, stops } = gradient;
            addGradientStops(ramp, colors, stops);

            ctx.fillStyle = ramp;
            ctx.fillRect(0, 0, size, size);
            // A stop with an alpha (`#rgba`, `#rrggbbaa`) is see-through, so the material reads the
            // texture's alpha too (setUpColorMaterial); an opaque ramp keeps its node opaque.
            texture.hasAlpha = colors.some((c) => SEE_THROUGH.test(c));
            // Default invertY, matching RichTextLabel's texture updates, so a canvas painted with
            // a top-left origin ends up upright on the mesh and "direction 90" means the same
            // thing on a node as it does behind a label.
            texture.update();

            return texture;
        } catch {
            // No usable 2D canvas here. Dispose the half-built texture rather than leaving it
            // registered on the scene -- an undrawable texture that is never released would be a
            // slow leak on every repaint. The caller falls back to the first stop.
            texture?.dispose();
            return undefined;
        }
    }

    /**
     * Computes the two endpoints of a linear ramp across a square canvas for a direction in
     * degrees, and returns the canvas gradient.
     *
     * Lifted verbatim from the rich-text label background painter so node fills and label fills
     * agree on what "direction 45" means. Zero degrees runs left to right; the angle sweeps the
     * endpoints around the canvas center.
     * @param ctx - The DynamicTexture's 2D context
     * @param direction - Gradient direction in degrees, 0 to 360
     * @param size - Width and height of the square canvas
     * @returns A canvas linear gradient with no stops added yet
     */
    private static createLinearRamp(ctx: ICanvasRenderingContext, direction: number, size: number): ICanvasGradient {
        const angle = (direction * Math.PI) / 180;
        const half = size / 2;
        const x1 = half - (Math.cos(angle) * size) / 2;
        const y1 = half - (Math.sin(angle) * size) / 2;
        const x2 = half + (Math.cos(angle) * size) / 2;
        const y2 = half + (Math.sin(angle) * size) / 2;

        return ctx.createLinearGradient(x1, y1, x2, y2);
    }

    /**
     * Register a custom shape creator function
     * @param type - Shape type identifier
     * @param creator - Function to create the mesh for this shape
     */
    static registerShapeCreator(type: string, creator: ShapeCreator): void {
        this.shapeCreators.set(type, creator);
        this.ownExtents.clear();
    }

    private static createBox(size: number, scene?: Scene): Mesh {
        return MeshBuilder.CreateBox("box", { size }, scene);
    }

    private static createSphere(size: number, scene?: Scene, detail?: MeshDetail): Mesh {
        // "low": an icosphere of one subdivision, the sparsest mesh that still reads as a ball, so
        // a wireframe of it is a clean geodesic rather than a mesh of 32 x 32 quads.
        if (detail === "low") {
            return MeshBuilder.CreateIcoSphere("sphere", { radius: size / 2, subdivisions: 1 }, scene);
        }

        return MeshBuilder.CreateSphere("sphere", { diameter: size, segments: segmentsOf(detail) }, scene);
    }

    private static createCylinder(size: number, scene?: Scene, detail?: MeshDetail): Mesh {
        const actualSize = size;
        return MeshBuilder.CreateCylinder(
            "cylinder",
            {
                height: actualSize * SHAPE_CONSTANTS.GOLDEN_RATIO,
                diameter: actualSize,
                tessellation: segmentsOf(detail),
            },
            scene,
        );
    }

    private static createCone(size: number, scene?: Scene, detail?: MeshDetail): Mesh {
        const actualSize = size;
        return MeshBuilder.CreateCylinder(
            "cylinder",
            {
                height: actualSize * SHAPE_CONSTANTS.GOLDEN_RATIO,
                diameterTop: 0,
                diameterBottom: actualSize,
                tessellation: segmentsOf(detail),
            },
            scene,
        );
    }

    private static createCapsule(size: number, scene?: Scene, detail?: MeshDetail): Mesh {
        return MeshBuilder.CreateCapsule(
            "capsule",
            {
                height: size,
                radius: size * SHAPE_CONSTANTS.CAPSULE_RADIUS_MULTIPLIER,
                tessellation: segmentsOf(detail),
            },
            scene,
        );
    }

    private static createTorus(size: number, scene?: Scene, detail?: MeshDetail): Mesh {
        return MeshBuilder.CreateTorus(
            "torus",
            {
                diameter: size,
                thickness: size * SHAPE_CONSTANTS.TORUS_THICKNESS_MULTIPLIER,
                tessellation: segmentsOf(detail),
            },
            scene,
        );
    }

    private static createTorusKnot(size: number, scene?: Scene, detail?: MeshDetail): Mesh {
        const actualSize = size;
        return MeshBuilder.CreateTorusKnot(
            "tk",
            {
                radius: actualSize * SHAPE_CONSTANTS.TORUSKNOT_RADIUS_MULTIPLIER,
                tube: actualSize * SHAPE_CONSTANTS.TORUSKNOT_TUBE_MULTIPLIER,
                radialSegments: SHAPE_CONSTANTS.TORUSKNOT_RADIAL_SEGMENTS,
                // Around the tube; the count along the knot keeps its curve.
                tubularSegments: segmentsOf(detail),
            },
            scene,
        );
    }

    private static createPolyhedron(type: PolyhedronType, size: number, scene?: Scene): Mesh {
        return MeshBuilder.CreatePolyhedron(
            "polyhedron",
            {
                size,
                type: type,
            },
            scene,
        );
    }

    private static createGoldberg(size: number, scene?: Scene): Mesh {
        return MeshBuilder.CreateGoldberg(
            "goldberg",
            {
                size,
            },
            scene,
        );
    }

    private static createIcoSphere(size: number, scene?: Scene, detail?: MeshDetail): Mesh {
        const actualSize = size;
        return MeshBuilder.CreateIcoSphere(
            "icosphere",
            {
                radius: actualSize * SHAPE_CONSTANTS.ICOSPHERE_RADIUS_MULTIPLIER,
                // "low" is one subdivision, a number is the subdivisions; "full" keeps Babylon's 4.
                subdivisions: segmentsOf(detail, 1),
            },
            scene,
        );
    }

    private static createGeodesic(size: number, scene?: Scene): Mesh {
        return MeshBuilder.CreateGeodesic(
            "geodesic",
            {
                size,
            },
            scene,
        );
    }
}

/**
 * An instance of a model template's group, answering for the group's own locked box. Babylon
 * sizes an instance of a skinned source from its raw vertices, and an animated template's are in
 * the file's units (its bones place and fit them), so a Fox was boxed 150 times too large and the
 * camera framed the graph by that box (issue #8607).
 * @param group - The template's group.
 * @param name - The instance's name.
 * @returns The instance.
 */
function modelInstance(group: Mesh, name: string): InstancedMesh {
    const instance = group.createInstance(name);
    const { minimum, maximum } = group.getBoundingInfo();
    instance.buildBoundingInfo(minimum, maximum);
    return instance;
}
