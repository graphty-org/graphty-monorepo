/**
 * @file The channels a style layer can paint, and the value each one accepts.
 *
 * A channel is one property of one drawn thing: the color of a node, the width of an edge, the
 * pattern a line is drawn with. A layer writes channels and nothing else, which is what makes a
 * layer data rather than code.
 *
 * THE SET IS CLOSED, and closing it is the point. There is no escape hatch, so a name that is
 * not in {@link CHANNELS} is unreachable by any means: a registered scale maps a value onto a
 * channel that already exists and cannot invent one. A channel that is missing is a missing API,
 * added in a minor with an entry in this table; it is never a reason to reopen an evaluator that
 * builds JavaScript out of a string.
 *
 * THE SET IS CLOSED OVER WHAT THE ELEMENT CAN DRAW, which is a stronger claim and the reason
 * every entry below names the field of the parsed style it lands on. Several entries narrow that
 * claim, and every one of them says so in `caveat` rather than pretending:
 *
 * - `edge.curvature` is a switch, not an amount. The edge renderer offsets its control points by
 *   a fixed fraction of the edge length, so "curve this edge" is the only thing it can be told.
 * - `edge.patternCount` counts the elements of a PATTERNED line. A solid line has none to count,
 *   and zigzag and sinewave ignore it because they always tile the whole edge.
 * - The four arrow caption channels draw words at ONE END of an edge, hanging from the cap
 *   there. An end with no cap carries no caption, and the words are what switch one on.
 * - The node and edge tooltip channels draw on HOVER and only on hover, so a graph at rest
 *   carries none however many layers write one. An edge's tooltip is drawn where the pointer
 *   met the line.
 *
 * WHAT A CAVEAT IS NOT. It is not a place to record that a capability has no channel at all. A
 * caveat says what the renderer can and cannot draw; a style field that IS declared and that no
 * channel reaches belongs in the reachability waiver list, `src/catalog/unreachable.ts`, where a
 * test can see it rather than only a reader. `node.glow` used to carry a note about the glow's
 * strength having no channel, and the strength has one now.
 *
 * The enumerated channels take their values from the element's own schemas -- the node shape
 * list, the line pattern list, the arrow list -- read out of the Zod enums rather than retyped.
 * A list retyped here would drift from the renderer the first time a shape is added, which is
 * the exact failure the node shape enum's own comment records.
 *
 * A COLOR VALUE CARRIES ITS NUMBERS. {@link ColorValue} is an `Rgba` with the authored hex
 * string alongside it, because a repaint that parses a hex string once per element is paying for
 * a conversion the encoding already did. Authoring still accepts any color the element
 * understands: {@link toColorValue} is where a string becomes numbers, once.
 *
 * Nothing here reaches Babylon.js, Lit or the DOM.
 */

import type { ChartData, PieData, RecordData, StripeData } from "../../catalog/data-lists";
import { leavingLook } from "../../catalog/label-looks";
import {
    LABEL_CAP,
    type LabelDeclutterOrder,
    type LabelEntry,
    type LabelLocation,
    type LabelTextAlign,
    MAIN_LABEL_ID,
} from "../../catalog/label-style";
import { projectShaderDescriptor } from "../../catalog/shaderRegistry";
import { isExclusivePlace, type ShaderPlace, type ShaderUse } from "../../catalog/shaders";
import type {
    Binding,
    Channel,
    EdgeLinePattern,
    LabelFieldAddress,
    LabelStyle,
    ListItemAddress,
    Rgba,
    ShaderParamAddress,
} from "../../catalog/types";
import { colorToHex } from "../../config/common";
import {
    defaultEdgeStyle,
    EdgeArrowTypes,
    EdgeLineTypes,
    EdgeOutlineTypes,
    type EdgeStyleConfig,
} from "../../config/EdgeStyle";
import { DEFAULT_SELECTION_STYLE } from "../../config/GraphStyle";
import {
    defaultNodeStyle,
    NodeBorderPositions,
    NodeBorderStyles,
    NodeLabelFits,
    NodeMeshDetails,
    NodeModelCenters,
    NodeModelFits,
    NodeModelUpAxes,
    NodeShapes,
    NodeSizeModes,
    NodeSizeSpaces,
    type NodeStyleConfig,
} from "../../config/NodeStyle";
import { OKABE_ITO_COLORS } from "../../config/palettes/categorical";
import { EDGE_CONSTANTS } from "../../constants/meshConstants";
import {
    FILE_STYLE_ARROWS,
    FILE_STYLE_CHANNELS,
    FILE_STYLE_LINE_PATTERNS,
    FILE_STYLE_NODE_SHAPES,
    FILE_STYLE_SIZE_MODES,
} from "../../features/fileStyles";
import { isFlatShape, isRoundCornerShape, isRoundRectangle } from "../../meshes/shapeOutlines";
import { isAssetId } from "../assets/assetId";
import { createCarriedLooks, withLabelLook } from "./carried";

// ---------------------------------------------------------------------------------------------
// Color: one string parse, kept
// ---------------------------------------------------------------------------------------------

/**
 * A color on its way to the screen: the numbers a repaint reads, and the string a person wrote
 * or an export writes.
 *
 * It is an `Rgba`, so it is a {@link Channel} value like any other, and the `hex` beside it is
 * never re-derived. Components are 0-255 and `a` is 0-1.
 */
export interface ColorValue extends Rgba {
    /** The same color as `#rrggbb`, or `#rrggbbaa` when it is not fully opaque. */
    readonly hex: string;
}

/** Three, four, six or eight hex digits, with or without the leading hash. */
const HEX_PATTERN = /^#?(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i;

/**
 * Round a channel to a whole number inside 0-255.
 * @param value - The channel as it arrived, which may be fractional or out of range.
 * @returns The channel as a byte.
 */
function toByte(value: number): number {
    if (!Number.isFinite(value)) {
        return 0;
    }

    return Math.max(0, Math.min(255, Math.round(value)));
}

/**
 * Write one byte as two hex digits.
 * @param value - A whole number in 0-255.
 * @returns The two digits, zero-padded.
 */
function hexDigits(value: number): string {
    return value.toString(16).padStart(2, "0");
}

/**
 * Split a hex color into its four components.
 *
 * Three- and four-digit shorthand is doubled the way CSS doubles it, so `#f0c` is `#ff00cc`.
 * @param text - The hex color, with or without the leading hash.
 * @returns The four components, alpha 0-1, or null when the text is not a hex color.
 */
function parseHex(text: string): Rgba | null {
    if (!HEX_PATTERN.test(text)) {
        return null;
    }

    const digits = text.startsWith("#") ? text.slice(1) : text;
    const short = digits.length <= 4;
    const pair = (index: number): number => {
        const slice = short ? digits[index].repeat(2) : digits.slice(index * 2, index * 2 + 2);

        return Number.parseInt(slice, 16);
    };
    const hasAlpha = digits.length === 4 || digits.length === 8;

    return {
        r: pair(0),
        g: pair(1),
        b: pair(2),
        a: hasAlpha ? pair(3) / 255 : 1,
    };
}

/**
 * Whether a value a repaint resolved for a channel is one of the colors it carries.
 *
 * ONE GUARD, BECAUSE TWO DISAGREED. A color reaches a renderer as a {@link ColorValue} object
 * rather than as a string, and every reader of a resolved style has to recognize one. Both the
 * style painter and the mesh-key interner had to; only the painter did, so a color that keys a
 * source mesh was folded into that key as "nothing painted this" and two edges whose arrow caps
 * differed only in color shared one cap. See `pushMeshValue` in `./repaint`.
 * @param value - The value the repaint resolved, out of a column or a resolved style.
 * @returns The color, or null when the value is not one.
 */
export function asColorValue(value: unknown): ColorValue | null {
    if (typeof value !== "object" || value === null || !("hex" in value) || typeof value.hex !== "string") {
        return null;
    }

    return value as ColorValue;
}

/**
 * Turn anything the element accepts as a color into the form a repaint reads.
 *
 * TOTAL, deliberately. It is called from the encoding path that runs once per element, which has
 * no try/catch of its own: a color it cannot read answers null, and the caller leaves the
 * element unpainted. It never throws, so one unreadable value cannot cost every later element
 * its style.
 *
 * A hex color is read here. Anything else -- a CSS name, `rgb(...)`, `hsl(...)` -- goes through
 * the element's one color normalizer so that a channel accepts exactly what the rest of the
 * element's styles accept, and no second color dialect appears.
 * @param value - A hex color, any CSS color the element understands, or components already
 *   parsed. An `a` outside 0-1 is clamped, and components are rounded into 0-255.
 * @returns The color with its numbers and its hex string, or null when the value is not a
 *   color at all.
 */
export function toColorValue(value: string | Rgba | null | undefined): ColorValue | null {
    if (value === null || value === undefined) {
        return null;
    }

    if (typeof value === "object") {
        return fromComponents(value);
    }

    const direct = parseHex(value);
    if (direct !== null) {
        return fromComponents(direct);
    }

    const normalised = colorToHex(value);

    return normalised === undefined ? null : toColorValue(normalised);
}

/**
 * Build the carried form from four components.
 * @param rgba - The components, in any state a caller might hand over.
 * @returns The color, clamped, rounded and with its hex string worked out once.
 */
function fromComponents(rgba: Rgba): ColorValue {
    const r = toByte(rgba.r);
    const g = toByte(rgba.g);
    const b = toByte(rgba.b);
    const a = Number.isFinite(rgba.a) ? Math.max(0, Math.min(1, rgba.a)) : 1;
    const base = `#${hexDigits(r)}${hexDigits(g)}${hexDigits(b)}`;

    return { r, g, b, a, hex: a === 1 ? base : `${base}${hexDigits(Math.round(a * 255))}` };
}

// ---------------------------------------------------------------------------------------------
// The enumerated values, read out of the element's own schemas
// ---------------------------------------------------------------------------------------------

/** What a group's `paddingRatio` is a fraction of. */
type GroupPaddingOfValue = NonNullable<NonNullable<NodeStyleConfig["group"]>["paddingOf"]>;

/** A node shape the element can build a mesh for. */
export type NodeShapeValue = NonNullable<NonNullable<NodeStyleConfig["shape"]>["type"]>;

/**
 * A line pattern the edge renderer can draw.
 *
 * These are the nine the renderer ships. The catalog's `EdgeLinePattern` is now this same type
 * rather than a second list beside it: it used to name nine patterns of which seven had never had
 * a mesh, while omitting seven that did, so a consumer who wrote a value the published type
 * accepted got a layer the element refused.
 */
export type EdgeLineValue = EdgeLinePattern;

/**
 * A pattern an edge's outline band can be drawn in (`line.outline.type`).
 * @experimental file-styles
 */
type EdgeOutlineValue = NonNullable<NonNullable<NonNullable<EdgeStyleConfig["line"]>["outline"]>["type"]>;

/** An arrow the edge renderer can draw at either end. */
export type ArrowValue = NonNullable<NonNullable<EdgeStyleConfig["arrowHead"]>["type"]>;

/**
 * How heavy a label's letters are, as the `labelWeight` channels take it: `normal` (CSS 400), `bold` (CSS 700) or
 * another CSS numeric weight, `100` (thin) to `900` (black).
 */
type LabelWeightValue = "normal" | "bold" | "100" | "200" | "300" | "500" | "600" | "800" | "900";

/** Where a label's runs of different sizes meet on a line (`labelRunAlign`). */
type LabelRunAlignValue = "baseline" | "hanging" | "middle";

/** What one line of a label is as tall as (`labelLineBox`). */
type LabelLineBoxValue = "font" | "size" | "glyphs";

/** Where the line round a label's panel is drawn against the panel's edge (`labelBorderAlign`). */
type LabelBorderAlignValue = "outside" | "center";

/** How the line round a label's panel is drawn (`labelBorderStyle`). */
type LabelBorderStyleValue = "solid" | "double";

/** The shape of the panel behind a label's words (`labelBackgroundShape`). */
type LabelBackgroundShapeValue = "rectangle" | "circle";

/**
 * What a label's shifts are fractions of (`labelShiftOf`), or what a label outside its node is placed against it by
 * (`labelGapOf`): its whole box, or its words alone.
 */
type LabelShiftOfValue = "box" | "words";

/**
 * What a label's box is sized to (`labelBox`): its words, its words held at a side, its target's width, or its words
 * moved inside its target's width by the alignment.
 */
type LabelBoxValue = "words" | "words-at-side" | "target-width" | "words-in-target";

/** How a node's size is read: as a multiplier of the shape's own geometry, or as its largest extent. */
type NodeSizeModeValue = NonNullable<NonNullable<NodeStyleConfig["shape"]>["sizeMode"]>;

/** Every node size mode, in schema order. */
const NODE_SIZE_MODE_VALUES: readonly NodeSizeModeValue[] = NodeSizeModes.options;

/** How a node's drawn size follows the camera: with the scene, at the orbit pivot's depth, or held on screen. */
type NodeSizeSpaceValue = NonNullable<NonNullable<NodeStyleConfig["shape"]>["sizeSpace"]>;

/** Every node size space, in schema order. */
const NODE_SIZE_SPACE_VALUES: readonly NodeSizeSpaceValue[] = NodeSizeSpaces.options;

/**
 * How finely a round node shape is drawn (`node.meshDetail`): "full", "low", or a segment count.
 * @since 3.36.0
 */
type NodeMeshDetailValue = NonNullable<NonNullable<NodeStyleConfig["shape"]>["detail"]>;

/** How a node grows to hold its label: its padded label box inside its outline, or as its bounds. */
type NodeLabelFitValue = NonNullable<NonNullable<NodeStyleConfig["shape"]>["labelFit"]>;

/** How an edge's gradient runs (`edge.gradientKind`): along the line, out from its middle, or none. */
/** How a node's image is sized against the node. */
type NodeImageFitValue = NonNullable<NonNullable<NodeStyleConfig["image"]>["fit"]>;
/** Whether and which way a node's image is tiled. */
type NodeImageRepeatValue = NonNullable<NonNullable<NodeStyleConfig["image"]>["repeat"]>;

/** How an image drawn at a size of its own fills a side left unset (`node.imageAutoSize`). */
type NodeImageAutoSizeValue = NonNullable<NonNullable<NodeStyleConfig["image"]>["autoSize"]>;
/** Whether a node's image is kept inside the node's outline. */
type NodeImageClipValue = NonNullable<NonNullable<NodeStyleConfig["image"]>["clip"]>;
/** Which way a node's stripes follow one another. */
type NodeStripeDirectionValue = NonNullable<NonNullable<NodeStyleConfig["stripes"]>["direction"]>;
/** Whether a node's chart is drawn over its shape or in place of it (`node.chartPlace`). */
type NodeChartPlaceValue = NonNullable<NonNullable<NodeStyleConfig["chart"]>["place"]>;

/** What a node's chart draws (`node.chartKind`). */
type NodeChartKindValue = NonNullable<NonNullable<NodeStyleConfig["chart"]>["kind"]>;
/** How a curved edge is drawn through its bends (`edge.bendCurve`): corners rounded, or through the midpoints. */
type EdgeBendCurveValue = NonNullable<NonNullable<EdgeStyleConfig["line"]>["bendCurve"]>;
/** What unit an edge's support lengths and forces are in (`edge.supportScale`). */
type EdgeSupportScaleValue = NonNullable<NonNullable<EdgeStyleConfig["line"]>["supportScale"]>;
/** The force law an edge's support point settles under (`edge.supportModel`). */
type EdgeSupportModelValue = NonNullable<NonNullable<EdgeStyleConfig["line"]>["supportModel"]>;

/** Which end node's painted color an edge's line is drawn in (`edge.colorFrom`). */
type EdgeColorFromValue = NonNullable<NonNullable<EdgeStyleConfig["line"]>["colorFrom"]>;
/** A value of `edge.route`: the path a line takes between its nodes. */
type EdgeRouteValue = NonNullable<NonNullable<EdgeStyleConfig["line"]>["route"]>;
type EdgeGradientKindValue = NonNullable<NonNullable<NonNullable<EdgeStyleConfig["line"]>["gradient"]>["kind"]>;
/** How a node's gradient fill runs (`node.gradientKind`): straight across it, or out from its middle. */
type NodeGradientKindValue = "linear" | "radial";
/** The axis that points up in a model's file, as `node.modelSourceUp` takes it. */
type NodeModelUpValue = NonNullable<NonNullable<NodeStyleConfig["shape"]>["modelSourceUp"]>;

/** A line style a node border can be drawn in. */
type NodeBorderStyleValue = NonNullable<NonNullable<NodeStyleConfig["border"]>["style"]>;

/**
 * Where a node border sits against the node's size. @public
 * @experimental file-styles
 */
export type NodeBorderPositionValue = NonNullable<NonNullable<NodeStyleConfig["border"]>["position"]>;

/** Every node shape, in schema order. */
const NODE_SHAPE_VALUES: readonly NodeShapeValue[] = NodeShapes.options;

/** Every line pattern, in schema order. */
const EDGE_LINE_VALUES: readonly EdgeLineValue[] = EdgeLineTypes.options;
const EDGE_OUTLINE_VALUES: readonly EdgeOutlineValue[] = EdgeOutlineTypes.options;

/** Every arrow, in schema order. */
const ARROW_VALUES: readonly ArrowValue[] = EdgeArrowTypes.options;

/** The sides of its line `arrowHeadSide` and the other side channels keep a cap's half on. */
const ARROW_SIDE_VALUES: readonly ("left" | "right")[] = ["left", "right"];

// ---------------------------------------------------------------------------------------------
// What each channel carries
// ---------------------------------------------------------------------------------------------

/**
 * The value each channel carries once it has been resolved, which is what a repaint reads.
 */
export interface ChannelValues {
    "node.color": ColorValue;
    "node.size": number;
    "node.sizeMode": NodeSizeModeValue;
    "node.sizeSpace": NodeSizeSpaceValue;
    "node.shape": NodeShapeValue;
    "node.label": string;
    "node.labelStyle": LabelStyle;
    "node.labelColor": ColorValue;
    "node.labelSize": number;
    "node.labelLetterSize": number;
    "node.labelFont": string;
    "node.labelWeight": LabelWeightValue;
    "node.labelItalic": boolean;
    "node.labelUnderline": boolean;
    "node.labelTextAlign": LabelTextAlign;
    "node.labelLocation": LabelLocation;
    "node.labelWrapWidth": number;
    "node.labelWrapTrailingSpace": boolean;
    "node.labelWrapSkipEndSpace": boolean;
    "node.labelWrapUnkerned": boolean;
    "node.labelWrapEllipsis": boolean;
    "node.labelWrapAnywhere": boolean;
    "node.labelWrapSpaceCount": number;
    "node.labelMaxLines": number;
    "node.labelMaxLinesEllipsis": boolean;
    "node.labelRunAlign": LabelRunAlignValue;
    "node.labelMinScreenSize": number;
    "node.labelOnTop": boolean;
    "node.labelDeclutter": LabelDeclutterOrder;
    "node.labelMinNodeScreenSize": number;
    "node.labelRotation": number;
    "node.labelBackground": ColorValue;
    "node.labelOutline": ColorValue;
    "node.labelOutlineWidth": number;
    "node.labelBorder": ColorValue;
    "node.labelBorderWidth": number;
    "node.labelOpacity": number;
    "node.labelBackgroundOpacity": number;
    "node.labelOutlineOpacity": number;
    "node.labelBorderOpacity": number;
    "node.labelPadding": number;
    "node.labelCornerRadius": number;
    "node.labelLineHeight": number;
    "node.labelLineBox": LabelLineBoxValue;
    "node.labelBorderAlign": LabelBorderAlignValue;
    "node.labelBorderStyle": LabelBorderStyleValue;
    "node.labelBackgroundShape": LabelBackgroundShapeValue;
    "node.labelImage": string;
    "node.labelImageWidth": number;
    "node.labelImageHeight": number;
    "node.labelImageOffsetX": number;
    "node.labelImageOffsetY": number;
    "node.labelOffsetX": number;
    "node.labelOffsetY": number;
    "node.labelShiftX": number;
    "node.labelShiftY": number;
    "node.labelShiftOf": LabelShiftOfValue;
    "node.labelGapOf": LabelShiftOfValue;
    "node.labelBox": LabelBoxValue;
    "edge.labelBox": LabelBoxValue;
    "node.tooltip": string;
    "node.tooltipStyle": LabelStyle;
    "node.opacity": number;
    "node.glow": ColorValue;
    "node.glowStrength": number;
    "node.wireframe": boolean;
    "node.meshDetail": NodeMeshDetailValue;
    "node.flat": boolean;
    "node.unlit": boolean;
    "node.width": number;
    "node.height": number;
    "node.depth": number;
    "node.relativeExtents": boolean;
    "node.planar": boolean;
    "node.zIndex": number;
    "node.drawOrder": number;
    "node.onTop": boolean;
    "node.borderColor": ColorValue;
    "node.borderWidth": number;
    "node.borderScreenWidth": number;
    "node.borderOpacity": number;
    "node.borderStyle": NodeBorderStyleValue;
    "node.borderPosition": NodeBorderPositionValue;
    "node.borderWaveAmplitude": number;
    "node.borderWavePeriod": number;
    "node.outerBorderColor": ColorValue;
    "node.outerBorderWidth": number;
    "node.outerBorderOpacity": number;
    "node.outerBorderStyle": NodeBorderStyleValue;
    "node.outerBorderOffset": number;
    "node.outerBorderCount": number;
    "node.raisedBorderWidth": number;
    "node.raisedBorderLightColor": ColorValue;
    "node.raisedBorderDarkColor": ColorValue;
    "node.shadowColor": ColorValue;
    "node.shadowOpacity": number;
    "node.shadowBlur": number;
    "node.shadowOffsetX": number;
    "node.shadowOffsetY": number;
    "node.cornerRadius": number;
    "node.exactCornerRadius": boolean;
    "node.cornerFraction": number;
    "node.underlayColor": ColorValue;
    "node.underlayOpacity": number;
    "node.underlayPadding": number;
    "node.underlayShape": NodeShapeValue;
    "node.underlayCornerRadius": number;
    "node.overlayColor": ColorValue;
    "node.overlayOpacity": number;
    "node.overlayPadding": number;
    "node.overlayShape": NodeShapeValue;
    "node.overlayCornerRadius": number;
    "node.shapePoints": string;
    "node.shapeStretchPoints": boolean;
    "node.shapeRotation": number;
    "node.shapeParts": string;
    "node.shapeLines": string;
    "node.shapeTexts": string;
    "node.labelTable": string;
    "node.shapeLineWidth": number;
    "node.shapeLineHaloColor": ColorValue;
    "node.shapeLineHaloWidth": number;
    "node.labelFit": NodeLabelFitValue;
    "node.labelPaddingX": number;
    "node.labelPaddingY": number;
    "node.labelFitSquare": boolean;
    "node.labelFitQuantum": number;
    "node.labelFitImage": number;
    "node.labelFitImagePadding": number;
    "node.imageAspect": boolean;
    "node.gradientColor": ColorValue;
    "node.gradientDirection": number;
    "node.gradientColors": string;
    "node.gradientStops": string;
    "node.gradientKind": NodeGradientKindValue;
    "node.gradientCenterX": number;
    "node.gradientCenterY": number;
    "node.gradientRadius": number;
    "node.image": string;
    "node.imageFallback": string;
    "node.imageFit": NodeImageFitValue;
    "node.imageWidth": number;
    "node.imageHeight": number;
    "node.imagePixelSize": number;
    "node.imagePositionX": number;
    "node.imagePositionY": number;
    "node.imageOffsetX": number;
    "node.imageOffsetY": number;
    "node.imageRepeat": NodeImageRepeatValue;
    "node.imageClip": NodeImageClipValue;
    "node.imageSmoothing": boolean;
    "node.imageAutoSize": NodeImageAutoSizeValue;
    "node.imageOpacity": number;
    "node.glyph": string;
    "node.glyphFont": string;
    "node.glyphSize": number;
    "node.glyphWeight": number;
    "node.glyphColor": ColorValue;
    "node.pieColors": string;
    "node.pieSizes": string;
    "node.pieOpacities": string;
    "node.pieRadius": number;
    "node.pieHole": number;
    "node.pieRotation": number;
    "node.pieFitBox": boolean;
    "node.pieOffsetX": number;
    "node.pieOffsetY": number;
    "node.stripeColors": string;
    "node.stripeSizes": string;
    "node.stripeOpacities": string;
    "node.stripeDirection": NodeStripeDirectionValue;
    "node.stripeSize": number;
    "node.stripeFrame": string;
    "node.chartKind": NodeChartKindValue;
    "node.chartPlace": NodeChartPlaceValue;
    "node.chartValues": string;
    "node.chartColors": string;
    "node.chartMin": number;
    "node.chartMax": number;
    "node.chartHorizontal": boolean;
    "node.chartSize": number;
    "node.chartWidth": number;
    "node.chartHeight": number;
    "node.chartOffsetX": number;
    "node.chartOffsetY": number;
    "node.chartMargin": number;
    "node.chartGap": number;
    "node.chartLineWidth": number;
    "node.chartBorderColor": ColorValue;
    "node.chartBorderWidth": number;
    "node.chartBackgroundColor": ColorValue;
    "node.chartBackgroundOpacity": number;
    "node.model": string;
    "node.modelSourceUp": NodeModelUpValue;
    "node.modelTurn": number;
    "node.modelTint": boolean | "replace" | "untextured" | "auto";
    "node.modelDoubleSided": boolean | "file";
    "node.modelAnimation": string;
    "node.modelAnimationSpeed": number;
    "node.modelAnimationOffset": number;
    "node.modelFit": "contain" | "stretch";
    "node.modelCenter": "bounds" | "origin";
    "node.texture": string;
    "node.groupPadding": number;
    "node.groupPaddingRatio": number;
    "node.groupPaddingOf": GroupPaddingOfValue;
    "node.groupMinWidth": number;
    "node.groupMinHeight": number;
    "node.groupMinWidthBiasLeft": number;
    "node.groupMinHeightBiasTop": number;
    "node.groupIncludeLabels": boolean;
    "edge.color": ColorValue;
    "edge.colorFrom": EdgeColorFromValue;
    "edge.width": number;
    "edge.minScreenWidth": number;
    "edge.drawOrder": number;
    "edge.fadeStart": number;
    "edge.fadeEnd": number;
    "edge.fadeOpacity": number;
    "edge.blending": boolean;
    "edge.opacity": number;
    "edge.outlineColor": ColorValue;
    "edge.outlineWidth": number;
    "edge.outlineScale": number;
    "edge.outlineOpacity": number;
    "edge.outlineStyle": EdgeOutlineValue;
    "edge.overlayColor": ColorValue;
    "edge.overlayOpacity": number;
    "edge.overlayPadding": number;
    "edge.gradientColors": string;
    "edge.gradientStops": string;
    "edge.gradientKind": EdgeGradientKindValue;
    "edge.strandColors": string;
    "edge.strandSpacing": number;
    "edge.style": EdgeLineValue;
    "edge.patternCount": number;
    "edge.waveAmplitude": number;
    "edge.wavePeriod": number;
    "edge.dashLength": number;
    "edge.dashGap": number;
    "edge.dashArray": string;
    "edge.curvature": boolean;
    "edge.bends": string;
    "edge.fanSpacing": number;
    "edge.fanned": boolean;
    "edge.bendCurve": EdgeBendCurveValue;
    "edge.arcRadius": number;
    "edge.supportModel": EdgeSupportModelValue;
    "edge.supportSpringLength": number;
    "edge.supportSpringConstant": number;
    "edge.supportRepulsion": number;
    "edge.supportCentralGravity": number;
    "edge.supportUnit": number;
    "edge.supportScale": EdgeSupportScaleValue;
    "edge.route": EdgeRouteValue;
    "edge.arcHeight": number;
    "edge.bundleStrength": number;
    "edge.bundleIterations": number;
    "edge.nodeGap": number;
    "edge.sourceNodeGap": number;
    "edge.targetNodeGap": number;
    "edge.sourcePort": string;
    "edge.targetPort": string;
    "edge.arrowHead": ArrowValue;
    "edge.arrowHeadSize": number;
    "edge.arrowHeadWidth": number;
    "edge.arrowHeadSide": "left" | "right";
    "edge.arrowHeadOutlineWidth": number;
    "edge.arrowHeadPosition": number;
    "edge.arrowHeadGap": number;
    "edge.arrowHeadStack": string;
    "edge.arrowHeadColor": ColorValue;
    "edge.arrowHeadFillColor": ColorValue;
    "edge.arrowHeadOpacity": number;
    "edge.arrowHeadImage": string;
    "edge.arrowHeadText": string;
    "edge.arrowHeadTextStyle": LabelStyle;
    "edge.arrowHeadTextSize": number;
    "edge.arrowHeadTextLetterSize": number;
    "edge.arrowHeadTextFont": string;
    "edge.arrowHeadTextColor": ColorValue;
    "edge.arrowHeadTextWeight": LabelWeightValue;
    "edge.arrowHeadTextOpacity": number;
    "edge.arrowHeadTextDistance": number;
    "edge.arrowHeadTextRotation": number;
    "edge.arrowHeadTextOffsetX": number;
    "edge.arrowHeadTextOffsetY": number;
    "edge.arrowTail": ArrowValue;
    "edge.arrowTailSize": number;
    "edge.arrowTailWidth": number;
    "edge.arrowTailSide": "left" | "right";
    "edge.arrowTailOutlineWidth": number;
    "edge.arrowTailPosition": number;
    "edge.arrowTailGap": number;
    "edge.arrowTailStack": string;
    "edge.arrowTailColor": ColorValue;
    "edge.arrowTailFillColor": ColorValue;
    "edge.arrowTailOpacity": number;
    "edge.arrowTailImage": string;
    "edge.arrowTailText": string;
    "edge.arrowTailTextStyle": LabelStyle;
    "edge.arrowTailTextSize": number;
    "edge.arrowTailTextLetterSize": number;
    "edge.arrowTailTextFont": string;
    "edge.arrowTailTextColor": ColorValue;
    "edge.arrowTailTextWeight": LabelWeightValue;
    "edge.arrowTailTextOpacity": number;
    "edge.arrowTailTextDistance": number;
    "edge.arrowTailTextRotation": number;
    "edge.arrowTailTextOffsetX": number;
    "edge.arrowTailTextOffsetY": number;
    "edge.arrowMiddleHead": ArrowValue;
    "edge.arrowMiddleHeadSize": number;
    "edge.arrowMiddleHeadWidth": number;
    "edge.arrowMiddleHeadSide": "left" | "right";
    "edge.arrowMiddleHeadOutlineWidth": number;
    "edge.arrowMiddleHeadPosition": number;
    "edge.arrowMiddleHeadColor": ColorValue;
    "edge.arrowMiddleHeadFillColor": ColorValue;
    "edge.arrowMiddleHeadOpacity": number;
    "edge.arrowMiddleHeadImage": string;
    "edge.arrowMiddleTail": ArrowValue;
    "edge.arrowMiddleTailSize": number;
    "edge.arrowMiddleTailWidth": number;
    "edge.arrowMiddleTailSide": "left" | "right";
    "edge.arrowMiddleTailOutlineWidth": number;
    "edge.arrowMiddleTailPosition": number;
    "edge.arrowMiddleTailColor": ColorValue;
    "edge.arrowMiddleTailFillColor": ColorValue;
    "edge.arrowMiddleTailOpacity": number;
    "edge.arrowMiddleTailImage": string;
    "edge.animationSpeed": number;
    "edge.label": string;
    "edge.labelStyle": LabelStyle;
    "edge.tooltip": string;
    "edge.tooltipStyle": LabelStyle;
    "node.visible": boolean;
    "node.tooltipSize": number;
    "node.tooltipColor": ColorValue;
    "node.tooltipBackground": ColorValue;
    "edge.visible": boolean;
    "edge.labelSize": number;
    "edge.labelColor": ColorValue;
    "edge.labelBackground": ColorValue;
    "edge.tooltipSize": number;
    "edge.tooltipColor": ColorValue;
    "edge.tooltipBackground": ColorValue;
    "edge.arrowHeadTextBackground": ColorValue;
    "edge.arrowTailTextBackground": ColorValue;
    "edge.labelLetterSize": number;
    "edge.labelFont": string;
    "edge.labelWeight": LabelWeightValue;
    "edge.labelItalic": boolean;
    "edge.labelUnderline": boolean;
    "node.shaders": readonly ShaderUse[];
    "edge.shaders": readonly ShaderUse[];
    "node.labels": readonly LabelEntry[];
    "edge.labels": readonly LabelEntry[];
    "node.pieData": PieData;
    "node.stripeData": StripeData;
    "node.chartData": ChartData;
    "node.recordData": RecordData;
    "edge.taper": number;
    "edge.taperSource": number;
    "edge.lift": number;
    "edge.labelTextAlign": LabelTextAlign;
    "edge.labelLocation": LabelLocation;
    "edge.labelWrapWidth": number;
    "edge.labelWrapTrailingSpace": boolean;
    "edge.labelWrapSkipEndSpace": boolean;
    "edge.labelWrapUnkerned": boolean;
    "edge.labelWrapEllipsis": boolean;
    "edge.labelWrapAnywhere": boolean;
    "edge.labelWrapSpaceCount": number;
    "edge.labelMaxLines": number;
    "edge.labelMaxLinesEllipsis": boolean;
    "edge.labelRunAlign": LabelRunAlignValue;
    "edge.labelMinScreenSize": number;
    "edge.labelOnTop": boolean;
    "edge.labelRotation": number;
    "edge.labelOutline": ColorValue;
    "edge.labelOutlineWidth": number;
    "edge.labelBorder": ColorValue;
    "edge.labelBorderWidth": number;
    "edge.labelOpacity": number;
    "edge.labelBackgroundOpacity": number;
    "edge.labelOutlineOpacity": number;
    "edge.labelBorderOpacity": number;
    "edge.labelPadding": number;
    "edge.labelCornerRadius": number;
    "edge.labelLineHeight": number;
    "edge.labelLineBox": LabelLineBoxValue;
    "edge.labelBorderAlign": LabelBorderAlignValue;
    "edge.labelBorderStyle": LabelBorderStyleValue;
    "edge.labelBackgroundShape": LabelBackgroundShapeValue;
    "edge.labelImage": string;
    "edge.labelImageWidth": number;
    "edge.labelImageHeight": number;
    "edge.labelImageOffsetX": number;
    "edge.labelImageOffsetY": number;
    "edge.labelOffsetX": number;
    "edge.labelOffsetY": number;
    "edge.labelShiftX": number;
    "edge.labelShiftY": number;
    "edge.labelShiftOf": LabelShiftOfValue;
    "edge.labelGapOf": LabelShiftOfValue;
    "node.xlabel": string;
    "node.xlabelStyle": LabelStyle;
    "node.xlabelLocation": LabelLocation;
    "node.xlabelOffsetX": number;
    "node.xlabelOffsetY": number;
    "node.xlabelTextAlign": LabelTextAlign;
    "node.xlabelColor": ColorValue;
    "node.xlabelFont": string;
    "node.xlabelWeight": LabelWeightValue;
    "node.xlabelItalic": boolean;
    "edge.labelTable": string;
    "edge.xlabel": string;
    "edge.xlabelStyle": LabelStyle;
    "edge.xlabelLocation": LabelLocation;
    "edge.xlabelOffsetX": number;
    "edge.xlabelOffsetY": number;
}

/**
 * The channels whose value is a color, and which therefore accept a string when authored.
 *
 * Written out rather than derived, so a channel whose value type widens never joins it by
 * accident. The list is tied to the table by {@link COLOR_CHANNELS} and asserted in the tests, so
 * the two cannot drift.
 */
export type ColorChannel =
    | "node.color"
    | "node.glow"
    | "node.labelColor"
    | "node.labelBackground"
    | "node.borderColor"
    | "node.tooltipColor"
    | "node.tooltipBackground"
    | "node.gradientColor"
    | "node.outerBorderColor"
    | "node.raisedBorderLightColor"
    | "node.raisedBorderDarkColor"
    | "node.shadowColor"
    | "node.underlayColor"
    | "node.overlayColor"
    | "node.glyphColor"
    | "node.chartBorderColor"
    | "node.chartBackgroundColor"
    | "node.shapeLineHaloColor"
    | "node.labelOutline"
    | "node.labelBorder"
    | "node.xlabelColor"
    | "edge.color"
    | "edge.arrowHeadColor"
    | "edge.arrowTailColor"
    | "edge.labelColor"
    | "edge.labelBackground"
    | "edge.tooltipColor"
    | "edge.tooltipBackground"
    | "edge.arrowHeadTextColor"
    | "edge.arrowHeadTextBackground"
    | "edge.arrowTailTextColor"
    | "edge.arrowTailTextBackground"
    | "edge.arrowMiddleHeadColor"
    | "edge.arrowMiddleTailColor"
    | "edge.arrowHeadFillColor"
    | "edge.arrowTailFillColor"
    | "edge.arrowMiddleHeadFillColor"
    | "edge.arrowMiddleTailFillColor"
    | "edge.outlineColor"
    | "edge.overlayColor"
    | "edge.labelOutline"
    | "edge.labelBorder";

/** What a repaint reads for one channel. */
export type PaintedValue<C extends Channel> = ChannelValues[C];

/**
 * What an author may write for one channel.
 *
 * The only difference from {@link PaintedValue} is color: a person writes "#ff9900" or "orange"
 * and the element parses it once, at the edit, rather than once per element per frame.
 */
export type AuthoredValue<C extends Channel> = C extends ColorChannel ? string | Rgba : ChannelValues[C];

/** The kind of value a channel accepts, which is what a control for it has to offer. */
export type ChannelValueKind =
    | "color"
    | "number"
    | "text"
    | "boolean"
    | "enum"
    | "labelStyle"
    | "nothing"
    /**
     * A list of shader uses ({@link ShaderUse}), resolved across layers by place: see
     * `node.shaders`. Since 3.36.0.
     */
    | "shaderUses"
    /**
     * A list of labels ({@link LabelEntry}), merged across layers by id: see `node.labels`.
     * Since 3.63.0.
     */
    | "labelEntries"
    /**
     * A pie's, stripes', chart's or record's data spec ({@link PieData}, {@link StripeData}, {@link ChartData},
     * {@link RecordData}), which fills the fixed lists at the layer's place: see `node.pieData`. Since 3.68.0.
     */
    | "dataSpec";

/**
 * Whether a value is the whole number an "enum" channel with a `min` takes beside its words: a
 * segment count for `node.meshDetail`.
 * @param descriptor - The channel.
 * @param value - The value.
 * @returns True for a whole number from `min` up on such a channel.
 */
export function isEnumCount(descriptor: ChannelDescriptor, value: unknown): value is number {
    return (
        descriptor.accepts === "enum" &&
        descriptor.min !== undefined &&
        typeof value === "number" &&
        Number.isInteger(value) &&
        value >= descriptor.min
    );
}

/**
 * A single value a channel's descriptor states: a default, a starting value, a partner's value.
 * @since 3.62.0
 */
export type ChannelScalar = string | number | boolean;

/** One channel: what it paints, what it accepts, and what the renderer really does with it. */
export interface ChannelDescriptor {
    /** The channel's name, which is its identity everywhere. */
    readonly channel: Channel;
    /** Whether it paints nodes or edges. */
    readonly target: "node" | "edge";
    /** The name a person reads. */
    readonly plainName: string;
    /**
     * The name a person reads once the target is already said, in sentence case: "Marker" where
     * {@link plainName} is "Node Marker". What a style editor writes beside the control, in a
     * panel that already says it is styling nodes.
     */
    readonly shortName: string;
    /** Which group of a style editor the channel sits in. */
    readonly group: ChannelGroup;
    /**
     * The value the element draws when no layer sets the channel: the element's own default
     * style where it states one, and otherwise what the renderer draws for an unset value. A
     * color is `#RRGGBB`. Absent when an unset channel draws nothing at all -- no label, no
     * tooltip -- or when the renderer decides per element, as the pattern count does. An effect
     * that is off until a layer switches it on (the outline, the glow) states what it is drawn
     * with once on and its own value is unset: the renderer's built-in color and strength.
     * An arrow cap's color is the one channel that leans on another: unset, a cap is drawn in its
     * line's color, so its default is the line's default and a layer that sets `edge.color`
     * moves it too.
     */
    readonly default?: ChannelScalar;
    /** The kind of value it accepts. */
    readonly accepts: ChannelValueKind;
    /** Every value it accepts, when `accepts` is "enum". */
    readonly values?: readonly string[];
    /**
     * The smallest value the renderer draws, when `accepts` is "number". On an "enum" channel it
     * says the channel also takes a whole number from `min` up beside its `values`: a segment count
     * beside `node.meshDetail`'s "full" and "low" (since 3.36.0).
     */
    readonly min?: number;
    /**
     * Whether `min` itself is refused, so a value must be above it: a node of size 0 draws nothing,
     * so a control that offers 0 lets a reader hide every node by accident. Absent when `min` is
     * a value the renderer draws.
     * @since 3.26.0
     */
    readonly exclusiveMin?: boolean;
    /** The largest value the renderer draws, when `accepts` is "number" and it is bounded. */
    readonly max?: number;
    /**
     * The top of a control's range, on an unbounded number channel with a natural top: a glow's
     * strength past 4 looks no different. A suggestion only: a larger value is still taken and
     * drawn, an encoding's default range does not read it, and `max` is what refuses a value.
     * @since 3.62.0
     */
    readonly suggestedMax?: number;
    /**
     * Whether it takes whole numbers only, when `accepts` is "number": a line count. An encoding rounds
     * what it computes for such a channel.
     * @since 3.40.0
     */
    readonly integer?: boolean;
    /**
     * How many of this channel's numbers make one world unit, on a channel that is a length in the
     * scene rather than on screen: 48 for a label size, so a label of size 48 draws one line,
     * margins included, one world unit tall -- the diameter of a sphere node of size 1 -- and its
     * height on screen follows the zoom. Absent on a channel that is not such a length.
     * @since 3.26.0
     */
    readonly perWorldUnit?: number;
    /** Where the value lands in a parsed node or edge style, as a dotted path. */
    readonly stylePath: string;
    /** Whether the element draws this channel at all today. */
    readonly renderable: boolean;
    /**
     * What the renderer narrows or does not do -- why nothing is drawn when `renderable` is
     * false, and what is lost when it is true. Absent when the channel is drawn as declared.
     */
    readonly caveat?: string;
    /**
     * Why the channel cannot be set, as a code with no words. Present exactly when `renderable`
     * is false. `channel.not-drawn`: the element does not draw this channel yet. New codes may be
     * added in a minor release.
     * @since 3.38.0
     */
    readonly unsupported?: {
        /** The reason's code. */
        readonly code: "channel.not-drawn";
        /** The code's parameters: none yet. */
        readonly params: Readonly<Record<string, never>>;
    };
    /**
     * The value that draws nothing, on an effect that is off until a layer switches it on: the
     * outline's and the glow's `"none"`, the animation's 0, and a text background's `"none"` where
     * the text has no background color of its own. Written by a layer, it covers what the
     * layers beneath write for that channel, as `LabelStyle.enabled: false` does for a label.
     * Absent on a channel with no such value.
     * @since 3.26.0
     */
    readonly off?: string | number;
    /**
     * The channel whose value this one takes while no layer sets it: an arrowhead's color is its
     * edge's color until a layer gives it one of its own. Absent on a channel that takes only its
     * own `default`.
     * @since 3.26.0
     */
    readonly follows?: Channel;
    /**
     * How far one keyboard or scrub step moves the value, on a channel that carries a number: a
     * hundredth on a channel bounded by 1 (an opacity), 1 on a count or a label size, a tenth on
     * every other length. Absent on a channel that carries no number.
     * @since 3.26.0
     */
    readonly step?: number;
    /**
     * Whether the number is an angle, in degrees: a shape's, a pie's or a label's rotation, a gradient's
     * direction, a model's turn. A style editor picks it with an angle control rather than a plain number.
     * Absent on every other channel.
     * @since 3.69.0
     */
    readonly angle?: true;
    /**
     * What {@link ChannelDescriptor.caveat} says, as a code an application words: see
     * {@link ChannelCaveatCode}. Absent on a channel whose caveat has no code yet.
     * @since 3.26.0
     */
    readonly caveatCode?: ChannelCaveatCode;
    /**
     * The channel whose drawn part this one adjusts, on a channel that is a sub-setting of
     * another: an outline's width and opacity modify `edge.outlineColor`, an arrowhead's size, color and
     * opacity modify `edge.arrowHead`, a label's size, color, background and style modify its
     * words (`node.label`). A style editor offers one item per drawn part -- the channels with no
     * `modifies` -- and the channels that modify it as that part's settings. Absent on a channel
     * that is a part of its own.
     * @since 3.26.0
     */
    readonly modifies?: Channel;
    /**
     * The target whose shaders the channel's uses name, on a shader list channel: what a picker
     * offers for it. Absent on every other channel.
     * @since 3.36.0
     */
    readonly shaderTarget?: "node" | "edge";
    /**
     * The experiment the channel belongs to: `"file-styles"` on a channel added to draw the styles
     * other programs write into graph files. `session.catalog.channels()` leaves such a channel out
     * while the experiment is off. Absent on every other channel.
     * @experimental file-styles
     */
    readonly feature?: "file-styles";
    /**
     * What a list channel's value holds, on a channel whose value is a list of items written
     * separated by spaces: `"color"` for CSS colors (a gradient's, a pie's slices), `"number"` for
     * numbers (a gradient's stops, a pie's sizes). Read and write its items with
     * `readChannelList` and `writeChannelList` from the `./catalog` entry rather than splitting
     * the text. Absent on every other channel.
     * @since 3.40.0
     */
    readonly listOf?: "color" | "number";
    /**
     * The range of each item of a number list (`listOf` `"number"`) whose items are fractions: 0 to 1 for a
     * gradient's stops and a pie's or stripes' opacities. With `share`, each item is that share of the whole (a
     * pie's slice, a stripe's band): capped at what the items before it left, and an item left unset splits what
     * remains evenly. An unset item before a set one is written as the word `auto`, which keeps the later items in
     * their places (`readChannelList` with `keepPlace`, `writeChannelList`, `setListShare`). Absent on every other
     * channel.
     * @since 3.65.0
     */
    readonly listItems?: {
        /** The least an item may be. */
        readonly min: number;
        /** The most an item may be. */
        readonly max: number;
        /** True when each item is a share of the whole, as described above. */
        readonly share?: true;
    };
    /**
     * The values of another channel this one is drawn with, on a channel that does something only
     * while that channel holds one of them: a gradient's direction only on a linear gradient, a
     * dash's length only on a dashed or dotted line. An unset `channel` counts as its `default`. A
     * style editor offers the setting only then. Absent on a channel drawn whatever another holds.
     * It is the first channel condition of {@link ChannelDescriptor.drawnWhen}, kept for readers
     * written before that list; read `drawnWhen` (or `channelDrawn`) for every condition.
     * @since 3.59.0
     */
    readonly appliesWhen?: {
        /** The other channel. */
        readonly channel: Channel;
        /** The values of the other channel this one is drawn with. */
        readonly values: readonly string[];
    };
    /**
     * Everything that must hold for the channel to change the picture, every one of them: a value
     * another channel holds, another channel set or unset, or the view (`"2d"` or `"3d"`). A node's
     * draw order only in 2D; a support point only on a curved edge; a polygon's corners only on a
     * polygon. Evaluate it with `channelDrawn` from the `./catalog` entry, which reads an unset
     * channel as its default. Absent on a channel drawn whenever it is set.
     * @since 3.62.0
     */
    readonly drawnWhen?: readonly ChannelCondition[];
    /**
     * The channel that replaced this one, on a channel that is an older spelling of part of it: still drawn, still
     * read from a file's styles, but saying nothing that channel cannot. `node.gradientColor` (a gradient from the
     * node's color into one more) is the two-color spelling of `node.gradientColors`, which a layer setting both
     * draws in its place. A style editor edits that channel and offers no control of this one's own. Absent on
     * every channel nothing replaced.
     * @since 3.70.0
     */
    readonly supersededBy?: Channel;
    /**
     * The views an enum value draws in, for a value narrower than its channel: `node.sizeSpace` "pivot" draws a node
     * at the depth the camera turns about, and only a 3D view has depths, so it draws only in 3D. A value not listed
     * draws wherever the channel does.
     * @since 3.62.0
     */
    readonly valueViews?: Readonly<Record<string, readonly ("2d" | "3d")[]>>;
    /**
     * What must hold for an enum value to draw anything other than the channel's default, for a value that draws the
     * same as the default in some states: `node.sizeMode` "uniform" draws a node at the default icosphere's extent,
     * which is what "scale" draws already for an icosphere, a flat shape, or a node with its own width, height, depth
     * or `planar`. Evaluate it with `valueDrawn` from the `./catalog` entry. A value not listed draws whenever the
     * channel does.
     * @since 3.66.0
     */
    readonly valueDrawnWhen?: Readonly<Record<string, readonly ChannelCondition[]>>;
    /**
     * Other channels a layer must also write for this one to draw, each with the value to write:
     * a border color needs a border width above 0, a shadow color an opacity and an offset, a
     * wireframe a low mesh detail. Write a partner only where what lies beneath draws nothing for
     * it, so a width a lower layer already gives is kept. A sub-setting with no `needs` of its own
     * takes its part's (its `modifies` channel's). Absent on a channel that draws on its own.
     * @since 3.62.0
     */
    readonly needs?: readonly ChannelNeed[];
    /**
     * The channel's own first value when a style editor adds it, on a channel whose `default`
     * draws nothing or too little to see: a pattern count of 10 (the count's floor draws only a
     * mark at each end), an animation speed of 1, a label size that can be read. Absent where the
     * default is a fine first value.
     * @since 3.62.0
     */
    readonly start?: ChannelScalar;
    /**
     * Other channels a style editor writes beside this one when it adds it, each with the value to write, for a first
     * look worth seeing that the channel does not need in order to draw: a plate behind the node starts as a rounded
     * card (`node.underlayShape` "round-rectangle"). Write them after {@link ChannelDescriptor.needs}, and only for a
     * partner the layer does not set. Absent on a channel whose needs are its whole first look.
     * @since 3.63.0
     */
    readonly startsWith?: readonly ChannelNeed[];
}

/**
 * Another channel, and the value to write to it, that a channel needs to draw: see
 * {@link ChannelDescriptor.needs}.
 * @since 3.62.0
 */
export interface ChannelNeed {
    /** The partner channel. */
    readonly channel: Channel;
    /** The value to write to it. */
    readonly value: ChannelScalar;
}

/**
 * One thing that must hold for a channel to change the picture (see
 * {@link ChannelDescriptor.drawnWhen}): another channel holds one of `values` (a boolean is written
 * `"true"` or `"false"`, a number as its digits; an unset channel counts as its default), another
 * channel is `set` to anything, another channel is `unset`, the view is `dimension`, the layout places
 * nodes in `arranged` dimensions (`session.layout.arrangedDimension`), or every condition of at least one
 * list of `anyOf` holds.
 * @since 3.62.0
 */
export type ChannelCondition =
    | {
          /** The other channel. */
          readonly channel: Channel;
          /** The values it must hold, one of them. */
          readonly values: readonly string[];
      }
    | {
          /** The other channel. */
          readonly channel: Channel;
          /** True: it must be set to anything. */
          readonly set: true;
      }
    | {
          /** The other channel. */
          readonly channel: Channel;
          /** True: it must be unset. */
          readonly unset: true;
      }
    | {
          /** The view it must be. */
          readonly dimension: "2d" | "3d";
      }
    | {
          /** The dimensions the layout must place nodes in. */
          readonly arranged: "2d" | "3d";
      }
    | {
          /** Lists of conditions; every condition of at least one list must hold. */
          readonly anyOf: readonly (readonly ChannelCondition[])[];
      };

/**
 * A caveat a channel carries, as a code. No channel carries one now: `"outline.sharedWidth"`
 * was retired, and the node outline with it.
 *
 * More codes may be added in a minor release.
 * @since 3.26.0
 */
export type ChannelCaveatCode = never; // eslint-disable-line sonarjs/redundant-type-aliases -- published; kept so imports still compile

/**
 * The groups a style editor sorts channels into. A node's channels sit in shape, color, effects
 * and text; an edge's in line, arrows and text.
 */
export type ChannelGroup = "shape" | "color" | "effects" | "text" | "line" | "arrows";

/** What an effect color channel takes to draw nothing: see {@link ChannelDescriptor.off}. */
export const EFFECT_OFF = "none";

/**
 * The value a repaint carries for an effect written off: a color whose hex is "none", known by
 * identity, so the painter writes nothing for it and no real color (not even a transparent
 * black) is ever mistaken for it.
 */
export const OFF_COLOR: ColorValue = Object.freeze({ r: 0, g: 0, b: 0, a: 0, hex: EFFECT_OFF });

/**
 * The glow color to start from when switching a glow on: the `node.glow` channel's default. A glow
 * is drawn only when a style names a color (a strength alone draws nothing), so a consumer that
 * turns glow on writes this color. A saturated golden yellow rather than a pale one: the glow is
 * drawn around the node over the element's light (#F5F5F5) canvas, where a pale yellow or white
 * glow would not be seen.
 */
export const DEFAULT_GLOW_COLOR = "#FFC800";

/**
 * What an arrow caption narrows, written once and read by all four caption channels.
 *
 * A caption is the words an edge carries at ONE END of itself -- what Graphviz calls a headlabel
 * and a taillabel -- as opposed to `edge.label`, which is the words at the middle of the line.
 * Two things about it are worth a consumer knowing before they write a layer:
 *
 * A caption hangs from the cap at its end, so an end drawn with no arrow carries none. Setting
 * `edge.arrowTailText` without also setting `edge.arrowTail` draws nothing, because an edge's
 * tail has no cap unless a layer asks for one; a head does, from the element's own defaults.
 *
 * And the words are what switch a caption on. Writing only the appearance -- the `...TextStyle`
 * channel with no words beneath it -- says how a caption should look without asking for one,
 * which is the same rule `node.labelStyle` follows beside `node.label`.
 */
/**
 * What an edge animation speed can and cannot move.
 *
 * Only one of the element's line renderers carries a moving texture: the one that draws a
 * straight solid line, in either view. A bezier and all eight patterned line types are built by renderers that have nothing to run along them, so a speed set on one of those is
 * accepted and the line stays still.
 *
 * The number is a MULTIPLE of the element's own pace rather than a distance or a frequency. One
 * is that pace, two is twice it, a half is half, and zero is the value that switches the
 * animation off and draws a flat line.
 */
const EDGE_ANIMATION_CAVEAT =
    "An edge animates only where it is a straight solid line, in 2D and 3D; a bezier and a " +
    "patterned line have no moving texture to run. The value is a multiple of the element's own " +
    "pace -- 1 is that pace, 2 is twice it -- and 0 draws a flat line.";

const EDGE_GRADIENT_CAVEAT =
    "Paints the line in a gradient over its `edge.color`: `edge.gradientColors` are CSS colors separated " +
    "by spaces, `edge.gradientStops` where each sits from 0 to 1 (unset, or not one per color: evenly " +
    'spaced), and `edge.gradientKind` "linear" from the source end to the target end, "radial" out from ' +
    'the line\'s middle to both ends, or "none". Fewer than two colors draw none. Drawn on solid lines.';

const EDGE_STRANDS_CAVEAT =
    "Draws the line as parallel strands side by side in place of its `edge.color`: `edge.strandColors` are CSS " +
    "colors separated by spaces, the first strand on the right of the line's direction from source to target and " +
    "the last on its left, each drawn over the one before, and `edge.strandSpacing` how far apart their middles " +
    "are in line widths (1: strands that touch). Fewer than two colors draw the line as it is. Drawn on solid lines.";

/** How an edge's gradient runs, or that it has none. */
const EDGE_GRADIENT_KIND_VALUES: readonly EdgeGradientKindValue[] = ["linear", "radial", "none"];

const NODE_GRADIENT_CAVEAT =
    "Fills the node with a gradient through `node.gradientColors`, CSS colors separated by spaces from " +
    "its start to its end (unset: from `node.color` into `node.gradientColor`), placed by " +
    "`node.gradientStops`, fractions from 0 to 1 (unset, or not one per color: evenly spaced). " +
    '`node.gradientKind` "linear" runs it the way `node.gradientDirection` says; "radial" runs it out ' +
    "from the node's middle to its edge. Each distinct gradient is its own source mesh and ramp texture.";

const NODE_GRADIENT_CIRCLE_CAVEAT =
    'Places a radial gradient fill (`node.gradientKind` "radial"): `node.gradientCenterX` and ' +
    "`node.gradientCenterY` are where its middle is, fractions of the node's box from its left side " +
    "and its top (unset: 0.5, the node's middle), and `node.gradientRadius` how far its last stop " +
    "reaches from there, in halves of the node's side (unset: 1, its edge); past it the last color " +
    "goes on. A linear gradient or a flat fill ignores them.";

/** How a node's gradient fill runs. */
const NODE_GRADIENT_KIND_VALUES: readonly NodeGradientKindValue[] = ["linear", "radial"];
const EDGE_BEND_CURVE_VALUES: readonly EdgeBendCurveValue[] = [
    "corners",
    "midpoints",
    "midpoints-headroom",
    "bezier",
    "arc",
];
const EDGE_SUPPORT_MODEL_VALUES: readonly EdgeSupportModelValue[] = ["barnesHut", "forceAtlas2"];
const EDGE_SUPPORT_SCALE_VALUES: readonly EdgeSupportScaleValue[] = ["unit", "drawing"];
const SUPPORT_CAVEAT = " Only an edge with an `edge.supportModel` has a support point; any other ignores it.";
const EDGE_ROUTE_VALUES: readonly EdgeRouteValue[] = ["straight", "arc", "great-circle", "bundled"];
const BUNDLED: ChannelCondition = { channel: "edge.route", values: ["bundled"] };
const EDGE_COLOR_FROM_VALUES: readonly EdgeColorFromValue[] = ["none", "source", "target"];

const EDGE_OUTLINE_CAVEAT =
    "A band drawn under the edge's line along its whole length, `edge.outlineScale` of the line's widths " +
    "across (1 unset) plus `edge.outlineWidth` (half of it each side, in the line's width units): unset scale, " +
    "the band is `edge.outlineWidth` wider than the line; scale 5 and no width, five times the line's width " +
    "whatever it is; scale 0, `edge.outlineWidth` across whatever the line's width. As Cytoscape.js draws a line outline or an " +
    "underlay and vis-network an edge background, in `edge.outlineStyle`'s pattern (solid, dash, dot or " +
    "dash-dot), in both views; the starting Selected layer draws a selected edge's casing with it. Drawn only " +
    "when the band is wider than the line, and under solid lines: a dotted " +
    "or dashed line drawn as separate pieces has none.";

const NODE_IMAGE_CAVEAT =
    "A picture drawn over the node's face from `node.image`, its URL (a data: URL too) or an image asset id " +
    "of `session.assets`, as `node.texture` takes. " +
    '`node.imageFit` sizes it: "contain" keeps its proportions inside the node, "cover" over the whole ' +
    'node, "fill" stretches it, "none" draws it at `node.imageWidth` x `node.imageHeight` or its own ' +
    "pixels at `node.imagePixelSize` each. `node.imagePositionX` / `-Y` place it across the room left " +
    "(0 to 1), `node.imageOffsetX` / `-Y` move it (y down), in the units of `node.size`. A node of " +
    'shape "none" with an image is drawn as the image.';

const NODE_GLYPH_CAVEAT =
    "A character or short text drawn over the node's face, centered on it (vis-network's icon nodes): " +
    "`node.glyph` in the CSS font family `node.glyphFont` at `node.glyphSize` (the font's size in the units " +
    "of `node.size`; unset, the node's shorter side), CSS weight `node.glyphWeight`, in `node.glyphColor`. " +
    'A node of shape "none" with a glyph is drawn as the glyph.';

/** How a node's image is sized. */
const NODE_IMAGE_FIT_VALUES: readonly NodeImageFitValue[] = ["contain", "cover", "fill", "none"];
/** How a node's image is tiled. */
const NODE_IMAGE_REPEAT_VALUES: readonly NodeImageRepeatValue[] = ["no-repeat", "repeat", "repeat-x", "repeat-y"];

/** Every way `node.imageAutoSize` fills an unset side. */
const NODE_IMAGE_AUTO_SIZE_VALUES: readonly NodeImageAutoSizeValue[] = ["proportional", "natural"];
/** Whether a node's image is clipped to the node. */
const NODE_IMAGE_CLIP_VALUES: readonly NodeImageClipValue[] = ["node", "none"];
/** Which way a node's stripes run. */
const NODE_STRIPE_DIRECTION_VALUES: readonly NodeStripeDirectionValue[] = ["down", "right"];

/** What a node's chart draws. */
const NODE_CHART_KIND_VALUES: readonly NodeChartKindValue[] = ["bar", "stacked-bar", "line", "box", "cells"];

/** Where a node's chart is drawn. */
const NODE_CHART_PLACE_VALUES: readonly NodeChartPlaceValue[] = ["over", "replace"];

const NODE_GROUP_CAVEAT =
    "How a group drawn round its members (a node other nodes name as their parent, with no box of its own) is " +
    "sized, as a Cytoscape.js compound parent is: its members' box, their labels counted with " +
    "`node.groupIncludeLabels`, at least `node.groupMinWidth` by `node.groupMinHeight` (the growth split by " +
    "`node.groupMinWidthBiasLeft` and `node.groupMinHeightBiasTop`), then `node.groupPadding` larger on every side, " +
    "or `node.groupPaddingRatio` times its `node.groupPaddingOf` side. Lengths are in the units of `node.size`. " +
    "Unset, a group reaches its largest member's radius past its members.";

/** The sides a group's padding ratio can be measured against. */
const GROUP_PADDING_OF_VALUES: readonly GroupPaddingOfValue[] = ["width", "height", "average", "min", "max"];

const NODE_CHART_CAVEAT =
    "A chart over the node's face, drawn when `node.chartValues` (numbers separated by spaces) and " +
    "`node.chartColors` (CSS colors separated by spaces, item i in color i, the last for the rest) are set: " +
    '`node.chartKind` "bar" (bars side by side), "stacked-bar" (the values piled into one bar), "line", "box" ' +
    "(each five values are one box: the low whisker, the quartiles and median, the high whisker; box b in color b, " +
    'its median in color boxes + b, else black) or "cells" (a row of colored cells). The plot is a box `node.chartSize` times the ' +
    "node's (`node.chartWidth` and `node.chartHeight` give its width and height apart, shares of the node's), " +
    "centered on the node or moved by `node.chartOffsetX` / `-Y` (in the units of `node.size`, y down); the values run from `node.chartMin` to `node.chartMax` bottom to top (left to right with " +
    "`node.chartHorizontal`), the categories along the other side after `node.chartMargin` at each end and " +
    "`node.chartGap` between them, both shares of that side. `node.chartLineWidth` is a line's and a " +
    "whisker's width, `node.chartBorderWidth` and `node.chartBorderColor` a bar's and a box's outline, and " +
    "`node.chartBackgroundColor` at `node.chartBackgroundOpacity` fills the plot box under the chart (unset, none).";

/**
 * A data channel's descriptor: it takes a data spec and fills the fixed lists it names.
 * @param channel - The channel.
 * @param plainName - Its name.
 * @param shortName - Its short name.
 * @param group - Its group.
 * @param caveat - What it fills.
 * @returns The descriptor.
 */
function dataChannel(
    channel: Channel,
    plainName: string,
    shortName: string,
    group: ChannelGroup,
    caveat: string,
): ChannelDescriptor {
    return {
        channel,
        target: "node",
        plainName,
        shortName,
        group,
        accepts: "dataSpec",
        stylePath: `data.${channel.slice("node.".length)}`,
        renderable: true,
        caveat,
    };
}
/** Where a node's chart is drawn. */
const NODE_CHART_PLACE_CAVEAT =
    '`node.chartPlace` "over" (the default) draws the chart over the node\'s shape; "replace" draws it in place ' +
    "of the shape: the node becomes a rectangle the size of the chart's box (`node.chartSize`, `node.chartWidth`, " +
    "`node.chartHeight` times the node's size), filled in the node's color under the chart, and its border, halo " +
    "and edge ends follow that rectangle. `node.chartOffsetX` / `-Y` are not used, since the chart is the node.";

const NODE_PIE_CAVEAT =
    "A pie chart over the node's face: `node.pieColors` are CSS colors separated by spaces, one slice " +
    "each, `node.pieSizes` each slice's share of the turn (fractions separated by spaces; a slice with " +
    "none shares what is left), `node.pieOpacities` each one's opacity. The disc is `node.pieRadius` " +
    "times half the node's shorter side (the ellipse filling the node with `node.pieFitBox`), " +
    "`node.pieHole` cuts out that fraction of the radius, and the slices run clockwise from " +
    "`node.pieRotation` degrees clockwise from 12 o'clock; `node.pieOffsetX` / `-Y` move its center (y down).";

const NODE_STRIPES_CAVEAT =
    "Bands of color over the node's face, inside its outline: `node.stripeColors`, `node.stripeSizes` " +
    'and `node.stripeOpacities` as a pie\'s, following one another top to bottom ("down") or left to ' +
    'right ("right", `node.stripeDirection`), over a box `node.stripeSize` times the node\'s; ' +
    '`node.stripeFrame`, four fractions "top right bottom left" (`node.stripeFrame.0` to `.3` each one; a side not ' +
    "given is 0, and four zeros draw the whole band), keeps only that rim of each band.";

const NODE_OUTER_BORDER_CAVEAT =
    "A second ring outside the node's border, `node.outerBorderOffset` beyond the border's outer edge " +
    "(Cytoscape.js's outline): drawn only with a width above 0. Widths and the offset are in the units " +
    "of `node.borderWidth`; `node.outerBorderCount` draws that many rings, each the offset beyond the one before.";

const NODE_SHADOW_CAVEAT =
    "A shadow drawn beneath the node: the node's own shape in `node.shadowColor`, moved by `node.shadowOffsetX` " +
    "(right) and `node.shadowOffsetY` (down), its edge fading over `node.shadowBlur` on each side, as yEd draws a " +
    "node's drop shadow. Drawn only with a `node.shadowOpacity` above 0. Lengths are in the units of `node.size`.";

const NODE_RAISED_BORDER_CAVEAT =
    "Strips along the inside of the node's edge that make it look raised: `node.raisedBorderLightColor` on its left " +
    "and top, `node.raisedBorderDarkColor` on its bottom and right, cut to the node's outline. Drawn only with a " +
    "`node.raisedBorderWidth` above 0, in the units of `node.borderWidth`, on a flat shape, in the 2D view only: " +
    "the 3D view draws nothing for it.";

const ARROW_CAPTION_CAVEAT =
    "A caption is drawn at that end of the edge, beside its cap where it has one; an end drawn with " +
    'no arrow (`edge.arrowTail` "none", the default) carries its caption all the same. The words ' +
    "are what switch a caption on, so a layer that writes only the caption's appearance and no " +
    "words draws nothing.";

/**
 * What a node tooltip narrows, written once and read by both of its channels.
 *
 * A tooltip is not part of the picture: it is drawn when the pointer arrives over a node and
 * taken down when the pointer leaves, so a graph at rest carries none however many layers write
 * one. That is the whole difference between a tooltip and a label, and it is the first thing a
 * consumer needs to know, because a layer that writes a tooltip and changes nothing on screen
 * looks exactly like a layer that did not land.
 *
 * The words are what switch a tooltip on, on the same terms as a label: `node.tooltipStyle`
 * written with no `node.tooltip` beneath it says how a tooltip should look without asking for
 * one, and nothing is drawn.
 */
const NODE_TOOLTIP_CAVEAT =
    "A tooltip is drawn on hover and only on hover, so a graph at rest shows none: a layer that " +
    "writes one changes nothing until a reader points at the node. The words are what switch it " +
    "on, so a layer that writes only the tooltip's appearance and no words draws nothing.";

/** What an edge tooltip narrows: the node tooltip's terms, drawn where the pointer met the line. */
const EDGE_TOOLTIP_CAVEAT =
    "A tooltip is drawn on hover and only on hover, so a graph at rest shows none: a layer that " +
    "writes one changes nothing until a reader points at the edge, and it is drawn where the " +
    "pointer met the line. The words are what switch it on, so a layer that writes only the " +
    "tooltip's appearance and no words draws nothing.";

/**
 * The color an edge's line is drawn in by default, which is also the color of both arrow caps:
 * an unset cap color follows the line it caps.
 */
const EDGE_LINE_DEFAULT_COLOR =
    typeof defaultEdgeStyle.line?.color === "string" ? colorToHex(defaultEdgeStyle.line.color) : undefined;

/** The eight channels of one arrow end: `edge.arrowHead`, `edge.arrowHeadSize` and so on. */
type ArrowEndChannel<End extends "Head" | "Tail"> =
    `edge.arrow${End}${"" | "Size" | "Width" | "Side" | "OutlineWidth" | "Position" | "Gap" | "Stack" | "Color" | "FillColor" | "Opacity" | "Image" | "Text" | "TextStyle" | "TextSize" | "TextLetterSize" | "TextFont" | "TextColor" | "TextWeight" | "TextOpacity" | "TextDistance" | "TextRotation" | "TextOffsetX" | "TextOffsetY"}`;

/**
 * The eight channels of one arrow end, in table order. The head's and the tail's differ only in
 * their names, their style paths and the tail's type default (an edge of a directed graph draws a head and no tail),
 * so they are written once here and a change to one end cannot miss the other.
 * @param end - Which end of the edge.
 * @returns The end's channels: type, size, position, color, opacity, caption and caption style.
 */
function arrowEndChannels<End extends "Head" | "Tail">(end: End): Record<ArrowEndChannel<End>, ChannelDescriptor> {
    const id = (suffix: string): { channel: Channel; target: "edge" } => ({
        channel: `edge.arrow${end}${suffix}` as Channel,
        target: "edge",
    });
    const rows: ChannelDescriptor[] = [
        {
            ...id(""),
            plainName: `Arrow ${end}`,
            shortName: end,
            group: "arrows",
            // The head's default is what a DIRECTED graph draws; an undirected graph draws no
            // head until a layer sets one (see `EDGE_BASE_DIRECTED` in StylePainter).
            default: end === "Tail" ? "none" : "normal",
            accepts: "enum",
            values: ARROW_VALUES,
            stylePath: `arrow${end}.type`,
            renderable: true,
        },
        {
            ...id("Size"),
            plainName: `Arrow ${end} Size`,
            shortName: `${end} size`,
            group: "arrows",
            default: 1,
            accepts: "number",
            min: 0,
            stylePath: `arrow${end}.size`,
            renderable: true,
        },
        {
            ...id("Width"),
            plainName: `Arrow ${end} Width`,
            shortName: `${end} width`,
            group: "arrows",
            default: 1,
            accepts: "number",
            min: 0,
            stylePath: `arrow${end}.width`,
            renderable: true,
        },
        {
            ...id("Side"),
            plainName: `Arrow ${end} Side`,
            shortName: `${end} side`,
            group: "arrows",
            accepts: "enum",
            values: ARROW_SIDE_VALUES,
            stylePath: `arrow${end}.side`,
            renderable: true,
            caveat:
                "Draws only the half of the cap on one side of its line, cut along the line: left or right " +
                "looking along the line toward the cap's tip. Unset, the whole cap.",
        },
        {
            ...id("OutlineWidth"),
            plainName: `Arrow ${end} Outline Width`,
            shortName: `${end} outline width`,
            group: "arrows",
            default: 0,
            accepts: "number",
            min: 0,
            stylePath: `arrow${end}.outlineWidth`,
            renderable: true,
            caveat:
                "How thick an open cap's outline is drawn, in the line's own width units: the line's width strokes " +
                "it with the line's pen. Unset or 0, the cap's own thin frame. Only open caps draw it.",
        },
        {
            ...id("Position"),
            plainName: `Arrow ${end} Position`,
            shortName: `${end} position`,
            group: "arrows",
            default: 0,
            accepts: "number",
            min: 0,
            max: 1,
            stylePath: `arrow${end}.position`,
            renderable: true,
        },
        {
            ...id("Gap"),
            plainName: `Arrow ${end} Gap`,
            shortName: `${end} gap`,
            group: "arrows",
            default: 0,
            accepts: "number",
            stylePath: `arrow${end}.gap`,
            renderable: true,
            caveat:
                "How far from its node the cap is drawn, as a multiple of the cap's own length along its line; the " +
                "line stops there too. 0 puts the cap against the node; below 0 it overlaps the node.",
        },
        {
            ...id("Stack"),
            plainName: `Arrow ${end} Stack`,
            shortName: `${end} stack`,
            group: "arrows",
            accepts: "text",
            stylePath: `arrow${end}.stack`,
            renderable: true,
            caveat:
                "More caps drawn in a row behind this one, nearest first, each from where the one before it ends; " +
                "the line stops at the last. Cap types separated by spaces, each optionally followed by :left or " +
                ":right, then * and its size, then x and its width, then o and its outline width: `dot normal`, " +
                "`open-diamond:left*1.2`. " +
                "Unset, the cap alone.",
        },
        {
            ...id("Color"),
            plainName: `Arrow ${end} Color`,
            shortName: `${end} color`,
            group: "arrows",
            default: EDGE_LINE_DEFAULT_COLOR,
            accepts: "color",
            // Edge.ts draws an arrow in `arrow<End>.color ?? line.color`.
            follows: "edge.color",
            stylePath: `arrow${end}.color`,
            renderable: true,
        },
        {
            ...id("FillColor"),
            plainName: `Arrow ${end} Fill Color`,
            shortName: `${end} fill color`,
            group: "arrows",
            accepts: "color",
            stylePath: `arrow${end}.fillColor`,
            renderable: true,
            caveat:
                "The color an open cap's inside is filled with, inside its outline, which keeps the cap's color. " +
                "Unset, the inside is empty. Only open caps draw it.",
        },
        {
            ...id("Opacity"),
            plainName: `Arrow ${end} Opacity`,
            shortName: `${end} opacity`,
            group: "arrows",
            default: 1,
            accepts: "number",
            min: 0,
            max: 1,
            stylePath: `arrow${end}.opacity`,
            renderable: true,
        },
        {
            ...id("Image"),
            plainName: `Arrow ${end} Image`,
            shortName: `${end} image`,
            group: "arrows",
            accepts: "text",
            stylePath: `arrow${end}.image`,
            renderable: true,
            caveat:
                "The picture an `image` cap draws, a URL or a data URL, standing on the line with its top " +
                "edge across the tip; a cap of another type ignores it.",
        },
        {
            ...id("Text"),
            plainName: `Arrow ${end} Caption`,
            shortName: `${end} caption`,
            group: "arrows",
            accepts: "text",
            stylePath: `arrow${end}.text.text`,
            renderable: true,
            caveat: ARROW_CAPTION_CAVEAT,
        },
        {
            ...id("TextStyle"),
            plainName: `Arrow ${end} Caption Style`,
            shortName: `${end} caption style`,
            group: "arrows",
            accepts: "labelStyle",
            stylePath: `arrow${end}.text`,
            renderable: true,
            caveat: ARROW_CAPTION_CAVEAT,
        },
        {
            ...id("TextSize"),
            plainName: `Arrow ${end} Caption Size`,
            shortName: `${end} caption size`,
            group: "arrows",
            accepts: "number",
            min: 1,
            stylePath: `arrow${end}.text.fontSize`,
            renderable: true,
            caveat: ARROW_CAPTION_CAVEAT,
        },
        {
            ...id("TextLetterSize"),
            plainName: `Arrow ${end} Caption Letter Size`,
            shortName: `${end} caption letter size`,
            group: "arrows",
            accepts: "number",
            min: 0,
            stylePath: `arrow${end}.text.letterSize`,
            renderable: true,
            caveat: ARROW_CAPTION_CAVEAT,
        },
        {
            ...id("TextFont"),
            plainName: `Arrow ${end} Caption Font`,
            shortName: `${end} caption font`,
            group: "arrows",
            accepts: "text",
            stylePath: `arrow${end}.text.font`,
            renderable: true,
            caveat: ARROW_CAPTION_CAVEAT,
        },
        {
            ...id("TextColor"),
            plainName: `Arrow ${end} Caption Color`,
            shortName: `${end} caption color`,
            group: "arrows",
            accepts: "color",
            stylePath: `arrow${end}.text.textColor`,
            renderable: true,
            caveat: ARROW_CAPTION_CAVEAT,
        },
        {
            ...id("TextWeight"),
            plainName: `Arrow ${end} Caption Weight`,
            shortName: `${end} caption weight`,
            group: "arrows",
            accepts: "enum",
            values: LABEL_WEIGHT_VALUES,
            stylePath: `arrow${end}.text.fontWeight`,
            renderable: true,
            caveat: ARROW_CAPTION_CAVEAT,
        },
        {
            ...id("TextOpacity"),
            plainName: `Arrow ${end} Caption Opacity`,
            shortName: `${end} caption opacity`,
            group: "arrows",
            accepts: "number",
            min: 0,
            max: 1,
            stylePath: `arrow${end}.text.textOpacity`,
            renderable: true,
            caveat: ARROW_CAPTION_CAVEAT,
        },
        {
            ...id("TextDistance"),
            plainName: `Arrow ${end} Caption Distance`,
            shortName: `${end} caption distance`,
            group: "arrows",
            accepts: "number",
            stylePath: `arrow${end}.textDistance`,
            renderable: true,
            caveat:
                "Unset, the caption hangs beside the cap at this end. Set, it is centered on the line this " +
                "far from where the line leaves this end's node, in scene units, as Cytoscape.js draws its " +
                "source and target labels.",
        },
        {
            ...id("TextRotation"),
            plainName: `Arrow ${end} Caption Rotation`,
            shortName: `${end} caption rotation`,
            group: "arrows",
            accepts: "number",
            angle: true,
            stylePath: `arrow${end}.text.rotation`,
            renderable: true,
            caveat: "How far the caption is turned, in degrees clockwise on screen about its own middle; unset, level.",
        },
        {
            ...id("TextOffsetX"),
            plainName: `Arrow ${end} Caption Offset X`,
            shortName: `${end} caption offset x`,
            group: "arrows",
            accepts: "number",
            stylePath: `arrow${end}.text.offsetX`,
            renderable: true,
            caveat: "How far the caption is moved right of where it sits, in scene units, on screen.",
        },
        {
            ...id("TextOffsetY"),
            plainName: `Arrow ${end} Caption Offset Y`,
            shortName: `${end} caption offset y`,
            group: "arrows",
            accepts: "number",
            stylePath: `arrow${end}.text.offsetY`,
            renderable: true,
            caveat: "How far the caption is moved down from where it sits, in scene units, on screen.",
        },
    ];

    return Object.fromEntries(rows.map((row) => [row.channel, row])) as Record<ArrowEndChannel<End>, ChannelDescriptor>;
}

/** The six channels of a cap drawn part-way along the line: `edge.arrowMiddleHead`, `edge.arrowMiddleHeadSize` and so on. */
type ArrowMidChannel<End extends "MiddleHead" | "MiddleTail"> =
    `edge.arrow${End}${"" | "Size" | "Width" | "Side" | "OutlineWidth" | "Position" | "Color" | "FillColor" | "Opacity" | "Image"}`;

/**
 * The channels of a cap drawn part-way along the line, pointing toward the target (`MiddleHead`) or the source
 * (`MiddleTail`): the end cap's own, less its caption, with no cap and the middle of the line by default.
 * @param end - Which of the two.
 * @returns Its channels: type, size, width, position, color and opacity.
 */
function arrowMidChannels<End extends "MiddleHead" | "MiddleTail">(
    end: End,
): Record<ArrowMidChannel<End>, ChannelDescriptor> {
    const from = end === "MiddleHead" ? "Head" : "Tail";
    const plain = end === "MiddleHead" ? "Middle Head" : "Middle Tail";
    const rows = Object.values(arrowEndChannels(from))
        // a middle cap has no caption, no gap from a node it does not touch, and no row of caps behind it
        .filter((row) => {
            const suffix = row.channel.slice(`edge.arrow${from}`.length);
            return !suffix.startsWith("Text") && suffix !== "Gap" && suffix !== "Stack";
        })
        .map((row): ChannelDescriptor => {
            const suffix = row.channel.slice(`edge.arrow${from}`.length);
            return {
                ...row,
                channel: `edge.arrow${end}${suffix}` as Channel,
                plainName: row.plainName.replace(`Arrow ${from}`, `Arrow ${plain}`),
                shortName: row.shortName.replace(from, plain),
                stylePath: row.stylePath?.replace(`arrow${from}`, `arrow${end}`),
                ...(suffix === "" ? { default: "none" } : {}),
                ...(suffix === "Position" ? { default: 0.5 } : {}),
            };
        });

    return Object.fromEntries(rows.map((row) => [row.channel, row])) as Record<ArrowMidChannel<End>, ChannelDescriptor>;
}

/**
 * The label channels that write one field of a label style. An edge text's box is measured against a fixed band
 * (`LabelStyle.box`), so `edge.labelBox` is one too.
 */
type LabelFieldChannel<Target extends "node" | "edge"> =
    `${Target}.label${"Color" | "Size" | "LetterSize" | "Font" | "Weight" | "Italic" | "Underline" | "WrapWidth" | "WrapTrailingSpace" | "WrapSkipEndSpace" | "WrapUnkerned" | "WrapEllipsis" | "WrapAnywhere" | "WrapSpaceCount" | "MaxLines" | "MaxLinesEllipsis" | "RunAlign" | "MinScreenSize" | "OnTop" | "Rotation" | "Background" | "Outline" | "OutlineWidth" | "Border" | "BorderWidth" | "Opacity" | "BackgroundOpacity" | "OutlineOpacity" | "BorderOpacity" | "Padding" | "CornerRadius" | "LineHeight" | "LineBox" | "BorderAlign" | "BorderStyle" | "BackgroundShape" | "Image" | "ImageWidth" | "ImageHeight" | "ImageOffsetX" | "ImageOffsetY" | "OffsetX" | "OffsetY" | "ShiftX" | "ShiftY" | "ShiftOf" | "GapOf" | "Box"}`;

/** The field of a label style each label field channel writes, by the channel's suffix. */
const LABEL_FIELD_OF_SUFFIX = {
    Color: "color",
    Size: "sizePx",
    LetterSize: "letterSize",
    Font: "font",
    Weight: "weight",
    Italic: "italic",
    Underline: "underline",
    WrapWidth: "wrapWidth",
    WrapTrailingSpace: "wrapTrailingSpace",
    WrapSkipEndSpace: "wrapSkipEndSpace",
    WrapUnkerned: "wrapUnkerned",
    WrapEllipsis: "wrapEllipsis",
    WrapAnywhere: "wrapAnywhere",
    WrapSpaceCount: "wrapSpaceCount",
    MaxLines: "maxLines",
    MaxLinesEllipsis: "maxLinesEllipsis",
    RunAlign: "runAlign",
    MinScreenSize: "minScreenSize",
    OnTop: "onTop",
    Rotation: "rotation",
    Background: "background",
    Outline: "outline",
    OutlineWidth: "outlineWidth",
    Border: "borderColor",
    BorderWidth: "borderWidth",
    Opacity: "opacity",
    BackgroundOpacity: "backgroundOpacity",
    OutlineOpacity: "outlineOpacity",
    BorderOpacity: "borderOpacity",
    Padding: "boxPadding",
    CornerRadius: "cornerRadius",
    LineHeight: "lineHeight",
    LineBox: "lineBox",
    BorderAlign: "borderAlign",
    BorderStyle: "borderStyle",
    BackgroundShape: "backgroundShape",
    Image: "image",
    ImageWidth: "imageWidth",
    ImageHeight: "imageHeight",
    ImageOffsetX: "imageOffsetX",
    ImageOffsetY: "imageOffsetY",
    OffsetX: "offsetX",
    OffsetY: "offsetY",
    ShiftX: "shiftX",
    ShiftY: "shiftY",
    ShiftOf: "shiftOf",
    GapOf: "gapOf",
    Box: "box",
} as const satisfies Record<string, LabelFieldName & keyof LabelStyle>;

/**
 * A label style field one channel writes on its own: see {@link labelFieldOf}.
 * @since 3.58.0
 */
export type LabelFieldName =
    | "background"
    | "backgroundOpacity"
    | "backgroundShape"
    | "borderAlign"
    | "borderColor"
    | "borderOpacity"
    | "borderStyle"
    | "borderWidth"
    | "box"
    | "boxPadding"
    | "color"
    | "cornerRadius"
    | "declutter"
    | "font"
    | "gapOf"
    | "image"
    | "imageHeight"
    | "imageOffsetX"
    | "imageOffsetY"
    | "imageWidth"
    | "italic"
    | "letterSize"
    | "lineBox"
    | "lineHeight"
    | "location"
    | "maxLines"
    | "maxLinesEllipsis"
    | "minNodeScreenSize"
    | "minScreenSize"
    | "offsetX"
    | "offsetY"
    | "onTop"
    | "opacity"
    | "outline"
    | "outlineOpacity"
    | "outlineWidth"
    | "rotation"
    | "runAlign"
    | "shiftOf"
    | "shiftX"
    | "shiftY"
    | "sizePx"
    | "textAlign"
    | "underline"
    | "weight"
    | "wrapAnywhere"
    | "wrapEllipsis"
    | "wrapSkipEndSpace"
    | "wrapSpaceCount"
    | "wrapTrailingSpace"
    | "wrapUnkerned"
    | "wrapWidth";

/** Every way `labelTextAlign` lines up a label's lines. */
const LABEL_TEXT_ALIGN_VALUES: readonly LabelTextAlign[] = ["left", "center", "right"];

/**
 * How a label's lines line up with one another, one field of the label style like the label field channels.
 * @param target - Nodes or edges.
 * @returns The channel.
 */
function labelTextAlignChannel(target: "node" | "edge"): ChannelDescriptor {
    const Target = target === "node" ? "Node" : "Edge";
    return {
        channel: `${target}.labelTextAlign`,
        target,
        plainName: `${Target} Label Text Align`,
        shortName: "Label text align",
        group: "text",
        stylePath: "label.textAlign",
        renderable: true,
        accepts: "enum",
        values: LABEL_TEXT_ALIGN_VALUES,
        caveat:
            "Lines up the lines of a label of more than one line with one another: their left edges, their " +
            "middles or their right edges. The label's place against its node or edge is `labelStyle`'s location.",
    };
}

/** Every place `labelLocation` puts a label. */
const LABEL_LOCATION_VALUES: readonly LabelLocation[] = [
    "top",
    "top-right",
    "top-left",
    "left",
    "center",
    "right",
    "bottom",
    "bottom-left",
    "bottom-right",
    "inside-top",
    "inside-bottom",
    "inside-left",
    "inside-right",
    "inside-top-left",
    "inside-top-right",
    "inside-bottom-left",
    "inside-bottom-right",
    "automatic",
];

/**
 * Where a label sits against its node or edge, one field of the label style like the label field channels, so a
 * layer can bind it to a column and give each element its own place.
 * @param target - Nodes or edges.
 * @returns The channel.
 */
function labelLocationChannel(target: "node" | "edge"): ChannelDescriptor {
    const Target = target === "node" ? "Node" : "Edge";
    return {
        channel: `${target}.labelLocation`,
        target,
        plainName: `${Target} Label Location`,
        shortName: "Label location",
        group: "text",
        stylePath: "label.location",
        renderable: true,
        accepts: "enum",
        values: LABEL_LOCATION_VALUES,
        caveat:
            "Where the label sits against its node or edge: beyond a side or a corner, in the middle, or inside " +
            "a node against a side or in a corner. The same field as `labelStyle`'s location.",
    };
}

/** What the external label channels draw, written once and read by each. */
const XLABEL_CAVEAT =
    "A second label drawn outside the node, in the label's font, size and color (Graphviz's `xlabel`): " +
    "against the node's top left corner, or where a Graphviz layout placed it. The words switch it on.";

/** What the edge external label channels draw, written once and read by each. */
const EDGE_XLABEL_CAVEAT =
    "A second label drawn beside the line's middle, in the label's font, size and color (Graphviz's `xlabel` " +
    "beside a `label`): up and left of the middle, or where a Graphviz layout placed it. The words switch it on.";

/** Every order `node.labelDeclutter` takes. */
const LABEL_DECLUTTER_VALUES: readonly LabelDeclutterOrder[] = ["degree", "size"];

/**
 * The one label field channel of nodes alone: edge labels are never decluttered, so an
 * `edge.labelDeclutter` would paint nothing.
 */
const NODE_LABEL_DECLUTTER: ChannelDescriptor = {
    channel: "node.labelDeclutter",
    target: "node",
    plainName: "Node Label Declutter",
    shortName: "Label declutter",
    group: "text",
    stylePath: "label.declutter",
    renderable: true,
    accepts: "enum",
    values: LABEL_DECLUTTER_VALUES,
    caveat:
        "Hides the label where its words would overlap a node label kept before it: a selected " +
        "node's first, then the node with more edges (`degree`) or the larger label and then the " +
        "larger node (`size`). Decided again whenever the camera, a label or a node moves.",
};

/**
 * The six label field channels of one target: color, size, font, weight, italic and wrap width.
 *
 * Each is ONE FIELD of the label style, which is what lets a rule drive it: a whole label style
 * is a bag of fields no scale produces, while a size is a number a column can be read into. The
 * value lands in the same label style `labelStyle` writes, field by field, so a layer that binds
 * `node.labelSize` above a layer that sets `node.labelStyle` changes the size and nothing else.
 * Like `labelStyle`, none carries a default: unset, a label is not drawn at all.
 * @param target - Nodes or edges.
 * @returns The channels.
 */
function labelFieldChannels<Target extends "node" | "edge">(
    target: Target,
): Record<LabelFieldChannel<Target>, ChannelDescriptor> {
    const Target = target === "node" ? "Node" : "Edge";
    const row = (
        suffix: keyof typeof LABEL_FIELD_OF_SUFFIX,
        words: string,
        rest: Pick<ChannelDescriptor, "accepts"> & Partial<ChannelDescriptor>,
    ): ChannelDescriptor => ({
        channel: `${target}.label${suffix}` as Channel,
        target,
        plainName: `${Target} Label ${words}`,
        shortName: `Label ${words.toLowerCase()}`,
        group: "text",
        stylePath: `label.${LABEL_STYLE_PATH_OF_SUFFIX[suffix]}`,
        renderable: true,
        ...rest,
    });
    const rows = [
        row("Color", "Color", { accepts: "color" }),
        row("Size", "Size", { accepts: "number", min: 1 }),
        row("LetterSize", "Letter Size", { accepts: "number", min: 0 }),
        row("Font", "Font", { accepts: "text" }),
        row("Weight", "Weight", { accepts: "enum", values: LABEL_WEIGHT_VALUES }),
        row("Italic", "Italic", { accepts: "boolean" }),
        row("Underline", "Underline", {
            accepts: "boolean",
            caveat: "A line drawn under the words, in their color, as long as each line of them.",
        }),
        row("WrapWidth", "Wrap Width", { accepts: "number", min: 0 }),
        row("WrapTrailingSpace", "Wrap Trailing Space", { accepts: "boolean" }),
        row("WrapSkipEndSpace", "Wrap Skip End Space", { accepts: "boolean" }),
        row("WrapUnkerned", "Wrap Unkerned", { accepts: "boolean" }),
        row("WrapEllipsis", "Wrap Ellipsis", {
            accepts: "boolean",
            caveat: "A line wider than the wrap width is cut to fit, with an ellipsis after it, in place of wrapping.",
        }),
        row("WrapAnywhere", "Wrap Anywhere", {
            accepts: "boolean",
            caveat: "A line may break between any two letters, filling each line to the wrap width.",
        }),
        row("WrapSpaceCount", "Wrap Space Count", {
            accepts: "number",
            min: 0,
            caveat:
                "How many blanks one blank between two words counts as against the wrap width; it is still " +
                "drawn once. Unset, one.",
        }),
        row("MaxLines", "Max Lines", {
            accepts: "number",
            min: 1,
            integer: true,
            caveat: "The most lines drawn; the lines past it are cut. Unset, every line.",
        }),
        row("MaxLinesEllipsis", "Max Lines Ellipsis", {
            accepts: "boolean",
            caveat:
                "Whether the last line Max Lines keeps runs on with the rest of its line, cut with an ellipsis; " +
                "off, the lines past it are dropped as they are. Unset, on.",
        }),
        row("RunAlign", "Run Align", {
            accepts: "enum",
            values: LABEL_RUN_ALIGN_VALUES,
            caveat:
                'Where runs of different sizes in one line of label markup meet: "baseline" puts their ' +
                'alphabetic baselines on one line, "hanging" their hanging baselines, so their tops line ' +
                'up (vis-network\'s labels below a node), "middle" their middles. Unset, "baseline".',
        }),
        // Screen pixels, never scaled with the graph: a size below which the label is not drawn.
        row("MinScreenSize", "Min Screen Size", { accepts: "number", min: 0 }),
        row("OnTop", "On Top", { accepts: "boolean" }),
        row("Rotation", "Rotation", { accepts: "number", angle: true }),
        row("Background", "Background", {
            accepts: "color",
            caveat: "The color of a panel drawn behind the label's words, as a program's label background is.",
        }),
        // The outline's color switches it on; a width of 0 switches it off.
        row("Outline", "Outline", { accepts: "color" }),
        // No minimum: a channel takes exactly the numbers its schema path (`label.textOutlineWidth`) takes.
        row("OutlineWidth", "Outline Width", {
            accepts: "number",
            caveat:
                "How far the outline reaches out from each letter's edge, in pixels of the label drawn at its " +
                "own size (`labelSize`). 0 draws none.",
        }),
        row("Border", "Border", {
            accepts: "color",
            caveat: "The color of a line drawn round the panel behind the label's words; `labelBorderWidth` sets how thick.",
        }),
        // No minimum: a channel takes exactly the numbers its schema path (`label.borderWidth`) takes.
        row("BorderWidth", "Border Width", {
            accepts: "number",
            caveat:
                "How thick the line round the panel behind the label's words is, in pixels of the label drawn at " +
                "its own size (`labelSize`). 0 draws none.",
        }),
        row("Opacity", "Opacity", {
            accepts: "number",
            min: 0,
            max: 1,
            caveat: "How opaque the label's words are, over their color's own alpha: 0 draws none.",
        }),
        row("BackgroundOpacity", "Background Opacity", {
            accepts: "number",
            min: 0,
            max: 1,
            caveat: "How opaque the panel behind the label's words is, over its color's own alpha: 0 draws none.",
        }),
        row("OutlineOpacity", "Outline Opacity", {
            accepts: "number",
            min: 0,
            max: 1,
            caveat: "How opaque the outline round the label's letters is, over its color's own alpha: 0 draws none.",
        }),
        row("BorderOpacity", "Border Opacity", {
            accepts: "number",
            min: 0,
            max: 1,
            caveat:
                "How opaque the line round the panel behind the label's words is, over its color's own alpha: 0 " +
                "draws none.",
        }),
        row("Padding", "Padding", {
            accepts: "number",
            min: 0,
            caveat:
                "How far the panel behind the label's words (its background and border) reaches past the words' " +
                "line box on every side, in pixels of the label drawn at its own size (`labelSize`); 0 puts the " +
                "border against the words. Unset, the label style's margins and padding decide.",
        }),
        row("CornerRadius", "Corner Radius", {
            accepts: "number",
            caveat:
                "How far the corners of the panel behind the label's words are rounded, in pixels of the label " +
                "drawn at its own size (`labelSize`). Unset, square corners.",
        }),
        row("LineHeight", "Line Height", {
            accepts: "number",
            caveat:
                "How tall one line of the label is, as a multiple of its font's ascent plus descent: 1 is a line " +
                "box exactly as tall as the font. Unset, 1.2.",
        }),
        row("LineBox", "Line Box", {
            accepts: "enum",
            values: LABEL_LINE_BOX_VALUES,
            caveat:
                'What one line of the label is as tall as, before Line Height multiplies it: "font", its font\'s ' +
                'ascent plus descent; "size", its font size, as CSS and Cytoscape.js measure a line, the letters ' +
                'reaching past it; "glyphs", its letters\' own ink, as Cytoscape.js `text-metrics: glyph` does. ' +
                'Unset, "font".',
        }),
        row("BorderAlign", "Border Align", {
            accepts: "enum",
            values: LABEL_BORDER_ALIGN_VALUES,
            caveat:
                'Where the line round the panel behind the label\'s words is drawn: "outside", all of it past the ' +
                'panel\'s edge; "center", centered on that edge, half over the panel, as a canvas strokes a box ' +
                '(a double border\'s outer line; its inner line lies inside the panel). Unset, "outside".',
        }),
        row("BorderStyle", "Border Style", {
            accepts: "enum",
            values: LABEL_BORDER_STYLE_VALUES,
            caveat:
                'How the line round the panel behind the label\'s words is drawn: "solid", one line; "double", the ' +
                "line drawn again inside it, one line's width in, as Cytoscape.js draws a double text border. " +
                'Unset, "solid".',
        }),
        row("BackgroundShape", "Background Shape", {
            accepts: "enum",
            values: LABEL_BACKGROUND_SHAPE_VALUES,
            caveat:
                'The shape of the panel behind the label\'s words and its border: "rectangle" (rounded by Corner ' +
                'Radius), or "circle", a disc as wide as the panel is tall, or as tall as it is wide, whichever is ' +
                'less, centered on it. Unset, "rectangle".',
        }),
        row("Image", "Image", {
            accepts: "text",
            caveat:
                "The URL of a picture drawn in the label beside or behind its words (yEd's label icon), centered on " +
                "the words' middle unless Image Offset X and Y move it. Unset, none.",
        }),
        row("ImageWidth", "Image Width", {
            accepts: "number",
            min: 0,
            caveat: "How wide the label's picture is drawn, in the label's units (its font size's). Unset, its font size.",
        }),
        row("ImageHeight", "Image Height", {
            accepts: "number",
            min: 0,
            caveat: "How tall the label's picture is drawn, in the label's units. Unset, its font size.",
        }),
        row("ImageOffsetX", "Image Offset X", {
            accepts: "number",
            caveat: "How far right of the words' middle the label's picture's middle is, in the label's units.",
        }),
        row("ImageOffsetY", "Image Offset Y", {
            accepts: "number",
            caveat: "How far below the words' middle the label's picture's middle is, in the label's units.",
        }),
        row("OffsetX", "Offset X", {
            accepts: "number",
            caveat: "How far the label is moved to the right of where its location puts it, in the scene's units.",
        }),
        row("OffsetY", "Offset Y", {
            accepts: "number",
            caveat: "How far the label is moved down from where its location puts it, in the scene's units.",
        }),
        row("ShiftX", "Shift X", {
            accepts: "number",
            caveat:
                "How far the label is moved to the right again, as a fraction of its own width: -0.5 puts its " +
                "right edge where its middle was.",
        }),
        row("ShiftY", "Shift Y", {
            accepts: "number",
            caveat: "How far the label is moved down again, as a fraction of its own height.",
        }),
        row("ShiftOf", "Shift Of", {
            accepts: "enum",
            values: LABEL_SHIFT_OF_VALUES,
            caveat:
                'What Shift X and Shift Y are fractions of: "box", the label\'s whole box with the margins round ' +
                'its words, or "words", its words alone, as a program that anchors a label\'s text places it. ' +
                'Unset, "box".',
        }),
        row("GapOf", "Gap Of", {
            accepts: "enum",
            values: LABEL_SHIFT_OF_VALUES,
            caveat:
                'What a label outside its node is placed against the node by: "box", the label\'s whole box with ' +
                'the margins round its words, or "words", its words\' own font box, as Cytoscape.js puts a label ' +
                'outside its node. Unset, "box".',
        }),
        row("Box", "Box", {
            accepts: "enum",
            values: LABEL_BOX_VALUES,
            caveat:
                'What the label\'s box is sized to: "words", round its words, an inside label too large for its ' +
                'node being centered; "words-at-side", round its words, an inside label staying against the side ' +
                'it names however large it is; "target-width", as "words-at-side" and at least as wide as its ' +
                'target, a band across it; "words-in-target", round its words, moved by Text Align inside that ' +
                "band. The band is a node's width, or six of an edge text's line heights. Unset, \"words\".",
        }),
    ];

    return Object.fromEntries(rows.map((entry) => [entry.channel, entry])) as Record<
        LabelFieldChannel<Target>,
        ChannelDescriptor
    >;
}

/** Where each label field lands in a parsed style's label block, in the renderer's spelling. */
const LABEL_STYLE_PATH_OF_SUFFIX: Readonly<Record<keyof typeof LABEL_FIELD_OF_SUFFIX, string>> = {
    ...LABEL_FIELD_OF_SUFFIX,
    Color: "textColor",
    Size: "fontSize",
    Weight: "fontWeight",
    Italic: "fontStyle",
    Background: "backgroundColor",
    Outline: "textOutlineColor",
    OutlineWidth: "textOutlineWidth",
    Opacity: "textOpacity",
    OutlineOpacity: "textOutlineOpacity",
};

/** Every weight the `labelWeight` channels take. */
const LABEL_WEIGHT_VALUES: readonly LabelWeightValue[] = [
    "normal",
    "bold",
    "100",
    "200",
    "300",
    "500",
    "600",
    "800",
    "900",
];

/** Every place the `labelRunAlign` channels take. */
const LABEL_RUN_ALIGN_VALUES: readonly LabelRunAlignValue[] = ["baseline", "hanging", "middle"];

/** Every value the `labelLineBox` channels take. */
const LABEL_LINE_BOX_VALUES: readonly LabelLineBoxValue[] = ["font", "size", "glyphs"];

/** Every value the `labelBorderAlign` channels take. */
const LABEL_BORDER_ALIGN_VALUES: readonly LabelBorderAlignValue[] = ["outside", "center"];

/** Every value the `labelBorderStyle` channels take. */
const LABEL_BORDER_STYLE_VALUES: readonly LabelBorderStyleValue[] = ["solid", "double"];

/** Every value the `labelBackgroundShape` channels take. */
const LABEL_BACKGROUND_SHAPE_VALUES: readonly LabelBackgroundShapeValue[] = ["rectangle", "circle"];

/** Every value the `labelShiftOf` channels take. */
const LABEL_SHIFT_OF_VALUES: readonly LabelShiftOfValue[] = ["box", "words"];

/** Every box the `labelBox` channels take. */
const LABEL_BOX_VALUES: readonly LabelBoxValue[] = ["words", "words-at-side", "target-width", "words-in-target"];

/**
 * A node label field channel: an edge label belongs to no node, so an
 * `edge.labelMinNodeScreenSize` would paint nothing.
 */
const NODE_LABEL_MIN_NODE_SCREEN_SIZE: ChannelDescriptor = {
    channel: "node.labelMinNodeScreenSize",
    target: "node",
    plainName: "Node Label Min Node Screen Size",
    default: 0,
    shortName: "Label min node screen size",
    group: "text",
    stylePath: "label.minNodeScreenSize",
    renderable: true,
    accepts: "number",
    min: 0,
    caveat:
        "Hides the label while its node is drawn smaller than this many screen pixels across (the smaller of " +
        "its width and height), as sigma.js hides the label of a node drawn under its " +
        "`labelRenderedSizeThreshold`. Decided again whenever the camera moves. Unset or 0, the node's size " +
        "never hides its label.",
};

/** The external label's own look channels, each one field of `node.xlabelStyle`. */
const XLABEL_LOOK = /^node\.xlabel(Color|Font|Weight|Italic)$/;
type XlabelLookSuffix = "Color" | "Font" | "Weight" | "Italic";

/**
 * One of the external label's own look channels: a field of its style, unset the label's.
 * @param suffix - The field's suffix.
 * @param accepts - What it takes.
 * @param path - Where it lands in the parsed style's external label block.
 * @param what - What it sets, for the caveat.
 * @returns The descriptor.
 */
function xlabelLook(
    suffix: XlabelLookSuffix,
    accepts: ChannelDescriptor["accepts"],
    path: string,
    what: string,
): ChannelDescriptor {
    return {
        channel: `node.xlabel${suffix}` as Channel,
        target: "node",
        plainName: `Node External Label ${suffix}`,
        shortName: `External label ${suffix.toLowerCase()}`,
        group: "text",
        accepts,
        stylePath: `xlabel.${path}`,
        renderable: true,
        caveat: `The external label's own ${what}, one field of its style (\`node.xlabelStyle\`). Unset, the label's.`,
    };
}

/**
 * Where a label field channel writes: the label style channel it lands in and the field.
 *
 * A label field channel (`node.labelColor`, `edge.labelSize`, ...) sets one field of a label style
 * on its own, and is the one a field varies through, since a whole label style cannot be bound to
 * data. A settings panel that edits a label style field by field reads this to find the channel
 * that varies a field, instead of copying the names.
 * @param channel - Any channel.
 * @returns The style channel and the field, or undefined for a channel that is not a label field.
 * @since 3.58.0
 * @example
 * ```ts
 * import { labelFieldOf } from "@graphty/graphty-element/catalog";
 * labelFieldOf("node.labelColor"); // { into: "node.labelStyle", field: "color" }
 * labelFieldOf("node.labelSize"); // { into: "node.labelStyle", field: "sizePx" }
 * ```
 */
export function labelFieldOf(channel: Channel):
    | {
          /** The label style channel the field lands in. */
          readonly into: Channel;
          /** The field of that style the channel sets. */
          readonly field: LabelFieldName;
      }
    | undefined {
    if (channel === "node.labelDeclutter") {
        return { into: "node.labelStyle", field: "declutter" };
    }

    if (channel === "node.labelMinNodeScreenSize") {
        return { into: "node.labelStyle", field: "minNodeScreenSize" };
    }

    if (channel === "node.labelLocation" || channel === "edge.labelLocation") {
        return { into: channel === "node.labelLocation" ? "node.labelStyle" : "edge.labelStyle", field: "location" };
    }

    const own = XLABEL_LOOK.exec(channel);
    if (own !== null) {
        return { into: "node.xlabelStyle", field: LABEL_FIELD_OF_SUFFIX[own[1] as XlabelLookSuffix] };
    }

    if (channel === "node.labelTextAlign" || channel === "edge.labelTextAlign") {
        return { into: channel === "node.labelTextAlign" ? "node.labelStyle" : "edge.labelStyle", field: "textAlign" };
    }

    const match =
        /^(node|edge)\.label(Color|Size|LetterSize|Font|Weight|Italic|Underline|WrapWidth|WrapTrailingSpace|WrapSkipEndSpace|WrapUnkerned|WrapEllipsis|WrapAnywhere|WrapSpaceCount|MaxLines|MaxLinesEllipsis|RunAlign|MinScreenSize|OnTop|Rotation|Background|Outline|OutlineWidth|Border|BorderWidth|Opacity|BackgroundOpacity|OutlineOpacity|BorderOpacity|Padding|CornerRadius|LineHeight|LineBox|BorderAlign|BorderStyle|BackgroundShape|Image|ImageWidth|ImageHeight|ImageOffsetX|ImageOffsetY|OffsetX|OffsetY|ShiftX|ShiftY|ShiftOf|GapOf|Box)$/.exec(
            channel,
        );

    if (match === null) {
        return undefined;
    }

    const suffix = match[2] as keyof typeof LABEL_FIELD_OF_SUFFIX;

    return { into: `${match[1]}.labelStyle` as Channel, field: LABEL_FIELD_OF_SUFFIX[suffix] };
}

/**
 * The field channels of the text kinds other than a label: a tooltip's, an external label's and
 * an arrow caption's, each writing one field of its own label style.
 */
type TextField = readonly [string, { readonly into: Channel; readonly field: LabelFieldName }];
const OTHER_TEXT_FIELDS: ReadonlyMap<string, { readonly into: Channel; readonly field: LabelFieldName }> = new Map<
    string,
    { readonly into: Channel; readonly field: LabelFieldName }
>([
    ...(
        [
            ["Size", "sizePx"],
            ["Color", "color"],
            ["Background", "background"],
        ] as const
    ).flatMap(([suffix, field]): TextField[] =>
        (["node", "edge"] as const).map((target): TextField => [
            `${target}.tooltip${suffix}`,
            { into: `${target}.tooltipStyle` as Channel, field },
        ]),
    ),
    ...(["node", "edge"] as const).flatMap((target) =>
        (
            [
                ["Location", "location"],
                ["OffsetX", "offsetX"],
                ["OffsetY", "offsetY"],
            ] as const
        ).map(([suffix, field]): TextField => [
            `${target}.xlabel${suffix}`,
            { into: `${target}.xlabelStyle` as Channel, field },
        ]),
    ),
    // How an external label's lines line up; its color, font, weight and italic are labelFieldOf's.
    ["node.xlabelTextAlign", { into: "node.xlabelStyle", field: "textAlign" }],
    ...(["Head", "Tail"] as const).flatMap((end) =>
        (
            [
                ["Size", "sizePx"],
                ["LetterSize", "letterSize"],
                ["Font", "font"],
                ["Color", "color"],
                ["Weight", "weight"],
                ["Opacity", "opacity"],
                ["Rotation", "rotation"],
                ["OffsetX", "offsetX"],
                ["OffsetY", "offsetY"],
                ["Background", "background"],
            ] as const
        ).map(([suffix, field]): TextField => [
            `edge.arrow${end}Text${suffix}`,
            { into: `edge.arrow${end}TextStyle` as Channel, field },
        ]),
    ),
]);

/**
 * The text and the field one channel sets, for every text kind: a label's field channels (as
 * {@link labelFieldOf} answers), a tooltip's (`node.tooltipSize` the `sizePx` of
 * `node.tooltipStyle`), an external label's (`node.xlabelLocation`) and an arrow caption's
 * (`edge.arrowHeadTextFont`). Absent for a channel that sets no text field, such as a caption's
 * distance from its node.
 *
 * It is a fact for a style editor, which offers each as a field of its text's style. A tooltip's,
 * an external label's and a caption's field channels are painted by their own style paths, which
 * draw the same field.
 * @param channel - The channel.
 * @returns The text's style channel and the field, or undefined.
 * @since 3.62.0
 * @example
 * ```ts
 * textFieldOf("edge.arrowHeadTextFont"); // { into: "edge.arrowHeadTextStyle", field: "font" }
 * ```
 */
export function textFieldOf(channel: Channel):
    | {
          /** The text's style channel the field lands in. */
          readonly into: Channel;
          /** The field of that style the channel sets. */
          readonly field: LabelFieldName;
      }
    | undefined {
    return OTHER_TEXT_FIELDS.get(channel) ?? labelFieldOf(channel);
}

/**
 * The label style one painted label field stands for: `{ sizePx: 12 }` for a size of 12.
 * @param field - The field.
 * @param painted - What the field's channel painted; a color arrives resolved.
 * @returns The one-field label style.
 */
export function labelPatchOf(field: LabelFieldName, painted: unknown): LabelStyle {
    const color =
        field === "color" || field === "background" || field === "outline" || field === "borderColor"
            ? asColorValue(painted)
            : null;

    return { [field]: color === null ? painted : color.hex };
}

/**
 * Stack one label style over another, field by field, the way the repaint does.
 *
 * A layer that names one field has said nothing about the others: `{color}` stacked over
 * `{sizePx: 24}` is a red label at 24 px, not a red label at the default size. A field set to
 * undefined says nothing either. The result is a new object whenever there is something beneath,
 * because a painted value is shared by every element its layer painted. A style that names a look other than the
 * one beneath drops the fields that look beneath set, so it draws its own look and nothing of the other.
 * @param held - What the layers beneath painted, or undefined.
 * @param over - What this layer paints.
 * @returns The merged label style.
 */
export function mergeLabelStyle(held: unknown, over: object): object {
    if (typeof held !== "object" || held === null) {
        return over;
    }

    // A style naming another look starts from it, not from the look beneath (Text over a Card is plain).
    const merged: Record<string, unknown> = {
        ...leavingLook(held as Record<string, unknown>, (over as { look?: unknown }).look),
    };

    for (const [field, value] of Object.entries(over)) {
        if (value !== undefined) {
            merged[field] = value;
        }
    }

    return merged;
}

/**
 * What a model node is, read by `node.model`.
 */
const NODE_MODEL_CAVEAT =
    "Draws the node as a 3D model: an asset id from `session.assets` or a URL. The model is fitted " +
    "to the box a node of the same size would fill, centered and lit; `node.shape` is drawn while it " +
    "loads and if it fails. A URL a layer added or updated by the page's code names is fetched at " +
    "once; a URL from a project file, an AI command, a template, an encoding or an expression waits " +
    "for the reader (`session.network`) unless its host is allowed. `node.color` applies only with " +
    "`node.modelTint`.";

/**
 * What a node border is, written once and read by its three channels.
 */
const NODE_BORDER_CAVEAT =
    "A border is a ring drawn OUTSIDE the node's fill, so it never covers it, and an edge " +
    "stops at its outer edge; `node.borderPosition` sets whether the fill is the node's size or shrinks inside it. Its width is in the units of `node.size` and is drawn only when it is " +
    "above 0. A flat shape's border follows its outline in every view; a solid's follows the " +
    "outline it shows from the front and turns to face the camera in a 3D view; an edge stops at it.";

/** How a reader says a node measures along each axis. */
const EXTENT_ADJECTIVE = { width: "wide", height: "tall", depth: "deep" } as const;

/**
 * One of the three channels that set a node's drawn extent along an axis.
 * @param name - The channel's last word: width, height or depth.
 * @param axis - The axis it measures along.
 * @returns The descriptor.
 */
function extentChannel(name: "width" | "height" | "depth", axis: "x" | "y" | "z"): ChannelDescriptor {
    const title = `${name[0].toUpperCase()}${name.slice(1)}`;

    return {
        channel: `node.${name}`,
        target: "node",
        plainName: `Node ${title}`,
        shortName: title,
        group: "shape",
        accepts: "number",
        min: 0,
        stylePath: `shape.${name}`,
        renderable: true,
        caveat:
            `The node's drawn extent along ${axis}, in the units of \`node.size\`: a node of ${name} 4 ` +
            `is as ${EXTENT_ADJECTIVE[name]} as a node of size 4 is across. ` +
            "Unset, the node keeps its shape's own proportions at its size.",
    };
}

/**
 * What hiding an element by style does and does not do, read by both `visible` channels.
 *
 * A style can take an element off the picture and nothing more. The element stays in the graph:
 * it is counted, laid out, kept in the selection and measured by every run, unlike an element a
 * visibility filter removes. Only its drawing (and so its picking) stops.
 */
const VISIBLE_CAVEAT =
    "Hiding by style stops the drawing only: the element is still counted, laid out, selectable " +
    "and measured, and a hidden element cannot be clicked because nothing is drawn to click. A " +
    "visibility filter is what takes an element out of the graph on screen.";

/**
 * A label's size per world unit: the label plane is `size / 48` world units tall per line
 * (`RichTextLabel`), so the default 48 draws a line as tall as a size-1 sphere node.
 */
const LABEL_SIZE_PER_WORLD_UNIT = 48;

/**
 * The three looks of one block of words that vary per element: size, text color and background.
 *
 * The same three fields sit in the block's label style; these channels exist so a layer can bind
 * them to a value (label size by degree), which a label style -- one shared bag of fields -- cannot.
 * Written after the block's label style, so a bound size wins over a size the style names.
 * @param base - The block's channel, such as `node.label` or `edge.arrowHeadText`.
 * @param target - What the block belongs to.
 * @param block - Where the block's style sits, such as `label` or `arrowHead.text`.
 * @param plainName - The block's name a person reads, such as "Node Label".
 * @param shortName - The same, once the target is said, in sentence case, such as "Label".
 * @param caveat - The block's own caveat, when it has one.
 * @param background - The panel the block is drawn on by default, when it has one (a tooltip's white).
 * @returns The three descriptors.
 */
function textLookChannels<Base extends string>(
    base: Base,
    target: "node" | "edge",
    block: string,
    plainName: string,
    shortName: string,
    caveat?: string,
    background?: string,
): Record<`${Base}${"Size" | "Color" | "Background"}`, ChannelDescriptor> {
    const shared = { target, group: "text" as const, renderable: true, ...(caveat === undefined ? {} : { caveat }) };
    const rows: ChannelDescriptor[] = [
        {
            ...shared,
            channel: `${base}Size` as Channel,
            plainName: `${plainName} Size`,
            shortName: `${shortName} size`,
            default: LABEL_SIZE_PER_WORLD_UNIT,
            accepts: "number",
            min: 1,
            perWorldUnit: LABEL_SIZE_PER_WORLD_UNIT,
            stylePath: `${block}.fontSize`,
        },
        {
            ...shared,
            channel: `${base}Color` as Channel,
            plainName: `${plainName} Text Color`,
            shortName: `${shortName} text color`,
            default: "#000000",
            accepts: "color",
            stylePath: `${block}.textColor`,
        },
        {
            ...shared,
            channel: `${base}Background` as Channel,
            plainName: `${plainName} Background`,
            shortName: `${shortName} background`,
            // With no background color of its own, the text is drawn on nothing: "none" says so.
            ...(background === undefined ? { off: EFFECT_OFF } : { default: background }),
            accepts: "color",
            stylePath: `${block}.backgroundColor`,
        },
    ];

    return Object.fromEntries(rows.map((row) => [row.channel, row])) as Record<
        `${Base}${"Size" | "Color" | "Background"}`,
        ChannelDescriptor
    >;
}

/** The two `visible` channels and the bindable text looks, keyed by channel. */
const LOOK_AND_VISIBILITY = {
    "node.visible": {
        channel: "node.visible",
        target: "node",
        plainName: "Node Visible",
        shortName: "Shown",
        group: "shape",
        default: true,
        accepts: "boolean",
        stylePath: "visible",
        renderable: true,
        caveat: VISIBLE_CAVEAT,
    } satisfies ChannelDescriptor,
    ...textLookChannels("node.label", "node", "label", "Node Label", "Label"),
    ...textLookChannels("node.tooltip", "node", "tooltip", "Node Tooltip", "Tooltip", NODE_TOOLTIP_CAVEAT, "#FFFFFF"),
    "edge.visible": {
        channel: "edge.visible",
        target: "edge",
        plainName: "Edge Visible",
        shortName: "Shown",
        group: "line",
        default: true,
        accepts: "boolean",
        stylePath: "visible",
        renderable: true,
        caveat: VISIBLE_CAVEAT,
    } satisfies ChannelDescriptor,
    ...textLookChannels("edge.label", "edge", "label", "Edge Label", "Label"),
    ...textLookChannels("edge.tooltip", "edge", "tooltip", "Edge Tooltip", "Tooltip", EDGE_TOOLTIP_CAVEAT, "#FFFFFF"),
    ...textLookChannels(
        "edge.arrowHeadText",
        "edge",
        "arrowHead.text",
        "Arrow Head Caption",
        "Head caption",
        ARROW_CAPTION_CAVEAT,
    ),
    ...textLookChannels(
        "edge.arrowTailText",
        "edge",
        "arrowTail.text",
        "Arrow Tail Caption",
        "Tail caption",
        ARROW_CAPTION_CAVEAT,
    ),
};

/** What the shader list channels draw, written once and read by both. */
const SHADER_CAVEAT =
    "Each entry uses one shader at a place: `paint` and `replace` draw one per element, the highest " +
    "winning; every other place stacks, at most four per element. `off: true` removes a shader the " +
    "layers beneath put on these elements.";

/**
 * The shader list channel of one target.
 * @param target - Nodes or edges.
 * @returns The channel.
 */
function shaderChannel(target: "node" | "edge"): ChannelDescriptor {
    return {
        channel: `${target}.shaders`,
        target,
        plainName: `${target === "node" ? "Node" : "Edge"} shaders`,
        shortName: "Shaders",
        // An edge's shaders sit in its line group: they paint the line or run along it.
        group: target === "node" ? "effects" : "line",
        accepts: "shaderUses",
        stylePath: "shaders",
        renderable: true,
        caveat: SHADER_CAVEAT,
        shaderTarget: target,
    };
}

/** How label sampling and decluttering treat a label list's further labels, by target. */
const LABEL_LIST_THINNING = {
    node:
        "Label sampling (`labels.sampleCell`) holds them back with the node's label; label decluttering " +
        "(`labels.declutter`) shows or hides them with it.",
    edge: "Label decluttering (`labels.declutter`) thins them with the edge's other texts.",
} as const;

/**
 * A node's or an edge's label list: several labels, merged by id.
 * @param target - Nodes or edges.
 * @returns The descriptor.
 */
function labelListChannel(target: "node" | "edge"): ChannelDescriptor {
    return {
        channel: `${target}.labels`,
        target,
        plainName: `${target === "node" ? "Node" : "Edge"} Labels`,
        shortName: "Labels",
        group: "text",
        accepts: "labelEntries",
        stylePath: "labels",
        renderable: true,
        caveat:
            `Several labels on one ${target}, each { id, name?, text?, style?, off? }; the element never draws a name, ` +
            `it keeps and saves it for an editor to show. Entries merge by id across ` +
            `layers, field by field; \`${target}.labelStyle\` and the label field channels are the base style ` +
            `of every entry. The entry with id "label" is \`${target}.label\`'s own label; an entry with no text draws its words. ` +
            `A field of one label varies by data through the encode key "${target}.labels.<id>.<field>". ` +
            `At most ${String(LABEL_CAP)} further labels are drawn per element. ${LABEL_LIST_THINNING[target]}`,
    };
}

/**
 * A label padding channel of a node that grows to hold its label.
 * @param axis - Which padding: "X" or "Y".
 * @param sides - The sides it is added on, in words.
 * @returns The descriptor.
 */
function labelPaddingChannel(axis: "X" | "Y", sides: string): ChannelDescriptor {
    return {
        channel: `node.labelPadding${axis}`,
        target: "node",
        plainName: `Node Label Padding ${axis}`,
        shortName: `Label padding ${axis}`,
        group: "shape",
        default: 0,
        accepts: "number",
        min: 0,
        stylePath: `shape.labelPadding${axis}`,
        renderable: true,
        caveat:
            `The space ${sides} the label's box, each, in the units of \`node.size\`, when the node ` +
            "grows to hold its label (`node.labelFit`). Without `node.labelFit` it changes nothing.",
    };
}

/** A node's or an edge's underlay (drawn beneath it) or overlay (drawn over it). */
type HaloKind = "underlay" | "overlay";

/** The channels of a node's underlay or overlay: `node.underlayColor` and so on. */
type NodeHaloChannel<K extends HaloKind> = `node.${K}${"Color" | "Opacity" | "Padding" | "Shape" | "CornerRadius"}`;

/** The channels of an edge's overlay: `edge.overlayColor` and so on (the band beneath the line is `edge.outline*`). */
type EdgeHaloChannel<K extends HaloKind> = `edge.${K}${"Color" | "Opacity" | "Padding"}`;

/**
 * The channels of an underlay (a filled band or shape drawn beneath a node or an edge, Cytoscape.js
 * `underlay-*`) or an overlay (the same drawn over it, `overlay-*`): its color, its opacity, how far
 * it reaches past the element, and for a node its shape and corner radius.
 * @param target - Nodes or edges.
 * @param kind - Beneath or over.
 * @returns The channels, in table order.
 */
function haloChannels(target: "node" | "edge", kind: HaloKind): ChannelDescriptor[] {
    const Kind = kind === "underlay" ? "Underlay" : "Overlay";
    const where = kind === "underlay" ? "beneath" : "over";
    const at = target === "node" ? kind : `line.${kind}`;
    const views = kind === "overlay" ? ", in the 2D view only." : ".";
    const caveat =
        target === "node"
            ? `A filled shape drawn ${where} the node, \`node.${kind}Padding\` beyond its box on every side ` +
              `(in the units of \`node.size\`), as Cytoscape.js draws its ${kind}. Drawn only with an ` +
              "opacity above 0, in the 2D view only; unset, its shape is the node's own, and a solid shape is " +
              "drawn as its flat silhouette."
            : `A band drawn ${where} the edge's line along its whole length, twice \`edge.${kind}Padding\` ` +
              `wide (in the line's width units) whatever the line's own width, as Cytoscape.js draws its ` +
              `${kind}. Drawn only with an opacity above 0${views}`;
    const row = (suffix: string, rest: Partial<ChannelDescriptor>): ChannelDescriptor =>
        ({
            channel: `${target}.${kind}${suffix}` as Channel,
            target,
            plainName: `${target === "node" ? "Node" : "Edge"} ${Kind} ${suffix.replaceAll(/([a-z])([A-Z])/g, "$1 $2")}`,
            shortName: `${Kind} ${suffix.replaceAll(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()}`,
            group: target === "node" ? "shape" : "line",
            stylePath: `${at}.${suffix.charAt(0).toLowerCase()}${suffix.slice(1)}`,
            renderable: true,
            caveat,
            ...rest,
        }) as ChannelDescriptor;
    const rows = [
        row("Color", { default: "#000000", accepts: "color" }),
        row("Opacity", { default: 0, accepts: "number", min: 0, max: 1 }),
        row("Padding", { default: 0, accepts: "number", min: 0 }),
    ];
    if (target === "node") {
        rows.push(
            row("Shape", { accepts: "enum", values: NODE_SHAPE_VALUES }),
            row("CornerRadius", { accepts: "number", min: 0 }),
        );
    }
    return rows;
}

/**
 * The halo channels keyed by name, for the table.
 * @param target - Nodes or edges.
 * @param kind - Beneath or over.
 * @returns The descriptors by channel.
 */
function haloRows<K extends HaloKind>(
    target: "node" | "edge",
    kind: K,
): Record<NodeHaloChannel<K> | EdgeHaloChannel<K>, ChannelDescriptor> {
    return Object.fromEntries(haloChannels(target, kind).map((row) => [row.channel, row])) as Record<
        NodeHaloChannel<K> | EdgeHaloChannel<K>,
        ChannelDescriptor
    >;
}

/**
 * Every channel as declared, before the defaults the element's default styles state are read in.
 *
 * The table is keyed by channel, so a channel added to the union without an entry here is a
 * compile error rather than a channel nothing knows how to paint.
 */
const DECLARED: Readonly<Record<Channel, ChannelDescriptor>> = {
    "node.color": {
        channel: "node.color",
        target: "node",
        plainName: "Node Color",
        shortName: "Color",
        group: "color",
        accepts: "color",
        stylePath: "texture.color",
        renderable: true,
    },
    "node.size": {
        channel: "node.size",
        target: "node",
        plainName: "Node Size",
        shortName: "Size",
        group: "shape",
        accepts: "number",
        min: 0,
        exclusiveMin: true,
        stylePath: "shape.size",
        renderable: true,
    },
    "node.sizeMode": {
        channel: "node.sizeMode",
        target: "node",
        plainName: "Node Size Mode",
        shortName: "Size mode",
        group: "shape",
        default: "scale",
        accepts: "enum",
        values: NODE_SIZE_MODE_VALUES,
        stylePath: "shape.sizeMode",
        // "uniform" fits every node to the default icosphere's extent, which "scale" already draws for an icosphere
        // and for every node it fits (NodeMesh.isFitted): a flat shape, or one with a width, height, depth or planar.
        valueDrawnWhen: {
            uniform: [
                {
                    channel: "node.shape",
                    values: NODE_SHAPE_VALUES.filter((shape) => !isFlatShape(shape) && shape !== "icosphere"),
                },
                { channel: "node.width", unset: true },
                { channel: "node.height", unset: true },
                { channel: "node.depth", unset: true },
                { channel: "node.planar", values: ["false"] },
            ],
        },
        renderable: true,
    },
    "node.sizeSpace": {
        channel: "node.sizeSpace",
        target: "node",
        plainName: "Node Size Space",
        shortName: "Size space",
        group: "shape",
        default: "scene",
        accepts: "enum",
        values: NODE_SIZE_SPACE_VALUES,
        stylePath: "shape.sizeSpace",
        // drawn at the camera's pivot depth: only a 3D perspective view has depths to differ
        valueViews: { pivot: ["3d"] },
        renderable: true,
    },
    "node.shape": {
        channel: "node.shape",
        target: "node",
        plainName: "Node Shape",
        shortName: "Type",
        group: "shape",
        accepts: "enum",
        values: NODE_SHAPE_VALUES,
        stylePath: "shape.type",
        renderable: true,
    },
    "node.label": {
        channel: "node.label",
        target: "node",
        plainName: "Node Label",
        shortName: "Label",
        group: "text",
        accepts: "text",
        stylePath: "label.text",
        renderable: true,
    },
    "node.labelStyle": {
        channel: "node.labelStyle",
        target: "node",
        plainName: "Node Label Style",
        shortName: "Label style",
        group: "text",
        accepts: "labelStyle",
        stylePath: "label",
        renderable: true,
    },
    ...labelFieldChannels("node"),
    "node.labelDeclutter": NODE_LABEL_DECLUTTER,
    "node.labelMinNodeScreenSize": NODE_LABEL_MIN_NODE_SCREEN_SIZE,
    "node.labelTextAlign": labelTextAlignChannel("node"),
    "node.labelLocation": labelLocationChannel("node"),
    "node.tooltip": {
        channel: "node.tooltip",
        target: "node",
        plainName: "Node Tooltip",
        shortName: "Tooltip",
        group: "text",
        accepts: "text",
        stylePath: "tooltip.text",
        renderable: true,
        caveat: NODE_TOOLTIP_CAVEAT,
    },
    "node.tooltipStyle": {
        channel: "node.tooltipStyle",
        target: "node",
        plainName: "Node Tooltip Style",
        shortName: "Tooltip style",
        group: "text",
        accepts: "labelStyle",
        stylePath: "tooltip",
        renderable: true,
        caveat: NODE_TOOLTIP_CAVEAT,
    },
    "node.opacity": {
        channel: "node.opacity",
        target: "node",
        plainName: "Node Opacity",
        shortName: "Opacity",
        group: "color",
        default: 1,
        accepts: "number",
        min: 0,
        max: 1,
        stylePath: "texture.color.opacity",
        renderable: true,
    },
    "node.glow": {
        channel: "node.glow",
        target: "node",
        plainName: "Node Glow",
        shortName: "Glow",
        group: "effects",
        // The color to start a glow with. A glow is drawn only once a style names a color.
        default: DEFAULT_GLOW_COLOR,
        accepts: "color",
        stylePath: "effect.glow.color",
        off: EFFECT_OFF,
        renderable: true,
    },
    "node.glowStrength": {
        channel: "node.glowStrength",
        target: "node",
        plainName: "Node Glow Strength",
        shortName: "Glow strength",
        group: "effects",
        // What a glow with no strength is drawn at (NodeEffects). A strength of 0 draws no glow.
        default: 1,
        accepts: "number",
        min: 0,
        suggestedMax: 4,
        step: 0.1,
        stylePath: "effect.glow.strength",
        renderable: true,
    },
    "node.wireframe": {
        channel: "node.wireframe",
        target: "node",
        plainName: "Node Wireframe",
        shortName: "Wireframe",
        group: "effects",
        default: false,
        // Off draws nothing: a wireframe starts on.
        start: true,
        accepts: "boolean",
        stylePath: "effect.wireframe",
        renderable: true,
    },
    "node.meshDetail": {
        channel: "node.meshDetail",
        target: "node",
        plainName: "Node Mesh Detail",
        shortName: "Mesh detail",
        group: "shape",
        default: "full",
        accepts: "enum",
        values: NodeMeshDetails.options,
        min: 1,
        stylePath: "shape.detail",
        renderable: true,
        caveat:
            'How finely a round shape is tessellated. "full" draws the shape\'s own mesh; "low" draws a ' +
            "sphere as an icosphere of one subdivision and every other round shape (cylinder, cone, " +
            "capsule, torus, torus knot, icosphere) with 8 segments around; a whole number is the segment " +
            "count (an icosphere's subdivisions). Shapes drawn with flat faces (box, the polyhedra, goldberg, " +
            "geodesic, the flat shapes) and registered shapes look the same either way. A wireframe draws " +
            "every triangle, so a low-detail mesh is what makes a wireframe sphere read as a clean globe.",
    },
    "node.flat": {
        channel: "node.flat",
        target: "node",
        plainName: "Node Flat Shading",
        shortName: "Flat shaded",
        group: "effects",
        default: false,
        accepts: "boolean",
        stylePath: "effect.flatShaded",
        renderable: true,
        caveat:
            "Flat shading gives every triangle one normal, so a curved shape (sphere, cylinder, " +
            "cone, capsule, torus) is lit as visible facets; on a sphere they are a few pixels wide " +
            "until a node is drawn large. A shape already drawn with flat faces " +
            "(box, the polyhedra, icosphere, goldberg, geodesic) looks the same either way, and in " +
            "2D nodes are drawn unlit, so it changes nothing there.",
    },
    "node.unlit": {
        channel: "node.unlit",
        target: "node",
        plainName: "Node Unlit",
        shortName: "Unlit",
        group: "effects",
        default: false,
        accepts: "boolean",
        stylePath: "effect.unlit",
        renderable: true,
        caveat:
            "An unlit node is drawn in its own color everywhere, with no light and no shade, so a " +
            "sphere reads as a flat dot. In 2D every node is drawn unlit already, so it changes " +
            "nothing there.",
    },
    "node.width": extentChannel("width", "x"),
    "node.height": extentChannel("height", "y"),
    "node.depth": extentChannel("depth", "z"),
    "node.relativeExtents": {
        channel: "node.relativeExtents",
        target: "node",
        plainName: "Node Relative Extents",
        shortName: "Relative extents",
        group: "shape",
        default: false,
        accepts: "boolean",
        stylePath: "shape.relativeExtents",
        renderable: true,
        caveat:
            "When on, `node.width`, `node.height` and `node.depth` are multiples of `node.size`, so " +
            "a node 2 wide and 1 tall at size 1 is 4 wide and 2 tall at size 2: changing the size " +
            "keeps the stretch. Off (the default), they are extents in the units of `node.size`.",
    },
    "node.planar": {
        channel: "node.planar",
        target: "node",
        plainName: "Node Planar",
        shortName: "Planar",
        group: "shape",
        default: false,
        accepts: "boolean",
        stylePath: "shape.planar",
        renderable: true,
        caveat:
            "A planar node is drawn thin along z, as a flat shape facing a 2D camera. The flat shapes " +
            "(rectangle, ellipse, diamond and the rest) are always drawn thin; this makes a solid shape thin too.",
    },
    "node.zIndex": {
        channel: "node.zIndex",
        target: "node",
        plainName: "Node Z-Index",
        shortName: "Z-index",
        group: "shape",
        default: 0,
        accepts: "number",
        min: -1000,
        max: 0,
        stylePath: "shape.zIndex",
        renderable: true,
        caveat:
            "Drawing order in a 2D view, from -1000 to 0. A node below 0 is drawn " +
            "behind every edge and every node with a higher z-index, so a group (compound) node " +
            "drawn at -1 never hides its members. A 3D view moves a flat shape back the same way and " +
            "draws a solid one by real depth.",
    },
    "node.drawOrder": {
        channel: "node.drawOrder",
        target: "node",
        plainName: "Node Draw Order",
        shortName: "Draw order",
        group: "shape",
        accepts: "number",
        min: 0,
        max: 100,
        stylePath: "shape.drawOrder",
        renderable: true,
        caveat:
            "Which of two overlapping nodes is drawn on top in a 2D view, from 0 to 100: the higher " +
            "one. Every node with a draw order is drawn in front of the edges, and in front of every " +
            "node with none; a node with none is drawn as it always was. Only nodes at z-index 0 " +
            "are ordered, and 3D views draw by real depth and ignore it. Each distinct value is its " +
            "own source mesh, so a few levels keep instancing cheap.",
    },
    "node.onTop": {
        channel: "node.onTop",
        target: "node",
        plainName: "Node On Top",
        shortName: "On top",
        group: "shape",
        default: false,
        accepts: "boolean",
        stylePath: "shape.onTop",
        renderable: true,
        caveat:
            "Draws the node after the rest of the graph, in front of every edge and every node " +
            "without it, in 2D and 3D views alike, so edges meeting at it never cover it. Nodes " +
            "with it are drawn among themselves by depth. Each value is its own source mesh.",
    },
    "node.borderColor": {
        channel: "node.borderColor",
        target: "node",
        plainName: "Node Border Color",
        shortName: "Border color",
        group: "shape",
        default: "#000000",
        accepts: "color",
        stylePath: "border.color",
        renderable: true,
        caveat: NODE_BORDER_CAVEAT,
    },
    "node.borderWidth": {
        channel: "node.borderWidth",
        target: "node",
        plainName: "Node Border Width",
        shortName: "Border width",
        group: "shape",
        default: 0,
        accepts: "number",
        min: 0,
        stylePath: "border.width",
        renderable: true,
        caveat: NODE_BORDER_CAVEAT,
    },
    "node.borderScreenWidth": {
        channel: "node.borderScreenWidth",
        target: "node",
        plainName: "Node Border Screen Width",
        shortName: "Border screen width",
        group: "shape",
        accepts: "number",
        min: 0,
        stylePath: "border.screenWidth",
        renderable: true,
        caveat:
            "A border width in screen pixels, the same at every zoom, as vis-network draws its " +
            "borders: set, it is drawn in place of `node.borderWidth`, and never wider than the node. " +
            "The ring is rebuilt when a zoom changes its width on screen by more than a few percent.",
    },
    "node.borderOpacity": {
        channel: "node.borderOpacity",
        target: "node",
        plainName: "Node Border Opacity",
        shortName: "Border opacity",
        group: "shape",
        default: 1,
        accepts: "number",
        min: 0,
        max: 1,
        stylePath: "border.opacity",
        renderable: true,
        caveat: `${NODE_BORDER_CAVEAT} At opacity 0 no border is drawn.`,
    },
    "node.borderStyle": {
        channel: "node.borderStyle",
        target: "node",
        plainName: "Node Border Style",
        shortName: "Border style",
        group: "shape",
        default: "solid",
        accepts: "enum",
        values: NodeBorderStyles.options,
        stylePath: "border.style",
        renderable: true,
        caveat: NODE_BORDER_CAVEAT,
    },
    "node.borderPosition": {
        channel: "node.borderPosition",
        target: "node",
        plainName: "Node Border Position",
        shortName: "Border position",
        group: "shape",
        default: "outside",
        accepts: "enum",
        values: NodeBorderPositions.options,
        stylePath: "border.position",
        renderable: true,
        caveat:
            'Where the border sits against the node\'s size. "outside": the fill is the size and the ' +
            'ring is drawn beyond it. "center": the ring\'s middle runs along the size, as an SVG or ' +
            'canvas stroke does. "inside": the ring\'s outer edge is the size, so the node is drawn no ' +
            "larger than its size, as Cytoscape desktop draws it.",
    },
    "node.borderWaveAmplitude": {
        channel: "node.borderWaveAmplitude",
        target: "node",
        plainName: "Node Border Wave Amplitude",
        shortName: "Border wave amplitude",
        group: "shape",
        accepts: "number",
        min: 0,
        stylePath: "border.waveAmplitude",
        renderable: true,
        caveat:
            "How far a zigzag or sinewave border swings to either side of the ring's middle, in the units of " +
            "`node.borderWidth`. Set, the border's width is the thickness of the waving line and " +
            "`node.borderWavePeriod` how often it repeats; unset, a quarter of a set period, else the wave is " +
            "drawn within the ring. A sine " +
            "wave's periods are each drawn straight from where they start, so on a small node they loop out " +
            "past it, as Cytoscape desktop draws them.",
    },
    "node.borderWavePeriod": {
        channel: "node.borderWavePeriod",
        target: "node",
        plainName: "Node Border Wave Period",
        shortName: "Border wave period",
        group: "shape",
        accepts: "number",
        min: 0,
        stylePath: "border.wavePeriod",
        renderable: true,
        caveat:
            "How far round the node a zigzag or sinewave border runs before it repeats, in the units of " +
            "`node.borderWidth`. Unset or 0, it is four times `node.borderWaveAmplitude`; set with no amplitude, the " +
            "wave swings a quarter of it.",
    },
    "node.outerBorderColor": {
        channel: "node.outerBorderColor",
        target: "node",
        plainName: "Node Outer Border Color",
        shortName: "Outer border color",
        group: "shape",
        default: "#000000",
        accepts: "color",
        stylePath: "outerBorder.color",
        renderable: true,
        caveat: NODE_OUTER_BORDER_CAVEAT,
    },
    "node.outerBorderWidth": {
        channel: "node.outerBorderWidth",
        target: "node",
        plainName: "Node Outer Border Width",
        shortName: "Outer border width",
        group: "shape",
        default: 0,
        accepts: "number",
        min: 0,
        stylePath: "outerBorder.width",
        renderable: true,
        caveat: NODE_OUTER_BORDER_CAVEAT,
    },
    "node.outerBorderOpacity": {
        channel: "node.outerBorderOpacity",
        target: "node",
        plainName: "Node Outer Border Opacity",
        shortName: "Outer border opacity",
        group: "shape",
        default: 1,
        accepts: "number",
        min: 0,
        max: 1,
        stylePath: "outerBorder.opacity",
        renderable: true,
        caveat: NODE_OUTER_BORDER_CAVEAT,
    },
    "node.outerBorderStyle": {
        channel: "node.outerBorderStyle",
        target: "node",
        plainName: "Node Outer Border Style",
        shortName: "Outer border style",
        group: "shape",
        default: "solid",
        accepts: "enum",
        values: NodeBorderStyles.options,
        stylePath: "outerBorder.style",
        renderable: true,
        caveat: NODE_OUTER_BORDER_CAVEAT,
    },
    "node.outerBorderOffset": {
        channel: "node.outerBorderOffset",
        target: "node",
        plainName: "Node Outer Border Offset",
        shortName: "Outer border offset",
        group: "shape",
        default: 0,
        accepts: "number",
        stylePath: "outerBorder.offset",
        renderable: true,
        caveat: NODE_OUTER_BORDER_CAVEAT,
    },
    "node.outerBorderCount": {
        channel: "node.outerBorderCount",
        target: "node",
        plainName: "Node Outer Border Count",
        shortName: "Outer border count",
        group: "shape",
        default: 1,
        accepts: "number",
        min: 1,
        stylePath: "outerBorder.count",
        renderable: true,
        caveat: NODE_OUTER_BORDER_CAVEAT,
    },
    "node.raisedBorderWidth": {
        channel: "node.raisedBorderWidth",
        target: "node",
        plainName: "Node Raised Border Width",
        shortName: "Raised border width",
        group: "shape",
        default: 0,
        accepts: "number",
        min: 0,
        stylePath: "raisedBorder.width",
        renderable: true,
        caveat: NODE_RAISED_BORDER_CAVEAT,
    },
    "node.raisedBorderLightColor": {
        channel: "node.raisedBorderLightColor",
        target: "node",
        plainName: "Node Raised Border Light Color",
        shortName: "Raised border light color",
        group: "shape",
        default: "#FFFFFF",
        accepts: "color",
        stylePath: "raisedBorder.lightColor",
        renderable: true,
        caveat: NODE_RAISED_BORDER_CAVEAT,
    },
    "node.raisedBorderDarkColor": {
        channel: "node.raisedBorderDarkColor",
        target: "node",
        plainName: "Node Raised Border Dark Color",
        shortName: "Raised border dark color",
        group: "shape",
        default: "#000000",
        accepts: "color",
        stylePath: "raisedBorder.darkColor",
        renderable: true,
        caveat: NODE_RAISED_BORDER_CAVEAT,
    },
    "node.shadowColor": {
        channel: "node.shadowColor",
        target: "node",
        plainName: "Node Shadow Color",
        shortName: "Shadow color",
        group: "shape",
        default: "#000000",
        accepts: "color",
        stylePath: "shadow.color",
        renderable: true,
        caveat: NODE_SHADOW_CAVEAT,
    },
    "node.shadowOpacity": {
        channel: "node.shadowOpacity",
        target: "node",
        plainName: "Node Shadow Opacity",
        shortName: "Shadow opacity",
        group: "shape",
        default: 0,
        accepts: "number",
        min: 0,
        max: 1,
        stylePath: "shadow.opacity",
        renderable: true,
        caveat: NODE_SHADOW_CAVEAT,
    },
    "node.shadowBlur": {
        channel: "node.shadowBlur",
        target: "node",
        plainName: "Node Shadow Blur",
        shortName: "Shadow blur",
        group: "shape",
        default: 0,
        accepts: "number",
        min: 0,
        stylePath: "shadow.blur",
        renderable: true,
        caveat: NODE_SHADOW_CAVEAT,
    },
    "node.shadowOffsetX": {
        channel: "node.shadowOffsetX",
        target: "node",
        plainName: "Node Shadow Offset X",
        shortName: "Shadow offset X",
        group: "shape",
        default: 0,
        accepts: "number",
        stylePath: "shadow.offsetX",
        renderable: true,
        caveat: NODE_SHADOW_CAVEAT,
    },
    "node.shadowOffsetY": {
        channel: "node.shadowOffsetY",
        target: "node",
        plainName: "Node Shadow Offset Y",
        shortName: "Shadow offset Y",
        group: "shape",
        default: 0,
        accepts: "number",
        stylePath: "shadow.offsetY",
        renderable: true,
        caveat: NODE_SHADOW_CAVEAT,
    },
    ...haloRows("node", "underlay"),
    ...haloRows("node", "overlay"),
    "node.image": {
        channel: "node.image",
        target: "node",
        plainName: "Node Image",
        shortName: "Image",
        group: "shape",
        accepts: "text",
        stylePath: "image.src",
        renderable: true,
        caveat: NODE_IMAGE_CAVEAT,
    },
    "node.imageFallback": {
        channel: "node.imageFallback",
        target: "node",
        plainName: "Node Image Fallback",
        shortName: "Image fallback",
        group: "shape",
        accepts: "text",
        stylePath: "image.fallback",
        renderable: true,
        caveat: NODE_IMAGE_CAVEAT,
    },
    "node.imageFit": {
        channel: "node.imageFit",
        target: "node",
        plainName: "Node Image Fit",
        shortName: "Image fit",
        group: "shape",
        default: "contain",
        accepts: "enum",
        values: NODE_IMAGE_FIT_VALUES,
        stylePath: "image.fit",
        renderable: true,
        caveat: NODE_IMAGE_CAVEAT,
    },
    "node.imageWidth": {
        channel: "node.imageWidth",
        target: "node",
        plainName: "Node Image Width",
        shortName: "Image width",
        group: "shape",
        accepts: "number",
        min: 0,
        stylePath: "image.width",
        renderable: true,
        caveat: NODE_IMAGE_CAVEAT,
    },
    "node.imageHeight": {
        channel: "node.imageHeight",
        target: "node",
        plainName: "Node Image Height",
        shortName: "Image height",
        group: "shape",
        accepts: "number",
        min: 0,
        stylePath: "image.height",
        renderable: true,
        caveat: NODE_IMAGE_CAVEAT,
    },
    "node.imagePixelSize": {
        channel: "node.imagePixelSize",
        target: "node",
        plainName: "Node Image Pixel Size",
        shortName: "Image pixel size",
        group: "shape",
        accepts: "number",
        min: 0,
        stylePath: "image.pixelSize",
        renderable: true,
        caveat: NODE_IMAGE_CAVEAT,
    },
    "node.imagePositionX": {
        channel: "node.imagePositionX",
        target: "node",
        plainName: "Node Image Position X",
        shortName: "Image position x",
        group: "shape",
        default: 0.5,
        accepts: "number",
        stylePath: "image.positionX",
        renderable: true,
        caveat: NODE_IMAGE_CAVEAT,
    },
    "node.imagePositionY": {
        channel: "node.imagePositionY",
        target: "node",
        plainName: "Node Image Position Y",
        shortName: "Image position y",
        group: "shape",
        default: 0.5,
        accepts: "number",
        stylePath: "image.positionY",
        renderable: true,
        caveat: NODE_IMAGE_CAVEAT,
    },
    "node.imageOffsetX": {
        channel: "node.imageOffsetX",
        target: "node",
        plainName: "Node Image Offset X",
        shortName: "Image offset x",
        group: "shape",
        default: 0,
        accepts: "number",
        stylePath: "image.offsetX",
        renderable: true,
        caveat: NODE_IMAGE_CAVEAT,
    },
    "node.imageOffsetY": {
        channel: "node.imageOffsetY",
        target: "node",
        plainName: "Node Image Offset Y",
        shortName: "Image offset y",
        group: "shape",
        default: 0,
        accepts: "number",
        stylePath: "image.offsetY",
        renderable: true,
        caveat: NODE_IMAGE_CAVEAT,
    },
    "node.imageRepeat": {
        channel: "node.imageRepeat",
        target: "node",
        plainName: "Node Image Repeat",
        shortName: "Image repeat",
        group: "shape",
        default: "no-repeat",
        accepts: "enum",
        values: NODE_IMAGE_REPEAT_VALUES,
        stylePath: "image.repeat",
        renderable: true,
        caveat: NODE_IMAGE_CAVEAT,
    },
    "node.imageClip": {
        channel: "node.imageClip",
        target: "node",
        plainName: "Node Image Clip",
        shortName: "Image clip",
        group: "shape",
        default: "node",
        accepts: "enum",
        values: NODE_IMAGE_CLIP_VALUES,
        stylePath: "image.clip",
        renderable: true,
        caveat: NODE_IMAGE_CAVEAT,
    },
    "node.imageSmoothing": {
        channel: "node.imageSmoothing",
        target: "node",
        plainName: "Node Image Smoothing",
        shortName: "Image smoothing",
        group: "shape",
        default: true,
        accepts: "boolean",
        stylePath: "image.smoothing",
        renderable: true,
        caveat: NODE_IMAGE_CAVEAT,
    },
    "node.imageAutoSize": {
        channel: "node.imageAutoSize",
        target: "node",
        plainName: "Node Image Auto Size",
        shortName: "Image auto size",
        group: "shape",
        default: "proportional",
        accepts: "enum",
        values: NODE_IMAGE_AUTO_SIZE_VALUES,
        stylePath: "image.autoSize",
        renderable: true,
        caveat:
            'How an image drawn at a size of its own (`node.imageFit` "none") fills the side `node.imageWidth` or ' +
            '`node.imageHeight` leaves unset: "proportional" keeps the picture\'s proportions to the side given, ' +
            '"natural" draws it at the picture\'s own pixels times `node.imagePixelSize`, as Cytoscape.js draws ' +
            "a `background-width` with an `auto` height.",
    },
    "node.imageOpacity": {
        channel: "node.imageOpacity",
        target: "node",
        plainName: "Node Image Opacity",
        shortName: "Image opacity",
        group: "shape",
        default: 1,
        accepts: "number",
        min: 0,
        max: 1,
        stylePath: "image.opacity",
        renderable: true,
        caveat: NODE_IMAGE_CAVEAT,
    },
    "node.glyph": {
        channel: "node.glyph",
        target: "node",
        plainName: "Node Glyph",
        shortName: "Glyph",
        group: "shape",
        // An unset glyph draws nothing: a glyph starts as a letter.
        start: "A",
        accepts: "text",
        stylePath: "glyph.text",
        renderable: true,
        caveat: NODE_GLYPH_CAVEAT,
    },
    "node.glyphFont": {
        channel: "node.glyphFont",
        target: "node",
        plainName: "Node Glyph Font",
        shortName: "Glyph font",
        group: "shape",
        // What an unset glyph font draws in (NodeDecorationMesh's buildGlyph).
        default: "sans-serif",
        accepts: "text",
        stylePath: "glyph.font",
        renderable: true,
        caveat: NODE_GLYPH_CAVEAT,
    },
    "node.glyphSize": {
        channel: "node.glyphSize",
        target: "node",
        plainName: "Node Glyph Size",
        shortName: "Glyph size",
        group: "shape",
        accepts: "number",
        min: 0,
        stylePath: "glyph.size",
        renderable: true,
        caveat: NODE_GLYPH_CAVEAT,
    },
    "node.glyphWeight": {
        channel: "node.glyphWeight",
        target: "node",
        plainName: "Node Glyph Weight",
        shortName: "Glyph weight",
        group: "shape",
        default: 400,
        accepts: "number",
        min: 1,
        max: 1000,
        stylePath: "glyph.weight",
        renderable: true,
        caveat: NODE_GLYPH_CAVEAT,
    },
    "node.glyphColor": {
        channel: "node.glyphColor",
        target: "node",
        plainName: "Node Glyph Color",
        shortName: "Glyph color",
        group: "shape",
        default: "#000000",
        accepts: "color",
        stylePath: "glyph.color",
        renderable: true,
        caveat: NODE_GLYPH_CAVEAT,
    },
    "node.pieColors": {
        channel: "node.pieColors",
        target: "node",
        plainName: "Node Pie Colors",
        shortName: "Pie colors",
        group: "shape",
        accepts: "text",
        stylePath: "pie.colors",
        renderable: true,
        caveat: NODE_PIE_CAVEAT,
    },
    "node.pieSizes": {
        channel: "node.pieSizes",
        target: "node",
        plainName: "Node Pie Sizes",
        shortName: "Pie sizes",
        group: "shape",
        accepts: "text",
        stylePath: "pie.sizes",
        renderable: true,
        caveat: NODE_PIE_CAVEAT,
    },
    "node.pieOpacities": {
        channel: "node.pieOpacities",
        target: "node",
        plainName: "Node Pie Opacities",
        shortName: "Pie opacities",
        group: "shape",
        accepts: "text",
        stylePath: "pie.opacities",
        renderable: true,
        caveat: NODE_PIE_CAVEAT,
    },
    "node.pieRadius": {
        channel: "node.pieRadius",
        target: "node",
        plainName: "Node Pie Radius",
        shortName: "Pie radius",
        group: "shape",
        default: 1,
        accepts: "number",
        min: 0,
        stylePath: "pie.radius",
        renderable: true,
        caveat: NODE_PIE_CAVEAT,
    },
    "node.pieHole": {
        channel: "node.pieHole",
        target: "node",
        plainName: "Node Pie Hole",
        shortName: "Pie hole",
        group: "shape",
        default: 0,
        accepts: "number",
        min: 0,
        max: 1,
        stylePath: "pie.hole",
        renderable: true,
        caveat: NODE_PIE_CAVEAT,
    },
    "node.pieRotation": {
        channel: "node.pieRotation",
        target: "node",
        plainName: "Node Pie Rotation",
        shortName: "Pie rotation",
        group: "shape",
        default: 0,
        accepts: "number",
        angle: true,
        stylePath: "pie.rotation",
        renderable: true,
        caveat: NODE_PIE_CAVEAT,
    },
    "node.pieFitBox": {
        channel: "node.pieFitBox",
        target: "node",
        plainName: "Node Pie Fit Box",
        shortName: "Pie fit box",
        group: "shape",
        default: false,
        accepts: "boolean",
        stylePath: "pie.fitBox",
        renderable: true,
        caveat: NODE_PIE_CAVEAT,
    },
    "node.pieOffsetX": {
        channel: "node.pieOffsetX",
        target: "node",
        plainName: "Node Pie Offset X",
        shortName: "Pie offset x",
        group: "shape",
        default: 0,
        accepts: "number",
        stylePath: "pie.offsetX",
        renderable: true,
        caveat: NODE_PIE_CAVEAT,
    },
    "node.pieOffsetY": {
        channel: "node.pieOffsetY",
        target: "node",
        plainName: "Node Pie Offset Y",
        shortName: "Pie offset y",
        group: "shape",
        default: 0,
        accepts: "number",
        stylePath: "pie.offsetY",
        renderable: true,
        caveat: NODE_PIE_CAVEAT,
    },
    "node.stripeColors": {
        channel: "node.stripeColors",
        target: "node",
        plainName: "Node Stripe Colors",
        shortName: "Stripe colors",
        group: "shape",
        accepts: "text",
        stylePath: "stripes.colors",
        renderable: true,
        caveat: NODE_STRIPES_CAVEAT,
    },
    "node.stripeSizes": {
        channel: "node.stripeSizes",
        target: "node",
        plainName: "Node Stripe Sizes",
        shortName: "Stripe sizes",
        group: "shape",
        accepts: "text",
        stylePath: "stripes.sizes",
        renderable: true,
        caveat: NODE_STRIPES_CAVEAT,
    },
    "node.stripeOpacities": {
        channel: "node.stripeOpacities",
        target: "node",
        plainName: "Node Stripe Opacities",
        shortName: "Stripe opacities",
        group: "shape",
        accepts: "text",
        stylePath: "stripes.opacities",
        renderable: true,
        caveat: NODE_STRIPES_CAVEAT,
    },
    "node.stripeDirection": {
        channel: "node.stripeDirection",
        target: "node",
        plainName: "Node Stripe Direction",
        shortName: "Stripe direction",
        group: "shape",
        default: "down",
        accepts: "enum",
        values: NODE_STRIPE_DIRECTION_VALUES,
        stylePath: "stripes.direction",
        renderable: true,
        caveat: NODE_STRIPES_CAVEAT,
    },
    "node.stripeSize": {
        channel: "node.stripeSize",
        target: "node",
        plainName: "Node Stripe Size",
        shortName: "Stripe size",
        group: "shape",
        default: 1,
        accepts: "number",
        min: 0,
        stylePath: "stripes.size",
        renderable: true,
        caveat: NODE_STRIPES_CAVEAT,
    },
    "node.stripeFrame": {
        channel: "node.stripeFrame",
        target: "node",
        plainName: "Node Stripe Frame",
        shortName: "Stripe frame",
        group: "shape",
        accepts: "text",
        stylePath: "stripes.frame",
        renderable: true,
        caveat: NODE_STRIPES_CAVEAT,
    },
    "node.chartKind": {
        channel: "node.chartKind",
        target: "node",
        plainName: "Node Chart Kind",
        shortName: "Chart kind",
        group: "shape",
        default: "bar",
        accepts: "enum",
        values: NODE_CHART_KIND_VALUES,
        stylePath: "chart.kind",
        renderable: true,
        caveat: NODE_CHART_CAVEAT,
    },
    "node.chartPlace": {
        channel: "node.chartPlace",
        target: "node",
        plainName: "Node Chart Place",
        shortName: "Chart place",
        group: "shape",
        default: "over",
        accepts: "enum",
        values: NODE_CHART_PLACE_VALUES,
        stylePath: "chart.place",
        renderable: true,
        caveat: NODE_CHART_PLACE_CAVEAT,
    },
    "node.chartValues": {
        channel: "node.chartValues",
        target: "node",
        plainName: "Node Chart Values",
        shortName: "Chart values",
        group: "shape",
        accepts: "text",
        stylePath: "chart.values",
        renderable: true,
        caveat: NODE_CHART_CAVEAT,
    },
    "node.chartColors": {
        channel: "node.chartColors",
        target: "node",
        plainName: "Node Chart Colors",
        shortName: "Chart colors",
        group: "shape",
        accepts: "text",
        stylePath: "chart.colors",
        renderable: true,
        caveat: NODE_CHART_CAVEAT,
    },
    "node.chartMin": {
        channel: "node.chartMin",
        target: "node",
        plainName: "Node Chart Min",
        shortName: "Chart min",
        group: "shape",
        accepts: "number",
        stylePath: "chart.min",
        renderable: true,
        caveat: NODE_CHART_CAVEAT,
    },
    "node.chartMax": {
        channel: "node.chartMax",
        target: "node",
        plainName: "Node Chart Max",
        shortName: "Chart max",
        group: "shape",
        accepts: "number",
        stylePath: "chart.max",
        renderable: true,
        caveat: NODE_CHART_CAVEAT,
    },
    "node.chartHorizontal": {
        channel: "node.chartHorizontal",
        target: "node",
        plainName: "Node Chart Horizontal",
        shortName: "Chart horizontal",
        group: "shape",
        default: false,
        accepts: "boolean",
        stylePath: "chart.horizontal",
        renderable: true,
        caveat: NODE_CHART_CAVEAT,
    },
    "node.chartSize": {
        channel: "node.chartSize",
        target: "node",
        plainName: "Node Chart Size",
        shortName: "Chart size",
        group: "shape",
        default: 1,
        accepts: "number",
        min: 0,
        stylePath: "chart.size",
        renderable: true,
        caveat: NODE_CHART_CAVEAT,
    },
    "node.chartWidth": {
        channel: "node.chartWidth",
        target: "node",
        plainName: "Node Chart Width",
        shortName: "Chart width",
        group: "shape",
        accepts: "number",
        min: 0,
        stylePath: "chart.width",
        renderable: true,
        caveat: NODE_CHART_CAVEAT,
    },
    "node.chartHeight": {
        channel: "node.chartHeight",
        target: "node",
        plainName: "Node Chart Height",
        shortName: "Chart height",
        group: "shape",
        accepts: "number",
        min: 0,
        stylePath: "chart.height",
        renderable: true,
        caveat: NODE_CHART_CAVEAT,
    },
    "node.chartOffsetX": {
        channel: "node.chartOffsetX",
        target: "node",
        plainName: "Node Chart Offset X",
        shortName: "Chart offset x",
        group: "shape",
        default: 0,
        accepts: "number",
        stylePath: "chart.offsetX",
        renderable: true,
        caveat: NODE_CHART_CAVEAT,
    },
    "node.chartOffsetY": {
        channel: "node.chartOffsetY",
        target: "node",
        plainName: "Node Chart Offset Y",
        shortName: "Chart offset y",
        group: "shape",
        default: 0,
        accepts: "number",
        stylePath: "chart.offsetY",
        renderable: true,
        caveat: NODE_CHART_CAVEAT,
    },
    "node.chartMargin": {
        channel: "node.chartMargin",
        target: "node",
        plainName: "Node Chart Margin",
        shortName: "Chart margin",
        group: "shape",
        default: 0,
        accepts: "number",
        stylePath: "chart.margin",
        renderable: true,
        caveat: NODE_CHART_CAVEAT,
    },
    "node.chartGap": {
        channel: "node.chartGap",
        target: "node",
        plainName: "Node Chart Gap",
        shortName: "Chart gap",
        group: "shape",
        default: 0,
        accepts: "number",
        min: 0,
        max: 1,
        stylePath: "chart.gap",
        renderable: true,
        caveat: NODE_CHART_CAVEAT,
    },
    "node.chartLineWidth": {
        channel: "node.chartLineWidth",
        target: "node",
        plainName: "Node Chart Line Width",
        shortName: "Chart line width",
        group: "shape",
        accepts: "number",
        min: 0,
        stylePath: "chart.lineWidth",
        renderable: true,
        caveat: NODE_CHART_CAVEAT,
    },
    "node.chartBorderColor": {
        channel: "node.chartBorderColor",
        target: "node",
        plainName: "Node Chart Border Color",
        shortName: "Chart border color",
        group: "shape",
        accepts: "color",
        stylePath: "chart.borderColor",
        renderable: true,
        caveat: NODE_CHART_CAVEAT,
    },
    "node.chartBorderWidth": {
        channel: "node.chartBorderWidth",
        target: "node",
        plainName: "Node Chart Border Width",
        shortName: "Chart border width",
        group: "shape",
        default: 0,
        accepts: "number",
        min: 0,
        stylePath: "chart.borderWidth",
        renderable: true,
        caveat: NODE_CHART_CAVEAT,
    },
    "node.chartBackgroundColor": {
        channel: "node.chartBackgroundColor",
        target: "node",
        plainName: "Node Chart Background Color",
        shortName: "Chart background color",
        group: "shape",
        accepts: "color",
        stylePath: "chart.backgroundColor",
        renderable: true,
        caveat: NODE_CHART_CAVEAT,
    },
    "node.chartBackgroundOpacity": {
        channel: "node.chartBackgroundOpacity",
        target: "node",
        plainName: "Node Chart Background Opacity",
        shortName: "Chart background opacity",
        group: "shape",
        default: 1,
        accepts: "number",
        min: 0,
        max: 1,
        stylePath: "chart.backgroundOpacity",
        renderable: true,
        caveat: NODE_CHART_CAVEAT,
    },
    "node.groupPadding": {
        channel: "node.groupPadding",
        target: "node",
        plainName: "Node Group Padding",
        shortName: "Group padding",
        group: "shape",
        accepts: "number",
        min: 0,
        stylePath: "group.padding",
        renderable: true,
        caveat: NODE_GROUP_CAVEAT,
    },
    "node.groupPaddingRatio": {
        channel: "node.groupPaddingRatio",
        target: "node",
        plainName: "Node Group Padding Ratio",
        shortName: "Group padding ratio",
        group: "shape",
        accepts: "number",
        min: 0,
        stylePath: "group.paddingRatio",
        renderable: true,
        caveat: NODE_GROUP_CAVEAT,
    },
    "node.groupPaddingOf": {
        channel: "node.groupPaddingOf",
        target: "node",
        plainName: "Node Group Padding Of",
        shortName: "Group padding of",
        group: "shape",
        default: "width",
        accepts: "enum",
        values: GROUP_PADDING_OF_VALUES,
        stylePath: "group.paddingOf",
        renderable: true,
        caveat: NODE_GROUP_CAVEAT,
    },
    "node.groupMinWidth": {
        channel: "node.groupMinWidth",
        target: "node",
        plainName: "Node Group Min Width",
        shortName: "Group min width",
        group: "shape",
        default: 0,
        accepts: "number",
        min: 0,
        stylePath: "group.minWidth",
        renderable: true,
        caveat: NODE_GROUP_CAVEAT,
    },
    "node.groupMinHeight": {
        channel: "node.groupMinHeight",
        target: "node",
        plainName: "Node Group Min Height",
        shortName: "Group min height",
        group: "shape",
        default: 0,
        accepts: "number",
        min: 0,
        stylePath: "group.minHeight",
        renderable: true,
        caveat: NODE_GROUP_CAVEAT,
    },
    "node.groupMinWidthBiasLeft": {
        channel: "node.groupMinWidthBiasLeft",
        target: "node",
        plainName: "Node Group Min Width Bias Left",
        shortName: "Group min width bias left",
        group: "shape",
        default: 0.5,
        accepts: "number",
        min: 0,
        max: 1,
        stylePath: "group.minWidthBiasLeft",
        renderable: true,
        caveat: NODE_GROUP_CAVEAT,
    },
    "node.groupMinHeightBiasTop": {
        channel: "node.groupMinHeightBiasTop",
        target: "node",
        plainName: "Node Group Min Height Bias Top",
        shortName: "Group min height bias top",
        group: "shape",
        default: 0.5,
        accepts: "number",
        min: 0,
        max: 1,
        stylePath: "group.minHeightBiasTop",
        renderable: true,
        caveat: NODE_GROUP_CAVEAT,
    },
    "node.groupIncludeLabels": {
        channel: "node.groupIncludeLabels",
        target: "node",
        plainName: "Node Group Include Labels",
        shortName: "Group include labels",
        group: "shape",
        default: false,
        accepts: "boolean",
        stylePath: "group.includeLabels",
        renderable: true,
        caveat: NODE_GROUP_CAVEAT,
    },
    "node.cornerRadius": {
        channel: "node.cornerRadius",
        target: "node",
        plainName: "Node Corner Radius",
        shortName: "Corner radius",
        group: "shape",
        accepts: "number",
        min: 0,
        stylePath: "shape.cornerRadius",
        renderable: true,
        caveat:
            "The largest radius of a round-rectangle's corners, in the units of `node.size`. Unset, " +
            "the corners are a quarter of the shorter side; set, they are never larger than that, so " +
            "a large box keeps small corners. Other shapes ignore it.",
    },
    "node.exactCornerRadius": {
        channel: "node.exactCornerRadius",
        target: "node",
        plainName: "Node Exact Corner Radius",
        shortName: "Exact corner radius",
        group: "shape",
        default: false,
        accepts: "boolean",
        stylePath: "shape.exactCornerRadius",
        renderable: true,
        caveat:
            "Whether `node.cornerRadius` is drawn as given, up to half the shorter side, so a large radius " +
            "draws a pill (true), or capped at a quarter of the shorter side on a round-rectangle and a " +
            "tenth on the round-* polygons (false). Other shapes ignore it.",
    },
    "node.cornerFraction": {
        channel: "node.cornerFraction",
        target: "node",
        plainName: "Node Corner Fraction",
        shortName: "Corner fraction",
        group: "shape",
        default: 0.25,
        accepts: "number",
        min: 0,
        max: 0.5,
        stylePath: "shape.cornerFraction",
        renderable: true,
        caveat:
            "The share of a round-rectangle's shorter side its corners are rounded by, never more than " +
            "`node.cornerRadius`: a quarter by default, as Cytoscape.js rounds; an eighth, as Cytoscape " +
            "desktop rounds, with no `node.cornerRadius` keeps large boxes round. Ignored when " +
            "`node.exactCornerRadius` is on. Other shapes ignore it.",
    },
    "node.shapePoints": {
        channel: "node.shapePoints",
        target: "node",
        plainName: "Node Polygon Points",
        shortName: "Polygon points",
        group: "shape",
        accepts: "text",
        stylePath: "shape.points",
        renderable: true,
        caveat:
            'The corners of a "polygon" node, as `x,y` pairs separated by spaces, each relative to the ' +
            "node's center as fractions of its half width and half height, y up: `0,1 1,-1 -1,-1` is a " +
            "triangle. The outline is stretched so its farthest corners reach the node's sides. A node that " +
            "grows to hold its label (`node.labelFit`) grows by as far as its corners reach past 1. Other " +
            "shapes ignore it. A coordinate may add a length in the units of `node.size` after its fraction, " +
            "so the corner keeps its distance whatever the node's size: `-1+24` is 24 in from the left side, " +
            "`0+6` 6 above the middle (in `node.shapeParts` and `node.shapeLines` too).",
    },
    "node.shapeStretchPoints": {
        channel: "node.shapeStretchPoints",
        target: "node",
        plainName: "Node Polygon Stretch",
        shortName: "Stretch points",
        group: "shape",
        default: true,
        accepts: "boolean",
        stylePath: "shape.stretchPoints",
        renderable: true,
        caveat:
            'Whether a "polygon" node\'s corners (`node.shapePoints`) are stretched so the farthest reach ' +
            "the node's sides (true), or drawn exactly where they say, as fractions of its half width and " +
            "half height (false), so a regular polygon inside the ellipse of the node's box keeps its size. " +
            "Other shapes ignore it.",
    },
    "node.shapeRotation": {
        channel: "node.shapeRotation",
        target: "node",
        plainName: "Node Shape Rotation",
        shortName: "Shape rotation",
        group: "shape",
        default: 0,
        accepts: "number",
        angle: true,
        stylePath: "shape.rotation",
        renderable: true,
        caveat:
            "Degrees clockwise a flat shape's outline is turned about the node's center, after it is drawn at " +
            "its width and height; its fill, border and the edges ending at it turn with it, its label does " +
            "not. Solids ignore it.",
    },
    "node.shapeParts": {
        channel: "node.shapeParts",
        target: "node",
        plainName: "Node Shape Parts",
        shortName: "Shape parts",
        group: "shape",
        accepts: "text",
        stylePath: "shape.parts",
        renderable: true,
        caveat:
            "Further closed pieces of a flat node's body beside its outline: polygons as `x,y` pairs separated " +
            'by spaces, one after another separated by ";", each point relative to the node\'s center as ' +
            "fractions of its half width and half height, y up, drawn where they say (never stretched). Each is " +
            "filled in the node's color and outlined in its border's color and width, centered on it: " +
            '`-1,0.1 1,0.1 1,0.5 -1,0.5; -1,-0.1 1,-0.1 1,-0.5 -1,-0.5` beside a "polygon" node is two bars. ' +
            "Solid shapes ignore it.",
    },
    "node.shapeLines": {
        channel: "node.shapeLines",
        target: "node",
        plainName: "Node Shape Lines",
        shortName: "Shape lines",
        group: "shape",
        accepts: "text",
        stylePath: "shape.lines",
        renderable: true,
        caveat:
            "Lines drawn over a flat node in its border's color: polylines as `x,y` pairs separated by spaces, " +
            'one after another separated by ";", in the frame `node.shapeParts` uses; a polyline that ends ' +
            "where it starts is closed. Each is centered on its points, `node.shapeLineWidth` wide: " +
            "`-1,0 1,0` is a line across the node's middle, as Graphviz draws a promoter's baseline. Solid " +
            "shapes ignore it.",
    },
    "node.shapeTexts": {
        channel: "node.shapeTexts",
        target: "node",
        plainName: "Node Shape Texts",
        shortName: "Shape texts",
        group: "shape",
        accepts: "text",
        stylePath: "shape.texts",
        renderable: true,
        caveat:
            "Further texts drawn over a node in its label's font, size and color, each one line centered on its " +
            "point: a JSON list of `[x, y, text]`, the point in the frame `node.shapeParts` uses " +
            '(`[[-0.5, 0, "a"], [0.5, 0, "b"]]` is two words side by side, as Graphviz draws a record\'s ' +
            "fields). A fourth item gives what differs from the label: " +
            '`{ "size": 0.2, "color": "#404040", "font": "Arial", "rotation": 45 }`, the size a share of the ' +
            "node's height, the rotation in degrees clockwise (a chart's item labels). An entry may leave its " +
            'point out, `["text"]` or `["text", look]`: it sits one line below the entry before it, at its x ' +
            "(the first at the center), so a record's fields stack without placing each. Drawn beside the " +
            "node's label, whatever it says.",
    },
    "node.labelTable": {
        channel: "node.labelTable",
        target: "node",
        plainName: "Node Label Table",
        shortName: "Label table",
        group: "text",
        accepts: "text",
        stylePath: "shape.labelTable",
        renderable: true,
        caveat:
            "The label laid out as a table of cells, as an HTML-like table is: JSON " +
            '`{ "rows": [{ "cells": [{ "lines": [{ "text": "a" }] }, { "lines": [{ "text": "b" }] }] }] }` is two ' +
            "cells side by side. The table may give `border`, `cellBorder`, `cellSpacing`, `cellPadding`, " +
            "`width`, `height`, `fixedSize`, `align`, `valign`, `radius` (how round its outline's and its " +
            "background's corners are, at most a third of its shorter side), `lineHeight` (a text line's height as a multiple " +
            "of the label's size, or `\"font\"`: its font's ascent plus descent, each rounded up to whole " +
            "`textPixel`s when that is given) and `baseline` (how far a line's baseline sits below its top, as a " +
            "multiple of the label's size; unset, its words are centered in it); a row `rule` (a line above it); a cell `colspan`, `rowspan`, `width`, " +
            "`height`, `fixedSize`, `align` (`left`, `right`, `center`, `text`), `valign`, `balign`, `border`, " +
            "`padding`, `rule` (a line on its left), `hidden` (keeps its room, draws nothing) and a `table` of its own in place " +
            "of `lines`; a line `align`. A table or a cell may give `fill` (its background color), and with it " +
            "`fillGradient` (the color its background blends to) and `fillGradientAngle` (which way, in degrees " +
            "clockwise from left to right, as a node's gradient fill runs). " +
            "Lengths are in the units of `node.size`, a line's `text` in label markup. Drawn in place of the " +
            "label's words, in the label's font: each cell's outline a line in the border's color " +
            "(`node.shapeLineWidth` wide, else the cell's border), each text line in its place. With " +
            "`node.labelFit` the table is the label's box the node grows round; without it the table is drawn at its own " +
            "size, and a table giving `shrinkToNode: true` is drawn smaller, words and all, to fit inside the node.",
    },
    "node.pieData": dataChannel(
        "node.pieData",
        "Node Pie Data",
        "Pie data",
        "shape",
        "A pie from data: an ordered list of entries (columns, a pattern of columns, fixed values), each a slice, " +
            "a list value spreading into one slice per value. It fills `node.pieColors`, `node.pieSizes` and " +
            "`node.pieOpacities` (and appends slice texts to `node.shapeTexts`) at this layer's place, so a layer " +
            "above writing one of those wins it; a layer does not hold both. See docs/guide/data-lists.md.",
    ),
    "node.stripeData": dataChannel(
        "node.stripeData",
        "Node Stripe Data",
        "Stripe data",
        "shape",
        "Stripes from data: an ordered list of entries (columns, a pattern of columns, fixed values), each a band, " +
            "a list value spreading into one band per value (a list of words one band per distinct word, the same " +
            "color on every node). It fills `node.stripeColors`, `node.stripeSizes` and `node.stripeOpacities` at " +
            "this layer's place, so a layer above writing one of those wins it; a layer does not hold both. See " +
            "docs/guide/data-lists.md.",
    ),
    "node.chartData": dataChannel(
        "node.chartData",
        "Node Chart Data",
        "Chart data",
        "shape",
        "A chart from data: an ordered list of entries, each a bar (a list value or a pattern of columns one " +
            "bar per item). It fills `node.chartValues`, `node.chartColors`, `node.chartMin` and `node.chartMax` " +
            "at this layer's place; `node.chartKind` stays its own channel. See docs/guide/data-lists.md.",
    ),
    "node.recordData": dataChannel(
        "node.recordData",
        "Node Record Data",
        "Record data",
        "text",
        "A record from data: an ordered list of rows, each a name and a value in its format. It fills " +
            "`node.labelTable` (layout table) or `node.shapeTexts` (layout points) at this layer's place. See " +
            "docs/guide/data-lists.md.",
    ),
    "node.shapeLineWidth": {
        channel: "node.shapeLineWidth",
        target: "node",
        plainName: "Node Shape Line Width",
        shortName: "Line width",
        group: "shape",
        accepts: "number",
        min: 0,
        stylePath: "shape.lineWidth",
        renderable: true,
        caveat:
            "How wide `node.shapeLines` are drawn, in the units of `node.borderWidth`. Unset, the border's " +
            "width, so a node with no border draws no lines unless this is set.",
    },
    "node.shapeLineHaloColor": {
        channel: "node.shapeLineHaloColor",
        target: "node",
        plainName: "Node Shape Line Halo Color",
        shortName: "Line halo color",
        group: "shape",
        accepts: "color",
        stylePath: "shape.lineHaloColor",
        renderable: true,
        caveat:
            "The color of a wider line drawn under each of `node.shapeLines`, down the same path, " +
            "`node.shapeLineHaloWidth` wide: a line of 1 over a lighter one of 2 is a yFiles bevel's line.",
    },
    "node.shapeLineHaloWidth": {
        channel: "node.shapeLineHaloWidth",
        target: "node",
        plainName: "Node Shape Line Halo Width",
        shortName: "Line halo width",
        group: "shape",
        accepts: "number",
        min: 0,
        stylePath: "shape.lineHaloWidth",
        renderable: true,
        caveat:
            "How wide the line under each of `node.shapeLines` is drawn, in the units of `node.borderWidth`, " +
            "in `node.shapeLineHaloColor`. Unset or 0, none is drawn.",
    },
    "node.labelFit": {
        channel: "node.labelFit",
        target: "node",
        plainName: "Node Label Fit",
        shortName: "Fit label",
        group: "shape",
        accepts: "enum",
        values: NodeLabelFits.options,
        stylePath: "shape.labelFit",
        renderable: true,
        caveat:
            "Grows the node to hold its label: its width and height (or size) become its least size. " +
            '"inside" fits the label\'s box, padded by `node.labelPaddingX` and `node.labelPaddingY`, ' +
            "inside the node's outline, so an ellipse or a diamond reaches past the box's corners; \"bounds\" " +
            "makes the padded box the node's width and height whatever its shape. The box is as wide as the " +
            "label's widest line and as tall as its lines at one font size each. Unset, the node is the size " +
            "it states. Each distinct label is its own source mesh, so instancing is lost on these nodes.",
    },
    "node.labelPaddingX": labelPaddingChannel("X", "left and right"),
    "node.labelPaddingY": labelPaddingChannel("Y", "above and below"),
    "node.labelFitSquare": {
        channel: "node.labelFitSquare",
        target: "node",
        plainName: "Node Label Fit Square",
        shortName: "Fit square",
        group: "shape",
        default: false,
        accepts: "boolean",
        stylePath: "shape.labelFitSquare",
        renderable: true,
        caveat:
            "A node that grows to hold its label (`node.labelFit`) stays as wide as it is tall, as a " +
            "circle or a square does. Without `node.labelFit` it changes nothing.",
    },
    "node.labelFitQuantum": {
        channel: "node.labelFitQuantum",
        target: "node",
        plainName: "Node Label Fit Quantum",
        shortName: "Fit quantum",
        group: "shape",
        default: 0,
        accepts: "number",
        min: 0,
        stylePath: "shape.labelFitQuantum",
        renderable: true,
        caveat:
            "A node that grows to hold its label (`node.labelFit`) rounds its padded label box up to a " +
            "multiple of this length each way before its outline is fitted round it, as Graphviz's " +
            "`quantum` does. 0 rounds nothing; without `node.labelFit` it changes nothing.",
    },
    "node.labelFitImage": {
        channel: "node.labelFitImage",
        target: "node",
        plainName: "Node Label Fit Image",
        shortName: "Fit image",
        group: "shape",
        default: 0,
        accepts: "number",
        min: 0,
        stylePath: "shape.labelFitImage",
        renderable: true,
        caveat:
            "A node that grows to hold its label (`node.labelFit`) also holds its picture (`node.image`): the " +
            "picture's own pixels, each this long, padded by `node.labelFitImagePadding`; the larger of the " +
            "padded label and the padded picture decides each way, as Graphviz grows a node round its `image`. " +
            "The node is fitted again once the picture is read. 0 lets the picture size nothing; without " +
            "`node.labelFit` it changes nothing.",
    },
    "node.labelFitImagePadding": {
        channel: "node.labelFitImagePadding",
        target: "node",
        plainName: "Node Label Fit Image Padding",
        shortName: "Fit image padding",
        group: "shape",
        default: 0,
        accepts: "number",
        min: 0,
        stylePath: "shape.labelFitImagePadding",
        renderable: true,
        caveat:
            "The room on each side of a picture a node holds (`node.labelFitImage`), in the units of its size. " +
            "Without `node.labelFitImage` it changes nothing.",
    },
    "node.imageAspect": {
        channel: "node.imageAspect",
        target: "node",
        plainName: "Node Image Aspect",
        shortName: "Image aspect",
        group: "shape",
        default: false,
        accepts: "boolean",
        stylePath: "shape.imageAspect",
        renderable: true,
        caveat:
            "The node takes its picture's (`node.image`) proportions: its box grows the longer way until the " +
            "picture, at its own proportions, covers the node's width and height, as vis-network sizes an image " +
            "node to its picture. The node is fitted again once the picture is read; until then, and for a " +
            "picture that cannot be read, it keeps its own box. A node that grows to hold its label " +
            "(`node.labelFit`) is sized by that instead.",
    },
    "node.gradientColor": {
        channel: "node.gradientColor",
        target: "node",
        plainName: "Node Gradient Color",
        shortName: "Gradient color",
        group: "color",
        accepts: "color",
        stylePath: "texture.color.colors",
        renderable: true,
        supersededBy: "node.gradientColors",
        caveat:
            "The two-color spelling of `node.gradientColors`, which is drawn in its place when a layer sets it. " +
            "Fills the node with a linear gradient from its `node.color` into this color, running " +
            "the way `node.gradientDirection` says. A gradient is part of the node's mesh rather " +
            "than of its instance, so each distinct gradient is its own source mesh and its own ramp " +
            "texture; past 32 distinct ramps in a scene a node is filled flat with its `node.color`.",
    },
    "node.gradientDirection": {
        channel: "node.gradientDirection",
        target: "node",
        plainName: "Node Gradient Direction",
        shortName: "Gradient direction",
        group: "color",
        default: 0,
        accepts: "number",
        angle: true,
        min: 0,
        max: 360,
        stylePath: "texture.color.direction",
        renderable: true,
        caveat:
            "Which way a gradient fill (`node.gradientColor`) runs, in degrees on the screen: 0 from " +
            "left to right, 90 from top to bottom, 45 from the top-left corner to the bottom-right one. " +
            "Without `node.gradientColor` the node is filled flat with its `node.color`.",
    },
    "node.gradientColors": {
        channel: "node.gradientColors",
        target: "node",
        plainName: "Node Gradient Colors",
        shortName: "Gradient colors",
        group: "color",
        accepts: "text",
        stylePath: "texture.color.colors",
        renderable: true,
        caveat: NODE_GRADIENT_CAVEAT,
    },
    "node.gradientStops": {
        channel: "node.gradientStops",
        target: "node",
        plainName: "Node Gradient Stops",
        shortName: "Gradient stops",
        group: "color",
        accepts: "text",
        stylePath: "texture.color.stops",
        renderable: true,
        caveat: NODE_GRADIENT_CAVEAT,
    },
    "node.gradientKind": {
        channel: "node.gradientKind",
        target: "node",
        plainName: "Node Gradient Kind",
        shortName: "Gradient kind",
        group: "color",
        default: "linear",
        accepts: "enum",
        values: NODE_GRADIENT_KIND_VALUES,
        stylePath: "texture.color.colorType",
        renderable: true,
        caveat: NODE_GRADIENT_CAVEAT,
    },
    "node.gradientCenterX": {
        channel: "node.gradientCenterX",
        target: "node",
        plainName: "Node Gradient Center X",
        shortName: "Gradient center x",
        group: "color",
        default: 0.5,
        accepts: "number",
        stylePath: "texture.color.centerX",
        renderable: true,
        caveat: NODE_GRADIENT_CIRCLE_CAVEAT,
    },
    "node.gradientCenterY": {
        channel: "node.gradientCenterY",
        target: "node",
        plainName: "Node Gradient Center Y",
        shortName: "Gradient center y",
        group: "color",
        default: 0.5,
        accepts: "number",
        stylePath: "texture.color.centerY",
        renderable: true,
        caveat: NODE_GRADIENT_CIRCLE_CAVEAT,
    },
    "node.gradientRadius": {
        channel: "node.gradientRadius",
        target: "node",
        plainName: "Node Gradient Radius",
        shortName: "Gradient radius",
        group: "color",
        default: 1,
        accepts: "number",
        min: 0,
        stylePath: "texture.color.radius",
        renderable: true,
        caveat: NODE_GRADIENT_CIRCLE_CAVEAT,
    },
    "node.model": {
        channel: "node.model",
        target: "node",
        plainName: "Node Model",
        shortName: "Model",
        group: "shape",
        accepts: "text",
        stylePath: "shape.model",
        renderable: true,
        caveat: NODE_MODEL_CAVEAT,
    },
    "node.modelSourceUp": {
        channel: "node.modelSourceUp",
        target: "node",
        plainName: "Node Model Up Axis",
        shortName: "Model up axis",
        group: "shape",
        default: "detected",
        accepts: "enum",
        values: NodeModelUpAxes.options,
        stylePath: "shape.modelSourceUp",
        renderable: true,
        caveat:
            "The axis that points up in the model's file; the element turns the model so it points " +
            'up on screen. "detected": glTF and GLB are Y up by their specification, STL is taken ' +
            "as Z up and OBJ and PLY as Y up.",
    },
    "node.modelTurn": {
        channel: "node.modelTurn",
        target: "node",
        plainName: "Node Model Turn",
        shortName: "Model turn",
        group: "shape",
        default: 0,
        accepts: "number",
        angle: true,
        min: -360,
        max: 360,
        stylePath: "shape.modelTurn",
        renderable: true,
        caveat: "A turn about the up axis, in degrees, after the up axis is applied.",
    },
    "node.modelTint": {
        channel: "node.modelTint",
        target: "node",
        plainName: "Node Model Tint",
        shortName: "Model tint",
        group: "color",
        default: "auto",
        accepts: "enum",
        values: ["false", "true", "untextured", "replace", "auto"],
        stylePath: "shape.modelTint",
        renderable: true,
        caveat:
            '"auto" (the default) keeps the model\'s own colors, except that a model with no look of its ' +
            "own -- only plain opaque matte grays, or every picture that colored it gone -- draws in " +
            "`node.color`; false keeps the model's own colors always. true multiplies the model's base " +
            'color by `node.color`, "untextured" paints the parts with no picture and no vertex ' +
            'colors in `node.color` and leaves the rest, and "replace" paints every material in ' +
            "`node.color`. A part the file gives no material (or one left at its defaults: white, with " +
            "no picture, map or glow), no picture and no vertex colors takes " +
            '`node.color` whatever this says. Takes "auto", true, false, "untextured" or "replace".',
    },
    "node.modelAnimation": {
        channel: "node.modelAnimation",
        target: "node",
        plainName: "Node Model Animation",
        shortName: "Model animation",
        group: "shape",
        accepts: "text",
        stylePath: "shape.modelAnimation",
        renderable: true,
        caveat:
            "The clip a model plays, by its name in the file (the asset's summary lists them as " +
            '`animations`); unset or "" draws the model still, in its rest pose. A name the file does not ' +
            "have draws the first frame of its first clip and reports `W_MODEL_ANIMATION_UNKNOWN`.",
    },
    "node.modelAnimationSpeed": {
        channel: "node.modelAnimationSpeed",
        target: "node",
        plainName: "Node Model Animation Speed",
        shortName: "Animation speed",
        group: "shape",
        default: 1,
        accepts: "number",
        min: 0,
        max: 16,
        stylePath: "shape.modelAnimationSpeed",
        renderable: true,
        caveat: "How fast `node.modelAnimation` plays: 1 is the file's speed; 0 holds the pose at `node.modelAnimationOffset`.",
    },
    "node.modelAnimationOffset": {
        channel: "node.modelAnimationOffset",
        target: "node",
        plainName: "Node Model Animation Start",
        shortName: "Animation start",
        group: "shape",
        default: 0,
        accepts: "number",
        min: 0,
        stylePath: "shape.modelAnimationOffset",
        renderable: true,
        caveat:
            "Seconds into the clip a node starts at, so nodes need not move in step; with " +
            "`node.modelAnimationSpeed` 0, the pose the node holds.",
    },
    "node.modelDoubleSided": {
        channel: "node.modelDoubleSided",
        target: "node",
        plainName: "Node Model Double Sided",
        shortName: "Model double-sided",
        group: "shape",
        default: "file",
        accepts: "enum",
        values: ["file", "true", "false"],
        stylePath: "shape.modelDoubleSided",
        renderable: true,
        caveat:
            'Whether the back of each triangle is drawn: "file" keeps each material\'s own choice, true ' +
            "draws both faces (an OBJ, STL or PLY whose inside shows through where faces are missing), " +
            "false draws only the front.",
    },
    "node.modelFit": {
        channel: "node.modelFit",
        target: "node",
        plainName: "Node Model Fit",
        shortName: "Model fit",
        group: "shape",
        default: "contain",
        accepts: "enum",
        values: NodeModelFits.options,
        stylePath: "shape.modelFit",
        renderable: true,
        caveat:
            '"contain" keeps the model\'s proportions; "stretch" fills `node.width`, `node.height` ' +
            "and `node.depth` separately.",
    },
    "node.modelCenter": {
        channel: "node.modelCenter",
        target: "node",
        plainName: "Node Model Center",
        shortName: "Model center",
        group: "shape",
        default: "bounds",
        accepts: "enum",
        values: NodeModelCenters.options,
        stylePath: "shape.modelCenter",
        renderable: true,
        caveat: '"bounds" centers the model\'s bounding box on the node; "origin" keeps the file\'s own pivot.',
    },
    "node.texture": {
        channel: "node.texture",
        target: "node",
        plainName: "Node Texture",
        shortName: "Texture",
        group: "color",
        accepts: "text",
        stylePath: "texture.image",
        renderable: true,
        caveat:
            "An image (PNG, JPEG or WebP) drawn on the node: an asset id from `session.assets` or a URL. " +
            "On a model it replaces the base color texture of every material; on a built-in shape it " +
            "is the shape's surface. The node's color then multiplies it only with `node.modelTint`. " +
            "A URL waits for the reader as a model's does (`session.network`).",
    },
    "edge.color": {
        channel: "edge.color",
        target: "edge",
        plainName: "Edge Color",
        shortName: "Color",
        group: "line",
        accepts: "color",
        stylePath: "line.color",
        renderable: true,
    },
    "edge.colorFrom": {
        channel: "edge.colorFrom",
        target: "edge",
        plainName: "Edge Color From Node",
        shortName: "Color from",
        group: "line",
        accepts: "enum",
        values: EDGE_COLOR_FROM_VALUES,
        default: "none",
        stylePath: "line.colorFrom",
        renderable: true,
        caveat:
            'Draws the line in the color the layers painted one of its nodes, in place of `edge.color`: "source" ' +
            "its source node's, \"target\" its target node's. It follows the node: a later layer that recolors the " +
            'node recolors the line. An end node no layer colored leaves the line its own `edge.color`. "none", ' +
            "the default, draws the line in its own `edge.color`.",
    },
    "edge.width": {
        channel: "edge.width",
        target: "edge",
        plainName: "Edge Width",
        shortName: "Width",
        group: "line",
        accepts: "number",
        min: 0,
        stylePath: "line.width",
        renderable: true,
    },
    "edge.minScreenWidth": {
        channel: "edge.minScreenWidth",
        target: "edge",
        plainName: "Edge Min Screen Width",
        default: 0,
        shortName: "Min screen width",
        group: "line",
        accepts: "number",
        min: 0,
        stylePath: "line.minScreenWidth",
        renderable: true,
        caveat:
            "The fewest screen pixels wide the line is drawn, at any zoom: a line whose `edge.width` comes to " +
            "less on screen, a width of 0 included, is drawn this wide, as sigma.js draws every edge at least " +
            "its `minEdgeThickness`. Unset or 0, the line is drawn at its width alone.",
    },
    "edge.drawOrder": {
        channel: "edge.drawOrder",
        target: "edge",
        plainName: "Edge Draw Order",
        shortName: "Draw order",
        group: "line",
        accepts: "number",
        min: 0,
        max: 100,
        stylePath: "line.drawOrder",
        renderable: true,
        caveat:
            "Which of two crossing lines is drawn on top, from 0 to 100: the higher one. A line with none is " +
            "drawn over every line with one, and lines with none keep the order they always had, so give one " +
            "to every line that may cross (a file's Cytoscape.js z-index sets it on every edge). A line drawn " +
            "as a row of shapes (dots, stars, boxes) keeps its own order, and no order moves a line in front of " +
            "a node.",
    },
    "edge.opacity": {
        channel: "edge.opacity",
        target: "edge",
        plainName: "Edge Opacity",
        shortName: "Opacity",
        group: "line",
        default: 1,
        accepts: "number",
        min: 0,
        max: 1,
        stylePath: "line.opacity",
        renderable: true,
    },
    "edge.fadeEnd": {
        channel: "edge.fadeEnd",
        target: "edge",
        plainName: "Edge Fade End",
        shortName: "Fade end",
        group: "line",
        accepts: "number",
        min: 0,
        stylePath: "line.fade.end",
        renderable: true,
        caveat:
            "Fades the line with its length on screen, as cosmos.gl's `linkVisibilityDistanceRange` does: a " +
            "line this many CSS pixels long or longer draws at `edge.fadeOpacity` times its opacity. Unset, " +
            "no line fades. A faded line does not animate. The line alone fades, not its arrowheads or bands, " +
            "and a line drawn as separate pattern elements (a straight dash, dot, star, diamond, box, " +
            "dash-dot, zigzag or sinewave) or as a gradient does not fade.",
    },
    "edge.fadeStart": {
        channel: "edge.fadeStart",
        target: "edge",
        plainName: "Edge Fade Start",
        default: 0,
        shortName: "Fade start",
        group: "line",
        accepts: "number",
        min: 0,
        stylePath: "line.fade.start",
        renderable: true,
        caveat: "A line this many CSS pixels long or shorter does not fade. Needs `edge.fadeEnd`.",
    },
    "edge.fadeOpacity": {
        channel: "edge.fadeOpacity",
        target: "edge",
        plainName: "Edge Fade Opacity",
        default: 0.25,
        shortName: "Fade opacity",
        group: "line",
        accepts: "number",
        min: 0,
        max: 1,
        stylePath: "line.fade.opacity",
        renderable: true,
        caveat: "What the longest lines' opacity is multiplied by: 0 fades them out. Needs `edge.fadeEnd`.",
    },
    "edge.blending": {
        channel: "edge.blending",
        target: "edge",
        plainName: "Edge Blending",
        default: true,
        shortName: "Blending",
        group: "line",
        accepts: "boolean",
        stylePath: "line.blending",
        renderable: true,
        caveat:
            "False draws the line without alpha blending, as cosmos.gl's `linkBlending` does: cheaper on a " +
            "dense graph, and overlapping lines do not muddy. Every pixel the line covers is its color at " +
            "full strength, so `edge.opacity` and the fade channels have no effect on it.",
    },
    "edge.outlineColor": {
        channel: "edge.outlineColor",
        target: "edge",
        plainName: "Edge Outline Color",
        shortName: "Outline color",
        group: "line",
        default: "#000000",
        accepts: "color",
        stylePath: "line.outline.color",
        renderable: true,
        caveat: EDGE_OUTLINE_CAVEAT,
    },
    "edge.outlineWidth": {
        channel: "edge.outlineWidth",
        target: "edge",
        plainName: "Edge Outline Width",
        shortName: "Outline width",
        group: "line",
        default: 0,
        accepts: "number",
        min: 0,
        stylePath: "line.outline.width",
        renderable: true,
        caveat: EDGE_OUTLINE_CAVEAT,
    },
    "edge.outlineScale": {
        channel: "edge.outlineScale",
        target: "edge",
        plainName: "Edge Outline Scale",
        shortName: "Outline scale",
        group: "line",
        default: 1,
        accepts: "number",
        min: 0,
        suggestedMax: 10,
        step: 0.1,
        stylePath: "line.outline.scale",
        renderable: true,
        caveat: EDGE_OUTLINE_CAVEAT,
    },
    "edge.outlineOpacity": {
        channel: "edge.outlineOpacity",
        target: "edge",
        plainName: "Edge Outline Opacity",
        shortName: "Outline opacity",
        group: "line",
        default: 1,
        accepts: "number",
        min: 0,
        max: 1,
        stylePath: "line.outline.opacity",
        renderable: true,
        caveat: EDGE_OUTLINE_CAVEAT,
    },
    "edge.outlineStyle": {
        channel: "edge.outlineStyle",
        target: "edge",
        plainName: "Edge Outline Pattern",
        shortName: "Outline pattern",
        group: "line",
        default: "solid",
        accepts: "enum",
        values: EDGE_OUTLINE_VALUES,
        stylePath: "line.outline.type",
        renderable: true,
        caveat: EDGE_OUTLINE_CAVEAT,
    },
    ...haloRows("edge", "overlay"),
    "edge.gradientColors": {
        channel: "edge.gradientColors",
        target: "edge",
        plainName: "Edge Gradient Colors",
        shortName: "Gradient colors",
        group: "line",
        accepts: "text",
        stylePath: "line.gradient.colors",
        renderable: true,
        caveat: EDGE_GRADIENT_CAVEAT,
    },
    "edge.gradientStops": {
        channel: "edge.gradientStops",
        target: "edge",
        plainName: "Edge Gradient Stops",
        shortName: "Gradient stops",
        group: "line",
        accepts: "text",
        stylePath: "line.gradient.stops",
        renderable: true,
        caveat: EDGE_GRADIENT_CAVEAT,
    },
    "edge.gradientKind": {
        channel: "edge.gradientKind",
        target: "edge",
        plainName: "Edge Gradient Kind",
        shortName: "Gradient kind",
        group: "line",
        default: "linear",
        accepts: "enum",
        values: EDGE_GRADIENT_KIND_VALUES,
        stylePath: "line.gradient.kind",
        renderable: true,
        caveat: EDGE_GRADIENT_CAVEAT,
    },
    "edge.strandColors": {
        channel: "edge.strandColors",
        target: "edge",
        plainName: "Edge Strand Colors",
        shortName: "Strand colors",
        group: "line",
        accepts: "text",
        stylePath: "line.strands.colors",
        renderable: true,
        caveat: EDGE_STRANDS_CAVEAT,
    },
    "edge.strandSpacing": {
        channel: "edge.strandSpacing",
        target: "edge",
        plainName: "Edge Strand Spacing",
        shortName: "Strand spacing",
        group: "line",
        default: 1,
        accepts: "number",
        min: 0,
        stylePath: "line.strands.spacing",
        renderable: true,
        caveat: EDGE_STRANDS_CAVEAT,
    },
    "edge.style": {
        channel: "edge.style",
        target: "edge",
        plainName: "Edge Line Pattern",
        shortName: "Line",
        group: "line",
        accepts: "enum",
        values: EDGE_LINE_VALUES,
        // A solid line is what an edge draws with nothing set: a pattern starts as one that shows.
        start: "dash",
        stylePath: "line.type",
        renderable: true,
    },
    "edge.patternCount": {
        channel: "edge.patternCount",
        target: "edge",
        plainName: "Edge Pattern Count",
        shortName: "Pattern count",
        group: "line",
        accepts: "number",
        min: 2,
        stylePath: "line.patternCount",
        renderable: true,
        caveat:
            "A cap on how many dots or dashes a patterned edge draws, and it applies to a " +
            "patterned line only: a solid line has no elements to count, and zigzag and " +
            "sinewave always tile the whole edge, so they ignore it. Left unset, the spacing " +
            "rule decides, so a long edge or a thin one draws more of them.",
    },
    "edge.waveAmplitude": {
        channel: "edge.waveAmplitude",
        target: "edge",
        plainName: "Edge Wave Amplitude",
        shortName: "Wave amplitude",
        group: "line",
        accepts: "number",
        min: 0,
        stylePath: "line.waveAmplitude",
        renderable: true,
        caveat:
            "How far a sinewave or zigzag line swings to either side of its path, in the units of " +
            "`edge.width`. Set, the edge's width is the thickness of the waving line and `edge.wavePeriod` " +
            "how often it repeats; unset, a quarter of a set period, else the wave is drawn within the edge's width.",
    },
    "edge.wavePeriod": {
        channel: "edge.wavePeriod",
        target: "edge",
        plainName: "Edge Wave Period",
        shortName: "Wave period",
        group: "line",
        accepts: "number",
        min: 0,
        stylePath: "line.wavePeriod",
        renderable: true,
        caveat:
            "How far along its path a sinewave or zigzag line runs before it repeats, in the units of " +
            "`edge.width`. Unset or 0, it is four times `edge.waveAmplitude`; set with no amplitude, the wave " +
            "swings a quarter of it.",
    },
    "edge.dashLength": {
        channel: "edge.dashLength",
        target: "edge",
        plainName: "Edge Dash Length",
        shortName: "Dash length",
        group: "line",
        accepts: "number",
        min: 0,
        stylePath: "line.dashLength",
        renderable: true,
        caveat: "How long each dash of a dashed edge is, in the units of `edge.width`. Unset, 3.",
    },
    "edge.dashGap": {
        channel: "edge.dashGap",
        target: "edge",
        plainName: "Edge Dash Gap",
        shortName: "Dash gap",
        group: "line",
        accepts: "number",
        min: 0,
        stylePath: "line.dashGap",
        renderable: true,
        caveat:
            "The clear space between two dashes of a dashed edge or two dots of a dotted one, in the units of " +
            "`edge.width`, repeating from the edge's start, the last dash cut where the edge ends. Unset, the " +
            "first and last touch the edge's ends and the rest spread between them.",
    },
    "edge.dashArray": {
        channel: "edge.dashArray",
        target: "edge",
        plainName: "Edge Dash Array",
        shortName: "Dash array",
        group: "line",
        accepts: "text",
        stylePath: "line.dashArray",
        renderable: true,
        caveat:
            "A pattern of several dash lengths on a dashed, dotted or dash-dot edge: dashes and gaps alternating from " +
            "the edge's start, in the units of `edge.width`, separated by spaces or commas (`8 1 2 1`). It replaces " +
            "the edge's own elements, dash length and gap; unset, they hold.",
    },
    "edge.curvature": {
        channel: "edge.curvature",
        target: "edge",
        plainName: "Edge Curve",
        shortName: "Curved",
        group: "line",
        default: false,
        accepts: "boolean",
        stylePath: "line.bezier",
        renderable: true,
        caveat:
            "A switch, not an amount: the renderer offsets its control points by a fixed " +
            "fraction of the edge's length, so how far an edge bows cannot be set.",
    },
    "edge.bends": {
        channel: "edge.bends",
        target: "edge",
        plainName: "Edge Bends",
        shortName: "Bends",
        group: "line",
        accepts: "text",
        stylePath: "line.bends",
        renderable: true,
        caveat:
            "The points the edge's route passes through, as `along,across` pairs separated by spaces: " +
            "`along` is the fraction of the way from the source node's center to the target's, " +
            "`across` the distance to the left of that line as a fraction of its length. The edge is " +
            "drawn as straight segments through them, with rounded corners when it is also curved. " +
            "In 3D the route bends in the x-y plane: `across` is measured in x and y, and each bend's " +
            "depth is `along` of the way from the source node's depth to the target's.",
    },
    "edge.fanSpacing": {
        channel: "edge.fanSpacing",
        target: "edge",
        plainName: "Edge Fan Spacing",
        shortName: "Fan spacing",
        group: "line",
        accepts: "number",
        min: 0,
        stylePath: "line.fanSpacing",
        renderable: true,
        caveat:
            "How far apart, at their middle, neighboring curved edges between the same two nodes " +
            "are drawn, in the scene's units. Left unset, they are two radii of the larger node " +
            "apart, closer when the nodes are close. A straight edge keeps the line between its nodes.",
    },
    "edge.fanned": {
        channel: "edge.fanned",
        target: "edge",
        plainName: "Edge Fanned",
        shortName: "Fanned",
        group: "line",
        accepts: "boolean",
        stylePath: "line.fanned",
        renderable: true,
        caveat:
            "Whether a curved edge spreads apart from the other curved edges between the same two " +
            "nodes. Left unset, it does; false draws it as its own curve, bowing to the left of its " +
            "direction, so two edges joined either way round bow apart.",
    },
    "edge.bendCurve": {
        channel: "edge.bendCurve",
        target: "edge",
        plainName: "Edge Bend Curve",
        shortName: "Bend curve",
        group: "line",
        default: "corners",
        accepts: "enum",
        values: EDGE_BEND_CURVE_VALUES,
        stylePath: "line.bendCurve",
        renderable: true,
        caveat:
            'How a curved edge is drawn through its bends: "corners" runs straight through each bend ' +
            'and rounds its corner; "midpoints" draws one smooth curve that uses the bends as control ' +
            'points, from the middle of each segment to the next; "midpoints-headroom" draws that curve ' +
            "with the control next to an arrowhead kept at least the head's length behind the line's end; " +
            '"bezier" draws one Bezier curve whose ' +
            'control points are the bends (one: quadratic, two: cubic); "arc" draws the arc of the circle ' +
            "through both ends and the one bend. A straight edge or one without bends ignores it.",
    },
    "edge.arcRadius": {
        channel: "edge.arcRadius",
        target: "edge",
        plainName: "Edge Arc Radius",
        shortName: "Arc radius",
        group: "line",
        accepts: "number",
        min: 0.5,
        stylePath: "line.arcRadius",
        renderable: true,
        caveat:
            "Draws a curved edge that does not fan out of a bundle as an arc of the circle through both " +
            "node centers, with this many times the distance between them as its radius (0.5 is a half " +
            "circle; larger is flatter). Left unset, the edge keeps the element's own bow. A straight " +
            "edge ignores it.",
    },
    "edge.supportModel": {
        channel: "edge.supportModel",
        target: "edge",
        plainName: "Edge Support Model",
        shortName: "Support model",
        group: "line",
        accepts: "enum",
        values: EDGE_SUPPORT_MODEL_VALUES,
        stylePath: "line.supportModel",
        renderable: true,
        caveat:
            "Draws a curved edge as one quadratic curve through a support point a force simulation " +
            "places: tied to the two nodes by springs, pushed away by every node and every other " +
            'support point, pulled toward the middle of the nodes. "barnesHut" pushes by repulsion over ' +
            'the distance squared and pulls with a constant force; "forceAtlas2" pushes by repulsion over ' +
            "the distance and pulls in proportion to it. The nodes stay where the layout puts them, so " +
            "an edge bows away from crowding and edges between the same two nodes bow apart. Left unset, " +
            "no support point. A straight edge ignores it.",
    },
    "edge.supportSpringLength": {
        channel: "edge.supportSpringLength",
        target: "edge",
        plainName: "Edge Support Spring Length",
        shortName: "Spring length",
        group: "line",
        accepts: "number",
        min: 0,
        stylePath: "line.supportSpringLength",
        renderable: true,
        caveat: `The length the two springs of the support point rest at together, in support units (95 when unset).${SUPPORT_CAVEAT}`,
    },
    "edge.supportSpringConstant": {
        channel: "edge.supportSpringConstant",
        target: "edge",
        plainName: "Edge Support Spring Constant",
        shortName: "Spring constant",
        group: "line",
        accepts: "number",
        min: 0,
        stylePath: "line.supportSpringConstant",
        renderable: true,
        caveat: `How hard the springs of the support point pull per unit they are stretched (0.04 when unset).${SUPPORT_CAVEAT}`,
    },
    "edge.supportRepulsion": {
        channel: "edge.supportRepulsion",
        target: "edge",
        plainName: "Edge Support Repulsion",
        shortName: "Repulsion",
        group: "line",
        accepts: "number",
        min: 0,
        stylePath: "line.supportRepulsion",
        renderable: true,
        caveat: `How hard every node and every other support point push the support point away (2000 when unset).${SUPPORT_CAVEAT}`,
    },
    "edge.supportCentralGravity": {
        channel: "edge.supportCentralGravity",
        target: "edge",
        plainName: "Edge Support Central Gravity",
        shortName: "Central gravity",
        group: "line",
        accepts: "number",
        min: 0,
        stylePath: "line.supportCentralGravity",
        renderable: true,
        caveat: `How hard the support point is pulled toward the middle of the nodes (0.3 when unset).${SUPPORT_CAVEAT}`,
    },
    "edge.supportUnit": {
        channel: "edge.supportUnit",
        target: "edge",
        plainName: "Edge Support Unit",
        shortName: "Support unit",
        group: "line",
        accepts: "number",
        min: 0,
        exclusiveMin: true,
        stylePath: "line.supportUnit",
        renderable: true,
        caveat: `How many scene units one support unit is, the unit of the lengths and forces of the support (1 when unset and the support scale is "unit"; with both unset the scale is "drawing").${SUPPORT_CAVEAT}`,
    },
    "edge.supportScale": {
        channel: "edge.supportScale",
        target: "edge",
        plainName: "Edge Support Scale",
        shortName: "Support scale",
        group: "line",
        accepts: "enum",
        values: EDGE_SUPPORT_SCALE_VALUES,
        stylePath: "line.supportScale",
        renderable: true,
        caveat:
            'What unit the lengths and forces of the support are in: "unit", the support unit (when unset ' +
            'and a support unit is set); "drawing" (when both are unset), the size at which the forces hold the drawn nodes in balance, so an edge bows among ' +
            `nodes any layout placed as among nodes those forces placed themselves.${SUPPORT_CAVEAT}`,
    },
    "edge.route": {
        channel: "edge.route",
        target: "edge",
        plainName: "Edge Route",
        shortName: "Route",
        group: "line",
        accepts: "enum",
        values: EDGE_ROUTE_VALUES,
        stylePath: "line.route",
        renderable: true,
        caveat:
            'The path an edge takes between its nodes: "straight"; "arc", raised toward the viewer in the ' +
            'vertical plane through both ends; "great-circle", along the great circle about the scene\'s ' +
            'origin, lifted at its middle; "bundled", through the points force-directed edge bundling gives it ' +
            "among every other edge drawn bundled (Holten and van Wijk 2009), so edges running the same way " +
            "gather (`edge.bundleStrength`, `edge.bundleIterations`); bundles are worked out in the x-y plane, so in " +
            "3D edges apart only in depth bundle together. Left unset, the layout decides: the location " +
            "map raises arcs over its flat map in 3D and draws great circles on its globe; every other layout " +
            "draws straight.",
    },
    "edge.bundleStrength": {
        channel: "edge.bundleStrength",
        target: "edge",
        plainName: "Edge Bundle Strength",
        shortName: "Bundle strength",
        group: "line",
        default: 1,
        accepts: "number",
        min: 0,
        max: 1,
        step: 0.05,
        stylePath: "line.bundleStrength",
        renderable: true,
        caveat: 'How far an `edge.route` "bundled" edge is drawn toward its bundle: 0 straight, 1 fully bundled.',
    },
    "edge.bundleIterations": {
        channel: "edge.bundleIterations",
        target: "edge",
        plainName: "Edge Bundle Iterations",
        shortName: "Bundle iterations",
        group: "line",
        default: 50,
        accepts: "number",
        min: 1,
        max: 500,
        step: 1,
        integer: true,
        stylePath: "line.bundleIterations",
        renderable: true,
        caveat:
            'How many steps an `edge.route` "bundled" bundle takes in its first cycle; more gathers tighter ' +
            "bundles. Edges with different strengths or iterations bundle apart.",
    },
    "edge.arcHeight": {
        channel: "edge.arcHeight",
        target: "edge",
        plainName: "Edge Arc Height",
        shortName: "Arc height",
        group: "line",
        default: 0.25,
        accepts: "number",
        min: 0,
        stylePath: "line.arcHeight",
        renderable: true,
        caveat:
            "How high a raised route rises at its middle, as a share of the distance between its ends: " +
            "0.25 for an arc unset, 0.1 for a great circle. A straight route ignores it.",
    },
    "edge.nodeGap": {
        channel: "edge.nodeGap",
        target: "edge",
        plainName: "Edge Node Gap",
        shortName: "Node gap",
        group: "line",
        default: 0,
        accepts: "number",
        min: 0,
        stylePath: "line.nodeGap",
        renderable: true,
        caveat:
            "How far from each of its nodes' outlines the line stops, in the scene's units, leaving that " +
            "much empty between the node and the line's end; an arrow cap there moves out with it. A " +
            "self-loop ignores it.",
    },
    "edge.sourceNodeGap": {
        channel: "edge.sourceNodeGap",
        target: "edge",
        plainName: "Edge Source Node Gap",
        shortName: "Source gap",
        group: "line",
        default: 0,
        accepts: "number",
        min: 0,
        stylePath: "line.sourceNodeGap",
        renderable: true,
        caveat:
            "How far from its source node's outline the line stops, in the scene's units, in place of " +
            "`edge.nodeGap` at that end; an arrow cap there moves out with it. A self-loop ignores it.",
    },
    "edge.targetNodeGap": {
        channel: "edge.targetNodeGap",
        target: "edge",
        plainName: "Edge Target Node Gap",
        shortName: "Target gap",
        group: "line",
        default: 0,
        accepts: "number",
        min: 0,
        stylePath: "line.targetNodeGap",
        renderable: true,
        caveat:
            "How far from its target node's outline the line stops, in the scene's units, in place of " +
            "`edge.nodeGap` at that end; an arrow cap there moves out with it. A self-loop ignores it.",
    },
    "edge.sourcePort": {
        channel: "edge.sourcePort",
        target: "edge",
        plainName: "Edge Source Port",
        shortName: "Source port",
        group: "line",
        accepts: "text",
        stylePath: "line.sourcePort",
        renderable: true,
        caveat:
            "Where the line attaches to its source node, when not where the line from the node's center " +
            "crosses its outline: `x,y` from the node's center as fractions of its half width and half " +
            "height, y up (`1,0` is the middle of its right side, `0,1` the middle of its top). In 3D " +
            "the point is at the node center's depth, so a port is a place on the node's x-y outline.",
    },
    "edge.targetPort": {
        channel: "edge.targetPort",
        target: "edge",
        plainName: "Edge Target Port",
        shortName: "Target port",
        group: "line",
        accepts: "text",
        stylePath: "line.targetPort",
        renderable: true,
        caveat:
            "Where the line attaches to its target node, when not where the line from the node's center " +
            "crosses its outline: `x,y` from the node's center as fractions of its half width and half " +
            "height, y up (`1,0` is the middle of its right side, `0,1` the middle of its top). In 3D " +
            "the point is at the node center's depth, so a port is a place on the node's x-y outline.",
    },
    ...arrowEndChannels("Head"),
    ...arrowEndChannels("Tail"),
    ...arrowMidChannels("MiddleHead"),
    ...arrowMidChannels("MiddleTail"),
    "edge.animationSpeed": {
        channel: "edge.animationSpeed",
        target: "edge",
        plainName: "Edge Animation Speed",
        shortName: "Animation",
        group: "line",
        accepts: "number",
        min: 0,
        stylePath: "line.animationSpeed",
        off: 0,
        renderable: true,
        caveat: EDGE_ANIMATION_CAVEAT,
    },
    "edge.label": {
        channel: "edge.label",
        target: "edge",
        plainName: "Edge Label",
        shortName: "Label",
        group: "text",
        accepts: "text",
        stylePath: "label.text",
        renderable: true,
    },
    "edge.labelStyle": {
        channel: "edge.labelStyle",
        target: "edge",
        plainName: "Edge Label Style",
        shortName: "Label style",
        group: "text",
        accepts: "labelStyle",
        stylePath: "label",
        renderable: true,
    },
    "edge.tooltip": {
        channel: "edge.tooltip",
        target: "edge",
        plainName: "Edge Tooltip",
        shortName: "Tooltip",
        group: "text",
        accepts: "text",
        stylePath: "tooltip.text",
        renderable: true,
        caveat: EDGE_TOOLTIP_CAVEAT,
    },
    "edge.tooltipStyle": {
        channel: "edge.tooltipStyle",
        target: "edge",
        plainName: "Edge Tooltip Style",
        shortName: "Tooltip style",
        group: "text",
        accepts: "labelStyle",
        stylePath: "tooltip",
        renderable: true,
        caveat: EDGE_TOOLTIP_CAVEAT,
    },
    "edge.labelTextAlign": labelTextAlignChannel("edge"),
    "edge.labelLocation": labelLocationChannel("edge"),
    ...LOOK_AND_VISIBILITY,
    ...labelFieldChannels("node"),
    ...labelFieldChannels("edge"),
    // A label's size, color and background are declared twice: as label field channels (which
    // land in the label style field by field) and as text look channels. The look rows win, because
    // they state the size and color an unset label is drawn with, the size's unit and the
    // background's "none"; the field routing (`labelFieldOf`) goes by the channel's name and holds
    // either way. The background keeps the field row's caveat.
    "node.labelSize": LOOK_AND_VISIBILITY["node.labelSize"],
    "node.labelColor": LOOK_AND_VISIBILITY["node.labelColor"],
    "node.labelBackground": {
        ...labelFieldChannels("node")["node.labelBackground"],
        ...LOOK_AND_VISIBILITY["node.labelBackground"],
    },
    "edge.labelSize": LOOK_AND_VISIBILITY["edge.labelSize"],
    "edge.labelColor": LOOK_AND_VISIBILITY["edge.labelColor"],
    "edge.labelBackground": {
        ...labelFieldChannels("edge")["edge.labelBackground"],
        ...LOOK_AND_VISIBILITY["edge.labelBackground"],
    },
    "node.shaders": shaderChannel("node"),
    "edge.shaders": shaderChannel("edge"),
    "node.labels": labelListChannel("node"),
    "edge.labels": labelListChannel("edge"),
    "edge.taper": {
        channel: "edge.taper",
        target: "edge",
        plainName: "Edge Taper",
        shortName: "Taper",
        group: "line",
        default: 1,
        accepts: "number",
        min: 0,
        max: 4,
        stylePath: "line.taper",
        renderable: true,
        caveat:
            "The width at the target as a multiple of the width at the source: 1 draws the line " +
            "the same width all along, below 1 narrows it toward the target, above 1 widens it. " +
            "The arrowhead sits at the target, where the line arrives at its tapered width. A patterned " +
            "line drawn as separate elements (star, diamond, box, dash-dot, zigzag, sinewave) does " +
            "not taper.",
    },
    "edge.taperSource": {
        channel: "edge.taperSource",
        target: "edge",
        plainName: "Edge Source Taper",
        shortName: "Source Taper",
        group: "line",
        default: 1,
        accepts: "number",
        min: 0,
        max: 4,
        stylePath: "line.taperSource",
        renderable: true,
        caveat:
            "The width at the source as a multiple of the line's width: 1 leaves the source end at the " +
            "line's width, 0 narrows the line to a point there. When it and the taper are both below 1, " +
            "the line is its full width at the middle and narrows straight to each end; otherwise it runs " +
            "straight from the source's width to the target's. A patterned line drawn as separate elements " +
            "does not taper.",
    },
    "edge.lift": {
        channel: "edge.lift",
        target: "edge",
        plainName: "Edge Lift",
        shortName: "Lift",
        group: "line",
        default: 0,
        accepts: "number",
        stylePath: "line.lift",
        renderable: true,
        caveat:
            "How far the middle of the edge's route rises out of the layout plane, in world units, " +
            "as an arc. Drawn only for a flat layout in the 3D view; anywhere else the edge is drawn " +
            "flat and the layer reports `edge.lift-needs-flat-layout` as drawing nothing.",
    },
    "node.xlabel": {
        channel: "node.xlabel",
        target: "node",
        plainName: "Node External Label",
        shortName: "External label",
        group: "text",
        accepts: "text",
        stylePath: "xlabel.text",
        renderable: true,
        caveat: XLABEL_CAVEAT,
    },
    "node.xlabelStyle": {
        channel: "node.xlabelStyle",
        target: "node",
        plainName: "Node External Label Style",
        shortName: "External label style",
        group: "text",
        accepts: "labelStyle",
        stylePath: "xlabel",
        renderable: true,
        caveat: `${XLABEL_CAVEAT} A field it leaves unset is drawn as the label's.`,
    },
    "node.xlabelLocation": {
        channel: "node.xlabelLocation",
        target: "node",
        plainName: "Node External Label Location",
        shortName: "External label location",
        group: "text",
        accepts: "enum",
        values: LABEL_LOCATION_VALUES,
        stylePath: "xlabel.location",
        renderable: true,
        caveat:
            "Where the external label sits against its node, as `labelLocation` places the label. Unset, against " +
            "the node's top left corner outside it, or where the layout placed it (Graphviz's `xlp`).",
    },
    "node.xlabelOffsetX": {
        channel: "node.xlabelOffsetX",
        target: "node",
        plainName: "Node External Label Offset X",
        shortName: "External label offset x",
        group: "text",
        accepts: "number",
        stylePath: "xlabel.offsetX",
        renderable: true,
        caveat: "How far the external label is moved right of where its location puts it, in scene units.",
    },
    "node.xlabelOffsetY": {
        channel: "node.xlabelOffsetY",
        target: "node",
        plainName: "Node External Label Offset Y",
        shortName: "External label offset y",
        group: "text",
        accepts: "number",
        stylePath: "xlabel.offsetY",
        renderable: true,
        caveat: "How far the external label is moved down from where its location puts it, in scene units.",
    },
    "node.xlabelTextAlign": {
        channel: "node.xlabelTextAlign",
        target: "node",
        plainName: "Node External Label Text Align",
        shortName: "External label text align",
        group: "text",
        accepts: "enum",
        values: LABEL_TEXT_ALIGN_VALUES,
        stylePath: "xlabel.textAlign",
        renderable: true,
        caveat:
            "Lines up the lines of an external label of more than one line with one another: their left edges, " +
            "their middles or their right edges. Unset, as the label's.",
    },
    "node.xlabelColor": xlabelLook("Color", "color", "textColor", "the color its words are drawn in"),
    "node.xlabelFont": xlabelLook("Font", "text", "font", "the font family its words are drawn in"),
    "node.xlabelWeight": {
        ...xlabelLook("Weight", "enum", "fontWeight", "how heavy its words are drawn"),
        values: LABEL_WEIGHT_VALUES,
    },
    "node.xlabelItalic": xlabelLook("Italic", "boolean", "fontStyle", "whether its words are drawn slanted"),
    "edge.labelTable": {
        channel: "edge.labelTable",
        target: "edge",
        plainName: "Edge Label Table",
        shortName: "Label table",
        group: "text",
        accepts: "text",
        stylePath: "label.table",
        renderable: true,
        caveat:
            "The edge's label laid out as a table of cells, in the JSON `node.labelTable` takes " +
            '(`{ "rows": [{ "cells": [{ "lines": [{ "text": "a" }] }] }] }` is one cell), its lengths in the ' +
            "label's own units (its font size's). The label is then the table: its fills, its cells' outlines " +
            "(in the label's border color, else its text color), its rules and its lines are drawn in place of " +
            "the words, with no margin or padding round it, and the label's border stands for the table's own " +
            "outline. Pictures in cells are not drawn.",
    },
    "edge.xlabel": {
        channel: "edge.xlabel",
        target: "edge",
        plainName: "Edge External Label",
        shortName: "External label",
        group: "text",
        accepts: "text",
        stylePath: "xlabel.text",
        renderable: true,
        caveat: EDGE_XLABEL_CAVEAT,
    },
    "edge.xlabelStyle": {
        channel: "edge.xlabelStyle",
        target: "edge",
        plainName: "Edge External Label Style",
        shortName: "External label style",
        group: "text",
        accepts: "labelStyle",
        stylePath: "xlabel",
        renderable: true,
        caveat: `${EDGE_XLABEL_CAVEAT} A field it leaves unset is drawn as the label's.`,
    },
    "edge.xlabelLocation": {
        channel: "edge.xlabelLocation",
        target: "edge",
        plainName: "Edge External Label Location",
        shortName: "External label location",
        group: "text",
        accepts: "enum",
        values: LABEL_LOCATION_VALUES,
        stylePath: "xlabel.location",
        renderable: true,
        caveat:
            "Where the external label sits against the line's middle, as `labelLocation` places the label. Unset, " +
            "up and left of the middle, or where the layout placed it (Graphviz's `xlp`).",
    },
    "edge.xlabelOffsetX": {
        channel: "edge.xlabelOffsetX",
        target: "edge",
        plainName: "Edge External Label Offset X",
        shortName: "External label offset x",
        group: "text",
        accepts: "number",
        stylePath: "xlabel.offsetX",
        renderable: true,
        caveat: "How far the external label is moved right of where its location puts it, in scene units.",
    },
    "edge.xlabelOffsetY": {
        channel: "edge.xlabelOffsetY",
        target: "edge",
        plainName: "Edge External Label Offset Y",
        shortName: "External label offset y",
        group: "text",
        accepts: "number",
        stylePath: "xlabel.offsetY",
        renderable: true,
        caveat: "How far the external label is moved down from where its location puts it, in scene units.",
    },
};

/**
 * Read what sits at one dotted path of a style object.
 * @param style - The style, or anything at all.
 * @param path - The dotted path a channel declares, such as `texture.color`.
 * @returns What sits there, or undefined when any step of the path is missing.
 */
export function atStylePath(style: unknown, path: string): unknown {
    let held = style;

    for (const segment of path.split(".")) {
        if (typeof held !== "object" || held === null) {
            return undefined;
        }

        held = (held as Record<string, unknown>)[segment];
    }

    return held;
}

/**
 * What the element's own default style says for one channel, as a descriptor default.
 *
 * READ, NOT RESTATED, which is the same rule the element's base layers follow: the default node
 * color lives in `defaultNodeStyle`, and a second copy of it here would go on describing the old
 * color the day that one changes. Only a channel the default style says nothing about carries a
 * `default` in the table above -- what the renderer draws when nothing is set.
 * @param descriptor - The declared descriptor.
 * @returns The default, or undefined when the default style says nothing for this channel.
 */
function shippedDefault(descriptor: ChannelDescriptor): string | number | boolean | undefined {
    if (!descriptor.renderable) {
        return undefined;
    }

    const value = atStylePath(descriptor.target === "node" ? defaultNodeStyle : defaultEdgeStyle, descriptor.stylePath);

    if (descriptor.accepts === "color") {
        return typeof value === "string" ? colorToHex(value) : undefined;
    }

    return typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? value : undefined;
}

/** Which drawn part each sub-setting channel adjusts: see {@link ChannelDescriptor.modifies}. */
const DECLARED_MODIFIES: ReadonlyMap<string, Channel> = new Map<string, Channel>([
    ["node.glowStrength", "node.glow"],
    ["edge.patternCount", "edge.style"],
    ["edge.fadeStart", "edge.fadeEnd"],
    ["edge.fadeOpacity", "edge.fadeEnd"],
    ...(["Head", "Tail"] as const).flatMap((end) => [
        ...["Size", "Color", "Opacity"].map((suffix): [string, Channel] => [
            `edge.arrow${end}${suffix}`,
            `edge.arrow${end}` as Channel,
        ]),
        ...["TextStyle", "TextSize", "TextColor", "TextBackground"].map((suffix): [string, Channel] => [
            `edge.arrow${end}${suffix}`,
            `edge.arrow${end}Text` as Channel,
        ]),
    ]),
    ...(["node.label", "node.tooltip", "edge.label", "edge.tooltip"] as const).flatMap((base) =>
        ["Style", "Size", "Color", "Background"].map((suffix): [string, Channel] => [`${base}${suffix}`, base]),
    ),
]);

/**
 * The parts whose settings share the part's name as a prefix: every channel named `<part><Setting>`
 * adjusts `<part>`'s drawn part. The head named second is the channel that switches the part on.
 */
const PART_PREFIXES: readonly (readonly [prefix: string, head: Channel])[] = [
    ["node.border", "node.borderColor"],
    ["node.outerBorder", "node.outerBorderColor"],
    ["node.raisedBorder", "node.raisedBorderWidth"],
    ["node.shadow", "node.shadowColor"],
    ["node.underlay", "node.underlayColor"],
    ["node.overlay", "node.overlayColor"],
    ["edge.outline", "edge.outlineColor"],
    ["edge.overlay", "edge.overlayColor"],
    ["node.glyph", "node.glyph"],
    ["node.image", "node.image"],
    ["node.pie", "node.pieColors"],
    ["node.stripe", "node.stripeColors"],
    ["node.chart", "node.chartValues"],
    ["node.model", "node.model"],
    ["node.xlabel", "node.xlabel"],
    ["edge.xlabel", "edge.xlabel"],
    // Longest first, so an arrow's caption settings find the caption before the cap.
    ["edge.arrowHeadText", "edge.arrowHeadText"],
    ["edge.arrowTailText", "edge.arrowTailText"],
    ["edge.arrowMiddleHead", "edge.arrowMiddleHead"],
    ["edge.arrowMiddleTail", "edge.arrowMiddleTail"],
    ["edge.arrowHead", "edge.arrowHead"],
    ["edge.arrowTail", "edge.arrowTail"],
];

/**
 * The text a label field channel adjusts: `node.labelFont` the node's label, `edge.arrowHeadTextColor`
 * the caption at the head.
 * @param channel - The channel.
 * @returns The text's channel, or undefined for a channel that sets no label field.
 */
function textHeadOf(channel: Channel): Channel | undefined {
    const into = textFieldOf(channel)?.into;
    return into === undefined || into === channel ? undefined : (into.replace(/Style$/, "") as Channel);
}

/** Which drawn part each sub-setting channel adjusts: see {@link ChannelDescriptor.modifies}. */
const MODIFIES: ReadonlyMap<string, Channel> = new Map<string, Channel>(
    (Object.keys(DECLARED) as Channel[]).flatMap((channel): [string, Channel][] => {
        const declared = DECLARED_MODIFIES.get(channel) ?? textHeadOf(channel);
        if (declared !== undefined) {
            return [[channel, declared]];
        }

        // A part's own channel (a caption, a cap) is a head, even where a shorter prefix matches it.
        if (PART_PREFIXES.some(([, head]) => head === channel)) {
            return [];
        }

        const part = PART_PREFIXES.find(([prefix]) => channel.startsWith(prefix));
        return part === undefined ? [] : [[channel, part[1]]];
    }),
);

/** What each space-separated list channel holds: see {@link ChannelDescriptor.listOf}. */
const LIST_OF: ReadonlyMap<string, "color" | "number"> = new Map<string, "color" | "number">([
    ["node.gradientColors", "color"],
    ["node.gradientStops", "number"],
    ["node.pieColors", "color"],
    ["node.pieSizes", "number"],
    ["node.pieOpacities", "number"],
    ["node.stripeColors", "color"],
    ["node.stripeSizes", "number"],
    ["node.stripeOpacities", "number"],
    ["node.stripeFrame", "number"],
    ["node.chartColors", "color"],
    ["node.chartValues", "number"],
    ["edge.gradientColors", "color"],
    ["edge.gradientStops", "number"],
    ["edge.strandColors", "color"],
]);

/** The range of each item of a list of fractions: see {@link ChannelDescriptor.listItems}. */
const FRACTION: NonNullable<ChannelDescriptor["listItems"]> = { min: 0, max: 1 };
const SHARE: NonNullable<ChannelDescriptor["listItems"]> = { min: 0, max: 1, share: true };
const ITEM_RANGES: ReadonlyMap<string, NonNullable<ChannelDescriptor["listItems"]>> = new Map([
    ["node.gradientStops", FRACTION],
    ["node.pieSizes", SHARE],
    ["node.pieOpacities", FRACTION],
    ["node.stripeSizes", SHARE],
    ["node.stripeOpacities", FRACTION],
    ["node.stripeFrame", FRACTION],
    ["edge.gradientStops", FRACTION],
]);

/** Which channels are drawn only with some values of another: see {@link ChannelDescriptor.appliesWhen}. */
const APPLIES_WHEN: ReadonlyMap<string, NonNullable<ChannelDescriptor["appliesWhen"]>> = new Map([
    ["node.gradientDirection", { channel: "node.gradientKind", values: ["linear"] }],
    ["node.gradientCenterX", { channel: "node.gradientKind", values: ["radial"] }],
    ["node.gradientCenterY", { channel: "node.gradientKind", values: ["radial"] }],
    ["node.gradientRadius", { channel: "node.gradientKind", values: ["radial"] }],
    // A dash length or gap of its own is a dashed or dotted line's (EdgeMesh.joinedPattern).
    ["edge.dashLength", { channel: "edge.style", values: ["dash", "dot"] }],
    ["edge.dashGap", { channel: "edge.style", values: ["dash", "dot"] }],
    // A dash array is drawn in place of a dashed, dotted or dash-dot line's own elements (EdgeMesh.DASH_ARRAY_TYPES).
    ["edge.dashArray", { channel: "edge.style", values: ["dash", "dot", "dash-dot"] }],
    ["edge.waveAmplitude", { channel: "edge.style", values: ["sinewave", "zigzag"] }],
    ["edge.wavePeriod", { channel: "edge.style", values: ["sinewave", "zigzag"] }],
] satisfies [Channel, NonNullable<ChannelDescriptor["appliesWhen"]>][]);

/** The node shapes drawn as flat outlines, read from the renderer's own test. */
const FLAT_SHAPES: readonly string[] = NODE_SHAPE_VALUES.filter((shape) => isFlatShape(shape));

/** The node shapes whose corners `node.cornerRadius` rounds. */
const ROUND_CORNER_SHAPES: readonly string[] = NODE_SHAPE_VALUES.filter((shape) => isRoundCornerShape(shape));

/**
 * The caps an outline width (`edge.arrow*OutlineWidth`) frames: FilledArrowRenderer.OPEN_OUTLINES's types, which this
 * Node-safe module cannot import; test/meshes/open-outline-caps.test.ts keeps the two the same.
 */
export const OPEN_OUTLINE_CAPS: readonly string[] = [
    "open-normal",
    "open-diamond",
    "open-dot",
    "open-inverted",
    "open-box",
    "hollow-vee",
];

/** The line patterns drawn as separate elements a count caps: every one but solid, zigzag and sinewave. */
const COUNTED_PATTERNS: readonly string[] = EdgeLineTypes.options.filter(
    (style) => style !== "solid" && style !== "zigzag" && style !== "sinewave",
);

const ONLY_2D: ChannelCondition = { dimension: "2d" };
const ONLY_3D: ChannelCondition = { dimension: "3d" };
const CURVED: ChannelCondition = { channel: "edge.curvature", values: ["true"] };
const FLAT_SHAPE: ChannelCondition = { channel: "node.shape", values: FLAT_SHAPES };
const LABEL_FIT: ChannelCondition = { channel: "node.labelFit", set: true };
/**
 * Something to fit a node round (Node.fitToLabel): its label's words, its label table, or the picture it is asked to
 * hold (`node.labelFitImage`); a node with none of them keeps its size.
 */
const FITS: ChannelCondition = {
    anyOf: [
        [{ channel: "node.label", set: true }],
        [{ channel: "node.labelTable", set: true }],
        [
            { channel: "node.image", set: true },
            { channel: "node.labelFitImage", set: true },
        ],
    ],
};
const MODEL: ChannelCondition = { channel: "node.model", set: true };
const BLENDED: ChannelCondition = { channel: "edge.blending", values: ["true"] };
const IMAGE_AT_OWN_SIZE: ChannelCondition = { channel: "node.imageFit", values: ["none"] };
/** A picture placed on the node (`node.image`): `node.texture` wraps its picture over the surface and reads none of these. */
const IMAGE_SET: ChannelCondition = { channel: "node.image", set: true };
/**
 * A route the style stores (`edge.bends`, `edge.sourcePort`, `edge.targetPort`) is drawn through its own points and
 * wins over a support point, a fan and a circle (Edge.placeLine lays a stored route before `bundleRoute`).
 */
const NO_STORED_ROUTE: readonly ChannelCondition[] = [
    { channel: "edge.bends", unset: true },
    { channel: "edge.sourcePort", unset: true },
    { channel: "edge.targetPort", unset: true },
];
const SUPPORT: readonly ChannelCondition[] = [CURVED, { channel: "edge.supportModel", set: true }, ...NO_STORED_ROUTE];
const NO_SUPPORT: ChannelCondition = { channel: "edge.supportModel", unset: true };
const SHAPE_LINES: readonly ChannelCondition[] = [FLAT_SHAPE, { channel: "node.shapeLines", set: true }];

/**
 * What each channel needs beyond {@link APPLIES_WHEN} to change the picture, read from its
 * caveat: see {@link ChannelDescriptor.drawnWhen}. `test/session/styles/channels.test.ts` fails
 * when a caveat says a channel is ignored somewhere and it has no entry here or in its allow-list.
 */
const DRAWN_WHEN: ReadonlyMap<string, readonly ChannelCondition[]> = new Map<Channel, readonly ChannelCondition[]>([
    // "3D views draw by real depth and ignore it."
    ["node.zIndex", [ONLY_2D]],
    ["node.drawOrder", [ONLY_2D]],
    // "In 2D every node is drawn unlit already, so it changes nothing there."
    ["node.unlit", [ONLY_3D]],
    ["node.flat", [ONLY_3D]],
    // The 2D view looks straight down on the layout, so a node's depth is never seen there.
    ["node.depth", [ONLY_3D]],
    // "Drawn only for a flat layout in the 3D view."
    ["edge.lift", [ONLY_3D, { arranged: "2d" }]],
    // "An edge animates only where it is a straight solid line."
    [
        "edge.animationSpeed",
        [
            { channel: "edge.style", values: ["solid"] },
            { channel: "edge.curvature", values: ["false"] },
        ],
    ],
    // "A straight edge ignores it."
    ["edge.supportModel", [CURVED, ...NO_STORED_ROUTE]],
    ["edge.supportSpringLength", SUPPORT],
    ["edge.supportSpringConstant", SUPPORT],
    ["edge.supportRepulsion", SUPPORT],
    ["edge.supportCentralGravity", SUPPORT],
    // "unit" scale only: a "drawing" scale finds its own unit and reads the support unit at most as a fallback
    ["edge.supportUnit", [...SUPPORT, { channel: "edge.supportScale", values: ["unit"] }]],
    ["edge.supportScale", SUPPORT],
    // "How far an `edge.route` "bundled" edge is drawn toward its bundle."
    ["edge.bundleStrength", [BUNDLED]],
    ["edge.bundleIterations", [BUNDLED]],
    // "A straight route ignores it": a raised route only; unset, the layout picks it (a location map in 3D).
    ["edge.arcHeight", [{ channel: "edge.route", values: ["arc", "great-circle"] }]],
    // "A support point wins over a fan and a circle" (Edge.ts): a force-curved edge bows to its support point.
    ["edge.arcRadius", [CURVED, NO_SUPPORT, ...NO_STORED_ROUTE]],
    ["edge.bendCurve", [CURVED]],
    ["edge.fanned", [CURVED, NO_SUPPORT, ...NO_STORED_ROUTE]],
    ["edge.fanSpacing", [CURVED, NO_SUPPORT, ...NO_STORED_ROUTE]],
    // "It applies to a patterned line only."
    ["edge.patternCount", [{ channel: "edge.style", values: COUNTED_PATTERNS }]],
    // "Drawn on solid lines."
    ["edge.gradientColors", [{ channel: "edge.style", values: ["solid"] }]],
    ["edge.gradientStops", [{ channel: "edge.style", values: ["solid"] }]],
    ["edge.gradientKind", [{ channel: "edge.style", values: ["solid"] }]],
    // "Every pixel the line covers is its color at full strength" without blending.
    ["edge.opacity", [BLENDED]],
    ["edge.fadeEnd", [BLENDED]],
    ["edge.fadeStart", [BLENDED, { channel: "edge.fadeEnd", set: true }]],
    ["edge.fadeOpacity", [BLENDED, { channel: "edge.fadeEnd", set: true }]],
    // "Other shapes ignore it."
    ["node.cornerRadius", [{ channel: "node.shape", values: ROUND_CORNER_SHAPES }]],
    ["node.exactCornerRadius", [{ channel: "node.shape", values: ROUND_CORNER_SHAPES }]],
    [
        "node.cornerFraction",
        [
            { channel: "node.shape", values: NODE_SHAPE_VALUES.filter((shape) => isRoundRectangle(shape)) },
            { channel: "node.exactCornerRadius", values: ["false"] },
        ],
    ],
    ["node.shapePoints", [{ channel: "node.shape", values: ["polygon", "round-polygon"] }]],
    ["node.shapeStretchPoints", [{ channel: "node.shape", values: ["polygon", "round-polygon"] }]],
    // "Solids ignore it."
    ["node.shapeRotation", [FLAT_SHAPE]],
    ["node.shapeParts", [FLAT_SHAPE]],
    ["node.shapeLines", [FLAT_SHAPE]],
    ["node.shapeLineWidth", SHAPE_LINES],
    ["node.shapeLineHaloColor", SHAPE_LINES],
    ["node.shapeLineHaloWidth", SHAPE_LINES],
    // Raised edge imitates a flat bevel cut to the node's outline: "in the 2D view only".
    ["node.raisedBorderWidth", [ONLY_2D, FLAT_SHAPE]],
    ["node.raisedBorderLightColor", [ONLY_2D, FLAT_SHAPE]],
    ["node.raisedBorderDarkColor", [ONLY_2D, FLAT_SHAPE]],
    // A zigzag or sinewave border's wave.
    ["node.borderWaveAmplitude", [{ channel: "node.borderStyle", values: ["zigzag", "sinewave"] }]],
    ["node.borderWavePeriod", [{ channel: "node.borderStyle", values: ["zigzag", "sinewave"] }]],
    // "Without `node.labelFit` it changes nothing."
    ["node.labelFit", [FITS]],
    ["node.labelPaddingX", [FITS, LABEL_FIT]],
    ["node.labelPaddingY", [FITS, LABEL_FIT]],
    ["node.labelFitSquare", [FITS, LABEL_FIT]],
    ["node.labelFitQuantum", [FITS, LABEL_FIT]],
    // "also holds its picture (`node.image`)": a picture is fitted round with no label at all (labelFit.ts heldBox).
    ["node.labelFitImage", [LABEL_FIT, IMAGE_SET]],
    ["node.labelFitImagePadding", [LABEL_FIT, IMAGE_SET, { channel: "node.labelFitImage", set: true }]],
    // A model's settings, only on a node drawn as a model.
    ...(
        [
            "node.modelSourceUp",
            "node.modelTurn",
            "node.modelTint",
            "node.modelAnimation",
            "node.modelAnimationSpeed",
            "node.modelAnimationOffset",
            "node.modelDoubleSided",
            "node.modelFit",
            "node.modelCenter",
        ] as const
    ).map((channel): [Channel, readonly ChannelCondition[]] => [channel, [MODEL]]),
    // "Only open caps draw it."
    ...(["Head", "Tail", "MiddleHead", "MiddleTail"] as const).map((end): [Channel, readonly ChannelCondition[]] => [
        `edge.arrow${end}OutlineWidth`,
        [{ channel: `edge.arrow${end}`, values: OPEN_OUTLINE_CAPS }],
    ]),
    // "A cap of another type ignores it."
    ["edge.arrowHeadImage", [{ channel: "edge.arrowHead", values: ["image"] }]],
    ["edge.arrowTailImage", [{ channel: "edge.arrowTail", values: ["image"] }]],
    ["edge.arrowMiddleHeadImage", [{ channel: "edge.arrowMiddleHead", values: ["image"] }]],
    ["edge.arrowMiddleTailImage", [{ channel: "edge.arrowMiddleTail", values: ["image"] }]],
    // A node's and an edge's underlay and overlay are flat plates: "in the 2D view only". An
    // underlay's or overlay's corners are rounded only on a round-cornered shape of its own; unset, it follows the node.
    ...(["Color", "Opacity", "Padding", "Shape"] as const).flatMap(
        (suffix): [Channel, readonly ChannelCondition[]][] => [
            [`node.underlay${suffix}`, [ONLY_2D]],
            [`node.overlay${suffix}`, [ONLY_2D]],
        ],
    ),
    ...(["Color", "Opacity", "Padding"] as const).flatMap((suffix): [Channel, readonly ChannelCondition[]][] => [
        [`edge.overlay${suffix}`, [ONLY_2D]],
    ]),
    ["node.underlayCornerRadius", [ONLY_2D, { channel: "node.underlayShape", values: ROUND_CORNER_SHAPES }]],
    ["node.overlayCornerRadius", [ONLY_2D, { channel: "node.overlayShape", values: ROUND_CORNER_SHAPES }]],
    // A picture drawn at a size of its own (`node.imageFit` "none"). `node.imageClip` has no entry: under
    // every fit it decides whether the picture is cut to the node's outline (a "contain" picture's corners
    // stick out past a sphere's), NodeDecorationMesh.buildImage.
    ["node.imageWidth", [IMAGE_SET, IMAGE_AT_OWN_SIZE]],
    ["node.imageHeight", [IMAGE_SET, IMAGE_AT_OWN_SIZE]],
    ["node.imagePixelSize", [IMAGE_SET, IMAGE_AT_OWN_SIZE]],
    ["node.imageAutoSize", [IMAGE_SET, IMAGE_AT_OWN_SIZE]],
    // Every other setting of the placed picture: nothing to place, fit, tile or fade without `node.image`.
    ...(
        [
            "node.imageFallback",
            "node.imageFit",
            "node.imageOffsetX",
            "node.imageOffsetY",
            "node.imageRepeat",
            "node.imageClip",
            "node.imageSmoothing",
            "node.imageOpacity",
            "node.imageAspect",
        ] as const
    ).map((channel): [Channel, readonly ChannelCondition[]] => [channel, [IMAGE_SET]]),
    // A position places the picture across the room the node leaves it: a stretched ("fill") picture leaves none.
    // Within the other fits the room is the picture's own proportions against the node's, which no channel holds.
    ["node.imagePositionX", [IMAGE_SET, { channel: "node.imageFit", values: ["contain", "cover", "none"] }]],
    ["node.imagePositionY", [IMAGE_SET, { channel: "node.imageFit", values: ["contain", "cover", "none"] }]],
    // A chart's line width only on a line chart; its border and background settings only with a color.
    ["node.chartLineWidth", [{ channel: "node.chartKind", values: ["line"] }]],
    ["node.chartBorderWidth", [{ channel: "node.chartBorderColor", set: true }]],
    ["node.chartBackgroundOpacity", [{ channel: "node.chartBackgroundColor", set: true }]],
    // What a group's padding is a share of, only with a share.
    ["node.groupPaddingOf", [{ channel: "node.groupPaddingRatio", set: true }]],
]);

/** A border thin enough to stay out of the way and thick enough to see: what a border's settings need. */
const THIN_BORDER: ChannelNeed = { channel: "node.borderWidth", value: 0.1 };

/** The first three colors of the element's default categorical palette, for a chart's first bars. */
const THREE_COLORS = OKABE_ITO_COLORS.slice(0, 3).join(" ");

/**
 * The label field channels of one text kind that need a sibling to draw.
 * @param base - The text kind's channel, such as `node.label`.
 * @returns The rows, for channels that exist.
 */
function labelNeeds(base: "node.label" | "edge.label"): [Channel, readonly ChannelNeed[]][] {
    const background: ChannelNeed = { channel: `${base}Background` as Channel, value: "#FFFFFF" };
    const border: ChannelNeed = { channel: `${base}BorderWidth` as Channel, value: 2 };
    const outline: ChannelNeed = { channel: `${base}Outline` as Channel, value: "#FFFFFF" };
    return [
        [`${base}BackgroundOpacity` as Channel, [background]],
        [`${base}CornerRadius` as Channel, [background]],
        [`${base}BackgroundShape` as Channel, [background]],
        // A border's width draws it (in black); its color, alignment and opacity need a width.
        [`${base}Border` as Channel, [border]],
        [`${base}BorderAlign` as Channel, [border]],
        [`${base}BorderOpacity` as Channel, [border]],
        [`${base}OutlineWidth` as Channel, [outline]],
    ];
}

/** What each channel needs written beside it to draw: see {@link ChannelDescriptor.needs}. */
const NEEDS: ReadonlyMap<string, readonly ChannelNeed[]> = new Map<Channel, readonly ChannelNeed[]>([
    ["node.borderColor", [THIN_BORDER]],
    ["node.borderStyle", [THIN_BORDER]],
    ["node.borderOpacity", [THIN_BORDER]],
    ["node.borderPosition", [THIN_BORDER]],
    [
        "node.outerBorderColor",
        // A ring draws on its own, outside whatever border there is or is not: it needs no border width. A thin
        // stroke (the starting Selected row's width is about as thin) with a small gap off the rim, so it reads as
        // a ring and not as a donut the node's width.
        [
            { channel: "node.outerBorderWidth", value: 0.2 },
            { channel: "node.outerBorderOffset", value: 0.1 },
        ],
    ],
    ["node.raisedBorderLightColor", [{ channel: "node.raisedBorderWidth", value: 0.1 }]],
    ["node.raisedBorderDarkColor", [{ channel: "node.raisedBorderWidth", value: 0.1 }]],
    ["node.shapeLines", [THIN_BORDER, { channel: "node.borderColor", value: "#000000" }]],
    [
        "node.shadowColor",
        [
            { channel: "node.shadowOpacity", value: 0.5 },
            { channel: "node.shadowOffsetX", value: 0.1 },
            { channel: "node.shadowOffsetY", value: 0.1 },
        ],
    ],
    // Unset, a plate draws at opacity 0 (nothing) and padding 0 (hidden behind the node it is as large as).
    [
        "node.underlayColor",
        [
            { channel: "node.underlayOpacity", value: 1 },
            { channel: "node.underlayPadding", value: 0.2 },
        ],
    ],
    // Unset, a plate's opacity is 0 and it is not drawn (NodeMesh.createPlate); translucent enough to read as a plate
    // laid over the node, never as its fill color.
    ["node.overlayColor", [{ channel: "node.overlayOpacity", value: 0.3 }]],
    ["node.glowStrength", [{ channel: "node.glow", value: DEFAULT_GLOW_COLOR }]],
    [
        "node.chartKind",
        [
            { channel: "node.chartValues", value: "1 2 3" },
            { channel: "node.chartColors", value: THREE_COLORS },
        ],
    ],
    ["node.chartValues", [{ channel: "node.chartColors", value: THREE_COLORS }]],
    ["node.chartColors", [{ channel: "node.chartValues", value: "1 2 3" }]],
    ["node.wireframe", [{ channel: "node.meshDetail", value: "low" }]],
    ...labelNeeds("node.label"),
    ...labelNeeds("edge.label"),
    // A one-line label's box is its words: alignment moves it only inside the band of its target's width.
    ["node.labelTextAlign", [{ channel: "node.labelBox", value: "words-in-target" }]],
    ["edge.labelTextAlign", [{ channel: "edge.labelBox", value: "words-in-target" }]],
    // Half the width each side of the line, in the line's width units: 2 is a line's width each side.
    ["edge.outlineColor", [{ channel: "edge.outlineWidth", value: 2 }]],
    ["edge.outlineOpacity", [{ channel: "edge.outlineWidth", value: 2 }]],
    ["edge.outlineStyle", [{ channel: "edge.outlineWidth", value: 2 }]],
    [
        "edge.overlayColor",
        [
            // Half strength, and as wide as an outline's start (`edge.outlineWidth` 2 past the default line's 8, so 5
            // either side of its middle): it reaches past the default line's sides.
            { channel: "edge.overlayOpacity", value: 0.5 },
            { channel: "edge.overlayPadding", value: (EDGE_CONSTANTS.DEFAULT_LINE_WIDTH + 2) / 2 },
        ],
    ],
    ["edge.dashLength", [{ channel: "edge.style", value: "dash" }]],
    ["edge.dashGap", [{ channel: "edge.style", value: "dash" }]],
    ["edge.dashArray", [{ channel: "edge.style", value: "dash" }]],
    ["edge.waveAmplitude", [{ channel: "edge.style", value: "sinewave" }]],
    ["edge.wavePeriod", [{ channel: "edge.style", value: "sinewave" }]],
    // Short enough that an ordinary graph's longer lines reach it and fade all the way.
    ["edge.fadeStart", [{ channel: "edge.fadeEnd", value: 150 }]],
    ["edge.fadeOpacity", [{ channel: "edge.fadeEnd", value: 150 }]],
    ["edge.animationSpeed", [{ channel: "edge.style", value: "solid" }]],
    ["edge.supportModel", [{ channel: "edge.curvature", value: true }]],
    ...(
        [
            "edge.supportSpringLength",
            "edge.supportSpringConstant",
            "edge.supportRepulsion",
            "edge.supportCentralGravity",
            "edge.supportUnit",
            "edge.supportScale",
        ] as const
    ).map((channel): [Channel, readonly ChannelNeed[]] => [
        channel,
        [
            { channel: "edge.curvature", value: true },
            { channel: "edge.supportModel", value: "barnesHut" },
        ],
    ]),
]);

/** Tops of a control's range: see {@link ChannelDescriptor.suggestedMax}. */
const SUGGESTED_MAX: ReadonlyMap<string, number> = new Map<Channel, number>([
    ["node.outerBorderCount", 10],
    ["edge.animationSpeed", 5],
    ["edge.patternCount", 50],
    ...(["Head", "Tail", "MiddleHead", "MiddleTail"] as const).flatMap((end) =>
        (["Size", "Width"] as const).map((what): [Channel, number] => [`edge.arrow${end}${what}` as Channel, 5]),
    ),
]);

/**
 * The value an enum channel is drawn with while nothing sets it, where the renderer's own
 * fallback is not in the element's default style: each is the "Unset, ..." of its field.
 */
const ENUM_DEFAULTS: ReadonlyMap<string, string> = new Map<Channel, string>([
    ...(["node", "edge"] as const).flatMap((target): [Channel, string][] =>
        (
            [
                ["Weight", "normal"],
                ["TextAlign", "center"],
                ["Location", "top"],
                ["RunAlign", "baseline"],
                ["LineBox", "font"],
                ["BorderAlign", "outside"],
                ["BorderStyle", "solid"],
                ["BackgroundShape", "rectangle"],
                ["ShiftOf", "box"],
                ["GapOf", "box"],
            ] as const
        ).map(([field, value]): [Channel, string] => [`${target}.label${field}` as Channel, value]),
    ),
    ["node.labelBox", "words"],
    ["edge.labelBox", "words"],
    // Unset, an external label sits against its node's top left corner (or up and left of a line's middle).
    ["node.xlabelLocation", "top-left"],
    ["edge.xlabelLocation", "top-left"],
    // Unset, with no support unit either, lengths are in drawing units (Edge.ts); a unit makes it "unit".
    ["edge.supportScale", "drawing"],
    ["edge.arrowHeadTextWeight", "normal"],
    ["edge.arrowTailTextWeight", "normal"],
]);

/** A label line three node sizes tall, which reads at the default camera on a fitted graph. */
const READABLE_LABEL_SIZE = 3 * LABEL_SIZE_PER_WORLD_UNIT;

/** An arrowhead one and a half node sizes long, which reads at the default camera on a fitted graph. */
const READABLE_ARROW_SIZE = 3;

/** Each channel's first value where its default draws nothing: see {@link ChannelDescriptor.start}. */
const START: ReadonlyMap<string, ChannelScalar> = new Map<Channel, ChannelScalar>([
    // The count's floor (2) draws only a mark at each end, so the line seems to vanish.
    ["edge.patternCount", 10],
    // 0 draws a still line.
    ["edge.animationSpeed", 1],
    ["node.labelSize", READABLE_LABEL_SIZE],
    ["edge.labelSize", READABLE_LABEL_SIZE],
    // A tooltip is a label shown on hover, read at the same size.
    ["node.tooltipSize", READABLE_LABEL_SIZE],
    ["edge.tooltipSize", READABLE_LABEL_SIZE],
    // An end caption is a label at an end of the line, read at the same size.
    ["edge.arrowHeadTextSize", READABLE_LABEL_SIZE],
    ["edge.arrowTailTextSize", READABLE_LABEL_SIZE],
    // 0 draws no raised edge; a tenth of the node shows it.
    ["node.raisedBorderWidth", 0.1],
    // An end with no arrowhead draws nothing: an editor adding an end starts with the plain arrow.
    ["edge.arrowHead", "normal"],
    ["edge.arrowTail", "normal"],
    ["edge.arrowMiddleHead", "normal"],
    ["edge.arrowMiddleTail", "normal"],
    // An arrowhead of size 1 is half a node long: a few pixels on a fitted graph, the same as the arrow a directed
    // graph already draws, and too small to tell its direction part-way along the line. Three reads at the default
    // camera, as a label three node sizes tall does.
    ...(["Head", "Tail", "MiddleHead", "MiddleTail"] as const).map((end): [Channel, number] => [
        `edge.arrow${end}Size` as Channel,
        READABLE_ARROW_SIZE,
    ]),
]);

/** What a style editor writes beside each channel when it adds it, beyond its needs: see {@link ChannelDescriptor.startsWith}. */
const STARTS_WITH: ReadonlyMap<string, readonly ChannelNeed[]> = new Map<Channel, readonly ChannelNeed[]>([
    // A plate behind the node starts as a card, never as a ring the node's own shape (ia-design 2).
    ["node.underlayColor", [{ channel: "node.underlayShape", value: "round-rectangle" }]],
    // A plate over the node draws at padding 0, exactly over it; 0.1 past it reads as larger. Padding is in the
    // per-size units every plate and border width uses (NodeMesh.extentPerSize): a tenth of a size-1 node.
    ["node.overlayColor", [{ channel: "node.overlayPadding", value: 0.1 }]],
]);

/**
 * How far one step moves a number channel: see {@link ChannelDescriptor.step}.
 * @param descriptor - The declared descriptor.
 * @returns The step, or undefined for a channel that carries no number.
 */
function stepOf(descriptor: ChannelDescriptor): number | undefined {
    if (descriptor.accepts !== "number") {
        return undefined;
    }

    if (descriptor.max === 1) {
        return 0.01;
    }

    return descriptor.perWorldUnit !== undefined || descriptor.channel === "edge.patternCount" ? 1 : 0.1;
}

/**
 * Every channel, with what the element actually does with it and what a style editor needs to
 * draw a row for it: a short name, a group, the default it opens on, and why it cannot be set.
 *
 * The defaults are read from the element's default styles once, when this module loads.
 */
export const CHANNEL_DESCRIPTORS: Readonly<Record<Channel, ChannelDescriptor>> = Object.fromEntries(
    Object.values(DECLARED).map((descriptor): [Channel, ChannelDescriptor] => {
        const value = shippedDefault(descriptor) ?? descriptor.default ?? ENUM_DEFAULTS.get(descriptor.channel);
        const suggestedMax = descriptor.suggestedMax ?? SUGGESTED_MAX.get(descriptor.channel);
        const step = descriptor.step ?? stepOf(descriptor);
        const modifies = MODIFIES.get(descriptor.channel);
        const listOf = LIST_OF.get(descriptor.channel);
        const listItems = ITEM_RANGES.get(descriptor.channel);
        const appliesWhen = APPLIES_WHEN.get(descriptor.channel);
        const needs = NEEDS.get(descriptor.channel);
        const start = START.get(descriptor.channel);
        const startsWith = STARTS_WITH.get(descriptor.channel);
        const drawnWhen = [
            ...(appliesWhen === undefined ? [] : [appliesWhen]),
            ...(DRAWN_WHEN.get(descriptor.channel) ?? []),
        ];

        return [
            descriptor.channel,
            {
                ...descriptor,
                ...(value === undefined ? {} : { default: value }),
                ...(step === undefined ? {} : { step }),
                ...(suggestedMax === undefined ? {} : { suggestedMax }),
                ...(modifies === undefined ? {} : { modifies }),
                ...(listOf === undefined ? {} : { listOf }),
                ...(listItems === undefined ? {} : { listItems }),
                ...(appliesWhen === undefined ? {} : { appliesWhen }),
                ...(drawnWhen.length === 0 ? {} : { drawnWhen: Object.freeze(drawnWhen) }),
                ...(needs === undefined ? {} : { needs }),
                ...(start === undefined ? {} : { start }),
                ...(startsWith === undefined ? {} : { startsWith }),
                // @experimental file-styles
                ...(FILE_STYLE_CHANNELS.has(descriptor.channel) ? { feature: "file-styles" as const } : {}),
            },
        ];
    }),
) as Record<Channel, ChannelDescriptor>;

/** Every channel name, in table order. */
export const CHANNELS: readonly Channel[] = Object.keys(CHANNEL_DESCRIPTORS) as Channel[];

/** Where each label style field lands in the renderer's spelling, for the fields whose two spellings differ. */
const LABEL_STYLE_PATH_OF_FIELD: ReadonlyMap<string, string> = new Map(
    (Object.keys(LABEL_FIELD_OF_SUFFIX) as (keyof typeof LABEL_FIELD_OF_SUFFIX)[]).map((suffix) => [
        LABEL_FIELD_OF_SUFFIX[suffix],
        LABEL_STYLE_PATH_OF_SUFFIX[suffix],
    ]),
);

/** Every channel by its target and style path, built on first use. */
let channelAtPath: ReadonlyMap<string, Channel> | undefined;

/**
 * The field channels one written label style value stands for: `node.labelFont` for the `font`
 * of a `node.labelStyle`, `edge.arrowHeadTextSize` for the `sizePx` of an
 * `edge.arrowHeadTextStyle`. A field no channel writes on its own is left out.
 * @param channel - A channel that takes a label style (`accepts: "labelStyle"`), or any other.
 * @param value - The value written to it.
 * @returns The field channels, in the order the value lists its fields; empty for any other channel.
 */
export function labelStyleFieldChannels(channel: Channel, value: unknown): readonly Channel[] {
    const descriptor = CHANNEL_DESCRIPTORS[channel] as ChannelDescriptor | undefined;
    if (descriptor?.accepts !== "labelStyle" || typeof value !== "object" || value === null) {
        return [];
    }

    channelAtPath ??= new Map(
        CHANNELS.map((each): [string, Channel] => {
            const { target, stylePath } = CHANNEL_DESCRIPTORS[each];
            return [`${target} ${stylePath}`, each];
        }),
    );
    const found: Channel[] = [];
    for (const [field, held] of Object.entries(value)) {
        const path = LABEL_STYLE_PATH_OF_FIELD.get(field) ?? field;
        const at =
            held === undefined ? undefined : channelAtPath.get(`${descriptor.target} ${descriptor.stylePath}.${path}`);
        if (at !== undefined && at !== channel) {
            found.push(at);
        }
    }

    return found;
}

/**
 * The channels that paint a node's or an edge's own color and size: what coloring or sizing
 * nodes or edges by a value sets, and what an algorithm's suggested style paints.
 *
 * ```ts
 * import { PRIMARY_CHANNELS } from "@graphty/graphty-element/catalog";
 *
 * PRIMARY_CHANNELS.edge.size; // "edge.width"
 * ```
 * @since 3.40.0
 */
export const PRIMARY_CHANNELS = Object.freeze({
    /** A node's primary channels. */
    node: Object.freeze({
        /** The channel that colors a node. */
        color: "node.color",
        /** The channel that sizes a node. */
        size: "node.size",
    }),
    /** An edge's primary channels. */
    edge: Object.freeze({
        /** The channel that colors an edge. */
        color: "edge.color",
        /** The channel that sizes an edge: its line's width. */
        size: "edge.width",
    }),
} as const) satisfies Readonly<Record<"node" | "edge", { readonly color: Channel; readonly size: Channel }>>;

/** Every channel that carries a color, which is the set {@link ColorChannel} names. */
export const COLOR_CHANNELS: readonly ColorChannel[] = CHANNELS.filter(
    (channel): channel is ColorChannel => CHANNEL_DESCRIPTORS[channel].accepts === "color",
);

/**
 * Whether a name is a channel.
 *
 * A misspelled channel must never be a silent no-op, so every door that takes a channel name
 * from outside the element goes through this and reports `E_UNKNOWN_CHANNEL` when it answers
 * false.
 * @param name - The name to check, from anywhere at all.
 * @returns True when the element has a channel by that name.
 */
export function isChannel(name: unknown): name is Channel {
    return typeof name === "string" && Object.hasOwn(CHANNEL_DESCRIPTORS, name);
}

/**
 * Look one channel up.
 * @param channel - The channel name.
 * @returns Its descriptor, or undefined when the element has no channel by that name.
 */
export function channelDescriptor(channel: string): ChannelDescriptor | undefined {
    return isChannel(channel) ? CHANNEL_DESCRIPTORS[channel] : undefined;
}

/**
 * The channels that paint one kind of element, which is what a channel picker offers once the
 * layer has said whether it paints nodes or edges.
 * @param target - Nodes or edges.
 * @returns Every channel for that target, in table order.
 */
export function channelsFor(target: "node" | "edge"): readonly ChannelDescriptor[] {
    return target === "node" ? NODE_CHANNELS : EDGE_CHANNELS;
}

/**
 * The channels of one target in table order, built once: the same array on every call, so a
 * catalog that lists them unchanged hands back the identical object.
 * @param target - Nodes or edges.
 * @returns The frozen list.
 */
function channelsOf(target: "node" | "edge"): readonly ChannelDescriptor[] {
    return Object.freeze(
        CHANNELS.map((channel) => CHANNEL_DESCRIPTORS[channel]).filter((descriptor) => descriptor.target === target),
    );
}

const NODE_CHANNELS = channelsOf("node");
const EDGE_CHANNELS = channelsOf("edge");

/**
 * The values the `file-styles` experiment adds, by the value list a channel shares: every channel
 * that takes a node shape, an arrowhead, a line pattern or a size mode reads one of these lists.
 */
const FILE_STYLE_VALUES = new Map<readonly string[], ReadonlySet<string>>([
    [NODE_SHAPE_VALUES, new Set(FILE_STYLE_NODE_SHAPES)],
    [ARROW_VALUES, new Set(FILE_STYLE_ARROWS)],
    [EDGE_LINE_VALUES, new Set(FILE_STYLE_LINE_PATTERNS)],
    [NODE_SIZE_MODE_VALUES, new Set(FILE_STYLE_SIZE_MODES)],
]);

/**
 * A channel as it stands with the `file-styles` experiment off: without the values the experiment
 * added. The descriptor itself when it carries none of them.
 * @param descriptor - The channel.
 * @returns The descriptor, its value list narrowed.
 */
export function withoutFileStyleValues(descriptor: ChannelDescriptor): ChannelDescriptor {
    const gated = descriptor.values === undefined ? undefined : FILE_STYLE_VALUES.get(descriptor.values);
    return gated === undefined
        ? descriptor
        : Object.freeze({
              ...descriptor,
              values: Object.freeze(descriptor.values?.filter((value) => !gated.has(value))),
          });
}

/**
 * The channels of one target with the `file-styles` experiment off: none the experiment added, and
 * none of the values it added. Built once per target.
 * @param target - Nodes or edges.
 * @returns The frozen list, in table order.
 */
function withoutFileStyles(target: "node" | "edge"): readonly ChannelDescriptor[] {
    return Object.freeze(
        channelsFor(target)
            .filter((descriptor) => descriptor.feature === undefined)
            .map(withoutFileStyleValues),
    );
}

let offLists: { readonly node: readonly ChannelDescriptor[]; readonly edge: readonly ChannelDescriptor[] } | undefined;

/**
 * The channels one session offers for a target: every channel with the `file-styles` experiment
 * on, the same array {@link channelsFor} returns; without what the experiment added otherwise.
 * @param target - Nodes or edges.
 * @param fileStyles - Whether the session switched the experiment on.
 * @returns The channels, the same array on every call with the same arguments.
 */
export function sessionChannels(target: "node" | "edge", fileStyles: boolean): readonly ChannelDescriptor[] {
    if (fileStyles) {
        return channelsFor(target);
    }

    offLists ??= { node: withoutFileStyles("node"), edge: withoutFileStyles("edge") };
    return offLists[target];
}

/**
 * Why a binding may not write `node.model`, or null when it may (design/rendering/node-models.md,
 * section 2.2).
 *
 * An encoded or computed `node.model` -- a value map, a column of URLs, a template -- may name asset
 * ids and `http`/`https` URLs. A URL read from the data is never fetched on the binding's say-so:
 * its host must be allowed by the page or the reader (`session.network`), each distinct URL is
 * fetched once, and private addresses are refused. The values a binding lists itself (`map`,
 * `other.value`, `missing.value`) must each be one of the two; anything else could not name a model.
 * @param binding - The binding written to `node.model`.
 * @param path - Where in the specification it sits, such as `encode.node.model`.
 * @returns The `E_MODEL_URL_BLOCKED` problem, or null.
 */
export function modelBindingProblem(
    binding: Binding,
    path: string,
): { readonly code: "E_MODEL_URL_BLOCKED"; readonly message: string; readonly path: string } | null {
    if ("value" in binding || !("by" in binding)) {
        return null;
    }

    const listed: [string, unknown][] = [
        ...Object.entries(binding.map ?? {}).map(([name, value]): [string, unknown] => [`.map.${name}`, value]),
        ...(binding.other === undefined ? [] : [[".other.value", binding.other.value] as [string, unknown]]),
        ...(typeof binding.missing === "object"
            ? [[".missing.value", binding.missing.value] as [string, unknown]]
            : []),
    ];
    const bad = listed.find(
        ([, value]) => !isAssetId(value) && !(typeof value === "string" && /^https?:\/\//i.test(value)),
    );

    return bad === undefined
        ? null
        : {
              code: "E_MODEL_URL_BLOCKED",
              message:
                  `An encoded node.model names asset ids or http(s) URLs: ${JSON.stringify(bad[1])} is neither. ` +
                  "Add the file with session.assets.add and map the category to the id it returns.",
              path: `${path}${bad[0]}`,
          };
}

/** A removed channel's value read into the channels that draw its look now, or dropped. */
export interface RemovedChannelRead<T> {
    /** The layer, naming only current channels. */
    readonly spec: T;
    /** The removed channels that had no translation and were dropped, as named in the layer. */
    readonly dropped: readonly string[];
}

const HALO_KEYS = ["node.halo", "node.haloColor", "node.haloScale", "node.haloSize", "node.haloOpacity"] as const;
const BAND_KEYS = ["edge.bandColor", "edge.bandWidth", "edge.bandOpacity"] as const;
const UNDERLAY_KEYS = ["edge.underlayColor", "edge.underlayOpacity", "edge.underlayPadding"] as const;
const REMOVED_KEYS: ReadonlySet<string> = new Set([
    ...HALO_KEYS,
    ...BAND_KEYS,
    ...UNDERLAY_KEYS,
    "node.outline",
    "node.outlineWidth",
]);

/** Bound values that read straight across to a current channel; every other removed binding is dropped. */
const REMOVED_BINDINGS: ReadonlyMap<string, string> = new Map([
    ["node.haloColor", "node.outerBorderColor"],
    ["node.haloOpacity", "node.outerBorderOpacity"],
    ["node.outline", "node.borderColor"],
    ["edge.bandColor", "edge.outlineColor"],
    ["edge.bandOpacity", "edge.outlineOpacity"],
    ["edge.underlayColor", "edge.outlineColor"],
    ["edge.underlayOpacity", "edge.outlineOpacity"],
]);

/**
 * An edge's removed band (`edge.band*`, `bandWidth` s a casing s times twice the line's width) and underlay
 * (`edge.underlay*`, twice its padding across whatever the line's width) as its outline, which draws both.
 * @param set - The layer's set values.
 * @returns The outline values they read as.
 */
function readRemovedCasing(set: Readonly<Record<string, unknown>>): Record<string, unknown> {
    const added: Record<string, unknown> = {};
    const paint = (color: string, opacity: string): void => {
        if (color in set) {
            added["edge.outlineColor"] = set[color];
        }
        if (opacity in set) {
            added["edge.outlineOpacity"] = set[opacity];
        }
    };
    if (UNDERLAY_KEYS.some((key) => key in set)) {
        const padding = set["edge.underlayPadding"];
        added["edge.outlineScale"] = 0;
        added["edge.outlineWidth"] = typeof padding === "number" ? Math.max(0, 2 * padding) : 0;
        paint("edge.underlayColor", "edge.underlayOpacity");
    }
    if (BAND_KEYS.some((key) => key in set)) {
        const scale = set["edge.bandWidth"] ?? DEFAULT_SELECTION_STYLE.edgeScale;
        added["edge.outlineScale"] = typeof scale === "number" ? Math.max(0, 2 * scale) : 0;
        added["edge.outlineWidth"] = 0;
        paint("edge.bandColor", "edge.bandOpacity");
    }
    return added;
}

/**
 * An edge band's width written as the other band kind, so a style editor that turns an outline into an overlay
 * (or back) keeps the band it draws. An overlay of `edge.overlayPadding` p is 2p across whatever the line's width,
 * as an outline of `edge.outlineScale` 0 and `edge.outlineWidth` 2p is. An outline of any other scale is
 * `edge.outlineScale` line widths plus `edge.outlineWidth` across, so it reads as an overlay along a line of
 * `lineWidth`, the default line's width (`EDGE_CONSTANTS.DEFAULT_LINE_WIDTH`) when not given.
 * @param to - The kind to write: `"outline"` (`edge.outline*`) or `"overlay"` (`edge.overlay*`).
 * @param values - The band's current values, of the other kind.
 * @param lineWidth - The width of the line the band is drawn along (`edge.width`); the default line's when omitted.
 * @returns The width channels of `to` that draw the same band, or undefined when the band sets no width (no
 * overlay padding, or no outline width or scale).
 */
export function edgeBandWidthAs(
    to: "outline" | "overlay",
    values: Readonly<Record<string, unknown>>,
    lineWidth: number = EDGE_CONSTANTS.DEFAULT_LINE_WIDTH,
): Readonly<Record<string, number>> | undefined {
    if (to === "outline") {
        const padding = values["edge.overlayPadding"];
        return typeof padding === "number" ? { "edge.outlineScale": 0, "edge.outlineWidth": 2 * padding } : undefined;
    }
    const width = values["edge.outlineWidth"];
    const scale = values["edge.outlineScale"];
    if (typeof width !== "number" && typeof scale !== "number") {
        return undefined;
    }
    const extra = typeof width === "number" ? width : 0;
    if (scale === 0) {
        return { "edge.overlayPadding": extra / 2 };
    }
    return { "edge.overlayPadding": (lineWidth * (typeof scale === "number" ? scale : 1) + extra) / 2 };
}

/**
 * The set values of a layer that names removed channels, in current channels.
 * @param set - The layer's set values.
 * @returns The values in current channels, with what was dropped.
 */
function readRemovedSet(set: Readonly<Record<string, unknown>>): {
    values: Record<string, unknown>;
    dropped: string[];
} {
    const added: Record<string, unknown> = {};
    if (HALO_KEYS.some((key) => key in set)) {
        if (set["node.halo"] === false) {
            added["node.outerBorderWidth"] = 0;
        } else {
            const scale = set["node.haloScale"] ?? set["node.haloSize"] ?? DEFAULT_SELECTION_STYLE.scale;
            added["node.outerBorderColor"] = set["node.haloColor"] ?? DEFAULT_SELECTION_STYLE.color;
            added["node.outerBorderWidth"] = typeof scale === "number" ? Math.max(0, (scale - 1) / 2) : 0;
            added["node.outerBorderOpacity"] = set["node.haloOpacity"] ?? DEFAULT_SELECTION_STYLE.opacity;
        }
    }
    if ("node.outline" in set) {
        added["node.borderColor"] = set["node.outline"];
        added["node.borderWidth"] = THIN_BORDER.value;
    }
    const kept = Object.entries(set).filter(([key]) => !REMOVED_KEYS.has(key));
    // a current channel the layer names itself wins over a translated one
    return {
        values: { ...added, ...readRemovedCasing(set), ...Object.fromEntries(kept) },
        dropped: "node.outlineWidth" in set ? ["node.outlineWidth"] : [],
    };
}

/**
 * The bindings of a layer that names removed channels, in current channels.
 * @param encode - The layer's bindings.
 * @returns The bindings in current channels, with what was dropped.
 */
function readRemovedEncode(encode: Readonly<Record<string, unknown>>): {
    values: Record<string, unknown>;
    dropped: string[];
} {
    const added = Object.entries(encode).flatMap(([key, value]): [string, unknown][] => {
        const to = REMOVED_BINDINGS.get(key);
        return to === undefined ? [] : [[to, value]];
    });
    const kept = Object.entries(encode).filter(([key]) => !REMOVED_KEYS.has(key));
    return {
        values: { ...Object.fromEntries(added), ...Object.fromEntries(kept) },
        dropped: Object.keys(encode).filter((key) => REMOVED_KEYS.has(key) && !REMOVED_BINDINGS.has(key)),
    };
}

/**
 * A saved layer that names a removed channel, read with the channels that draw its look today, so
 * a document an earlier build wrote opens with the look it was saved with.
 *
 * The halo was a ring drawn wider: `node.halo*` reads as `node.outerBorder*`, any halo channel
 * switching the ring on as it switched the halo on (a bound one too), with the old selection look
 * filling in what it did not set (`node.haloScale` s is a ring `(s - 1) / 2` wide), and `node.halo: false` a ring
 * of width 0. The node outline reads as a border (`node.outline` to `node.borderColor`, with the
 * width a border needs). An edge's band (`edge.band*`) and underlay (`edge.underlay*`) read as its outline
 * (`edge.outline*`): a band of width s is `edge.outlineScale` 2s, an underlay of padding p `edge.outlineScale` 0
 * and `edge.outlineWidth` 2p. A bound halo scale, band width, underlay padding and `node.outlineWidth` have no
 * reading and are dropped. Where a layer names the current channel too, the current one wins.
 * @param spec - A layer as a document or a caller gives it.
 * @returns The layer in current channels and what was dropped.
 */
export function readRemovedChannels<T extends { readonly set?: object; readonly encode?: object }>(
    spec: T,
): RemovedChannelRead<T> {
    const names = (entries: object | undefined): boolean =>
        entries !== undefined && Object.keys(entries).some((key) => REMOVED_KEYS.has(key));
    if (!names(spec.set) && !names(spec.encode)) {
        return { spec, dropped: [] };
    }
    let set = spec.set === undefined ? undefined : readRemovedSet(spec.set as Record<string, unknown>);
    const encode = spec.encode === undefined ? undefined : readRemovedEncode(spec.encode as Record<string, unknown>);
    // a bound halo channel switches the ring on too: give it the old selection look's width
    const bound = spec.encode;
    const boundHalo = bound !== undefined && HALO_KEYS.some((key) => key in bound);
    if (boundHalo && !(set?.values !== undefined && "node.outerBorderWidth" in set.values)) {
        set = {
            values: { ...set?.values, "node.outerBorderWidth": (DEFAULT_SELECTION_STYLE.scale - 1) / 2 },
            dropped: set?.dropped ?? [],
        };
    }
    // a bound band or underlay drew at its width unset: give the outline that width (a band's default scale)
    const casingKeys = Object.keys(bound ?? {}).filter((key) =>
        ([...BAND_KEYS, ...UNDERLAY_KEYS] as readonly string[]).includes(key),
    );
    if (casingKeys.length > 0 && !(set?.values !== undefined && "edge.outlineScale" in set.values)) {
        const casing = readRemovedCasing(Object.fromEntries(casingKeys.map((key) => [key, undefined])));
        set = {
            // the layer's own outline width wins over the translated one
            values: {
                "edge.outlineScale": casing["edge.outlineScale"],
                "edge.outlineWidth": casing["edge.outlineWidth"],
                ...set?.values,
            },
            dropped: set?.dropped ?? [],
        };
    }
    return {
        spec: {
            ...spec,
            ...(set === undefined ? {} : { set: set.values }),
            ...(encode === undefined ? {} : { encode: encode.values }),
        },
        dropped: [...(encode?.dropped ?? []), ...(set?.dropped ?? [])],
    };
}

// ---------------------------------------------------------------------------------------------
// Shader lists: resolved by place
// ---------------------------------------------------------------------------------------------

/** The most stacking uses (every place but `paint`, `replace` and `group`) drawn on one element. */
export const STACK_CAP = 4;

/** Where a resolved list keeps the uses the last layer merged into it wrote. */
const LATEST = Symbol("graphty.latestUses");

/** A resolved list, carrying the last layer's uses out of sight of iteration. */
type ResolvedUses = ShaderUse[] & { [LATEST]?: ReadonlySet<ShaderUse> };

/**
 * Whether a channel's values are shader use lists: `node.shaders` and `edge.shaders`.
 * @param channel - The channel.
 * @returns True for the two list channels.
 */
export function isShaderListChannel(channel: string): boolean {
    return channel === "node.shaders" || channel === "edge.shaders";
}

/**
 * Where one use draws: its own place, else its shader's.
 * @param use - The use.
 * @returns The place, or undefined for a shader the catalog does not list.
 */
export function placeOfUse(use: ShaderUse): ShaderPlace | undefined {
    return use.place ?? projectShaderDescriptor(use.shader)?.place;
}

/**
 * Stack a parameter set over another, the higher winning per parameter, into a fresh object with
 * no prototype.
 * @param held - The parameters beneath, or undefined.
 * @param over - The parameters this layer writes.
 * @returns The merged parameters.
 */
function mergeParams(held: unknown, over: object): Record<string, unknown> {
    const merged = Object.create(null) as Record<string, unknown>;
    if (typeof held === "object" && held !== null) {
        Object.assign(merged, held);
    }

    for (const [name, value] of Object.entries(over)) {
        if (value !== undefined) {
            merged[name] = value;
        }
    }

    return merged;
}

/**
 * Resolve one layer's shader uses over what the layers beneath resolved, in list order:
 *
 * - `{ shader, off: true }` removes every use of that shader beneath (and earlier in the list);
 * - a use at `paint` or `replace` removes any use beneath at either, so the last one wins;
 * - every other use stacks on top.
 *
 * A parameter map instead of a list (`{ [shader]: { param: value } }`, what a parameter bound per
 * element paints) sets those parameters on the uses of that shader the last layer wrote, or, when
 * it wrote none, on every use of it beneath.
 * @param held - What the layers beneath resolved, or undefined.
 * @param over - What this layer paints.
 * @returns The resolved list, a fresh array.
 */
function mergeShaderUses(held: unknown, over: unknown): readonly ShaderUse[] {
    const beneath: readonly ShaderUse[] = Array.isArray(held) ? (held as ShaderUse[]) : [];
    if (!Array.isArray(over)) {
        return patchUses(beneath, over);
    }

    let out: ShaderUse[] = [...beneath];
    const latest = new Set<ShaderUse>();
    for (const use of over as readonly ShaderUse[]) {
        if (use.off === true) {
            out = out.filter((each) => each.shader !== use.shader);
            continue;
        }

        if (isExclusivePlace(placeOfUse(use))) {
            out = out.filter((each) => !isExclusivePlace(placeOfUse(each)));
        }

        out.push(use);
        latest.add(use);
    }

    return withLatest(out, latest);
}

/**
 * A list with the uses the last layer wrote attached.
 * @param list - The list.
 * @param latest - The uses.
 * @returns The list.
 */
function withLatest(list: ShaderUse[], latest: ReadonlySet<ShaderUse>): readonly ShaderUse[] {
    Object.defineProperty(list, LATEST, { value: latest, enumerable: false });
    return list;
}

/**
 * Set parameters per shader on a resolved list (see {@link mergeShaderUses}).
 * @param beneath - The list.
 * @param patch - Parameters by shader id.
 * @returns The patched list, a fresh array.
 */
function patchUses(beneath: readonly ShaderUse[], patch: unknown): readonly ShaderUse[] {
    if (typeof patch !== "object" || patch === null) {
        return beneath;
    }

    const latest = (beneath as ResolvedUses)[LATEST] ?? new Set<ShaderUse>();
    const kept = new Set<ShaderUse>();
    const out = [...beneath];
    const entries: [string, unknown][] = Object.entries(patch);
    for (const [id, params] of entries) {
        if (typeof params !== "object" || params === null) {
            continue;
        }

        const own = out.some((use) => use.shader === id && latest.has(use));
        out.forEach((use, at) => {
            if (use.shader === id && (!own || latest.has(use))) {
                const patched = { ...use, params: mergeParams(use.params, params) as ShaderUse["params"] };
                out[at] = patched;
                if (latest.has(use)) {
                    kept.add(patched);
                }
            }
        });
    }

    for (const use of latest) {
        if (out.includes(use)) {
            kept.add(use);
        }
    }

    return withLatest(out, kept);
}

/**
 * What one element draws from its resolved list: the one use at `paint` or `replace`, if any,
 * and the stacking uses (not `group`), at most {@link STACK_CAP}, the highest kept.
 * @param uses - The resolved list, or undefined.
 * @returns The covering use, the stacking ones with their places, and how many the cap left out.
 */
export function drawnUses(uses: readonly ShaderUse[] | undefined): {
    readonly exclusive: { readonly use: ShaderUse; readonly place: ShaderPlace } | null;
    readonly stacked: readonly { readonly use: ShaderUse; readonly place: ShaderPlace }[];
    readonly left: number;
} {
    let exclusive: { use: ShaderUse; place: ShaderPlace } | null = null;
    const stacked: { use: ShaderUse; place: ShaderPlace }[] = [];
    for (const use of uses ?? []) {
        const place = placeOfUse(use);
        if (place === undefined || use.off === true) {
            continue;
        }

        if (isExclusivePlace(place)) {
            exclusive = { use, place };
        } else {
            stacked.push({ use, place });
        }
    }

    const left = Math.max(0, stacked.length - STACK_CAP);
    return { exclusive, stacked: stacked.slice(left), left };
}

/**
 * Stack a value over what lies beneath on a channel whose values merge rather than replace: a
 * label style (field by field), a shader list (resolved by place) or a label list (merged by id).
 * @param channel - The channel.
 * @param held - What the layers beneath painted, or undefined.
 * @param over - What this layer paints.
 * @returns The merged value.
 */
export function mergeChannelValue(channel: string, held: unknown, over: object): unknown {
    const listOf = LIST_OF.get(channel);
    if (listOf !== undefined) {
        return mergeListItems(held, over, listOf);
    }

    if (isLabelListChannel(channel)) {
        return mergeLabelEntries(held, over);
    }

    return isShaderListChannel(channel) ? mergeShaderUses(held, over) : mergeLabelStyle(held, over);
}

/** Where a list item's address points: the list channel and the item's index from 0. */
export interface ListItemTarget {
    /** The list channel. */
    readonly channel: Channel;
    /** The item's index, from 0. */
    readonly index: number;
}

/** The key a list item patch carries its items under, so it is never taken for a list. */
const LIST_ITEMS = "listItems";

/**
 * The `encode` key that addresses one item of a list channel: see {@link ListItemAddress}.
 * @param channel - The list channel (its descriptor has a `listOf`).
 * @param index - The item, from 0.
 * @returns The address.
 * @since 3.62.0
 */
export function listItemAddress(channel: Channel, index: number): ListItemAddress {
    return `${channel}.${index}` as ListItemAddress;
}

/**
 * Read an `encode` key that addresses one item of a list channel.
 * @param name - The key.
 * @returns Where it points, or null when it is not a list item's address.
 * @since 3.62.0
 */
export function parseListItemAddress(name: string): ListItemTarget | null {
    const match = /^((?:node|edge)\.[A-Za-z]+)\.(\d+)$/.exec(name);
    if (match === null || !LIST_OF.has(match[1])) {
        return null;
    }

    return { channel: match[1] as Channel, index: Number(match[2]) };
}

/**
 * One item of a list, as the patch a list item binding paints.
 * @param index - The item.
 * @param value - Its value: a number, or a color (written as its hex).
 * @returns The patch.
 */
export function listItemPatch(index: number, value: unknown): object {
    const items = Object.create(null) as Record<string, unknown>;
    items[String(index)] = typeof value === "object" && value !== null && "hex" in value ? value.hex : value;
    return { [LIST_ITEMS]: items };
}

/**
 * Change items of a resolved list (its items separated by spaces): see {@link listItemPatch}.
 * A color list changes only the items it holds: a color past its end has no band or slice to
 * change. A number list (shares, opacities) is padded with unset items (`auto`, which the renderer
 * reads as unset, `UNSET_LIST_ITEM`) up to the item, so an item over a list left unset draws.
 * @param held - The list the layers beneath resolve, or what a patch over nothing holds.
 * @param over - The patch, or a whole list.
 * @param listOf - What the list holds.
 * @returns The list.
 */
function mergeListItems(held: unknown, over: object, listOf: "color" | "number"): unknown {
    const items = (over as { readonly [LIST_ITEMS]?: Readonly<Record<string, unknown>> })[LIST_ITEMS];
    if (items === undefined) {
        return over;
    }

    // A color over no list draws nothing: there is no list to change.
    if (typeof held !== "string" && listOf === "color") {
        return held;
    }

    const list = typeof held === "string" ? held.split(/\s+/).filter((item) => item !== "") : [];
    for (const [at, value] of Object.entries(items)) {
        if (typeof value === "string" || typeof value === "number") {
            putListItem(list, Number(at), String(value), listOf === "number");
        }
    }

    return list.length === 0 ? held : list.join(" ");
}

/**
 * Put one item in a list's place: past its end, a number list grows with unset items (`auto`) up to it, a color
 * list is left as it is.
 * @param list - the items, changed in place.
 * @param index - the item's place.
 * @param value - its value.
 * @param grows - whether the list grows to hold it.
 */
function putListItem(list: string[], index: number, value: string, grows: boolean): void {
    while (grows && list.length <= index) {
        list.push("auto");
    }
    if (index < list.length) {
        list[index] = value;
    }
}

/**
 * The indices of a list item patch that land past the end of the list beneath, and so change
 * nothing: every one of them over no list.
 * @param held - What the layers beneath painted, or undefined.
 * @param over - The list item patch.
 * @returns The indices left out, and the length of the list beneath (0 over no list).
 */
export function listItemsPastEnd(held: unknown, over: object): { readonly indices: number[]; readonly length: number } {
    const items = (over as { readonly [LIST_ITEMS]?: Readonly<Record<string, unknown>> })[LIST_ITEMS] ?? {};
    const length = typeof held === "string" ? held.split(/\s+/).filter((item) => item !== "").length : 0;

    return {
        indices: Object.keys(items)
            .map(Number)
            .filter((index) => index >= length),
        length,
    };
}

/** Where a parameter address points: the list channel, the shader and the parameter. */
export interface ShaderParamTarget {
    /** The list channel the value lands in. */
    readonly channel: Channel;
    /** The shader id. */
    readonly shader: string;
    /** The parameter id. */
    readonly param: string;
}

/**
 * The `encode` key that addresses one shader parameter, `"<target>.shaders.<shader id>.<parameter id>"`:
 * a layer that encodes it overrides that parameter of the shader's use, its own or the one the
 * layers beneath give, and nothing else of it.
 * @param target - Nodes or edges.
 * @param shader - The shader id.
 * @param param - The parameter's name.
 * @returns The address.
 * @since 3.62.0
 */
export function shaderParamAddress(target: "node" | "edge", shader: string, param: string): ShaderParamAddress {
    return `${target}.shaders.${shader}.${param}`;
}

/**
 * Read an `encode` key that addresses one shader parameter:
 * `"<target>.shaders.<shader id>.<parameter id>"`.
 * @param name - The key.
 * @returns Where it points, or null when it is not a parameter address.
 * @since 3.62.0
 */
export function parseShaderParamAddress(name: string): ShaderParamTarget | null {
    const match = /^(node|edge)\.(shaders)\.(.+)\.([^./]+)$/.exec(name);
    if (match === null) {
        return null;
    }

    return { channel: `${match[1]}.${match[2]}` as Channel, shader: match[3], param: match[4] };
}

/**
 * A shader list or parameter map as the repaint holds it: a deep copy with no prototype on any
 * map, so no key can reach `Object.prototype` however it is spelled.
 * @param value - A value a layer wrote, already checked.
 * @returns The copy.
 */
export function prototypeFreeMap(value: object): Record<string, unknown> {
    if (Array.isArray(value)) {
        return Object.freeze(
            value.map((entry: unknown) =>
                typeof entry === "object" && entry !== null ? prototypeFreeMap(entry) : entry,
            ),
        ) as unknown as Record<string, unknown>;
    }

    const copy = Object.create(null) as Record<string, unknown>;
    const entries: [string, unknown][] = Object.entries(value);
    for (const [key, entry] of entries) {
        copy[key] = typeof entry === "object" && entry !== null ? prototypeFreeMap(entry) : entry;
    }

    return copy;
}

// ---------------------------------------------------------------------------------------------
// Label lists: several labels per element, merged by id
// ---------------------------------------------------------------------------------------------

/**
 * Whether a channel's values are label lists: `node.labels` and `edge.labels`.
 * @param channel - The channel.
 * @returns True for the two label list channels.
 */
export function isLabelListChannel(channel: string): boolean {
    return channel === "node.labels" || channel === "edge.labels";
}

/**
 * Stack one layer's labels over what the layers beneath resolved, by id: an entry sets the fields
 * it names over the entry with its id beneath (its style field by field), `off` removes the label
 * with its id (kept as an off entry, so the main label is hidden too), and a new id adds a label.
 * An entry's style that names a look (`look: "card"`) is stacked as if it wrote the look's fields,
 * beneath its own, as `node.labelStyle` is. A map of partial entries by id instead of a list (what
 * a label field bound per element paints) merges the same way, but only into a label already there
 * and not off (the main label {@link MAIN_LABEL_ID} is always there): a field binding sets that
 * field and nothing else, so it never adds a label or brings back one a layer beneath switched off.
 * @param held - What the layers beneath resolved, or undefined.
 * @param over - What this layer paints: a list of entries, or partial entries by id.
 * @returns The resolved list, a fresh array; nothing it is given is changed.
 */
export function mergeLabelEntries(held: unknown, over: unknown): readonly LabelEntry[] {
    const out = new Map<string, LabelEntry>();
    for (const entry of Array.isArray(held) ? (held as readonly LabelEntry[]) : []) {
        out.set(entry.id, entry);
    }

    const patch = !Array.isArray(over);
    for (const [id, entry] of labelWritesOf(over)) {
        if (entry.off === true) {
            out.set(id, { id, off: true });
            continue;
        }

        const beneath = out.get(id);
        if (patch && !patchReaches(id, beneath)) {
            continue;
        }

        out.set(id, entryOver(id, beneath?.off === true ? undefined : beneath, entry));
    }

    return [...out.values()];
}

/**
 * One label entry over the entry with its id beneath: each field it names wins, its style field by field.
 * @param id - The label's id.
 * @param base - The entry beneath, or undefined.
 * @param entry - What this layer writes.
 * @returns The merged entry.
 */
function entryOver(id: string, base: LabelEntry | undefined, entry: Partial<LabelEntry>): LabelEntry {
    const name = entry.name ?? base?.name;
    const text = entry.text ?? base?.text;
    const style = entryStyleOver(base?.style, entry.style);
    return {
        id,
        ...(name === undefined ? {} : { name }),
        ...(text === undefined ? {} : { text }),
        ...(style === undefined ? {} : { style }),
    };
}

/**
 * One entry's style stacked over the style beneath, its named look expanded beneath its own fields.
 * @param held - The style beneath, or undefined.
 * @param over - The entry's style, or undefined.
 * @returns The merged style, or undefined for none.
 */
function entryStyleOver(held: LabelStyle | undefined, over: LabelStyle | undefined): LabelStyle | undefined {
    // ponytail: built-in looks only; pass the session's carried looks through mergeLabelEntries if a saved
    // file's own label look must reach a label entry.
    return over === undefined ? held : mergeLabelStyle(held, withLabelLook(over, BUILT_IN_LOOKS));
}

/** No carried looks: a label entry's look resolves against the catalog alone. */
const BUILT_IN_LOOKS = createCarriedLooks();

/**
 * Whether a field binding's patch lands on a label: one there and not off, or the main label.
 * @param id - The label's id.
 * @param beneath - The entry with that id the layers beneath resolved, or undefined.
 * @returns True when the patch merges.
 */
function patchReaches(id: string, beneath: LabelEntry | undefined): boolean {
    return beneath === undefined ? id === MAIN_LABEL_ID : beneath.off !== true;
}

/**
 * What one layer's label value writes, by id: a list's entries, or a patch's partial entries.
 * @param over - The value.
 * @returns The writes, in order.
 */
function labelWritesOf(over: unknown): readonly [string, Partial<LabelEntry>][] {
    if (Array.isArray(over)) {
        return (over as readonly LabelEntry[]).map((entry) => [entry.id, entry]);
    }

    return typeof over === "object" && over !== null ? Object.entries(over as Record<string, Partial<LabelEntry>>) : [];
}

/** Where a label field address points: the list channel, the label's id and the field. */
export interface LabelFieldTarget {
    /** The list channel the value lands in: `node.labels` or `edge.labels`. */
    readonly channel: Channel;
    /** The label's id. */
    readonly id: string;
    /** A label style field, or `text` for the label's words. */
    readonly field: LabelFieldName | "text";
}

/**
 * The `encode` key that addresses one field of one label of a label list,
 * `"<target>.labels.<label id>.<field>"`: see {@link LabelFieldAddress}.
 * @param target - Nodes or edges.
 * @param id - The label's id; {@link MAIN_LABEL_ID} is `node.label`'s own.
 * @param field - A label style field, or `text`.
 * @returns The address.
 * @since 3.63.0
 */
export function labelFieldAddress(
    target: "node" | "edge",
    id: string,
    field: LabelFieldName | "text",
): LabelFieldAddress {
    return `${target}.labels.${id}.${field}`;
}

/**
 * Read an `encode` key that addresses one field of one label: `"<target>.labels.<label id>.<field>"`.
 * @param name - The key.
 * @returns Where it points, or null when it is not a label field address.
 * @since 3.63.0
 */
export function parseLabelFieldAddress(name: string): LabelFieldTarget | null {
    const match = /^(node|edge)\.labels\.(.+)\.([A-Za-z]+)$/.exec(name);
    if (match === null) {
        return null;
    }

    return { channel: `${match[1]}.labels` as Channel, id: match[2], field: match[3] as LabelFieldName | "text" };
}

/**
 * The partial label one painted label field stands for, by id: `{ top: { style: { color } } }`,
 * or `{ top: { text } }` for the words.
 * @param target - Where the value lands.
 * @param painted - What the field's binding painted; a color arrives resolved.
 * @returns The patch {@link mergeLabelEntries} merges.
 */
export function labelEntryPatch(target: LabelFieldTarget, painted: unknown): object {
    const patch = Object.create(null) as Record<string, Partial<LabelEntry>>;
    patch[target.id] =
        target.field === "text" ? { text: String(painted) } : { style: labelPatchOf(target.field, painted) };
    return patch;
}

/**
 * The labels one element draws beside `node.label`'s own: every entry not off, other than
 * {@link MAIN_LABEL_ID}, at most {@link LABEL_CAP}, the first kept.
 * @param entries - The resolved list, or anything else.
 * @returns The drawn entries, how many the cap left out, and those it left out.
 */
export function drawnLabelEntries(entries: unknown): {
    readonly drawn: readonly LabelEntry[];
    readonly left: number;
    readonly dropped: readonly LabelEntry[];
} {
    const all = (Array.isArray(entries) ? (entries as readonly LabelEntry[]) : []).filter(
        (entry) => entry.off !== true && entry.id !== MAIN_LABEL_ID,
    );
    const dropped = all.slice(LABEL_CAP);
    return { drawn: all.slice(0, LABEL_CAP), left: dropped.length, dropped };
}

/**
 * The channel one label field address is bound as: `node.label` for its words, else the field's
 * own channel (`node.labelColor` for `color`).
 * @param target - Where the address points.
 * @returns The descriptor, or undefined for a field no channel sets on its own.
 */
export function labelFieldChannel(target: LabelFieldTarget): ChannelDescriptor | undefined {
    const list = CHANNEL_DESCRIPTORS[target.channel] as ChannelDescriptor | undefined;
    if (list?.accepts !== "labelEntries") {
        return undefined;
    }

    if (target.field === "text") {
        return CHANNEL_DESCRIPTORS[`${list.target}.label` as Channel];
    }

    const [channel] = labelStyleFieldChannels(`${list.target}.labelStyle` as Channel, { [target.field]: true });
    return channel === undefined ? undefined : CHANNEL_DESCRIPTORS[channel];
}

export { LABEL_CAP } from "../../catalog/label-style";
