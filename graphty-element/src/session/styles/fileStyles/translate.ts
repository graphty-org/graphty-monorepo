/**
 * @file A file's styles as graphty-element layers: the rules graph-io read or recovered from the
 * file, turned into layers in rule order, with the per-element values those layers read.
 *
 * The translation is exact by construction wherever the element can draw what the file says.
 * Every binding it emits is checked, element by element, against graph-io's own reading of the
 * rule (`resolveStyles`); a binding that would paint anything else is replaced by the rule's
 * values kept per element, so a difference between the two vocabularies never reaches the
 * picture. What the element cannot draw is noted with a code, never drawn as something else.
 *
 * - One layer per rule, in rule order: every layer made from rule i sits below every layer made
 *   from rule i+1, whichever pass made it.
 * - Selectors are short (at most 8 terms). A wider group, or one the element's expression
 *   language would read differently, is written onto the elements as a membership value and
 *   selected with `has`.
 * - Values the layers read that the records do not already hold are ordinary data columns: the
 *   translation names each by a key and the caller says which `data.` path it lands at.
 *
 * Nothing here reaches Babylon.js, Lit or the DOM.
 */

import type { GraphSnapshot } from "@graphty/graph-format";
import {
    type ColumnRef,
    type ExtractedStyles,
    type Mapping,
    matchPredicate,
    planStyles,
    type Predicate,
    resolveRule,
    resolveStyles,
    type StyleNote,
    type StyleProperty,
    type StyleRule,
    type StyleTarget,
    type StyleValue,
} from "@graphty/graph-io/styles";

import type { Binding, BindingStop, Channel, LayerKind, LayerSpec, Path, Selector } from "../../../catalog/types";
import { defaultEdgeStyle } from "../../../config/EdgeStyle";
import { defaultNodeStyle } from "../../../config/NodeStyle";
import { NGRAPH_SETTLED_SPACING } from "../../../constants/layoutConstants";
import { EDGE_CONSTANTS } from "../../../constants/meshConstants";
import type { CodedFactParam } from "../../shared";
import { channelDescriptor, labelFieldOf, labelPatchOf, mergeLabelStyle, toColorValue } from "../channels";
import { quotePath } from "../predicate";
import { FILE_STYLE_TRANSLATION_ISSUE, type FileStyleNoteCode } from "./codes";
import { type FoldableLayer, foldToCap } from "./fold";
import { computedPath, parseWrittenStylePath } from "./path";
import { ARROW_SHAPES, BORDER_STYLES, LINE_STYLES, LINE_STYLES_NEAREST, NODE_SHAPES, OUTLINE_STYLES } from "./shapes";

/** One value a kept column holds for an element. */
export type StyleScalar = string | number | boolean;

/** The most terms a selector made from a file holds; a wider group is written onto the elements. */
const MAX_TERMS = 8;

/** The key of the copy graph-io writes of a data column a format cannot keep, and the column it copies. */
const CARRIED_INPUT = /^input\.(?:[^.]+\.)?data\.(.+)$/;
/** The same key for any property, a dotted one among them (`input.graphty:node.size.data.<column>`). */
const CARRIED_ANY_INPUT = /^input\.(?:(?!data\.)[^.]+\.)*?data\.(.+)$/;

/**
 * The data column a style column copies, when the column is the copy graph-io writes of a data column a format
 * cannot keep (`input.data.<column>`, `input.<property>.data.<column>`, the property dotted or not).
 * @param key - The style column's key.
 * @returns The copied column's name, or null for any other key.
 */
export function carriedColumnOf(key: string): string | null {
    return CARRIED_ANY_INPUT.exec(key)?.[1] ?? null;
}

/** A length added to a shape point's fraction (`-1+24`): the digit before it, and the signed length. */
const SHAPE_POINT_LENGTH = /([\d.])([+-](?:\d+\.?\d*|\.\d+))/g;
/** A mapping table with more keys present than this is kept as values per element. */
const MAX_TABLE_KEYS = 256;
/**
 * The format id a replan of already-settled values is filed under: graph-io keeps it only in the report-only
 * `source`, so the same values plan the same way whatever file they came from.
 */
const REPLANNED = "values";

/** The key `ext` carries graphty-element's own layer under, in a file graphty wrote. */
export const LAYER_SPEC_EXT = "@graphty/graphty-element";

/**
 * How a file's styles are turned into layers: choices another consumer may make differently.
 */
export interface FileStyleOptions {
    /**
     * How lengths are scaled: `"median"` (the default) scales every length by one factor, so the
     * file's median node size (by its larger side) is the element's default node size and node sizes, borders, edge
     * widths, label sizes and the stored positions a recommended layout keeps all keep the file's
     * proportions; `"file"` keeps the file's numbers as they are; `"spacing"` scales every length by one factor too,
     * chosen so the node spacing the styles state (graph-io's `lengths.spacing`: how far apart the nodes of a file
     * that stores no positions are meant to be laid out) is drawn at the spacing the element's force layout settles
     * at. A file that stores positions, or whose styles state no spacing, is scaled as `"median"` is. Lengths the
     * styles state are already in the drawing's units (`lengths.units: "scene"`) are kept as they are.
     */
    readonly lengths?: "median" | "file" | "spacing";
    /**
     * Whether label sizes take the factor `lengths` scales every other length by: `"proportional"` (the default)
     * keeps each label's size against its node as the file draws it; `"file"` keeps the file's label sizes as they
     * are, whatever the other lengths are scaled by.
     */
    readonly labelSizes?: "proportional" | "file";
    /**
     * How a load that replaces the graph frames it: `"element"` (the default) leaves the project setting `framing`
     * as it is; `"file"` frames the node centers the padding the read file states in from the canvas's shorter side,
     * and never past the largest zoom its program fits at (yEd's 100 percent), when it states them, and returns to
     * the element's own framing when not.
     */
    readonly framing?: "element" | "file";
    /**
     * How many layers label positions may take when the file sets them per element. Label positions are
     * drawn by one layer whatever their number (`node.labelLocation`), so this caps nothing.
     * @deprecated Every label position the file sets is drawn; the value is ignored.
     */
    readonly labelLayers?: number;
    /**
     * Passed to graph-io as it reads the file's styles: whether a property the file leaves unset gets
     * the default its reader knows for it, so the graph looks as the file's own viewer draws it. True by
     * default. The layers are made the same way either way.
     */
    readonly toolDefaults?: boolean;
    /**
     * The URL a picture the file names by a relative path (a node's `image`, a table cell's `<IMG>`) is
     * resolved against, usually the URL the file itself was loaded from. Absent, a picture is loaded as the
     * file wrote it, which the browser resolves against the page. A file read from a `Blob` or from text has
     * no location of its own, so only this can give one.
     */
    readonly imageBaseUrl?: string;
    /**
     * Whether the data columns the load writes to hold the file's per-element style values (each node's own fill,
     * each edge's own arrow size) are hidden as `session.data.setHidden` hides a column: `"shown"` (the default)
     * leaves them like any other column; `"hidden"` hides them, so `data.attributes()` marks them `hidden` and a
     * consumer that leaves hidden columns out of its lists and legend leaves these out too. A column the file
     * itself carries as data is never hidden. Showing one again is `setHidden(columns, false)`.
     * @since 3.40.0
     */
    readonly valueColumns?: "shown" | "hidden";
}

/**
 * A picture's path resolved against a base URL; as written without a base, or when the two do not make a URL.
 * @param src - The path as the file wrote it.
 * @param base - The base URL, or undefined.
 * @returns The URL to load.
 */
export function pictureUrl(src: string, base: string | undefined): string {
    if (base === undefined || src === "") {
        return src;
    }
    try {
        return new URL(src, base).href;
    } catch {
        return src;
    }
}

/**
 * One note of a translation: a code and the facts it is about.
 */
export interface FileStyleNote {
    /** What happened. */
    readonly code: FileStyleNoteCode;
    /**
     * The facts: `property` (the file's property or construct, or null), `target` (`node`,
     * `edge`, `graph`, or null), `count` (how many times), `samples` (up to 8 of the file's own
     * values) and, on `W_STYLE_LAYER_SPEC_IGNORED`, `reason`: why the layer was not rebuilt
     * (`INVALID`, `SELECTOR`, `SELECTOR_TERMS`, `PATH`, or `REFUSED` when the element refused it).
     */
    readonly params: Readonly<Record<string, CodedFactParam>>;
}

/** What the translation needs. */
export interface TranslateInput {
    /** The file's styles, as graph-io read them. */
    readonly extracted: ExtractedStyles;
    /** The graph the import built, which the styles' element indexes refer to. */
    readonly snapshot: GraphSnapshot;
    /**
     * The `data.` path a column of values the translation keeps lands at, as an ordinary data column of the load's
     * elements, given the values by element index. The caller writes the values there. Asked once per kind and key.
     */
    readonly columnPath: (kind: StyleTarget, key: string, values: readonly (StyleScalar | null)[]) => Path;
    /** The load's choices. */
    readonly options: FileStyleOptions;
    /** The path a layer reads one of the file's data columns at, or null when it cannot. */
    readonly dataPath: (kind: StyleTarget, column: string) => Path | null;
    /**
     * What the element paints every node and edge with before any loaded layer, per kind and channel: a value a rule
     * of defaults gives every element that the element already paints needs no layer. Absent, every value is drawn.
     */
    readonly elementDefaults?: Readonly<Record<StyleTarget, Readonly<Partial<Record<Channel, unknown>>>>>;
    /** Whether the file stored a usable position for any node, so no program's own layout placed it. */
    readonly positionsStored?: boolean;
}

/** One layer the translation made. */
interface TranslatedLayer {
    /** The layer. */
    readonly spec: LayerSpec;
    /** The id of the file's rule it was made from, for this translation's ordering only; never on the layer. */
    readonly ruleId?: string;
    /**
     * The neutral layers to use instead when the element refuses this one: set for a layer
     * rebuilt from a layer graphty wrote into the file.
     */
    readonly fallback?: readonly LayerSpec[];
}

/** What a translation made. */
export interface Translation {
    /** The layers, bottom first, in the order of the rules they stand for. */
    readonly layers: readonly TranslatedLayer[];
    /** The values the layers read, per kind and key, by the import's element index. */
    readonly columns: Readonly<Record<StyleTarget, ReadonlyMap<string, readonly (StyleScalar | null)[]>>>;
    /** The graph's background color, or null. */
    readonly background: string | null;
    /** How far the file turns the whole drawing counterclockwise, in degrees, or null when it is upright. */
    readonly rotation: number | null;
    /** What the file's reading and its translation met. */
    readonly notes: readonly FileStyleNote[];
    /**
     * What the layers paint, per kind and channel, by the import's element index (null where they
     * paint nothing), as the translation computed it from graph-io's own reading of the file: what
     * `styles.explain()` gives each element once the layers apply. A label's fields are merged into
     * `<kind>.labelStyle`, field by field. Null for a kind with a layer rebuilt from one graphty
     * wrote, whose painting the translation does not compute.
     */
    readonly predicted: Readonly<Record<StyleTarget, ReadonlyMap<Channel, readonly unknown[]> | null>>;
    /**
     * The scene units one unit of the file's lengths is drawn as, which the file's stored positions
     * take too so the drawing keeps the file's proportions; null when lengths are kept as the file
     * has them.
     */
    readonly sceneScale: number | null;
}

/** How a neutral value becomes a channel value; null where the channel has no counterpart. */
type Convert = (value: StyleValue) => unknown;

/** One channel a neutral property is drawn on. */
/** The CSS weight of each neutral glyph weight. */
const GLYPH_WEIGHTS: ReadonlyMap<string, number> = new Map([
    ["normal", 400],
    ["bold", 700],
]);

interface ChannelPlan {
    readonly channel: Channel;
    readonly convert: Convert;
    /** True when the channel takes the neutral value unchanged. */
    readonly identity: boolean;
    /** Whether a value is drawn as the nearest one rather than exactly. */
    readonly nearest?: (value: StyleValue) => boolean;
    /**
     * True when `convert` is not in proportion to the value: a continuous mapping is then drawn
     * between its converted points, not as each element's own value converted.
     */
    readonly curved?: boolean;
}

/** A layer being built, with what it paints. */
interface Building extends FoldableLayer {
    readonly bucket: number;
    /** The id of the file's rule the layer was made from, kept for this translation only. */
    readonly ruleId?: string;
    readonly spec: LayerSpec & { set: Record<string, unknown>; encode: Record<string, Binding> };
    readonly paint: Map<Channel, unknown[]> | null;
    /** What it paints per channel, kept even where `paint` is null to stop the fold; absent for a rebuilt layer. */
    drawn?: Map<Channel, unknown[]>;
    worth: number;
    fallback?: readonly LayerSpec[];
    /** A layer of an end label's own face, drawn over the rest of its rule's (`END_LABEL_FACE`). */
    ends?: true;
}

/**
 * An end label's own face, which wins over the label's at that end. Each is drawn in a layer of its own over the rest
 * of its rule's: in the rule's own layer it would take the end caption's channel from the label's, and leave the
 * edges without a face of their own to the layers under it (dot-specimen-edge-labels drew every other head label in
 * Graphviz's default 14 point Times once `labelfontsize` was read).
 */
const END_LABEL_FACE: ReadonlySet<string> = new Set([
    "sourceLabelSize",
    "targetLabelSize",
    "sourceLabelScreenSize",
    "targetLabelScreenSize",
    "sourceLabelColor",
    "targetLabelColor",
    "sourceLabelFont",
    "targetLabelFont",
    "sourceLabelWeight",
    "targetLabelWeight",
    "sourceLabelOpacity",
    "targetLabelOpacity",
]);

/** Notes, one per code, kind and property. */
class Notes {
    readonly #held = new Map<
        string,
        {
            code: FileStyleNoteCode;
            property: string | null;
            target: string | null;
            count: number;
            samples: string[];
            reason?: string;
        }
    >();

    /**
     * Note something.
     * @param code - What happened.
     * @param target - The kind, or null.
     * @param property - The property, or null.
     * @param count - How many times.
     * @param sample - An example of the file's own values.
     * @param reason - Why, as a code (`SELECTOR`, `PATH`); the first one given is kept.
     */
    add(
        code: FileStyleNoteCode,
        target: string | null,
        property: string | null,
        count = 1,
        sample?: string,
        reason?: string,
    ): void {
        const key = `${code}\u0000${target ?? ""}\u0000${property ?? ""}`;
        let held = this.#held.get(key);
        if (held === undefined) {
            held = { code, property, target, count: 0, samples: [] };
            this.#held.set(key, held);
        }

        held.count += count;
        held.reason ??= reason;
        if (sample !== undefined && held.samples.length < 8 && !held.samples.includes(sample.slice(0, 80))) {
            held.samples.push(sample.slice(0, 80));
        }
    }

    /**
     * A note graph-io made while reading the file, as it stands.
     * @param note - The note.
     */
    keep(note: StyleNote): void {
        this.add(note.code, note.params.target, note.params.property, note.params.count);
        const held = [...this.#held.values()].at(-1);
        for (const sample of note.params.samples) {
            if (held !== undefined && held.samples.length < 8) {
                held.samples.push(sample);
            }
        }
    }

    /**
     * The notes, one per code, kind and property.
     * @returns The notes.
     */
    list(): FileStyleNote[] {
        return [...this.#held.values()].map((held) =>
            Object.freeze({
                code: held.code,
                params: Object.freeze({
                    property: held.property,
                    target: held.target,
                    count: held.count,
                    samples: Object.freeze([...held.samples]),
                    ...(held.reason === undefined ? {} : { reason: held.reason }),
                }),
            }),
        );
    }
}

/**
 * A plain value of a snapshot cell: 64-bit integers as numbers, list cells as arrays, unset as null.
 * @param value - The cell.
 * @returns The value.
 */
function plain(value: unknown): unknown {
    if (value === undefined || value === null) {
        return null;
    }

    if (typeof value === "bigint") {
        return Number(value);
    }

    if (ArrayBuffer.isView(value)) {
        return Array.from(value as unknown as ArrayLike<number>);
    }

    return value;
}

/**
 * What the element draws for a value on a channel, as the translation compares it: a color as
 * `#rrggbb`, and anything the channel would not take as null.
 * @param channel - The channel.
 * @param value - The value the layer reads.
 * @returns The drawn value, or null.
 */
function drawnAs(channel: Channel, value: unknown): unknown {
    const descriptor = channelDescriptor(channel);
    if (descriptor === undefined || value === null || value === undefined) {
        return null;
    }

    switch (descriptor.accepts) {
        case "color":
            return typeof value === "string" ? (toColorValue(value)?.hex.slice(0, 7).toLowerCase() ?? null) : null;
        case "number":
            return typeof value === "number" && Number.isFinite(value) ? value : null;
        case "text":
            return typeof value === "string" ? value : null;
        case "boolean":
            return typeof value === "boolean" ? value : null;
        case "enum":
            return typeof value === "string" && (descriptor.values ?? []).includes(value) ? value : null;
        default:
            return null;
    }
}

/**
 * Whether two drawn values are the same: numbers within a relative 1e-9.
 * @param a - One value.
 * @param b - The other.
 * @returns True when equal.
 */
function same(a: unknown, b: unknown): boolean {
    if (a === b) {
        return true;
    }

    return (
        typeof a === "number" && typeof b === "number" && Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b))
    );
}

/**
 * The text an element's binding map is keyed by for a value: how the element spells a category.
 * @param value - The value.
 * @returns The key, or null for a value that is no category.
 */
function categoryOf(value: unknown): string | null {
    if (typeof value === "string") {
        return value;
    }

    if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) {
        return String(value);
    }

    return null;
}

/**
 * A literal of the element's expression language.
 * @param value - A string, number or boolean.
 * @returns The literal.
 */
function literal(value: unknown): string {
    if (typeof value === "string") {
        const escaped = value.replaceAll("\\", String.raw`\\`).replaceAll("'", String.raw`\'`);
        return `'${escaped}'`;
    }

    return `\`${JSON.stringify(value)}\``;
}

/**
 * The terms of a predicate: how many comparisons its selector would hold.
 * @param where - The predicate.
 * @returns The count, or Infinity for a predicate of a kind this version does not know.
 */
function termsOf(where: Predicate): number {
    if ("all" in where) {
        return 0;
    }

    if ("has" in where || "eq" in where) {
        return 1;
    }

    if ("in" in where) {
        return Array.isArray(where.in[1]) ? where.in[1].length : Infinity;
    }

    if ("not" in where) {
        return termsOf(where.not);
    }

    const list = listOf(where);
    if (list === null) {
        return Infinity;
    }

    return list.reduce((sum: number, inner: Predicate) => sum + termsOf(inner), 0);
}

/**
 * How many comparisons an expression selector holds, outside its literals.
 * @param where - The expression.
 * @returns The count.
 */
function expressionTerms(where: string): number {
    let terms = 0;
    let at = 0;
    while (at < where.length) {
        const character = where[at];
        const two = where.slice(at, at + 2);
        if (character === "'" || character === "`" || character === '"') {
            // Skip the literal or the quoted name, honoring its backslash escapes.
            at = closingQuote(where, at + 1, character) + 1;
        } else if (two === "==" || two === "!=" || two === "<=" || two === ">=") {
            terms++;
            at += 2;
        } else {
            terms += character === "<" || character === ">" ? 1 : 0;
            at++;
        }
    }

    return terms;
}

/**
 * Where a quoted literal or name closes: its quote, its backslash escapes honored.
 * @param where - The expression.
 * @param from - The position after the opening quote.
 * @param quote - The quote.
 * @returns The closing quote's position, or the end of the expression.
 */
function closingQuote(where: string, from: number, quote: string): number {
    let at = from;
    while (at < where.length && where[at] !== quote) {
        at += where[at] === "\\" ? 2 : 1;
    }

    return at;
}

/**
 * The neutral property each channel of a kind is drawn from, and how.
 * @param kind - Nodes or edges.
 * @param factors - What the file's lengths are multiplied by.
 * @param screenLabels - Whether the kind's styles fix any label size on screen (`labelScreenSize` and its kin).
 * @param imageBase - The URL a picture's relative path is resolved against, or undefined.
 * @returns The plans per property.
 */
function channelPlans(
    kind: StyleTarget,
    factors: LengthFactors,
    screenLabels: boolean,
    imageBase?: string,
): ReadonlyMap<string, readonly ChannelPlan[]> {
    const arrows = ARROW_SHAPES;
    const id = (channel: Channel): ChannelPlan => ({ channel, convert: (value) => value, identity: true });
    const picture = (channel: Channel): ChannelPlan => ({
        channel,
        convert: (value) => (typeof value === "string" ? pictureUrl(value, imageBase) : value),
        identity: imageBase === undefined,
    });
    const table = (
        channel: Channel,
        entries: ReadonlyMap<string, string>,
        nearest?: ReadonlySet<string>,
    ): ChannelPlan => ({
        channel,
        convert: (value) => (typeof value === "string" ? (entries.get(value) ?? null) : null),
        identity: false,
        ...(nearest === undefined
            ? {}
            : { nearest: (value: StyleValue) => typeof value === "string" && nearest.has(value) }),
    });
    // a shape's points in fractions, their lengths (`-1+24`) in the file's lengths, converted as every length is
    const points = (channel: Channel, factor = factors[kind]): ChannelPlan => ({
        channel,
        convert: (value) =>
            typeof value === "string"
                ? value.replaceAll(
                      SHAPE_POINT_LENGTH,
                      (_all, before: string, length: string) =>
                          `${before}${length.startsWith("-") ? "" : "+"}${String(round(Number(length) * factor))}`,
                  )
                : null,
        identity: factor === 1,
    });
    const label = (field: string): ChannelPlan => id(`${kind}.${field}` as Channel);
    // a field of the label style with no channel of its own
    const keepBlankLines = (target: StyleTarget): ChannelPlan => ({
        channel: `${target}.labelStyle`,
        convert: (value) => (typeof value === "boolean" ? { keepBlankLines: value } : null),
        identity: false,
    });
    // a row's pieces, each sized in the file's lengths where its word says so, drawn as the element's caps
    const stack = (channel: Channel): ChannelPlan => ({
        channel,
        convert: (value) => arrowStackOf(value, factors.scene ?? 1),
        identity: false,
    });
    // a label's place, one field of its label style, so each element keeps its own however many places the file uses
    const location = (target: StyleTarget): ChannelPlan => ({
        channel: `${target}.labelLocation`,
        convert: (value) => (typeof value === "string" && LOCATIONS.has(value) ? value : null),
        identity: false,
    });
    const length = (channel: Channel, factor = factors[kind]): ChannelPlan => ({
        channel,
        convert: (value) => (typeof value === "number" ? round(value * factor) : null),
        identity: factor === 1,
    });
    // A text size under its channel's minimum (1, issue #2619) is drawn at the minimum, noted as drawn nearest.
    const floored = (plan: ChannelPlan): ChannelPlan => {
        const min = channelDescriptor(plan.channel)?.min ?? Number.NEGATIVE_INFINITY;
        return {
            ...plan,
            convert: (value) => {
                const out = plan.convert(value);
                return typeof out === "number" ? Math.max(min, out) : out;
            },
            identity: false,
            nearest: (value) => {
                const out = plan.convert(value);
                return typeof out === "number" && out < min;
            },
        };
    };
    // A label size fixed on screen, as the screen size it is, with its label style's `sizeMode: "screen"` beside it,
    // never scaled by the lengths.
    const screenSize = (channel: Channel): ChannelPlan[] => [
        floored(id(channel)),
        {
            channel: channel.replace(/Size$/, "Style") as Channel,
            convert: (value) => (typeof value === "number" ? { sizeMode: "screen" } : null),
            identity: false,
        },
    ];
    // Each size converted on its own: a label's letters are not in proportion to its `sizePx` (see LABEL).
    // The letters' height in the scene, besides the canvas size: `sizePx / 48` scene units is a line of the font's own
    // line height, which differs from one font to the next.
    // Labels whose styles fix their size on screen are never sized in the scene, which would override the screen size:
    // every label size of the kind is then drawn as the screen size it is.
    const labelSize = (channel: Channel, letters: Channel): ChannelPlan[] => {
        if (screenLabels) {
            return screenSize(channel);
        }

        const px = factors.label;
        const { letter } = factors;
        return px === null || letter === null
            ? [floored(id(channel))]
            : [
                  floored({
                      channel,
                      convert: (value) => (typeof value === "number" ? round(px(value)) : null),
                      identity: false,
                      curved: true,
                  }),
                  length(letters, letter),
              ];
    };
    // A label outline's width: the file's is the width of a stroke centered on the letters' edges (a canvas
    // `strokeText`), the element's how far the outline reaches out from them, half that, in the canvas pixels its
    // `sizePx` is drawn in. The file's width over its label size is kept, at vis-network's and Cytoscape.js's usual
    // 14 px (the size is not in proportion to `sizePx`, see LABEL, so one ratio stands for every label).
    // ponytail: one ratio for every label size; per element against its own label size if outlines of very different
    // sizes need it
    // A label box's border width is a whole stroke's width, so it is not halved.
    // label units per file length, as a label's padding and border are drawn
    const labelScale = screenLabels || factors.label === null ? 1 : factors.label(14) / 14;
    const labelLength = (channel: Channel, half = true): ChannelPlan => {
        const ratio = labelScale / (half ? 2 : 1);
        return {
            channel,
            convert: (value) => (typeof value === "number" ? round(value * ratio) : null),
            identity: ratio === 1,
        };
    };
    // a label's box, outline and turn, read alike for a node and an edge
    const labelBox: [string, ChannelPlan[]][] = [
        ["labelRotation", [label("labelRotation")]],
        ["labelBackground", [label("labelBackground")]],
        ["labelOutlineColor", [label("labelOutline")]],
        ["labelOutlineWidth", [labelLength(`${kind}.labelOutlineWidth`)]],
        ["labelBorderColor", [label("labelBorder")]],
        ["labelBorderWidth", [labelLength(`${kind}.labelBorderWidth`, false)]],
        ["labelOpacity", [label("labelOpacity")]],
        ["labelBackgroundOpacity", [label("labelBackgroundOpacity")]],
        ["labelOutlineOpacity", [label("labelOutlineOpacity")]],
        ["labelBorderOpacity", [label("labelBorderOpacity")]],
        ["labelPadding", [labelLength(`${kind}.labelPadding`, false)]],
    ];
    // how a label box's corners, lines, border and shape are drawn, the same for nodes and edges
    const labelBoxShape: [string, ChannelPlan[]][] = [
        ["labelCornerRadius", [labelLength(`${kind}.labelCornerRadius`, false)]],
        ["labelLineHeight", [label("labelLineHeight")]],
        ["labelLineBox", [label("labelLineBox")]],
        ["labelBorderAlign", [label("labelBorderAlign")]],
        ["labelBorderStyle", [label("labelBorderStyle")]],
        ["labelBackgroundShape", [label("labelBackgroundShape")]],
    ];
    if (kind === "node") {
        const shapeTable = NODE_SHAPES;
        return new Map<string, readonly ChannelPlan[]>([
            ["fill", [id("node.color")]],
            ["fillGradient", [id("node.gradientColor")]],
            ["fillGradientAngle", [id("node.gradientDirection")]],
            ["fillGradientColors", [id("node.gradientColors")]],
            ["fillGradientStops", [id("node.gradientStops")]],
            ["fillGradientKind", [table("node.gradientKind", NODE_GRADIENT_KINDS)]],
            ["fillGradientCenterX", [id("node.gradientCenterX")]],
            ["fillGradientCenterY", [id("node.gradientCenterY")]],
            ["fillGradientRadius", [id("node.gradientRadius")]],
            // A border is a ring sized with the node: drawn as the outline's screen-space glow it covers the fill
            // once the graph is framed (issue #2252).
            ["borderColor", [id("node.borderColor")]],
            ["borderWidth", [length("node.borderWidth")]],
            // A screen width, never scaled by the lengths, drawn in place of the length.
            ["borderScreenWidth", [id("node.borderScreenWidth")]],
            ["borderOpacity", [id("node.borderOpacity")]],
            // A radius the file gives is drawn as given; `cornerRadiusCap` is a cap on the rounding.
            [
                "cornerRadius",
                [
                    length("node.cornerRadius"),
                    {
                        channel: "node.exactCornerRadius",
                        convert: (value) => (typeof value === "number" ? true : null),
                        identity: false,
                    },
                ],
            ],
            ["cornerRadiusCap", [length("node.cornerRadius")]],
            ["cornerFraction", [id("node.cornerFraction")]],
            ["sizeMode", [id("node.sizeMode")]],
            ["drawOrder", [id("node.drawOrder")]],
            ["shapePoints", [points("node.shapePoints")]],
            ["shapePointsStretch", [id("node.shapeStretchPoints")]],
            ["shapeRotation", [id("node.shapeRotation")]],
            ["shapeParts", [points("node.shapeParts")]],
            ["shapeLines", [points("node.shapeLines")]],
            ["shapeTexts", [id("node.shapeTexts")]],
            [
                "labelTable",
                [
                    {
                        channel: "node.labelTable",
                        convert: (value) => labelTableForElement(value, factors.node, imageBase),
                        identity: false,
                    },
                ],
            ],
            ["shapeLineWidth", [length("node.shapeLineWidth")]],
            ["shapeLineHaloColor", [id("node.shapeLineHaloColor")]],
            ["shapeLineHaloWidth", [length("node.shapeLineHaloWidth")]],
            // An image drawn at its own size draws each of its pixels one of the file's lengths across.
            [
                "image",
                [
                    picture("node.image"),
                    { channel: "node.imagePixelSize", convert: () => round(factors.node), identity: false },
                ],
            ],
            ["imageFit", [id("node.imageFit")]],
            ["imageFallback", [picture("node.imageFallback")]],
            ["imageWidth", [length("node.imageWidth")]],
            ["imageHeight", [length("node.imageHeight")]],
            ["imagePositionX", [id("node.imagePositionX")]],
            ["imagePositionY", [id("node.imagePositionY")]],
            ["imageOffsetX", [length("node.imageOffsetX")]],
            ["imageOffsetY", [length("node.imageOffsetY")]],
            ["imageRepeat", [id("node.imageRepeat")]],
            ["imageClip", [id("node.imageClip")]],
            ["imageSmoothing", [id("node.imageSmoothing")]],
            ["imageAutoSize", [id("node.imageAutoSize")]],
            ["imageOpacity", [id("node.imageOpacity")]],
            ["imageAspect", [id("node.imageAspect")]],
            ["glyph", [id("node.glyph")]],
            ["glyphFont", [id("node.glyphFont")]],
            ["glyphSize", [length("node.glyphSize")]],
            ["glyphColor", [id("node.glyphColor")]],
            [
                "glyphWeight",
                [
                    {
                        channel: "node.glyphWeight",
                        convert: (value) => GLYPH_WEIGHTS.get(String(value)) ?? (Number(value) || null),
                        identity: false,
                    },
                ],
            ],
            ["pieColors", [id("node.pieColors")]],
            ["pieSizes", [id("node.pieSizes")]],
            ["pieOpacities", [id("node.pieOpacities")]],
            ["pieRadius", [id("node.pieRadius")]],
            ["pieHole", [id("node.pieHole")]],
            ["pieRotation", [id("node.pieRotation")]],
            ["pieFitBox", [id("node.pieFitBox")]],
            ["pieOffsetX", [length("node.pieOffsetX")]],
            ["pieOffsetY", [length("node.pieOffsetY")]],
            ["stripeColors", [id("node.stripeColors")]],
            ["stripeSizes", [id("node.stripeSizes")]],
            ["stripeOpacities", [id("node.stripeOpacities")]],
            ["stripeDirection", [id("node.stripeDirection")]],
            ["stripeSize", [id("node.stripeSize")]],
            ["stripeFrame", [id("node.stripeFrame")]],
            ["chartKind", [id("node.chartKind")]],
            ["chartValues", [id("node.chartValues")]],
            ["chartColors", [id("node.chartColors")]],
            ["chartMin", [id("node.chartMin")]],
            ["chartMax", [id("node.chartMax")]],
            ["chartHorizontal", [id("node.chartHorizontal")]],
            ["chartSize", [id("node.chartSize")]],
            ["chartWidth", [id("node.chartWidth")]],
            ["chartHeight", [id("node.chartHeight")]],
            ["chartOffsetX", [length("node.chartOffsetX")]],
            ["chartOffsetY", [length("node.chartOffsetY")]],
            ["chartMargin", [id("node.chartMargin")]],
            ["chartGap", [id("node.chartGap")]],
            ["chartLineWidth", [length("node.chartLineWidth")]],
            ["chartBorderColor", [id("node.chartBorderColor")]],
            ["chartBorderWidth", [length("node.chartBorderWidth")]],
            ["chartBackgroundColor", [id("node.chartBackgroundColor")]],
            ["chartBackgroundOpacity", [id("node.chartBackgroundOpacity")]],
            ["groupPadding", [length("node.groupPadding")]],
            ["groupPaddingRatio", [id("node.groupPaddingRatio")]],
            ["groupPaddingOf", [id("node.groupPaddingOf")]],
            ["groupMinWidth", [length("node.groupMinWidth")]],
            ["groupMinHeight", [length("node.groupMinHeight")]],
            ["groupMinWidthBiasLeft", [id("node.groupMinWidthBiasLeft")]],
            ["groupMinHeightBiasTop", [id("node.groupMinHeightBiasTop")]],
            ["groupIncludeLabels", [id("node.groupIncludeLabels")]],
            // Drawn in a pass of their own (`#extents`), only where some node's sides differ.
            ["width", [length("node.width")]],
            ["height", [length("node.height")]],
            ["borderStyle", [table("node.borderStyle", BORDER_STYLES)]],
            ["borderPosition", [id("node.borderPosition")]],
            ["borderWaveAmplitude", [length("node.borderWaveAmplitude")]],
            ["borderWavePeriod", [length("node.borderWavePeriod")]],
            ["outerBorderColor", [id("node.outerBorderColor")]],
            ["outerBorderWidth", [length("node.outerBorderWidth")]],
            ["outerBorderOpacity", [id("node.outerBorderOpacity")]],
            ["outerBorderStyle", [table("node.outerBorderStyle", BORDER_STYLES)]],
            ["outerBorderOffset", [length("node.outerBorderOffset")]],
            ["outerBorderCount", [id("node.outerBorderCount")]],
            ["raisedBorderWidth", [length("node.raisedBorderWidth")]],
            ["raisedBorderLightColor", [id("node.raisedBorderLightColor")]],
            ["raisedBorderDarkColor", [id("node.raisedBorderDarkColor")]],
            ["shadowColor", [id("node.shadowColor")]],
            ["shadowOpacity", [id("node.shadowOpacity")]],
            ["shadowBlur", [length("node.shadowBlur")]],
            ["shadowOffsetX", [length("node.shadowOffsetX")]],
            ["shadowOffsetY", [length("node.shadowOffsetY")]],
            ["underlayColor", [id("node.underlayColor")]],
            ["underlayOpacity", [id("node.underlayOpacity")]],
            ["underlayPadding", [length("node.underlayPadding")]],
            ["underlayShape", [table("node.underlayShape", shapeTable)]],
            ["underlayCornerRadius", [length("node.underlayCornerRadius")]],
            ["overlayColor", [id("node.overlayColor")]],
            ["overlayOpacity", [id("node.overlayOpacity")]],
            ["overlayPadding", [length("node.overlayPadding")]],
            ["overlayShape", [table("node.overlayShape", shapeTable)]],
            ["overlayCornerRadius", [length("node.overlayCornerRadius")]],
            ["label", [id("node.label")]],
            ["tooltip", [id("node.tooltip")]],
            ["xlabel", [id("node.xlabel")]],
            // where the file stored its external label: its center, from the node's, in the scene's units as a label
            // offset is; a stored place centers the label there instead of against the node's corner
            [
                "xlabelOffsetX",
                [
                    length("node.xlabelOffsetX", factors.node * SCENE_PER_UNIT.node),
                    {
                        channel: "node.xlabelLocation",
                        convert: (value) => (typeof value === "number" ? "center" : null),
                        identity: false,
                    },
                ],
            ],
            ["xlabelOffsetY", [length("node.xlabelOffsetY", factors.node * SCENE_PER_UNIT.node)]],
            ["xlabelTextAlign", [id("node.xlabelTextAlign")]],
            ["xlabelColor", [id("node.xlabelColor")]],
            ["xlabelFont", [id("node.xlabelFont")]],
            ["xlabelWeight", [id("node.xlabelWeight")]],
            ["xlabelItalic", [id("node.xlabelItalic")]],
            ["shape", [table("node.shape", shapeTable)]],
            ["labelColor", [label("labelColor")]],
            ["labelSize", labelSize("node.labelSize", "node.labelLetterSize")],
            ["labelScreenSize", screenSize("node.labelSize")],
            // A label's wrap width is drawn in the scene's units, a node size's in its own.
            ["labelWrapWidth", [length("node.labelWrapWidth", factors.node * SCENE_PER_UNIT.node)]],
            ["labelWrapTrailingSpace", [id("node.labelWrapTrailingSpace")]],
            ["labelWrapSkipEndSpace", [id("node.labelWrapSkipEndSpace")]],
            ["labelWrapUnkerned", [id("node.labelWrapUnkerned")]],
            ["labelWrapEllipsis", [id("node.labelWrapEllipsis")]],
            ["labelWrapAnywhere", [id("node.labelWrapAnywhere")]],
            ["labelWrapSpaceCount", [id("node.labelWrapSpaceCount")]],
            ["labelKeepBlankLines", [keepBlankLines("node")]],
            ["labelMaxLines", [id("node.labelMaxLines")]],
            ["labelMaxLinesEllipsis", [id("node.labelMaxLinesEllipsis")]],
            ["labelRunAlign", [id("node.labelRunAlign")]],
            ["labelFont", [label("labelFont")]],
            ["labelWeight", [label("labelWeight")]],
            ["labelTextAlign", [label("labelTextAlign")]],
            ["labelPosition", [location("node")]],
            ["labelItalic", [label("labelItalic")]],
            ["labelUnderline", [label("labelUnderline")]],
            ...labelBox,
            ...labelBoxShape,
            // a picture in the label (yEd's label icon), sized and placed in the label's units as its padding is
            ["labelImage", [picture("node.labelImage")]],
            ["labelImageWidth", [labelLength("node.labelImageWidth", false)]],
            ["labelImageHeight", [labelLength("node.labelImageHeight", false)]],
            ["labelImageOffsetX", [labelLength("node.labelImageOffsetX", false)]],
            ["labelImageOffsetY", [labelLength("node.labelImageOffsetY", false)]],
            ["labelBox", [label("labelBox")]],
            // moved in the scene's units, as a wrap width is
            ["labelOffsetX", [length("node.labelOffsetX", factors.node * SCENE_PER_UNIT.node)]],
            ["labelOffsetY", [length("node.labelOffsetY", factors.node * SCENE_PER_UNIT.node)]],
            ["labelShiftX", [label("labelShiftX")]],
            ["labelShiftY", [label("labelShiftY")]],
            ["labelShiftOf", [label("labelShiftOf")]],
            ["labelGapOf", [label("labelGapOf")]],
            ["labelTurnFirst", [label("labelTurnFirst")]],
            ["labelFit", [id("node.labelFit")]],
            ["labelPaddingX", [length("node.labelPaddingX")]],
            ["labelPaddingY", [length("node.labelPaddingY")]],
            ["labelFitSquare", [id("node.labelFitSquare")]],
            ["labelFitQuantum", [length("node.labelFitQuantum")]],
            ["labelFitImage", [length("node.labelFitImage")]],
            ["labelFitImagePadding", [length("node.labelFitImagePadding")]],
            // Screen pixels, so never scaled by the file's lengths.
            ["labelMinScreenSize", [id("node.labelMinScreenSize")]],
            ["labelMinNodeScreenSize", [id("node.labelMinNodeScreenSize")]],
            ["labelOnTop", [id("node.labelOnTop")]],
            [
                "labelAvoidOverlap",
                [
                    {
                        channel: "node.labelDeclutter",
                        convert: (value) => (value === true ? "size" : null),
                        identity: false,
                    },
                ],
            ],
        ]);
    }

    return new Map<string, readonly ChannelPlan[]>([
        ["color", [id("edge.color")]],
        ["opacity", [id("edge.opacity")]],
        ["width", [length("edge.width")]],
        // Screen pixels, so never scaled by the file's lengths.
        ["minScreenWidth", [id("edge.minScreenWidth")]],
        ["drawOrder", [id("edge.drawOrder")]],
        // in the line's own width units, as its width is
        ["outlineWidth", [length("edge.outlineWidth")]],
        // a multiple of the line's own width: no unit to convert
        ["outlineScale", [id("edge.outlineScale")]],
        ["outlineColor", [id("edge.outlineColor")]],
        ["outlineOpacity", [id("edge.outlineOpacity")]],
        ["outlineStyle", [table("edge.outlineStyle", OUTLINE_STYLES, LINE_STYLES_NEAREST)]],
        ["overlayColor", [id("edge.overlayColor")]],
        ["overlayOpacity", [id("edge.overlayOpacity")]],
        // in the line's own width units, as its width is
        ["overlayPadding", [length("edge.overlayPadding")]],
        ["gradientColors", [id("edge.gradientColors")]],
        ["gradientStops", [id("edge.gradientStops")]],
        ["strandColors", [id("edge.strandColors")]],
        // a ratio of two lengths, the strands' spacing over the line's width: no unit to convert
        ["strandSpacing", [id("edge.strandSpacing")]],
        ["gradientKind", [table("edge.gradientKind", GRADIENT_KINDS)]],
        ["lineStyle", [table("edge.style", LINE_STYLES, LINE_STYLES_NEAREST)]],
        // in the line's own widths, as the element draws a dash pattern
        ["dashLength", [id("edge.dashLength")]],
        ["dashGap", [id("edge.dashGap")]],
        ["dashArray", [id("edge.dashArray")]],
        // in the line's own width units, as its width is
        ["waveAmplitude", [length("edge.waveAmplitude")]],
        ["wavePeriod", [length("edge.wavePeriod")]],
        // a ratio of two widths: no unit to convert
        ["taper", [id("edge.taper")]],
        ["taperSource", [id("edge.taperSource")]],
        ["targetArrow", [table("edge.arrowHead", arrows)]],
        ["sourceArrow", [table("edge.arrowTail", arrows)]],
        ["targetArrowColor", [id("edge.arrowHeadColor")]],
        ["sourceArrowColor", [id("edge.arrowTailColor")]],
        ["targetArrowFillColor", [id("edge.arrowHeadFillColor")]],
        ["sourceArrowFillColor", [id("edge.arrowTailFillColor")]],
        ["midTargetArrow", [table("edge.arrowMiddleHead", arrows)]],
        ["midSourceArrow", [table("edge.arrowMiddleTail", arrows)]],
        ["midTargetArrowColor", [id("edge.arrowMiddleHeadColor")]],
        ["midSourceArrowColor", [id("edge.arrowMiddleTailColor")]],
        ["targetArrowImage", [id("edge.arrowHeadImage")]],
        ["sourceArrowImage", [id("edge.arrowTailImage")]],
        ["midTargetArrowImage", [id("edge.arrowMiddleHeadImage")]],
        [
            "arrowSize",
            [
                id("edge.arrowHeadSize"),
                id("edge.arrowTailSize"),
                id("edge.arrowMiddleHeadSize"),
                id("edge.arrowMiddleTailSize"),
            ],
        ],
        // An arrowhead's settled length and width along and across its line, drawn by the arrow size pass, which
        // reads each edge's arrow shape beside them
        ["sourceArrowExtent", []],
        ["targetArrowExtent", []],
        ["midSourceArrowExtent", []],
        ["midTargetArrowExtent", []],
        ["sourceArrowBreadth", []],
        ["targetArrowBreadth", []],
        ["midSourceArrowBreadth", []],
        ["midTargetArrowBreadth", []],
        // an open cap's outline, in the line's own width units, as its width is
        ["targetArrowOutlineWidth", [length("edge.arrowHeadOutlineWidth")]],
        ["sourceArrowOutlineWidth", [length("edge.arrowTailOutlineWidth")]],
        ["midTargetArrowOutlineWidth", [length("edge.arrowMiddleHeadOutlineWidth")]],
        ["midSourceArrowOutlineWidth", [length("edge.arrowMiddleTailOutlineWidth")]],
        // Not drawn on their own: graph-io folds them into an arrowhead's extent and breadth
        ["sourceArrowSize", []],
        ["sourceArrowLength", []],
        ["targetArrowLength", []],
        ["sourceArrowWidth", []],
        ["targetArrowWidth", []],
        ["targetArrowImageWidth", []],
        ["targetArrowImageHeight", []],
        ["sourceArrowImageWidth", []],
        ["sourceArrowImageHeight", []],
        ["midTargetArrowImageWidth", []],
        ["midTargetArrowImageHeight", []],
        ["arrowPosition", [id("edge.arrowHeadPosition"), id("edge.arrowTailPosition")]],
        ["targetArrowGap", [id("edge.arrowHeadGap")]],
        ["sourceArrowGap", [id("edge.arrowTailGap")]],
        ["targetArrowSide", [id("edge.arrowHeadSide")]],
        ["sourceArrowSide", [id("edge.arrowTailSide")]],
        // each part drawn at the size its word gives, where it gives one
        ["targetArrowParts", [stack("edge.arrowHeadStack")]],
        ["sourceArrowParts", [stack("edge.arrowTailStack")]],
        ["curved", [id("edge.curvature")]],
        ["bends", [id("edge.bends")]],
        // Drawn in the scene's units, in proportion to the nodes it spaces the edges by.
        ["fanSpacing", [length("edge.fanSpacing", factors.node * SCENE_PER_UNIT.node)]],
        // in fan spacings: no unit to convert
        ["fanSlot", [id("edge.fanSlot")]],
        ["fanFrom", [table("edge.fanFrom", FAN_FROM)]],
        ["fanned", [id("edge.fanned")]],
        ["bendCurve", [table("edge.bendCurve", BEND_CURVES)]],
        // a multiple of the distance between the nodes: no unit to convert
        ["arcRadius", [id("edge.arcRadius")]],
        // A support point's numbers are the file's, in its own units; the unit says how long one is in the scene.
        [
            "supportModel",
            [
                table("edge.supportModel", SUPPORT_MODELS),
                {
                    channel: "edge.supportUnit",
                    convert: (value) => (typeof value === "string" ? round(factors.scene ?? 1) : null),
                    identity: false,
                },
            ],
        ],
        ["supportSpringLength", [id("edge.supportSpringLength")]],
        ["supportSpringConstant", [id("edge.supportSpringConstant")]],
        ["supportRepulsion", [id("edge.supportRepulsion")]],
        ["supportCentralGravity", [id("edge.supportCentralGravity")]],
        ["supportScale", [table("edge.supportScale", SUPPORT_SCALES)]],
        ["nodeGap", [length("edge.nodeGap", factors.node * SCENE_PER_UNIT.node)]],
        ["sourceNodeGap", [length("edge.sourceNodeGap", factors.node * SCENE_PER_UNIT.node)]],
        ["targetNodeGap", [length("edge.targetNodeGap", factors.node * SCENE_PER_UNIT.node)]],
        ["sourcePort", [id("edge.sourcePort")]],
        ["targetPort", [id("edge.targetPort")]],
        ["label", [id("edge.label")]],
        ["tooltip", [id("edge.tooltip")]],
        ["targetLabel", [id("edge.arrowHeadText")]],
        ["sourceLabel", [id("edge.arrowTailText")]],
        ["xlabel", [id("edge.xlabel")]],
        // Along the line, in the scene's units, as a node's lengths are.
        ["targetLabelOffset", [length("edge.arrowHeadTextDistance", factors.node * SCENE_PER_UNIT.node)]],
        ["sourceLabelOffset", [length("edge.arrowTailTextDistance", factors.node * SCENE_PER_UNIT.node)]],
        ["targetLabelOffsetX", [length("edge.arrowHeadTextOffsetX", factors.node * SCENE_PER_UNIT.node)]],
        ["targetLabelOffsetY", [length("edge.arrowHeadTextOffsetY", factors.node * SCENE_PER_UNIT.node)]],
        ["sourceLabelOffsetX", [length("edge.arrowTailTextOffsetX", factors.node * SCENE_PER_UNIT.node)]],
        ["sourceLabelOffsetY", [length("edge.arrowTailTextOffsetY", factors.node * SCENE_PER_UNIT.node)]],
        ["targetLabelRotation", [id("edge.arrowHeadTextRotation")]],
        ["sourceLabelRotation", [id("edge.arrowTailTextRotation")]],
        // an end label's own face, apart from the label's; written after the label's own, so it wins at that end
        ["targetLabelSize", labelSize("edge.arrowHeadTextSize", "edge.arrowHeadTextLetterSize")],
        ["sourceLabelSize", labelSize("edge.arrowTailTextSize", "edge.arrowTailTextLetterSize")],
        ["targetLabelScreenSize", screenSize("edge.arrowHeadTextSize")],
        ["sourceLabelScreenSize", screenSize("edge.arrowTailTextSize")],
        ["targetLabelColor", [id("edge.arrowHeadTextColor")]],
        ["sourceLabelColor", [id("edge.arrowTailTextColor")]],
        ["targetLabelFont", [id("edge.arrowHeadTextFont")]],
        ["sourceLabelFont", [id("edge.arrowTailTextFont")]],
        ["targetLabelWeight", [id("edge.arrowHeadTextWeight")]],
        ["sourceLabelWeight", [id("edge.arrowTailTextWeight")]],
        ["targetLabelOpacity", [id("edge.arrowHeadTextOpacity")]],
        ["sourceLabelOpacity", [id("edge.arrowTailTextOpacity")]],
        ["labelColor", [label("labelColor")]],
        ["labelSize", labelSize("edge.labelSize", "edge.labelLetterSize")],
        ["labelScreenSize", screenSize("edge.labelSize")],
        ["labelFont", [label("labelFont")]],
        ["labelWeight", [label("labelWeight")]],
        ["labelTextAlign", [label("labelTextAlign")]],
        ["labelPosition", [location("edge")]],
        ["labelItalic", [label("labelItalic")]],
        ["labelUnderline", [label("labelUnderline")]],
        // in the scene's units, as a node label's wrap width is
        ["labelWrapWidth", [length("edge.labelWrapWidth", factors.node * SCENE_PER_UNIT.node)]],
        ["labelWrapEllipsis", [id("edge.labelWrapEllipsis")]],
        ["labelWrapAnywhere", [id("edge.labelWrapAnywhere")]],
        ["labelWrapSpaceCount", [id("edge.labelWrapSpaceCount")]],
        ["labelKeepBlankLines", [keepBlankLines("edge")]],
        ["labelMaxLines", [id("edge.labelMaxLines")]],
        ["labelMaxLinesEllipsis", [id("edge.labelMaxLinesEllipsis")]],
        ["labelRunAlign", [id("edge.labelRunAlign")]],
        ...labelBox,
        // its lengths in label units, as its padding is
        [
            "labelTable",
            [
                {
                    channel: "edge.labelTable",
                    convert: (value) => labelTableForElement(value, labelScale, imageBase),
                    identity: false,
                },
            ],
        ],
        ...labelBoxShape,
        // moved in the scene's units, as a wrap width is
        ["labelOffsetX", [length("edge.labelOffsetX", factors.node * SCENE_PER_UNIT.node)]],
        ["labelOffsetY", [length("edge.labelOffsetY", factors.node * SCENE_PER_UNIT.node)]],
        ["labelShiftX", [label("labelShiftX")]],
        ["labelShiftY", [label("labelShiftY")]],
        ["labelShiftOf", [label("labelShiftOf")]],
        ["labelMinScreenSize", [id("edge.labelMinScreenSize")]],
        ["labelOnTop", [id("edge.labelOnTop")]],
    ]);
}

/** Channels a file's styles reach in passes of their own, outside the per-property plans. */
const PASS_CHANNELS: readonly Channel[] = ["node.size", "node.width", "node.height", "node.opacity", "node.zIndex"];

/**
 * Every channel a file's styles can be translated into: what loading a file with styles may write
 * to a layer. A style editor that offers every style a file can carry reads this list.
 * @returns The channels, once each, nodes first.
 * @since 3.63.0
 */
export function fileStyleChannels(): readonly Channel[] {
    const found = new Set<Channel>();
    for (const kind of ["node", "edge"] as const) {
        for (const screenLabels of [false, true]) {
            for (const plans of channelPlans(kind, KEPT, screenLabels).values()) {
                for (const plan of plans) {
                    found.add(plan.channel);
                }
            }
        }
    }
    for (const channel of PASS_CHANNELS) {
        found.add(channel);
    }
    const nodes = [...found].filter((channel) => channel.startsWith("node."));
    return [...nodes, ...[...found].filter((channel) => !channel.startsWith("node."))];
}

/** The element's curve through bends for each neutral one. */
const BEND_CURVES: ReadonlyMap<string, string> = new Map([
    ["corners", "corners"],
    ["midpoints", "midpoints"],
    ["midpoints-headroom", "midpoints-headroom"],
    ["bezier", "bezier"],
    ["arc", "arc"],
]);

/** Where the element measures a fan's bow from, for each neutral one. */
const FAN_FROM: ReadonlyMap<string, string> = new Map([
    ["centers", "centers"],
    ["outlines", "outlines"],
]);

/** The element's support force law for each neutral one. */
const SUPPORT_MODELS: ReadonlyMap<string, string> = new Map([
    ["barnesHut", "barnesHut"],
    ["forceAtlas2", "forceAtlas2"],
]);

/** The element's support scale for each neutral one: a file's own units, or the drawing's. */
const SUPPORT_SCALES: ReadonlyMap<string, string> = new Map([["drawing", "drawing"]]);

/** The element's node gradient kind for each neutral one. */
const NODE_GRADIENT_KINDS: ReadonlyMap<string, string> = new Map([
    ["linear", "linear"],
    ["radial", "radial"],
]);

/** The element's gradient kind for each neutral one. */
const GRADIENT_KINDS: ReadonlyMap<string, string> = new Map([
    ["linear", "linear"],
    ["radial", "radial"],
    ["none", "none"],
]);

/**
 * How deep along its line an element cap of a neutral arrow shape is, as a fraction of its size's
 * length, where it is not the whole length (FilledArrowRenderer: a tee is 0.5 deep).
 */
const CAP_DEPTH: ReadonlyMap<string, number> = new Map([["tee", 0.5]]);

/**
 * How wide an element cap of a neutral arrow shape is across its line, as a fraction of its depth
 * (FilledArrowRenderer). The triangle, the inverted triangle, the vee and the diamond are drawn in
 * the writing program's triangle proportions (`ToolArrowhead.aspect`), the others where the program
 * states theirs.
 */
const CAP_ASPECT: ReadonlyMap<string, number> = new Map([
    ["triangle", EDGE_CONSTANTS.NORMAL_ARROW_ASPECT],
    ["triangle-open", EDGE_CONSTANTS.NORMAL_ARROW_ASPECT],
    ["vee", EDGE_CONSTANTS.NORMAL_ARROW_ASPECT],
    ["inverted", EDGE_CONSTANTS.NORMAL_ARROW_ASPECT],
    ["diamond", EDGE_CONSTANTS.NORMAL_ARROW_ASPECT],
    // the crow's three prongs, as wide as the triangle (FilledArrowRenderer.createCrow)
    ["crow", EDGE_CONSTANTS.NORMAL_ARROW_ASPECT],
    ["diamond-open", EDGE_CONSTANTS.NORMAL_ARROW_ASPECT],
    ["tee", 3],
    ["square", 1],
    ["circle", 1],
    ["circle-open", 1],
    // one arm of a vee, to one side of its line
    ["half", 0.4],
    ["half-open-flipped", 0.4],
    ["half-barb", 0.4],
    ["half-barb-flipped", 0.4],
    ["inverted-vee", EDGE_CONSTANTS.NORMAL_ARROW_ASPECT],
    ["open-box", 1],
    // a half disc or its arc, twice as wide as it is deep
    ["half-circle", 2],
    ["open-half-circle", 2],
    ["curve", 2],
    ["triangle-tee", 0.6],
    ["triangle-cross", 0.75],
    ["circle-triangle", 0.5],
    // a delta and a bar 1.5 across, 3 long
    ["cross-delta", 0.5],
    ["open-cross-delta", 0.5],
    // a picture on a square, stretched to its own width and length
    ["image", 1],
    ["open-vee", EDGE_CONSTANTS.NORMAL_ARROW_ASPECT],
    ["hollow-vee", EDGE_CONSTANTS.NORMAL_ARROW_ASPECT],
]);

/**
 * An arrowhead's size and width as the element's: its settled length along the line and width across it, in the
 * file's lengths, as multiples of the element cap's own length and proportions.
 * @param shape - The neutral arrow shape.
 * @param extent - Its length along the line, in the file's lengths.
 * @param breadth - Its width across the line, in the file's lengths, or null for the cap's own proportions.
 * @param scene - The scene units one unit of the file's lengths is drawn as.
 * @returns The size and the width (null for the cap's own), or null where the element draws no cap.
 */
function capSizeOf(
    shape: string,
    extent: number,
    breadth: number | null,
    scene: number,
): { size: number; width: number | null } | null {
    if ((ARROW_SHAPES.get(shape) ?? "none") === "none" || Number.isNaN(extent) || extent <= 0) {
        return null;
    }

    const size = round((extent * scene) / (EDGE_CONSTANTS.DEFAULT_ARROW_LENGTH * (CAP_DEPTH.get(shape) ?? 1)));
    const width = breadth === null ? null : round(breadth / extent / (CAP_ASPECT.get(shape) ?? 1));
    return { size, width: width === 1 ? null : width };
}

/**
 * A stacked cap's length along its line and width across it, in scene units, from the element's size and width: the
 * inverse of {@link capSizeOf} at one scene unit per file unit, so an export writes the row's proportions as read.
 * @param shape - The neutral arrow shape.
 * @param size - The element cap's size.
 * @param width - The element cap's width, or undefined for the cap's own proportions.
 * @returns The length, and the width (null for the cap's own proportions).
 */
export function capLengthOf(
    shape: string,
    size: number,
    width: number | undefined,
): { along: number; across: number | null } {
    const along = round(size * EDGE_CONSTANTS.DEFAULT_ARROW_LENGTH * (CAP_DEPTH.get(shape) ?? 1));
    return { along, across: width === undefined ? null : round(width * along * (CAP_ASPECT.get(shape) ?? 1)) };
}

/**
 * An end cap's `stack` from a neutral `targetArrowParts` value: each arrow shape the element draws as its cap type,
 * its side kept, and its size and width where the word gives them (`triangle:left*12x8`, in the file's lengths).
 * @param value - The parts, separated by spaces, each a shape optionally followed by `:left` or `:right` and by
 *     `*length` and `xwidth`.
 * @param scene - The scene units one unit of the file's lengths is drawn as.
 * @returns The `stack` value, or null for no part the element draws.
 */
function arrowStackOf(value: StyleValue | null, scene: number): string | null {
    if (typeof value !== "string") {
        return null;
    }

    const words = value
        .trim()
        .split(/\s+/)
        .flatMap((word) => {
            const [, shape, side, along, across] =
                /^(.+?)(?::(left|right))?(?:\*([\d.e+-]+)(?:x([\d.e+-]+))?)?$/.exec(word) ?? [];
            const type = ARROW_SHAPES.get(shape);
            if (type === undefined || type === "none") {
                return [];
            }

            const kept = side === undefined ? "" : `:${side}`;
            const breadth = across === undefined ? null : Number(across);
            const sized = capSizeOf(shape, Number(along), Number.isFinite(breadth) ? breadth : null, scene);
            if (sized === null) {
                return [`${type}${kept}`];
            }
            const width = sized.width === null ? "" : `x${String(sized.width)}`;
            return [`${type}${kept}*${String(sized.size)}${width}`];
        });
    return words.length === 0 ? null : words.join(" ");
}

/** The neutral properties that fix a label's size on screen. */
const SCREEN_LABEL_SIZES: readonly StyleProperty[] = [
    "labelScreenSize",
    "sourceLabelScreenSize",
    "targetLabelScreenSize",
] as StyleProperty[];

/** The properties the element draws nothing for, per kind. */
const NOT_DRAWN: Readonly<Record<StyleTarget, ReadonlySet<string>>> = {
    node: new Set(),
    edge: new Set(),
};

/** The properties the translation draws in passes of their own, per kind. */
const COMPOSITE: Readonly<Record<StyleTarget, ReadonlySet<string>>> = {
    node: new Set(["width", "height", "fillOpacity", "opacity", "visible", "labelRuns"]),
    edge: new Set(["visible", "labelRuns"]),
};

/**
 * The label markup tags a run's fields are drawn with (the label's own markup: `<bold>`, `<italic>`, `<font>`,
 * `<color>`), each with its value ("" for none).
 * @param run - the run
 * @returns the tags
 */
function runTags(run: Record<string, unknown>): [string, string][] {
    const tags: [string, string][] = [];
    if (run.weight === "bold") {
        tags.push(["bold", ""]);
    }
    if (run.italic === true) {
        tags.push(["italic", ""]);
    }
    if (typeof run.font === "string" && !/['<>]/.test(run.font)) {
        tags.push(["font", run.font]);
    }
    if (typeof run.color === "string" && /^#[0-9a-f]{6}$/i.test(run.color)) {
        tags.push(["color", run.color]);
    }
    return tags;
}

/**
 * A label drawn in runs of styles of their own (the neutral `labelRuns`, a JSON array of runs) as the label markup
 * the element draws: each run's words in the tags of its weight, slant, face and color, every line of a run tagged
 * on its own (the markup does not carry across a line break), and its size and its `shift` (how far below the line it
 * is drawn, in the units of its size) as shares of the label's.
 * @param runs - the runs, as JSON
 * @param size - the label's own size, in the runs' unit, or null when it has none
 * @returns the label with its markup, or null when the runs cannot be read
 */
export function labelRunsMarkup(runs: unknown, size: unknown = null): string | null {
    let parsed: unknown;
    try {
        parsed = typeof runs === "string" ? JSON.parse(runs) : null;
    } catch {
        return null;
    }
    if (!Array.isArray(parsed)) {
        return null;
    }
    return parsed
        .map((run: unknown) => {
            if (typeof run !== "object" || run === null || typeof (run as { text?: unknown }).text !== "string") {
                return "";
            }
            const r = run as Record<string, unknown>;
            const tags = runTags(r);
            // a run's size, and how far below the line it is drawn, as shares of the label's own size
            const share = (v: number): string => `${String(Math.round((v / (size as number)) * 1e4) / 100)}%`;
            if (typeof r.size === "number" && typeof size === "number" && size > 0 && r.size !== size) {
                tags.push(["size", share(r.size)]);
            }
            if (typeof r.shift === "number" && r.shift !== 0 && typeof size === "number" && size > 0) {
                // a program moves the run and leaves its line where it was (Graphviz's SUB and SUP, vis-network's vadjust)
                tags.push(["nudge", share(r.shift)]);
            }
            const open = tags.map(([tag, v]) => (v === "" ? `<${tag}>` : `<${tag}='${v}'>`)).join("");
            const close = tags
                .map(([tag]) => `</${tag}>`)
                .reverse()
                .join("");
            return (r.text as string)
                .split("\n")
                .map((line) => (line === "" || tags.length === 0 ? line : `${open}${line}${close}`))
                .join("\n");
        })
        .join("");
}

/** The lengths of a table and of its cells, scaled as the file's other lengths are. */
const TABLE_LENGTHS = [
    "border",
    "cellBorder",
    "cellSpacing",
    "cellPadding",
    "width",
    "height",
    "padding",
    "imagePixel",
    "textPixel",
    "radius",
] as const;

/**
 * A table label (the neutral `labelTable`, JSON with lengths in the file's units and each line's text as runs) as
 * the element draws one (`node.labelTable`): its lengths scaled, each line's runs as label markup, each picture's pixel
 * one file length across.
 * ponytail: a run's own point size is not carried (its markup is a share of the label's size, which this value does
 * not know); carry the table's label size when a file sizes the text of its cells.
 * @param value - the table, as JSON
 * @param factor - the scene's lengths per file length
 * @param imageBase - the URL a picture's relative path is resolved against, or undefined
 * @returns the element's table, as JSON, or null when the value is not a table
 */
export function labelTableForElement(value: unknown, factor: number, imageBase?: string): string | null {
    if (typeof value !== "string") {
        return null;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(value);
    } catch {
        return null;
    }
    const table = (t: unknown, depth: number): unknown => {
        if (typeof t !== "object" || t === null || depth > 8) {
            return null;
        }
        const out: Record<string, unknown> = { ...(t as Record<string, unknown>) };
        for (const key of TABLE_LENGTHS) {
            if (typeof out[key] === "number") {
                out[key] = round(out[key] * factor);
            }
        }
        if (Array.isArray(out.rows)) {
            out.rows = out.rows.map((row: unknown) => {
                const r = typeof row === "object" && row !== null ? (row as Record<string, unknown>) : {};
                const cells = Array.isArray(r.cells) ? r.cells : [];
                return { ...r, cells: cells.map((c: unknown) => cellFor(c, depth)) };
            });
        }
        return out;
    };
    const cellFor = (c: unknown, depth: number): unknown => {
        const out = table(c, depth) as Record<string, unknown> | null;
        if (out === null) {
            return {};
        }
        delete out.rows;
        if (out.table !== undefined) {
            out.table = table(out.table, depth + 1);
        }
        // a picture drawn at its own size draws each of its pixels one of the file's lengths across, as `image` does
        const image = out.image as { src?: unknown } | undefined;
        if (image !== undefined) {
            out.image =
                typeof image === "object" && image !== null && typeof image.src === "string"
                    ? { ...image, src: pictureUrl(image.src, imageBase), pixelSize: round(factor) }
                    : undefined;
        }
        if (Array.isArray(out.lines)) {
            out.lines = out.lines.map((line: unknown) => {
                const l = typeof line === "object" && line !== null ? (line as Record<string, unknown>) : {};
                const text = labelRunsMarkup(JSON.stringify(l.runs ?? [])) ?? "";
                return typeof l.align === "string" ? { text, align: l.align } : { text };
            });
        }
        return out;
    };
    const out = table(parsed, 0) as Record<string, unknown> | null;
    return out !== null && Array.isArray(out.rows) ? JSON.stringify(out) : null;
}

/**
 * A number at 12 significant digits, so a length scaled by a factor compares as the same value
 * however it was computed.
 * @param value - The number.
 * @returns It, rounded.
 */
function round(value: number): number {
    return Number(value.toPrecision(12));
}

/**
 * The median of positive numbers.
 * @param values - The numbers, nulls among them.
 * @returns The median, or null when there is none.
 */
function median(values: readonly unknown[]): number | null {
    const kept = values
        .filter((value): value is number => typeof value === "number" && value > 0)
        .sort((a, b) => a - b);
    if (kept.length === 0) {
        return null;
    }

    const middle = Math.floor(kept.length / 2);
    return kept.length % 2 === 1 ? kept[middle] : (kept[middle - 1] + kept[middle]) / 2;
}

/**
 * Turn a file's styles into layers.
 * @param input - The styles, the graph and the load's choices.
 * @returns The layers, the values they read and what the translation met.
 */
export function translateFileStyles(input: TranslateInput): Translation {
    const { extracted } = input;
    const notes = new Notes();
    for (const note of extracted.styles.notes) {
        notes.keep(note);
    }

    const columns: Record<StyleTarget, Map<string, (StyleScalar | null)[]>> = { node: new Map(), edge: new Map() };
    const byKind: Record<StyleTarget, TranslatedLayer[]> = { node: [], edge: [] };
    const predicted: Record<StyleTarget, ReadonlyMap<Channel, readonly unknown[]> | null> = { node: null, edge: null };
    const factors = lengthFactors(input);
    for (const kind of ["node", "edge"] as const) {
        const translation = new KindTranslation(input, kind, factors, notes, columns[kind]);
        byKind[kind].push(...translation.run());
        predicted[kind] = translation.predicted;
    }

    const layers = inRuleOrder(byKind, extracted.styles.rules);

    const { background, rotation } = extracted.styles.graph;
    return {
        layers,
        columns,
        background: typeof background === "string" ? background : null,
        rotation: typeof rotation === "number" && rotation % 360 !== 0 ? ((rotation % 360) + 360) % 360 : null,
        notes: notes.list(),
        predicted,
        sceneScale: factors.scene,
    };
}

/**
 * The layers of both kinds in the order of the rules they stand for, across both kinds: an edge rule
 * below a node rule stays below it. Each kind keeps its own order.
 * @param byKind - The layers of each kind, in their order.
 * @param rules - The file's rules, bottom first.
 * @returns The layers, bottom first.
 */
function inRuleOrder(
    byKind: Record<StyleTarget, readonly TranslatedLayer[]>,
    rules: readonly StyleRule[],
): TranslatedLayer[] {
    const at = new Map(rules.map((rule, index) => [`${rule.target}\u0000${rule.id}`, index]));
    // A layer made from no one rule sits where the layer before it does.
    const ranks = (kind: StyleTarget): number[] => {
        let last = -1;
        return byKind[kind].map((layer) => {
            const key = layer.ruleId;
            last = (typeof key === "string" ? at.get(`${kind}\u0000${key}`) : undefined) ?? last;
            return last;
        });
    };
    const node = ranks("node");
    const edge = ranks("edge");
    const out: TranslatedLayer[] = [];
    let i = 0;
    let j = 0;
    while (i < node.length || j < edge.length) {
        if (j >= edge.length || (i < node.length && node[i] <= edge[j])) {
            out.push(byKind.node[i++]);
        } else {
            out.push(byKind.edge[j++]);
        }
    }

    return out;
}

/**
 * The scene units one unit of each kind of length channel is drawn as in 2D, so every length of a
 * file can be put in one unit.
 */
export const SCENE_PER_UNIT = {
    /** `node.size`, its width and height and `node.borderWidth`: NODE_EXTENT_PER_SIZE (meshes/NodeMesh.ts). */
    node: 1.5,
    /** `edge.width`: a 2D line is `width / 40` scene units wide (meshes/EdgeMesh.ts). */
    edge: 1 / 40,
} as const;

/**
 * How a label is drawn (meshes/RichTextLabel.ts): one line's plane is `sizePx / 48` scene units
 * tall, and the canvas it is drawn on is a line box of LINE x `sizePx` (the line height, 1.2, times
 * the font's ascent and descent, about 1.11 em) plus MARGIN pixels of margin. So the letters are
 * `sizePx^2 / (48 (LINE sizePx + MARGIN))` scene units tall, which is not in proportion to `sizePx`.
 */
const LABEL = { perScene: 48, line: 1.33, margin: 10 } as const;

/** The element's own label size (`sizePx`) when the base styles give none (RichTextStyle's `fontSize`). */
const DEFAULT_LABEL_PX = 48;

/**
 * How tall a label of a `sizePx` draws its letters, in scene units: the inverse of `labelSizePx`.
 * @param sizePx - The label's `sizePx`.
 * @returns The height of its letters (one font size) in the scene.
 */
export function labelLetterHeight(sizePx: number): number {
    return (sizePx * sizePx) / (LABEL.perScene * (LABEL.line * sizePx + LABEL.margin));
}

/**
 * The `sizePx` that draws a label's letters a given height in the scene: the root of
 * `sizePx^2 = perScene * em * (line * sizePx + margin)`.
 * @param em - How tall the letters are to be, in scene units.
 * @returns The size.
 */
function labelSizePx(em: number): number {
    const a = LABEL.perScene * LABEL.line * em;
    return (a + Math.sqrt(a * a + 4 * LABEL.perScene * LABEL.margin * em)) / 2;
}

/** What the file's lengths are multiplied by, per kind of channel, and the scene units one file unit is. */
interface LengthFactors {
    /** Node sizes, widths, heights and border widths. */
    readonly node: number;
    /** Edge widths. */
    readonly edge: number;
    /**
     * The `sizePx` that draws a label of a file size as tall as the file draws it beside its nodes,
     * of nodes and of edges; null when sizes are kept. Not one factor: a label's letters are not in
     * proportion to its `sizePx` (see LABEL), so each size, and each point of a mapping, is
     * converted on its own.
     */
    readonly label: ((size: number) => number) | null;
    /**
     * The scene units one file unit of label size is drawn as, for `labelLetterSize`: the letters' own height, whatever
     * the font's line height; null when sizes are kept.
     */
    readonly letter: number | null;
    /** The scene units one file unit is drawn as; null when lengths are kept as the file has them. */
    readonly scene: number | null;
}

/** The factors that keep every length as the file has it. */
const KEPT: LengthFactors = { node: 1, edge: 1, label: null, letter: null, scene: null };

/**
 * What the file's lengths are multiplied by: ONE scale for every length (issue #2322), chosen so
 * the file's median node, by its larger side, is drawn at the element's own node size (or, when the file sizes no node,
 * its median edge at the element's edge width), and converted to each channel's unit.
 * @param input - The translation's input.
 * @returns The factors: all 1 when lengths are kept as the file has them.
 */
function lengthFactors(input: TranslateInput): LengthFactors {
    // Lengths already in the drawing's own units are kept.
    if (input.options.lengths === "file" || input.extracted.styles.lengths?.units === "scene") {
        return KEPT;
    }

    const scene = sceneScaleOf(input);
    // No length to scale by, or a degenerate median (1e-320, 1e308): the file's units are kept.
    if (!(Number.isFinite(scene) && scene > 0)) {
        return KEPT;
    }

    const keptLabels = input.options.labelSizes === "file";
    return {
        node: scene / SCENE_PER_UNIT.node,
        edge: scene / SCENE_PER_UNIT.edge,
        label: keptLabels ? null : (size) => labelSizePx(scene * size),
        letter: keptLabels ? null : scene,
        scene,
    };
}

/**
 * The scene units one file unit is drawn as, before it is checked: the file's median node at the element's node size,
 * else its median label at the element's label size, else its median edge at the element's edge width (or, with
 * `lengths: "spacing"`, the node spacing the styles state at the force layout's).
 * @param input - The translation's input.
 * @returns The scale, NaN when the file gives no length to scale by.
 */
function sceneScaleOf(input: TranslateInput): number {
    const { extracted, snapshot } = input;
    const resolved = (kind: StyleTarget, property: StyleProperty): readonly unknown[] =>
        extracted.styles.rules.some(
            (rule) =>
                rule.target === kind && (rule.set?.[property] !== undefined || rule.map?.[property] !== undefined),
        )
            ? resolveStyles(extracted, kind, property, snapshot)
            : [];
    // Each node's larger side, so a file of wide boxes is scaled by their width rather than by a
    // median that falls between the widths and the heights.
    const widths = resolved("node", "width");
    const heights = resolved("node", "height");
    const sides = (widths.length > 0 ? widths : heights).map((_, i) => {
        const sizes = [widths[i], heights[i]].filter((value): value is number => typeof value === "number");
        return sizes.length === 0 ? null : Math.max(...sizes);
    });
    const nodeMedian = median(sides);
    const nodeBase = defaultNodeStyle.shape?.size ?? 1;
    const edgeBase = defaultEdgeStyle.line?.width ?? 1;
    // Nodes sized by their labels alone (vis-network's box, ellipse and circle; Cytoscape.js's width: label) give
    // no side: their median label is drawn at the element's own label size, so such a node comes out about the
    // size of the element's own node with its label, as a file that sizes its nodes does.
    const labelMedian = nodeMedian === null ? median(resolved("node", "labelSize")) : null;
    const labelBase = DEFAULT_LABEL_PX;
    // The stated spacing says nothing about a file that stores its own positions: it is drawn as "median"
    const stated = extracted.styles.lengths?.spacing;
    const spacing =
        input.options.lengths === "spacing" && input.positionsStored !== true && stated !== undefined && stated > 0
            ? stated
            : null;
    if (spacing !== null) {
        return NGRAPH_SETTLED_SPACING / spacing;
    }
    if (nodeMedian !== null) {
        return (nodeBase * SCENE_PER_UNIT.node) / nodeMedian;
    }
    if (labelMedian !== null && sides.includes(0)) {
        return labelLetterHeight(labelBase) / labelMedian;
    }
    return (edgeBase * SCENE_PER_UNIT.edge) / (median(resolved("edge", "width")) ?? Number.NaN);
}

/** The translation of one kind's rules. */
class KindTranslation {
    readonly #input: TranslateInput;
    readonly #kind: StyleTarget;
    readonly #notes: Notes;
    /** Per code and property, the elements a conversion note already counted, so an element counts once. */
    readonly #counted = new Map<string, Set<number>>();
    readonly #columns: Map<string, (StyleScalar | null)[]>;
    readonly #factor: number;
    /** The scene units one unit of the file's lengths is drawn as. */
    readonly #scene: number;
    readonly #n: number;
    readonly #rules: readonly StyleRule[];
    readonly #plans: ReadonlyMap<string, readonly ChannelPlan[]>;
    readonly #built: Building[] = [];
    readonly #keys: Set<string>;
    readonly #matchCache = new Map<string, readonly boolean[]>();
    /** The layers rebuilt from layers graphty wrote, by the rule they stand for. */
    readonly #rebuilt = new Map<StyleRule, Building>();
    /** The kind a layer graphty wrote had, by rule id, where its rule is drawn by the neutral rule. */
    readonly #kinds = new Map<string, LayerKind>();
    #scopeKey: string | null = null;
    /** The `data.` paths the reader put a column of the file at; undefined until first asked. */
    #heldPaths: ReadonlySet<string> | undefined = undefined;
    /** The `data.` paths whose column any rule of this kind reads from graph-io's copy; undefined until first asked. */
    #copiedPaths: ReadonlySet<string> | undefined = undefined;
    /** What the layers paint, once `run()` has run; null when a rebuilt layer's painting is unknown. */
    predicted: ReadonlyMap<Channel, readonly unknown[]> | null = null;

    /**
     * Set up the translation of one kind.
     * @param input - The translation's input.
     * @param kind - The kind translated.
     * @param factors - What the file's lengths are multiplied by.
     * @param notes - Where notes go.
     * @param columns - Where the values the layers read go.
     */
    constructor(
        input: TranslateInput,
        kind: StyleTarget,
        factors: LengthFactors,
        notes: Notes,
        columns: Map<string, (StyleScalar | null)[]>,
    ) {
        this.#input = input;
        this.#kind = kind;
        this.#factor = factors[kind];
        this.#notes = notes;
        this.#columns = columns;
        this.#n = kind === "node" ? input.snapshot.nodeCount : input.snapshot.edgeCount;
        this.#scene = factors.scene ?? 1;
        this.#keys = new Set(input.extracted.columns[kind].keys());
        const rules = input.extracted.styles.rules.filter((rule) => rule.target === kind);
        const screenLabels = rules.some((rule) =>
            SCREEN_LABEL_SIZES.some((p) => rule.set?.[p] !== undefined || rule.map?.[p] !== undefined),
        );
        this.#plans = channelPlans(kind, factors, screenLabels, input.options.imageBaseUrl);
        this.#rules = rules.filter((rule, at) => !this.#drawnByDefault(rule, rules.slice(0, at)));
    }

    /**
     * Translate, fold to the bound and return the layers.
     * @returns The layers, bottom first.
     */
    run(): TranslatedLayer[] {
        this.#rules.forEach((rule, bucket) => {
            this.#rule(rule, bucket);
        });
        this.#composites();
        this.#visibility();
        this.#nesting();

        const ordered = [...this.#built].filter(
            (layer) => Object.keys(layer.spec.set).length + Object.keys(layer.spec.encode).length > 0,
        );
        // Stable by bucket: a later pass's layer of rule i still sits below every layer of rule i+1.
        ordered.sort((a, b) => a.bucket - b.bucket);

        const held = new Set(
            this.#rules.flatMap((rule) =>
                rule.origin === "declared" && (rule.role === "group" || rule.role === "mapping") ? [rule.id] : [],
            ),
        );
        const { layers, folded } = foldToCap(mergeLikeLayers(ordered, this.#n, held), this.#n, (run, paint) =>
            this.#folded(run, paint),
        );
        if (folded > 0) {
            this.#notes.add(FILE_STYLE_TRANSLATION_ISSUE.LAYERS_FOLDED, this.#kind, null, folded);
        }

        this.predicted = this.#predict(layers as readonly Building[]);
        return layers.map((layer) => {
            const { spec } = layer;
            const out: Record<string, unknown> = { ...spec };
            if (spec.set !== undefined && Object.keys(spec.set).length === 0) {
                delete out.set;
            }

            if (spec.encode !== undefined && Object.keys(spec.encode).length === 0) {
                delete out.encode;
            }

            const { fallback, ruleId } = layer as Building;
            return {
                spec: out as unknown as LayerSpec,
                ...(ruleId === undefined ? {} : { ruleId }),
                ...(fallback === undefined ? {} : { fallback }),
            };
        });
    }

    /**
     * What a stack of layers paints per channel and element: the topmost layer that paints wins,
     * and a label's fields merge into its label style, field by field, as the repaint stacks them.
     * @param layers - The layers, bottom first.
     * @returns The values, or null when a layer's painting is unknown.
     */
    #predict(layers: readonly Building[]): Map<Channel, unknown[]> | null {
        const out = new Map<Channel, unknown[]>();
        const column = (channel: Channel): unknown[] => {
            let held = out.get(channel);
            if (held === undefined) {
                held = new Array<unknown>(this.#n).fill(null);
                out.set(channel, held);
            }

            return held;
        };
        for (const layer of layers) {
            const drawn = layer.drawn ?? layer.paint;
            if (drawn === null || drawn === undefined) {
                return null;
            }

            for (const [channel, values] of drawn) {
                const field = labelFieldOf(channel);
                const into = field?.into ?? channel;
                const whole = field === undefined && channelDescriptor(channel)?.accepts === "labelStyle";
                const held = column(into);
                values.forEach((value, i) => {
                    if (value === null || value === undefined) {
                        return;
                    }

                    if (field !== undefined) {
                        held[i] = mergeLabelStyle(held[i], labelPatchOf(field.field, value));
                    } else if (whole) {
                        held[i] = mergeLabelStyle(held[i], value);
                    } else {
                        held[i] = value;
                    }
                });
            }
        }

        return out;
    }

    // -----------------------------------------------------------------------------------------
    // Columns and paths
    // -----------------------------------------------------------------------------------------

    /**
     * A key no column of the load holds yet.
     * @param base - What the key says.
     * @returns The key, `el.<base>` with a number after it when that is taken.
     */
    #freshKey(base: string): string {
        let key = `el.${base}`;
        let n = 2;
        while (this.#keys.has(key)) {
            key = `el.${base}.${String(n)}`;
            n++;
        }

        this.#keys.add(key);
        return key;
    }

    /**
     * Keep a column of values and give the path a layer reads it at.
     * @param key - The key.
     * @param values - The values by element index.
     * @returns The path.
     */
    #keep(key: string, values: readonly unknown[]): Path {
        let column = this.#columns.get(key);
        if (column === undefined) {
            column = Array.from({ length: this.#n }, (_unused, i) => {
                const value = values[i];
                return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
                    ? value
                    : null;
            });
            this.#columns.set(key, column);
        }

        return this.#input.columnPath(this.#kind, key, column);
    }

    /**
     * Keep values under a new key.
     * @param base - What the key says.
     * @param values - The values by element index.
     * @returns The path.
     */
    #keepNew(base: string, values: readonly unknown[]): Path {
        return this.#keep(this.#freshKey(base), values);
    }

    /**
     * The values of a column reference, by element index, as graph-io reads them.
     * @param ref - The reference.
     * @param source - The styles the reference belongs to.
     * @returns The values, or null when nothing holds the column.
     */
    #values(ref: ColumnRef, source: ExtractedStyles): readonly unknown[] | null {
        const { snapshot } = this.#input;
        if ("style" in ref) {
            return source.columns[this.#kind].get(ref.style) ?? null;
        }

        if ("computed" in ref) {
            if (this.#kind !== "node") {
                return null;
            }

            if (ref.computed === "indegree") {
                return Array.from(snapshot.inDegree());
            }

            return Array.from(ref.computed === "outdegree" ? snapshot.outDegree() : snapshot.degree());
        }

        if (!("data" in ref)) {
            return null;
        }

        const table = this.#kind === "node" ? snapshot.nodes : snapshot.edges;
        if (!table.has(ref.data)) {
            return null;
        }

        return Array.from({ length: this.#n }, (_unused, i) => plain(table.value(ref.data, i)));
    }

    /**
     * The path a layer reads a column reference at, exactly as graph-io reads it.
     * @param ref - The reference.
     * @param source - The styles the reference belongs to.
     * @param tag - What a copied column's key says.
     * @returns The path, or null when the column holds nothing.
     */
    #pathOf(ref: ColumnRef, source: ExtractedStyles, tag: string): Path | null {
        if ("style" in ref) {
            const values = source.columns[this.#kind].get(ref.style);
            if (values === undefined) {
                return null;
            }

            return source === this.#input.extracted
                ? this.#keep(ref.style, values)
                : this.#keepNew(`${tag}.${ref.style}`, values);
        }

        if ("computed" in ref) {
            return this.#kind === "node" ? computedPath(ref.computed) : null;
        }

        if (!("data" in ref)) {
            return null;
        }

        const path = this.#input.dataPath(this.#kind, ref.data);
        if (path !== null) {
            return path;
        }

        // The reader left the column out, nested it or changed it: its values, kept per element.
        const values = this.#values(ref, source);
        return values === null ? null : this.#keepNew(`data.${String(this.#columns.size)}`, values);
    }

    // -----------------------------------------------------------------------------------------
    // Selectors
    // -----------------------------------------------------------------------------------------

    /**
     * Which elements a predicate matches, as graph-io reads it.
     * @param where - The predicate.
     * @param source - The styles it belongs to.
     * @returns Per element, whether it matches.
     */
    #matches(where: Predicate, source: ExtractedStyles): readonly boolean[] {
        const key = `${source === this.#input.extracted ? "" : "sub:"}${JSON.stringify(where)}`;
        const held = this.#matchCache.get(key);
        if (held !== undefined) {
            return held;
        }

        const out = matchPredicate(source, this.#kind, where, this.#input.snapshot);
        this.#matchCache.set(key, out);
        return out;
    }

    /**
     * The selector of a predicate: short, and exactly what graph-io matches, or a membership
     * value written onto the elements.
     * @param where - The predicate.
     * @param source - The styles it belongs to.
     * @param id - The rule, for the membership key.
     * @returns The selector.
     */
    #selectorOf(where: Predicate, source: ExtractedStyles, id: string): Selector {
        if ("all" in where && where.all) {
            return this.#scoped({ match: "everything" });
        }

        const match = this.#matches(where, source);
        if (termsOf(where) <= MAX_TERMS) {
            const built = this.#expression(where, source);
            if (built?.test.every((value, i) => value === match[i])) {
                return this.#scoped(built.selector);
            }
        }

        const path = this.#keepNew(
            `where.${id}`,
            match.map((value) => (value ? true : null)),
        );
        return this.#scoped({ match: "has", path });
    }

    /**
     * A predicate as the element's expression language, with what that expression matches.
     * @param where - The predicate.
     * @param source - The styles it belongs to.
     * @returns The selector and its matches, or null when the predicate cannot be written.
     */
    #expression(where: Predicate, source: ExtractedStyles): { selector: Selector; test: boolean[] } | null {
        if ("has" in where && !("data" in where.has)) {
            const path = this.#pathOf(where.has, source, "has");
            const values = this.#values(where.has, source);
            if (path === null || values === null) {
                return null;
            }

            return {
                selector: { match: "has", path },
                test: values.map((value) => value !== null && value !== undefined),
            };
        }

        const built = this.#clause(where, source);
        return built === null ? null : { selector: { match: "expression", where: built.text }, test: built.test };
    }

    /**
     * One clause of an expression and what it matches per element.
     * @param where - The predicate.
     * @param source - The styles it belongs to.
     * @returns The text and the matches, or null.
     */
    #clause(where: Predicate, source: ExtractedStyles): { text: string; test: boolean[] } | null {
        const read = (ref: ColumnRef): { path: string; values: readonly unknown[] } | null => {
            const path = this.#pathOf(ref, source, "where");
            const values = this.#values(ref, source);
            return path === null || values === null ? null : { path: quotePath(path), values };
        };

        if ("has" in where) {
            const column = read(where.has);
            return column === null
                ? null
                : {
                      text: `(${column.path} != \`null\` && ${column.path} != \`false\`)`,
                      test: column.values.map((value) => value !== null && value !== undefined && value !== false),
                  };
        }

        if ("eq" in where) {
            const column = read(where.eq[0]);
            const wanted = where.eq[1];
            return column === null
                ? null
                : {
                      text: `${column.path} == ${literal(wanted)}`,
                      test: column.values.map((value) => value === wanted),
                  };
        }

        if ("in" in where) {
            const column = read(where.in[0]);
            const wanted = where.in[1];
            if (column === null || wanted.length === 0) {
                return null;
            }

            const tests = wanted.map((value) => `${column.path} == ${literal(value)}`);
            return {
                text: `(${tests.join(" || ")})`,
                test: column.values.map((value) => (wanted as readonly unknown[]).includes(value)),
            };
        }

        if ("not" in where) {
            const inner = this.#clause(where.not, source);
            return inner === null ? null : { text: `!(${inner.text})`, test: inner.test.map((value) => !value) };
        }

        const list = listOf(where);
        if (!Array.isArray(list) || list.length === 0) {
            return null;
        }

        const parts = list.map((inner: Predicate) => this.#clause(inner, source));
        if (parts.includes(null)) {
            return null;
        }

        const kept = parts as { text: string; test: boolean[] }[];
        const all = "and" in where;
        return {
            text: `(${kept.map((part) => part.text).join(all ? " && " : " || ")})`,
            test: Array.from({ length: this.#n }, (_unused, i) =>
                all ? kept.every((part) => part.test[i]) : kept.some((part) => part.test[i]),
            ),
        };
    }

    /**
     * A selector narrowed to the load's own elements, so a file's layers never paint the elements
     * of another file loaded beside it, or ones added by hand.
     * @param selector - The selector.
     * @returns It and the load's membership.
     */
    #scoped(selector: Selector): Selector {
        this.#scopeKey ??= this.#freshKey("load");
        const scope = this.#keep(this.#scopeKey, new Array<boolean>(this.#n).fill(true));
        if (selector.match === "everything") {
            return { match: "has", path: scope };
        }

        let inner: string;
        if (selector.match === "has") {
            inner = `${quotePath(selector.path)} != \`null\``;
        } else if (selector.match === "expression") {
            inner = selector.where;
        } else {
            return selector;
        }

        return { match: "expression", where: `(${inner}) && ${quotePath(scope)} != \`null\`` };
    }

    // -----------------------------------------------------------------------------------------
    // Rules
    // -----------------------------------------------------------------------------------------

    /**
     * The layer of a rule in a bucket, made on first use.
     * @param rule - The rule.
     * @param bucket - Its place in rule order.
     * @param selector - What the layer selects.
     * @param ends - Whether it is the rule's layer of end label faces (`END_LABEL_FACE`).
     * @returns The layer.
     */
    #layerFor(rule: StyleRule, bucket: number, selector: Selector, ends = false): Building {
        const key = JSON.stringify(selector);
        // A layer rebuilt from one graphty wrote is never painted into by a later pass.
        const same = this.#built.filter(
            (layer) => layer.bucket === bucket && layer.ruleId === rule.id && this.#rebuilt.get(rule) !== layer,
        );
        const found = same.find(
            (layer) => JSON.stringify(layer.spec.selector) === key && (layer.ends ?? false) === ends,
        );
        if (found !== undefined) {
            return found;
        }

        const kind = this.#kinds.get(rule.id) ?? layerKindOf(rule);
        const layer: Building = {
            bucket,
            ruleId: rule.id,
            spec: {
                name: same.length === 0 ? layerNameOf(rule) : `${layerNameOf(rule)}#${String(same.length + 1)}`,
                target: this.#kind,
                kind,
                selector,
                set: {},
                encode: {},
            },
            paint: new Map(),
            worth: kind === "custom" ? 0 : 1000,
            ...(ends ? { ends: true as const } : {}),
        };
        this.#built.push(layer);
        return layer;
    }

    /**
     * Translate one rule of the file.
     * @param rule - The rule.
     * @param bucket - Its place in rule order.
     */
    #rule(rule: StyleRule, bucket: number): void {
        const spec = this.#rebuiltSpec(rule);
        const neutral = (): void => {
            this.#neutralRule(rule, bucket, this.#input.extracted);
        };
        if (spec === null) {
            neutral();
            return;
        }

        // The neutral layers of the rule, kept beside the rebuilt one for when the element refuses it.
        const before = this.#built.length;
        neutral();
        const made = this.#built.splice(before);
        const rebuilt: Building = {
            bucket,
            ruleId: rule.id,
            spec: {
                ...spec,
                set: { ...spec.set },
                encode: { ...spec.encode },
            },
            paint: null,
            worth: 1000,
            fallback: made.map((layer) => layer.spec),
        };
        this.#built.push(rebuilt);
        this.#rebuilt.set(rule, rebuilt);
    }

    /**
     * Emit a rule's layers in a later pass. For a rule rebuilt from a layer graphty wrote, they are
     * kept as that layer's fallback, never drawn beside it.
     * @param rule - The rule.
     * @param emit - What emits them.
     */
    #emitFor(rule: StyleRule, emit: () => void): void {
        const rebuilt = this.#rebuilt.get(rule);
        const before = this.#built.length;
        emit();
        if (rebuilt !== undefined) {
            const made = this.#built.splice(before);
            rebuilt.fallback = [...(rebuilt.fallback ?? []), ...made.map((layer) => layer.spec)];
        }
    }

    /**
     * The layer graphty wrote into the file for a rule, rebuilt into this load: its file-style
     * paths moved into this load's namespace and its selector scoped to the load. Null, with a
     * note, when there is none or it cannot be used as it stands.
     * @param rule - The rule.
     * @returns The layer, or null for the neutral rule.
     */
    #rebuiltSpec(rule: StyleRule): LayerSpec | null {
        const raw = rule.ext?.[LAYER_SPEC_EXT];
        if (raw === undefined) {
            return null;
        }

        const ignored = (reason: string): null => {
            this.#notes.add(
                FILE_STYLE_TRANSLATION_ISSUE.LAYER_SPEC_IGNORED,
                this.#kind,
                layerNameOf(rule),
                1,
                undefined,
                reason,
            );
            return null;
        };
        if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
            return ignored("INVALID");
        }

        const given = raw as Partial<LayerSpec>;
        const { selector } = given;
        if (
            typeof selector !== "object" ||
            selector === null ||
            (given.target !== undefined && given.target !== this.#kind)
        ) {
            return ignored("INVALID");
        }

        const held = this.#input.extracted.columns[this.#kind];
        let missing = false;
        const move = (path: unknown): unknown => {
            const parts = typeof path === "string" ? parseWrittenStylePath(path) : undefined;
            if (parts === null) {
                return path;
            }

            const values = parts?.kind === this.#kind ? held.get(parts.key) : undefined;
            if (parts === undefined || values === undefined) {
                missing = true;
                return path;
            }

            return this.#keep(parts.key, values);
        };
        const moved = this.#movedSelector(selector, move, () => (missing = true));
        if (moved === "MEMBERS") {
            // The file's membership values select instead, as the same kind.
            if (given.kind === "encoding" || given.kind === "highlight" || given.kind === "custom") {
                this.#kinds.set(rule.id, given.kind);
            }

            return ignored("SELECTOR");
        }

        if (typeof moved === "string") {
            return ignored(moved);
        }

        const encode = Object.fromEntries(
            Object.entries(given.encode ?? {}).map(([channel, binding]) => [
                channel,
                typeof binding === "object" && binding !== null && "by" in binding
                    ? { ...binding, by: move(binding.by) }
                    : binding,
            ]),
        );

        if (missing || !this.#readsHeldData(given)) {
            return ignored("PATH");
        }

        return {
            name: typeof given.name === "string" ? given.name : layerNameOf(rule),
            target: this.#kind,
            ...(given.kind === undefined ? {} : { kind: given.kind }),
            selector: this.#scoped(moved),
            ...(given.set === undefined ? {} : { set: given.set }),
            ...(given.encode === undefined ? {} : { encode: encode as LayerSpec["encode"] }),
            ...(given.userData === undefined ? {} : { userData: given.userData }),
        };
    }

    /**
     * A layer's selector with its file-style paths moved into this load's namespace. A few node ids stay a selector
     * by id; edge ids, more ids and a set's members do not reach this load, so the file's membership values select
     * instead.
     * @param selector - The selector graphty wrote.
     * @param move - Moves one path.
     * @param missing - Called for a path naming a value the file does not hold.
     * @returns The selector; "MEMBERS" when membership values select instead; else the reason it cannot be used.
     */
    #movedSelector(
        selector: Selector,
        move: (path: unknown) => unknown,
        missing: () => void,
    ): Selector | "MEMBERS" | "SELECTOR" | "SELECTOR_TERMS" {
        switch (selector.match) {
            case "ids": {
                const ids = selector.nodes;
                const few = selector.edges === undefined && ids !== undefined && ids.length <= MAX_TERMS;
                return few ? selector : "MEMBERS";
            }
            case "member":
                return "MEMBERS";
            case "has":
            case "top":
                return { ...selector, path: move(selector.path) as Path };
            case "expression":
                if (typeof selector.where !== "string" || expressionTerms(selector.where) > MAX_TERMS) {
                    return "SELECTOR_TERMS";
                }

                return { match: "expression", where: this.#moveExpression(selector.where, missing) };
            case "everything":
                return selector;
            default:
                return "SELECTOR";
        }
    }

    /**
     * Whether every data column a layer graphty wrote reads is where this load's reader put it: a
     * reader that nests a column (a graphology attribute arrives under `attributes`) or leaves it
     * out gives the layer nothing at the path it names, so the neutral rule is drawn instead.
     * @param spec - The layer.
     * @returns True when each `data.` path it reads is where the reader put a column of the file.
     */
    #readsHeldData(spec: Partial<LayerSpec>): boolean {
        const paths = pathsRead(spec);
        if (paths === null) {
            return false;
        }

        if (this.#heldPaths === undefined) {
            const table = this.#kind === "node" ? this.#input.snapshot.nodes : this.#input.snapshot.edges;
            this.#heldPaths = new Set(
                table.names().flatMap((column) => this.#input.dataPath(this.#kind, column) ?? []),
            );
        }

        // A column the format could not keep is read by the rules from the copy graph-io writes beside
        // the block (`input.data.<column>`, `input.<property>.data.<column>`): what the file holds in
        // the column itself is not what was written, so no layer reading it is rebuilt, whichever
        // rule of the block carries the copy.
        this.#copiedPaths ??= this.#copiedPathsOf();
        const copied = this.#copiedPaths;
        const held = this.#heldPaths;
        return paths.filter((path) => path.startsWith("data.")).every((path) => held.has(path) && !copied.has(path));
    }

    /**
     * The data paths of the columns the block's rules read from graph-io's copies.
     * @returns The paths.
     */
    #copiedPathsOf(): Set<string> {
        const copied = new Set<string>();
        for (const each of this.#input.extracted.styles.rules.filter((rule) => rule.target === this.#kind)) {
            const { ext: _ext, ...neutral } = each;
            JSON.stringify(neutral, (_key, value: unknown) => {
                const path = this.#carriedPath(value);
                if (path !== null) {
                    copied.add(path);
                }

                return value;
            });
        }

        return copied;
    }

    /**
     * The data path of the column a style column reference copies, if it is one of graph-io's copies.
     * @param value - A value of a rule.
     * @returns The path, or null.
     */
    #carriedPath(value: unknown): string | null {
        if (typeof value !== "object" || value === null || Array.isArray(value) || Object.keys(value).length !== 1) {
            return null;
        }

        const { style } = value as { style?: unknown };
        const column = typeof style === "string" ? CARRIED_INPUT.exec(style)?.[1] : undefined;
        return column === undefined ? null : this.#input.dataPath(this.#kind, column);
    }

    /**
     * An expression with every file-style path moved into this load's namespace.
     * @param where - The expression.
     * @param missing - Called for a path naming a value the file does not hold.
     * @returns The expression.
     */
    #moveExpression(where: string, missing: () => void): string {
        const held = this.#input.extracted.columns[this.#kind];
        // A path is `graphty.style.<namespace>.<kind>.<key>`, each segment bare or a quoted name.
        const segment = String.raw`(?:"(?:[^"\\]|\\.)*"|[A-Za-z_][A-Za-z0-9_]*|\d+)`;
        const pattern = new RegExp(String.raw`graphty\.style\.${segment}\.(node|edge)((?:\.${segment})+)`, "g");
        return where.replaceAll(pattern, (whole: string, kind: string, rest: string) => {
            const key = splitSegments(rest.slice(1))?.join(".");
            const values = kind === this.#kind && key !== undefined ? held.get(key) : undefined;
            if (values === undefined) {
                missing();
                return whole;
            }

            return quotePath(this.#keep(key as string, values));
        });
    }

    /**
     * Translate a rule into neutral layers.
     * @param rule - The rule.
     * @param bucket - Its place in rule order.
     * @param source - The styles it belongs to.
     * @param only - The properties to translate, every one when absent.
     */
    #neutralRule(rule: StyleRule, bucket: number, source: ExtractedStyles, only?: ReadonlySet<string>): void {
        // an end label's own face last, so its layer is made over the rule's own
        const props = [...Object.keys(rule.set ?? {}), ...Object.keys(rule.map ?? {})].sort(
            (a, b) => Number(END_LABEL_FACE.has(a)) - Number(END_LABEL_FACE.has(b)),
        );
        for (const property of props) {
            if (only !== undefined ? !only.has(property) : COMPOSITE[this.#kind].has(property)) {
                continue;
            }

            if (NOT_DRAWN[this.#kind].has(property)) {
                this.#noteNotDrawn(rule, property, source);
                continue;
            }

            for (const plan of this.#plansOf(property)) {
                this.#emit(rule, bucket, property, plan, source);
            }
        }
    }

    /**
     * Whether a rule of defaults gives every element only values the element already paints by default, so it adds
     * nothing a layer would draw: a file that recorded its viewer's own defaults (graphty's export does) is drawn
     * without them. A rule that gives any other value, maps any, or covers a property a rule beneath it gives, is
     * drawn whole.
     * @param rule - The rule.
     * @param beneath - The rules of its kind beneath it.
     * @returns True for a rule the element already draws.
     */
    #drawnByDefault(rule: StyleRule, beneath: readonly StyleRule[]): boolean {
        const defaults = this.#input.elementDefaults?.[this.#kind];
        if (
            defaults === undefined ||
            rule.role !== "defaults" ||
            !("all" in rule.where && rule.where.all) ||
            rule.map !== undefined ||
            rule.set === undefined
        ) {
            return false;
        }

        const own = Object.keys(rule.set);
        if (
            beneath.some((under) =>
                [...Object.keys(under.set ?? {}), ...Object.keys(under.map ?? {})].some((p) => own.includes(p)),
            )
        ) {
            return false;
        }

        return Object.entries(rule.set).every(([property, value]) => {
            const plans = this.#defaultPlansOf(property);
            return (
                value !== undefined &&
                (plans?.every((plan) => {
                    const own = defaults[plan.channel];
                    return (
                        own !== undefined &&
                        same(drawnAs(plan.channel, plan.convert(value)), drawnAs(plan.channel, own))
                    );
                }) ??
                    false)
            );
        });
    }

    /**
     * The channels a property of a rule of defaults is drawn on, as `#drawnByDefault` compares them: a node's width
     * and height on its size, its opacities on its opacity, a `graphty:` property on the channel it names.
     * @param property - The property.
     * @returns The plans, or null for a property with none.
     */
    #defaultPlansOf(property: string): readonly ChannelPlan[] | null {
        if (this.#kind === "node" && (property === "width" || property === "height")) {
            return [
                {
                    channel: "node.size",
                    convert: (v) => (typeof v === "number" ? round(v * this.#factor) : null),
                    identity: false,
                },
            ];
        }
        if (this.#kind === "node" && (property === "opacity" || property === "fillOpacity")) {
            return [{ channel: "node.opacity", convert: (v) => v, identity: true }];
        }
        const plans = this.#plans.get(property);
        if (plans !== undefined) {
            return plans;
        }
        return property.startsWith("graphty:")
            ? [{ channel: property.slice("graphty:".length) as Channel, convert: (v) => v, identity: true }]
            : null;
    }

    /**
     * The channels a property is drawn on: its plan, or the channel a `graphty:` property names.
     * @param property - The property.
     * @returns The plans; empty for a property the element has no channel for.
     */
    #plansOf(property: string): readonly ChannelPlan[] {
        const plans = this.#plans.get(property);
        if (plans !== undefined) {
            return plans;
        }

        if (property.startsWith("graphty:")) {
            const channel = property.slice("graphty:".length) as Channel;
            const descriptor = channelDescriptor(channel);
            if (
                descriptor?.target === this.#kind &&
                descriptor.accepts !== "labelStyle" &&
                descriptor.accepts !== "nothing"
            ) {
                return [{ channel, convert: (value) => value, identity: true }];
            }
        }

        this.#notes.add(FILE_STYLE_TRANSLATION_ISSUE.NOT_UNDERSTOOD, this.#kind, property, 1);
        return [];
    }

    /**
     * Note a property the element does not draw, with how many elements the file gives it on.
     * @param rule - The rule.
     * @param property - The property.
     * @param source - The styles the rule belongs to.
     */
    #noteNotDrawn(rule: StyleRule, property: string, source: ExtractedStyles): void {
        const values = this.#evaluate(rule, property, source);
        const count = values.filter((value) => value !== null).length;
        if (count > 0) {
            this.#notes.add(FILE_STYLE_TRANSLATION_ISSUE.NOT_DRAWN, this.#kind, property, count);
        }
    }

    /**
     * What one rule gives each element for one property, as graph-io reads it: the rule's value
     * where its predicate matches and its mapping gives one, null elsewhere.
     * @param rule - The rule.
     * @param property - The property.
     * @param source - The styles the rule belongs to.
     * @returns The values by element index.
     */
    #evaluate(rule: StyleRule, property: string, source: ExtractedStyles): readonly (StyleValue | null)[] {
        return resolveRule(source, { ...rule, target: this.#kind }, property as StyleProperty, this.#input.snapshot);
    }

    /**
     * What a channel draws for one rule's values: each value converted, except that a curved
     * conversion of a continuous mapping is drawn between its converted points.
     * @param rule - The rule.
     * @param property - The property.
     * @param plan - The channel and how values become its values.
     * @param truth - The rule's values by element.
     * @param source - The styles the rule belongs to.
     * @returns The drawn values by element.
     */
    #drawnOf(
        rule: StyleRule,
        property: string,
        plan: ChannelPlan,
        truth: readonly (StyleValue | null)[],
        source: ExtractedStyles,
    ): readonly unknown[] {
        const mapping = rule.map?.[property as StyleProperty];
        if (plan.curved !== true || mapping?.kind !== "continuous") {
            return truth.map((value) => (value === null ? null : plan.convert(value)));
        }

        const convert = (value: StyleValue): StyleValue => {
            const converted = plan.convert(value);
            return typeof converted === "number" ? converted : value;
        };
        const points = mapping.points.map((point) => ({
            ...point,
            below: convert(point.below),
            value: convert(point.value),
            above: convert(point.above),
        }));
        const { set: _set, ...rest } = rule;
        return this.#evaluate({ ...rest, map: { [property]: { ...mapping, points } } }, property, source);
    }

    /**
     * Emit one property of one rule on one channel.
     * @param rule - The rule.
     * @param bucket - Its place in rule order.
     * @param property - The property.
     * @param plan - The channel and how values become its values.
     * @param source - The styles the rule belongs to.
     */
    #emit(rule: StyleRule, bucket: number, property: string, plan: ChannelPlan, source: ExtractedStyles): void {
        const truth = this.#evaluate(rule, property, source);
        const drawn = this.#drawnOf(rule, property, plan, truth, source);
        this.#noteConversion(property, plan, truth, drawn);
        if (!drawn.some((value) => value !== null)) {
            // A rule that gives no value and selects nothing in this graph says nothing; one that selects
            // elements reads a column the file does not hold.
            const empty = !truth.some((value) => value !== null);
            if (empty && this.#matches(rule.where, source).some(Boolean)) {
                this.#notes.add(FILE_STYLE_TRANSLATION_ISSUE.COLUMN_ABSENT, this.#kind, layerNameOf(rule), 1, property);
            }

            return;
        }

        const selector = this.#selectorOf(rule.where, source, rule.id);
        const layer = this.#layerFor(rule, bucket, selector, END_LABEL_FACE.has(property));
        recordPaint(layer, plan.channel, drawn);
        const set = rule.set?.[property as StyleProperty];
        if (set !== undefined) {
            const value = plan.convert(set);
            if (value !== null) {
                layer.spec.set[plan.channel] = value;
                return;
            }
        }

        const mapping = rule.map?.[property as StyleProperty];
        const binding = mapping === undefined ? null : this.#binding(mapping, plan, truth, drawn, source, rule);
        if (binding !== null) {
            layer.spec.encode[plan.channel] = binding.binding;
            layer.worth += binding.worth;
            return;
        }

        // Nothing shorter is exact: the rule's values, kept per element.
        const path = this.#keepNew(`${property}.${rule.id}`, drawn);
        layer.spec.encode[plan.channel] = { by: path, scale: "passthrough" };
        layer.worth = 0;
    }

    /**
     * Note what a channel draws differently from the file: values with no counterpart, and
     * values drawn as the nearest one.
     * @param property - The property.
     * @param plan - The channel.
     * @param truth - The file's values.
     * @param drawn - The channel's values.
     */
    #noteConversion(
        property: string,
        plan: ChannelPlan,
        truth: readonly (StyleValue | null)[],
        drawn: readonly unknown[],
    ): void {
        let none = 0;
        let nearest = 0;
        let sample: string | undefined;
        // Several rules can give one element a value for the property; the element counts once.
        const first = (code: string, i: number): boolean => {
            const key = `${code}\u0000${property}`;
            let seen = this.#counted.get(key);
            if (seen === undefined) {
                seen = new Set();
                this.#counted.set(key, seen);
            }

            if (seen.has(i)) {
                return false;
            }

            seen.add(i);
            return true;
        };
        truth.forEach((value, i) => {
            if (value === null) {
                return;
            }

            if (drawn[i] === null || drawnAs(plan.channel, drawn[i]) === null) {
                if (first("none", i)) {
                    none++;
                }

                sample ??= String(value);
            } else if (plan.nearest?.(value) === true && first("nearest", i)) {
                nearest++;
            }
        });
        if (none > 0) {
            this.#notes.add(FILE_STYLE_TRANSLATION_ISSUE.NO_COUNTERPART, this.#kind, property, none, sample);
        }

        if (nearest > 0) {
            this.#notes.add(FILE_STYLE_TRANSLATION_ISSUE.DRAWN_NEAREST, this.#kind, property, nearest);
        }
    }

    /**
     * The binding of a mapping, when one draws exactly what the rule gives every element.
     * @param mapping - The mapping.
     * @param plan - The channel.
     * @param truth - The rule's values per element.
     * @param drawn - The channel's values per element.
     * @param source - The styles the rule belongs to.
     * @param rule - The rule, for its facts.
     * @returns The binding, how readable it is and its facts, or null.
     */
    #binding(
        mapping: Mapping,
        plan: ChannelPlan,
        truth: readonly (StyleValue | null)[],
        drawn: readonly unknown[],
        source: ExtractedStyles,
        rule: StyleRule,
    ): { binding: Binding; worth: number } | null {
        const raw = this.#values(mapping.by, source);
        if (raw === null) {
            return null;
        }

        const match = this.#matches(rule.where, source);
        const path = (): Path | null => this.#pathOf(mapping.by, source, "by");
        if (mapping.kind === "passthrough") {
            // The column, read as the channel reads it, must give what the file gives.
            const exact = raw.every(
                (value, i) => !match[i] || same(drawnAs(plan.channel, value), drawnAs(plan.channel, drawn[i])),
            );
            const at = exact ? path() : null;
            return at === null
                ? null
                : {
                      binding: { by: at, scale: "passthrough" },
                      worth: 0,
                  };
        }

        if (mapping.kind === "discrete") {
            return this.#discrete(plan, raw, drawn, match, path);
        }

        if (mapping.kind === "continuous") {
            return this.#continuous(mapping, plan, path);
        }

        return null;
    }

    /**
     * A discrete mapping as a table keyed by the values present, the rest left to the layers
     * beneath, when that draws exactly what the file gives.
     * @param plan - The channel.
     * @param raw - The column's values.
     * @param drawn - The channel's values.
     * @param match - Which elements the rule selects.
     * @param path - Gives the column's path.
     * @returns The binding, or null.
     */
    #discrete(
        plan: ChannelPlan,
        raw: readonly unknown[],
        drawn: readonly unknown[],
        match: readonly boolean[],
        path: () => Path | null,
    ): { binding: Binding; worth: number } | null {
        const read = discreteTable(raw, drawn, match);
        if (read === null) {
            return null;
        }

        const { map, unmapped } = read;
        if (map.size === 0 || map.size > MAX_TABLE_KEYS || [...unmapped].some((key) => map.has(key))) {
            if (map.size > MAX_TABLE_KEYS) {
                this.#notes.add(
                    FILE_STYLE_TRANSLATION_ISSUE.TABLE_AS_VALUES,
                    this.#kind,
                    plan.channel,
                    1,
                    `${String(map.size)} keys`,
                );
            }

            return null;
        }

        const at = path();
        if (at === null) {
            return null;
        }

        const table: Record<string, string | number> = {};
        for (const [key, value] of map) {
            Object.defineProperty(table, key, { value, enumerable: true, writable: true, configurable: true });
        }

        return {
            binding: { by: at, scale: "passthrough", map: table, unmapped: "skip" },
            worth: map.size,
        };
    }

    /**
     * A continuous mapping as a `stops` binding: the file's points, its values converted.
     * @param mapping - The mapping.
     * @param mapping.points - Its points.
     * @param mapping.step - What a value is rounded to; a stops binding cannot round, so none is made.
     * @param plan - The channel.
     * @param path - Gives the column's path.
     * @returns The binding, or null when a value has no counterpart.
     */
    #continuous(
        mapping: Extract<Mapping, { kind: "continuous" }>,
        plan: ChannelPlan,
        path: () => Path | null,
    ): { binding: Binding; worth: number } | null {
        const descriptor = channelDescriptor(plan.channel);
        // a stops binding interpolates without rounding, so a mapping the tool rounds (step) is kept per element
        if ((descriptor?.accepts !== "number" && descriptor?.accepts !== "color") || mapping.step !== undefined) {
            return null;
        }

        const stops: BindingStop[] = [];
        for (const point of mapping.points) {
            const [below, value, above] = [point.below, point.value, point.above].map((one) => plan.convert(one));
            const ok = (one: unknown): one is string | number => typeof one === "string" || typeof one === "number";
            if (!ok(below) || !ok(value) || !ok(above) || !Number.isFinite(point.at)) {
                return null;
            }

            stops.push({
                at: point.at,
                value,
                ...(below === value ? {} : { below }),
                ...(above === value ? {} : { above }),
            });
        }

        const at = path();
        return at === null || stops.length === 0
            ? null
            : {
                  binding: { by: at, stops },
                  worth: stops.length,
              };
    }

    // -----------------------------------------------------------------------------------------
    // Passes of their own
    // -----------------------------------------------------------------------------------------

    /** Node size from width and height, node opacity from two opacities, and arrow sizes. */
    #composites(): void {
        this.#labelRuns();
        if (this.#kind !== "node") {
            this.#arrowSizes();
            return;
        }

        this.#composite(
            ["width", "height"],
            "width",
            (w, h) => {
                const a = typeof w === "number" ? w : null;
                const b = typeof h === "number" ? h : null;
                if (a === null && b === null) {
                    return null;
                }

                return round(Math.max(a ?? (b as number), b ?? (a as number)) * this.#factor);
            },
            "node.size",
        );
        this.#extents();
        this.#composite(
            ["fillOpacity", "opacity"],
            "opacity",
            (fill, whole) => {
                if (typeof fill !== "number" && typeof whole !== "number") {
                    return null;
                }

                return round((typeof fill === "number" ? fill : 1) * (typeof whole === "number" ? whole : 1));
            },
            "node.opacity",
        );
    }

    /**
     * A label drawn in runs of styles of their own (`labelRuns`): where a rule writes runs, each element's label as
     * its runs' markup (its plain `label` where it has none) is planned again with graph-io's planner and drawn above
     * the topmost rule that writes either.
     */
    #labelRuns(): void {
        const writes = (rule: StyleRule, property: string): boolean =>
            rule.set?.[property as StyleProperty] !== undefined || rule.map?.[property as StyleProperty] !== undefined;
        const writers = this.#rules
            .map((rule, bucket) => ({ rule, bucket }))
            .filter(({ rule }) => writes(rule, "labelRuns") || writes(rule, "label"));
        if (!writers.some(({ rule }) => writes(rule, "labelRuns"))) {
            return;
        }

        const { extracted, snapshot } = this.#input;
        const labels = resolveStyles(extracted, this.#kind, "label", snapshot);
        const runs = resolveStyles(extracted, this.#kind, "labelRuns", snapshot);
        const sizes = resolveStyles(extracted, this.#kind, "labelSize", snapshot);
        const values = labels.map((label, i) => labelRunsMarkup(runs[i], sizes[i]) ?? label);
        const sub = planStyles(
            {
                format: REPLANNED,
                units: "px",
                [this.#kind]: { values: { label: values } },
                fingerprint: extracted.fingerprint,
            },
            {
                node: this.#kind === "node" ? extracted.features.node : [],
                edge: this.#kind === "edge" ? extracted.features.edge : [],
            },
        );
        const channel: Channel = this.#kind === "node" ? "node.label" : "edge.label";
        const identity: ChannelPlan = { channel, convert: (value) => value, identity: true };
        const top = writers.at(-1)?.bucket ?? 0;
        for (const rule of sub.styles.rules) {
            if (rule.target === this.#kind) {
                this.#emitWith({ ...rule, id: `${rule.id}.labelRuns` }, top, "label", identity, sub);
            }
        }
    }

    /**
     * Arrowhead sizes from the settled lengths and widths the rules give (`targetArrowExtent`,
     * `targetArrowBreadth`, ...): each is in the file's lengths and is drawn as the element cap's size and width for
     * that edge's arrow shape, which sets how long and how wide the element's cap is. Each edge's own value is kept,
     * in the layer of the topmost rule that gives one.
     */
    #arrowSizes(): void {
        const ends = [
            ["target", "Head"],
            ["source", "Tail"],
            ["midTarget", "MiddleHead"],
            ["midSource", "MiddleTail"],
        ] as const;
        const writes = (rule: StyleRule, property: string): boolean =>
            rule.set?.[property as StyleProperty] !== undefined || rule.map?.[property as StyleProperty] !== undefined;
        const writers = this.#rules
            .map((rule, bucket) => ({ rule, bucket }))
            .filter(({ rule }) =>
                ends.some(([end]) => writes(rule, `${end}ArrowExtent`) || writes(rule, `${end}ArrowBreadth`)),
            );
        const last = writers.at(-1);
        if (last === undefined || writers.every(({ rule }) => this.#rebuilt.has(rule))) {
            return;
        }

        const { extracted, snapshot } = this.#input;
        const read = (property: string): readonly (StyleValue | null)[] =>
            resolveStyles(extracted, "edge", property as StyleProperty, snapshot);
        const { rule, bucket } = last;
        const layer = this.#layerFor(rule, bucket, this.#scoped({ match: "everything" }));
        layer.worth = 0;
        for (const [end, cap] of ends) {
            const shapes = read(`${end}Arrow`);
            const extents = read(`${end}ArrowExtent`);
            const breadths = read(`${end}ArrowBreadth`);
            const sized = shapes.map((shape, i) => {
                const extent = extents[i];
                const breadth = typeof breadths[i] === "number" ? breadths[i] : null;
                return typeof shape === "string" && typeof extent === "number"
                    ? capSizeOf(shape, extent, breadth, this.#scene)
                    : null;
            });
            // Each edge's own value, read back per element: exact whatever the widths are.
            const encode = (channel: Channel, values: readonly (number | null)[]): void => {
                if (values.some((value) => value !== null)) {
                    const path = this.#keepNew(`${channel.slice(5)}.sized`, values);
                    layer.spec.encode[channel] = { by: path, scale: "passthrough" };
                    recordPaint(layer, channel, values);
                }
            };
            encode(
                `edge.arrow${cap}Size`,
                sized.map((s) => s?.size ?? null),
            );
            encode(
                `edge.arrow${cap}Width`,
                sized.map((s) => s?.width ?? null),
            );
        }
    }

    /**
     * Node width and height, where the file draws some node wider than it is tall or taller than
     * wide; `node.size` alone draws a node whose sides are equal.
     */
    #extents(): void {
        const { extracted, snapshot } = this.#input;
        const only = new Set(["width", "height"]);
        const writes = (rule: StyleRule): boolean =>
            [...only].some(
                (p) => rule.set?.[p as StyleProperty] !== undefined || rule.map?.[p as StyleProperty] !== undefined,
            );
        const writers = this.#rules.map((rule, bucket) => ({ rule, bucket })).filter(({ rule }) => writes(rule));
        if (writers.length === 0) {
            return;
        }

        const width = resolveStyles(extracted, "node", "width", snapshot);
        const height = resolveStyles(extracted, "node", "height", snapshot);
        const uneven = width.some((w, i) => typeof w === "number" && typeof height[i] === "number" && w !== height[i]);
        if (!uneven) {
            return;
        }

        for (const { rule, bucket } of writers) {
            this.#emitFor(rule, () => {
                this.#neutralRule(rule, bucket, extracted, only);
            });
        }
    }

    /**
     * One channel drawn from two properties. When the rules write only one of them, or write both
     * the same way, each rule is translated on its own; otherwise the combined values are planned
     * again with graph-io's planner and drawn above the topmost rule that writes either.
     * @param props - The two properties.
     * @param planned - The property name the combined values are planned under.
     * @param combine - The combined value of an element.
     * @param channel - The channel drawn.
     */
    #composite(
        props: readonly [string, string],
        planned: string,
        combine: (a: StyleValue | null, b: StyleValue | null) => number | null,
        channel: Channel,
    ): void {
        const writes = (rule: StyleRule, property: string): boolean =>
            rule.set?.[property as StyleProperty] !== undefined || rule.map?.[property as StyleProperty] !== undefined;
        const writers = this.#rules
            .map((rule, bucket) => ({ rule, bucket }))
            .filter(({ rule }) => props.some((p) => writes(rule, p)));
        if (writers.length === 0) {
            return;
        }

        const scale = channel === "node.size" ? this.#factor : 1;
        const convert: Convert = (value) => (typeof value === "number" ? round(value * scale) : null);
        const plan: ChannelPlan = { channel, convert, identity: channel !== "node.size" || this.#factor === 1 };
        const [first, second] = props;
        const used = props.filter((p) => writers.some(({ rule }) => writes(rule, p)));
        const signature = (rule: StyleRule, property: string): string =>
            JSON.stringify([
                rule.set?.[property as StyleProperty] ?? null,
                rule.map?.[property as StyleProperty] ?? null,
            ]);
        const twin =
            used.length === 2 &&
            channel === "node.size" &&
            writers.every(({ rule }) => signature(rule, first) === signature(rule, second));
        if (used.length === 1 || twin) {
            this.#compositeEach(writers, used[0], plan);
        } else if (!writers.every(({ rule }) => this.#rebuilt.has(rule))) {
            // Unless every rule is drawn by the layer graphty wrote for it.
            this.#compositeCombined(props, planned, combine, channel, writers.at(-1)?.bucket ?? 0);
        }
    }

    /**
     * A two-property channel whose rules write only one property, or both the same way: each rule translated on
     * its own.
     * @param writers - The rules that write either property, with their buckets.
     * @param property - The property translated.
     * @param plan - The channel.
     */
    #compositeEach(writers: readonly { rule: StyleRule; bucket: number }[], property: string, plan: ChannelPlan): void {
        const { extracted } = this.#input;
        for (const { rule, bucket } of writers) {
            const written =
                rule.set?.[property as StyleProperty] !== undefined ||
                rule.map?.[property as StyleProperty] !== undefined;
            if (written) {
                this.#emitFor(rule, () => {
                    this.#emit(rule, bucket, property, plan, extracted);
                });
            }
        }

        if (property === "fillOpacity") {
            this.#noteFadedFill();
        }
    }

    /**
     * A two-property channel drawn from the combined values, planned again with graph-io's planner.
     * @param props - The two properties.
     * @param planned - The property name the combined values are planned under.
     * @param combine - The combined value of an element.
     * @param channel - The channel drawn.
     * @param top - The bucket of the topmost rule that writes either property.
     */
    #compositeCombined(
        props: readonly [string, string],
        planned: string,
        combine: (a: StyleValue | null, b: StyleValue | null) => number | null,
        channel: Channel,
        top: number,
    ): void {
        const { extracted, snapshot } = this.#input;
        const [first, second] = props;
        const a = resolveStyles(extracted, this.#kind, first as StyleProperty, snapshot);
        const b = resolveStyles(extracted, this.#kind, second as StyleProperty, snapshot);
        const values = a.map((value, i) => combine(value, b[i]));
        const differ = a.filter((value, i) => value !== null && b[i] !== null && value !== b[i]).length;
        if (differ > 0) {
            this.#notes.add(FILE_STYLE_TRANSLATION_ISSUE.DRAWN_NEAREST, this.#kind, `${first},${second}`, differ);
        }

        if (channel === "node.opacity") {
            this.#noteFadedFill();
        }

        // Planned in the element's own units, so each rule of the plan is drawn as it is.
        const sub = planStyles(
            {
                format: REPLANNED,
                units: "px",
                node: { values: { [planned]: values } },
                fingerprint: extracted.fingerprint,
            },
            { node: extracted.features.node, edge: [] },
        );
        const identity: ChannelPlan = { channel, convert: (value) => value, identity: true };
        // The replanned rules are named apart from the file's: under the file's own id
        // (`node.exceptions`) a rule would paint into that rule's layer, below the replanned rules
        // emitted after it, and a per-node size would be painted over (cx2-syn-bypass).
        const suffix = channel.slice(channel.indexOf(".") + 1);
        for (const rule of sub.styles.rules) {
            if (rule.target === "node") {
                this.#emitWith({ ...rule, id: `${rule.id}.${suffix}` }, top, planned, identity, sub);
            }
        }
    }

    /**
     * Emit one property of a planned rule in a bucket of another rule.
     * @param rule - The planned rule.
     * @param bucket - The bucket.
     * @param property - The property.
     * @param plan - The channel.
     * @param source - The planned styles.
     */
    #emitWith(rule: StyleRule, bucket: number, property: string, plan: ChannelPlan, source: ExtractedStyles): void {
        if (
            rule.set?.[property as StyleProperty] !== undefined ||
            rule.map?.[property as StyleProperty] !== undefined
        ) {
            this.#emit(rule, bucket, property, plan, source);
        }
    }

    /** Note that a translucent fill fades the whole node, label and outline with it. */
    #noteFadedFill(): void {
        const { extracted, snapshot } = this.#input;
        const fill = resolveStyles(extracted, "node", "fillOpacity", snapshot);
        const faded = fill.filter((value) => typeof value === "number" && value < 1).length;
        if (faded > 0) {
            this.#notes.add(FILE_STYLE_TRANSLATION_ISSUE.DRAWN_NEAREST, this.#kind, "fillOpacity", faded);
        }
    }

    /**
     * The elements the file hides, drawn hidden by a layer on the `visible` channel above the topmost rule that writes
     * it. Never through the visibility filter: that takes elements out of the graph on screen, and drawing a file's
     * styles must not change which nodes and edges the graph holds (issue #9949).
     */
    #visibility(): void {
        // A layer rebuilt from one graphty wrote draws its own `visible` already.
        const writes = this.#rules.map(
            (rule) => !this.#rebuilt.has(rule) && (rule.set?.visible !== undefined || rule.map?.visible !== undefined),
        );
        const bucket = writes.lastIndexOf(true);
        if (bucket < 0) {
            return;
        }

        const values = resolveStyles(this.#input.extracted, this.#kind, "visible", this.#input.snapshot);
        const marks = values.map((value) => (value === false ? true : null));
        if (!marks.some(Boolean)) {
            return;
        }

        const path = this.#keepNew("hidden", marks);
        const channel: Channel = this.#kind === "node" ? "node.visible" : "edge.visible";
        const layer = this.#layerFor(this.#rules[bucket], bucket, this.#scoped({ match: "has", path }));
        layer.spec.set[channel] = false;
        recordPaint(
            layer,
            channel,
            marks.map((hidden) => (hidden ? false : null)),
        );
    }

    /**
     * Groups behind their members, as every program that draws them does (yEd, Cytoscape): each
     * node the file nests others in (graph-io's `parent` or `parents` column) is drawn at a
     * `node.zIndex` below 0, one step lower per level of groups inside it, so an outer group sits
     * behind an inner one and both behind every member and edge. Only group nodes are painted.
     */
    #nesting(): void {
        if (this.#kind !== "node") {
            return;
        }

        const children = childrenOf(this.#input.snapshot);
        if (children.size === 0) {
            return;
        }

        // Levels of groups below each node, computed bottom up; a cycle counts as no further level.
        const levels = new Map<number, number>();
        const levelOf = (node: number, seen: Set<number>): number => {
            const held = levels.get(node);
            if (held !== undefined) {
                return held;
            }

            seen.add(node);
            let level = 0;
            for (const child of children.get(node) ?? []) {
                if (!seen.has(child)) {
                    level = Math.max(level, 1 + levelOf(child, seen));
                }
            }

            seen.delete(node);
            levels.set(node, level);
            return level;
        };
        const values = Array.from({ length: this.#n }, (_unused, i) =>
            children.has(i) ? -Math.max(1, levelOf(i, new Set())) : null,
        );
        const path = this.#keepNew("zIndex", values);
        this.#built.push({
            bucket: this.#rules.length,
            ruleId: "node.groups",
            spec: {
                name: "node.groups",
                target: "node",
                kind: "encoding",
                selector: this.#scoped({ match: "has", path }),
                set: {},
                encode: { "node.zIndex": { by: path, scale: "passthrough" } },
            },
            paint: new Map([["node.zIndex", values]]),
            worth: 0,
        });
    }

    /**
     * The layer standing for a folded run: what the run painted, kept per element.
     * @param run - The run.
     * @param paint - What it painted per channel.
     * @returns The layer.
     */
    #folded(run: readonly FoldableLayer[], paint: ReadonlyMap<Channel, readonly unknown[]>): Building {
        const encode: Record<string, Binding> = {};
        for (const [channel, values] of paint) {
            encode[channel] = { by: this.#keepNew(`fold.${channel}`, values), scale: "passthrough" };
        }

        return {
            bucket: 0,
            ruleId: `${this.#kind}.folded`,
            spec: {
                name: `${this.#kind}.folded`,
                target: this.#kind,
                kind: "custom",
                selector: this.#scoped({ match: "everything" }),
                set: {},
                encode,
            },
            paint: new Map(paint as Map<Channel, unknown[]>),
            worth: 0,
        };
    }
}

/**
 * The nodes each node nests, by row, from graph-io's `parent` (one parent) and `parents` (a list)
 * node columns.
 * @param snapshot - The imported graph.
 * @returns The children of every node that has any.
 */
export function childrenOf(snapshot: GraphSnapshot): Map<number, number[]> {
    const out = new Map<number, number[]>();
    for (const role of ["parent", "parents"] as const) {
        const column = snapshot.nodes.byRole(role);
        if (column === null) {
            continue;
        }

        for (let row = 0; row < snapshot.nodeCount; row++) {
            const value = column.isSet(row) ? plain(column.value(row)) : null;
            for (const parent of parentRows(value, row, snapshot.nodeCount)) {
                const held = out.get(parent) ?? [];
                held.push(row);
                out.set(parent, held);
            }
        }
    }

    return out;
}

/**
 * The parent rows one node's `parent` or `parents` value names: valid rows other than its own.
 * @param value - The column's value for the node: a row, a list of rows or nothing.
 * @param row - The node's own row.
 * @param nodeCount - How many nodes the graph has.
 * @returns The parent rows.
 */
function parentRows(value: unknown, row: number, nodeCount: number): number[] {
    const list: unknown[] = Array.isArray(value) ? value : [value];
    return list.filter((p): p is number => typeof p === "number" && p !== row && p >= 0 && p < nodeCount);
}

/** The first segment after `data.` in an expression, bare or quoted. */
/**
 * The table of a discrete mapping: each category of the column with the one value the channel draws for it, and the
 * categories it draws nothing for.
 * @param raw - The column's values.
 * @param drawn - The channel's values.
 * @param match - Which elements the rule selects.
 * @returns The table, or null when no table draws exactly what the file gives.
 */
function discreteTable(
    raw: readonly unknown[],
    drawn: readonly unknown[],
    match: readonly boolean[],
): { map: Map<string, unknown>; unmapped: Set<string> } | null {
    const map = new Map<string, unknown>();
    const unmapped = new Set<string>();
    for (let i = 0; i < raw.length; i++) {
        const absent = !match[i] || raw[i] === null || raw[i] === undefined;
        if (absent && match[i] && drawn[i] !== null) {
            return null;
        }

        const key = absent ? undefined : categoryOf(raw[i]);
        if (key === null) {
            return null;
        }

        const value = drawn[i];
        if (key === undefined) {
            continue;
        }

        if (value === null) {
            unmapped.add(key);
        } else if (!tableValue(map, key, value)) {
            return null;
        }
    }

    return { map, unmapped };
}

/**
 * Puts one category's value in a table. A map value is a string or a number: a boolean channel keeps its values per
 * element.
 * @param map - The table, added to.
 * @param key - The category.
 * @param value - The value drawn for it.
 * @returns False when the value cannot be a table value or another value was drawn for the category.
 */
function tableValue(map: Map<string, unknown>, key: string, value: unknown): boolean {
    if (typeof value !== "string" && typeof value !== "number") {
        return false;
    }

    if (map.has(key) && !same(map.get(key), value)) {
        return false;
    }

    map.set(key, value);
    return true;
}

/**
 * Records what a layer paints on a channel, for folding and for the export back. A whole label style is no scalar:
 * its layers are never folded.
 * @param layer - The layer being built.
 * @param channel - The channel.
 * @param drawn - What it paints, by row.
 */
function recordPaint(layer: Building, channel: Channel, drawn: readonly unknown[]): void {
    const whole = channelDescriptor(channel)?.accepts === "labelStyle";
    const paint = whole
        ? drawn.map((value) => (typeof value === "object" && value !== null ? value : null))
        : drawn.map((value) => drawnAs(channel, value));
    layer.drawn ??= new Map(layer.paint ?? []);
    layer.drawn.set(channel, paint);
    if (whole) {
        (layer as { paint: Building["paint"] }).paint = null;
    } else {
        layer.paint?.set(channel, paint);
    }
}

/**
 * The paths a layer graphty wrote reads: its selector's and its bindings'.
 * @param spec - The layer.
 * @returns The paths, or null when its expression names a quoted column JSON cannot read (no column this load holds)
 */
function pathsRead(spec: Partial<LayerSpec>): string[] | null {
    const paths: string[] = [];
    const { selector } = spec;
    if (selector?.match === "has" || selector?.match === "top") {
        paths.push(selector.path);
    } else if (selector?.match === "expression" && typeof selector.where === "string") {
        for (const match of selector.where.matchAll(DATA_SEGMENT)) {
            const name = match[1].startsWith('"') ? quotedName(match[1]) : match[1];
            if (name === undefined) {
                return null;
            }

            paths.push(`data.${name}`);
        }
    }

    for (const binding of Object.values(spec.encode ?? {})) {
        if (typeof binding === "object" && binding !== null && "by" in binding && typeof binding.by === "string") {
            paths.push(binding.by);
        }
    }

    return paths;
}

const DATA_SEGMENT = /(?<![\w."])data\.("(?:[^"\\]|\\.)*"|[A-Za-z_]\w*)/g;

/** The label positions the element draws. */
const LOCATIONS: ReadonlySet<string> = new Set([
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
]);

/**
 * A quoted name read back as its text.
 * @param quoted - The name with its quotes, escaped as JSON.
 * @returns The text, or undefined when it holds an escape JSON rejects.
 */
function quotedName(quoted: string): string | undefined {
    try {
        const text: unknown = JSON.parse(quoted);
        return typeof text === "string" ? text : undefined;
    } catch {
        return undefined;
    }
}

/**
 * The segments of a dotted path, each quoted name read back as its text.
 * @param text - The path's segments, joined with dots.
 * @returns The segments, or undefined when a quoted name holds an escape JSON rejects.
 */
function splitSegments(text: string): string[] | undefined {
    const out: string[] = [];
    let at = 0;
    while (at < text.length) {
        if (text[at] === '"') {
            const end = closingQuote(text, at + 1, '"');
            const name = quotedName(text.slice(at, end + 1));
            if (name === undefined) {
                return undefined;
            }

            out.push(name);
            at = end + 2;
        } else {
            const dot = text.indexOf(".", at);
            const end = dot === -1 ? text.length : dot;
            out.push(text.slice(at, end));
            at = end + 1;
        }
    }

    return out;
}

/**
 * The predicates an `and` or an `or` combines.
 * @param where - The predicate.
 * @returns Them, or null for any other predicate.
 */
function listOf(where: Predicate): readonly Predicate[] | null {
    if ("and" in where) {
        return where.and;
    }

    return "or" in where ? where.or : null;
}

/** How layers of one sort may share one layer: constants, or per-element copies of a file's values. */
type MergeSort = "set" | "copies" | null;

/**
 * The sort of layer `mergeLikeLayers` may merge: one that sets constants only, or one that only copies a file's
 * values per element (kind `custom`). A mapping or group the file declares, an end label's face and a layer rebuilt from one graphty
 * wrote are never merged.
 * @param layer - The layer.
 * @param held - The ids of the rules whose layers keep their own (the file's declared groups and mappings).
 * @returns The sort, or null.
 */
function mergeSortOf(layer: Building, held: ReadonlySet<string>): MergeSort {
    if (layer.fallback !== undefined || layer.ends === true || (layer.drawn ?? layer.paint) === null) {
        return null;
    }
    if (layer.ruleId !== undefined && held.has(layer.ruleId)) {
        return null;
    }
    const sets = Object.keys(layer.spec.set).length > 0;
    const encodes = Object.keys(layer.spec.encode).length > 0;
    if (sets && !encodes) {
        return "set";
    }
    return encodes && !sets && layer.spec.kind === "custom" ? "copies" : null;
}

/**
 * The channels a layer writes, with a label's fields read as the label style they are part of.
 * @param layer - The layer.
 * @returns Per written channel, the channel it lands in.
 */
function writesOf(layer: Building): Map<string, Channel> {
    return new Map(
        [...Object.keys(layer.spec.set), ...Object.keys(layer.spec.encode)].map((key) => [
            key,
            labelFieldOf(key as Channel)?.into ?? (key as Channel),
        ]),
    );
}

/**
 * Whether a layer written above another in one layer would paint what the two do apart. Two constants of the same
 * channel stack (the upper wins); anything else that lands in one channel twice is not merged.
 * @param below - The lower layer's writes.
 * @param above - The upper layer's writes.
 * @param sort - What the layers are.
 * @returns True when they merge.
 */
function mergesOver(below: Map<string, Channel>, above: Map<string, Channel>, sort: MergeSort): boolean {
    return !clashes(below, above, sort === "set");
}

/**
 * Whether two layers write the same thing: one channel, or a label style and one of its fields.
 * @param below - The lower layer's writes.
 * @param above - The upper layer's writes.
 * @param overrides - Whether the same constant channel in both is allowed (the upper wins).
 * @returns True when they clash.
 */
function clashes(below: Map<string, Channel>, above: Map<string, Channel>, overrides: boolean): boolean {
    const whole = (key: string, into: Channel): boolean =>
        key === into && channelDescriptor(into)?.accepts === "labelStyle";
    return [...above].some(([key, into]) =>
        [...below].some(([lowKey, lowInto]) => {
            if (into !== lowInto) {
                return false;
            }
            if (key === lowKey) {
                return !overrides || whole(key, into);
            }
            return whole(key, into) || whole(lowKey, lowInto);
        }),
    );
}

/**
 * What two layers' specs share when one may hold the other: everything but their name, kind and channels.
 * @param layer - The layer.
 * @returns The rest of its spec, as text.
 */
function placeOf(layer: Building): string {
    const { name: _name, kind: _kind, set: _set, encode: _encode, ...rest } = layer.spec;
    return JSON.stringify(rest);
}

/**
 * The layer a layer may move into: the nearest one below of its sort and place, reached past layers that write
 * none of its channels, when the two merge.
 * @param out - The layers kept so far, bottom first.
 * @param layer - The layer.
 * @param held - The ids of the rules whose layers keep their own.
 * @returns Its index in `out`, or -1.
 */
function mergeTarget(out: readonly Building[], layer: Building, held: ReadonlySet<string>): number {
    const sort = mergeSortOf(layer, held);
    if (sort === null) {
        return -1;
    }
    const writes = writesOf(layer);
    for (let at = out.length - 1; at >= 0; at--) {
        const below = out[at];
        const belowWrites = writesOf(below);
        if (mergeSortOf(below, held) === sort && placeOf(below) === placeOf(layer)) {
            return mergesOver(belowWrites, writes, sort) ? at : -1;
        }
        if (clashes(belowWrites, writes, false)) {
            return -1;
        }
    }
    return -1;
}

/**
 * The layers with each like layer moved into the first one below it that it could share: a file's defaults, the
 * program's defaults beneath them and the values settling derives from them (corners, the drawing of its labels) are
 * one layer of constants per kind, and the per-element copies of a file's values one layer, instead of a layer per rule
 * (issue #9297). A layer is moved down only past layers that write none of its channels, so the picture is unchanged.
 * @param layers - The layers of one kind, bottom first.
 * @param count - How many elements of the kind the load has.
 * @param held - The ids of the rules whose layers keep their own: a group or mapping the file declares is a style the
 * reader named, so it stays a layer of its own.
 * @returns The layers, bottom first.
 */
function mergeLikeLayers(layers: readonly Building[], count: number, held: ReadonlySet<string>): Building[] {
    const out: Building[] = [];
    for (const layer of layers) {
        const into = mergeTarget(out, layer, held);
        if (into < 0) {
            out.push(layer);
            continue;
        }

        const below = out[into];
        out[into] = {
            ...below,
            spec: {
                ...below.spec,
                set: { ...below.spec.set, ...layer.spec.set },
                encode: { ...below.spec.encode, ...layer.spec.encode },
            },
            paint: below.paint === null || layer.paint === null ? null : stacked(below.paint, layer.paint, count),
            drawn: stacked(below.drawn ?? below.paint ?? new Map(), layer.drawn ?? layer.paint ?? new Map(), count),
            worth: below.worth + layer.worth,
        };
    }
    return out;
}

/**
 * What two layers paint per channel and element, the upper over the lower.
 * @param below - The lower layer's painting.
 * @param above - The upper layer's painting.
 * @param count - How many elements.
 * @returns The painting.
 */
function stacked(
    below: ReadonlyMap<Channel, unknown[]>,
    above: ReadonlyMap<Channel, unknown[]>,
    count: number,
): Map<Channel, unknown[]> {
    const out = new Map<Channel, unknown[]>([...below].map(([channel, values]) => [channel, [...values]]));
    for (const [channel, values] of above) {
        const held = out.get(channel) ?? new Array<unknown>(count).fill(null);
        values.forEach((value, i) => {
            if (value !== null && value !== undefined) {
                held[i] = value;
            }
        });
        out.set(channel, held);
    }
    return out;
}

/**
 * The name of the layers a rule makes: the rule's own default name, which says what it does, or its id when it has none.
 * @param rule - The rule.
 * @returns The name.
 */
function layerNameOf(rule: StyleRule): string {
    return rule.name ?? rule.id;
}

/**
 * The kind of layer a rule makes: a mapping or a group is an encoding, and its defaults and
 * per-element copies are custom. A file's defaults are the file's styling, drawn like any other
 * layer (issue #7495).
 * @param rule - The rule.
 * @returns The kind.
 */
function layerKindOf(rule: StyleRule): LayerKind {
    return rule.role === "mapping" || rule.role === "group" ? "encoding" : "custom";
}
