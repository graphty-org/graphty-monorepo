import type { AbstractEngine, EffectLayer, Matrix, Nullable, Observer, Plane } from "@babylonjs/core";
import { Camera } from "@babylonjs/core/Cameras/camera.js";
import { Frustum } from "@babylonjs/core/Maths/math.frustum.js";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { INVALID_INDEX } from "@graphty/graph-format";

import type { CameraManager } from "../cameras/CameraManager";
import { boxInsideHull, type InnerHull, innerHull } from "../cameras/innerHull";
import { type FramingSpot, OrbitCameraController } from "../cameras/OrbitCameraController";
import type { EdgeId, NodeId } from "../catalog/types";
import type { NodeIdType } from "../config/GraphBehavior";
import { WRITABLE_LANE, writableLane } from "../data/lane";
import { Edge, pulledEdgesOf, pulledLines } from "../Edge";
import { appendDrawnCurveInWorld } from "../edgeWorldCurve";
import { type LayoutEngine, laysEdgeRoutes, StaticLayoutEngine } from "../layout/LayoutEngine";
import type { LocationMapFrame } from "../layout/locationMap/place";
import { SimulationLayoutEngine } from "../layout/SimulationLayoutEngine";
import { EdgeShaderDrawing } from "../meshes/EdgeShaderDrawing";
import { batchUploadFrames } from "../meshes/FrameRoster";
import { disposeLabelsTogether } from "../meshes/LabelBatch";
import { withoutEyeLine } from "../meshes/labelEyeLine";
import {
    isLabelPlaneMesh,
    type LabelPlane,
    labelPlaneMeshCount,
    takeBuiltLabelPlaneMeshes,
} from "../meshes/LabelPlane";
import { screenFitFrames } from "../meshes/labelScreenFit";
import { NodeShaderDrawing } from "../meshes/NodeShaderDrawing";
import { prepareOverlayShader } from "../meshes/overlayMaterial";
import { armPoolReserve, clearPoolReserve } from "../meshes/poolReserve";
import { pulledEdgesDefault } from "../meshes/PulledLineBatch";
import { modelsFreeing, modelsLoading } from "../models/ModelCache";
import { texturesFreeing, texturesLoading } from "../models/TextureCache";
import { collectResizedNodes, type Node, nodeKeepsMeshFor, nodeRebuildsFor, type NodeRenderState } from "../Node";
import { hoverUnderStillPointer } from "../NodeBehavior";
import { drawnPositionWrites, sameWrites } from "../render/drawnPositionWrites";
import type { NodeMoves } from "../render/NodeMoveLog";
import { DEFAULT_NODE_SCREEN_REFERENCE, type SizeView, viewSizeScale } from "../render/nodeSizeSpace";
import type { RowTable } from "../render/RowTable";
import { SceneSourceMeshes } from "../render/sceneSourceMeshes";
import { sceneWrites } from "../render/sceneWrites";
import type { ElementMask } from "../session/scope/index";
import type { EdgeAgeFade } from "../session/time/ageFade";
import type { GraphFraming } from "../session/types";
import { transitionsOf } from "../transitions/LayoutTransitionRunner";
import type { GraphSceneMetadata } from "../types/sceneMetadata";
import { pushAll } from "../utils/pushAll";
import { inXR } from "../xr/inXR";
import { mapCorners } from "./BasemapManager";
import { type DataManager, dataManagerInternals, releaseRebuiltMeshes } from "./DataManager";
import type { EventManager } from "./EventManager";
import type { GraphContext } from "./GraphContext";
import type { Manager } from "./interfaces";
import { LabelDeclutter } from "./LabelDeclutter";
import { type LayoutManager, layoutManagerInternals } from "./LayoutManager";
import { MINIMUM_PAINT_BATCH, minimumWorkPerFrame } from "./minimumWork";
import { attachPendingWork, PendingWork } from "./PendingWork";
import type { StatsManager } from "./StatsManager";
import { type NodePaint, type NodeSizeSpace, plainEdgePaint, plainNodePaint, type StylePainter } from "./StylePainter";

/** How many mask rows each built `Edge` must stand for before a row pass walks the built edges instead of the rows. */
const EDGE_ROWS_PER_WALK = 64;

/** How much room a framed globe leaves around itself, as a share of its radius: its air's glow. */
const GLOBE_FRAMING = 1.1;

/**
 * How a flat map in 3D is first seen: turned from straight on toward the south by 45 degrees, so
 * the camera looks north across the map and the edges' arcs rise above it.
 */
const FLAT_MAP_TILT = Quaternion.FromUnitVectorsToRef(
    new Vector3(0, 0, -1),
    new Vector3(0, -Math.SQRT1_2, -Math.SQRT1_2),
    new Quaternion(),
);

/** The corners of a box in world space, and what it holds. */
interface FramingBox {
    min: Vector3;
    max: Vector3;
    /** Every node (with half its size) and every label corner (half 0) inside the box. */
    spots: FramingSpot[];
    /**
     * Points a fit keeps in view as well, half 0 each, as flat x, y, z: the curves' points, one plain number apiece
     * rather than a vector and a spot, as a 10,000-node graph of curved edges has 1,370,000 of them (issue #11330).
     */
    points?: number[];
}

/** A framing box's corners alone, kept after a fit to tell whether the extent moved. */
type FittedBox = Pick<FramingBox, "min" | "max">;

/** A selected node as the camera follows it: its `Node`, or a row stored with none (`UpdateManager.selectedPlaces`). */
type SelectedPlace = Pick<Node, "id" | "dragging" | "drawnPosition">;

/**
 * The box the nodes alone occupy: every visible node, where it is in world space, out to its size.
 * This is what the 2D/3D view-mode switch frames. Zoom-to-fit frames {@link framingBox}, which
 * grows this one by the labels.
 *
 * NO MARGIN on top. A fixed one is paid by every graph, labeled or not, and on a small graph it is
 * most of the picture: one world unit on each side moved a two-node graph's camera from 6.0 to 8.6
 * units out. The cameras pad the fit themselves.
 * @param nodes - The nodes to frame; hidden ones are skipped.
 * @param extent - What each node counts as: the box it is drawn in, or its center alone.
 * @param columns - The rows drawn with no `Node`, framed by row; hidden ones are skipped.
 * @returns The corners, or undefined when no node is visible.
 */
export function nodeFramingBox(
    nodes: Iterable<Node>,
    extent: GraphFraming["extent"] = "drawn",
    columns?: ColumnFraming,
): FramingBox | undefined {
    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);
    const spots: FramingSpot[] = [];
    const frame = (lo: Vector3, hi: Vector3): void => {
        // A spot is as wide as the node's widest half, so the turning fit keeps all of it in view.
        const hx = (hi.x - lo.x) * 0.5;
        const hy = (hi.y - lo.y) * 0.5;
        const hz = (hi.z - lo.z) * 0.5;
        spots.push({ pos: new Vector3(lo.x + hx, lo.y + hy, lo.z + hz), half: Math.max(hx, hy, hz) });
        min.minimizeInPlace(lo);
        max.maximizeInPlace(hi);
    };

    for (const box of framedBoxes(nodes, extent)) {
        frame(box.min, box.max);
    }

    if (columns !== undefined) {
        visitColumnBoxes(columns, extent, frame);
    }

    if (spots.length === 0) {
        return undefined;
    }

    // The centers of one node, or of nodes all in one place, enclose nothing to fit: their drawn box is framed instead.
    if (extent === "centers" && min.x === max.x && min.y === max.y) {
        return nodeFramingBox(nodes, "drawn", columns);
    }

    return { min, max, spots };
}

/**
 * A box given by two corners, taken into world space: its eight corners are its spots, which a "turning" fit
 * (`camera.fitBounds`) keeps in view as the camera turns.
 * @param lo - The smallest corner, in the graph's own space.
 * @param hi - The largest corner.
 * @param world - The transform the graph is drawn in (`graph-root`), if any.
 * @returns The box in world space.
 */
function cornerBox(lo: Vector3, hi: Vector3, world: Matrix | undefined): FramingBox {
    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);
    const spots: FramingSpot[] = [];
    for (let i = 0; i < 8; i++) {
        const corner = new Vector3(
            (i & 1) === 0 ? lo.x : hi.x,
            (i & 2) === 0 ? lo.y : hi.y,
            (i & 4) === 0 ? lo.z : hi.z,
        );
        if (world !== undefined) {
            Vector3.TransformCoordinatesToRef(corner, world, corner);
        }

        min.minimizeInPlace(corner);
        max.maximizeInPlace(corner);
        spots.push({ pos: corner, half: 0 });
    }

    return { min, max, spots };
}

/**
 * The rows drawn with no `Node` (`NodeBatches.columnRowIndices`), which a fit frames from the row
 * table: where each is drawn and its half extents, inside the transform the batches draw in.
 */
export interface ColumnFraming {
    readonly rows: Iterable<number>;
    readonly table: RowTable;
    readonly root: TransformNode | null;
    /** Where a row's box is centered about its place, unscaled; the place itself when not given. */
    readonly boxCenterOf?: (row: number) => Readonly<{ x: number; y: number; z: number }> | undefined;
    /** The curves drawn with no `Edge`, whose points can reach outside their nodes' box (`EdgeRowLines.forEachShownCurve`). */
    readonly curves?: (visit: (row: number, points: Float32Array) => void) => void;
}

/**
 * The world box of every visible node, as {@link nodeFramingBox} frames them.
 * @param nodes - The nodes.
 * @param extent - What each counts as.
 * @yields Each box.
 */
function* framedBoxes(nodes: Iterable<Node>, extent: GraphFraming["extent"]): Iterable<{ min: Vector3; max: Vector3 }> {
    for (const node of nodes) {
        // A node the visibility mask has taken off screen keeps its position, but must not
        // stretch the box, or zooming to fit a filtered graph would frame what is hidden.
        if (node.getRenderState() !== "visible") {
            continue;
        }

        // WHERE THE NODE IS NOW, not where it was drawn last time: `framingBounds` computes the
        // world matrix first, because Babylon only refreshes world bounds while it renders and this
        // runs BEFORE that render. In world space, because a node mesh is parented to the
        // "graph-root" transform an XR gesture moves, rotates and scales.
        yield extent === "centers" ? centerOf(node) : node.framingBounds();
    }
}

/**
 * A row drawn with no `Node`, boxed in the transform the batches draw in: the one box zoom-to-fit, the camera views
 * and picking all measure such a row by. A batched row is never turned, so its box is its half extents about its
 * source's box center, which a shape not centered on its origin holds off its place, grown by its border as
 * `Node.framingBounds` grows a node's.
 * @param table - The row table.
 * @param row - The row.
 * @param off - Where its source's box is centered about its place, unscaled; the place itself when not given.
 * @returns Where the row is placed, its box's center and its half extents, all new vectors.
 */
export function columnRowBox(
    table: RowTable,
    row: number,
    off: Readonly<{ x: number; y: number; z: number }> | undefined,
): { place: Vector3; center: Vector3; half: Vector3 } {
    const place = columnCenter(table, row);
    const { half, scale, border } = table.extentOf(row);
    const center = place.clone();
    if (off !== undefined) {
        center.addInPlaceFromFloats(off.x * scale, off.y * scale, off.z * scale);
    }

    return {
        place,
        center,
        half: new Vector3(Math.fround(half.x + border), Math.fround(half.y + border), Math.fround(half.z + border)),
    };
}

/**
 * The world box of every visible row drawn with no `Node`, as {@link nodeFramingBox} frames them.
 * @param columns - The rows, the table they are drawn from and the transform they are drawn in.
 * @param extent - What each counts as.
 * @yields Each box.
 */
export function* columnBoxes(
    columns: ColumnFraming,
    extent: GraphFraming["extent"],
): Iterable<{ min: Vector3; max: Vector3 }> {
    const boxes: { min: Vector3; max: Vector3 }[] = [];
    visitColumnBoxes(columns, extent, (min, max) => boxes.push({ min: min.clone(), max: max.clone() }));
    yield* boxes;
}

/**
 * {@link columnBoxes}, each box handed over in the same two vectors, overwritten for the next row: a fit over 100,000
 * rows made about ten vectors a row, about 35 ms of a 2D/3D switch's first frame (issue #11867).
 * @param columns - The rows, the table they are drawn from and the transform they are drawn in.
 * @param extent - What each counts as.
 * @param visit - Takes each box's corners, valid until it returns.
 */
function visitColumnBoxes(
    columns: ColumnFraming,
    extent: GraphFraming["extent"],
    visit: (min: Vector3, max: Vector3) => void,
): void {
    const { rows, table, root, boxCenterOf } = columns;
    const world = root?.computeWorldMatrix(true);
    const scale = root?.absoluteScaling;
    const min = new Vector3();
    const max = new Vector3();
    const box = new Float64Array(4);
    for (const row of rows) {
        if (table.isHidden(row)) {
            continue;
        }

        const center = columnCenter(table, row);
        if (extent === "centers") {
            if (world !== undefined) {
                Vector3.TransformCoordinatesToRef(center, world, center);
            }

            visit(min.copyFrom(center), max.copyFrom(center));
            continue;
        }

        // as `columnRowBox` boxes the row
        table.boxExtentOf(row, box);
        const drawn = box[0] ?? 0;
        const off = boxCenterOf?.(row);
        if (off !== undefined) {
            center.addInPlaceFromFloats(off.x * drawn, off.y * drawn, off.z * drawn);
        }

        if (world !== undefined) {
            Vector3.TransformCoordinatesToRef(center, world, center);
        }

        const sx = Math.fround(box[1] ?? 0) * (scale?.x ?? 1);
        const sy = Math.fround(box[2] ?? 0) * (scale?.y ?? 1);
        const sz = Math.fround(box[3] ?? 0) * (scale?.z ?? 1);
        visit(
            min.copyFromFloats(center.x - sx, center.y - sy, center.z - sz),
            max.copyFromFloats(center.x + sx, center.y + sy, center.z + sz),
        );
    }
}

/**
 * Where a row drawn with no `Node` is drawn now, inside the transform the batches draw in.
 * @param table - The row table.
 * @param row - The row.
 * @returns A new vector.
 */
function columnCenter(table: RowTable, row: number): Vector3 {
    // Where the lane puts it now: the table takes this frame's lane only when it is drawn, after
    // this measure, as a `Node` is placed before it. A row held off the lane is where it was put.
    const local = table.centerOf(row);
    if (!table.isHeld(row) && !table.laneOf(row, local)) {
        local.copyFrom(table.centerOf(row));
    }

    return local;
}

/**
 * A node's center in the world, as a box with no size: what `extent: "centers"` frames.
 * @param node - The node.
 * @returns The center as both corners.
 */
function centerOf(node: Node): { min: Vector3; max: Vector3 } {
    node.drawnWorldMatrix(true);
    const center = node.drawnWorldPosition;
    return { min: center.clone(), max: center.clone() };
}

/**
 * Grow a box to take in a label plane, wherever it is anchored.
 *
 * Measured from the plane's WORLD bounds rather than from its anchor, so a label above, below,
 * beside or offset from its node -- every `location` and `attachOffset` the label style allows,
 * in 2D and 3D -- counts for exactly the room it takes. Those bounds are only refreshed when the
 * plane's world matrix is computed, and a node label is parented to the node it annotates, so
 * without the forced compute the label would stretch the box to where it was drawn last frame
 * rather than to where its node has just moved (`withoutEyeLine` forces it).
 * @param box - The box to grow.
 * @param labelMesh - The plane, or nothing.
 * @param inside - The hull of the nodes: a label strictly inside it is left out.
 */
function growForLabel(box: FramingBox, labelMesh: LabelPlane | null | undefined, inside: HullOf = noHull): void {
    if (!labelMesh) {
        return;
    }

    // A center label slides onto its node's line of sight for the camera it is seen from; the framing is
    // about to move that camera, so it measures the plane before the slide (see withoutEyeLine).
    withoutEyeLine(labelMesh, () => {
        growForMesh(box, labelMesh, inside);
    });
}

/**
 * Grow a box to take in a mesh's world bounding box, its corners as spots.
 * @param box - The box to grow.
 * @param mesh - The mesh.
 * @param inside - The hull of the nodes: a mesh strictly inside it is left out.
 */
function growForMesh(box: FramingBox, mesh: Mesh | LabelPlane, inside: HullOf = noHull): void {
    const { minimumWorld, maximumWorld, vectorsWorld } = mesh.getBoundingInfo().boundingBox;
    if (framingWalk.skipInside && boxInsideHull(inside(), minimumWorld, maximumWorld)) {
        framingWalk.inside++;
        return;
    }

    for (const corner of vectorsWorld) {
        box.spots.push({ pos: corner.clone(), half: 0 });
    }

    for (const axis of ["x", "y", "z"] as const) {
        box.min[axis] = Math.min(box.min[axis], minimumWorld[axis]);
        box.max[axis] = Math.max(box.max[axis], maximumWorld[axis]);
    }
}

/**
 * Grow a box to take in the points an edge's curve or bends are drawn through, which can reach
 * well outside the box of its two nodes (issue #3097): the last points of `box.points`, which are dropped again
 * when the curve lies strictly inside the hull of the nodes.
 * @param box - The box to grow.
 * @param from - Where the curve's points start in `box.points`, from {@link appendDrawnCurveInWorld}.
 * @param inside - The hull of the nodes: a curve whose box lies strictly inside it is left out.
 */
function growForCurve(box: FramingBox, from: number, inside: HullOf = noHull): void {
    const points = box.points ?? [];
    if (from >= points.length) {
        return;
    }

    const min = { x: Infinity, y: Infinity, z: Infinity };
    const max = { x: -Infinity, y: -Infinity, z: -Infinity };
    for (let at = from; at < points.length; at += 3) {
        min.x = Math.min(min.x, points[at]);
        min.y = Math.min(min.y, points[at + 1]);
        min.z = Math.min(min.z, points[at + 2]);
        max.x = Math.max(max.x, points[at]);
        max.y = Math.max(max.y, points[at + 1]);
        max.z = Math.max(max.z, points[at + 2]);
    }

    // ponytail: the curve's box alone, a few dozen products a curve; a curve hugging the rim of a round layout
    // is kept whole, and the fit drops it if it lies inside the outline it sees (issue #11330).
    if (framingWalk.skipInside && boxInsideHull(inside(), min, max)) {
        framingWalk.inside++;
        points.length = from;
        return;
    }

    box.min.minimizeInPlaceFromFloats(min.x, min.y, min.z);
    box.max.maximizeInPlaceFromFloats(max.x, max.y, max.z);
}

/**
 * The framing walk's work, for the tests that count it (issue #9420). No entry point exports it.
 * `edges` counts the edges {@link framingBox} grew the box by; `skipPlain` false walks every visible edge as
 * before the skip, which the tests compare the box against. `inside` counts the labels and curves left out for lying
 * strictly inside the hull of the nodes, and `skipInside` false keeps them, as before (issue #10728). `hulls` counts
 * the hulls found, one per framing that has a label or curve to test against it (issue #11867). `measures` counts the
 * graph's measures for a fit or a check of one (`UpdateManager.measure`), each a walk of every node (issue #11870).
 */
export const framingWalk = { edges: 0, skipPlain: true, inside: 0, skipInside: true, hulls: 0, measures: 0 };

/** The hull of the nodes a framing leaves out what lies inside of, found when first asked ({@link framingBox}). */
type HullOf = () => InnerHull | null;

/**
 * No hull: nothing is left out.
 * @returns Null.
 */
const noHull: HullOf = () => null;

/**
 * The most rounds a framing takes to size the labels sized on screen for its own camera. Each round
 * shrinks the difference by about the share of the view a label takes, so a handful settle it; the
 * cap only bounds a label as big as the view, which no framing can fit.
 */
const MAX_LABEL_FIT_ROUNDS = 32;

/**
 * How far a box moved: the larger of its two corners' moves.
 * @param a - One box.
 * @param b - The other.
 * @returns The distance.
 */
function boxMove(a: FittedBox, b: FittedBox): number {
    return Math.max(Vector3.Distance(a.min, b.min), Vector3.Distance(a.max, b.max));
}

/**
 * Whether two framing boxes are the same, to a billionth of their size: closer than any pixel.
 * @param a - One box.
 * @param b - The other.
 * @returns True when no corner moved by more than that.
 */
function sameBox(a: FittedBox, b: FittedBox): boolean {
    const tolerance = Math.max(Vector3.Distance(a.min, a.max), Vector3.Distance(b.min, b.max)) * 1e-9;
    return Vector3.Distance(a.min, b.min) <= tolerance && Vector3.Distance(a.max, b.max) <= tolerance;
}

/**
 * The box zoom-to-fit frames: {@link nodeFramingBox} grown by every label on a visible node and
 * every label, arrow caption and curve or bend point on a visible edge, so no label or bent line is
 * cut off by the edge of the viewport. A label's size depends on its text and font, which is why
 * framing runs on data loads and layout changes and NOT on label edits: see `Graph`, which asks
 * for a framing only from those.
 * @param nodes - The nodes to frame; hidden ones and their labels are skipped.
 * @param edges - The edges whose labels to frame; hidden ones are skipped.
 * @param extent - What each node counts as; with its center alone no label is framed.
 * @param columns - The rows drawn with no `Node`, which carry no label.
 * @returns The corners, or undefined when no node is visible.
 */
export function framingBox(
    nodes: Iterable<Node>,
    edges: Iterable<Edge>,
    extent: GraphFraming["extent"] = "drawn",
    columns?: ColumnFraming,
): FramingBox | undefined {
    const box = nodeFramingBox(nodes, extent, columns);

    // Centers frame no label, as a program that fits node centers lets labels run off the canvas.
    if (!box || extent === "centers") {
        return box;
    }

    // A label or a curve strictly inside the hull of the nodes moves no fit: every fit is widest at a corner of the
    // hull of what it frames. A 10,000-node graph of curved edges handed the camera 1,370,000 points, and each fit
    // of a layout switch walked them nine times, about 450 ms (issue #10728).
    // Found at the first label or curve, from every spot: a graph with neither (most large ones) finds none, which at
    // 100,000 rows was about 58 ms of a 2D/3D switch's first frame (issue #11867).
    let hull: InnerHull | null | undefined;
    const inside: HullOf = () => {
        if (hull === undefined) {
            framingWalk.hulls++;
            hull = innerHull(box.spots);
        }

        return hull;
    };
    const points: number[] = [];
    box.points = points;
    for (const node of nodes) {
        if (node.getRenderState() === "visible") {
            growForLabel(box, node.label?.labelMesh, inside);
        }
    }

    for (const edge of edges) {
        if (!edge.isRenderVisible()) {
            continue;
        }

        const from = points.length;
        const curved = appendDrawnCurveInWorld(edge, points) > 0;
        // A straight edge with no text runs between two nodes the box already holds: it cannot widen it. On a
        // moving graph of plain lines that is every edge, so it is left before any growing (issue #9420).
        // ponytail: still one check per edge; a list of the curved and labeled edges, like `placedEdges`, if a
        // million plain edges need the frame back.
        if (
            framingWalk.skipPlain &&
            !curved &&
            edge.label === null &&
            edge.xlabelLabel === null &&
            edge.arrowHeadText === null &&
            edge.arrowTailText === null
        ) {
            continue;
        }

        framingWalk.edges++;
        growForLabel(box, edge.label?.labelMesh, inside);
        growForLabel(box, edge.xlabelLabel?.labelMesh, inside);
        growForLabel(box, edge.arrowHeadText?.labelMesh, inside);
        growForLabel(box, edge.arrowTailText?.labelMesh, inside);
        growForCurve(box, from, inside);
    }

    const world = columns?.root?.getWorldMatrix() ?? null;
    const point = new Vector3();
    columns?.curves?.((_, curve) => {
        const from = points.length;
        for (let at = 0; at < curve.length; at += 4) {
            point.set(curve[at], curve[at + 1], curve[at + 2]);
            if (world !== null) {
                Vector3.TransformCoordinatesToRef(point, world, point);
            }

            points.push(point.x, point.y, point.z);
        }

        growForCurve(box, from, inside);
    });

    return box;
}

/**
 * One set of elements the renderer honors, as the session holds it.
 *
 * A MASK, not a list of ids: membership is one array read per element, the bytes are bounded at
 * the element count however many elements are in the set, and the `version` counter is what lets
 * a render loop decide in ONE integer comparison that nothing has moved. An id list would cost a
 * hash lookup per element per frame and would have to be rebuilt every time the set changed.
 */
interface ViewMaskSource {
    /**
     * The nodes in the set.
     * @returns The live mask.
     */
    nodes(): ElementMask<NodeId>;
    /**
     * The edges in the set.
     * @returns The live mask.
     */
    edges(): ElementMask<EdgeId>;
}

/**
 * What the renderer reads to decide what is drawn, and what is drawn as selected.
 *
 * Both members are optional and an absent one means "this session says nothing about it": no
 * visibility source draws the whole graph, and no selection source draws no highlight. That is
 * the honest default rather than a guess, because a renderer that invented a mask would hide
 * elements nobody asked it to hide.
 */
export interface ViewMasks {
    /** What is selected, or absent when nothing in this session owns a selection. */
    readonly selection?: ViewMaskSource;
    /** What is visible -- the DATA scope, never the render set -- or absent when nothing hides. */
    readonly visibility?: ViewMaskSource;
    /**
     * Whether hidden nodes should still be drawn faintly instead of vanishing.
     *
     * Read on every pass rather than captured, because it is a flag a reader toggles and the
     * renderer has to notice the toggle without being told twice.
     * @returns True when hidden nodes are drawn as context.
     */
    readonly showContext?: () => boolean;
    /**
     * Whether `visibility` draws more than is visible now: what lies outside a time window, for
     * the style layers to hide or ghost, or what a held filter condition would remove.
     * Read on every pass: switching it swaps which mask `visibility` answers with, so the next pass
     * walks everything rather than trusting a version from the other mask.
     * @returns True while ghosts are drawn.
     */
    readonly ghost?: () => boolean;
    /**
     * Whether a time window is in force. While one is, the batches upload the slots a step wrote
     * rather than whole buffers.
     * @returns True while a window is in force.
     */
    readonly timeWindow?: () => boolean;
    /**
     * What edges fade by age with (the timeline's `ageFade`), read once a frame.
     * @returns The ages and the window, or null while nothing fades.
     */
    readonly ageFade?: () => EdgeAgeFade | null;
}

/** The version a mask that is not there reports, which no real mask can hold. */
const NO_MASK_VERSION = -1;

/**
 * Below one waiting node in this many, a paint step looks each waiting row's `Node` up by itself
 * rather than listing every node by its row first (issue #9164).
 */
const FEW_ROWS = 64;

/**
 * Up to this many nodes, a running layout under renderPath "batched" is framed by walking its rows, as "objects"
 * frames it, not from its published box ({@link UpdateManager.envelopeFraming}). The box's eight corners centered
 * the drawing in perspective differently from its nodes, so a small graph's moving camera stood off the one
 * "objects" gives. The walk, with the camera's centering over every node, costs about what this many rows
 * cost "objects" every frame; the box is what makes a large graph's framing cheap.
 */
const WALKED_FRAMING_NODES = 1000;

/** The frame a layout step stands for: one step per frame at 60 Hz. See `updateLayout`. */
const NOMINAL_FRAME_MS = 1000 / 60;

/**
 * The most step rounds one frame takes to catch up: a frame of 200 ms or more owes 12. Above it,
 * as after a hidden tab's first frame, the rest of the time is dropped rather than owed.
 */
const MAX_CATCH_UP_ROUNDS = 12;

/**
 * The most time one frame spends on layout catch-up rounds, however slow the frame before it was.
 *
 * Half the previous frame was the only bound before, and it feeds itself on a slow CPU: a frame of
 * 1 s owes 12 rounds and may spend 500 ms on them, which keeps the next frame at 1 s. An iPad
 * running a 3,000 node force layout drew a frame a second that way. With an absolute budget the
 * page keeps drawing and answering input, and the layout takes longer in wall time to settle --
 * at the same step and in the same place, because whole rounds are only ever deferred.
 */
const LAYOUT_FRAME_BUDGET_MS = 40;

/**
 * How long one frame spends applying a repaint before it leaves the rest for the next frame.
 *
 * A finished run's layer repaints every node, and building and applying 3,214 nodes' paint took
 * one 450 ms frame at a 6x CPU throttle, the stand-in for an iPad. The session's style pass already
 * yields between slices; this is the renderer's half of the same rule. The picture is not final
 * (`graph-frame-stable` waits) until every batch is drawn.
 */
const STYLE_FRAME_BUDGET_MS = 16;

/**
 * The share of a frame a repaint may take on top of it, while frames are short.
 *
 * A fixed 16 ms is right while frames are short, and starves the repaint when they are long for
 * another reason -- a software GPU, a scene of 50,000 nodes: at a frame every 1.5 s, 16 ms of paint
 * per frame was 1% of the time, and a 50,000 node preview took minutes to reach the screen. A
 * quarter of the last frame settles at a third of the frame's own drawing (the frame grows by a
 * third, never doubles).
 */
const STYLE_FRAME_SHARE = 0.25;

/**
 * How long a frame has to take before a repaint takes as long as the frame drew.
 *
 * Spreading a repaint keeps frames short only while painting is what makes them long; when the
 * drawing does, every extra frame costs a whole drawing. A frame of 100 ms is already under ten a
 * second, and a quarter share there spends four fifths of the repaint's time drawing pictures
 * nobody waits for: the selection workspace on 50,000 nodes drew 28 frames of 170 ms to apply
 * 1.2 s of paint, 4.7 s in all, on the development machine's GPU (#5753). Past this, a repaint
 * takes the frame's own length, so a frame at most doubles and the repaint ends in a few of them.
 * No upper limit: a cap of 250 ms held a repaint of 50,000 nodes at its 32 frames on software
 * rendering, 4.5 s each, 150 s and more for what a few seconds of paint could have done (#5816).
 */
const SLOW_FRAME_MS = 100;

/**
 * How long one frame spends applying a repaint while the draw is held on the `"batched"` path.
 *
 * A held draw (`DataManager.drawHeld`) shows nothing until the repaint ends, so a frame between is
 * only a wait: 16 ms of paint ran just past the next vsync and idled to the one after, and a load of
 * 100,000 nodes spent half of its 32 paint frames idle. Three frames' worth is still a short task.
 */
const HELD_STYLE_FRAME_BUDGET_MS = 48;

/**
 * How long one frame spends applying a repaint, from how long the last frame took.
 * @param frameMs - The last frame's length.
 * @param heldBatched - Whether the draw is held on the `"batched"` path, so no frame shows the paint.
 * @returns The budget: {@link STYLE_FRAME_BUDGET_MS} for a short frame ({@link HELD_STYLE_FRAME_BUDGET_MS}
 *     while held), a share of a longer one, and a slow frame's own length.
 */
export function styleBudgetFor(frameMs: number, heldBatched = false): number {
    if (frameMs >= SLOW_FRAME_MS) {
        return frameMs;
    }

    return Math.max(heldBatched ? HELD_STYLE_FRAME_BUDGET_MS : STYLE_FRAME_BUDGET_MS, frameMs * STYLE_FRAME_SHARE);
}

/** How many nodes are painted between two looks at the clock. */
const NODE_PAINT_BATCH = 128;

/** How many nodes the frame that puts the nodes in view first paints whatever the clock says (`syncNodeStyles`). */
const FIRST_VIEW_PAINT = 32;

/** How many rows a recolor on the `"batched"` path takes at a time once it knows it is one (`paintNodeBatch`). */
const RECOLOR_CHUNK = 4096;

/**
 * The share of the nodes past which a frame walks every edge rather than finding the moved nodes'
 * edges one node at a time, a lookup that costs several times one step of the walk.
 */
const MOST_MOVED_SHARE = 1 / 16;

/** How many edges are painted between two looks at the clock. */
const EDGE_PAINT_BATCH = 1024;

/**
 * The most frames a repaint of a large graph is spread over: a frame's batch is never less than
 * this share of the graph. A batch has costs in proportion to the scene, not to the batch (a
 * rebuilt node's teardown passes over every scene list), and a graph of 50,000 nodes and 200,000
 * edges painted in fixed batches took about 390 frames and 12 s to show one view switch. With this
 * floor a frame there paints for about 60 ms, still a short task, and the switch takes 32 frames.
 */
export const REPAINT_FRAMES = 32;

/**
 * Partition some values about the value at the middle of a range: those below it to the left, those above to the right.
 * @param values - The values, reordered.
 * @param lo - The range's first place.
 * @param hi - Its last place.
 * @returns The end of the left part and the start of the right; the places between hold the pivot.
 */
function partitionAround(values: Float64Array, lo: number, hi: number): [number, number] {
    const pivot = values[(lo + hi) >> 1];
    let i = lo;
    let j = hi;
    while (i <= j) {
        while (values[i] < pivot) {
            i++;
        }
        while (values[j] > pivot) {
            j--;
        }
        if (i <= j) {
            const swap = values[i];
            values[i++] = values[j];
            values[j--] = swap;
        }
    }
    return [j, i];
}

/**
 * The `k`-th smallest of some values (0 the smallest), found by partitioning them in place rather than sorting them.
 * @param values - The values, reordered.
 * @param k - Which one, from 0.
 * @returns The value.
 */
function kthSmallest(values: Float64Array, k: number): number {
    let lo = 0;
    let hi = values.length - 1;
    while (lo < hi) {
        const [j, i] = partitionAround(values, lo, hi);
        if (k <= j) {
            hi = j;
        } else if (k >= i) {
            lo = i;
        } else {
            break;
        }
    }
    return values[k];
}

/**
 * The places of the `count` smallest distances, smallest first, equal ones in the order they came: the first `count`
 * of a stable sort of every distance, without sorting every one with a comparison of its own.
 * @param distances - The distances.
 * @param count - How many to keep.
 * @returns Their places in `distances`.
 */
function nearestFirst(distances: readonly number[], count: number): number[] {
    let kept: number[];
    if (distances.length <= count) {
        kept = distances.map((_distance, at) => at);
    } else {
        // The largest distance kept, selected rather than sorted (a sort of 100,000 distances was about 8 ms of the
        // first frame of a repaint, issue #11868): those below it, then as many equal to it as there is room for, in
        // the order they came.
        const cut = kthSmallest(Float64Array.from(distances), count - 1);
        kept = [];
        distances.forEach((distance, at) => {
            if (distance < cut) {
                kept.push(at);
            }
        });
        for (let at = 0; at < distances.length && kept.length < count; at++) {
            if (distances[at] === cut) {
                kept.push(at);
            }
        }
    }
    return kept.sort((a, b) => (distances[a] ?? 0) - (distances[b] ?? 0) || a - b);
}

/** What an unbound renderer reads: no selection, no filter, nothing hidden. */
const EMPTY_MASKS: ViewMasks = Object.freeze({});

/** Rows a time window's slide moved, as {@link inRowOrder} hands them on. */
type Rows = readonly number[] | Uint32Array;

/**
 * The projection input a view-sized node's scale reads: the ortho height of an orthographic
 * camera, else the field of view.
 * @param camera - The camera.
 * @returns The ortho height or the field of view.
 */
function projectionOf(camera: Camera): number {
    return camera.mode === Camera.ORTHOGRAPHIC_CAMERA ? (camera.orthoTop ?? 0) - (camera.orthoBottom ?? 0) : camera.fov;
}

/**
 * A slide's rows sorted into row order. A slide lists them in the order they crossed the window,
 * which is time order and scatters them over the rows; nodes, edges and their batch slots are laid
 * out about in row order, so walking the rows in order reads memory forward rather than at random.
 * A jump over 40,000 edge rows (test/browser/timeline-frame-bench.ts) showed and hid them in 21 ms
 * this way and in 29 ms in the slide's order (issue #6025). A row listed twice is harmless: the
 * second visit finds the state already applied.
 * @param rows - The rows, or null when they are not known.
 * @returns The rows in row order, or null.
 */
function inRowOrder(rows: readonly number[] | null): Rows | null {
    return rows === null || rows.length < 2 ? rows : Uint32Array.from(rows).sort();
}

/**
 * Configuration for the UpdateManager
 */
interface UpdateManagerConfig {
    /**
     * Number of layout steps to perform per update
     */
    layoutStepMultiplier?: number;

    /**
     * Whether to automatically zoom to fit on first load
     */
    autoZoomToFit?: boolean;

    /**
     * Minimum bounding box size to trigger zoom to fit
     */
    minBoundingBoxSize?: number;
}

/**
 * Manages the update loop logic for the graph
 * Coordinates updates across nodes, edges, layout, and camera
 */
export class UpdateManager implements Manager {
    private needsZoomToFit = false;
    /** Whether this pass moved the camera towards the selection; see `followSelection`. */
    private followingSelection = false;
    /**
     * The selection the camera is still gliding to: once the selection is cleared mid-glide, the
     * glide carries on to it; see `followSelection`.
     */
    private glidingTo: readonly SelectedPlace[] = [];
    /**
     * Whether `camera.autoRotate` turned the camera on the last pass. It keeps a graph drawn on
     * demand drawing, and nothing else: the picture is finished when the layout and the styles
     * are, however the camera moves, so `graph-frame-stable` is not held back by it.
     */
    autoTurning = false;
    /** Whether motion is reduced, which keeps `camera.autoRotate` from turning; set by the graph. */
    reducedMotion = false;
    /**
     * Whether a tour holds the camera: `camera.autoRotate` and the glide to the selection wait
     * until it ends, so a hold stands still. Set by the graph while a tour plays or records.
     */
    cameraHeld = false;
    /** The longest frame the auto-rotation turns for, so a tab coming back does not jump. */
    private static readonly MAX_TURN_MS = 100;
    /** `camera.autoRotate` and `camera.autoRotateResume` as the last pass read them; a change ends the reader's pause. */
    private autoTurnSetting = "";
    private hasZoomedToFit = false;

    /**
     * Whether the session's derivation lane has a pass running or waiting: a change written to
     * project state that has not reached the picture yet. Its hooks are awaited one by one, the
     * graph and layout hooks before the styles hook asks for the repaint, so for frames on end a
     * style stack can be written while no style pass says it is painting. Set by the graph that
     * owns the lane; a context with no session has nothing on its way.
     * @returns True while a pass is running or waiting to run.
     */
    deriving: () => boolean = () => false;

    /**
     * An outstanding request to frame the graph on the next frame that can.
     *
     * Separate from {@link UpdateManager.needsZoomToFit}, which only says that auto-framing is
     * switched on, and separate from the periodic cadence below, which asks whether enough layout
     * steps have gone by. Somebody ASKING -- a fresh data load, a layout change, the element's own
     * re-frame once the layout has truly settled, or a consumer calling `zoomToFit()` -- is not a
     * question about cadence, and answering it with the cadence's rules made every request that
     * arrived after the layout stopped silently do nothing.
     */
    private forceZoomToFit = false;
    /** Whether the outstanding request came from a consumer's `zoomToFit()`, not the element. */
    private explicitZoomToFit = false;
    private readonly config: Required<UpdateManagerConfig>;
    private layoutStepCount = 0;
    /** The engine the last layout frame stepped, so a new one's first frame takes one round: see `updateLayout`. */
    private steppedEngine: WeakRef<LayoutEngine> | undefined;
    private readonly minLayoutStepsBeforeZoom = 10;
    private lastZoomStep = 0;
    private wasSettled = false;

    /**
     * Where an accelerated simulation's nodes were drawn at its last measured landing, for
     * `minDelta`. See `landedMoveBelow`.
     */
    private lastLanding: {
        engine: SimulationLayoutEngine;
        landed: number;
        positions: Map<number, { x: number; y: number; z: number }>;
    } | null = null;

    /** Where the two masks are read from, or null while nothing has been bound. */
    private viewMasks: ViewMasks | null = null;
    /** Whether the scene's batches are uploading only what they wrote. */
    private rangedUploads = false;

    /** The mask versions the meshes on screen were last brought into line with. */
    private appliedNodeSelection = NO_MASK_VERSION;
    private appliedEdgeSelection = NO_MASK_VERSION;
    private appliedNodeVisibility = NO_MASK_VERSION;
    private appliedEdgeVisibility = NO_MASK_VERSION;
    private appliedShowContext = false;
    private appliedGhost = false;
    private appliedAnything = false;

    /** The node and edge sets (`DataManager.nodeVersion`, `edgeVersion`) the masks were applied to. */
    private appliedNodeSet = NO_MASK_VERSION;
    private appliedEdgeSet = NO_MASK_VERSION;

    /**
     * The nodes and edges the last pass drew as selected. A pass where only the selection moved
     * un-selects these and selects the mask's members, so its cost is the size of the two
     * selections rather than of the graph (issue #2899).
     */
    private drawnSelectedNodes = new Set<Node>();
    private drawnSelectedEdges = new Set<Edge>();

    /**
     * The edge masks the last pass read: an `Edge` built for a row line's row takes them, and a row
     * line draws no row they hide or select, having no mask of its own.
     */
    private edgeVisibilityMask: ElementMask<EdgeId> | null = null;
    private edgeSelectionMask: ElementMask<EdgeId> | null = null;

    /**
     * Whether the state the most recent update pass left behind is a finished picture: the layout
     * has stopped, no framing is outstanding that could still move the camera, no style work is
     * queued, and every drawn mesh has its shader. It says nothing about what is on screen -- a
     * pass computes the state, a render draws it -- which is why
     * {@link UpdateManager.frameIsStable} is a different flag.
     */
    private stateIsFinished = false;

    /**
     * The record of work that will still change the picture, and its picture counter (issue
     * #3546). Every source of such work is entered here, as a token or a watch; see PendingWork.
     */
    readonly pending = new PendingWork();

    /** The picture counter at the last frame drawn while nothing was pending; -1 before one. */
    private finishedEpoch = -1;

    /** How many meshes the scene held when {@link UpdateManager.finishedEpoch} was taken. */
    private finishedMeshCount = -1;

    /**
     * Whether the frame most recently DRAWN drew the finished picture: one was drawn while nothing
     * was pending, and nothing has changed the picture since (the counter has not moved).
     *
     * This is the one a consumer waits on, so "the layout converged" and "the camera was framed"
     * and "somebody actually painted it" are all behind it.
     * @returns True when the frame on screen was drawn at the current picture counter.
     */
    private get drawnFrameIsFinished(): boolean {
        // The mesh count as well as the counter: Babylon announces a new mesh a timer AFTER it is
        // built (`Scene.addMesh` defers `onNewMeshAddedObservable` with `setTimeout`), so a wait
        // asked for in that gap -- a tooltip the pointer just brought up -- found the counter
        // unmoved and resolved on the frame from before the mesh (issue #5139). A removal is
        // announced at once and moves the counter, so a count that only grew cannot be missed.
        return (
            this.finishedEpoch === this.pending.epoch &&
            this.finishedMeshCount === this.graphContext.getScene().meshes.length
        );
    }

    /**
     * Whether the outstanding framing request has nothing it could frame.
     *
     * A request survives a pass that finds no visible nodes, on purpose -- it waits for nodes to
     * appear rather than being spent on an empty graph. Without this flag that patient request
     * would read as "the camera is about to move", and an empty graph would never be reported
     * finished at all.
     */
    private framingHasNothingToFrame = false;

    /**
     * The inputs the last fit read when it landed -- the view insets, the fit insets and bounds,
     * and the canvas size -- kept until the picture it framed is reported final, or null.
     *
     * A fit reads its inputs when it lands, not when it is asked for. An input written after it
     * landed and before the frame that shows it -- a key card mounting on an application's own
     * schedule -- left the picture called final on a framing of stale inputs, and whether the
     * write came before or after the fit depended on the machine's speed (issues #3372, #4218).
     * A change to one of them in that window owes the fit again. Once the picture was final, an
     * input change moves nothing, as `setViewInsets` documents -- except a canvas resize with
     * `camera.refitOnResize` on, which the graph frames again itself while the camera is still
     * where a fit left it (issue #5097).
     */
    private fitRead: string | null = null;

    /** Watches the scene for a frame being drawn, so a finished state can be promoted. */
    private drawWatcher: Nullable<Observer<Scene>> = null;
    private drawPhaseWatcher: Nullable<Observer<Scene>> = null;
    /**
     * Whether every drawn mesh had its shader when the frame now being drawn started drawing.
     *
     * Asked at the start of the draw, not after it: work done inside the frame before the draw --
     * a `node.texture` picture landing repaints its nodes with a fresh material from
     * `onBeforeRenderObservable` -- can hand a mesh a shader that is not compiled yet, so the
     * frame silently skips it, and by the time the frame has drawn the shader is ready and the
     * frame without the mesh would be called final (issue #4237).
     */
    private drewWithEveryShader = false;

    /**
     * Whether a frame has drawn the graph's nodes since the graph last held none; see
     * {@link UpdateManager.graphIsDrawn}.
     */
    private nodesDrawn = false;

    /** Whether the frame now being drawn has every node mesh's shader, while none has been drawn. */
    private drawingNodes = false;

    /** Watches the engine for a new canvas size; see {@link UpdateManager.viewMoved}. */
    private resizeWatcher: Nullable<Observer<AbstractEngine>> = null;

    /** Watch the scene for meshes built or taken down; see {@link UpdateManager.watchFrames}. */
    private meshAddedWatcher: Nullable<Observer<AbstractMesh>> = null;
    private meshRemovedWatcher: Nullable<Observer<AbstractMesh>> = null;
    /** The scene's meshes that are not instances, for {@link UpdateManager.everyDrawnMeshIsReady}. */
    private sourceMeshes: SceneSourceMeshes | null = null;

    /**
     * Creates a new update manager
     * @param eventManager - Event manager for emitting update events
     * @param statsManager - Stats manager for performance tracking
     * @param layoutManager - Layout manager for graph layout
     * @param dataManager - Data manager for nodes and edges
     * @param camera - Camera manager for view control
     * @param graphContext - Graph context for accessing shared resources
     * @param config - Optional configuration
     */
    constructor(
        private readonly eventManager: EventManager,
        private readonly statsManager: StatsManager,
        private readonly layoutManager: LayoutManager,
        private readonly dataManager: DataManager,
        private camera: CameraManager,
        private readonly graphContext: GraphContext,
        config: UpdateManagerConfig = {},
    ) {
        this.config = {
            layoutStepMultiplier: config.layoutStepMultiplier ?? 1,
            autoZoomToFit: config.autoZoomToFit ?? true,
            minBoundingBoxSize: config.minBoundingBoxSize ?? 0.1,
        };

        // A picture is only final once it has been DRAWN in its final state, and the scene is the
        // only thing that knows a draw finished. Watching the scene -- rather than counting update
        // passes -- is what keeps the flag honest when frames are pumped by hand: `stepFrames`
        // draws nothing and promotes nothing, `renderFrames` draws and promotes.
        this.watchOwnWork();
        this.watchFrames();
    }

    /**
     * Lend the scene's node shader drawing the bulk repaint, so nodes waking on a shader that
     * became drawable are rebuilt together rather than one dispose at a time.
     */
    private lendShaderRepaint(): void {
        NodeShaderDrawing.lendRepaint(this.graphContext.getScene(), (nodes) => {
            this.repaintNodes(nodes as readonly Node[]);
        });
        // An edge drawn again because a shader became drawable takes new slots, which only an
        // edge walk places.
        EdgeShaderDrawing.lendWalk(this.graphContext.getScene(), () => {
            this.forceEdgeWalk();
        });
    }

    /**
     * Draw nodes again from the paints the session holds for them, as a style pass does: every
     * mesh about to be rebuilt disposed together first, the edges of the resized nodes found in
     * one walk. For a change the style stack did not make -- a shader a node names became drawable.
     * @param nodes - The nodes.
     * @internal
     */
    repaintNodes(nodes: readonly Node[]): void {
        const painter = this.graphContext.getStylePainter?.();
        if (painter?.owns !== true) {
            return;
        }

        const painted: [Node, NodePaint][] = [];
        for (const node of nodes) {
            // Mid-pass, queued for the frame after it (`StylePainter.settledNodePaint`).
            const paint = node.isDisposed() ? null : painter.settledNodePaint(node.index);
            if (paint !== null) {
                painted.push([node, paint]);
            }
        }

        // A node that became a sprite's pick proxy changed shape: its edges stop at the new surface.
        const { resized } = this.paintNodes(painted);
        if (resized.size > 0) {
            this.remeasureEdgesOf(resized);
        }
        this.graphContext.getMeshCache().prune();
        this.sceneChanged = true;
    }

    /**
     * Follows the graph onto the scene and camera of the renderer chosen at init, which replace
     * the ones this manager was built with. The old scene is disposed, and its watcher with it.
     * @param camera - The new scene's camera manager.
     */
    rebindScene(camera: CameraManager): void {
        this.camera = camera;
        // The new scene's switch starts off, so the next pass must write it if a window is in force.
        this.rangedUploads = false;
        this.readyAt = null;
        this.passReadyAt = null;
        this.watchFrames();
    }

    /**
     * Watch the current scene for drawn frames and its engine for a new canvas size. A canvas of a
     * new size draws the graph at a new aspect, so the frame drawn before it is no longer final.
     */
    private watchFrames(): void {
        const scene = this.graphContext.getScene();
        attachPendingWork(scene, this.pending);
        // On every scene the graph draws into, the one WebGPU opens included: set only on the first, a picture that
        // landed on the WebGPU scene after the list of what is drawn froze never thawed it, and the frozen list kept
        // drawing the node without its picture (#11193).
        scene.metadata ??= {};
        (scene.metadata as GraphSceneMetadata).thawActiveMeshes = () => {
            this.thawActiveMeshes();
        };
        // A request still unanswered, not the follow of a moving layout: once the camera has framed the graph, a
        // label made while the layout runs is uploaded where it is made, as the camera stands close to where it ends.
        (scene.metadata as GraphSceneMetadata).framingOwed = () => this.forceZoomToFit;
        this.drawWatcher = scene.onAfterRenderObservable.add(() => {
            this.noteFrameDrawn();
        });
        this.drawPhaseWatcher = scene.onBeforeDrawPhaseObservable.add(() => {
            if (!this.nodesDrawn) {
                this.drawingNodes = this.dataManager.nodes.size > 0 && this.drawnMeshesAreReady(true);
            }
            this.drewWithEveryShader =
                !this.stateIsFinished || this.drawnFrameIsFinished || this.drawnMeshesAreReady(true);
        });
        // Not a camera move: a new canvas size resizes the effect layers' targets, so their readiness is asked again.
        this.resizeWatcher = scene.getEngine().onResizeObservable.add(() => {
            this.pending.changed();
        });
        // A mesh built or taken down changes the picture wherever it happens -- in a pass, or
        // outside one, as a tooltip the pointer brings up does (issue #3287) -- so the frame drawn
        // before it is not the final one. A new mesh's shader is then waited for as well.
        const pictureChanged = (): void => {
            this.pending.changed();
        };
        // Babylon announces a new mesh a timer after it is built, so the finished frame may already
        // have drawn it: its count still matches and nothing was removed since (a removal moves the
        // counter), so the scene holds the meshes it drew. Moving the counter then made a wait for
        // the final picture start over and wait out two more frames and their fences: about 40 ms
        // of selecting a node at 10k nodes.
        // A label plane's own mesh, built when its label leaves the label atlas, draws the label the atlas drew: the
        // view changed, not what is drawn (see labelPlaneMeshCount).
        this.meshAddedWatcher = scene.onNewMeshAddedObservable.add((mesh) => {
            if (this.drawnFrameIsFinished) {
                return;
            }
            if (isLabelPlaneMesh(mesh)) {
                this.pending.viewChanged();
            } else {
                this.pending.changed();
            }
        });
        this.meshRemovedWatcher = scene.onMeshRemovedObservable.add(pictureChanged);
        this.watchHandDrawnFrames(scene);
        this.lendShaderRepaint();
    }

    /**
     * Initialize the update manager
     * @returns Promise that resolves when initialization is complete
     */
    async init(): Promise<void> {
        // UpdateManager doesn't need async initialization
        return Promise.resolve();
    }

    /**
     * Dispose the update manager
     */
    dispose(): void {
        const scene = this.graphContext.getScene();
        scene.onAfterRenderObservable.remove(this.drawWatcher);
        scene.onBeforeDrawPhaseObservable.remove(this.drawPhaseWatcher);
        scene.getEngine().onResizeObservable.remove(this.resizeWatcher);
        scene.onNewMeshAddedObservable.remove(this.meshAddedWatcher);
        scene.onMeshRemovedObservable.remove(this.meshRemovedWatcher);
        scene.onBeforeRenderObservable.remove(this.watchingHeld);
        this.sourceMeshes?.dispose();
        this.sourceMeshes = null;
    }

    /**
     * Say where the renderer reads the selection and visibility masks from.
     *
     * Binding is how the element's own model reaches the render loop: the masks belong to the
     * session, one per dataset, and every view of that dataset honors the same two. Passing null
     * unbinds them, which draws the whole graph with no highlight.
     * @param masks - The two mask sources, or null.
     */
    bindViewMasks(masks: ViewMasks | null): void {
        this.viewMasks = masks;
        this.invalidateViewMasks();
    }

    /**
     * Forget which mask versions the meshes are in line with, so the next pass writes all of them.
     *
     * The pass calls this itself whenever a node or edge render object was added or removed --
     * a load, a clear, an undo -- because a new object starts drawn and unselected whatever the
     * masks say, and a mask's version does not move when it merely grows by rows outside the set
     * (issue #2953). A 2D/3D switch needs nothing: it rebuilds the meshes of the same objects,
     * and each one puts its own render state back on its new mesh.
     */
    invalidateViewMasks(): void {
        this.appliedNodeSelection = NO_MASK_VERSION;
        this.appliedEdgeSelection = NO_MASK_VERSION;
        this.appliedNodeVisibility = NO_MASK_VERSION;
        this.appliedEdgeVisibility = NO_MASK_VERSION;
        this.appliedAnything = false;
        this.drawnSelectedNodes.clear();
        this.drawnSelectedEdges.clear();
    }

    /**
     * Invalidate the masks when the set of render objects has changed since they were applied.
     */
    private followElementSets(): void {
        const { edgeVersion } = this.dataManager;
        // A Node built for a row already drawn with no Node is put in line with the masks by
        // adoptBuiltNode, so it is no new render object: under "batched" a full walk of every edge
        // for each one built would be the walk a time step exists to avoid.
        const nodeVersion = this.dataManager.nodeVersion - dataManagerInternals.lateNodeVersions(this.dataManager);
        if (nodeVersion === this.appliedNodeSet && edgeVersion === this.appliedEdgeSet) {
            return;
        }

        // An edit that names the pairs whose edges came or went leaves the other edges as the masks
        // left them: only that pair's edges are put in line, once the masks are read (issue #9164).
        const changed = this.edgesOfChangedPairs(edgeVersion);
        if (changed === null) {
            this.invalidateViewMasks();
        } else {
            if (nodeVersion !== this.appliedNodeSet) {
                this.appliedNodeSelection = NO_MASK_VERSION;
                this.appliedNodeVisibility = NO_MASK_VERSION;
                this.drawnSelectedNodes.clear();
            }

            pushAll(this.edgesToMask, changed);
        }

        this.appliedNodeSet = nodeVersion;
        this.appliedEdgeSet = edgeVersion;
    }

    /**
     * The built edges of the pairs whose edges came or went since the masks were last applied.
     * @param edgeVersion - The edge set's version now.
     * @returns The edges; or null when the masks have to be applied to every edge again.
     */
    private edgesOfChangedPairs(edgeVersion: number): Edge[] | null {
        if (!this.appliedAnything) {
            return null;
        }

        if (edgeVersion === this.appliedEdgeSet) {
            return [];
        }

        const pairs = this.dataManager.edgeSetChangesSince(this.appliedEdgeSet);
        // Read before any mask or edge is touched this frame, so a freeze it needs lands here.
        const joined = pairs === null ? null : this.dataManager.builtEdgesOfPairs(pairs, true);
        return joined === null ? null : joined.flatMap(({ edges }) => edges);
    }

    /** The edges of pairs an edit changed, put in line with the masks at the next {@link syncViewMasks}. */
    private edgesToMask: Edge[] = [];

    /**
     * Put the edges an edit changed in line with the masks: shown and not selected when no edge is
     * hidden or selected; otherwise every edge is walked, as any change to the edge set did.
     * @param edgeVisibility - The edge visibility mask.
     * @param edgeSelection - The edge selection mask.
     */
    private maskChangedEdges(
        edgeVisibility: ElementMask<EdgeId> | null,
        edgeSelection: ElementMask<EdgeId> | null,
    ): void {
        const edges = this.edgesToMask;
        if (edges.length === 0) {
            return;
        }

        this.edgesToMask = [];
        // The element always holds a visibility mask; one that shows every edge hides none.
        const hidesSome = edgeVisibility !== null && edgeVisibility.size < this.dataManager.edges.size;
        if (hidesSome) {
            this.appliedEdgeSelection = NO_MASK_VERSION;
            this.appliedEdgeVisibility = NO_MASK_VERSION;
            this.drawnSelectedEdges.clear();
            return;
        }

        // A selection is followed edge by edge: each changed edge takes its mark from the mask, and
        // is remembered as drawn selected so the next selection change takes it off again.
        for (const edge of edges) {
            if (edge.index === INVALID_INDEX) {
                continue;
            }

            const selected = edgeSelection?.has(edge.index) === true;
            if (selected) {
                this.drawnSelectedEdges.add(edge);
            } else {
                this.drawnSelectedEdges.delete(edge);
            }

            const revealed = edge.setRenderVisible(true);
            if (edge.setSelected(selected) || revealed) {
                this.edgesToPlace.push(edge);
                this.sceneChanged = true;
                if (this.hasSupportPoint(edge)) {
                    this.forceEdgeWalk();
                }
            }
        }
    }

    /**
     * Switch the scene's batches to uploading only what they wrote while a time window is in force.
     * With no window, the switch was never touched and this writes nothing.
     * @param masks - What the renderer reads.
     */
    private followTimeWindow(masks: ViewMasks): void {
        const ranged = masks.timeWindow?.() === true;
        if (ranged !== this.rangedUploads) {
            this.rangedUploads = ranged;
            batchUploadFrames.rangedUploads(this.graphContext.getScene()).on = ranged;
        }
    }

    /**
     * Hand the scene's lines the fade by age the session asks for: whether it is on, the edges'
     * ages and the window the uniform carries. With the setting at 1 the state is never touched
     * and every line keeps today's program.
     * @param masks - What the renderer reads.
     */
    private followAgeFade(masks: ViewMasks): void {
        batchUploadFrames.edgeAges(this.graphContext.getScene()).track = true;
        if (!this.ageFadeOwed(masks)) {
            return;
        }

        // Nothing else asks a graph drawn on demand for a frame: no mask moves.
        this.pending.changed();
        const fade = UpdateManager.ageFadeOf(masks);
        const state = batchUploadFrames.edgeAges(this.graphContext.getScene());
        const was = state.on;
        state.on = fade !== null;
        if (fade !== null) {
            state.ages = fade.ages;
            state.window[0] = fade.from;
            state.window[1] = fade.to;
            state.window[2] = fade.fade;
            state.switched = this.ageSwitched;
        }

        // A pulled line carries no age (`Edge.pullsLine`): on "batched", turning the fade on or
        // off moves the plain edges between the pulled and the placed line.
        if (state.on !== was && (this.graphContext.getNodeBatches?.() ?? null) !== null) {
            for (const edge of this.builtEdges()) {
                edge.updateStyle();
            }

            // A row line carries no age either: each row takes its `Edge`, painted as it is built.
            if (state.on) {
                for (const row of this.graphContext.getEdgeRowLines?.()?.rows() ?? []) {
                    this.buildRowEdge(row);
                }
            }

            this.forceEdgeWalk();
            this.meshesAdded();
        }
    }

    /**
     * The fade by age the session asks for.
     * @param masks - What the renderer reads.
     * @returns The fade, or null for none.
     */
    private static ageFadeOf(masks: ViewMasks): EdgeAgeFade | null {
        return masks.ageFade?.() ?? null;
    }

    /**
     * Whether the fade by age the session asks for differs from the one the lines draw with.
     * @param masks - What the renderer reads.
     * @returns True when the next pass has a fade to hand the lines.
     */
    private ageFadeOwed(masks: ViewMasks): boolean {
        const fade = UpdateManager.ageFadeOf(masks);
        const { on, ages, window } = batchUploadFrames.edgeAges(this.graphContext.getScene());
        if (fade === null) {
            return on;
        }

        return !on || ages !== fade.ages || window[0] !== fade.from || window[1] !== fade.to || window[2] !== fade.fade;
    }

    /**
     * A line switched to or from fading by age, and so between the opaque and the transparent
     * pass, which a frozen list of what is drawn would never see: no mask moved.
     */
    private readonly ageSwitched = (): void => {
        this.forceEdgeWalk();
        this.pending.changed();
    };

    /**
     * Bring the meshes into line with the two masks.
     *
     * THE WHOLE POINT IS THE DELTA. A pass costs one integer comparison when nothing has moved,
     * and when something has it walks the render objects and writes ONLY the ones whose state
     * actually changed -- `Node.setRenderState` and `Edge.setRenderVisible` return false and touch
     * no mesh when handed what they already hold. So scrubbing a time window that moves 200 nodes
     * costs 200 mesh operations and not 50,000, and re-running a filter that lands on the same
     * answer costs none. When ONLY the selection moved, the pass does not walk at all: it touches
     * the elements it last drew selected and the selection's members, so a click costs the size of
     * the selection and not of the graph.
     *
     * Mesh instancing is what bounds the rest: a node is one `InstancedMesh` of a source shared by
     * every node of its style, so hiding one is a flag on that instance rather than a geometry
     * change. Babylon offers no way to hide a SUBSET of a source's instances in one call, so the
     * first application of a large filter is one flag write per element that moved; that is the
     * floor, and the delta above is what keeps every later pass off it.
     *
     * An element the store has no row for -- `INVALID_INDEX`, which is what a record that never
     * reached the builder carries -- is drawn and is not selected. The element has always drawn
     * such a record, and a mask cannot answer for a row that does not exist.
     *
     * READING A MASK RESYNCS IT against the current graph, which is the one cost this pass cannot
     * avoid and must not: a mask that was not regrown answers "not a member" for every node that
     * arrived since it was last evaluated, so skipping the resync would silently hide every newly
     * loaded node while a filter is on. The resync is an identity comparison whenever the graph has
     * not moved, so the cost lands only while records are actually arriving.
     */
    syncViewMasks(): void {
        // An unbound renderer is not a renderer that stops honoring the masks: it is one whose
        // session says nothing about them, which means the whole graph is drawn and nothing is
        // highlighted. Returning early here instead would freeze the last answer on screen after
        // an unbind, which is the one state nobody asked for.
        const masks = this.viewMasks ?? EMPTY_MASKS;
        this.followElementSets();
        this.followTimeWindow(masks);
        this.followAgeFade(masks);

        const nodeSelection = masks.selection?.nodes() ?? null;
        const edgeSelection = masks.selection?.edges() ?? null;
        const nodeVisibility = masks.visibility?.nodes() ?? null;
        const edgeVisibility = masks.visibility?.edges() ?? null;
        this.edgeVisibilityMask = edgeVisibility;
        this.edgeSelectionMask = edgeSelection;
        this.maskChangedEdges(edgeVisibility, edgeSelection);
        const showContext = masks.showContext?.() ?? false;
        const ghost = masks.ghost?.() ?? false;

        const nodeSelectionVersion = nodeSelection?.version ?? NO_MASK_VERSION;
        const edgeSelectionVersion = edgeSelection?.version ?? NO_MASK_VERSION;
        const nodeVisibilityVersion = nodeVisibility?.version ?? NO_MASK_VERSION;
        const edgeVisibilityVersion = edgeVisibility?.version ?? NO_MASK_VERSION;

        const { nodesMoved, edgesMoved } = this.viewMasksMoved(
            nodeSelectionVersion,
            edgeSelectionVersion,
            nodeVisibilityVersion,
            edgeVisibilityVersion,
            showContext,
            ghost,
        );

        if (nodesMoved) {
            this.objectReach = null;
        }

        if (!nodesMoved && !edgesMoved) {
            return;
        }

        // An undo or redo of a filter step (`ElementMask.load`) and a fill with no filter
        // (`ElementMask.fillAll`) say which rows they moved, so they cost those rows and not the
        // graph. Anything else that moved a mask answers null here and walks, as below. A time
        // window's slide never reaches this: it moves the in-window masks, and the element binds
        // the drawn masks, since what lies outside a window is hidden or ghosted by style (#10578).
        const sameLook = this.appliedAnything && showContext === this.appliedShowContext && ghost === this.appliedGhost;
        const nodeRows = sameLook ? inRowOrder(nodeVisibility?.changedSince(this.appliedNodeVisibility) ?? null) : null;
        const edgeRows = sameLook ? inRowOrder(edgeVisibility?.changedSince(this.appliedEdgeVisibility) ?? null) : null;

        // With what is drawn unchanged, only the selection moved: touch the elements that leave
        // it and the ones in it, not the whole graph. A visibility or context change rewrites its
        // mask wholesale, so that one still walks everything.
        const nodeSelectionOnly =
            this.appliedAnything &&
            nodeVisibilityVersion === this.appliedNodeVisibility &&
            showContext === this.appliedShowContext &&
            ghost === this.appliedGhost;
        const edgeSelectionOnly =
            this.appliedAnything && edgeVisibilityVersion === this.appliedEdgeVisibility && ghost === this.appliedGhost;

        this.applyMove(nodeRows, nodesMoved, nodeSelectionOnly, nodeSelectionVersion !== this.appliedNodeSelection, {
            rows: (rows) => {
                this.applyNodeRows(rows, nodeVisibility, showContext);
            },
            selection: () => {
                this.applyNodeSelection(nodeSelection);
            },
            walk: () => {
                this.applyNodeMasks(nodeVisibility, nodeSelection, showContext);
            },
        });
        this.applyMove(edgeRows, edgesMoved, edgeSelectionOnly, edgeSelectionVersion !== this.appliedEdgeSelection, {
            rows: (rows) => {
                this.applyEdgeRows(rows, edgeVisibility);
            },
            selection: () => {
                this.applyEdgeSelection(edgeSelection);
            },
            walk: () => {
                this.applyEdgeMasks(edgeVisibility, edgeSelection);
            },
        });

        this.appliedNodeSelection = nodeSelectionVersion;
        this.appliedEdgeSelection = edgeSelectionVersion;
        this.appliedNodeVisibility = nodeVisibilityVersion;
        this.appliedEdgeVisibility = edgeVisibilityVersion;
        this.appliedShowContext = showContext;
        this.appliedGhost = ghost;
        this.appliedAnything = true;
    }

    /**
     * Bring one kind of element into line by the cheapest way that is exact.
     * @param rows - The rows a slide moved, or null when they are not known.
     * @param moved - Whether anything of this kind moved.
     * @param selectionOnly - Whether only its selection did.
     * @param selectionMoved - Whether its selection did, which a click during play does in the same
     *     pass as the window.
     * @param apply - The three ways.
     * @param apply.rows - Show and hide by rows.
     * @param apply.selection - Follow the selection.
     * @param apply.walk - Walk every element.
     */
    private applyMove(
        rows: Rows | null,
        moved: boolean,
        selectionOnly: boolean,
        selectionMoved: boolean,
        apply: { rows(rows: Rows): void; selection(): void; walk(): void },
    ): void {
        // A selection or a walk may enable, disable or rebuild meshes anywhere, so the cached list
        // of what is drawn is out of date (see `settleActiveMeshFreeze`). Rows say for themselves
        // whether they reached a mesh: a time window that only moves edges drawn from shared
        // batches writes slots, and leaves the list -- a hundred thousand node instances -- frozen.
        // A node selection only shows, hides or builds halos, which report themselves (`haloTouched`), and the frame
        // draws them into the list; a node whose selection reaches more says so (`Node.setSelected`), and so does an
        // edge whose mark reaches a mesh of its own (`applyEdgeSelection`).
        if (rows !== null) {
            apply.rows(rows);
            if (selectionMoved) {
                apply.selection();
            }
        } else if (moved && selectionOnly) {
            apply.selection();
        } else if (moved) {
            apply.walk();
            this.sceneChanged = true;
        }
    }

    /**
     * Show and hide only the nodes on some rows. A row with no render object yet has nothing drawn.
     * @param rows - The rows a slide moved.
     * @param nodeVisibility - The visible nodes.
     * @param showContext - Whether hidden nodes are drawn faintly.
     */
    private applyNodeRows(rows: Rows, nodeVisibility: ElementMask<NodeId> | null, showContext: boolean): void {
        const hiddenState: NodeRenderState = showContext ? "context" : "hidden";
        const apply = (node: Node | undefined): void => {
            if (node === undefined || node.index === INVALID_INDEX) {
                return;
            }

            // Showing or hiding a node drawn by its own mesh enables or disables that mesh, which the
            // frozen list must see; a batched row only writes its hidden flag. Asked before and
            // after, since the change can take an overlay away or bring one back.
            const ownMeshes = node.togglesOwnMeshes();
            if (node.setRenderState(nodeVisibility?.has(node.index) === true ? "visible" : hiddenState)) {
                this.sceneChanged ||= ownMeshes || node.togglesOwnMeshes();
            }
        };

        // Fewer `Node`s than rows, as on a graph loaded on `"batched"` where most rows have none: visit the `Node`s,
        // since a state already right is left alone, and leave the rows to the columns (#6025).
        if (dataManagerInternals.nodesLive(this.dataManager) < rows.length) {
            for (const node of dataManagerInternals.builtNodes(this.dataManager)) {
                apply(node);
            }
        } else {
            // Row by row, not through `nodesByIndex`: that table is rebuilt from every `Node` on its first read after
            // a load, and the first selection on a 99,000-node graph read it for one row, 200 ms (issue #10124).
            for (const row of rows) {
                apply(dataManagerInternals.builtNodeAtRow(this.dataManager, row));
            }
        }

        this.applyColumnRows(rows, nodeVisibility, showContext);
    }

    /**
     * Show and hide only the edges on some rows. A revealed edge is placed by its own update this
     * frame (see {@link UpdateManager.applyEdgeMasks} for why it needs one), with no walk of every
     * edge, unless {@link UpdateManager.hasSupportPoint} says a support point is involved.
     * @param rows - The rows a slide moved.
     * @param edgeVisibility - The visible edges.
     */
    private applyEdgeRows(rows: Rows, edgeVisibility: ElementMask<EdgeId> | null): void {
        // With nothing selected no row line needs an `Edge`, so its line is only hidden or shown, in one pass over
        // the line columns (#6025).
        const lines = this.graphContext.getEdgeRowLines?.() ?? null;
        if ((this.edgeSelectionMask?.size ?? 0) === 0) {
            lines?.setHiddenRows(rows, edgeVisibility);
        } else {
            this.buildMaskedRowLines(rows);
        }

        // Far fewer `Edge`s than rows, as on a graph loaded on `"batched"` where most rows are row lines and a time
        // window slides a million: visit the `Edge`s, since a state already right is left alone. A few rows, as an
        // edit's, are looked up by row, so an edit never walks the built edges.
        const built = dataManagerInternals.builtEdges(this.dataManager);
        if (built.size * EDGE_ROWS_PER_WALK < rows.length) {
            for (const edge of built.values()) {
                this.applyEdgeRow(edge, edgeVisibility);
            }
        } else {
            const { edgesByIndex } = this.dataManager;
            for (const row of rows) {
                this.applyEdgeRow(edgesByIndex[row], edgeVisibility);
            }
        }
    }

    /**
     * Show or hide one edge as the edge visibility mask says, and place it when revealed.
     * @param edge - The edge, or undefined for a row with none.
     * @param edgeVisibility - The visible edges.
     */
    private applyEdgeRow(edge: Edge | undefined, edgeVisibility: ElementMask<EdgeId> | null): void {
        if (edge === undefined || edge.index === INVALID_INDEX) {
            return;
        }

        const visible = edgeVisibility?.has(edge.index) === true;
        if (edge.setRenderVisible(visible)) {
            if (edge.togglesOwnMeshes()) {
                this.sceneChanged = true;
            }

            if (visible) {
                this.edgesToPlace.push(edge);
            }

            if (this.hasSupportPoint(edge)) {
                this.forceEdgeWalk();
            }
        }
    }

    /**
     * Whether an edge wants a support point or the support points still hold one for it. Support
     * points push on each other, and only a walk of every edge tells them who is in the model and
     * under what forces, so a change to such an edge reaches more than the edge.
     * @param edge - The edge, after the change.
     * @returns True when the change needs a walk.
     */
    private hasSupportPoint(edge: Edge): boolean {
        return edge.supportEdge() !== null || this.dataManager.supportPoints.pointOf(edge) !== null;
    }

    /**
     * Bring a `Node` built for a row that was drawn with no `Node` into line with what was already
     * applied to that row. The masks are applied as deltas, so a later one would not reach it. Its
     * edges were measured against the row's reach and now end at the `Node`'s shape, which can be
     * larger (a pattern's plane), on a frame where neither end moves, so they measure again.
     * @param node - The new `Node`.
     * @internal
     */
    adoptBuiltNode(node: Node): void {
        this.placeEdgesOfNode(node);

        const masks = this.viewMasks ?? EMPTY_MASKS;
        const visibility = masks.visibility?.nodes() ?? null;
        const selection = masks.selection?.nodes() ?? null;
        const hiddenState: NodeRenderState = (masks.showContext?.() ?? false) ? "context" : "hidden";
        node.setRenderState(visibility === null || visibility.has(node.index) ? "visible" : hiddenState);
        if (selection?.has(node.index) === true) {
            node.setSelected(true);
            this.drawnSelectedNodes.add(node);
        }
    }

    /**
     * Show, hide, select and deselect every node to match the masks.
     * @param nodeVisibility - The visible nodes, or null when nothing hides.
     * @param nodeSelection - The selected nodes, or null when nothing is selected.
     * @param showContext - Whether hidden nodes are drawn faintly.
     */
    private applyNodeMasks(
        nodeVisibility: ElementMask<NodeId> | null,
        nodeSelection: ElementMask<NodeId> | null,
        showContext: boolean,
    ): void {
        const hiddenState: NodeRenderState = showContext ? "context" : "hidden";
        this.drawnSelectedNodes.clear();

        for (const node of dataManagerInternals.builtNodes(this.dataManager)) {
            const { index } = node;
            const placed = index !== INVALID_INDEX;
            const visible = nodeVisibility === null || !placed || nodeVisibility.has(index);
            const selected = nodeSelection !== null && placed && nodeSelection.has(index);

            node.setRenderState(visible ? "visible" : hiddenState);
            node.setSelected(selected);
            if (selected) {
                this.drawnSelectedNodes.add(node);
            }
        }

        // A selected row stored with no `Node` gets one, as the selection's own pass gives it (`applyNodeSelection`):
        // its halo is the `Node`'s. Built, it takes the masks (`adoptBuiltNode`).
        for (const id of this.selectionBuildsNodes() ? (nodeSelection?.ids() ?? []) : []) {
            if (dataManagerInternals.builtNode(this.dataManager, id) === undefined) {
                this.dataManager.nodes.get(id);
            }
        }

        this.applyColumnRows(null, nodeVisibility, showContext);
    }

    /**
     * Whether a selected row stored with no `Node` needs one built: only while the selection draws its own halo
     * (`Node.haloLook`), which only a `Node` does. With the starting rows on, the Selected row paints the selection's
     * look as a style, which a row's batch draws, halo and all (`NodeBatches.syncHalo`); building a `Node` for each
     * of 5,000 selected rows was one 240 ms frame of a select-all at 10,000 nodes. A `Node` built later for another
     * reason takes the selection then (`adoptBuiltNode`).
     * @returns True when it does.
     */
    private selectionBuildsNodes(): boolean {
        return this.graphContext.getStyles().config.graph.startingRows !== true;
    }

    /**
     * Bring only the selected state of the nodes into line with the selection mask: the nodes
     * drawn selected last time and the mask's members, the same states a full walk would write.
     * @param nodeSelection - The selected nodes, or null when nothing is selected.
     */
    private applyNodeSelection(nodeSelection: ElementMask<NodeId> | null): void {
        const next = new Set<Node>();

        // `ids()` reads the bytes with an indexed loop, the same reach as the write that moved
        // the mask; the per-element work below is one lookup per member.
        const build = this.selectionBuildsNodes();
        for (const id of nodeSelection?.ids() ?? []) {
            const node = build ? this.dataManager.nodes.get(id) : dataManagerInternals.builtNode(this.dataManager, id);
            if (node && node.index !== INVALID_INDEX && nodeSelection?.has(node.index) === true) {
                next.add(node);
            }
        }

        for (const node of this.drawnSelectedNodes) {
            if (!next.has(node)) {
                node.setSelected(false);
            }
        }

        // `selectNode()` rings its node at once, before any frame draws the mask. A selection
        // replaced again before this pass (by an edge, through the session) never had that node
        // in a mask this pass drew, so its ring stayed on a node nothing selects (issue #6131).
        for (const node of this.graphContext.getSelectionManager?.()?.highlightedNodes() ?? []) {
            if (!next.has(node)) {
                node.setSelected(false);
            }
        }

        for (const node of next) {
            node.setSelected(true);
        }

        this.drawnSelectedNodes = next;
    }

    /**
     * A halo instance is about to be shown or hidden, or was just built: the frame draws it into the frozen list of
     * what is drawn instead of thawing it, when the halos are all that came or were shown or hidden
     * (`settleActiveMeshFreeze`).
     * @param mesh - The halo.
     * @param built - The meshes just built for it, new to the scene: 0, 1 for the instance, 2 when its source mesh
     *     was built with it (the first halo of a look).
     * @internal
     */
    haloTouched(mesh: AbstractMesh, built: number): void {
        if (!this.touchedHalos.has(mesh)) {
            this.touchedHalos.set(mesh, { shownBefore: built === 0 && shownMesh(mesh), built });
        }
    }

    /**
     * Bring only the selected state of the edges into line with the selection mask; see
     * {@link UpdateManager.applyNodeSelection}.
     * @param edgeSelection - The selected edges, or null when nothing is selected.
     */
    private applyEdgeSelection(edgeSelection: ElementMask<EdgeId> | null): void {
        const next = new Set<Edge>();

        edgeSelection?.forEachMember((index) => {
            const edge = this.dataManager.edgesByIndex[index] ?? this.maskedRowLineEdge(index);
            if (edge) {
                next.add(edge);
            }
        });

        const changed: Edge[] = [];
        // Whether a changed edge shows, hides or rebuilds a mesh of its own (a line of its own, a text), which the
        // frozen list of what is drawn must read again. The band is a slot of a shared batch, written in place; a
        // batch built or disposed for it moves the scene's count of meshes, which thaws the list by itself
        // (`settleActiveMeshFreeze`). Thawing on every mark cost a click about 100 ms on 10,000 nodes (#11330).
        let own = false;
        const mark = (edge: Edge, selected: boolean): void => {
            const before = edge.togglesOwnMeshes();
            if (edge.setSelected(selected)) {
                changed.push(edge);
                own ||= before || edge.togglesOwnMeshes();
            }
        };
        for (const edge of this.drawnSelectedEdges) {
            if (!next.has(edge)) {
                mark(edge, false);
            }
        }

        for (const edge of next) {
            mark(edge, true);
        }

        this.drawnSelectedEdges = next;

        // Selecting redraws the edge marked, from a band batch of its own, which only a placement
        // draws: with nothing moving no edge is placed, and the band was never drawn. The edges whose
        // mark changed are placed, not every edge (an undo or redo selects what it touched; issue #9164).
        this.placeMarkedEdges(changed);
        this.sceneChanged ||= own;
    }

    /**
     * Place the edges whose selection mark changed this frame, as the walk of every edge would.
     * @param changed - The edges.
     */
    private placeMarkedEdges(changed: readonly Edge[]): void {
        for (const edge of changed) {
            if (this.hasSupportPoint(edge)) {
                // An edge drawn through a support point is placed by the walk that settles them all.
                this.forceEdgeWalk();
                return;
            }

            edge.invalidatePositionCache();
            this.edgesToPlace.push(edge);
        }
    }

    /**
     * Show, hide, select and deselect every edge to match the masks, and force the next edge walk
     * when any edge was revealed.
     * @param edgeVisibility - The visible edges, or null when nothing hides.
     * @param edgeSelection - The selected edges, or null when nothing is selected.
     */
    private applyEdgeMasks(
        edgeVisibility: ElementMask<EdgeId> | null,
        edgeSelection: ElementMask<EdgeId> | null,
    ): void {
        let revealed = false;
        this.drawnSelectedEdges.clear();
        this.buildMaskedRowLines(this.graphContext.getEdgeRowLines?.()?.rows() ?? []);

        for (const edge of this.builtEdges()) {
            const { index } = edge;
            // `!placed` now means only "this edge is mid-teardown", which is a state lasting
            // less than one statement. It used to mean "this edge outlived the node it was
            // attached to", and forcing those visible is what made a removed node's edges
            // permanently on screen with no filter able to reach them -- removing a node now
            // removes them instead.
            const placed = index !== INVALID_INDEX;

            const visible = edgeVisibility === null || !placed || edgeVisibility.has(index);

            if (edge.setRenderVisible(visible) && visible) {
                revealed = true;
            }

            // Selecting redraws the edge marked, from a different batch: placed by the walk too.
            const selected = edgeSelection !== null && placed && edgeSelection.has(index);
            if (edge.setSelected(selected)) {
                revealed = true;
            }
            if (selected) {
                this.drawnSelectedEdges.add(edge);
            }
        }

        // A REVEALED EDGE IS PLACED BY ITS NEXT UPDATE, not by being shown: hiding collapsed
        // its line slot and its caps, and showing only invalidates its endpoint cache. Nothing
        // moved, so without this the walk is skipped and the edge stays collapsed -- a filter
        // undone drew its edges as gone.
        if (revealed) {
            this.forceEdgeWalk();
        }
    }

    /**
     * Which halves of the scene the masks have moved since they were last applied.
     * @param nodeSelection - The node selection mask's version now.
     * @param edgeSelection - The edge selection mask's version now.
     * @param nodeVisibility - The node visibility mask's version now.
     * @param edgeVisibility - The edge visibility mask's version now.
     * @param showContext - Whether hidden nodes are drawn faintly now.
     * @param ghost - Whether ghosts are drawn now.
     * @returns Whether the nodes and whether the edges need the masks applied again.
     */
    private viewMasksMoved(
        nodeSelection: number,
        edgeSelection: number,
        nodeVisibility: number,
        edgeVisibility: number,
        showContext: boolean,
        ghost: boolean,
    ): { nodesMoved: boolean; edgesMoved: boolean } {
        return {
            nodesMoved:
                !this.appliedAnything ||
                nodeSelection !== this.appliedNodeSelection ||
                nodeVisibility !== this.appliedNodeVisibility ||
                showContext !== this.appliedShowContext ||
                ghost !== this.appliedGhost,
            edgesMoved:
                !this.appliedAnything ||
                edgeSelection !== this.appliedEdgeSelection ||
                edgeVisibility !== this.appliedEdgeVisibility ||
                ghost !== this.appliedGhost,
        };
    }

    /**
     * Whether a filter, a time window or a selection has changed since the last pass drew it.
     *
     * The masks reach the meshes on the NEXT pass, so between `visibility.set` resolving and that
     * pass the frame on screen still shows the old answer. Without this the picture read as final
     * the whole time, and `waitForStableFrame()` returned with the filtered-out nodes still drawn.
     * Reading a mask resyncs it, the same read the next pass makes.
     * @returns True when the masks hold an answer the meshes do not show yet.
     */
    private viewMasksPending(): boolean {
        const masks = this.viewMasks ?? EMPTY_MASKS;
        this.followElementSets();
        const { nodesMoved, edgesMoved } = this.viewMasksMoved(
            masks.selection?.nodes().version ?? NO_MASK_VERSION,
            masks.selection?.edges().version ?? NO_MASK_VERSION,
            masks.visibility?.nodes().version ?? NO_MASK_VERSION,
            masks.visibility?.edges().version ?? NO_MASK_VERSION,
            masks.showContext?.() ?? false,
            masks.ghost?.() ?? false,
        );

        return nodesMoved || edgesMoved || this.edgesToMask.length > 0;
    }

    /** `RowTable.roundWrites` when the pulled edges' ends were last checked ({@link UpdateManager.repaintPulledOffEnds}). */
    private roundWritesSeen = 0;

    /**
     * The rows stored with no `Node` that their style hides (`node.visible` false), as opposed to a filter or a time
     * window: drawn at w = 0, while the object path still draws their edges ({@link UpdateManager.rowHiddenByStyle}).
     * ponytail: kept across a renumbering freeze as it was; the rows are painted again after one.
     */
    private readonly styleHiddenRows = new Set<number>();

    /** The node rows whose style hid or showed them since the pulled edges' ends were last checked. */
    private endRows = new Set<number>();

    /**
     * Note that a node's style hid or showed it: the edges pulled onto it are checked at the next frame
     * ({@link UpdateManager.repaintPulledOffEnds}).
     * @param row - The node's row.
     * @internal
     */
    noteEndsChanged(row: number): void {
        this.endRows.add(row);
    }

    /**
     * Whether a node row is hidden by its style (`node.visible` false) rather than by a filter or a time window: the
     * row table draws it at w = 0, and the object path still draws its edges.
     * @param row - The node row.
     * @returns True when it is.
     * @internal
     */
    rowHiddenByStyle(row: number): boolean {
        return this.styleHiddenRows.has(row);
    }

    /**
     * Whether a node row's own style hides it, whether or not a `Node` draws it ({@link UpdateManager.rowHiddenByStyle}).
     * @param row - The node row.
     * @returns True when it does.
     */
    private endHiddenByStyle(row: number): boolean {
        return this.dataManager.nodesByIndex[row]?.hiddenByStyle ?? this.styleHiddenRows.has(row);
    }

    /**
     * Bring the meshes into line with what the session's style stack painted.
     *
     * THE DIRTY SET IS THE WHOLE POINT, and it is the renderer's half of the repaint's cost
     * contract. A style pass bounds its own work to the elements an edit touched; without this
     * the renderer would then rebuild every mesh in the graph to find them, and the pass's bound
     * would buy nothing. So the painter hands back exactly the indices the pass repainted, and a
     * layer over 300 elements costs 300 elements whatever the graph's size.
     *
     * An element whose paint has not changed still costs nothing: `Node.applySessionPaint` and
     * `Edge.applySessionPaint` compare the source mesh they are handed with the one already on
     * screen and rebuild only when it differs, so a color change on a node is one buffer write
     * and no geometry at all.
     * @param budgetMs - How long this frame may spend applying paint before it leaves the rest
     *     for the next frame; each kind of element paints at least one batch. Unbounded when absent.
     */
    syncStyles(budgetMs = Number.POSITIVE_INFINITY): void {
        const painter = this.graphContext.getStylePainter?.();
        this.repaintPulledOffEnds(painter);
        this.repaintRowLinesForMap(painter);

        // NOT WHILE A PASS IS PAINTING. A pass yields to the event loop part way through, and
        // until it announces, the columns it is rewriting and the mesh keys it has not interned
        // yet disagree: an element read now is handed a key from before the pass and a style from
        // the middle of it. The mesh built from that pair is cached under the key, and the pass's
        // own announcement then finds the key unchanged and rebuilds nothing -- so a cap stayed
        // opaque, and a node drew another node's shape, for good (issue #440). What is pending
        // stays pending, and the frame after the pass announces draws all of it.
        if (painter?.hasPending !== true) {
            this.paintBatchesDone();
        }

        if (painter === undefined || !painter.hasPending || painter.isPainting) {
            return;
        }

        // IN BATCHES, WITHIN A BUDGET: each kind paints at least one batch a frame, and more while
        // the frame has time; what is left stays pending for the next frame. See
        // STYLE_FRAME_BUDGET_MS.
        const deadline = performance.now() + budgetMs;
        const waiting = painter.pendingNodeCount + painter.pendingEdgeCount;

        // One read of each node's paint for the whole call, edges included: an edge painted while its end is still
        // waiting asks that end's paint (`endShownByPendingPaint`), and showing a layer over 50,000 nodes and 100,000
        // edges built each waiting end's paint again for every edge on it, about 130 ms of one frame (issue #11470).
        this.framePaints = new Map();
        try {
            if (painter.hasPendingNodes) {
                this.syncNodeStyles(painter, deadline);
                // A paint that only gave nodes a halo or took one away (a selection) leaves every node's framing box
                // as it was: `framingBounds` reads no halo. Counted as a repaint, it re-measured the whole graph on
                // the next drawn frame, about 0.8 s at 100,000 nodes, for a tap within seconds of a fit (issue #11870).
                if (this.paintedBeyondHalos) {
                    this.repaintedSinceFit = this.fitRead !== null;
                }
                this.objectReach = null;
            }

            // While a load holds the draw (`DataManager.drawHeld`) no frame shows the nodes and edges
            // out of step, so the nodes finish first and each edge is placed once, at its nodes' sizes.
            if (painter.hasPendingEdges && !(painter.hasPendingNodes && this.dataManager.drawHeld)) {
                this.syncEdgeStyles(painter, deadline);
            }
        } finally {
            this.framePaints = null;
        }

        // Every element the pass moved has now left its old source mesh, so a mesh this left
        // with no instances is a look nothing on screen has any more.
        this.graphContext.getMeshCache().prune();

        // Batches left for later frames are a token in the record of pending work, held until a
        // frame applies the last of them (issue #4218): not left to the painter's flags staying up.
        const left = painter.pendingNodeCount + painter.pendingEdgeCount;
        if (painter.hasPending) {
            this.paintBatches ??= this.pending.begin("style", "a style repaint is still being applied in batches");
            this.reportPaint(waiting - left, left);
        } else {
            this.paintBatchesDone();
        }
    }

    /** How far a repaint that spans frames has got, while one does; see {@link UpdateManager.reportPaint}. */
    private paintProgress: { completed: number; total: number } | null = null;

    /**
     * Publish how far a repaint drawn over several frames has got, as `progress:changed` with
     * `task: "paint"` (issue #11309): turning labels on at 10,000 nodes drew for seconds with
     * nothing to say so. A repaint drawn in one frame publishes nothing.
     * @param painted - The rows this frame drew.
     * @param left - The rows still waiting.
     */
    private reportPaint(painted: number, left: number): void {
        const completed = (this.paintProgress?.completed ?? 0) + Math.max(0, painted);
        // Rows a later change queued while this one was drawing join it: the total grows.
        const total = completed + left;
        this.paintProgress = { completed, total };
        this.dataManager.publishProgress({
            task: "paint",
            phase: "progress",
            completed,
            total,
            fraction: total === 0 ? null : completed / total,
        });
    }

    /**
     * Whether a node repaint drawn since the last fit changed the box it framed, while that fit's
     * picture is not final yet. A style that lands after the fit -- a layer naming a shader whose
     * body was still loading, drawn at another extent -- left the camera on the old box, and
     * whether it landed before or after the fit depended on the machine's speed: the same story
     * framed at two zooms (issue #7970). Asked on a drawn frame, once the repainted meshes are
     * built, and measured once per repaint, not per frame.
     *
     * A label pass counts as a repaint: with `labels.avoidNodesAndEdges` on, the pass before each
     * frame moves labels around their nodes for the camera it is drawn from, so a fit measures the
     * labels where the last pass put them -- over their nodes before the first pass, then wherever
     * the camera before the fit placed them. Whether the last framing (the first settlement's)
     * came before or after that pass decided whether the labels above the top row were framed: the
     * same story drew the graph two pixels apart. Each refit is measured again after the pass it
     * causes, so the framing settles on the labels placed for the camera it framed.
     */
    private noteRepaintedExtent(): void {
        const passes = this.labelPasses();
        if (
            (!this.repaintedSinceFit && passes === this.fitLabelPasses) ||
            this.fitRead === null ||
            this.fittedBox === undefined
        ) {
            return;
        }

        if (this.graphContext.getStylePainter?.()?.hasPendingNodes === true) {
            return;
        }

        const repainted = this.repaintedSinceFit;
        this.repaintedSinceFit = false;
        this.fitLabelPasses = passes;
        const box = this.measure();
        if (box === undefined) {
            this.fitExtentMoved = true;
            return;
        }

        // A label pass runs after every camera move, so refits for label passes alone must close in, moving the box
        // less each time. One that moved it as far as the refit before or farther never ends: content sized for the
        // view moves with every camera, and uncapped, a box that grows faster than the camera backs away ran the
        // camera out to 1e38, and one that flips between two placements refitted between them for good (issue
        // #10677). The last fit stands. A repaint is a style that landed late, and is always framed.
        const moved = boxMove(box, this.fittedBox);
        if (!sameBox(box, this.fittedBox) && (repainted || moved < this.lastRefitMove)) {
            this.lastRefitMove = moved;
            this.fitExtentMoved = true;
        }
    }

    /**
     * How many placing passes the scene's label declutter has run; see {@link UpdateManager.noteRepaintedExtent}.
     * @returns The count, or 0 while no label is decluttered.
     */
    private labelPasses(): number {
        const declutter: unknown = (this.graphContext.getScene().metadata as GraphSceneMetadata | null)?.labelDeclutter;
        return declutter instanceof LabelDeclutter ? declutter.passes : 0;
    }

    /** {@link UpdateManager.labelPasses} as the last fit measured them. */
    private fitLabelPasses = 0;

    /**
     * The corners of the box the last fit framed, before any map grew it; see
     * {@link UpdateManager.noteRepaintedExtent}. Only the corners: the box's spots are one per node.
     */
    private fittedBox: FittedBox | undefined;

    /** Whether a node repaint was applied since the last fit, before its picture was final. */
    private repaintedSinceFit = false;

    /** Whether a repaint moved the fitted box before the fit's picture was final. */
    private fitExtentMoved = false;

    /** How far the box had moved when the current framing request was last fitted again for it; see {@link UpdateManager.noteRepaintedExtent}. */
    private lastRefitMove = Infinity;

    /** The token held while a repaint's batches remain; see {@link UpdateManager.syncStyles}. */
    private paintBatches: (() => void) | null = null;

    /** The edges a repaint touched since the last edge pass, which that pass places. */
    private edgesToPlace: Edge[] = [];

    /** How many edges the repaint under way has painted; see {@link UpdateManager.syncEdgeStyles}. */
    private edgesPaintedInRun = 0;

    /** Whether the repaint under way has painted an edge with a support point. */
    private paintedSupportPoint = false;

    /** Whether this paint run has told the edge pools its size ({@link UpdateManager.syncEdgeStyles}). */
    private edgePoolsArmed = false;

    /** What a repaint looks up on each of its frames, kept until it ends; a version says when it went stale. */
    private paintIndex: {
        rows: { version: number; map: Map<number, Node> } | null;
    } = { rows: null };

    /** Release the token held while a repaint's batches remain, when one is held. */
    private paintBatchesDone(): void {
        this.paintBatches?.();
        this.paintBatches = null;
        const progress = this.paintProgress;
        if (progress !== null) {
            this.paintProgress = null;
            this.dataManager.publishProgress({
                task: "paint",
                phase: "end",
                completed: progress.total,
                total: progress.total,
                fraction: 1,
            });
        }
    }

    /**
     * Paint the pending edges, batch by batch, until none is left or the frame's time is up and it
     * has painted its share of the graph (see {@link REPAINT_FRAMES}).
     * @param painter - Where the paint is read from.
     * @param deadline - When this frame stops starting batches; the first always runs.
     */
    private syncEdgeStyles(painter: StylePainter, deadline: number): void {
        // A repainted edge's own appearance changed, so this frame places the edges it painted (in the
        // edge pass, after every batch: a fanned edge is placed from its siblings' paint), and the
        // frame that finishes the repaint visits every edge. A frame paints at least a
        // REPAINT_FRAMES-th of the graph's edges, whatever the budget. A time window's slide says for
        // itself: only an edge's own meshes shown, hidden or rebuilt reach the list of what is drawn,
        // as a mask's rows do (`applyEdgeRows`); a batch's slot is written in place. So does a repaint of a few
        // edges (a selection drawn by the Selected row, an edit's own): each painted edge says whether it reached a
        // mesh of its own (`paintEdgeBatch`), and a batch built or disposed moves the scene's count of meshes. Only
        // a repaint of most edges thaws the list outright (issue #11330: a shift-click that added an edge to the
        // selection thawed it, about 100 ms on 10,000 nodes).
        let painted = 0;
        const least = minimumWorkPerFrame() ? 0 : Math.ceil(this.dataManager.edges.size / REPAINT_FRAMES);
        // A paint run's first frame tells the edge pools how many edges it will paint, so a pool that
        // must grow grows once ("batched" only: `poolReserve.ts`).
        const scene = this.graphContext.getScene();
        if (!this.edgePoolsArmed && (this.graphContext.getNodeBatches?.() ?? null) !== null) {
            armPoolReserve(scene, painter.pendingEdgeCount);
            this.edgePoolsArmed = true;
        }

        // A run that ends in a walk of every edge (below) leaves each fan to it: looking up the fan of each of a hundred
        // thousand repainted edges cost more than that walk.
        const walkComing =
            !painter.edgesFromRowsOnly &&
            this.edgesPaintedInRun + painter.pendingEdgeCount > this.dataManager.edges.size * MOST_MOVED_SHARE;
        this.sceneChanged ||= walkComing;
        // The share a frame paints whatever the clock says counts every row it took, a row line's too: counting only
        // the rows that came back with an `Edge` never reached it on the "batched" path, so showing a layer painted all
        // 100,000 row lines of the 50k staff file in its first frame, about 290 ms of it (issue #11470). While a load
        // holds the draw no frame is shown until the paint is done, so it keeps painting every row line at once.
        const pendingBefore = painter.pendingEdgeCount;
        const held = this.dataManager.drawHeld;
        do {
            painted += this.paintEdgeBatch(painter, walkComing);
        } while (
            painter.hasPendingEdges &&
            (performance.now() < deadline || (held ? painted : pendingBefore - painter.pendingEdgeCount) < least)
        );

        this.edgesPaintedInRun += painted;

        // Visiting every edge on each frame made a repaint cost its frames times the edges: a
        // million edges take about a thousand frames, and those walks were most of a 100,000-node
        // load. A time window's slide changes nothing but the rows it painted, so what this frame
        // places is all of it, unless it painted an edge with a support point: a layer can change
        // who has one and the forces on it.
        if (!painter.hasPendingEdges) {
            this.reportObjectCap("edges");
            if (this.edgePoolsArmed) {
                clearPoolReserve(scene);
                this.edgePoolsArmed = false;
            }

            // A repaint of a few edges -- an edit's own -- placed each of them as it painted it, which is
            // all a walk would do for them (issue #9164).
            const few = this.edgesPaintedInRun <= this.dataManager.edges.size * MOST_MOVED_SHARE;
            this.edgesPaintedInRun = 0;
            if ((!painter.takeEdgesRowsOnly() && !few) || this.paintedSupportPoint) {
                this.forceEdgeWalk();
            }

            this.paintedSupportPoint = false;
        }
    }

    /**
     * Queue for placing the other edges of an edge's fan, when it has one and no walk of every edge is
     * coming: while a load holds the draw, or when the bundles cannot be read without a freeze, the
     * walk that ends the repaint places them.
     * @param edge - The edge.
     */
    private placeFanOf(edge: Edge): void {
        if (this.dataManager.drawHeld || this.edgeWalkForced) {
            return;
        }

        // The pair's edges off the snapshot: the first repaint of an edge after a load would otherwise work out the
        // bundle of every pair in the graph to find one fan (issue #9164).
        const members =
            this.dataManager.builtEdgesOfPairs([[edge.srcId, edge.dstId]], false)?.[0]?.edges ??
            this.dataManager.drawnBundle(edge).members;
        if (members.length > 1) {
            for (const member of members) {
                // A row stored with no `Edge` draws straight from its rows, and is never placed.
                if (member !== edge && typeof member !== "number") {
                    this.edgesToPlace.push(member);
                }
            }
        }
    }

    /**
     * Paint again the edges pulled from the row table whose ends no longer allow it -- a head on a row that stopped
     * being round, or an end its style hid -- so an `Edge` draws them as the object path does: a node's shape or
     * visibility changing does not paint its edges. Walks the pulled edges only when a row's outline turned
     * (`RowTable.roundWrites`) or a style hid or showed a node.
     * @param painter - Where the rows are queued.
     */
    private repaintPulledOffEnds(painter: StylePainter | undefined): void {
        const table = this.graphContext.getRowTable?.() ?? null;
        const lines = this.graphContext.getEdgeRowLines?.() ?? null;
        if (painter === undefined || table === null || lines === null || !this.pulledEndsUnchecked()) {
            return;
        }

        this.roundWritesSeen = table.roundWrites;
        const turned = table.takeTurned();
        const rows = turned === null ? null : new Set([...turned, ...this.endRows]);
        this.endRows = new Set();
        // only the edges at the rows that turned, so an edit's outline change costs its degree, not the graph; every
        // edge after a clear or past RowTable's list of turned rows
        const at =
            rows === null
                ? [{ built: this.builtEdges(), rows: undefined }]
                : Array.from(rows, (row) => dataManagerInternals.edgesAtRow(this.dataManager, row));
        let redrawn = false;
        for (const { built, rows: edgeRows } of at) {
            for (const edgeRow of lines.rowsOffEnds((end) => this.endHiddenByStyle(end), edgeRows)) {
                painter.queue("edge", edgeRow);
            }

            for (const edge of built) {
                redrawn = edge.redrawPulledOffEnds() || redrawn;
            }
        }

        // a placed line and cap are placed by the next walk, as after a render path change
        if (redrawn) {
            this.forceEdgeWalk();
            this.meshesAdded();
        }
    }

    /**
     * Whether a row's outline turned, or a style hid or showed a node, since {@link UpdateManager.repaintPulledOffEnds}
     * last checked the pulled edges' ends. A node's paint turns its row (seen through, round) in the middle of a pass,
     * after that pass checked, so the edges on it are queued only by the next pass: until then the picture is not
     * final, or a wait that ends between the two passes reads a line still drawn to a translucent node's center.
     * @returns True while a check is owed; never when there are no pulled edges or no painter to queue them.
     */
    private pulledEndsUnchecked(): boolean {
        const table = this.graphContext.getRowTable?.() ?? null;
        return (
            table !== null &&
            this.graphContext.getStylePainter?.() !== undefined &&
            (this.graphContext.getEdgeRowLines?.() ?? null) !== null &&
            (table.roundWrites !== this.roundWritesSeen || this.endRows.size > 0)
        );
    }

    /** Whether the layout's map arced edges when the row lines were last checked ({@link repaintRowLinesForMap}). */
    private mapArcedRows = false;

    /**
     * Paint every row line again when the layout starts laying edges itself (a map layout in the 3D view arrives, or
     * the view turns 3D under one; a layout that reports edge ends arrives), so each is drawn by an `Edge` that lays
     * its route ({@link unbuiltEdgePainted}): a row line runs straight between its nodes, and nothing else paints it when only the layout changed.
     *
     * When it stops (the layout that came in runs edges straight, or one that would have laid them failed or was
     * canceled and the last one is back), every built edge is restyled so a plain one is pulled again: the edges
     * built or taken out of the batch meanwhile (`Edge.followRoute`) never return to it on their own.
     * @param painter - Where the rows are queued.
     */
    private repaintRowLinesForMap(painter: StylePainter | undefined): void {
        const arcs = this.mapArcsEdges();
        if (arcs === this.mapArcedRows || painter === undefined) {
            return;
        }

        this.mapArcedRows = arcs;
        if (arcs) {
            for (const row of this.graphContext.getEdgeRowLines?.()?.rows() ?? []) {
                painter.queue("edge", row);
            }
        } else if (pulledEdgesDefault.value || (this.graphContext.getNodeBatches?.() ?? null) !== null) {
            for (const edge of this.builtEdges()) {
                edge.updateStyle();
            }

            // a rebuilt placed line is placed by the next walk, as after a render path change
            this.forceEdgeWalk();
            this.meshesAdded();
        }
    }

    /**
     * Paint one batch of pending edges.
     * @param painter - Where the paint is read from.
     * @param walkComing - Whether the run ends in a walk of every edge, which places each fan.
     * @returns How many edges were painted.
     */
    private paintEdgeBatch(painter: StylePainter, walkComing: boolean): number {
        let painted = 0;

        for (const index of painter.takeEdges(minimumWorkPerFrame() ? MINIMUM_PAINT_BATCH : EDGE_PAINT_BATCH)) {
            const edge = this.dataManager.edgesByIndex[index] ?? this.unbuiltEdgePainted(painter, index);
            const paint = edge === undefined ? null : painter.edgePaint(index);

            if (edge !== undefined && paint !== null) {
                const own = edge.togglesOwnMeshes();
                edge.applySessionPaint(paint);
                this.sceneChanged ||= own || edge.togglesOwnMeshes();
                this.edgesToPlace.push(edge);
                // Each edge of a fan takes its slot from every member's paint: they are placed again with it,
                // as the walk that used to end every repaint placed them (issue #9164).
                if (!walkComing) {
                    this.placeFanOf(edge);
                }

                this.paintedSupportPoint ||= this.hasSupportPoint(edge);
                painted++;
            }
        }

        return painted;
    }

    /**
     * Draw an edge row stored with no `Edge` as a row line (`EdgeRowLines.paintRow`), and build its
     * `Edge` only for what a row line does not draw: its paint, a self-loop, a route the layout's map
     * arcs, or an end drawn behind edges.
     * @param painter - Where the paint is read from.
     * @param index - The edge row.
     * @returns The row's new `Edge` to paint, or undefined when a row line drew it or no edge is stored there.
     */
    private unbuiltEdgePainted(painter: StylePainter, index: number): Edge | undefined {
        const ends = dataManagerInternals.unbuiltEdgeEnds(this.dataManager, index);
        if (ends === undefined) {
            return undefined;
        }

        const lines = this.graphContext.getEdgeRowLines?.() ?? null;
        const paint = painter.edgePaint(index);
        const [source, target] = ends;
        // An edge a style hides (what lies outside a time window) draws nothing, and needs no `Edge` to hide it.
        if (paint?.style.visible === false) {
            lines?.unpaintRow(index);
            return undefined;
        }
        const lineable =
            lines !== null &&
            paint !== null &&
            source !== target &&
            !this.mapArcsEdges() &&
            !this.endBehindEdges(source) &&
            !this.endBehindEdges(target) &&
            !this.endInvisible(source) &&
            !this.endInvisible(target) &&
            !this.rowSelected(index);
        if (lineable && lines.paintRow(index, source, target, paint)) {
            lines.setHidden(index, this.rowHidden(index));
            return undefined;
        }

        // Past `limits.objectEdges`, an edge whose look no row line draws is drawn as a plain line,
        // and keeps no `Edge` (design/rendering/row-renderer.md section 8).
        const cap = this.dataManager.renderLimits?.objectEdges?.() ?? Number.POSITIVE_INFINITY;
        if (
            lineable &&
            dataManagerInternals.edgesLive(this.dataManager) >= cap &&
            lines.paintRow(index, source, target, plainEdgePaint(paint))
        ) {
            lines.setHidden(index, this.rowHidden(index));
            return undefined;
        }

        return this.buildRowEdge(index, true);
    }

    /**
     * Whether the edge visibility mask hides a row: a row line hides its piece (`EdgeRowLines.setHidden`).
     * @param index - The edge row.
     * @returns True when it does.
     */
    private rowHidden(index: number): boolean {
        return this.edgeVisibilityMask?.has(index) === false;
    }

    /**
     * Whether the edge selection mask holds a row, which a row line does not draw: a selected edge is marked by its
     * `Edge`.
     * @param index - The edge row.
     * @returns True when it does.
     */
    private rowSelected(index: number): boolean {
        return this.edgeSelectionMask?.has(index) === true;
    }

    /**
     * Bring each of some rows a row line draws into line with the edge masks: hide or show its line, and build its
     * `Edge` when it is selected.
     * @param rows - The edge rows.
     */
    private buildMaskedRowLines(rows: Iterable<number>): void {
        for (const row of rows) {
            this.maskedRowLineEdge(row);
        }
    }

    /**
     * Bring a row line into line with the edge masks: build its `Edge` when its row is selected, else hide or show
     * its line.
     * @param index - The edge row.
     * @returns The `Edge` built, or undefined when none was.
     */
    private maskedRowLineEdge(index: number): Edge | undefined {
        const lines = this.graphContext.getEdgeRowLines?.() ?? null;
        if (lines?.has(index) !== true) {
            return undefined;
        }

        if (this.rowSelected(index)) {
            return this.buildRowEdge(index);
        }

        lines.setHidden(index, this.rowHidden(index));
        return undefined;
    }

    /**
     * Build an edge row's `Edge` (`dataManagerInternals.buildEdgeAt`), which queues its paint unless the
     * caller paints it now, and draw it as the edge masks the last pass read say: no pass walks it before
     * its row's masks move.
     * @param index - The edge row.
     * @param paintingNow - True when the caller paints it in this pass.
     * @returns The `Edge`, or undefined when no edge is stored there.
     */
    private buildRowEdge(index: number, paintingNow = false): Edge | undefined {
        // The build adopts it (`adoptBuiltEdge`), which draws it as the masks say.
        return dataManagerInternals.buildEdgeAt(this.dataManager, index, paintingNow);
    }

    /**
     * Draw an `Edge` just built from a row stored with no `Edge` as the edge masks the last pass read
     * say, however it was asked for (a pass, or a read of the edge map): no pass walks it before its
     * row's masks move.
     * @param edge - The edge.
     * @internal
     */
    adoptBuiltEdge(edge: Edge): void {
        const { index } = edge;
        const hidden = edge.setRenderVisible(this.edgeVisibilityMask?.has(index) !== false);
        const selected = this.edgeSelectionMask?.has(index) === true;
        edge.setSelected(selected);
        if (selected) {
            this.drawnSelectedEdges.add(edge);
        }

        // Shown or marked, it is placed by its own update this frame; only a support point, which
        // pushes on the others, needs a walk of every edge (issue #9164).
        if (hidden || selected) {
            if (this.hasSupportPoint(edge)) {
                this.forceEdgeWalk();
            } else {
                this.edgesToPlace.push(edge);
                this.sceneChanged = true;
            }
        }
    }

    /**
     * Whether the layout lays edges somewhere other than straight between their nodes' rows: its map raises them in
     * arcs (`Edge.routeOf`, a map layout drawn in the 3D view), or it reports their ends itself (`laysEdgeRoutes`,
     * Graphviz's splines or a third party's `getEdgePosition`). A row line cannot follow either.
     * @returns True when it does.
     */
    private mapArcsEdges(): boolean {
        const engine = this.graphContext.getLayoutManager().layoutEngine;
        if (laysEdgeRoutes(engine)) {
            return true;
        }

        return ((engine as { geoFrame?: unknown } | undefined)?.geoFrame ?? null) !== null && !this.graphContext.is2D();
    }

    /**
     * Whether a node row is drawn behind edges (`Node.isDrawnBehindEdges`), so an edge ends at its outline:
     * read from the row's paint when no `Node` draws it, so none is built.
     * @param row - The node row.
     * @returns True when it is.
     */
    private endBehindEdges(row: number): boolean {
        const node = this.dataManager.nodesByIndex[row];
        if (node !== undefined) {
            return node.isDrawnBehindEdges;
        }

        // No row painted behind edges, the common case, reads no look: 2M map reads at 100k + 1M.
        const batches = this.graphContext.getNodeBatches?.() ?? null;
        if (batches?.paintedBehindEdges !== true || !this.graphContext.is2D()) {
            return false;
        }

        const look = batches.lookOf(row);
        return (look?.paint.style.shape?.zIndex ?? 0) < 0;
    }

    /**
     * Whether a node row is drawn at opacity 0 (`Node.drawnOpacity`), so an edge ends at its outline (`Edge.bareEnd`),
     * which a row line, drawn center to center, does not: read from the row's batch when no `Node` draws it.
     * @param row - The node row.
     * @returns True when it is.
     */
    private endInvisible(row: number): boolean {
        // a row its style hides is drawn at w = 0, which a row line reads as no end; the object path draws the edge
        if (this.endHiddenByStyle(row) && !this.endShownByPendingPaint(row)) {
            return true;
        }

        const node = this.dataManager.nodesByIndex[row];
        if (node !== undefined) {
            return node.drawnOpacity <= 0;
        }

        const batches = this.graphContext.getNodeBatches?.() ?? null;
        const column = batches?.columnRowOf(row);
        return column !== undefined && batches !== null && batches.columnOpacityOf(column) <= 0;
    }

    /**
     * Whether a node row its style hid when last drawn is shown by the paint it has not been drawn with yet. A layer
     * shown again repaints the nodes over several frames and the edges beside them, so an edge painted before its
     * end read the end as still hidden: it was built an `Edge`, which built a `Node` for each end, and each cycle of
     * hiding and showing turned more batched rows into `Node`s (#10774).
     * @param row - The node row.
     * @returns True when its pending paint shows it.
     */
    private endShownByPendingPaint(row: number): boolean {
        const painter = this.graphContext.getStylePainter?.();
        return painter?.isNodePending(row) === true && this.paintOf(painter, row)?.style.visible !== false;
    }

    /**
     * Draw now a row its style hid when last drawn and its pending paint shows again, as its frame will: a fit
     * right after a layer is shown measures it then, and until that frame came only a `Node` built for it could
     * say where it is, which at 50,000 rows cost about half a second of `Node`s on every show (#10639).
     * Its frame paints it again, as it would any row painted twice in a row.
     * @param row - The node row.
     * @returns False when the row is not such a row; else its new `Node` when the batches cannot draw it, or
     *     undefined when they now do.
     * @internal
     */
    paintShownAgain(row: number): Node | undefined | false {
        const painter = this.graphContext.getStylePainter?.();
        // A pass in progress may have half-written the style a mesh key is read from (#9414, #9442).
        if (
            painter === undefined ||
            painter.isPainting ||
            !this.styleHiddenRows.has(row) ||
            !this.endShownByPendingPaint(row)
        ) {
            return false;
        }

        return this.unbuiltPainted(painter, row);
    }

    /**
     * Take one batch of pending nodes and paint it, in row order.
     *
     * A row built here is painted at once; its rebuilt mesh goes with the batch's (#9184). A node
     * that has its `Node` already is painted at its turn among them, not after them: a look's meshes
     * are made when its first row is painted, and opaque looks at one depth draw in the order their
     * meshes were made, so painting the built rows first drew a `Node` read before the frame (issue
     * #9185) under looks the objects path draws it over.
     *
     * A batch is sized from the last batch's speed, which can be a far cheaper repaint than this one: a color pass
     * paints a node in microseconds, and turning labels on builds each node a label in about half a millisecond, so
     * the size a color pass set built 10,000 labels in one 7 s task. So a batch that rebuilds no mesh looks at the
     * clock every {@link NODE_PAINT_BATCH} nodes once it has painted `least`, and leaves the rest waiting at the
     * deadline, on either render path. One that rebuilds a mesh paints every node it took: their meshes are already
     * torn down, together.
     * @param painter - Where the paint is read from.
     * @param rows - Every node, by index.
     * @param size - The most nodes the batch takes.
     * @param least - How many it paints whatever the clock says.
     * @param deadline - When the frame's paint budget runs out, by `performance.now()`.
     * @returns Each node of the batch and its paint, how many rows were taken, and what painting them resized and rebuilt.
     */
    private paintNodeBatch(
        painter: StylePainter,
        rows: Pick<ReadonlyMap<number, Node>, "get">,
        size: number,
        least: number,
        deadline: number,
    ): { painted: [Node, NodePaint][]; taken: number; resized: ReadonlySet<Node>; rebuilt: boolean } {
        const painted: [Node, NodePaint][] = [];
        const planned = painter.peekNodes(size);
        /**
         * The rows of `planned` that have a `Node`, with their paints.
         * @param from - The first place in `planned`.
         * @param to - The place after the last.
         * @returns Each such row's `Node` and paint.
         */
        const existingIn = (from: number, to: number): [Node, NodePaint][] => {
            const existing: [Node, NodePaint][] = [];
            for (const index of planned.slice(from, to)) {
                const node = rows.get(index);
                const paint = node === undefined ? null : this.paintOf(painter, index);
                if (node !== undefined && paint !== null) {
                    existing.push([node, paint]);
                }
            }
            return existing;
        };
        // ONLY THE ROWS THE BATCH CAN TAKE ARE READ AHEAD. Whether a batch rebuilds a mesh was read from the paint of
        // every row it planned, and a batch that rebuilds none stops at the clock: the frame that puts the nodes in
        // view first paints 32 of them, yet read the paints of the 1,563 rows a 50,000-node batch plans, about 113 ms
        // of the frame before the first label was drawn (issue #11695). The rows it is sure to take are read first;
        // only when one of them rebuilds is the whole batch read and torn down together. Otherwise each later chunk
        // is read as it is taken, and one that would rebuild a mesh is left for the next frame's batch.
        // An unbounded call (`drawArrivedPaint`) applies the whole repaint, as before: every planned row is read.
        const sure =
            deadline === Number.POSITIVE_INFINITY ? planned.length : Math.min(planned.length, Math.max(least, 1));
        const head = existingIn(0, sure);
        const rebuilds = head.some(([node, paint]) => nodeRebuildsFor(node, paint));
        // one teardown for the whole batch, before any of it is painted (see `paintNodes`)
        const rebuilt = releaseRebuiltMeshes(rebuilds ? [...head, ...existingIn(sure, planned.length)] : []);
        // Under "batched" too: a row built there is painted after each chunk (`paintBuiltSoFar`), not when
        // `buildRowsTogether` ends, so the clock sees its paint. Painted at the end, turning labels on built every
        // row's label in one task: 0.5 s at 1,000 nodes and 0.8-1.1 s at 5,000, against 0.1 and 0.15 s on objects.
        const batches = this.graphContext.getNodeBatches?.() ?? null;
        const stops = rebuilt.length === 0;
        const recoloredBefore = batches?.recolored ?? 0;
        let taken = 0;
        let resized: ReadonlySet<Node> = new Set();
        dataManagerInternals.buildRowsTogether(this.dataManager, () => {
            resized = collectResizedNodes(() => {
                while (taken < planned.length && !(stops && taken >= least && performance.now() >= deadline)) {
                    const end = stops
                        ? Math.min(planned.length, taken === 0 ? sure : taken + NODE_PAINT_BATCH)
                        : planned.length;
                    if (
                        stops &&
                        taken >= sure &&
                        existingIn(taken, end).some(([node, paint]) => nodeRebuildsFor(node, paint))
                    ) {
                        break;
                    }
                    const chunk = painter.takeNodes(end - taken);
                    taken = end;
                    this.notePaintedRows(chunk);
                    this.paintTakenNodes(painter, rows, chunk, painted);
                    dataManagerInternals.paintBuiltSoFar(this.dataManager);
                }

                // A recolor of rows drawn with no `Node` is one color write a row (`NodeBatches.recolor`), and the
                // whole of it is uploaded once: it finishes on this frame rather than spreading over a second of
                // frames sized for a repaint that rebuilds looks (issue #11236). A row with a `Node`, or any paint
                // that was more than a color, leaves the rest to the frames after.
                // ponytail: no clock here; a recolor of millions of rows is one long task, add a deadline if that bites.
                // Not in the minimum-work mode, whose frames each paint the least on purpose (`minimumWorkPerFrame`).
                while (
                    batches !== null &&
                    !minimumWorkPerFrame() &&
                    taken > 0 &&
                    painter.hasPendingNodes &&
                    batches.recolored - recoloredBefore === taken
                ) {
                    const next = painter.peekNodes(RECOLOR_CHUNK);
                    if (next.some((row) => rows.get(row) !== undefined)) {
                        break;
                    }

                    const chunk = painter.takeNodes(next.length);
                    taken += chunk.length;
                    this.notePaintedRows(chunk);
                    this.paintTakenNodes(painter, rows, chunk, painted);
                }
            });
        });

        return { painted, taken, resized, rebuilt: rebuilt.length > 0 };
    }

    /**
     * Paint rows a batch took, in row order, building a `Node` for a row drawn with none when it needs one.
     * @param painter - Where the paint is read from.
     * @param rows - Every node, by index.
     * @param taken - The rows.
     * @param painted - Receives each node painted and its paint.
     */
    private paintTakenNodes(
        painter: StylePainter,
        rows: Pick<ReadonlyMap<number, Node>, "get">,
        taken: readonly number[],
        painted: [Node, NodePaint][],
    ): void {
        // read once for the rows, not once a row: each read checks the mask is up to date (issue #11868)
        const visible = this.viewMasks?.visibility?.nodes();
        for (const index of taken) {
            const own = rows.get(index);
            const node = own ?? this.unbuiltPainted(painter, index, true, visible);
            const paint = node === undefined ? null : this.paintOf(painter, index);
            if (node === undefined || paint === null) {
                // A row painted with no paint of a Node's is not known to be a halo's alone.
                this.paintedBeyondHalos = true;
                continue;
            }

            painted.push([node, paint]);
            // A paint that only gives its node a halo, or takes it away, shows or hides no other mesh.
            const onlyHalo = own?.paintChangesOnlyHalo(paint) === true;
            this.paintedBeyondHalos ||= !onlyHalo;
            this.paintedHalos ||= onlyHalo;
            if (own !== undefined) {
                const toggles = own.togglesOwnMeshes();
                own.applySessionPaint(paint);
                this.ownMeshesPainted ||= !onlyHalo && (toggles || own.togglesOwnMeshes());
            }
        }
    }

    /**
     * The `Node` a filtered row drawn in context needs, as `applyColumnRows` builds one: a row painted after the masks
     * were applied (a load under a filter) drew no context point. None while hidden nodes are not drawn in context.
     * @param id - The row's node.
     * @returns The `Node` to paint, or undefined.
     */
    private contextNodeOf(id: NodeIdType): Node | undefined {
        if (this.viewMasks?.showContext?.() !== true) {
            return undefined;
        }

        const node = dataManagerInternals.buildRow(this.dataManager, id);
        if (node?.setRenderState("context") === true) {
            this.sceneChanged = true;
        }

        return node;
    }

    /**
     * Draw a row stored with no `Node` from its paint, and build its `Node` only for a paint the
     * batches cannot draw (`NodeBatches.paintRow`).
     * @param painter - Where the paint is read from.
     * @param index - The row.
     * @param taken - Whether a repaint batch took the row and paints its new `Node` on this frame: then the build
     *     does not queue the row to be painted again, which went over every row of a label build twice (issue #11649).
     * @param visible - The visibility mask, when the caller read it once for many rows.
     * @returns The row's new `Node` to paint, or undefined when the batches drew it or no row is stored there.
     */
    private unbuiltPainted(
        painter: StylePainter,
        index: number,
        taken = false,
        visible?: ElementMask<NodeId>,
    ): Node | undefined {
        const id = dataManagerInternals.unbuiltAt(this.dataManager, index);
        // one style per look, not per row (`StylePainter.rowPaint`); kept for the frame only when a `Node` is built
        // below, whose paint is read again: keeping every row's was a map entry per row of a 100,000-row recolor
        // (issue #11868)
        const paint = id === undefined ? null : this.paintOf(painter, index, false);
        const batches = this.graphContext.getNodeBatches?.() ?? null;
        const table = this.graphContext.getRowTable?.() ?? null;
        const filtered = (): boolean => (visible ?? this.viewMasks?.visibility?.nodes())?.has(index) === false;
        // A row a style hides (what lies outside a time window) draws nothing, and needs no `Node` to hide it.
        // Its bound goes to 0 as a hidden `Node`'s does, so a pick or a region skips it.
        if (paint?.style.visible === false) {
            batches?.hideRow(index);
            table?.hide(index, true);
            if (!this.styleHiddenRows.has(index)) {
                this.styleHiddenRows.add(index);
                this.noteEndsChanged(index);
            }

            return undefined;
        }

        if (this.styleHiddenRows.delete(index)) {
            this.noteEndsChanged(index);
        }

        if (id === undefined || paint === null) {
            return undefined;
        }

        if (batches?.paintRow(index, paint) === true) {
            // shown again: hidden now only if a filter hides it, as `applyColumnRows` writes
            const hidden = filtered();
            table?.hide(index, hidden);
            return hidden ? this.contextNodeOf(id) : undefined;
        }

        // Past `limits.objectRows`, a row whose look no batch draws is drawn as a plain body, and
        // keeps no `Node` (design/rendering/row-renderer.md section 8).
        const cap = this.dataManager.renderLimits?.objectRows?.() ?? Number.POSITIVE_INFINITY;
        const plain =
            batches === null || dataManagerInternals.nodesLive(this.dataManager) < cap ? null : plainNodePaint(paint);
        if (plain !== null && batches?.paintRow(index, plain) === true) {
            table?.hide(index, filtered());
            if (plain.labelled === true) {
                // label sampling may pick it, and then builds it a `Node` for the label (`buildPlainRows`)
                LabelDeclutter.notePlainLabel(this.graphContext.getScene(), this.graphContext);
            }

            return undefined;
        }

        // The paint read above, not read again by the build: no pass is painting while a frame paints (`syncStyles`).
        this.framePaints?.set(index, paint);
        return dataManagerInternals.buildRow(this.dataManager, id, taken, paint);
    }

    /** How many rows of each kind the last `W_OBJECT_CAP` reported. */
    private readonly reportedPlain = { nodes: 0, edges: 0 };

    /**
     * The graph was emptied: no row is held plain any more, so a reload past a budget reports it again.
     * @internal
     */
    dataCleared(): void {
        this.viewSized.clear();
        this.objectReach = null;
        this.nodesToPlace.clear();
        this.unsized.clear();
        this.reportedPlain.nodes = 0;
        this.reportedPlain.edges = 0;
        this.styleHiddenRows.clear();
    }

    /**
     * The object budgets changed: every row held plain is painted again, so one the new budget has room
     * for gets its object. A row that has its object keeps it, as at any paint.
     * @internal
     */
    limitsChanged(): void {
        const painter = this.graphContext.getStylePainter?.();
        if (painter === undefined) {
            return;
        }

        for (const row of this.graphContext.getNodeBatches?.()?.plainRowIndices() ?? []) {
            painter.queue("node", row);
        }

        for (const row of this.graphContext.getEdgeRowLines?.()?.plainRows() ?? []) {
            painter.queue("edge", row);
        }
    }

    /**
     * The rows held plain whose own paint draws a label, for label sampling to pick from.
     * @returns Each row and its node's id.
     * @internal
     */
    plainLabelRows(): { row: number; id: NodeIdType }[] {
        const rows: { row: number; id: NodeIdType }[] = [];
        for (const row of this.graphContext.getNodeBatches?.()?.plainRowIndices(true) ?? []) {
            const id = dataManagerInternals.unbuiltAt(this.dataManager, row);
            if (id !== undefined) {
                rows.push({ row, id });
            }
        }

        return rows;
    }

    /**
     * Build the `Node`s of the rows held plain that label sampling picked, so their labels are drawn:
     * their own paint is queued for the next frame, and painted together.
     * ponytail: a `Node` stays when a later pass drops its label, so the objects grow by the rows that
     * ever won a cell; turn it back into a plain row if zooming about builds too many.
     * @param ids - The rows' node ids.
     * @internal
     */
    buildPlainRows(ids: readonly NodeIdType[]): void {
        dataManagerInternals.buildRowsTogether(this.dataManager, () => {
            for (const id of ids) {
                dataManagerInternals.buildRow(this.dataManager, id);
            }
        });
    }

    /**
     * Say once a repaint settles, as `W_OBJECT_CAP`, that rows past an object budget are drawn plain.
     * @param of - Which rows.
     */
    private reportObjectCap(of: "nodes" | "edges"): void {
        const held =
            (of === "nodes"
                ? this.graphContext.getNodeBatches?.()?.plainRowCount
                : this.graphContext.getEdgeRowLines?.()?.plainCount) ?? 0;
        if (held === this.reportedPlain[of]) {
            return;
        }

        this.reportedPlain[of] = held;
        const limits = this.dataManager.renderLimits;
        const cap = of === "nodes" ? limits?.objectRows?.() : limits?.objectEdges?.();
        const built =
            of === "nodes"
                ? dataManagerInternals.nodesLive(this.dataManager)
                : dataManagerInternals.edgesLive(this.dataManager);
        if (held > 0 && cap !== undefined) {
            limits?.objectCap?.(of, built + held, cap);
        }
    }

    /** How many nodes the last node batch painted a millisecond, or 0 before one has been timed. */
    private nodePaintRate = 0;

    /** Whether the repaint now waiting has had its nodes in view moved to the front; see {@link paintInViewFirst}. */
    private inViewFirst = false;

    /**
     * Move the waiting nodes the camera sees ahead of the rest, once per repaint that spans frames (issue #10800).
     *
     * A repaint too large for one frame was painted in row order, so the node a reader zoomed in on waited for every
     * row before it: turning labels on at 10,000 nodes builds about 313 labels a frame, and a node in the middle of
     * the rows got its label 16 frames (seconds) after the click. The nodes in view go first, nearest the middle of the view
     * first, so the labels a reader can read are drawn on the first frame; the rest follow in row order. A repaint that fits in one frame keeps its
     * row order (see {@link paintNodeBatch} on why that order matters for looks drawn at one depth).
     *
     * Only a node whose paint keeps its mesh goes first (a label turned on, a color): one that makes a look's source
     * or moves its instance to another source keeps its row's turn. Which of two nodes at one depth draws over the
     * other follows the order their sources were made and their instances joined them, and the view is read from
     * wherever the nodes stand when the repaint starts, which on a load is before the layout has placed them or after,
     * by the frame. Promoting those drew one file two ways on two loads (issue #11384).
     * ponytail: the view is read once, when the repaint starts; a camera moved mid-repaint does not reorder it again.
     * @param painter - Where the paint is read from.
     * @param rows - Every node, by index.
     * @param least - How many nodes a frame paints whatever the clock says.
     * @returns True when it put any node first.
     */
    private paintInViewFirst(
        painter: StylePainter,
        rows: Pick<ReadonlyMap<number, Node>, "get">,
        least: number,
    ): boolean {
        const waiting = painter.pendingNodeCount;
        const camera = this.graphContext.getScene().activeCamera;
        // Under "batched" a row with no `Node` is read from the row table, and goes first only while its paint keeps
        // the look its batch draws it with (`NodeBatches.keepsLook`), as a `Node` must keep its mesh.
        const batches = this.graphContext.getNodeBatches?.() ?? null;
        const table = batches === null ? null : (this.graphContext.getRowTable?.() ?? null);
        if (this.inViewFirst || waiting <= least || !camera || (batches !== null && table === null)) {
            return false;
        }
        this.inViewFirst = true;
        const planes = Frustum.GetPlanes(camera.getViewMatrix().multiply(camera.getProjectionMatrix()));
        const eye = camera.globalPosition;
        const ahead = camera.getForwardRay(1).direction;
        // NEAREST THE MIDDLE OF THE VIEW FIRST: the node a reader zoomed in on is drawn where the camera points, and on
        // a camera looking at a slant nodes on the near side are closer to the eye than it.
        const offAxis = (at: Vector3): number => {
            const to = at.subtract(eye);
            const along = Vector3.Dot(to, ahead);
            return to.lengthSquared() - along * along;
        };
        // ONLY THE NEAREST A BATCH'S WORTH: whether a node keeps its mesh is read from its paint, and building the paint
        // of every node in view to rank them took 130-270 ms of the first frame when a label read from each node's
        // name made every node a look of its own (issue #11462). The nearest are checked, nearest first, until a
        // batch's worth keep their mesh (or twice that many were checked); the rest keep their row's turn.
        const near: { row: number; node: Node | undefined; distance: number }[] = [];
        const distances: number[] = [];
        for (const row of painter.peekNodes(waiting)) {
            const node = rows.get(row);
            const at = UpdateManager.inViewAt(row, node, table, planes);
            if (at !== null) {
                const distance = offAxis(at);
                near.push({ row, node, distance });
                distances.push(distance);
            }
        }
        const first = new Map<number, number>();
        // Only the nearest twice a batch's worth are ranked: sorting every node in view took about 25 ms of the first
        // frame of a repaint at 100,000 nodes (issue #11868).
        const order = nearestFirst(distances, 2 * least);
        for (let at = 0; at < order.length && first.size < least; at++) {
            const { row, node, distance } = near[order[at]];
            let keeps: boolean;
            if (node === undefined) {
                keeps = batches !== null && this.rowKeepsLook(painter, batches, row);
            } else {
                const paint = this.paintOf(painter, row);
                keeps = paint !== null && nodeKeepsMeshFor(node, paint);
            }
            if (keeps) {
                first.set(row, distance);
            }
        }
        painter.promoteNodes((row) => first.get(row) ?? Number.POSITIVE_INFINITY);
        return first.size > 0;
    }

    /**
     * Whether a row with no `Node` keeps the look its batch draws it with under the paint it is waiting for
     * (`NodeBatches.keepsLook`), read from its look's mesh key when that is the key it is drawn with: a paint of the
     * same key keeps it whatever the row's words, so the row's own words are written only when the keys differ.
     * @param painter - Where the paint is read from.
     * @param batches - The node batches.
     * @param row - The node row.
     * @returns True when it keeps its look.
     */
    private rowKeepsLook(
        painter: StylePainter,
        batches: NonNullable<ReturnType<NonNullable<GraphContext["getNodeBatches"]>>>,
        row: number,
    ): boolean {
        const look = painter.nodeLook(row);
        if (look === null) {
            return false;
        }
        if (batches.lookOf(row)?.paint.meshKey === look.meshKey) {
            return batches.keepsLook(row, look);
        }
        const paint = this.paintOf(painter, row);
        return paint !== null && batches.keepsLook(row, paint);
    }

    /**
     * Where a waiting row is drawn, when the camera sees it: its `Node`'s place, or under "batched" its row's.
     * @param row - The node row.
     * @param node - Its `Node`, if it has one.
     * @param table - The row table, under "batched".
     * @param planes - The camera's frustum.
     * @returns The place, or null when it is out of view.
     */
    private static inViewAt(
        row: number,
        node: Node | undefined,
        table: RowTable | null,
        planes: Plane[],
    ): Readonly<Vector3> | null {
        // A `Node` a batch draws (a labeled row, once labels were turned on before) is read from its row as well: its
        // bounds compute its anchor's world matrix, about 55 ms over 50,000 such nodes on the frame that turns labels
        // on again (issue #11695).
        if (node !== undefined && (table === null || !node.drawnInBatch)) {
            return node.isDrawnInFrustum(planes) ? node.drawnWorldPosition : null;
        }
        if (table === null || row >= table.rows || table.isHidden(row)) {
            return null;
        }
        const at = table.centerOf(row);
        return Frustum.IsPointInFrustum(at, planes) ? at : null;
    }

    /**
     * The paints one {@link syncStyles} call read, by row; null outside one. A row's paint is read up to three
     * times a frame (ranking the view, the batch's teardown check, painting it), and when a binding reads each node's
     * data (a label of its name) every row is a look of its own, built anew each time (issue #11462).
     */
    private framePaints: Map<number, NodePaint | null> | null = null;

    /**
     * One row's paint, read once per {@link syncStyles} call. No pass paints during the call (`syncStyles`), so
     * the paint cannot move under it.
     * @param painter - Where the paint is read from.
     * @param row - The node row.
     * @param keep - Whether a paint read here is kept for the rest of the call.
     * @returns Its paint.
     */
    private paintOf(painter: StylePainter, row: number, keep = true): NodePaint | null {
        const kept = this.framePaints;
        if (kept === null) {
            return painter.nodePaint(row);
        }
        let paint = kept.get(row);
        if (paint === undefined) {
            paint = painter.nodePaint(row);
            if (keep) {
                kept.set(row, paint);
            }
        }
        return paint;
    }

    /** How long the render loop's last pass spent applying paint, in ms. */
    private lastPaintMs = 0;

    /** The render loop's last frame less the paint the pass before it applied, in ms; none before a frame. */
    private lastDrawnMs = Number.POSITIVE_INFINITY;

    /**
     * How many nodes a frame's batch takes: what the last batch's speed says fits in the budget,
     * never fewer than {@link NODE_PAINT_BATCH}, and never fewer than a {@link REPAINT_FRAMES}-th of
     * the graph's nodes.
     * @param budgetMs - The frame's paint budget.
     * @param nodes - How many nodes the graph holds.
     * @returns The batch size.
     */
    private nodeBatchSize(budgetMs: number, nodes: number): number {
        // An unbounded frame (no budget given) takes everything at once, in the minimum-work mode too: a layout that
        // reads the sizes asks for the whole repaint (`drawArrivedPaint`), and under "batched" a row no batch has
        // painted has no size to read.
        if (budgetMs === Number.POSITIVE_INFINITY) {
            return budgetMs;
        }

        if (minimumWorkPerFrame()) {
            return MINIMUM_PAINT_BATCH;
        }

        return Math.max(NODE_PAINT_BATCH, Math.ceil(nodes / REPAINT_FRAMES), Math.floor(this.nodePaintRate * budgetMs));
    }

    /**
     * Paint one batch of the pending nodes, sized to the frame's budget.
     * @param painter - Where the paint is read from.
     * @param deadline - When this frame's paint budget runs out.
     */
    private syncNodeStyles(painter: StylePainter, deadline: number): void {
        // A rebuilt mesh leaves the scene's mesh count as it was, and a frozen scene draws the old one.
        // A time window's slide says for itself: only a rebuilt mesh or a node's own meshes shown or
        // hidden reach the list of what is drawn, as a mask's rows do (`applyNodeRows`).
        const slide = painter.nodesFromRowsOnly;
        this.ownMeshesPainted = false;
        this.paintedBeyondHalos = false;
        this.paintedHalos = false;
        // A few rows waiting (an edit's) are looked up one by one: listing every node by its row,
        // again after each add or removal moved the node version, cost the whole graph per edit.
        const rows: Pick<ReadonlyMap<number, Node>, "get"> = this.paintIndex.rows?.version !==
            this.dataManager.nodeVersion && painter.pendingNodeCount * FEW_ROWS < this.dataManager.nodes.size
            ? { get: (row) => dataManagerInternals.builtNodeAtRow(this.dataManager, row) }
            : this.nodesByRow();

        // ONE BATCH, AND SO ONE TEARDOWN, A FRAME. A batch that rebuilds a mesh pays a pass over
        // every scene list (`disposeReleased`) whatever its size, about 28 ms at 50,000 nodes, so
        // batches of 128 nodes made a 50,000-node repaint about 390 such passes: 3.3 s of one
        // checklist tick (ws-polish 3), and the pass alone overran the frame's budget. A frame now
        // takes one batch: as many nodes as the last batch's speed says fit in the budget, and never
        // less than a REPAINT_FRAMES-th of the graph, so the pass is paid at most that many times
        // however large the graph. Labels the batch's rebuilds drop are released together too.
        const nodes = this.dataManager.nodes.size;
        const least = minimumWorkPerFrame()
            ? MINIMUM_PAINT_BATCH
            : Math.max(NODE_PAINT_BATCH, Math.ceil(nodes / REPAINT_FRAMES));
        // The frame that just put the nodes in view first paints only the nearest few whatever the clock says, so the
        // node a reader looks at is drawn on it: a batch's worth of labels (313 at 10,000 nodes, about 0.4 ms each)
        // held that frame back by more than 100 ms (issue #11462). The frames after paint their share as before. A
        // frame that put none first (a load's rows no batch draws yet, a new size) paints its share too: cut to the
        // few, it only added a frame to the repaint.
        // Only the few, not the few at least: a frame after a slow one has that frame's length to paint in
        // (`styleBudgetFor`), and the first frame of a label build at 50,000 nodes then built labels for 250 ms past
        // its 32 before the first was drawn (issue #11695).
        const promoted = this.paintInViewFirst(painter, rows, least);
        const floor = promoted ? Math.min(least, FIRST_VIEW_PAINT) : least;
        const { resized, rebuilt } = disposeLabelsTogether(() => {
            const start = performance.now();
            const {
                painted: batch,
                taken,
                ...painted
            } = this.paintNodeBatch(
                painter,
                rows,
                promoted && deadline !== Number.POSITIVE_INFINITY ? floor : this.nodeBatchSize(deadline - start, nodes),
                floor,
                deadline,
            );
            if (painter.nodesFromBuildsOnly) {
                for (const [node] of batch) {
                    this.builtNodesPainted.add(node);
                }
            }
            const spent = performance.now() - start;
            // Under "batched" a row the batches drew comes back with no `Node`, and counting only the
            // Nodes left the speed at 0, so every batch was the floor (a REPAINT_FRAMES-th of the graph).
            const counted = (this.graphContext.getNodeBatches?.() ?? null) !== null ? taken : batch.length;
            this.nodePaintRate = spent > 0 ? counted / spent : 0;
            return { resized: new Set(painted.resized), rebuilt: painted.rebuilt };
        });

        // The next repaint reads the view again.
        this.inViewFirst &&= painter.pendingNodeCount > 0;
        // A paint that only gave nodes drawn by their own meshes a halo, or took one away (pinning a node), leaves
        // the rest of the list of what is drawn as it was: the halos report themselves (`haloTouched`).
        // A frame that painted nothing is not one: it says nothing about what the repaint changed.
        const onlyHalos =
            this.paintedHalos && !this.paintedBeyondHalos && (this.graphContext.getNodeBatches?.() ?? null) === null;
        this.repaintBeyondHalos ||= !onlyHalos;
        this.sceneChanged ||= (!slide && !onlyHalos) || rebuilt || this.ownMeshesPainted;
        if (rebuilt || resized.size > 0) {
            for (const group of this.redrawGroups()) {
                resized.add(group);
            }
        }

        if (resized.size > 0) {
            // A repaint too large to place by its rows ends in a walk of every edge, which places these edges too.
            // Placed here as well, a layer turning every node translucent placed its edges on the frames that
            // painted their ends and again in that walk: 273 ms of a 680 ms restyle at 10,000 nodes (issue #10018).
            this.remeasureEdgesOf(resized, !this.repaintEndsInWalk(painter));
        }

        // While a load holds the draw, the edges of a resized node are not placed with its batch: the walk that ends
        // the repaint places them.
        this.repaintMovedEdgeEnds ||= resized.size > 0 || this.dataManager.drawHeld;

        // A repaint can change how a node is drawn in ways that move where its edges stop without
        // moving the node, so the frame that finishes the repaint visits every edge. The frames in
        // between walk no edge: on a graph of 36,906 edges that walk was most of every frame a
        // repaint was spread over. A frame that resized a node places only that node's edges again.
        // A time window's slide changes nothing but the rows it painted, and the lines above placed
        // the edges of any node of those that changed size or was rebuilt.
        // A repaint that changed no node's size, shape or outline (a color, say) walks no edge at all: every change
        // that moves where an edge stops reports itself (`Node.edgeEndsChanged`), and a walk of edges none of whose
        // ends moved places nothing. On the "objects" path it walked every edge twice for nothing (issue #10018).
        if (!painter.hasPendingNodes) {
            this.reportObjectCap("nodes");
            this.finishNodeRepaint(painter);
        }
    }

    /**
     * Place what the frame that finished a node repaint owes the edges; see {@link syncNodeStyles}.
     * @param painter - Where the rows were queued.
     */
    private finishNodeRepaint(painter: StylePainter): void {
        const rowsOnly = painter.takeNodesRowsOnly();
        const buildsOnly = painter.takeNodesBuildsOnly();
        const few = this.paintedRows;
        this.paintedRows = [];
        const endsMoved = this.repaintMovedEdgeEnds;
        this.repaintMovedEdgeEnds = false;
        const built = new Set(this.builtNodesPainted);
        this.builtNodesPainted.clear();
        const beyondHalos = this.repaintBeyondHalos;
        this.repaintBeyondHalos = false;
        // A halo is drawn around its node and moves no edge's end: a repaint that changed only halos places no edge.
        if (rowsOnly || !beyondHalos) {
            return;
        }

        if (buildsOnly) {
            // Nodes built from their rows (a hover under "batched") are drawn as their rows were: their own edges
            // are placed again, not every edge of the graph, a whole walk per node hovered (issue #9166).
            this.remeasureEdgesOf(built);
            return;
        }

        // A repaint of a few nodes -- the ends of an added edge, a node an edit built -- places
        // those nodes' edges, not every edge (issue #9164).
        if (few !== null && this.placeEdgesOfRows(few)) {
            return;
        }

        if (endsMoved) {
            this.forceEdgeWalk();
        }

        this.paintIndex = { rows: null };
    }

    /**
     * Whether a frame of the node repaint under way resized a node (or ran while a load held the draw), so the frame
     * that finishes it walks every edge; see {@link syncNodeStyles}.
     */
    private repaintMovedEdgeEnds = false;

    /**
     * Whether the node repaint under way will end in a walk of every edge ({@link syncNodeStyles}): it has painted
     * too many rows to place their edges one by one, and it is neither a time window's slide nor only `Node`s built
     * from their rows. It is asked only on a frame that resized a node, which owes that walk
     * ({@link repaintMovedEdgeEnds}).
     * @param painter - Where the paint is read from.
     * @returns True when it will.
     */
    private repaintEndsInWalk(painter: StylePainter): boolean {
        return this.paintedRows === null && !painter.nodesFromRowsOnly && !painter.nodesFromBuildsOnly;
    }

    /** The Nodes a repaint of only Nodes built from their rows has painted so far ({@link syncNodeStyles}). */
    private readonly builtNodesPainted = new Set<Node>();

    /**
     * The node rows the repaint under way has painted, or null once they are too many to place their
     * edges one by one; see {@link placeEdgesOfRows}.
     */
    private paintedRows: number[] | null = [];

    /**
     * Note the node rows a frame's paint batch took.
     * @param rows - The rows.
     */
    private notePaintedRows(rows: readonly number[]): void {
        if (this.paintedRows === null) {
            return;
        }

        if (this.paintedRows.length + rows.length > this.dataManager.nodes.size * MOST_MOVED_SHARE) {
            this.paintedRows = null;
            return;
        }

        pushAll(this.paintedRows, rows);
    }

    /**
     * Place again the edges of some repainted nodes, as a walk of every edge would, when they are few: at once,
     * or, while an edit's own new rows hold the draw, on the frame that releases it.
     * @param rows - The node rows.
     * @returns False when a row no longer names a node, and every edge has to be walked.
     */
    private placeEdgesOfRows(rows: readonly number[]): boolean {
        // While a load holds the draw, `placeTouchedEdges` keeps them for the frame that releases it.

        for (const row of rows) {
            // By the row's id, built or not: a `Node` built this frame is not in the rows by index yet.
            const id = this.dataManager.nodeIdAtRow(row);
            if (id === undefined) {
                return false;
            }

            for (const edge of this.edgesAt(id)) {
                this.remeasureEdge(edge);
                this.edgesToPlace.push(edge);
            }

            // ...and its curves drawn with no `Edge`, cut again at its new outline
            this.graphContext.getEdgeRowLines?.()?.endChanged(row);
        }

        this.sceneChanged = true;
        return true;
    }

    /**
     * Make the `Edge`s built at a row drawn with no `Node` measure their ends again and place them, after the row's
     * drawn size or shape changed: as {@link remeasureEdgesOf} does for a resized `Node` (issue #9857).
     * @param row - The node row.
     * @internal
     */
    placeEdgesOfRow(row: number): void {
        this.repaintMovedEdgeEnds = true;
        this.placeEdgesOfRows([row]);
    }

    /**
     * Make the edges of resized nodes measure again, and place them this frame. While a load holds
     * the draw they wait for their own paint, or for the walk that ends the repaint.
     * @param resized - The nodes this frame resized.
     * @param place - False to leave placing them to a walk of every edge already owed.
     */
    private remeasureEdgesOf(resized: ReadonlySet<Node>, place = true): void {
        const lines = this.graphContext.getEdgeRowLines?.() ?? null;
        // On "objects", a node no edge was ever placed or cut at has no edge end to measure again; an edge placed later
        // is measured then (issue #11647). Under node batches an end may be a row, which keeps no such mark.
        const marked = (this.graphContext.getNodeBatches?.() ?? null) === null;
        for (const node of resized) {
            if (marked && !node.edgeEndsMeasured) {
                this.sceneChanged = true;
                continue;
            }

            this.remeasureEdgesAt(node.id, place);
            // the curves drawn with no `Edge` on it are cut again at its new outline (`EdgeRowLines.endChanged`)
            if (node.index !== INVALID_INDEX) {
                lines?.endChanged(node.index);
            }
        }
    }

    /**
     * Make one edge measure its ends again after a node of it changed size or shape. A restyle lays the edge within
     * the pass, while a view-sized node is still drawn at scale 1, and the pass's screen sizing scales it back
     * afterwards: forgetting the scales the edge was last cut at makes {@link retrimForNodeScales} cut it again at
     * the scale it is drawn at, instead of finding the node back at the scale it had before and leaving the line
     * cut at scale 1 (issue #10692).
     * @param edge - The edge.
     */
    private remeasureEdge(edge: Edge): void {
        edge.invalidatePositionCache();
        this.trimmedAt.delete(edge);
    }

    /**
     * Make the edges of one node measure again, and place them this frame unless a load holds the draw.
     * @param id - The node.
     * @param placeNow - False to leave placing them to a walk of every edge already owed.
     */
    private remeasureEdgesAt(id: NodeIdType, placeNow: boolean): void {
        this.sceneChanged = true;
        const place = placeNow && !this.dataManager.drawHeld;
        for (const edge of this.edgesAt(id)) {
            this.remeasureEdge(edge);
            if (place) {
                this.edgesToPlace.push(edge);
            }
        }
    }

    /**
     * Every node by its row, built once for a repaint rather than on each frame of it, because the
     * data manager keeps its nodes by id.
     * @returns The nodes by index.
     */
    private nodesByRow(): ReadonlyMap<number, Node> {
        const { nodeVersion } = this.dataManager;

        if (this.paintIndex.rows?.version !== nodeVersion) {
            const map = new Map<number, Node>();

            for (const node of dataManagerInternals.builtNodes(this.dataManager)) {
                map.set(node.index, node);
            }

            this.paintIndex.rows = { version: nodeVersion, map };
        }

        return this.paintIndex.rows.map;
    }

    /**
     * The `Edge`s built so far, building none: an edge stored with no `Edge` has no line object
     * to restyle, mask, retrim or renumber. Every edge while all are built.
     * @returns They.
     */
    private builtEdges(): MapIterator<Edge> {
        return dataManagerInternals.builtEdges(this.dataManager).values();
    }

    /** Lay every built edge again from its ends' places now, however little they moved since it was last laid. */
    private relayEveryEdge(): void {
        for (const edge of this.builtEdges()) {
            edge.invalidatePositionCache();
        }
        this.graphContext.getEdgeRowLines?.()?.placeEveryCurve();
        this.forceEdgeWalk();
        this.updateEdges();
    }

    /**
     * A node's built edges, from the store's incidence lists through the data manager: no edit or hover lists every
     * built edge to find one node's (issues #9164, #10028).
     * @param id - The node's id.
     * @returns They.
     */
    private edgesAt(id: NodeIdType): Iterable<Edge> {
        return dataManagerInternals.builtEdgesAt(this.dataManager, id);
    }

    /**
     * Draw again each group grown for a camera other than the one now looking: a group's face is
     * sized for the perspective it is seen in, and nothing else redraws it once the layout rests,
     * so the framing's last camera move left it sized for the camera before (issue #4088). Run last
     * in a pass, after anything in it that moves the camera, so the frame drawn next is consistent.
     */
    private redrawGroupsForCamera(): void {
        for (const { group } of this.dataManager.groups) {
            const node = this.dataManager.nodes.get(group);
            if (node?.groupDrawnForAnotherCamera === true) {
                node.update();
                // An edge to a group ends on its outline, which just moved.
                this.forceEdgeWalk();
            }
        }
    }

    /**
     * Place the groups that follow their members on the box the members now make, and draw each
     * over it. A frame that places no node -- the layout stopped, nothing framing -- still applies
     * paint, and paint that resizes a member moves its group's box, while paint that rebuilds a
     * group's mesh leaves the new mesh unstretched until the group is drawn again (issue #3478).
     * @returns The group nodes drawn again, whose edges have to be measured again.
     */
    private redrawGroups(): Node[] {
        const { groups } = this.dataManager;
        if (groups.length === 0) {
            return [];
        }

        this.layoutManager.placeGroups();
        const drawn: Node[] = [];
        for (const { group } of groups) {
            const node = this.dataManager.nodes.get(group);
            if (node !== undefined) {
                node.update();
                drawn.push(node);
            }
        }

        return drawn;
    }

    /**
     * Hand each node its paint, at a cost in proportion to the nodes rather than to the scene.
     *
     * A node whose paint changes its source mesh disposes its mesh, its label and its drag
     * handler, and Babylon takes each of those out of scene-wide lists one search at a time; a
     * node whose size or shape changes also used to walk every edge to find its own. Restyling
     * every node's shape cost the size of the graph per node (issue #2749). So the meshes about to
     * go are all disposed first, inside the bulk teardown the data manager removes nodes with, the
     * new ones are built after it, and the caller finds the edges of the resized nodes in one walk.
     *
     * A mesh rebuilt at the same size and shape (a new opacity) leaves its edges where they end, so
     * only the nodes whose geometry changed are handed back for their edges to be placed again.
     * @param painted - Each node and the paint it is to be drawn with.
     * @returns The nodes whose size or shape changed, and whether any mesh was rebuilt (a group's
     *     rebuilt mesh has to be stretched over its members again).
     */
    private paintNodes(painted: readonly [Node, NodePaint][]): { resized: ReadonlySet<Node>; rebuilt: boolean } {
        const rebuilt = releaseRebuiltMeshes(painted);
        const resized = collectResizedNodes(() => {
            for (const [node, paint] of painted) {
                const own = node.togglesOwnMeshes();
                node.applySessionPaint(paint);
                this.ownMeshesPainted ||= own || node.togglesOwnMeshes();
            }
        });

        return { resized, rebuilt: rebuilt.length > 0 };
    }

    /**
     * Frame the whole graph on the next frame that has something to measure.
     *
     * The request is HONORED rather than merely permitted. Everything below this line paces the
     * periodic re-framing that follows a moving layout around, and that pacing answers "no" to
     * every frame once the layout has stopped -- so routing an explicit request through it made
     * `Graph.zoomToFit()` silent from the first settlement onwards, and made the element's own
     * "re-frame now that the layout has truly settled" call dead on arrival.
     * @param explicit - True when a consumer asked, so {@link UpdateManager.stopAutoZoomToFit}
     *   leaves the request standing.
     */
    enableZoomToFit(explicit = false): void {
        this.needsZoomToFit = true;
        this.forceZoomToFit = true;
        this.explicitZoomToFit ||= explicit;
        // Whatever an earlier pass found to frame, this request has not been answered yet.
        this.framingHasNothingToFrame = false;
        // Only reset the layout step count if we haven't zoomed yet
        // This prevents the counter from being reset when enableZoomToFit is called multiple times
        if (!this.hasZoomedToFit) {
            this.layoutStepCount = 0;
            this.lastZoomStep = 0;
            this.wasSettled = false;
        }
    }

    /**
     * Disable zoom to fit
     */
    disableZoomToFit(): void {
        this.needsZoomToFit = false;
        // An outstanding request goes with it, so switching auto-framing back on later does not
        // spend a re-frame somebody asked for before it was switched off.
        this.forceZoomToFit = false;
        this.explicitZoomToFit = false;
        this.fitRead = null;
    }

    /**
     * Stop the element's own framing -- the follow of a moving layout and any request the element
     * made itself -- but keep a consumer's outstanding `zoomToFit()`, which is answered once.
     */
    stopAutoZoomToFit(): void {
        this.needsZoomToFit = false;
        // The camera is the reader's or the consumer's now: a late input does not take it back.
        this.fitRead = null;
        if (!this.explicitZoomToFit) {
            this.forceZoomToFit = false;
        }
    }

    /**
     * Remember whether the element frames the graph on its own and what it still owes, for a
     * camera a tour places only for its own length.
     * @returns Puts the framing back as it was.
     */
    saveFraming(): () => void {
        const { needsZoomToFit, forceZoomToFit, explicitZoomToFit } = this;
        return () => {
            this.needsZoomToFit = needsZoomToFit;
            this.forceZoomToFit = forceZoomToFit;
            this.explicitZoomToFit = explicitZoomToFit;
            this.fitRead = null;
        };
    }

    /**
     * Get current zoom to fit state
     * @returns True if zoom to fit is enabled
     */
    isZoomToFitEnabled(): boolean {
        return this.needsZoomToFit;
    }

    /**
     * Get the current render frame count
     * @returns Total number of frames rendered
     */
    getRenderFrameCount(): number {
        return this.frameCount;
    }

    /**
     * Run a number of MODEL-UPDATE passes, drawing nothing.
     *
     * One pass is the half of a frame that happens before the picture: it steps the layout, moves
     * the meshes, applies queued style work and may re-frame the camera. It never puts a pixel on
     * screen, because that is `scene.render()` and this method does not call it. Use it when what
     * is being checked is the MODEL -- a mesh's material, a node's position, whether a framing
     * happened -- and use {@link UpdateManager.renderFrames} when a picture is needed.
     *
     * It was called `renderFixedFrames`, and every caller that read the name and wanted a picture
     * got layout steps and no frames instead.
     * @param count - How many update passes to run.
     */
    stepFrames(count: number): void {
        for (let i = 0; i < count; i++) {
            this.update();
        }
    }

    /**
     * Update AND draw a number of frames, the way the render loop does.
     *
     * The render loop is one update pass followed by one `scene.render()`, so this is that pair
     * repeated: after it returns, what is on the canvas is what the model says, and a frame drawn
     * while the picture was finished has been counted as such by
     * {@link UpdateManager.frameIsStable}.
     * @param count - How many frames to update and draw.
     */
    renderFrames(count: number): void {
        const scene = this.graphContext.getScene();

        for (let i = 0; i < count; i++) {
            this.update();
            scene.render();
        }
    }

    /**
     * Whether the picture on screen is the finished one.
     *
     * True only when the layout has converged, no framing is outstanding that could still move
     * the camera, no style work is queued, every drawn mesh has its shader, AND a frame has been
     * drawn since all of that became true. It is the difference between `graph-settled`, which fires the instant the LAYOUT
     * stops and one pass before the final framing is even requested, and a picture that will not
     * change again.
     *
     * It says nothing about a reader: somebody dragging the camera or a node changes the picture,
     * and the element does not call that instability.
     * @returns True when the last drawn frame drew the finished picture.
     */
    get frameIsStable(): boolean {
        // Asked of the state NOW as well as of the last pass: a style edit resolves with its
        // paint queued for the next pass, and until that pass runs the last frame drawn is the
        // picture from before the edit.
        return this.drawnFrameIsFinished && this.pictureIsFinished();
    }

    /**
     * Whether the last pass left a finished state that no drawn frame has shown yet: the frame
     * about to be drawn is the one that would be called final. Tests aim a race at that frame.
     * @returns True between a pass that finished the state and the first frame drawn from it.
     * @internal
     */
    get finalFrameIsNext(): boolean {
        return this.stateIsFinished && !this.drawnFrameIsFinished;
    }

    /**
     * Say that meshes were built outside a pass that moves anything, so the finished picture has
     * to be earned again.
     *
     * A new mesh can bring a shader variant nothing has compiled, or a texture still loading, and
     * a frame skips a mesh that is not ready. Most doors that build meshes also move something -- a
     * load starts the layout, a forward dimension change frames the camera -- and that clears the
     * finished flags on the next pass. An undo of a dimension change moves nothing, because the
     * layout stays at rest and the camera is the reader's; nor does a skybox. Without this the
     * last finished frame would still be called final while the new meshes are drawn as nothing:
     * an empty canvas after undoing 2D to 3D, and the old background after setting a skybox.
     */
    meshesAdded(): void {
        this.stateIsFinished = false;
        this.pending.changed();
    }

    /**
     * Say that the element moved what the canvas shows without moving anything a pass tracks -- a
     * camera placed without animation, a canvas resized -- so the next frame drawn is the final one
     * and the frame before it is not (issue #3377). Nothing else here would notice: the layout is
     * at rest, no framing is owed, and no style work is queued. A reader's own drag is not counted,
     * on purpose; see {@link UpdateManager.frameIsStable}. Only the view: the meshes drawn and their shaders are
     * the ones drawn before, so whether each has its shader is not asked again.
     */
    viewMoved(): void {
        this.pending.viewChanged();
    }

    /**
     * Whether a picture the scene draws is still loading, so the frame on screen does not show it yet: an image
     * annotation, painted onto its texture when the image arrives (issue #3383), or a background tinted by group
     * outlines laid out after it drew (issue #4243). Null when nothing loads that way. Asked as one entry of
     * {@link UpdateManager.pending}; new work enters that record itself (`begin`, `track` or `watch`).
     */
    picturesLoading: (() => boolean) | null = null;

    /**
     * Called once a pass, after the nodes have moved and been sized: a file's annotation arrow that ends at a node
     * stops at that node's outline as it is drawn now (issue #5231). Null when nothing needs it.
     * @internal
     */
    fitAnnotations: (() => void) | null = null;

    /**
     * Called once a pass, after the nodes have moved and been sized and annotations fitted: a held draft preview
     * pushes the nodes it adds off the graph's once nothing else moves the picture. Null when nothing needs it.
     * @internal
     */
    spreadDraft: (() => void) | null = null;

    /**
     * Whether the camera keeps the framing it has: a drawn draft that keeps the camera adds its nodes into
     * the view the reader already had. While it does, a framing the element owes (a resize with
     * `camera.refitOnResize`) frames the box the last fit framed, for the canvas as it is now, not the graph
     * with the draft's adds: a refit that took them in framed a canvas that shrank and grew back otherwise
     * than one that never resized, and leaving the camera alone kept a framing for a canvas size that was
     * gone, so whether a resize landed before or after the draft decided the picture (issue #10576). A
     * consumer's `zoomToFit()` still frames everything. Null when nothing keeps it.
     * @internal
     */
    framingKept: (() => boolean) | null = null;

    /** The whole box the last fit framed, spots included; what a kept framing frames again. */
    private lastFramed: FramingBox | undefined;

    /**
     * The meshes a file's annotations are drawn on, which a fit frames with the nodes: Cytoscape desktop fits its
     * annotations into the view too (cys-import-and-save: a picture beside the network takes half the canvas). Null
     * when nothing draws annotations.
     * @internal
     */
    annotationMeshes: (() => readonly Mesh[]) | null = null;

    /**
     * Whether an operation is queued or running, so the graph is about to change. Null when nothing queues
     * operations. Kept for code that set it, and asked as one `wait` entry of {@link UpdateManager.pending}; new
     * work enters that record itself.
     */
    operationsPending: (() => boolean) | null = null;

    /**
     * The renderer's count of fenced frames and whether the GPU has finished one, so a wait
     * for the final picture ends only once the GPU has finished the frame that drew it; see
     * `RenderManager.gpuFinishedFrame`. Null when nothing fences frames.
     * @internal
     */
    gpuFrames: { fenced: () => number; finished: (frame: number) => boolean } | null = null;

    /**
     * The renderer's fenced-frame count when the frame that drew the finished picture was drawn,
     * so its own fence is this plus one; null when no such fence is owed.
     */
    private finishedFrameFencedAfter: number | null = null;

    /** Callers of {@link UpdateManager.onceNothingIsOwed} still waiting. */
    private readonly owedWaiters = new Set<() => void>();

    /** Whether {@link UpdateManager.pollGpuWhileOnlyItIsOwed} has a check queued. */
    private gpuPollQueued = false;

    /**
     * Whether nothing is still owed to the picture: nothing in {@link UpdateManager.pending} is
     * pending, a queued operation included, and the frame drawn is the finished one. The one question `waitForStableFrame()` asks.
     * @returns True when the picture on screen is final and nothing queued will change it.
     */
    nothingIsOwed(): boolean {
        // `wait` work (a queued operation, issue #3528) too: the frame on screen is final about
        // the graph it shows, so `frameIsStable`, the frame announcement and the on-demand loop's
        // rest do not ask it, but a wait for the final picture does.
        return this.pending.firstPending("wait") === null && this.frameIsStable && this.gpuFinishedPicture();
    }

    /**
     * Whether the GPU has finished drawing the frame that drew the finished picture. The render
     * loop lets two WebGL frames be in flight, so the frame called final can still be queued on
     * the GPU behind an older one, and a screenshot or readback taken then can read the older
     * frame (issues #8344, #8346). Only that frame is waited for, not every frame since: a picture
     * that keeps drawing (a moving shader) on a GPU slower than the loop always has one in flight.
     * @returns True once that frame is done, or when no fence was owed.
     */
    private gpuFinishedPicture(): boolean {
        const before = this.finishedFrameFencedAfter;
        if (before === null || this.gpuFrames === null) {
            return true;
        }

        // Asked while the frame is still being drawn, its fence is not made yet.
        return this.gpuFrames.fenced() > before && this.gpuFrames.finished(before + 1);
    }

    /**
     * Call back once {@link UpdateManager.nothingIsOwed} is true: at once when it already is, else
     * on the first pass or drawn frame that finds it so.
     *
     * Level-triggered, unlike `graph-frame-stable`, which fires only when a drawn frame turns the
     * picture final. Work that starts and ends between two frames without changing the picture --
     * a derivation pass that paints nothing -- turns nothing final, so a waiter that attached while
     * it ran heard no event and waited out its timeout (issue #3527). Asked again after every
     * pass, which the render loop runs on every tick it does not hold, drawn or rested, a waiter
     * wakes on the first one that finds nothing owed.
     * @param callback - Called once, in a microtask of its own, so one that throws stops no pass and
     *   no other waiter.
     * @returns Stops waiting; a no-op once called back.
     */
    onceNothingIsOwed(callback: () => void): () => void {
        if (this.nothingIsOwed()) {
            queueMicrotask(callback);
            return () => undefined;
        }

        this.owedWaiters.add(callback);
        return () => {
            this.owedWaiters.delete(callback);
        };
    }

    /** Calls back every {@link UpdateManager.onceNothingIsOwed} waiter when nothing is owed now. */
    private wakeOwedWaiters(): void {
        if (this.owedWaiters.size === 0) {
            return;
        }

        if (!this.nothingIsOwed()) {
            this.pollGpuWhileOnlyItIsOwed();
            return;
        }

        for (const callback of this.owedWaiters) {
            queueMicrotask(callback);
        }
        this.owedWaiters.clear();
    }

    /**
     * Asks again from a task of its own while the GPU finishing the final frame is all a waiter
     * waits for. Asked only at the next pass, the fence was seen two frames after the frame it
     * marks: the browser updates a fence's status only once control has gone back to it, so the
     * pass after the frame read the old status. That cost a selection at 10k nodes about 15 ms.
     * It stops once the fence signals, a waiter is woken or something else is owed.
     */
    private pollGpuWhileOnlyItIsOwed(): void {
        if (this.gpuPollQueued || !this.frameIsStable || this.pending.firstPending("wait") !== null) {
            return;
        }

        this.gpuPollQueued = true;
        setTimeout(() => {
            this.gpuPollQueued = false;
            this.wakeOwedWaiters();
        }, 0);
    }

    /**
     * What still holds a wait for the final picture once the picture on screen is final: the GPU
     * still drawing the frame that drew it, which {@link UpdateManager.nothingIsOwed} waits for and
     * {@link UpdateManager.whyFrameIsNotStable} does not ask (issue #10721).
     * @returns The phrase, or null when the GPU owes nothing.
     * @internal
     */
    whatTheGpuOwes(): string | null {
        return this.gpuFinishedPicture() ? null : "the GPU has not finished drawing the final frame";
    }

    /**
     * What is still keeping the picture from being final, in a consumer's words.
     *
     * Written for the message a timed-out wait carries, because "the frame never settled" on its
     * own sends the reader to a debugger.
     * @returns One phrase naming the thing that is still moving.
     */
    whyFrameIsNotStable(): string {
        const first = this.pending.firstPending();
        if (first !== null) {
            return first.reason;
        }

        return this.drawnFrameIsFinished
            ? "the picture is final"
            : "nothing has drawn a frame since the graph stopped moving";
    }

    /**
     * Whether the layout can still move anything on screen.
     *
     * A layout is built running whether or not the graph has nodes, and the frame loop stops it
     * only once it settles over a graph that HAS nodes -- an empty graph has nothing to settle and
     * announces nothing. So on an element nobody has loaded data into, `running` stays true for
     * good. That is not a moving picture: a layout with no nodes moves nothing, and an empty graph
     * is a finished one.
     * @returns True when the layout is running over at least one node.
     */
    private layoutIsMoving(): boolean {
        return this.layoutManager.running && this.dataManager.nodes.size > 0;
    }

    /**
     * Whether the state this pass leaves behind is a picture that will not change again: nothing
     * in {@link UpdateManager.pending} is pending, asked live.
     * @returns True when nothing the element drives is still going to move.
     */
    private pictureIsFinished(): boolean {
        return this.pending.idle;
    }

    /**
     * Enter the work this manager can see in {@link UpdateManager.pending}, in the order a
     * timed-out wait names it. Each is a live question, asked every time completion is asked.
     */
    private watchOwnWork(): void {
        const work = this.pending;
        const scene = (): Scene => this.graphContext.getScene();
        const painter = (): StylePainter | undefined => this.graphContext.getStylePainter?.();

        work.watch("layout", "the layout is still running", () => this.layoutIsMoving());
        work.watch(
            "layout",
            "the layout's pre-steps are still being computed",
            () => this.layoutManager.preStepsInFlight,
        );
        work.watch(
            "layout",
            "a layout transition is still moving the nodes",
            () => transitionsOf(this.layoutManager)?.moving === true,
        );
        // Paint that has arrived and not been drawn, and paint that has not arrived yet: either
        // one changes the picture. See `willZoomToFit` for the second.
        work.watch("style", "a style repaint is still queued", () => painter()?.hasPending === true);
        work.watch("style", "a style repaint is still painting", () => painter()?.isPainting === true);
        work.watch("style", "a change has not reached the picture yet, so its style repaint is still to come", () =>
            this.deriving(),
        );
        // An outstanding framing request only means the camera is about to move if there is
        // something for it to frame; see `framingHasNothingToFrame`.
        work.watch(
            "framing",
            "the camera has not finished framing the graph",
            () => this.fitIsStale() || (this.willZoomToFit() && !this.framingHasNothingToFrame),
        );
        // A node's size space or the graph-wide one changed and not yet applied to the meshes, or
        // the view moved since view-sized nodes were last scaled, or the last pass still scaled one.
        work.watch("sizing", "node sizes have not been fitted to the view yet", () => this.sizingPending());
        // An edge on screen not yet cut back to the nodes at the scale the zoom stopped at.
        work.watch(
            "sizing",
            "an edge has not been trimmed to its nodes at the new scale yet",
            () => this.retrimPending,
        );
        // A node's outline turned (seen through, round) or its style hid it, and the edges drawn to it are not checked
        // yet: the next pass paints them again (`repaintPulledOffEnds`).
        work.watch("style", "an edge drawn to a node whose outline changed has not been checked yet", () =>
            this.pulledEndsUnchecked(),
        );
        work.watch(
            "sizing",
            "an edge's end is drawn at its node's bounding radius until the move rests",
            () => this.byRadius.size > 0,
        );
        // On the objects path a walk of every edge leaves the edge count and the node positions to the next two
        // passes, each of which can walk every edge again: a wait that ended between them charged the next edit for
        // a walk of every edge (issue #10163).
        work.watch("edges", "an edge pass still owes a walk of the edges", () => this.edgeWalkOwed());
        work.watch("view", "a filter or a selection has not been drawn yet", () => this.viewMasksPending());
        work.watch("view", "the camera is still moving to the selection", () => this.followingSelection);
        // A tap of a camera key owes frames of motion after its key is up (issue #10770).
        work.watch("view", "the camera keys still owe frames of motion", () => this.camera.inputMoving);
        work.watch(
            "view",
            "a fade by age has not been drawn yet",
            () => this.ageFadeOwed(this.viewMasks ?? EMPTY_MASKS) || batchUploadFrames.edgeAges(scene()).warming > 0,
        );
        work.watch(
            "curves",
            "the curves through their support points are still settling",
            () => !this.dataManager.supportPoints.resting,
        );
        // A model still loading replaces its nodes' placeholder shapes when it lands; a picture
        // read and not yet on its nodes is painted onto them when it does.
        work.watch("model", "a node's 3D model is still loading", () => modelsLoading(scene()));
        work.watch("picture", "a node's picture is still loading", () => texturesLoading(scene()));
        // A template nothing uses is freed by counting frames, which a graph drawing on demand
        // stops making once the picture is finished.
        work.watch("model", "an unused 3D model is still being freed", () => modelsFreeing(scene()));
        work.watch("picture", "an unused picture is still being freed", () => texturesFreeing(scene()));
        // Set from outside by older code; see the two properties.
        work.watch("picture", "a picture is still loading", () => this.picturesLoading?.() === true);
        work.watch(
            "operation",
            "a queued operation has not finished",
            () => this.operationsPending?.() === true,
            "wait",
        );
        // Walked only until a finished frame has been drawn, not on every idle frame: the walk is
        // one readiness question per mesh, and what brings a new shader variant -- a repaint, a
        // load, a layout -- moves the picture counter on its way in. Entered last: it is the most
        // expensive question and the others usually answer first.
        work.watch(
            "shader",
            "a mesh is still waiting for its shader",
            () => !this.drawnFrameIsFinished && !this.drawnMeshesAreReady(),
        );
    }

    /**
     * Whether every mesh the scene draws has the shader it is drawn with.
     *
     * A frame SKIPS a mesh whose shader is not ready, silently: no error, and nothing in the
     * scene graph says so. Babylon fetches a StandardMaterial's shader source with a dynamic
     * `import()` the first time a material needs a variant, and every node and every label is
     * drawn through one -- so until that import lands, a frame can hold the edges and nothing
     * else. When the module server was slow (the pre-push gate, where it shares a process with
     * the unit tests) the layout, the framing and the style pass all finished first, and a frame
     * with no nodes and no labels in it was called final. Asking the mesh also starts its compile.
     *
     * The same holds one level up for an effect layer -- the glow and the outline. A layer has a
     * render target, blur passes and a merge, each fetching its shader the same way, and until
     * they arrive the layer composes nothing: the node is drawn without its glow.
     *
     * Asked last and only once everything cheaper is finished. An instance is drawn with its
     * source's shader, so it is answered by the source rather than one by one.
     * @returns True when no drawn mesh and no drawn effect is waiting for a shader.
     */
    /**
     * Whether a mesh can be drawn whole, its outline included. `Mesh.isReady` leaves the outline
     * out, and the outline renderer skips the mesh while its shader compiles, which on WebGPU
     * outlasts the frame first called final (#8734).
     * @param scene - The scene.
     * @param mesh - The mesh.
     * @param instanced - Whether it draws instances.
     * @returns True when the mesh and any outline it draws are ready.
     */
    private static meshIsReady(scene: Scene, mesh: Mesh, instanced: boolean): boolean {
        if (!mesh.isReady(true, instanced)) {
            return false;
        }

        return !mesh.renderOutline || mesh.subMeshes.every((sub) => scene.getOutlineRenderer().isReady(sub, instanced));
    }

    /**
     * Say the picture is still changing: only the view, when all that is pending follows the camera (a framing, node
     * sizes, label textures fitted to the screen), so a camera move does not make every mesh's readiness be asked
     * again on each frame it moves.
     */
    private stillChanging(): void {
        if (this.pending.pendingOnly(UpdateManager.VIEW_WORK)) {
            this.pending.viewChanged();
        } else {
            this.pending.changed();
        }
    }

    /** The kinds of pending work that move only the view; see {@link UpdateManager.stillChanging}. */
    private static readonly VIEW_WORK: ReadonlySet<string> = new Set(["framing", "sizing", "label-texture"]);

    /**
     * The scene as {@link UpdateManager.drawnMeshesAreReady} last found every drawn mesh ready -- the content
     * counter, the mesh count and the effect layers -- or null.
     */
    private readyAt: ReadyKey | null = null;

    /** The same, for a yes read in a pass; it answers only later passes, never a draw. */
    private passReadyAt: ReadyKey | null = null;

    /**
     * Whether every drawn mesh has its shader ({@link UpdateManager.everyDrawnMeshIsReady}), asked again only once
     * the scene's content changed since it last answered yes. A camera move, a resting frame and the second
     * question of a frame bring no new shader, and the walk asks every mesh: 15 to 45 ms a frame at 10,000 labeled
     * nodes. A mesh built moves the count before its announcement moves the counter; anything that changes a
     * material, an outline, an effect or what is shown moves the counter (a repaint, a load, a shown mesh).
     *
     * Only a yes read as a frame's draw starts answers a draw: a shader ready when a pass asks can still be missing
     * when the frame after it draws (a material handed over inside a frame), and a yes kept from the pass would call
     * that frame final although it skipped the mesh (issue #4237). A pass's yes answers the passes after it: while
     * label textures are still being fitted after a selection, no draw asks, and each pass walked every mesh twice
     * (issue #10295). A no from either clears both.
     * @param atDraw - Whether this is asked as a frame's draw starts.
     * @returns True when no drawn mesh and no drawn effect is waiting for a shader.
     */
    private drawnMeshesAreReady(atDraw = false): boolean {
        const scene = this.graphContext.getScene();
        const now: ReadyKey = {
            content: this.pending.contentEpoch,
            // A label plane's mesh built after a camera move is left out; see labelPlaneMeshCount.
            meshes: scene.meshes.length - labelPlaneMeshCount(scene),
            layers: scene.effectLayers.length,
        };
        if (sameReadyKey(this.readyAt, now) || (!atDraw && sameReadyKey(this.passReadyAt, now))) {
            return true;
        }

        const ready = this.everyDrawnMeshIsReady();
        if (!ready) {
            this.readyAt = null;
            this.passReadyAt = null;
        } else if (atDraw) {
            this.readyAt = now;
        } else {
            this.passReadyAt = now;
        }
        return ready;
    }

    /**
     * The scene's meshes that are not instances, kept for the scene the graph draws in now.
     * @param scene - The scene.
     * @returns Its meshes that are not instances.
     */
    private sourceMeshesOf(scene: Scene): SceneSourceMeshes {
        if (this.sourceMeshes?.scene !== scene) {
            this.sourceMeshes?.dispose();
            this.sourceMeshes = new SceneSourceMeshes(scene);
        }

        return this.sourceMeshes;
    }

    private everyDrawnMeshIsReady(): boolean {
        const scene = this.graphContext.getScene();
        const layers = scene.effectLayers.filter((layer) => layer.shouldRender());

        if (layers.some((layer) => !layer.isLayerReady())) {
            return false;
        }

        // Instances are left out: each draws with its source's shader, which is asked here (issue #11358).
        for (const mesh of this.sourceMeshesOf(scene).current()) {
            // A mesh of layer mask 0 is drawn by no camera: a label plane the label atlas or the glyph draw draws, and
            // an edge pick target's lines. At 10,000 labeled nodes asking those planes cost 22 to 31 ms a walk, twice
            // a frame after every selection, hover and repaint (issue #10728).
            if (!mesh.isEnabled() || mesh.layerMask === 0) {
                continue;
            }

            const instanced = (mesh as Mesh).instances.length > 0;

            if (!mesh.isVisible && !instanced) {
                continue;
            }

            if (!UpdateManager.meshIsReady(scene, mesh as Mesh, instanced)) {
                return false;
            }

            for (const layer of layers) {
                if (layer.hasMesh(mesh) && !UpdateManager.layerIsReadyFor(layer, mesh, instanced)) {
                    return false;
                }
            }
        }

        return true;
    }

    /**
     * Whether an effect layer has the shader it draws one mesh into its own target with.
     *
     * Asked under the layer's render pass, because that is where the layer keeps the mesh's
     * shader -- which is what Babylon's own readiness check does before asking the same thing.
     * A mesh with no geometry -- a model's root, an empty mesh -- has no submeshes and nothing to
     * draw into the layer, so it is ready, as `Mesh.isReady` answers for it; one still loading was
     * already answered not ready by `isReady` before the layers are asked.
     * @param layer - The layer drawing the mesh.
     * @param mesh - The mesh.
     * @param instanced - Whether the mesh is drawn through instances.
     * @returns True when every part of the mesh is ready to be drawn into the layer.
     */
    private static layerIsReadyFor(layer: EffectLayer, mesh: AbstractMesh, instanced: boolean): boolean {
        // A mesh with no geometry draws nothing and has no subMeshes at all (a batched node's
        // anchor): asking for them threw in the render loop on every frame.
        if (mesh.getTotalVertices() === 0) {
            return true;
        }

        const engine = mesh.getEngine();
        const pass = engine.currentRenderPassId;

        engine.currentRenderPassId = layer.mainTexture.renderPassId;

        // Babylon leaves subMeshes unset on a mesh with no geometry (a model's root), which a layer
        // draws nothing of.
        const { subMeshes }: { readonly subMeshes?: AbstractMesh["subMeshes"] } = mesh;

        try {
            return subMeshes === undefined || subMeshes.every((subMesh) => layer.isReady(subMesh, instanced));
        } finally {
            engine.currentRenderPassId = pass;
        }
    }

    /**
     * Called once per frame the scene actually drew.
     *
     * Promotes a finished state into a finished PICTURE, and announces it once per settlement so
     * a consumer can wait for the frame rather than for the layout.
     */
    private noteFrameDrawn(): void {
        this.noteNodesDrawn();
        const engine = this.layoutManager.layoutEngine;
        this.drawnLanding =
            engine instanceof SimulationLayoutEngine
                ? {
                      engine,
                      landed: engine.landedBatchesPublished,
                      released: this.pending.released,
                      quiet: this.pending.pendingOnly(UpdateManager.BETWEEN_LANDINGS),
                  }
                : null;
        if (!this.stateIsFinished || this.drawnFrameIsFinished) {
            return;
        }

        // `stateIsFinished` is the last pass's answer, and work can arrive between that pass and
        // this frame: a load that brings nodes and starts the layout, then a resize that calls
        // `viewMoved()`, drew a frame of unplaced meshes and called it final (issue #3517).
        this.noteRepaintedExtent();
        if (!this.pictureIsFinished()) {
            this.stateIsFinished = false;
            return;
        }

        // A mesh this frame skipped for want of a shader: the next frame draws it.
        if (!this.drewWithEveryShader) {
            return;
        }

        this.finishedEpoch = this.pending.epoch;
        this.finishedMeshCount = this.graphContext.getScene().meshes.length;
        this.finishedFrameFencedAfter = this.gpuFrames?.fenced() ?? null;
        // The picture the last fit framed is final: a later input change moves nothing.
        this.fitRead = null;
        this.eventManager.emit("graph-frame-stable", { frames: this.frameCount });
        this.wakeOwedWaiters();
    }

    /**
     * Announces the first frame that shows the graph's nodes, once per arrival of data: a graph
     * emptied of every node is announced again when its next nodes are drawn.
     */
    private noteNodesDrawn(): void {
        if (this.dataManager.nodes.size === 0) {
            this.nodesDrawn = false;
            return;
        }
        if (this.nodesDrawn || !this.drawingNodes) {
            return;
        }
        this.nodesDrawn = true;
        this.eventManager.emit("graph-first-frame", { frames: this.frameCount });
        // A node drawn now may be selected next: have its halo's shader ready before it is, but after this frame.
        prepareOverlayShader(this.graphContext.getScene());
    }

    /**
     * When the last frame was drawn: the accelerated layout, its landed batch count, how many
     * pending-work tokens had been released, and whether nothing but the layout and framing was
     * pending then.
     */
    private drawnLanding: {
        engine: SimulationLayoutEngine;
        landed: number;
        released: number;
        quiet: boolean;
    } | null = null;

    /**
     * Whether the only thing still changing the picture is a running accelerated layout that has
     * published no new landing since the last frame drawn (issue #8801). Its batches land frames
     * apart, and a frame drawn in between shows the same positions again while taking GPU time
     * from the batches still computing. Pending work of any other kind (a style repaint, sizing, a
     * transition, a model loading) says false, as does a layout that can land nothing more (a
     * failed batch), and so does work that ended since that frame
     * without owing an event -- a token released (the last batch of a repaint applied over several
     * passes), or work of another kind that was pending when it was drawn -- since the frame
     * drawn does not show it yet. Framing is left to the render loop, which draws whenever the
     * camera moved.
     * @returns True when the frame about to be drawn would show no new layout positions.
     */
    get awaitsLanding(): boolean {
        const drawn = this.drawnLanding;
        const engine = drawn?.engine;
        return (
            engine !== undefined &&
            engine === this.layoutManager.layoutEngine &&
            engine.isAccelerated &&
            engine.canLand &&
            engine.landedBatchesPublished === drawn?.landed &&
            drawn.quiet &&
            this.pending.released === drawn.released &&
            this.layoutIsMoving() &&
            transitionsOf(this.layoutManager)?.active !== true &&
            this.pending.pendingOnly(UpdateManager.BETWEEN_LANDINGS)
        );
    }

    /** The kinds of pending work {@link UpdateManager.awaitsLanding} allows. */
    private static readonly BETWEEN_LANDINGS: ReadonlySet<string> = new Set(["layout", "framing"]);

    /**
     * Whether a frame showing the graph's nodes has been drawn since the graph last held none.
     * @returns True once the nodes are on screen.
     */
    get graphIsDrawn(): boolean {
        return this.nodesDrawn && this.dataManager.nodes.size > 0;
    }

    /**
     * Main update method - called by RenderManager each frame
     */
    private frameCount = 0;

    /**
     * Update the graph for the current frame.
     *
     * The pass itself is the private `runUpdatePass()`; what is added here is the one
     * question a consumer cares about and the pass has several exits from -- whether the state it
     * leaves behind is a finished picture.
     * @param frameMs - How long the previous frame took. A running layout keeps to one step per
     *     nominal 60 Hz frame of that time, so it settles in the same seconds however slowly the
     *     frames are drawn. Omitted or 0 -- every hand-pumped pass -- it takes one step.
     */
    update(frameMs = 0): void {
        // A finished frame drawn without a fence (by hand, outside the loop) owes the GPU nothing.
        if (this.finishedFrameFencedAfter !== null && this.gpuFrames?.fenced() === this.finishedFrameFencedAfter) {
            this.finishedFrameFencedAfter = null;
        }

        // Work waiting for this pass -- a style edit's paint, a layout, a framing -- changes what
        // the next frame draws, so it has to be announced again once that frame is drawn.
        if (!this.pictureIsFinished()) {
            this.stillChanging();
        }

        // One clock reading for the whole pass, so every node of a layout transition is placed at
        // the same moment; the move ends after the pass that placed its last frame.
        const transitions = transitionsOf(this.layoutManager);
        const moving = transitions?.active === true;
        transitions?.beginPass();
        this.runUpdatePass(frameMs);
        transitions?.endPass();
        // The move landed this pass: its last step can be shorter than the distance an edge counts as a
        // move, which left an edge at the place before (a pixel short on some loads, issue #9925). Every
        // edge is laid again at the landed places, once.
        if (moving && !transitions.active) {
            this.relayEveryEdge();
        }

        // After the nodes have moved for this pass, so a node's depth is the one it is drawn at.
        // A framing this pass may have sized them already, for the camera it framed.
        const scaled = this.sizeNodesForView() || this.sizedForFraming;
        this.sizedForFraming = false;
        this.rowsSizedForView ||= scaled;
        // A node drawn at a new scale is a new picture: its label's texture is fitted to its size on screen again.
        // Only the view: a scale brings no new shader.
        if (scaled) {
            this.pending.viewChanged();
        }
        if (this.viewScaled) {
            this.retrimForNodeScales(scaled);
        } else {
            this.trimmedAt = new WeakMap();
            this.retrimPending = false;
            if (scaled) {
                this.statsManager.incrementCounter(
                    UpdateManager.RETRIM_COUNTER,
                    dataManagerInternals.builtEdges(this.dataManager).size,
                );
                this.relayEveryEdge();
            }
        }
        this.refreshScreenBorders();
        this.followArrowFloor();
        this.fitAnnotations?.();
        this.spreadDraft?.();

        // AFTER the pass and BEFORE the frame is drawn, so a change this pass made is drawn on
        // this frame rather than on the next one.
        this.settleActiveMeshFreeze();

        this.stateIsFinished = this.pictureIsFinished();

        if (!this.stateIsFinished) {
            // Something is moving again, so whatever was drawn before is no longer the last word.
            this.stillChanging();
        }

        // A pass that finds the drawn frame still final wakes its waiters even when it draws
        // nothing new: work that came and went since the last frame owes nothing (issue #3527).
        this.wakeOwedWaiters();
    }

    /** The selection the reader moved the camera away from, which the camera then stops following. */
    private heldSelection: string | null = null;

    /**
     * The reader moved the camera themselves (a pan, a zoom, a turn): stop following the selection
     * there is now, so the camera stays where they put it, until the selection changes.
     *
     * Given the selection the camera was following, the glide to it is finished first, at once: a
     * selection change that holds the camera (a cause `camera.pivotOnSelectionCauses` leaves out)
     * then leaves it where the selections put it, not wherever the glide had reached on the frame
     * the change arrived (issue #5097). Not when the camera had already stopped following it.
     * @param followingIds - The selection the camera was following before the change, by node id.
     */
    holdSelectionFollow(followingIds: readonly NodeIdType[] = []): void {
        const following = this.placesOf(followingIds);
        if (following.length > 0 && !isHeld(following, this.heldSelection)) {
            this.finishGlideTo(following);
        }

        const nodes = this.selectedPlaces();
        this.heldSelection = nodes.length === 0 ? null : selectionKey(nodes);
        this.followingSelection = false;
        this.glidingTo = [];
    }

    /**
     * The selection the camera pivots on was cleared: the glide carries on to the nodes that were
     * selected, as `followSelection` does for a clear made mid-glide. Also when the clear came
     * before any pass had seen that selection, which otherwise left the camera where it was
     * (issue #10256).
     * @param ids - The nodes the clear took out of the selection, by id: read where they are drawn,
     *     building no `Node` (clearing a 100,000-node selection built one for every row, #10801).
     */
    glideToCleared(ids: readonly NodeIdType[]): void {
        const nodes = this.placesOf(ids);
        if (nodes.length > 0) {
            this.glidingTo = nodes;
        }
    }

    /**
     * Put the camera's pivot on a selection's center at once, as the glide to it would end; not
     * while the element is framing the graph or a node of it is dragged (see `followSelection`).
     * @param nodes - The selection.
     */
    private finishGlideTo(nodes: readonly SelectedPlace[]): void {
        if (
            !this.graphContext.getStyles().config.behavior.camera.pivotOnSelection ||
            nodes.some((node) => node.dragging) ||
            this.willZoomToFit()
        ) {
            return;
        }

        if (this.camera.followPoint(selectionCenter(nodes), 1, true)) {
            this.viewMoved();
        }
    }

    /**
     * The selected nodes where they are drawn, building no `Node`: a built node is its `Node`, and a row stored with
     * none is read from the row table, where a batched `Node` reads its own place (`Node.drawnPosition`) too. Asking
     * for the `Node`s built one for each of 5,000 selected rows, in the frame that drew a select-all.
     * @returns The places, in selection order.
     */
    private selectedPlaces(): SelectedPlace[] {
        const manager = this.graphContext.getSelectionManager?.();
        const ids = manager?.getSelectedNodeIds() ?? null;
        if (manager === undefined || ids === null) {
            return manager?.getSelectedNodes() ?? [];
        }

        return this.placesOf(ids);
    }

    /**
     * Nodes where they are drawn, building no `Node` (see `selectedPlaces`).
     * @param ids - The nodes, by id.
     * @returns The places of those the graph holds, in order.
     */
    private placesOf(ids: readonly NodeIdType[]): SelectedPlace[] {
        const table = this.graphContext.getRowTable?.() ?? null;
        const places: SelectedPlace[] = [];
        for (const id of ids) {
            const built = dataManagerInternals.builtNode(this.dataManager, id);
            const row = built === undefined ? dataManagerInternals.rowOf(this.dataManager, id) : INVALID_INDEX;
            if (built !== undefined) {
                places.push(built);
            } else if (table !== null && row >= 0 && row < table.rows) {
                places.push({
                    id,
                    dragging: false,
                    get drawnPosition() {
                        return table.centerOf(row);
                    },
                });
            } else {
                const node = this.dataManager.getNode(id);
                if (node !== undefined) {
                    places.push(node);
                }
            }
        }

        return places;
    }

    /**
     * With `camera.pivotOnSelection` on, hands the camera the plain average of the selected
     * nodes' positions to pivot on, every frame, so it follows them while they move.
     *
     * Not while the element is still framing the graph, which places the camera itself until it
     * is done, and not while a selected node is being dragged: a camera following the node under
     * the pointer would carry the drag along with it.
     *
     * The glide keeps to the clock, as the layout does: a pass stands for the nominal 60 Hz frames
     * `frameMs` took, so a page drawing slowly arrives in the same time rather than over seconds.
     * @param frameMs - How long the previous frame took; 0 glides one frame's share.
     */
    private followSelection(frameMs: number): void {
        this.followingSelection = false;
        if (this.cameraHeld || !this.graphContext.getStyles().config.behavior.camera.pivotOnSelection) {
            return;
        }

        // A selection cleared while the camera was still gliding to it (Escape right after a click):
        // the glide ends where it was going. Stopped where the clear found it, the camera's place,
        // and so where every node is drawn, depended on how many frames ran before the clear, and a
        // node the reader was about to click could be off the canvas one time and on it the next
        // (issue #10165).
        const selected = this.selectedPlaces();
        const nodes = selected.length > 0 ? selected : this.glidingTo;
        this.glidingTo = [];
        if (nodes.length === 0 || nodes.some((node) => node.dragging)) {
            return;
        }

        // The reader moved the camera since this selection was made: a pan or a zoom elsewhere is
        // theirs to keep, until they select something else.
        const key = selectionKey(nodes);
        if (key === this.heldSelection) {
            return;
        }

        this.heldSelection = null;

        if (this.willZoomToFit()) {
            // The glide starts on the pass after the framing ends, so the frame the framing ends
            // on is not the final one: without this, a stable frame was reported in between, with
            // the pivot on the graph's middle rather than on the selection.
            this.followingSelection = !this.framingHasNothingToFrame;
            // Kept for the pass after the framing: a clear in between still ends the glide there.
            this.glidingTo = nodes;
            return;
        }

        // A camera still gliding to the selection is a picture that is not final yet. Not capped as
        // the layout's catch-up is: a glide round is one multiplication, so a slow frame covers all
        // the time it took. Capped, a page drawing a frame a second glided for seven (issue #9032).
        const frames = frameMs / NOMINAL_FRAME_MS;
        this.followingSelection = this.camera.followPoint(selectionCenter(nodes), frames);
        if (this.followingSelection) {
            this.glidingTo = nodes;
        }
    }

    /**
     * Bring the meshes into line with the masks and the style paint that has arrived: what every
     * frame does first, and what a layout that reads node sizes asks for before it reads them
     * (`LayoutManager.drawArrivedPaint`), so it reads the sizes about to be drawn whether or not a
     * frame has run since the paint arrived.
     * @param frameMs - How long the previous frame took, when the render loop runs this pass. A
     *     layout asking for the sizes states none, so the whole repaint is applied first.
     */
    drawArrivedPaint(frameMs = 0): void {
        // Before anything is drawn or measured: the masks decide what IS drawn, so a node that a
        // filter has just hidden must not contribute to this frame's bounding box or be picked.
        this.syncViewMasks();

        // And before the bounding box is measured for a second reason: a style pass can change a
        // node's SIZE, and zooming to fit a graph whose sizes have just changed must frame what
        // is about to be drawn rather than what was drawn last frame. A repaint that takes a label
        // off, or rebuilds, every element releases all those labels in one pass (issue #2762).
        disposeLabelsTogether(() => {
            // A pass the render loop runs keeps to the frame budget. One pumped by hand states no
            // frame time (`Graph.update()` with no argument), so it has no frame to keep short and
            // applies the whole repaint, as a caller drawing one frame to read the result expects.
            // In the minimum-work mode a frame applies one batch of each kind and leaves the rest.
            const heldBatched = this.dataManager.drawHeld && (this.graphContext.getNodeBatches?.() ?? null) !== null;
            // A frame long because of this repaint, or of one stretch of page work (the app's panel re-rendering
            // after the click that asked for the repaint), says nothing about how slow drawing is. Taken as a slow
            // frame, its whole length became the next repaint budget, so each frame grew by the last one's paint: the
            // frames of a label build at 10,000 nodes. So the slow-frame rule reads the frame less its own paint, and
            // the smaller of that and the frame before. A held draw still takes the whole frame: nothing waits on it.
            const drawnMs = Math.max(0, frameMs - this.lastPaintMs);
            const steadyMs = heldBatched ? frameMs : Math.min(drawnMs, this.lastDrawnMs);
            const budget = minimumWorkPerFrame() ? 0 : styleBudgetFor(steadyMs, heldBatched);
            const began = performance.now();
            this.syncStyles(frameMs > 0 ? budget : Number.POSITIVE_INFINITY);
            if (frameMs > 0) {
                this.lastDrawnMs = drawnMs;
                this.lastPaintMs = performance.now() - began;
            }
        });
    }

    /**
     * One pass of the update loop: masks, styles, camera, layout, meshes and framing.
     * @param frameMs - How long the previous frame took; see {@link UpdateManager.update}.
     */
    private runUpdatePass(frameMs: number): void {
        this.frameCount++;

        this.drawArrivedPaint(frameMs);
        // Nothing painted is left to apply: a frame drawn now shows every element's style.
        if (this.graphContext.getStylePainter?.()?.hasPending !== true) {
            this.dataManager.notePaintDrawn();
        }

        this.followSelection(frameMs);

        const { camera } = this.graphContext.getStyles().config.behavior;
        this.camera.setFitInsets(camera.fitInsets);
        this.camera.setFitBounds(camera.fitBounds);
        this.camera.setFitPadding(this.framing?.padding);
        this.camera.setFitMaxZoom(this.fitMaxZoom());
        if (this.fitIsStale()) {
            // An input the last fit read changed before its picture was final: owe it again.
            this.fitRead = null;
            this.forceZoomToFit = true;
            this.framingHasNothingToFrame = false;
        }
        const autoTurnSetting = `${String(camera.autoRotate)}/${String(camera.autoRotateResume)}`;
        if (autoTurnSetting !== this.autoTurnSetting) {
            this.autoTurnSetting = autoTurnSetting;
            this.camera.resumeAutoTurn();
        }

        // Before autoRotate, which waits for a 2D/3D switch's turn to end rather than breaking it.
        this.stepDimensionTurn();

        // Reduced motion keeps the camera still.
        const turnSpeed = this.reducedMotion || this.cameraHeld ? 0 : camera.autoRotate;
        this.autoTurning = this.camera.autoTurn(
            (turnSpeed * Math.min(frameMs, UpdateManager.MAX_TURN_MS)) / 1000,
            frameMs,
            camera.autoRotateResume,
        );
        this.pending.cameraTurnsByItself = this.autoTurning;

        // Always update camera
        this.camera.update(frameMs);
        const cameraMove = this.cameraMotion();

        // Check if layout is running
        if (!this.layoutManager.running) {
            // Even if layout is not running, we still need to:
            // 1. Update edges (for manual node dragging)
            // 2. Handle zoom if requested

            // A layout transition keeps moving the nodes after the layout itself has finished.
            if (transitionsOf(this.layoutManager)?.active === true) {
                this.updateNodes();
                this.stillPointerOwed = true;
                this.hoverUnderStillPointer();
            } else {
                this.hoverWhileNodesRest(cameraMove);
            }

            // Always update edges to handle manual node dragging
            // Edges have built-in dirty tracking, so they won't do unnecessary work
            this.updateEdges();
            this.frameTransition();

            // Handle zoom to fit if requested; a running transition frames where it lands, once
            // it has landed, rather than the moving picture.
            if (this.willZoomToFit() && transitionsOf(this.layoutManager)?.moving !== true) {
                this.updateNodes();
                this.updateEdges();

                // Handle zoom to fit
                this.applyZoomToFit(this.measure());

                // Update statistics
                this.updateStatistics();
            }

            this.redrawGroupsForCamera();
            return;
        }

        // Update layout engine (step the force-directed algorithm)
        const publishes = this.layoutManager.steppedPublishes;
        this.updateLayout(frameMs);
        const published = this.layoutManager.steppedPublishes !== publishes;
        // Reduced motion: the layout runs unseen until it settles, and is drawn then.
        if (this.layoutManager.drawingHeld) {
            this.updateStatistics();
            return;
        }

        // ASKED BEFORE THE GRAPH IS MEASURED, because the answer decides how the measurement is
        // taken: reading a node's world position as of THIS instant costs a forced matrix per node
        // and per label, and there is no reason to pay it on a frame whose box nothing reads.
        // Asked ONCE, and carried, so the frame that measured is the frame that frames.
        const framing = this.willZoomToFit();

        // Update nodes and edges
        this.readsAhead();
        this.updateNodes(published);
        this.updateEdges();
        this.frameTransition();
        // The layout moved the nodes: hover what it moved under a pointer held still.
        this.stillPointerOwed = true;
        this.hoverUnderStillPointer();

        // Handle zoom to fit if needed
        if (framing && transitionsOf(this.layoutManager)?.moving !== true) {
            this.applyZoomToFit(this.measure());
        }

        // Update statistics
        this.updateStatistics();
        this.redrawGroupsForCamera();
    }

    /**
     * Update the layout engine
     *
     * `minDelta` is the settle threshold: once one round of stepping (`stepMultiplier` steps, one
     * nominal frame's worth) moves every node less than that, the layout has arrived and is
     * stopped. It is measured per ROUND, not per drawn frame, so a slow frame that catches up
     * several rounds stops at the same step a fast one would. Zero -- the default -- switches the
     * threshold off and lets the engine decide for itself, which is what every graph did before,
     * because `minDelta` was published, documented as pacing the layout, set by eight test files,
     * and read by nothing at all.
     *
     * MEASURED FROM THE ENGINE rather than from the meshes, because the meshes are moved later in
     * the same frame and would lag the measurement by one. Paid only when a threshold is set: at
     * zero this reads no positions and allocates nothing.
     *
     * PACED BY TIME, NOT BY FRAMES. A layout converges after a fixed number of steps, and one step
     * a frame made the time to settle that count times the cost of a frame -- which is dominated
     * by moving the meshes and trimming every edge at its nodes, not by the step. The graphty
     * app's college-football sample settles after 162 steps: under 3 s at 60 Hz, over 30 s on a
     * software-rendered runner drawing a frame every 190 ms. So a slow frame takes the steps the
     * frames it stood in for would have taken, `frameMs` / 16.7 of them, and moves the meshes once.
     * The steps and where the layout ends are the same; only the number of drawn frames changes.
     *
     * Bounded three times, so a frame that is slow BECAUSE of stepping cannot feed itself: never
     * more than {@link MAX_CATCH_UP_ROUNDS} rounds, and no extra round that would take stepping past
     * half of `frameMs` or past {@link LAYOUT_FRAME_BUDGET_MS}, judged by what the rounds so far
     * cost. The first round always runs. An accelerated simulation layout keeps its one batch a
     * frame (see below).
     * @param frameMs - How long the previous frame took; 0 takes one round.
     */
    private updateLayout(frameMs: number): void {
        // NOT WHILE A SIZE IS STILL TO COME. A layout that spaces nodes by their drawn size takes
        // each size in at the step it arrives, and a repaint split across frames by the clock
        // (STYLE_FRAME_BUDGET_MS) made that step depend on how fast the frames were: a seeded
        // `nodeGap` layout rested elsewhere on a slow load. Held, it takes every size at one step.
        // A repaint is spread over at most REPAINT_FRAMES frames, so the hold ends. A pass still on
        // its way holds too: stepped then, a layout owing its pre-steps moves nothing, and with
        // `minDelta` set that zero move read as settled and stopped it for good.
        // NOR WHILE A REPAINT IS SPREAD OVER FRAMES, whatever the layout. A frame that steps moves every node, so it
        // places every edge, and a repaint of nodes or edges left for the next frame owed that walk again on each of its
        // frames: showing a hidden layer on 50,000 nodes with the layout running placed every edge on each of the show's
        // frames (issue #10730). Held, those frames place only the edges they paint, and the layout steps on once the
        // paint is drawn, as a `nodeGap` layout's does.
        // ponytail: a repaint bigger than a frame queued again on every frame would hold the layout for as long; a cap
        // of held frames in a row if anything ever does.
        const painter = this.graphContext.getStylePainter?.();
        if (
            painter?.hasPendingNodes === true ||
            painter?.hasPendingEdges === true ||
            (this.layoutManager.layoutEngine?.spacesBySize === true && painter?.isPainting === true)
        ) {
            return;
        }

        // The frame after a 2D/3D switch flattened the arrangement draws it as it is.
        if (this.layoutManager.takeFrameHold()) {
            return;
        }

        this.statsManager.step();
        this.statsManager.graphStep.beginMonitoring();

        const { stepMultiplier, minDelta } = this.graphContext.getStyles().config.behavior.layout;

        // A simulation computes a whole round's `iterationsPerStep` iterations in ONE batch, so a
        // round is one call. On an accelerator it keeps ONE batch per frame, the one shape that
        // lets the device coalesce rather than queue; on the CPU a batch is synchronous and catches
        // up like any other engine, or a 100-iteration ForceAtlas2 drawn at six frames a second
        // took 17 s to settle.
        const { layoutEngine } = this.layoutManager;
        const simulation = layoutEngine instanceof SimulationLayoutEngine;
        const accelerated = simulation && layoutEngine.isAccelerated;
        // NOT FOR THE TIME BEFORE THE ENGINE EXISTED. The first frame a new engine steps is handed
        // the frame before it, which built the engine -- a 2D/3D switch, a new layout -- and drew no
        // step of it. Caught up, that build time ran up to MAX_CATCH_UP_ROUNDS steps before the
        // engine's first drawn frame: a 2D drawing lifted into 3D (issue #9372) showed up already
        // risen instead of rising from the plane on a slow machine (issue #10272).
        const fresh = layoutEngine !== undefined && this.steppedEngine?.deref() !== layoutEngine;
        if (fresh) {
            this.steppedEngine = new WeakRef(layoutEngine);
        }

        // NOR WHILE A 2D DRAWING RISES INTO 3D. Its rise is RISE_STEPS steps, and a slow frame that
        // caught up twelve of them showed most of the rise in one frame: the reader saw the drawing
        // jump into depth rather than rise (issue #9372). One step a frame draws every step of it;
        // where the drawing ends is the same, since the rise moves by steps, not by frames.
        const rounds =
            accelerated || fresh || minimumWorkPerFrame() || layoutManagerInternals.rising(this.layoutManager)
                ? 1
                : Math.min(MAX_CATCH_UP_ROUNDS, Math.max(1, Math.floor(frameMs / NOMINAL_FRAME_MS)));
        const started = rounds > 1 ? performance.now() : 0;
        const budget = Math.min(frameMs / 2, LAYOUT_FRAME_BUDGET_MS);

        for (let round = 0; round < rounds; round++) {
            if (round > 0 && this.catchUpEnds(started, round, budget)) {
                break;
            }

            if (this.stepRound(simulation, stepMultiplier, minDelta)) {
                this.layoutManager.running = false;
                break;
            }
        }

        this.statsManager.graphStep.endMonitoring();
    }

    /**
     * Take one round of layout steps: one batch of a simulation, `stepMultiplier` steps of any
     * other engine.
     * @param simulation - Whether the engine is a simulation.
     * @param stepMultiplier - How many steps a round of a non-simulation engine takes.
     * @param minDelta - The settle threshold; 0 switches it off.
     * @returns True when the round moved no node as far as `minDelta`: the layout has arrived.
     */
    private stepRound(simulation: boolean, stepMultiplier: number, minDelta: number): boolean {
        const engine = this.layoutManager.layoutEngine;
        if (minDelta > 0 && engine instanceof SimulationLayoutEngine && engine.isAccelerated) {
            this.layoutManager.stepBatch();
            this.layoutStepCount++;
            return this.landedMoveBelow(engine, minDelta);
        }

        const before = minDelta > 0 ? this.enginePositions() : null;

        if (simulation) {
            this.layoutManager.stepBatch();
            this.layoutStepCount++;
        } else {
            for (let i = 0; i < stepMultiplier; i++) {
                this.layoutManager.step();
                this.layoutStepCount++;
            }
        }

        return before !== null && this.largestMove(before) < minDelta;
    }

    /**
     * Whether the last landed batches of an accelerated simulation moved every node less than
     * `minDelta`. Its `step()` only submits a batch, which lands frames later, so a move measured
     * across the submit is 0 on every frame nothing landed in, and read as arrived it stopped the
     * layout on its first stepped frame (issue #4437). Measured instead between the positions the
     * last two publishes of NEWLY LANDED batches drew.
     * @param engine - The accelerated simulation.
     * @param minDelta - The settle threshold, above 0.
     * @returns True when the latest landing moved no node as far as `minDelta`.
     */
    private landedMoveBelow(engine: SimulationLayoutEngine, minDelta: number): boolean {
        const landed = engine.landedBatchesPublished;
        const last = this.lastLanding;
        if (last?.engine === engine && last.landed === landed) {
            // Nothing new has landed since the last measurement: no evidence either way.
            return false;
        }

        const positions = this.enginePositions();
        this.lastLanding = { engine, landed, positions };

        return last?.engine === engine && this.largestMove(last.positions, positions) < minDelta;
    }

    /**
     * Whether this frame takes no more catch-up rounds: the engine has settled or gone, or one
     * more round would take the frame's stepping past its budget, guessing the next round costs
     * what the rounds so far cost on average.
     * @param started - When the frame's first round began.
     * @param done - How many rounds have run; at least one.
     * @param budget - The most stepping time this frame may take.
     * @returns True when the next round should wait for the next frame.
     */
    private catchUpEnds(started: number, done: number, budget: number): boolean {
        // A settled engine has nothing left to catch up on.
        const engine = this.layoutManager.layoutEngine;
        if (!engine || engine.isSettled) {
            return true;
        }

        const spent = performance.now() - started;

        return spent + spent / done > budget;
    }

    /**
     * Where the layout has every placed node: read by row from the shared positions every engine writes, so a row
     * stored with no `Node` under "batched" counts too (the engine's `nodes` lists only `Node`s).
     * @returns One position per placed row, by row.
     */
    private enginePositions(): Map<number, { x: number; y: number; z: number }> {
        const positions = new Map<number, { x: number; y: number; z: number }>();

        if (!this.layoutManager.layoutEngine) {
            return positions;
        }

        const shared = this.dataManager.positions;
        for (let row = 0; row < shared.count; row++) {
            if (shared.isPlaced(row)) {
                const at = { x: 0, y: 0, z: 0 };
                shared.read(row, at);
                positions.set(row, at);
            }
        }

        return positions;
    }

    /**
     * How far the node that moved most has moved since the positions were taken.
     * @param before - The positions to measure against.
     * @param now - The positions to measure; by default where the engine has them now.
     * @returns The largest distance, or Infinity when there is nothing to compare -- a graph with
     *     no placed nodes has not settled, it has not started.
     */
    private largestMove(
        before: Map<number, { x: number; y: number; z: number }>,
        now = this.enginePositions(),
    ): number {
        if (before.size === 0 || now.size === 0) {
            return Number.POSITIVE_INFINITY;
        }

        let largest = 0;

        for (const [id, at] of now) {
            const was = before.get(id);

            // A node that has only just arrived has no "before", and a graph that gained a node
            // this frame has certainly not settled.
            if (!was) {
                return Number.POSITIVE_INFINITY;
            }

            const dx = at.x - was.x;
            const dy = at.y - was.y;
            const dz = at.z - was.z;
            largest = Math.max(largest, Math.hypot(dx, dy, dz));
        }

        return largest;
    }

    /**
     * Move every node and edge to where the position array has it now, without stepping the
     * layout: how a restored arrangement reaches the picture while the layout is at rest.
     * @param moved - Whether any coordinate was written; when none was, the nodes are placed and
     *     the edges, whose endpoints are where they were, are left as they are drawn.
     */
    redrawArrangement(moved = true): void {
        // Every node, not the rows the lane logged: a redraw puts back meshes that moved without a lane write (a
        // switch to 2D flattens them in place) or were rebuilt, which no logged row names. Not after a forward write
        // the engine took row by row (a drop): only those rows moved, and the lane names them (issue #10729).
        if (!this.layoutManager.tookRowsOnly()) {
            this.nodesFollowed = -1;
        }
        this.updateNodes();
        if (moved) {
            this.updateEdges();
        }

        // The nodes jumped to the restored places under a pointer that may be held still: hover what they left under
        // it at the next frame, as when a layout comes to rest. An undo stops the layout and restores its arrangement
        // after the frame that checked the still pointer, so hover kept naming nothing over a node (issue #11235).
        this.stillPointerOwed = true;
    }

    /**
     * Update all nodes: under `"batched"`, after a step published the layout's answer, only the object rows.
     * @param published - Whether this frame's step published the engine's answer into the position
     *     array. Only then does the array hold every row's place: an engine may compute its answer,
     *     or publish a row, only when a node is read (a static layout, d3), which `Node.update` does.
     */
    private updateNodes(published = false): void {
        this.statsManager.nodeUpdate.beginMonitoring();

        // Groups following their members are placed on the box their members now make, before
        // anything is drawn.
        this.layoutManager.placeGroups();

        // A transition places every row on its way, so it walks them all.
        const transition = transitionsOf(this.layoutManager)?.active === true;
        if (!published && !transition && this.updateMovedNodes()) {
            this.statsManager.nodeUpdate.endMonitoring();
            return;
        }

        const roster = !published || transition ? null : this.roster();
        if (roster === null) {
            for (const node of this.layoutManager.nodes) {
                // The mesh position is updated by node.update()
                node.update();
            }

            // Under "batched" a row with no Node is drawn where the table puts it: brought up to the
            // lane here, as updateRoster does, so the edge walk that follows reads this frame's places
            // (a positions.set on a resting layout otherwise left its edges a frame behind, for good).
            if (this.dataManager.renderLimits?.batched() === true) {
                this.graphContext.getRowTable?.()?.flush();
            }
        } else {
            this.updateRoster(roster);
        }

        // The rows drawn with no Node, which no walk above reaches, move by their rows: each is told to the row
        // table's move log, so the edge walk lays the placed edges at those rows from where they are drawn now.
        transitionsOf(this.layoutManager)?.placeRows();
        if (roster === null) {
            this.nodesFollowed = writableLane(this.dataManager)?.changes ?? -1;
            this.engineFollowed = this.layoutManager.layoutEngine;
        }

        // Walked above: every node, or under "batched" every object row.
        this.nodesToPlace.clear();

        this.statsManager.nodeUpdate.endMonitoring();
    }

    /** The nodes moved since the still pointer was last checked on a frame they came to rest. */
    private stillPointerOwed = false;

    /** The active camera's view then projection matrix values as of the last frame; see {@link cameraMotion}. */
    private readonly hoverCameraValues = new Float64Array(32);

    /** The camera moved on the last frame; see {@link cameraMotion}. */
    private cameraWasMoving = false;

    /**
     * How the active camera's view or projection changed since the last frame, whatever moved it. Its own record,
     * apart from {@link cameraMoved}'s, which is read only on some frames.
     * @returns "started" on the first frame of a move, "moving" on the frames after it, "still" otherwise.
     */
    private cameraMotion(): "started" | "moving" | "still" {
        const camera = this.graphContext.getScene().activeCamera;
        const moved = camera !== null && matricesMoved(camera, this.hoverCameraValues);
        const was = this.cameraWasMoving;
        this.cameraWasMoving = moved;
        if (!moved) {
            return "still";
        }

        return was ? "moving" : "started";
    }

    /**
     * Hover what is under a pointer held still on a frame the nodes do not move.
     * @param camera - How the camera moved this frame; see {@link cameraMotion}.
     */
    private hoverWhileNodesRest(camera: "started" | "moving" | "still"): void {
        if (camera !== "still") {
            // The camera moved the nodes on the screen (a wheel zoom, a camera call, a turn): hover what it moved
            // under a pointer held still, and once more on the frame it stops. The first frame of a move checks at
            // once: a camera call moves it in one frame, and a wait for the finished picture ends before the next.
            this.stillPointerOwed = true;
            this.hoverUnderStillPointer(camera === "started");
        } else if (this.stillPointerOwed) {
            // The nodes have come to rest: hover what they stopped under a pointer held still.
            this.stillPointerOwed = false;
            this.hoverUnderStillPointer(true);
        }
    }

    /**
     * {@link hoverUnderStillPointer} for this graph's scene; a method of its own so a benchmark can time it.
     * @param last - The nodes have stopped moving.
     */
    private hoverUnderStillPointer(last = false): void {
        hoverUnderStillPointer(this.graphContext.getScene(), last);
    }

    /** The lane's `changes` every `Node` was last brought up to, or -1; see {@link updateMovedNodes}. */
    private nodesFollowed = -1;

    /**
     * The engine every `Node` was last brought up to; see {@link updateMovedNodes}. An engine that takes nodes
     * over (a layout set after the data) places each where its answer has it, and its first publish changes only
     * the rows whose answer differs from the lane, so the nodes of every other row are walked once for it.
     */
    private engineFollowed: LayoutEngine | undefined = undefined;

    /** `Node`s built since the last node walk, which no lane change names; see {@link placeBuiltNode}. */
    private readonly nodesToPlace = new Set<Node>();

    /**
     * Put a `Node` just built where the lane has its row, at the next frame that follows the lane. A walk of only
     * the rows the lane changed never reaches a node built after its row was written, which kept the place its
     * mesh was made at (a file's unscaled coordinates) for good.
     * @param node - The node.
     * @internal
     */
    placeBuiltNode(node: Node): void {
        this.nodesToPlace.add(node);
    }

    /**
     * Update only the nodes whose rows a static layout's re-run moved. Every edit re-runs a static
     * layout, which publishes each row and changes few or none of them, and a walk of every node
     * for that was the most of an edit to a 100,000-node graph (issue #9164).
     * @returns False when every node has to be walked: another engine, or rows the lane cannot name.
     */
    private updateMovedNodes(): boolean {
        const engine = this.layoutManager.layoutEngine;
        if (!(engine instanceof StaticLayoutEngine) || engine !== this.engineFollowed) {
            return false;
        }

        // The re-run a node's read would start, started here, so its writes are in the lane's log. A
        // refusal is reported by its code, not thrown into the frame, and places nothing.
        if (engine.stale && !this.layoutManager.publishOrReport()) {
            return true;
        }

        const lane = this.dataManager[WRITABLE_LANE];
        const rows = lane.rowsChangedSince(this.nodesFollowed);
        if (rows === null) {
            return false;
        }

        for (const row of rows) {
            if (row !== INVALID_INDEX) {
                dataManagerInternals.builtNodeAtRow(this.dataManager, row)?.update();
            }
        }

        for (const node of this.nodesToPlace) {
            if (node.index !== INVALID_INDEX) {
                node.update();
            }
        }

        this.nodesToPlace.clear();

        // A group follows its members' box, which a moved member moves.
        for (const { group } of this.dataManager.groups) {
            this.dataManager.nodes.get(group)?.update();
        }

        if (this.dataManager.renderLimits?.batched() === true) {
            this.graphContext.getRowTable?.()?.flush();
        }

        this.nodesFollowed = lane.changes;
        return true;
    }

    /**
     * The nodes a frame's walks visit under `"batched"`: the object rows (see `NodeBatches.roster`).
     * @returns They, or null when every node is walked: the `"objects"` path, or a node not yet on a path.
     */
    private roster(): ReadonlySet<Node> | null {
        return this.graphContext.getNodeBatches?.()?.roster(this.dataManager.nodes.size) ?? null;
    }

    /**
     * Update the object rows and the groups. A batched row is drawn where the coordinate lane puts
     * it once the row table is brought up to the lane, which is done here rather than before the
     * frame, so the edges walked next and the box measured for framing read this frame's places.
     * @param roster - The object rows.
     */
    private updateRoster(roster: ReadonlySet<Node>): void {
        for (const node of roster) {
            node.update();
        }

        // A node becomes a group in update(), and a group is an object row from its next paint.
        for (const { group } of this.dataManager.groups) {
            const node = this.dataManager.nodes.get(group);
            if (node !== undefined && !roster.has(node)) {
                node.update();
            }
        }

        this.graphContext.getRowTable?.()?.flush();
    }

    /**
     * Turn the camera a 2D/3D switch activated from the old view toward its own, on the clock of
     * the move that carries the nodes there: the layout transition's. Waits facing the old way
     * while the switch's layout is built with a transition set, and ends at once with none, as the
     * nodes then arrive in one frame (issue #11228). Before the framing, so it frames this turn.
     */
    private stepDimensionTurn(): void {
        const transitions = transitionsOf(this.layoutManager);
        let progress = 1;
        if (transitions?.active === true) {
            progress = transitions.easedProgress();
        } else if (this.layoutManager.building && transitions?.enabled() === true) {
            progress = 0;
        }

        this.camera.stepTurn(progress);
    }

    /** Set while a layout transition runs with a framing owed: the camera follows the move. */
    private framingTransition = false;

    /**
     * While a layout transition moves the nodes and the camera owes a framing, frame the move
     * every frame: the old layout's box eased into the new one's, grown to take in every node on
     * its way. The request itself is left for the frame after the move, which then frames the
     * same box it ended on, so the camera never jumps when the move ends.
     */
    private frameTransition(): void {
        // A held move is a still picture, framed as one by the ordinary framing.
        const transitions = transitionsOf(this.layoutManager);
        if (transitions?.moving !== true) {
            this.framingTransition = false;
            return;
        }

        this.framingTransition ||= this.willZoomToFit();
        const box = this.framingTransition ? this.measure() : undefined;
        if (box !== undefined) {
            const { min, max } = transitions.framing(box);
            this.camera.zoomToBoundingBox(new Vector3(min.x, min.y, min.z), new Vector3(max.x, max.y, max.z));
        }
    }

    /**
     * The largest zoom the project setting `framing.maxZoom` allows, in CSS pixels per world unit: per position unit
     * over the scale `graph-root` draws positions at (an XR gesture scales it).
     * @returns The zoom, or undefined for no limit.
     */
    private fitMaxZoom(): number | undefined {
        const zoom = this.framing?.maxZoom;
        if (zoom === undefined) {
            return undefined;
        }

        const scale = this.graphContext.getScene().getTransformNodeByName("graph-root")?.scaling.x ?? 1;
        return zoom / (Math.abs(scale) || 1);
    }

    /**
     * Measure the graph the camera is about to be framed on. Taken AFTER the nodes and edges have
     * updated, so the labels are where this frame's positions put them.
     * @returns The box, or undefined when nothing is visible.
     */
    private measure(): FramingBox | undefined {
        framingWalk.measures++;
        const kept = !this.explicitZoomToFit && this.framingKept?.() === true ? this.lastFramed : undefined;
        return (
            kept ??
            this.fixedFraming() ??
            this.envelopeFraming() ??
            this.withAnnotations(
                framingBox(
                    this.layoutManager.nodes,
                    this.layoutManager.edges,
                    this.framing?.extent,
                    this.columnFraming(),
                ),
            )
        );
    }

    /**
     * Grow a framing box to take in the file's annotations, as a program that fits its drawing fits them; with node
     * centers alone framed, nothing else is.
     * @param box - The box of the nodes and their labels.
     * @returns The box, grown in place.
     */
    private withAnnotations(box: FramingBox | undefined): FramingBox | undefined {
        if (box !== undefined && this.framing?.extent !== "centers") {
            for (const mesh of this.annotationMeshes?.() ?? []) {
                // a mesh drawn since the last frame has not placed its box in the world yet
                mesh.computeWorldMatrix(true);
                growForMesh(box, mesh);
            }
        }

        return box;
    }

    /**
     * The box the project setting `framing.box` fixes, in world space: framed whatever the nodes' extent, while the
     * fixed layout draws the stored positions it frames.
     * @returns The box, or undefined when the setting fixes none or another layout runs.
     */
    private fixedFraming(): FramingBox | undefined {
        const fixed = this.framing?.box;
        // The box is the file's frame for its own stored positions: any other layout draws the nodes elsewhere.
        if (fixed === undefined || this.layoutManager.layoutType !== "fixed") {
            return undefined;
        }

        const world = this.graphContext.getScene().getTransformNodeByName("graph-root")?.computeWorldMatrix(true);
        return cornerBox(new Vector3(fixed.min[0], fixed.min[1], 0), new Vector3(fixed.max[0], fixed.max[1], 0), world);
    }

    /**
     * The box a running layout's framing takes without walking a node: the box the layout's last publish left the
     * nodes in (`LayoutEngine.publishedBounds`, measured in the publish's own loop), grown by the widest node. At
     * 100,000 batched rows the walk cost about 200 ms of a layout frame (issue #6389), and at 50,000 nodes drawn as
     * objects about 30 to 55 ms (issue #10288). The box's eight corners are its spots, so a "turning" fit
     * (`camera.fitBounds`) keeps the whole box in view as the camera turns. Labels and bent edges are not framed
     * while the layout moves; the framing it settles on, and any framing asked for, walks every node as before.
     *
     * Undefined, so the walk runs, on a graph small enough that the walk is cheap
     * ({@link WALKED_FRAMING_NODES}), and whenever the box would not be the drawn picture's: a hidden node, a layout
     * transition easing the nodes, a layout holding nodes outside its publish, or a box with no room in it; and for
     * the nodes drawn as objects (every node under "objects"), a group, a node sized for the view or a node shader
     * still loading.
     * @returns The box, or undefined.
     */
    private envelopeFraming(): FramingBox | undefined {
        const layout = this.layoutManager;
        const engine = layout.layoutEngine;
        if (
            this.forceZoomToFit ||
            !layout.running ||
            engine === undefined ||
            engine.isSettled ||
            this.dataManager.nodes.size <= WALKED_FRAMING_NODES ||
            transitionsOf(layout)?.active === true
        ) {
            return undefined;
        }

        const widest = this.dataManager.renderLimits?.batched() === true ? this.widestRow() : this.widestObject();
        if (widest === undefined) {
            return undefined;
        }

        const bounds = engine.publishedBounds();
        if (bounds === null) {
            return undefined;
        }

        const scene = this.graphContext.getScene();
        const flat = (scene.metadata as GraphSceneMetadata | null)?.twoD === true;
        const pad = this.framing?.extent === "centers" ? 0 : widest;
        const root = scene.getTransformNodeByName("graph-root");
        const world = root?.computeWorldMatrix(true);
        // The batches draw a row flat in 2D, wherever the layout put its z.
        const near = flat ? 0 : bounds[2] - pad;
        const far = flat ? 0 : bounds[5] + pad;
        const { min, max, spots } = cornerBox(
            new Vector3(bounds[0] - pad, bounds[1] - pad, near),
            new Vector3(bounds[3] + pad, bounds[4] + pad, far),
            world,
        );
        return min.x < max.x || min.y < max.y ? { min, max, spots } : undefined;
    }

    /**
     * Under "batched", the widest row's half extent, for {@link UpdateManager.envelopeFraming}; with nodes drawn as
     * objects, the farthest any of them reaches too ({@link UpdateManager.widestObject}). A style no batch draws (a
     * border) puts every node on an object: framed by the walk, a 50,000-node yEd file walked every node's world box
     * on every frame of its layout, about a third of each frame (issue #11311).
     * @returns The half extent, or undefined when a row or a node is hidden.
     */
    private widestRow(): number | undefined {
        const batches = this.graphContext.getNodeBatches?.() ?? null;
        const table = this.graphContext.getRowTable?.() ?? null;
        if (batches === null || table === null || table.hiddenRows > 0) {
            return undefined;
        }

        const rows = batches.batchedNodes > 0 ? table.widestHalf : 0;
        if (this.dataManager.nodes.size <= batches.batchedNodes) {
            return rows;
        }

        const objects = this.widestObject();
        return objects === undefined ? undefined : Math.max(rows, objects);
    }

    /**
     * Under "objects", the farthest any node reaches from its position (`Node.framingReach`), for
     * {@link UpdateManager.envelopeFraming}. Measured by one walk and kept until a node repaint, a visibility change
     * or a node added or removed, so a moving layout's frames walk no node (issue #10288).
     * @returns The reach, or undefined when a node is hidden, a group, sized for the view or waiting for its shader.
     */
    private widestObject(): number | undefined {
        if (this.viewSized.size > 0 || this.dataManager.groups.length > 0 || this.pending.isPending("node-shader")) {
            return undefined;
        }

        const count = this.dataManager.nodes.size;
        if (this.objectReach === null || this.objectReachNodes !== count) {
            this.objectReachNodes = count;
            let widest = 0;
            for (const node of this.layoutManager.nodes) {
                if (node.getRenderState() !== "visible") {
                    widest = Number.NaN;
                    break;
                }

                widest = Math.max(widest, node.framingReach());
            }

            this.objectReach = widest;
        }

        return Number.isNaN(this.objectReach) ? undefined : this.objectReach;
    }

    /** {@link UpdateManager.widestObject}'s measure, NaN when a node is hidden; null when it must be measured again. */
    private objectReach: number | null = null;

    /** How many nodes there were when {@link UpdateManager.objectReach} was measured. */
    private objectReachNodes = -1;

    /**
     * The rows drawn with no `Node`, for a fit to frame by row. Only `"batched"` has any.
     * @returns The rows and the table they are drawn from, or undefined when there are none.
     * @internal
     */
    columnFraming(): ColumnFraming | undefined {
        const batches = this.graphContext.getNodeBatches?.() ?? null;
        const table = this.graphContext.getRowTable?.() ?? null;
        if (batches === null || table === null) {
            return undefined;
        }

        return {
            rows: batches.columnRowIndices(),
            table,
            root: this.graphContext.getScene().getTransformNodeByName("graph-root"),
            boxCenterOf: (row) => batches.columnRowOf(row)?.drawnBoxCenter,
            curves: (visit) => {
                this.graphContext.getEdgeRowLines?.()?.forEachShownCurve(visit);
            },
        };
    }

    /**
     * Show or hide the rows drawn with no `Node`, which no walk of the nodes reaches. Their batch
     * draws them from the row table, so the table's hidden flag is all there is to write. A row
     * drawn faintly in context needs a `Node`, so a hidden row gets one built while `showContext` is on.
     * @param rows - The rows to bring into line, or null for every one.
     * @param nodeVisibility - The visible nodes.
     * @param showContext - Whether hidden nodes are drawn faintly.
     */
    private applyColumnRows(rows: Rows | null, nodeVisibility: ElementMask<NodeId> | null, showContext: boolean): void {
        const batches = this.graphContext.getNodeBatches?.() ?? null;
        const table = this.graphContext.getRowTable?.() ?? null;
        if (batches === null || table === null) {
            return;
        }

        // A faint context point is a `Node`'s overlay: a hidden row with none gets one, which draws it.
        const faint: number[] = [];
        // A slide's rows are looked up one by one: a set of every drawn row cost about 6 ms a jump at
        // 100,000 nodes (#6025).
        for (const row of rows ?? batches.columnRowIndices()) {
            if (rows === null || batches.columnRowOf(row) !== undefined) {
                const hidden = nodeVisibility !== null && !nodeVisibility.has(row);
                table.hide(row, hidden);
                if (hidden && showContext) {
                    faint.push(row);
                }
            }
        }

        const built: Node[] = [];
        dataManagerInternals.buildRowsTogether(this.dataManager, () => {
            for (const row of faint) {
                const id = dataManagerInternals.unbuiltAt(this.dataManager, row);
                const node = id === undefined ? undefined : dataManagerInternals.buildRow(this.dataManager, id);
                if (node !== undefined) {
                    built.push(node);
                }
            }
        });

        // Built after the walk that set every built `Node`'s state, so each is told it is drawn in context here: a
        // graph whose edges built no `Node` (pulled lines on "batched") drew no context point at all.
        for (const node of built) {
            const ownMeshes = node.togglesOwnMeshes();
            if (node.setRenderState("context")) {
                this.sceneChanged ||= ownMeshes || node.togglesOwnMeshes();
            }
        }
    }

    /**
     * How the graph is framed: the project setting `framing`, which the element hands over when it changes.
     * @internal
     */
    framing: GraphFraming | undefined = undefined;

    /**
     * Update all edges.
     */
    /** Set when something other than a node position means every edge has to be visited. */
    private edgeWalkForced = true;

    /** How many edges the last walk saw, so an added or removed one forces the next. */
    private lastWalkedEdgeCount = -1;

    /** The edge set (`DataManager.edgeVersion`) the last walk saw, for the same reason. */
    private lastWalkedEdgeVersion = -1;

    /**
     * Set by a walk of every edge on the objects path, which leaves the node positions unnoted, until a pass
     * compares them ({@link nodesMoved}): that pass can walk every edge again.
     */
    private positionsUnnoted = false;

    /** Where each node's mesh sat at the last edge walk, as x, y, z per node index. */
    private lastNodePositions = new Float64Array(0);

    /** Set by anything in this frame that changed what is drawn. See `settleActiveMeshFreeze`. */
    private sceneChanged = true;
    /** Whether the node paint running now showed, hid or rebuilt a node's own meshes. */
    private ownMeshesPainted = false;

    /** Whether this frame's node paint changed more of a node than its halo; see `Node.paintChangesOnlyHalo`. */
    private paintedBeyondHalos = false;

    /** Whether this frame's node paint gave a node a halo, or took one away, and changed nothing else of it. */
    private paintedHalos = false;

    /** Whether a frame of the node repaint under way changed more of a node than its halo; see `finishNodeRepaint`. */
    private repaintBeyondHalos = false;

    /** Whether a freeze of the list of what is visible was asked for and not withdrawn since. */
    private activeMeshesFrozen = false;

    /** Whether that freeze has landed: Babylon draws the frozen list now. */
    private freezeLanded = false;

    /**
     * Whether nothing but the camera changed since a freeze last landed: the list may be thawed for a camera move, but
     * no node moved, resized, came, went, or was shown or hidden. The nodes' table for picks holds while this does
     * ({@link UpdateManager.frozenListEpoch}).
     */
    private rowsStill = false;

    /** The number {@link UpdateManager.frozenListEpoch} answers while {@link UpdateManager.rowsStill} holds. */
    private rowsEpoch = 0;

    /** The camera thawed the list before this frame's draw (`watchHandDrawnFrames`); the next settle reads it. */
    private cameraThawed = false;

    /** This frame sized nodes or rebuilt a border for the camera's view: their rows changed with the camera. */
    private rowsSizedForView = false;

    /** The halos shown, hidden or built since the last frame, each with whether it was shown before or just built. */
    private readonly touchedHalos = new Map<AbstractMesh, { readonly shownBefore: boolean; readonly built: number }>();

    /** Counts freeze requests and changes, so a freeze Babylon runs late knows it was withdrawn. */
    private freezeRequest = 0;

    /** The source meshes whose instances' matrices a landed freeze froze; see `freezeInstanceSources`. */
    private readonly frozenSources = new Set<Mesh>();

    /** The halo sources drawn into a frozen list by hand (`drawHalosIntoFrozenList`), whose mark a thaw clears. */
    private readonly patchedHaloSources = new Set<Mesh>();

    /** The camera read at the last frame, or null before the first (see {@link cameraMoved}). */
    private lastCamera: Camera | null = null;

    /** The camera's view then projection matrix values at the last frame (see {@link cameraMoved}). */
    private readonly lastCameraValues = new Float64Array(32);

    /** How many meshes the scene held last frame, so one appearing or going unfreezes it. */
    private lastMeshCount = -1;

    /** Which meshes were shown last frame ({@link shownMeshesChecksum}), so one shown or hidden unfreezes it. */
    private lastShownMeshes = Number.NaN;

    /** {@link sceneWrites} when {@link lastShownMeshes} was read. */
    private lastSceneWrites = -1;

    /** Set by a freeze that renumbered rows, so the next edge pass writes every pulled line's rows again. */
    private pulledRowsMoved = false;

    /**
     * Say that a freeze renumbered the rows (`snapshot-replaced` with a `nodeRemap`): a straight pulled line, which
     * no walk visits ({@link Edge.followsRows}), is told its nodes' new rows at the next edge pass.
     * @internal
     */
    rowsRenumbered(): void {
        this.pulledRowsMoved = true;
    }

    private updateEdges(): void {
        // Placing edges changes no setting, so the graph's direction setting is read once for the whole walk.
        dataManagerInternals.withSettingHeld(this.dataManager, () => {
            this.placeEdges();
        });
    }

    /**
     * {@link UpdateManager.updateEdges}, with the direction setting held.
     */
    private placeEdges(): void {
        this.statsManager.edgeUpdate.beginMonitoring();

        this.followRenumberedRows();

        // Under "batched" the table is brought up to the lane before the walk, as updateNodes does: on a frame that
        // ran no updateNodes (the switch to "batched", a resting layout) the frame's own upload repacked the rows
        // after the walk, and the next frame, at rest, walked every batched row again for that repack.
        if (this.dataManager.renderLimits?.batched() === true) {
            this.graphContext.getRowTable?.()?.flush();
        }

        // No frame is drawn while a load holds the draw, so asking whether anything moved, a walk of
        // every node on each of a load's thousands of frames, waits for the first frame it releases.
        const walk = !this.dataManager.drawHeld && this.edgesNeedWalking();
        const everyEdge = walk === true;
        // support points move after their nodes stop, until they come to rest, and their edges with them; forceAtlas2
        // finds an edge's nodes among the centers by the very point, and a batched node gives a new one at each read,
        // so each node's is read once for the whole call
        const centers = new Map<Node, Readonly<Vector3>>();
        const centerOf = (node: Node): Readonly<Vector3> => {
            const known = centers.get(node);
            if (known !== undefined) {
                return known;
            }
            const center = node.drawnPosition;
            centers.set(node, center);
            return center;
        };
        // Under "batched" only a placed edge can have a support point: one that follows its rows is a straight pulled
        // line, and a curve is pulled with a span of its own, so the walk asks the placed list, not every edge.
        const batched = this.dataManager.renderLimits?.batched() === true;
        const bowed =
            !this.dataManager.drawHeld &&
            this.dataManager.supportPoints.update(
                () => Array.from(this.layoutManager.nodes, centerOf),
                // Listed only when the support points walk it: listing the placed edges again after an edit is a pass
                // over every edge (issue #9164).
                batched ? { [Symbol.iterator]: () => this.placedEdges()[Symbol.iterator]() } : this.layoutManager.edges,
                (edge) => edge.supportEdge(centerOf),
                // Only a walk of every edge finds an edge newly bowed, so nothing bowed means a drag
                // need not read every edge to ask.
                everyEdge || (walk !== false && this.dataManager.supportPoints.hasEdges),
            );
        this.sceneChanged ||= bowed;
        if (everyEdge || bowed) {
            // Each edge aims its own ray, inside the branch that fires it, so an edge that has not
            // moved costs nothing here. A pass over the whole graph used to aim all of them first.
            // Under "batched" the list of edges to place is kept between walks; "objects" walks every edge as before.
            if (batched) {
                for (const edge of this.placedEdges()) {
                    edge.update();
                }
            } else {
                UpdateManager.placeEdges(this.layoutManager.edges);
            }
            this.unbuiltRowsMoved = false;
            this.edgesToPlace = [];
        } else {
            this.placeTouchedEdges(walk);
        }

        // the curves drawn with no `Edge` are placed after the edges, as a walk places them (`EdgeRowLines.placeCurves`);
        // while a load holds the draw they wait with the edges, so their pieces' order does not follow the paint batches
        if (!this.dataManager.drawHeld) {
            this.graphContext.getEdgeRowLines?.()?.placeCurves();
        }

        this.settleEnds();

        this.statsManager.edgeUpdate.endMonitoring();
    }

    /**
     * Place the edges a frame touched: those a repaint painted or a resize remeasured, and those the walk names.
     *
     * While a load holds the draw they wait, and are placed on the frame that releases it, with the walk of every
     * edge that ends the repaint. Placed on the frames between, a curve took its pieces' slots after however many
     * paint batches that frame's time budget had run, so the order the edges were drawn in -- which of two crossing
     * lines is on top -- followed the machine's speed (issue #8087).
     * @param walk - The edges whose nodes moved, or false for none.
     */
    private placeTouchedEdges(walk: readonly Node[] | false): void {
        if (this.dataManager.drawHeld) {
            return;
        }

        // Each edge is visited once per pass, not once per list that names it: an edge several things queued this
        // frame, or one the table's moved rows reach again, is placed once (issues #9164, #9529).
        const visited = new Set<Edge>();
        this.updateEdgesOf(walk === false ? [] : walk, visited);
        UpdateManager.placeEdges(this.edgesToPlace, visited);
        this.placedEdgesAtRows(visited);
        this.unbuiltRowsMoved = false;
        this.edgesToPlace = [];
    }

    /**
     * Place some edges, leaving out each line the shader draws from its rows ({@link Edge.followsRows}).
     * @param edges - The edges.
     * @param visited - Edges this pass already placed, skipped and added to; undefined to place every one.
     */
    private static placeEdges(edges: Iterable<Edge>, visited?: Set<Edge>): void {
        for (const edge of edges) {
            UpdateManager.placeOnce(edge, visited);
        }
    }

    /**
     * Place one edge, unless its line follows its rows or this pass already placed it.
     * @param edge - The edge.
     * @param visited - Edges this pass already placed, or undefined.
     */
    private static placeOnce(edge: Edge, visited: Set<Edge> | undefined): void {
        if (edge.followsRows || visited?.has(edge) === true) {
            return;
        }

        visited?.add(edge);
        edge.update();
    }

    /**
     * Tell every pulled line its nodes' rows after a freeze renumbered them ({@link rowsRenumbered}): the scene's
     * pulled edges only ({@link pulledEdgesOf}), never every built edge.
     */
    private followRenumberedRows(): void {
        if (!this.pulledRowsMoved || this.dataManager.drawHeld) {
            return;
        }

        this.pulledRowsMoved = false;
        for (const edge of pulledEdgesOf(this.graphContext.getScene())) {
            edge.followRenumberedRows();
        }
    }

    /** Whether the row table moved a row since the last edge walk while some row has no Node. */
    private unbuiltRowsMoved = false;

    /** The rows with no Node that moved since the last walk of the nodes, or null for every row; see {@link nodesMoved}. */
    private unbuiltRowsChanged: readonly number[] | null = null;

    /**
     * Update the placed edges -- every edge whose line does not follow its rows ({@link Edge.followsRows}) -- after
     * the table moved its rows while some row has no Node: such a row is in no walk of the nodes, so its edges are
     * found by asking every placed edge, and one whose ends stayed exits at once. A straight pulled line follows its
     * rows in its shader.
     * ponytail: every placed edge on each table move; a list of the rows the lane moved, if a running layout over
     * a million rows with no Node and many placed edges needs the frame back.
     * @param visited - Edges this pass already placed, skipped.
     */
    private placedEdgesAtRows(visited?: Set<Edge>): void {
        if (!this.unbuiltRowsMoved) {
            return;
        }

        // The lane names the rows that moved, so their own edges are placed: an add that seeds one row and
        // then places it walked every placed edge of the graph (issue #9164).
        const rows = this.unbuiltRowsChanged;
        if (rows !== null && rows.length <= this.dataManager.nodes.size * MOST_MOVED_SHARE) {
            for (const row of rows) {
                const id = row === INVALID_INDEX ? undefined : this.dataManager.nodeIdAtRow(row);
                if (id !== undefined) {
                    UpdateManager.placeEdges(dataManagerInternals.builtEdgesAt(this.dataManager, id), visited);
                }
            }

            return;
        }

        for (const edge of this.placedEdges()) {
            if (visited?.has(edge) !== true) {
                edge.update();
            }
        }
    }

    /**
     * Under "batched", tell the row table how many rows this frame reads one at a time: each built `Node` its own,
     * each placed edge both its ends'. When that is more than a GPU landing the lane owes answers by row (every
     * edge arrowed builds every node), the landing is written before the first read, not after a quarter of them.
     */
    private readsAhead(): void {
        const table = this.graphContext.getRowTable?.() ?? null;
        if (table !== null && this.dataManager.renderLimits?.batched() === true) {
            table.willRead(dataManagerInternals.nodesLive(this.dataManager) + 2 * this.placedEdges().length);
        }
    }

    /** The engine's edges whose line does not follow its rows, and what they were listed from; see {@link placedEdges}. */
    private placedList: {
        edges: readonly Edge[];
        engine: unknown;
        count: number;
        edgeVersion: number;
        pulledVersion: number;
        flat: boolean;
        geoFrame: unknown;
    } | null = null;

    /**
     * The layout engine's edges whose line does not follow its rows ({@link Edge.followsRows}), listed again only
     * when the engine, the store's edges, the engine's array of them, some edge's pulled line, the view or the
     * engine's map frame changed (the last two pick a pulled line's route): a walk of a million edges asking each was
     * most of a layout frame. An engine that hands back an iterator holds every edge the moment it is told, which
     * bumps the store's version (see {@link edgesNeedWalking}).
     * @returns The placed edges.
     */
    private placedEdges(): readonly Edge[] {
        const { edges: from, layoutEngine: engine } = this.layoutManager;
        const count = Array.isArray(from) ? from.length : -1;
        const { edgeVersion } = this.dataManager;
        const flat = this.graphContext.is2D();
        const geoFrame = (engine as { geoFrame?: unknown } | undefined)?.geoFrame;
        const known = this.placedList;
        if (
            known !== null &&
            known.engine === engine &&
            known.count === count &&
            known.edgeVersion === edgeVersion &&
            known.pulledVersion === pulledLines.version &&
            known.flat === flat &&
            known.geoFrame === geoFrame
        ) {
            return known.edges;
        }

        const edges: Edge[] = [];
        for (const edge of from) {
            if (!edge.followsRows) {
                edges.push(edge);
            }
        }
        this.placedList = { edges, engine, count, edgeVersion, pulledVersion: pulledLines.version, flat, geoFrame };
        return edges;
    }

    /**
     * Whether the session's selection holds a row, as the `Node` built for it would be told
     * ({@link adoptBuiltNode}): an edge asks this of an end drawn with no `Node`, so none is built to answer.
     * @param row - The row.
     * @returns True when it is selected.
     * @internal
     */
    nodeRowSelected(row: number): boolean {
        return this.viewMasks?.selection?.nodes()?.has(row) === true;
    }

    /** Edges a move left with an end on its node's bounding radius, see {@link endsByRadius}. */
    private byRadius = new Set<Edge>();

    /** Whether an edge was placed by radius since the last edge pass. */
    private byRadiusPlaced = false;

    /** Edge passes in a row that placed no edge by radius. */
    private byRadiusStill = 0;

    /**
     * Say that an edge's end follows a move on its node's bounding radius rather than a ray. Once
     * {@link STILL_PASSES} edge passes in a row place no edge that way, the edges are placed again, measured.
     * @param edge - The edge.
     * @internal
     */
    endsByRadius(edge: Edge): void {
        this.byRadius.add(edge);
        this.byRadiusPlaced = true;
    }

    /** Measure again the ends a move left on a bounding radius, once moves have rested. */
    private settleEnds(): void {
        if (this.byRadius.size === 0) {
            return;
        }

        // a mouse's moves come a frame or two apart, so a drag counts as rested only after it held for a few passes
        this.byRadiusStill = this.byRadiusPlaced ? 0 : this.byRadiusStill + 1;
        this.byRadiusPlaced = false;
        if (this.byRadiusStill < UpdateManager.STILL_PASSES) {
            return;
        }

        const edges = this.byRadius;
        this.byRadius = new Set();
        for (const edge of edges) {
            edge.invalidatePositionCache();
            edge.update();
        }
        this.sceneChanged = true;
    }

    /**
     * Update the edges at some nodes. An edge between two of them is visited twice; the second
     * visit finds it placed, unless `visited` is given, which skips it.
     * @param nodes - The nodes.
     * @param visited - Edges this pass already placed, skipped and added to; undefined to place every one.
     */
    private updateEdgesOf(nodes: readonly Node[], visited?: Set<Edge>): void {
        // Only the built ones: an edge with no `Edge` is a row line, drawn from its rows, and reading it through
        // `edges` would build one for every edge of a moved node.
        const built = dataManagerInternals.builtEdges(this.dataManager);
        for (const node of nodes) {
            for (const id of this.dataManager.incidentEdgeIds(node)) {
                const edge = built.get(id);
                if (edge !== undefined) {
                    UpdateManager.placeOnce(edge, visited);
                }
            }
        }
    }

    /**
     * Which edges this frame has to visit.
     *
     * WHY THIS EXISTS. An edge that has not moved decides so in a few field reads, but the graph
     * is walked whether or not anything moved, and at the declared ceiling that walk is a million
     * edges: measured at 207 ms a frame on a graph standing perfectly still, against 41 ms for
     * everything Babylon does to draw it. The walk is the cost, not the decision inside it, so the
     * only fix is not to walk.
     *
     * WHY IT ASKS THE NODES RATHER THAN BEING TOLD. A flag set wherever something moves cannot be
     * trusted: a node's position is written by the layout, by a drag (which Babylon's own drag
     * behavior writes straight onto the mesh, through no method of ours), by the two-dimensional
     * mode switch, and by a restore. Missing one of those would leave edges hanging in mid-air
     * with nothing in a test to catch which writer was forgotten. Reading the positions cannot
     * miss a writer, and it is a walk of the NODES -- a hundred thousand where the edges are a
     * million, and ten edges per node is the shape of every graph this is about.
     *
     * WHY MOVED NODES ARE NAMED. An edge left alone by a frame is one neither of whose ends moved,
     * and `Edge.update` would do nothing for it, so a drag visits the dragged node's edges and not
     * the million others (see {@link nodesMoved}).
     * @returns True for every edge, when the graph itself has changed or most of it moved; the
     *     nodes whose edges are to be visited when only those moved; false for none.
     */
    private edgesNeedWalking(): boolean | readonly Node[] {
        const edgeCount = this.layoutManager.layoutEngine?.edgeCount ?? 0;
        const { edgeVersion } = this.dataManager;

        if (this.edgeWalkForced) {
            this.edgeWalkForced = false;
            this.sceneChanged = true;
            // Under "batched" the walk of every edge records what it walked, so it is one walk, not three: on the
            // objects path the next frame walks again for the edge count, and the one after for the node positions,
            // as on master. A stable frame can end between them, and at a million edges each is the frame.
            if (this.dataManager.renderLimits?.batched() === true) {
                this.walkedEverything(edgeCount, edgeVersion);
            } else {
                this.lastWalkedEdgeCount = -1;
                this.positionsUnnoted = true;
            }

            return true;
        }

        // An edit names the pairs whose edges came or went: their edges, and nothing else, are placed again,
        // since a removal or an add moves only its own pair's fan (issue #9164).
        // The first walk, and a walk after the edge set was let go of, place every edge.
        if (this.lastWalkedEdgeVersion >= 0 && edgeVersion !== this.lastWalkedEdgeVersion && this.placeChangedPairs()) {
            this.lastWalkedEdgeCount = edgeCount;
            this.lastWalkedEdgeVersion = edgeVersion;
            this.sceneChanged = true;
            return this.nodesMoved();
        }

        // Otherwise: an edge added or removed since the last walk has never been placed, or has left a
        // neighbor's slot behind. The store's version says so, and catches one removed and one
        // added, which leave a count alone. An engine's array is counted as well, for an engine
        // that takes an edge up after the store told it: read off the array's own length, since
        // COUNTING BY ITERATING would be the million-edge walk this method exists to avoid. An
        // engine that hands back an iterator has to hold every edge the moment it is told.
        if (edgeCount !== this.lastWalkedEdgeCount || edgeVersion !== this.lastWalkedEdgeVersion) {
            if (this.dataManager.renderLimits?.batched() === true) {
                this.walkedEverything(edgeCount, edgeVersion);
            } else {
                this.lastWalkedEdgeCount = edgeCount;
                this.lastWalkedEdgeVersion = edgeVersion;
                this.positionsUnnoted = true;
            }

            this.sceneChanged = true;

            return true;
        }

        const moved = this.nodesMoved();

        if (moved !== false || this.unbuiltRowsMoved) {
            this.sceneChanged = true;
        }

        return moved;
    }

    /**
     * Whether the next edge pass is owed a walk of every edge, or of the pairs an edit changed: a walk forced and
     * not run, an edge set or count the last walk did not see, or node positions a walk of every edge left unnoted
     * (issue #10163). Asked without walking anything, as one entry of {@link UpdateManager.pending}.
     * @returns True until the passes that owe those walks have run.
     */
    private edgeWalkOwed(): boolean {
        return (
            this.edgeWalkForced ||
            this.positionsUnnoted ||
            (this.layoutManager.layoutEngine?.edgeCount ?? 0) !== this.lastWalkedEdgeCount ||
            this.dataManager.edgeVersion !== this.lastWalkedEdgeVersion
        );
    }

    /**
     * Queue for placing the edges between each pair of nodes whose edges came or went since the last walk.
     * @returns False when the edge set cannot say which pairs, and every edge has to be walked.
     */
    private placeChangedPairs(): boolean {
        const changed = this.dataManager.edgeSetChangesSince(this.lastWalkedEdgeVersion);
        if (changed === null) {
            return false;
        }

        // Asked at the start of the edge pass, before any edge is placed, so a freeze it needs lands here.
        const joined = this.dataManager.builtEdgesOfPairs(changed, true);
        if (joined === null) {
            return false;
        }

        const lines = this.graphContext.getEdgeRowLines?.() ?? null;
        const painter = this.graphContext.getStylePainter?.();
        for (const { edges, rows } of joined) {
            this.edgesToPlace.push(...edges);
            // a curve drawn with no `Edge` is a lone curve: one whose pair now holds more fans out of it, so it is
            // painted again, and its `Edge` draws it (`EdgeRowLines.curveRow`)
            if (edges.length + rows.length > 1) {
                for (const row of rows) {
                    if (lines?.isCurve(row) === true) {
                        painter?.queue("edge", row);
                    }
                }
            }
        }

        return true;
    }

    /**
     * Follow a freeze that renumbered the nodes: where each node sat at the last walk moves to its
     * new row, so a removal does not read every node after it as moved, and walk every edge.
     * @param remap - Old row to new; a dropped row is past the new count.
     * @internal
     */
    nodeRowsMoved(remap: ArrayLike<number>): void {
        // The rows a repaint under way noted take their new numbers, so an undo that puts a node back
        // between others places that node's edges and not every edge (issue #9164).
        this.paintedRows =
            this.paintedRows?.flatMap((row) => {
                const to = row < remap.length ? remap[row] : INVALID_INDEX;
                return to === INVALID_INDEX ? [] : [to];
            }) ?? null;
        const last = this.lastNodePositions;
        const moved = new Float64Array(last.length);
        moved.fill(Number.NaN);
        for (let from = 0; from * 3 + 2 < last.length && from < remap.length; from++) {
            const to = remap[from] * 3;
            if (to + 2 < moved.length) {
                moved[to] = last[from * 3];
                moved[to + 1] = last[from * 3 + 1];
                moved[to + 2] = last[from * 3 + 2];
            }
        }

        this.lastNodePositions = moved;
        this.positionWritesSeen.fill(Number.NaN);
    }

    /**
     * Record that this frame walks every edge: the edge set it saw, and where every node sits, so the next frame
     * walks again only for a change since this one.
     * @param edgeCount - The engine's edge count, or -1.
     * @param edgeVersion - The store's edge set.
     */
    private walkedEverything(edgeCount: number, edgeVersion: number): void {
        // A walk of every edge places each fan; a curve drawn with no `Edge` is a lone curve, so one whose pair the
        // edges that came or went made a bundle is painted again, and its `Edge` draws it in its fan slot. Only the
        // edge set changing can do that; an edit whose pairs are known is handled by `placeChangedPairs`.
        if (edgeVersion !== this.lastWalkedEdgeVersion) {
            const painter = this.graphContext.getStylePainter?.();
            for (const row of this.graphContext.getEdgeRowLines?.()?.bundledCurveRows() ?? []) {
                painter?.queue("edge", row);
            }
        }

        this.lastWalkedEdgeCount = edgeCount;
        this.lastWalkedEdgeVersion = edgeVersion;
        // The table's move log too: left unread, the next frame took every row as moved and compared each batched row
        // again, on a frame at rest.
        this.graphContext.getRowTable?.()?.moveLog.take();
        let highest = -1;
        for (const { index } of this.layoutManager.nodes) {
            highest = Math.max(highest, index === INVALID_INDEX ? -1 : index);
        }

        this.noteEveryNode(highest);
    }

    /**
     * Which nodes' meshes sit somewhere other than where they sat at the last edge walk.
     *
     * The positions are kept in one typed array rather than a vector per node, so the scan is a
     * linear read of three floats against three floats and allocates nothing. A node whose index
     * is past the end of the array has never been seen, which grows the array.
     * @returns The nodes that moved, a Node built since the last walk among them; true when one has no index, or so many moved that walking
     *     every edge is cheaper than finding theirs; false when none did.
     */
    private nodesMoved(): boolean | readonly Node[] {
        // AT REST, NO WALK: while no write that can move a node was made since a walk that saw every node, none
        // moved (`drawnPositionWrites`, issue #10582).
        const writes = this.nodesAtRest();
        if (writes === null) {
            return false;
        }

        const moved: Node[] = [];
        let unseen = false;
        let nodeCount = 0;
        let highest = -1;
        const { walked, rowsStill, total, rows } = this.movedWalk();

        for (const node of walked) {
            const { index } = node;
            nodeCount++;

            if (index === INVALID_INDEX) {
                unseen = true;
                continue;
            }

            highest = Math.max(highest, index);
            const at = index * 3;

            // A node at a row never noted -- one an add appended -- is a node that moved: its own edges
            // are placed, not every edge.
            if (at + 2 >= this.lastNodePositions.length) {
                const grown = new Float64Array(Math.max(at + 3, this.lastNodePositions.length * 2, 96)).fill(
                    Number.NaN,
                );
                grown.set(this.lastNodePositions);
                this.lastNodePositions = grown;
            }

            if (!(rowsStill && node.drawnInBatch) && this.noteMoved(node, at)) {
                moved.push(node);
            }
        }

        this.noteUnbuiltRows(rows, total === undefined && nodeCount < this.dataManager.nodes.size);
        // A share of the graph's nodes, not of the `Node`s walked: under "batched" one built `Node` that moved
        // was every `Node`, and walked every edge (issue #9164).
        nodeCount = total ?? Math.max(nodeCount, this.dataManager.nodes.size);
        if (unseen) {
            this.noteEveryNode(highest);
            return true;
        }

        this.positionWritesSeen = writes.slice();

        if (moved.length === 0) {
            return false;
        }

        return moved.length > nodeCount * MOST_MOVED_SHARE ? true : moved;
    }

    /**
     * Record which rows with no Node moved since the last walk of the nodes, for {@link nodesMoved}. A row with no
     * Node is in no walk, so its move reaches the edges only from the table's move log, and only matters when some
     * node has no Node.
     * @param rows - The rows the move log says moved (`NodeMoves.rows`).
     * @param walkMissedNodes - Whether the walk saw fewer than every node of the graph.
     */
    private noteUnbuiltRows(rows: NodeMoves["rows"], walkMissedNodes: boolean): void {
        this.unbuiltRowsMoved = rows !== false && walkMissedNodes;
        this.unbuiltRowsChanged = rows === false ? null : rows;
    }

    /**
     * Whether no write that can move a node was made since a walk of the nodes that saw every one: then none moved,
     * and no row with no Node moved either.
     * @returns Null when they are at rest; else the counts now, for the walk to note once it saw every node.
     */
    private nodesAtRest(): number[] | null {
        const writes = drawnPositionWrites(
            this.dataManager,
            this.graphContext.getRowTable?.(),
            this.heldMeshes.keys(),
            this.positionWritesNow,
        );
        const unchanged = !this.positionsUnnoted && sameWrites(writes, this.positionWritesSeen);
        this.positionsUnnoted = false;
        if (unchanged) {
            // No write since the last walk, so the table's move log is empty too: no row with no Node moved.
            this.noteUnbuiltRows(false, false);
            return null;
        }

        this.positionWritesSeen.fill(Number.NaN);
        return writes;
    }

    /** {@link drawnPositionWrites} at the last walk of the nodes that saw every one, or NaN to walk again. */
    private positionWritesSeen: number[] = [Number.NaN];

    /** {@link drawnPositionWrites} now, reused each frame. */
    private readonly positionWritesNow: number[] = [];

    /**
     * The nodes {@link nodesMoved} compares. A batched row is drawn where its table row says, so
     * while the table moved no row, no batched row moved: under `"batched"` only the roster is
     * walked then (`NodeBatches.roster`).
     * @returns The nodes; whether the table moved no row; the graph's node count when the walk is not every node,
     *     else undefined; and the rows with no Node the table's move log says moved (`NodeMoves.rows`).
     */
    private movedWalk(): {
        walked: Iterable<Node>;
        rowsStill: boolean;
        total: number | undefined;
        rows: NodeMoves["rows"];
    } {
        // The one log of what moved (issue #10871). A Node built since the last walk is on no roster, and only a walk of
        // every Node finds it: the log counts its build as a move (#9739). A drag places its Node's row alone, so it
        // lists no row, and a drag on a graph of rows with no Node visits the dragged node's edges (issue #9166).
        const { moved, rows } = this.graphContext.getRowTable?.()?.moveLog.take() ?? { moved: true, rows: false };
        const rowsStill = !moved;
        const roster = rowsStill ? this.roster() : null;
        return roster === null
            ? { walked: this.layoutManager.nodes, rowsStill, total: undefined, rows }
            : { walked: roster, rowsStill, total: this.dataManager.nodes.size, rows };
    }

    /**
     * Note where a node is drawn now.
     * @param node - The node.
     * @param at - Its first float in the positions noted at the last walk.
     * @returns True when it sits somewhere other than it did then.
     */
    private noteMoved(node: Node, at: number): boolean {
        const position = node.drawnPosition;
        const last = this.lastNodePositions;
        if (last[at] === position.x && last[at + 1] === position.y && last[at + 2] === position.z) {
            return false;
        }

        last[at] = position.x;
        last[at + 1] = position.y;
        last[at + 2] = position.z;
        return true;
    }

    /**
     * Note where every node sits, making room for nodes never seen.
     * @param highest - The highest node index.
     */
    private noteEveryNode(highest: number): void {
        if ((highest + 1) * 3 > this.lastNodePositions.length) {
            const grown = new Float64Array(Math.max((highest + 1) * 3, this.lastNodePositions.length * 2, 96));
            grown.set(this.lastNodePositions);
            this.lastNodePositions = grown;
        }

        for (const node of this.layoutManager.nodes) {
            const { index } = node;

            if (index === INVALID_INDEX) {
                continue;
            }

            const at = index * 3;
            const position = node.drawnPosition;

            this.lastNodePositions[at] = position.x;
            this.lastNodePositions[at + 1] = position.y;
            this.lastNodePositions[at + 2] = position.z;
        }
    }

    /** The scales of its two ends each edge was last cut back to its nodes' surfaces at. */
    private trimmedAt = new WeakMap<Edge, readonly [number, number]>();

    /**
     * The counter (`StatsManager`, when profiling) of edges cut back to their nodes' surfaces
     * because the nodes' scale changed: the work a zoom step costs.
     */
    static readonly RETRIM_COUNTER = "edges.retrimmedForNodeScale";

    /**
     * How far a node's view scale may drift, as a ratio, while a zoom is under way before an
     * edge is cut back to its nodes' new surfaces. Between, an edge ends up to this share of a
     * node's radius short of it or inside it, about a pixel at the sizes nodes are drawn on a map;
     * once the zoom stops each edge on screen is cut exactly.
     */
    private static readonly RETRIM_BAND = 0.5;

    /** Whether an edge on screen was left cut at a scale near, not at, the nodes' own. */
    private retrimPending = false;

    /** Passes in a row the view and the nodes' scale held still. */
    private stillPasses = 0;

    /** How many passes in a row the view holds still before edges are cut exactly. */
    private static readonly STILL_PASSES = 8;

    /** The view matrix the last pass saw, to tell a view that moved from one holding still. */
    private readonly lastView = new Float32Array(16);

    /**
     * Cut edges back to their nodes' surfaces after `node.sizeSpace` scaled the nodes. Every
     * zoom step scales every view-sized node, and cutting all 36,906 routes of the OpenFlights sample (each
     * a raised arc) on every one took about 300 ms a step, so zooming was slow and choppy while
     * turning, which keeps the scale, stayed smooth. Only an edge with an end on screen is cut (an
     * end off screen shows no gap), and while the zoom is under way only once the scale has
     * drifted past {@link RETRIM_BAND} from the ones it was cut at; once the view holds still,
     * exactly. An edge left uncut off screen is cut when the view brings an end of it on screen.
     *
     * ponytail: O(nodes + edges) a frame while a node is view-sized, a test per node and a look-up
     * per edge; an index of edges by node would make it O(edges of the nodes on screen).
     * @param scaled - Whether a node's scale changed this pass.
     */
    private retrimForNodeScales(scaled: boolean): void {
        const camera = this.graphContext.getScene().activeCamera;
        if (camera === null) {
            return;
        }

        const moved = this.recordView(camera.getViewMatrix().m) || scaled;

        // A wheel's notches come a few frames apart: the view counts as still only after it held
        // for STILL_PASSES passes, so a zoom by notches is not cut exactly between each two.
        this.stillPasses = moved ? 0 : this.stillPasses + 1;
        const moving = this.stillPasses < UpdateManager.STILL_PASSES;

        const planes = Frustum.GetPlanes(camera.getViewMatrix().multiply(camera.getProjectionMatrix()));
        const onScreen = this.nodesInFrustum(planes);

        const tolerance = moving ? UpdateManager.RETRIM_BAND : 0;
        let cut = 0;
        this.retrimPending = false;
        for (const edge of this.builtEdges()) {
            if (!onScreen.has(edge.srcNode) && !onScreen.has(edge.dstNode)) {
                continue;
            }

            const at = this.trimmedAt.get(edge);
            const ends = [edge.srcNode.drawnScale, edge.dstNode.drawnScale] as const;
            const drift =
                at === undefined ? Infinity : Math.max(Math.abs(ends[0] / at[0] - 1), Math.abs(ends[1] / at[1] - 1));
            if (drift <= tolerance) {
                // Within the band while moving: cut exactly once the view holds still.
                this.retrimPending ||= drift > 0;
                continue;
            }

            edge.invalidatePositionCache();
            // cut at its ends' outlines: a later resize of either measures it again (`Node.edgeEndsMeasured`)
            edge.srcNode.edgeEndsMeasured = true;
            edge.dstNode.edgeEndsMeasured = true;
            this.trimmedAt.set(edge, ends);
            cut++;
        }

        if (cut > 0) {
            this.statsManager.incrementCounter(UpdateManager.RETRIM_COUNTER, cut);
            this.forceEdgeWalk();
            this.updateEdges();
        }
    }

    /**
     * Keep the view matrix the last re-trim saw, and say whether it moved since.
     * @param view - The camera's view matrix, as its 16 numbers.
     * @returns Whether any of them changed.
     */
    private recordView(view: ArrayLike<number>): boolean {
        let moved = false;
        for (let i = 0; i < 16; i++) {
            if (this.lastView[i] !== Math.fround(view[i])) {
                moved = true;
                this.lastView[i] = view[i];
            }
        }

        return moved;
    }

    /**
     * The nodes whose meshes are inside a view's frustum.
     * @param planes - The frustum's planes.
     * @returns The nodes on screen.
     */
    private nodesInFrustum(planes: Plane[]): Set<Node> {
        const onScreen = new Set<Node>();
        for (const node of this.layoutManager.nodes) {
            if (node.isDrawnInFrustum(planes)) {
                onScreen.add(node);
            }
        }

        return onScreen;
    }

    /** The map frame the camera last turned to face, so a new map is faced once. */
    private facedFrame: LocationMapFrame | null = null;

    /** The nodes whose own style sets a size space other than "scene" (see {@link markViewSized}). */
    private readonly viewSized = new Set<Node>();

    /** Nodes that left {@link viewSized} since the last sizing pass, sized once more (back to 1). */
    private unsized = new Set<Node>();

    /** Whether a node joined or left {@link viewSized} since the last sizing pass. */
    private sizingDirty = false;

    /** The graph-wide size space the last sizing pass used. */
    private sizedDefault: NodeSizeSpace = "scene";

    /** Whether the last sizing pass changed a node's scale. */
    private sizingChanged = false;

    /** Whether node meshes may carry a view scale, so the next pass with none to size puts them back to 1. */
    private viewScaled = false;

    /** Whether a framing sized nodes for the camera it framed since the last pass sized them. */
    private sizedForFraming = false;

    /** The view matrix the last sizing pass sized at. */
    private readonly sizedView = new Float32Array(16);

    /** The projection the last sizing pass sized at: the ortho height in 2D, else the field of view. */
    private sizedProjection = Number.NaN;

    /**
     * Say whether a node's own style sets a size space that follows the view (`node.sizeSpace`
     * other than "scene"), so the frame loop sizes it without visiting every node.
     * @param node - The node.
     * @param on - Whether it does.
     * @internal
     */
    markViewSized(node: Node, on: boolean): void {
        if (on) {
            if (!this.viewSized.has(node)) {
                this.viewSized.add(node);
                this.unsized.delete(node);
                this.sizingDirty = true;
            }
        } else if (this.viewSized.delete(node)) {
            this.unsized.add(node);
            this.sizingDirty = true;
        }
    }

    /**
     * Forget a disposed node, so no sizing pass touches it.
     * @param node - The node.
     * @internal
     */
    viewSizedNodeDisposed(node: Node): void {
        this.viewSized.delete(node);
        this.unsized.delete(node);
    }

    /**
     * The graph-wide size space: `layoutBehavior.node.sizeSpace`, "scene" when unset.
     * @returns The size space.
     */
    private defaultSizeSpace(): NodeSizeSpace {
        return this.graphContext.getStyles().config.behavior.node.sizeSpace ?? "scene";
    }

    /**
     * Whether the node sizes are not yet fitted to the view: a node's size space or the graph-wide
     * one changed since the last sizing pass, or a node is view-sized and the view moved since, or
     * that pass still changed a scale.
     * @returns True while a sizing pass is owed.
     */
    private sizingPending(): boolean {
        if (this.sizingDirty || this.defaultSizeSpace() !== this.sizedDefault) {
            return true;
        }

        if (!this.viewScaled) {
            return false;
        }

        const camera = this.graphContext.getScene().activeCamera;
        if (this.sizingChanged || camera === null) {
            return this.sizingChanged;
        }

        const view = camera.getViewMatrix().m;
        return (
            projectionOf(camera) !== this.sizedProjection || this.sizedView.some((v, i) => v !== Math.fround(view[i]))
        );
    }

    /**
     * Put every node mesh back to scale 1.
     * @returns Whether any node's scale changed.
     */
    private resetNodeScales(): boolean {
        let changed = false;
        for (const node of this.layoutManager.nodes) {
            if (node.drawnScale !== 1) {
                node.drawnScale = 1;
                changed = true;
            }
        }

        return changed;
    }

    /**
     * What a sizing pass reads off the camera, and the view it was read at kept for `sizingPending`.
     * @param camera - The active camera.
     * @returns A point's view depth, the view's size, and the orbit pivot's depth (null when none).
     */
    private sizingFrame(camera: Camera): {
        depthOf: (p: Vector3) => number;
        sizeView: SizeView;
        zPivot: number | null;
    } {
        const view = camera.getViewMatrix().m;
        this.sizedView.set(view);
        this.sizedProjection = projectionOf(camera);
        const depthOf = (p: Vector3): number => p.x * view[2] + p.y * view[6] + p.z * view[10] + view[14];
        if (camera.mode === Camera.ORTHOGRAPHIC_CAMERA) {
            return {
                depthOf,
                sizeView: { orthoHeight: this.sizedProjection },
                zPivot: null,
            };
        }

        const orbit = this.camera.getActiveController();
        const zPivot = orbit instanceof OrbitCameraController ? depthOf(orbit.pivot.getAbsolutePosition()) : null;
        return { depthOf, sizeView: { fov: this.sizedProjection }, zPivot };
    }

    /**
     * Scale each node mesh for its size space (`node.sizeSpace`, else
     * `layoutBehavior.node.sizeSpace`): "pivot" by its view depth over the orbit pivot's, "screen"
     * by the view's height at its depth over the layout's `nodeScreenReference`. Only the nodes
     * whose style sets a size space are visited, or every node when the graph-wide one follows the
     * view. With none to size, and in XR, every node goes back to scale 1.
     *
     * ponytail: O(view-sized nodes) every frame while any is.
     * @param exact - Whether to set a scale that moved by any amount, not only by more than a ten-thousandth: a
     *     framing sizes nodes exactly for the camera it framed, so where it ends does not depend on where it began.
     * @returns Whether any node's scale changed, so the edges have to stop at the new surfaces.
     */
    private sizeNodesForView(exact = false): boolean {
        const scene = this.graphContext.getScene();
        const camera = scene.activeCamera;
        const fallback = this.defaultSizeSpace();
        const all = fallback !== "scene";
        // The graph-wide space just went back to "scene": every node it sized returns to 1.
        const leftAll = !all && this.sizedDefault !== "scene";
        const { unsized } = this;
        this.unsized = new Set();
        this.sizingDirty = false;
        this.sizedDefault = fallback;
        this.sizingChanged = false;

        if (camera === null || inXR(scene) || (!all && this.viewSized.size === 0)) {
            const changed = this.viewScaled && this.resetNodeScales();
            this.viewScaled = false;
            return changed;
        }

        const { depthOf, sizeView, zPivot } = this.sizingFrame(camera);
        const reference = this.layoutManager.layoutEngine?.nodeScreenReference ?? DEFAULT_NODE_SCREEN_REFERENCE;

        let changed = false;
        const size = (node: Node): void => {
            const space = node.sizeSpace ?? fallback;
            const scale = viewSizeScale(space, sizeView, depthOf(node.drawnWorldPosition), zPivot, reference);
            if (Math.abs(node.drawnScale - scale) > (exact ? 0 : 1e-4)) {
                node.drawnScale = scale;
                changed = true;
            }
        };
        for (const node of all ? this.layoutManager.nodes : this.viewSized) {
            size(node);
        }

        // A node whose style stopped following the view goes back to the graph-wide space's size,
        // and so does every node when the graph-wide space stopped following it.
        if (!all) {
            for (const node of leftAll ? this.layoutManager.nodes : unsized) {
                if (!this.viewSized.has(node)) {
                    size(node);
                }
            }
        }

        this.viewScaled = true;
        this.sizingChanged = changed;
        return changed;
    }

    /**
     * Say that a mesh was shown or hidden outside a pass, so the next frame re-reads what is drawn
     * instead of drawing the frozen list (see `settleActiveMeshFreeze`).
     */
    meshesShownOrHidden(): void {
        this.sceneChanged = true;
    }

    /**
     * The nodes whose mesh a consumer read (`Node.mesh`), with whether that mesh was shown at the last
     * frame: a consumer shows or hides it through no method of ours, and a frozen scene drew a hidden
     * one on (issue #9185).
     */
    private readonly heldMeshes = new Map<Node, boolean>();

    /**
     * A consumer read a node's mesh: from now on a frame that finds it shown or hidden since the last
     * one re-reads what is drawn.
     * @param node - The node.
     * @internal
     */
    holdsMesh(node: Node): void {
        this.heldMeshes.set(node, true);
        this.sceneChanged = true;
    }

    /**
     * The nodes whose mesh a consumer read ({@link UpdateManager.holdsMesh}): it can move them with no method of ours.
     * @returns They.
     * @internal
     */
    nodesWithHeldMeshes(): Iterable<Node> {
        return this.heldMeshes.keys();
    }

    /**
     * Before every render, a frame of the loop's or one drawn by hand: the loop's own pass does not
     * run for a frame drawn by hand, and a consumer's change asks for no frame. So a read mesh shown,
     * hidden or moved, or a camera moved while the list is frozen, thaws it here. A frozen list
     * recomputes no world matrix (`skipEvaluateActiveMeshes`), so a camera turned and drawn by hand
     * drew every billboard, an outline's ring among them, at the old camera's angle.
     *
     * ADDED ONCE, WITH THE SCENE, never on the way. The render loop reads a new newest before-render
     * observer as somebody waiting for a frame (`RenderManager.newestFrameObservers`), so one added
     * at the first freeze drew a frame on a graph that had come to rest, and changed the count of
     * frame callbacks a graph holds once it settles.
     * @param scene - The scene to watch.
     */
    private watchHandDrawnFrames(scene: Scene): void {
        this.watchingHeld = scene.onBeforeRenderObservable.add(() => {
            if (this.heldMeshesChanged()) {
                this.sceneChanged = true;
                this.thawActiveMeshes();
            } else if (this.activeMeshesFrozen && this.cameraMoved()) {
                // The camera alone: the next settle thaws again for it, and the nodes' table for picks still holds.
                this.cameraThawed = true;
                this.thawActiveMeshes(true);
            }
        });
    }

    /** What watches frames drawn by hand ({@link UpdateManager.watchHandDrawnFrames}). */
    private watchingHeld: Nullable<Observer<Scene>> = null;

    /**
     * Whether a read mesh was shown, hidden, moved, scaled or turned since the last frame, and
     * forget the nodes gone. A frozen scene neither recomputes a listed mesh's world matrix nor
     * uploads its instance's matrix (`settleActiveMeshFreeze`), so a consumer scaling the mesh it
     * read would not be drawn until something else thawed the scene. Whether its position,
     * scaling or rotation changed is Babylon's own dirty flags, a few reads per read mesh.
     * @returns True when one was.
     */
    private heldMeshesChanged(): boolean {
        let changed = false;
        for (const [node, shown] of this.heldMeshes) {
            if (node.isDisposed()) {
                this.heldMeshes.delete(node);
                continue;
            }

            const mesh = node.drawnPickMesh;
            const now = mesh !== null && mesh.isVisible && mesh.isEnabled();
            if (now !== shown) {
                this.heldMeshes.set(node, now);
                changed = true;
            } else if (mesh !== null && !mesh._isSynchronized()) {
                changed = true;
            }
        }

        return changed;
    }

    /**
     * A number that stays the same while no node moves, and changes at every thaw for anything but the camera: nothing
     * moved while it stands, so a table of the nodes made under it still holds (`useFrozenRows`).
     *
     * A CAMERA MOVE KEEPS IT. The table holds the nodes' places and sizes in the world, which a camera move leaves be,
     * and a pick turns the pointer into a ray through the camera of the moment. Ended by every camera move, a camera
     * drag's hover pick over 100,000 nodes on the "objects" path walked every node's mesh, about 45 ms a pointer move
     * on top of the frame (issue #11873).
     * @returns The number, or null since something other than the camera changed and the list has not frozen again.
     * @internal
     */
    frozenListEpoch(): number | null {
        return this.rowsStill && !this.sceneChanged ? this.rowsEpoch : null;
    }

    /**
     * Unfreeze Babylon's list of what is drawn now, for a draw made outside the frame loop.
     *
     * A frozen scene draws the list it cached, so a mesh built for a draw of its own -- a node
     * thumbnail, drawn by its own camera into a render target -- is not in it and comes out as
     * nothing. The next quiet frame freezes the list again (see `settleActiveMeshFreeze`).
     * @param cameraOnly - Only the camera moved: the nodes' table for picks still holds (`frozenListEpoch`).
     */
    thawActiveMeshes(cameraOnly = false): void {
        // Withdraws a freeze Babylon has not run yet; see `settleActiveMeshFreeze`.
        this.freezeRequest++;
        this.rowsStill &&= cameraOnly;

        if (this.activeMeshesFrozen) {
            clearActiveMarks([this.frozenSources, this.patchedHaloSources]);
            this.graphContext.getScene().unfreezeActiveMeshes();
            this.activeMeshesFrozen = false;
        }

        this.patchedHaloSources.clear();
        this.freezeLanded = false;

        for (const source of this.frozenSources) {
            source._unFreeze();
        }

        this.frozenSources.clear();
    }

    /**
     * Freeze the matrices of every drawn instance along with the list, once a freeze has landed.
     *
     * Babylon's freeze freezes only the meshes in the list, and the list holds a node's INSTANCE, not
     * the source mesh it is drawn from; the source keeps the matrices of its instances, so unfrozen, it
     * read and uploaded every instance's world matrix on every frame of a still graph: at 99,000 nodes
     * about 20 ms of a 48 ms frame (issue #10116). Everything that would change one of those matrices
     * thaws the list (`settleActiveMeshFreeze`), and the thaw unfreezes these sources with it.
     * @param scene - The scene.
     */
    private freezeInstanceSources(scene: Scene): void {
        const active = scene.getActiveMeshes();
        for (let i = 0; i < active.length; i++) {
            const mesh = active.data[i];
            const source = mesh.isAnInstance ? (mesh as InstancedMesh).sourceMesh : undefined;
            if (source !== undefined && !this.frozenSources.has(source)) {
                this.frozenSources.add(source);
                source._freeze();
            }
        }
    }

    /**
     * Make a node's built edges measure their ends again and place them on the next frame that places edges, after
     * its size or shape changed where it stands. Only its own edges: a support point, which pushes on the others,
     * still walks every edge (issue #9164).
     * @param node - The node.
     * @internal
     */
    placeEdgesOfNode(node: Node): void {
        if (node.index !== INVALID_INDEX) {
            this.graphContext.getEdgeRowLines?.()?.endChanged(node.index);
        }

        // Placed by the frame that next places edges (`placeTouchedEdges` keeps them while a load holds the draw).
        for (const edge of this.edgesAt(node.id)) {
            this.remeasureEdge(edge);
            this.edgesToPlace.push(edge);
            if (this.hasSupportPoint(edge)) {
                this.forceEdgeWalk();
            }
        }

        this.sceneChanged = true;
    }

    /**
     * Make the next frame visit every edge, whatever the nodes say.
     *
     * Called when something other than a position has changed what an edge should draw: a style
     * pass has repainted, or the dataset has been replaced. A repaint can change a node's SIZE,
     * which moves where its edges have to stop without moving the node at all.
     */
    forceEdgeWalk(): void {
        this.edgeWalkForced = true;
        this.sceneChanged = true;
    }

    /**
     * Whether the next pass frames the camera on the graph whatever else it finds: a framing was asked for
     * ({@link UpdateManager.enableZoomToFit}) and no paint holds it back. A framing taken before that pass is
     * replaced by it before any frame shows it.
     * @returns True when the next pass frames.
     * @internal
     */
    framesNextPass(): boolean {
        return this.forceZoomToFit && !this.paintIsOutstanding();
    }

    /**
     * Whether the touched halos explain the whole change in the scene's meshes since the last frame: as many were
     * built (halo instances and the sources built with them) as meshes came, and those shown and hidden moved
     * {@link shownMeshesChecksum} by what it moved.
     * @param added - How many more meshes the scene holds.
     * @param moved - What the checksum moved by, 32 bits.
     * @returns True when they do.
     */
    private onlyHalosChanged(added: number, moved: number): boolean {
        let built = 0;
        let sum = 0;
        for (const [mesh, { shownBefore, built: meshes }] of this.touchedHalos) {
            if (mesh.isDisposed()) {
                return false;
            }

            built += meshes;
            const shownAfter = shownMesh(mesh);
            if (shownAfter !== shownBefore) {
                const weight = meshWeight(mesh);
                sum = (sum + (shownAfter ? weight : -weight)) >>> 0;
            }
        }

        return built === added && sum === moved;
    }

    /**
     * Freeze or unfreeze Babylon's list of what is drawn, according to whether this frame changed
     * anything.
     *
     * WHAT FREEZING BUYS. Unfrozen, Babylon walks every mesh in the scene each frame to decide
     * what is visible, and then copies and uploads a world matrix for every instance whether or
     * not it moved -- at a hundred thousand nodes that is a walk of a hundred thousand meshes and
     * 6.4 MB of matrices, measured at 44.7 ms and about 12 ms a frame on a graph that is standing
     * perfectly still. Frozen, both are skipped.
     *
     * WHAT IT COSTS IF IT IS WRONG. A frozen scene draws the list it cached: a node that moves
     * appears stuck, one that is hidden stays on screen, one that is added never appears, and one
     * that the camera turns towards is missing because it was culled when the list was taken. So
     * everything that can change any of those has to say so, and this method trusts nothing it was
     * not told -- except movement, which it reads off the nodes themselves in `nodesMoved`, and
     * the camera, which it reads here. The frame is drawn AFTER this runs, so an unfreeze decided
     * here takes effect on the same frame that needed it.
     */
    private settleActiveMeshFreeze(): void {
        const scene = this.graphContext.getScene();

        // A MESH THAT APPEARED IS A CHANGE NOBODY TELLS US ABOUT. A tooltip, a label, a highlight
        // and an effect are all built on demand, by code that has no idea this manager exists, and
        // a frozen scene draws the list it cached -- so the new mesh is simply absent, or is drawn
        // in the wrong order because the cached render groups were sorted without it. That is not
        // hypothetical: it took `test/browser/label-drawn-over-edges.test.ts` red, with an edge
        // drawn over the tooltip it is meant to sit behind. Counting the scene's meshes is one
        // integer a frame and cannot miss one being made or disposed.
        const meshCount = scene.meshes.length;
        const structureChanged = meshCount !== this.lastMeshCount;
        const countBefore = this.lastMeshCount;

        this.lastMeshCount = meshCount;

        // NOR IS A MESH SHOWN OR HIDDEN. A consumer's own mesh in `graph.scene`, hidden with
        // `setEnabled(false)` or `isVisible = false` at rest, stayed in the frozen list and on
        // screen (issue #9923); one shown stayed missing. Babylon tells nobody about either, so
        // which meshes are shown is read here, as one checksum: a read per mesh, no allocation. Only when a mesh could
        // have been shown or hidden, though: every such write is counted where Babylon makes it (`sceneWrites`), so a
        // frame at rest asks no mesh (issue #10582).
        const writes = sceneWrites.count;
        const shown =
            structureChanged || writes !== this.lastSceneWrites ? shownMeshesChecksum(scene) : this.lastShownMeshes;
        this.lastSceneWrites = writes;
        const shownChanged = shown !== this.lastShownMeshes;
        const shownBefore = this.lastShownMeshes;

        this.lastShownMeshes = shown;
        const labelMeshes = takeBuiltLabelPlaneMeshes(scene);
        if (shownChanged) {
            // The frame on screen is no longer the finished one, whoever made the change. Label planes' meshes that
            // only draw labels the atlas drew, when they are the whole change, change the view alone.
            if (onlyMeshesChanged(labelMeshes, meshCount - countBefore, (shown - shownBefore) >>> 0)) {
                this.pending.viewChanged();
            } else {
                this.pending.changed();
            }
        }

        // A SELECTION ONLY SHOWS, HIDES OR BUILDS HALOS, and a thaw for that cost a click at 99,000 nodes about 200 ms:
        // the next frame evaluated every mesh and uploaded every instance's matrix, and the next quiet frame walked
        // them all again to freeze (issue #10128). When the halos are the only meshes that came or were shown or
        // hidden -- the count and the checksum moved by exactly theirs -- and nothing else changed, they are drawn
        // into the frozen list instead.
        const patched =
            this.touchedHalos.size > 0 &&
            !this.sceneChanged &&
            this.freezeLanded &&
            this.onlyHalosChanged(meshCount - countBefore, (shown - shownBefore) >>> 0) &&
            !this.cameraMoved() &&
            drawHalosIntoFrozenList(scene, this.touchedHalos.keys(), this.frozenSources, this.patchedHaloSources);
        const halosTouched = this.touchedHalos.size > 0;
        this.touchedHalos.clear();

        const rowsChanged =
            this.sceneChanged || halosTouched || structureChanged || shownChanged || this.rowsSizedForView;
        const { cameraThawed } = this;
        const changed = !patched && (rowsChanged || cameraThawed || this.cameraMoved());

        this.sceneChanged = false;
        this.cameraThawed = false;
        this.rowsSizedForView = false;

        if (changed) {
            this.thawActiveMeshes(!rowsChanged);
            return;
        }

        if (!this.activeMeshesFrozen) {
            // A NEW RENDER ID FIRST. Freezing walks the scene and registers every instance in the
            // list of visible instances kept under the CURRENT render id. Between frames that id is
            // still the last frame's, whose list already holds every instance, so without this each
            // instance is listed twice and every frozen frame draws it twice -- invisible on an
            // opaque node, a doubled blend on a translucent one. Babylon bumps the id the same way
            // before it evaluates the scene outside a render (`Scene._checkIsReady`).
            scene.incrementRenderId();
            this.freezeRequest++;

            // FROZEN HERE AND NOW, NOT WHEN BABYLON CALLS THE SCENE READY. Babylon's own
            // `freezeActiveMeshes` waits in `executeWhenReady`, whose readiness question asks every
            // mesh's material about every sub-mesh: 64 to 83 ms at 10,000 labeled nodes and 88 to 120 ms
            // at 100,000, paid on the first still frame after every hover, click, drag and camera move,
            // often just where the next input lands (issue #10300). Nothing about a freeze needs the
            // answer: a mesh whose shader is still compiling stays in the list, and a frozen mesh asks
            // its material again on every frame until it is ready (`Mesh.render`), exactly as an
            // unfrozen one does. Freezing at once also means a freeze can no longer land late, after a
            // change it should have seen (test/browser/a-late-freeze-does-not-hide-a-rebuilt-mesh.test.ts).
            //
            // AND NO WORLD MATRIX IS RECOMPUTED WHILE FROZEN (`skipEvaluateActiveMeshes`). Babylon otherwise still
            // recomputes every listed mesh's world matrix each frame, about 15 ms a frame at 99,000 nodes, for a list
            // that is only frozen while nothing moves: whatever moves thaws it first (issue #10116).
            if (freezeActiveMeshesNow(scene)) {
                this.activeMeshesFrozen = true;
                this.freezeInstanceSources(scene);
                this.freezeLanded = true;
                if (!this.rowsStill) {
                    this.rowsStill = true;
                    this.rowsEpoch = this.freezeRequest;
                }
            }
        }
    }

    /** The `layoutBehavior.edge.arrowMinPixels` and camera matrices edges were last laid at; see `followArrowFloor`. */
    private arrowFloorAt: [number | undefined, number, number] = [undefined, -1, -1];

    /**
     * Keep arrowheads at least `layoutBehavior.edge.arrowMinPixels` long on screen (`Edge.capScaleAt`): every edge
     * is laid again on a frame the option or the camera's view or projection changed while it is set. On
     * "batched", setting or clearing it moves the headed edges between the row table, whose heads the camera does
     * not size, and `Edge`s, which place their heads for it.
     *
     * ponytail: every built edge is laid again on each such frame, capped or not; keep a list of capped edges if a
     * large graph's zoom stutters with the option set.
     */
    private followArrowFloor(): void {
        const camera = this.graphContext.getScene().activeCamera;
        const pixels = this.graphContext.getStyles().config.behavior.edge.arrowMinPixels;
        const before = this.arrowFloorAt;
        const now: [number | undefined, number, number] = [
            pixels,
            camera?.getViewMatrix().updateFlag ?? -1,
            camera?.getProjectionMatrix().updateFlag ?? -1,
        ];
        this.arrowFloorAt = now;
        const switched = (before[0] === undefined) !== (pixels === undefined);
        if (before[0] === pixels && (pixels === undefined || (before[1] === now[1] && before[2] === now[2]))) {
            return;
        }

        if (switched && (this.graphContext.getNodeBatches?.() ?? null) !== null) {
            for (const edge of this.builtEdges()) {
                edge.updateStyle();
            }

            if (pixels !== undefined) {
                for (const row of this.graphContext.getEdgeRowLines?.()?.headRows() ?? []) {
                    this.buildRowEdge(row);
                }
            }

            this.meshesAdded();
        }

        this.pending.changed();
        this.relayEveryEdge();
    }

    /** The camera's matrices when screen-width borders were last checked; see `refreshScreenBorders`. */
    private screenBorderCamera: [number, number] | null = null;

    /**
     * Keep every border drawn in screen pixels (`border.screenWidth`) at its width on screen: on a
     * frame the camera's view or projection changed, each such node rebuilds its ring if the zoom
     * moved its width. A node with no such border answers at once.
     */
    private refreshScreenBorders(): void {
        const camera = this.graphContext.getScene().activeCamera;
        if (!camera) {
            return;
        }

        const now: [number, number] = [camera.getViewMatrix().updateFlag, camera.getProjectionMatrix().updateFlag];
        const before = this.screenBorderCamera;
        this.screenBorderCamera = now;
        if (before?.[0] === now[0] && before[1] === now[1]) {
            return;
        }

        const resized = new Set<Node>();
        // A border keeps a row on the object path, so a batched row has none to resize.
        for (const node of this.roster() ?? dataManagerInternals.builtNodes(this.dataManager)) {
            if (node.refreshScreenBorder()) {
                resized.add(node);
            }
        }

        if (resized.size === 0) {
            return;
        }

        this.rowsSizedForView = true;
        // An edge ends at its node's border, so a ring rebuilt wider or narrower moves the edge's
        // ends (#3532). Only the edges of the nodes whose ring changed, and only on a zoom that
        // crossed one of the ring's 1/16-doubling steps.
        // By id: reading an end's `Node` would build one for a row drawn with none.
        const ids = new Set([...resized].map((node) => node.id));
        for (const edge of this.builtEdges()) {
            if (ids.has(edge.srcId) || ids.has(edge.dstId)) {
                edge.invalidatePositionCache();
            }
        }

        // ...and the curves drawn with no `Edge` on them are cut again at the new ring (`EdgeRowLines.endChanged`)
        const lines = this.graphContext.getEdgeRowLines?.() ?? null;
        for (const node of resized) {
            if (node.index !== INVALID_INDEX) {
                lines?.endChanged(node.index);
            }
        }

        this.forceEdgeWalk();
        this.updateEdges();
    }

    /**
     * Whether the camera is looking at something other than what it looked at last frame.
     *
     * Read rather than signaled, because a camera is moved by a reader's mouse, by an animation,
     * by zoom-to-fit and by the XR rig, and a frozen scene keeps whatever was inside the frustum
     * when it froze. Six numbers cover the orbit camera the element uses and the free cameras.
     * @returns True when the view has changed.
     */
    private cameraMoved(): boolean {
        const camera = this.graphContext.getScene().activeCamera;

        if (!camera) {
            return true;
        }

        // ASKED OF THE MATRICES, NOT OF THE CAMERA'S FIELDS. Which fields describe a camera
        // depends on which camera it is -- an arc-rotate camera has an angle, a radius and a
        // target, a universal camera has a position and a rotation -- and the element uses more
        // than one. Reading the wrong fields does not fail loudly: it reports a still camera
        // while the reader is orbiting, and a frozen scene then draws the list it cached. Babylon
        // rebuilds both matrices whenever the camera changes, so their 32 values answer for every
        // camera there is, and for a zoom as well as a turn.
        //
        // THE VALUES, NOT THE MATRICES' `updateFlag`. A matrix rebuilt to the same values bumps its
        // flag: reading the camera through `getCameraState()` recomputes its world matrix and does
        // exactly that, so a consumer polling the camera thawed a still scene, about 110 ms on the
        // next input at 10,000 labeled nodes (issue #10300).
        const moved = matricesMoved(camera, this.lastCameraValues) || this.lastCamera !== camera;
        this.lastCamera = camera;
        return moved;
    }

    /**
     * Whether the camera is going to be framed on the graph this frame.
     *
     * Asked twice per frame -- once before the graph is measured, to decide whether to take the
     * measurement at all and whether to take it from freshly computed world matrices, and once
     * when the framing is applied -- so it reads state and changes none.
     * @returns True when this frame will re-frame the camera, given a box to frame.
     */
    private willZoomToFit(): boolean {
        if (!this.needsZoomToFit && !this.forceZoomToFit) {
            return false;
        }

        // Somebody asked. See `enableZoomToFit`: the cadence below paces the element's own
        // periodic re-framing and has no opinion worth having about a request.
        //
        // But not while a style pass is on its way. A request is answered ONCE, and a pass can
        // change a node's size -- the box being framed. A graph loaded with its algorithms asks
        // for its final framing on the pass after the layout settles, while the run's own size
        // layer may still be painting; answered then, the camera frames every node at its
        // unstyled size, the sizes land a few frames later, and nothing frames them. Whether the
        // pass had finished first depended on how fast the machine was, so the same story drew
        // two pictures. The pass is waited for here, and `syncStyles` applies what it painted at
        // the top of the pass that then frames it -- all of it, which on a slow frame takes more
        // than one pass: the paint is applied in batches within a frame budget, and a framing
        // answered between two batches measured the nodes of the later ones at their old size
        // (issue #3479).
        if (this.forceZoomToFit) {
            return !this.paintIsOutstanding();
        }

        // Check if we should zoom:
        // 1. Wait for minimum steps on first zoom
        // 2. Zoom every N steps during layout (based on zoomStepInterval)
        // 3. Zoom when layout settles
        const isSettled = this.layoutManager.layoutEngine?.isSettled ?? false;

        // The framing taken once the layout has arrived is the LAST one -- it stops the following
        // -- so it waits for a style pass on its way, as a request does. After the first load
        // nothing forces a framing at settlement, so a later load or layout change ended on this
        // one, taken with the nodes at their unstyled sizes whenever its size layer was still
        // painting (issue #3378). A framing while the layout moves is followed by another and
        // does not wait.
        if (isSettled && this.paintIsOutstanding()) {
            return false;
        }

        const { zoomStepInterval } = this.graphContext.getStyles().config.behavior.layout;
        const shouldZoomPeriodically =
            this.layoutStepCount > 0 && this.layoutStepCount >= this.lastZoomStep + zoomStepInterval;
        const justSettled = isSettled && !this.wasSettled && this.layoutStepCount > 0;

        if (
            !this.hasZoomedToFit &&
            this.layoutManager.running &&
            this.layoutStepCount < this.minLayoutStepsBeforeZoom
        ) {
            // First zoom - wait for minimum steps
            return false;
        }

        if (!this.layoutManager.running && !this.hasZoomedToFit && this.layoutStepCount === 0) {
            // Layout not running and no steps taken - allow immediate zoom
            return true;
        }

        // Otherwise only on the periodic beat, or on the step the layout arrived on
        return shouldZoomPeriodically || justSettled;
    }

    /**
     * Whether a style pass has been asked for and has not announced what it painted yet, or a
     * change is still on its way through the derivation lane to the pass that will paint it.
     * @returns True while the session's style stack is painting or about to.
     */
    private styleIsPainting(): boolean {
        return this.graphContext.getStylePainter?.()?.isPainting === true || this.deriving();
    }

    /**
     * Whether paint can still change the box a framing measures: a style pass on its way, paint
     * that has arrived and is not applied to every element yet (`syncStyles` applies it in batches),
     * or a node shader still loading or compiling. A shader drawn in place of its node (`replace`) swaps
     * the node's mesh for a proxy of another size once it is ready, after its paint was applied;
     * framed before that, the camera fitted the node's unshaded mesh and nothing framed the swap,
     * so whether the shader compiled first decided the zoom (issue #6284). Only node shaders count
     * (kind `node-shader`): a material's shader variant arriving draws a mesh that was skipped but
     * never changes its size, so it holds the final picture, not the framing.
     * @returns True while some element is still to be drawn with paint it does not have yet.
     */
    private paintIsOutstanding(): boolean {
        return (
            this.graphContext.getStylePainter?.()?.hasPending === true ||
            this.styleIsPainting() ||
            this.pending.isPending("node-shader")
        );
    }

    /**
     * Grow a framing box by the whole map, and face a map seen for the first time.
     * @param box - The box around the nodes.
     * @param frame - The map the layout draws on.
     * @returns The box grown by the map: a globe as the whole sphere, the flat map as its whole box.
     */
    private frameMap(box: FramingBox, frame: LocationMapFrame): { min: Vector3; max: Vector3 } {
        let { min, max } = box;
        for (const corner of mapCorners(frame)) {
            min = Vector3.Minimize(min, corner);
            max = Vector3.Maximize(max, corner);
        }

        const orbit = this.camera.getActiveController();
        if (frame !== this.facedFrame && frame.dimensions === 3 && orbit instanceof OrbitCameraController) {
            // A globe is faced straight on. A flat map in 3D is seen from the south at a slant,
            // so its edges read as arcs above it: straight down, an arc looks like a line.
            orbit.pivot.rotationQuaternion = frame.surface === "flat" ? FLAT_MAP_TILT.clone() : Quaternion.Identity();
        }

        this.facedFrame = frame;
        return { min, max };
    }

    /**
     * Frame the camera on a box {@link UpdateManager.willZoomToFit} has already approved.
     * @param box - The box to frame, or undefined when there is nothing to frame.
     */
    private applyZoomToFit(box: FramingBox | undefined): void {
        if (!box) {
            // Nothing to frame yet, so an outstanding request keeps waiting rather than being
            // spent on a graph with no visible nodes in it. It is still waiting for nodes and not
            // for the camera, which is what stops an empty graph reading as a moving one.
            this.framingHasNothingToFrame = true;
            return;
        }

        const isSettled = this.layoutManager.layoutEngine?.isSettled ?? false;

        // Update settled state for next frame
        this.wasSettled = isSettled;

        // On a map the map is framed too, and a new map is faced: seen from behind it is a mirror.
        const engine = this.layoutManager.layoutEngine as { geoFrame?: LocationMapFrame | null } | undefined;
        const frame = engine?.geoFrame ?? null;
        const { min: boundingBoxMin, max: boundingBoxMax } = frame === null ? box : this.frameMap(box, frame);

        const size = boundingBoxMax.subtract(boundingBoxMin);
        const active = this.camera.getActiveController();
        // A globe is framed as the sphere it is, filling the view, not as the box around its nodes
        // and the arcs above it, which drew the earth half the size.
        const sphere = frame?.surface === "globe" && active instanceof OrbitCameraController ? frame.radius : null;

        if (sphere === null && size.length() <= this.config.minBoundingBoxSize) {
            // A box too small to frame is the empty-graph case again: the request stays, and it is
            // waiting for a graph rather than for the camera.
            this.framingHasNothingToFrame = true;
            return;
        }

        let framed = box;
        if (sphere !== null && active instanceof OrbitCameraController) {
            this.frameGlobe(active, box, sphere, frame?.surface === "globe" && frame.world);
        } else {
            // A layout still moving is framed again on a later frame, the element's own first fit of it included;
            // only a consumer's zoomToFit(), or the fit it settles on, centers over every node (issue #10154).
            const moving = this.layoutManager.running && !isSettled && this.needsZoomToFit && !this.explicitZoomToFit;
            framed = this.frameBox(box, frame, moving);
        }

        this.hasZoomedToFit = true;
        this.fitRead = this.fitInputs();
        this.fittedBox = { min: framed.min, max: framed.max };
        this.lastFramed = framed;
        this.fitLabelPasses = this.labelPasses();
        // A fit owed because the box moved is a refit of the same request; any other fit starts a new request.
        if (!this.fitExtentMoved) {
            this.lastRefitMove = Infinity;
        }
        this.fitExtentMoved = false;
        this.repaintedSinceFit = false;
        this.forceZoomToFit = false;
        this.explicitZoomToFit = false;
        this.framingHasNothingToFrame = false;
        this.lastZoomStep = this.layoutStepCount;

        // Only clear needsZoomToFit if layout is settled
        if (isSettled) {
            this.needsZoomToFit = false;
        }

        // Emit zoom complete event
        this.eventManager.emit("zoom-to-fit-complete", {
            boundingBoxMin,
            boundingBoxMax,
        });
    }

    /**
     * Frame a globe on its data, the data's center already turned to face the camera, and never
     * farther out than the whole sphere: data smaller than the earth (a city's transit) fills the
     * view, and data that spans it (the world's airports) shows the whole globe. Framed as the whole
     * sphere, a city was a speck a reader had to zoom a long way into to find.
     * @param orbit - The orbit camera.
     * @param box - The box around the nodes.
     * @param radius - The globe's radius.
     * @param world - Whether the whole globe is the subject (world data or `extent: "world"`).
     */
    private frameGlobe(orbit: OrbitCameraController, box: FramingBox, radius: number, world: boolean): void {
        // Where the bare sphere just fits: data that needs the camera as far out as that spans the earth.
        orbit.zoomToSphere(Vector3.Zero(), radius);
        const whole = orbit.cameraDistance;
        if (!world) {
            this.frameBox(box, null);
        }
        if (world || orbit.cameraDistance + orbit.pivot.position.length() >= whole) {
            orbit.zoomToSphere(Vector3.Zero(), radius * GLOBE_FRAMING);
        } else {
            orbit.slidePivotNear(Vector3.Zero());
        }
    }

    /**
     * Frame the camera on a box, and again on the box remeasured while it changes: a label sized on
     * screen (`sizeMode: "screen"`) takes room in the scene that depends on the camera, and the box
     * measured it at the size the last frame's camera gave it -- its first, unfitted size, or the size
     * for a camera since replaced -- so which frames had run decided the framing (issue #3106). Each
     * round sizes those labels for the camera just framed and measures again; the room a label takes
     * is a small share of the view, so the rounds close in on the one framing whose labels are sized
     * for its own camera, wherever they started.
     *
     * Labels moved off their nodes (`labels.avoidNodesAndEdges`) are placed the same way, for the
     * camera each round framed, before the box is measured again. Left to the pass before the next
     * frame, the fit measured the labels wherever the last pass had put them -- over their nodes, or
     * placed for a camera since replaced -- and only a refit after that pass framed them where they
     * went. Whether that refit landed before the picture was called final depended on timing: with
     * every node on one point, the same graph was framed with its labels over the nodes in one
     * capture and around them in the next, about 60 CSS pixels apart (issue #8250). The fit now ends
     * on labels placed for the camera it framed, so its answer depends on the graph alone.
     * @param box - The box measured this frame.
     * @param frame - The map the layout draws on, or null.
     * @param moving - Whether the layout is moving and will be framed again on a later frame.
     * @returns The box the camera was last framed on.
     */
    private frameBox(box: FramingBox, frame: LocationMapFrame | null, moving = false): FramingBox {
        const scene = this.graphContext.getScene();
        const fits = screenFitFrames.callbacksOf(scene);
        const declutter: unknown = (scene.metadata as GraphSceneMetadata | null)?.labelDeclutter;
        /**
         * Frame the camera on a box and size and place for that camera what is sized or placed for the view.
         * @param target - The box.
         * @returns Whether anything was sized or placed again, so the box may have moved.
         */
        const frameOn = (target: FramingBox): boolean => {
            const { min, max } = frame === null ? target : this.frameMap(target, frame);
            this.camera.zoomToBoundingBox(min, max, target.spots, moving, target.points);
            for (const fit of fits) {
                fit();
            }

            const placed =
                declutter instanceof LabelDeclutter && scene.activeCamera !== null
                    ? declutter.placeForFraming(scene.activeCamera)
                    : false;
            // A node sized on screen (`node.sizeSpace`) takes room in the scene that depends on the camera, as such a
            // label does: measured at the size the last frame's camera gave it, the fit ended wherever the frames
            // that ran before it had left the sizes, and the same graph was framed a few millionths apart.
            const resized = this.sizeNodesForView(true);
            this.sizedForFraming ||= resized;
            return fits.size > 0 || placed || resized;
        };

        let current = box;
        let lastStep = Infinity;
        for (let round = 0; ; round++) {
            if (!frameOn(current) || round === MAX_LABEL_FIT_ROUNDS) {
                return current;
            }

            const next = this.measure();
            if (next === undefined || sameBox(next, current)) {
                return current;
            }

            // Rounds that close in move the box less each time. One that moves it as far as the last or farther
            // has no framing to close in on -- content sized for the view that takes more of it than the fit
            // leaves -- and following it ran the camera out by a fixed ratio a round (issue #10677). Such a fit
            // frames the box it was asked to, as a graph with nothing sized for the view would be. A step under a
            // millionth of the box is the float32 view matrix the sizes come from, not a framing moving away: the
            // rounds have closed in on one, and the camera stays on it.
            const step = boxMove(next, current);
            if (step >= lastStep) {
                if (step > Vector3.Distance(current.min, current.max) * 1e-6) {
                    frameOn(box);
                    return box;
                }

                return current;
            }

            lastStep = step;
            current = next;
        }
    }

    /**
     * What a fit reads besides the graph, as one comparable value; see {@link UpdateManager.fitRead}.
     * @returns The view insets, the fit insets and bounds, and the canvas's CSS and render sizes.
     */
    private fitInputs(): string {
        const engine = this.graphContext.getScene().getEngine();
        const canvas = engine.getRenderingCanvas();
        const { fitInsets, fitBounds } = this.graphContext.getStyles().config.behavior.camera;
        return JSON.stringify([
            this.camera.getActiveController()?.viewInsets ?? null,
            fitInsets,
            fitBounds,
            this.framing ?? null,
            canvas?.clientWidth,
            canvas?.clientHeight,
            engine.getRenderWidth(),
            engine.getRenderHeight(),
        ]);
    }

    /**
     * Whether an input the last fit read has changed since it landed, before its picture was final.
     * @returns True when the fit is owed again.
     */
    private fitIsStale(): boolean {
        return this.fitRead !== null && (this.fitExtentMoved || this.fitRead !== this.fitInputs());
    }

    /**
     * Update statistics
     */
    private updateStatistics(): void {
        // What the store holds, so the stats panel and `statistics()` give one number.
        const { nodes, edges } = this.dataManager.heldCounts();
        this.statsManager.updateCounts(nodes, edges);

        // Update mesh cache stats
        const meshCache = this.graphContext.getMeshCache();
        this.statsManager.updateCacheStats(meshCache.hits, meshCache.misses);
    }

    /**
     * Check if zoom to fit has been completed
     * @returns True if zoom to fit has completed at least once
     */
    get zoomToFitCompleted(): boolean {
        return this.hasZoomedToFit;
    }

    /**
     * Update configuration
     * @param config - Partial configuration to merge
     */
    updateConfig(config: Partial<UpdateManagerConfig>): void {
        Object.assign(this.config, config);
    }
}

/**
 * The plain average of a selection's positions: the point the camera pivots on.
 * @param nodes - The selected nodes, at least one.
 * @returns Their center, in world space.
 */
/** What a "every drawn mesh is ready" answer holds for; see `UpdateManager.drawnMeshesAreReady`. */
interface ReadyKey {
    content: number;
    meshes: number;
    layers: number;
}

/**
 * Whether a kept readiness answer holds for the scene as it is now.
 * @param kept - The kept answer's key, or null.
 * @param now - The scene now.
 * @returns True when both name the same content, mesh count and effect layers.
 */
function sameReadyKey(kept: ReadyKey | null, now: ReadyKey): boolean {
    return kept !== null && kept.content === now.content && kept.meshes === now.meshes && kept.layers === now.layers;
}

/**
 * A checksum of which of the scene's meshes are shown (enabled and visible): it changes when any one
 * mesh is shown or hidden. Each shown mesh adds its `uniqueId` scrambled by a multiplicative hash,
 * so two changes in one frame cancel only by a 1-in-2^32 chance.
 * @param scene - The scene.
 * @returns The checksum.
 */
function shownMeshesChecksum(scene: Scene): number {
    const { meshes } = scene;
    let sum = 0;
    for (let i = 0; i < meshes.length; i++) {
        const mesh = meshes[i];
        if (shownMesh(mesh)) {
            // Wrapped to 32 bits, so the sum never loses precision however many meshes there are.
            sum = (sum + meshWeight(mesh)) >>> 0;
        }
    }

    return sum;
}

/**
 * Whether some meshes just built explain the whole change in a scene's meshes since the last frame: as many came, and
 * those shown moved {@link shownMeshesChecksum} by what it moved.
 * @param built - The meshes built.
 * @param added - How many more meshes the scene holds.
 * @param moved - What the checksum moved by, 32 bits.
 * @returns True when they do.
 */
function onlyMeshesChanged(built: readonly AbstractMesh[], added: number, moved: number): boolean {
    if (built.length === 0 || built.length !== added) {
        return false;
    }
    let sum = 0;
    for (const mesh of built) {
        if (mesh.isDisposed()) {
            return false;
        }
        if (shownMesh(mesh)) {
            sum = (sum + meshWeight(mesh)) >>> 0;
        }
    }
    return sum === moved;
}

/**
 * Whether a mesh is shown, as {@link shownMeshesChecksum} counts it.
 * @param mesh - The mesh.
 * @returns True when it is.
 */
function shownMesh(mesh: AbstractMesh): boolean {
    return mesh.isVisible && mesh.isEnabled();
}

/**
 * What a shown mesh adds to {@link shownMeshesChecksum}.
 * @param mesh - The mesh.
 * @returns Its weight, 32 bits.
 */
function meshWeight(mesh: AbstractMesh): number {
    return Math.imul(mesh.uniqueId, 0x9e3779b1) >>> 0;
}

/** The parts of Babylon's scene that {@link freezeActiveMeshesNow} sets as `Scene.freezeActiveMeshes` does. */
interface FreezeInternals {
    _frustumPlanes: Plane[] | undefined;
    _activeMeshesFrozen: boolean;
    _activeMeshesFrozenButKeepClipping: boolean;
    _skipEvaluateActiveMeshesCompletely: boolean;
    _evaluateActiveMeshes(): void;
}

/**
 * Freeze the list of what is drawn as `scene.freezeActiveMeshes(true)` does, at once rather than inside
 * `executeWhenReady`: the same evaluation, flags and per-mesh freeze as Babylon 9's own, without its readiness walk
 * over every mesh (see `settleActiveMeshFreeze`).
 * @param scene - The scene.
 * @returns False, freezing nothing, when there is no camera to freeze for or a frame graph draws the scene.
 */
function freezeActiveMeshesNow(scene: Scene): boolean {
    if (!scene.activeCamera || scene.frameGraph) {
        return false;
    }

    const internals = scene as unknown as FreezeInternals;
    if (!internals._frustumPlanes) {
        scene.updateTransformMatrix();
    }

    internals._evaluateActiveMeshes();
    internals._activeMeshesFrozen = true;
    internals._activeMeshesFrozenButKeepClipping = false;
    internals._skipEvaluateActiveMeshesCompletely = true;
    const active = scene.getActiveMeshes();
    for (let i = 0; i < active.length; i++) {
        active.data[i]._freeze();
    }

    return true;
}

/**
 * Clear Babylon's mark that a source mesh is already dispatched to be drawn (`_isActive`) on the sources of the
 * instances a frozen list draws, ahead of `Scene.unfreezeActiveMeshes`, which clears it only on the meshes
 * `scene.meshes` holds.
 *
 * A FREEZE EVALUATES OUTSIDE A FRAME, and its evaluation marks the source of each instance it lists; only that
 * source's own draw clears the mark, and while the mark stands Babylon lists the source's instances on every frame and
 * never dispatches the source. A thaw before that draw leaves the mark to Babylon's unfreeze, which walks
 * `scene.meshes`; a teardown that disposes many meshes sets that list aside while it runs, and empties the list of
 * what is drawn (`disposeReleased`, `handOverTogether`). A node removed inside one thaws the frozen list (its label
 * leaves the atlas), the unfreeze clears nothing, and the source stays marked for good: a selected node's halo
 * vanished after a collapse that removed its neighbors, whenever the graph had come to rest before it (#10662).
 * @param sourceSets - The sources the freeze listed instances of, and the halo sources drawn into it by hand.
 */
function clearActiveMarks(sourceSets: readonly Iterable<Mesh>[]): void {
    for (const sources of sourceSets) {
        for (const source of sources) {
            source._internalAbstractMeshDataInfo._isActive = false;
        }
    }
}

/** The parts of Babylon's evaluation of what is drawn that {@link drawHalosIntoFrozenList} repeats for a few meshes. */
interface FrozenListInternals {
    _activeMesh(sourceMesh: AbstractMesh, mesh: AbstractMesh): void;
}

/** A source mesh's guard against being pre-activated twice in one render (`Mesh._preActivate`). */
interface PreActivated {
    _internalMeshDataInfo: { _preActivateId: number };
}

/**
 * Draw some halo instances into a frozen list of what is drawn as Babylon's own evaluation would have, without the
 * walk of every mesh that a thaw costs: each halo's world matrix is computed, and each of their source meshes lists
 * again the instances it draws, from its own few instances (one per node ever selected), and is dispatched to its
 * rendering group if the frozen list had none of its instances. The source is left unfrozen, so the matrices of
 * its instances are uploaded each frame, which a frozen one skipped when their count stayed the same: halos only.
 *
 * Mirrors `Scene._evaluateActiveMeshes` in Babylon 9: `_preActivate` clears a source's list of visible instances,
 * `_registerInstanceForRenderId` adds one, and `_activeMesh` dispatches a source's sub-meshes. A frozen scene draws
 * the rendering groups and each source's list as they stand.
 * @param scene - The scene, frozen.
 * @param meshes - The halos shown, hidden or built.
 * @param frozenSources - The sources whose instance matrices the freeze froze; a halo source leaves it.
 * @param patched - The halo sources in the frozen list that were drawn in this way, which each one drawn joins.
 * @returns False, changing nothing, when one of them is not a halo instance this can draw, or the last halo of a
 *   source in the list was hidden: the caller thaws.
 */
function drawHalosIntoFrozenList(
    scene: Scene,
    meshes: Iterable<AbstractMesh>,
    frozenSources: Set<Mesh>,
    patched: Set<Mesh>,
): boolean {
    const sources = new Set<Mesh>();
    for (const mesh of meshes) {
        if (!mesh.isAnInstance || mesh.isDisposed()) {
            return false;
        }

        const source = (mesh as InstancedMesh).sourceMesh;
        if (source.isDisposed() || source.subMeshes.length === 0 || source.hasLODLevels) {
            return false;
        }

        sources.add(source);
    }

    // A SOURCE LEFT WITH NO HALO SHOWN CANNOT STAY IN THE LIST. Babylon's own evaluation never lists a source with no
    // visible instance; listed with none, its instance color buffer still sends it down the instanced draw, which
    // with no instance to count draws one, from the matrix its buffer last held: the halo of the node just
    // deselected stayed on screen (#11208). Nothing takes a source out of a frozen list but a thaw, so the caller thaws.
    for (const source of sources) {
        if (
            (frozenSources.has(source) || patched.has(source)) &&
            !source.instances.some((instance) => shownMesh(instance))
        ) {
            return false;
        }
    }

    const renderId = scene.getRenderId();
    for (const source of sources) {
        // Whether the frozen list already holds the source: the freeze listed one of its instances, or an earlier
        // halo drawn this way dispatched it. Its `_isActive` mark cannot say: each frozen frame's draw clears it, so
        // a second dispatch would list the source twice and draw every one of its halos twice (#10734).
        const listed = frozenSources.delete(source) || patched.has(source);
        source._unFreeze();
        const drawn = listShownInstances(source, renderId);
        if (drawn !== null && !listed) {
            const info = source._internalAbstractMeshDataInfo;
            info._isActive = true;
            info._onlyForInstances = true;
            (scene as unknown as FrozenListInternals)._activeMesh(drawn, source);
        }

        if (listed || drawn !== null) {
            patched.add(source);
        }
    }

    return true;
}

/**
 * List again the instances a source mesh draws under a render id, as `Scene._evaluateActiveMeshes` does: its list of
 * visible instances cleared, then each shown instance's world matrix computed and the instance registered.
 * @param source - The source mesh.
 * @param renderId - The render id.
 * @returns The last instance listed, or null when none is shown.
 */
function listShownInstances(source: Mesh, renderId: number): InstancedMesh | null {
    (source as unknown as PreActivated)._internalMeshDataInfo._preActivateId = -1;
    source._preActivate();
    let drawn: InstancedMesh | null = null;
    for (const instance of source.instances) {
        if (shownMesh(instance)) {
            instance.computeWorldMatrix(true);
            source._registerInstanceForRenderId(instance, renderId);
            drawn = instance;
        }
    }

    return drawn;
}

function selectionCenter(nodes: readonly SelectedPlace[]): Vector3 {
    const center = nodes[0].drawnPosition.clone();
    for (const node of nodes.slice(1)) {
        center.addInPlace(node.drawnPosition);
    }

    return center.scaleInPlace(1 / nodes.length);
}

/**
 * Whether a selection, in any order, is the one held.
 * @param nodes - The selection.
 * @param held - The held selection's `selectionKey`, or null.
 * @returns True when they hold the same nodes.
 */
function isHeld(nodes: readonly SelectedPlace[], held: string | null): boolean {
    const ids = new Set(held?.split("\u0000"));
    return ids.size === nodes.length && nodes.every((node) => ids.has(String(node.id)));
}

/**
 * A selection as text, to tell one selection from another.
 * @param nodes - The selected nodes.
 * @returns Their ids, joined.
 */
function selectionKey(nodes: readonly SelectedPlace[]): string {
    return nodes.map((node) => String(node.id)).join("\u0000");
}

/**
 * Whether a camera's view or projection matrix values differ from those recorded, recording the new ones.
 * @param camera - The camera.
 * @param last - Its view then projection matrix values when last read; updated in place.
 * @returns True when any value changed.
 */
function matricesMoved(camera: Camera, last: Float64Array): boolean {
    const view = camera.getViewMatrix().m;
    const projection = camera.getProjectionMatrix().m;
    let moved = false;
    for (let i = 0; i < 16; i++) {
        if (last[i] !== view[i] || last[16 + i] !== projection[i]) {
            moved = true;
            last[i] = view[i];
            last[16 + i] = projection[i];
        }
    }

    return moved;
}
