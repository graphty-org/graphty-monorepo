/**
 * The Style tab's presentation: which sections it draws, in what order, what each line and
 * refusal is called. graphty-element publishes the channels as neutral facts (`channelsFor`,
 * each with its `group`); arranging and naming them is the app's (CLAUDE.md, "graphty-element is
 * neutral about presentation"; the owner dropped `catalog.channelGroups` on 2026-10-03).
 */

import { colorWord } from "@graphty/compact-mantine";
import {
    type ChannelDescriptor,
    EDGE_ARROW_DESCRIPTORS,
    EDGE_LINE_DESCRIPTORS,
    type GlyphDescriptor,
    type KNOWN_PALETTE_IDS,
    LABEL_STYLE_DESCRIPTORS,
    type LabelFieldAddress,
    type ListItemAddress,
    NODE_SHAPE_DESCRIPTORS,
    parseLabelFieldAddress,
    parseListItemAddress,
    type ShaderDescriptor,
    type ShaderInput,
    shaderParamChannel,
    type ShaderPlace,
    type ShaderProblem,
    toColorValue,
} from "@graphty/graphty-element/catalog";
import type { Channel, CombineMode, LabelStyle, ShaderParamAddress } from "@graphty/graphty-element/schema";
import {
    type CodedFact,
    type GraphSession,
    GraphtyError,
    type GraphtyErrorCode,
    type GraphtyWarningCode,
    type ModelCompression,
    type ModelEncoding,
    type ModelSummary,
    type ReadableValue,
    renamePaths,
    rulePath,
} from "@graphty/graphty-element/session";
import type React from "react";

import { wordsFor } from "../analyze/words";
import { sourceName } from "../data-place/words";
import { formatNumber } from "../inspector/words";
import { runName } from "../runWords";
import { formatCount } from "../settings/numberFormat";
import { isSplatRefusal, megabytes } from "./modelWords";
import type { ShaderEntry } from "./shaderSlots";

/** Where a label sits, as the element names it. */
type LabelLocation = NonNullable<LabelStyle["location"]>;

/** Nodes or edges: the two groups of the Style tab. */
type Kind = "node" | "edge";

/**
 * One section of a group (the owner's style panel design, 2026-10-13): its title, and the
 * properties it holds in the order its "+" menu lists them. A section the layer does not write is
 * its dimmed title and "+"; one it writes lists only the properties the layer sets.
 */
export interface SectionSpec {
    /** Stable id, used in test ids. */
    readonly id: string;
    /** The heading word. */
    readonly title: string;
    /** Its properties, in menu order. */
    readonly channels: readonly Channel[];
    /** The section is the tab's Shaders list: its rows are the layer's shader uses, its "+" opens the gallery. */
    readonly shaders?: boolean;
    /**
     * Style panel v2's Shaders list: a shader in the shapes' place is the Shape row's, so it is
     * neither listed nor offered here, and the gallery's tiles show a picture and a name only.
     */
    readonly shapeOwnsReplace?: boolean;
    /** Which of the layer's shader uses the Shaders list draws; absent, every one. */
    readonly listed?: (entry: ShaderEntry) => boolean;
    /** Draws one use's row in place of today's shader row (Style panel v2's thing row). */
    readonly renderRow?: (entry: ShaderEntry, onRemoved: () => void) => React.ReactNode;
    /**
     * Properties the section sets from inside one of its lines (the Shape field's Model... and Model
     * settings), never a "+" item of their own.
     */
    readonly inner?: readonly Channel[];
    /** The properties its "+" offers; absent, every property it lists. */
    readonly offer?: readonly Channel[];
    /** Whether the row writes something in the section, drawn as a dot after its title. */
    readonly configured?: boolean;
    /** Row words that replace a property's own, by property. */
    readonly words?: Readonly<Partial<Record<Channel, string>>>;
    /**
     * The things a list section holds (a fill's paints, the effects): one heading line per item the
     * row sets, with a minus that takes every property of the item away, then its lines.
     */
    readonly items?: readonly { readonly id: string; readonly name: string; readonly channels: readonly Channel[] }[];
    /** Properties drawn together: once the row sets one, the others show, waiting for a value. */
    readonly together?: readonly Channel[];
    /**
     * The Shaders section's option tiles: what each option says it is, by property ("Effects
     * option"); absent, the tab's words ({@link OPTION_TILE_WORDS}).
     */
    readonly optionWords?: Readonly<Partial<Record<Channel, string>>>;
}

/** A model's channels: what the Shape field names, and what Model settings sets. */
export const MODEL_CHANNELS: readonly Channel[] = [
    "node.model",
    "node.modelSourceUp",
    "node.modelTurn",
    "node.modelTint",
    "node.modelFit",
    "node.modelCenter",
    "node.modelAnimation",
    "node.modelAnimationSpeed",
    "node.modelAnimationOffset",
    "node.modelDoubleSided",
    "node.unlit",
];

/**
 * One kind of text a Text list entry draws: its words, its look, and the look's three channels a
 * value can vary (size, text color, background). A label, a node's tooltip and an edge's two end
 * captions are the same entry, each on its own channels (tier3 design, section 2.3).
 */
export interface TextKindSpec {
    /** Stable id. */
    readonly id: string;
    /** Its name in the "+" menu and on its entry's controls ("Label", "Tooltip"). */
    readonly name: string;
    readonly words: Channel;
    readonly style: Channel;
    readonly size: Channel;
    readonly color: Channel;
    readonly background: Channel;
}

/**
 * A text kind on its channels, named the element's way: `<base>`, `<base>Style`, `<base>Size`,
 * `<base>Color`, `<base>Background`.
 * @param id - stable id.
 * @param name - its name.
 * @param base - its words channel.
 * @returns the kind.
 */
function textKind(id: string, name: string, base: Channel): TextKindSpec {
    const at = (suffix: string): Channel => `${base}${suffix}` as Channel;
    return {
        id,
        name,
        words: base,
        style: at("Style"),
        size: at("Size"),
        color: at("Color"),
        background: at("Background"),
    };
}

/** The kinds of text each group's Text list adds, in its "+" menu's order. */
export const TEXT_KINDS: Readonly<Record<Kind, readonly TextKindSpec[]>> = {
    node: [textKind("label", "Label", "node.label"), textKind("tooltip", "Tooltip", "node.tooltip")],
    edge: [
        textKind("label", "Label", "edge.label"),
        textKind("head", "Label at target end", "edge.arrowHeadText"),
        textKind("tail", "Label at source end", "edge.arrowTailText"),
    ],
};

/**
 * Every channel of a group's text kinds.
 * @param kind - nodes or edges.
 * @returns the channels.
 */
function textChannels(kind: Kind): Channel[] {
    return TEXT_KINDS[kind].flatMap((t) => [t.words, t.style, t.size, t.color, t.background]);
}

/**
 * Each group's sections, in their fixed order. Every property sits under the kind graphty-element
 * draws it on and the section it belongs to; the Text section's entries are label entries.
 */
export const SECTIONS: Readonly<Record<Kind, readonly SectionSpec[]>> = {
    node: [
        {
            id: "shape",
            title: "Shape",
            // Wireframe, Glow and the outer border are style options of the shape, never shaders.
            // The outer border is here because the Selected and Pinned starting rows draw their ring with it.
            channels: [
                "node.shape",
                "node.size",
                "node.width",
                "node.height",
                "node.depth",
                "node.relativeExtents",
                "node.wireframe",
                "node.glow",
                "node.glowStrength",
                "node.outerBorderColor",
                "node.outerBorderWidth",
                "node.outerBorderOpacity",
            ],
        },
        { id: "visibility", title: "Visibility", channels: ["node.visible"] },
        { id: "text", title: "Text", channels: textChannels("node") },
        { id: "fill", title: "Fill", channels: ["node.color", "node.opacity"] },
        { id: "shaders", title: "Shaders", channels: ["node.shaders"], shaders: true },
    ],
    edge: [
        { id: "visibility", title: "Visibility", channels: ["edge.visible"] },
        { id: "text", title: "Text", channels: textChannels("edge") },
        {
            id: "line",
            title: "Line",
            // Outline is a line option, a flat stripe under the line, never a shader.
            channels: [
                "edge.color",
                "edge.opacity",
                "edge.width",
                "edge.style",
                "edge.patternCount",
                "edge.animationSpeed",
                "edge.curvature",
                "edge.taper",
                "edge.taperSource",
                "edge.lift",
                "edge.outlineColor",
                "edge.outlineWidth",
                "edge.outlineOpacity",
            ],
        },
        {
            id: "ends",
            title: "Arrowheads",
            channels: [
                "edge.arrowHead",
                "edge.arrowHeadSize",
                "edge.arrowHeadColor",
                "edge.arrowHeadOpacity",
                "edge.arrowTail",
                "edge.arrowTailSize",
                "edge.arrowTailColor",
                "edge.arrowTailOpacity",
            ],
        },
        { id: "shaders", title: "Shaders", channels: ["edge.shaders"], shaders: true },
    ],
};

/** The Line properties the `cosmograph` experiment adds (issue #3247): the long-edge fade and blending. */
const COSMOGRAPH_LINE_CHANNELS: readonly Channel[] = [
    "edge.fadeEnd",
    "edge.fadeStart",
    "edge.fadeOpacity",
    "edge.blending",
];

/** The edge sections with the `cosmograph` experiment on: Line ends with its fade and blending. */
const COSMOGRAPH_EDGE_SECTIONS: readonly SectionSpec[] = SECTIONS.edge.map((section) =>
    section.id === "line" ? { ...section, channels: [...section.channels, ...COSMOGRAPH_LINE_CHANNELS] } : section,
);

/**
 * The node sections the Style tab draws (issue #3396): Shape holds a model in place of a built-in
 * shape, with its settings, and Fill's "+" offers Picture.
 */
const NODE_MODELS_SECTIONS: readonly SectionSpec[] = SECTIONS.node.map((section) => {
    if (section.id === "shape") {
        return { ...section, inner: MODEL_CHANNELS };
    }
    return section.id === "fill" ? { ...section, channels: [...section.channels, "node.texture"] } : section;
});

/** The experiments that change which properties the Style tab's sections hold. */
export interface SectionFlags {
    /** The `cosmograph` experiment: Line's long-edge fade and blending. */
    readonly cosmograph: boolean;
}

/**
 * The properties an experiment that is off keeps out of the Style tab: with `cosmograph` off, Line's
 * fade and blending.
 * @param flags - which experiments are on.
 * @returns the properties to leave out.
 */
export function experimentChannelsOff(flags: SectionFlags): ReadonlySet<Channel> {
    return new Set<Channel>(flags.cosmograph ? [] : COSMOGRAPH_LINE_CHANNELS);
}

/**
 * A group's sections, with what the experiments switched on add.
 * @param kind - nodes or edges.
 * @param flags - which experiments are on.
 * @returns the sections, in their fixed order.
 */
export function sectionsFor(kind: Kind, flags: SectionFlags): readonly SectionSpec[] {
    if (kind === "edge") {
        return flags.cosmograph ? COSMOGRAPH_EDGE_SECTIONS : SECTIONS.edge;
    }
    return NODE_MODELS_SECTIONS;
}

/**
 * The two words of each yes-or-no property, in the order its select lists them. Empty means not
 * set, as in every other field, so a yes-or-no property is a select and never a switch.
 */
export const TWO_WORDS: Partial<Readonly<Record<Channel, readonly (readonly [boolean, string])[]>>> = {
    "node.wireframe": [
        [true, "On"],
        [false, "Off"],
    ],
    "node.relativeExtents": [
        [true, "On"],
        [false, "Off"],
    ],
    "node.visible": [
        [true, "Shown"],
        [false, "Hidden"],
    ],
    "edge.visible": [
        [true, "Shown"],
        [false, "Hidden"],
    ],
    "edge.curvature": [
        [false, "Straight"],
        [true, "Curved"],
    ],
    "edge.blending": [
        [true, "On"],
        [false, "Off"],
    ],
};

/**
 * A field's full name, kind first: "Node size", "Edge head".
 * @param channel - the element's channel id.
 * @returns the words.
 */
export function fieldName(channel: Channel): string {
    const kind = channel.startsWith("node.") ? "Node" : "Edge";
    return `${kind} ${channelWord(channel).toLowerCase()}`;
}

/**
 * Joins names as a reader lists them: "A", "A and B", "A, B and C".
 * @param names - the names.
 * @returns the words.
 */
export function listWords(names: readonly string[]): string {
    return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

/** How a number a layer writes meets what lies beneath: its field's prefix and its menu word. */
export const COMBINE_WORDS = {
    replace: { prefix: undefined, word: "Set", glyph: "opSet" },
    add: { prefix: "+", word: "Add", glyph: "opAdd" },
    subtract: { prefix: "-", word: "Subtract", glyph: "opSubtract" },
    multiply: { prefix: "x", word: "Multiply", glyph: "opMultiply" },
    divide: { prefix: "/", word: "Divide", glyph: "opDivide" },
} as const;

/** The combine modes as segments, in the owner's order: Set, Add, Subtract, Multiply, Divide. */
export const COMBINE_OPTIONS = (Object.keys(COMBINE_WORDS) as CombineMode[]).map((value) => ({
    value,
    name: COMBINE_WORDS[value].word,
    glyph: COMBINE_WORDS[value].glyph,
}));

/**
 * What a picked combine segment writes: nothing for Set (graphty-element's default), else the mode.
 * @param mode - the segment picked.
 * @returns the binding's `combine`.
 */
export function combineOf(mode: string): Exclude<CombineMode, "replace"> | undefined {
    const found = COMBINE_OPTIONS.find((option) => option.value === mode)?.value;
    return found === undefined || found === "replace" ? undefined : found;
}

/**
 * Whether a field draws the vary glyph: its channel takes a binding (tier3 design, decision 1.12).
 * Every color, number, choice and text channel the element draws does; a yes-or-no property does
 * not ("on for these values" is a Which elements rule), nor a channel the element does not draw.
 * @param descriptor - the element's channel descriptor.
 * @returns true when the field can vary by a value.
 */
export function takesBinding(descriptor: ChannelDescriptor): boolean {
    return (
        descriptor.renderable &&
        (descriptor.accepts === "color" ||
            descriptor.accepts === "number" ||
            descriptor.accepts === "enum" ||
            descriptor.accepts === "text")
    );
}

/**
 * The bind icon's tooltip, its accessible name and the title of the list it opens: one name.
 * @param descriptor - the channel.
 * @returns "Node color by attribute", "Edge width by attribute", ...
 */
export function bindLabel(descriptor: ChannelDescriptor): string {
    return `${fieldName(descriptor.channel)} by attribute`;
}

/**
 * What each property is called on its line, in its menus and in its notices. The element names
 * its channels by id only as far as the app is concerned; the words are the app's. Typed over the
 * element's whole `Channel` union, so a channel the element adds fails the typecheck until it has
 * a word here.
 */
const CHANNEL_WORDS: Readonly<Record<Channel, string>> = {
    "node.color": "Color",
    "node.size": "Size",
    "node.sizeMode": "Size mode",
    "node.sizeSpace": "Size space",
    "node.shape": "Shape",
    "node.model": "Model",
    "node.modelSourceUp": "Model up axis",
    "node.modelTurn": "Model turn",
    "node.modelTint": "Use node color",
    "node.modelDoubleSided": "Model double-sided",
    "node.modelAnimation": "Model animation",
    "node.modelAnimationSpeed": "Model animation speed",
    "node.modelAnimationOffset": "Model animation start",
    "node.modelFit": "Model fit",
    "node.modelCenter": "Model center",
    "node.texture": "Texture",
    "node.label": "Label",
    "node.labelStyle": "Label style",
    "node.labelColor": "Label color",
    "node.labelSize": "Label size",
    "node.labelFont": "Label font",
    "node.labelWeight": "Label weight",
    "node.labelItalic": "Label italic",
    "node.labelUnderline": "Label underline",
    "node.labelWrapWidth": "Label wrap width",
    "node.labelLetterSize": "Label letter size",
    "node.labelWrapTrailingSpace": "Label wraps with a trailing space",
    "node.labelWrapSkipEndSpace": "Label wraps without an end space",
    "node.labelWrapUnkerned": "Label wraps unkerned",
    "node.labelMinScreenSize": "Label smallest size on screen",
    "node.labelOnTop": "Label drawn on top",
    "node.labelDeclutter": "Label overlap order",
    "node.labelRotation": "Label rotation",
    "node.tooltip": "Tooltip",
    "node.tooltipStyle": "Tooltip style",
    "node.opacity": "Opacity",
    "node.glow": "Glow",
    "node.glowStrength": "Glow strength",
    "node.wireframe": "Wireframe",
    "node.meshDetail": "Mesh detail",
    "node.flat": "Flat shading",
    "node.unlit": "Unlit",
    "node.visible": "Show",
    "node.labelBackground": "Label background",
    "node.tooltipSize": "Tooltip size",
    "node.tooltipColor": "Tooltip color",
    "node.tooltipBackground": "Tooltip background",
    "node.width": "Width",
    "node.height": "Height",
    "node.depth": "Depth",
    "node.relativeExtents": "Scale with size",
    "node.planar": "Planar",
    "node.zIndex": "Z-index",
    "node.drawOrder": "Draw order",
    "node.onTop": "On top",
    "node.borderColor": "Border color",
    "node.borderWidth": "Border width",
    "node.borderScreenWidth": "Border width on screen",
    "node.borderOpacity": "Border opacity",
    "node.borderStyle": "Border style",
    "node.borderPosition": "Border position",
    "node.shapePoints": "Polygon points",
    "node.gradientColor": "Gradient color",
    "node.gradientDirection": "Gradient direction",
    "node.cornerRadius": "Corner radius",
    "node.labelFit": "Fit to label",
    "node.labelPaddingX": "Label padding across",
    "node.labelPaddingY": "Label padding down",
    "node.labelFitSquare": "Keep square when fitted",
    "node.labelFitQuantum": "Round fitted size to",
    "node.labelFitImage": "Fit image pixel size",
    "node.labelFitImagePadding": "Fit image padding",
    "edge.color": "Color",
    "edge.colorFrom": "Color from node",
    "edge.width": "Width",
    "edge.opacity": "Opacity",
    "edge.visible": "Show",
    "edge.style": "Pattern",
    "edge.patternCount": "Pattern count",
    "edge.curvature": "Curved",
    "edge.bends": "Bends",
    "edge.fanSpacing": "Fan spacing",
    "edge.fanned": "Fanned",
    "edge.sourcePort": "Source port",
    "edge.targetPort": "Target port",
    "edge.arrowHead": "Target end",
    "edge.arrowHeadSize": "Target end size",
    "edge.arrowHeadWidth": "Target end width",
    "edge.arrowHeadPosition": "Target end position",
    "edge.arrowHeadColor": "Target end color",
    "edge.arrowHeadOpacity": "Target end opacity",
    "edge.arrowHeadText": "Label at target end",
    "edge.arrowHeadTextStyle": "Label at target end style",
    "edge.arrowTail": "Source end",
    "edge.arrowTailSize": "Source end size",
    "edge.arrowTailWidth": "Source end width",
    "edge.arrowTailPosition": "Source end position",
    "edge.arrowTailColor": "Source end color",
    "edge.arrowTailOpacity": "Source end opacity",
    "edge.arrowTailText": "Label at source end",
    "edge.arrowTailTextStyle": "Label at source end style",
    "edge.animationSpeed": "Animation",
    "edge.label": "Label",
    "edge.labelStyle": "Label style",
    "edge.tooltip": "Tooltip",
    "edge.tooltipStyle": "Tooltip style",
    "edge.tooltipSize": "Tooltip size",
    "edge.tooltipColor": "Tooltip color",
    "edge.tooltipBackground": "Tooltip background",
    "edge.labelSize": "Label size",
    "edge.labelColor": "Label color",
    "edge.labelBackground": "Label background",
    "edge.arrowHeadTextSize": "Label at target end size",
    "edge.arrowHeadTextColor": "Label at target end color",
    "edge.arrowHeadTextBackground": "Label at target end background",
    "edge.arrowTailTextSize": "Label at source end size",
    "edge.arrowTailTextColor": "Label at source end color",
    "edge.arrowTailTextBackground": "Label at source end background",
    "edge.labelFont": "Label font",
    "edge.labelWeight": "Label weight",
    "edge.labelItalic": "Label italic",
    "edge.labelUnderline": "Label underline",
    "node.shaders": "Shaders",
    "edge.shaders": "Shaders",
    "node.labels": "Labels",
    "edge.labels": "Labels",
    "edge.taper": "Taper",
    "edge.taperSource": "Source taper",
    "edge.lift": "Lift",
    "edge.labelWrapWidth": "Label wrap width",
    "edge.labelLetterSize": "Label letter size",
    "edge.labelWrapTrailingSpace": "Label wraps with a trailing space",
    "edge.labelWrapSkipEndSpace": "Label wraps without an end space",
    "edge.labelWrapUnkerned": "Label wraps unkerned",
    "edge.labelMinScreenSize": "Label smallest size on screen",
    "edge.labelOnTop": "Label drawn on top",
    "edge.labelRotation": "Label rotation",
    "node.labelWrapEllipsis": "Label wrap ellipsis",
    "node.labelWrapAnywhere": "Label wrap anywhere",
    "node.labelWrapSpaceCount": "Label wrap space count",
    "node.labelMaxLines": "Label max lines",
    "node.labelMaxLinesEllipsis": "Label max lines ellipsis",
    "node.labelRunAlign": "Label run align",
    "node.labelOutline": "Label outline",
    "node.labelOutlineWidth": "Label outline width",
    "node.labelBorder": "Label border",
    "node.labelBorderWidth": "Label border width",
    "node.labelOpacity": "Label opacity",
    "node.labelBackgroundOpacity": "Label background opacity",
    "node.labelOutlineOpacity": "Label outline opacity",
    "node.labelBorderOpacity": "Label border opacity",
    "node.labelPadding": "Label padding",
    "node.labelCornerRadius": "Label corner radius",
    "node.labelLineHeight": "Label line height",
    "node.labelLineBox": "Label line box",
    "node.labelBorderAlign": "Label border align",
    "node.labelBorderStyle": "Label border style",
    "node.labelBackgroundShape": "Label background shape",
    "node.labelImage": "Label image",
    "node.labelImageWidth": "Label image width",
    "node.labelImageHeight": "Label image height",
    "node.labelImageOffsetX": "Label image offset X",
    "node.labelImageOffsetY": "Label image offset Y",
    "node.labelOffsetX": "Label offset x",
    "node.labelOffsetY": "Label offset y",
    "node.labelShiftX": "Label shift x",
    "node.labelShiftY": "Label shift y",
    "node.labelShiftOf": "Label shift of",
    "node.labelGapOf": "Label gap of",
    "node.labelBox": "Label box",
    "node.labelMinNodeScreenSize": "Label min node screen size",
    "node.labelTextAlign": "Label text align",
    "node.labelLocation": "Label location",
    "node.xlabel": "Outside label",
    "node.xlabelStyle": "Outside label style",
    "node.xlabelLocation": "Outside label location",
    "node.xlabelOffsetX": "Outside label offset x",
    "node.xlabelOffsetY": "Outside label offset y",
    "node.xlabelTextAlign": "Outside label text align",
    "node.xlabelColor": "Outside label color",
    "node.xlabelFont": "Outside label font",
    "node.xlabelWeight": "Outside label weight",
    "node.xlabelItalic": "Outside label italic",
    "edge.xlabel": "Outside label",
    "edge.xlabelStyle": "Outside label style",
    "edge.xlabelLocation": "Outside label location",
    "edge.xlabelOffsetX": "Outside label offset x",
    "edge.xlabelOffsetY": "Outside label offset y",
    "node.borderWaveAmplitude": "Border wave amplitude",
    "node.borderWavePeriod": "Border wave period",
    "node.outerBorderColor": "Outer border color",
    "node.outerBorderWidth": "Outer border width",
    "node.outerBorderOpacity": "Outer border opacity",
    "node.outerBorderStyle": "Outer border style",
    "node.outerBorderOffset": "Outer border offset",
    "node.outerBorderCount": "Outer border count",
    "node.raisedBorderWidth": "Raised border width",
    "node.raisedBorderLightColor": "Raised border light color",
    "node.raisedBorderDarkColor": "Raised border dark color",
    "node.shadowColor": "Shadow color",
    "node.shadowOpacity": "Shadow opacity",
    "node.shadowBlur": "Shadow blur",
    "node.shadowOffsetX": "Shadow offset X",
    "node.shadowOffsetY": "Shadow offset Y",
    "node.underlayColor": "Underlay color",
    "node.underlayOpacity": "Underlay opacity",
    "node.underlayPadding": "Underlay padding",
    "node.underlayShape": "Underlay shape",
    "node.underlayCornerRadius": "Underlay corner radius",
    "node.overlayColor": "Overlay color",
    "node.overlayOpacity": "Overlay opacity",
    "node.overlayPadding": "Overlay padding",
    "node.overlayShape": "Overlay shape",
    "node.overlayCornerRadius": "Overlay corner radius",
    "node.image": "Image",
    "node.imageFallback": "Image fallback",
    "node.imageFit": "Image fit",
    "node.imageWidth": "Image width",
    "node.imageHeight": "Image height",
    "node.imagePixelSize": "Image pixel size",
    "node.imagePositionX": "Image position x",
    "node.imagePositionY": "Image position y",
    "node.imageOffsetX": "Image offset x",
    "node.imageOffsetY": "Image offset y",
    "node.imageRepeat": "Image repeat",
    "node.imageClip": "Image clip",
    "node.imageSmoothing": "Image smoothing",
    "node.imageAutoSize": "Image auto size",
    "node.imageOpacity": "Image opacity",
    "node.imageAspect": "Size to image aspect",
    "node.glyph": "Glyph",
    "node.glyphFont": "Glyph font",
    "node.glyphSize": "Glyph size",
    "node.glyphWeight": "Glyph weight",
    "node.glyphColor": "Glyph color",
    "node.pieColors": "Pie colors",
    "node.pieData": "Pie data",
    "node.stripeData": "Stripe data",
    "node.chartData": "Chart data",
    "node.recordData": "Record data",
    "node.pieSizes": "Pie sizes",
    "node.pieOpacities": "Pie opacities",
    "node.pieRadius": "Pie radius",
    "node.pieHole": "Pie hole",
    "node.pieRotation": "Pie rotation",
    "node.pieFitBox": "Pie fit box",
    "node.pieOffsetX": "Pie offset x",
    "node.pieOffsetY": "Pie offset y",
    "node.stripeColors": "Stripe colors",
    "node.stripeSizes": "Stripe sizes",
    "node.stripeOpacities": "Stripe opacities",
    "node.stripeDirection": "Stripe direction",
    "node.stripeSize": "Stripe size",
    "node.stripeFrame": "Stripe frame",
    "node.chartKind": "Chart kind",
    "node.chartPlace": "Chart place",
    "node.chartValues": "Chart values",
    "node.chartColors": "Chart colors",
    "node.chartMin": "Chart min",
    "node.chartMax": "Chart max",
    "node.chartHorizontal": "Chart horizontal",
    "node.chartSize": "Chart size",
    "node.chartWidth": "Chart width",
    "node.chartHeight": "Chart height",
    "node.chartOffsetX": "Chart offset x",
    "node.chartOffsetY": "Chart offset y",
    "node.chartMargin": "Chart margin",
    "node.chartGap": "Chart gap",
    "node.chartLineWidth": "Chart line width",
    "node.chartBorderColor": "Chart border color",
    "node.chartBorderWidth": "Chart border width",
    "node.chartBackgroundColor": "Chart background color",
    "node.chartBackgroundOpacity": "Chart background opacity",
    "node.exactCornerRadius": "Exact corner radius",
    "node.cornerFraction": "Corner fraction",
    "node.shapeStretchPoints": "Polygon stretch",
    "node.shapeRotation": "Shape rotation",
    "node.shapeParts": "Shape parts",
    "node.shapeLines": "Shape lines",
    "node.shapeTexts": "Shape texts",
    "node.labelTable": "Label table",
    "node.shapeLineWidth": "Shape line width",
    "node.shapeLineHaloColor": "Shape line halo color",
    "node.shapeLineHaloWidth": "Shape line halo width",
    "node.gradientColors": "Gradient colors",
    "node.gradientStops": "Gradient stops",
    "node.gradientKind": "Gradient kind",
    "node.gradientCenterX": "Gradient center x",
    "node.gradientCenterY": "Gradient center y",
    "node.gradientRadius": "Gradient radius",
    "edge.minScreenWidth": "Min screen width",
    "edge.drawOrder": "Draw order",
    "edge.fadeEnd": "Fade end",
    "edge.fadeStart": "Fade start",
    "edge.fadeOpacity": "Fade opacity",
    "edge.blending": "Blending",
    "edge.outlineColor": "Outline color",
    "edge.outlineWidth": "Outline width",
    "edge.outlineScale": "Outline scale",
    "edge.outlineOpacity": "Outline opacity",
    "edge.outlineStyle": "Outline pattern",
    "edge.overlayColor": "Overlay color",
    "edge.overlayOpacity": "Overlay opacity",
    "edge.overlayPadding": "Overlay padding",
    "edge.gradientColors": "Gradient colors",
    "edge.gradientStops": "Gradient stops",
    "edge.gradientKind": "Gradient kind",
    "edge.strandColors": "Strand colors",
    "edge.strandSpacing": "Strand spacing",
    "edge.waveAmplitude": "Wave amplitude",
    "edge.wavePeriod": "Wave period",
    "edge.dashLength": "Dash length",
    "edge.dashGap": "Dash gap",
    "edge.dashArray": "Dash array",
    "edge.bendCurve": "Bend curve",
    "edge.arcRadius": "Arc radius",
    "edge.route": "Route",
    "edge.arcHeight": "Arc height",
    "edge.bundleStrength": "Bundle strength",
    "edge.bundleIterations": "Bundle iterations",
    "edge.nodeGap": "Node gap",
    "edge.arrowHeadSide": "Target end side",
    "edge.arrowHeadOutlineWidth": "Target end outline width",
    "edge.arrowHeadFillColor": "Target end fill color",
    "edge.arrowHeadGap": "Target end gap",
    "edge.arrowHeadStack": "Target end stack",
    "edge.arrowHeadImage": "Target end image",
    "edge.arrowHeadTextLetterSize": "Label at target end letter size",
    "edge.arrowHeadTextFont": "Label at target end font",
    "edge.arrowHeadTextWeight": "Label at target end weight",
    "edge.arrowHeadTextOpacity": "Label at target end opacity",
    "edge.arrowHeadTextDistance": "Label at target end distance",
    "edge.arrowHeadTextRotation": "Label at target end rotation",
    "edge.arrowHeadTextOffsetX": "Label at target end offset x",
    "edge.arrowHeadTextOffsetY": "Label at target end offset y",
    "edge.arrowTailSide": "Source end side",
    "edge.arrowTailOutlineWidth": "Source end outline width",
    "edge.arrowTailFillColor": "Source end fill color",
    "edge.arrowTailGap": "Source end gap",
    "edge.arrowTailStack": "Source end stack",
    "edge.arrowTailImage": "Source end image",
    "edge.arrowTailTextLetterSize": "Label at source end letter size",
    "edge.arrowTailTextFont": "Label at source end font",
    "edge.arrowTailTextWeight": "Label at source end weight",
    "edge.arrowTailTextOpacity": "Label at source end opacity",
    "edge.arrowTailTextDistance": "Label at source end distance",
    "edge.arrowTailTextRotation": "Label at source end rotation",
    "edge.arrowTailTextOffsetX": "Label at source end offset x",
    "edge.arrowTailTextOffsetY": "Label at source end offset y",
    "edge.arrowMiddleHead": "Arrow middle head",
    "edge.arrowMiddleHeadSize": "Arrow middle head size",
    "edge.arrowMiddleHeadWidth": "Arrow middle head width",
    "edge.arrowMiddleHeadSide": "Arrow middle head side",
    "edge.arrowMiddleHeadOutlineWidth": "Arrow middle head outline width",
    "edge.arrowMiddleHeadFillColor": "Arrow middle head fill color",
    "edge.arrowMiddleHeadPosition": "Arrow middle head position",
    "edge.arrowMiddleHeadColor": "Arrow middle head color",
    "edge.arrowMiddleHeadOpacity": "Arrow middle head opacity",
    "edge.arrowMiddleHeadImage": "Arrow middle head image",
    "edge.arrowMiddleTail": "Arrow middle tail",
    "edge.arrowMiddleTailSize": "Arrow middle tail size",
    "edge.arrowMiddleTailWidth": "Arrow middle tail width",
    "edge.arrowMiddleTailSide": "Arrow middle tail side",
    "edge.arrowMiddleTailOutlineWidth": "Arrow middle tail outline width",
    "edge.arrowMiddleTailFillColor": "Arrow middle tail fill color",
    "edge.arrowMiddleTailPosition": "Arrow middle tail position",
    "edge.arrowMiddleTailColor": "Arrow middle tail color",
    "edge.arrowMiddleTailOpacity": "Arrow middle tail opacity",
    "edge.arrowMiddleTailImage": "Arrow middle tail image",
    "edge.labelTextAlign": "Label text align",
    "edge.labelLocation": "Label location",
    "edge.labelWrapEllipsis": "Label wrap ellipsis",
    "edge.labelWrapAnywhere": "Label wrap anywhere",
    "edge.labelWrapSpaceCount": "Label wrap space count",
    "edge.labelMaxLines": "Label max lines",
    "edge.labelMaxLinesEllipsis": "Label max lines ellipsis",
    "edge.labelRunAlign": "Label run align",
    "edge.labelOutline": "Label outline",
    "edge.labelOutlineWidth": "Label outline width",
    "edge.labelBorder": "Label border",
    "edge.labelBorderWidth": "Label border width",
    "edge.labelOpacity": "Label opacity",
    "edge.labelBackgroundOpacity": "Label background opacity",
    "edge.labelOutlineOpacity": "Label outline opacity",
    "edge.labelBorderOpacity": "Label border opacity",
    "edge.labelPadding": "Label padding",
    "edge.labelTable": "Label table",
    "edge.labelCornerRadius": "Label corner radius",
    "edge.labelLineHeight": "Label line height",
    "edge.labelLineBox": "Label line box",
    "edge.labelBorderAlign": "Label border align",
    "edge.labelBorderStyle": "Label border style",
    "edge.labelBackgroundShape": "Label background shape",
    "edge.labelImage": "Label image",
    "edge.labelImageWidth": "Label image width",
    "edge.labelImageHeight": "Label image height",
    "edge.labelImageOffsetX": "Label image offset X",
    "edge.labelImageOffsetY": "Label image offset Y",
    "edge.labelOffsetX": "Label offset x",
    "edge.labelOffsetY": "Label offset y",
    "edge.labelShiftX": "Label shift x",
    "edge.labelShiftY": "Label shift y",
    "edge.labelShiftOf": "Label shift of",
    "edge.labelGapOf": "Label gap of",
    "edge.labelBox": "Label box",
    "node.groupPadding": "Group padding",
    "node.groupPaddingRatio": "Group padding ratio",
    "node.groupPaddingOf": "Group padding of",
    "node.groupMinWidth": "Group min width",
    "node.groupMinWidthBiasLeft": "Group min width bias left",
    "node.groupMinHeight": "Group min height",
    "node.groupMinHeightBiasTop": "Group min height bias top",
    "node.groupIncludeLabels": "Group includes labels",
    "edge.sourceNodeGap": "Source node gap",
    "edge.targetNodeGap": "Target node gap",
    "edge.supportModel": "Support model",
    "edge.supportUnit": "Support unit",
    "edge.supportScale": "Support scale",
    "edge.supportSpringLength": "Support spring length",
    "edge.supportSpringConstant": "Support spring constant",
    "edge.supportRepulsion": "Support repulsion",
    "edge.supportCentralGravity": "Support central gravity",
};

/**
 * Whether a number is an opacity, shown and typed as a percent (0 to 100) though the element takes
 * 0 to 1, as every color field's opacity reads.
 * @param descriptor - the channel.
 * @returns true for an opacity.
 */
export function isPercent(descriptor: ChannelDescriptor): boolean {
    return descriptor.accepts === "number" && descriptor.max === 1 && descriptor.channel.endsWith("pacity");
}

/**
 * A property's name on its line.
 * @param channel - the element's channel id.
 * @returns "Color", "Shape", ...
 */
export function channelWord(channel: Channel): string {
    return CHANNEL_WORDS[channel];
}

/**
 * A style's setting named on its own line under the style's row, where the style is already said:
 * "Strength" under Glow for "Glow strength", "Count" under Pattern for "Pattern count".
 * @param style - the style's channel (graphty-element's `modifies`).
 * @param setting - the setting's channel.
 * @returns the words.
 */
export function settingWord(style: Channel, setting: Channel): string {
    const prefix = `${channelWord(style)} `;
    const word = channelWord(setting);
    if (!word.startsWith(prefix)) {
        return word;
    }
    const rest = word.slice(prefix.length);
    return rest.charAt(0).toUpperCase() + rest.slice(1);
}

/**
 * What a binding is written under in a layer's `encode`: a channel, a shader parameter's address, one
 * item of a list channel (`node.pieColors.1`), or one field of one label of a label list (`node.labels.top.color`).
 */
export type EncodeKey = Channel | ShaderParamAddress | ListItemAddress | LabelFieldAddress;

/**
 * Whether a key is a shader parameter's address (`node.shaders.<shader>.<parameter>`); every
 * channel id has one dot.
 * @param key - the key.
 * @returns whether it is an address.
 */
export function isShaderParam(key: EncodeKey): key is ShaderParamAddress {
    return key.split(".").length > 2 && !isListItem(key) && !isLabelField(key);
}

/**
 * Whether a key is one field of one label of a label list (`node.labels.top.color`).
 * @param key - the key.
 * @returns whether it is.
 */
export function isLabelField(key: EncodeKey): key is LabelFieldAddress {
    return parseLabelFieldAddress(key) !== null;
}

/**
 * Whether a key is one item of a list channel (`node.pieColors.1`).
 * @param key - the key.
 * @returns whether it is.
 */
export function isListItem(key: EncodeKey): key is ListItemAddress {
    return parseListItemAddress(key) !== null;
}

/**
 * Whether a key is an address (a shader parameter's or a list item's), which a layer holds only in its
 * `encode`; every channel id has one dot.
 * @param key - the key.
 * @returns whether it is an address.
 */
export function isAddress(key: EncodeKey): key is ShaderParamAddress | ListItemAddress | LabelFieldAddress {
    return key.split(".").length > 2;
}

/**
 * A property named with its kind, for words that stand away from its line (the history, a
 * notice): "node color", "edge width", so an edge color is never read as a node's.
 * @param channel - the element's channel id.
 * @returns "node color", "edge pattern", ...
 */
export function channelPhrase(channel: EncodeKey): string {
    // A shader parameter goes by the element's name for it ("Glass marble spin").
    if (isListItem(channel)) {
        const item = parseListItemAddress(channel);
        return item === null ? channel : `${channelPhrase(item.channel)} ${String(item.index + 1)}`;
    }
    // One field of a further label goes by its kind and the field ("node label color").
    if (isLabelField(channel)) {
        const [target, , , field] = channel.split(".");
        const word = LABEL_STYLE_DESCRIPTORS.find((each) => each.field === field)?.plainName ?? field;
        return `${target} label ${word.toLowerCase()}`;
    }
    const name = isShaderParam(channel) ? shaderParamChannel(channel).plainName : fieldName(channel);
    return name.charAt(0).toLowerCase() + name.slice(1);
}

/** A palette's name, by the id the element publishes. Typed over the element's known ids. */
const PALETTE_WORDS: Readonly<Record<(typeof KNOWN_PALETTE_IDS)[number], string>> = {
    viridis: "Purple to yellow",
    ylorbr: "Orange to brown",
    plasma: "Blue to yellow",
    inferno: "Black to yellow",
    blues: "Shades of blue",
    greens: "Shades of green",
    oranges: "Shades of orange",
    "okabe-ito": "Eight distinct colors",
    "tol-vibrant": "Seven bright colors",
    "tol-muted": "Nine soft colors",
    pastel: "Eight pale colors",
    carbon: "Five strong colors",
    kelly: "Nineteen contrasting colors",
    "purple-green": "Purple to green",
    "blue-orange": "Blue to orange",
    "red-blue": "Red to blue",
    "blue-highlight": "Blue highlight",
    "green-highlight": "Green highlight",
    "orange-highlight": "Orange highlight",
};

/**
 * A palette's name: the app's word for one graphty-element ships, else the name its catalog entry
 * carries (a palette the project saved, or a registered one), else its id in words.
 * @param id - the palette's id.
 * @param plainName - its catalog entry's name, when the caller has it.
 * @returns the name.
 */
export function paletteWord(id: string, plainName?: string): string {
    const word = (PALETTE_WORDS as Readonly<Record<string, string | undefined>>)[id];
    return word ?? plainName ?? enumWords(id);
}

/**
 * The palettes a color picker's Palettes tab offers: graphty-element's, each by the app's name for it.
 * @param session - the element's session, if any.
 * @returns the palettes, for CompactColorInput's `palettes`.
 */
export function colorPalettes(
    session: {
        readonly catalog: { palettes(): readonly { readonly id: string; readonly colors: readonly string[] }[] };
    } | null,
): { id: string; name: string; colors: readonly string[] }[] {
    return (session?.catalog.palettes() ?? []).map((p) => ({ id: p.id, name: paletteWord(p.id), colors: p.colors }));
}

/**
 * A readable value's name and the heading it is listed under, the same in the vary picker and the
 * rule editor: the catalog plainName, under "Data" for a column or under the run's name for a
 * run's field. A measurement's main value goes by the algorithm's name, as the reader picked it
 * ("Closeness", not the catalog's "Reach"). A run's field that does not say whose it is gets the
 * run's main value after it; one that does ("Community size", "Incoming connections") keeps its
 * own name. A rank reads "Closeness rank (1 = highest)" and a percentile "Closeness percentile".
 * @param session - the element's session.
 * @param value - the element's entry.
 * @returns the name and its heading.
 */
export function readableName(session: GraphSession, value: ReadableValue): { name: string; group: string } {
    const run = value.runId === undefined ? undefined : session.runs.get(value.runId);
    if (run === undefined) {
        return { name: value.plainName, group: "Data" };
    }
    const primary = session.results.path(run.id);
    const field = run.fields.find((f) => session.results.path(run.id, f.name) === primary)?.plainName;
    const descriptor = session.catalog.algorithms().find((each) => each.key === run.algorithm);
    // A measure or a grouping is named after its method, as the style tree names its row: "Louvain",
    // never the field's "Community".
    const measured =
        descriptor !== undefined &&
        (run.shape === "node-metric" ||
            run.shape === "edge-metric" ||
            run.shape === "community" ||
            run.shape === "layered-grouping");
    const main = measured ? wordsFor(descriptor).name : field;
    const group = runName(session, run);
    // The main value, or the main value read at an edge's end, which carries the same catalog name.
    if (value.path === primary || value.plainName === field) {
        return { name: main ?? value.plainName, group };
    }
    // A rank and a percentile are named the same way everywhere they are offered.
    const of = main ?? field ?? value.plainName;
    if (value.path.endsWith(".rank")) {
        return { name: `${of} rank (1 = highest)`, group };
    }
    if (value.path.endsWith(".percentile")) {
        return { name: `${of} percentile`, group };
    }
    const own = main === undefined || field === undefined || value.plainName.includes(field);
    return { name: own ? value.plainName : `${value.plainName} of ${main}`, group };
}

/**
 * A run's group's rank, the number the key names it by: 1 for the largest.
 * @param session - the element's session.
 * @param path - the value's path, such as `results.louvain.community`.
 * @param value - one of its values.
 * @returns the rank, or undefined for a value that is not a run's ranked group.
 */
export function groupRank(session: GraphSession, path: string, value: unknown): number | undefined {
    const run = session.runs.list().find((each) => session.results.path(each.id) === path);
    // Every group's rank, not only the ten a summary lists, so a value is named one way.
    return run?.result?.groupRanks()?.get(String(value));
}

/**
 * What one value of a value is called, as the key calls it: the name the reader gave it (the
 * element's value label), else a run's group by its rank ("Group 3"), a source by its name, else the
 * value as it is.
 * @param session - the element's session.
 * @param path - the value's path.
 * @param value - one of its values.
 * @returns "Group 3", or the value in words.
 */
export function valueName(session: GraphSession, path: string, value: unknown): string {
    const named = session.data.valueLabels(path).get(String(value));
    if (named !== undefined) {
        return named;
    }
    const rank = groupRank(session, path, value);
    return rank === undefined ? (sourceValue(session, path, value) ?? String(value)) : `Group ${String(rank)}`;
}

/**
 * The name of the source a value names: the load an element came from, or the ids it is named among
 * (the source-steps experiment), which the element keeps by the source's key.
 * @param session - the element's session.
 * @param path - the value's path.
 * @param value - one of its values.
 * @returns the source's name, or undefined for any other value.
 */
function sourceValue(session: GraphSession, path: string, value: unknown): string | undefined {
    let key: unknown;
    if (path === "graphty.load") {
        key = value;
    } else if (path === "graphty.space") {
        key = session.data.spaces().find((row) => row.space === value)?.ownedBy;
    }
    const named = key === undefined ? undefined : session.data.sources().find((each) => each.key === key);
    return named === undefined ? undefined : sourceName(named);
}

/**
 * A shape id as a reader reads it: "icosphere" -> "Icosphere", "tetrahedron-flat" -> "Tetrahedron flat".
 * @param value - an enum value the element publishes.
 * @returns the words.
 */
export function enumWords(value: string): string {
    // An axis read the other way ("-y", a model's up axis) keeps its minus: "-Y".
    if (/^-[a-z]$/i.test(value)) {
        return value.toUpperCase();
    }
    const spaced = value
        .replaceAll(/[-_]/g, " ")
        .replaceAll(/([a-z])([A-Z])/g, "$1 $2")
        .toLowerCase();
    return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * Why an attribute cannot go on a property, in words, from the element's coded refusal.
 * @param refusal - the refusal.
 * @returns one short reason.
 */
export function refusalWords(refusal: CodedFact): string {
    // A column of free text (every value its own) is text, whatever it measures as.
    if (refusal.params.valueKind === "text") {
        return "Holds text, not groups or amounts";
    }
    if (refusal.code === "E_CAP_EXCEEDED") {
        return `More than ${String(refusal.params.limit)} different values`;
    }
    if (refusal.code === "E_UNSUPPORTED") {
        switch (refusal.params.measurement) {
            case "categorical":
                return "Holds groups, not amounts";
            case "quantitative":
                return "Holds amounts, not groups";
            case "ordinal":
                return "Holds an order, not amounts";
            case "time":
                return "Holds times";
            case null:
                return "Has no values";
            default:
                break;
        }
    }
    return "Cannot be drawn here";
}

/** A position's word on the label line. */
const POSITION_WORDS: Readonly<Record<LabelLocation, string>> = {
    top: "Above",
    "top-left": "Above left",
    "top-right": "Above right",
    left: "Left",
    center: "Center",
    right: "Right",
    bottom: "Below",
    "bottom-left": "Below left",
    "bottom-right": "Below right",
    "inside-top": "Inside top",
    "inside-bottom": "Inside bottom",
    "inside-left": "Inside left",
    "inside-right": "Inside right",
    "inside-top-left": "Inside top left",
    "inside-top-right": "Inside top right",
    "inside-bottom-left": "Inside bottom left",
    "inside-bottom-right": "Inside bottom right",
    automatic: "Automatic",
};

/**
 * The word a label line starts with.
 * @param location - the element's location, or undefined for its default.
 * @returns "Above", "Below", ...
 */
export function positionWord(location: LabelLocation | undefined): string {
    return POSITION_WORDS[location ?? "top"];
}

/**
 * Whether an item's name matches a search: the start of any word (tier1-design.md section 2.8,
 * "the field list").
 * @param name - the item's name.
 * @param query - the search text.
 * @returns true when it matches.
 */
export function matchesWordStart(name: string, query: string): boolean {
    const q = query.trim().toLowerCase();
    if (q === "") {
        return true;
    }
    return (
        name
            .toLowerCase()
            .split(/[^a-z0-9]+/)
            .some((word) => word.startsWith(q)) || name.toLowerCase().startsWith(q)
    );
}

/** Every code graphty-element reports about a model. */
type ModelCode = Extract<GraphtyErrorCode | GraphtyWarningCode, `E_MODEL_${string}` | `W_MODEL_${string}`>;

/**
 * A param as text, cut short.
 * @param value - the param.
 * @returns the text.
 */
function said(value: CodedFact["params"][string] | undefined): string {
    if (Array.isArray(value)) {
        return value.map(String).join(", ");
    }
    return value === undefined || value === null ? "" : String(value);
}

/**
 * A number of things as a reader reads it: "4,200,000".
 * @param value - the param.
 * @returns the text.
 */
function amount(value: CodedFact["params"][string] | undefined): string {
    return typeof value === "number" ? formatCount(value) : said(value);
}

/** What the app says for each model code. Typed over the element's codes, so a new one fails to compile here. */
const MODEL_WORDS: Readonly<Record<ModelCode, (p: CodedFact["params"]) => string>> = {
    E_MODEL_FETCH: (p) =>
        typeof p.status === "number"
            ? `Could not download ${said(p.url)} (${String(p.status)}).`
            : "The server did not answer or does not share its files with other sites. Download the model and drop it here.",
    E_MODEL_URL_BLOCKED: (p) => `This style loads a model from ${said(p.hosts)}, which is not allowed here.`,
    E_MODEL_TOO_LARGE: (p) =>
        `This model is too large: ${amount(p.found)} ${said(p.what)}, the limit is ${amount(p.limit)}. Pick a lighter one.`,
    E_MODEL_STRUCTURE: (p) =>
        p.rule === "delayLoad"
            ? "This .babylon file keeps its meshes in other files. Export it as one file or as .glb."
            : "The model file is damaged.",
    E_MODEL_FORMAT_UNSUPPORTED: (p) => {
        if (isSplatRefusal({ code: "E_MODEL_FORMAT_UNSUPPORTED", params: p })) {
            return "Gaussian splats are not supported.";
        }
        return typeof p.extension === "string"
            ? `This model needs ${p.extension}, which cannot be loaded yet.`
            : `${said(p.format).toUpperCase()} files cannot be loaded yet. Export as GLB from your 3D program.`;
    },
    E_MODEL_FORMAT_UNKNOWN: (p) => `${said(p.fileName) || "This file"} is not a 3D model file graphty knows.`,
    E_MODEL_AMBIGUOUS: (p) => `Which one is the model? ${said(p.candidates)}. Drop just one of them.`,
    E_MODEL_MISSING_FILE: (p) =>
        `${said(p.referencedBy) || "The model"} needs ${said(p.name)}. Drop the whole folder or a .zip, or export as .glb.`,
    E_MODEL_PART_AMBIGUOUS: (p) =>
        `More than one file could be ${said(p.name)}: ${said(p.candidates)}. Drop just the one the model uses.`,
    E_MODEL_WEB_PAGE: (p) =>
        typeof p.suggested === "string"
            ? `That address is a web page, not a model. Try ${p.suggested}.`
            : "That address is a web page, not a model. Use the address of the file itself.",
    E_MODEL_PART_REQUIRED: (p) => `The model cannot be drawn without ${said(p.name)}.`,
    E_MODEL_EXTERNAL_URL: () => "This model loads parts from somewhere else, which is not allowed. Export it as .glb.",
    E_MODEL_DECODER_UNAVAILABLE: (p) => {
        if (p.reason === "missing") {
            return "This page cannot read this model's compression.";
        }
        if (p.reason === "load") {
            return "The decoder for this model's compressed data did not load. Try again.";
        }
        return p.reason === "decode"
            ? "This model's compressed data is damaged."
            : "This model is compressed in a way this page cannot read yet.";
    },
    E_MODEL_PARSE: (p) => `The file is damaged or not a valid ${said(p.format).toUpperCase() || "model"}.`,
    E_MODEL_ZIP: () => "The .zip could not be opened.",
    E_MODEL_NAME_TAKEN: (p) => `A different model is already called ${said(p.id).replace(/^asset:/, "")}.`,
    E_MODEL_UNKNOWN_ASSET: () => "This style needs a model that is not here. Add the model file again.",
    E_MODEL_DIGEST_MISMATCH: () => "The model in this file is damaged.",
    W_MODEL_UP_GUESSED: () => "This model may be lying down. Use Turn upright to stand it up.",
    W_MODEL_POINTS_APPROXIMATED: (p) => `This model's ${amount(p.points)} points are drawn as small solids.`,
    W_MODEL_HAS_ANIMATIONS: () => "This model has animations. Animation in Model settings plays one or holds a pose.",
    W_MODEL_EXTENSION_IGNORED: (p) => `This model's ${said(p.extension)} look is drawn opaque.`,
    W_MODEL_ANIMATION_UNKNOWN: (p) =>
        `This model has no animation called ${said(p.name)}. It has ${said(p.available) || "none"}.`,
    W_MODEL_ANIMATION_REDUCED: (p) =>
        `This model's animations play at ${amount(p.fps)} frames a second to save memory.`,
    W_MODEL_ANIMATION_PARTIAL: () => "Some parts of this model hold still: their shape keys do not play.",
    W_MODEL_COLOR_IGNORED: () => "The model keeps its own colors. Use node color to paint it.",
    W_MODEL_HEAVY: (p) => `This model is detailed; with ${amount(p.nodes)} nodes the graph may be slow.`,
    W_MODEL_BUDGET: (p) => `The graph draws ${amount(p.triangles)} triangles and may be slow.`,
    W_MODEL_TRANSPARENT: () => "See-through parts may look wrong where models overlap.",
    W_MODEL_TEXTURES_REDUCED: () => "Some pictures on the model are drawn smaller.",
    W_MODEL_NOT_EMBEDDED: () => "This project names a model it does not carry; others may not be able to open it.",
    W_MODEL_CHANGED: (p) => `The file at ${said(p.url)} changed since this project was saved.`,
    W_MODEL_PART_SUBSTITUTED: (p) => `Used ${said(p.used)} for ${said(p.name)}.`,
    W_MODEL_PART_SKIPPED: (p) => `The model is drawn without ${said(p.name)}.`,
    W_MODEL_PART_UNUSED: (p) => `${said(p.fileName) || "A file"} is not part of this model.`,
    W_MODEL_NOT_KEPT_BY_URL: () => "This model's files came from several places, so the project carries them.",
};

/**
 * What the app says about a model, from the element's coded problem.
 * @param fact - the problem.
 * @returns one or two short sentences.
 */
export function modelWords(fact: CodedFact): string {
    const words = (MODEL_WORDS as Readonly<Record<string, ((p: CodedFact["params"]) => string) | undefined>>)[
        fact.code
    ];
    return words === undefined ? "The model could not be drawn." : words(fact.params);
}

/**
 * How well a name matches a search: 0 when it is the search, 1 when it starts with it, 2 otherwise.
 * @param name - the name as the reader sees it.
 * @param query - the search, trimmed and lower case.
 * @returns the rank, lower is better.
 */
export function nameRank(name: string, query: string): number {
    const lower = name.toLowerCase();
    if (lower === query) {
        return 0;
    }
    return lower.startsWith(query) ? 1 : 2;
}

/** Compares names as a reader counts: GAL2 before GAL10. */
export const NATURAL = new Intl.Collator(undefined, { numeric: true });

/**
 * A search's matches with the name that is exactly the typed text first, then the names that start
 * with it, then the rest, each part in the order it came in: "on" lists on_record before donations.
 * @param items - the matches, in list order.
 * @param nameOf - an item's name as the reader sees it.
 * @param query - the search text.
 * @returns the matches, reordered; a blank search keeps the order.
 */
export function prefixFirst<T>(items: readonly T[], nameOf: (item: T) => string, query: string): T[] {
    const q = query.trim().toLowerCase();
    if (q === "") {
        return [...items];
    }
    // Array.prototype.sort is stable, so each part keeps its order.
    const rank = (item: T): number => nameRank(nameOf(item), q);
    return [...items].sort((a, b) => rank(a) - rank(b));
}

/**
 * An attribute's name as the reader knows it, from its literal column key.
 * @param session - the element's session.
 * @param path - the column key, such as `"data.name"`, or `"id"`.
 * @returns its plain name, else the key.
 */
export function attributeName(session: GraphSession, path: string): string {
    if (path === "id") {
        return "Node id";
    }
    return session.data.attributes().find((a) => a.path === path)?.plainName ?? path;
}

/** The pictures of each glyph-grid property, from graphty-element's catalog. */
export const GLYPH_TABLES: Partial<Readonly<Record<Channel, readonly GlyphDescriptor[]>>> = {
    "node.shape": NODE_SHAPE_DESCRIPTORS,
    "edge.arrowHead": EDGE_ARROW_DESCRIPTORS,
    "edge.arrowTail": EDGE_ARROW_DESCRIPTORS,
    "edge.style": EDGE_LINE_DESCRIPTORS,
};

/**
 * A color as the paint field edits it: `#RRGGBB`.
 * @param value - a color the element reports or a layer holds.
 * @returns the hex, or null when it is not a color.
 */
export function hexOf(value: unknown): string | null {
    const color =
        typeof value === "string" || (typeof value === "object" && value !== null && "r" in value)
            ? toColorValue(value as Parameters<typeof toColorValue>[0])
            : null;
    return color === null ? null : color.hex.slice(0, 7).toUpperCase();
}

/**
 * A value as a reader hears it: a color's name, a shape's name, a yes-or-no
 * property's word, a number as itself.
 * @param descriptor - the channel.
 * @param value - the value.
 * @returns the words.
 */
export function valueWords(descriptor: ChannelDescriptor, value: unknown): string {
    if (isPercent(descriptor) && typeof value === "number") {
        return `${String(Math.round(value * 100))} %`;
    }
    if (descriptor.accepts === "color") {
        const hex = hexOf(value);
        return hex === null ? String(value) : colorName(hex);
    }
    const two = TWO_WORDS[descriptor.channel];
    if (two !== undefined && typeof value === "boolean") {
        return two.find(([v]) => v === value)?.[1] ?? String(value);
    }
    if (typeof value === "string" && descriptor.accepts === "enum") {
        return GLYPH_TABLES[descriptor.channel]?.find((g) => g.id === value)?.plainName ?? enumWords(value);
    }
    return typeof value === "number" || typeof value === "string" ? String(value) : JSON.stringify(value);
}

/**
 * A color as a reader says it, for spoken names and Clear's words: "orange", "dark green",
 * "light gray". The field itself shows the hex. The color field's own words (compact-mantine's
 * `colorWord`), so a swatch's tooltip and a field's name say the same word.
 * @param hex - `#RRGGBB`.
 * @returns the name.
 */
export function colorName(hex: string): string {
    return colorWord(hex);
}

/** A scale's name in words; the element publishes the ids. */
export const SCALE_WORDS: Readonly<Record<string, string>> = {
    linear: "Linear",
    log: "Logarithmic",
    neglog10: "Negative logarithmic",
    sqrt: "Square root",
    pow: "Power",
    bins: "Equal bins",
    quantile: "Equal counts",
    ordinal: "One color per value",
    passthrough: "As written",
};

/** The element's reasons for refusing a style edit, in the app's words, by error code. */
export const REFUSAL_WORDS: Partial<Readonly<Record<GraphtyErrorCode, string>>> = {
    E_LOCKED: "its layer is locked",
    E_PROTECTED: "that layer is drawn by graphty itself; add a layer above it instead",
    E_OPTION_RANGE: "that value is outside what the property accepts",
    E_BAD_LAYER: "a layer cannot hold that value",
    E_UNKNOWN_CHANNEL: "this kind of element has no such property",
    E_UNKNOWN_PALETTE: "that palette is not known",
    E_UNKNOWN_SCALE: "that scale is not known",
    E_UNKNOWN_ATTRIBUTE: "the value it reads is not in the data",
    E_BAD_SELECTOR: "the layer's rule does not read right",
    E_SELECTOR_EMPTY: "the layer's rule names nothing",
    E_UNSCOPED_RUN_ENCODING: "the result covers only part of the graph; narrow the layer to what it measured",
    E_UNKNOWN_LAYER: "the layer is gone",
    E_HELD_BY_TRANSACTION: "another change is still being made; try again",
};

/**
 * A failure notice that carries the element's reason: "Pattern could not be changed: its layer
 * is locked." The reason is read from the GraphtyError's code, never from its English message.
 * @param what - the thing, such as "Pattern" or "The text".
 * @param verb - what failed, such as "changed" or "added".
 * @param error - what the element threw.
 * @returns the words.
 */
export function failureWords(what: string, verb: string, error: unknown): string {
    const reason = error instanceof GraphtyError ? REFUSAL_WORDS[error.code] : undefined;
    return reason === undefined ? `${what} could not be ${verb}.` : `${what} could not be ${verb}: ${reason}.`;
}

/**
 * Logs what a graphty-element call threw when it is not a refusal the caller expects, so a catch
 * that answers a refusal quietly never hides a bug: anything that is not a GraphtyError, the
 * element's own `E_INTERNAL`, or a code outside `expected`. A disposed session is never logged.
 * @param where - the call, such as "styles.preview".
 * @param error - what it threw.
 * @param expected - the refusal codes the caller answers; left out, every code but `E_INTERNAL`.
 * @returns whether it was logged.
 */
export function logUnexpected(where: string, error: unknown, expected?: readonly GraphtyErrorCode[]): boolean {
    if (
        error instanceof GraphtyError &&
        (error.code === "E_DISPOSED" ||
            (expected === undefined ? error.code !== "E_INTERNAL" : expected.includes(error.code)))
    ) {
        return false;
    }
    console.error(`[style] ${where} failed:`, error);
    return true;
}

/** The control a value of one property is edited with: one per kind of property. */
export type ValueFieldKind = "color" | "number" | "choice" | "text";

/**
 * The control a per-value field draws for a property: a color chit, a number, a shape, pattern or
 * arrow glyph grid (or a yes-or-no select), or words. Every per-value and per-group control of the
 * Style tab draws its field through `ValueField`, so none offers fewer kinds of property than
 * the property row it hangs from (`coverage.ts`, PER_VALUE_CONTROLS).
 * @param descriptor - the property.
 * @returns the kind, or null for a property the Style tab does not draw.
 */
export function valueFieldKind(descriptor: ChannelDescriptor): ValueFieldKind | null {
    if (!descriptor.renderable) {
        return null;
    }
    switch (descriptor.accepts) {
        case "color":
            return "color";
        case "number":
            return "number";
        case "enum":
        case "boolean":
            return "choice";
        case "text":
            return "text";
        default:
            return null;
    }
}

/**
 * Where the source's name goes when several layers each hold their own value: Layer set off in
 * guillemets, so it reads as "from each layer" and never as a data column named "layer".
 */
export const LAYER_TOKEN = "\u00ABLayer\u00BB";

/** The Layer token as a screen reader says it: what it stands for, never its marks. */
export const LAYER_SPOKEN = "each layer's own value";

/**
 * The title of a binding popover: "Color by Louvain", or "Color from each layer" with no source (the same
 * property word, so one layer's popover and several layers' differ only in the source).
 * @param channel - the bound property.
 * @param source - what it reads, in words; none when each layer gives its own value.
 * @returns the title.
 */
export function bindingTitle(channel: ChannelDescriptor["channel"], source?: string): string {
    return source === undefined ? `${channelWord(channel)} from each layer` : `${channelWord(channel)} by ${source}`;
}

/** The search box of every list of attributes: the Vary by picker, the label picker and Add a condition. */
export const FIND_ATTRIBUTE = "Find an attribute";

/**
 * One fact about a value, from the element's list (never its values): the range of a number, the
 * count of groups, else how many elements have a value.
 * @param value - the element's entry.
 * @returns the fact, or undefined when there is nothing to say.
 */
export function valueFact(value: ReadableValue): string | undefined {
    if (value.range !== undefined) {
        return `${formatNumber(value.range.min)} to ${formatNumber(value.range.max)}`;
    }
    if (value.valueCount !== undefined) {
        return value.valueCount === 1 ? "1 value" : `${formatNumber(value.valueCount)} values`;
    }
    if (value.completeness < 1) {
        return `${String(Math.floor(value.completeness * 100))}% have a value`;
    }
    return undefined;
}

/**
 * A selection's row named by how many it holds: "8 nodes", "3 nodes, 2 edges".
 * @param nodes - how many nodes.
 * @param edges - how many edges.
 * @returns the name.
 */
export function countName(nodes: number, edges: number): string {
    const count = (n: number, word: string): string[] => (n === 0 ? [] : [`${String(n)} ${word}${n === 1 ? "" : "s"}`]);
    return [...count(nodes, "node"), ...count(edges, "edge")].join(", ");
}

/**
 * What a selection's first edit made. A layer named by its count is not named again beside the
 * same count: "Made a layer for the 8 selected nodes", but "Made layer v09 for 1 node".
 * @param name - the layer's name.
 * @param nodes - how many nodes are selected.
 * @param edges - how many edges are selected.
 * @returns the notice.
 */
export function madeWords(name: string, nodes: number, edges: number): string {
    if (name !== countName(nodes, edges)) {
        return `Made layer ${name} for ${pickedCount(nodes, edges)}`;
    }
    return `Made a layer for ${selectedWords(nodes, edges)}`;
}

/**
 * The selection as a phrase: "the 8 selected nodes", "the selected edge", "the 3 selected nodes
 * and 2 edges".
 * @param nodes - how many nodes are selected.
 * @param edges - how many edges are selected.
 * @returns the words.
 */
function selectedWords(nodes: number, edges: number): string {
    const [first, ...rest] = pickedCount(nodes, edges).split(" and ");
    const [n, word] = first.split(" ");
    const selected = n === "1" ? `selected ${word}` : `${n} selected ${word}`;
    return `the ${[selected, ...rest].join(" and ")}`;
}

/**
 * "1 node", "24 nodes and 3 edges".
 * @param nodes - how many nodes.
 * @param edges - how many edges.
 * @returns the words.
 */
function pickedCount(nodes: number, edges: number): string {
    const count = (n: number, word: string): string[] => (n === 0 ? [] : [`${String(n)} ${word}${n === 1 ? "" : "s"}`]);
    return [...count(nodes, "node"), ...count(edges, "edge")].join(" and ");
}

/**
 * What a line just added on a selection with no layer yet says: the value shown is not set, and
 * the first one picked makes the layer.
 * @param property - the line's name, as drawn ("Size").
 * @returns the words.
 */
export function firstValueWords(property: string): string {
    return `Not set yet: the first ${property.toLowerCase()} you pick makes the layer`;
}

/** Which list a shader gallery opens for: a tab's Shaders, or the graph's Background. */
export type ShaderTab = "node" | "edge" | "background";

/**
 * The words the panel shows for a place, by the tab: `paint` and `over` are both "On the node",
 * since no shader chooses between them (decisions-v2, section 1); an edge's `paint` is "On the line".
 * @param place - the element's place.
 * @param tab - the tab the use is on.
 * @returns the words.
 */
export function placeWords(place: ShaderPlace | undefined, tab: ShaderTab = "node"): string {
    switch (place) {
        case "replace":
            return "Instead of the node";
        case "around":
            return "Around";
        case "behind":
            return "Behind";
        case "along":
            return "Along the line";
        case "paint":
        case "over":
        case undefined:
            return tab === "edge" ? "On the line" : "On the node";
        default:
            // OPEN UNION: a place a newer element adds is shown by its own name.
            return String(place);
    }
}

/** The place a tab's "New shader..." starts at: the tab's first place. */
export const FIRST_PLACE: Readonly<Record<ShaderTab, ShaderPlace | undefined>> = {
    node: "paint",
    edge: "paint",
    background: undefined,
};

/** The places the code dialog's Place field lists on a tab, in its order. */
export const DIALOG_PLACES: Readonly<Record<ShaderTab, readonly ShaderPlace[]>> = {
    node: ["paint", "over", "replace", "around", "behind"],
    edge: ["paint", "along"],
    background: [],
};

/**
 * Style panel v2's one Shaders list per tab: every place a shader is created at in the code dialog, but the
 * shapes' place (those are the Shape menu's, design 4.1). Built-in and custom shaders alike (E381).
 */
export const LISTED_PLACES: Readonly<Record<"node" | "edge", readonly ShaderPlace[]>> = {
    node: DIALOG_PLACES.node.filter((place) => place !== "replace"),
    edge: DIALOG_PLACES.edge.filter((place) => place !== "replace"),
};

/**
 * The dialog's words for a place: "On the node" twice would be two choices with one name, so the
 * dialog, where an author writes code for one drawing, names `over` by what it adds.
 * @param place - the place.
 * @param tab - the tab.
 * @returns the words.
 */
export function dialogPlaceWords(place: ShaderPlace, tab: ShaderTab): string {
    return place === "over" ? "On the node, over its paint" : placeWords(place, tab);
}

/**
 * The caption of a shape row a shader hides: "Hidden: Sticker draws instead of the node".
 * @param shader - the shader's name.
 * @returns the words.
 */
export function hiddenByWords(shader: string): string {
    return `Hidden: ${shader} draws instead of the node`;
}

/** The three neutral facts a gallery tile and a settings pop-out show, as their words. */
export const SHADER_FACT_WORDS = {
    animates: "Animates",
    light: "Reacts to light",
    cost: (cost: string): string => {
        switch (cost) {
            case "light":
                return "Light to draw";
            case "medium":
                return "Medium cost to draw";
            case "heavy":
                return "Heavy: costly on a slow device";
            default:
                return `Cost: ${cost}`;
        }
    },
} as const;

/** What a tile from the tab's own style options says it is: "Shape option", "Line option". */
export const OPTION_TILE_WORDS: Readonly<Record<"node" | "edge", string>> = {
    node: "Shape option",
    edge: "Line option",
};

/**
 * What a tile from the tab's own style options says it is, by the section it is added in.
 * @param section - the section's title, such as "Effects".
 * @returns the words: "Effects option".
 */
export const optionTileWord = (section: string): string => `${section} option`;

/** The shader editor's words, each as a reader sees it. */
export const EDITOR_WORDS = {
    newTitle: "New shader",
    editTitle: "Edit shader",
    code: "Shader code",
    preview: "Preview",
    problems: "Problems",
    add: "Add",
    addToProject: "Add to project",
    drawsOn: "Draws on",
    targets: { node: "Node", edge: "Edge", background: "Background" },
    showInStyle: "Show in Style",
    addedToProject: (name: string) => `${name} added to This project`,
    alreadyInGallery: (name: string) => `${name} is already in the gallery`,
    name: "Name",
    reach: "Reach",
    minSize: "Minimum size",
    fullText: "Full text",
    copyCode: "Copy code",
    copied: "Shader code copied",
    copyFailed: "The code could not be copied",
    close: "Close",
    closeTip: "Close  Esc",
    tabIndent: "Tab: Indent",
    tabNextField: "Tab: Next field",
    parameters: "Parameters",
    unnamedParam: "Parameter",
    displayName: "Display name",
    min: "Min",
    max: "Max",
    step: "Step",
    choices: "Choices",
    varies: "Varies",
    on: "On",
    off: "Off",
    starts: "Starts",
    startsNone: "None",
    from: "From",
    to: "To",
    insertNeedsCursor: "Click in the code first",
    paramTypes: {
        number: "Number",
        integer: "Integer",
        boolean: "Switch",
        enum: "Choice",
        color: "Color",
    } as Readonly<Record<string, string>>,
    seedChoices: ["One", "Two"],
    nameOf: (param: string): string => `${param} name`,
    typeOf: (param: string): string => `${param} type`,
    defaultOf: (param: string): string => `${param} default`,
    insert: (param: string): string => `Insert ${param}`,
    settingsOf: (param: string): string => `${param} settings`,
    closeSettings: (param: string): string => `Close ${param} settings`,
    removeParam: (param: string): string => `Remove ${param}`,
    choiceLabel: (param: string, index: number): string => `${param} choice ${String(index)}`,
    removeChoice: (param: string, index: number): string => `Remove ${param} choice ${String(index)}`,
    addChoice: (param: string): string => `Add a choice to ${param}`,
    newChoice: (position: number): string => `Choice ${String(position)}`,
    rangeColor: (param: string, at: number): string => `${param} color ${String(at + 1)}`,
} as const;

/** The code dialog's link to the published guide to writing a shader. */
export const PASTE_GUIDE_WORDS = "How to write one";

/** The gallery's words: its search box, the last tile, and an empty result. */
export const GALLERY_WORDS = {
    search: (tab: ShaderTab): string => (tab === "background" ? "Find background shader" : `Find ${tab} shader`),
    tiles: "Shaders",
    newShader: "New shader...",
    none: "No match",
    place: "Place",
    origin: "Origin",
    project: "This project",
    inUse: "In use",
} as const;

/**
 * What a shader row's move announces, and its handle's position: "Pearl moved to 2 of 3",
 * "Pearl is already first", "2 of 3".
 */
export const SHADER_MOVE_WORDS = {
    moved: (shader: string, at: number, count: number): string =>
        `${shader} moved to ${String(at)} of ${String(count)}`,
    end: (shader: string, first: boolean): string => `${shader} is already ${first ? "first" : "last"}`,
    position: (at: number, count: number): string => `${String(at)} of ${String(count)}`,
    up: "Move up",
    down: "Move down",
} as const;

/**
 * What Undo and Redo call a shader write, by the shader's name and the parameter's: "changing
 * Reticle spin", "adding Aura", "changing Pearl to Glass marble", "hiding Aura".
 */
export const SHADER_STEP_WORDS = {
    param: (shader: string, param: string): string => `changing ${shader} ${param.toLowerCase()}`,
    unbind: (shader: string, param: string): string => `fixing ${shader} ${param.toLowerCase()}`,
    add: (shader: string): string => `adding ${shader}`,
    swap: (from: string, to: string): string => `changing ${from} to ${to}`,
    remove: (shader: string): string => `removing ${shader}`,
    shown: (shader: string, shown: boolean): string => `${shown ? "showing" : "hiding"} ${shader}`,
    move: (shader: string): string => `moving ${shader}`,
    wireframe: (on: boolean): string => (on ? "turning wireframe on" : "turning wireframe off"),
    /** A shader the catalog no longer holds (a pasted one, deleted). */
    unknown: "a shader",
} as const;

/**
 * Whether a gallery search finds a shader: the start of a word of its name, of one of its
 * categories or of one of its tags, all catalog data supplied by whoever registered it.
 * @param descriptor - the catalog's entry.
 * @param query - the search text.
 * @returns true when it matches.
 */
export function shaderMatches(
    descriptor: Pick<ShaderDescriptor, "plainName" | "categories" | "tags">,
    query: string,
): boolean {
    return [descriptor.plainName, ...(descriptor.categories ?? []), ...(descriptor.tags ?? [])].some((name) =>
        matchesWordStart(name, query),
    );
}

/** What a shader reads from the layers beneath, as the settings pop-out's Uses row names it. */
const INPUT_WORDS: Readonly<Record<ShaderInput, string>> = {
    color: "color",
    opacity: "opacity",
    size: "size",
    shape: "shape",
    width: "width",
    selected: "selection",
    hovered: "hover",
    pinned: "pin",
    times: "changes",
    light: "light",
};

/**
 * The Uses row: what the shader reads from the layers beneath, "Color, size", or "Nothing".
 * @param reads - the catalog's `reads`.
 * @returns the words.
 */
export function usesWords(reads: readonly ShaderInput[]): string {
    const words = reads.map((input) => (INPUT_WORDS as Readonly<Record<string, string>>)[input] ?? input);
    const joined = words.length === 0 ? "nothing" : words.join(", ");
    return joined.charAt(0).toUpperCase() + joined.slice(1);
}

/**
 * Why a gallery tile cannot be picked here, from the element's coded answer.
 * @param problem - the element's problem.
 * @returns a short reason.
 */
export function shaderProblemWords(problem: ShaderProblem): string {
    switch (problem.code) {
        case "shader.webgpu-unsupported":
            return "Not drawn with WebGPU";
        case "shader.held":
            return "Held until you run it";
        case "shader.quarantined":
            return "Turned off after a crash";
        case "shader.compile":
            return "Does not compile here";
        case "shader.guard-off":
            return "Off: the graphics card is slow";
        case "shader.unknown":
            return "Not in this project";
        default:
            return "Cannot be drawn here";
    }
}

/**
 * The item a section's "+" gives for an effect a layer beneath adds: "Aura off".
 * @param name - the effect's name.
 * @returns the words.
 */
export function effectOffWords(name: string): string {
    return `${name} off`;
}

/** The moments a clock counts from, as a bound parameter's value shows them. */
export const CLOCK_WORDS: Readonly<Record<string, string>> = {
    "since.matched": "When this layer starts applying",
    "since.unmatched": "When this layer stops applying",
    "since.selected": "When selected",
    "since.deselected": "When deselected",
    "since.hovered": "When hovered",
    "since.unhovered": "When no longer hovered",
    "since.pinned": "When pinned",
    "since.unpinned": "When unpinned",
    "since.added": "When added",
    "since.changed": "When its data changes",
};

/**
 * A parameter bound to a clock, as its value reads: "Starts: When this layer starts applying, over
 * 0.3 s".
 * @param binding - the binding.
 * @param binding.by - the clock.
 * @param binding.domain - the seconds it maps.
 * @returns the words.
 */
export function clockWords(binding: { readonly by: string; readonly domain: readonly [number, number] }): string {
    const span = binding.domain[1] - binding.domain[0];
    const moment = CLOCK_WORDS[binding.by] ?? binding.by;
    return `Starts: ${moment}, over ${String(Math.round(span * 100) / 100)} s`;
}

/**
 * Where a problem in pasted shader text is: "Line 12:8", or undefined when it has no place.
 * @param problem - the element's problem.
 * @returns the words, or undefined.
 */
export function shaderPlaceWords(problem: ShaderProblem): string | undefined {
    const { line, column } = problem.params;
    if (typeof line !== "number") {
        return undefined;
    }
    return typeof column === "number" ? `Line ${String(line)}:${String(column)}` : `Line ${String(line)}`;
}

/**
 * What is wrong with pasted shader text, from the element's code: a short phrase, the parser's or
 * the driver's own message shown as data after it.
 * @param problem - the element's problem.
 * @returns the words.
 */
export function pasteProblemWords(problem: ShaderProblem): string {
    const p = problem.params;
    const said = typeof p.message === "string" && p.message !== "" ? `: ${p.message}` : "";
    switch (problem.code) {
        case "shader.header-missing":
            return "No header";
        case "shader.header-json":
            return `Header is not JSON${said}`;
        case "shader.header-key":
            return `Header key "${String(p.key)}"`;
        case "shader.target-mismatch":
            return `Written for ${String(p.found)}s`;
        case "shader.place-unsupported":
            return `Cannot draw ${placeWords(p.place as ShaderPlace).toLowerCase()}`;
        case "shader.min-size-place":
            return "Minimum size needs a place outside the node";
        case "shader.id-invalid":
            return `Bad id "${String(p.id)}"`;
        case "shader.id-taken":
            return `Id "${String(p.id)}" is taken`;
        case "shader.param-invalid":
            return `Parameter ${String(p.param)}: bad ${String(p.field)}`;
        case "shader.too-many-params":
            return `Over ${String(p.limit)} parameters`;
        case "shader.too-large":
            return "Too long";
        case "shader.too-many":
            return `Over ${String(p.limit)} shaders in this project`;
        case "shader.not-ascii":
            return "Not plain ASCII";
        case "shader.preprocessor":
            return "No # lines";
        case "shader.reserved":
            return `"${String(p.name)}" is reserved`;
        case "shader.loop-unbounded":
            return "Loop without a fixed count";
        case "shader.loop-too-long":
            return `Loop over ${String(p.limit)} steps`;
        case "shader.too-costly":
            return "Too costly";
        case "shader.too-deep":
            return "Nested too deep";
        case "shader.texture-unsupported":
            return "No textures";
        case "shader.entry-missing":
            return "No shade function";
        case "shader.entry-signature":
            // A kind's own signature ("vec4 shade(NodeInput node)"), or only the function's name.
            return String(p.expected).includes("(")
                ? `Write it as ${String(p.expected)}`
                : "shade has the wrong inputs";
        case "shader.apply-target":
            return "Not for this layer's kind";
        case "shader.compile":
            return `Does not compile${said}`;
        case "shader.over-budget":
            return "Too slow to draw";
        default:
            return shaderProblemWords(problem);
    }
}

/**
 * The name Duplicate and edit gives its copy: "Pearl copy".
 * @param name - the shader's name.
 * @returns the words.
 */
export function copyNameWords(name: string): string {
    return `${name} copy`;
}

/** Why the paste dialog's Add cannot be pressed yet. */
export const PASTE_WAIT_WORDS = { empty: "Nothing to add", checking: "Checking" } as const;

/**
 * Why Add cannot be pressed: how many problems the text has.
 * @param count - the problems.
 * @returns the words.
 */
export function pasteProblemsWord(count: number): string {
    return count === 1 ? "1 problem" : `${String(count)} problems`;
}

/**
 * How many layers use a shader, beside Delete from project: "2 layers".
 * @param count - the layers.
 * @returns the words.
 */
export function layersWord(count: number): string {
    return count === 1 ? "1 layer" : `${String(count)} layers`;
}

/** The Background row's paint types, as Figma's fill. */
export const BACKGROUND_WORDS = { color: "Color", image: "Image", shader: "Shader" } as const;

/**
 * The Background section's words: its "+" (Color, Image and Shader, one of each), the reason a
 * kind already there is disabled in its menu, each row's minus, and the caption that names the
 * color drawn when the background sets none.
 */
export const BACKGROUND_SECTION_WORDS = {
    title: "Background",
    add: "Add to background",
    present: (kind: string): string => `${kind} is already in the background`,
    remove: (kind: string): string => `Remove background ${kind.toLowerCase()}`,
    drawnIn: (word: string, hex: string): string => {
        const named = word === "" ? hex : `${word} (${hex})`;
        return `No color set: drawn in ${named}`;
    },
    /**
     * A picture graphty-element could not decode (`E_IMAGE_DECODE`), so it is not the background.
     * @param problem - the element's report.
     * @returns the notice's sentence, such as "IMG_0001.HEIC is HEIC, which this browser cannot draw."
     */
    notDrawn: (problem: CodedFact): string => {
        const name = typeof problem.params.fileName === "string" ? problem.params.fileName : "This image";
        const format = typeof problem.params.format === "string" ? problem.params.format : "";
        const kind = format.replace(/^image\//, "").toUpperCase();
        return kind === ""
            ? `${name} could not be drawn: this browser cannot read it as an image.`
            : `${name} is ${kind}, which this browser cannot draw.`;
    },
} as const;

/** The Quality row's choices: the reader's `shaderSettings.quality`. */
export const SHADER_QUALITY_WORDS = { auto: "Auto", low: "Low", medium: "Medium", high: "High" } as const;

/** The Motion row's choices: the reader's `shaderSettings.motion`. */
export const SHADER_MOTION_WORDS = { system: "System", on: "On", off: "Off" } as const;

/** The canvas menu's two Motion commands: the one shown is the one that changes something. */
export const MOTION_COMMAND_WORDS = { off: "Motion off", on: "Motion on" } as const;

/**
 * The graph's Values tab row when the frame guard changed the quality: the level and, after a
 * dash, what the motion and heavy shaders do when they differ from full.
 * @param quality - the element's `renderQuality`.
 * @param quality.level - its level.
 * @param quality.motion - its motion.
 * @param quality.heavy - whether heavy shaders draw.
 * @returns the words, such as "Medium" or "Low, motion paused".
 */
export function renderQualityWords(quality: {
    readonly level: "low" | "medium" | "high";
    readonly motion: string;
    readonly heavy: string;
}): string {
    const parts: string[] = [SHADER_QUALITY_WORDS[quality.level]];
    if (quality.motion === "half") {
        parts.push("motion at half speed");
    } else if (quality.motion === "paused") {
        parts.push("motion paused");
    }
    if (quality.heavy === "off") {
        parts.push("heavy shaders off");
    }
    return parts.join(", ");
}

/**
 * The load report's words for the shaders it held: "Held: Plate" or "Held: 3 shaders".
 * @param names - the held shaders' names.
 * @returns the words.
 */
export function heldShadersWords(names: readonly string[]): string {
    return names.length <= 2 ? `Held: ${names.join(", ")}` : `Held: ${String(names.length)} shaders`;
}

/**
 * How many layers use a held shader, in the Held shaders list: "Used by 2".
 * @param count - the layers and settings that name it.
 * @returns the words.
 */
export function usedByWords(count: number): string {
    return `Used by ${String(count)}`;
}

/** The Shape list's last entry, which opens the Models pop-over. */
export const MODEL_TILE = "Model...";

/** The value the Shape list's Model... entry carries: never written, it opens the Models pop-over. */
export const MODEL_PICK = "+model";

/** The value the Shape list's New shader... carries: it opens the code dialog at the shapes' place. */
export const NEW_REPLACE_PICK = "+new-shader";

/** What a Shape list entry for a shader drawn in the node's place carries before the shader's id. */
export const REPLACE_PICK = "+shader:";

/** Style panel v2's Shape list's sections after the shapes' own (E378). */
export const SHAPE_LIST_SECTIONS = { models: "Models", shaders: "Shaders" } as const;

/**
 * What a refused file should be instead: "choose a GLB, GLTF, OBJ, STL file".
 * @param formats - the formats' extensions, ".glb".
 * @returns the words.
 */
function readsWords(formats: readonly string[]): string {
    return `choose a ${formats.map((e) => e.replace(/^\./, "").toUpperCase()).join(", ")} file`;
}

/** How a model file is stored, in a reader's words. */
const ENCODING_WORDS: Readonly<Record<ModelEncoding, string>> = {
    ascii: "ASCII",
    binary: "binary",
    binaryBigEndian: "big-endian binary",
};

/** A glTF's compression, by its usual name. */
const COMPRESSION_WORDS: Readonly<Record<ModelCompression, string>> = {
    draco: "Draco",
    meshopt: "meshopt",
    ktx2: "KTX2",
    webp: "WebP",
    avif: "AVIF",
};

/**
 * A model format's usual name: "glTF", "GLB", "PLY".
 * @param format - graphty-element's format id.
 * @returns the name.
 */
function formatWord(format: string): string {
    return format === "gltf" ? "glTF" : format.toUpperCase();
}

/** The Load custom model dialog's words (node-models design 14.6). */

/**
 * The Details Textures row: how many, then the pictures not in yet or drawn without, else their size.
 * @param summary - from graphty-element's `assets.inspect`.
 * @param waiting - the pictures missing or skipped, as `detailRows` takes them.
 * @param waiting.count - how many are not in yet.
 * @param waiting.downloading - whether they still download.
 * @param waiting.skipped - how many the model is drawn without.
 * @returns the words.
 */
function texturesLine(
    summary: ModelSummary,
    waiting?: { readonly count: number; readonly downloading: boolean; readonly skipped?: number },
): string {
    const count = formatCount(summary.textures);
    if (waiting !== undefined && waiting.count > 0) {
        return `${count}, ${formatCount(waiting.count)} ${waiting.downloading ? "downloading" : "missing"}`;
    }
    if (waiting?.skipped !== undefined && waiting.skipped > 0) {
        return `${count}, ${formatCount(waiting.skipped)} skipped`;
    }
    return `${count}, ${megabytes(summary.textureBytes)}`;
}

/**
 * A model's extent along one axis, in the file's own units, to three figures.
 * @param value - the extent.
 * @returns the words.
 */
function sizeNumber(value: number): string {
    return String(Number(value.toPrecision(3)));
}

/** The units a model file may name, by meters per unit. */
const UNIT_WORDS: readonly (readonly [number, string])[] = [
    [1, "Meters"],
    [0.01, "Centimeters"],
    [0.001, "Millimeters"],
    [0.0254, "Inches"],
    [0.3048, "Feet"],
    [1000, "Kilometers"],
];

/**
 * A model file's unit in a reader's words: "Centimeters", or "0.05 m" for one with no name.
 * @param metersPerUnit - from the summary.
 * @returns the words.
 */
function unitWords(metersPerUnit: number): string {
    const named = UNIT_WORDS.find(([meters]) => Math.abs(meters - metersPerUnit) <= meters * 1e-6);
    return named?.[1] ?? `${sizeNumber(metersPerUnit)} m`;
}

export const CUSTOM_MODEL = {
    title: "Load custom model",
    button: "Add custom model...",
    description: "Load a 3D model file or address into this project",
    address: "Model address",
    /** The address field's placeholder: it also says the dialog takes a dropped file. */
    addressOrDrop: "Model address, or drop a file",
    /** What the file row says over itself while files are dragged over the dialog. */
    dropToLoad: "Drop to load model",
    chooseFile: "Choose file",
    chooseFolder: "Choose folder",
    /** The folder icon's hover text: when to use it. */
    folderTip: "Choose folder: for a model exported with its textures and parts in a folder",
    cancelLoad: "Cancel load",
    /**
     * Said when the reader stops a load.
     * @param name - what was loading.
     * @returns the words.
     */
    canceled: (name: string): string => `Stopped loading ${name}`,
    /** What a load is doing, by graphty-element's stage. */
    stages: { downloading: "Downloading", reading: "Reading", unpacking: "Unpacking" } as Readonly<
        Record<string, string>
    >,
    /** Said once graphty-element has the files and draws the model. */
    preparing: "Preparing",
    /**
     * How much of a load has come: "3.2 of 12.4 MB", or "3.2 MB" when the size is not known.
     * @param completed - bytes so far.
     * @param total - bytes in all, or null.
     * @returns the words.
     */
    bytes: (completed: number, total: number | null): string =>
        total === null || total <= 0
            ? megabytes(completed)
            : `${megabytes(completed).replace(/ MB$/, "")} of ${megabytes(total)}`,
    /** The button at the end of Name that opens the model's own settings, and their pop-over's title. */
    settings: "Model settings",
    /** The x that closes the Model settings pop-over, back to the dialog. */
    closeSettings: "Close model settings",
    textures: "Textures",
    allTextures: "All textures",
    /** Over the rows only a layer takes (Light, Wireframe, Picture), opened from a layer. */
    forThisLayer: "For this layer",
    /**
     * Under the model's settings, opened from a layer that sets some of them itself.
     * @param words - the settings' words, "Turn, Color".
     * @returns the words.
     */
    layerOwn: (words: string): string => `This layer sets its own ${words}, which wins over the model's`,
    /**
     * The undo step that stores a model's settings with it.
     * @param name - the model's name.
     * @returns the words.
     */
    settingsStep: (name: string): string => `setting ${name}'s model settings`,
    /** The heading over Model settings' animation rows. */
    animation: "Animation",
    /** The Animation group's switch: on plays the clip, off holds the model still. */
    playing: "Playing",
    still: "Still",
    pose: "Pose",
    /**
     * A clip as the Animation menu lists it: "Walk, 2.0 s".
     * @param clip - the clip's name and length.
     * @param clip.name - its name.
     * @param clip.seconds - its length.
     * @returns the words.
     */
    clip: (clip: { readonly name: string; readonly seconds: number }): string =>
        `${clip.name || "Unnamed"}, ${clip.seconds.toFixed(1)} s`,
    /** The rotate buttons under the preview, by `turnModelOrientation`'s step. */
    turns: { left: "Turn left", right: "Turn right", forward: "Tip forward", back: "Tip back" } as const,
    rotate: "Rotate",
    /** What a refused file should be instead. */
    reads: readsWords,
    checkAddress: "check the address or choose the file instead",
    /**
     * A lone picture where a model was expected.
     * @param name - the picture's name.
     * @param formats - the model formats' extensions.
     * @returns the words.
     */
    notModel: (name: string, formats: readonly string[]): string =>
        `${name} is a picture, not a 3D model: ${readsWords(formats)}`,
    /**
     * The x beside the loaded file's name.
     * @param name - the file's name or the address.
     * @returns the words.
     */
    remove: (name: string): string => `Remove ${name}`,
    /**
     * Said once the loaded model is taken out of the dialog.
     * @param name - the file's name or the address.
     * @returns the words.
     */
    removed: (name: string): string => `${name} removed`,
    /**
     * A project model's pencil in the Models pop-over, and the dialog's title while it edits one.
     * @param name - the model's name.
     * @returns the words.
     */
    edit: (name: string): string => `Edit ${name}`,
    /** The dialog's button while it edits a model the project holds. */
    save: "Save model",
    /**
     * A project model's x in the Models pop-over.
     * @param name - the model's name.
     * @returns the words.
     */
    removeFromProject: (name: string): string => `Remove ${name} from project`,
    /**
     * The x's hover text while a layer draws the model.
     * @param name - the model's name.
     * @returns the words.
     */
    inUse: (name: string): string => `${name} is on a layer: take it off the layer to remove it`,
    /**
     * Said once a model is removed from the project.
     * @param name - the model's name.
     * @returns the words.
     */
    removedFromProject: (name: string): string => `${name} removed from project`,
    /**
     * A part of a model still downloading: the model is shown meanwhile, and Add waits for it.
     * @param file - the part's file name.
     * @returns the spinner's name.
     */
    downloadingPart: (file: string): string => `Downloading ${file}`,
    name: "Name",
    color: "Color",
    files: "Files",
    details: "Details",
    /**
     * Which variant of its format a model is, under its preview: "PLY, binary, point cloud", "glTF, Draco".
     * @param summary - from graphty-element's `assets.inspect`.
     * @returns the words.
     */
    variantLine: (
        summary: Pick<ModelSummary, "format" | "encoding" | "geometry" | "compression" | "gltfVersion">,
    ): string =>
        [
            summary.gltfVersion === "1.0" ? `${formatWord(summary.format)}, glTF 1.0` : formatWord(summary.format),
            summary.encoding === undefined ? "" : ENCODING_WORDS[summary.encoding],
            { mesh: "", points: "point cloud" }[summary.geometry ?? "mesh"],
            ...(summary.compression ?? []).map((c) => COMPRESSION_WORDS[c]),
        ]
            .filter((w) => w !== "")
            .join(", "),
    /**
     * The model's details as rows of a table: each fact graphty-element reports, by its name, the
     * ones a file does not have left out.
     * @param summary - from graphty-element's `assets.inspect`.
     * @param fileBytes - the model's files, in bytes, if known.
     * @param ignored - the extensions graphty-element drew without (`W_MODEL_EXTENSION_IGNORED`).
     * @param waiting - the pictures not in yet, and whether they still download: their size is not
     *     known, so the Textures row gives none.
     * @param waiting.count - how many.
     * @param waiting.downloading - whether they still download.
     * @param waiting.skipped - how many the model is drawn without (`W_MODEL_PART_SKIPPED`): drawn
     *     with none of their own, so the Textures row gives no size for them either.
     * @returns each row's name, its value, and a tooltip for a value that lists more than it shows.
     */
    detailRows: (
        summary: ModelSummary,
        fileBytes: number | undefined,
        ignored: readonly string[] = [],
        waiting?: { readonly count: number; readonly downloading: boolean; readonly skipped?: number },
    ): readonly { readonly name: string; readonly value: string; readonly tip?: string }[] => {
        const rows: { name: string; value: string; tip?: string }[] = [
            { name: "Format", value: CUSTOM_MODEL.variantLine(summary) },
        ];
        const add = (when: boolean, name: string, value: string, tip?: string): void => {
            if (when) {
                rows.push(tip === undefined ? { name, value } : { name, value, tip });
            }
        };
        add(fileBytes !== undefined, "File size", megabytes(fileBytes ?? 0));
        add(summary.points !== undefined, "Points", formatCount(summary.points ?? 0));
        add(summary.points === undefined, "Triangles", formatCount(summary.triangles));
        add(true, "Meshes", formatCount(summary.meshes));
        add(
            true,
            "Materials",
            formatCount(summary.materials.length),
            summary.materials.filter((m) => m !== "").join(", ") || undefined,
        );
        add(summary.textures > 0, "Textures", texturesLine(summary, waiting));
        add(
            summary.animations.length > 0,
            "Animations",
            summary.animations.map((clip) => CUSTOM_MODEL.clip(clip)).join("; "),
        );
        add(summary.skinned, "Skinned", "Yes");
        add(summary.morphTargets > 0, "Morph targets", formatCount(summary.morphTargets));
        add(summary.vertexColors === true, "Vertex colors", "Yes");
        add(summary.transparent, "Transparent", "Yes");
        add(true, "Up axis", summary.upAxis === "unknown" ? "Not stated" : summary.upAxis.toUpperCase());
        const { bounds } = summary;
        add(
            bounds !== undefined,
            "Size",
            bounds === undefined ? "" : [0, 1, 2].map((i) => sizeNumber(bounds.max[i] - bounds.min[i])).join(" x "),
        );
        add(summary.metersPerUnit !== undefined, "Units", unitWords(summary.metersPerUnit ?? 1));
        add(summary.extensionsRequired.length > 0, "Extensions required", summary.extensionsRequired.join(", "));
        add(ignored.length > 0, "Extensions ignored", ignored.join(", "));
        return rows;
    },
    /**
     * A part row's address field: its placeholder and its name.
     * @param part - the part's file name.
     * @returns the words.
     */
    partAddress: (part: string): string => `${part} address`,
    /**
     * A missing part's field placeholder: it also says the row takes a dropped file.
     * @param part - the part's file name.
     * @returns the words.
     */
    partAddressOrDrop: (part: string): string => `${part} address, or drop a file`,
    /**
     * What a missing part's row says over itself while a file is dragged over it.
     * @param part - the part's file name.
     * @returns the words.
     */
    dropPart: (part: string): string => `Drop to use as ${part}`,
    useFile: "Use file",
    cancel: "Cancel",
    add: "Add model",
    addToProject: "Add to project",
    addFirst: "Add a model first",
    /** Add's tooltip while a set holds several models and none is said to be the model. */
    whichModel: "Choose which file is the model",
    /**
     * The preview's text alternative.
     * @param name - the model's name.
     * @returns the words.
     */
    preview: (name: string): string => `${name} preview, drag or use the arrow keys to turn it`,
    /** The button that turns the preview back to its first view. */
    resetView: "Reset view",
    /**
     * Said while a model loads.
     * @param name - its name, or "model".
     * @returns the words.
     */
    loading: (name: string): string => `Loading ${name}`,
    /**
     * Said once a model is in the dialog.
     * @param name - its name.
     * @returns the words.
     */
    loaded: (name: string): string => `${name} loaded`,
    /**
     * The file is already in the project: Add adds a second model of it, leaving the first as it is.
     * @param name - the first model's name.
     * @returns the words.
     */
    again: (name: string): string => `Already in the project as ${name}. Add adds another, set up on its own.`,
    /**
     * Said once the main menu's dialog added a model.
     * @param name - its name.
     * @returns the words.
     */
    added: (name: string): string => `${name} added to the project`,
    /**
     * Said once the dialog saves a model the project already holds, opened by its pencil.
     * @param name - the model's name.
     * @returns the words.
     */
    saved: (name: string): string => `${name} saved`,
    /**
     * Said once the main menu's dialog added several models.
     * @param count - how many.
     * @returns the words.
     */
    addedMany: (count: number): string => `${count} models added to the project`,
    /**
     * Said once a folder, a .zip or a drop of several models is in the dialog.
     * @param count - how many.
     * @returns the words.
     */
    loadedMany: (count: number): string => `${count} models loaded`,
    /**
     * Add, for several models chosen from a set.
     * @param count - how many are chosen.
     * @returns the words.
     */
    addMany: (count: number): string => `Add ${count} models`,
    /**
     * The file loader's line for a set of several models.
     * @param count - how many.
     * @returns the words.
     */
    models: (count: number): string => `${count} models`,
    /**
     * Where the shown model sits among the set's: "2 of 5".
     * @param at - its place, from 1.
     * @param count - how many.
     * @returns the words.
     */
    position: (at: number, count: number): string => `${at} of ${count}`,
    previousModel: "Previous model",
    nextModel: "Next model",
    /** Over a set's list of its models, in the loading column. */
    setModels: "Models",
    /**
     * A set's list: the checkbox that says whether Add takes the model in this file.
     * @param file - the model's file.
     * @returns the words.
     */
    loadFile: (file: string): string => `Load ${file}`,
    /** The checkbox under a set's preview: whether Add takes the model shown. */
    loadThis: "Load this model",
    /** Add's tooltip while no model of a set is chosen. */
    noneChosen: "Choose a model to load",
    /**
     * One model of a set, by its file or its name, and what is wrong with it: a refusal, or why it
     * cannot be drawn.
     * @param name - the model's file or name.
     * @param line - the refusal's sentence.
     * @returns the words.
     */
    ofSet: (name: string, line: string): string => `${name}: ${line}`,
} as const;

/** What Fill's "+" and the Picture line call `node.texture`. */
export const PICTURE_WORD = "Picture";

/**
 * Model settings' rows (node-models design 13.3): each row's word and, for a choice, each value's
 * word in list order. Turn is a number in degrees.
 */
export const MODEL_SETTING_ROWS: readonly {
    readonly channel: Channel;
    readonly word: string;
    readonly choices?: readonly (readonly [string, string])[];
    /** A number's unit, after it. */
    readonly unit?: string;
    /** A number's step for the arrow keys. Default 1. */
    readonly step?: number;
}[] = [
    {
        channel: "node.modelSourceUp",
        word: "Up",
        choices: [
            ["detected", "Detected"],
            ["y", "Y"],
            ["z", "Z"],
            ["-y", "-Y"],
            ["-z", "-Z"],
            ["x", "X"],
            ["-x", "-X"],
        ],
    },
    { channel: "node.modelTurn", word: "Turn", unit: "deg" },
    {
        channel: "node.modelTint",
        word: "Color",
        choices: [
            ["auto", "Model's own, gray in node color"],
            ["false", "Model's own"],
            ["true", "Node color on top"],
            ["untextured", "Node color on plain parts"],
            ["replace", "Node color only, no pictures"],
        ],
    },
    {
        channel: "node.modelFit",
        word: "Fit",
        choices: [
            ["contain", "Keep proportions"],
            ["stretch", "Stretch"],
        ],
    },
    {
        channel: "node.modelCenter",
        word: "Center",
        choices: [
            ["bounds", "Middle"],
            ["origin", "File's origin"],
        ],
    },
    // Its choices are the model's clips, which the row reads from graphty-element's summary.
    { channel: "node.modelAnimation", word: "Clip", choices: [["", "Still"]] },
    { channel: "node.modelAnimationSpeed", word: "Speed", unit: "x", step: 0.1 },
    { channel: "node.modelAnimationOffset", word: "Start", unit: "s", step: 0.1 },
    {
        channel: "node.modelDoubleSided",
        word: "Sides",
        choices: [
            ["file", "File's choice"],
            ["true", "Both sides"],
            ["false", "Front only"],
        ],
    },
    {
        channel: "node.unlit",
        word: "Light",
        choices: [
            ["false", "Lit"],
            ["true", "Unlit"],
        ],
    },
    {
        channel: "node.wireframe",
        word: "Wireframe",
        choices: [
            ["false", "Off"],
            ["true", "On"],
        ],
    },
];

/** The Model settings rows that only a model with animations shows. */
export const ANIMATION_CHANNELS: ReadonlySet<Channel> = new Set([
    "node.modelAnimation",
    "node.modelAnimationSpeed",
    "node.modelAnimationOffset",
]);

/**
 * A rule as the reader reads and types it: its numbers without the backticks the element writes
 * around them. Only numbers: a backticked text means something else bare.
 * @param rule - the rule, without "=".
 * @returns the rule.
 */
export function plainRule(rule: string): string {
    return rule.replaceAll(/`(-?\d+(?:\.\d+)?)`/g, "$1");
}

/**
 * The name the panels show a column a rule reads by: a run's value under its run's name, a node's
 * structure under its own (Degree, never graphty.degree).
 * @param session - the element's session.
 * @param path - the path as the rule names it: a bare column name or a dotted path.
 * @returns the name, or undefined for a path no value answers.
 */
export function shownName(session: GraphSession, path: string): string | undefined {
    const value = session.data
        .readableValues()
        .find((each) => each.end === undefined && (each.path === path || rulePath(each.path) === path));
    if (value !== undefined) {
        return readableName(session, value).name;
    }
    const structure = session.data.structureValues().find((each) => each.path === path);
    if (structure !== undefined) {
        return structure.plainName;
    }
    const named = attributeName(session, path);
    return named === path ? undefined : named;
}

/**
 * A rule as the find box shows it: each column under the name the panels give it, numbers bare.
 * It is shown, never typed back: a rule reads columns by their paths.
 * @param session - the element's session.
 * @param rule - the rule, without "=".
 * @returns the words.
 */
export function shownRule(session: GraphSession, rule: string): string {
    try {
        return plainRule(renamePaths(rule, (path) => shownName(session, path)));
    } catch {
        return plainRule(rule);
    }
}

/** The font families offered: the browser's generic families, which every platform has. */
export const FONTS = [
    ["sans-serif", "Sans serif"],
    ["serif", "Serif"],
    ["monospace", "Monospace"],
] as const;

/**
 * The letter in a number field's scrub slot when it has no glyph of its own: the initial of the last word of its
 * name ("Node label size" -> "S"), as Figma's "W" and "H" (design/ui/figma, "Scrubbable number input").
 * @param name - the field's name.
 * @returns the letter.
 */
export function scrubLetter(name: string): string {
    // ponytail: the last word names the quantity in every field name here; a caller with a better letter passes it.
    const words = name.trim().split(/\s+/);
    return (words.at(-1) ?? "").charAt(0).toUpperCase();
}

/** A coded fact as graphty-element reports one: a code and its params. */
interface CodedWords {
    readonly code: string;
    readonly params: Readonly<Record<string, unknown>>;
}

/** A Graph value's definition, as much as its sentence reads. */
interface GraphWords {
    readonly over: string;
    readonly measure: string;
    readonly direction?: string;
    readonly of?: { readonly path: string };
    readonly groupBy?: { readonly by: string; readonly path?: string; readonly period?: string };
}

/**
 * Why a node draws nothing from a pie, chart or record data spec (graphty-element's `DataFacts.undrawn`), in words.
 * @param fact - the code and its params.
 * @returns the words.
 */
export function dataUndrawnWords(fact: CodedWords): string {
    const { params } = fact;
    switch (fact.code) {
        case "data.noEntries":
            return "nothing picked";
        case "data.noValues":
            return "no values";
        case "data.notNumbers":
            return `${String(params.path).replace(/^data\./u, "")} holds words, not amounts`;
        case "data.zeroTotal":
            return "the values add up to 0";
        case "data.nothingOver":
            return `no ${String(params.over)}`;
        case "data.patternEmpty":
            return `no column starts with "${String(params.pattern)}"`;
        case "data.paintedOver":
            return "a layer above draws over it";
        case "data.notPainted":
            return "the layer is hidden";
        default:
            return "draws nothing";
    }
}

/**
 * Why a value cannot go in a pie or chart (graphty-element's `dataFit`), in words.
 * @param code - the fit code.
 * @returns the words.
 */
export function dataFitWords(code: string): string {
    return code === "data.wrongHalf" ? "An edge value" : "Holds words, not amounts";
}

/** What each Graph value measure is called. */
const MEASURE_WORDS: Readonly<Record<string, string>> = {
    count: "Count",
    sum: "Sum",
    mean: "Mean",
    min: "Min",
    max: "Max",
    mode: "Most common",
};

/**
 * A path's plain last name ("data.amount" -> "amount").
 * @param path - the path.
 * @returns the name.
 */
function lastName(path: string): string {
    return (
        path
            .replace(/^data\./u, "")
            .split(".")
            .at(-1) ?? path
    );
}

/**
 * A Graph value's sentence ("Count of neighbors by community", "Sum of amount, out edges"), from its definition.
 * @param graph - the Graph value.
 * @returns the sentence.
 */
export function graphValueWords(graph: GraphWords): string {
    const what = graph.of === undefined ? graph.over : lastName(graph.of.path);
    const directed = graph.direction !== undefined && graph.direction !== "both";
    const where = directed ? `, ${graph.direction ?? ""} ${graph.over}` : "";
    const from = graph.of === undefined || (graph.over === "edges" && directed) ? "" : `, ${graph.over}`;
    const by = graph.groupBy;
    let group = "";
    if (by?.by === "direction") {
        group = " by direction";
    } else if (by?.path !== undefined) {
        const period = by.by === "time" ? ` per ${String(by.period)}` : "";
        group = ` by ${lastName(by.path)}${period}`;
    }
    return `${MEASURE_WORDS[graph.measure] ?? graph.measure} of ${what}${from}${where}${group}`;
}
