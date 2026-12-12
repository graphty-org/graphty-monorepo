import cloneDeep from "lodash/cloneDeep.js";
import get from "lodash/get.js";
import isEqual from "lodash/isEqual.js";

import { BadgeStyleManager } from "../BadgeStyleManager";
import { UNPAINTED_NODE_HEX } from "../catalog/channelValues";
import { labelLook } from "../catalog/label-looks";
import { type LabelBadge, type LabelEntry, MAIN_LABEL_ID, RICH_TEXT_KEYS } from "../catalog/label-style";
import type { Channel, LabelStyle, Rgba } from "../catalog/types";
import {
    defaultEdgeStyle,
    defaultNodeStyle,
    EdgeStyle,
    type EdgeStyleConfig,
    NodeStyle,
    type NodeStyleConfig,
    RichTextStyle,
} from "../config";
import type { NodeSizeSpace as NodeSizeSpaceValue } from "../config/NodeStyle";
import { drawnText, type RichTextStyleType } from "../config/RichTextStyle";
import { EDGE_CONSTANTS } from "../constants/meshConstants";
import { gradientColorList, gradientStopList } from "../meshes/edgeGradient";
import { drawnAgainstBox, isFlatShape, isPatternedBorder } from "../meshes/shapeOutlines";
import type { ModelDefaults } from "../session/assets/AssetsApi";
import {
    asColorValue,
    CHANNEL_DESCRIPTORS,
    type ChannelDescriptor,
    type ColorValue,
    drawnLabelEntries,
    EFFECT_OFF,
    labelFieldOf,
    labelPatchOf,
    toColorValue,
} from "../session/styles/channels";
import { channelRole } from "../session/styles/intern";
import type { SelectorTarget } from "../session/styles/predicate";
import type { ElementPaint, ResolvedStyle } from "../session/styles/repaint";

/**
 * What the renderer draws one node as, once the session's style stack has resolved it.
 *
 * THE COLOR IS NOT IN THE STYLE. It is beside it, because the two halves go to two different
 * places: {@link NodePaint.style} builds the SOURCE mesh, which every node of the same shape and
 * size shares, and {@link NodePaint.color} is written into that node's own instance. Putting the
 * color in the style would put it in the source mesh's material, and one material per color is
 * one source mesh per color -- fifty thousand of them for a continuous ramp.
 */
export interface NodePaint {
    /** Which source mesh this node is drawn from. */
    readonly meshKey: string;
    /** The style the source mesh, the label and the effects are built from. */
    readonly style: NodeStyleConfig;
    /** The color to write into this node's instance, or null when no layer painted one. */
    readonly color: Rgba | null;
    /**
     * Set on a plain paint ({@link plainNodePaint}) whose row's own paint draws a label: label sampling
     * may still pick the row, and then builds it a `Node` for the label.
     */
    readonly labelled?: boolean;
    /**
     * Set when a layer states where this node's label sits (`node.labelLocation`, or a location in
     * `node.labelStyle`): label avoidance leaves such a label where it was put.
     */
    readonly labelPlaced?: true;
}

/**
 * What the renderer draws one edge as, once the session's style stack has resolved it.
 *
 * THE COLOR IS IN THE STYLE HERE, and that is a fact about the edge renderer rather than a
 * disagreement with {@link NodePaint}. A bezier, a patterned line and a 2D solid line are built
 * per edge and are not instances of anything, and the one line that IS cached -- a 3D solid --
 * carries its color in a `StandardMaterial` the cache keys. So an edge's color keys its mesh
 * until the edge renderer grows a per-instance buffer of its own, and {@link EdgePaint.meshKey}
 * says so by carrying the color.
 */
export interface EdgePaint {
    /** Which source mesh this edge is drawn from. */
    readonly meshKey: string;
    /** The style the line, the arrows and the label are built from. */
    readonly style: EdgeStyleConfig;
}

/** The scene state a node batch depends on that a paint does not hold. */
export interface BatchView {
    /** 3D `flat` lighting: an outline renderer draws round every node, which has no batch path. */
    readonly flatOutline: boolean;
    /** `layoutBehavior.node.sizeSpace`: how a node whose style sets none follows the camera. */
    readonly sizeSpace: NodeSizeSpaceValue;
}

export type { NodeSizeSpace } from "../config/NodeStyle";

/**
 * The shape options a batch draws: everything else about a shape waits for a wider batch. A z order
 * (`zIndex`, `drawOrder`) is baked into the source's vertices in 2D, which the batch's geometry copy keeps, and so
 * are a node's extents, its rotation, a polygon's corners and a round rectangle's corners (`NodeMesh` builds them into
 * the source's geometry).
 */
const BATCHABLE_SHAPE_KEYS: ReadonlySet<string> = new Set([
    "type",
    "size",
    "detail",
    "width",
    "height",
    "depth",
    "relativeExtents",
    "planar",
    "sizeMode",
    "rotation",
    "points",
    "stretchPoints",
    "zIndex",
    "drawOrder",
    "sizeSpace",
    "cornerRadius",
    "exactCornerRadius",
    "cornerFraction",
]);
/** The effects a batch draws: both are in the geometry or the material. */
const BATCHABLE_EFFECT_KEYS: ReadonlySet<string> = new Set(["wireframe", "flatShaded", "unlit"]);
/** The style keys a plain row may set. Anything new stays an object row until a batch can draw it. */
const BATCHABLE_STYLE_KEYS: ReadonlySet<string> = new Set([
    "shape",
    "texture",
    "effect",
    "visible",
    "label",
    "tooltip",
    "border",
]);

/**
 * Whether a batch draws a style's border: a second batch of the border's source over the row's place
 * (`NodeBatches.syncBorder`). Only a flat shape's: a solid's ring turns to face the camera in 3D. Not one drawn in
 * screen pixels, nor a dashed, dotted or dash-dot one, whose ring a `Node` rebuilds as the zoom changes. Nor a
 * database's, whose border also draws a rim across its face as a decoration only a `Node` builds.
 * @param style - The style.
 * @returns True when it has no border, or one a batch draws.
 */
function batchableBorder(style: NodeStyleConfig): boolean {
    const { border } = style;
    const shape = style.shape?.type ?? "";
    return (
        border === undefined ||
        (isFlatShape(shape) &&
            shape !== "database" &&
            border.screenWidth === undefined &&
            !isPatternedBorder(border.style))
    );
}

/**
 * Whether a node batch can draw a paint. An allow list, so a style option added later stays on the
 * object path until someone proves a batch draws it (design/rendering/row-renderer.md 3).
 * @param paint - The paint.
 * @param view - The scene state it is drawn in.
 * @returns True when the row can be batched.
 */
export function batchableOf(paint: Pick<NodePaint, "style">, view: BatchView): boolean {
    const { style } = paint;
    // A size that follows the view (`node.sizeSpace`) is in the row's matrix, through the row's `wholeScale`.
    if (view.flatOutline) {
        return false;
    }

    const set = (bag: object | undefined): string[] =>
        Object.entries(bag ?? {})
            .filter(([, value]) => value !== undefined)
            .map(([key]) => key);
    // Any color, opacity or picture is in the source's material (its mesh key carries it), so each is
    // a look of its own and its batch shares that material: a gradient is a texture there and its row
    // paints no instance color, a picture replaces the color.
    // A label or tooltip hangs from the row's geometry-free anchor (`Node.labelTarget`), so it keeps the row batched.
    return (
        set(style).every((key) => BATCHABLE_STYLE_KEYS.has(key)) &&
        batchableBorder(style) &&
        set(style.shape).every((key) => BATCHABLE_SHAPE_KEYS.has(key)) &&
        // a polygon drawn against its box (`-1+24` corners) ends its edges at that box, which only a `Node` measures
        !(style.shape?.type === "polygon" && drawnAgainstBox(style.shape.points)) &&
        set(style.effect).every((key) => BATCHABLE_EFFECT_KEYS.has(key)) &&
        set(style.texture).every((key) => key === "color" || key === "image")
    );
}

/**
 * A style less the ring a node batch draws for it (`node.outerBorder*`, the Selected starting row's mark): a
 * solid ring is drawn by a ring batch of its own over the row's place (`NodeBatches.syncRing`), as a `Node`'s is an
 * instance beside its body. A patterned ring, whose pattern is measured at the zoom it is drawn at, stays with a
 * `Node`. Counted as unbatchable, a select-all built a `Node` for every selected row (issue #10622).
 * @param style - The style.
 * @returns It, without its outer border when a batch draws that.
 */
export function withoutBatchedRing(style: NodeStyleConfig): NodeStyleConfig {
    const ring = style.outerBorder;
    if (ring === undefined || isPatternedBorder(ring.style)) {
        return style;
    }

    const { outerBorder: _ring, ...rest } = style;
    return rest;
}

/**
 * The paint a row past `limits.objectRows` is drawn with: its own, less everything no batch draws
 * (an outline, a model, a picture, a label or tooltip, a border no batch draws), so a batch draws it as a plain body.
 * @param paint - The row's paint.
 * @returns The plain paint, keyed apart from the full one.
 */
export function plainNodePaint(paint: NodePaint): NodePaint {
    const { style } = paint;
    const only = <T extends object>(bag: T | undefined, keys: ReadonlySet<string>): T | undefined =>
        bag === undefined ? undefined : (Object.fromEntries(Object.entries(bag).filter(([key]) => keys.has(key))) as T);
    const plain: NodeStyleConfig = {
        ...(style.visible === undefined ? {} : { visible: style.visible }),
        shape: only(style.shape, BATCHABLE_SHAPE_KEYS),
        texture: only(style.texture, PLAIN_TEXTURE_KEYS),
        effect: only(style.effect, BATCHABLE_EFFECT_KEYS),
        ...(style.border !== undefined && batchableBorder(style) ? { border: style.border } : {}),
    };
    const labelled = drawnText(style.label) !== undefined;
    return {
        meshKey: `${PLAIN_PREFIX}${paint.meshKey}`,
        style: plain,
        color: paint.color,
        ...(labelled ? { labelled } : {}),
    };
}

/** What a plain paint's mesh key starts with ({@link plainNodePaint}, {@link plainEdgePaint}). */
const PLAIN_PREFIX = "plain|";

/**
 * Whether a paint is a plain one, drawn for a row past an object budget.
 * @param paint - The paint.
 * @param paint.meshKey - Its mesh key: a plain paint's starts with {@link PLAIN_PREFIX}.
 * @returns True for {@link plainNodePaint}'s and {@link plainEdgePaint}'s.
 */
export function isPlainPaint(paint: { readonly meshKey: string }): boolean {
    return paint.meshKey.startsWith(PLAIN_PREFIX);
}

/** The line keys a plain line keeps. */
const PLAIN_LINE_KEYS: ReadonlySet<string> = new Set(["width", "color", "opacity", "minScreenWidth", "drawOrder"]);

/**
 * The paint an edge past `limits.objectEdges` is drawn with: its line's width, color and opacity
 * alone, as a solid straight line with no caps, label or band.
 * @param paint - The edge's paint.
 * @returns The plain paint, keyed apart from the full one.
 */
export function plainEdgePaint(paint: EdgePaint): EdgePaint {
    const { style } = paint;
    const line = Object.fromEntries(Object.entries(style.line ?? {}).filter(([key]) => PLAIN_LINE_KEYS.has(key)));
    const plain = {
        ...(style.visible === undefined ? {} : { visible: style.visible }),
        line,
    } as EdgeStyleConfig;
    return { meshKey: `${PLAIN_PREFIX}${paint.meshKey}`, style: plain };
}

/** The texture a plain body keeps: its color, never a picture. */
const PLAIN_TEXTURE_KEYS: ReadonlySet<string> = new Set(["color"]);

/** The color a source mesh's material is built in when the instance carries the real one. */
const NEUTRAL_HEX = UNPAINTED_NODE_HEX;

/** The node style every painted node is filled out from, parsed once. */
const NODE_BASE: NodeStyleConfig = NodeStyle.parse(defaultNodeStyle);

/**
 * A node's tooltip channels: every channel whose value lands in the style's `tooltip` block. They are left out
 * of a node's paint and answered on hover by {@link StylePainter.nodeTooltip}.
 */
const NODE_TOOLTIP_CHANNELS: ReadonlySet<Channel> = new Set(
    (Object.keys(CHANNEL_DESCRIPTORS) as Channel[]).filter((channel) => {
        const { stylePath } = CHANNEL_DESCRIPTORS[channel];
        return channel.startsWith("node.") && (stylePath === "tooltip" || stylePath.startsWith("tooltip."));
    }),
);

/**
 * A node's word channels (`node.label`, `node.xlabel`): the words land at their style path as they are, and nothing else
 * in the paint follows from them, so rows that differ only in their words share one look ({@link StylePainter.rowPaint}).
 * Each with its style path's segments.
 */
const NODE_WORDS: ReadonlyMap<Channel, readonly string[]> = new Map(
    (Object.keys(CHANNEL_DESCRIPTORS) as Channel[])
        .filter((channel) => {
            const { accepts, renderable, stylePath } = CHANNEL_DESCRIPTORS[channel];
            return (
                channel.startsWith("node.") &&
                renderable &&
                accepts === "text" &&
                stylePath.endsWith(".text") &&
                !NODE_TOOLTIP_CHANNELS.has(channel)
            );
        })
        .map((channel) => [channel, CHANNEL_DESCRIPTORS[channel].stylePath.split(".")]),
);

/**
 * A row's words, where its word channels carry plain values (a string, number or boolean).
 * @param resolved - Everything the stack painted the row.
 * @returns Each word channel's style path segments and value.
 */
function wordsOf(resolved: ResolvedStyle): [readonly string[], unknown][] {
    const words: [readonly string[], unknown][] = [];
    for (const [channel, path] of NODE_WORDS) {
        const value = (resolved as Record<string, unknown>)[channel];
        if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
            words.push([path, value]);
        }
    }
    return words;
}

/**
 * The value a channel puts in a node's look identity: with words apart, a word channel's plain words count only as
 * being there, since {@link withWords} writes each row's own.
 * @param channel - The channel.
 * @param value - Its value.
 * @param wordsApart - Whether words are apart.
 * @returns The value to put in the identity.
 */
function identityValue(channel: Channel, value: unknown, wordsApart: boolean): unknown {
    const plain = typeof value === "string" || typeof value === "number" || typeof value === "boolean";
    return wordsApart && plain && NODE_WORDS.has(channel) ? "" : value;
}

/**
 * The value at a path in an object.
 * @param from - The object.
 * @param path - The path's segments.
 * @returns The value, or undefined.
 */
function valueAt(from: unknown, path: readonly string[]): unknown {
    let held = from;
    for (const key of path) {
        held = typeof held === "object" && held !== null ? (held as Record<string, unknown>)[key] : undefined;
    }
    return held;
}

/**
 * A copy of an object with one value written at a path, copying only the objects on the way.
 * @param from - The object; never written.
 * @param path - The path's segments.
 * @param value - The value.
 * @returns The copy.
 */
function copiedWith(from: Record<string, unknown>, path: readonly string[], value: unknown): Record<string, unknown> {
    const [key, ...rest] = path;
    const held = from[key];
    const inner = typeof held === "object" && held !== null ? (held as Record<string, unknown>) : {};
    return { ...from, [key]: rest.length === 0 ? value : copiedWith(inner, rest, value) };
}

/**
 * A look's paint with one row's own words in it: the style shared down to the blocks the words are in (issue #11648:
 * a labeled row built its whole style, about 500 bytes, and a look of its own, for words alone).
 * @param paint - The look's paint, built with another row's words.
 * @param words - This row's words, from {@link wordsOf}.
 * @returns The paint: the look's own when its words are this row's, so rows with the same words share one style.
 */
function withWords(paint: NodePaint, words: readonly [readonly string[], unknown][]): NodePaint {
    if (words.every(([path, value]) => valueAt(paint.style, path) === value)) {
        return paint;
    }
    paintCounters.wordsWritten++;
    let style = paint.style as unknown as Record<string, unknown>;
    for (const [path, value] of words) {
        style = copiedWith(style, path, value);
    }
    return { ...paint, style: style };
}

/** Work done by {@link StylePainter}, for a test that counts it rather than times it. */
export const paintCounters = {
    /** Row paints copied to hold one row's own words ({@link withWords}). */
    wordsWritten: 0,
};

/** The edge style every painted edge is filled out from, parsed once. */
const EDGE_BASE: EdgeStyleConfig = EdgeStyle.parse(defaultEdgeStyle);

/** How many edge looks {@link StylePainter.edgePaint} keeps before it starts again. */
const EDGE_PAINT_CACHE_LIMIT = 4096;

/**
 * The same, with the head a directed graph draws when no layer chose one. NO COLOR in the head:
 * unset, a cap follows the line it caps.
 */
const EDGE_BASE_DIRECTED: EdgeStyleConfig = EdgeStyle.parse({ ...defaultEdgeStyle, arrowHead: { type: "normal" } });

/**
 * The color a label's words are drawn in under a dark color scheme when no layer chose one and the
 * label has no panel: the schema's black would vanish on the dark canvas. Light gray, not white,
 * so it reads on the dark default (#121212) without glaring.
 */
const DARK_LABEL_COLOR = "#E6E6E6";

/**
 * A base style whose label words are drawn in {@link DARK_LABEL_COLOR}.
 * @param base - The light base.
 * @returns The dark base.
 */
function darkBaseOf<T extends NodeStyleConfig | EdgeStyleConfig>(base: T): T {
    return { ...base, label: { ...base.label, textColor: DARK_LABEL_COLOR } };
}

const NODE_BASE_DARK = darkBaseOf(NODE_BASE);
/** The edge bases, with and without the head a directed graph draws. */
const EDGE_BASES = { directed: EDGE_BASE_DIRECTED, undirected: EDGE_BASE };
const EDGE_BASES_DARK = { directed: darkBaseOf(EDGE_BASE_DIRECTED), undirected: darkBaseOf(EDGE_BASE) };

/**
 * Whether the dark base fills a label: under a dark scheme, unless a layer gave the label a panel,
 * whose own color the default black words were chosen against.
 * @param bag - What the layers wrote.
 * @param dark - Whether the color scheme is dark.
 * @returns True to fill from the dark base.
 */
function darkLabel(bag: Record<string, unknown>, dark: boolean): boolean {
    const label = bag.label as { backgroundColor?: unknown } | undefined;
    return dark && label?.backgroundColor === undefined;
}

/** No elements were repainted, which is what an unbound painter drains. */
const NOTHING: readonly number[] = Object.freeze([]);

/** Keys that would write to an object's prototype instead of the object. */
const UNSAFE_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Whether a value is something {@link fillDefaults} merges into rather than over: what lodash's
 * `isObject` calls an object, so arrays and functions count.
 * @param value - Any value.
 * @returns True for an object or a function.
 */
function isMergeable(value: unknown): value is Record<string, unknown> {
    return value !== null && (typeof value === "object" || typeof value === "function");
}

/**
 * A copy of a default the style being built did not hold: plain objects and arrays are copied all
 * the way down, anything else is shared, as lodash's merge shares it.
 * @param value - The default.
 * @returns The copy.
 */
function copyDefault(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map(copyDefault);
    }

    if (value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
        const copy: Record<string, unknown> = {};
        for (const key of Object.keys(value)) {
            copy[key] = copyDefault((value as Record<string, unknown>)[key]);
        }

        return copy;
    }

    return value;
}

/**
 * Fill out a style being built from a base, in place: `defaultsDeep(bag, cloneDeep(base))` in
 * one pass.
 *
 * WHY NOT LODASH. It ran once per element on every repaint, and its general merge (a stack for
 * cycles, a customizer call per key, a whole clone of the base before it started) cost about
 * 110 microseconds an edge on a phone-class CPU: all 36,906 edges of the airline-routes dataset
 * took four seconds in one frame. This copies only what the bag does not already hold.
 *
 * The same rules: a value the bag holds (anything but `undefined`) wins, two objects are merged
 * key by key, and a default the bag lacks is copied in fresh, so no painted style shares an
 * object with the base or with another element's style.
 * @param bag - The style being built.
 * @param base - The defaults.
 * @returns The bag.
 */
export function fillDefaults<T>(bag: Record<string, unknown>, base: T): T {
    for (const key of Object.keys(base as object)) {
        // Spelled out rather than UNSAFE_KEYS.has(key), so static analysis sees the guard too.
        if (key === "__proto__" || key === "constructor" || key === "prototype") {
            continue;
        }

        const fallback = (base as Record<string, unknown>)[key];
        const held = bag[key];

        if (held === undefined) {
            if (fallback !== undefined || !(key in bag)) {
                bag[key] = copyDefault(fallback);
            }
        } else if (isMergeable(held) && isMergeable(fallback)) {
            fillDefaults(held, fallback);
        }
    }

    return bag as T;
}

/**
 * Write one value at a dotted path, building the objects on the way.
 * @param bag - The style being built.
 * @param path - The dotted path the channel declares, such as `effect.outline.color`.
 * @param value - What to write there.
 */
function setAtPath(bag: Record<string, unknown>, path: string, value: unknown): void {
    const segments = path.split(".");
    // A path is a channel's declared style path, never a key that reaches an object's prototype.
    if (segments.some((segment) => UNSAFE_KEYS.has(segment))) {
        return;
    }

    let held = bag;

    for (let at = 0; at < segments.length - 1; at++) {
        const next = Object.hasOwn(held, segments[at]) ? held[segments[at]] : undefined;

        if (typeof next === "object" && next !== null) {
            held = next as Record<string, unknown>;
            continue;
        }

        const made: Record<string, unknown> = {};
        held[segments[at]] = made;
        held = made;
    }

    held[segments[segments.length - 1]] = value;
}

/**
 * The block a leaf belongs to: its dotted path with the last segment taken off.
 *
 * `label.text` is in `label`, and `arrowHead.text.text` is in `arrowHead.text`. That is the block
 * whose `enabled` flag switches the words on, and the only reason it is worth a function is that
 * getting it wrong is silent -- a flag written into a field that does not exist is merged into
 * the defaults rather than rejected, so the words resolve, the paint carries them, and nothing is
 * drawn.
 * @param path - The dotted path of a leaf.
 * @returns The path of the block holding it, or the empty string when the leaf is at the top.
 * @internal
 */
function blockOf(path: string): string {
    return path.split(".").slice(0, -1).join(".");
}

/** Every key the renderer's own label schema holds, which is what may be written into it. */
const RICH_TEXT_FIELDS: ReadonlySet<string> = new Set(Object.keys(RichTextStyle.shape));

/**
 * The appearance a badge brings with it, as rich-text keys.
 *
 * WHY THE PAINTER APPLIES THIS AND NOT THE RENDERER. A badge is a whole look -- a notification is
 * a red pill in bold white lettering -- and `RichTextLabel` does declare all of it. It merges
 * those declarations UNDER whatever the caller passed, so that a caller who names a color keeps
 * it, which is right. What defeats it is that the caller here is never a person: a painted label
 * arrives as a fully filled-in style, every optional field already carrying the schema's own
 * default, so the merge finds a value for every key a badge wanted to set and the badge changes
 * nothing at all. Asking for a badge produced a label in plain black Verdana, in this version and
 * in 1.x, and the story that was supposed to show one asserted nothing and so never said so.
 *
 * Applied here, against the layer's own writes rather than against a filled-in style, a badge
 * fills in what the layer did not ask for -- which is what it was always meant to do.
 * @param badge - The badge the layer asked for.
 * @returns Its appearance, in the renderer's spelling, with its private bookkeeping left out.
 */
function badgeAppearance(badge: LabelBadge): Record<string, unknown> {
    const declared = BadgeStyleManager.getBadgeStyle(badge) ?? {};
    const kept: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(declared)) {
        // The badge table also carries the renderer's own private bookkeeping -- `_smartSizing`,
        // `_paddingRatio` -- which is not part of the label schema and is applied by the renderer
        // itself. Only what the schema holds may be written into a style.
        if (RICH_TEXT_FIELDS.has(key) && value !== undefined) {
            kept[key] = value;
        }
    }

    return kept;
}

/**
 * Turn the label vocabulary into the rich-text block the label renderer reads.
 *
 * THE TWO SHAPES DISAGREE AND THE TRANSLATION LIVES HERE, once. {@link LabelStyle} is the closed
 * vocabulary a layer writes, named for what a reader sees, and `RichTextStyle` is the schema the
 * renderer has drawn from since before there were channels, named for what the canvas code does.
 * Mapping them in one place is what keeps the channel table honest: a channel that says it paints
 * a label really does, in every field the vocabulary publishes.
 *
 * THREE FIELDS ARE NOT A PLAIN RENAME. A weight is stringified, because the renderer takes the
 * CSS spelling and a reader may write the number. An outline COLOR switches the outline on,
 * because a color is the thing a reader points at and `textOutline: false` with a color beside
 * it draws nothing. And the gradient colors are copied, because the list a layer holds is
 * frozen and the renderer's schema parses a mutable one.
 * @param style - The label style a layer painted.
 * @returns The rich-text fields it corresponds to.
 */
function richTextOf(style: LabelStyle): Record<string, unknown> {
    const text: Record<string, unknown> = {};
    const keys: Readonly<Record<string, string | undefined>> = RICH_TEXT_KEYS;

    for (const [field, value] of Object.entries(style)) {
        const key = keys[field];

        if (key !== undefined && value !== undefined) {
            text[key] = value;
        }
    }

    if (style.weight !== undefined) {
        text.fontWeight = String(style.weight);
    }

    if (style.italic !== undefined) {
        text.fontStyle = style.italic ? "italic" : "normal";
    }

    if (style.outline !== undefined) {
        // a width of 0 says no outline: a canvas ignores a line width of 0 and would stroke at its last width
        text.textOutline = style.outlineWidth !== 0;
        text.textOutlineColor = style.outline;
    }

    if (style.gradientColors !== undefined) {
        text.backgroundGradientColors = [...style.gradientColors];
    }

    if (style.badge !== undefined) {
        // UNDER the layer's own writes, never over them: a layer that asks for a notification
        // badge in green gets a green one.
        for (const [key, value] of Object.entries(badgeAppearance(style.badge))) {
            text[key] ??= value;
        }
    }

    return text;
}

/**
 * Write one painted channel into the style being built.
 *
 * DERIVED FROM THE CHANNEL TABLE, never from a list written out here. Every channel declares
 * where its value lands in a parsed style, so a channel added to the table lands in the right
 * place without this file being edited -- which is the same reason the element's own base layers
 * are read out of the defaults rather than restated.
 * @param bag - The style being built.
 * @param channel - The channel the pass painted.
 * @param value - What it painted.
 * @param plainText - Whether words it painted are drawn as plain text, never as label markup.
 */
function writeChannel(bag: Record<string, unknown>, channel: Channel, value: unknown, plainText: boolean): void {
    const descriptor = CHANNEL_DESCRIPTORS[channel];

    // A label list is written once every other channel is in: see {@link writeLabelEntries}.
    if (!descriptor.renderable || descriptor.accepts === "labelEntries") {
        return;
    }

    const labelField = labelFieldOf(channel);
    if (labelField !== undefined) {
        // A label field normally reaches the painter already merged into its label style by the
        // repaint; written on its own, it lands where that label style would put it.
        writeChannel(bag, labelField.into, labelPatchOf(labelField.field, value), plainText);

        return;
    }

    if (descriptor.accepts === "labelStyle") {
        // FIELD BY FIELD, never the block. `stylePath` is the whole label here, and writing the
        // block would clobber whatever the `node.label` channel put in `label.text`. The one leaf
        // both channels write is `enabled`, and which of them wins is settled by the order
        // {@link inWriteOrder} hands them over in rather than by which key the resolver happened
        // to fill first.
        for (const [field, setting] of Object.entries(richTextOf(value as LabelStyle))) {
            setAtPath(bag, `${descriptor.stylePath}.${field}`, setting);
        }

        return;
    }

    const color = asColorValue(value);

    // An effect written off draws nothing: its color is left unwritten, so the renderer has
    // nothing to switch it on with, whatever a layer beneath wrote.
    if (color?.hex === EFFECT_OFF) {
        return;
    }

    setAtPath(bag, descriptor.stylePath, color === null ? value : color.hex);

    // An edge's bends are text with no block to switch on: only words (`*.text`) are, and an edge label's table
    // (`label.table`), which is drawn in place of the words.
    if (
        descriptor.accepts === "text" &&
        (descriptor.stylePath.endsWith(".text") || descriptor.stylePath === "label.table")
    ) {
        // A label, a tooltip or an arrow caption is drawn only when it is switched on, and a
        // layer that wrote the words has switched it on. Without this the text is resolved,
        // kept, and never drawn. A label style that says `enabled: false` overrides this,
        // because it is written after.
        //
        // THE FLAG IS THE WORDS' OWN SIBLING, not the first segment of the path. Every text
        // channel published before the arrow captions landed its words two segments deep --
        // `label.text`, `tooltip.text` -- so the first segment and the leaf's parent were the
        // same block and the difference never showed. A caption's words are three deep,
        // `arrowHead.text.text`, and the first segment would switch on `arrowHead.enabled`,
        // which is not a field of an arrow style at all: the caption would be resolved, kept and
        // never drawn, and nothing would have said so.
        setAtPath(bag, `${blockOf(descriptor.stylePath)}.enabled`, true);

        // Words a note supplied are the note's characters, never markup (design/notes 6.3).
        if (plainText) {
            setAtPath(bag, `${blockOf(descriptor.stylePath)}.plainText`, true);
        }
    }
}

/** One further label a node or an edge draws (`node.labels`), as the renderer reads it: its id and its rich-text block. */
export interface DrawnLabel {
    /** The label's id in its list. */
    readonly id: string;
    /** The resolved rich-text block it is drawn from, as `style.label` is. */
    readonly block: NonNullable<NodeStyleConfig["label"]>;
}

/**
 * The tooltip a node or edge should hold after a paint, when it differs from the one it holds. The result is CLONED:
 * the resolved block belongs to a paint the painter rebuilds on every call, and holding the reference would make
 * the next comparison pass whenever somebody else writes through it.
 * @param block - The resolved `tooltip` block.
 * @param held - The tooltip block held now.
 * @returns The block to hold (undefined when none draws), or null when the held one still stands.
 */
export function changedTooltip<T extends Pick<RichTextStyleType, "enabled" | "fontSize">>(
    block: T | undefined,
    held: T | undefined,
): { wanted: T | undefined } | null {
    const wanted = drawnText(block);
    return isEqual(wanted, held) ? null : { wanted: wanted === undefined ? undefined : cloneDeep(wanted) };
}

/**
 * The further labels (`node.labels`, `edge.labels`) a resolved style draws: the blocks resolved into
 * `style.labels` that have words to draw.
 * @param style - The resolved node or edge style.
 * @returns The drawn labels, in order.
 */
export function drawnLabelsOf(style: object): readonly DrawnLabel[] {
    const wanted = (style as { labels?: readonly DrawnLabel[] }).labels ?? [];
    return wanted.filter(({ block }) => drawnText(block) !== undefined);
}

/**
 * A key for the further labels drawn, which changes only when what they draw changes.
 * @param drawn - The drawn labels ({@link drawnLabelsOf}).
 * @param textOf - How the node or edge turns a block into its words.
 * @returns The key, or undefined when there are none.
 */
export function drawnLabelsKey(
    drawn: readonly DrawnLabel[],
    textOf: (block: DrawnLabel["block"]) => unknown,
): string | undefined {
    return drawn.length === 0 ? undefined : JSON.stringify(drawn.map(({ id, block }) => [id, textOf(block), block]));
}

/**
 * Write a label list (`node.labels`, `edge.labels`) into the style being built, once every other
 * channel is in: the entry with id {@link MAIN_LABEL_ID} restyles (or with `off` hides) the label
 * `style.label` draws, and every other drawn entry becomes a block of `style.labels`, the label's
 * block as the layers wrote it (the base style of every entry) with the entry's own fields over
 * it, filled with the label defaults. An entry that names a look other than the label's starts from its own
 * look: the fields the label's look set are left out of its block, so a Text label beside a Card is plain.
 * @param bag - The style being built.
 * @param entries - The resolved list, or undefined.
 * @param base - The label defaults.
 * @param mainStyle - The label style the layers painted the label, or undefined.
 */
function writeLabelEntries(bag: Record<string, unknown>, entries: unknown, base: unknown, mainStyle: unknown): void {
    if (!Array.isArray(entries)) {
        return;
    }

    const own: Record<string, unknown> = { ...(bag.label as Record<string, unknown> | undefined) };
    const main = (entries as readonly LabelEntry[]).find((entry) => entry.id === MAIN_LABEL_ID);
    if (main?.off === true) {
        setAtPath(bag, "label.enabled", false);
    } else if (main !== undefined) {
        for (const [field, setting] of Object.entries(richTextOf(main.style ?? {}))) {
            setAtPath(bag, `label.${field}`, setting);
        }

        if (main.text !== undefined) {
            setAtPath(bag, "label.text", main.text);
            setAtPath(bag, "label.enabled", true);
        }
    }

    const { drawn } = drawnLabelEntries(entries);
    if (drawn.length === 0) {
        return;
    }

    bag.labels = drawn.map((entry): DrawnLabel => {
        const fields = richTextOf(entry.style ?? {});
        const block: Record<string, unknown> = {
            ...ownUnder(own, mainStyle, entry.style?.look),
            ...fields,
            ...(entry.text === undefined ? {} : { text: entry.text }),
            // Drawn unless a style beneath or its own switches labels off.
            enabled: fields.enabled ?? own.enabled ?? true,
        };
        return { id: entry.id, block: fillDefaults(block, base) as DrawnLabel["block"] };
    });
}

/**
 * The label's block as a further label starts from it: without the fields the label's look set, when the
 * further label names another look.
 * @param own - The label's block.
 * @param mainStyle - The label style the layers painted the label, or undefined.
 * @param look - The look the further label names, or undefined.
 * @returns The block the further label's fields go over.
 */
function ownUnder(
    own: Readonly<Record<string, unknown>>,
    mainStyle: unknown,
    look: string | undefined,
): Record<string, unknown> {
    const mainLook = typeof mainStyle === "object" && mainStyle !== null ? (mainStyle as LabelStyle).look : undefined;
    const from = mainLook === undefined ? undefined : labelLook(mainLook);
    if (look === undefined || from === undefined || look === from.id) {
        return { ...own };
    }

    const left: Record<string, unknown> = { ...own };
    // ponytail: matched by value, as leavingLook is: a field a layer set at exactly the look's value goes too.
    for (const [field, value] of Object.entries(richTextOf(from.style))) {
        if (left[field] === value) {
            Reflect.deleteProperty(left, field);
        }
    }

    return left;
}

/**
 * The order a pass's resolved channels are written to one style in.
 *
 * ONLY ONE PAIR OF CHANNELS OVERLAPS, and it overlaps on purpose. `node.label` writes the words
 * and switches the label on; `node.labelStyle` can switch it back off while leaving the words
 * where they are, which is how a layer hides labels on part of a graph without taking the text
 * away from the layers beneath it. Both land on `label.enabled`, so one of them has to be last.
 *
 * WITHOUT THIS IT WAS WHICHEVER THE RESOLVER FILLED FIRST -- the insertion order of a plain
 * object built by the repaint -- so the same two layers could switch a label off or leave it on
 * depending on the order they happened to be added in. Sorting here costs one pass over at most
 * a couple of dozen entries and makes the answer the same every time.
 * @param resolved - Everything the stack painted this element.
 * @returns The same entries, with the label styles last.
 */
function inWriteOrder(resolved: ResolvedStyle): [string, unknown][] {
    return Object.entries(resolved).sort(([left], [right]) => writeRank(left) - writeRank(right));
}

/** Where each label style's block sits, such as `label` and `arrowHead.text`. */
const LABEL_STYLE_BLOCKS = Object.values(CHANNEL_DESCRIPTORS)
    .filter((descriptor) => descriptor.accepts === "labelStyle")
    .map((descriptor) => `${descriptor.stylePath}.`);

/**
 * When one channel is written among the others: words first, then the label styles, then the
 * single looks inside a label block (`node.labelSize`, `node.labelColor`, ...). A bound size is
 * the more specific statement, so it wins over a size a label style names in the same stack.
 * @param name - The channel.
 * @returns 0, 1 or 2.
 */
function writeRank(name: string): number {
    const descriptor = CHANNEL_DESCRIPTORS[name as Channel] as ChannelDescriptor | undefined;

    if (descriptor === undefined || descriptor.accepts === "text") {
        return 0;
    }

    if (descriptor.accepts === "labelStyle") {
        return 1;
    }

    return LABEL_STYLE_BLOCKS.some((block) => descriptor.stylePath.startsWith(block)) ? 2 : 0;
}

/** A node's `texture.color`. */
type Fill = NonNullable<NodeStyleConfig["texture"]>["color"];

/**
 * The neutral solid a node's material is painted so that its instance color shows.
 * @param opacity - The node's opacity, when it has one.
 * @returns The `texture.color` value.
 */
function neutralFill(opacity: number | undefined): Fill {
    return opacity === undefined ? NEUTRAL_HEX : { colorType: "solid", value: NEUTRAL_HEX, opacity };
}

/**
 * A gradient fill through `node.gradientColors`, or else from the node's color into
 * `node.gradientColor`, placed by `node.gradientStops`; linear, running the way
 * `node.gradientDirection` says (0, left to right, when it is unset), or radial out from
 * `node.gradientCenterX` / `node.gradientCenterY` (the middle, when unset) to `node.gradientRadius`. With one color it is one stop, which `NodeMesh` paints flat.
 * @param from - The node's color, where the ramp starts when no color list is painted.
 * @param gradient - The gradient channels, as painted.
 * @param opacity - The node's opacity, when it has one.
 * @returns The `texture.color` value.
 */
function gradientFill(from: string, gradient: FillChannels, opacity: number | undefined): Fill {
    const listed = gradientColorList(gradient.colors);
    const own = gradient.to === undefined ? [from] : [from, gradient.to];
    const colors = listed.length > 0 ? listed : own;
    const stops = gradientStopList(gradient.stops, colors.length)?.map((t) => Math.min(1, Math.max(0, t)));
    const rest = {
        colors,
        ...(stops === undefined ? {} : { stops }),
        ...(opacity === undefined ? {} : { opacity }),
    };

    const circle = {
        ...(gradient.centerX === undefined ? {} : { centerX: gradient.centerX }),
        ...(gradient.centerY === undefined ? {} : { centerY: gradient.centerY }),
        ...(gradient.radius === undefined ? {} : { radius: gradient.radius }),
    };
    return gradient.kind === "radial"
        ? { colorType: "radial-gradient", ...rest, ...circle }
        : { colorType: "gradient", direction: gradient.direction ?? 0, ...rest };
}

/** The channels a node's fill is drawn from, read beside the style rather than into it. */
interface FillChannels {
    /** `node.color`: the instance color, or where a gradient starts. */
    color?: ColorValue | null;
    /** `node.opacity`. */
    opacity?: number;
    /** `node.gradientColor`: where a gradient ends. */
    to?: string;
    /** `node.gradientDirection`: which way it runs. */
    direction?: number;
    /** `node.gradientColors`: every color it runs through, in place of the two above. */
    colors?: string;
    /** `node.gradientStops`: where each color sits. */
    stops?: string;
    /** `node.gradientKind`: linear or radial. */
    kind?: string;
    /** `node.gradientCenterX`: where a radial gradient's middle is across the node. */
    centerX?: number;
    /** `node.gradientCenterY`: where a radial gradient's middle is down the node. */
    centerY?: number;
    /** `node.gradientRadius`: how far a radial gradient reaches. */
    radius?: number;
}

/** How each fill channel is read into {@link FillChannels}; every other channel is written into the style. */
const FILL_READERS: Partial<Record<Channel, (fill: FillChannels, value: unknown) => void>> = {
    "node.color": (fill, value) => {
        fill.color = asColorValue(value);
    },
    "node.opacity": (fill, value) => {
        fill.opacity = typeof value === "number" ? value : undefined;
    },
    "node.gradientColor": (fill, value) => {
        fill.to = asColorValue(value)?.hex.slice(0, 7).toUpperCase();
    },
    "node.gradientDirection": (fill, value) => {
        fill.direction = typeof value === "number" ? value : undefined;
    },
    "node.gradientColors": (fill, value) => {
        fill.colors = typeof value === "string" ? value : undefined;
    },
    "node.gradientStops": (fill, value) => {
        fill.stops = typeof value === "string" ? value : undefined;
    },
    "node.gradientKind": (fill, value) => {
        fill.kind = typeof value === "string" ? value : undefined;
    },
    "node.gradientCenterX": (fill, value) => {
        fill.centerX = typeof value === "number" ? value : undefined;
    },
    "node.gradientCenterY": (fill, value) => {
        fill.centerY = typeof value === "number" ? value : undefined;
    },
    "node.gradientRadius": (fill, value) => {
        fill.radius = typeof value === "number" ? value : undefined;
    },
};

/**
 * Build one node's paint from the channels the pass resolved for it.
 * @param resolved - Everything the stack painted this node.
 * @param meshKey - The key the interner gave this node's geometry.
 * @param plainText - Whether a text channel's words are drawn as plain text.
 * @param dark - Whether the color scheme is dark, so a label no layer colored is drawn light.
 * @returns The paint.
 */
function nodePaintOf(
    resolved: ResolvedStyle,
    meshKey: number,
    plainText: (channel: Channel) => boolean,
    dark = false,
): NodePaint {
    const bag: Record<string, unknown> = {};
    const fill: FillChannels = {};

    // A tooltip is drawn on hover only, so it is no part of the row's look: StylePainter.nodeTooltip
    // answers it for the one node it is shown on (issue #11206).
    const drawn = inWriteOrder(resolved).filter(([name]) => !NODE_TOOLTIP_CHANNELS.has(name as Channel));
    for (const [name, value] of drawn) {
        const channel = name as Channel;
        const read = FILL_READERS[channel];

        if (read === undefined) {
            writeChannel(bag, channel, value, plainText(channel));
        } else {
            read(fill, value);
        }
    }

    writeLabelEntries(bag, resolved["node.labels"], NODE_BASE.label, resolved["node.labelStyle"]);

    const painted = fill.color ?? null;
    // NO LAYER PAINTS A COLOR: THE ELEMENT'S OWN DEFAULT, never "leave the instance as it was".
    // The color lives in the instance buffer, and a null here used to skip the write, so a node
    // whose color layer was removed kept the removed color on screen while every read of its
    // style said nothing painted one.
    const color: Rgba | null =
        painted === null ? bootstrapNodePaint().color : { r: painted.r, g: painted.g, b: painted.b, a: painted.a };
    const hex = painted === null ? NEUTRAL_HEX : painted.hex.slice(0, 7).toUpperCase();

    // AN ALPHA IN THE COLOR IS OPACITY, multiplied with `node.opacity` (issue #2071). The instance
    // buffer cannot carry it (see Node.applyInstanceColor), so it goes where opacity goes. An
    // opaque color leaves the opacity, and so the mesh key, exactly as it was.
    const opacity = color !== null && color.a < 1 ? (fill.opacity ?? 1) * color.a : fill.opacity;

    // The material is built neutral so that what shows is the instance's own color. Opacity goes
    // in, because Babylon keeps `visibility` on the SOURCE mesh rather than on an instance -- so
    // an opacity encoding still mints one source mesh per distinct opacity, and the key below says
    // so. Moving it takes a per-instance alpha buffer in `NodeMesh`, which a color does not.
    //
    // A GRADIENT FILL IS THE EXCEPTION. It is a texture in the source mesh's material, so a node
    // filled with one is drawn from a source mesh of its own (both gradient channels are `mesh`
    // channels) and its instance color is not drawn: `node.color` is where the ramp starts. That
    // is an `instance` channel the interner keys nothing by, so the start goes into the key here,
    // as the opacity does.
    const filled =
        fill.to !== undefined ||
        fill.direction !== undefined ||
        fill.colors !== undefined ||
        fill.stops !== undefined ||
        fill.kind !== undefined;
    setAtPath(bag, "texture.color", filled ? gradientFill(hex, fill, opacity) : neutralFill(opacity));
    const key = [`s${String(meshKey)}`];
    if (opacity !== undefined) {
        key.push(`o${String(opacity)}`);
    }

    if (filled) {
        key.push(`g${hex}`);
    }

    const labelStyle = resolved["node.labelStyle"] as { location?: unknown } | undefined;
    const placed = resolved["node.labelLocation"] !== undefined || labelStyle?.location !== undefined;
    return {
        meshKey: key.join(""),
        style: chartInPlace(
            resolveRelativeExtents(fillDefaults(bag, darkLabel(bag, dark) ? NODE_BASE_DARK : NODE_BASE)),
        ),
        color: filled ? null : color,
        ...(placed ? { labelPlaced: true as const } : {}),
    };
}

/**
 * A style whose `shape.relativeExtents` is on, with its width, height and depth multiplied by its
 * size, so everything that draws or measures the node reads one absolute extent per axis. The
 * flag is kept as a record of what was asked; nothing downstream reads it.
 * @param style - The node's style.
 * @returns The same style, or a copy with absolute extents.
 */
function resolveRelativeExtents(style: NodeStyleConfig): NodeStyleConfig {
    if (style.shape?.relativeExtents !== true) {
        return style;
    }

    const shape = { ...style.shape };
    const size = shape.size ?? 1;
    for (const axis of ["width", "height", "depth"] as const) {
        const value = shape[axis];
        if (value !== undefined) {
            shape[axis] = value * size;
        }
    }

    return { ...style, shape };
}

/**
 * A style whose chart is drawn in place of its shape (`chart.place` "replace"), with the shape made the chart's box:
 * a rectangle `chart.width` / `chart.height` (or `chart.size`) times the node's width and height, and the chart
 * drawn across all of it at the center. Everything that draws or measures the node (its fill, border, halo, plates,
 * shadow, edge ends, picking) then follows the chart, from one place.
 * @param style - The node's style, with absolute extents.
 * @returns The same style, or a copy whose shape is the chart's box.
 */
function chartInPlace(style: NodeStyleConfig): NodeStyleConfig {
    const { chart } = style;
    // a chart that draws nothing (no values or no colors, as chartPieces reads them) leaves the shape alone
    if (chart?.place !== "replace" || (chart.values ?? "").trim() === "" || (chart.colors ?? "").trim() === "") {
        return style;
    }

    const shape = style.shape ?? {};
    const size = shape.size ?? 1;
    const k = chart.size ?? 1;
    return {
        ...style,
        shape: {
            ...shape,
            type: "rectangle",
            width: (chart.width ?? k) * (shape.width ?? size),
            height: (chart.height ?? k) * (shape.height ?? size),
        },
        chart: { ...chart, size: undefined, width: 1, height: 1, offsetX: undefined, offsetY: undefined },
    };
}

/** The smallest node size and edge width drawn: the project setting `minMarkSize`. */
export interface MarkMinimums {
    /** In `node.size` units; absent or 0, nodes are drawn as painted. */
    readonly node?: number;
    /** In `edge.width` units; absent or 0, edges are drawn as painted. */
    readonly edge?: number;
}

/** The node size drawn when no layer paints one. */
const NODE_SIZE = NODE_BASE.shape?.size ?? 1;

/** The edge width drawn when no layer paints one. */
const EDGE_WIDTH = EDGE_BASE.line?.width ?? EDGE_CONSTANTS.DEFAULT_LINE_WIDTH;

/** Marks a resolved style {@link floored} raised, so its paint is keyed apart from the unraised one. */
const FLOORED = new WeakSet<ResolvedStyle>();

/**
 * A resolved style with its size raised to the minimum, or the same style when it is drawn at
 * least that large (always, with no minimum). The style is the paint's, never the stack's: what
 * the layers wrote, and every reading of it, is untouched.
 * @param resolved - Everything the stack painted the element.
 * @param channel - The size channel: `node.size` or `edge.width`.
 * @param minimum - The smallest size drawn, 0 for none.
 * @param fallback - The size drawn when no layer paints one.
 * @returns The style to paint from.
 */
function floored(resolved: ResolvedStyle, channel: Channel, minimum: number, fallback: number): ResolvedStyle {
    if (minimum <= 0) {
        return resolved;
    }

    const value = resolved[channel];
    if ((typeof value === "number" ? value : fallback) >= minimum) {
        return resolved;
    }

    const raised: ResolvedStyle = { ...resolved, [channel]: minimum };
    FLOORED.add(raised);
    return raised;
}

/**
 * A paint whose size was raised, keyed apart from one drawn at the same mesh key unraised: the
 * interned key follows what the layers wrote, and the renderer caches a source mesh by this key.
 * @param paint - The paint.
 * @param resolved - The style it was built from.
 * @param minimum - The size it was raised to, when it was.
 * @returns The paint, or a copy with the raised size in its key.
 */
function keyedByFloor<T extends NodePaint | EdgePaint>(paint: T, resolved: ResolvedStyle, minimum: number): T {
    const floor = FLOORED.has(resolved) ? `|min${String(minimum)}` : "";
    const coarse = COARSE.has(resolved) ? "|low" : "";
    if (floor === "" && coarse === "") {
        return paint;
    }

    return { ...paint, meshKey: `${paint.meshKey}${floor}${coarse}` };
}

/** Marks a resolved style {@link coarsened} gave low detail, so its paint is keyed apart. */
const COARSE = new WeakSet<ResolvedStyle>();

/**
 * A node's resolved style drawn at low detail on a large graph (`Limits.fullDetailTriangleBudget`):
 * a node no layer gives a `node.meshDetail` is drawn `"low"`. A layer that sets one, `"full"`
 * included, keeps it, which is how a consumer keeps full detail on a large graph.
 * @param resolved - Everything the stack painted the node, after {@link floored}.
 * @param large - Whether the graph's nodes at full detail would pass the triangle budget.
 * @returns The style to paint from.
 */
function coarsened(resolved: ResolvedStyle, large: boolean): ResolvedStyle {
    if (!large || resolved["node.meshDetail"] !== undefined) {
        return resolved;
    }

    const low: ResolvedStyle = { ...resolved, "node.meshDetail": "low" };
    COARSE.add(low);
    if (FLOORED.has(resolved)) {
        FLOORED.add(low);
    }

    return low;
}

/**
 * Build one edge's paint from the channels the pass resolved for it.
 * @param resolved - Everything the stack painted this edge.
 * @param meshKey - The key the interner gave this edge's geometry.
 * @param plainText - Whether a text channel's words are drawn as plain text.
 * @param directed - Whether the graph is directed, which is what gives an edge a head no layer chose.
 * @param dark - Whether the color scheme is dark, so a label no layer colored is drawn light.
 * @returns The paint.
 */
function edgePaintOf(
    resolved: ResolvedStyle,
    meshKey: number,
    plainText: (channel: Channel) => boolean,
    directed: boolean,
    dark = false,
): EdgePaint {
    const bag: Record<string, unknown> = {};

    for (const [name, value] of inWriteOrder(resolved)) {
        writeChannel(bag, name as Channel, value, plainText(name as Channel));
    }

    writeLabelEntries(bag, resolved["edge.labels"], EDGE_BASE.label, resolved["edge.labelStyle"]);

    const headed = edgeHeaded(resolved, directed);
    const bases = darkLabel(bag, dark) ? EDGE_BASES_DARK : EDGE_BASES;
    const base = headed ? bases.directed : bases.undirected;

    return {
        meshKey: edgeIdentity(resolved, meshKey, directed),
        style: foldEdgeAlpha(spellEdgeColours(fillDefaults(bag, base))),
    };
}

/**
 * Whether an edge draws the head a directed graph gives one no layer chose. A reader's own head
 * type wins in either direction.
 * @param resolved - Everything the stack painted this edge.
 * @param directed - Whether the graph is directed.
 * @returns True when the default head is drawn.
 */
function edgeHeaded(resolved: ResolvedStyle, directed: boolean): boolean {
    return directed && resolved["edge.arrowHead"] === undefined;
}

/**
 * The key an edge's paint is drawn from: its interned mesh key, with the color and the opacity
 * folded back in.
 *
 * See EdgePaint: the edge renderer has no per-instance state, so the two channels the interner
 * left out of the key have to go back into the renderer's own. Read in a fixed order rather than
 * as the columns happen to be met, or two edges painted alike would key two meshes whenever their
 * columns were filled in a different order. The default head is in the key, so a graph whose
 * direction changed rebuilds its caps rather than adopting the old key.
 * @param resolved - Everything the stack painted this edge.
 * @param meshKey - The key the interner gave this edge's geometry.
 * @param directed - Whether the graph is directed.
 * @returns The key.
 */
function edgeIdentity(resolved: ResolvedStyle, meshKey: number, directed: boolean): string {
    const color = asColorValue(resolved["edge.color"]);
    const opacity = resolved["edge.opacity"];
    const head = edgeHeaded(resolved, directed) ? "|>" : "";

    return `s${String(meshKey)}|${color?.hex ?? ""}|${opacity === undefined ? "" : String(opacity)}${head}`;
}

/**
 * The instance color of a node no gradient fills, as {@link nodePaintOf} writes it.
 * @param resolved - Everything the stack painted this node.
 * @returns The color, or the element's own default when no layer painted one.
 */
function rowColor(resolved: ResolvedStyle): Rgba | null {
    const painted = asColorValue(resolved["node.color"]);
    return painted === null ? bootstrapNodePaint().color : { r: painted.r, g: painted.g, b: painted.b, a: painted.a };
}

/** How many colors one look keeps a shared paint for; rows of further colors each get their own. */
const ROW_COLOR_LIMIT = 1024;

/**
 * The paint of a row of a known look whose instance color is its own, shared with every row of the
 * look painted the same color: rows hold it (`ColumnRow.paint`), so a paint and a color object per
 * row was 52 MB at a million rows (G11).
 * @param look - The look's shared paint, and its paints by color.
 * @param look.paint - The paint the look was first made with.
 * @param look.byHex - Its paints by color, filled here.
 * @param resolved - Everything the stack painted this node.
 * @returns The paint.
 */
function sharedColorPaint(
    look: { readonly paint: NodePaint; readonly byHex: Map<string, NodePaint> },
    resolved: ResolvedStyle,
): NodePaint {
    const painted = asColorValue(resolved["node.color"]);
    const hex = painted?.hex ?? "";
    const known = look.byHex.get(hex);
    // The alpha is in the look's identity, but a paint is only shared when it matches.
    if (known !== undefined && known.color?.a === (painted?.a ?? known.color?.a)) {
        return known;
    }

    const made = { meshKey: look.paint.meshKey, style: look.paint.style, color: rowColor(resolved) };
    if (look.byHex.size < ROW_COLOR_LIMIT) {
        look.byHex.set(hex, made);
    }

    return made;
}

/**
 * A channel's plain value as part of a shared paint's identity, or null when it is not plain.
 *
 * A word, a number or a flag that every row of a layer carries alike (a tooltip layer's text over the whole graph)
 * paints every such row the same, so it goes in the identity. Before, any such channel made every row build its own
 * style, and each built `Node` and `Edge` deep-compared that style with the one it drew: with a tooltip layer on a
 * 10,000-node graph, hiding a layer took several 60 ms frames to reach a node a third of the way down (issue #10323).
 * @param channel - The channel.
 * @param value - Its resolved value.
 * @param plainText - Whether its words are drawn as plain text.
 * @returns The token, or null for a value that is an object.
 */
function plainToken(channel: string, value: unknown, plainText: boolean): string | null {
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
        return null;
    }

    return `|${channel}=${JSON.stringify(value)}${plainText ? "~" : ""}`;
}

/**
 * The look a node row shares with every row of the same mesh key, or null when its paint does not
 * follow from the key: every channel it carries keys its mesh, or is the color, the opacity, the
 * visible flag, whose values are in the identity. The color's alpha (an opacity) and, under a gradient, its hex (the ramp's start)
 * are folded into the mesh key by {@link nodePaintOf}, so they are in the identity too; the rest of
 * the color is only the instance's and is not.
 * Any other channel with a plain value ({@link plainToken}) is in the identity as well.
 * @param resolved - Everything the stack painted this node.
 * @param meshKey - The key the interner gave this node's geometry.
 * @param plainText - Whether a text channel's words are drawn as plain text.
 * @param wordsApart - Whether the row's plain words are left out, written on the shared look per row ({@link wordsOf}).
 * @returns The identity, or null when two rows with the same key may be painted differently.
 */
function nodeIdentity(
    resolved: ResolvedStyle,
    meshKey: number,
    plainText: (channel: Channel) => boolean,
    wordsApart = false,
): string | null {
    let gradient = false;
    let words = "";
    for (const name in resolved) {
        const channel = name as Channel;
        if (NODE_TOOLTIP_CHANNELS.has(channel)) {
            // not in the paint at all (see nodePaintOf): a tooltip on every row built and compared a style per row
            continue;
        }

        if (channelRole(channel) === "mesh") {
            gradient ||= channel.startsWith("node.gradient");
        } else if (channel !== "node.color" && channel !== "node.opacity" && channel !== "node.visible") {
            const token = plainToken(
                channel,
                identityValue(channel, resolved[channel], wordsApart),
                plainText(channel),
            );
            if (token === null) {
                return null;
            }

            words += token;
        }
    }

    const color = asColorValue(resolved["node.color"]);
    const alpha = color !== null && color.a < 1 ? String(color.a) : "";
    const hex = gradient ? (color?.hex ?? "") : "";
    return `s${String(meshKey)}|${String(resolved["node.opacity"])}|${String(resolved["node.visible"])}|${alpha}|${hex}${words}`;
}

/**
 * Whether two resolved styles carry the same channels with the same values, by reference.
 * @param a - One style.
 * @param b - The other.
 * @param anyColor - Whether the node color only has to be there in both or neither, whatever its value.
 * @returns True when they are the same.
 */
function sameStyle(a: ResolvedStyle, b: ResolvedStyle, anyColor = false): boolean {
    const left = a as Record<string, unknown>;
    const right = b as Record<string, unknown>;
    let count = 0;
    for (const channel in right) {
        if (anyColor && channel === "node.color" ? left[channel] === undefined : left[channel] !== right[channel]) {
            return false;
        }

        count++;
    }

    // Every channel of `b` is in `a` with its value (no channel is held as undefined), so equal counts mean
    // the same channels.
    for (const channel in left) {
        if (left[channel] !== undefined) {
            count--;
        }
    }

    return count === 0;
}

/** A node look and its paints by color; see {@link StylePainter.rowPaint}. */
interface NodeLook {
    readonly mesh: ResolvedStyle | undefined;
    readonly paint: NodePaint;
    readonly byHex: Map<string, NodePaint>;
}

/**
 * A row's paint of a known look: the look's own, or under a color of the row's own, the one shared by its color.
 * @param look - The look.
 * @param resolved - Everything the stack painted the row.
 * @returns The paint.
 */
function lookPaint(look: NodeLook, resolved: ResolvedStyle): NodePaint {
    return look.paint.color === null ? look.paint : sharedColorPaint(look, resolved);
}

/**
 * Whether a node row's look follows from its style's values alone, read by reference: every channel it carries keys
 * its mesh (no gradient, whose start color is in the look), or is the color, the opacity, the visible flag or a
 * tooltip. A word or other plain channel is in the look with whether its row draws it as plain text, which the
 * values do not say ({@link nodeIdentity}).
 * @param resolved - Everything the stack painted the row.
 * @returns True when two rows with the same mesh key and the same values (the color but for its alpha) share a look.
 */
function lookFollowsFromValues(resolved: ResolvedStyle): boolean {
    for (const name in resolved) {
        const channel = name as Channel;
        if (channelRole(channel) === "mesh") {
            if (channel.startsWith("node.gradient")) {
                return false;
            }
        } else if (
            !NODE_TOOLTIP_CHANNELS.has(channel) &&
            channel !== "node.color" &&
            channel !== "node.opacity" &&
            channel !== "node.visible"
        ) {
            return false;
        }
    }

    return true;
}

/**
 * Whether an edge's paint follows from its key alone: every channel it carries keys its mesh, or
 * is the color or the opacity the key folds back in, or the visible flag, which the shared paint's
 * identity adds ({@link StylePainter.edgePaint}). Content (a label, a bend) is per edge and not in
 * the key. A hidden edge shares its paint too: one style per hidden edge made showing a layer
 * again compare every edge's whole style with the shown one (issue #10748).
 * Any other channel with a plain value ({@link plainToken}) joins the identity, which this returns the part of.
 * @param resolved - Everything the stack painted this edge.
 * @param plainText - Whether a text channel's words are drawn as plain text.
 * @returns The plain channels' part of the identity ("" for none), or null when two edges with the same key may be
 *     painted differently.
 */
function paintedByKeyAlone(resolved: ResolvedStyle, plainText: (channel: Channel) => boolean): string | null {
    let words = "";
    for (const channel in resolved) {
        if (
            channel !== "edge.color" &&
            channel !== "edge.opacity" &&
            channel !== "edge.visible" &&
            channelRole(channel as Channel) !== "mesh"
        ) {
            const token = plainToken(channel, resolved[channel as Channel], plainText(channel as Channel));
            if (token === null) {
                return null;
            }

            words += token;
        }
    }

    return words;
}

/**
 * Move the alpha out of an edge's colors and into the opacity beside each one.
 *
 * ONE RULE FOR AN ALPHA IN A COLOR: it multiplies the opacity of the thing the color paints
 * (issue #2071). The edge renderers read a color as `#rrggbb` and nothing else -- handed
 * `#rrggbbaa` they drew black -- so the alpha is folded into `line.opacity`, `arrowHead.opacity`
 * and `arrowTail.opacity` here, once, and every renderer gets an opaque color and an opacity.
 *
 * A cap with no color of its own is drawn in its line's color, so it takes the line color's
 * alpha too. A cap that is not in the style is left out of it.
 * @param style - The filled-out style, its colors spelled as lowercase hex; edited in place.
 * @returns The same style.
 */
function foldEdgeAlpha(style: EdgeStyleConfig): EdgeStyleConfig {
    const line = toColorValue(typeof style.line?.color === "string" ? style.line.color : undefined);

    for (const end of ["arrowHead", "arrowTail"] as const) {
        const cap = style[end];
        const own = toColorValue(typeof cap?.color === "string" ? cap.color : undefined);
        const alpha = (own ?? line)?.a ?? 1;

        if (cap !== undefined && alpha < 1) {
            cap.opacity = (cap.opacity ?? 1) * alpha;

            if (own !== null) {
                cap.color = own.hex.slice(0, 7);
            }
        }
    }

    if (style.line !== undefined && line !== null && line.a < 1) {
        style.line.opacity = (style.line.opacity ?? 1) * line.a;
        style.line.color = line.hex.slice(0, 7);
    }

    return style;
}

/** The color fields of an edge style, each a hex string when set. */
const EDGE_COLOUR_PATHS = ["line.color", "arrowHead.color", "arrowTail.color"] as const;

/**
 * Spell every color of an edge style the way the engine spells a resolved one: lowercase hex.
 *
 * ONE SPELLING, WHOEVER WROTE THE COLOR. A color a layer resolved arrives as the engine's
 * lowercase hex; one nothing resolved is filled in from `defaultEdgeStyle`, whose gray the schema
 * parses to `#A9A9A9`. `Edge.paintFrom` decides whether a pass has to rebuild an edge by comparing
 * the pass's style with the one the edge was built from, and two spellings of one color read as
 * two styles -- which, between the bootstrap paint and the first pass, rebuilt every edge of every
 * load once, and Babylon's dispose costs the size of the scene (issue #388). So both the bootstrap
 * paint and every resolved paint go through this.
 * @param style - The filled-out style; edited in place and returned.
 * @returns The same style.
 */
function spellEdgeColours(style: EdgeStyleConfig): EdgeStyleConfig {
    for (const path of EDGE_COLOUR_PATHS) {
        const raw: unknown = get(style, path);
        const painted = toColorValue(typeof raw === "string" ? raw : undefined);

        if (painted !== null) {
            setAtPath(style, path, painted.hex);
        }
    }

    return style;
}

/** The rows an empty {@link PendingRows} has room for. */
const INITIAL_PENDING = 64;

/**
 * The rows waiting to be drawn, taken oldest first, each held once.
 *
 * A FLAG PER ROW AND A RING OF ROWS, NOT A SET. A load queues every edge it builds, and a Set of a
 * million rows spent about 0.2 s hashing and rehashing them (design/rendering/row-renderer.md,
 * stage G8). A row is a small dense index, so a byte per row says whether it waits and an array
 * of rows keeps the order a Set's insertion order kept: a row taken and added again goes to the
 * back. Exported for its test.
 */
export class PendingRows {
    private waiting = new Uint8Array(INITIAL_PENDING);
    private order = new Int32Array(INITIAL_PENDING);
    private head = 0;
    private tail = 0;

    /**
     * How many rows wait.
     * @returns The count.
     */
    get size(): number {
        return this.tail - this.head;
    }

    /**
     * Whether a row waits.
     * @param row - Its dense index.
     * @returns True when it was added and not yet taken.
     */
    has(row: number): boolean {
        return row < this.waiting.length && this.waiting[row] === 1;
    }

    /**
     * Queue a row at the back, unless it already waits.
     * @param row - Its dense index, at least 0.
     */
    add(row: number): void {
        if (this.has(row)) {
            return;
        }

        if (row >= this.waiting.length) {
            const grown = new Uint8Array(Math.max(row + 1, this.waiting.length * 2));
            grown.set(this.waiting);
            this.waiting = grown;
        }

        if (this.tail === this.order.length) {
            this.makeRoom();
        }

        this.waiting[row] = 1;
        this.order[this.tail++] = row;
    }

    /** Drop every row. */
    clear(): void {
        this.waiting.fill(0);
        this.empty();
    }

    /**
     * Follow a freeze that renumbered the rows: each waiting row takes its new number, in the same
     * order, and a row the freeze dropped leaves the queue.
     * @param remap - Old row to new; a value past the new row count, or a row past the remap, drops it.
     * @param count - The new row count.
     */
    remap(remap: ArrayLike<number>, count: number): void {
        if (this.size === 0) {
            return;
        }

        const rows = Array.from(this.order.subarray(this.head, this.tail));
        this.clear();
        for (const row of rows) {
            const moved = row < remap.length ? remap[row] : count;
            if (moved < count) {
                this.add(moved);
            }
        }
    }

    /**
     * How many bytes the queue holds, waiting or not.
     * @returns The bytes of its two arrays.
     */
    get bytes(): number {
        return this.waiting.byteLength + this.order.byteLength;
    }

    /**
     * The rows {@link PendingRows.take} would take next, left in the queue.
     * @param limit - The most to look at.
     * @returns Up to `limit` rows, oldest first.
     */
    peek(limit: number): readonly number[] {
        return Array.from(this.order.subarray(this.head, this.head + Math.min(limit, this.size)));
    }

    /**
     * Move the waiting rows `rank` gives a finite rank to the front of the queue, lowest rank first, and keep the
     * rest in their order behind them.
     * @param rank - A row's rank; Infinity leaves it where it is among the rest.
     */
    promote(rank: (row: number) => number): void {
        const rows = this.order.subarray(this.head, this.tail);
        const picked: { row: number; rank: number }[] = [];
        const rest: number[] = [];
        for (const row of rows) {
            const r = rank(row);
            if (Number.isFinite(r)) {
                picked.push({ row, rank: r });
            } else {
                rest.push(row);
            }
        }
        if (picked.length === 0) {
            return;
        }
        picked.sort((a, b) => a.rank - b.rank);
        rows.set(picked.map((p) => p.row));
        rows.set(rest, picked.length);
    }

    /**
     * Take up to `limit` rows, oldest first.
     * @param limit - The most to take.
     * @returns The rows taken, which leave the queue.
     */
    take(limit: number): readonly number[] {
        if (this.size === 0) {
            return NOTHING;
        }

        const end = this.head + Math.min(limit, this.size);
        const taken = Array.from(this.order.subarray(this.head, end));

        for (const row of taken) {
            this.waiting[row] = 0;
        }

        this.head = end;

        if (this.head === this.tail) {
            this.empty();
        }

        return taken;
    }

    /**
     * Empty the queue, and let go of the ring a load grew to every row (8 MiB at 1M nodes and 1M
     * edges): once drained it would otherwise be kept, unused, for the life of the graph. The flag
     * per row is kept (a byte per row, all zero once drained): dropping it would make every later
     * repaint of a high row allocate and zero a flag array as long as that row number.
     */
    private empty(): void {
        if (this.order.length > INITIAL_PENDING) {
            this.order = new Int32Array(INITIAL_PENDING);
        }

        this.head = 0;
        this.tail = 0;
    }

    /** Slide the waiting rows to the front, and grow the ring when that frees too little. */
    private makeRoom(): void {
        const { size } = this;

        if (size * 2 > this.order.length) {
            const grown = new Int32Array(this.order.length * 2);
            grown.set(this.order.subarray(this.head, this.tail));
            this.order = grown;
        } else {
            this.order.copyWithin(0, this.head, this.tail);
        }

        this.head = 0;
        this.tail = size;
    }
}

/**
 * The paint a node or an edge is built from before the session has anything to say about it.
 *
 * WHY THIS EXISTS AT ALL. A Node is constructed, and only then does the store hand it the dense
 * row index the session's paint is addressed by -- so for the length of that gap there is no
 * index to ask the painter about, and a Node with no mesh is a Node that cannot be positioned,
 * picked or given an edge. The element's own defaults fill the gap, and the first repaint
 * replaces them.
 *
 * MODULE-LEVEL RATHER THAN A METHOD, because `GraphContext.getStylePainter` is optional: a
 * context built without a painter still has to be able to build a node, so the bootstrap cannot
 * be reached through one.
 *
 * NEUTRAL MATERIAL, COLOR BESIDE IT -- the same split {@link nodePaintOf} produces, and for the
 * same reason. A bootstrap built straight from `NodeStyle.parse(defaultNodeStyle)` would put the
 * color in the source mesh's material, which is a material the session's own neutral one can
 * never match, so the first repaint would rebuild every node's mesh rather than write one buffer
 * value per node.
 *
 * ITS KEY IS RESERVED AND MATCHES NOTHING THE SESSION MINTS. The interner's keys are `s0`, `s1`
 * and so on, one per style and never reused, and they are session-local: a bootstrap that
 * borrowed `s0` would be handed back out of the mesh cache for whatever style the session
 * happened to intern first, which is the bootstrap's geometry drawn under another style's name.
 * The cost of a distinct key is one rebuild per element on the first repaint, paid once at load;
 * the cost of a collision is a graph drawn at the wrong size with nothing to see it.
 *
 * ONE OBJECT, SHARED BY EVERY ELEMENT. An edge asks what it looks like on nearly every frame, so
 * an allocation here would be one per edge per frame; and a copy held per element would be a
 * copy of the whole style schema for every element in the graph. The style table these replace
 * shared its objects the same way, and nothing on the drawing path writes to a resolved style --
 * every reader takes values out of it and builds a mesh, a material or a label from them.
 */
const BOOTSTRAP_MESH_KEY = "graphty-bootstrap";

/** The one node paint every unpainted node is drawn from, built on first use. */
let bootstrapNode: NodePaint | null = null;

/** The same at low detail, for a node arriving in a graph whose nodes pass the triangle budget; built on first use. */
let bootstrapLowNode: NodePaint | null = null;

/** The one edge paint every unpainted edge is drawn from, built on first use. */
let bootstrapEdge: { readonly directed: EdgePaint; readonly undirected: EdgePaint } | null = null;

/**
 * The shader path part of a mesh key (`|shader:<path>:<id>`), or "" for a node drawn plainly.
 * @param meshKey - The key.
 * @returns The part.
 */
export function shaderPartOf(meshKey: string): string {
    const at = meshKey.indexOf("|shader:");
    return at === -1 ? "" : meshKey.slice(at);
}

/**
 * What a node looks like between its construction and the first repaint.
 *
 * Built on first use rather than at module load, because `defaultNodeStyle` is a mutable exported
 * object: a constant built when this module was first imported would freeze whatever it happened
 * to say then, which is the same reason the session builds its base layers per session.
 * @param low - Whether the node arrives in a graph drawn at low detail (`Limits.fullDetailTriangleBudget`): its
 *     first pass paints it `"low"` ({@link coarsened}), and a node built at full detail would be rebuilt by it.
 * @returns The element's own default node paint. The same object every call with the same `low`.
 */
export function bootstrapNodePaint(low = false): NodePaint {
    if (low) {
        if (bootstrapLowNode === null) {
            const full = bootstrapNodePaint();
            const style = cloneDeep(full.style);
            setAtPath(style, "shape.detail", "low");
            bootstrapLowNode = { meshKey: `${BOOTSTRAP_MESH_KEY}|low`, style, color: full.color };
        }

        return bootstrapLowNode;
    }

    if (bootstrapNode === null) {
        const style = cloneDeep(NODE_BASE);
        const painted = toColorValue(typeof style.texture?.color === "string" ? style.texture.color : undefined);

        setAtPath(style, "texture.color", NEUTRAL_HEX);

        bootstrapNode = {
            meshKey: BOOTSTRAP_MESH_KEY,
            style,
            color: painted === null ? null : { r: painted.r, g: painted.g, b: painted.b, a: painted.a },
        };
    }

    return bootstrapNode;
}

/**
 * What an edge looks like between its construction and the first repaint.
 *
 * The color stays IN the style here, because the edge renderer has no per-instance state to
 * carry one. See {@link EdgePaint}.
 * @param directed - Whether the graph is directed; the first pass draws a head only then, and the
 *     placeholder must match it or every edge is rebuilt once.
 * @returns The element's own default edge paint. The same object every call.
 */
export function bootstrapEdgePaint(directed = true): EdgePaint {
    if (bootstrapEdge === null) {
        // Spelled as a resolved paint is (see spellEdgeColours), so the first pass finds the
        // placeholder deep-equal to what it hands an untouched edge and rebuilds nothing.
        bootstrapEdge = {
            directed: { meshKey: BOOTSTRAP_MESH_KEY, style: spellEdgeColours(cloneDeep(EDGE_BASE_DIRECTED)) },
            undirected: { meshKey: BOOTSTRAP_MESH_KEY, style: spellEdgeColours(cloneDeep(EDGE_BASE)) },
        };
    }

    return directed ? bootstrapEdge.directed : bootstrapEdge.undirected;
}

/**
 * Who paints an element, and what they paint it.
 *
 * THE SESSION'S STYLE STACK IS THE ONLY ONE. There used to be two -- the jmespath layers a 1.x
 * style template carried, and the session's compiled stack -- and this class held the rule that
 * decided which of them drew a graph, because an element painted by both is painted by whichever
 * one wrote last. The template is gone, so the question is gone with it: {@link StylePainter.owns}
 * now asks only whether a session is bound at all, which is false for the moment between a graph
 * being built and its first style pass and for a graph constructed with no session behind it.
 *
 * What fills that moment is {@link bootstrapNodePaint} and {@link bootstrapEdgePaint}: the
 * element's own defaults, in the shape a session pass produces, so the first pass writes a color
 * rather than rebuilding a graph.
 */
export class StylePainter {
    /**
     * Make a painter.
     * @param directed - Whether the edge on a snapshot row is directed now: the graph's direction,
     *     or the edge's own in a graph that mixes both. Asked once per edge painted, so it must be
     *     cheap; a painter with no graph behind it draws edges as directed.
     * @param minimums - The smallest node size and edge width drawn (the project setting
     *     `minMarkSize`), asked as often; absent, every mark is drawn as painted.
     * @param modelDefaults - A model's own settings, by what `node.model` names; asked once per
     *     node painted with a model.
     * @param largeGraph - Whether the graph's nodes at full detail would pass
     *     `Limits.fullDetailTriangleBudget`, so a node no layer gives a detail is drawn at low detail ({@link coarsened}); asked once per
     *     node painted, so it must be cheap.
     * @param dark - Whether the color scheme is dark, so a label no layer colored is drawn light;
     *     asked as often as the minimums.
     */
    constructor(
        private readonly directed: (row: number) => boolean = () => true,
        private readonly minimums: () => MarkMinimums | undefined = () => undefined,
        private readonly modelDefaults: (model: string) => ModelDefaults | undefined = () => undefined,
        private readonly largeGraph: () => boolean = () => false,
        private readonly dark: () => boolean = () => false,
    ) {}

    /**
     * A node's values with its model's own settings under them: each `node.model*` value no layer
     * set comes from the model it draws (`session.assets.setDefaults`), and the key says which
     * settings, so a change of them draws the node again.
     * @param resolved - What the stack painted the node.
     * @returns The values, and what goes on its mesh key.
     */
    private withModelDefaults(resolved: ResolvedStyle): { resolved: ResolvedStyle; tag: string } {
        const model = resolved["node.model"];
        const defaults = typeof model === "string" && model !== "" ? this.modelDefaults(model) : undefined;
        if (defaults === undefined) {
            return { resolved, tag: "" };
        }

        return {
            resolved: { ...defaults.style, ...resolved } as ResolvedStyle,
            tag: `|md${JSON.stringify([defaults.style, defaults.hiddenTextures])}`,
        };
    }

    /** The minimums and the scheme the cached paints were built at; see {@link StylePainter.floorOf}. */
    private floorSeen: { node: number; edge: number; dark: boolean } | null = null;

    /** What the last pass painted, or null while no session is bound. */
    private paint: ElementPaint | null = null;

    /** The paint of each edge key, for edges painted by their key alone; see {@link StylePainter.edgePaint}. */
    private readonly edgePaints = new Map<string, { mesh: ResolvedStyle | undefined; paint: EdgePaint }>();

    /**
     * The last edge {@link StylePainter.edgePaint} found among {@link edgePaints}: the next edge painted the same
     * reuses its paint with no identity built, as the rows of a load mostly are (cosmos-gap.md G8).
     */
    private lastEdgePaint: {
        resolved: ResolvedStyle;
        meshKey: number;
        directed: boolean;
        mesh: ResolvedStyle | undefined;
        paint: EdgePaint;
    } | null = null;

    /** The look of each node key, for rows painted by their key alone; see {@link StylePainter.rowPaint}. */
    private readonly nodeLooks = new Map<string, NodeLook>();

    /**
     * The look the last node row {@link StylePainter.rowLook} found among {@link nodeLooks}, and what it was found
     * from: the next row painted the same but for its color reuses it with no identity built, as the rows of a
     * recolor mostly are (issue #11868: building each of 100,000 rows' identity was most of reading their paint).
     */
    private lastNodeLook: {
        resolved: ResolvedStyle;
        alpha: number | undefined;
        meshKey: number;
        low: boolean;
        tag: string;
        look: NodeLook;
    } | null = null;

    /** The nodes whose paint the renderer has not applied yet. */
    private readonly pendingNodes = new PendingRows();

    /** The edges whose paint the renderer has not applied yet. */
    private readonly pendingEdges = new PendingRows();

    /** Whether every pending node came from a pass marked `rowsOnly`. False unless one says so. */
    private nodesRowsOnly = false;

    /** Whether every pending edge came from a pass marked `rowsOnly`. False unless one says so. */
    private edgesRowsOnly = false;

    /** Whether every pending node was queued for a `Node` built from its row ({@link queue}), and no pass painted one. */
    private nodesQueuedOnly = false;

    /** How to stop listening to the pass currently bound, or null when nothing is bound. */
    private stopListening: (() => void) | null = null;

    /**
     * Follow a freeze that renumbered the rows: the rows whose paint the renderer has not applied
     * yet take their new numbers. A pass that paints only the rows an edit changed leaves these
     * waiting, so read at their old numbers they would draw another element's paint.
     * @param nodeRemap - The freeze's node remap, or null when nodes kept their rows.
     * @param edgeRemap - The freeze's edge remap, or null when edges kept their rows.
     * @param counts - The new row counts.
     * @param counts.nodes - Nodes.
     * @param counts.edges - Edges.
     * @internal
     */
    rowsMoved(
        nodeRemap: ArrayLike<number> | null,
        edgeRemap: ArrayLike<number> | null,
        counts: { readonly nodes: number; readonly edges: number },
    ): void {
        if (nodeRemap !== null) {
            this.pendingNodes.remap(nodeRemap, counts.nodes);
        }

        if (edgeRemap !== null) {
            this.pendingEdges.remap(edgeRemap, counts.edges);
        }
    }

    /**
     * Say where the renderer reads its paint from.
     *
     * SUBSCRIBING IS PART OF BINDING, and it is what makes the dirty set reliable. A pass's dirty
     * set is one scratch array that the next pass empties, so it can only be read at the moment
     * the pass ends -- which is what `ElementPaint.onPainted` announces. A caller that read it
     * after awaiting its own pass was reading it turns of the event loop later, by which time
     * another pass had begun and taken the set away; the whole-graph repaint a load ends with was
     * the pass that lost its set that way, leaving every node in the graph drawn from the
     * appearance the element gives a node it has not styled yet.
     *
     * Passing null unbinds it, which puts every element back on the element's own defaults.
     * @param paint - What the last style pass painted, or null.
     */
    bind(paint: ElementPaint | null): void {
        this.stopListening?.();
        this.stopListening = null;
        this.paint = paint;
        this.edgePaints.clear();
        this.lastEdgePaint = null;
        this.nodeLooks.clear();
        this.lastNodeLook = null;
        this.pendingNodes.clear();
        this.pendingEdges.clear();
        this.nodesRowsOnly = false;
        this.edgesRowsOnly = false;
        this.nodesQueuedOnly = false;

        if (paint !== null) {
            this.stopListening = paint.onPainted(() => {
                this.markPainted();
            });
        }
    }

    /**
     * Whether a session's style stack is bound and therefore has something to say.
     * @returns True when a style pass has been bound to this painter.
     */
    get owns(): boolean {
        return this.paint !== null;
    }

    /**
     * Remember what the pass that just finished repainted, so the renderer can catch up.
     *
     * READ NOW, DRAWN LATER, AND THAT IS WHY IT IS COPIED. `lastPainted` is a view onto the
     * pass's own scratch array and the next pass overwrites it, but the renderer applies its half
     * on the next frame -- so the indices are taken here, at the announcement, and held until the
     * frame that draws them.
     *
     * CALLED FROM THE ANNOUNCEMENT, AND ONLY FROM THERE, which is the whole of why the copy is
     * sound: the pass that painted these elements is still the pass that owns the array. Called
     * anywhere else -- after awaiting a pass, on a later event, on the next frame -- it copies
     * whichever pass happens to own it by then.
     */
    markPainted(): void {
        const { paint } = this;

        if (paint === null) {
            return;
        }

        const nodes = paint.lastPainted("node");
        const edges = paint.lastPainted("edge");
        const rowsOnly = paint.lastPaintRowsOnly();

        if (nodes.length > 0) {
            this.nodesRowsOnly = rowsOnly && (this.nodesRowsOnly || this.pendingNodes.size === 0);
            this.nodesQueuedOnly = false;
        }

        if (edges.length > 0) {
            this.edgesRowsOnly = rowsOnly && (this.edgesRowsOnly || this.pendingEdges.size === 0);
        }

        for (let at = 0; at < nodes.length; at++) {
            this.pendingNodes.add(nodes[at]);
        }

        for (let at = 0; at < edges.length; at++) {
            this.pendingEdges.add(edges[at]);
        }
    }

    /**
     * Whether every pending node came from a time window's slide, without taking the answer.
     * @returns True when they did.
     */
    get nodesFromRowsOnly(): boolean {
        return this.nodesRowsOnly;
    }

    /**
     * Whether every pending edge came from a time window's slide, without taking the answer.
     * @returns True when they did.
     */
    get edgesFromRowsOnly(): boolean {
        return this.edgesRowsOnly;
    }

    /**
     * Whether the nodes just drawn came only from a time window's slide, and so can skip the visit
     * to every edge that ends a repaint. Asked by the frame that drew the last of them.
     * @returns True when they did, once.
     */
    takeNodesRowsOnly(): boolean {
        const rowsOnly = this.nodesRowsOnly;
        this.nodesRowsOnly = false;

        return rowsOnly;
    }

    /**
     * Whether every pending node was queued for a `Node` built from its row, without taking the answer.
     * @returns True when they were.
     */
    get nodesFromBuildsOnly(): boolean {
        return this.nodesQueuedOnly;
    }

    /**
     * Whether the nodes just drawn were only `Node`s built from their rows ({@link queue}): each is drawn as its row
     * was, so only its own edges are placed again, not every edge (issue #9166). Asked by the frame that drew the
     * last of them.
     * @returns True when they were, once.
     */
    takeNodesBuildsOnly(): boolean {
        const buildsOnly = this.nodesQueuedOnly;
        this.nodesQueuedOnly = false;

        return buildsOnly;
    }

    /**
     * Whether the edges just drawn came only from a time window's slide; see
     * {@link StylePainter.takeNodesRowsOnly}.
     * @returns True when they did, once.
     */
    takeEdgesRowsOnly(): boolean {
        const rowsOnly = this.edgesRowsOnly;
        this.edgesRowsOnly = false;

        return rowsOnly;
    }

    /**
     * Queue one element to be drawn from its row's paint at the next frame, whether or not a pass
     * paints it again: for a render object built after the pass that painted its row had been
     * drawn, which would otherwise keep the look it was built with until the next pass over it.
     * @param target - Nodes or edges.
     * @param index - Its dense index.
     * @param added - True for an element an edit just added, whose own row is all that changed: with
     *     nothing else waiting, the renderer places it and walks nothing else (issue #9164).
     */
    queue(target: SelectorTarget, index: number, added = false): void {
        if (index >= 0) {
            const pending = target === "node" ? this.pendingNodes : this.pendingEdges;
            const alone = added && pending.size === 0;
            if (target === "node") {
                this.nodesQueuedOnly ||= pending.size === 0;
            }

            pending.add(index);
            if (target === "node") {
                this.nodesRowsOnly = alone || (this.nodesRowsOnly && added);
            } else {
                this.edgesRowsOnly = alone || (this.edgesRowsOnly && added);
            }
        }
    }

    /**
     * Whether anything is waiting to be drawn.
     * @returns True when a pass has painted something the renderer has not applied.
     */
    get hasPending(): boolean {
        return this.pendingNodes.size > 0 || this.pendingEdges.size > 0;
    }

    /**
     * Whether a style pass is still on its way: asked for, and not yet announced.
     *
     * Different from {@link StylePainter.hasPending}, which is paint that has ARRIVED and not been
     * drawn. This is paint that has not arrived yet, and what it will change -- a color, a size,
     * the box the camera frames -- is not known until it does.
     * @returns True while the bound pass is painting or queued to paint.
     */
    get isPainting(): boolean {
        return this.paint?.painting() ?? false;
    }

    /**
     * Whether any node is waiting to be drawn.
     * @returns True when a pass has painted a node the renderer has not applied.
     */
    get hasPendingNodes(): boolean {
        return this.pendingNodes.size > 0;
    }

    /**
     * Whether any edge is waiting to be drawn.
     * @returns True when a pass has painted an edge the renderer has not applied.
     */
    get hasPendingEdges(): boolean {
        return this.pendingEdges.size > 0;
    }

    /**
     * How many edges are waiting to be drawn.
     * @returns The count.
     */
    get pendingEdgeCount(): number {
        return this.pendingEdges.size;
    }

    /**
     * How many nodes are waiting to be drawn.
     * @returns The count.
     */
    get pendingNodeCount(): number {
        return this.pendingNodes.size;
    }

    /**
     * Whether one node is waiting to be drawn.
     * @param index - Its dense index.
     * @returns True when its paint has not been applied yet.
     */
    isNodePending(index: number): boolean {
        return this.pendingNodes.has(index);
    }

    /**
     * Whether one edge is waiting to be drawn.
     * @param index - Its dense index.
     * @returns True when its paint has not been applied yet.
     */
    isEdgePending(index: number): boolean {
        return this.pendingEdges.has(index);
    }

    /**
     * Take the nodes waiting to be drawn, or as many of them as one batch holds.
     * @param limit - The most to take; every one when absent.
     * @returns Their dense indices, which leave the set.
     */
    takeNodes(limit = Number.POSITIVE_INFINITY): readonly number[] {
        return this.pendingNodes.take(limit);
    }

    /**
     * Move the waiting nodes `rank` ranks ahead of the rest, lowest first; see {@link PendingRows.promote}.
     * @param rank - A node's rank by its dense index; Infinity leaves it in row order behind them.
     */
    promoteNodes(rank: (row: number) => number): void {
        this.pendingNodes.promote(rank);
    }

    /**
     * The nodes {@link StylePainter.takeNodes} would take next, left waiting.
     * @param limit - The most to look at.
     * @returns Their dense indices, oldest first.
     */
    peekNodes(limit: number): readonly number[] {
        return this.pendingNodes.peek(limit);
    }

    /**
     * Take the edges waiting to be drawn, or as many of them as one batch holds.
     * @param limit - The most to take; every one when absent.
     * @returns Their dense indices, which leave the set.
     */
    takeEdges(limit = Number.POSITIVE_INFINITY): readonly number[] {
        return this.pendingEdges.take(limit);
    }

    /**
     * Put every element back in the queue, because the render objects have changed under it.
     *
     * A dataset load, a clear or a 2D/3D switch replaces the meshes the last pass's paint was
     * applied to, and an index the pass never touched is still an element that now needs drawing.
     * @param nodes - How many nodes the renderer holds.
     * @param edges - How many edges it holds.
     */
    invalidate(nodes: number, edges: number): void {
        this.nodesRowsOnly = false;
        this.edgesRowsOnly = false;
        this.nodesQueuedOnly = false;

        for (let index = 0; index < nodes; index++) {
            this.pendingNodes.add(index);
        }

        for (let index = 0; index < edges; index++) {
            this.pendingEdges.add(index);
        }
    }

    /**
     * The smallest size one kind of mark is drawn at, now. A change of the setting drops every
     * cached paint, which was built at the old minimum under the same mesh key; so does a change of
     * color scheme, which changes a label's default color.
     * @param target - Nodes or edges.
     * @returns The minimum, 0 for none.
     */
    private floorOf(target: SelectorTarget): number {
        const minimums = this.minimums();
        const node = minimums?.node ?? 0;
        const edge = minimums?.edge ?? 0;
        const dark = this.dark();
        // compared, not written out as text: this is read for every row painted (issue #11868)
        const seen = this.floorSeen;
        if (seen === null || !Object.is(seen.node, node) || !Object.is(seen.edge, edge) || seen.dark !== dark) {
            this.floorSeen = { node, edge, dark };
            this.edgePaints.clear();
            this.lastEdgePaint = null;
            this.nodeLooks.clear();
            this.lastNodeLook = null;
        }

        return target === "node" ? node : edge;
    }

    /**
     * What one node is painted. Nodes of one look share one paint (see {@link StylePainter.rowPaint}):
     * a paint is never written after it is built, so a `Node` holding a shared style is safe, and
     * one that is handed the style it already draws compares it by reference (#7966).
     * @param index - Its dense index.
     * @returns The paint, or null when nothing is bound or the index is not an element's.
     */
    nodePaint(index: number): NodePaint | null {
        return this.rowPaint(index);
    }

    /**
     * What one node is painted, for a reader that applies it to a `Node` outside the pass's own
     * drain: null while a pass is painting, with the node queued so the frame after the pass draws it.
     *
     * NOT WHILE A PASS IS PAINTING, for the reason `UpdateManager.syncStyles` gives (#440): the
     * paint is then the mesh key from before the pass with a style from the middle of it, and the
     * mesh built from that pair is kept when the pass announces the same key (#9414, #9442).
     * @param index - Its dense index.
     * @returns The paint, or null while a pass is painting, when nothing is bound or the index is not an element's.
     */
    settledNodePaint(index: number): NodePaint | null {
        if (this.isPainting) {
            this.queue("node", index);
            return null;
        }

        return this.nodePaint(index);
    }

    /**
     * The resolved style of one node row, with its model's defaults under it, and how to build its
     * paint: used by {@link StylePainter.rowPaint}.
     *
     * The style is not copied to mark it low detail ({@link coarsened}): only the paint builder does that, once per
     * look. Copied per row, every row of a 100,000-node PageRank recolor allocated a style it never drew from
     * (issue #11868); `low` says what the copy would have.
     * @param paint - The bound paint source.
     * @param index - The row's dense index.
     * @returns The resolved style, whether it is drawn at low detail, its mesh key, the model-defaults tag and the
     *     paint builder.
     */
    private nodePaintMaker(
        paint: ElementPaint,
        index: number,
    ): { resolved: ResolvedStyle; low: boolean; meshKey: number; tag: string; make: () => NodePaint } {
        const floor = this.floorOf("node");
        const defaulted = this.withModelDefaults(floored(paint.styleOf("node", index), "node.size", floor, NODE_SIZE));
        const { tag, resolved } = defaulted;
        const low = this.largeGraph() && resolved["node.meshDetail"] === undefined;
        const meshKey = paint.meshKeyOf("node", index);
        const make = (): NodePaint => {
            const drawn = coarsened(resolved, low);
            const made = keyedByFloor(
                nodePaintOf(drawn, meshKey, (channel) => paint.plainText("node", index, channel), this.dark()),
                drawn,
                floor,
            );
            return tag === "" ? made : { ...made, meshKey: made.meshKey + tag };
        };
        return { resolved, low, meshKey, tag, make };
    }

    /**
     * What one row is painted, built once per look rather than once per row.
     *
     * Rows painted by their mesh key alone share one style object, and each keeps its own color,
     * so a load of a hundred thousand rows of one shape builds one style, not a hundred thousand.
     * @param index - The row's dense index.
     * @returns The paint, or null when nothing is bound or the index is not an element's.
     */
    rowPaint(index: number): NodePaint | null {
        return this.rowLook(index, true);
    }

    /**
     * What one node row is drawn with, for a reader that needs its mesh key and color but not its words: the
     * paint of its look, whose style may hold another row's words (a label read from each node's name).
     *
     * Ranking the rows in view to paint them first checks a batch's worth of them (3,126 at 50,000 nodes) for
     * whether their paint keeps the look the batch draws them with, which the mesh key decides; copying each one's
     * style to write its words in was about 7 ms of the frame that turns labels on, for the 32 that frame paints
     * (issue #11695).
     * @param index - The row's dense index.
     * @returns The paint, or null when nothing is bound or the index is not an element's.
     */
    nodeLook(index: number): NodePaint | null {
        return this.rowLook(index, false);
    }

    /**
     * The look of the last row {@link rowLook} found, when this row's is the same: the same mesh key, detail and model
     * defaults, and the same values but for the color, whose alpha only has to match.
     * @param paint - The bound paint source.
     * @param row - What the row is painted from.
     * @param row.resolved - Its resolved style.
     * @param row.alpha - Its color's alpha.
     * @param row.meshKey - Its mesh key.
     * @param row.low - Whether it is drawn at low detail.
     * @param row.tag - Its model-defaults tag.
     * @returns The look, or null.
     */
    private lastLookFor(
        paint: ElementPaint,
        row: { resolved: ResolvedStyle; alpha: number | undefined; meshKey: number; low: boolean; tag: string },
    ): NodeLook | null {
        const last = this.lastNodeLook;
        const same =
            last !== null &&
            last.meshKey === row.meshKey &&
            last.low === row.low &&
            last.tag === row.tag &&
            last.alpha === row.alpha &&
            sameStyle(last.resolved, row.resolved, true) &&
            last.look.mesh === paint.meshStyleOf("node", row.meshKey);
        return same ? last.look : null;
    }

    /**
     * Keep a row's look for the next row {@link lastLookFor} reads, when it follows from the row's values alone.
     * @param look - The look.
     * @param row - What the row is painted from, as {@link lastLookFor} takes it.
     */
    private rememberLook(look: NodeLook, row: Omit<NonNullable<StylePainter["lastNodeLook"]>, "look">): void {
        this.lastNodeLook = lookFollowsFromValues(row.resolved) ? { ...row, look } : null;
    }

    /**
     * {@link rowPaint}, with or without the row's own words written into a shared look's style.
     * @param index - The row's dense index.
     * @param ownWords - Whether a shared look gets this row's words.
     * @returns The paint, or null when nothing is bound or the index is not an element's.
     */
    private rowLook(index: number, ownWords: boolean): NodePaint | null {
        const { paint } = this;
        if (paint === null || index < 0) {
            return null;
        }

        const { resolved, low, meshKey, tag, make } = this.nodePaintMaker(paint, index);
        const alpha = asColorValue(resolved["node.color"])?.a;
        const reused = this.lastLookFor(paint, { resolved, alpha, meshKey, low, tag });
        if (reused !== null) {
            return lookPaint(reused, resolved);
        }

        const words = wordsOf(resolved);
        const bare = nodeIdentity(
            resolved,
            meshKey,
            (channel) => paint.plainText("node", index, channel),
            words.length > 0,
        );
        const shared = bare === null ? null : bare + tag;
        if (shared === null) {
            return make();
        }

        // A low-detail look is not the full one: the mesh key the identity is built from is the same.
        const identity = low ? `${shared}|low` : shared;
        // The interned mesh style is held beside it because a released mesh key is minted again
        // for another style.
        const mesh = paint.meshStyleOf("node", meshKey);
        const known = this.nodeLooks.get(identity);
        if (known !== undefined && known.mesh === mesh) {
            this.rememberLook(known, { resolved, alpha, meshKey, low, tag });
            const look = lookPaint(known, resolved);
            return words.length === 0 || !ownWords ? look : withWords(look, words);
        }

        if (this.nodeLooks.size >= EDGE_PAINT_CACHE_LIMIT) {
            this.nodeLooks.clear();
            this.lastNodeLook = null;
        }

        const made = make();
        // The first row's paint is the one later rows of its color share.
        const byHex = new Map<string, NodePaint>();
        if (made.color !== null) {
            byHex.set(asColorValue(resolved["node.color"])?.hex ?? "", made);
        }

        const look = { mesh, paint: made, byHex };
        this.nodeLooks.set(identity, look);
        this.rememberLook(look, { resolved, alpha, meshKey, low, tag });
        return made;
    }

    /**
     * The tooltip block of one node, resolved only when it is asked for: when the pointer arrives on the node.
     * A tooltip is no part of a node's paint (issue #11206), so a layer that gives every node one builds nothing
     * per node until one is shown.
     * @param index - The node's dense index.
     * @returns The block, filled from the element's defaults (switched off when a layer said so), or undefined
     * when no layer wrote a tooltip channel.
     */
    nodeTooltip(index: number): NodeStyleConfig["tooltip"] {
        const { paint } = this;
        if (paint === null || index < 0) {
            return undefined;
        }

        const resolved = paint.styleOf("node", index);
        const bag: Record<string, unknown> = {};
        for (const [name, value] of inWriteOrder(resolved)) {
            const channel = name as Channel;
            if (NODE_TOOLTIP_CHANNELS.has(channel)) {
                writeChannel(bag, channel, value, paint.plainText("node", index, channel));
            }
        }

        if (bag.tooltip === undefined) {
            return undefined;
        }

        return fillDefaults<NodeStyleConfig>(bag, { tooltip: NODE_BASE.tooltip }).tooltip;
    }

    /**
     * What one edge is painted.
     * @param index - Its dense index.
     * @returns The paint, or null when nothing is bound or the index is not an element's.
     */
    edgePaint(index: number): EdgePaint | null {
        const { paint } = this;

        if (paint === null || index < 0) {
            return null;
        }

        const floor = this.floorOf("edge");
        const resolved = floored(paint.styleOf("edge", index), "edge.width", floor, EDGE_WIDTH);
        const meshKey = paint.meshKeyOf("edge", index);
        const directed = this.directed(index);
        const last = this.lastEdgePaint;
        if (
            last !== null &&
            last.meshKey === meshKey &&
            last.directed === directed &&
            sameStyle(last.resolved, resolved) &&
            last.mesh === paint.meshStyleOf("edge", meshKey)
        ) {
            return last.paint;
        }

        const make = (): EdgePaint =>
            keyedByFloor(
                edgePaintOf(
                    resolved,
                    meshKey,
                    (channel) => paint.plainText("edge", index, channel),
                    directed,
                    this.dark(),
                ),
                resolved,
                floor,
            );

        const words = paintedByKeyAlone(resolved, (channel) => paint.plainText("edge", index, channel));
        if (words === null) {
            return make();
        }

        // ONE PAINT PER KEY. Edges painted by their key alone share one paint object, so a pass that
        // moves thousands of edges between two looks (a time window's ghost look) builds two paints,
        // not thousands, and an edge handed the paint it is already drawn from skips by reference.
        // The interned mesh style is held beside it because a released mesh key is minted again
        // for another style.
        // The visible flag is not in the paint's mesh key (hiding an edge keeps its mesh), so it joins the shared
        // identity here: hiding a layer over 20,000 edges built one paint per edge (issue #10323).
        const identity = `${edgeIdentity(resolved, meshKey, directed)}|${String(resolved["edge.visible"])}${words}`;
        const mesh = paint.meshStyleOf("edge", meshKey);
        const known = this.edgePaints.get(identity);

        // The last paint is reused by its resolved style alone, which says nothing of whose words are plain text.
        const reusable = words === "";
        if (known !== undefined && known.mesh === mesh) {
            this.lastEdgePaint = reusable ? { resolved, meshKey, directed, mesh, paint: known.paint } : null;
            return known.paint;
        }

        if (this.edgePaints.size >= EDGE_PAINT_CACHE_LIMIT) {
            this.edgePaints.clear();
        }

        const made = make();
        this.edgePaints.set(identity, { mesh, paint: made });
        this.lastEdgePaint = reusable ? { resolved, meshKey, directed, mesh, paint: made } : null;

        return made;
    }

    /**
     * What one edge is painted, for a reader that applies it to an `Edge` outside the pass's own
     * drain: null while a pass is painting, with the edge queued so the frame after the pass draws it.
     *
     * NOT WHILE A PASS IS PAINTING, for the reason {@link StylePainter.settledNodePaint} gives: the
     * paint is then the mesh key from before the pass with a style from the middle of it (#10885).
     * @param index - Its dense index.
     * @returns The paint, or null while a pass is painting, when nothing is bound or the index is not an element's.
     */
    settledEdgePaint(index: number): EdgePaint | null {
        if (this.isPainting) {
            this.queue("edge", index);
            return null;
        }

        return this.edgePaint(index);
    }

    /**
     * How many distinct source meshes one kind of element needs.
     *
     * The number the structural hash exists to keep small, read straight from the interner: it
     * must follow the distinct shapes and sizes in the picture and never the element count.
     * @param target - Nodes or edges.
     * @returns The count, or zero when nothing is bound.
     */
    meshCount(target: SelectorTarget): number {
        return this.paint?.meshCount(target) ?? 0;
    }
}
