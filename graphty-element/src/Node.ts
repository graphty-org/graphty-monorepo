import type { BaseTexture, Plane } from "@babylonjs/core";
import type { ActionManager } from "@babylonjs/core/Actions/actionManager.js";
import { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { BoundingBox } from "@babylonjs/core/Culling/boundingBox.js";
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo.js";
import { Ray } from "@babylonjs/core/Culling/ray.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { INVALID_INDEX } from "@graphty/graph-format";
import cloneDeep from "lodash/cloneDeep.js";
import isEqual from "lodash/isEqual.js";
import omit from "lodash/omit.js";

import type { ShaderUse } from "./catalog/shaders";
import type { Rgba } from "./catalog/types";
import {
    AdHocData,
    DEFAULT_SELECTION_STYLE,
    defaultNodeStyle,
    type GraphSelectionStyleConfig,
    NodeStyleConfig,
} from "./config";
import { drawnText, labelTextOf, richTextLabelOptions } from "./config/RichTextStyle";
import { writableLane } from "./data/lane";
import type { ElementPositions } from "./data/positions";
import type { Graph } from "./Graph";
import { layoutEngineInternals } from "./layout/LayoutEngine";
import { GraphtyLogger } from "./logging/GraphtyLogger.js";
import { dataManagerInternals } from "./managers/DataManager";
import type { GraphContext } from "./managers/GraphContext";
import { LabelDeclutter } from "./managers/LabelDeclutter";
import type { GroupBox } from "./managers/LayoutManager";
import {
    batchableOf,
    type BatchView,
    bootstrapNodePaint,
    type NodePaint,
    type NodeSizeSpace,
    shaderPartOf,
    withoutHalo,
} from "./managers/StylePainter";
import { convexRayHit } from "./meshes/convexHit";
import { surfaceReach, type Xyz } from "./meshes/edgeRoute";
import { applyFlatHalo, flatHaloLift, haloAxisScale, haloLookOf, isGrownHalo, sourceHaloLift } from "./meshes/flatHalo";
import { disposeAtNextFrame, disposeLater } from "./meshes/handOverTogether";
import { drawInRowOrder } from "./meshes/instanceRowOrder";
import { oweLabelAnimations } from "./meshes/labelAnimationDebt";
import { unfreezeFor } from "./meshes/LabelBatch";
import { imageAspectExtent, labelFitExtent, tableShrink } from "./meshes/labelFit";
import { type LabelTable, layoutLabelTable, readLabelTable, roundedBoxOutline } from "./meshes/labelTable";
import type { MeshCache } from "./meshes/MeshCache";
import { moveInstance } from "./meshes/moveInstance";
import type { PieceBox } from "./meshes/nodeDecoration";
import {
    createNodeDecorations,
    type NodeDecorationMetadata,
    type NodeDecorationPiece,
    type TableDecoration,
} from "./meshes/NodeDecorationMesh";
import { NodeEffects } from "./meshes/NodeEffects";
import { NodeMesh, paintedBodyOpacity } from "./meshes/NodeMesh";
import {
    NodeShaderDrawing,
    type NodeShaderLook,
    type NodeShaderState,
    type SurfacePath,
} from "./meshes/NodeShaderDrawing";
import { shareLabelBox } from "./meshes/NodeShapeGeometry";
import { createOverlayMaterial, keepBehindMiddle } from "./meshes/overlayMaterial";
import { pictureSize } from "./meshes/pictureSize";
import { readColor } from "./meshes/readColor";
import { type AttachPosition, RichTextLabel, type RichTextLabelOptions } from "./meshes/RichTextLabel";
import { pixelsPerUnit } from "./meshes/screenSize";
import {
    drawnAgainstBox,
    isFlatShape,
    isPatternedBorder,
    PATTERN_UNIT_FLOOR_PX,
    type Point2,
    rayReach,
    shapeTexts,
} from "./meshes/shapeOutlines";
import type { TemplateAnimation } from "./models/animateTemplate";
import { loadedChunk } from "./models/loadModel";
import {
    animationOf,
    ModelCache,
    type ModelTemplate,
    type ModelUser,
    noteModelDrawn,
    tintBufferOf,
} from "./models/ModelCache";
import type { ModelMarkLook } from "./models/NodeOutlineLayers";
import { noteImageDrawn, publishImageFailure, TextureCache } from "./models/TextureCache";
import { droppedOffLane, NodeBehavior, NodeDragHandler, nodePointerRosterOf } from "./NodeBehavior";
import { edgeDrawChanges } from "./render/EdgeIdTarget";
import { nodeMeshMoves, rowScanOf } from "./render/PickService";
import { exactOf, type RowTable } from "./render/RowTable";
import { sceneWrites } from "./render/sceneWrites";
import { dispatcherOf } from "./session/GraphSession";
import { frozenRecord } from "./session/project/draft";
import {
    CHANNEL_DESCRIPTORS,
    DEFAULT_GLOW_COLOR,
    DEFAULT_OUTLINE_COLOR,
    drawnUses,
    toColorValue,
} from "./session/styles/channels";
import { notePlaced, transitionsOf } from "./transitions/LayoutTransitionRunner";

/** A node's id, as the data gave it: a string or a number. */
export type NodeIdType = string | number;

/**
 * How the renderer is drawing one node.
 *
 * This comes from the visibility mask the session holds and NEVER from a style layer. "context"
 * is what a hidden node becomes while `showContext` is on: its own mesh is not drawn, and a faint
 * point stands in its place so the reader can still see the shape of what they hid. A context
 * node is still hidden -- it is outside every run's default scope and absent from the visible id
 * set -- so nothing about this state changes what "visible" means.
 */
export type NodeRenderState = "visible" | "hidden" | "context";

const logger = GraphtyLogger.getLogger(["graphty", "node"]);

/**
 * The prefix of the cached source meshes selection halos are instances of. There is one source
 * per node mesh source -- the halo is the node's own geometry -- keyed by the node's cache key.
 */
export const SELECTION_HALO_MESH = "graphty-selection-halo";

/** Each scene's hidden halo instances no node draws, by their source's cache key; see `Node.takeSpareHalo`. */
const spareHalos = new WeakMap<Scene, Map<string, AbstractMesh[]>>();

/** The cached source mesh every context point is an instance of. */
const CONTEXT_POINT_MESH = "graphty-context-point";

/**
 * The picture a node that grows round its picture holds (`shape.labelFitImage`), or takes the proportions of
 * (`shape.imageAspect`), once its size is known.
 * @param o - The resolved style.
 * @param picture - A picture's own size, once read.
 * @returns Its size in pixels, or null when the node holds none or it is not known yet.
 */
function heldPicture(
    o: NodeStyleConfig,
    picture: (src: string) => { width: number; height: number } | null,
): { width: number; height: number } | null {
    const src = o.image?.src ?? "";
    const held = (o.shape?.labelFitImage ?? 0) > 0 || o.shape?.imageAspect === true;
    return held && src !== "" ? picture(src) : null;
}

/**
 * Whether a node's size is fitted to what it holds: its label (`shape.labelFit`, a table) or its picture's proportions
 * (`shape.imageAspect`).
 * @param shape - The resolved shape block.
 * @returns True when the node is fitted.
 */
function fitsNode(shape: NodeStyleConfig["shape"]): boolean {
    return shape?.labelFit !== undefined || shape?.labelTable !== undefined || shape?.imageAspect === true;
}

/** A resolved style as a node draws it: with what its table label draws over its face, once laid out. */
type DecoratedStyle = NodeStyleConfig & { readonly table?: TableDecoration };

/**
 * The label fields an external label does not take from the label: what it says (its words or its table), where it
 * sits, its box (what it is sized to, its background and border), its switch. It takes the label's font, size, color
 * and outline.
 */
export const XLABEL_UNSHARED = [
    "enabled",
    "text",
    "textPath",
    "table",
    "box",
    "backgroundColor",
    "backgroundOpacity",
    "backgroundShape",
    "image",
    "imageWidth",
    "imageHeight",
    "imageOffsetX",
    "imageOffsetY",
    "borderWidth",
    "borderColor",
    "borderOpacity",
    "borders",
    "borderStyle",
    "borderAlign",
    "cornerRadius",
    "location",
    "attachOffset",
    "offsetX",
    "offsetY",
    "shiftX",
    "shiftY",
    "position",
] as const;

/*
 * The halo's color, size and opacity are NOT constants any more: they are
 * `graph.selection` in the element's configuration, set through
 * `element.selectionStyle` or `graph.setSelectionStyle()`. The gold, the 1.45 and the 0.4 that
 * used to live here are the schema's defaults, in `src/config/GraphStyle.ts`, so an element
 * nobody has configured still draws exactly what it always drew.
 */

/** The context point's color: neutral, so it never reads as a category. */
const CONTEXT_POINT_COLOR = "#8A8A8A";

/** How much of the node's size a context point is drawn at. */
const CONTEXT_POINT_SCALE = 0.3;

/** How transparent a context point is. Faint by design -- it is background, not content. */
const CONTEXT_POINT_ALPHA = 0.18;

/** The smallest size an overlay is drawn at, so a zero-sized style still leaves something to see. */
const MIN_OVERLAY_SIZE = 0.2;

/** How deep a group following its members is drawn, as a fraction of its smaller side. */
const GROUP_DEPTH_RATIO = 0.02;

/**
 * How much a group's box may change size, as a fraction, before its border is rebuilt and its
 * label re-attached at the new size: a moving layout changes every box a little every frame.
 */
const GROUP_RESIZE_EPSILON = 0.01;

/** How much smaller than its node, in the node's lengths, a label's table is before the node draws its outline. */
const TABLE_FIT_SLACK = 1e-3;

/**
 * The outline a node draws round its label's table where the table is smaller than the node: the table's own border,
 * as a frame round its box; none where the node is the table's box, since its border stands for the table's then.
 * @param border - the table's border width, in the node's lengths
 * @param drawn - the laid-out table
 * @param drawn.width - its width
 * @param drawn.height - its height
 * @param drawn.radius - how round its corners are
 * @param width - the node's width
 * @param height - its height
 * @returns the frame, or none
 */
function tableOutlineFrame(
    border: number | undefined,
    drawn: { width: number; height: number; radius: number },
    width: number,
    height: number,
): { x: number; y: number; width: number; height: number; border: number; radius: number }[] {
    const inside = drawn.width < width - TABLE_FIT_SLACK || drawn.height < height - TABLE_FIT_SLACK;
    return border !== undefined && border > 0 && inside
        ? [{ x: 0, y: 0, width: drawn.width, height: drawn.height, border, radius: drawn.radius }]
        : [];
}

/**
 * How much smaller a node that does not grow round its table draws it: 1 unless the table asks to shrink to fit.
 * @param table - the table
 * @param fitted - the extent the node grows to round it, null when it does not
 * @param type - the node's shape type
 * @param drawn - the laid-out table's box
 * @param drawn.width - its width
 * @param drawn.height - its height
 * @param width - the node's width
 * @param height - its height
 * @returns the scale
 */
function shrinkOf(
    table: LabelTable | null,
    fitted: unknown,
    type: string | undefined,
    drawn: { width: number; height: number },
    width: number,
    height: number,
): number {
    return fitted === null && table?.shrinkToNode === true ? tableShrink(type, drawn, width, height) : 1;
}

/**
 * A label's options with its letters drawn `k` times as tall: its letter size scaled where it gives one, else its line
 * height (`size`, else a 48th of its font size, as the label draws it unset).
 * @param options - the label's options
 * @param k - the scale
 * @returns the options, scaled
 */
function shrunkLetters(options: RichTextLabelOptions, k: number): RichTextLabelOptions {
    const { letterSize, size, fontSize } = options;
    return letterSize !== undefined && letterSize > 0
        ? { ...options, letterSize: letterSize * k }
        : { ...options, size: (size ?? (fontSize ?? 48) / 48) * k };
}

/** How opaque a group following its members is drawn when no layer styled it: a faint region. */
const GROUP_REGION_OPACITY = 0.25;

/**
 * A node style with its fill's color and opacity left out: what two paints must agree on for a
 * node to keep its mesh when only its source changes (`Node.movesFor`). `visible` is left out
 * too: hiding only disables the mesh (`applyInstancePaint`), so a node a style hides and shows
 * again keeps its mesh; comparing it rebuilt every node of a layer shown again (issue #10748).
 * @param style - The style.
 * @returns The style without `texture.color` and `visible`.
 */
function withoutFill(style: NodeStyleConfig): NodeStyleConfig {
    return { ...style, visible: undefined, texture: { ...style.texture, color: undefined } };
}

/** The flat shape a group following its members is drawn as when its style names a solid. */
const GROUP_REGION_SHAPE = "round-rectangle";

/**
 * What a group that follows its members is drawn as: a region behind them, never a solid round
 * them. A solid shape becomes a flat {@link GROUP_REGION_SHAPE} (a flat shape the file named is
 * kept), and a group no layer gave an opacity or a draw level -- one the file's styles did not
 * describe, since they give every group a level -- is drawn in its color at
 * {@link GROUP_REGION_OPACITY}.
 * @param meshKey - The key the paint's style is drawn under.
 * @param style - The resolved style.
 * @returns The key and style to draw the group with.
 */
function groupRegionPaint(meshKey: string, style: NodeStyleConfig): { meshKey: string; style: NodeStyleConfig } {
    const type = style.shape?.type;
    const shape = { ...style.shape, type: type !== undefined && isFlatShape(type) ? type : GROUP_REGION_SHAPE };
    const painted = style.texture?.color;
    const styled = typeof painted === "object" || style.shape?.zIndex !== undefined;
    const texture = styled
        ? style.texture
        : { ...style.texture, color: { colorType: "solid" as const, value: painted, opacity: GROUP_REGION_OPACITY } };

    // The region is stretched over its members' box whatever its own size, so its border rings that box from
    // outside: a border position, which draws the fill in from the node's own size, has nothing to draw it in from.
    const border = style.border === undefined ? undefined : { ...style.border, position: undefined };

    return { meshKey: `${meshKey}|group`, style: { ...style, shape, texture, border } };
}

interface NodeOpts {
    /** Whether dropping the node after a drag pins it in place; defaults to true. */
    pinOnDrag?: boolean;
    /**
     * When the node arrived, by `performance.now()`, for a `Node` built for a row stored earlier;
     * now when absent.
     */
    arrivedAt?: number;
    /**
     * Built for a row the node batches draw, and painted before the next frame: the node is built as an anchor
     * only, and gets a mesh of its own only if its batch does not draw it (issue #10018).
     */
    drawnByBatch?: boolean;
}

/** Writes a node's row; see {@link placeNodeRow}. */
let writeNodeRow: (node: Node, row: number) => void;

/**
 * Move a node to a row of the current snapshot. Only the data manager calls it, as a node reaches
 * the builder, leaves it, or is renumbered by a freeze.
 * @param node - The node.
 * @param row - Its row, or INVALID_INDEX.
 */
export function placeNodeRow(node: Node, row: number): void {
    writeNodeRow(node, row);
}

/** Writes an node's record; see {@link adoptNodeRecord}. */
let writeRecord: (node: Node, record: AdHocData<string | number>) => void;

/**
 * Hand an node the record the graph now holds for it. Only the data manager calls it, from the
 * render half of the graph's derivation, when a command, an undo or a redo changed the record;
 * no entry point exports it, so `node.data` is always the graph's record.
 * @param node - The node.
 * @param record - The record.
 */
export function adoptNodeRecord(node: Node, record: AdHocData<string | number>): void {
    writeRecord(node, record);
}

/** Reads whether a paint rebuilds a node's mesh; see {@link nodeRebuildsFor}. */
let rebuildsFor: (node: Node, paint: NodePaint) => boolean;

/** Reads whether a paint keeps a node's mesh; see {@link nodeKeepsMeshFor}. */
let keepsMesh: (node: Node, paint: NodePaint) => boolean;

/** Reads a node's own mesh in this module, where the consumer's {@link Node.mesh} is not read. */
let ownAnchor: (node: Node) => TransformNode;

/** Keeps a node's mesh through a 2D/3D switch; see {@link keepNodeMeshForDimension}. */
let keepForDimension: (node: Node) => InstancedMesh | null;

/**
 * Keep a node's mesh through a 2D/3D switch, for its rebuild to draw from the new dimension's
 * source (`moveInstance`) instead of disposing it and building another: the instance is taken off
 * its source here, so the mesh cache's clear does not dispose it, and everything that hangs from it
 * goes in {@link releaseNodeMesh} as it did with the mesh. Building 10,000 instances and disposing
 * 10,000 more was most of a switch at 10,000 nodes. Only a shape's own instance is kept: a model, a
 * group drawn as a region, a row a batch draws and a mesh a consumer read are rebuilt as before.
 * @param node - A node the switch rebuilds.
 * @returns The kept mesh, which the teardown must leave alone, or null when it is rebuilt.
 */
export function keepNodeMeshForDimension(node: Node): InstancedMesh | null {
    return keepForDimension(node);
}

/**
 * The parts a node draws, as the tests that check its drawing read them, typed so a rename in
 * `Node` fails to compile rather than at run time (issue #6988). The class fills it in; no entry
 * point exports it.
 */
export const nodeInternals = {} as {
    /**
     * The node's border, outer border, shadow, underlay, overlay, selection halo and face
     * decoration meshes and the look it last drew.
     */
    drawn(node: Node): {
        border: Node["border"];
        outerBorder: Node["outerBorder"];
        drawnStyle: Node["drawnStyle"];
        tableTexts: Node["tableTexts"];
        tableFrame: Node["tableFrame"];
        shadow: Node["shadow"];
        underlay: Node["underlay"];
        overlay: Node["overlay"];
        halo: Node["halo"];
        decorations: Node["decorations"];
    };
};

/**
 * Comparisons of two shared styles, kept for the pair. Nodes share their styles: every node built
 * before its first pass draws the one bootstrap style, and the painter hands one style per look, so the
 * first pass over a load compares the same two objects once per node: a deep comparison of the whole
 * style each time, a third of a second at 50,000 nodes (issue #10556). A style is never written after
 * it is built (see {@link Node.compareDrawn}), so the pair's answer stands.
 */
const STYLE_COMPARISONS = new WeakMap<NodeStyleConfig, WeakMap<NodeStyleConfig, StyleComparison>>();

/** How a style compares with the one a mesh was drawn from; see {@link compareStyles}. */
interface StyleComparison {
    readonly equal: boolean;
    readonly equalButFill: boolean;
}

/**
 * How a style compares with the one a mesh was drawn from: deep-equal, and deep-equal but for its fill.
 * @param drawn - The style the mesh was drawn from, or null when nothing is drawn yet.
 * @param o - The resolved style.
 * @returns Both answers; both false when nothing is drawn yet.
 */
function compareStyles(drawn: NodeStyleConfig | null, o: NodeStyleConfig): StyleComparison {
    // The painter shares one style per look, so an unchanged node is handed the style it drew.
    if (drawn === o) {
        return { equal: true, equalButFill: true };
    }

    if (drawn === null) {
        return { equal: false, equalButFill: false };
    }

    let byStyle = STYLE_COMPARISONS.get(drawn);
    const known = byStyle?.get(o);
    if (known !== undefined) {
        return known;
    }

    const equalButFill = isEqual(withoutFill(o), withoutFill(drawn));
    const answer = { equal: equalButFill && isEqual(o.texture, drawn.texture), equalButFill };
    if (byStyle === undefined) {
        byStyle = new WeakMap();
        STYLE_COMPARISONS.set(drawn, byStyle);
    }

    byStyle.set(o, answer);
    return answer;
}

/** {@link sameOutline}'s answers, per pair of shared style objects. */
const OUTLINE_COMPARISONS = new WeakMap<NodeStyleConfig, WeakMap<NodeStyleConfig, boolean>>();

/**
 * Whether two styles draw the same outline: deep-equal shape, border and label. The painter shares one style per
 * look, so hiding a layer over 10,000 nodes asks about a handful of pairs, and the answer is kept per pair: three deep
 * compares per node took about 60 ms of a 10k hide (issue #10323).
 * @param drawn - The style the mesh was drawn from.
 * @param o - The resolved style.
 * @returns True when the outline is the same.
 */
function sameOutline(drawn: NodeStyleConfig, o: NodeStyleConfig): boolean {
    if (drawn === o) {
        return true;
    }

    let byStyle = OUTLINE_COMPARISONS.get(drawn);
    let answer = byStyle?.get(o);
    if (answer === undefined) {
        answer = isEqual(o.shape, drawn.shape) && isEqual(o.border, drawn.border) && isEqual(o.label, drawn.label);
        if (byStyle === undefined) {
            byStyle = new WeakMap();
            OUTLINE_COMPARISONS.set(drawn, byStyle);
        }

        byStyle.set(o, answer);
    }

    return answer;
}

/**
 * Whether {@link Node.applySessionPaint} with this paint would dispose the node's mesh and build
 * a new one, rather than only write to the mesh it has. A repaint of many nodes asks first, so it
 * can hand every mesh about to go to the bulk teardown before any of them is disposed (#2749).
 * @param node - The node.
 * @param paint - The paint it is about to be handed.
 * @returns Whether the mesh is rebuilt.
 */
export function nodeRebuildsFor(node: Node, paint: NodePaint): boolean {
    return rebuildsFor(node, paint);
}

/**
 * Whether {@link Node.applySessionPaint} with this paint would keep the node's mesh and its source, so painting it
 * makes no source mesh and moves no instance: nothing that decides which of two nodes at one depth draws over the
 * other (see `UpdateManager.paintInViewFirst`).
 * @param node - The node.
 * @param paint - The paint it is about to be handed.
 * @returns Whether the mesh is kept.
 */
export function nodeKeepsMeshFor(node: Node, paint: NodePaint): boolean {
    return keepsMesh(node, paint);
}

/** Tells a node its geometry changed; see {@link nodeResizedFrom}. */
let resizeNode: (node: Node) => void;

/**
 * Tell the layout and a node's edges that it is drawn at another size or shape than its row was
 * drawn at before the node was built. A row a batch drew is built straight from the paint it is
 * about to take when that paint does not keep the batch's source (a restyle that borders it), so
 * painting the new `Node` changes nothing and {@link Node.applySessionPaint} sees no resize; this
 * tells them what that paint would have.
 * @param node - The new node.
 * @param before - The style the batch drew its row with.
 * @param after - The style it is built with.
 */
export function nodeResizedFrom(node: Node, before: NodeStyleConfig, after: NodeStyleConfig): void {
    const fitsLabel =
        after.shape?.labelFit !== undefined ||
        after.shape?.labelTable !== undefined ||
        after.shape?.imageAspect === true;
    if (
        !isEqual(before.shape, after.shape) ||
        !isEqual(before.border, after.border) ||
        (fitsLabel && !isEqual(before.label, after.label))
    ) {
        resizeNode(node);
    }
}

/**
 * Dispose what a node's rebuild replaces -- its mesh and the label parented to it -- ahead of the
 * rebuild. The drag handler is kept: it lives as long as the node, reads `node.mesh` whenever it
 * acts, and holds the hover, which a dispose would end while the pointer is still on the node.
 * A repaint of many nodes disposes every one of them first, inside the bulk teardown, and only
 * then builds the new meshes: built in between, the new meshes would fill the scene lists the
 * teardown emptied, and each later dispose would search them (#2749).
 * The rebuild then finds the mesh disposed and builds a new one, as it does after a 2D/3D switch.
 * @param node - A node {@link nodeRebuildsFor} said is rebuilt.
 */
export function releaseNodeMesh(node: Node): void {
    node.label?.dispose();
    node.label = undefined;
    const anchor = ownAnchor(node);
    if (anchor.isDisposed()) {
        return;
    }

    // A mesh kept through a 2D/3D switch loses only what hangs from it, as a dispose would take.
    if (anchor === keptOf(node)) {
        for (const child of anchor.getChildren()) {
            child.dispose();
        }
    } else {
        anchor.dispose();
    }
}

/** Reads the mesh a node keeps through a 2D/3D switch, or null. */
let keptOf: (node: Node) => InstancedMesh | null;

/** Collects the nodes whose size or shape changed while {@link collectResizedNodes} runs. */
let resizedSink: Set<Node> | null = null;

/**
 * Run a repaint and collect the nodes whose size or shape it changed, instead of each of them
 * walking every edge in the graph to find its own. The caller then finds their edges in one walk
 * (#2749).
 * @param work - The repaint.
 * @returns The nodes whose geometry changed.
 */
export function collectResizedNodes(work: () => void): Set<Node> {
    const resized = new Set<Node>();
    resizedSink = resized;
    try {
        work();
    } finally {
        resizedSink = null;
    }

    return resized;
}

/**
 * Node shapes whose outline is a circle from every direction.
 *
 * Deliberately short. A cone, a box or a torus looks different from different sides, so there is
 * no single radius that describes where its surface is.
 */
const ROUND_SHAPES: ReadonlySet<string> = new Set(["sphere", "icosphere"]);

/** The shapes whose mesh is its box, see {@link Node.surfaceIsClosedForm}. */
const CLOSED_FORM_SHAPES: ReadonlySet<string> = new Set(["box", "rectangle"]);

/** The color a node is drawn in when no layer a reader added colors it. */
const DEFAULT_NODE_COLOR = String(CHANNEL_DESCRIPTORS["node.color"].default ?? "").toLowerCase();

/** White: an untinted model instance keeps its own colors. */
const UNTINTED = new Color4(1, 1, 1, 1);

/** The color a model part that follows the node is drawn in when nothing names one. */
const MODEL_FALLBACK_COLOR =
    typeof defaultNodeStyle.texture?.color === "string" ? defaultNodeStyle.texture.color : "#6366F1";

/** How a shape block colors its model (`node.modelTint`). */
type ModelTintMode = "own" | "on" | "untextured" | "replace";

/**
 * How a shape block colors its model, read by name as well as by value.
 * @param shape - The shape block.
 * @returns The mode.
 */
function modelTintMode(shape: NodeStyleConfig["shape"]): ModelTintMode {
    const tint = shape?.modelTint as unknown;
    if (tint === true || tint === "true") {
        return "on";
    }

    return tint === "replace" || tint === "untextured" ? tint : "own";
}

/**
 * Whether a shape block tints its model with the node's color.
 * @param shape - The shape block.
 * @returns True for tint on or "replace".
 */
function modelTinted(shape: NodeStyleConfig["shape"]): boolean {
    const tint = shape?.modelTint as unknown;
    return tint === true || tint === "true" || tint === "replace";
}

/**
 * The shader uses resolved on a node: its style's `shaders`, which the painter writes from
 * `node.shaders`.
 * @param style - The resolved style.
 * @returns The uses, or undefined when no layer wrote any.
 */
function shaderUsesOf(style: NodeStyleConfig): readonly ShaderUse[] | undefined {
    return (style as NodeStyleConfig & { shaders?: readonly ShaderUse[] }).shaders;
}

/**
 * Whether a node's uses name anything it draws itself (every place but `group`).
 * @param uses - The uses.
 * @returns True when they do.
 */
function namesShader(uses: readonly ShaderUse[] | undefined): boolean {
    const { exclusive, stacked } = drawnUses(uses);
    return exclusive !== null || stacked.length > 0;
}

/**
 * A color for the shader batch, as `#rrggbb`, with its alpha apart.
 * @param value - The color as a style holds it.
 * @param fallback - The color when it does not read.
 * @returns The hex and the alpha.
 */
function hexOf(value: unknown, fallback: string): { hex: string; alpha: number } {
    const { rgb, alpha } = readColor(typeof value === "string" ? value : undefined, fallback);
    return { hex: rgb.toHexString(), alpha };
}

/**
 * Represents a node in the graph visualization with its mesh, label, and associated data.
 * Manages node rendering, styling, drag behavior, and interactions with the layout engine.
 */
export class Node implements ModelUser {
    /** The graph this node belongs to. */
    parentGraph: Graph | GraphContext;
    /** The options the node was created with. */
    opts: NodeOpts;
    /** The node's id, as the data gave it. */
    readonly id: NodeIdType;

    private row: number = INVALID_INDEX;

    static {
        writeNodeRow = (node, row) => {
            const placed = node.row === INVALID_INDEX && row !== INVALID_INDEX;
            node.index = row;
            // The constructor built the mesh before the node had a row; list it by the row it now has.
            if (placed && node.#mesh !== null) {
                drawInRowOrder(node.#mesh, node);
            }
        };
        writeRecord = (node, record) => {
            node.#record = frozenRecord(record);
            node.shaderDrawing?.dataChanged(node);
        };
        ownAnchor = (node) => node.#anchor;
        keptOf = (node) => node.#kept;
        keepForDimension = (node) => node.keepForDimension();
        resizeNode = (node) => {
            node.geometryChanged();
        };
        nodeInternals.drawn = (node) => ({
            border: node.border,
            outerBorder: node.outerBorder,
            drawnStyle: node.drawnStyle,
            tableTexts: node.tableTexts,
            tableFrame: node.tableFrame,
            shadow: node.shadow,
            underlay: node.underlay,
            overlay: node.overlay,
            halo: node.halo,
            decorations: node.decorations,
        });
        keepsMesh = (node, paint) => {
            if (node.disposed) {
                return false;
            }

            const shaded = node.shadedPaint(paint.meshKey, paint.style);
            return node.keepsMeshFor(shaded.meshKey, shaded.style, paint.color);
        };
        rebuildsFor = (node, paint) => {
            if (node.disposed || node.hidesOverDrawn(paint.style)) {
                return false;
            }

            const shaded = node.shadedPaint(paint.meshKey, paint.style);
            return (
                !node.keepsMeshFor(shaded.meshKey, shaded.style, paint.color) &&
                !node.movesFor(shaded.meshKey, shaded.style)
            );
        };
    }

    /**
     * This node's index in the element's current GraphSnapshot, assigned at add time as
     * `builder.addNode(id)` and walked through `report.nodeRemap` on a renumbering freeze
     * (graph-format design 14.4 rule 5). INVALID_INDEX until the node reaches the builder.
     * @returns The row.
     */
    get index(): number {
        return this.row;
    }

    /**
     * Moves the node to a new row and marks the edges drawn from it as changed.
     * @param row - The new row.
     */
    private set index(row: number) {
        // The edge ID target draws each line from its nodes' rows, so a node that moves to another row moves its
        // edges' lines. A node built into the row its data already has (from none) moves no line: building one
        // lazily, for a selection or a hover, must not throw away the target's last read.
        if (this.row !== INVALID_INDEX && this.row !== row) {
            edgeDrawChanges.count++;
        }

        this.row = row;
    }

    /**
     * The record this node carries, as the graph holds it: deep-frozen, so a write to it throws. A
     * change goes through the graph (`updateNodes`, `session.data.updateNodes`, ...), which is what undo sees.
     * @returns The record.
     */
    get data(): AdHocData<string | number> {
        return this.#record;
    }

    /** The record, as the graph last handed it over. */
    #record: AdHocData<string | number>;
    /** The node's own mesh. Code in this class reads this field, never {@link Node.mesh}, which is the consumer's. */
    #mesh: AbstractMesh | null = null;
    /** The mesh key and style the mesh was last built from, so a row leaving a batch can get it back. */
    #fit!: { meshKey: string; style: NodeStyleConfig };
    /** The source mesh the node's mesh is drawn from; a row a batch draws keeps it after its mesh goes. */
    #source!: AbstractMesh;
    /**
     * Where the node sits in the scene: what its parts hang from, and what its position, scale and
     * enabled state are written to. Today it is always {@link Node.#mesh}; a row a batch draws
     * will keep only this once its mesh goes (design/rendering/row-renderer.md, stage 11).
     */
    #anchor!: TransformNode;
    /**
     * Whether the constructor has built the mesh: before then it measures a label it fits the shape
     * to, which has nothing to hang from yet ({@link Node.labelTarget}).
     */
    readonly #constructed: boolean = false;
    /** Whether a consumer has read {@link Node.mesh}: the node then keeps drawing with its own mesh. */
    #meshHeld = false;
    /** Whether this node's model carries a silhouette mark (src/models/NodeOutlineLayers.ts). */
    #modelMarked = false;
    /** The animation this node's model instances play from, to forget it when the model changes. */
    #playing: TemplateAnimation | null = null;
    /** The view's scale on this node (`node.sizeSpace`), a shrink left out. */
    #wholeScale = 1;
    /**
     * A model's mesh and the scale it was built at: its size (`NodeMesh.createModelInstance`),
     * which a view's scale multiplies rather than replaces. A shape's mesh is built at its size,
     * so it has none (issue #9304).
     */
    #modelBuilt: { readonly mesh: AbstractMesh; readonly scale: Vector3 } | null = null;
    /** The actions a pick of the node's mesh runs, put back on a mesh rebuilt when a batch lets the row go. */
    #actions: ActionManager | null = null;
    /** The mesh a 2D/3D switch kept for the next build to draw again; see {@link keepNodeMeshForDimension}. */
    #kept: InstancedMesh | null = null;

    /**
     * The node's own mesh, for a consumer. Nothing in graphty-element reads it: the element reads
     * the private field, and every other file a `drawn*` accessor (`local/node-mesh-funnel`).
     * Under `render-path="batched"`, reading it keeps this node's own mesh from then on, and its
     * look's batch draws the row from that mesh's world matrix and visibility, in the row's own
     * place among its look, so what a consumer does to the mesh shows as on `"objects"`.
     * @returns The mesh.
     */
    get mesh(): AbstractMesh {
        if (!this.#meshHeld) {
            this.#meshHeld = true;
            if (!this.disposed) {
                this.context.getNodeBatches?.()?.sync(this);
                this.context.getUpdateManager?.().holdsMesh(this);
            }
        }

        if (this.#mesh === null) {
            this.drawInBatch(null);
        }

        if (this.#mesh !== null) {
            return this.#mesh;
        }

        const mesh = this.build(this.#fit.meshKey, this.#fit.style);
        // A row removed while batched, or before its batch's first flush drew it (#10018), had no mesh to dispose: it
        // answers with a disposed one, hidden as `dispose` hides a mesh, as an object row does.
        if (this.disposed) {
            mesh.setEnabled(false);
            mesh.dispose();
        }

        return mesh;
    }

    /**
     * Hands the node a mesh of the consumer's own.
     * @param value - The mesh.
     */
    set mesh(value: AbstractMesh) {
        this.#mesh = value;
        this.#anchor = value;
        nodeMeshMoves.count++;
    }

    /** The shared mesh a batch draws this node from, or null while it has its own. */
    private batchSource: AbstractMesh | null = null;
    private batchOpacity = 1;
    /** The node's label on screen, or undefined while it shows none. */
    label?: RichTextLabel;

    /** The further texts on screen (`shape.texts`), one label each. */
    shapeTextLabels: RichTextLabel[] = [];

    /** What the further texts on screen were drawn from, or undefined for none. See {@link syncShapeTexts}. */
    private drawnShapeTexts?: string;

    /** The external label on screen (`xlabel`), drawn beside the node. */
    xlabelLabel?: RichTextLabel;

    /** What the external label on screen was drawn from, or undefined for none. See {@link syncXlabel}. */
    private drawnXlabel?: string;

    /** The resolved style the external label was last drawn from, kept so a new layout place can redraw it. */
    private wantedXlabel?: NodeStyleConfig;

    /** Where the layout placed the external label when it was drawn, right and down of the node's center. */
    private drawnXlabelPlace?: readonly [number, number] | null;

    /**
     * The text lines of the table this node's label is drawn as (`shape.labelTable`), each `[x, y, text]` as
     * `shape.texts` places one; null when its label is not a table. Laid out with the mesh (`fitToLabel`).
     */
    private tableTexts: [number, number, string][] | null = null;
    /** How much smaller the table's words are drawn than the label's, when the table shrinks to fit its node. */
    private tableTextScale = 1;

    /**
     * The width, in the style's lengths, of the table outline this node draws over its face (its label's table is
     * smaller than the node, so the node's own border cannot stand for it); null when it draws none.
     */
    private tableFrame: number | null = null;

    /**
     * The tooltip on screen, and undefined whenever the pointer is not over this node.
     *
     * A tooltip is HOVER-ONLY, which is the whole difference between it and a label: a label is
     * part of the picture and a tooltip is an answer to pointing at something. So it exists only
     * between {@link Node.showTooltip} and {@link Node.hideTooltip}, and a graph of fifty
     * thousand nodes with a tooltip on every one of them carries at most one label mesh for
     * them.
     */
    tooltip?: RichTextLabel;

    /**
     * The tooltip block the tooltip on screen was drawn from, and undefined when none is shown.
     *
     * Only the shown tooltip's block is held. What a node's tooltip should say is asked of the
     * painter when the pointer arrives ({@link Node.wantedTooltip}): holding a block per node made a
     * tooltip on every node build and compare a style per node on every restyle (issue #11206).
     */
    private shownTooltip?: NodeStyleConfig["tooltip"];

    /**
     * The words the label on screen is drawing, and undefined when this node draws no label.
     *
     * WHY THIS EXISTS, which is the defect it closes. A label, a tooltip and a label's
     * typography are `role: "content"` in `src/session/styles/intern.ts`: they deliberately key
     * no source mesh, because keying one on free text would mint one source mesh per node and
     * gain nothing. So a paint that changes only the words arrives carrying the SAME mesh key as
     * the paint before it, and the geometry comparison in `paintFrom` -- which is right about
     * geometry -- cannot see it. Until now the label was built only inside the geometry rebuild,
     * so `styles.add({ set: { "node.label": "..." } })` on a graph already on screen resolved
     * the text, reported it from `nodePaint(index)`, and drew nothing at all. Every consumer
     * switching labels on from a settings panel had it.
     *
     * Held beside {@link drawnLabelStyle} so that {@link syncLabel} can be run on every paint
     * and still cost nothing when the label has not moved.
     */
    private drawnLabelText?: string;

    /** Whether the label drawn now is this node's only drawn part, so it picks the node: {@link Node.textIsNode}. */
    private drawnTextIsNode = false;

    /**
     * The label a node that grows to hold it (`shape.labelFit`) was last fitted to, and the width
     * and height that gave; null when the node is drawn at the size it states. A new label means a
     * new size, so `keepsMeshFor` rebuilds the mesh when the label changes under the same style.
     */
    private fittedFor: { text: string; label: NodeStyleConfig["label"] } | null = null;
    private fittedExtent: { width: number; height: number } | null = null;

    /** The style and the instance color the current mesh was built from; see `paintFrom`. */
    #drawnStyle: NodeStyleConfig | null = null;

    /**
     * The style the current mesh was built from.
     * @returns The style, or null before the first.
     */
    private get drawnStyle(): NodeStyleConfig | null {
        return this.#drawnStyle;
    }

    /**
     * Take the style the mesh is now drawn with, and tell the frame loop whether its size follows
     * the view (`node.sizeSpace`), so only such nodes are visited each frame.
     * @param style - The style.
     */
    private set drawnStyle(style: NodeStyleConfig | null) {
        this.#drawnStyle = style;
        this.context.getUpdateManager?.().markViewSized(this, (style?.shape?.sizeSpace ?? "scene") !== "scene");
    }

    /**
     * How this node's drawn size follows the camera, as its style sets it (`node.sizeSpace`);
     * undefined when the style sets none, and `layoutBehavior.node.sizeSpace` applies.
     * @returns The size space, or undefined.
     * @internal
     */
    get sizeSpace(): NodeSizeSpace | undefined {
        return this.#drawnStyle?.shape?.sizeSpace;
    }

    /** The last answer of {@link Node.compareDrawn}, and the two styles it compared. */
    private comparedDrawn: {
        style: NodeStyleConfig;
        drawn: NodeStyleConfig | null;
        equal: boolean;
        equalButFill: boolean;
    } | null = null;
    /** The model template this node's mesh instances, or null when it draws a built-in shape. */
    private drawnModel: ModelTemplate | null = null;
    /** The `node.texture` picture the built-in shape's mesh was built with, or null. */
    private drawnImage: BaseTexture | null = null;
    private drawnColor: Rgba | null = null;

    /**
     * The resolved label block the label on screen was built from.
     *
     * Deep-compared rather than compared by reference: `StylePainter.nodePaint` builds a fresh
     * paint on every call, so two paints that say the same thing are never the same object. See
     * {@link drawnLabelText} for why the comparison is needed at all.
     */
    private drawnLabelStyle?: NodeStyleConfig["label"];

    /** The handler, once something read it; see {@link Node.dragHandler}. */
    private pointerHandler?: NodeDragHandler;

    /**
     * What the pointer does to this node: a press, a drag, a hover. Built on the first read, so a
     * node the pointer never reaches has none (design/rendering/row-renderer.md 6).
     * @returns The handler, or undefined once the node is disposed.
     */
    get dragHandler(): NodeDragHandler | undefined {
        if (this.pointerHandler === undefined && !this.disposed) {
            this.pointerHandler = new NodeDragHandler(this);
        }

        return this.pointerHandler;
    }

    /**
     * Replace the handler.
     * @param handler - The handler, or undefined to build a new one on the next read.
     */
    set dragHandler(handler: NodeDragHandler | undefined) {
        this.pointerHandler = handler;
    }

    /** Whether a pointer drag is moving the node right now. */
    dragging = false;
    /** Whether dropping the node after a drag pins it in place, from the node's options. */
    pinOnDrag!: boolean;
    /** The shape size the node is drawn at, from its style (`shape.size`); 0 when the style sets none. */
    size!: number;

    /**
     * The shape type of the mesh currently on screen, cached beside {@link Node.size}.
     *
     * It exists ONLY so that the repaint can tell a geometry change from a color change; see the
     * invalidation block in `paintFrom` for the defect it fixes. It is read from
     * `style.shape.type`, so it is `undefined` for a style that names no shape.
     */
    shapeType?: NonNullable<NodeStyleConfig["shape"]>["type"];

    /** The node's border, a child of its mesh, or null when its style draws none. */
    private border: AbstractMesh | null = null;

    /** The node's outer border (`outerBorder`), a child of its mesh like its border, or null when its style draws none. */
    private outerBorder: AbstractMesh | null = null;
    /** The filled shapes drawn beneath (`underlay`) and over (`overlay`) the node, children of its mesh, or null. */
    private underlay: AbstractMesh | null = null;
    private overlay: AbstractMesh | null = null;
    /** The layers of the shadow drawn beneath the node (`shadow`), outermost first, children of its mesh. */
    private shadow: AbstractMesh[] = [];

    /** What is drawn over the node's face (`pie`, `stripes`, `image`), children of its mesh like its border. */
    private decorations: AbstractMesh[] = [];

    /** How far the border reaches past the outline, in the units positions are laid out in. */
    private borderWidth = 0;

    /** How far the border and the outer border together reach past the fill: where the outline ring starts. */
    private outlineReach = 0;

    /**
     * What the border was last built from: the mesh key and style, and for a border in screen
     * pixels (`border.screenWidth`) the screen pixels one scene unit was drawn as then, rounded to
     * a step of 1/16 of a doubling, so a zoom that changes the border on screen rebuilds it and one
     * that does not leaves it alone. Null scale for a border in scene units. `dashScale` is the same rounded scale
     * for a dashed, dotted or dash-dot border (or outer border) too thin for its pattern at that zoom
     * ({@link Node.dashFloorScale}), null for any other.
     */
    private borderBuilt: {
        meshKey: string;
        style: NodeStyleConfig;
        scale: number | null;
        dashScale: number | null;
    } | null = null;

    /** The mesh {@link Node.roundRadius} was last measured from, so a reshape re-measures. */
    private roundRadiusMesh: TransformNode | null = null;

    /** The last measured radius, or null for a node that is not round. */
    private roundRadiusValue: number | null = null;

    /** The mesh scale {@link Node.roundRadius} was last measured at. */
    private roundRadiusScale = 1;
    /**
     * What {@link Node.drawnRadius} last measured, and the anchor and scaling it measured. The
     * anchor, not the mesh: a batched row has no mesh, and a rebuild gives it a new anchor.
     */
    private drawnRadiusMesh: TransformNode | null = null;
    private drawnRadiusScale = 0;
    private drawnRadiusValue = 0;

    /** What {@link Node.drawnHalfExtents} last measured, and the mesh and scaling it measured. */
    private halfExtentsMesh: AbstractMesh | null = null;
    private readonly halfExtentsScale = { x: 0, y: 0, z: 0 };
    private readonly halfExtentsValue = { x: 0, y: 0, z: 0 };

    /** What {@link Node.reachOutline} last built, and the mesh, style and label fit it built it from. */
    private reachOutlineBuilt: {
        mesh: AbstractMesh;
        style: NodeStyleConfig | null;
        fit: { width: number; height: number } | null;
        value: readonly Point2[] | null;
        /** The shape's own outline and its drawn-in fill's, in the mesh's units, for {@link Node.borderReachAlong}. */
        drawn: { outline: readonly Point2[]; fill: readonly Point2[] } | null;
    } | null = null;

    /**
     * What the visibility mask says about this node, as the renderer is currently drawing it.
     *
     * Held here rather than derived on every frame because the renderer applies the mask as a
     * DELTA: a pass that changes nothing touches no mesh at all, and the comparison that makes
     * that possible needs the state the mesh is actually in.
     */
    private renderState: NodeRenderState = "visible";

    /** Whether the style stack hid this node (`node.visible` false), which only stops drawing it. */
    private styleHidden = false;

    /**
     * Whether its style hides it (`node.visible` false), however a filter or a time window shows it.
     * @returns True when it does.
     * @internal
     */
    get hiddenByStyle(): boolean {
        return this.styleHidden;
    }

    /**
     * Whether this node is in the session's selection.
     *
     * The highlight this drives is drawn BY CONSTRUCTION -- a halo mesh the element owns -- and
     * not by a style layer. Selection used to be expressed by writing a flag onto this node's
     * result bag and letting a layer whose selector read that flag repaint it, which put the
     * element's own highlight into the reader's layer stack to fight for precedence with the
     * layers they had actually asked for.
     */
    private selected = false;

    /**
     * The source mesh this node is currently drawn from.
     *
     * A KEY, NOT A STYLE. It is the key the style interner minted -- built from the shape and the
     * size and deliberately NOT from the color, because a color is per-instance GPU state and
     * folding it in is what turns a continuous ramp into one source mesh per node.
     */
    private meshKey: string;

    /**
     * What the session's style stack resolved for this node, or null while no pass has resolved
     * one and the element's own defaults are what is drawn.
     *
     * Held rather than re-read because the renderer rebuilds a mesh at moments the style stack
     * knows nothing about -- a 2D/3D switch disposes every mesh -- and asking the stack again at
     * one of those moments costs a resolve for an answer that has not changed.
     */
    private sessionPaint: NodePaint | null = null;

    /** The halo instance drawn around this node while it is selected, or null when it is not. */
    private halo: AbstractMesh | null = null;

    /** Whether the mesh was built as a group following its members: see `groupRegionPaint`. */
    private drawnAsGroup = false;
    /**
     * How much the last {@link drawAsGroup} grew the group's face for the perspective it was drawn
     * under, and the camera height it was drawn for; see {@link groupDrawnForAnotherCamera}.
     */
    private groupFar = 1;
    private groupEye: number | undefined = undefined;
    /** The border built for this node drawn as a group at its box's size, while it is the border drawn. */
    private groupBorder: AbstractMesh | null = null;
    /**
     * The cached border instance a group's ring took the place of, kept hidden: while it lives, the
     * mesh cache keeps its source, and with it the material the ring is drawn with.
     */
    private groupBorderSource: AbstractMesh | null = null;
    /** The source a group's fill is drawn from at its box's size, while its instance is drawn from it. */
    private groupFill: Mesh | null = null;
    /** A hidden instance keeping alive the shared source a group's own fill took the place of. */
    private groupFillKeep: InstancedMesh | null = null;
    /** The cache key of the halo's source mesh, so a node that changes shape rebuilds its halo. */
    private haloKey: string | null = null;

    /** How far toward the camera the halo is moved from the node: a 2D halo's lift over the edges. */
    private haloLift = 0;

    /** How many times the node's size the halo is drawn: its look's `scale`. */
    private haloScale = 1;

    /**
     * Which shader path draws this node's surface or sprite (design/rendering/shader-styles.md
     * section 5), or null while it is drawn plainly. Part of its source mesh's key: an impostor or
     * a sprite keeps its mesh only as an invisible pick proxy, and the mesh path's shader is a
     * plugin on the source's material.
     */
    private shaderPath: SurfacePath | null = null;

    /** The shader drawing of this node's scene, once this node has drawn a shader. */
    private shaderDrawing: NodeShaderDrawing | null = null;
    /** When a shader state changed while this node had no shader drawing, until its next paint. */
    private pendingShaderCause: number | undefined;

    /** The faint point drawn in this node's place while it is a context node, or null. */
    private contextPoint: AbstractMesh | null = null;

    /**
     * Set once {@link Node.dispose} has run. Guards every method that would otherwise rebuild
     * this node's mesh -- see the comment on `dispose` for why a disposed Node still receives
     * calls.
     */
    private disposed = false;

    /**
     * Helper to check if we're using GraphContext
     * @returns The GraphContext instance from the parent graph
     */
    private get context(): GraphContext {
        // Check if parentGraph has GraphContext methods
        if ("getStyles" in this.parentGraph) {
            return this.parentGraph;
        }

        // Otherwise, it's a Graph instance which implements GraphContext
        return this.parentGraph;
    }

    /**
     * Creates a new Node instance with mesh, label, and behaviors.
     *
     * THE PAINT IS HANDED IN RATHER THAN ASKED FOR, because at this moment there is nothing to
     * ask. The session's paint is addressed by the dense row index the store assigns AFTER the
     * node is constructed, so a node builds its first mesh from `bootstrapNodePaint()` and the
     * first style pass replaces it.
     * @param graph - The parent graph or graph context that owns this node
     * @param nodeId - Unique identifier for this node
     * @param paint - The source mesh, the style behind it and the per-instance color to draw
     * @param data - Custom data associated with this node
     * @param opts - Optional configuration options for the node
     */
    constructor(
        graph: Graph | GraphContext,
        nodeId: NodeIdType,
        paint: NodePaint,
        data: AdHocData<string | number>,
        opts: NodeOpts = {},
    ) {
        notePlaced(this, false);
        this.parentGraph = graph;
        this.id = nodeId;
        this.opts = opts;
        this.#record = frozenRecord(data);
        // A node arriving in a graph already drawing shaders plays the entrances it starts with:
        // noted before it is drawn, since the first draw decides them (on "batched" it can draw a
        // shader below), and again at the end for a drawing its own draw made.
        NodeShaderDrawing.peek(this.context.getScene())?.arrived(this, opts.arrivedAt);

        this.meshKey = paint.meshKey;

        // The layout engine gets this node from DataManager, not from here.

        // create mesh
        const o = paint.style;
        this.drawnStyle = o;
        this.drawnColor = paint.color;
        this.size = o.shape?.size ?? 0;
        this.shapeType = o.shape?.type;

        const fit = this.fitToLabel(paint.meshKey, o);
        const built =
            opts.drawnByBatch === true && this.modelFor(fit.style) === null
                ? this.buildAnchor(fit.meshKey, fit.style)
                : this.build(fit.meshKey, fit.style);
        this.#constructed = true;

        // Parent to graph-root for XR gesture support
        // This allows gestures to transform the entire graph by manipulating the root
        const graphRoot = this.context.getScene().getTransformNodeByName("graph-root");
        if (graphRoot) {
            this.#anchor.parent = graphRoot;
        }

        // Add metadata for XR controller raycasting
        // IMPORTANT: For InstancedMesh, we must set metadata on the INSTANCE, not spread from source
        built.metadata = {
            graphNode: this,
            styleId: paint.meshKey,
            nodeId: this.id,
            // A mesh channel, so a new order builds a new mesh: a pick in 3D honors it among flat nodes (PickService)
            drawOrder: o.shape?.drawOrder,
        };

        this.syncBorder(fit.meshKey, fit.style);
        this.syncDecorations(fit.meshKey, fit.style);

        // create label
        this.syncLabel(o, true);
        this.syncTooltip();

        // Everything that lives on the instance rather than in its source: the color, the
        // outline and the glow. See applyInstancePaint.
        this.applyInstancePaint(o, paint.color);

        NodeBehavior.addDefaultBehaviors(this, this.opts);

        NodeShaderDrawing.peek(this.context.getScene())?.arrived(this, this.opts.arrivedAt);
    }

    /**
     * How far this node's drawn surface is from its center, when that distance is the same in
     * every direction -- and null when it is not, or cannot be trusted to be.
     *
     * WHAT IT IS FOR. An edge has to stop at the node's surface, and for a shape that is round
     * from every side that point is one radius along the line, which is arithmetic. For anything
     * else the only honest answer is to intersect the drawn geometry, which is what a null sends
     * the caller back to.
     *
     * COMPUTED ONCE PER MESH, because every edge on this node would otherwise ask the same
     * question every frame: at ten edges a node that is twenty bounding-box reads per node per
     * frame for an answer that changes only when the node is rebuilt. Measured on a live layout
     * of two thousand nodes, asking per edge cost 13 ms a frame against 4 ms for asking once.
     * @returns The radius in world units, or null when this node is not round.
     */
    get roundRadius(): number | null {
        const batched = this.batchTable;
        if (batched !== null) {
            const { round } = batched.extentOf(this.row);
            return round === null ? null : exactOf(round, this.roundRadiusValue);
        }

        // The scale too: `node.sizeSpace` rescales a node mesh as the camera moves, and its edges
        // must stop at the surface it is drawn with.
        if (this.roundRadiusMesh === this.#anchor && this.roundRadiusScale === this.#anchor.scaling.x) {
            return this.roundRadiusValue;
        }

        this.roundRadiusMesh = this.#anchor;
        this.roundRadiusScale = this.#anchor.scaling.x;
        this.roundRadiusValue = this.measureRoundRadius();

        return this.roundRadiusValue;
    }

    /**
     * How far this node's border reaches past its outline, in the units its position is laid out
     * in: zero for a node with no border. An edge stops this much further out than the node's
     * surface, so its line meets the border rather than running across it.
     * @returns The border's width.
     * @internal
     */
    get borderReach(): number {
        return this.border === null ? 0 : this.borderWidth;
    }

    /**
     * How far past where a line leaving this node in a direction crosses its drawn fill the line stops: to the outer
     * edge of its border. {@link Node.borderReach} for most nodes; but a polygon under a border drawn in from its
     * outline (inside, or centered) has its fill drawn in by the inset on each side of its box, so at a slanted side
     * the fill lies less than the inset inside the outline along the line, and the line stops on the outline plus
     * what of the border reaches past it, never more than {@link Node.borderReach}. A 27-wide triangle with an inside
     * border of 6 left at its middle 3 beyond the outline before; Cytoscape desktop ends it on the outline (issue
     * #7566).
     * @param dir - The unit direction the line leaves in, in the units the node's position is laid out in.
     * @returns The distance.
     * @internal
     */
    borderReachAlong(dir: Xyz): number {
        const reach = this.borderReach;
        const inset = reach > 0 ? this.fillInset() : 0;
        if (inset <= 0) {
            return reach;
        }
        const { value: outline, drawn } = this.builtReachOutline();

        // the fill as drawn is the outline drawn in by the inset on every side, not the box shrunk by it: the line
        // runs from where it leaves that fill to where it crosses the shape's own outline. An ellipse's too: drawn in,
        // it is not the ellipse in the shrunk box but further in toward the ends of a flat one, and a line run the
        // border's width from where it left the fill stopped short of where it stops on the ellipse in the shrunk box
        // (cx-radiation-bibliography 359 -> 110, issue #10648)
        const own = this.#anchor.scaling;
        const [x, y] = [dir.x / Math.abs(own.x), dir.y / Math.abs(own.y)];
        const fromFill = drawn === null ? 0 : rayReach(drawn.fill, x, y);
        if (drawn !== null && fromFill > 0) {
            const box = this.outlineHalfExtents;
            // never further than the border's width past the shape drawn in to its box shrunk by the inset, as below
            const flat = outline ?? this.shapeType === "ellipse";
            const shrunk = surfaceReach(dir, { x: box.x - inset, y: box.y - inset, z: box.z }, null, flat);
            const past = rayReach(drawn.outline, x, y) - fromFill + reach - inset;
            return Math.max(0, Math.min(shrunk + reach - fromFill, past));
        }
        if (outline === null) {
            return reach;
        }

        const toOutline =
            surfaceReach(dir, this.outlineHalfExtents, null, outline) -
            surfaceReach(dir, this.drawnHalfExtents, null, outline);
        // never further out than the border's width along the line: across a side the line meets at a shallow
        // angle the outline lies far along it, and Cytoscape desktop's line stops inside it there
        // (cx-radiation-bibliography, a hexagon and two round rectangles met nearly edge on)
        return Math.min(reach, Math.max(0, toOutline + reach - inset));
    }

    /**
     * The box this node takes up in the world, for framing the graph: its drawn mesh's world
     * bounding box, grown by its border. Measured from the box itself rather than as its center
     * plus or minus one half-size, because a tetrahedron, a cone or a polygon is not centered on
     * its position: framed as centered, the point of a tetrahedron above its center fell outside
     * the view (issue #3087). In world units, so an XR gesture's scale of the graph root counts.
     * @returns The box's lowest and highest corners.
     * @internal
     */
    framingBounds(): { min: Vector3; max: Vector3 } {
        this.followRow();
        if (this.#anchor.isDisposed()) {
            const pos = this.#anchor.getAbsolutePosition();
            const half = new Vector3(this.size / 2, this.size / 2, this.size / 2);
            return { min: pos.subtract(half), max: pos.add(half) };
        }

        this.syncWorldMatrix();
        const box = this.bounds().boundingBox;
        // The half-size from the mesh's own extent and scaling, not from the world box Babylon keeps in
        // single precision: the same node measured twice frames the same. A node mesh is not turned,
        // so only the graph root's scale (an XR gesture) stands between the two.
        const root = this.#anchor.parent instanceof TransformNode ? this.#anchor.parent.absoluteScaling : null;
        const scale = this.#anchor.scaling;
        // A group's face is grown for the camera it was drawn under (see `drawAsGroup`): counted
        // grown, the framing depended on where the camera stood before it, and the same file was
        // framed at two zooms (issue #4088). Its box is measured without that growth.
        const far = this.drawnAsGroup ? this.groupFar : 1;
        // A border in screen pixels (`border.screenWidth`) is not counted: its reach in the scene
        // depends on the zoom, so counting it made the box depend on the camera that frames it.
        // The first framing measured the ring built for the camera before it, the ring was then
        // rebuilt for the new zoom, and whether a second framing came along to measure that one
        // decided the zoom: the same file drew two pictures. The cameras' fit padding covers the
        // few pixels.
        const reach = this.sceneBorderReach;
        // In single precision, as the row table holds a batched row's half extents: counted in double, a graph
        // loaded as objects framed its camera a float's step from the same graph loaded batched (issue #9626).
        const along = (axis: "x" | "y" | "z", grown: number): number =>
            Math.fround((box.extendSize[axis] * Math.abs(scale[axis])) / grown + reach) * Math.abs(root?.[axis] ?? 1);
        const half = new Vector3(along("x", far), along("y", far), along("z", 1));
        return { min: box.centerWorld.subtract(half), max: box.centerWorld.add(half) };
    }

    /**
     * The farthest {@link Node.framingBounds} reaches from this node's position on any axis, in the units its position
     * is laid out in (inside the graph root): what a box around the layout's positions grows by to hold this node.
     * Read from the mesh's own extent and scaling, so it computes no world matrix. A group's face is not measured here.
     * @returns The reach.
     * @internal
     */
    framingReach(): number {
        if (this.#anchor.isDisposed()) {
            return this.size / 2;
        }

        const { minimum, maximum } = (this.#mesh ?? this.#source).getBoundingInfo();
        const scale = this.#anchor.scaling;
        const border = this.sceneBorderReach;
        let widest = 0;
        for (const axis of ["x", "y", "z"] as const) {
            const s = Math.abs(scale[axis]);
            const half = Math.fround(((maximum[axis] - minimum[axis]) / 2) * s + border);
            widest = Math.max(widest, (Math.abs(maximum[axis] + minimum[axis]) / 2) * s + half);
        }

        return widest;
    }

    /**
     * Bring the anchor's world matrix (and its world bounds) up to date with where the node is now, computing only what
     * changed. Babylon refreshes world matrices only while it renders, and between renders it answers an unforced
     * `computeWorldMatrix` from the last render even when the node has moved since, so framing has to make it
     * recompute. Forcing it (`computeWorldMatrix(true)`) did that, but also forced the graph root above every node:
     * each forced root bumped its child counter, so every other node's matrix went stale again and was computed a
     * second time by the render. On a 20,000-node graph that was the root 20,000 times and every node twice a frame
     * (issue #9420). Here the root is computed only when it is itself stale, and a node only when it moved, scaled or
     * its root did.
     * @returns The anchor's world matrix.
     */
    private syncWorldMatrix(): Matrix {
        const anchor = this.#anchor;
        const { parent } = anchor;
        // The root only when it is itself out of date: an anchor merely computed before the root's last compute is
        // brought up to date by its own compute below, while forcing a root that was current bumped its child counter
        // and left every other node's matrix to compute again, about 45 ms on the next pick at 99,000 nodes once
        // hovering a node had asked where it is drawn (issue #10116).
        if (parent !== null && !parent.isSynchronized()) {
            parent.computeWorldMatrix(true);
        }

        if (!anchor.isSynchronized()) {
            // Dirty, so the unforced compute below cannot answer from the last render.
            anchor.markAsDirty();
        }

        return anchor.computeWorldMatrix();
    }

    /**
     * {@link Node.borderReach} without a border drawn in screen pixels (`border.screenWidth`),
     * whose reach in the scene changes with every zoom: what framing and layout count.
     * @returns The reach.
     */
    private get sceneBorderReach(): number {
        return this.screenBorder ? 0 : this.borderReach;
    }

    /**
     * Whether this node's border is drawn in screen pixels (`border.screenWidth`), so {@link Node.borderReach} changes
     * with the zoom and {@link Node.layoutRadius} leaves it out.
     * @returns True for a screen-pixel border.
     * @internal
     */
    get screenBorder(): boolean {
        return typeof this.borderBuilt?.scale === "number";
    }

    /**
     * How wide a node's border is drawn, in the scene: its width, except that an inside border is drawn narrower on a
     * small node.
     * @param style - The resolved style.
     * @param border - The border drawn (a screen-pixel border already in scene units).
     * @param perSize - The shape's extent per unit of size.
     * @param pastFill - Read as how far it reaches past the drawn fill mesh: on a solid in 3D, whose fill keeps its
     *   plain size under an inside or centered border, only the border's outer edge past the outline.
     * @returns The width.
     */
    private drawnBorderWidth(
        style: NodeStyleConfig,
        border: NodeStyleConfig["border"],
        perSize: number,
        pastFill = false,
    ): number {
        if ((border?.position ?? "outside") === "outside") {
            return (border?.width ?? 0) * perSize;
        }
        const extents = NodeMesh.extentsOf(style.shape ?? {}, Math.max(style.shape?.size ?? this.size, 1e-3));
        return pastFill
            ? NodeMesh.drawnFit(style.shape, border, extents, this.context.is2D()).ring
            : NodeMesh.borderFit(style.shape, border, extents).ring;
    }

    /**
     * The border to draw and the mesh key to draw it under: a screen-pixel border turned into scene units at the
     * current zoom, under a key of its own per zoom step; any other border as it is, under the node's key.
     * @param meshKey - The source mesh key the node is drawn under.
     * @param border - The resolved style's border.
     * @param scale - Screen pixels per unit of the node's mesh ({@link Node.screenScale}), or null when the border is
     *     not in screen pixels.
     * @param perSize - The shape's extent per unit of size.
     * @returns The border and its mesh key.
     */
    private scaledBorder(
        meshKey: string,
        border: NodeStyleConfig["border"],
        scale: number | null,
        perSize: number,
    ): { border: NodeStyleConfig["border"]; key: string } {
        if (scale === null || border?.screenWidth === undefined) {
            return { border, key: meshKey };
        }
        // Never wider than the node, as vis-network caps it (NodeBase.initContextForDraw). The ring is built in the
        // node's mesh, which the view then scales by its size space (#wholeScale): both widths are in the mesh's units,
        // not the scene's (#10407).
        const box = this.bounds().boundingBox.extendSize;
        const view = Math.abs(this.#wholeScale) || 1;
        const across =
            (2 * Math.min(box.x * Math.abs(this.#anchor.scaling.x), box.y * Math.abs(this.#anchor.scaling.y))) / view;
        // ponytail: a ring per style and zoom step stays in the mesh cache until the scene
        // goes; a reader zooms over a few dozen steps, so it is a few dozen small rings.
        return {
            border: { ...border, width: Math.min(border.screenWidth / scale, across) / perSize },
            key: `${meshKey}|screen${String(scale)}`,
        };
    }

    /**
     * What a border is built from at the current zoom: the screen scale of a screen-pixel border, the dash floor's
     * scale ({@link Node.dashFloorScale}), the border in scene units, its mesh key and its drawn width.
     * @param meshKey - The source mesh key the node is drawn under.
     * @param style - The resolved style.
     * @returns The plan.
     */
    private borderPlan(
        meshKey: string,
        style: NodeStyleConfig,
    ): {
        scale: number | null;
        dashScale: number | null;
        border: NodeStyleConfig["border"];
        key: string;
        width: number;
    } {
        const scale = this.screenScale(style);
        const perSize = NodeMesh.extentPerSize(style.shape);
        const { border, key } = this.scaledBorder(meshKey, style.border, scale, perSize);
        const width = this.drawnBorderWidth(style, border, perSize);
        const outerWidth = (style.outerBorder?.width ?? 0) * perSize;
        return { scale, dashScale: this.dashFloorScale(style, width, outerWidth), border, key, width };
    }

    /**
     * The shortest one width of the built border's pattern is drawn, in scene units: the floor in screen pixels at
     * the zoom it was built for, or undefined when its pattern is not floored.
     * @returns The unit, or undefined.
     */
    private get dashUnit(): number | undefined {
        const dashScale = this.borderBuilt?.dashScale ?? null;
        return dashScale === null ? undefined : PATTERN_UNIT_FLOOR_PX / dashScale;
    }

    /**
     * The screen pixels one scene unit is drawn as here (rounded as {@link Node.screenScale} rounds it) when a dashed,
     * dotted or dash-dot border or outer border is narrower than {@link PATTERN_UNIT_FLOOR_PX} on screen, so its
     * pattern is measured in that floor rather than in its width; null when no pattern is that thin.
     * @param style - The resolved style.
     * @param width - The border's drawn width, in scene units.
     * @param outerWidth - The outer border's width, in scene units.
     * @returns The rounded scale, or null.
     */
    private dashFloorScale(style: NodeStyleConfig, width: number, outerWidth: number): number | null {
        const widths = [
            isPatternedBorder(style.border?.style) ? width : 0,
            isPatternedBorder(style.outerBorder?.style) ? outerWidth : 0,
        ].filter((w) => w > 0);
        if (widths.length === 0) {
            return null;
        }
        const ppu = this.roundedPixelsPerUnit();
        return Math.min(...widths) * ppu < PATTERN_UNIT_FLOOR_PX ? ppu : null;
    }

    /**
     * How far the built border and outer border reach past the fill: the border's ring, and the outer
     * border past it by its offset, then each of its rings (`outerBorder.count`) and the offsets between
     * them, as NodeMesh.createOuterBorder lays them.
     * @param style - The resolved style.
     * @param ring - The border's drawn width.
     * @returns The reach, in the fill's units.
     */
    private drawnBorderReach(style: NodeStyleConfig, ring: number): number {
        const own = this.border === null ? 0 : ring;
        if (this.outerBorder === null) {
            return own;
        }
        const perSize = NodeMesh.extentPerSize(style.shape);
        const width = (style.outerBorder?.width ?? 0) * perSize;
        const offset = (style.outerBorder?.offset ?? 0) * perSize;
        const count = Math.max(1, Math.floor(style.outerBorder?.count ?? 1));
        return Math.max(own, ring + offset + (count - 1) * (width + Math.max(0, offset)) + width);
    }

    /**
     * Build this node's border from its style, as a child of its mesh so it moves, hides and is
     * disposed with the node. Called after every new mesh: the old border went with the old mesh.
     * @param meshKey - The source mesh key the node is drawn under.
     * @param style - The resolved style.
     */
    private syncBorder(meshKey: string, style: NodeStyleConfig): void {
        this.groupBorderSource?.dispose();
        this.groupBorderSource = null;
        const { scale, dashScale, border, key } = this.borderPlan(meshKey, style);
        // a patterned ring drawn with its pattern floored is cached per zoom step, as a screen-pixel border is
        const styleId = dashScale === null ? key : `${key}|dash${String(dashScale)}`;
        this.borderBuilt = { meshKey, style, scale, dashScale };
        const { dashUnit } = this;
        // how far the ring reaches past the drawn fill, where an edge stops and a halo starts
        this.borderWidth = this.drawnBorderWidth(style, border, NodeMesh.extentPerSize(style.shape), true);
        this.border = NodeMesh.createBorder(
            this.context.getMeshCache(),
            { styleId, is2D: this.context.is2D(), size: this.size, dashUnit },
            { shape: style.shape, border },
            this.#anchor as AbstractMesh,
            this.context.getScene(),
        );

        if (this.border !== null) {
            this.border.parent = this.#anchor;
            this.border.position.setAll(0);
        }

        if (this.outerBorder !== null && !this.outerBorder.isDisposed()) {
            this.outerBorder.dispose();
        }

        this.outerBorder = NodeMesh.createOuterBorder(
            this.context.getMeshCache(),
            { styleId, is2D: this.context.is2D(), size: this.size, dashUnit },
            { shape: style.shape, border, outerBorder: style.outerBorder },
            this.#anchor as AbstractMesh,
            this.context.getScene(),
        );

        if (this.outerBorder !== null) {
            this.outerBorder.parent = this.#anchor;
            this.outerBorder.position.setAll(0);
        }
        this.outlineReach = this.drawnBorderReach(style, this.borderWidth);

        for (const kind of ["underlay", "overlay"] as const) {
            const old = this[kind];
            if (old !== null && !old.isDisposed()) {
                old.dispose();
            }

            const halo = NodeMesh.createHalo(
                this.context.getMeshCache(),
                { styleId: key, is2D: this.context.is2D(), size: this.size },
                { shape: style.shape, border },
                style[kind],
                kind,
                this.#anchor as AbstractMesh,
                this.context.getScene(),
            );
            if (halo !== null) {
                halo.parent = this.#anchor;
                halo.position.setAll(0);
            }

            this[kind] = halo;
        }

        for (const layer of this.shadow) {
            if (!layer.isDisposed()) {
                layer.dispose();
            }
        }
        this.shadow = NodeMesh.createShadow(
            this.context.getMeshCache(),
            { styleId: key, is2D: this.context.is2D(), size: this.size },
            { shape: style.shape, border },
            style.shadow,
            this.#anchor as AbstractMesh,
            this.context.getScene(),
        );
        for (const layer of this.shadow) {
            layer.parent = this.#anchor;
            layer.position.setAll(0);
        }
    }

    /**
     * Build what this node draws over its face (its pie, stripes and image) from its style, as
     * children of its mesh, so they move, hide and are disposed with the node. Called after every
     * new mesh: the old ones went with the old mesh.
     * @param meshKey - The source mesh key the node is drawn under.
     * @param style - The resolved style.
     */
    private syncDecorations(meshKey: string, style: DecoratedStyle): void {
        for (const old of this.decorations) {
            if (!old.isDisposed()) {
                old.dispose();
            }
        }

        const { pieces, image, glyph } = createNodeDecorations(
            this.context.getMeshCache(),
            `${meshKey}-${this.context.is2D() ? "2d" : "3d"}`,
            style,
            this.size,
            this.#anchor as AbstractMesh,
            this.context.getScene(),
            (ref, failed) => {
                publishImageFailure(this.context.getSession?.(), ref, failed);
            },
        );
        this.decorations = [pieces, image, glyph].filter((m): m is InstancedMesh => m !== null);
        // A node with no body is what it draws over its face, so a point on its picture picks it (issue #10680), as
        // a text-only node's words do (Node.textIsNode).
        const bodiless = style.shape?.type === "none";
        for (const mesh of this.decorations) {
            mesh.parent = this.#anchor;
            mesh.position.setAll(0);
            if (bodiless) {
                mesh.isPickable = true;
                mesh.metadata = { nodeId: this.id };
            }
        }
    }

    /**
     * What this node draws over its face, for a reader of the drawing: each piece's kind and its
     * box in the node mesh's own plane.
     * @returns The pieces, the colored ones first.
     * @internal
     */
    get decorationPieces(): readonly NodeDecorationPiece[] {
        return this.decorations.flatMap((mesh) => {
            const source = "sourceMesh" in mesh ? (mesh as InstancedMesh).sourceMesh : mesh;
            return (source.metadata as Partial<NodeDecorationMetadata> | null)?.nodePieces ?? [];
        });
    }

    /**
     * The screen pixels one unit of the node's own mesh is drawn as where this node is (a scene unit times the view
     * scale its size space draws it at), rounded to 1/16 of a doubling, for a style whose border is in screen pixels;
     * null for any other.
     * @param style - The style the border is built from.
     * @returns The rounded scale, or null.
     */
    private screenScale(style: NodeStyleConfig): number | null {
        return style.border?.screenWidth === undefined ? null : this.roundedPixelsPerUnit(this.#wholeScale);
    }

    /**
     * The screen pixels one scene unit is drawn as where this node is, rounded to 1/16 of a doubling.
     * @param factor - A scale to multiply it by before it is rounded.
     * @returns The rounded scale; 1 with no camera.
     */
    private roundedPixelsPerUnit(factor = 1): number {
        const camera = this.context.getScene().activeCamera;
        // In CSS pixels, as a program drawing on a page counts them: a render pixel is a fraction
        // of one on a high-density screen.
        const ppu = camera
            ? pixelsPerUnit(camera, this.#anchor.getAbsolutePosition()) *
              camera.getEngine().getHardwareScalingLevel() *
              Math.abs(factor)
            : 0;

        // ponytail: the scale of the scene's root (an XR gesture's) is not divided out; a border
        // drawn in a headset is as wide as the root's scale makes it.
        return ppu > 0 ? 2 ** (Math.round(Math.log2(ppu) * 16) / 16) : 1;
    }

    /**
     * Rebuild a border drawn in screen pixels when the camera now draws it at another width on
     * screen, and a dashed, dotted or dash-dot border whose pattern the zoom took under or over its
     * floor in screen pixels ({@link Node.dashFloorScale}). Called by the update loop on a frame the
     * camera moved; does nothing for a node with neither.
     *
     * The ring's reach is where this node's edges end, so the caller re-trims them when this
     * answers true (#3532). A layout is not woken: it spaces nodes by `layoutRadius`,
     * which leaves this border out.
     * @returns Whether the border's reach changed.
     * @internal
     */
    refreshScreenBorder(): boolean {
        const built = this.borderBuilt;
        const patterned =
            isPatternedBorder(built?.style.border?.style) || isPatternedBorder(built?.style.outerBorder?.style);
        if (built === null || (built.scale === null && !patterned) || this.#anchor.isDisposed()) {
            return false;
        }

        const plan = this.borderPlan(built.meshKey, built.style);
        if (plan.scale === built.scale && plan.dashScale === built.dashScale) {
            return false;
        }

        const before = this.borderReach;
        this.border?.dispose();
        this.syncBorder(built.meshKey, built.style);
        // a group's ring is drawn at its box's size (fitGroupChildren), which the new border is not yet
        const box = this.drawnAsGroup ? this.context.getLayoutManager().groupBox(this.id) : undefined;
        if (box !== undefined) {
            this.drawAsGroup(box);
        }
        const moved = this.borderReach !== before;
        // the halo's band starts past the border, so it is grown again round the rebuilt one: a 2D halo's band is
        // built into its source (applyFlatHalo), so it is drawn again from the source for the new reach
        if (moved && this.halo?.isEnabled() === true && !this.halo.isDisposed()) {
            if (
                this.haloKey !== null &&
                this.haloKey !== this.haloSourceKey(this.haloLook() ?? this.selectionStyle())
            ) {
                this.syncHalo();
            } else {
                this.scaleHalo(this.halo);
                this.syncOverlayPositions();
            }
        }
        return moved;
    }

    /**
     * Work out whether this node is round, and how big, from the geometry rather than the name.
     *
     * THE NAME IS NOT THE GUARANTEE. Two things would make a shape called "sphere" the wrong
     * thing to trim an edge against, and neither changes its name: a node drawn under a scale
     * that is not the same in every direction is an ellipsoid, and the shape registry lets a
     * creator be replaced, so the name says what was asked for rather than what was built. The
     * center matters too -- the arithmetic measures out from `mesh.position`, which is the middle
     * of the drawn shape only because Babylon builds both round shapes centered on their own
     * origin. All three are read in LOCAL space, which needs no up-to-date world matrix.
     * @returns The radius, or null.
     */
    private measureRoundRadius(): number | null {
        // A model (a user's car or statue) is not round: its edges end where a ray meets its parts (drawnRayHit).
        if (this.drawnModel !== null) {
            return null;
        }

        // An unnamed shape is not assumed to be anything. `NodeMesh.create` throws for a type it
        // does not know, so a node that is drawn always has one.
        if (this.shapeType === undefined || !ROUND_SHAPES.has(this.shapeType)) {
            return null;
        }

        // THE BOX'S HALF-WIDTH, NOT THE BOUNDING SPHERE'S RADIUS. Babylon fits its bounding
        // sphere around the bounding BOX, so for a node drawn at radius 0.75 it reads 1.299 --
        // the half-diagonal. Trimming a line there stops it well outside its node with a visible
        // gap, which is what the first version of this did.
        const box = this.bounds().boundingBox;
        const { extendSize } = box;
        const radius = extendSize.x;

        if (radius <= 0) {
            return null;
        }

        const tolerance = radius * 0.01;

        if (Math.abs(extendSize.y - radius) > tolerance || Math.abs(extendSize.z - radius) > tolerance) {
            return null;
        }

        const { center } = box;

        if (Math.abs(center.x) > tolerance || Math.abs(center.y) > tolerance || Math.abs(center.z) > tolerance) {
            return null;
        }

        const { scaling } = this.#anchor;

        // in 2D the depth is not scaled with the view (wholeDepthScale), and a line in the drawing's plane never meets it
        const depthDiffers = !this.context.is2D() && Math.abs(scaling.x - scaling.z) > 1e-6;
        if (Math.abs(scaling.x - scaling.y) > 1e-6 || depthDiffers) {
            return null;
        }

        return radius * Math.abs(scaling.x);
    }

    /**
     * Updates the node's mesh position and style based on layout engine and style changes.
     * Handles mesh recreation if disposed.
     */
    update(): void {
        // A DELIBERATELY disposed node must never be resurrected here. The recreate-on-disposed
        // branch below exists for the 2D/3D mode switch, which disposes meshes out from under
        // live nodes; it cannot tell that case apart from a node this graph has finished with.
        // SelectionManager.selectedNode keeps a hard reference to a Node after its dataset is
        // dropped, and the layout engine keeps them after DataManager.dispose() (clear() takes
        // them out of it, #121); both call update(), so without this guard a dropped node's mesh
        // would silently be rebuilt on the next frame or the next deselect.
        if (this.disposed) {
            return;
        }

        const stats = this.context.getStatsManager();
        stats.startMeasurement("Node.update");
        try {
            this.followLayout();
        } finally {
            stats.endMeasurement("Node.update");
        }
    }

    /**
     * Place the node where the layout says, or follow a drag: the measured part of `update`.
     */
    private followLayout(): void {
        // Check if mesh was disposed (e.g., from 2D/3D mode switch) and recreate it.
        if (this.#anchor.isDisposed()) {
            this.updateStyle();
        }

        if (this.dragging) {
            this.syncOverlayPositions();
            return;
        }

        const layoutManager = this.context.getLayoutManager();
        const { layoutEngine } = layoutManager;

        // A node the working graph hides was never handed to the engine: it is drawn where it was.
        const pos = layoutEngine === undefined ? undefined : layoutEngineInternals.positionOf(layoutEngine, this);
        const box = layoutManager.groupBox(this.id);
        // A node becomes, or stops being, a group following its members after it is painted (the
        // groups arrive with the file, the behavior can turn them off): draw it again as one.
        if ((box !== undefined) !== this.drawnAsGroup) {
            this.updateStyle();
        }

        if (box !== undefined) {
            this.drawAsGroup(box);
        } else if (pos) {
            // A layout transition draws the node on its way to the layout's answer; with none,
            // the answer itself, in one frame.
            const at = transitionsOf(layoutManager)?.place(this, pos) ?? pos;
            this.placeAtLayout(at);
        }

        this.syncXlabelPlace();
        this.syncOverlayPositions();
    }

    /**
     * Draw a group that follows its members over their box, behind them: stretched across the
     * box's width and height, thin, and set at the box's far face (the camera looks along +z in
     * both views), so every member, edge and label is drawn in front of it. Its row keeps the
     * box's center; only the drawing sits back.
     * @param box - The box, from `LayoutManager.groupBox`.
     */
    private drawAsGroup(box: GroupBox): void {
        const { extendSize } = this.bounds().boundingBox;
        const { half, center } = box;
        const thin = GROUP_DEPTH_RATIO * Math.min(half.x, half.y);
        const back = center.z + half.z + thin;
        // Seen in perspective from in front, a face set back looks smaller: grown by the ratio of
        // the two distances, it covers the box its members make on screen. An orthographic view
        // (2D) has no perspective, so nothing is grown there: growing it by where that camera sits
        // drew the group larger before the view was framed than after (issue #3107).
        const camera = this.#anchor.getScene().activeCamera;
        const eye = camera?.mode === Camera.ORTHOGRAPHIC_CAMERA ? undefined : camera?.position.z;
        const far = eye !== undefined && eye < center.z ? (back - eye) / (center.z - eye) : 1;
        // A round shape is grown to the ellipse through the box's corners, so a member in a
        // corner is still inside it -- unless the style sizes the group (a Cytoscape.js compound
        // parent), whose shape is drawn in its box, as Cytoscape.js draws it.
        const round = this.shapeType === "ellipse" && this.drawnStyle?.group === undefined;
        const grow = round ? far * Math.SQRT2 : far;
        this.groupFar = far;
        this.groupEye = eye;
        const scale = (want: number, local: number): number => (local > 0 ? want / local : 1);
        const stretch = this.#anchor.scaling;
        const before = stretch.clone();
        stretch.set(scale(half.x * grow, extendSize.x), scale(half.y * grow, extendSize.y), scale(thin, extendSize.z));
        this.setMeshPosition(center.x, center.y, back);
        this.measureRow();
        const refit =
            this.border !== this.groupBorder ||
            !stretch.equalsWithEpsilon(before, GROUP_RESIZE_EPSILON * stretch.length());
        if (refit) {
            this.fitGroupChildren(2 * half.x * grow, 2 * half.y * grow, 2 * thin);
        }

        const mesh = this.#mesh;
        // a repaint that only moved the instance to another source (`moveTo`) draws it stretched again
        if (mesh instanceof InstancedMesh && (refit || mesh.sourceMesh !== this.groupFill)) {
            this.fitGroupFill(mesh, 2 * half.x * grow, 2 * half.y * grow, 2 * thin);
        }
    }

    /**
     * Draw a group's fill at its box's size, as its border is: from a source of its own, built at the box's size and
     * shrunk by the stretch, so a rounded rectangle keeps its corners' radius rather than stretching them into long
     * ellipses with the box (issue #8194).
     * @param mesh - The group's instance.
     * @param width - The box's drawn width.
     * @param height - Its drawn height.
     * @param depth - Its drawn depth.
     */
    private fitGroupFill(mesh: InstancedMesh, width: number, height: number, depth: number): void {
        const from = mesh.sourceMesh;
        const shared = from === this.groupFill ? (this.groupFillKeep?.sourceMesh ?? from) : from;
        const fill = NodeMesh.createGroupFill(
            shared,
            this.drawnStyle?.shape,
            { x: width, y: height, z: depth },
            this.#anchor.scaling,
            this.context.is2D(),
        );
        if (fill === null) {
            return;
        }

        moveInstance(mesh, fill);
        // The same box as the shared source's, which it is but for float32 rounding of the rebuilt vertices: the
        // group's size is read off it (drawAsGroup's stretch, drawnHalfExtents), and must not move by a rebuild.
        const { minimum, maximum } = shared.getBoundingInfo();
        mesh.buildBoundingInfo(minimum, maximum, mesh.worldMatrixFromCache);
        if (from !== this.groupFill) {
            // The shared source stays alive under a hidden instance: the mesh cache disposes a source with no
            // instance left, and its material with it, which the group's own fill is drawn with (as groupBorderSource).
            this.groupFillKeep?.dispose();
            this.groupFillKeep = NodeMesh.keepSource(from);
        }

        this.groupFill?.dispose(false, false);
        this.groupFill = fill;
    }

    /** Dispose a group's own fill source and the hidden instance keeping its shared source; see {@link fitGroupFill}. */
    private dropGroupFill(): void {
        this.groupFill?.dispose(false, false);
        this.groupFill = null;
        this.groupFillKeep?.dispose();
        this.groupFillKeep = null;
    }

    /**
     * Whether this node is drawn as a group grown for a camera height other than the active
     * camera's: the camera moved (a zoom to fit, a reader's orbit) after the group was last drawn,
     * so its face no longer covers its members' box on screen until it is drawn again.
     * @returns True when it should be drawn again.
     * @internal
     */
    get groupDrawnForAnotherCamera(): boolean {
        if (!this.drawnAsGroup || this.#anchor.isDisposed()) {
            return false;
        }

        const camera = this.#anchor.getScene().activeCamera;
        const eye = camera?.mode === Camera.ORTHOGRAPHIC_CAMERA ? undefined : camera?.position.z;
        return eye !== this.groupEye;
    }

    /**
     * Keep a stretched group's border and label at the size its style gives, rather than stretched
     * with its box: the border is rebuilt at the box's size and the label re-attached, each under
     * the inverse of the box's stretch. Called only when the box's size changes.
     * @param width - The box's drawn width.
     * @param height - Its drawn height.
     * @param depth - Its drawn depth.
     */
    private fitGroupChildren(width: number, height: number, depth: number): void {
        const { scaling } = this.#anchor;
        const inverse = new Vector3(1 / scaling.x, 1 / scaling.y, 1 / scaling.z);
        const old = this.border;
        const style = this.drawnStyle;
        const ring =
            old === null || style === null
                ? null
                : NodeMesh.createGroupBorder(
                      { shape: style.shape, border: style.border },
                      { x: width, y: height, z: depth },
                      this.context.is2D(),
                      this.context.getScene(),
                      this.dashUnit,
                  );
        if (old !== null && ring !== null) {
            // The cached border's material, shared: the ring's own disposal never takes it. The
            // cached instance is hidden rather than disposed, because the cache disposes a source
            // with no instance left -- and its material with it -- on the next repaint's prune,
            // which drew every group whose ring was built before that prune with no outline at all
            // (issue #3478).
            ring.material = old.material;
            ring.parent = this.#anchor;
            ring.scaling.copyFrom(inverse);
            if (old === this.groupBorder) {
                old.dispose(false, false);
            } else {
                old.setEnabled(false);
                this.groupBorderSource = old;
            }
            this.border = ring;
            this.groupBorder = ring;
        }

        // ponytail: a group's box is stretched over its members, so its outer border would be stretched with it; it
        // is left off a group until the ring is rebuilt at the box's size as the border is
        this.outerBorder?.dispose();
        this.outerBorder = null;
        this.underlay?.dispose();
        this.underlay = null;
        this.overlay?.dispose();
        this.overlay = null;
        for (const layer of this.shadow) {
            layer.dispose();
        }
        this.shadow = [];

        this.label?.reattach();
        this.xlabelLabel?.reattach();
    }

    /**
     * Put this node's mesh at a point. The ONLY place a node mesh's position is written: the
     * `local/node-position-funnel` lint rule reports any other, so the writers stay few and
     * visible. A 2D view needs every node on Z = 0, and each extra writer would be one more place
     * to re-apply that by hand.
     * @param x - scene-unit x
     * @param y - scene-unit y
     * @param z - scene-unit z
     * @internal
     */
    setMeshPosition(x: number, y: number, z: number): void {
        notePlaced(this, true);
        const at = this.#anchor.position;
        if (at.x !== x || at.y !== y || at.z !== z) {
            nodeMeshMoves.count++;
        }

        at.set(x, y, z);
        const table = this.batchTable;
        const held = table?.isHeld(this.row);
        this.rowTable?.place(this.row, x, y, z);
        // A batched row held off its layout place stays on the roster until it is back on it.
        if (table !== null && table.isHeld(this.row) !== held) {
            this.context.getNodeBatches?.()?.rewalk(this);
        }
        this.shaderDrawing?.moved(this, x, y, z);
        // The overlays follow here, not only in update(): over a settled layout the update loop
        // visits no node, so a dragged node's halo stayed where the drag began until the drop.
        this.syncOverlayPositions();
    }

    /**
     * Where the node is drawn, in graph-root's space: live, so read it and never write it
     * ({@link Node.setMeshPosition} is the only way to move a node). Code outside this class reads
     * this and the other `drawn*` members, never `mesh`: the `local/node-mesh-funnel` lint rule
     * reports any other read, so a node can later be drawn with no mesh of its own.
     * @returns The position.
     * @internal
     */
    get drawnPosition(): Readonly<Vector3> {
        // A held row was put by setMeshPosition, which wrote the anchor exactly; the table keeps it
        // only to 32 bits, and an edge trimmed from the rounded point is drawn a hair off the object path's.
        const table = this.batchTable;
        return table === null || table.isHeld(this.row) ? this.#anchor.position : table.centerOf(this.row);
    }

    /**
     * Where the node is drawn, in world space.
     * @returns The position.
     * @internal
     */
    get drawnWorldPosition(): Vector3 {
        if (this.batchSource !== null) {
            const center = rowScanOf(this.context.getScene())?.worldCenter(this.row);
            if (center !== undefined) {
                return center;
            }
        }

        this.followRow();
        this.syncAnchorMatrix();
        return this.#anchor.getAbsolutePosition();
    }

    /**
     * Bring the anchor's world matrix up to date when it moved since Babylon last computed it. An unforced
     * `computeWorldMatrix` returns the matrix cached earlier in the same render id even after a move: an anchor-only
     * node measured at the template's place (`bounds`) and placed at its layout position in that render id kept
     * reading the template's place, and "pivot" sized it from there (#10018).
     * @returns The matrix.
     */
    private syncAnchorMatrix(): Matrix {
        const anchor = this.#anchor;
        return anchor.computeWorldMatrix(!anchor.isSynchronized());
    }

    /**
     * Whether a batch draws this node, so its ends, scale and size come from its row and never its mesh.
     * @returns True when one does.
     * @internal
     */
    get drawnInBatch(): boolean {
        return this.batchSource !== null;
    }

    /**
     * Whether showing or hiding this node enables or disables a mesh -- its own, a label, or an
     * overlay -- rather than only writing its row's hidden flag in the row table a batch draws
     * from. A scene whose list of what is drawn is frozen draws the meshes it listed, so only a
     * change of this kind needs the list read again. A new overlay changes the scene's mesh count,
     * which the freeze reads by itself.
     * @returns True when {@link Node.setRenderState} reaches a mesh's enabled state.
     * @internal
     */
    togglesOwnMeshes(): boolean {
        return (
            this.batchSource === null || this.halo !== null || this.contextPoint !== null || this.labels().length > 0
        );
    }

    /**
     * Whether a frame's walk still has to visit this node: it is drawn by its own mesh, or carries
     * an overlay placed from its position, or its row is held off its layout place (a drag writes
     * the mesh first), which only its own `update` puts back. A batched row is drawn from the row
     * table and follows it only when read ({@link Node.followRow}).
     * @returns True when it does.
     * @internal
     */
    get walksEachFrame(): boolean {
        return (
            this.batchSource === null ||
            this.halo?.isEnabled() === true ||
            this.contextPoint?.isEnabled() === true ||
            this.batchTable?.isHeld(this.row) === true ||
            // A label hangs from the anchor, which only a visit moves while the layout moves the row.
            this.labels().length > 0
        );
    }

    /**
     * Every label this node has on screen: its label, tooltip, external label and further texts.
     * @returns They.
     */
    private labels(): RichTextLabel[] {
        const all = [this.label, this.tooltip, this.xlabelLabel, ...this.shapeTextLabels];
        return all.filter((label): label is RichTextLabel => label !== undefined);
    }

    /**
     * Tell this node's labels the scene node they hang from was replaced by another at the same place.
     * @param from - The old anchor.
     * @param to - The new one.
     */
    private retargetLabels(from: TransformNode, to: TransformNode): void {
        if (to instanceof AbstractMesh) {
            for (const label of this.labels()) {
                label.retarget(from, to);
            }
        }
    }

    /**
     * A batched row's anchor that a label can hang from (design/rendering/row-renderer.md 4.7): a
     * mesh with no geometry, boxed as its source, so `attachTo`, the label's box and the declutter
     * read it as they read a node mesh. It draws nothing and takes no pick.
     * @param name - Its name.
     * @param scene - Its scene.
     * @returns The anchor.
     */
    private boxAnchor(name: string, scene: Scene): Mesh {
        const anchor = new Mesh(name, scene);
        anchor.isPickable = false;
        anchor.isVisible = false;
        const { minimum, maximum } = this.#source.getBoundingInfo();
        anchor.setBoundingInfo(new BoundingInfo(minimum, maximum));
        shareLabelBox(this.#source as Mesh, anchor);
        return anchor;
    }

    /** The table's `moves` when a batched row's anchor last followed its row. */
    private followedMoves = -1;

    /**
     * Bring a batched row's anchor to where its table row is drawn. Under `"batched"` the frame's
     * walk visits no batched row, so its anchor is moved here, by whatever reads it, and only when
     * the table moved a row since it last followed. A held row was put by setMeshPosition, which
     * wrote the anchor itself.
     */
    private followRow(): void {
        const table = this.batchTable;
        if (table === null || table.moves === this.followedMoves || table.isHeld(this.row) || this.row >= table.rows) {
            return;
        }

        this.followedMoves = table.moves;
        const center = table.centerOf(this.row);
        // A row renumbered by a removal keeps its place: its world matrix is brought up to date only
        // if something else left it stale, not forced again for each of a hundred thousand nodes
        // (issue #9164). Stale is asked of the anchor itself: an unforced computeWorldMatrix returns
        // the cached matrix whenever it already ran in this render id, and before the first frame
        // every call shares one, so an anchor moved onto its row there kept the template's place.
        if (this.#anchor.position.equals(center)) {
            if (!this.#anchor.isSynchronized()) {
                this.#anchor.computeWorldMatrix(true);
            }

            return;
        }

        this.#anchor.position.copyFrom(center);
        // Its world place too, which Babylon would otherwise refresh only at the next frame.
        this.#anchor.computeWorldMatrix(true);
    }

    /**
     * Say a batch draws this node, or that it no longer does. Call it again when the row's source changes.
     * @param source - The shared mesh the batch draws from, or null.
     * @param opacity - The opacity the batch draws it at (its source's own, which a batched source gives up).
     * @internal
     */
    drawInBatch(source: AbstractMesh | null, opacity = 1): void {
        this.batchOpacity = opacity;
        // Leaving the batch, the row takes its anchor's place with it: bring it to the table first.
        if (source === null) {
            this.followRow();
        }

        // Drawn from its row, or from its mesh again: `drawnPosition` reads the other one now.
        if ((source === null) !== (this.batchSource === null)) {
            nodeMeshMoves.count++;
        }

        this.batchSource = source;
        this.followedMoves = -1;
        if (
            source !== null &&
            this.#mesh instanceof InstancedMesh &&
            this.#mesh.sourceMesh === source &&
            !this.#meshHeld
        ) {
            const scene = this.#mesh.getScene();
            const anchor =
                this.labels().length > 0
                    ? this.boxAnchor(this.#anchor.name, scene)
                    : new TransformNode(this.#anchor.name, scene);
            Node.moveOnto(this.#mesh, anchor);
            this.retargetLabels(this.#mesh, anchor);
            disposeLater(this.#mesh);
            this.#anchor = anchor;
            this.#mesh = null;
            this.forgetMeasuredMesh();
        } else if (source === null && this.#mesh === null && !this.disposed) {
            const anchor = this.#anchor;
            this.build(this.#fit.meshKey, this.#fit.style);
            Node.moveOnto(anchor, this.#anchor);
            this.retargetLabels(anchor, this.#anchor);
            disposeLater(anchor);
            this.forgetMeasuredMesh();
            if (this.#actions !== null) {
                this.makeDrawnPickable(this.#actions);
            }

            // The paint's own style, not the one the mesh was fitted from: an `instance` channel
            // painted while batched (`node.visible`) changed no mesh key, so `#fit` never saw it.
            // A node hidden over the mesh it drew (`hideOverDrawn`) still holds the shown look's style: it stays hidden.
            const style = this.drawnStyle ?? this.#fit.style;
            this.applyInstancePaint(this.hiddenOverDrawn ? { ...style, visible: false } : style, this.drawnColor);
            this.applyRenderState();
        }
    }

    /**
     * Drop the memos keyed on a mesh or anchor the batch handover just disposed: they would keep
     * it, and through it its scene data, alive (issue #3247). The next unbatched read measures again.
     * The measured values stay: a batched read takes them over the row table's 32-bit copy, and a zeroed one made
     * a batched node's width the rounded copy and its height the double until the next measure (#6287).
     */
    private forgetMeasuredMesh(): void {
        this.roundRadiusMesh = null;
        this.halfExtentsMesh = null;
        // a scale nothing equals, so the next unbatched read measures again
        this.halfExtentsScale.x = Number.NaN;
    }

    /**
     * The source mesh this node's paint draws from, whether or not a batch draws it.
     * @returns The source mesh.
     * @internal
     */
    get paintedSourceMesh(): AbstractMesh {
        return this.#source;
    }

    /** Dispose the node's mesh and its anchor, when they are apart, with what hangs from them (see {@link disposeAtNextFrame}). */
    private disposeMesh(): void {
        if (this.#kept !== null && this.#kept === this.#mesh) {
            this.dropGroupFill();
            return;
        }

        // Hidden now and freed with the others at the next frame: one at a time, each searched every scene mesh (#2938).
        const mesh = this.#mesh;
        if (mesh !== null && !mesh.isDisposed()) {
            disposeAtNextFrame(mesh);
        }

        if (this.#anchor !== mesh && !this.#anchor.isDisposed()) {
            disposeAtNextFrame(this.#anchor);
        }

        this.dropGroupFill();
    }

    /**
     * The node's bounds: its mesh's, or for a row a batch draws, its source's shape where the node sits.
     * @returns The bounds.
     */
    private bounds(): BoundingInfo {
        if (this.#mesh !== null) {
            return this.#mesh.getBoundingInfo();
        }

        const { minimum, maximum } = this.#source.getBoundingInfo();
        this.followRow();
        return new BoundingInfo(minimum, maximum, this.syncAnchorMatrix());
    }

    /**
     * Build the node's mesh, and make it the anchor.
     * @param meshKey - The mesh key.
     * @param style - The style.
     * @returns The mesh.
     */
    private build(meshKey: string, style: NodeStyleConfig): AbstractMesh {
        this.#fit = { meshKey, style };
        const mesh = this.buildMesh(meshKey, style);
        drawInRowOrder(mesh, this);
        this.#anchor = this.#mesh = mesh;
        this.#source = mesh instanceof InstancedMesh ? mesh.sourceMesh : mesh;
        return mesh;
    }

    /**
     * Build only the anchor of a node a batch is about to draw, as {@link Node.drawInBatch} leaves one: no instance
     * of the source is made for the batch to throw away. A row the batch does not draw after all is given its mesh by
     * `drawInBatch(null)`, as a row leaving a batch is.
     * @param meshKey - The mesh key.
     * @param style - The style.
     * @returns The anchor.
     */
    private buildAnchor(meshKey: string, style: NodeStyleConfig): TransformNode {
        this.#fit = { meshKey, style };
        const image = this.imageFor(style);
        this.setDrawn(null, image);
        const scene = this.context.getScene();
        const source = NodeMesh.source(this.context.getMeshCache(), ...this.sourceArgs(meshKey, style, image), scene);
        this.#source = source;
        const name = `node-style-${meshKey}`;
        // a mesh to hang the label from straight away; a TransformNode swapped for one later is a scene search
        const anchor =
            drawnText(style.label) === undefined ? new TransformNode(name, scene) : this.boxAnchor(name, scene);
        // what an instance takes from its source, which `drawInBatch` would have moved onto the anchor
        anchor.position.copyFrom(source.position);
        anchor.rotation.copyFrom(source.rotation);
        anchor.scaling.copyFrom(source.scaling);
        anchor.rotationQuaternion = source.rotationQuaternion?.clone() ?? null;
        this.#anchor = anchor;
        this.#mesh = null;
        return anchor;
    }

    /**
     * Keep a hidden halo no node draws for the next node to draw a halo in its look (`takeSpareHalo`).
     * @param key - The cache key of its source.
     * @param halo - The halo.
     */
    private spareHalo(key: string, halo: AbstractMesh): void {
        const scene = this.context.getScene();
        const byKey = spareHalos.get(scene) ?? new Map<string, AbstractMesh[]>();
        spareHalos.set(scene, byKey);
        const spare = byKey.get(key) ?? [];
        byKey.set(key, spare);
        spare.push(halo);
    }

    /**
     * Move a node's place, state and parts from one scene node to another.
     * @param from - What held them.
     * @param to - What holds them now.
     */
    private static moveOnto(from: TransformNode, to: TransformNode): void {
        to.position.copyFrom(from.position);
        to.scaling.copyFrom(from.scaling);
        to.rotation.copyFrom(from.rotation);
        to.rotationQuaternion = from.rotationQuaternion?.clone() ?? null;
        to.parent = from.parent;
        to.metadata = from.metadata as unknown;
        to.setEnabled(from.isEnabled(false));
        for (const child of from.getChildren()) {
            child.parent = to;
        }
    }

    /**
     * Where a world ray meets this node's own shape, whatever else it crosses.
     * @param ray - The ray.
     * @returns The point in the world, or null for a miss.
     * @internal
     */
    drawnRayHit(ray: Ray): Vector3 | null {
        if (this.batchSource !== null) {
            return rowScanOf(this.context.getScene())?.rowRayHitOn(this.row, ray) ?? null;
        }

        const mesh = this.#mesh;
        if (mesh === null) {
            return this.disposed ? null : this.anchorRayHit(ray);
        }

        // A model (a user's car or statue) is drawn as one instance per material group: the ray meets the nearest of
        // them all, not the first group alone. Each part is met from its face planes, outline or triangle tree
        // (convexRayHit), never by a search of every triangle.
        const parts = NodeMesh.modelParts(mesh) ?? [mesh];
        let nearest: Vector3 | null = null;
        let nearestDistance = Infinity;
        for (const part of parts) {
            if (part !== mesh) {
                part.computeWorldMatrix(true);
            }
            const hit = Node.partRayHit(part, ray, part === mesh);
            const distance = hit === null ? Infinity : Vector3.DistanceSquared(hit, ray.origin);
            if (distance < nearestDistance) {
                [nearest, nearestDistance] = [hit, distance];
            }
        }
        return nearest;
    }

    /**
     * Where a world ray meets a node built as an anchor only (`drawnByBatch`), before its batch's flush draws it or
     * gives it its mesh: its source at its anchor, where its instance would be. Met as nothing, an edge drawn in that
     * time ended at the node's box and kept that end (issue #11518).
     * @param ray - The ray.
     * @returns The point in the world, or null for a miss.
     */
    private anchorRayHit(ray: Ray): Vector3 | null {
        const world = this.syncAnchorMatrix();
        const source = this.#source;
        const convex = convexRayHit(source, ray, world);
        if (convex !== undefined) {
            return convex;
        }

        // Babylon meets a mesh with a ray in its own space, given the world matrix to carry the point back by
        const local = Ray.Transform(ray, world.clone().invert());
        return source.intersects(local, false, undefined, false, world, false).pickedPoint;
    }

    /**
     * Where a world ray meets one drawn mesh: from its face planes, outline or triangle tree. A mesh bent by bones or
     * morphs is not where its positions say: the node's own mesh is then met by Babylon's search (a model's own
     * instance answers that from the model's box alone), and a model's other part is left to it.
     * @param part - The mesh, its world matrix computed.
     * @param ray - The ray.
     * @param own - Whether it is the node's own mesh.
     * @returns The point, or null for a miss.
     */
    private static partRayHit(part: AbstractMesh, ray: Ray, own: boolean): Vector3 | null {
        const convex = convexRayHit(part, ray);
        if (convex !== undefined) {
            return convex;
        }
        return own ? (ray.intersectsMeshes([part])[0]?.pickedPoint ?? null) : null;
    }

    /**
     * Write this node's `rowExtent` row, measured as an unbatched node is, even under a batch: from its mesh, or for
     * a row with none (a batch draws it), from its source mesh at its anchor (`bounds`).
     */
    private measureRow(): void {
        const held = this.batchSource;
        this.batchSource = null;
        this.rowTable?.measure(this);
        this.batchSource = held;
    }

    /**
     * The matrix that places the node in world space.
     * @param force - Recompute it even if Babylon already did this frame.
     * @returns The matrix.
     * @internal
     */
    drawnWorldMatrix(force?: boolean): Matrix {
        this.followRow();
        // Forced through `syncWorldMatrix`, which forces the graph root only when it is out of date.
        return force === true && !this.#anchor.isDisposed()
            ? this.syncWorldMatrix()
            : this.#anchor.computeWorldMatrix();
    }

    /**
     * The color this node's instance was last painted.
     * @returns The color, or null when no layer painted one.
     * @internal
     */
    get drawnInstanceColor(): Rgba | null {
        return this.instanceColorOf(this.drawnColor);
    }

    /**
     * The color an instance draws for a painted color: a picture replaces the shape's color, and
     * `node.modelTint` multiplies the node's color in.
     * @param color - The painted color, or null.
     * @returns The instance's color, or null.
     */
    private instanceColorOf(color: Rgba | null): Rgba | null {
        if (color === null || this.drawnImage === null || modelTinted(this.drawnStyle?.shape)) {
            return color;
        }

        return { ...color, r: 255, g: 255, b: 255 };
    }

    /**
     * Whether a node batch can draw this node as it is painted now.
     * @param view - The scene state it is drawn in.
     * @returns True when it can.
     * @internal
     */
    batchableIn(view: BatchView): boolean {
        const style = this.drawnStyle ?? null;
        return (
            style !== null &&
            // A row the batch draws gave up its instance: only an instance can leave its mesh.
            (this.#mesh === null || this.#mesh instanceof InstancedMesh) &&
            !this.drawnAsGroup &&
            this.drawnModel === null &&
            this.shaderPath === null &&
            batchableOf({ style: withoutHalo(style) }, view)
        );
    }

    /**
     * What a batch's material is built from, with the size left out: rows whose looks match share
     * one batch across sizes, each scaled in its matrix.
     * @returns The look, as a key.
     * @internal
     */
    get batchLook(): string {
        const style = this.drawnStyle;
        // Whether the picture is drawn too: while it loads, or when it failed, the row draws the plain shape's material.
        return JSON.stringify([
            style?.shape?.type,
            style?.shape?.detail,
            style?.texture,
            style?.effect,
            this.drawnImage !== null,
        ]);
    }

    /**
     * The source mesh this node's instance draws from.
     * @returns The source, or the mesh itself when it is not an instance.
     * @internal
     */
    get drawnSourceMesh(): AbstractMesh {
        if (this.batchSource !== null) {
            return this.batchSource;
        }

        return this.#source;
    }

    /**
     * The mesh a pick answers with for this node. Stage 9 of the row renderer gives a press an
     * answer without one.
     * @returns The mesh.
     * @internal
     */
    get drawnBoundingInfo(): BoundingInfo {
        return this.bounds();
    }

    /**
     * Where the node sits in the scene: its mesh, or for a row a batch draws, the transform node
     * that holds its place, its parts and its metadata.
     * @returns The anchor.
     * @internal
     */
    get drawnAnchor(): TransformNode {
        this.followRow();
        return this.#anchor;
    }

    /**
     * The node's own mesh, or null for a row a batch draws, which has none.
     * @returns The mesh.
     * @internal
     */
    get drawnPickMesh(): AbstractMesh | null {
        return this.#mesh;
    }

    /**
     * The opacity the node is drawn at: its mesh's visibility, or for a row a batch draws, the batch's,
     * held rows included, whose mesh shares the source the batch hides.
     * @returns The opacity.
     * @internal
     */
    get drawnOpacity(): number {
        const mirrored = this.#meshHeld && this.context.getNodeBatches?.()?.mirrors(this) === true;
        return mirrored ? this.batchOpacity : (this.#mesh?.visibility ?? this.batchOpacity);
    }

    /**
     * The opacity its style draws its body at (`node.opacity`, 0 for a wireframe), whatever draws it: a line's end
     * shows through a body drawn under 1, so it stops at the outline (`RowTable.measure`, `Edge.bareEnd`).
     * @returns The opacity.
     * @internal
     */
    get paintedOpacity(): number {
        return paintedBodyOpacity(this.drawnStyle);
    }

    /**
     * Whether the row scan answers for this node. A model is picked by its whole bounding box
     * (`NodeMesh.createModelInstance`), not by its source's triangles, so it stays on Babylon's pick.
     * @returns True when it does.
     * @internal
     */
    get drawnByRowScan(): boolean {
        return this.drawnModel === null;
    }

    /**
     * The box the node is drawn in.
     * @returns The box.
     * @internal
     */
    get drawnBoundingBox(): BoundingBox {
        return this.bounds().boundingBox;
    }

    /**
     * The radius of the sphere the node is drawn in, in world space.
     * @returns The radius.
     * @internal
     */
    get drawnWorldRadius(): number {
        return this.bounds().boundingSphere.radiusWorld;
    }

    /**
     * The node's scale in world space.
     * @returns The scale on each axis.
     * @internal
     */
    get drawnWorldScaling(): Vector3 {
        return this.#anchor.absoluteScaling;
    }

    /**
     * The node's own scale on each axis: a group's box is stretched, a model may be.
     * @returns The scale.
     * @internal
     */
    get drawnScaling(): Readonly<Vector3> {
        const batched = this.batchTable;
        if (batched !== null) {
            const scale = exactOf(batched.extentOf(this.row).scale, this.#anchor.scaling.x);
            return new Vector3(scale, scale, scale);
        }

        return this.#anchor.scaling;
    }

    /**
     * The node's own scale, the same on every axis.
     * @returns The scale.
     * @internal
     */
    get drawnScale(): number {
        const scale = this.batchTable?.extentOf(this.row).scale;
        const own = this.#anchor.scaling.x / (this.builtScale()?.x ?? 1);
        return scale === undefined ? own : exactOf(scale, own);
    }

    /**
     * The scale the node's mesh was built at, when it is a model's.
     * @returns The scale, or null for a mesh built at its size.
     */
    private builtScale(): Vector3 | null {
        const built = this.#modelBuilt;
        return built !== null && built.mesh === this.#anchor ? built.scale : null;
    }

    /**
     * Set the node's own scale on every axis.
     * @param scale - The scale.
     * @internal
     */
    set drawnScale(scale: number) {
        this.drawScaled(scale, scale);
    }

    /**
     * The scale a batch draws this row at against its source, before a shrink, which the row
     * table's w carries: what the view scales the node by.
     * @returns The scale.
     * @internal
     */
    get wholeScale(): number {
        return this.#wholeScale;
    }

    /**
     * The view's scale on the node's depth: its {@link Node.wholeScale} in 3D, and 1 in 2D, where
     * the camera looks along z and a depth is only a draw order. A `drawOrder` or `zIndex` is
     * baked into the mesh's depth in scene units; scaled with the view, "screen" pushed it past
     * the camera's near plane when zoomed far out (#10679).
     * @returns The scale.
     * @internal
     */
    get wholeDepthScale(): number {
        return this.context.is2D() ? 1 : this.#wholeScale;
    }

    /**
     * Draw the node shrunk, part of the way through a particle transition.
     * @param scale - The scale to draw it at.
     * @param whole - Its scale when it is not shrunk.
     * @internal
     */
    drawShrunk(scale: number, whole: number): void {
        this.rowTable?.shrink(this.row, whole === 0 ? 1 : scale / whole);
        this.drawScaled(scale, whole);
    }

    /**
     * Scale the node's anchor, and a batched row's matrix with it.
     * @param scale - The scale it is drawn at.
     * @param whole - Its scale when it is not shrunk.
     */
    private drawScaled(scale: number, whole: number): void {
        const built = this.builtScale();
        if (built === null) {
            this.#anchor.scaling.setAll(scale);
        } else {
            built.scaleToRef(scale, this.#anchor.scaling);
        }

        if (whole !== 0 && this.context.is2D()) {
            // the shrink alone on the depth: the view's scale stays out of it (wholeDepthScale)
            this.#anchor.scaling.z /= whole;
        }

        if (this.halo?.isEnabled() === true && !this.halo.isDisposed()) {
            this.scaleHalo(this.halo);
            this.syncOverlayPositions();
        }

        // a label undoes its node's scale only when it is placed: placed before a size space rescaled the node, it was
        // drawn at the node's scale until a halo placed it again (#10690)
        this.label?.reattach();
        this.xlabelLabel?.reattach();

        this.measureRow();
        // the shader drawing's slots hold the radius they were painted at: a view scale changes it (issue #10688)
        this.shaderDrawing?.resized(this, this.shaderRadius());
        if (this.#wholeScale !== whole) {
            this.#wholeScale = whole;
            this.context.getNodeBatches?.()?.rescale(this);
            // a screen-pixel border is built in the mesh's units, which the view scale sets: with the camera still,
            // nothing else rebuilds it (#10434)
            this.refreshScreenBorder();
        }
    }

    /**
     * The radius of the sphere around the node's place that holds its whole mesh, in graph-root's
     * space. The mesh's own bounding sphere need not be centered on that place: a tetrahedron's
     * is not.
     * @returns The radius.
     * @internal
     */
    get drawnBoundingRadius(): number {
        if (this.#anchor.isDisposed()) {
            return 0;
        }

        const { boundingSphere } = this.bounds();
        const { x, y, z } = this.#anchor.scaling;
        const reach = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
        return (boundingSphere.center.length() + boundingSphere.radius) * reach;
    }

    /**
     * The graph's row table.
     * @returns The table, or null when nothing has opened it.
     */
    private get rowTable(): RowTable | null {
        return this.context.getRowTable?.() ?? null;
    }

    /**
     * The graph's row table when a batch draws this node.
     * @returns The table, or null when the node's mesh answers for it.
     */
    private get batchTable(): RowTable | null {
        return this.batchSource === null ? null : this.rowTable;
    }

    /**
     * The scene the node is drawn in.
     * @returns The scene.
     * @internal
     */
    get drawnScene(): Scene {
        return this.#anchor.getScene();
    }

    /**
     * Whether the node is on the canvas now: neither disposed nor switched off.
     * @returns True when it is.
     * @internal
     */
    get isDrawn(): boolean {
        return !this.#anchor.isDisposed() && this.#anchor.isEnabled();
    }

    /**
     * Whether a selection highlight is drawn around the node now.
     * @returns True while its halo is on the canvas.
     * @internal
     */
    get drawnSelectionHalo(): boolean {
        return this.halo !== null && !this.halo.isDisposed();
    }

    /**
     * A number that changes whenever the node is rebuilt, for a reader that remembers what it saw.
     * @returns The number.
     * @internal
     */
    get drawnGeneration(): number {
        return this.#anchor.uniqueId;
    }

    /**
     * The scale of what the node is drawn inside: `graph-root`, which an XR gesture scales.
     * @returns The scale, or 1 when the node has no such parent.
     * @internal
     */
    get drawnRootScale(): number {
        const { parent } = this.#anchor;
        return parent instanceof TransformNode ? parent.absoluteScaling.x : 1;
    }

    /**
     * Let the pointer reach the node. A rebuilt mesh starts without this, so a restyle says it again.
     * @param actions - What the node does when the pointer acts on it.
     * @internal
     */
    makeDrawnPickable(actions: ActionManager): void {
        this.#actions = actions;
        if (this.#mesh !== null) {
            this.#mesh.isPickable = true;
            this.#mesh.actionManager = actions;
        }
    }

    /**
     * Whether the node is inside a view.
     * @param planes - The view's frustum planes.
     * @returns True when any of it is inside.
     * @internal
     */
    isDrawnInFrustum(planes: Plane[]): boolean {
        return this.#mesh?.isInFrustum(planes) ?? this.bounds().isInFrustum(planes);
    }

    /**
     * The mesh a graph teardown disposes for this node, with its children.
     * @returns The mesh.
     * @internal
     */
    get teardownMesh(): TransformNode {
        return this.#anchor;
    }

    /**
     * Rebuild this node's mesh, its label and its effects from the paint it is currently drawn
     * from, preserving its position and reattaching its behaviors.
     *
     * A REBUILD REQUEST, NOT A STYLE CHANGE. The 2D/3D switch calls this for exactly one reason
     * -- every mesh has just been disposed -- and `update()` calls it when it finds a mesh that
     * has gone. What to draw is the style stack's answer; WHETHER to draw is the caller's.
     */
    updateStyle(): void {
        // See update(): a disposed node is still reachable from the layout engine and from
        // SelectionManager, and this method builds a mesh. Refuse rather than resurrect.
        if (this.disposed) {
            return;
        }

        const paint = this.currentPaint();

        this.sessionPaint = paint;
        this.paintFrom(paint.meshKey, paint.style, paint.color);
        this.measureRow();
    }

    /**
     * Fit this node again when a picture it is sized by (`shape.labelFitImage`, a table cell's picture) has been
     * read: the fit it was drawn with did not have the picture's size yet.
     * @internal
     */
    refitPicture(): void {
        this.fittedFor = null;
        this.updateStyle();
    }

    /**
     * Build this node's texts again when a font they draw in has just loaded (issue #3531): a
     * label measured and drawn while its web font was loading shows the fallback face, and a node
     * sized to its label (`shape.labelFit`) has the fallback's size.
     * @param families - The families that loaded, as `fontFamilies` gives them.
     * @returns True when anything was rebuilt.
     * @internal
     */
    refreshFonts(families: ReadonlySet<string>): boolean {
        if (this.disposed) {
            return false;
        }

        const texts = [this.label, this.tooltip, this.xlabelLabel, ...this.shapeTextLabels];
        const textsUse = texts.some((text) => text?.usesFont(families) === true);
        // A glyph drawn in the family was forgotten by the mesh cache (`forgetGlyphs`), its instance with it.
        const glyphGone = this.decorations.some((mesh) => mesh.isDisposed());
        if (!textsUse && !glyphGone) {
            return false;
        }

        if (textsUse) {
            // Forget what they were drawn from, so the repaint builds them again and fits the node anew.
            this.drawnLabelStyle = undefined;
            this.drawnShapeTexts = undefined;
            this.drawnXlabel = undefined;
            this.fittedFor = null;
            const tooltipShown = this.tooltip !== undefined;
            this.updateStyle();
            if (tooltipShown) {
                this.hideTooltip();
                this.showTooltip();
            }
        }

        // A repaint that kept the mesh kept its decorations: build the glyph again in the loaded face.
        if (this.drawnStyle !== null && this.decorations.some((mesh) => mesh.isDisposed())) {
            const fit = this.fitToLabel(this.meshKey, this.drawnStyle);
            this.syncDecorations(fit.meshKey, fit.style);
        }

        return true;
    }

    /**
     * Whether a layer states where this node's label sits (`node.labelLocation`), so label avoidance leaves it there.
     * @returns True when one does.
     * @internal
     */
    get labelPlaced(): boolean {
        return this.currentPaint().labelPlaced === true;
    }

    /**
     * What this node looks like right now.
     *
     * The painter is asked rather than only the field read, because the two do not become true
     * at the same moment: a session's paint exists from the instant it is bound, and the field is
     * filled by the first frame that drains the dirty set. A rebuild in between -- a 2D/3D switch
     * immediately after a load -- would otherwise find nothing and draw nothing.
     * A node never painted, rebuilt while a pass is painting, is drawn with the defaults and queued
     * for the frame after the pass (`StylePainter.settledNodePaint`).
     * @returns The session's paint when one is bound, and the element's own defaults otherwise.
     */
    private currentPaint(): NodePaint {
        const painter = this.context.getStylePainter?.();
        const painted = painter?.owns === true ? (this.sessionPaint ?? painter.settledNodePaint(this.index)) : null;

        return painted ?? bootstrapNodePaint();
    }

    /**
     * Take the paint a batch drew this node's row with, on the source this node was built from, as
     * if it had painted it: the next paint then keeps or rebuilds the mesh as it would have.
     * @param paint - The row's paint.
     * @internal
     */
    takeDrawnPaint(paint: NodePaint): void {
        this.meshKey = paint.meshKey;
        this.drawnStyle = paint.style;
        this.drawnColor = paint.color;
    }

    /**
     * Draw this node as the session's style stack resolved it.
     * @param paint - The source mesh, the style behind it and the per-instance color.
     */
    applySessionPaint(paint: NodePaint): void {
        if (this.disposed) {
            return;
        }

        this.sessionPaint = paint;
        this.paintFrom(paint.meshKey, paint.style, paint.color);
        this.measureRow();
    }

    /**
     * Draw the node at the layout's place for it. A dropped node is drawn at the pointer's exact place, which the
     * 32-bit position lane holds rounded: that rounded place keeps it where it is drawn (`droppedOffLane`), still
     * written through `setMeshPosition` so its row and transition notes follow. Any other place is drawn as given.
     * @param at - The place.
     * @param at.x - scene-unit x
     * @param at.y - scene-unit y
     * @param at.z - scene-unit z, 0 when absent
     */
    private placeAtLayout(at: { x: number; y: number; z?: number }): void {
        const z = at.z ?? 0;
        const drawn = this.#anchor.position;
        if (
            droppedOffLane.has(this) &&
            Math.fround(drawn.x) === at.x &&
            Math.fround(drawn.y) === at.y &&
            Math.fround(drawn.z) === z
        ) {
            this.setMeshPosition(drawn.x, drawn.y, drawn.z);
            return;
        }

        droppedOffLane.delete(this);
        this.setMeshPosition(at.x, at.y, z);
    }

    /**
     * Whether a paint hides this node or shows it again, and draws no label: a hidden node's look is never seen, and
     * one shown again takes a look it can draw from a mesh of its key, so painting it is a few writes, and at most a
     * mesh released, never a label built. A caller painting many rows keeps such a repaint on one frame
     * (`UpdateManager.paintNodeBatch`), releasing the meshes it rebuilds together.
     * @param paint - The paint about to be drawn.
     * @returns True when the paint shows or hides the node, with no label before or after.
     * @internal
     */
    paintTogglesVisibility(paint: NodePaint): boolean {
        const drawn = this.sessionPaint;
        return (
            !this.disposed &&
            drawn !== null &&
            (paint.style.visible === false) !== (drawn.style.visible === false) &&
            drawn.labelled !== true &&
            paint.labelled !== true &&
            this.drawnModel === null &&
            paint.style.shape?.model === undefined
        );
    }

    /**
     * Whether drawing a paint would change no more of this node than its halo: the same source mesh, color and
     * style as the paint it is drawn from, but for `effect.halo`. A halo reports itself to the frame that draws it
     * (`UpdateManager.haloTouched`), which draws it into the frozen list of what is drawn; any other change asks
     * for the whole list again. Pinning a node only gives it a halo, and that walk of every mesh cost about 150 ms
     * at 100,000 nodes on the frame after a drop.
     * @param paint - The paint about to be drawn.
     * @returns True only for a halo-only change of a node drawn by its own mesh.
     * @internal
     */
    paintChangesOnlyHalo(paint: NodePaint): boolean {
        const drawn = this.sessionPaint;
        if (
            this.disposed ||
            drawn === null ||
            this.drawnAsGroup ||
            // A halo drawn by a shader drawing, a model or a batch shows more than itself, as for a selection.
            !this.selectionShowsOnlyHalo ||
            drawn.meshKey !== paint.meshKey ||
            drawn.labelled !== paint.labelled ||
            drawn.labelPlaced !== paint.labelPlaced ||
            !isEqual(drawn.color, paint.color)
        ) {
            return false;
        }

        return (
            drawn.style === paint.style ||
            isEqual(
                { ...drawn.style, effect: { ...drawn.style.effect, halo: undefined } },
                { ...paint.style, effect: { ...paint.style.effect, halo: undefined } },
            )
        );
    }

    /**
     * Write the color the session resolved into this node's own instance.
     *
     * WHY THE COLOR IS NOT IN THE MATERIAL. Every node drawn from one source mesh shares that
     * mesh's material, so a color in the material is a color in the mesh key -- and a key that
     * carries the color mints one source mesh per distinct color, which for a continuous ramp
     * is one per node. The instanced buffer is the per-instance state Babylon offers instead: one
     * buffer write against an instance that already exists.
     *
     * THE SOURCE MATERIAL IS UNFROZEN BEFORE THE BUFFER IS REGISTERED. Registering the buffer
     * adds a shader define, and a frozen material is a material that has stopped re-evaluating
     * its defines -- so registering behind a freeze compiles nothing and every instance draws in
     * the material's own color, silently. Registration happens once per source mesh.
     * @param color - The color, or null when no layer painted one.
     */
    private applyInstanceColor(color: Rgba | null): void {
        if (this.drawnModel !== null) {
            this.applyModelTint(this.drawnModel, color);
            return;
        }

        color = this.instanceColorOf(color);
        if (color === null || !(this.#mesh instanceof InstancedMesh)) {
            return;
        }

        const source = this.#mesh.sourceMesh;

        if (source.instancedBuffers?.color === undefined) {
            // Only the source draws with its material (one per cache entry), so only its submeshes
            // are marked dirty, not every mesh in the scene (issue #2894).
            if (source.material) {
                unfreezeFor(source, source.material);
            }

            source.registerInstancedBuffer("color", 4);
            source.instancedBuffers.color = new Color4(1, 1, 1, 1);
        }

        // Alpha is pinned to 1: transparency is `mesh.visibility`, which Babylon keeps on the
        // SOURCE mesh, so it is part of the key rather than of this buffer. An alpha here would
        // be inert without a VERTEXALPHA define and would read as opacity that does nothing.
        this.#mesh.instancedBuffers.color = new Color4(color.r / 255, color.g / 255, color.b / 255, 1);
    }

    /**
     * Write the tint of a drawn model into each of its instanced parts.
     *
     * A model keeps its own colors unless `node.modelTint` asks for the node's: every template
     * registers the color buffer white, so this is one write per part.
     * @param model - The model this node draws.
     * @param color - The color, or null when no layer painted one.
     */
    private applyModelTint(model: ModelTemplate, color: Rgba | null): void {
        const mode = modelTintMode(this.drawnStyle?.shape);
        // A part that follows the node's color takes it even when no layer painted one: the
        // color a node is drawn in by default.
        const fill = this.drawnStyle?.texture?.color;
        const painted = typeof fill === "string" ? fill : undefined;
        const nodeColor =
            color === null
                ? readColor(painted, MODEL_FALLBACK_COLOR).rgb.toColor4(1)
                : new Color4(color.r / 255, color.g / 255, color.b / 255, 1);
        const onTop = mode === "on" && color !== null ? nodeColor : UNTINTED;
        for (const part of this.#mesh === null ? [] : [this.#mesh, ...this.#mesh.getChildMeshes(true)]) {
            if (part instanceof InstancedMesh && model.groups.includes(part.sourceMesh)) {
                part.instancedBuffers[tintBufferOf(part.sourceMesh)] = model.follows.has(part.sourceMesh)
                    ? nodeColor
                    : onTop;
            }
        }
    }

    /**
     * Apply everything about this node that lives on the drawn mesh rather than in its geometry.
     *
     * THE ROLE DECIDES THE BRANCH, AND IT USED NOT TO. `CHANNEL_ROLES` in
     * `src/session/styles/intern.ts` is the one statement of what a channel costs to change on an
     * element already on screen: a `mesh` channel is part of the source mesh's identity, and an
     * `instance` channel is a write against a mesh that already exists. `paintFrom` restated that
     * contract in its own words and got it wrong in one direction -- it applied the node's
     * EFFECTS only on the branch that rebuilds the mesh, so an `instance` channel's edit reached
     * the screen only if some unrelated `mesh` channel happened to change in the same repaint.
     * That is why a glow was drawn when its color was in the stack before the first frame and
     * ignored when a layer added it afterwards. (`node.glowStrength` is a `mesh` channel for a
     * different reason: a glow's strength is set per SOURCE mesh, like its color.)
     *
     * So this method is everything the `instance` role promises, and `paintFrom` calls it on BOTH
     * of its branches -- once when it has just rebuilt the mesh, because every one of these lives
     * ON an instance and the instance is new, and once when it has not, because that is the whole
     * of what the role means. `test/browser/channel-paints.test.ts` is the gate: it edits a live
     * session and requires the picture to move.
     * @param style - The resolved style the effects are read from.
     * @param color - The per-instance color, or null when no layer painted one.
     */
    private applyInstancePaint(style: NodeStyleConfig, color: Rgba | null): void {
        this.applyInstanceColor(color);
        this.syncModelAnimation(style);
        // A node drawn by the shader batch draws its outline ring and glow there, from its radius:
        // on its invisible pick proxy they would ring nothing.
        // A model node marks its silhouette instead (syncModelMark): a ring is a circle whatever the
        // model's shape, and a glow on its shared source mesh lights every node drawing the model.
        const effect = this.drawnByBatch() || this.drawnModel !== null ? undefined : style.effect;
        if (this.#mesh !== null) {
            const type = style.shape?.type;
            NodeEffects.applyOutlineEffect(
                this.#mesh,
                effect,
                () => this.outlineReach,
                type !== undefined && isFlatShape(type),
                () => [this.border, this.outerBorder],
            );
            NodeEffects.applyGlowEffect(this.#mesh, effect);
        }
        this.syncModelMark();
        const hidden = style.visible === false;
        if (hidden !== this.styleHidden) {
            this.styleHidden = hidden;
            this.applyRenderState();
            // an edge pulled from the row table onto this node's row draws nothing to a hidden row: its edges look again
            this.context.getUpdateManager?.()?.noteEndsChanged(this.index);
        }

        this.syncShaders();
    }

    /**
     * Whether the shader batch draws this node in place of its mesh: an impostor or a sprite.
     * @returns True when it does.
     */
    private drawnByBatch(): boolean {
        return this.shaderPath === "impostor" || this.shaderPath === "replace";
    }

    /**
     * The mesh key and style a paint is drawn with once its shader is taken into account: the
     * shader path joins the key, and a sprite's proxy is a sphere, so it is picked by its radius.
     * @param meshKey - The paint's key.
     * @param style - The paint's style.
     * @returns The key and style to build the mesh from, and the path.
     */
    private shadedPaint(
        meshKey: string,
        style: NodeStyleConfig,
    ): { meshKey: string; style: NodeStyleConfig; path: SurfacePath | null } {
        const surface = drawnUses(shaderUsesOf(style)).exclusive;
        if (surface === null || this.drawnAsGroup) {
            return { meshKey, style, path: null };
        }

        const id = surface.use.shader;
        const drawing = NodeShaderDrawing.of(this.context.getScene(), this.context.getSession?.());
        const path = drawing?.surfacePath(this, id, surface.place, this.drawnRound(style)) ?? null;
        if (path === null) {
            return { meshKey, style, path };
        }

        // In place of the node, its mesh is kept only as the pick proxy: a sphere of its radius.
        const shaped = path === "replace" ? { ...style, shape: { ...style.shape, type: "sphere" as const } } : style;
        return { meshKey: `${meshKey}|shader:${path}:${id}`, style: shaped, path };
    }

    /**
     * Whether a style draws this node as a ball the impostor can ray-cast: a round shape with the same extent on
     * every axis. A sphere stretched by its width, height or depth, or flattened by `planar`, is an ellipsoid, so
     * the impostor would draw a ball of the wrong shape (issue #10688).
     * @param style - The resolved style.
     * @returns True when it does.
     */
    private drawnRound(style: NodeStyleConfig): boolean {
        const shape = style.shape ?? {};
        if (!ROUND_SHAPES.has(shape.type ?? "")) {
            return false;
        }

        const { across, x, y, z } = NodeMesh.extentsOf(shape, Math.max(shape.size ?? this.size, 1e-3));
        return [x, y, z].every((extent) => extent === undefined || Math.abs(extent - across) <= across * 1e-6);
    }

    /**
     * The radius the shader drawing draws this node at, in graph-root units: its measured round radius, which
     * follows the mesh's scale (a view scale such as `node.sizeSpace` rescales it), else half its size at that scale.
     * @returns The radius.
     */
    private shaderRadius(): number {
        return this.roundRadius ?? (this.size / 2) * Math.abs(this.#anchor.scaling.x);
    }

    /**
     * Hand the shader drawing what this node looks like now: its surface or sprite, its effects,
     * and the halo, ring and glow the batch draws for it.
     */
    private syncShaders(): void {
        const style = this.drawnStyle;
        if (style === null) {
            return;
        }

        // A state change before this node had a shader drawing is the cause of this paint, or of
        // none: it is handed on once, here, and never kept for a later paint.
        const cause = this.pendingShaderCause;
        this.pendingShaderCause = undefined;
        const uses = shaderUsesOf(style);
        const scene = this.context.getScene();
        const drawing = namesShader(uses)
            ? NodeShaderDrawing.of(scene, this.context.getSession?.())
            : (this.shaderDrawing ?? NodeShaderDrawing.peek(scene) ?? null);
        if (drawing === null) {
            return;
        }

        this.shaderDrawing = drawing;
        if (cause !== undefined) {
            drawing.noteCause(this, cause);
        }

        // States first: a state that brought this shader (a pin onto a pinned-state layer) is
        // then the cause the new slot's entrance plays for.
        this.syncShaderStates();
        drawing.paint(this, this.shaderLook(style, uses));
    }

    /**
     * The resolved color the node was last painted with (r, g and b 0..255, a 0..1), or null
     * before its first paint. What a group outline averages over its members.
     * @returns The color.
     * @internal
     */
    get paintedColor(): Rgba | null {
        return this.drawnColor;
    }

    /**
     * What the shader drawing draws this node with.
     * @param style - The resolved style.
     * @param uses - Its resolved shader uses.
     * @returns The look.
     */
    private shaderLook(style: NodeStyleConfig, uses: readonly ShaderUse[] | undefined): NodeShaderLook {
        const painted = style.texture?.color;
        const opacity = typeof painted === "object" ? (painted.opacity ?? 1) : 1;
        const color = this.drawnColor ?? { r: 255, g: 255, b: 255, a: 1 };
        const batch = this.drawnByBatch();
        const halo = batch && this.getRenderState() === "visible" ? this.haloLook() : null;
        const haloColor = halo === null ? null : hexOf(halo.color, DEFAULT_SELECTION_STYLE.color);
        const outline = style.effect?.outline;
        const glow = style.effect?.glow;
        const glowColor = glow?.color;
        return {
            mesh: this.#anchor as AbstractMesh,
            uses,
            path: this.shaderPath,
            color,
            opacity,
            radius: this.shaderRadius(),
            drawn: this.getRenderState() === "visible",
            halo:
                halo === null || haloColor === null || halo.opacity === 0
                    ? null
                    : { color: haloColor.hex, scale: halo.scale, opacity: halo.opacity * haloColor.alpha },
            ring:
                batch && outline && NodeEffects.outlineDrawn(style.effect)
                    ? {
                          color: hexOf(NodeEffects.extractColorValue(outline.color), "#000000").hex,
                          width: NodeEffects.outlineWidthOf(this.context.getScene(), outline.width),
                      }
                    : null,
            glow:
                batch && glow && glowColor !== undefined && (glow.strength ?? 1) > 0
                    ? {
                          color: hexOf(NodeEffects.extractColorValue(glowColor), "#FFFFFF").hex,
                          strength: glow.strength ?? 1,
                      }
                    : null,
        };
    }

    /** The states the shader drawing has stamped, brought up to date: selected, hovered, pinned. */
    private readonly shaderStates = { selected: false, hovered: false, pinned: false };

    /**
     * The selected, hovered and pinned states the shader drawing has heard, as its state bits.
     * @returns 1 selected, 2 hovered, 4 pinned, summed.
     * @internal
     */
    shaderStateBits(): number {
        const { selected, hovered, pinned } = this.shaderStates;
        return (selected ? 1 : 0) + (hovered ? 2 : 0) + (pinned ? 4 : 0);
    }

    /** Tell the shader drawing which states changed since it last heard. */
    private syncShaderStates(): void {
        const now: Record<NodeShaderState, boolean> = {
            selected: this.selected,
            hovered: this.context.getSelectionManager?.()?.isHovered(this.id) ?? false,
            pinned: this.isPinned(),
        };
        for (const state of ["selected", "hovered", "pinned"] as const) {
            if (now[state] !== this.shaderStates[state]) {
                this.shaderStateChanged(state, now[state]);
            }
        }
    }

    /**
     * Whether an enabled node layer of the session names node shaders.
     * @returns True when one does.
     */
    private layersNameANodeShader(): boolean {
        const layers = this.context.getSession?.()?.styles.list() ?? [];
        return layers.some(
            (layer) => layer.enabled && layer.target === "node" && layer.set?.["node.shaders"] !== undefined,
        );
    }

    /**
     * A state the shaders read changed: stamp it.
     * @param state - The state.
     * @param on - Its value now.
     * @internal
     */
    shaderStateChanged(state: NodeShaderState, on: boolean): void {
        if (this.shaderStates[state] === on) {
            return;
        }

        this.shaderStates[state] = on;
        if (this.shaderDrawing === null && this.layersNameANodeShader()) {
            // No shader drawing yet, but a layer names a node shader: the repaint this change
            // starts may be what brings it (the first click on a Selected layer naming an
            // effect), and its entrance plays for it. A layer added later, over a node already
            // selected, finds no cause and shows its effect at rest.
            this.pendingShaderCause = performance.now();
        }

        this.shaderDrawing?.stateChanged(this, state, on);
    }

    /**
     * Draw this node again from the paint it holds: a shader it names became drawable.
     * @internal
     */
    refreshShaderPaint(): void {
        const paint = this.sessionPaint;
        if (this.disposed || paint === null) {
            return;
        }

        this.paintFrom(paint.meshKey, paint.style, paint.color);
    }

    /**
     * Whether a paint keeps the mesh this node has: the same source mesh, or a style deep-equal to
     * the one the mesh was built from, and a mesh that is still alive. See `paintFrom`.
     * @param meshKey - Which source mesh the paint draws from.
     * @param o - The resolved style.
     * @param color - The per-instance color.
     * @returns Whether the mesh stays.
     */
    private keepsMeshFor(meshKey: string, o: NodeStyleConfig, color: Rgba | null): boolean {
        // An equal style on another shader path is another source mesh: a plain node and an
        // impostor's pick proxy must never share one, since the proxy's source is not drawn.
        const samePath = shaderPartOf(meshKey) === shaderPartOf(this.meshKey);
        const sameGeometry =
            meshKey === this.meshKey || (samePath && this.compareDrawn(o).equal && isEqual(color, this.drawnColor));
        const model = this.modelFor(o);
        return (
            sameGeometry &&
            this.#kept === null &&
            !this.#anchor.isDisposed() &&
            !this.fitIsStale(o) &&
            model === this.drawnModel &&
            (model !== null || this.imageFor(o) === this.drawnImage)
        );
    }

    /**
     * The words a node's label shows, and the label block that draws them, when it has one on.
     * @param o - The resolved style.
     * @returns The text ("" with no label) and the block.
     */
    private labelOf(o: NodeStyleConfig): { text: string; label: NodeStyleConfig["label"] } {
        const label = drawnText(o.label);
        return { text: label === undefined ? "" : this.extractLabelText(label), label };
    }

    /**
     * Whether a node that grows to hold its label was fitted to another label than the style's.
     * @param o - The resolved style.
     * @returns True when the mesh has to be fitted again.
     */
    private fitIsStale(o: NodeStyleConfig): boolean {
        if (!fitsNode(o.shape) || this.drawnAsGroup) {
            return false;
        }

        const { text, label } = this.labelOf(o);
        return text !== this.fittedFor?.text || !isEqual(label, this.fittedFor.label);
    }

    /**
     * The mesh key and style a node is built from: as painted, or for a node that grows to hold
     * its label (`shape.labelFit`), with the width and height its measured label asks for
     * (`labelFitExtent`) and a key naming them, since nodes of one style differ by their label.
     * A group drawn over its members is sized by them instead.
     * @param meshKey - The paint's mesh key.
     * @param o - The resolved style.
     * @returns The key and style to build the mesh and its border from.
     */
    private fitToLabel(meshKey: string, o: NodeStyleConfig): { meshKey: string; style: DecoratedStyle } {
        const { shape } = o;
        const table = this.drawnAsGroup ? null : readLabelTable(shape?.labelTable);
        this.tableTexts = null;
        this.tableFrame = null;
        if ((shape?.labelFit === undefined && table === null && shape?.imageAspect !== true) || this.drawnAsGroup) {
            this.fittedFor = null;
            this.fittedExtent = null;
            return { meshKey, style: o };
        }

        const { text, label } = this.labelOf(o);
        const perSize = NodeMesh.extentPerSize(shape);
        const measure = (words: string): { width: number; height: number; ascent?: number; descent?: number } => {
            if (words === "") {
                return { width: 0, height: 0 };
            }
            const m = RichTextLabel.measureWords(this.context.getScene(), this.createLabelOptions(words, o.label));
            return {
                width: m.width / perSize,
                height: m.height / perSize,
                ascent: m.ascent / perSize,
                descent: m.descent / perSize,
            };
        };
        // a picture sizes the node or its cell once its own size is read; this node is fitted again then
        const scene = this.context.getScene();
        const picture = (src: string): { width: number; height: number } | null => pictureSize(scene, src, this);
        const drawn = table === null ? null : layoutLabelTable(table, measure, picture);
        const box = drawn ?? measure(text);
        const held = heldPicture(o, picture);
        // a solid drawn at its own proportions is as large as it draws, not as a fitted node of its size (#10703)
        const least = NodeMesh.ownExtentShape(shape, scene);
        const extent = labelFitExtent(least, box, held) ?? imageAspectExtent(least, held);
        const own = least?.size ?? 0;
        const width = Number((extent?.width ?? least?.width ?? own).toPrecision(6));
        const height = Number((extent?.height ?? least?.height ?? own).toPrecision(6));
        this.fittedFor = { text, label: cloneDeep(label) };
        this.fittedExtent = extent === null ? null : { width, height };
        let style: DecoratedStyle = extent === null ? o : { ...o, shape: { ...least, width, height } };
        let key = extent === null ? meshKey : `${meshKey}|fit:${width}x${height}`;
        if (drawn !== null) {
            // a node that does not grow round its table draws it smaller to fit inside, when the table asks
            const k = shrinkOf(table, extent, shape?.type, drawn, width, height);
            this.tableTextScale = k;
            // the table centered on the node: its points as fractions of the node's half width and height, y up
            const fx = (x: number): number => Number((width > 0 ? (k * (2 * x - drawn.width)) / width : 0).toFixed(6));
            const fy = (y: number): number =>
                Number((height > 0 ? (k * (drawn.height - 2 * y)) / height : 0).toFixed(6));
            this.tableTexts = drawn.texts.map((t): [number, number, string] => [fx(t.x), fy(t.y), t.text]);
            const box = (b: { x: number; y: number; width: number; height: number }): PieceBox => ({
                x0: fx(b.x),
                y0: fy(b.y + b.height),
                x1: fx(b.x + b.width),
                y1: fy(b.y),
            });
            // ponytail: one picture per node, the first cell's; a mesh per picture when a file has several
            const [picture] = drawn.images;
            // a rounded background is drawn as its outline, a gradient one with its colors' ends
            const decoration: TableDecoration = {
                fills: drawn.fills.map((f) => ({
                    box: box(f),
                    color: f.color,
                    ...(f.gradient === undefined ? {} : { gradient: f.gradient }),
                    ...(f.radius === undefined
                        ? {}
                        : {
                              outline: roundedBoxOutline(f, f.radius).map(([x, y]): [number, number] => [fx(x), fy(y)]),
                          }),
                })),
                image:
                    picture === undefined
                        ? null
                        : { image: picture.image, align: picture.align, valign: picture.valign, box: box(picture) },
            };
            if (decoration.fills.length > 0 || decoration.image !== null) {
                style = { ...style, table: decoration };
                key = `${key}|cells:${hashText(JSON.stringify(decoration))}`;
            }
            // the table's own outline is the node's border where the node is the table's box; inside a larger node
            // (a margin round it) it is drawn where the table is, as Graphviz draws it
            const outline = tableOutlineFrame(table?.border, drawn, width / k, height / k);
            this.tableFrame = outline[0]?.border ?? null;
            // each cell's outline drawn inside its box, as Graphviz strokes it
            const lines = [
                ...[...outline, ...drawn.frames].map((f) => {
                    const i = f.border / 2;
                    const inner = { x: f.x + i, y: f.y + i, width: f.width - f.border, height: f.height - f.border };
                    const points = roundedBoxOutline(inner, f.radius ?? 0);
                    return [...points, points[0]].map(([x, y]) => `${fx(x)},${fy(y)}`).join(" ");
                }),
                ...drawn.rules.map(([x0, y0, x1, y1]) => `${fx(x0)},${fy(y0)} ${fx(x1)},${fy(y1)}`),
            ];
            if (lines.length > 0) {
                const all = [shape?.lines, ...lines].filter((l) => l !== undefined && l !== "").join("; ");
                // ponytail: one width for every outline, the table's or the first cell's; per-cell widths when a file
                // mixes them
                const lineWidth = shape?.lineWidth ?? outline[0]?.border ?? drawn.frames[0]?.border;
                style = { ...style, shape: { ...style.shape, lines: all, lineWidth } };
                key = `${key}|table:${hashText(all)}`;
            }
        }
        return { meshKey: key, style };
    }

    /**
     * The model template a style asks for, once it is drawable; asking starts its load, and this
     * node is repainted when it is ready. Null for a built-in shape, while a model loads, and
     * when it failed: the node then draws `node.shape`.
     * @param o - The resolved style.
     * @returns The template, or null.
     */
    private modelFor(o: NodeStyleConfig): ModelTemplate | null {
        if (o.shape?.model === undefined) {
            return null;
        }

        const look = { unlit: o.effect?.unlit === true, wireframe: o.effect?.wireframe === true };
        return ModelCache.of(this.context)?.templateFor(this, o.shape, o.texture?.image, look) ?? null;
    }

    /**
     * The `node.texture` picture a style asks for, once it is drawable; asking starts its load, and
     * this node is repainted when it is ready. Null when none is named, while it loads, and when it
     * failed.
     * @param o - The resolved style.
     * @returns The texture, or null.
     */
    private imageFor(o: NodeStyleConfig): BaseTexture | null {
        const ref = o.texture?.image;
        if (ref === undefined || ref === "") {
            return null;
        }

        return (
            TextureCache.forScene(this.context.getScene(), this.context.getSession?.())?.textureFor(this, ref) ?? null
        );
    }

    /**
     * Build this node's mesh: an instance of its model when one is drawable, else its shape.
     * @param meshKey - The source mesh key.
     * @param o - The resolved style.
     * @returns The mesh.
     */
    private buildMesh(meshKey: string, o: NodeStyleConfig): AbstractMesh {
        const kept = this.#kept;
        this.#kept = null;
        const model = this.modelFor(o);
        if (model !== null) {
            kept?.dispose();
            this.setDrawn(model, null);
            const mesh = NodeMesh.createModelInstance(model, o.shape, `node-model-${String(this.id)}`);
            this.#modelBuilt = { mesh, scale: mesh.scaling.clone() };
            return mesh;
        }

        const image = this.imageFor(o);
        this.setDrawn(null, image);
        if (kept !== null && !kept.isDisposed()) {
            this.forgetMeasuredMesh();
            this.drawnRadiusMesh = null;
            return NodeMesh.reuse(
                kept,
                this.context.getMeshCache(),
                ...this.sourceArgs(meshKey, o, image),
                this.context.getScene(),
            );
        }

        return NodeMesh.create(
            this.context.getMeshCache(),
            ...this.sourceArgs(meshKey, o, image),
            this.context.getScene(),
        );
    }

    /**
     * Keep this node's mesh through a 2D/3D switch: see {@link keepNodeMeshForDimension}.
     * @returns The kept mesh, or null when the node is rebuilt as before.
     */
    private keepForDimension(): InstancedMesh | null {
        const mesh = this.#mesh;
        if (
            !(mesh instanceof InstancedMesh) ||
            mesh !== this.#anchor ||
            mesh.isDisposed() ||
            this.disposed ||
            this.#meshHeld ||
            this.batchSource !== null ||
            this.drawnModel !== null ||
            this.drawnAsGroup ||
            this.groupFill !== null ||
            this.groupFillKeep !== null
        ) {
            return null;
        }

        mesh.sourceMesh.removeInstance(mesh);
        this.#kept = mesh;
        return mesh;
    }

    /**
     * Whether a consumer read this node's mesh ({@link Node.mesh}), which keeps it from then on.
     * @returns True when one did.
     * @internal
     */
    get drawnHeld(): boolean {
        return this.#meshHeld;
    }

    /**
     * What {@link NodeMesh.create} and {@link NodeMesh.source} are asked for this node's source mesh.
     * @param meshKey - The source mesh key.
     * @param o - The resolved style.
     * @param image - The picture on its shape, or null.
     * @returns The mesh options and the creation options.
     */
    private sourceArgs(
        meshKey: string,
        o: NodeStyleConfig,
        image: BaseTexture | null,
    ): [Parameters<typeof NodeMesh.source>[1], Parameters<typeof NodeMesh.source>[2]] {
        return [
            // A source mesh with its picture is another source mesh than the one drawn while it loads.
            {
                styleId: `${meshKey}${image === null ? "" : "|image"}`,
                is2D: this.context.is2D(),
                size: this.size,
            },
            { shape: o.shape, texture: o.texture, effect: o.effect, border: o.border, picture: image },
        ];
    }

    /**
     * How a style compares with the one the mesh was drawn from: deep-equal, and deep-equal but for
     * its fill. One deep comparison answers both (the fill is one small subtree), and the answer is
     * kept for the same two objects: a repaint asks `nodeRebuildsFor` about a paint and then draws
     * it, and each asked `keepsMeshFor` and then `movesFor`, so a filter that ghosts every node
     * compared every node's whole style four times, most of a repaint at 50,000 nodes (#7966). A
     * paint's style is never written after it is built (as `reachOutline` relies on too),
     * so the identity of the pair stands for what they hold.
     * @param o - The resolved style.
     * @returns Both answers; both false when nothing is drawn yet.
     */
    private compareDrawn(o: NodeStyleConfig): { equal: boolean; equalButFill: boolean } {
        const drawn = this.drawnStyle;
        const kept = this.comparedDrawn;
        if (kept?.style === o && kept.drawn === drawn) {
            return kept;
        }

        this.comparedDrawn = { style: o, drawn, ...compareStyles(drawn, o) };
        return this.comparedDrawn;
    }

    /**
     * Whether a paint that does not keep this node's mesh can move the mesh onto its source instead
     * of building another (`moveInstance`): a paint that differs from the drawn one only in its
     * fill's color and opacity, which are in the source's material and `visibility` alone, so the
     * geometry, the label, the border and every other part hanging from the mesh stay as they are.
     * A faint view moves every node outside its branches this way (issue #6047). See `paintFrom`.
     * @param meshKey - Which source mesh the paint draws from.
     * @param o - The resolved style.
     * @returns Whether the mesh moves.
     */
    private movesFor(meshKey: string, o: NodeStyleConfig): boolean {
        const mesh = this.#mesh;
        const drawn = this.drawnStyle;
        return (
            mesh instanceof InstancedMesh &&
            mesh === this.#anchor &&
            this.#kept === null &&
            !mesh.isDisposed() &&
            drawn !== null &&
            this.drawnModel === null &&
            shaderPartOf(meshKey) === shaderPartOf(this.meshKey) &&
            this.compareDrawn(o).equalButFill &&
            !this.fitIsStale(o) &&
            this.modelFor(o) === null &&
            this.imageFor(o) === this.drawnImage
        );
    }

    /**
     * Draw this node's mesh from the source a paint names, keeping the mesh: see `movesFor`.
     * @param meshKey - Which source mesh the paint draws from.
     * @param o - The resolved style.
     * @param color - The per-instance color.
     */
    private moveTo(meshKey: string, o: NodeStyleConfig, color: Rgba | null): void {
        const mesh = this.#mesh as InstancedMesh;
        const fit = this.fitToLabel(meshKey, o);
        const scene = this.context.getScene();
        const source = NodeMesh.source(
            this.context.getMeshCache(),
            ...this.sourceArgs(fit.meshKey, fit.style, this.drawnImage),
            scene,
        );
        moveInstance(mesh, source);
        drawInRowOrder(mesh, this);
        this.#fit = { meshKey: fit.meshKey, style: fit.style };
        this.#source = source;
        this.meshKey = meshKey;
        this.drawnStyle = o;
        this.drawnColor = color;
        const metadata = mesh.metadata as { styleId?: string } | null | undefined;
        if (metadata) {
            metadata.styleId = meshKey;
        }
        // A pie or a stripe is drawn in the fill's opacity: they are built again, the mesh is not.
        this.syncDecorations(fit.meshKey, fit.style);
        this.applyInstancePaint(o, color);
        this.syncLabel(o, false);
        this.syncTooltip();
        this.syncHalo();
    }

    /**
     * Record the model and the picture this node draws, telling their caches when either changes.
     * @param model - The model template, or null.
     * @param image - The picture on its shape, or null.
     */
    private setDrawn(model: ModelTemplate | null, image: BaseTexture | null): void {
        if (model !== this.drawnModel) {
            noteModelDrawn(this.context.getScene(), this, model);
            this.drawnModel = model;
        }

        if (image !== this.drawnImage) {
            noteImageDrawn(this.context.getScene(), this, image);
            this.drawnImage = image;
        }
    }

    /**
     * The `node.texture` picture this node draws on its shape now, for the picture cache.
     * @returns The texture, or null.
     * @internal
     */
    imageDrawn(): BaseTexture | null {
        return this.drawnImage;
    }

    /**
     * What this node draws as a model, for the model cache's warnings.
     * @returns Its template, whether it is tinted and whether a reader's layer colored it.
     * @internal
     */
    modelDrawn(): {
        readonly template: ModelTemplate | null;
        readonly tinted: boolean;
        readonly colored: boolean;
        readonly clip: string | null;
    } {
        const color = this.drawnColor;
        const hex =
            color === null
                ? DEFAULT_NODE_COLOR
                : `#${[color.r, color.g, color.b].map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;
        const model = this.drawnModel;
        const mode = modelTintMode(this.drawnStyle?.shape);
        return {
            template: model,
            // Untinted only while some part that states its own color keeps it.
            tinted: mode === "on" || model === null || model.groups.every((group) => model.follows.has(group)),
            colored: hex !== DEFAULT_NODE_COLOR,
            clip: animationOf(this.drawnStyle?.shape),
        };
    }

    /**
     * Tell the layout and this node's edges that its size or shape changed. See `paintFrom`.
     */
    private geometryChanged(): void {
        // A layout that keeps nodes apart by their drawn size (`nodeGap`) has to look again;
        // the frame loop steps it while it is not settled.
        const engine = this.context.getLayoutManager().layoutEngine;
        // Once the frame loop has seen it settle it stops stepping it, so a woken layout is
        // started again too; otherwise it stays unsettled and nothing ever pushes the nodes apart.
        if (engine?.wakeForResize() === true) {
            this.context.getLayoutManager().running = true;
        }

        this.edgeEndsChanged();
    }

    /**
     * Tell this node's edges to measure their ends again, without waking the layout: the node's size did not change.
     */
    private edgeEndsChanged(): void {
        if (resizedSink) {
            // A repaint of many nodes finds all their edges in one walk afterwards.
            resizedSink.add(this);
            return;
        }

        // Its own built edges measure their ends again and are placed: an edge stored with no `Edge` keeps no
        // cached ends. Outside a style pass (a model or picture landing on a frame of its own) nothing else makes
        // the frame loop visit them: it places edges only when a node moved, and this node did not. Without it the
        // edges kept the ends measured against the placeholder shape whenever the model landed after the last walk,
        // so one story drew two pictures (#4392). Only this node's: a walk of every edge here made putting one node
        // back on a million-edge graph place every edge (issue #9164). Measured again here, not only by the update
        // manager, so a context that has none still draws the ends on the new shape.
        for (const edge of dataManagerInternals.builtEdgesAt(this.context.getDataManager(), this.id)) {
            edge.invalidatePositionCache();
        }

        this.context.getUpdateManager?.().placeEdgesOfNode(this);
    }

    /**
     * Build the mesh, the label and the effects one resolved style asks for.
     *
     * The one place a node's appearance is applied, whichever stack resolved it. It is keyed on
     * the SOURCE MESH rather than on a style, because that is what decides whether anything has
     * to be rebuilt: two nodes of one shape and size differing only in color share a mesh, and
     * the color is one buffer write on an instance that is already correct. A group following
     * its members is drawn as a region behind them (`groupRegionPaint`).
     * @param meshKey - Which source mesh this node is drawn from.
     * @param style - The resolved style the mesh, the label and the effects are built from.
     * @param color - The per-instance color, or null when the style carries it itself.
     */
    private paintFrom(meshKey: string, style: NodeStyleConfig, color: Rgba | null): void {
        this.drawnAsGroup = this.context.getLayoutManager().groupBox(this.id) !== undefined;
        const seenThrough = this.paintedOpacity < 1;
        if (this.drawnAsGroup) {
            const region = groupRegionPaint(meshKey, style);
            this.drawPaint(region.meshKey, region.style, color);
        } else {
            this.drawPaint(meshKey, style, color);
        }

        // A body turning translucent (or opaque) moves where a plain line leaves it (`Edge.bareEnd`, #8281) though
        // the node did not move, so its edges measure their ends again (issue #9875). Its size did not change, so a
        // settled `nodeGap` layout is not woken.
        if (seenThrough !== this.paintedOpacity < 1) {
            this.edgeEndsChanged();
        }

        this.context.getNodeBatches?.()?.sync(this);
    }

    /**
     * Whether a paint that hides this node can leave the mesh it draws as it is, hidden, rather than build the
     * paint's own: a hidden node draws nothing, so the mesh it would be built from is never seen. Hiding a layer
     * over 10,000 nodes built every node's mesh again for the look under it, and showing the layer built them back
     * (issue #10323); kept, showing it finds the mesh it had (`keepsMeshFor`). Only a plain node drawn as it is:
     * a filter's context point, a group's region, a model and a shader drawing are painted in full, and so is a
     * hidden look of another shape, border or label: its edges stop at the outline it is painted with, as they do on the
     * batched path.
     * @param o - The paint's style.
     * @returns True when the paint only hides the node.
     */
    private hidesOverDrawn(o: NodeStyleConfig): boolean {
        return (
            o.visible === false &&
            this.drawnStyle !== null &&
            this.drawnStyle.visible !== false &&
            this.renderState === "visible" &&
            !this.drawnAsGroup &&
            this.shaderPath === null &&
            this.drawnModel === null &&
            this.#kept === null &&
            this.#mesh !== null &&
            !this.#anchor.isDisposed() &&
            // the hidden node's edges still stop at the outline it is painted with (`Edge.bareEnd`)
            sameOutline(this.drawnStyle, o)
        );
    }

    /** Hide this node over the mesh it draws: see {@link Node.hidesOverDrawn}. */
    private hideOverDrawn(): void {
        this.hiddenOverDrawn = true;
        if (!this.styleHidden) {
            this.styleHidden = true;
            this.applyRenderState();
            // an edge pulled from the row table onto this node's row draws nothing to a hidden row: its edges look again
            this.context.getUpdateManager?.()?.noteEndsChanged(this.index);
        }
    }

    /**
     * Whether this node is hidden over a mesh drawn for an earlier paint ({@link Node.hidesOverDrawn}), so a mask
     * that draws it in context paints it in full first.
     */
    private hiddenOverDrawn = false;

    /**
     * Draw a paint as it is, with its shader path taken into account: see `paintFrom` and
     * `shadedPaint`.
     * @param paintKey - Which source mesh the paint draws from.
     * @param paintStyle - The resolved style.
     * @param color - The per-instance color.
     */
    private drawPaint(paintKey: string, paintStyle: NodeStyleConfig, color: Rgba | null): void {
        const stats = this.context.getStatsManager();
        stats.startMeasurement("Node.updateMesh");
        try {
            this.drawShadedPaint(paintKey, paintStyle, color);
        } finally {
            stats.endMeasurement("Node.updateMesh");
        }
    }

    /**
     * The measured part of `drawPaint`.
     * @param paintKey - Which source mesh the paint draws from.
     * @param paintStyle - The resolved style.
     * @param color - The per-instance color.
     */
    private drawShadedPaint(paintKey: string, paintStyle: NodeStyleConfig, color: Rgba | null): void {
        if (this.hidesOverDrawn(paintStyle)) {
            this.hideOverDrawn();
            return;
        }

        this.hiddenOverDrawn = false;
        const shaded = this.shadedPaint(paintKey, paintStyle);
        const { meshKey, style: o } = shaded;
        this.shaderPath = shaded.path;

        // Only skip update if the source mesh is the same AND mesh is not disposed
        // (mesh can be disposed when switching 2D/3D modes via meshCache.clear())
        //
        // WHAT THIS RETURN MAY AND MAY NOT SKIP. The mesh key is minted from the channels whose
        // role is `mesh` alone, so an unchanged key means the GEOMETRY is unchanged and nothing
        // more. The two `instance` channels are compensated for by `StylePainter.nodePaintOf`,
        // which folds opacity into the key string, and by the color write below. The `content`
        // channels -- the label and its typography -- are compensated for by nothing at all, so
        // they are applied here. See `drawnLabelText` for the defect that reached a consumer.
        // A DIFFERENT KEY FOR THE SAME STYLE IS NOT A REBUILD. Every element is constructed from
        // the bootstrap paint, whose key is a sentinel no session key ever equals, and the first
        // style pass then hands it the session's key -- for the same style, whenever no layer
        // touches the element, which is every element of a plain load. Comparing keys alone
        // rebuilt every node and edge once: dispose the placeholder mesh, build the same mesh
        // again. Babylon's dispose is a linear search of the scene's mesh list and of the parent's
        // children, so that rebuild cost the size of the scene per element and the load grew as
        // its square (issue #388: 4,000 nodes took 28 s, 10,000 never finished). A style that is
        // deep-equal to the one the current mesh was built from means the same geometry, the same
        // color and the same content by construction, so the key is adopted and nothing is
        // touched.
        if (this.keepsMeshFor(meshKey, o, color)) {
            this.meshKey = meshKey;
            this.drawnStyle = o;
            this.drawnColor = color;
            // The mesh keeps its geometry and takes the key it is now drawn under: what a reader of
            // the scene (test/browser/every-element-leaves-the-bootstrap-paint.test.ts) uses to
            // tell an element the hand-over reached from one it did not.
            const metadata = this.#anchor.metadata as { styleId?: string } | undefined;

            if (metadata !== undefined) {
                metadata.styleId = meshKey;
            }
            this.applyInstancePaint(o, color);
            this.syncLabel(o, false);
            this.syncTooltip();
            this.syncHalo();
            return;
        }

        if (this.movesFor(meshKey, o)) {
            this.moveTo(meshKey, o, color);
            return;
        }

        // Width, height, depth, flatness and a border move a node's surface as surely as its size
        // and shape do, so any of them sends the edges back to find it.
        const fittedBefore = this.fittedExtent;
        const fit = this.fitToLabel(meshKey, o);
        const geometryChanged =
            !isEqual(this.drawnStyle?.shape, o.shape) ||
            !isEqual(this.drawnStyle?.border, o.border) ||
            !isEqual(fittedBefore, this.fittedExtent) ||
            this.modelFor(o) !== this.drawnModel;

        this.meshKey = meshKey;
        this.drawnStyle = o;
        this.drawnColor = color;

        // Save the current position before disposing the mesh
        // This is critical for style changes when layout is settled,
        // because updateNodes() won't be called to restore positions
        this.followRow();
        const savedPosition = {
            x: this.#anchor.position.x,
            y: this.#anchor.position.y,
            z: this.#anchor.position.z,
        };

        // Only dispose if not already disposed
        this.disposeMesh();

        this.size = o.shape?.size ?? 0;
        this.shapeType = o.shape?.type;

        // If the GEOMETRY changed -- size or shape -- invalidate connected edges so they
        // recalculate their endpoints against the new surface.
        //
        // THE DEFECT THIS FIXES, which is the product owner's report "when I change shapes the
        // edges are no longer touching the surface of the node": until now this test read
        // `this.size !== oldSize` alone. A shape change at constant size left `size` equal, so
        // nothing was invalidated; `Edge.update` then hit its dirty check (Edge.ts: "if
        // (!srcMoved && !dstMoved) return") and returned BEFORE `transformArrowCap()` could
        // re-shoot the ray at the new mesh, so the edge kept the endpoints it had computed
        // against the PREVIOUS geometry. Icosphere and box at the same declared size have
        // bounding radii of 0.75 and 0.866, so the gap is immediately visible.
        //
        // TO ANSWER THE QUESTION AS ASKED -- "I think that used to work in the old shell, did you
        // create a different code path that doesn't do that?": it DID used to work, and no, the
        // shell did not create a code path that skips this. The regression is entirely inside
        // graphty-element, and git dates it exactly:
        //
        //   973f1d96, 2025-11-11, "edge performance enhancements" -- introduced `_lastSrcPos` /
        //   `_lastDstPos` and the early return in `Edge.update`. BEFORE that commit `update()`
        //   called `transformArrowCap()` unconditionally on every frame, so an edge re-shot its
        //   ray at the node meshes continuously and a shape change reattached within one frame,
        //   for free. The dirty check bought back that per-frame ray cast and, with it, silently
        //   made every non-positional geometry change invisible to the edges.
        //
        //   a2cb98c5, 2026-01-04, "improved layer and selection management" -- added the
        //   invalidation block below, guarded on `this.size !== oldSize`, written for SELECTION
        //   (which grows a node). It restored the behavior for size only. Shape was never
        //   covered, which is why the regression survived it.
        //
        // Every route into a repaint -- a style pass draining its dirty set, a 2D/3D switch, a
        // selection growing a node -- converges on this same method and this same guard, so no
        // route bypasses a recalculation another route performs. The old shell saw it work
        // because it predates 973f1d96, not because it called anything different.
        //
        // THIS STAYS A CONDITION, never an unconditional invalidation: the loop is O(E) per node
        // because a Node holds no incident-edge index, and a color-only repaint reaches this
        // line too, so invalidating unconditionally would make a full repaint O(N*E). The cost
        // is unchanged for the size case and newly reachable for the shape case; if a repaint
        // that changes every node's shape ever hitches, the answer is a per-node edge index, not
        // removing the guard.
        if (geometryChanged) {
            this.geometryChanged();
        }

        const built = this.build(fit.meshKey, fit.style);
        // the new mesh is drawn at scale 1 until the sizing pass scales it for its size space: a view scale left from
        // the old mesh built a screen-pixel border for a size the node is no longer drawn at (#10434). Leaving a batch
        // builds a mesh too, but moves the old scale onto it, so the view scale is kept there.
        this.#wholeScale = 1;

        // Restore the saved position to the new mesh
        this.setMeshPosition(savedPosition.x, savedPosition.y, savedPosition.z);
        this.syncBorder(fit.meshKey, fit.style);
        this.syncDecorations(fit.meshKey, fit.style);

        // Parent to graph-root for XR gesture support
        const graphRoot = this.context.getScene().getTransformNodeByName("graph-root");
        if (graphRoot) {
            this.#anchor.parent = graphRoot;
        }

        // Add metadata for XR controller raycasting
        // IMPORTANT: For InstancedMesh, we must set metadata on the INSTANCE, not spread from source
        built.metadata = {
            graphNode: this,
            styleId: meshKey,
            nodeId: this.id,
            drawOrder: o.shape?.drawOrder,
        };

        // Restore position from layout engine after mesh recreation
        // This ensures the mesh doesn't reset to (0, 0, 0) when style changes
        const layoutManager = this.context.getLayoutManager();
        const engine = layoutManager.layoutEngine;
        const pos = engine === undefined ? undefined : layoutEngineInternals.positionOf(engine, this);
        if (pos) {
            const at = transitionsOf(layoutManager)?.place(this, pos) ?? pos;
            this.setMeshPosition(at.x, at.y, at.z ?? 0);
        }

        // recreate label if needed
        //
        // UNCONDITIONALLY, which is what the `true` says. A label's plane is PARENTED to the
        // node's mesh (`RichTextLabel._attachToTarget`), and Babylon disposes a mesh's children
        // with it -- so the label that was on screen a moment ago went with the mesh disposed
        // above, whatever the new style says about it.
        this.syncLabel(o, true);
        // A tooltip's plane is parented to the mesh too, so one on screen went with the mesh
        // disposed above: put it back on the new one. Pointing at a node often restyles it (a
        // hover layer), so without this the tooltip vanished the moment it was drawn.
        const tooltipShown = this.tooltip !== undefined;
        this.hideTooltip();
        this.syncTooltip();
        if (tooltipShown) {
            this.showTooltip();
        }

        // The new mesh is made pickable and clickable; the drag handler carries over (see
        // NodeBehavior.addDefaultBehaviors).
        NodeBehavior.addDefaultBehaviors(this, this.opts);

        // The mesh above is a NEW instance, so everything that lives ON an instance rather than
        // in its source has to be said again: what the masks said about this node, and everything
        // the `instance` role covers. Otherwise a restyle silently un-hides a filtered node,
        // drops its halo, and repaints it in its source mesh's own color.
        this.applyRenderState();
        this.applyInstancePaint(o, color);
    }

    /**
     * Tears down every Babylon resource this node owns.
     *
     * THE DEFECT THIS CLOSES: no Node.dispose existed at all. `DataManager.clear()` emptied its
     * maps and called `meshCache.clear()`, which disposes the cached SOURCE meshes -- and Babylon
     * disposes a source's instances with it, which is the only reason node spheres vanished on a
     * dataset clear. Everything a node creates OUTSIDE the cache survived: its label
     * (RichTextLabel builds its own plane and dynamic texture) and its drag handler's observers.
     * See Edge.dispose for the visible half of the same bug, the arrowheads.
     *
     * ORDER MATTERS. The label and drag handler go first, which hold their own meshes and scene
     * observers; then the mesh itself last, so nothing is asked about a mesh that is already gone.
     * The outline ring is a child of the mesh and goes with it.
     *
     * THE GLOW IS DELIBERATELY NOT REMOVED HERE. Membership of the glow layer is keyed by the
     * SHARED source mesh that MeshCache hands out instances of -- one source per style id -- so
     * calling `NodeEffects.applyGlowEffect(mesh, undefined)` from here would darken every OTHER
     * node that still uses this style. The source is owned by the cache, so it is freed when the
     * cache is cleared.
     *
     * A DISPOSED NODE STILL RECEIVES CALLS, which is why the private `disposed` flag exists rather than
     * this method simply freeing things. `DataManager.dispose()` does not take nodes out of the
     * layout engine (`clear()` does, #121), so `UpdateManager` can keep iterating the engine's
     * node and edge lists; and `SelectionManager.selectedNode` holds a Node across a dataset
     * boundary and calls `updateStyle` + `update` on it when the selection is finally cleared.
     * Both paths would have hit `update()`'s recreate-if-disposed branch and rebuilt the mesh of a
     * node nobody owns. Calling this twice is safe.
     */
    dispose(): void {
        if (this.disposed) {
            return;
        }

        this.disposed = true;
        if (this.#modelMarked) {
            loadedChunk()?.markModelNode(this.context.getScene(), this, [], null);
            this.#modelMarked = false;
        }
        this.#playing?.stop(this);
        this.#playing = null;
        this.rowTable?.drop(this.row);
        this.context.getNodeBatches?.()?.leave(this);
        this.context.getUpdateManager?.().viewSizedNodeDisposed(this);

        this.pointerHandler?.dispose();
        this.pointerHandler = undefined;
        const { byId } = nodePointerRosterOf(this.drawnScene);
        if (byId.get(this.id) === this) {
            byId.delete(this.id);
        }

        if (this.label) {
            this.label.dispose();
            this.label = undefined;
        }

        for (const label of this.shapeTextLabels) {
            label.dispose();
        }
        this.shapeTextLabels = [];
        this.drawnShapeTexts = undefined;
        this.xlabelLabel?.dispose();
        this.xlabelLabel = undefined;
        this.drawnXlabel = undefined;

        // A tooltip outlives no node: its plane is not parented to the node's mesh, so nothing
        // else would take it down and a hovered node that is then removed would leave its words
        // floating over the graph.
        this.hideTooltip();

        // Cleared with it, so the cache never says a label is drawn that is not.
        this.drawnLabelText = undefined;
        this.drawnLabelStyle = undefined;

        if (this.halo) {
            if (!this.halo.isDisposed()) {
                this.halo.dispose();
            }

            this.halo = null;
        }

        if (this.contextPoint) {
            if (!this.contextPoint.isDisposed()) {
                this.contextPoint.dispose();
            }

            this.contextPoint = null;
        }

        this.shaderDrawing?.forget(this);
        this.shaderDrawing = null;

        this.setDrawn(null, null);
        this.disposeMesh();
    }

    /**
     * Reports whether {@link Node.dispose} has run on this node.
     *
     * Note this is about the NODE, not about `node.mesh.isDisposed()`: a live node's mesh is
     * disposed and rebuilt on every style change and on a 2D/3D switch, so the mesh's own flag
     * says nothing about whether the node is still part of the graph.
     * @returns True once this node has been disposed
     */
    isDisposed(): boolean {
        return this.disposed;
    }

    /**
     * How the renderer is currently drawing this node.
     * @returns The render state.
     */
    getRenderState(): NodeRenderState {
        // A node a style hides is drawn as a filtered-out one would be, minus the context point:
        // it is still in the graph, so it is no one's context.
        return this.styleHidden && this.renderState === "visible" ? "hidden" : this.renderState;
    }

    /**
     * Say how the renderer should draw this node.
     *
     * HIDING IS NOT DELETION. The node keeps its row in the store, its dense index, its position,
     * its results and its place in the layout engine; only the meshes stop being drawn. Showing it
     * again re-enables the meshes it already has, so nothing is rebuilt and no layout runs.
     * @param state - What the visibility mask says about this node.
     * @returns True when this changed the state, which is what lets the renderer apply a mask as a
     *     delta and touch nothing that did not move.
     */
    setRenderState(state: NodeRenderState): boolean {
        if (this.renderState === state) {
            return false;
        }

        this.renderState = state;
        const paint = this.sessionPaint;
        if (this.hiddenOverDrawn && state === "context" && paint !== null) {
            // drawn in context from its own paint, as it was before it kept the mesh it was shown with
            this.paintFrom(paint.meshKey, paint.style, paint.color);
            this.measureRow();
        }

        this.applyRenderState();

        return true;
    }

    /**
     * Whether this node is in the session's selection.
     * @returns True when it is selected.
     */
    isSelected(): boolean {
        return this.selected;
    }

    /**
     * Whether selecting or deselecting this node only shows, hides or builds its halo instance, which reports itself
     * (`UpdateManager.haloTouched`): it has no shader drawing, no model and no batch. A label the halo rings moves
     * itself on a frozen list (`RichTextLabel.setRing`): counting it here thawed the list on every click on a labeled
     * graph, 60 to 90 ms of a deselect at 10,000 nodes (issue #10728).
     * @returns True when it does.
     * @internal
     */
    get selectionShowsOnlyHalo(): boolean {
        return this.shaderDrawing === null && this.drawnModel === null && !this.drawnByBatch();
    }

    /**
     * Say whether this node is selected.
     * @param selected - What the selection mask says about this node.
     * @returns True when this changed the state.
     */
    setSelected(selected: boolean): boolean {
        if (this.selected === selected) {
            return false;
        }

        this.selected = selected;
        sceneWrites.count++;
        this.applyRenderState();
        this.shaderStateChanged("selected", selected);
        if (!this.selectionShowsOnlyHalo) {
            // A shader, a model or a batch draws the selection: more than the halo it reports.
            this.context.getUpdateManager?.().meshesShownOrHidden();
        }

        return true;
    }

    /**
     * Put the meshes into the state the two masks describe.
     *
     * Every operation here is O(1) per node and touches no style, no material and no layer: a
     * node is drawn or it is not, and the two overlays are instances of ONE shared source mesh
     * each, so the halo and the context point cost no material of their own however many nodes
     * carry one.
     */
    private applyRenderState(): void {
        if (this.disposed) {
            return;
        }

        const state = this.getRenderState();
        const drawn = state === "visible";
        this.rowTable?.hide(this.row, !drawn);

        if (!this.#anchor.isDisposed()) {
            this.#anchor.setEnabled(drawn);
            // A hidden node must not swallow a click meant for whatever is behind it, and a
            // context point is background rather than a target.
            if (this.#mesh !== null) {
                this.#mesh.isPickable = drawn;
            }
        }

        const labelMesh = this.label?.labelMesh;
        if (labelMesh && !labelMesh.isDisposed()) {
            labelMesh.setEnabled(drawn);
        }

        // A node that has just been filtered out cannot be under the pointer any more, and a
        // tooltip left hanging over a node that is no longer drawn is words with nothing under
        // them. Taken down rather than disabled, on the same terms as leaving a node: a tooltip
        // carries a dynamic texture and is cheap to build again when the pointer comes back.
        if (!drawn) {
            this.hideTooltip();
        }

        this.showOverlay("context", state === "context");
        // A hidden node draws no halo: the selection is still the selection, but there is nothing
        // on screen for it to ring.
        this.syncHalo();
    }

    /**
     * What a selected node is configured to look like.
     *
     * Read on every overlay pass rather than cached, because a consumer can restyle the
     * selection while a selection is on screen and a cached answer would keep drawing the old
     * one until something else happened to rebuild the node.
     * @returns The configured color, scale and opacity.
     */
    private selectionStyle(): GraphSelectionStyleConfig {
        return this.context.getStyles().config.graph.selection ?? DEFAULT_SELECTION_STYLE;
    }

    /**
     * The look this node's halo is drawn in, or null when it draws none.
     *
     * ONE HALO, TWO SOURCES. The selection draws one on a selected node, in the configured
     * selection style; a layer draws one on any node through the `node.halo*` channels. A
     * node with both shows one halo: each value the layer set wins and the selection style gives
     * the rest, and a layer's `node.halo: false` takes the halo off even a selected node. With
     * the starting rows on, the Selected row draws the selection's halo as a style instead, so
     * the selection itself draws none and a node never carries two.
     * @returns The color, scale and opacity, or null.
     */
    private haloLook(): GraphSelectionStyleConfig | null {
        const selectionDraws = this.selected && this.context.getStyles().config.graph.startingRows !== true;
        return haloLookOf(this.drawnStyle?.effect?.halo, this.selectionStyle(), selectionDraws);
    }

    /**
     * Draw or take down this node's halo from the selection and the layers as they now stand.
     */
    private syncHalo(): void {
        // Drawn only while the node is: a layer hiding it (what lies outside a time window) hides its halo too.
        const look = this.getRenderState() === "visible" ? this.haloLook() : null;
        this.syncModelMark();
        if (this.drawnModel !== null) {
            // A copy of one part, scaled out, is no halo for a model: its silhouette is marked instead.
            this.showOverlay("halo", false);
            return;
        }

        if (this.drawnByBatch()) {
            // The shader batch draws the halo from the radius; the mesh halo would be the proxy's.
            this.showOverlay("halo", false);
            this.ringLabel(look === null || look.opacity === 0 ? null : look.scale);
            this.syncShaders();
            return;
        }

        this.showOverlay("halo", look !== null, look ?? undefined);
    }

    /**
     * The model instances this node draws: its root and every part, or none for a built-in shape.
     * @returns The instances.
     */
    private modelInstances(): AbstractMesh[] {
        const model = this.drawnModel;
        const root = this.#mesh;
        if (model === null || root === null || root.isDisposed()) {
            return [];
        }

        return [root, ...root.getChildMeshes(true)].filter(
            (part) => part instanceof InstancedMesh && model.groups.includes(part.sourceMesh),
        );
    }

    /**
     * Play the clip `node.modelAnimation` names on this node's model, at its speed and start, or
     * forget the clip of a model it no longer draws.
     * @param style - The resolved style.
     */
    private syncModelAnimation(style: NodeStyleConfig): void {
        const animation = this.drawnModel?.animation ?? null;
        if (this.#playing !== animation) {
            this.#playing?.stop(this);
            this.#playing = animation;
        }

        if (animation === null) {
            return;
        }

        const clip = animationOf(style.shape);
        animation.play(
            this,
            this.modelInstances(),
            clip !== null && animation.clips.has(clip) ? clip : null,
            style.shape?.modelAnimationSpeed ?? 1,
            style.shape?.modelAnimationOffset ?? 0,
        );
    }

    /**
     * Mark, change or take off the silhouette band of a model node: its halo, else its outline,
     * else its glow, drawn around the model's outline on screen (src/models/NodeOutlineLayers.ts).
     */
    private syncModelMark(): void {
        const model = this.drawnModel;
        const look = model === null || this.getRenderState() !== "visible" ? null : this.modelMarkLook();
        if (look === null && !this.#modelMarked) {
            return;
        }

        const chunk = loadedChunk();
        if (chunk === null) {
            return;
        }

        const parts =
            this.#mesh === null || this.#mesh.isDisposed() ? [] : [this.#mesh, ...this.#mesh.getChildMeshes(true)];
        const meshes = parts.filter(
            (part) => model !== null && part instanceof InstancedMesh && model.groups.includes(part.sourceMesh),
        );
        chunk.markModelNode(this.context.getScene(), this, meshes, look);
        this.#modelMarked = look !== null;
    }

    /**
     * The band a model node is marked with: its halo (selection or `node.halo*`), else its
     * outline, else its glow. Width in pixels: a halo's `(scale - 1) x 6` (3 at the default
     * 1.45, a line that hugs the model at any zoom: at 9 a small model drawn 20 pixels tall
     * vanished into a disc of the mark), an outline's width x 4, a glow's strength x 8, each
     * between 2 and 16.
     * @returns The look, or null for no mark.
     */
    private modelMarkLook(): ModelMarkLook | null {
        const pixels = (value: number): number => Math.min(16, Math.max(2, Math.round(value)));
        const halo = this.haloLook();
        if (halo !== null && halo.opacity !== 0) {
            const { rgb } = readColor(halo.color, DEFAULT_SELECTION_STYLE.color);
            return { color: rgb.toHexString(), thickness: pixels((halo.scale - 1) * 6) };
        }

        const effect = this.drawnStyle?.effect;
        if (effect?.outline !== undefined && NodeEffects.outlineDrawn(effect)) {
            const { rgb } = readColor(NodeEffects.extractColorValue(effect.outline.color), DEFAULT_OUTLINE_COLOR);
            const width = NodeEffects.outlineWidthOf(this.context.getScene(), effect.outline.width);
            return { color: rgb.toHexString(), thickness: pixels(width * 4) };
        }

        const glow = NodeEffects.extractColorValue(effect?.glow?.color);
        const strength = effect?.glow?.strength ?? 1;
        if (glow !== undefined && strength > 0) {
            const { rgb } = readColor(glow, DEFAULT_GLOW_COLOR);
            return { color: rgb.toHexString(), thickness: pixels(strength * 8) };
        }

        return null;
    }

    /**
     * Redraw this node's selection halo from the configuration as it now stands.
     *
     * Called for every node when `graph.setSelectionStyle()` changes it. A node with no halo has
     * nothing to redraw and nothing happens.
     */
    refreshSelectionOverlay(): void {
        if (this.disposed) {
            return;
        }

        this.syncHalo();
    }

    /**
     * Turn one of this node's two overlays on or off, building it the first time it is needed.
     * @param kind - Which overlay.
     * @param wanted - Whether it should be drawn.
     * @param look - The halo's look; the selection style when absent.
     */
    private showOverlay(
        kind: "halo" | "context",
        wanted: boolean,
        look: GraphSelectionStyleConfig = this.selectionStyle(),
    ): void {
        const existing = kind === "halo" ? this.halo : this.contextPoint;

        // A HALO OF OPACITY 0 IS NOT DRAWN AT ALL. Drawn invisible it still covered the node in
        // the depth and stencil buffers, so an outline on a selected node (`node.outline`) was
        // painted over the whole node instead of around it. The halo's OWN look: a layer's
        // halo is drawn even while the selection's own halo is hidden at opacity 0.
        if (!wanted || (kind === "halo" && look.opacity === 0)) {
            // Only a drawn overlay makes the node walk each frame (`walksEachFrame`), so hiding one
            // that is not drawn changes nothing the batch needs to hear: a time window that hides
            // 40,000 plain nodes asked it 80,000 times (issue #6025).
            const drawn = existing?.isEnabled() === true;
            this.hideOverlay(kind, existing);
            if (drawn) {
                this.context.getNodeBatches?.()?.rewalk(this);
            }

            return;
        }

        const selection = look;
        const { overlay, built } = this.overlayToShow(kind, existing, selection);

        if (kind === "halo") {
            this.halo = overlay;
            // WRITTEN ON EVERY PASS, not only when the halo is built. Every halo in the graph is
            // an instance of ONE source mesh and shares ONE material, so a selection restyled
            // while a selection is on screen is this one write -- and it is the same write for
            // one selected node and for forty thousand. Minting a source mesh per appearance
            // instead would leave one behind in the cache for every color a color picker
            // passed through.
            Node.paintHalo(overlay, look);
            this.ringLabel(look.scale);
            // The node's own geometry, stretched about its center so its band is one width all
            // round (haloAxisScale): a box gets a box, a cylinder a cylinder, and a node drawn
            // wider than tall a halo as thick at its top as at its sides.
            this.haloScale = selection.scale;
            this.scaleHalo(overlay);
        } else {
            this.contextPoint = overlay;
            overlay.scaling.setAll(Math.max(this.size, MIN_OVERLAY_SIZE) * CONTEXT_POINT_SCALE);
        }

        this.syncOverlayPositions();
        if (kind === "halo") {
            this.context.getUpdateManager?.().haloTouched(overlay, built);
        }

        overlay.setEnabled(true);
        this.context.getNodeBatches?.()?.rewalk(this);
    }

    /**
     * Scale the halo to the node's drawn scale, stretched about its center so its band is one
     * width all round (haloAxisScale). Run again whenever the node is drawn at a new scale: the
     * halo hangs from graph-root, not from the anchor, so a node shrunk to its size on screen
     * (`node.sizeSpace` "screen" or "pivot") would otherwise sit on a halo at its old size
     * (issue #10404).
     * @param halo - The halo.
     */
    private scaleHalo(halo: AbstractMesh): void {
        const own = this.#anchor.scaling;
        // a 2D halo is grown from the outline in its source already (applyFlatHalo): drawn at the node's own scale
        const grow = isGrownHalo(halo)
            ? { x: 1, y: 1, z: 1 }
            : haloAxisScale(
                  halo.getBoundingInfo().boundingBox.extendSize,
                  this.haloScale,
                  // the halo's geometry is the node's plain outline (createOverlay), so the border counts only past it
                  // (#10435); in the mesh's own units, as the border is built under the anchor: divided by the anchor's
                  // scale it was counted twice, and a node drawn at its screen size got a halo far past its border
                  // (#10496)
                  this.borderReach - this.fillInset(),
              );
        halo.scaling.copyFromFloats(own.x * grow.x, own.y * grow.y, own.z * grow.z);
        this.haloLift = flatHaloLift(halo, own.z);
    }

    /**
     * The overlay to draw: the one built already, a spare halo, or a new instance.
     * @param kind - Which overlay.
     * @param existing - The one this node holds, or null.
     * @param selection - The halo's look.
     * @returns The overlay, and the meshes just built for it: none, its instance, or its instance and its source.
     */
    private overlayToShow(
        kind: "halo" | "context",
        existing: AbstractMesh | null,
        selection: GraphSelectionStyleConfig,
    ): { overlay: AbstractMesh; built: number } {
        // A halo is the node's own shape, so a node redrawn in another shape needs another halo,
        // and its own look's material, so a halo changing look needs another one too.
        const stale = kind === "halo" && existing !== null && this.haloKey !== this.haloSourceKey(selection);
        if (stale && !existing.isDisposed()) {
            existing.dispose();
        }

        if (existing && !stale && !existing.isDisposed()) {
            return { overlay: existing, built: 0 };
        }

        const spare = kind === "halo" ? this.takeSpareHalo(selection) : null;
        if (spare !== null) {
            return { overlay: spare, built: 0 };
        }

        // The first halo of a look also builds its source mesh (a cache miss), which the frame must be told of too, or
        // the first selection on a page thaws the frozen list (issue #10124).
        const cache = this.context.getMeshCache();
        const { misses } = cache;
        const overlay = this.createOverlay(kind, selection);
        return { overlay, built: cache.misses > misses ? 2 : 1 };
    }

    /**
     * A halo another node gave back, in this look, to draw this node's with: a selection moved from one node to another
     * then builds no mesh, which a frame would have to find and draw (issue #10128).
     * @param look - The halo's look.
     * @returns The halo, or null when none is spare.
     */
    private takeSpareHalo(look: GraphSelectionStyleConfig): AbstractMesh | null {
        const key = this.haloSourceKey(look);
        const spare = spareHalos.get(this.context.getScene())?.get(key);
        while (spare !== undefined && spare.length > 0) {
            const halo = spare.pop();
            if (halo !== undefined && !halo.isDisposed()) {
                this.haloKey = key;
                return halo;
            }
        }

        return null;
    }

    /**
     * Stop drawing one of this node's overlays, keeping it for the next time it is wanted.
     * @param kind - Which overlay.
     * @param existing - The overlay, when one was built.
     */
    private hideOverlay(kind: "halo" | "context", existing: AbstractMesh | null): void {
        if (kind === "halo" && existing && !existing.isDisposed() && this.haloKey !== null) {
            // Given back, hidden, for the next node to draw a halo in this look (`takeSpareHalo`).
            this.context.getUpdateManager?.().haloTouched(existing, 0);
            this.spareHalo(this.haloKey, existing);
            this.halo = null;
            this.haloKey = null;
        }

        if (existing && !existing.isDisposed()) {
            existing.setEnabled(false);
        }

        if (kind === "halo") {
            this.ringLabel(null);
        }
    }

    /**
     * Keep the label clear of the halo as it keeps clear of the node, and have the label overlap
     * pass look again: the label moved with no node moving.
     * @param scale - The halo's size over the node's, or null when no halo is drawn.
     */
    private ringLabel(scale: number | null): void {
        const { label } = this;
        if (label?.setRing(scale) === true) {
            LabelDeclutter.track(this.#anchor.getScene(), this.context, this);
        }
    }

    /**
     * The color this node is drawn in now, as `#rrggbb` (with `aa` when not opaque): what the
     * last paint of the style stack gave it, after hidden rows, runs, notes and data changes have
     * repainted it. Null before its first paint. A read for tests and tools that must check what
     * was drawn rather than what the stack would explain.
     * @returns The drawn color, or null.
     * @since 3.26.0
     */
    get drawnFill(): string | null {
        return toColorValue(this.drawnColor)?.hex ?? null;
    }

    /**
     * How far the node's drawn surface reaches from its center at most: its largest half-extent,
     * in the units its position is laid out in.
     *
     * THE NODE'S OWN EXTENT, not its world one. The node and the halo are children of
     * `graph-root`, and an XR gesture scales that root -- so measuring in world space would
     * count the gesture in a value that is compared with layout coordinates and local scalings.
     *
     * Counts the border as drawn now, so a border in screen pixels makes it change with the zoom;
     * a layout reads `layoutRadius` instead.
     * @returns The radius; the style's own size when the mesh has no bounds yet.
     */
    get drawnRadius(): number {
        return this.surfaceRadius + this.borderReach;
    }

    /**
     * {@link Node.drawnRadius} without a border drawn in screen pixels (`border.screenWidth`):
     * the radius a layout spaces this node by (`nodeGap`). That border's reach in the scene
     * changes with every zoom, so counting it made the spacing depend on the camera the layout
     * ran under; the few pixels it adds are left to the gap (#3532).
     * @returns The radius.
     * @internal
     */
    get layoutRadius(): number {
        return this.surfaceRadius + this.sceneBorderReach;
    }

    /**
     * The radius of a sphere holding the whole node, for a layout that keeps nodes apart as spheres: a shape that is not
     * round reaches furthest at its corners, past {@link Node.layoutRadius}, its largest half-extent.
     * @param flat - Whether depth does not count: a 2D layout, or one measured from the front.
     * @returns The radius.
     * @internal
     */
    spacingRadius(flat: boolean): number {
        if (this.roundRadius !== null) {
            return this.layoutRadius;
        }

        const { x, y, z } = this.drawnHalfExtents;
        return Math.hypot(x, y, flat ? 0 : z);
    }

    /**
     * How far the node's drawn surface reaches from its center at most, without its border.
     * Measured once per mesh and scaling: a bounding-box read per node per layout step is the cost
     * {@link Node.roundRadius} documents.
     * @returns The radius; the style's own size when the mesh has no bounds yet.
     */
    private get surfaceRadius(): number {
        const own = this.#anchor.scaling;
        // in 2D the depth is not scaled with the view (wholeDepthScale) and is not seen: the drawing's plane alone
        const flat = this.context.is2D();
        const deep = flat ? 0 : Math.abs(own.z);
        const scale = Math.max(Math.abs(own.x), Math.abs(own.y), deep);
        if (this.drawnRadiusMesh !== this.#anchor || this.drawnRadiusScale !== scale || this.drawnRadiusValue <= 0) {
            const box = this.#anchor.isDisposed() ? null : this.bounds().boundingBox;
            this.drawnRadiusMesh = this.#anchor;
            this.drawnRadiusScale = scale;
            const depth = flat ? 0 : (box?.extendSize.z ?? 0);
            this.drawnRadiusValue = box === null ? 0 : Math.max(box.extendSize.x, box.extendSize.y, depth) * scale;
        }

        // A mesh whose bounds have not been computed yet answers zero. Falling back to the
        // style's own size keeps the answer roughly right until the mesh is measured.
        return this.drawnRadiusValue > 0 ? this.drawnRadiusValue : Math.max(this.size, MIN_OVERLAY_SIZE) / 2;
    }

    /**
     * The node's label, when it draws any words.
     * @returns The label, or null for no label or an empty one.
     * @internal
     */
    get wordedLabel(): RichTextLabel | null {
        const words = this.drawnLabelText?.trim() ?? "";
        return words === "" ? null : (this.label ?? null);
    }

    /**
     * How the style sizes this node when it is drawn as a group following its members (`node.group*`),
     * its lengths in the units positions are laid out in (a length of `shape.size` units is drawn
     * {@link NodeMesh.extentPerSize} of them across, as the node's own size is).
     * @returns The sizing, or undefined when the style sets none.
     * @internal
     */
    get groupSizing(): NodeStyleConfig["group"] {
        const group = this.drawnStyle?.group;
        if (group === undefined) {
            return undefined;
        }

        const per = NodeMesh.extentPerSize(this.drawnStyle?.shape);
        const scaled = (length: number | undefined): number | undefined =>
            length === undefined ? undefined : length * per;
        return {
            ...group,
            padding: scaled(group.padding),
            minWidth: scaled(group.minWidth),
            minHeight: scaled(group.minHeight),
        };
    }

    /**
     * Whether the node is drawn as a group following its members: a region behind them, its edges and
     * their labels, stretched over its members' box.
     * @returns True while it is drawn so.
     */
    get isDrawnAsGroup(): boolean {
        return this.drawnAsGroup;
    }

    /**
     * Whether the node is drawn behind every edge, so it hides no stretch of a line that ends on it: a group region,
     * or in a 2D view a node below z-index 0 (a group from a file drawn behind its members, `node.zIndex`). A line
     * ends at such a node's outline, as yEd and Cytoscape.js end one at a compound node's border.
     * @returns True while it is drawn so.
     */
    get isDrawnBehindEdges(): boolean {
        return this.drawnAsGroup || (this.context.is2D() && (this.drawnStyle?.shape?.zIndex ?? 0) < 0);
    }

    /**
     * How far the node's drawn surface reaches from its center along each axis: its bounding
     * box's half-size, in the units its position is laid out in (the node's own space, not the
     * world, for the reason {@link Node.drawnRadius} gives).
     *
     * One number per axis because one radius is wrong for most shapes: a box reaches 1.41 times
     * its half-width at a corner, and a tall cylinder is far narrower than it is tall. Read by
     * `ngraph`'s `nodeGap` and by edge self-loops. Measured once per mesh and scaling.
     * @returns The half-extents; the style's own size on every axis when the mesh has no bounds yet.
     */
    get drawnHalfExtents(): Readonly<{
        /** Half the drawn width. */
        x: number;
        /** Half the drawn height. */
        y: number;
        /** Half the drawn depth. */
        z: number;
    }> {
        const batched = this.batchTable;
        if (batched !== null) {
            const { half } = batched.extentOf(this.row);
            const measured = this.halfExtentsValue;
            return { x: exactOf(half.x, measured.x), y: exactOf(half.y, measured.y), z: exactOf(half.z, measured.z) };
        }

        const own = this.#anchor.scaling;
        const seen = this.halfExtentsScale;
        const value = this.halfExtentsValue;
        if (
            this.halfExtentsMesh !== this.#mesh ||
            seen.x !== own.x ||
            seen.y !== own.y ||
            seen.z !== own.z ||
            value.x <= 0
        ) {
            const extent = this.#anchor.isDisposed() ? null : this.bounds().boundingBox.extendSize;
            const box = this.glyphBoxHalf();
            this.halfExtentsMesh = this.#mesh;
            seen.x = own.x;
            seen.y = own.y;
            seen.z = own.z;
            value.x = (box?.x ?? extent?.x ?? 0) * Math.abs(own.x);
            value.y = (box?.y ?? extent?.y ?? 0) * Math.abs(own.y);
            value.z = extent ? extent.z * Math.abs(own.z) : 0;
        }

        if (value.x > 0 || value.y > 0 || value.z > 0) {
            return value;
        }

        const fallback = this.drawnRadius;
        return { x: fallback, y: fallback, z: fallback };
    }

    /**
     * Whether the node's surface is its box rather than its drawn mesh: a polygon drawn against its box
     * ({@link drawnAgainstBox}), whose pieces may fill little of it. Its edges end at the box -- its size, or the size
     * its label fit gave it -- as Graphviz's do.
     * @returns True for such a node.
     * @internal
     */
    get surfaceIsBox(): boolean {
        return this.glyphBoxHalf() !== null;
    }

    /**
     * Whether a line meets this node's mesh exactly where it leaves the box of
     * {@link drawnHalfExtents}, so arithmetic can stand in for a ray: a box or a rectangle left unturned. Not an ellipse:
     * its mesh is a slab of facets, a line through depth meets the face, and across the view it is 0.003 short.
     * @returns True for such a node.
     * @internal
     */
    get surfaceIsClosedForm(): boolean {
        return this.drawnModel === null && Node.closedForm(this.shapeType, this.drawnStyle?.shape?.rotation);
    }

    /**
     * {@link Node.surfaceIsClosedForm} for a shape with no model, as a row drawn with no `Node` reads it.
     * @param shape - The shape's type.
     * @param rotation - Its turn, in degrees.
     * @returns True for a box or a rectangle left unturned.
     * @internal
     */
    static closedForm(shape: string | undefined, rotation: number | undefined): boolean {
        return CLOSED_FORM_SHAPES.has(shape ?? "") && (rotation ?? 0) % 360 === 0;
    }

    /**
     * The outline an edge ends on, for a flat shape whose outline is neither its box nor the ellipse in it (a star, a
     * diamond, a cross, Pajek's man and woman): its fill's outline in units of its box's half size, which
     * {@link Node.drawnHalfExtents} scales back out. Built once per mesh, style and label fit, so an edge pays one
     * pass over the outline's sides. Null for a shape whose box or ellipse is its outline, or that is not flat.
     * @returns The outline, counter-clockwise, or null.
     * @internal
     */
    get reachOutline(): readonly (readonly [x: number, y: number])[] | null {
        return this.builtReachOutline().value;
    }

    /**
     * {@link Node.reachOutline}, and the shape's own outline and its drawn-in fill's, built once per mesh, style and
     * label fit.
     * @returns What was built.
     */
    private builtReachOutline(): NonNullable<Node["reachOutlineBuilt"]> {
        const built = this.reachOutlineBuilt;
        const source = this.drawnSourceMesh;
        if (built?.mesh === source && built.style === this.drawnStyle && built.fit === this.fittedExtent) {
            return built;
        }

        const style = this.drawnStyle;
        const shape = style?.shape;
        const options = {
            shape: this.fittedExtent === null ? shape : { ...shape, ...this.fittedExtent },
            border: style?.border,
        };
        const value = NodeMesh.reachOutlineOf(options, this.size, source);
        // an ellipse's or a round rectangle's fill drawn in from its outline too, for {@link Node.borderReachAlong}
        const drawnIn = shape?.type !== undefined && isFlatShape(shape.type) && this.fillInset() > 0;
        const drawn =
            value === null && !drawnIn
                ? null
                : {
                      outline: NodeMesh.faceOf({ shape: options.shape }, this.size, source).outline,
                      fill: NodeMesh.faceOf(options, this.size, source).outline,
                  };
        this.reachOutlineBuilt = { mesh: source, style, fit: this.fittedExtent, value, drawn };
        return this.reachOutlineBuilt;
    }

    /**
     * The half size of the box a polygon drawn against its box is drawn in, or null (see {@link Node.surfaceIsBox}).
     * @returns The half width and half height, in the mesh's own units, or null.
     */
    private glyphBoxHalf(): { x: number; y: number } | null {
        const shape = this.drawnStyle?.shape;
        if (shape?.type !== "polygon" || !drawnAgainstBox(shape.points)) {
            return null;
        }
        const sized = this.fittedExtent === null ? shape : { ...shape, ...this.fittedExtent };
        const extents = NodeMesh.extentsOf(sized, Math.max(shape.size ?? this.size, 1e-3));
        return { x: (extents.x ?? extents.across) / 2, y: (extents.y ?? extents.across) / 2 };
    }

    /**
     * How far the node's outline -- the size its style gives it -- reaches from its center along each axis: its drawn
     * surface ({@link Node.drawnHalfExtents}) plus what a border centered on the outline or inside it took from the
     * fill. What a file's ports and a self-loop's bends are measured against (`line.sourcePort`, `line.bends`), so
     * a Gephi loop sized from the node's size is not drawn smaller by the node's inside border.
     * @returns The half-extents, in the units {@link Node.drawnHalfExtents} gives.
     * @internal
     */
    get outlineHalfExtents(): Readonly<{ x: number; y: number; z: number }> {
        const half = this.drawnHalfExtents;
        // every mesh, fitted or kept at its own proportions, is drawn in by the border's inset (#10403)
        const inset = this.fillInset();
        if (inset === 0) {
            return half;
        }
        // a polygon's fill is its outline drawn in by the inset on every side, not its box shrunk by it: a triangle's
        // drawn-in fill is a smaller triangle whose box is more than the inset inside the outline's, so the outline is
        // out from the fill by what its box is out from the fill's. An ellipse's too: drawn in past where the ends of a
        // flat one close up, its fill is shorter than its box less the inset (issue #10648)
        const { drawn } = this.builtReachOutline();
        if (drawn) {
            const own = this.#anchor.scaling;
            const span = (points: readonly Point2[], axis: 0 | 1): number =>
                Math.max(...points.map((pt) => pt[axis])) - Math.min(...points.map((pt) => pt[axis]));
            return {
                x: half.x + ((span(drawn.outline, 0) - span(drawn.fill, 0)) / 2) * Math.abs(own.x),
                y: half.y + ((span(drawn.outline, 1) - span(drawn.fill, 1)) / 2) * Math.abs(own.y),
                z: half.z,
            };
        }
        return { x: half.x + inset, y: half.y + inset, z: half.z };
    }

    /**
     * Build one overlay instance for this node.
     *
     * The source mesh is interned in the mesh cache under a fixed name, so the whole graph shares
     * one sphere and one material per overlay kind: turning the context layer on for 40,000 hidden
     * nodes allocates 40,000 instances of one mesh, not 40,000 meshes.
     * @param kind - Which overlay.
     * @param selection - The halo's look.
     * @returns The instance, parented and ready to be positioned.
     */
    private createOverlay(kind: "halo" | "context", selection: GraphSelectionStyleConfig): AbstractMesh {
        const scene = this.context.getScene();
        const name = kind === "halo" ? this.haloSourceKey(selection) : CONTEXT_POINT_MESH;
        const color = kind === "halo" ? selection.color : CONTEXT_POINT_COLOR;
        const alpha = kind === "halo" ? selection.opacity : CONTEXT_POINT_ALPHA;
        const shape = kind === "halo" ? this.nodeSourceMesh() : null;
        const flat = kind === "halo" && this.context.is2D();
        const inset = this.fillInset();
        const band = Node.haloBand(shape, selection.scale, this.borderReach - inset, flat, inset);
        const overlay = this.context.getMeshCache().get(name, () => {
            // Grown from the node's plain outline, not from its fill: an inside or centered border draws the fill in,
            // and one almost as wide as the node draws it in to a sliver off its middle, which stretched back out
            // to the halo's size was thrown far off the node (#10435).
            const plain = shape === null ? null : this.plainShapeMesh();
            const source = Node.createOverlaySource(name, color, alpha, scene, plain ?? shape, flat, band);
            plain?.dispose();
            return source;
        });

        if (kind === "halo") {
            this.haloKey = name;
        }

        // Never pickable: the halo sits OVER the node it rings, so a pickable halo would take
        // every click meant for the node underneath it and selection would stop working.
        overlay.isPickable = false;

        const graphRoot = scene.getTransformNodeByName("graph-root");
        if (graphRoot) {
            overlay.parent = graphRoot;
        }

        return overlay;
    }

    /**
     * Bring the shared halo material into line with the configured appearance.
     * @param overlay - Any halo instance; its material is the shared one.
     * @param selection - The color and opacity to draw it in.
     */
    private static paintHalo(overlay: AbstractMesh, selection: GraphSelectionStyleConfig): void {
        const { material } = overlay;

        if (!(material instanceof StandardMaterial)) {
            return;
        }

        // The color's own alpha multiplies the configured opacity (issue #2071).
        const { rgb, alpha } = readColor(selection.color, DEFAULT_SELECTION_STYLE.color);

        material.emissiveColor = rgb;
        material.alpha = selection.opacity * alpha;
    }

    /**
     * Whether a mesh is flat: its geometry has no depth along one axis.
     * @param mesh - The mesh.
     * @returns True when one extent is (next to) zero beside the largest.
     */
    private static isFlat(mesh: Mesh): boolean {
        const { extendSize } = mesh.getBoundingInfo().boundingBox;
        const largest = Math.max(extendSize.x, extendSize.y, extendSize.z);
        return Math.min(extendSize.x, extendSize.y, extendSize.z) <= largest * 1e-3;
    }

    /**
     * Build the one source mesh a kind of overlay is instanced from.
     * @param name - The mesh name, which is also its cache key.
     * @param color - The color, as a hex string.
     * @param alpha - How opaque it is, in `[0, 1]`.
     * @param scene - The scene to build it in.
     * @param shape - The node source mesh whose geometry a halo shares, or null for a unit sphere.
     * @param flat - Whether it is a 2D halo: a sheet in front of the edges (`applyFlatHalo`).
     * @param band - How far a 2D halo reaches past the node's outline ({@link Node.haloBand}).
     * @returns The source mesh.
     */
    private static createOverlaySource(
        name: string,
        color: string,
        alpha: number,
        scene: Scene,
        shape: Mesh | null,
        flat = false,
        band = 0,
    ): Mesh {
        let source: Mesh;
        // In front of the edges' plane, where a lifted 2D halo needs no depth offset.
        let lifted = false;
        if (flat && shape?.geometry) {
            source = new Mesh(name, scene);
            const front = applyFlatHalo(source, shape, band);
            source.metadata = { flatHaloFront: front };
            lifted = front < 0;
        } else if (shape?.geometry) {
            // SHARED geometry, not a copy: one halo source per node source costs a material and
            // no vertices, and Babylon reference-counts the geometry so either can be disposed
            // first. A new mesh rather than a clone, so nothing of the node's own source -- its
            // material, its instance color buffer, its visibility -- comes with it.
            source = new Mesh(name, scene);
            shape.geometry.applyToMesh(source);
        } else {
            source = MeshBuilder.CreateSphere(name, { diameter: 1, segments: 8 }, scene);
        }

        // Its shader was compiled right after the scene's first frame of nodes (`prepareOverlayShader`).
        const material = createOverlayMaterial(`${name}-material`, color, alpha, scene);
        // A halo around a solid draws only its far side. The near side lies in front of the node
        // it surrounds, and blending it over the node tinted the whole node the halo's color (a
        // selected blue node drew gray-brown) instead of ringing it. The far side lies behind the
        // node, so the node hides it inside its own outline and it shows only around it, as a
        // ring; and from inside the halo every face seen is a far face, so the ring survives the
        // camera there. A flat node's halo has no far side -- it is one sheet in the node's own
        // plane, which the zOffset below keeps behind the node -- so it keeps both faces, and so
        // does a context point, drawn in place of a hidden node with nothing in front of it.
        material.backFaceCulling = name.startsWith(SELECTION_HALO_MESH) && !Node.isFlat(source);
        material.cullBackFaces = false;
        // Some far faces of a tetrahedron, a torus, or a box or cone seen at an angle lie in front of the node's
        // middle, where its border, outer border and plates are drawn as flat rings: kept behind them (#10499). A
        // 3D view's camera is a perspective one.
        if (material.backFaceCulling && !flat) {
            keepBehindMiddle(material);
        }
        // Drawn just behind a surface it shares a depth with, so around a flat node -- whose
        // scaled copy lies in the node's own plane -- the halo shows as a rim around the node
        // instead of fighting it for the same pixels. Too small to move a 3D halo visibly. A 2D
        // halo lifted in front of the edges is already behind its node's front, and the offset
        // would push it back into the edges' plane (issue #7453).
        material.zOffsetUnits = lifted ? 0 : 4;
        source.material = material;

        return source;
    }

    /**
     * This node's shape at its plain outline, as it is drawn with no border, when a border drew its fill in from it.
     * @returns A new mesh the caller disposes, or null when the fill is drawn at the outline.
     */
    private plainShapeMesh(): Mesh | null {
        const shape = this.drawnStyle?.shape;
        if (shape?.type === undefined || this.drawnModel !== null || this.fillInset() <= 0) {
            return null;
        }
        return NodeMesh.createPlain(
            { styleId: `${this.#anchor.name}|plain`, is2D: this.context.is2D(), size: this.size },
            shape,
            this.context.getScene(),
        );
    }

    /**
     * The source mesh this node is drawn from, whether its own mesh or a batch draws it.
     * @returns The mesh whose geometry the node is drawn with.
     */
    private nodeSourceMesh(): Mesh | null {
        // #source, not #mesh: a row a batch draws has no mesh, and its halo still takes its shape
        return this.#source instanceof Mesh ? this.#source : null;
    }

    /**
     * The cache key of the halo source for this node's current shape and the halo's look: one per
     * node source mesh in the selection's own look, so every selected node of one shape shares
     * one halo source, and one more per color and opacity a layer's halo asks for. Every
     * halo of one source shares one material, so two looks cannot share a source.
     * @param look - The halo's look.
     * @returns The key.
     */
    private haloSourceKey(look: GraphSelectionStyleConfig): string {
        const is2D = this.context.is2D();
        const inset = this.fillInset();
        const band = Node.haloBand(this.nodeSourceMesh(), look.scale, this.borderReach - inset, is2D, inset);
        return Node.haloSourceName(this.#anchor.name, look, this.selectionStyle(), is2D, band);
    }

    /**
     * How far a 2D halo reaches past its node's outline, in the node mesh's own units: the look's `scale - 1` times the
     * smaller half-extent across the face, past a border drawn beyond the outline -- the band {@link haloAxisScale}
     * grows each axis by. Built into the halo's source (applyFlatHalo), so it is rounded to three figures to keep the
     * sources few. 0 for a 3D halo, which is still grown per axis.
     *
     * ponytail: a 3D halo is the shape scaled per axis (haloAxisScale), not grown from its outline; issue #10949
     * tracks moving it, and a 3D flat shape's, onto growOutline too.
     * @param shape - The node source mesh.
     * @param scale - The look's scale.
     * @param border - How far the node's border reaches past its plain outline, in the mesh's units.
     * @param is2D - Whether the view is 2D.
     * @param inset - How far in from its plain outline a border draws the node's fill, which `shape` is drawn at.
     * @returns The band.
     */
    private static haloBand(shape: Mesh | null, scale: number, border: number, is2D: boolean, inset = 0): number {
        if (!is2D || shape === null) {
            return 0;
        }
        const { extendSize } = shape.getBoundingInfo().boundingBox;
        const face = Math.min(extendSize.x, extendSize.y) + inset;
        const band = (face > 0 ? (scale - 1) * face : 0) + border;
        return Number(band.toPrecision(3));
    }

    /**
     * The cache key of the halo source around a node source in a look ({@link Node.haloSourceKey}).
     * @param shapeName - The node source's name, which its instances and anchors carry too.
     * @param look - The halo's look.
     * @param selection - The selection style.
     * @param is2D - Whether the view is 2D.
     * @param band - A 2D halo's band, built into its source ({@link Node.haloBand}).
     * @returns The key.
     */
    private static haloSourceName(
        shapeName: string,
        look: GraphSelectionStyleConfig,
        selection: GraphSelectionStyleConfig,
        is2D: boolean,
        band: number,
    ): string {
        const view = is2D ? [":2d", String(band)].join(":") : "";
        const key = `${SELECTION_HALO_MESH}:${shapeName}${view}`;
        // ponytail: one cached source per halo color and opacity ever drawn; evict unused
        // ones if a continuous halo color encoding ever shows up in a profile.
        return look.color === selection.color && look.opacity === selection.opacity
            ? key
            : `${key}:${look.color}:${String(look.opacity)}`;
    }

    /**
     * The source mesh every halo of a look around a node source is drawn from, painted in that look: the one a
     * `Node`'s halo is an instance of, and that a node batch draws the halos of its rows with no `Node` from.
     * @param cache - The mesh cache.
     * @param shape - The node source mesh.
     * @param look - The halo's look.
     * @param selection - The selection style.
     * @param is2D - Whether the view is 2D.
     * @returns The halo source.
     * @internal
     */
    static haloSource(
        cache: MeshCache,
        shape: Mesh,
        look: GraphSelectionStyleConfig,
        selection: GraphSelectionStyleConfig,
        is2D: boolean,
    ): Mesh {
        const band = Node.haloBand(shape, look.scale, 0, is2D);
        const name = Node.haloSourceName(shape.name, look, selection, is2D, band);
        const source = cache.sourceFor(name, () =>
            Node.createOverlaySource(name, look.color, look.opacity, shape.getScene(), shape, is2D, band),
        );
        Node.paintHalo(source, look);
        return source;
    }

    /**
     * The halo a row drawn with no `Node` carries, as a `Node` painted the same would draw it ({@link Node.showOverlay}):
     * its source, and its matrix against the row's place -- the shape stretched to an even band, and a 2D halo
     * lifted in front of the edges. Such a row has no border, sits at its source's own size, and is never selected
     * itself: the selection draws on it only through a layer.
     * @param cache - The mesh cache.
     * @param shape - The row's source mesh.
     * @param layer - The halo its paint carries.
     * @param selection - The selection style.
     * @param is2D - Whether the view is 2D.
     * @returns The two, or null when the row draws no halo.
     * @internal
     */
    static rowHalo(
        cache: MeshCache,
        shape: Mesh,
        layer: NonNullable<NodeStyleConfig["effect"]>["halo"] | undefined,
        selection: GraphSelectionStyleConfig,
        is2D: boolean,
    ): { source: Mesh; matrix: ArrayLike<number> } | null {
        const look = haloLookOf(layer, selection, false);
        if (look === null || look.opacity === 0) {
            return null;
        }

        const source = Node.haloSource(cache, shape, look, selection, is2D);
        // a 2D halo is grown from the outline in its source already (applyFlatHalo)
        const grow = isGrownHalo(source)
            ? { x: 1, y: 1, z: 1 }
            : haloAxisScale(source.getBoundingInfo().boundingBox.extendSize, look.scale);
        const matrix = Matrix.Scaling(grow.x, grow.y, grow.z);
        // the 2D camera looks along +z, so toward it is down z (`syncOverlayPositions`)
        matrix.setTranslationFromFloats(0, 0, -sourceHaloLift(source, 1));
        return { source, matrix: matrix.m };
    }

    /**
     * Move the overlays onto the node's current position.
     *
     * Called from the update loop rather than from a parent-child link, because the context point
     * stands in for a mesh that is DISABLED: Babylon disables a mesh's descendants with it, so an
     * overlay parented to the node's own mesh would vanish in exactly the case it exists for.
     */
    private syncOverlayPositions(): void {
        this.followRow();
        if (this.halo && !this.halo.isDisposed()) {
            this.halo.position.copyFrom(this.#anchor.position);
            // the 2D camera looks along +z, so toward it is down z
            this.halo.position.z -= this.haloLift;
        }

        if (this.contextPoint && !this.contextPoint.isDisposed()) {
            this.contextPoint.position.copyFrom(this.#anchor.position);
        }
    }

    /**
     * Pins the node in place, so that no layout moves it again until it is released.
     *
     * THE ELEMENT OWNS THE PIN, in the byte beside this node's coordinates. It used to be owned by
     * whichever layout engine happened to be current, which meant every pin was lost the moment
     * the reader changed arrangement or switched between 2D and 3D -- and meant nothing at all
     * under fourteen of the sixteen engines, whose `pin()` does nothing. Recorded here it is one
     * fact that survives a layout change, a re-freeze and a renumbering, and the shared position
     * array refuses a layout step onto a pinned row whatever engine is running.
     *
     * THE ENGINE IS STILL TOLD, because a live simulation that knows a body is fixed stops
     * spending force on it -- ngraph's `pinNode`, d3's `fx`/`fy`/`fz`. That copy is a projection
     * of the element's bit and never a second source of truth. The order is load-bearing: the bit
     * is recorded FIRST, so an engine that calls back into {@link Node.isPinned} while being told
     * sees the pin.
     *
     * In a graph with a session the pin is an undoable step: it is recorded in the session's
     * `pins`, which writes the byte and tells the engine.
     */
    pin(): void {
        if (this.dispatchPin(true)) {
            return;
        }

        if (!this.positionsLane?.setPinned(this.index, true)) {
            // A node the graph builder never took has no row to pin, and pinning happens from a
            // pointer gesture, so this says so rather than throwing inside the frame that reports
            // the drop.
            logger.debug("A node with no row in the graph cannot be pinned", { nodeId: this.id });
            return;
        }

        this.tellEngine("pin");
    }

    /**
     * Unpins the node, allowing the layout engine to move it again.
     *
     * The element's bit is cleared FIRST and the forward is guarded, so this cannot throw. It used
     * to: a node pinned under one engine and released after a layout change forwarded the release
     * to a DIFFERENT engine, which threw "Internal error: Node not found" for a node it had never
     * been told about.
     */
    unpin(): void {
        if (this.dispatchPin(false)) {
            return;
        }

        this.positionsLane?.setPinned(this.index, false);
        this.tellEngine("unpin");
    }

    /**
     * Pin or release this node as a step of its graph's session, when it has one.
     * @param pinned - Pin, or release.
     * @returns False when there is no session to dispatch through.
     */
    private dispatchPin(pinned: boolean): boolean {
        const session = this.context.getSession?.();
        if (session === undefined) {
            return false;
        }

        void dispatcherOf(session).dispatchNow({ op: "positions.pin", ids: [this.id], pinned });
        return true;
    }

    /**
     * Tell the current layout engine about a pin the element has already recorded.
     *
     * GUARDED, and this is the whole reason it exists as a method. An engine may refuse a node it
     * has not been told about -- `NGraphLayoutEngine` and `D3GraphLayoutEngine` both throw for
     * one -- and the element's pin is already recorded by the time this runs, so a throw here
     * would abort the caller's gesture while leaving the pin in force with no way back out.
     * @param verb - which half of the projection to forward
     */
    private tellEngine(verb: "pin" | "unpin"): void {
        const engine = this.context.getLayoutManager().layoutEngine;
        if (!engine) {
            return;
        }

        try {
            engine[verb](this);
        } catch (error) {
            logger.debug("The layout engine did not accept the pin change", {
                nodeId: this.id,
                verb,
                reason: error instanceof Error ? error.message : String(error),
            });
        }
    }

    /**
     * The element's position array, when this node belongs to a graph that keeps one.
     *
     * Resolved on every read rather than cached, for the same reason `LayoutEngine.positionsFor`
     * resolves on every call: the element REPLACES the array when a dataset is discarded, and a
     * cached reference would go on answering for a graph that no longer exists.
     * @returns the array, or undefined for a node built outside a graph
     */
    private get positionsLane(): ElementPositions | undefined {
        return writableLane(this.context.getDataManager?.());
    }

    /**
     * Bring the label on screen into line with what one resolved style asks for.
     *
     * SEPARATE FROM THE GEOMETRY REBUILD, and the separation is the whole point. `paintFrom`
     * skips the geometry when the source mesh has not changed, which is correct and is what
     * makes a color change one buffer write; the label is not geometry and is not keyed by the
     * mesh, so it has to be looked at on every paint instead. Its own comparison is what keeps
     * that free: a repaint that leaves the words and their typography alone rebuilds nothing.
     *
     * NOT A STYLE DECISION. What the label says and how it is drawn is the style stack's answer,
     * resolved into `o.label` by `StylePainter` from the `node.label` and `node.labelStyle`
     * channels. This method only makes the scene agree with it.
     * @param o - The resolved style.
     * @param rebuild - True when the mesh the label hangs from has just been replaced, so a
     *     label asking for exactly what was drawn a moment ago must still be built again.
     */
    private syncLabel(o: NodeStyleConfig, rebuild: boolean): void {
        // the further texts first: the label's own early return must not skip them
        this.syncShapeTexts(o, rebuild);
        this.syncXlabel(o, rebuild);
        this.syncOwnLabel(o, rebuild);
    }

    /**
     * Build or drop this node's label again because label sampling (`labels.sampleCell`) picked
     * it for its screen cell, dropped it, or was switched off. Called by the scene's label pass.
     * @internal
     */
    resampleLabel(): void {
        if (this.drawnStyle !== null) {
            this.syncOwnLabel(this.drawnStyle, true);
        }
    }

    /**
     * The label itself, apart from the further texts: see {@link Node.syncLabel}.
     * @param o - The resolved style.
     * @param rebuild - True to build it again even when it asks for what is drawn.
     */
    private syncOwnLabel(o: NodeStyleConfig, rebuild: boolean): void {
        // a table label draws its words in its cells
        const wanted = this.tableTexts === null ? drawnText(o.label) : undefined;
        const text = wanted === undefined ? undefined : this.extractLabelText(wanted);
        // Label sampling may hold the label back until its screen cell picks this node.
        const withheld = LabelDeclutter.withholds(this.#anchor.getScene(), this.context, this, wanted !== undefined);

        const textIsNode = Node.textIsNode(o);
        if (
            !rebuild &&
            text === this.drawnLabelText &&
            textIsNode === this.drawnTextIsNode &&
            isEqual(wanted, this.drawnLabelStyle)
        ) {
            return;
        }

        this.label?.dispose();
        this.label = wanted === undefined || withheld ? undefined : this.createLabel(o);
        this.drawnLabelText = text;
        this.drawnTextIsNode = textIsNode;

        // CLONED rather than held. The block belongs to a `NodePaint` that
        // `StylePainter.nodePaint` builds fresh on every call, and a comparison against a
        // reference somebody else can still write to is a comparison that silently starts
        // passing. Paid only when the label actually changes.
        this.drawnLabelStyle = wanted === undefined ? undefined : cloneDeep(wanted);
    }

    /**
     * Bring the external label (`xlabel`) on screen into line with one resolved style: drawn in the label's look with
     * the external label's own fields over it, against the node's top left corner outside it, or centered where the
     * layout placed it (a Graphviz layout's `xlp`) when its style names no location. Rebuilt only when what it is
     * drawn from changes, or the mesh it hangs from was replaced.
     * @param o - The resolved style.
     * @param rebuild - True when the node's mesh has just been replaced.
     */
    private syncXlabel(o: NodeStyleConfig, rebuild: boolean): void {
        // its words switch it on, whichever way they were written
        const own = o.xlabel;
        const asked =
            own?.text === undefined || own.text === "" || own.enabled === false
                ? undefined
                : drawnText({ ...own, enabled: true });
        this.wantedXlabel = asked === undefined ? undefined : o;
        const place = this.xlabelPlace(asked);
        // null: the layout left it out (Graphviz's `forcelabels=false` with no room for it)
        const wanted = place === null ? undefined : asked;
        const key = wanted === undefined ? undefined : JSON.stringify([o.label, wanted, place]);
        if (!rebuild && key === this.drawnXlabel) {
            return;
        }

        this.xlabelLabel?.dispose();
        this.xlabelLabel = undefined;
        this.drawnXlabel = key;
        this.drawnXlabelPlace = place;
        if (wanted === undefined) {
            return;
        }

        // the label's look, less where it sits and what it says; the external label's own fields win
        const look = omit(o.label ?? {}, XLABEL_UNSHARED);
        const style = {
            ...look,
            location: place ? ("center" as const) : ("top-left" as const),
            attachOffset: 0,
            ...(place ? { offsetX: place[0], offsetY: place[1] } : {}),
            ...wanted,
        };
        this.xlabelLabel = Node.passThrough(
            new RichTextLabel(this.#anchor.getScene(), this.createLabelOptions(String(wanted.text), style)),
        );
    }

    /**
     * Redraw the external label when the layout has placed it somewhere new. Cheap when nothing moved: the key compare.
     * @internal
     */
    syncXlabelPlace(): void {
        const o = this.wantedXlabel;
        if (o === undefined || this.disposed) {
            return;
        }
        const place = this.xlabelPlace(o.xlabel);
        const drawn = this.drawnXlabelPlace;
        if ((place === null) !== (drawn === null) || place?.[0] !== drawn?.[0] || place?.[1] !== drawn?.[1]) {
            this.syncXlabel(o, true);
        }
    }

    /**
     * Where the layout placed the external label, when its style names no place of its own.
     * @param wanted - The external label's resolved block.
     * @returns Right and down of the node's center, in scene units, null when the layout left the label out, or
     *     undefined.
     */
    private xlabelPlace(wanted: NodeStyleConfig["xlabel"]): readonly [number, number] | null | undefined {
        const engine = this.context.getLayoutManager().layoutEngine;
        if (wanted === undefined || wanted.location !== undefined || engine === undefined) {
            return undefined;
        }
        return engine.isNodeXlabelLeftOut(this) ? null : engine.getNodeXlabelOffset(this);
    }

    /**
     * Bring the further texts (`shape.texts`) on screen into line with one resolved style: each one line in the
     * label's font, size and color (or its own, where its entry gives one), centered on its point over the node, as
     * Graphviz draws a record's fields. Rebuilt only when the texts, the label's typography or the node's size change,
     * or the mesh they hang from was replaced.
     * @param o - The resolved style.
     * @param rebuild - True when the node's mesh has just been replaced.
     */
    private syncShapeTexts(o: NodeStyleConfig, rebuild: boolean): void {
        const table = this.tableTexts ?? [];
        const own = shapeTexts(o.shape?.texts);
        const k = this.tableTextScale;
        const texts: ReturnType<typeof shapeTexts> = [
            ...own,
            ...table.map(([x, y, t]): ReturnType<typeof shapeTexts>[number] => [x, y, t, {}]),
        ];
        const half = this.drawnHalfExtents;
        const key =
            texts.length === 0 ? undefined : JSON.stringify([o.shape?.texts, table, k, o.label, half.x, half.y]);
        if (!rebuild && key === this.drawnShapeTexts) {
            return;
        }

        for (const label of this.shapeTextLabels) {
            label.dispose();
        }
        this.shapeTextLabels = [];
        this.drawnShapeTexts = key;
        if (key === undefined) {
            return;
        }

        const scene = this.#anchor.getScene();
        const style = { ...o.label, location: "center" as const, attachOffset: 0, offsetX: 0, offsetY: 0 };
        this.shapeTextLabels = texts.map(([x, y, text, look], at) => {
            const options = this.createLabelOptions(text, {
                ...style,
                ...(look.size === undefined ? {} : { letterSize: look.size * 2 * half.y }),
                ...(look.color === undefined ? {} : { textColor: look.color }),
                ...(look.font === undefined ? {} : { font: look.font }),
                ...(look.rotation === undefined ? {} : { rotation: look.rotation }),
            });
            return Node.passThrough(
                new RichTextLabel(scene, {
                    ...(at < own.length || k === 1 ? options : shrunkLetters(options, k)),
                    // right and down on screen
                    offsetX: x * half.x,
                    offsetY: -y * half.y,
                }),
            );
        });
    }

    /**
     * Redraw the tooltip on screen, if there is one and a layer has changed what it should say.
     *
     * A tooltip is not drawn by a paint. It is drawn when the pointer arrives, which is a moment
     * the style stack knows nothing about, so a paint has nothing to record for it: the painter is
     * asked on hover. If the reader is already resting on this node, the tooltip in front of them
     * is rebuilt so it does not keep saying what a layer has just stopped saying.
     */
    private syncTooltip(): void {
        if (this.tooltip === undefined || isEqual(this.wantedTooltip(), this.shownTooltip)) {
            return;
        }

        this.hideTooltip();
        this.showTooltip();
    }

    /**
     * The tooltip block the style stack resolves for this node, asked of the painter when it is
     * needed: what a tooltip says and how it is drawn is resolved by `StylePainter.nodeTooltip`
     * from the `node.tooltip` channels, never decided here.
     * @returns The block, or undefined when no layer gave this node a tooltip, or one switched it off.
     */
    private wantedTooltip(): NodeStyleConfig["tooltip"] {
        const painter = this.context.getStylePainter?.();
        return painter?.owns === true ? drawnText(painter.nodeTooltip(this.index)) : undefined;
    }

    /**
     * Draw this node's tooltip, if a layer gave it one.
     *
     * Called when the pointer arrives over the node. Does nothing at all when no layer has
     * written `node.tooltip`, which is the ordinary case.
     */
    showTooltip(): void {
        if (this.disposed || this.tooltip || this.#anchor.isDisposed()) {
            return;
        }

        const wanted = this.wantedTooltip();
        if (wanted === undefined) {
            return;
        }

        const text = this.extractLabelText(wanted);
        // Empty words draw nothing, as an edge's tooltip and an external label already rule: a file that writes an
        // empty tooltip on every node (Cytoscape's NODE_TOOLTIP="") would otherwise get a blank box on each hover.
        // Only white space is as empty: it draws the same box around no visible words.
        if (text.trim() === "") {
            return;
        }

        this.shownTooltip = wanted;
        this.tooltip = Node.passThrough(
            new RichTextLabel(this.#anchor.getScene(), {
                ...this.createLabelOptions(text, wanted),
                onTop: true,
            }),
        );
        this.context.getNodeBatches?.()?.rewalk(this);
    }

    /**
     * Take this node's tooltip off the screen.
     *
     * Called when the pointer leaves, and on dispose. Disposing rather than hiding, because a
     * tooltip's plane carries a dynamic texture of its own: keeping one per node that has ever
     * been hovered is a texture per node, which is the cost the hover-only rule exists to avoid.
     */
    hideTooltip(): void {
        if (this.tooltip === undefined) {
            return;
        }

        this.tooltip.dispose();
        this.tooltip = undefined;
        this.shownTooltip = undefined;
        this.context.getNodeBatches?.()?.rewalk(this);
    }

    /**
     * The mesh a label hangs from: the node's own, or for a row a batch draws, its anchor made a
     * geometry-free mesh ({@link Node.boxAnchor}), so the row stays batched. The batch is told
     * first: a paint that keeps its mesh labels the node before it re-sorts it.
     * @returns The mesh, or undefined for a removed node with no mesh, or one still being built.
     */
    private labelTarget(): AbstractMesh | undefined {
        if (!this.#constructed) {
            return undefined;
        }

        // Not before the node has a row: no batch can draw it yet, and the sync would only hand it a mesh.
        if (this.#mesh === null && !this.disposed && this.row !== INVALID_INDEX) {
            this.context.getNodeBatches?.()?.sync(this);
        }

        if (this.#mesh !== null || this.disposed) {
            return this.#mesh ?? undefined;
        }

        const held = this.#anchor;
        if (held instanceof AbstractMesh) {
            return held;
        }

        const anchor = this.boxAnchor(held.name, held.getScene());
        Node.moveOnto(held, anchor);
        held.dispose();
        this.#anchor = anchor;
        return anchor;
    }

    /**
     * The words this node's tooltip draws, or undefined when no layer gave it one.
     * @returns The tooltip text.
     */
    get tooltipText(): string | undefined {
        const wanted = this.wantedTooltip();
        return wanted === undefined ? undefined : this.extractLabelText(wanted);
    }

    /**
     * Let the pointer through one of this node's text planes to whatever is drawn under it.
     *
     * Babylon makes a plane pickable, and a node's label, tooltip or shape text carries no node
     * id, so it took the pick from the node it is drawn over and answered nothing: a click on the
     * middle of a node with its name inside fell through to an edge ending there, and hovering
     * there hovered nothing (issue #10116). The edge tooltip already does this (Graph).
     * @param label - The text.
     * @returns The same text.
     */
    private static passThrough(label: RichTextLabel): RichTextLabel {
        if (label.labelMesh) {
            label.labelMesh.isPickable = false;
        }
        return label;
    }

    /**
     * Whether a node draws nothing but its label: shape "none" with no image and no glyph (Graphviz's `plaintext` and
     * `plain`). Its words are the node as a reader sees it, so a point on them picks the node (issue #10127); a label
     * otherwise lets the pointer through. A label style that writes `pickable` decides for itself.
     * @param o - The resolved style.
     * @returns True when the label is all that is drawn.
     */
    private static textIsNode(o: NodeStyleConfig): boolean {
        return o.shape?.type === "none" && o.image === undefined && o.glyph === undefined;
    }

    private createLabel(styleConfig: NodeStyleConfig): RichTextLabel {
        const labelText = this.extractLabelText(styleConfig.label);
        const labelOptions = this.createLabelOptions(labelText, styleConfig.label);
        const scene = this.#anchor.getScene();
        // Labels that would overlap on screen are thinned out when `labels.declutter` is on; see
        // LabelDeclutter.
        LabelDeclutter.track(scene, this.context, this);
        // Its animation starts on the first frame at rest with no style paint left to draw.
        oweLabelAnimations(scene);
        labelOptions.glyphs = this.context.getStyles().config.behavior.labels.labelText === "glyphs";
        const created = new RichTextLabel(scene, labelOptions);
        // The plane lets the pointer through, so a click on a name drawn over its node reaches the
        // node; `pickable` makes the plane itself answer this node's id. A card -- a label with a
        // close button, or one drawn over the whole graph -- still takes the click, as the reader
        // sees it on top: a click on it reaches no node behind it (`Graph.handledOnCloseLabel`).
        const card = styleConfig.label?.closeButton === true || styleConfig.label?.onTop === true;
        const label = card ? created : Node.passThrough(created);
        // A node drawn only as its words picks by them (issue #10127): unset `pickable` follows Node.textIsNode.
        if ((styleConfig.label?.pickable ?? Node.textIsNode(styleConfig)) && label.labelMesh) {
            label.labelMesh.isPickable = true;
            label.labelMesh.metadata = { nodeId: this.id };
        }

        if (this.halo?.isEnabled() === true) {
            label.setRing(this.haloLook()?.scale ?? null);
        }

        return label;
    }

    /**
     * The words this node's label or tooltip block draws: its own, or its id when the block names none.
     * @param labelConfig - The block.
     * @returns The words.
     */
    private extractLabelText(labelConfig?: Record<string, unknown>): string {
        return labelTextOf(this.data, labelConfig) ?? this.id.toString();
    }

    /**
     * Turn one rich-text block into the options the label renderer takes.
     *
     * TAKES THE BLOCK, not the whole style, because a node draws two of them: its label and its
     * tooltip. They are the same schema (`RichTextStyle`), they are drawn by the same class, and
     * the only difference is which key of the resolved style they came from and when they are on
     * screen.
     * @param labelText - The words to draw.
     * @param labelStyle - The resolved rich-text block: `style.label` or `style.tooltip`.
     * @returns The options, with this node's mesh as the thing they attach to.
     */
    private createLabelOptions(labelText: string, labelStyle: NodeStyleConfig["label"] = {}): RichTextLabelOptions {
        // Get attach position and offset
        const attachPosition = this.getAttachPosition(labelStyle.location ?? "top");
        // Measured from the node's outline: a border centered on it or inside it draws the fill, which the label is
        // placed against, in from it by the inset, so a label beside the node goes that much further out and one
        // inside it that much less far in; one in the middle stays.
        const inset = this.fillInset();
        const placed = labelStyle.location ?? "top";
        let along = inset;
        if (placed === "center") {
            along = 0;
        } else if (placed.startsWith("inside-")) {
            along = -inset;
        }
        const attachOffset = (labelStyle.attachOffset ?? this.getDefaultAttachOffset(placed)) + along;

        return richTextLabelOptions(labelStyle, {
            text: labelText,
            attachTo: this.labelTarget(),
            attachPosition,
            attachOffset,
            ...(this.shapeType === "polygon" && { centerAtOrigin: true }),
        });
    }

    /**
     * How far in from its outline this node's fill is drawn: half its border's width for a border centered on the
     * outline, the whole width for one inside it, nothing for one outside it (`NodeMesh.borderFit`).
     * @returns The inset, in world units.
     */
    private fillInset(): number {
        const style = this.drawnStyle;
        if (style?.border === undefined) {
            return 0;
        }
        const { shape } = style;
        return NodeMesh.drawnFit(
            shape,
            style.border,
            NodeMesh.extentsOf(shape ?? {}, Math.max(shape?.size ?? this.size, 1e-3)),
            this.context.is2D(),
        ).inset;
    }

    private getAttachPosition(location: string): AttachPosition {
        switch (location) {
            case "floating":
            case "automatic":
                return "top";
            case "top":
            case "top-left":
            case "top-right":
            case "left":
            case "center":
            case "right":
            case "bottom":
            case "bottom-left":
            case "bottom-right":
            case "inside-top":
            case "inside-bottom":
            case "inside-left":
            case "inside-right":
            case "inside-top-left":
            case "inside-top-right":
            case "inside-bottom-left":
            case "inside-bottom-right":
                return location;
            default:
                return "top";
        }
    }

    private getDefaultAttachOffset(location: string): number {
        // Return larger offsets for left/right positions to prevent overlap
        switch (location) {
            case "left":
            case "right":
                return 1; // Larger offset for horizontal positions
            case "center":
            case "inside-top":
            case "inside-bottom":
            case "inside-left":
            case "inside-right":
            case "inside-top-left":
            case "inside-top-right":
            case "inside-bottom-left":
            case "inside-bottom-right":
                return 0; // No offset for center, nor for a label flush inside a side
            default:
                return 0.5; // Standard offset for top/bottom positions
        }
    }

    // Test helper methods
    /**
     * Gets the current 3D position of the node's mesh.
     * @remarks
     * This is where the node is DRAWN, which a frame's update pass copies from the layout. Until
     * the first frame after the node's mesh is created -- a new node, or a 2D/3D switch that
     * rebuilds the meshes -- it is the hidden mesh template's position (y = -10000), not the
     * node's. `waitForSettled()` does not wait for that frame; wait for
     * {@link Graph.waitForStableFrame} before reading it.
     * @returns An object containing the x, y, and z coordinates of the node
     */
    getPosition(): {
        /** The x coordinate. */
        x: number;
        /** The y coordinate. */
        y: number;
        /** The z coordinate. */
        z: number;
    } {
        this.followRow();
        return {
            x: this.#anchor.position.x,
            y: this.#anchor.position.y,
            z: this.#anchor.position.z,
        };
    }

    /**
     * Checks whether the node is currently pinned in place.
     *
     * Answers from the element's own position array, so the answer does not change because the
     * reader switched arrangement, switched between 2D and 3D, or applied a style template.
     * @returns True if the node is pinned, false otherwise
     */
    isPinned(): boolean {
        return this.positionsLane?.isPinned(this.index) ?? false;
    }
}

/**
 * A short hash of a text, for a mesh key that must tell two long texts apart.
 * @param text - the text
 * @returns the hash, in base 36
 */
function hashText(text: string): string {
    let h = 5381;
    for (let i = 0; i < text.length; i++) {
        h = (Math.imul(h, 33) + (text.codePointAt(i) ?? 0)) >>> 0;
    }
    return h.toString(36);
}
