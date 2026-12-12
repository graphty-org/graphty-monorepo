import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { ICanvas } from "@babylonjs/core/Engines/ICanvas.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import { Scene } from "@babylonjs/core/scene.js";

import { BadgeStyleManager } from "../BadgeStyleManager";
import { type RichTextStyleType } from "../config";
import { DEFAULT_LABEL_GRADIENT_COLORS } from "../config/RichTextStyle";
import { GraphtyLogger, type Logger } from "../logging";
import { scenePictureAddress } from "../models/assetPicture";
import { syncWorldMatrix } from "../render/syncWorldMatrix";
import { toColorValue } from "../session/styles/channels";
import type { GraphSceneMetadata } from "../types/sceneMetadata";
import { readLabelTable } from "./channelTexts";
import { addGradientStops, gradientOffsets } from "./edgeGradient";
import { FrameRoster } from "./FrameRoster";
import { type GlyphLabelEntry, GlyphLabels, recordRuns } from "./GlyphLabels";
import { LabelAtlas } from "./LabelAtlas";
import {
    buildMaterial,
    deferLabelRelease,
    giveAlphaQuietly,
    parkTexture,
    PREMULTIPLIED_ALPHA_MODE,
    setUpQuietly,
    uploadPremultiplied,
} from "./LabelBatch";
import { closeGlyphRect, closeHitFractions, closeReserve, drawCloseGlyph, markCloseLabel } from "./labelClose";
import { fontFamilies, noteLabelFont } from "./labelFonts";
import { LabelPlane } from "./LabelPlane";
import { fitToScreen, type LabelPlacement, type PlacementBounds } from "./labelScreenFit";
import { type LabelTable, layoutLabelTable, roundedBoxOutline, type TableDrawing } from "./labelTable";
import { LabelTexture } from "./LabelTexture";
import { fitTexturesToScreen, noteUploadOwed } from "./labelTextureFit";
import { LabelAnchor, labelBoxOf } from "./NodeShapeGeometry";
import { drawablePicture } from "./pictureSize";
import { type ContentArea as PointerContentArea, type PointerDirection, PointerRenderer } from "./PointerRenderer";
import { RichTextAnimator } from "./RichTextAnimator";
import { hasWords, measureLine, RichTextParser, wrapLines } from "./RichTextParser";
import { type CanvasRect, RichTextRenderer } from "./RichTextRenderer";
import { pixelsPerUnit } from "./screenSize";

const logger: Logger = GraphtyLogger.getLogger(["graphty", "meshes", "label"]);

/**
 * How wide the band an edge text's `"target-width"` or `"words-in-target"` box is measured against is, in the text's
 * own line heights (`LabelStyle.box`, {@link RichTextLabel.spanAcross}): an edge has no box of its own, and its line's
 * length would carry an end caption half a line from its end and grow a small text's texture past what a texture can
 * hold. Edge.ts keeps the same number for the texts it draws.
 */
export const EDGE_TEXT_BAND_LINES = 6;

/** The depth-fading labels of each scene, behind one before-render observer; see {@link FrameRoster}. */
const depthFadeFrames = new FrameRoster();
/** The labels with a `minScreenSize`, each shown or hidden by its size on screen before every frame. */
const minScreenSizeFrames = new FrameRoster();

/** Where a label drawn from the atlas is, for its size on screen; see `screenFit`. */
const unturnedAt = new Vector3();

/** What a label hangs beside before it has been placed. */
const NO_BOUNDS: PlacementBounds = { min: Vector3.Zero(), max: Vector3.Zero(), z: 0 };

/**
 * The Babylon rendering group every label is drawn in: after the graph (group 0) and the glow
 * drawn at its end (`NodeEffects`), with group 0's depth kept, so a label still sorts by depth
 * with the nodes and edges in front of it but no glow is drawn over its words.
 */
const LABEL_RENDERING_GROUP = 1;
/** Babylon's layer mask for a mesh every camera draws. */
const DEFAULT_LAYER_MASK = 0x0fffffff;

/** The Babylon rendering group a label drawn on top uses: after every other, depth cleared. */
export const ON_TOP_RENDERING_GROUP = 2;

/**
 * Whether the labels' group keeps the graph's depth. In 3D it does, so a nearer node or arrowhead
 * hides the part of a label behind it. In 2D nothing is in front of anything else, so the depth is
 * cleared before the labels and a node or thick edge under a label never cuts it (issue #10942).
 * @param scene - The scene.
 * @param twoD - Whether the scene is drawn flat.
 */
export function keepLabelDepth(scene: Scene, twoD: boolean): void {
    scene.setRenderingAutoClearDepthStencil(LABEL_RENDERING_GROUP, twoD, true, false);
}

// A scene's label planes, so a test of the labels under a point need not walk `scene.meshes`.
export { labelPlanesOf } from "./LabelPlane";

/** The one canvas every label measures its words on; see {@link withMeasuringContext}. */
let measuringContext: CanvasRenderingContext2D | null | undefined;

/**
 * Measure on the one canvas all labels share, its state (font, kerning, ...) put back afterwards. Each label made a
 * canvas and a context of its own only to measure its words, and threw both away: a third of the canvases, and about
 * a fifth of the canvas contexts, that turning labels on at 10,000 nodes made (issue #11462).
 * @param measure - Measures on the context; not called where no 2D canvas can be made.
 */
function withMeasuringContext(measure: (ctx: CanvasRenderingContext2D) => void): void {
    measuringContext ??= document.createElement("canvas").getContext("2d");
    const ctx = measuringContext;
    if (ctx === null) {
        return;
    }
    ctx.save();
    try {
        measure(ctx);
    } finally {
        ctx.restore();
    }
}

/** The line height a label is drawn at when its style names none. */
const DEFAULT_LINE_HEIGHT = 1.2;

/** The most texture pixels a label gives one em of its font (see `_createTexture`). */
const LABEL_MAX_FONT_PX = 64;

/**
 * The steps a label's uploaded texels per em are rounded up to, per doubling: four, so a label is uploaded at
 * one to 1.19 texels per pixel it covers. A step is a function of the size on screen alone, never of the size
 * it had before, so the same view always draws the same texture: a zoom in and back draws what it drew.
 */
const TEXEL_STEPS_PER_DOUBLING = 4;

/**
 * How far below the line between shrunk and whole a label uploaded whole may measure and stay whole, as a share of its
 * size on screen: far above the disagreement of the two ways its size is measured (about 4e-8; see `screenFit`), far
 * below a step, so a label's texture still depends on its size on screen alone everywhere but on the line itself.
 */
const WHOLE_MARGIN = 1e-5;

/** The fewest texture pixels per em a label is uploaded with, however small it is on screen. */
const MIN_TEXELS_PER_EM = 4;

/**
 * Device pixels per CSS pixel, at least 1.
 * @returns The ratio.
 */
function deviceScale(): number {
    return Math.max(1, globalThis.devicePixelRatio || 1);
}

/** The scenes being captured larger than their canvas; see {@link RichTextLabel.setCaptureScale}. */
const capturing = new WeakSet<Scene>();

/** The scenes whose let-go labels are painted again after a lost context; see `redrawParkedOnRestore`. */
const restoreWatched = new WeakSet<Scene>();

/** The labels drawn in each scene, for {@link RichTextLabel.setCaptureScale} and the texture sweep. */
const sceneLabels = new WeakMap<Scene, Set<RichTextLabel>>();

/**
 * Each plane of a scene's labels that the frame does not draw itself (a layer mask of 0: the label atlas or the glyph
 * draw draws it), for the node ID target, which must still see the plane a click's pick hits.
 * @param scene - The scene.
 * @yields Each such plane.
 */
export function* undrawnLabelPlanes(scene: Scene): Generator<LabelPlane> {
    for (const label of sceneLabels.get(scene) ?? []) {
        const plane = label.labelMesh;
        if (plane?.layerMask === 0) {
            yield plane;
        }
    }
}

export type BadgeType =
    | "notification"
    | "label"
    | "label-success"
    | "label-warning"
    | "label-danger"
    | "count"
    | "icon"
    | "progress"
    | "dot"
    | undefined;
export type AttachPosition =
    | "top"
    | "bottom"
    | "left"
    | "right"
    | "center"
    | "top-left"
    | "top-right"
    | "bottom-left"
    | "bottom-right"
    | InsidePosition;

/** A position inside the target, against a side or in a corner. */
type InsidePosition =
    | "inside-top"
    | "inside-bottom"
    | "inside-left"
    | "inside-right"
    | "inside-top-left"
    | "inside-top-right"
    | "inside-bottom-left"
    | "inside-bottom-right";

export interface RichTextStyle {
    font: string;
    size: number;
    weight: string;
    style: string;
    color: string;
    background: string | null;
    /** How far below the line's baseline this run is drawn, in canvas pixels (the markup's `shift`). */
    shift?: number;
    /** The same, leaving the line where it was (the markup's `nudge`). */
    nudge?: number;
}

export interface TextSegment {
    text: string;
    style: RichTextStyle;
}

interface PointerInfo {
    direction: string;
    width: number;
    height: number;
    offset: number;
    curve: boolean;
}

/**
 * The pointer options the speech-bubble paths take, from a label's pointer.
 * @param info - The label's pointer.
 * @returns The options.
 */
function pointerOptionsOf(info: PointerInfo): Parameters<PointerRenderer["createSpeechBubblePath"]>[3] {
    return {
        width: info.width,
        height: info.height,
        offset: info.offset,
        direction: info.direction as PointerDirection,
        curved: info.curve,
    };
}

interface Border {
    width: number;
    color: string | undefined;
    spacing: number;
}

interface ActualDimensions {
    width: number;
    height: number;
}

interface ContentArea {
    x: number;
    y: number;
    width: number;
    height: number;
}

// Internal properties that are not part of the public RichTextStyleType API
interface InternalBadgeProperties {
    _badgeType?: BadgeType;
    _smartSizing?: boolean;
    _paddingRatio?: number;
    _removeText?: boolean;
    _progressBar?: boolean;
}

// Additional runtime properties that can be passed to RichTextLabel
interface RuntimeProperties {
    attachTo?: AbstractMesh | LabelAnchor | Vector3;
    /**
     * Draw over the whole graph instead of sorting by depth with it. A tooltip sets this; an
     * ordinary label does not, so in 3D a node or an edge nearer the camera passes in front of it
     * (in 2D every label is drawn over the graph).
     */
    onTop?: boolean;
    /**
     * Draw the text as its characters, every one of them, never as label markup (`<bold>`,
     * `<color='...'>`). Set for words a note supplied (design/notes 6.3).
     */
    plainText?: boolean;
    /**
     * A "center" label sits at the target's own origin rather than the middle of its bounding
     * box: a polygon node's corners need not surround its position evenly, and its label belongs
     * at the position, as Graphviz draws it.
     */
    centerAtOrigin?: boolean;
    /**
     * Draw the words from the scene's glyph atlas, in one draw with every other glyph label, when
     * the label is plain (`layoutBehavior.labels.labelText: "glyphs"`); a label that is not is
     * drawn on its own canvas as before.
     */
    glyphs?: boolean;
}

// RichTextLabelOptions extends the config schema with runtime properties
export type RichTextLabelOptions = Partial<RichTextStyleType> & InternalBadgeProperties & RuntimeProperties;

// Helper type to make all properties required except specific ones
type RequiredExceptOptional<T, K extends keyof T> = Required<Omit<T, K>> & Pick<T, K>;

// Resolved options with all properties defined
type ResolvedRichTextLabelOptions = RequiredExceptOptional<
    RichTextLabelOptions,
    | "badge"
    | "icon"
    | "progress"
    | "attachTo"
    | "onTop"
    | "pickable"
    | "plainText"
    | "centerAtOrigin"
    | "size"
    | "wrapWidth"
    | "letterSize"
    | "wrapTrailingSpace"
    | "wrapSkipEndSpace"
    | "wrapUnkerned"
    | "wrapEllipsis"
    | "wrapAnywhere"
    | "underline"
    | "wrapSpaceCount"
    | "maxLines"
    | "maxLinesEllipsis"
    | "keepBlankLines"
    | "runAlign"
    | "lineBox"
    | "borderAlign"
    | "borderStyle"
    | "backgroundShape"
    | "image"
    | "imageWidth"
    | "imageHeight"
    | "imageOffsetX"
    | "imageOffsetY"
    | "minScreenSize"
    | "minNodeScreenSize"
    | "declutter"
    | "rotation"
    | "textOpacity"
    | "backgroundOpacity"
    | "textOutlineOpacity"
    | "borderOpacity"
    | "boxPadding"
    | "offsetX"
    | "offsetY"
    | "shiftX"
    | "shiftY"
    | "shiftOf"
    | "gapOf"
    | "turnFirst"
    | "box"
    | "_badgeType"
    | "_smartSizing"
    | "_paddingRatio"
    | "_removeText"
    | "_progressBar"
    | "glyphs"
    | "enabled"
    | "textPath"
    | "table"
    | "location"
    | "borders"
    | "sizeMode"
    | "keepInView"
> & {
    badge: BadgeType;
    icon: string | undefined;
    progress: number | undefined;
    attachTo: AbstractMesh | LabelAnchor | Vector3 | undefined;
    _badgeType: BadgeType;
    _smartSizing: boolean | undefined;
    _paddingRatio: number | undefined;
    _removeText: boolean | undefined;
    _progressBar: boolean | undefined;
    borders: Border[];
};

/** The side a pointer comes out of for a label on each side of its target: the side facing it. */
const POINTER_AWAY_FROM: Partial<Record<AttachPosition, PointerDirection>> = {
    top: "bottom",
    "top-left": "bottom",
    "top-right": "bottom",
    bottom: "top",
    "bottom-left": "top",
    "bottom-right": "top",
    left: "right",
    right: "left",
};

/**
 * A color with an opacity applied over its own alpha.
 * @param color - The color, in any spelling the element accepts; anything else (a gradient) is kept.
 * @param opacity - The opacity, 0-1; unset or 1 leaves the color as it is.
 * @returns The color, as `#rrggbbaa` when an opacity below 1 changed it.
 */
function withOpacity<T>(color: T, opacity: number | undefined): T | string {
    if (opacity === undefined || opacity >= 1 || typeof color !== "string" || color === "transparent") {
        return color;
    }

    const value = toColorValue(color);
    return value === null ? color : (toColorValue({ ...value, a: value.a * Math.max(0, opacity) })?.hex ?? color);
}

/** A gradient's line, from its first color to its last, or its circle, its first color at the middle. */
export type PanelGradientShape =
    | { kind: "linear"; x1: number; y1: number; x2: number; y2: number }
    | { kind: "radial"; cx: number; cy: number; r: number };

/** A label panel's gradient: its line or circle, its colors, where each sits (0 to 1) and its opacity. */
export type PanelGradient = PanelGradientShape & {
    colors: readonly string[];
    stops: readonly number[];
    opacity: number;
};

/** Which side of a target's bounds, on one axis: before it, centered on it, or after it. */
type Side = -1 | 0 | 1;

/** Which side (x) and which end (y) of its target's bounds a label sits inside against, per inside position. */
const INSIDE: Record<InsidePosition, { x: Side; y: Side }> = {
    "inside-top-left": { x: -1, y: 1 },
    "inside-top": { x: 0, y: 1 },
    "inside-top-right": { x: 1, y: 1 },
    "inside-left": { x: -1, y: 0 },
    "inside-right": { x: 1, y: 0 },
    "inside-bottom-left": { x: -1, y: -1 },
    "inside-bottom": { x: 0, y: -1 },
    "inside-bottom-right": { x: 1, y: -1 },
};

/**
 * Where a label inside its target's bounds sits, measured from their center: against the side
 * `side` names, the label's half and the offset in from it, or at the center along an axis it names
 * no side of (and at the center when the label is larger than the bounds, unless it keeps its side).
 * @param side - The side.
 * @param half - Half the bounds' extent on this axis, in the label's units.
 * @param gap - The label's half extent on this axis plus the offset.
 * @param keepSide - Whether a label larger than the bounds stays against the side, its far end past them.
 * @returns The coordinate from the center.
 */
function inward(side: Side, half: number, gap: number, keepSide: boolean): number {
    return side * (keepSide ? half - gap : Math.max(0, half - gap));
}

/**
 * Place a label in front of its target, toward the camera (see `parentTo`), in the frame of the
 * pivot at the target's center: in the middle, or inside against the side an inside position names.
 * The pivot undoes the target's stretch, so the bounds are measured as drawn and the label's own
 * size as it is.
 * @param at - The label's position, changed in place.
 * @param bounds - The target's bounds, in its own frame.
 * @param bounds.min - Their lower corner.
 * @param bounds.max - Their upper corner.
 * @param drawn - The target's stretch.
 * @param inside - The side and end it sits inside against, or null for the middle.
 * @param label - The label's size in world units and its offset from the side.
 * @param label.width - Its width.
 * @param label.height - Its height.
 * @param label.offset - Its gap from the side.
 * @param label.keepSide - Whether it stays against the side when it is larger than the bounds.
 * @param label.onFace - Whether it lies on a flat target's face: then it is in front of the target's
 *     center by the target's own depth, just off the face, rather than by its bounding radius.
 */
function placeInFront(
    at: Vector3,
    bounds: { min: Vector3; max: Vector3 },
    drawn: Vector3,
    inside: { x: Side; y: Side } | null,
    label: { width: number; height: number; offset: number; keepSide: boolean; onFace: boolean },
): void {
    at.z = label.onFace
        ? -(bounds.max.z - bounds.min.z) * drawn.z
        : -Vector3.Distance(bounds.min.multiply(drawn), bounds.max.multiply(drawn)) / 2;
    if (inside !== null) {
        const { keepSide } = label;
        at.x = inward(
            inside.x,
            ((bounds.max.x - bounds.min.x) * drawn.x) / 2,
            label.width / 2 + label.offset,
            keepSide,
        );
        at.y = inward(
            inside.y,
            ((bounds.max.y - bounds.min.y) * drawn.y) / 2,
            label.height / 2 + label.offset,
            keepSide,
        );
    }
}

/**
 * How many times its own depth a target's width and height must each be, at least, for a label
 * inside it to lie on its face in 3D: flat shapes and groups are drawn a fiftieth of their smaller
 * side deep, solids about as deep as they are wide.
 */
const FLAT_FACE_RATIO = 10;

/** How far to the side (x) and up (y) of its target's bounds a label sits, per position. */
const SIDES: Record<Exclude<AttachPosition, InsidePosition>, { x: Side; y: Side }> = {
    "top-left": { x: -1, y: 1 },
    top: { x: 0, y: 1 },
    "top-right": { x: 1, y: 1 },
    left: { x: -1, y: 0 },
    center: { x: 0, y: 0 },
    right: { x: 1, y: 0 },
    "bottom-left": { x: -1, y: -1 },
    bottom: { x: 0, y: -1 },
    "bottom-right": { x: 1, y: -1 },
};

/**
 * Place a label beside its target's bounds: past the side `position` names, by half the label and
 * the offset, or centered on the bounds along an axis it names no side of.
 * @param at - The label's position, changed in place.
 * @param position - Which side of the target.
 * @param bounds - The target's bounds, in the frame `at` is in.
 * @param bounds.min - Their lower corner.
 * @param bounds.max - Their upper corner.
 * @param label - The label's size in world units.
 * @param label.width - Its width.
 * @param label.height - Its height.
 * @param offset - The gap between the bounds and the label.
 * @param stretch - The target's own scaling, which the label's gaps are divided by so they
 *     stay the label's own size on a stretched target.
 * @param stretch.x - Across.
 * @param stretch.y - Up.
 */
function placeBeside(
    at: Vector3,
    position: AttachPosition,
    bounds: { min: Vector3; max: Vector3 },
    label: { width: number; height: number },
    offset: number,
    stretch?: { x: number; y: number },
): void {
    if (Object.hasOwn(INSIDE, position)) {
        // A point has no inside: the label stays on it.
        return;
    }

    const sx = stretch?.x ?? 1;
    const sy = stretch?.y ?? 1;
    const side = Object.hasOwn(SIDES, position) ? SIDES[position as keyof typeof SIDES] : null;
    if (side === null) {
        at.y = bounds.max.y + (label.height / 2 + offset) / sy;
        return;
    }

    at.x = along(side.x, bounds.min.x, bounds.max.x, (label.width / 2 + offset) / sx);
    at.y = along(side.y, bounds.min.y, bounds.max.y, (label.height / 2 + offset) / sy);
}

/**
 * One coordinate of a label beside its target.
 * @param side - -1 before the bounds, 1 after them, 0 centered on them.
 * @param min - The bounds' lower edge.
 * @param max - Their upper edge.
 * @param gap - How far past the edge the label's center sits.
 * @returns The coordinate.
 */
function along(side: Side, min: number, max: number, gap: number): number {
    if (side === 0) {
        return (min + max) / 2;
    }

    return side < 0 ? min - gap : max + gap;
}

/**
 * A label's measured sizes and resolved options, as the tests that check its drawing read them,
 * typed so a rename in `RichTextLabel` fails to compile rather than at run time (issue #6988). The
 * class fills it in; no entry point exports it.
 */
export const labelInternals = {} as {
    /** The texture's size, the area inside its borders, the words' own extent, its options and the room round its panel. */
    drawn(label: RichTextLabel): {
        actualDimensions: Readonly<RichTextLabel["actualDimensions"]>;
        contentArea: Readonly<RichTextLabel["contentArea"]>;
        textSize: Readonly<RichTextLabel["textSize"]>;
        options: RichTextLabel["options"];
        /** The room round the panel on every side, for its shadow and the words' outline. */
        shadowMargin: number;
        /** The further room on each side, across and down, for its picture (`image`). */
        imageRoom: Readonly<{ x: number; y: number }>;
        /** Where its picture is drawn, in canvas units from the top left; null while none is drawn. */
        imageBox: { x: number; y: number; width: number; height: number } | null;
    };
    /**
     * The texture a label plane's words are drawn on, whoever draws the plane: a plane the label atlas draws has no
     * material to find it through (issue #10978). Null for a plane that is not a label's, or a glyph-drawn label.
     */
    textureOf(plane: TransformNode | LabelPlane): DynamicTexture | null;
};

/** Each label plane's label, for {@link labelInternals}. */
const planeLabels = new WeakMap<TransformNode | LabelPlane, RichTextLabel>();

/**
 * Rich text label with support for formatting, badges, animations, and speech bubble pointers
 */
export class RichTextLabel {
    static {
        labelInternals.drawn = (label) => ({
            actualDimensions: label.actualDimensions,
            contentArea: label.contentArea,
            textSize: label.textSize,
            options: label.options,
            shadowMargin: label.shadowMargin,
            imageRoom: label.imageRoom,
            imageBox: label.imagePicture() === null ? null : label.imageBox(),
        });
        labelInternals.textureOf = (plane) => {
            const label = planeLabels.get(plane);
            label?.wake();
            return label?.texture ?? null;
        };
    }

    private readonly scene: Scene;
    private readonly options: ResolvedRichTextLabelOptions;
    private mesh: LabelPlane | null = null;
    /** Its glyphs in the scene's glyph draw, while it is glyph-drawn; see {@link GlyphLabels}. */
    private glyphEntry: GlyphLabelEntry | null = null;
    private texture: DynamicTexture | null = null;
    private material: StandardMaterial | null = null;
    private parsedContent: TextSegment[][] = [];
    private readonly actualDimensions: ActualDimensions = { width: 0, height: 0 };
    private contentArea: ContentArea = { x: 0, y: 0, width: 0, height: 0 };
    /** How far a pill's or a hexagon's panel reaches past its words on each side: half its height, else 0. */
    private panelEnds = 0;
    /** The size of the words alone, in the same units as `actualDimensions`. */
    private textSize = { width: 0, height: 0 };
    /** How far the first line's font box sits below the words' top, and the last line's above their bottom. */
    private textLead = { top: 0, bottom: 0 };
    /** How far nudged runs reach past the first line's top and the last line's bottom (`measureLine`'s `over`). */
    private textOver = { top: 0, bottom: 0 };
    /**
     * How tall the plane is, in units of one line's height in the scene (`lineHeightInWorld`): 1
     * for one line at the default line height, more for each extra line or wider spacing (see
     * `_calculateDimensions`).
     */
    private heightInLines = 1;
    /** One line's canvas height (the line, its margins, padding and borders), as `heightInLines` measures it. */
    private oneLinePx = 0;
    private totalBorderWidth = 0;
    /** How far the border reaches past the panel: all of its width, or half for a border centered on its edge. */
    private borderReach = 0;
    /** The width in canvas pixels a `box` of `"target-width"` holds the label's panel to, at the least. */
    private spanWidth = 0;
    /** How wide a point target's band is, in the label's line heights (an edge's text: `EDGE_TEXT_BAND_LINES`). */
    private spanLines: number | undefined;
    /** The room around the panel, on every side, its drop shadow and the outline past its padding are drawn in. */
    private shadowMargin = 0;
    /** The further room on each side, across and down, its picture (`image`) is drawn in where it reaches past. */
    private imageRoom = { x: 0, y: 0 };
    private pointerInfo: PointerInfo | null = null;
    private _progressValue = 0;
    private readonly id: string;
    private originalPosition: Vector3 | null = null;
    /** A ring drawn around the target, as a multiple of its largest half-extent; null for none. */
    private ring: number | null = null;
    /** The table the label is laid out as (`table`), or null. */
    private readonly table: LabelTable | null;
    /** The table laid out, in canvas units from its top left corner, once measured; null without one. */
    private tableDrawing: TableDrawing | null = null;
    /** How much of the table's outline the panel's border covers, on every side. */
    private tableInset = 0;
    /** The color of the table's cell outlines and rules: the border's, else the words'. */
    private readonly tableLineColor: string;

    private readonly parser: RichTextParser;
    private readonly renderer: RichTextRenderer;
    private readonly animator: RichTextAnimator | null = null;
    private readonly pointerRenderer: PointerRenderer;
    /** Ends this label's depth fade; see {@link depthFadeFrames}. */
    private stopDepthFade: (() => void) | null = null;
    /** Ends this label's screen size check; see {@link minScreenSizeFrames}. */
    private stopMinScreenSize: (() => void) | null = null;
    /** Ends this label's screen sizing and keeping in view; see labelScreenFit. */
    private stopScreenFit: (() => void) | null = null;
    /** What the label hangs beside, in its parent's coordinates, once attached. */
    private placementBounds: PlacementBounds | null = null;
    /** Whether the label last undid a stretch of its target, so a target back at its own size resets it. */
    private undoesStretch = false;
    /** Whether the label lies on its flat target's face rather than facing the camera; see {@link onFlatFace}. */
    private onFace = false;
    private animationStarted = false;
    /** Takes the plane off its scene's count of labels with a close button. */
    private unmarkClose: (() => void) | null = null;

    /** Set while {@link RichTextLabel.measureWords} builds a label that is only measured, never drawn. */
    private static measuring = false;

    /** How many times its usual texture pixels the label is drawn with, for a capture larger than the canvas. */
    private captureScale = 1;

    /** Texture pixels per em the label is uploaded at for its size on screen; null uploads its canvas whole. */
    private screenTexelsPerEm: number | null = null;

    /** Whether the label has been fitted to its size on screen, so a null {@link screenTexelsPerEm} means whole. */
    private screenFitted = false;

    /** Set while the label is made: its texture is drawn but not uploaded until its size on screen is known. */
    private uploadHeld = false;

    /**
     * Set when the label was made while the camera was still to frame the graph: its texture is drawn and not yet
     * uploaded, and the texture sweep uploads it at its size once it is on screen (issue #10552).
     */
    private uploadOwed = false;

    /**
     * Whether the label's texture was let go because the label atlas holds what it drew; it is made again when the
     * label must be drawn anew (see {@link parkIfAtlasHolds}).
     */
    private parked = false;
    /** Whether the scene's label atlas draws the label, its plane drawing nothing; see {@link drawInAtlas}. */
    private inAtlas = false;

    /**
     * Draw every label of a scene with as many texture pixels as a capture of `scale` output pixels per
     * canvas pixel shows it at, so its words stay as sharp as on screen; 1 puts every label back.
     *
     * Only a label the capture would magnify is redrawn, and only up to the pixels it covers in the
     * capture, so the extra texture memory is about the capture's own size, and only for its duration.
     * @param scene - The scene.
     * @param scale - Output pixels per canvas pixel.
     */
    static setCaptureScale(scene: Scene, scale: number): void {
        const camera = scene.activeCamera;
        if (scale === 1) {
            capturing.delete(scene);
        } else {
            capturing.add(scene);
        }

        for (const label of sceneLabels.get(scene) ?? []) {
            label.useCaptureScale(scale === 1 || camera === null ? 1 : label.captureScaleFor(camera, scale));
            label.uploadForCapture(camera, scale);
        }
    }

    /**
     * Upload a label fitted to the screen at as many texels as a capture of `scale` shows it at, up to its whole
     * canvas, or back at its size on screen when `scale` is 1. A label redrawn for the capture
     * ({@link useCaptureScale}) is already uploaded whole.
     * @param camera - The camera the capture is drawn from.
     * @param scale - Output pixels per canvas pixel.
     */
    private uploadForCapture(camera: Camera | null, scale: number): void {
        if (this.parked && scale === 1) {
            // The atlas holds it at its size on screen already.
            return;
        }
        this.wake();
        const { texture } = this;
        if (!(texture instanceof LabelTexture)) {
            return;
        }

        let perEm = this.captureScale === 1 ? this.screenTexelsPerEm : null;
        if (perEm !== null && scale !== 1 && camera !== null) {
            perEm = this.screenFontPx(camera) * scale;
        }

        if (this.uploadAt(texture, perEm) || this.uploadOwed) {
            this.uploadOwed = false;
            this.upload(texture);
        }
    }

    /**
     * How big a label's words would be drawn, without drawing them: as wide as its widest line and
     * as tall as its lines at one font size each, in world units, by the same measurement a drawn
     * label makes, with its first line's ascent and descent (its ink above and below its baseline; the label's
     * words are drawn centered on their line, so their baseline sits half their difference below that middle). No
     * texture, material or mesh is made.
     * @param scene - Babylon.js scene
     * @param userOptions - Label configuration options
     * @returns The width, height, ascent and descent in world units
     */
    static measureWords(
        scene: Scene,
        userOptions: RichTextLabelOptions,
    ): { width: number; height: number; ascent: number; descent: number } {
        RichTextLabel.measuring = true;
        try {
            const label = new RichTextLabel(scene, { ...userOptions, attachTo: undefined, animation: "none" });
            const { width, height } = label.actualDimensions;
            if (width <= 0 || height <= 0) {
                return { width: 0, height: 0, ascent: 0, descent: 0 };
            }

            // One canvas pixel in the world, as `_createMesh` sizes the plane.
            const perPixel = (label.lineHeightInWorld() * label.heightInLines) / height;
            const lines = Math.max(1, label.parsedContent.length);
            const first = label.parsedContent.find(hasWords);
            let ink = { ascent: 0, descent: 0 };
            if (first !== undefined) {
                withMeasuringContext((ctx) => {
                    // measured with the glyphs it is drawn with, as `_calculateDimensions` measures
                    ctx.textRendering = "geometricPrecision";
                    ink = measureLine(ctx, first, label.options);
                });
            }
            return {
                width: label.textSize.width * perPixel,
                height: lines * label.options.fontSize * perPixel,
                ascent: ink.ascent * perPixel,
                descent: ink.descent * perPixel,
            };
        } finally {
            RichTextLabel.measuring = false;
        }
    }

    /**
     * Whether this label draws any of its words in one of some font families: its own font, or one
     * a `<font>` tag in its words names.
     * @param families - Family names, as {@link fontFamilies} gives them.
     * @returns True when it does.
     * @internal
     */
    public usesFont(families: ReadonlySet<string>): boolean {
        const fonts = new Set([this.options.font]);
        for (const line of this.parsedContent) {
            for (const segment of line) {
                fonts.add(segment.style.font);
            }
        }

        return [...fonts].some((font) => fontFamilies(font).some((family) => families.has(family)));
    }

    /**
     * Factory method to create a rich text label
     * @param scene - Babylon.js scene
     * @param userOptions - Label configuration options
     * @returns A new RichTextLabel instance
     */
    static createLabel(scene: Scene, userOptions: RichTextLabelOptions): RichTextLabel {
        return new RichTextLabel(scene, userOptions);
    }

    /**
     * Creates a new rich text label
     * @param scene - Babylon.js scene
     * @param userOptions - Label configuration options
     */
    constructor(scene: Scene, userOptions: RichTextLabelOptions) {
        this.scene = scene;

        const defaultOptions: ResolvedRichTextLabelOptions = {
            text: "Label",
            position: { x: 0, y: 0, z: 0 },
            resolution: 512,
            autoSize: true,
            font: "Verdana, sans-serif",
            fontSize: 48,
            fontWeight: "normal",
            fontStyle: "normal",
            textColor: "black",
            textAlign: "center",
            lineHeight: DEFAULT_LINE_HEIGHT,
            backgroundColor: "transparent",
            backgroundGradient: false,
            backgroundGradientColors: [...DEFAULT_LABEL_GRADIENT_COLORS],
            backgroundGradientType: "linear",
            backgroundGradientDirection: "vertical",
            backgroundPadding: 0,
            marginTop: 5,
            marginBottom: 5,
            marginLeft: 5,
            marginRight: 5,
            borderWidth: 0,
            borderColor: "rgba(255, 255, 255, 0.8)",
            borders: [],
            cornerRadius: 0,
            animation: "none",
            animationSpeed: 1,
            billboardMode: Mesh.BILLBOARDMODE_ALL,
            textShadow: false,
            textShadowColor: "rgba(0, 0, 0, 0.5)",
            textShadowBlur: 4,
            textShadowOffsetX: 2,
            textShadowOffsetY: 2,
            panelShadow: false,
            panelShadowColor: "rgba(0, 0, 0, 0.3)",
            panelShadowBlur: 16,
            panelShadowOffsetX: 0,
            panelShadowOffsetY: 6,
            textOutline: false,
            textOutlineColor: "black",
            textOutlineWidth: 2,
            textOutlineJoin: "round",
            textStrikethrough: false,
            pointer: false,
            pointerDirection: "bottom",
            pointerWidth: 20,
            pointerHeight: 15,
            pointerOffset: 0,
            pointerCurve: false,
            attachTo: undefined,
            attachPosition: "top",
            attachOffset: 0.5,
            depthFadeEnabled: false,
            depthFadeNear: 5,
            depthFadeFar: 20,
            badge: undefined,
            icon: undefined,
            iconPosition: "left",
            progress: undefined,
            smartOverflow: false,
            maxNumber: 999,
            overflowSuffix: "+",
            overflowMode: "abbreviate",
            closeButton: false,
            _badgeType: undefined,
            _smartSizing: undefined,
            _paddingRatio: undefined,
            _removeText: undefined,
            _progressBar: undefined,
        };

        let finalOptions: ResolvedRichTextLabelOptions = {
            ...defaultOptions,
            ...userOptions,
            // A painted label passes the key with no colors; a gradient switched on then runs
            // through the default colors rather than none (which threw in the render loop).
            backgroundGradientColors: userOptions.backgroundGradientColors ?? defaultOptions.backgroundGradientColors,
        };

        if (finalOptions.badge) {
            const badgeDefaults = BadgeStyleManager.getBadgeStyle(finalOptions.badge);
            if (badgeDefaults) {
                finalOptions = {
                    ...finalOptions,
                    ...badgeDefaults,
                    ...userOptions,
                    backgroundGradientColors:
                        userOptions.backgroundGradientColors ?? finalOptions.backgroundGradientColors,
                };
            }
        }

        BadgeStyleManager.applyBadgeBehaviors(finalOptions, userOptions);

        // A box padding is the whole room between the words' line box and the panel's border.
        if (finalOptions.boxPadding !== undefined) {
            finalOptions.marginTop = finalOptions.boxPadding;
            finalOptions.marginBottom = finalOptions.boxPadding;
            finalOptions.marginLeft = finalOptions.boxPadding;
            finalOptions.marginRight = finalOptions.boxPadding;
            finalOptions.backgroundPadding = 0;
        }

        // A table label is the table: no margin or padding round it, as Graphviz lays out an HTML-like table label.
        this.table = readLabelTable(finalOptions.table);
        if (this.table !== null) {
            finalOptions.marginTop = 0;
            finalOptions.marginBottom = 0;
            finalOptions.marginLeft = 0;
            finalOptions.marginRight = 0;
            finalOptions.backgroundPadding = 0;
        }

        // An opacity of the border or of the outline is drawn as their color's alpha.
        finalOptions.borderColor = withOpacity(finalOptions.borderColor, finalOptions.borderOpacity);
        finalOptions.textOutlineColor = withOpacity(finalOptions.textOutlineColor, finalOptions.textOutlineOpacity);

        if (finalOptions.borderWidth > 0 && finalOptions.borders.length === 0) {
            const { borderWidth: width, borderColor: color } = finalOptions;
            // a double border is the line drawn again inside it, one line's width in (Cytoscape.js's double)
            finalOptions.borders =
                finalOptions.borderStyle === "double"
                    ? [
                          { width, color, spacing: width },
                          { width, color, spacing: 0 },
                      ]
                    : [{ width, color, spacing: 0 }];
        }

        // An opacity of the words or of the panel is drawn as their color's alpha.
        finalOptions.textColor = withOpacity(finalOptions.textColor, finalOptions.textOpacity);
        finalOptions.backgroundColor = withOpacity(finalOptions.backgroundColor, finalOptions.backgroundOpacity);

        // The x keeps the words clear of it by taking room from their right.
        if (finalOptions.closeButton) {
            finalOptions.marginRight += closeReserve(finalOptions.fontSize);
        }

        this.options = finalOptions;
        this.tableLineColor =
            finalOptions.borders[0]?.color ??
            (userOptions.borderColor === undefined ? finalOptions.textColor : finalOptions.borderColor);
        this.id = `richLabel_${Math.random().toString(36).substring(2, 11)}`;

        if (userOptions.progress !== undefined) {
            this._progressValue = Math.max(0, Math.min(1, userOptions.progress));
        }

        this.parser = new RichTextParser({
            font: this.options.font,
            size: this.options.fontSize,
            weight: this.options.fontWeight,
            style: this.options.fontStyle,
            color: this.options.textColor,
            background: null,
        });

        this.renderer = new RichTextRenderer({
            textAlignment: this.options.textAlign,
            marginLeft: this.options.marginLeft,
            marginRight: this.options.marginRight,
            marginTop: this.options.marginTop,
            marginBottom: this.options.marginBottom,
            backgroundPadding: this.options.backgroundPadding,
            lineHeight: this.options.lineHeight,
            textShadow: this.options.textShadow,
            textShadowColor: this.options.textShadowColor,
            textShadowBlur: this.options.textShadowBlur,
            textShadowOffsetX: this.options.textShadowOffsetX,
            textShadowOffsetY: this.options.textShadowOffsetY,
            textOutline: this.options.textOutline,
            textOutlineColor: this.options.textOutlineColor,
            textOutlineWidth: this.options.textOutlineWidth,
            textOutlineJoin: this.options.textOutlineJoin,
            textStrikethrough: this.options.textStrikethrough,
            runAlign: this.options.runAlign,
            lineBox: this.options.lineBox,
            underline: this.options.underline,
        });

        this.pointerRenderer = new PointerRenderer();

        if (this.options.animation !== "none") {
            this.animator = new RichTextAnimator(this.scene, {
                animation: this.options.animation,
                animationSpeed: this.options.animationSpeed,
            });
        }

        if (RichTextLabel.measuring) {
            this._parseRichText();
            this._calculateDimensions();
            return;
        }

        this._create();
    }

    private _create(): void {
        this._parseRichText();
        // A web font still loading draws in its fallback: load it, and the label is rebuilt when it lands.
        for (const { style } of this.parsedContent.flat()) {
            noteLabelFont(this.scene, `${style.style} ${style.weight}`, style.font);
        }

        this._calculateDimensions();
        const quads = this.glyphQuads();
        // Uploaded once at the end, at its size on screen: see firstUpload.
        this.uploadHeld = true;
        if (quads === null) {
            this._createTexture();
            // A label that animates or fades reads its material every frame. Any other gets one only when its own
            // plane draws it (drawOwnPlane): one the label atlas draws never needs it (issue #10978).
            if (this.options.animation !== "none" || this.options.depthFadeEnabled) {
                this._createMaterial();
            }
        }
        this._createMesh();
        if (quads !== null && this.mesh) {
            // The plane places, declutters and picks the label, and draws nothing: the glyph draw does.
            this.mesh.layerMask = 0;
            this.glyphEntry = { mesh: this.mesh, quads };
            GlyphLabels.of(this.scene).add(this.glyphEntry);
        }
        let labels = sceneLabels.get(this.scene);
        if (labels === undefined) {
            labels = new Set();
            sceneLabels.set(this.scene, labels);
        }

        labels.add(this);
        fitTexturesToScreen(this.scene, labels);

        if (this.options.attachTo) {
            this._attachToTarget();
        } else if (this.mesh) {
            this.mesh.position = new Vector3(this.options.position.x, this.options.position.y, this.options.position.z);
            this.originalPosition ??= this.mesh.position.clone();
            this.placementBounds = this._pointBounds(this.mesh.position);
        }

        if (this.options.depthFadeEnabled) {
            this._setupDepthFading();
        }

        if ((this.options.minScreenSize ?? 0) > 0 || (this.options.minNodeScreenSize ?? 0) > 0) {
            this.stopMinScreenSize = minScreenSizeFrames.join(this.scene, () => {
                const camera = this.scene.activeCamera;
                if (this.mesh && camera) {
                    // `visibility`, not `isVisible` or `setEnabled`: those are the declutter's and the
                    // visibility mask's switches, and a label hidden for its size is neither.
                    const visibility = this.tooSmall(camera) ? 0 : 1;
                    const shows = visibility === 1 && this.mesh.visibility === 0;
                    this.mesh.visibility = visibility;
                    // The texture sweep ran before this in the frame and skipped the label as hidden: fit it
                    // now, or it is drawn at the zoom it was last fitted for until the camera moves (#10737).
                    if (shows) {
                        this.fitTextureToScreen(camera);
                    }
                }
            });
        }

        if (this.options.sizeMode === "screen" || this.options.keepInView === true) {
            this._setupScreenFit();
        }

        this.uploadHeld = false;
        this.firstUpload();

        // Don't start animations immediately - wait for startAnimation() to be called
        // This allows the layout to settle before animations begin
    }

    private _parseRichText(): void {
        this.parsedContent = this.parser.parse(
            this.options.text,
            this.options.plainText === true,
            this.options.keepBlankLines === true,
        );
    }

    private _calculateDimensions(): void {
        withMeasuringContext((tempCtx) => {
            this.measureDimensions(tempCtx);
        });
    }

    private measureDimensions(tempCtx: CanvasRenderingContext2D): void {
        // measured with the glyphs it is drawn with (see _drawContent)
        tempCtx.textRendering = "geometricPrecision";

        this.wrapToWidth(tempCtx);

        const { maxWidth, totalHeight, leadTop, leadBottom, over } = this.parser.measureText(
            this.parsedContent,
            tempCtx,
            {
                lineHeight: this.options.lineHeight,
                textOutline: this.options.textOutline,
                textOutlineWidth: this.options.textOutlineWidth,
                runAlign: this.options.runAlign,
                lineBox: this.options.lineBox,
            },
        );

        this.textSize = { width: maxWidth, height: totalHeight };
        this.textLead = { top: leadTop, bottom: leadBottom };
        this.textOver = over;
        const bgPadding = this.options.backgroundPadding * 2;

        this.totalBorderWidth = this._sumBorderWidth();
        this.borderReach = this.bordersCentered() ? this.centeredReach() : this.totalBorderWidth;

        const contentHeight = totalHeight + this.options.marginTop + this.options.marginBottom + bgPadding;
        // a pill's or a hexagon's ends reach past the words by half the panel's height on each side, as yFiles
        // draws its PILL and HEXAGON label shapes
        const shape = this.options.backgroundShape;
        this.panelEnds = shape === "pill" || shape === "hexagon" ? contentHeight / 2 : 0;
        const contentWidth = Math.max(
            maxWidth + this.options.marginLeft + this.options.marginRight + bgPadding + this.panelEnds * 2,
            this.spanWidth - this.borderReach * 2,
        );

        this.contentArea = {
            x: this.borderReach,
            y: this.borderReach,
            width: contentWidth,
            height: contentHeight,
        };

        this.actualDimensions.width = contentWidth + this.borderReach * 2;
        this.actualDimensions.height = contentHeight + this.borderReach * 2;
        const table = this.layOutTable(tempCtx);

        // LETTERS KEEP THEIR SIZE; THE LABEL GROWS. The plane is one line's height in the scene tall for
        // the canvas a single line at the default line height would need, and taller in proportion
        // to anything more. Without this a three-line label squeezed its canvas into one line's
        // height and drew its letters at a third of the size, and a line height of 2.5 shrank the
        // letters instead of spreading the lines. A table's canvas units are its words' as well.
        this.heightInLines = this.measureHeightInLines(tempCtx, table ? this.actualDimensions.height : totalHeight);

        if (this.options.pointer) {
            this._calculatePointerDimensions();
            this.makeRoomForPointer();
        }

        if (this.options._smartSizing) {
            const minDimension = this.actualDimensions.height;
            if (this.actualDimensions.width < minDimension) {
                const extraWidth = minDimension - this.actualDimensions.width;
                this.actualDimensions.width = minDimension;
                this.contentArea.x += extraWidth / 2;
            }
        }

        this._addShadowRoom();
    }

    /**
     * Lays the label's table out (`table`), its words measured as they are drawn, and makes the panel its size: the
     * table's outline under the panel's border, as far as the border reaches.
     * @param ctx - A canvas to measure on.
     * @returns Whether the label is a table.
     */
    private layOutTable(ctx: CanvasRenderingContext2D): boolean {
        if (this.table === null) {
            return false;
        }

        const measure = (markup: string): { width: number; height: number; ascent?: number; descent?: number } => {
            const line = this.parser.parse(markup).find((l) => l.length > 0);
            if (line === undefined) {
                return { width: 0, height: 0 };
            }

            const m = measureLine(ctx, line, this.lineOptions());
            return { width: m.width, height: this.options.fontSize, ascent: m.ascent, descent: m.descent };
        };
        // ponytail: no pictures in a label's cells; a cell's picture keeps its room only where it gives a size
        const drawn = layoutLabelTable(this.table, measure);
        const inset = Math.min(Math.max(0, this.table.border ?? 0), this.totalBorderWidth);
        this.tableDrawing = drawn;
        this.tableInset = inset;
        // a rounded table's outline is the panel's border, rounded as the table is in the middle of its border
        if (drawn.radius > 0 && this.options.cornerRadius === 0) {
            this.options.cornerRadius = drawn.radius + Math.max(0, this.table.border ?? 0) / 2;
        }
        this.contentArea = {
            x: this.totalBorderWidth,
            y: this.totalBorderWidth,
            width: Math.max(0, drawn.width - inset * 2),
            height: Math.max(0, drawn.height - inset * 2),
        };
        this.actualDimensions.width = this.contentArea.width + this.totalBorderWidth * 2;
        this.actualDimensions.height = this.contentArea.height + this.totalBorderWidth * 2;
        return true;
    }

    /**
     * How a line of this label's words is measured and drawn.
     * @returns The line options.
     */
    private lineOptions(): Parameters<typeof measureLine>[2] {
        return {
            lineHeight: this.options.lineHeight,
            textOutline: this.options.textOutline,
            textOutlineWidth: this.options.textOutlineWidth,
            runAlign: this.options.runAlign,
            lineBox: this.options.lineBox,
        };
    }

    /**
     * Draws the label's table: its fills, its cells' outlines, its rules and its lines, each line's words centered on
     * their point.
     * @param ctx - The label's canvas, already scaled to label units.
     * @param drawn - The table, laid out.
     */
    private drawTable(ctx: CanvasRenderingContext2D, drawn: TableDrawing): void {
        const x0 = this.contentArea.x - this.tableInset;
        const y0 = this.contentArea.y - this.tableInset;
        ctx.save();
        const outline = (box: { x: number; y: number; width: number; height: number }, radius = 0): void => {
            ctx.beginPath();
            for (const [x, y] of roundedBoxOutline({ ...box, x: x0 + box.x, y: y0 + box.y }, radius)) {
                ctx.lineTo(x, y);
            }
            ctx.closePath();
        };
        for (const f of drawn.fills) {
            ctx.fillStyle = f.color;
            if (f.gradient !== undefined) {
                // from the box's middle out half its width and height along the angle, as a node's gradient runs
                const a = (f.gradient.angle * Math.PI) / 180;
                const [cx, cy] = [x0 + f.x + f.width / 2, y0 + f.y + f.height / 2];
                const [dx, dy] = [(Math.cos(a) * f.width) / 2, (Math.sin(a) * f.height) / 2];
                const ramp = ctx.createLinearGradient(cx - dx, cy - dy, cx + dx, cy + dy);
                ramp.addColorStop(0, f.color);
                ramp.addColorStop(1, f.gradient.to);
                ctx.fillStyle = ramp;
            }
            outline(f, f.radius);
            ctx.fill();
        }

        ctx.strokeStyle = this.tableLineColor;
        // each cell's outline drawn inside its box, as Graphviz strokes it
        for (const f of drawn.frames.filter((frame) => frame.border > 0)) {
            ctx.lineWidth = f.border;
            const i = f.border / 2;
            outline({ x: f.x + i, y: f.y + i, width: f.width - f.border, height: f.height - f.border }, f.radius);
            ctx.stroke();
        }

        ctx.lineWidth = drawn.frames[0]?.border ?? 1;
        for (const [ax, ay, bx, by] of drawn.rules) {
            ctx.beginPath();
            ctx.moveTo(x0 + ax, y0 + ay);
            ctx.lineTo(x0 + bx, y0 + by);
            ctx.stroke();
        }

        ctx.restore();
        for (const t of drawn.texts) {
            const line = this.parser.parse(t.text).find((l) => l.length > 0);
            if (line !== undefined) {
                const m = measureLine(ctx, line, this.lineOptions());
                const baseline = y0 + t.y + (m.ascent - m.descent) / 2;
                this.renderer.drawLine(
                    ctx,
                    line,
                    x0 + t.x - m.width / 2,
                    baseline - m.baseline,
                    m.lineBox,
                    baseline,
                    m.offsets,
                );
            }
        }
    }

    /**
     * The lines drawn under the words (`underline`), one per run, in canvas units from the label's top left corner;
     * empty for a label drawn with none.
     * @returns Each line's box.
     * @internal
     */
    public get underlines(): readonly CanvasRect[] {
        return this.renderer.underlines;
    }

    /**
     * The outlines of the label's table's cells, in canvas units from the label's top left corner (`table`); empty
     * for a label that is no table.
     * @returns Each outline's box and width.
     * @internal
     */
    public get tableFrames(): readonly { x: number; y: number; width: number; height: number; border: number }[] {
        const drawn = this.tableDrawing;
        if (drawn === null) {
            return [];
        }

        const x0 = this.contentArea.x - this.tableInset;
        const y0 = this.contentArea.y - this.tableInset;
        return drawn.frames.map((f) => ({ ...f, x: x0 + f.x, y: y0 + f.y }));
    }

    /**
     * Whether the border is drawn centered on the panel's edge (`borderAlign: "center"`); a table's and a pointer
     * panel's border stay outside it.
     * @returns True when it is.
     */
    private bordersCentered(): boolean {
        return this.options.borderAlign === "center" && this.table === null && !this.options.pointer;
    }

    /**
     * How far past the panel's edge centered borders reach: half the outermost line, which is centered on the edge;
     * any further lines lie inside the panel.
     * @returns The reach, in canvas pixels.
     */
    private centeredReach(): number {
        return (this.options.borders[0]?.width ?? 0) / 2;
    }

    /**
     * The width of every border plus the spacing between them.
     * @returns The total, in canvas pixels.
     */
    private _sumBorderWidth(): number {
        const { borders } = this.options;
        let total = 0;
        for (let i = 0; i < borders.length; i++) {
            total += borders[i].width;
            if (i < borders.length - 1 && borders[i].spacing > 0) {
                total += borders[i].spacing;
            }
        }

        return total;
    }

    /** Grow the canvas evenly on every side to make room for the panel's shadow and the words' outline. */
    private _addShadowRoom(): void {
        // ROOM FOR THE SHADOW, THE SAME ON EVERY SIDE, so the panel stays centered on the plane and
        // the shadow is not cut off at the canvas edge. The plane grows with it, in proportion, so
        // the letters keep their size.
        const { panelShadowBlur: blur, panelShadowOffsetX: dx, panelShadowOffsetY: dy } = this.options;
        const shadow = this.options.panelShadow ? Math.max(0, blur) + Math.max(Math.abs(dx), Math.abs(dy)) : 0;
        // The outline is drawn round the glyphs, past the words' box and the panel it sizes (#8746): room for
        // whatever of it reaches past the margins, padding and borders, so the canvas edge does not cut it off.
        const o = this.options;
        const inset = Math.min(o.marginLeft, o.marginRight, o.marginTop, o.marginBottom) + o.backgroundPadding;
        const outline = o.textOutline ? Math.max(0, o.textOutlineWidth - inset - this.borderReach) : 0;
        // and for the letters a line box shorter than their font box leaves reaching past it (`lineBox: "size"`)
        const letters = Math.max(
            0,
            -this.textLead.top - inset - this.borderReach,
            -this.textLead.bottom - inset - this.borderReach,
        );
        this.shadowMargin = Math.max(shadow, outline, letters);
        if (this.shadowMargin > 0) {
            const panelHeight = this.actualDimensions.height;
            this.actualDimensions.width += this.shadowMargin * 2;
            this.actualDimensions.height += this.shadowMargin * 2;
            this.contentArea.x += this.shadowMargin;
            this.contentArea.y += this.shadowMargin;
            this.heightInLines *= this.actualDimensions.height / panelHeight;
        }
        this.addImageRoom();
    }

    /**
     * Where the label's picture (`image`) is drawn, in canvas units from the top left: its size, its middle the words'
     * box's middle moved by its offsets.
     * @returns The box.
     */
    private imageBox(): { x: number; y: number; width: number; height: number } {
        const o = this.options;
        const width = o.imageWidth ?? o.fontSize;
        const height = o.imageHeight ?? o.fontSize;
        const area = this.contentArea;
        return {
            x: area.x + area.width / 2 + (o.imageOffsetX ?? 0) - width / 2,
            y: area.y + area.height / 2 + (o.imageOffsetY ?? 0) - height / 2,
            width,
            height,
        };
    }

    /** Grow the canvas evenly across, and evenly down, as far as the picture reaches past it, so the words stay put. */
    private addImageRoom(): void {
        this.imageRoom = { x: 0, y: 0 };
        if (this.options.image === undefined) {
            return;
        }
        const box = this.imageBox();
        const { width, height } = this.actualDimensions;
        const x = Math.max(0, -box.x, box.x + box.width - width);
        const y = Math.max(0, -box.y, box.y + box.height - height);
        this.imageRoom = { x, y };
        this.actualDimensions.width += x * 2;
        this.actualDimensions.height += y * 2;
        this.contentArea.x += x;
        this.contentArea.y += y;
        this.heightInLines *= this.actualDimensions.height / height;
    }

    /**
     * The label's picture, once loaded; the first ask loads it and paints the label again when it lands.
     * @returns The picture, or null for none, while it loads and when it cannot be.
     */
    private imagePicture(): HTMLImageElement | null {
        const src = this.options.image;
        if (src === undefined || src === "") {
            return null;
        }
        const redraw = (): void => {
            if (this.mesh !== null && !this.mesh.isDisposed()) {
                this._drawContent();
            }
        };
        // An image asset of the session (`asset:...`) loads from its bytes; a URL loads itself.
        const address = scenePictureAddress(this.scene, src, redraw);
        return address === null ? null : drawablePicture(this.scene, address, redraw);
    }

    /**
     * Grow the label to make room for its pointer, on the side the pointer points.
     */
    private makeRoomForPointer(): void {
        if (!this.pointerInfo) {
            return;
        }

        switch (this.pointerInfo.direction) {
            case "top":
                this.actualDimensions.height += this.options.pointerHeight;
                this.contentArea.y = this.totalBorderWidth + this.options.pointerHeight;
                break;
            case "bottom":
                this.actualDimensions.height += this.options.pointerHeight;
                break;
            case "left":
                this.actualDimensions.width += this.options.pointerHeight;
                this.contentArea.x = this.totalBorderWidth + this.options.pointerHeight;
                break;
            case "right":
                this.actualDimensions.width += this.options.pointerHeight;
                break;
            default:
                break;
        }
    }

    /**
     * How many lines tall the label's plane is, measured by its first line with words: one line's
     * plane is the canvas a single line at the default line height would need.
     * @param ctx - A canvas to measure on.
     * @param totalHeight - The text's whole height on the canvas.
     * @returns The plane's height in lines.
     */
    private measureHeightInLines(ctx: CanvasRenderingContext2D, totalHeight: number): number {
        // The first line WITH WORDS: a blank line has no height of its own to measure. A label that is only its
        // picture (yEd's wordless label icon) measures a blank line of its font, so its canvas is drawn at the scale
        // of a label with words, not stretched to one line's height (#7792).
        const firstLine =
            this.parsedContent.find(hasWords) ??
            (this.options.image === undefined ? undefined : this.parser.blankLine());
        if (firstLine === undefined) {
            return 1;
        }

        // Measured without the outline: an outline is drawn around the letters, so it grows the
        // label instead of shrinking the letters to make room for itself.
        const { lineBox } = measureLine(ctx, firstLine, {
            lineHeight: DEFAULT_LINE_HEIGHT,
            textOutline: false,
            textOutlineWidth: 0,
            runAlign: this.options.runAlign,
        });
        const oneLine = this.actualDimensions.height - totalHeight + lineBox;
        this.oneLinePx = oneLine;
        return oneLine > 0 ? this.actualDimensions.height / oneLine : 1;
    }

    private _calculatePointerDimensions(): void {
        let direction = this.options.pointerDirection;

        if (direction === "auto") {
            direction = "bottom";
        }

        this.pointerInfo = {
            direction: direction,
            width: this.options.pointerWidth,
            height: this.options.pointerHeight,
            offset: this.options.pointerOffset,
            curve: this.options.pointerCurve,
        };
    }

    /**
     * Texture pixels per pixel of the label's own canvas, before any capture scale: one (one per device pixel for
     * a label sized for the screen), at most {@link LABEL_MAX_FONT_PX} per em.
     * @returns The density.
     */
    private texelsPerFontPx(): number {
        const screenDensity = this.options.sizeMode === "screen" ? deviceScale() : 1;
        return screenDensity * Math.min(1, LABEL_MAX_FONT_PX / this.options.fontSize);
    }

    /**
     * Upload the texture at about one texture pixel per pixel the label's letters cover in the drawn frame,
     * rounded up to a step of {@link TEXEL_STEPS_PER_DOUBLING}, when its step has changed. Never more than the
     * label's own canvas has: a label
     * drawn larger than that is uploaded whole, as before. Only a label that sizes its texture to its words
     * (`autoSize`), is shown, and is not drawn for a capture (see {@link setCaptureScale}) is fitted. See
     * labelTextureFit and LabelTexture.
     * @param camera - The camera the frame is drawn from.
     * @returns True when it was uploaded again.
     */
    public fitTextureToScreen(camera: Camera): boolean {
        const { mesh } = this;
        const shown = mesh?.isEnabled() === true && mesh.isVisible && mesh.visibility > 0;
        if (this.parked) {
            // Made again only when it must be uploaded at another size.
            const target = shown ? this.screenFit(camera, null) : undefined;
            if (target === undefined || target === this.screenTexelsPerEm) {
                return false;
            }
            this.wake();
        }
        const { texture } = this;
        if (!(texture instanceof LabelTexture)) {
            return false;
        }

        const target = shown ? this.screenFit(camera, texture) : undefined;
        if (target === undefined) {
            return this.payOwedUpload();
        }

        if (target === this.screenTexelsPerEm && !this.uploadOwed) {
            return false;
        }

        this.uploadOwed = false;
        this.screenTexelsPerEm = target;
        this.screenFitted = true;
        this.uploadAt(texture, this.screenTexelsPerEm);
        this.upload(texture);
        return true;
    }

    /**
     * The texels per em that fit the label to the pixels its letters cover in the drawn frame, rounded up to a step
     * of {@link TEXEL_STEPS_PER_DOUBLING}; see {@link fitTextureToScreen}.
     * @param camera - The camera the frame is drawn from.
     * @param texture - The label's texture.
     * @returns The texels per em, null to upload its canvas whole, or undefined when the label is not fitted: it does
     * not size its texture to its words, it is drawn for a capture, or it has no plane in front of the camera.
     */
    private screenFit(camera: Camera, texture: LabelTexture | null): number | null | undefined {
        const { mesh } = this;
        if (!this.screenFittable() || !mesh) {
            return undefined;
        }

        // Pixels of the drawn frame: the canvas's CSS pixels times the element's pixel ratio.
        if (!this.inAtlas) {
            // Its world matrix as of now: the node it hangs from may have been rescaled this frame
            // (`node.sizeSpace`), after Babylon last computed the label's. Not forced: see syncWorldMatrix.
            syncWorldMatrix(mesh);
        }
        const onScreen = this.screenFontPx(camera);
        if (onScreen <= 0) {
            return undefined;
        }

        const own = this.canvasTexelsPerEm(texture);
        const step = Math.ceil(Math.log2(Math.max(onScreen, MIN_TEXELS_PER_EM)) * TEXEL_STEPS_PER_DOUBLING);
        const wanted = 2 ** (step / TEXEL_STEPS_PER_DOUBLING);
        if (wanted >= own) {
            return null;
        }
        // A label uploaded whole stays whole while its size is within WHOLE_MARGIN below the line. Whole, the plane
        // draws it, and its size is measured from the plane's camera-facing matrix; shrunk, the atlas draws it, measured
        // from the atlas's unturned placement. The two differ in the last bits (about 4e-8 of the size), so a label
        // between them was made whole by one and shrunk by the other, went in and out of the atlas on every walk of the
        // texture sweep, and the frame was never final (issue #11844). The margin covers that disagreement and no more:
        // a whole step of it kept a label whole that had been whole on its way to the view, so the same view drew
        // another texture on each render path, by its history (issue #11887).
        if (!this.screenFitted || this.screenTexelsPerEm !== null) {
            return wanted;
        }
        const loose = Math.ceil(
            Math.log2(Math.max(onScreen * (1 + WHOLE_MARGIN), MIN_TEXELS_PER_EM)) * TEXEL_STEPS_PER_DOUBLING,
        );
        return 2 ** (loose / TEXEL_STEPS_PER_DOUBLING) >= own ? null : wanted;
    }

    /**
     * The label and the size its texture was last fitted to, for the message of a wait that gave up; see
     * labelTextureFit.
     * @returns For example `label "Paris" (richLabel_k3x9q) at 76.1 texels per em`.
     */
    public describeFit(): string {
        const size =
            this.screenTexelsPerEm === null ? "whole" : `at ${this.screenTexelsPerEm.toFixed(1)} texels per em`;
        return `label ${JSON.stringify(this.options.text.slice(0, 40))} (${this.id}) ${size}`;
    }

    /**
     * Give a label still owed its first upload that upload, once the camera has framed the graph, when the sweep
     * cannot fit it: it is hidden, or has no plane in front of the camera. Babylon's scene is ready only when every
     * mesh's texture is, hidden ones included, so a label left owed kept the picture from ever being final.
     * @returns True when it was uploaded.
     */
    private payOwedUpload(): boolean {
        if (!this.uploadOwed || (this.scene.metadata as GraphSceneMetadata | null)?.framingOwed?.() === true) {
            return false;
        }

        this.uploadOwed = false;
        this.firstUpload();
        return true;
    }

    /**
     * Whether the label's texture is sized to its words on screen: it sizes itself, and is not drawn for a capture.
     * @returns True when the texture sweep fits it.
     */
    private screenFittable(): boolean {
        return this.options.autoSize && this.captureScale === 1 && !capturing.has(this.scene);
    }

    /**
     * Upload a new label's texture for the first time, at its size on screen when it has a plane where the camera
     * sees it (issue #10018).
     *
     * Uploaded whole and fitted later by the sweep (labelTextureFit), every new label was uploaded twice, and
     * labeling 50,000 nodes made full-size textures faster than the sweep shrank them: 5.7 GB of them, until the GPU
     * ran out of memory and lost the WebGL context. Fitted here, the sweep finds it fitted already. A label hidden
     * now is fitted where it stands; the sweep fits it again once it is shown, if it has moved.
     */
    private firstUpload(): void {
        const { texture } = this;
        if (texture === null) {
            return;
        }

        // Undefined, not null, in a scene that never had a camera.
        const camera = this.scene.activeCamera;
        // While the camera is still to frame the graph, the size a label covers now says nothing about the size it
        // will be drawn at: from the camera's starting place, 50,000 labels fitted at 117 texels each filled the label
        // atlas, uploaded 4 GB of textures of their own beside it, and the first frame lost the WebGL context. Left for
        // the texture sweep, each is uploaded once, at its size from the camera that draws it.
        if (
            texture instanceof LabelTexture &&
            camera &&
            this.screenFittable() &&
            (this.scene.metadata as GraphSceneMetadata | null)?.framingOwed?.() === true
        ) {
            this.uploadOwed = true;
            noteUploadOwed(this.scene);
            // Its drawing is painted again when it is uploaded: held until then, 100,000 drawings of a load took
            // about 7 GB beside everything else, and the page crashed before the first frame (issue #10552).
            texture.release();
            return;
        }

        if (texture instanceof LabelTexture && camera) {
            const fit = this.screenFit(camera, texture);
            if (fit !== undefined) {
                this.screenTexelsPerEm = fit;
                this.screenFitted = true;
                this.uploadAt(texture, fit);
            }
        }

        this.upload(texture);
    }

    /**
     * Upload the texture, and let it go if the label atlas took the upload.
     * @param texture - The label's texture.
     */
    private upload(texture: DynamicTexture): void {
        uploadPremultiplied(texture);
        this.parkIfAtlasHolds();
    }

    /**
     * Let go of the label's texture and canvas while the label atlas holds what it drew and nothing else draws it
     * (issue #11648): kept, they cost about 3 KB of heap a label, and a GPU texture the atlas made empty, for a
     * drawing only the atlas shows. The texture is made and painted again when the label must be drawn anew: new
     * words, another size on screen, a capture, shown again after it was switched off ({@link wake}).
     */
    private parkIfAtlasHolds(): void {
        const { texture } = this;
        if (
            !this.inAtlas ||
            capturing.has(this.scene) ||
            this.material !== null ||
            this.uploadOwed ||
            !(texture instanceof LabelTexture) ||
            !texture.shrunk
        ) {
            return;
        }
        this.texture = null;
        this.parked = true;
        parkTexture(this.scene, texture);
        RichTextLabel.redrawParkedOnRestore(this.scene);
    }

    /**
     * Paint every let-go label of a scene again when the engine's lost context is restored: the atlas comes back
     * empty, and a label with no texture has nothing Babylon would rebuild into it.
     * @param scene - The scene.
     */
    private static redrawParkedOnRestore(scene: Scene): void {
        if (restoreWatched.has(scene)) {
            return;
        }
        restoreWatched.add(scene);
        const engine = scene.getEngine();
        const restored = engine.onContextRestoredObservable.add(() => {
            for (const label of sceneLabels.get(scene) ?? []) {
                if (label.parked) {
                    label._createTexture();
                }
            }
        });
        scene.onDisposeObservable.addOnce(() => {
            engine.onContextRestoredObservable.remove(restored);
        });
    }

    /** Make the label's texture again if it was let go ({@link parkIfAtlasHolds}), painted but not uploaded. */
    private wake(): void {
        if (!this.parked) {
            return;
        }
        const held = this.uploadHeld;
        this.uploadHeld = true;
        this._createTexture();
        this.uploadHeld = held;
    }

    /**
     * Size what the texture uploads: its canvas shrunk to `perEm` texels per em, or whole.
     * @param texture - The label's texture.
     * @param perEm - Texels per em; null, or at least the canvas's own, uploads the canvas whole.
     * @returns Whether the uploaded size changed, so the texture must be uploaded again.
     */
    private uploadAt(texture: LabelTexture, perEm: number | null): boolean {
        const shrunk = perEm !== null && perEm < this.canvasTexelsPerEm(texture);
        const perPx = shrunk ? perEm / this.options.fontSize : 0;
        const changed = texture.showAt(
            shrunk
                ? { width: this.actualDimensions.width * perPx, height: this.actualDimensions.height * perPx }
                : null,
        );
        // About one texture pixel per screen pixel: sampled straight, since mipmaps would only blur it.
        texture.updateSamplingMode(shrunk ? Texture.BILINEAR_SAMPLINGMODE : Texture.TRILINEAR_SAMPLINGMODE);
        return changed;
    }

    /**
     * Texture pixels per em down the label's own canvas, as drawn (rounded up to a power of two).
     * @param texture - The label's texture.
     * @returns The density.
     */
    private canvasTexelsPerEm(texture: LabelTexture | null): number {
        const { height } = this.actualDimensions;
        // A texture let go would be made again at the size it was: the size its canvas has now.
        const drawn = texture === null ? this.textureSize().height : texture.getSize().height;
        return height > 0 ? (drawn / height) * this.options.fontSize : 0;
    }

    /**
     * How many times its usual texture pixels this label needs in a capture of `scale` output pixels
     * per canvas pixel: enough for one texture pixel per output pixel, never more than `scale`.
     * @param camera - The camera the capture is drawn from.
     * @param scale - Output pixels per canvas pixel.
     * @returns The scale, 1 when the capture does not magnify the label.
     */
    private captureScaleFor(camera: Camera, scale: number): number {
        const texelsPerEm = this.options.fontSize * this.texelsPerFontPx();
        const wanted = (this.screenFontPx(camera) * scale) / texelsPerEm;
        return wanted > 1 ? Math.min(scale, wanted) : 1;
    }

    /**
     * Redraw the label's texture at a capture scale, when it is not already drawn at it.
     * @param scale - How many times its usual texture pixels to draw it with.
     */
    private useCaptureScale(scale: number): void {
        if (scale === this.captureScale || (this.texture === null && !this.parked)) {
            return;
        }

        this.captureScale = scale;
        this.replaceTexture();
    }

    /** Draw the label on a new texture, of the size its canvas is now. */
    private replaceTexture(): void {
        if (this.glyphEntry !== null) {
            this.redrawGlyphs();
            return;
        }
        const old = this.texture;
        this._createTexture();
        if (this.material !== null) {
            this.material.diffuseTexture = this.texture;
        }
        old?.dispose();
    }

    /**
     * Hold a label whose `box` is `"target-width"` to its target's drawn width, when that has changed, and redraw it
     * on a plane of that width. The letters keep their size.
     * ponytail: a new texture each time the target's width changes; a group's box only tells its label when it has
     * changed by a step (`Node.drawAsGroup`), so paint the band with a nine-slice if one ever follows every frame.
     * @param target - What the label is attached to; a point's band is the fixed one {@link spanAcross} names.
     * @param bounds - The target's bounds, in its own frame.
     * @param bounds.min - Their lower corner.
     * @param bounds.max - Their upper corner.
     */
    private spanTarget(target: RichTextLabelOptions["attachTo"], bounds: { min: Vector3; max: Vector3 }): void {
        const { mesh } = this;
        const planeHeight = this.lineHeightInWorld() * this.heightInLines;
        const across = this.bandAcross(target, bounds);
        if (this.options.box !== "target-width" || across === undefined || mesh === null || planeHeight <= 0) {
            return;
        }

        const canvasPerWorld = this.actualDimensions.height / planeHeight;
        const width = across * canvasPerWorld;
        if (Math.abs(width - this.spanWidth) < 0.5) {
            return;
        }

        this.spanWidth = width;
        this._calculateDimensions();
        this.replaceTexture();
        const planeWidth = (this.actualDimensions.width / this.actualDimensions.height) * planeHeight;
        mesh.setSize(planeWidth, planeHeight);
    }

    /**
     * How wide the band a label's box is measured against is, in world units: a mesh target's width, or at a point
     * target the band {@link spanAcross} names in line heights (an edge's text). Fixed for a point, so a moving edge
     * never redraws its texts for it.
     * @param target - What the label is attached to.
     * @param bounds - The target's bounds, in its own frame.
     * @param bounds.min - Their lower corner.
     * @param bounds.max - Their upper corner.
     * @returns The width, or undefined when the target has none.
     */
    private bandAcross(
        target: RichTextLabelOptions["attachTo"],
        bounds: { min: Vector3; max: Vector3 },
    ): number | undefined {
        // a mesh, or a batched row's anchor (`LabelAnchor`), which stands in for one
        if (target instanceof TransformNode) {
            return (bounds.max.x - bounds.min.x) * (target.scaling.x || 1);
        }
        if (target instanceof Vector3 && this.spanLines !== undefined) {
            return this.spanLines * this.lineHeightInWorld();
        }
        return undefined;
    }

    /**
     * How far a `"words-in-target"` box moves its words, right on screen: half of how much narrower they are than the
     * band, toward the side `textAlign` names; nothing centered, or with no band wider than them.
     * @param across - The band's width, in world units.
     * @param labelWidth - The label's width, in world units.
     * @returns The move.
     */
    private alignInBand(across: number | undefined, labelWidth: number): number {
        const { box, textAlign } = this.options;
        if (box !== "words-in-target" || across === undefined || across <= labelWidth) {
            return 0;
        }
        const slack = (across - labelWidth) / 2;
        if (textAlign === "left") {
            return -slack;
        }
        return textAlign === "right" ? slack : 0;
    }

    /**
     * The texture's size in pixels, for the label's canvas at its density and capture scale.
     * @returns The width and height.
     */
    private textureSize(): { width: number; height: number } {
        const MAX_TEXTURE_SIZE = 4096;
        // AT MOST LABEL_MAX_FONT_PX TEXTURE PIXELS PER EM. The plane's size in the scene comes from
        // the font size, not from the texture, so a label drawn very large in the scene (a file whose
        // labels are many times its nodes) needs no more pixels than one drawn at that cap: without
        // it a 1000 px font asked a 4096 x 1024 texture of every label, and a hundred such labels
        // took gigabytes of GPU memory and crashed the browser.
        const density = this.texelsPerFontPx() * this.captureScale;
        // At least a pixel: WebGPU refuses a texture of no size, which a label of no size would ask for.
        const round = (px: number): number => Math.max(1, Math.pow(2, Math.ceil(Math.log2(px))));
        let textureWidth = this.options.autoSize
            ? round(this.actualDimensions.width * density)
            : this.options.resolution;

        const aspectRatio = this.actualDimensions.width / this.actualDimensions.height;
        let textureHeight = this.options.autoSize
            ? round(this.actualDimensions.height * density)
            : Math.floor(textureWidth / aspectRatio);

        if (textureWidth > MAX_TEXTURE_SIZE || textureHeight > MAX_TEXTURE_SIZE) {
            const scale = MAX_TEXTURE_SIZE / Math.max(textureWidth, textureHeight);
            textureWidth = Math.floor(textureWidth * scale);
            textureHeight = Math.floor(textureHeight * scale);
            logger.warn("Label texture size clamped", {
                width: textureWidth,
                height: textureHeight,
                max: MAX_TEXTURE_SIZE,
            });
        }

        return { width: textureWidth, height: textureHeight };
    }

    private _createTexture(): void {
        const { width: textureWidth, height: textureHeight } = this.textureSize();

        // RASTERIZED ON THE CPU. Chromium draws an ordinary 2D canvas on the GPU, and on a
        // software GPU (SwiftShader: headless browsers, visual-review services) the antialiased
        // edge of large text differs by one alpha level at scattered pixels from one page load
        // to the next, so the same label drew a slightly different picture on every load.
        // `willReadFrequently` keeps the canvas on the CPU, which draws the same pixels every
        // time. A canvas has one context for life, so Babylon's own getContext("2d") gets this one.
        const canvas = this.scene.getEngine().createCanvas(textureWidth, textureHeight);
        canvas.getContext("2d", { willReadFrequently: true });
        const texture = new LabelTexture(`richTextTexture_${this.id}`, canvas, this.scene);
        this.texture = texture;
        this.parked = false;
        texture.sink = (shown) => this.drawInAtlas(texture, shown);
        texture.painter = (ctx, width, height) => {
            this.paint(ctx, width, height);
        };

        // Nothing uses the texture yet; see LabelBatch (issue #2762).
        giveAlphaQuietly(this.scene, texture);
        // A label redrawn (new words, the end of a capture) keeps the size on screen it was last fitted to; one
        // redrawn for a capture is uploaded whole.
        this.uploadAt(texture, this.captureScale === 1 ? this.screenTexelsPerEm : null);

        this._drawContent();
    }

    /**
     * Draw the label from the scene's label atlas, in one draw with every other such label, when its
     * texture is shrunk for its size on screen and nothing about it needs a material of its own: it
     * is not animated or depth-faded, not drawn on top, faces the camera (issue #10230) and its
     * plane is switched on (issue #10689). Any other label draws its own plane, as before.
     * @param texture - The label's texture.
     * @param shown - What the texture would upload.
     * @returns True when the atlas took the upload.
     */
    private drawInAtlas(texture: LabelTexture, shown: ICanvas): boolean {
        const { mesh, options } = this;
        const drawable =
            mesh !== null &&
            mesh.isEnabled() &&
            texture === this.texture &&
            texture.shrunk &&
            texture.samplingMode === Texture.BILINEAR_SAMPLINGMODE &&
            options.animation === "none" &&
            !options.depthFadeEnabled &&
            options.onTop !== true &&
            (mesh.facing === Mesh.BILLBOARDMODE_ALL || mesh.facing === (Mesh.BILLBOARDMODE_X | Mesh.BILLBOARDMODE_Y));
        const atlas = drawable ? LabelAtlas.of(this.scene) : null;
        if (mesh !== null && atlas?.put(mesh, shown) === true) {
            // The plane places, declutters and picks the label, and draws nothing: the atlas does.
            if (!this.inAtlas) {
                mesh.layerMask = 0;
                this.inAtlas = true;
                this.thawDrawList();
            }
            return true;
        }
        this.leaveAtlas();
        // A plane switched off draws nothing: it is uploaded again when switched on, if shrunk (see _createMesh).
        if (mesh?.isEnabled() === true || !texture.shrunk) {
            this.drawOwnPlane();
        }
        return false;
    }

    /** Give the label's plane its own material, and let it draw, the first time the plane itself draws the label. */
    private drawOwnPlane(): void {
        const { mesh } = this;
        if (this.material !== null || mesh === null || this.glyphEntry !== null) {
            return;
        }
        this._createMaterial();
        mesh.ownMesh().material = this.material;
        mesh.layerMask = DEFAULT_LAYER_MASK;
        this.thawDrawList();
    }

    /** Draw the label's own plane again, if the atlas drew it. */
    private leaveAtlas(): void {
        if (!this.inAtlas) {
            return;
        }
        this.inAtlas = false;
        if (this.mesh !== null) {
            LabelAtlas.remove(this.scene, this.mesh);
            // Without a material yet it draws nothing until drawOwnPlane gives it one.
            this.mesh.layerMask = this.material === null ? 0 : DEFAULT_LAYER_MASK;
            this.thawDrawList();
        }
    }

    /**
     * A frozen list of what is drawn was chosen with the plane's old layer mask: a plane that left the atlas (for a
     * capture) is not in it and would draw nothing, and one that joined it would still be drawn.
     */
    private thawDrawList(): void {
        (this.scene.metadata as GraphSceneMetadata | null)?.thawActiveMeshes?.();
    }

    /**
     * Whether the label is drawn from the glyph atlas or on its own canvas.
     * @returns Which.
     */
    public get drawnBy(): "glyphs" | "canvas" {
        return this.glyphEntry === null ? "canvas" : "glyphs";
    }

    /**
     * The label's glyph quads, when it asks for glyphs and is plain: words in plain runs, with
     * nothing the glyph draw cannot do (a panel, pointer, badge, table, button, animation, depth
     * fade or a place over the whole graph).
     * @returns The quads, or null to draw it on its own canvas.
     */
    private glyphQuads(): Float32Array | null {
        const o = this.options;
        if (
            !o.glyphs ||
            o.onTop === true ||
            o.depthFadeEnabled ||
            o.animation !== "none" ||
            o.closeButton ||
            o.pointer ||
            o._badgeType !== undefined ||
            o._progressBar ||
            o.image !== undefined ||
            this.tableDrawing !== null
        ) {
            return null;
        }
        const { width, height } = this.actualDimensions;
        const runs = recordRuns(this.scene, (ctx) => {
            this.paint(ctx, width, height);
        });
        if (runs === null) {
            return null;
        }
        const plane = this.planeSize();
        return GlyphLabels.of(this.scene).quadsOf(runs, width, height, plane.width, plane.height);
    }

    /** Lay a glyph-drawn label's glyphs out again; a label that is no longer plain gets its canvas. */
    private redrawGlyphs(): void {
        const entry = this.glyphEntry;
        if (entry === null) {
            return;
        }
        const quads = this.glyphQuads();
        if (quads !== null) {
            entry.quads = quads;
            return;
        }
        GlyphLabels.remove(this.scene, entry);
        this.glyphEntry = null;
        this._createTexture();
        this._createMaterial();
        entry.mesh.ownMesh().material = this.material;
        entry.mesh.layerMask = DEFAULT_LAYER_MASK;
    }

    private _drawContent(): void {
        if (this.glyphEntry !== null) {
            this.redrawGlyphs();
            return;
        }
        if (this.parked) {
            // Made again, and painted and uploaded as it is made.
            this._createTexture();
            return;
        }
        if (!this.texture) {
            return;
        }

        // Painted whole here, so a drawing whose pixels were let go is not painted again first (LabelTexture).
        const { texture } = this;
        const ctx = (texture instanceof LabelTexture
            ? texture.blankContext()
            : texture.getContext()) as unknown as CanvasRenderingContext2D;
        const { width, height } = texture.getSize();
        this.paint(ctx, width, height);
        // A label owed its first upload gets it, at its size, from the texture sweep, which paints it again then.
        if (this.uploadOwed && texture instanceof LabelTexture) {
            texture.release();
        } else if (!this.uploadHeld) {
            this.upload(this.texture);
        }
    }

    /**
     * Paint the label: its panel, its words and its button, on a canvas of this size.
     * @param ctx - The canvas.
     * @param width - Its width, in its pixels.
     * @param height - Its height.
     */
    private paint(ctx: CanvasRenderingContext2D, width: number, height: number): void {
        ctx.clearRect(0, 0, width, height);
        // Chromium hints a font's glyphs or not by the device pixel ratio in force when it first
        // loaded that font, and keeps the loaded font for the page, so the same label drew one
        // pixel taller or shorter depending on what the page had drawn before (#3472).
        // geometricPrecision always draws unhinted glyphs, the same on every page.
        ctx.textRendering = "geometricPrecision";

        const scaleX = width / this.actualDimensions.width;
        const scaleY = height / this.actualDimensions.height;
        ctx.save();
        ctx.scale(scaleX, scaleY);

        if (this.options.pointer) {
            this._drawBackgroundWithPointer(ctx);
        } else {
            this._drawBackgroundWithBorders(ctx);
        }

        // The words keep clear of a pill's or a hexagon's ends, and of a progress bar
        const ends = this.panelEnds;
        const textArea = {
            x: this.contentArea.x + ends,
            y: this.contentArea.y,
            width: this.contentArea.width - ends * 2,
            height: this.options._progressBar
                ? this.contentArea.height * 0.8 - this.options.marginBottom / 2
                : this.contentArea.height,
        };

        const picture = RichTextLabel.measuring ? null : this.imagePicture();
        if (picture !== null) {
            const box = this.imageBox();
            ctx.drawImage(picture, box.x, box.y, box.width, box.height);
        }

        this.renderer.underlines.length = 0;
        if (this.tableDrawing === null) {
            this.renderer.drawText(ctx, this.parsedContent, textArea);
        } else {
            this.drawTable(ctx, this.tableDrawing);
        }

        if (this.options.closeButton) {
            drawCloseGlyph(ctx, this.closeGlyph(), this.options.textColor);
        }

        ctx.restore();
    }

    private _drawBackgroundWithBorders(ctx: CanvasRenderingContext2D): void {
        this._drawPanelShadow(ctx);

        const m = this.shadowMargin;
        const width = this.actualDimensions.width - m * 2;
        const height = this.actualDimensions.height - m * 2;
        const radius = this.options.cornerRadius;
        const rings = (): void => {
            this._drawBorderRings(ctx, (offset, innerOffset, innerRadius) => {
                this._panelPath(
                    ctx,
                    m + offset,
                    m + offset,
                    width - offset * 2,
                    height - offset * 2,
                    Math.max(0, radius - offset),
                );
                if (innerRadius !== undefined) {
                    this._panelPath(
                        ctx,
                        m + innerOffset,
                        m + innerOffset,
                        width - innerOffset * 2,
                        height - innerOffset * 2,
                        innerRadius,
                    );
                }
            });
        };
        // a border centered on the panel's edge lies half over the panel, so it is drawn over it, hollow
        const centered = this.bordersCentered();
        if (!centered) {
            rings();
        }

        ctx.beginPath();
        this._panelPath(
            ctx,
            this.contentArea.x,
            this.contentArea.y,
            this.contentArea.width,
            this.contentArea.height,
            Math.max(0, radius - this.borderReach),
        );
        ctx.closePath();

        this._fillBackground(ctx);

        if (centered) {
            rings();
        }

        if (this.options._progressBar) {
            this._drawProgressBar(ctx);
        }
    }

    /**
     * Trace the panel's outline in a box: a rectangle with its corners rounded, or for `backgroundShape: "circle"`
     * a disc whose diameter is the box's shorter side, centered on it; for "pill" half circles at its ends, and for
     * "hexagon" ends that come to a point at their middle, half the box's height out.
     * @param ctx - The canvas.
     * @param x - The box's left.
     * @param y - Its top.
     * @param width - Its width.
     * @param height - Its height.
     * @param radius - A rectangle's corner radius.
     */
    private _panelPath(
        ctx: CanvasRenderingContext2D,
        x: number,
        y: number,
        width: number,
        height: number,
        radius: number,
    ): void {
        const shape = this.options.backgroundShape;
        if (shape === "hexagon") {
            const end = Math.min(width, height) / 2;
            ctx.moveTo(x + end, y);
            ctx.lineTo(x + width - end, y);
            ctx.lineTo(x + width, y + height / 2);
            ctx.lineTo(x + width - end, y + height);
            ctx.lineTo(x + end, y + height);
            ctx.lineTo(x, y + height / 2);
            ctx.closePath();
            return;
        }
        if (shape !== "circle") {
            const round = shape === "pill" ? Math.min(width, height) / 2 : radius;
            this._createRoundedRectPath(ctx, x, y, width, height, round);
            return;
        }

        const r = Math.max(0, Math.min(width, height) / 2);
        ctx.moveTo(x + width / 2 + r, y + height / 2);
        ctx.arc(x + width / 2, y + height / 2, r, 0, Math.PI * 2);
        ctx.closePath();
    }

    private _drawBackgroundWithPointer(ctx: CanvasRenderingContext2D): void {
        this._drawPanelShadow(ctx);

        const radius = this.options.cornerRadius;
        const pointer = this.pointerInfo === null ? null : pointerOptionsOf(this.pointerInfo);

        if (pointer !== null) {
            this._drawBorderRings(ctx, (offset, innerOffset, innerRadius) => {
                this.pointerRenderer.createSpeechBubblePath(
                    ctx,
                    this._pointerRingArea(offset),
                    Math.max(0, radius - offset),
                    pointer,
                );
                if (innerRadius !== undefined) {
                    const innerArea = this._pointerRingArea(innerOffset);
                    ctx.moveTo(innerArea.x + innerRadius, innerArea.y);
                    this.pointerRenderer.createSpeechBubblePathCCW(ctx, innerArea, innerRadius, pointer);
                }
            });
        }

        ctx.beginPath();
        if (pointer !== null) {
            this.pointerRenderer.createSpeechBubblePath(ctx, this.contentArea, radius, pointer);
        }

        ctx.closePath();

        this._fillBackground(ctx);

        if (this.options._progressBar) {
            this._drawProgressBar(ctx);
        }
    }

    /**
     * The area a pointer panel's border ring traces at an offset in from its outer edge.
     * @param offset - How far in from the outer edge.
     * @returns The area.
     */
    private _pointerRingArea(offset: number): PointerContentArea {
        return {
            x: this.contentArea.x - this.totalBorderWidth + offset,
            y: this.contentArea.y - this.totalBorderWidth + offset,
            width: this.contentArea.width + (this.totalBorderWidth - offset) * 2,
            height: this.contentArea.height + (this.totalBorderWidth - offset) * 2,
        };
    }

    /**
     * Fill each border ring, outermost first. The callback traces the ring's outer path and, when
     * the ring is hollow, its inner one; the ring is filled even-odd.
     * @param ctx - The canvas.
     * @param traceRing - Traces one ring: its outer offset, inner offset and, for a hollow ring, the
     * inner corner radius.
     */
    private _drawBorderRings(
        ctx: CanvasRenderingContext2D,
        traceRing: (offset: number, innerOffset: number, innerRadius: number | undefined) => void,
    ): void {
        const { borders } = this.options;
        let currentOffset = 0;
        for (let i = 0; i < borders.length; i++) {
            const border = borders[i];
            if (i > 0 && borders[i - 1].spacing > 0) {
                currentOffset += borders[i - 1].spacing;
            }

            ctx.save();
            ctx.fillStyle = border.color ?? "rgba(255, 255, 255, 0.8)";
            ctx.beginPath();

            const innerOffset = currentOffset + border.width;
            traceRing(currentOffset, innerOffset, this._innerRingRadius(i, innerOffset));

            ctx.fill("evenodd");
            ctx.restore();

            currentOffset = innerOffset;
        }
    }

    /**
     * The inner corner radius of a hollow border ring, or undefined for a solid one. The last ring
     * is left solid only where the background covers its middle; a background that lets the middle
     * show (none, or a translucent one) gets a hollow ring, as a stroked box is.
     * @param i - The ring's index, outermost first.
     * @param innerOffset - How far in from the outer edge the ring ends.
     * @returns The inner radius, or undefined when the ring is solid.
     */
    private _innerRingRadius(i: number, innerOffset: number): number | undefined {
        const last = i === this.options.borders.length - 1;
        if (
            last &&
            innerOffset >= this.totalBorderWidth &&
            !this.bordersCentered() &&
            !this._backgroundShowsThrough()
        ) {
            return undefined;
        }

        const radius = this.options.cornerRadius;
        return radius > 0 ? this._roundedInnerRadius(radius, innerOffset, last) : 0;
    }

    /**
     * The inner corner radius of a hollow ring on a panel with rounded corners. The last ring's
     * meets the background's radius when the two would be close.
     * @param radius - The panel's corner radius, above 0.
     * @param innerOffset - How far in from the outer edge the ring ends.
     * @param last - Whether this is the innermost ring.
     * @returns The inner radius.
     */
    private _roundedInnerRadius(radius: number, innerOffset: number, last: boolean): number {
        const minRadius = Math.max(2, radius * 0.2);
        const innerRadius = Math.max(minRadius, radius - innerOffset);
        if (last) {
            const bgRadius = Math.max(minRadius, radius - this.totalBorderWidth);
            if (innerRadius < bgRadius + 5) {
                return bgRadius;
            }
        }

        return innerRadius;
    }

    /**
     * Whether the panel's background lets what lies under its middle show: none, transparent or
     * translucent. A gradient or a pattern fills the panel and is taken as covering it.
     * @returns true when the middle shows through
     */
    private _backgroundShowsThrough(): boolean {
        const bg: unknown = this.options.backgroundColor;
        if (bg === undefined || bg === null || bg === "" || bg === "transparent") {
            return true;
        }
        if (typeof bg !== "string") {
            return false;
        }
        const value = toColorValue(bg);
        return value !== null && value.a < 1;
    }

    /**
     * Draw the panel's drop shadow, and only the shadow: the panel's outline is filled far off the
     * canvas and its shadow thrown back onto it, so a see-through panel does not show a filled
     * shape through itself.
     * @param ctx - The label's canvas, already scaled to label units.
     */
    private _drawPanelShadow(ctx: CanvasRenderingContext2D): void {
        if (!this.options.panelShadow || this.shadowMargin === 0) {
            return;
        }

        // Shadow blur and offset are in canvas pixels; the transform does not scale them.
        const { a: sx, d: sy } = ctx.getTransform();
        const away = this.actualDimensions.width * 2;

        ctx.save();
        ctx.shadowColor = this.options.panelShadowColor;
        ctx.shadowBlur = this.options.panelShadowBlur * Math.min(sx, sy);
        ctx.shadowOffsetX = (this.options.panelShadowOffsetX + away) * sx;
        ctx.shadowOffsetY = this.options.panelShadowOffsetY * sy;
        ctx.fillStyle = "black";
        this._tracePanelOutline(ctx, -away);
        ctx.fill();
        ctx.restore();
    }

    /**
     * Trace the outside edge of the panel -- its outermost border, or the panel itself when it has
     * none -- as the current path.
     * @param ctx - The label's canvas.
     * @param dx - How far to the right to trace it.
     */
    private _tracePanelOutline(ctx: CanvasRenderingContext2D, dx: number): void {
        const border = this.totalBorderWidth;
        const radius = this.options.cornerRadius;
        if (this.options.pointer && this.pointerInfo) {
            ctx.beginPath();
            this.pointerRenderer.createSpeechBubblePath(
                ctx,
                {
                    x: this.contentArea.x - border + dx,
                    y: this.contentArea.y - border,
                    width: this.contentArea.width + border * 2,
                    height: this.contentArea.height + border * 2,
                },
                radius,
                {
                    width: this.pointerInfo.width,
                    height: this.pointerInfo.height,
                    offset: this.pointerInfo.offset,
                    direction: this.pointerInfo.direction as PointerDirection,
                    curved: this.pointerInfo.curve,
                },
            );
            ctx.closePath();
            return;
        }

        const m = this.shadowMargin;
        ctx.beginPath();
        if (this.options.borders.length > 0) {
            const { width, height } = this.actualDimensions;
            this._panelPath(ctx, m + dx, m, width - m * 2, height - m * 2, radius);
            return;
        }

        const { x, y, width, height } = this.contentArea;
        this._panelPath(ctx, x + dx, y, width, height, radius);
    }

    private _fillBackground(ctx: CanvasRenderingContext2D): void {
        const bgColor = this.options.backgroundColor;
        const gradient = this._panelGradient();
        if (gradient !== undefined) {
            ctx.save();
            ctx.globalAlpha *= gradient.opacity;
            const ramp =
                gradient.kind === "linear"
                    ? ctx.createLinearGradient(gradient.x1, gradient.y1, gradient.x2, gradient.y2)
                    : ctx.createRadialGradient(gradient.cx, gradient.cy, 0, gradient.cx, gradient.cy, gradient.r);
            addGradientStops(ramp, gradient.colors, gradient.stops);
            ctx.fillStyle = ramp;
            ctx.fill();
            ctx.restore();
            return;
        }
        if (typeof bgColor === "object" && "colorType" in bgColor) {
            ctx.save();
            ctx.globalAlpha *= (bgColor.opacity ?? 1) * (this.options.backgroundOpacity ?? 1);
            ctx.fillStyle = bgColor.colorType === "solid" ? (bgColor.value ?? "transparent") : "transparent";
            ctx.fill();
            ctx.restore();
            return;
        }

        ctx.fillStyle = typeof bgColor === "string" ? bgColor : "transparent";
        ctx.fill();
    }

    /**
     * The gradient the panel is filled with, in canvas pixels over the content area: a
     * `backgroundColor` of `colorType` "gradient" or "radial-gradient", or the legacy
     * `backgroundGradient*` options. Undefined for a panel of one color.
     * @returns The gradient's line or circle, its colors, where each sits and its opacity, or undefined.
     */
    private _panelGradient(): PanelGradient | undefined {
        const bg = this.options.backgroundColor;
        const { x, y, width, height } = this.contentArea;
        // a canvas paints nothing for a circle of radius 0, so 0 is drawn as a point, as on a node
        const radial = (centerX: number, centerY: number, radius: number): PanelGradientShape => ({
            kind: "radial",
            cx: x + width * centerX,
            cy: y + height * centerY,
            r: (Math.max(width, height) / 2) * Math.max(radius, 1e-6),
        });
        if (typeof bg === "object" && "colorType" in bg) {
            if (bg.colorType === "solid") {
                return undefined;
            }
            const opacity = (bg.opacity ?? 1) * (this.options.backgroundOpacity ?? 1);
            const colors = bg.colors.map((c) => c ?? "transparent");
            const stops = gradientOffsets(colors.length, bg.stops);
            if (bg.colorType === "gradient") {
                // 0 degrees runs left to right, as a node's gradient runs across its box
                const angle = (bg.direction * Math.PI) / 180;
                const dx = (Math.cos(angle) * width) / 2;
                const dy = (Math.sin(angle) * height) / 2;
                const cx = x + width / 2;
                const cy = y + height / 2;
                return { kind: "linear", x1: cx - dx, y1: cy - dy, x2: cx + dx, y2: cy + dy, colors, stops, opacity };
            }
            return { ...radial(bg.centerX ?? 0.5, bg.centerY ?? 0.5, bg.radius ?? 1), colors, stops, opacity };
        }
        if (!this.options.backgroundGradient) {
            return undefined;
        }
        const colors = this.options.backgroundGradientColors.map((c) => c ?? "transparent");
        const stops = gradientOffsets(colors.length);
        if (this.options.backgroundGradientType === "radial") {
            return { ...radial(0.5, 0.5, 1), colors, stops, opacity: 1 };
        }
        const direction = this.options.backgroundGradientDirection;
        const x2 = direction === "horizontal" || direction === "diagonal" ? x + width : x;
        const y2 = direction === "horizontal" ? y : y + height;
        return { kind: "linear", x1: x, y1: y, x2, y2, colors, stops, opacity: 1 };
    }

    private _drawProgressBar(ctx: CanvasRenderingContext2D): void {
        const progressBarHeight = this.contentArea.height * 0.2;
        const progressBarY =
            this.contentArea.y +
            this.contentArea.height -
            progressBarHeight -
            this.options.backgroundPadding -
            this.options.marginBottom / 2;
        const progressBarX = this.contentArea.x + this.options.backgroundPadding;
        const progressBarWidth = this.contentArea.width - this.options.backgroundPadding * 2;

        ctx.save();

        // Draw progress bar background
        ctx.fillStyle = "rgba(200, 200, 200, 0.3)";
        ctx.fillRect(progressBarX, progressBarY, progressBarWidth, progressBarHeight);

        // Draw progress bar fill
        ctx.fillStyle = "rgba(0, 122, 255, 1)";
        ctx.fillRect(progressBarX, progressBarY, progressBarWidth * this._progressValue, progressBarHeight);

        ctx.restore();
    }

    private _updateProgressBarOnly(): void {
        if (!this.texture || !this.options._progressBar) {
            return;
        }

        const ctx = this.texture.getContext() as unknown as CanvasRenderingContext2D;
        const { width } = this.texture.getSize();
        const { height } = this.texture.getSize();

        const scaleX = width / this.actualDimensions.width;
        const scaleY = height / this.actualDimensions.height;

        // Calculate progress bar area
        const progressBarHeight = this.contentArea.height * 0.2;
        const progressBarY =
            this.contentArea.y +
            this.contentArea.height -
            progressBarHeight -
            this.options.backgroundPadding -
            this.options.marginBottom / 2;
        const progressBarX = this.contentArea.x + this.options.backgroundPadding;
        const progressBarWidth = this.contentArea.width - this.options.backgroundPadding * 2;

        // Clear only the progress bar area
        ctx.save();
        ctx.scale(scaleX, scaleY);

        // Clear the progress bar area by redrawing the background color
        const bgColor = this.options.backgroundColor;
        ctx.fillStyle = typeof bgColor === "string" ? bgColor : "transparent";
        ctx.fillRect(progressBarX - 1, progressBarY - 1, progressBarWidth + 2, progressBarHeight + 2);

        // Draw progress bar background
        ctx.fillStyle = "rgba(200, 200, 200, 0.3)";
        ctx.fillRect(progressBarX, progressBarY, progressBarWidth, progressBarHeight);

        // Draw progress bar fill
        ctx.fillStyle = "rgba(0, 122, 255, 1)";
        ctx.fillRect(progressBarX, progressBarY, progressBarWidth * this._progressValue, progressBarHeight);

        ctx.restore();
        uploadPremultiplied(this.texture);
    }

    private _createRoundedRectPath(
        ctx: CanvasRenderingContext2D,
        x: number,
        y: number,
        width: number,
        height: number,
        wanted: number,
    ): void {
        // CLAMPED TO WHAT THE BOX CAN HOLD. A corner radius larger than half the box has no
        // meaning, and the path below does not degrade gracefully into one: `moveTo(x + r, y)`
        // followed by `lineTo(x + width - r, y)` runs backwards, and the quadratics close over a
        // shape that fills the corners it was asked to cut away. Every badge in the badge table
        // asks for 999 to mean "a pill", and every one of them was drawn as a square.
        const radius = Math.max(0, Math.min(wanted, width / 2, height / 2));

        // CIRCULAR ARCS, NOT QUADRATICS. A quadratic corner bulges towards the corner, and two of
        // them a border's width apart are not parallel: the ring between them was thicker along
        // the diagonal than along the edges (#3158).
        // No beginPath here: a caller cutting a hole adds a second rectangle to the same path.
        ctx.moveTo(x + radius, y);
        ctx.arcTo(x + width, y, x + width, y + height, radius);
        ctx.arcTo(x + width, y + height, x, y + height, radius);
        ctx.arcTo(x, y + height, x, y, radius);
        ctx.arcTo(x, y, x + width, y, radius);
        ctx.closePath();
    }

    private _createMaterial(): void {
        // Built and set up without the scene-wide searches and walks Babylon makes for a material
        // that nothing draws yet; see LabelBatch (issue #2762).
        const material = buildMaterial(
            this.scene,
            () => new StandardMaterial(`richTextMaterial_${this.id}`, this.scene),
        );
        this.material = material;
        setUpQuietly(material, () => {
            if (this.texture) {
                material.diffuseTexture = this.texture;
            }

            material.specularColor = new Color3(0, 0, 0);
            // A LABEL LEAVES THE STENCIL ALONE. A node's outline is a highlight layer, which paints
            // its blurred silhouette everywhere the stencil does not hold the outlined node's mark. A
            // label drawn over its node wrote the ordinary mark in its place, so the outline was
            // painted over the words in the outline's color: a centered label on an outlined node was
            // a black disc (issue #2323). With writes masked off, the node's mark stays under the label.
            material.stencil.enabled = true;
            material.stencil.mask = 0x00;
            // Only set emissiveColor if we're not using glow animation
            if (this.options.animation !== "glow") {
                // Lit by its emissive color alone, so a depth fade can scale the premultiplied
                // color with the alpha (see _setupDepthFading); at 1 it draws as before, since the
                // emissive white already saturated the light the diffuse color added.
                material.diffuseColor = new Color3(0, 0, 0);
                material.emissiveColor = new Color3(1, 1, 1);
            } else {
                // Start with a neutral emissive for glow animation
                material.emissiveColor = new Color3(0.65, 0.65, 0.65);
            }

            material.backFaceCulling = false;
            material.useAlphaFromDiffuseTexture = true;
            material.alphaMode = PREMULTIPLIED_ALPHA_MODE;
        });
    }

    /**
     * How tall one line of the label is in the scene: the style's `size`, in the units of a node's
     * size, or `fontSize / 48` when it names none.
     * @returns The height in world units.
     */
    /**
     * Break the label's lines where they run past its wrap width, at the spaces between words. The
     * width is in the scene, so it is turned into the canvas's pixels by one line's height in each.
     * A word longer than the width keeps a line of its own. With `maxLines`, the lines past it are
     * cut and the last one kept ends in an ellipsis (unless `maxLinesEllipsis` is false), with or
     * without a wrap width.
     * @param ctx - A canvas to measure on.
     */
    private wrapToWidth(ctx: CanvasRenderingContext2D): void {
        const { wrapWidth, maxLines, maxLinesEllipsis } = this.options;
        const first = this.parsedContent.find(hasWords);
        if ((wrapWidth === undefined && maxLines === undefined) || first === undefined) {
            return;
        }
        if (wrapWidth === undefined) {
            this.parsedContent = wrapLines(ctx, this.parsedContent, Infinity, { maxLines, maxLinesEllipsis });
            return;
        }

        // Without the outline, as `measureHeightInLines` measures one line.
        const { lineBox } = measureLine(ctx, first, {
            lineHeight: DEFAULT_LINE_HEIGHT,
            textOutline: false,
            textOutlineWidth: 0,
            runAlign: this.options.runAlign,
        });
        // One line's plane is `lineHeightInWorld` tall for a canvas of the line, its margins, its
        // panel's padding and its borders (see `_calculateDimensions`).
        const { marginTop, marginBottom, backgroundPadding, borders } = this.options;
        // a border centered on the panel's edge reaches half its outermost line past it
        const bordersPx =
            this.options.borderAlign === "center"
                ? (borders[0]?.width ?? 0) / 2
                : borders.reduce((sum, border) => sum + border.width + border.spacing, 0);
        const oneLinePx = lineBox + marginTop + marginBottom + 2 * backgroundPadding + 2 * bordersPx;
        const { letterSize, fontSize } = this.options;
        const widthPx =
            letterSize === undefined || letterSize <= 0
                ? (wrapWidth * oneLinePx) / this.lineHeightInWorld()
                : (wrapWidth * fontSize) / letterSize;
        const { wrapTrailingSpace, wrapSkipEndSpace, wrapUnkerned, wrapEllipsis, wrapAnywhere, wrapSpaceCount } =
            this.options;
        this.parsedContent = wrapLines(ctx, this.parsedContent, widthPx, {
            trailingSpace: wrapTrailingSpace === true,
            skipEndSpace: wrapSkipEndSpace === true,
            ellipsis: wrapEllipsis === true,
            anywhere: wrapAnywhere === true,
            spaceCount: wrapSpaceCount,
            unkerned: wrapUnkerned === true,
            maxLines,
            maxLinesEllipsis,
        });
    }

    /**
     * How tall one line of the label is drawn in the scene, in world units.
     * @returns The height.
     */
    public get worldLineHeight(): number {
        return this.lineHeightInWorld();
    }

    private lineHeightInWorld(): number {
        const { letterSize, fontSize } = this.options;
        if (letterSize !== undefined && letterSize > 0 && this.oneLinePx > 0) {
            // the letters are fontSize canvas pixels tall, so a line's canvas maps at that rate
            return (letterSize * this.oneLinePx) / fontSize;
        }
        return this.options.size ?? fontSize / 48;
    }

    /**
     * The plane's size in the scene: one line's height per line, and the canvas's aspect.
     * @returns Its width and height, in world units.
     */
    private planeSize(): { width: number; height: number } {
        const height = this.lineHeightInWorld() * this.heightInLines;
        return { width: (this.actualDimensions.width / this.actualDimensions.height) * height, height };
    }

    private _createMesh(): void {
        const { width: planeWidth, height: planeHeight } = this.planeSize();

        this.mesh = new LabelPlane(`richTextPlane_${this.id}`, this.scene);
        this.mesh.setSize(planeWidth, planeHeight);
        if (this.material !== null) {
            // An animated or depth-faded label draws its own plane from the start. Any other has nothing to draw it
            // with until its first upload says who draws it (drawInAtlas).
            this.mesh.ownMesh().material = this.material;
            this.mesh.layerMask = DEFAULT_LAYER_MASK;
        }
        const plane = this.mesh;
        planeLabels.set(plane, this);
        // Babylon's own pick tests meshes: a plane still taking the pointer once its maker has set the label up (a
        // node's own texts let it through, Node.passThrough) gets its mesh, as every plane had one.
        queueMicrotask(() => {
            if (plane.isPickable && !plane.isDisposed()) {
                plane.ownMesh();
            }
        });
        // A label with a close button is told apart from other labels by a click; see labelClose.
        // Every label plane is pickable, as Babylon makes it, so one without a button still
        // stops a click as it always has: a click on it reaches no node behind it. A node's own
        // texts let the pointer through instead (Node.passThrough).
        if (this.options.closeButton) {
            this.unmarkClose = markCloseLabel(this.mesh.ownMesh(), () => this.closeBounds);
        }

        // A plane switched off (its node hidden) is drawn nowhere, so the atlas lets it go, as it never takes one that
        // starts switched off; switched on again, the label is uploaded again, to the atlas or its own texture (#10689).
        this.mesh.onEnabledChanged = (enabled) => {
            if (!enabled) {
                this.leaveAtlas();
            } else if (this.parked && !this.uploadHeld) {
                // Made, painted and uploaded again: the atlas let it go when it was switched off.
                this._createTexture();
            } else if (this.texture instanceof LabelTexture && this.texture.shrunk && !this.uploadHeld) {
                this.upload(this.texture);
            }
        };

        this.mesh.billboardMode = this.billboard();
        // Turned in its own plane, which faces the camera: clockwise on screen is a negative turn about z.
        this.mesh.rotation.z = (-(this.options.rotation ?? 0) * Math.PI) / 180;
        // In 3D a label sorts by depth with the nodes and edges it belongs to unless its style sets
        // `onTop` (a tooltip always does). Either way it is drawn after the graph's glows; on top,
        // also with the depth buffer cleared, so nothing in the graph can cover it.
        // ponytail: group 0's translucent nodes are drawn before every label now, so one in front
        // of a label hides it rather than tinting it; stop translucent nodes writing depth if that shows.
        keepLabelDepth(this.scene, (this.scene.metadata as GraphSceneMetadata | null)?.twoD === true);
        this.mesh.renderingGroupId = this.options.onTop === true ? ON_TOP_RENDERING_GROUP : LABEL_RENDERING_GROUP;
    }

    /**
     * How far a label's offset and shift move it, right and down on screen: y is up in every frame here. The shift is
     * along the label's own turned axes, so a turned label turns about the point of its box the shift pins, as
     * Cytoscape desktop, Cytoscape.js and Pajek turn a label about its anchor (cx2-syn-mappings: a label pinned by its
     * left middle and turned 33.5 degrees hangs 7 px below its node's middle).
     * @param labelWidth - The label's width, in world units.
     * @param labelHeight - The label's height, in world units.
     * @param aligned - How far a `"words-in-target"` box moves its words along the label's own axis, in world units.
     * @returns The move, right and down.
     */
    private offsetAndShift(labelWidth: number, labelHeight: number, aligned = 0): { x: number; y: number } {
        const { offsetX = 0, offsetY = 0, shiftX = 0, shiftY = 0 } = this.options;
        const turn = ((this.options.rotation ?? 0) * Math.PI) / 180;
        let [sx0, sy0] = [shiftX * labelWidth + aligned, shiftY * labelHeight];
        if (this.options.shiftOf === "words" && (shiftX !== 0 || shiftY !== 0)) {
            // the words' own box is what moves: its middle off the plane's, and its size, not the margins round it
            const w = this.textBounds;
            sx0 = shiftX * (w.right - w.left) * labelWidth - ((w.left + w.right) / 2 - 0.5) * labelWidth;
            sy0 = shiftY * (w.bottom - w.top) * labelHeight - ((w.top + w.bottom) / 2 - 0.5) * labelHeight;
        }
        // the plane grows to hold a nudged run, and moves so the lines stay where they would be without it
        const { height } = this.actualDimensions;
        if (height > 0) {
            sy0 += (((this.textOver.bottom - this.textOver.top) / 2) * labelHeight) / height;
        }
        return {
            x: offsetX + sx0 * Math.cos(turn) - sy0 * Math.sin(turn),
            y: offsetY + sx0 * Math.sin(turn) + sy0 * Math.cos(turn),
        };
    }

    /**
     * The size a label beside its target is placed by. With `turnFirst`, a turned label is beside its target by the box
     * it is drawn in, not by its unturned words, so a label at a node's top right turned 90 degrees stands above the
     * corner, as yEd's corners model draws it (graphml-synthetic-nodes label-corners-ne); otherwise it is placed
     * unturned and turned about its pivot.
     * @param width - The label's width, in world units.
     * @param height - The label's height, in world units.
     * @returns The width and height it is placed by.
     */
    private besideSize(width: number, height: number): { width: number; height: number } {
        const turn = this.options.turnFirst === true ? ((this.options.rotation ?? 0) * Math.PI) / 180 : 0;
        const [cos, sin] = [Math.abs(Math.cos(turn)), Math.abs(Math.sin(turn))];
        return { width: width * cos + height * sin, height: width * sin + height * cos };
    }

    /**
     * Move a label placed beside its target by its whole box so that its words' own font box, not the box, is the
     * offset away from the target, when its `gapOf` is `"words"`: Cytoscape.js draws a top label's last line with
     * `textBaseline = "bottom"` at `y = node top - padding` (cytoscape.js 3.34.3 `recalculateNodeLabelProjection` and
     * `drawElementText`), so the bottom of its words, not of a box round them, sits on the node's outline.
     * ponytail: the per-frame screen fit (`sizeMode: "screen"`, `keepInView`) still places the whole box; move this
     * into labelScreenFit's placeBeside when a file label needs both.
     * @param at - The label's position, beside its target; changed in place.
     * @param position - Which side of the target.
     * @param size - The label's size, in world units.
     * @param size.width - Its width.
     * @param size.height - Its height.
     * @param stretch - The target's own scaling, which the label's gaps are divided by; null for none.
     */
    private gapToWords(
        at: Vector3,
        position: AttachPosition,
        size: { width: number; height: number },
        stretch: Vector3 | null,
    ): void {
        const side = Object.hasOwn(SIDES, position) ? SIDES[position as keyof typeof SIDES] : null;
        if (side === null || this.options.gapOf !== "words") {
            return;
        }

        const words = this.wordsBounds;
        const gapX = side.x < 0 ? 1 - words.right : words.left;
        const gapY = side.y > 0 ? 1 - words.bottom : words.top;
        at.x -= (side.x * gapX * size.width) / ((stretch?.x ?? 1) || 1);
        at.y -= (side.y * gapY * size.height) / ((stretch?.y ?? 1) || 1);
    }

    /**
     * Where a label beside its target goes when its offset moves it over the target (vis-network's font.vadjust, a
     * Cytoscape.js text margin into the node): in front of it, hung from the pivot a center label hangs from, since
     * beside, in the target's own frame, the target's mesh hides it.
     * @param target - The mesh the label is attached to.
     * @param newPos - Where the label is, beside the target.
     * @param bounds - The target's bounds.
     * @param bounds.min - Their lowest corner.
     * @param bounds.max - Their highest corner.
     * @param size - The label's size, in world units.
     * @param size.width - Its width.
     * @param size.height - Its height.
     * @returns Where the label goes: in front of the target when it is over it, else where it is.
     */
    private hungOverTarget(
        target: TransformNode,
        newPos: Vector3,
        bounds: { min: Vector3; max: Vector3 },
        size: { width: number; height: number },
    ): Vector3 {
        const mid = bounds.min.add(bounds.max).scaleInPlace(0.5);
        const overX = Math.abs(newPos.x - mid.x) < (size.width + bounds.max.x - bounds.min.x) / 2;
        const overY = Math.abs(newPos.y - mid.y) < (size.height + bounds.max.y - bounds.min.y) / 2;
        if (!overX || !overY) {
            return newPos;
        }

        this.parentTo(target, bounds);
        const hung = newPos.subtract(this.mesh?.pivot?.position ?? mid);
        hung.z = -Vector3.Distance(bounds.min, bounds.max) / 2;
        return hung;
    }

    /**
     * The box a label is placed against: a point target's own point (the label then hangs from no pivot), or a mesh
     * target's bounding box.
     * @param target - What the label is attached to.
     * @returns The box, or null when the target is neither, and the label stands at its own position.
     */
    private targetBounds(target: RichTextLabelOptions["attachTo"]): { min: Vector3; max: Vector3 } | null {
        if (target instanceof Vector3) {
            this.mesh?.dropPivot();
            return { min: target.clone(), max: target.clone() };
        }
        // a batched row's anchor is boxed as the mesh the row is drawn from
        const boxed = target instanceof LabelAnchor ? target.box() : target;
        if (boxed instanceof AbstractMesh) {
            // a turned node shape keeps its label beside its unturned box
            const own = labelBoxOf(boxed instanceof InstancedMesh ? boxed.sourceMesh : (boxed as Mesh));
            const { boundingBox } = boxed.getBoundingInfo();
            return this.ringBounds(own ?? { min: boundingBox.minimum, max: boundingBox.maximum });
        }
        return null;
    }

    /**
     * Point a label's pointer away from where it is placed, when its direction is "auto", and redraw it.
     * @param position - Where the label is placed against its target.
     */
    private aimPointerAway(position: AttachPosition): void {
        if (this.options.pointer && this.options.pointerDirection === "auto" && this.pointerInfo) {
            this.pointerInfo.direction = POINTER_AWAY_FROM[position] ?? "bottom";
            this._calculateDimensions();
            this._drawContent();
        }
    }

    private _attachToTarget(): void {
        const target = this.options.attachTo;
        const position = this.options.attachPosition;

        if (!this.mesh) {
            return;
        }

        const bounds = this.targetBounds(target);
        if (bounds === null || target === undefined) {
            this.mesh?.dropPivot();
            this.mesh.position = new Vector3(this.options.position.x, this.options.position.y, this.options.position.z);
            this.placementBounds = this._pointBounds(this.mesh.position);
            return;
        }

        this.spanTarget(target, bounds);

        // Measured before a pointer is re-aimed below, as it always has been.
        const labelHeight = this.lineHeightInWorld() * this.heightInLines;
        const labelWidth = (this.actualDimensions.width / this.actualDimensions.height) * labelHeight;

        this.aimPointerAway(position);

        const inside = Object.hasOwn(INSIDE, position) ? INSIDE[position as InsidePosition] : null;
        const inFront = (position === "center" || inside !== null) && !(target instanceof Vector3);
        const frontBounds = inFront ? bounds : null;
        this.onFace = this.onFlatFace(target, bounds, inside, position === "center");
        let newPos = target instanceof Vector3 ? target.clone() : this.parentTo(target, frontBounds);
        // A target drawn stretched (a group over its members' box) leaves its label the size the
        // label's style gives: the label undoes the stretch and its gaps are measured in it.
        const stretch = target instanceof Vector3 ? null : this.undoStretchOf(target);

        if (inFront) {
            placeInFront(newPos, bounds, stretch ?? Vector3.OneReadOnly, inside, {
                width: labelWidth,
                height: labelHeight,
                offset: this.options.attachOffset,
                keepSide: this.options.box === "words-at-side" || this.options.box === "target-width",
                onFace: this.onFace,
            });
            // What a screen fit places it beside: the bounds in the pivot's frame, whose origin is
            // the node's center; a label on its target's face is at the face, not a radius off it.
            const centre = bounds.min.add(bounds.max).scaleInPlace(0.5);
            this.placementBounds = {
                min: bounds.min.subtract(centre),
                max: bounds.max.subtract(centre),
                z: this.frontDepth(bounds, newPos),
            };
        } else {
            placeBeside(
                newPos,
                position,
                bounds,
                this.besideSize(labelWidth, labelHeight),
                this.options.attachOffset,
                stretch ?? undefined,
            );
            this.gapToWords(newPos, position, { width: labelWidth, height: labelHeight }, stretch);
            this.placementBounds = { min: bounds.min, max: bounds.max, z: newPos.z };
        }

        const aligned = this.alignInBand(this.bandAcross(target, bounds), labelWidth);
        const move = this.offsetAndShift(labelWidth, labelHeight, aligned);
        const moved = move.x !== 0 || move.y !== 0;
        if (moved) {
            // beside its target the label is in the target's own frame, whose stretch its gaps undo
            const undo = inFront ? null : stretch;
            newPos.x += move.x / ((undo?.x ?? 1) || 1);
            newPos.y -= move.y / ((undo?.y ?? 1) || 1);
        }

        if (moved && !inFront && target instanceof TransformNode && stretch === null) {
            newPos = this.hungOverTarget(target, newPos, bounds, { width: labelWidth, height: labelHeight });
        }

        this.mesh.position = newPos;
        this.originalPosition ??= newPos.clone();

        if (this.animator) {
            this.animator.updateOriginalPosition(newPos);
        }
    }

    /**
     * Keep the label clear of a ring drawn around what it is attached to -- a node's ring -- the
     * way it keeps clear of the target itself, and put it back beside the target when the ring
     * goes. The ring is the target's shape grown one band all round, as a halo is drawn.
     * @param scale - The halo's scale, or null for no ring.
     * @returns True when the label moved.
     */
    public setRing(scale: number | null): boolean {
        const next = scale !== null && scale > 1 ? scale : null;
        if (next === this.ring) {
            return false;
        }

        this.ring = next;
        this._attachToTarget();
        if (this.mesh) {
            // A selection keeps the list of what is drawn frozen, and a frozen list computes no world matrix: the plane
            // is placed here, and the atlas, which reads it, writes its instances again.
            this.mesh.computeWorldMatrix(true);
            if (this.inAtlas) {
                LabelAtlas.moved(this.scene);
            }
        }
        return true;
    }

    /**
     * How far a ring set by {@link RichTextLabel.setRing} reaches, over the target's largest
     * half-extent: 1 when there is no ring, so a radius times this is the reach either way.
     * @returns The ring's scale, or 1.
     */
    public get ringScale(): number {
        return this.ring ?? 1;
    }

    /**
     * The box a label is placed beside: the target's own, or the ring's around it when that is
     * larger.
     * @param bounds - The target's bounds.
     * @param bounds.min - Its lowest corner.
     * @param bounds.max - Its highest corner.
     * @returns The bounds to place beside.
     */
    private ringBounds(bounds: { min: Vector3; max: Vector3 }): { min: Vector3; max: Vector3 } {
        if (this.ring === null) {
            return bounds;
        }

        const centre = bounds.min.add(bounds.max).scaleInPlace(0.5);
        const half = bounds.max.subtract(bounds.min).scaleInPlace(0.5);
        const radius = Math.max(half.x, half.y, half.z) * this.ring;
        const reach = new Vector3(Math.max(half.x, radius), Math.max(half.y, radius), Math.max(half.z, radius));
        return { min: centre.subtract(reach), max: centre.add(reach) };
    }

    private _pointBounds(point: Vector3): PlacementBounds {
        return { min: point.clone(), max: point.clone(), z: point.z };
    }

    private _setupScreenFit(): void {
        const { mesh } = this;
        if (!mesh) {
            return;
        }

        const { options } = this;
        const size = (): ActualDimensions => this.actualDimensions;
        const lines = (): number => this.heightInLines;
        const lineHeight = (): number => this.lineHeightInWorld();
        const bounds = (): PlacementBounds => this.placementBounds ?? NO_BOUNDS;
        this.stopScreenFit = fitToScreen(this.scene, {
            mesh,
            get planeWidth() {
                return (size().width / size().height) * this.planeHeight;
            },
            get planeHeight() {
                return lineHeight() * lines();
            },
            // `fontSize` is `sizePx`, so one canvas unit is one CSS pixel and the letters are
            // `sizePx` CSS pixels tall.
            get screenHeight() {
                return options.sizeMode === "screen" ? size().height : undefined;
            },
            get keepInView() {
                return options.keepInView === true;
            },
            get bounds() {
                return bounds();
            },
            // A label with nothing to hang from sits exactly where it was put.
            get placement() {
                const at = options.attachPosition;
                // A label inside its target is fitted as a centered one.
                return options.attachTo && !Object.hasOwn(INSIDE, at) ? (at as LabelPlacement) : "center";
            },
            get offset() {
                return options.attachTo ? options.attachOffset : 0;
            },
        });
    }

    /**
     * Undo a target's stretch on the label, or reset an undo once the target is back at its own size.
     * @param target - The mesh the label belongs to.
     * @returns The target's stretch, or null when it is drawn at its own size.
     */
    private undoStretchOf(target: TransformNode): Vector3 | null {
        const scaled = target.scaling;
        const stretch = scaled.equals(Vector3.OneReadOnly) ? null : scaled;
        if (stretch !== null || this.undoesStretch) {
            const unstretched = this.mesh?.pivot ?? this.mesh;
            const by = stretch ?? Vector3.OneReadOnly;
            unstretched?.scaling.set(1 / (by.x || 1), 1 / (by.y || 1), 1 / (by.z || 1));
            this.undoesStretch = stretch !== null;
        }

        return stretch;
    }

    /**
     * Whether a label inside or centered on its target lies on the target's face: in a 3D view, on a target drawn
     * flat (a group's box behind its members, a flat shape), whose depth is a small part of its
     * width and height as drawn. Turned toward the camera and hung one bounding radius in front, as
     * a solid's label is, it floated far off the box in perspective (issue #2320); a centered label on a wide box hung
     * so far in front that framing put the orbit pivot ahead of the drawing, and a view that sizes nodes by their
     * depth from the pivot drew every box larger, over its neighbors (issue #10071). On the face it is drawn where the
     * box is, as the 2D view draws it.
     * @param target - What the label is attached to.
     * @param bounds - Its bounds, in its own frame.
     * @param bounds.min - Their lower corner.
     * @param bounds.max - Their upper corner.
     * @param inside - The side and end the label sits inside against, or null when it is not inside.
     * @param center - Whether the label sits at its target's center.
     * @returns True when it lies on the face.
     */
    private onFlatFace(
        target: RichTextLabelOptions["attachTo"],
        bounds: { min: Vector3; max: Vector3 },
        inside: { x: Side; y: Side } | null,
        center: boolean,
    ): boolean {
        if (
            (inside === null && !center) ||
            !(target instanceof TransformNode) ||
            (this.scene.metadata as GraphSceneMetadata | null)?.twoD === true
        ) {
            return false;
        }

        const { x, y, z } = bounds.max.subtract(bounds.min).multiplyInPlace(target.scaling);
        return z * FLAT_FACE_RATIO <= Math.min(x, y);
    }

    /**
     * How far in front of its target's center a label placed in front of it is, for a screen fit.
     * @param bounds - The target's bounds, in its own frame.
     * @param bounds.min - Their lower corner.
     * @param bounds.max - Their upper corner.
     * @param at - Where the label was placed.
     * @returns The depth: the label's own on its target's face, otherwise the bounds' radius.
     */
    private frontDepth(bounds: { min: Vector3; max: Vector3 }, at: Vector3): number {
        return this.onFace ? at.z : -Vector3.Distance(bounds.min, bounds.max) / 2;
    }

    /**
     * Parent the label to the mesh it is attached to.
     *
     * A "center" label sits in the middle of its node, which is inside the node's mesh, so the
     * mesh hid it. It hangs from a pivot at the node's center instead, and the pivot, not the
     * label, turns like the camera: in the pivot's frame the camera looks down +z, so a label placed
     * one bounding radius along -z is in front of the node from wherever it is seen, and it slides
     * onto the node's own line of sight (see labelEyeLine), so a centered label is drawn over the
     * node's center anywhere in the view. The pivot is the plane's (LabelPivot), not a scene node.
     * @param target - The mesh the label belongs to.
     * @param center - The mesh's bounds when the label sits at its center, otherwise null.
     * @returns The origin of the frame the label is now positioned in.
     */
    private parentTo(target: TransformNode, center: { min: Vector3; max: Vector3 } | null): Vector3 {
        const mesh = this.mesh as LabelPlane;
        if (center === null) {
            mesh.dropPivot();
            mesh.parent = target;
            mesh.billboardMode = this.billboard();
            return Vector3.Zero();
        }

        // The pivot and the slide are computed into the plane's own world matrix: no scene node of their own.
        const pivot = mesh.hangFromPivot();
        if (this.options.centerAtOrigin === true) {
            pivot.position.setAll(0);
        } else {
            center.min.addToRef(center.max, pivot.position);
            pivot.position.scaleInPlace(0.5);
        }
        pivot.billboardMode = this.onFace ? Mesh.BILLBOARDMODE_NONE : this.billboard();
        // a label lying on its target's face is not turned like the camera, so it needs no slide
        pivot.eyeLine = !this.onFace;
        mesh.parent = target;
        mesh.billboardMode = Mesh.BILLBOARDMODE_NONE;
        return Vector3.Zero();
    }

    /**
     * The billboard mode the label is drawn with. In the 2D view a label that faces the camera
     * keeps no upright of its own: it turns with the view, as the rest of the drawing does
     * (Graphviz's landscape turns its labels too).
     * @returns The mode.
     */
    private billboard(): number {
        const mode = this.options.billboardMode;
        return mode === Mesh.BILLBOARDMODE_ALL && (this.scene.metadata as GraphSceneMetadata | null)?.twoD === true
            ? Mesh.BILLBOARDMODE_X | Mesh.BILLBOARDMODE_Y
            : mode;
    }

    private _setupDepthFading(): void {
        const cameraAt = new Vector3();

        this.stopDepthFade = depthFadeFrames.join(this.scene, () => {
            // READ EVERY FRAME: switching between 2D and 3D swaps the active camera.
            const camera = this.scene.activeCamera;
            if (!camera || !this.mesh || !this.material) {
                return;
            }

            // WHERE THE CAMERA REALLY IS. The 3D camera is parented to a pivot, so its `position`
            // is an offset from that pivot -- (0, 0, -distance) however the graph is centered or
            // turned. Measuring from that faded labels as if the camera sat near the origin, and
            // orbiting changed nothing. The world matrix carries the pivot.
            camera.getWorldMatrix().getTranslationToRef(cameraAt);

            // THE ABSOLUTE POSITION, NOT THE LOCAL ONE. A label's plane is PARENTED to the node
            // it belongs to, so `mesh.position` is its offset from that node -- the same small
            // vector on every label in the graph. Measuring the camera against that measured the
            // camera against the origin, so every label in the scene faded by exactly the same
            // amount however near or far its node was, which is the one thing depth fading is
            // for. Read back in a story: twenty labels, twenty identical alphas.
            const distance = Vector3.Distance(cameraAt, this.mesh.getAbsolutePosition());

            let fadeFactor: number;
            if (distance < this.options.depthFadeNear) {
                fadeFactor = 1;
            } else if (distance > this.options.depthFadeFar) {
                fadeFactor = 0;
            } else {
                const fadeRange = this.options.depthFadeFar - this.options.depthFadeNear;
                fadeFactor = 1 - (distance - this.options.depthFadeNear) / fadeRange;
            }

            // The texture's colors are premultiplied (PREMULTIPLIED_ALPHA_MODE), so the color
            // fades with the alpha; fading the alpha alone would let the background through
            // while the words kept their full color, which brightens instead of fading.
            this.material.alpha = fadeFactor;
            if (this.options.animation !== "glow") {
                this.material.emissiveColor.set(fadeFactor, fadeFactor, fadeFactor);
            }
        });
    }

    /**
     * Sets the label text and redraws the label
     * @param text - The new text content
     */
    public setText(text: string): void {
        this.options.text = this.options.smartOverflow
            ? BadgeStyleManager.overflowText(
                  text,
                  this.options.maxNumber,
                  this.options.overflowSuffix,
                  this.options.overflowMode,
              )
            : text;

        this._parseRichText();
        this._calculateDimensions();
        this._drawContent();
    }

    /**
     * Sets the progress bar value
     * @param value - Progress value between 0 and 1
     */
    public setProgress(value: number): void {
        this._progressValue = Math.max(0, Math.min(1, value));
        this._drawContent();
    }

    /**
     * Place the label against its target again, after the target changed size or stretch.
     */
    public reattach(): void {
        this._attachToTarget();
    }

    /**
     * Say the label now hangs from another mesh standing at the same place, whose parts were
     * already moved onto it, so nothing is placed again. A label attached elsewhere is left alone.
     * @param from - The mesh it was attached to.
     * @param to - The mesh that replaced it.
     * @internal
     */
    public retarget(from: TransformNode, to: AbstractMesh | LabelAnchor): void {
        if (this.options.attachTo === from) {
            this.options.attachTo = to;
        }
    }

    /**
     * Say how wide the band a `"target-width"` or `"words-in-target"` box is measured against is when the label hangs
     * from a point, in its own line heights: an edge's texts take `EDGE_TEXT_BAND_LINES`. Read on the next
     * {@link attachTo}; undefined keeps the box round the words.
     * @param lines - The width in line heights, or undefined.
     */
    public spanAcross(lines: number | undefined): void {
        this.spanLines = lines;
    }

    /**
     * Hang the label from a mesh or a point, on one side of it and this far off.
     * @param target - The mesh or point.
     * @param position - Which side.
     * @param offset - How far off, in world units.
     */
    public attachTo(
        target: AbstractMesh | LabelAnchor | Vector3,
        position: AttachPosition = "top",
        offset = 0.5,
    ): void {
        this.options.attachTo = target;
        this.options.attachPosition = position;
        this.options.attachOffset = offset;

        if (this.mesh?.parent && this.mesh.parent !== target) {
            this.mesh.parent = null;
        }

        this._attachToTarget();
    }

    /**
     * Starts the label animation (if configured)
     */
    public startAnimation(): void {
        if (this.animationStarted || !this.mesh) {
            return;
        }

        this.animationStarted = true;

        // No animator (animation: "none"): nothing to start. `isVisible` is deliberately left
        // alone: it is LabelDeclutter's switch, and this runs on the layout settling, or on the
        // first frame that finds it at rest -- after the declutter pass on some loads and before it on others --
        // with nothing that makes the pass run again, so showing the label here re-drew labels
        // the pass had hidden, on some loads only.
        if (!this.animator) {
            if (this.texture) {
                this.texture.hasAlpha = true;
            }

            return;
        }

        // An animated label made its material with its texture (_create).
        if (!this.material) {
            return;
        }

        // For fill animation, only redraw if progress bar is enabled
        const progressCallback = this.options._progressBar
            ? (value: number) => {
                  this._progressValue = value;
                  this._updateProgressBarOnly();
              }
            : undefined;

        this.animator.setupAnimation(this.mesh, this.material, progressCallback);
    }

    /**
     * Disposes the label and cleans up all resources
     */
    public dispose(): void {
        // Clean up scene callback first
        this.stopDepthFade?.();
        this.stopDepthFade = null;
        this.stopMinScreenSize?.();
        this.stopMinScreenSize = null;
        this.stopScreenFit?.();
        this.stopScreenFit = null;
        this.unmarkClose?.();
        sceneLabels.get(this.scene)?.delete(this);

        if (this.animator) {
            this.animator.dispose();
        }

        // A repaint that disposes many labels releases them all at once when it ends; see
        // LabelBatch (issue #2762).
        if (this.glyphEntry !== null) {
            GlyphLabels.remove(this.scene, this.glyphEntry);
            this.glyphEntry = null;
        }
        this.leaveAtlas();

        const plane = this.mesh;
        if (deferLabelRelease({ mesh: plane?.drawn ?? null, material: this.material, texture: this.texture })) {
            // Its own mesh goes with the batch; the plane, a scene node, leaves its scene's list in one step.
            plane?.dispose(true);
            return;
        }

        if (plane) {
            plane.dispose();
        }

        if (this.material) {
            this.material.dispose();
        }

        if (this.texture) {
            this.texture.dispose();
        }
    }

    /**
     * How tall the letters are drawn on screen, in pixels: the font's size on the label's own
     * canvas, times the scene size of one canvas pixel, times the screen pixels of one scene unit
     * where the label is.
     * @param camera - The camera the frame is drawn from.
     * @returns The height, or 0 when the label has no plane or sits behind the camera.
     */
    public screenFontPx(camera: Camera): number {
        const { mesh } = this;
        if (!mesh || this.actualDimensions.height <= 0) {
            return 0;
        }

        // A label drawn from the atlas is read from the atlas's matrix without the camera's turn, kept up to date as
        // of now: computing its camera-facing world matrix was about 3 microseconds a label, and a walk of the texture
        // sweep after a camera move checks every label (issue #11659). Nothing else computes that plane's matrix.
        const unturned = this.inAtlas ? LabelAtlas.unturnedOf(this.scene, mesh) : null;
        if (unturned !== null) {
            unturnedAt.set(unturned[9], unturned[10], unturned[11]);
            return this.fontPxAt(camera, Math.hypot(unturned[3], unturned[4], unturned[5]), unturnedAt);
        }
        const at = mesh.getAbsolutePosition();
        return this.fontPxAt(camera, Math.abs(mesh.absoluteScaling.y), at);
    }

    /**
     * How tall the letters are drawn on screen, in pixels, with the plane at a place and world scale.
     * @param camera - The camera the frame is drawn from.
     * @param scaleY - The plane's world scale up the screen.
     * @param at - Where the plane is.
     * @returns The height, or 0 when the label has no plane or sits behind the camera.
     */
    private fontPxAt(camera: Camera, scaleY: number, at: Vector3): number {
        const { mesh } = this;
        if (!mesh || this.actualDimensions.height <= 0) {
            return 0;
        }

        const planeHeight = mesh.height * scaleY;
        const perPixel = planeHeight / this.actualDimensions.height;
        return this.options.fontSize * perPixel * pixelsPerUnit(camera, at);
    }

    /**
     * Whether the label's style hides it at its current size on screen: its letters drawn smaller
     * than `minScreenSize` pixels, or the mesh it is attached to drawn smaller across than
     * `minNodeScreenSize` pixels.
     * @param camera - The camera the frame is drawn from.
     * @returns True when either is too small.
     */
    public tooSmall(camera: Camera): boolean {
        const min = this.options.minScreenSize ?? 0;
        if (min > 0 && this.screenFontPx(camera) < min) {
            return true;
        }

        const minTarget = this.options.minNodeScreenSize ?? 0;
        const target = this.options.attachTo;
        if (minTarget <= 0) {
            return false;
        }

        if (target instanceof LabelAnchor) {
            // the row's source box, at the anchor's place and scale
            const { extendSize } = target.box().getBoundingInfo().boundingBox;
            const scale = target.absoluteScaling;
            const across = 2 * Math.min(Math.abs(extendSize.x * scale.x), Math.abs(extendSize.y * scale.y));
            return across * pixelsPerUnit(camera, target.getAbsolutePosition()) < minTarget;
        }

        if (!(target instanceof AbstractMesh)) {
            return false;
        }

        // A hidden anchor is not in the frame's walk (`drawOnlyEnabledMeshes`): its world box is brought up to date here.
        target.computeWorldMatrix();
        const { extendSizeWorld, centerWorld } = target.getBoundingInfo().boundingBox;
        const across = 2 * Math.min(extendSizeWorld.x, extendSizeWorld.y);
        return across * pixelsPerUnit(camera, centerWorld) < minTarget;
    }

    /**
     * What the label's style asks of the label declutter (`LabelStyle.declutter`), if anything.
     * @returns The order its labels are kept in, or undefined.
     */
    public get declutterOrder(): "degree" | "size" | undefined {
        return this.options.declutter;
    }

    /**
     * Whether the label's style puts it on what it is attached to: at its center or inside it, not beside it.
     * @returns True for a `"center"` or `"inside-*"` label attached to a mesh.
     */
    public get onTarget(): boolean {
        const at = this.options.attachPosition;
        return (
            this.options.attachTo !== undefined &&
            !(this.options.attachTo instanceof Vector3) &&
            (at === "center" || Object.hasOwn(INSIDE, at))
        );
    }

    /**
     * Gets the label's mesh
     * @returns The Babylon.js mesh or null if not created
     */
    public get labelMesh(): LabelPlane | null {
        return this.mesh;
    }

    /**
     * The runs of text the label draws, one list per line, each with the style it is drawn in:
     * what the markup in its text came to, or the text whole when it is plain text.
     * @returns The runs.
     */
    public get textRuns(): readonly (readonly TextSegment[])[] {
        return this.parsedContent;
    }

    /**
     * Where the words sit on the label's plane, without its margins, padding, borders or pointer.
     *
     * Each edge is a fraction of the plane: `left`/`right` across it from its left edge, and
     * `top`/`bottom` down it from its top edge, so a label whose words fill it reads
     * `{ left: 0, right: 1, top: 0, bottom: 1 }`. Two labels whose planes overlap only in their
     * padding do not draw over each other's words; this is what tells them apart.
     * @returns The words' rectangle as fractions of the plane.
     */
    public get textBounds(): { left: number; right: number; top: number; bottom: number } {
        const { width, height } = this.actualDimensions;
        if (width <= 0 || height <= 0) {
            return { left: 0, right: 1, top: 0, bottom: 1 };
        }

        // The same arithmetic RichTextRenderer.drawText lays the widest line out with.
        const pad = this.options.backgroundPadding;
        const areaX = this.contentArea.x + this.options.marginLeft + pad + this.panelEnds;
        const areaWidth =
            this.contentArea.width - this.options.marginLeft - this.options.marginRight - pad * 2 - this.panelEnds * 2;
        let x = areaX + (areaWidth - this.textSize.width) / 2;
        if (this.options.textAlign === "left") {
            x = areaX;
        } else if (this.options.textAlign === "right") {
            x = areaX + areaWidth - this.textSize.width;
        }

        const y = this.contentArea.y + this.options.marginTop + pad;

        return {
            left: x / width,
            right: (x + this.textSize.width) / width,
            top: y / height,
            bottom: (y + this.textSize.height) / height,
        };
    }

    /**
     * What the label draws on its plane, as {@link textBounds} measures: its words, grown by their
     * outline, and the panel behind them when it has one. Two labels whose words are apart but
     * whose panels meet still draw over each other, so the declutter keeps these apart (#9275).
     * @returns The drawn rectangle as fractions of the plane.
     */
    public get drawnBounds(): { left: number; right: number; top: number; bottom: number } {
        const words = this.textBounds;
        const { width, height } = this.actualDimensions;
        const reach = this.options.textOutline ? this.options.textOutlineWidth : 0;
        const box = {
            left: words.left - reach / Math.max(width, 1),
            right: words.right + reach / Math.max(width, 1),
            top: words.top - reach / Math.max(height, 1),
            bottom: words.bottom + reach / Math.max(height, 1),
        };
        const { panel } = this;
        if (panel === undefined) {
            return box;
        }

        return {
            left: Math.min(box.left, panel.left),
            right: Math.max(box.right, panel.right),
            top: Math.min(box.top, panel.top),
            bottom: Math.max(box.bottom, panel.bottom),
        };
    }

    /**
     * The panel behind the words: its color, and its rectangle and corner radius as fractions of
     * the plane, as {@link textBounds} measures. A panel filled with a gradient also has the
     * gradient, its line or circle as fractions of the plane (x and a radius by its width, y by its
     * height), and `color` is its first color. Undefined for no panel or a transparent one.
     * @returns The panel, or undefined.
     */
    public get panel():
        | {
              color: string;
              left: number;
              right: number;
              top: number;
              bottom: number;
              radius: number;
              gradient?: PanelGradient;
          }
        | undefined {
        const bg: unknown = this.options.backgroundColor;
        const { width, height } = this.actualDimensions;
        const gradient = this._panelGradient();
        const solid = typeof bg === "string" && bg !== "" && bg !== "transparent";
        if ((!solid && gradient === undefined) || width <= 0 || height <= 0) {
            return undefined;
        }
        const { x, y, width: w, height: h } = this.contentArea;
        const box = {
            left: x / width,
            right: (x + w) / width,
            top: y / height,
            bottom: (y + h) / height,
            radius: this.options.cornerRadius / width,
        };
        if (gradient === undefined) {
            return { color: bg as string, ...box };
        }
        const shape: PanelGradientShape =
            gradient.kind === "linear"
                ? {
                      kind: "linear",
                      x1: gradient.x1 / width,
                      y1: gradient.y1 / height,
                      x2: gradient.x2 / width,
                      y2: gradient.y2 / height,
                  }
                : { kind: "radial", cx: gradient.cx / width, cy: gradient.cy / height, r: gradient.r / width };
        return { color: gradient.colors[0] ?? "transparent", ...box, gradient: { ...gradient, ...shape } };
    }

    /**
     * Where the label's words' own font box is on its plane: {@link textBounds} without the room above the first line's
     * font box and below the last line's.
     * @returns The box, as fractions of the plane's width and height from its top left corner.
     */
    public get wordsBounds(): { left: number; right: number; top: number; bottom: number } {
        const box = this.textBounds;
        const { height } = this.actualDimensions;
        if (height <= 0) {
            return box;
        }

        return {
            ...box,
            top: box.top + this.textLead.top / height,
            bottom: box.bottom - this.textLead.bottom / height,
        };
    }

    /**
     * The label's font size times its line count, as a fraction of the plane's height: how tall Cytoscape.js bounds
     * its words, where {@link textBounds} gives the line boxes they are drawn in.
     * @returns The fraction.
     */
    public get emHeight(): number {
        const { height } = this.actualDimensions;
        return height > 0 ? (this.options.fontSize * Math.max(1, this.parsedContent.length)) / height : 0;
    }

    /**
     * One pixel of the label's font as a fraction of the plane's height, in the units {@link emHeight} measures.
     * @returns The fraction.
     */
    public get pixelHeight(): number {
        const { height } = this.actualDimensions;
        return height > 0 ? 1 / height : 0;
    }

    /**
     * Where a click reaches the label's close button, as fractions of the plane (as
     * {@link textBounds} measures), or undefined when the label has none.
     * @returns The hit area.
     */
    public get closeBounds(): { left: number; right: number; top: number; bottom: number } | undefined {
        return this.options.closeButton ? closeHitFractions(this.closeGlyph(), this.actualDimensions) : undefined;
    }

    /**
     * The close button's box on the label's canvas.
     * @returns The box.
     */
    private closeGlyph(): ReturnType<typeof closeGlyphRect> {
        return closeGlyphRect(
            this.contentArea,
            this.options.fontSize,
            this.options.backgroundPadding,
            Math.max(0, this.options.cornerRadius - this.totalBorderWidth),
        );
    }

    /**
     * Gets the label's unique identifier
     * @returns The label ID
     */
    public get labelId(): string {
        return this.id;
    }
}
