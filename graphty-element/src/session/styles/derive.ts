/**
 * @file What a finished run suggests be drawn from it: one derivation, for every algorithm.
 *
 * A run already declares everything a first picture needs. Its SHAPE says whether it measured
 * every element, named a subset of them, or produced a table that is read rather than painted;
 * the shape's contract says which field carries the answer and which half of the graph carries
 * the field. So the layer is DERIVED from those declarations rather than written out per
 * algorithm -- and the twenty-four hand-written `suggestedStyles` blocks the element ships today,
 * ten of which paint the whole graph from one algorithm's result, have nothing to replace them
 * with here, because there is one derivation and it has no per-algorithm branch to get wrong.
 *
 * WHAT COMES OUT, BY SHAPE:
 *
 * - A node or edge metric measured every element it looked at, so its primary field drives a
 *   color on that half -- continuous, because the values are a measurement.
 * - A community, a layered grouping or a category table puts each element in a group, so its
 *   primary field drives a color too -- categorical, because group 7 is not seven of anything.
 * - A route, a chosen set of nodes or a chosen set of edges names a subset rather than measuring
 *   everything, so it is a MARK: "these ones", not "this much". A mark is an ordinary layer that
 *   sets real channels on the chosen elements -- a color on each, and a width on an edge -- with
 *   values of its own ({@link SUGGESTED_MARK_STYLE}). It is not a highlight: it does not follow
 *   the element's highlight color, and it is not exclusive, so two algorithms' marks stack.
 * - A list of scored pairs, a time series and a bare fact publish nothing per element, so they
 *   suggest nothing. A picture would have to invent the thing it painted.
 * - A run whose primary field leaves the node color free, and which also puts nodes in named
 *   groups -- a node field of type string: the two sides of a pairing or a cut, the source and the
 *   sink of a flow -- also colors those nodes by their group, categorically. Only the nodes
 *   carrying the group are painted, and every one of them is part of the result.
 *
 * NOTHING HERE WRITES A SELECTOR, A SCALE OR A PALETTE, AND THAT IS THE POINT. A suggestion names
 * the run, the field and the channel; `planEncoding` writes the selector -- `{ match: "has" }`,
 * scoped to exactly the elements carrying that run's value -- and settles the scale and the
 * palette from the shape. A derivation that restated any of them would be a second opinion about
 * decisions that already have one place to live, and the first time the two disagreed the picture
 * would stop matching its own legend.
 *
 * THE RULE THIS EXISTS TO KEEP: a derived layer paints ONLY the elements carrying that run's
 * result. An element the algorithm measured nothing about is not the algorithm's to paint -- not
 * to a default, not to a muted gray, not to full opacity. Dimming what an algorithm did not
 * choose is a reader's decision and belongs to whoever is reading, never to the run.
 *
 * Nothing here reaches Babylon.js, Lit or the DOM.
 */

import type { BindingOverflow, Channel, FieldDescriptor, PaletteId, StaticStyle } from "../../catalog/types";
import { EDGE_CONSTANTS } from "../../constants/meshConstants";
import { resultShapeContract } from "../results/types";
import type { RunStyle } from "../runs/types";
import { PRIMARY_CHANNELS } from "./channels";
import type { EncodingRun, EncodingSpec } from "./EncodingSpec";
import type { SelectorTarget } from "./predicate";
import type { HighlightSpec, MarkSpec } from "./StylesApi";

// ---------------------------------------------------------------------------------------------
// What a run suggests
// ---------------------------------------------------------------------------------------------

/** Binding one of a run's measurements to a channel, which is what `styles.encode` takes. */
export interface EncodingSuggestion {
    /** Which verb applies it. */
    readonly as: "encoding";
    /** The channel it would paint, which is the one thing another layer can be checked against. */
    readonly channels: readonly Channel[];
    /** The encoding itself. */
    readonly spec: EncodingSpec;
}

/** Painting the elements a run chose, which is what `styles.highlight` takes. */
export interface HighlightSuggestion {
    /** Which verb applies it. */
    readonly as: "highlight";
    /**
     * The channels it would paint: the color of each half the run chose.
     *
     * A route publishes its membership on nodes and on edges, so it names both. Said here rather
     * than left for the caller to work out, because whether a suggestion clashes with a layer
     * somebody wrote by hand is a question about channels and nothing else.
     */
    readonly channels: readonly Channel[];
    /** The highlight itself. */
    readonly spec: HighlightSpec;
}

/** Painting the elements a run chose with fixed channel values, which is what `styles.mark` takes. */
export interface MarkSuggestion {
    /** Which verb applies it. */
    readonly as: "mark";
    /**
     * The color channel of each half the run chose: what a layer somebody wrote by hand is
     * checked against. The width an edge mark also sets travels with its color.
     */
    readonly channels: readonly Channel[];
    /** The mark itself, with the channel values it paints. */
    readonly spec: MarkSpec;
}

/**
 * One thing a run suggests be drawn from it.
 *
 * The element's own derivation suggests an encoding or a mark. `HighlightSuggestion` stays in the
 * union for a suggestion built by hand.
 */
export type StyleSuggestion = EncodingSuggestion | HighlightSuggestion | MarkSuggestion;

// ---------------------------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------------------------

/** A run whose shape has nothing per element to draw suggests nothing, and says so once. */
const NOTHING: readonly StyleSuggestion[] = Object.freeze([]);

/**
 * The node size range `style: { size: true }` uses.
 *
 * It starts at 1, the default node size, so the node the run ranks lowest looks exactly as it did
 * and the encoding only ever makes nodes bigger. It stops at 3 because at the element's default
 * layout spacing a node three times the default still leaves its neighbors and their edges in
 * view; the Combined stories' [1, 5] reads well on 20 nodes and swallows neighbors on a dense
 * graph.
 */
export const DEFAULT_SIZE_RANGE: readonly [number, number] = Object.freeze([1, 3]);

/**
 * The edge width range `style: { size: true }` uses on an edge measurement.
 *
 * It starts at the default edge width for the reason {@link DEFAULT_SIZE_RANGE} starts at the
 * default node size: the edge the run ranks lowest looks exactly as it did, and the encoding only
 * ever makes edges wider. It stops at twice the default, which keeps the widest edge clear of the
 * nodes it joins at the element's default sizes.
 */
export const DEFAULT_EDGE_WIDTH_RANGE: readonly [number, number] = Object.freeze([
    EDGE_CONSTANTS.DEFAULT_LINE_WIDTH,
    EDGE_CONSTANTS.DEFAULT_LINE_WIDTH * 2,
]);

/** The channel `style: { size }` paints on each half, and the range `size: true` means there. */
const SIZE_CHANNEL = {
    node: { channel: PRIMARY_CHANNELS.node.size, range: DEFAULT_SIZE_RANGE, shape: "node-metric" },
    edge: { channel: PRIMARY_CHANNELS.edge.size, range: DEFAULT_EDGE_WIDTH_RANGE, shape: "edge-metric" },
} as const satisfies Record<SelectorTarget, { channel: Channel; range: readonly [number, number]; shape: string }>;

/**
 * What an algorithm's chosen elements are painted: Okabe-Ito vermilion, and an edge three times
 * the default width so a chosen edge reads as chosen whatever its color. Its own values, not the
 * element's highlight color, so changing that color leaves every algorithm's picture alone.
 */
const SUGGESTED_MARK_STYLE: StaticStyle = Object.freeze({
    "node.color": "#D55E00",
    "edge.color": "#D55E00",
    "edge.width": EDGE_CONSTANTS.DEFAULT_LINE_WIDTH * 3,
});

/** The color channel that paints one half of the graph. */
const COLOR_CHANNEL = {
    node: PRIMARY_CHANNELS.node.color,
    edge: PRIMARY_CHANNELS.edge.color,
} as const satisfies Record<SelectorTarget, Channel>;

/**
 * The halves of the graph a run published its primary field on.
 *
 * Read from the fields the run ACTUALLY published rather than from the shape's contract: a run
 * that stopped early, or an algorithm that fills fewer fields than it declares, publishes what it
 * publishes, and a suggestion naming a field nothing carries would be refused on application and
 * paint nothing either way.
 * @param fields - The fields the run published.
 * @param name - The field the shape declares primary.
 * @returns The halves carrying it, node before edge, empty when neither does.
 */
function halvesCarrying(fields: readonly FieldDescriptor[], name: string): readonly SelectorTarget[] {
    const halves: SelectorTarget[] = [];

    for (const half of ["node", "edge"] as const) {
        if (fields.some((field) => field.name === name && field.kind === half)) {
            halves.push(half);
        }
    }

    return halves;
}

// ---------------------------------------------------------------------------------------------
// The derivation
// ---------------------------------------------------------------------------------------------

/**
 * What one finished run suggests be drawn from it.
 *
 * Pure, and cheap: it reads what the run declares about its own result and never the values
 * behind it, so a consumer can ask before it decides whether to paint, and the auto-apply policy
 * asks the same question the same way.
 *
 * `style: { palette }` names the palette the color suggestion paints from, `{ overflow }` what a
 * partition does past that palette's colors, and `{ color: false }`
 * drops the color suggestion of a measurement or a partition. Otherwise `style` adds to the
 * suggestions and never takes from them: `{ size }` appends a node size over
 * the same field for a node measurement, or an edge width for an edge measurement, and everything else -- `true`, `false`, left off --
 * suggests the color alone. Whether to paint at all is the auto-apply policy's question.
 * @param run - The run, read for its shape and the fields it published.
 * @param style - The run's style option, read for `size` and `name`.
 * @returns What to draw, empty when the run's result is read rather than painted.
 */
export function suggestStyles(run: EncodingRun, style: RunStyle = true): readonly StyleSuggestion[] {
    const { layer, primaryField } = resultShapeContract(run.shape);

    if (layer === "none" || primaryField === null) {
        return NOTHING;
    }

    const halves = halvesCarrying(run.fields, primaryField);

    if (halves.length === 0) {
        return NOTHING;
    }

    const options = typeof style === "object" ? style : {};
    const colored = options.color !== false;
    let primary: readonly StyleSuggestion[] = [];

    if (layer === "highlight") {
        primary = [markOf(run, primaryField, halves)];
    } else if (colored) {
        primary = halves.map((half) => encodingOf(run, primaryField, half, options.palette, options.overflow));
    }

    const grouping = layer === "highlight" || colored ? groupingOf(run, primaryField, primary) : null;
    const size = sizeOf(run, primaryField, halves, style);

    const all = [...primary, ...(grouping === null ? [] : [grouping]), ...(size === null ? [] : [size])];
    const { name } = options;

    return Object.freeze(
        name === undefined ? all : all.map((each) => ({ ...each, spec: { ...each.spec, name } }) as StyleSuggestion),
    );
}

/**
 * The size a run started with `style: { size }` asks for: a node size for a node measurement, an
 * edge width for an edge measurement.
 *
 * Only a measurement has an amount to give: a group id is not an amount, and a chosen subset is
 * "these ones", not "this much". Anything else is ignored rather than refused, the same way the
 * color suggestion depends on the shape. The encoding names the run and the field and nothing
 * else, so `planEncoding` scopes it to exactly the elements carrying the value, as it does the
 * color.
 * @param run - The run.
 * @param field - Its primary field.
 * @param halves - The halves carrying it.
 * @param style - The run's style option.
 * @returns The encoding, or null when no size was asked for or the result has none to give.
 */
function sizeOf(
    run: EncodingRun,
    field: string,
    halves: readonly SelectorTarget[],
    style: RunStyle,
): EncodingSuggestion | null {
    const size = typeof style === "object" ? style.size : undefined;
    const half = halves.find((each) => SIZE_CHANNEL[each].shape === run.shape);

    if (size === undefined || size === false || half === undefined) {
        return null;
    }

    const { channel, range } = SIZE_CHANNEL[half];
    const [min, max] = size === true ? range : size;

    return {
        as: "encoding",
        channels: Object.freeze([channel]),
        spec: { run: run.id, field, channel, range: [min, max] },
    };
}

/**
 * The mark a chosen subset suggests.
 * @param run - The run.
 * @param field - Its primary field.
 * @param halves - The halves carrying it.
 * @returns The mark.
 */
function markOf(run: EncodingRun, field: string, halves: readonly SelectorTarget[]): MarkSuggestion {
    // One suggestion for the whole run, not one per half: `mark()` paints every half the run
    // chose in a single call, because a route is one thing however many kinds of element it
    // runs through.
    return {
        as: "mark",
        channels: Object.freeze(halves.map((half) => COLOR_CHANNEL[half])),
        spec: { run: run.id, field, set: SUGGESTED_MARK_STYLE },
    };
}

/**
 * The color encoding of one field on one half.
 * @param run - The run.
 * @param field - The field.
 * @param half - The half it is published on.
 * @param palette - The palette the run asked for, when it asked for one.
 * @param overflow - What the run asked a partition to do past the palette, when it asked.
 * @returns The encoding.
 */
function encodingOf(
    run: EncodingRun,
    field: string,
    half: SelectorTarget,
    palette?: PaletteId,
    overflow?: BindingOverflow,
): EncodingSuggestion {
    const channel = COLOR_CHANNEL[half];

    return {
        as: "encoding",
        channels: Object.freeze([channel]),
        spec: {
            run: run.id,
            field,
            channel,
            ...(palette === undefined ? {} : { palette }),
            ...(overflow === undefined ? {} : { overflow }),
        },
    };
}

/**
 * The categorical node color for the group a run put its nodes in, when the node color is free.
 * @param run - The run.
 * @param primaryField - The field its shape declares primary, which is never the group.
 * @param primary - What the primary field already suggests.
 * @returns The encoding, or null when there is no group or the node color is already taken.
 */
function groupingOf(
    run: EncodingRun,
    primaryField: string,
    primary: readonly StyleSuggestion[],
): EncodingSuggestion | null {
    if (primary.some((suggestion) => suggestion.channels.includes(COLOR_CHANNEL.node))) {
        return null;
    }

    const group = run.fields.find(
        (field) => field.kind === "node" && field.type === "string" && field.name !== primaryField,
    );

    return group === undefined ? null : encodingOf(run, group.name, "node");
}
