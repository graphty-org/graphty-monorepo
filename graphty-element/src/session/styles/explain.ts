/**
 * @file "Why is this node red?", answered in one call -- and the verb that makes the answer
 * editable.
 *
 * WHAT THIS REPLACES. A consumer holding a selected node and a stack of layers has to answer
 * three questions at once: what is this element painted, which layer painted each part of it, and
 * can a person change any of it here. Without a door for that, the consumer reconstructs it from
 * the outside: `graphty/src/components/shell/inspector/calculatedChannels.ts` spends 311 lines
 * prefix-matching the element's own dotted style paths back to five channel names, and its header
 * records the real reason it exists -- the element's internal merge order means a rule beats a
 * hand edit ON THE SAME REPAINT, so a control offered for a calculated channel would take a
 * value, write it, and be overwritten before the frame was drawn. That is a fact about the
 * element's merge, so the element is what should state it. {@link explainStyle} does, in
 * {@link ChannelExplanation.editable} and its `fact`.
 *
 * THE ANSWER IS COMPUTED THE WAY THE PICTURE WAS. The stack is walked bottom first, each layer's
 * selector is asked about this one element, and each of its prepared bindings is asked for this
 * one element's value -- the same order, the same closures and the same bindings the repaint
 * used. It is therefore not a second implementation of the merge that can drift from the first:
 * a change to how layers stack changes both readings, because there is one reading.
 *
 * THIS IS THE ONE CASE THE COLUMNAR REPAINT LEAVES TO A CALLER. Building a 23-key resolved style
 * costs 47 ms at fifty thousand nodes, so the repaint keeps columns and materializes a style only
 * where something asks about ONE element. This is that ask. It is O(the stack's depth), it
 * allocates one object, and it is a synchronous read like every other question about state the
 * session already holds.
 *
 * RESOLVING TO A FIXED VALUE IS A READ TOO. {@link resolveToStatic} works out the value a rule
 * reduces to and the patch that writes it, and changes nothing: applying the patch is
 * `styles.update()`, which is a command, takes its turn in the queue and repaints. Computing the
 * patch here and committing it there keeps the law that a write is a `Run` and a read is a
 * property, and it lets a consumer show a person the value before it is applied.
 *
 * Nothing here reaches Babylon.js, Lit or the DOM.
 */

import { projectShaderDescriptor } from "../../catalog/shaderRegistry";
import { shaderCovers, type ShaderUse } from "../../catalog/shaders";
import type {
    Channel,
    ChannelValue,
    EdgeId,
    Encoding,
    LayerId,
    LayerSpec,
    NodeId,
    Path,
    RuleTree,
    TopTies,
} from "../../catalog/types";
import { GraphtyError } from "../../errors";
import { rankEntries, topOfRanking } from "../results/statistics";
import type { CodedFact } from "../shared";
import {
    CHANNEL_DESCRIPTORS,
    CHANNELS,
    type ChannelValues,
    drawnUses,
    isChannel,
    isShaderListChannel,
    labelFieldOf,
    labelPatchOf,
    mergeChannelValue,
    mergeLabelStyle,
    parseShaderParamAddress,
    STACK_CAP,
} from "./channels";
import { type PreparedBinding, requireChannel, type StyleAdjustmentCode } from "./encoding";
import type { CompiledLayer, Layer, PathDirectory } from "./Layer";
import type { EncodingLookup, ValueReach } from "./legend";
import {
    columnsFor,
    type ElementColumns,
    type ElementPredicate,
    type SelectorSource,
    type SelectorTarget,
} from "./predicate";
import type { ResolvedStyle } from "./repaint";

// ---------------------------------------------------------------------------------------------
// What an explanation is
// ---------------------------------------------------------------------------------------------

/** The element being asked about: one node, or one edge. */
export type ExplainTarget =
    | {
          /** The node's id. */
          readonly node: NodeId;
      }
    | {
          /** The edge's id. */
          readonly edge: EdgeId;
      };

/** One layer's share of what an element is painted. */
export interface StyleContribution {
    /** The layer. */
    readonly layerId: LayerId;
    /** What it is called, so a list reads without a second lookup. */
    readonly name: string;
    /** The channels it painted on this element, in the order it painted them. */
    readonly properties: readonly Channel[];
    /** What it painted each of them. A later layer may have painted over any of these. */
    readonly values: Readonly<Record<string, unknown>>;
}

/** One channel of the merged style: who won it, and whether a person can change it here. */
export interface ChannelExplanation {
    /** The channel. */
    readonly channel: Channel;
    /** The topmost layer that painted it, which is the one a reader is looking at. */
    readonly layerId: LayerId;
    /** Whether that layer wrote a fixed value or worked one out from the data. */
    readonly mode: "static" | "encoded";
    /** Whether a consumer may offer a control that writes this channel on that layer. */
    readonly editable: boolean;
    /**
     * Why not, when it is not, as a code and its values for the application to word. Present
     * exactly when `editable` is false.
     * @since 3.17.0
     */
    readonly fact?: CodedFact<ChannelRefusalCode>;
    /**
     * The layer whose shader is drawn instead of this channel on this element: a card draws in
     * place of the shape, a look in place of the material (see `shaderCovers`). A card and a shape
     * follow "the topmost layer wins", so a shape on a layer above the card's is drawn and is not
     * covered. Absent when the channel is drawn.
     * @since 3.36.0
     */
    readonly coveredBy?: LayerId;
}

/**
 * Why a channel cannot be edited on the layer that won it, as the `code` of its
 * {@link ChannelExplanation.fact}. The application words it; graphty-element writes no sentence
 * for it. Each code's `params`:
 *
 * | Code | Params |
 * | --- | --- |
 * | `channel.encoded` | `layerId`, `name`: the layer; `channel`; `path`: the path the layer works the channel out from. Resolve the rule to a fixed value (`styles.resolveToStatic`) first |
 *
 * New codes may be added in a minor release: word an unknown one generically.
 * @since 3.17.0
 */
export type ChannelRefusalCode = "channel.encoded";

/** Everything there is to say about why one element looks the way it does. */
export interface StyleExplanation {
    /**
     * Everything the element is painted, with the topmost writer of each channel standing.
     *
     * A label style is merged field by field, the highest layer winning each field, and the label
     * field channels (`node.labelSize` and the rest) are merged into it rather than listed on
     * their own: this is the label style the canvas draws.
     */
    readonly merged: ResolvedStyle;
    /** Every layer that painted any of it, BOTTOM FIRST, which is the order they painted in. */
    readonly contributions: readonly StyleContribution[];
    /**
     * One entry per channel something painted, in the order the channel table lists them.
     *
     * The table's order rather than the paint order, because a properties panel draws one row per
     * channel and its rows must not move when a layer is added.
     */
    readonly channels: readonly ChannelExplanation[];
}

/** One value a channel is painted across several elements, and the layer that decided it. */
export interface ChannelShare {
    /** The value, as {@link StyleExplanation.merged} reports it for one element. */
    readonly value: unknown;
    /** The topmost layer that painted it. */
    readonly layerId: LayerId;
    /** How many of the elements are painted this value by this layer. */
    readonly count: number;
}

/**
 * One channel across several elements: whether every element painted on it agrees, and on what.
 *
 * Two elements agree only when they carry the same value AND the same layer decided it, so a
 * layer that writes the value the layer beneath already wrote is a second answer, not the same
 * one. Elements nothing painted on the channel are left out of the comparison and counted in
 * `unpainted`.
 */
export type ChannelAgreement =
    | {
          /** The channel. */
          readonly channel: Channel;
          /** Every painted element carries the same value from the same layer. */
          readonly state: "agree";
          /** The value they all carry. */
          readonly value: unknown;
          /** The layer that decided it for all of them. */
          readonly layerId: LayerId;
          /** How many elements of this channel's kind nothing painted on it. */
          readonly unpainted: number;
          /**
           * How many of the painted elements draw a shader instead of this channel (a sprite in
           * place of the shape). Absent when none do. @since 3.36.0
           */
          readonly covered?: number;
          /**
           * Present only when the answer was read over a row (`over`, {@link StyleAgreement.readOver}
           * `"row"`): on how many of the row's elements this channel is not drawn as the row's own
           * layers paint it -- a layer outside the row decides it, or a shader draws in place of
           * it. Each element is counted once. @since 3.40.0
           */
          readonly overridden?: number;
      }
    | {
          /** The channel. */
          readonly channel: Channel;
          /** The painted elements carry more than one value, or one value from more than one layer. */
          readonly state: "mixed";
          /** Each value and deciding layer, most elements first. */
          readonly breakdown: readonly ChannelShare[];
          /** How many elements of this channel's kind nothing painted on it. */
          readonly unpainted: number;
          /**
           * How many of the painted elements draw a shader instead of this channel (a sprite in
           * place of the shape). Absent when none do. @since 3.36.0
           */
          readonly covered?: number;
          /**
           * Present only when the answer was read over a row (`over`, {@link StyleAgreement.readOver}
           * `"row"`): on how many of the row's elements this channel is not drawn as the row's own
           * layers paint it -- a layer outside the row decides it, or a shader draws in place of
           * it. Each element is counted once. @since 3.40.0
           */
          readonly overridden?: number;
      };

/** How several elements look, channel by channel. */
export interface StyleAgreement {
    /**
     * One entry per channel something painted on at least one element, in the order the channel
     * table lists them.
     */
    readonly channels: readonly ChannelAgreement[];
    /**
     * Which elements the answer was read over, present only when the call named a row with
     * `over`: `"row"` when it was read over the elements that row matches; `"everyElement"` when
     * the row matches none of them (Selected with nothing selected, Hovered), so the answer was
     * read from the layers whose selector matches every element -- what an element would get on
     * entering the row.
     * @since 3.26.0
     */
    readonly readOver?: "row" | "everyElement";
    /**
     * How many nodes and how many edges the answer was read over: with `over`, every element the
     * row matches across all its layers, each counted once.
     * @since 3.40.0
     */
    readonly elements?: {
        /** How many nodes. */
        readonly nodes: number;
        /** How many edges. */
        readonly edges: number;
    };
}

/**
 * How many elements one layer covers, and on how many it decides each channel it writes.
 *
 * Counts only, never ids, so it stays small at any graph size.
 * @since 3.16.0
 */
export interface StyleCounts {
    /**
     * How many elements the layer's selector selects, whether or not the layer is shown. A hidden
     * layer still matches its elements; it decides none of them.
     */
    readonly matched: number;
    /**
     * What the layer's selector selects among the elements drawn -- those no filter step hides --
     * and how many of its kind are drawn: the same selection read over the graph the filter leaves,
     * the base a style selector is shown against ("10 of 10" where `matched` says 24). Equal to
     * `matched` and the graph's count with no filter on. Always present on counts graphty-element
     * returns; optional only so that counts written by hand before it existed still type-check.
     * @since 3.36.0
     */
    readonly visible?: {
        /** How many of the elements drawn the layer selects. */
        readonly matched: number;
        /** How many elements of the layer's kind are drawn. */
        readonly of: number;
    };
    /**
     * For each channel the layer writes, on how many of the matched elements it is the layer the
     * picture shows: the topmost layer that painted that channel there, worked out by the same walk
     * as `explain` and `agreement`. Every channel the layer writes has a key, 0 when a layer above
     * paints over all of it or the layer is hidden.
     */
    readonly painted: Readonly<Partial<Record<Channel, number>>>;
    /** How many matched elements carry no value (absent or null) for a field the layer reads. */
    readonly noValue: number;
    /**
     * How many matched elements carry a value the layer's scale has no place for, such as a zero
     * or a negative number under a logarithmic scale, or a number outside an explicit domain the
     * scale does not clamp.
     */
    readonly outsideScale: number;
    /**
     * Every value the layer reads, its selector's and its bindings', without repeats, as paths
     * (`data.age`, `results.louvain.group`): what a panel lists as "values read". Empty for a
     * layer that reads none, such as one matching everything with fixed values.
     * @since 3.26.0
     */
    readonly reads: readonly Path[];
    /**
     * For the channels the layer writes, the other layers the picture shows instead on its matched
     * elements, the most elements first: who paints over it. Empty when it wins everywhere, and
     * for a hidden layer.
     * @since 3.26.0
     */
    readonly paintedBy: readonly LayerId[];
    /**
     * Per channel the layer writes, the layers the picture shows instead on its matched elements
     * and on how many each: the three that cover most, then how many more layers
     * cover it. A channel the layer wins everywhere has no entry. What answers "why don't I see my
     * look?" property by property.
     * @since 3.26.0
     */
    readonly covers: Readonly<Partial<Record<Channel, ChannelCovers>>>;
    /**
     * Channels the layer wins on some elements where the canvas draws nothing for them, one fact
     * per channel with how many elements: today an end caption (`edge.arrowHeadText`,
     * `edge.arrowTailText`) on an edge whose end draws no arrow, since a caption hangs from its
     * arrow. Empty when everything the layer wins is drawn. See {@link UndrawnCode}.
     * @since 3.26.0
     */
    readonly undrawn: readonly CodedFact<UndrawnCode>[];
    /**
     * Elements a "top N" in the layer's selector left out because they tie, one fact per top that
     * fell short: a top takes a tie group whole or not at all, so when every element carries the
     * same value (each node of a community carries its community's size) it can take none. Empty
     * when every top took all it was asked for. See {@link LeftOutCode}.
     * @since 3.27.0
     */
    readonly leftOut: readonly CodedFact<LeftOutCode>[];
    /**
     * What each "top N" in the layer's selector took, one fact per top, whichever tie policy it
     * runs: exactly N, fewer because a tie group was left out, more because one was taken whole,
     * or fewer because fewer elements carry the value. What a count line under a top reads. See
     * {@link TopFactCode}.
     * @since 3.26.0
     */
    readonly tops: readonly CodedFact<TopFactCode>[];
    /**
     * What the element draws differently from what the layer worked out on its matched elements,
     * one fact per code and channel, with `params` `{ channel, count }`: how many elements. See
     * {@link StyleAdjustmentCode}. Empty when everything is drawn as worked out. Always present on
     * counts graphty-element returns; optional only so that counts written by hand before it
     * existed still type-check.
     */
    readonly adjusted?: readonly CodedFact<StyleAdjustmentCode>[];
    /**
     * Changes whenever these counts may have changed: on every `style:changed`, and on every change
     * to the data or the run results the layers read. Equal revisions mean equal counts.
     */
    readonly revision: string;
}

/** How many covering layers {@link StyleCounts.covers} lists per channel before counting the rest. */
const COVERS_LISTED = 3;

/**
 * The layers covering one channel of a layer: see {@link StyleCounts.covers}.
 * @since 3.26.0
 */
export interface ChannelCovers {
    /** The layers that cover it most, most elements first, each with how many it covers. */
    readonly layers: readonly {
        /** The layer. */
        readonly layerId: LayerId;
        /** How many elements it covers the channel on. */
        readonly count: number;
    }[];
    /** How many further layers cover it on some elements, beyond `layers`. */
    readonly more: number;
}

/**
 * Why a channel a layer wins draws nothing, as the `code` of a {@link StyleCounts.undrawn} fact.
 * The application words it. Each code's `params`:
 *
 * | Code | Params |
 * | --- | --- |
 * | `caption.noArrow` | `channel`: the caption channel; `arrow`: the arrow channel at that end (`edge.arrowHead`, `edge.arrowTail`), which is `"none"` on those edges -- an undirected graph draws no head until a layer sets one; `count`: how many edges |
 * | `shader.unknown` | `channel`; `shader`: an id the catalog does not list, so what lies beneath is drawn; `count` |
 * | `shader.target-mismatch` | `channel`; `shader`; `expected`, `found`: the target the list takes and the shader's; `count` |
 * | `shader.place-unsupported` | `channel`; `shader`; `place`: a place the shader does not allow, so the use draws nothing; `count` |
 * | `shader.stack-cap` | `left`: the most stacking uses left out on one element; `limit`: how many draw; `count`: how many elements lost one the layer adds |
 * | `shader.group-cap` | `left`: how many of the layer's groups draw no outline, because the graph already draws `limit` (32) outlines across its layers, lowest layers first |
 * | `edge.lift-needs-flat-layout` | `count`: how many edges the layer lifts that are drawn flat, because the view is not a flat layout in 3D (`edge.lift` rises out of a flat layout's plane, so it draws only there) |
 *
 * New codes may be added in a minor release: word an unknown one generically.
 * @since 3.26.0
 */
export type UndrawnCode =
    | "caption.noArrow"
    | "shader.unknown"
    | "shader.target-mismatch"
    | "shader.place-unsupported"
    | "shader.stack-cap"
    | "shader.group-cap"
    | "edge.lift-needs-flat-layout";

/**
 * Why a "top N" took fewer than N, as the `code` of a {@link StyleCounts.leftOut} fact. The
 * application words it. Each code's `params`:
 *
 * | Code | Params |
 * | --- | --- |
 * | `top.tie` | `path`: the value ranked; `n`: how many were asked for; `taken`: how many it took; `value`: the value the left-out group ties at; `count`: how many tie there |
 *
 * New codes may be added in a minor release: word an unknown one generically.
 * @since 3.27.0
 */
export type LeftOutCode = "top.tie";

/**
 * What a "top N" took, as the `code` of a {@link StyleCounts.tops} fact. Every code's `params`
 * carry `path` (the value ranked), `n` (how many were asked for), `taken` (how many it took) and
 * `ties` (`"fewer"` or `"all"`); the two tie codes add `value` (the value the group ties at) and
 * `count` (how many tie there).
 *
 * | Code | Meaning |
 * | --- | --- |
 * | `top.exact` | It took exactly `n`. |
 * | `top.tiesLeftOut` | A tie group at the cut was left out, so it took fewer than `n`. |
 * | `top.tiesTaken` | A tie group at the cut was taken whole, so it took more than `n`. |
 * | `top.fewerMeasured` | Fewer than `n` elements carry a number for `path`, and it took them all. |
 *
 * New codes may be added in a minor release: word an unknown one generically.
 * @since 3.26.0
 */
export type TopFactCode = "top.exact" | "top.tiesLeftOut" | "top.tiesTaken" | "top.fewerMeasured";

/** The elements an agreement is read over, as dense indices. */
export interface AgreementElements {
    /** The nodes. */
    readonly nodes: Iterable<number>;
    /** The edges. */
    readonly edges: Iterable<number>;
}

/** A layer that cannot paint because this session answers none of what it reads. */
export interface UnboundLayer {
    /** The layer. */
    readonly layerId: LayerId;
    /**
     * Why it paints nothing, as a code and its values for the application to word.
     * @since 3.17.0
     */
    readonly fact: CodedFact<UnboundLayerCode>;
    /** The paths it reads that nothing in this session answers. */
    readonly needs: readonly Path[];
}

/**
 * Why a layer paints nothing, as the `code` of its {@link UnboundLayer.fact}. The application
 * words it; graphty-element writes no sentence for it. Each code's `params`:
 *
 * | Code | Params |
 * | --- | --- |
 * | `layer.detached` | `layerId`, `name`: the layer, whose `{match:"member"}` scope cannot be resolved (a set this project does not hold, a cycle); `error`: the `GraphtyErrorCode` the scope was refused with |
 * | `layer.unanswered` | `layerId`, `name`: the layer; `paths`: the paths it reads, none of which this session answers (the same list as `needs`) |
 *
 * New codes may be added in a minor release: word an unknown one generically.
 * @since 3.17.0
 */
export type UnboundLayerCode = "layer.detached" | "layer.unanswered";

/** What converting a rule to a fixed value comes to. */
export interface StaticResolution {
    /** The layer the rule is on. */
    readonly layerId: LayerId;
    /** The channel it paints. */
    readonly channel: Channel;
    /** The fixed value the rule reduces to, in the form a layer is authored with. */
    readonly value: ChannelValue;
    /**
     * The patch that makes the channel a fixed value, for `styles.update(layerId, patch)`.
     *
     * `encode` is present and `undefined` when this was the layer's last rule, which is how an
     * update CLEARS a key rather than leaving it as it was.
     */
    readonly patch: Partial<LayerSpec>;
}

/** Everything an explanation is read from. */
export interface ExplainSources {
    /**
     * The stack with every selector compiled, BOTTOM FIRST, as `styles.compiled()` returns it.
     * @returns The compiled layers.
     */
    stack(): readonly CompiledLayer[];
    /** Where the prepared encodings are read from, in the order the repaint applies them. */
    readonly encoding: EncodingLookup;
    /** What the session can answer about one element, which the selectors were compiled against. */
    readonly elements: SelectorSource;
    /**
     * The dense index of one node.
     * @param id - The node id.
     * @returns Its index, or undefined when the session holds no node with that id.
     */
    nodeIndex(id: NodeId): number | undefined;
    /**
     * The dense index of one edge.
     * @param id - The edge id.
     * @returns Its index, or undefined when the session holds no edge with that id.
     */
    edgeIndex(id: EdgeId): number | undefined;
    /**
     * Which paths this session answers. Absent means it cannot say, and no layer is called
     * unbound -- claiming a path is wrong when nothing was asked would turn every correct layer
     * into a warning.
     */
    readonly paths?: PathDirectory;
    /**
     * Whether the graph is directed now, which decides the head an edge draws when no layer sets
     * one. Absent reads as directed, as the painter does.
     */
    readonly directed?: () => boolean;
    /**
     * Whether the edge on a row is directed: its own direction in a graph that mixes both, the
     * graph's otherwise. Absent reads every edge as {@link ExplainSources.directed} says.
     */
    readonly edgeDirected?: (edge: number) => boolean;
    /**
     * Whether `edge.lift` draws now: only for a flat layout in the 3D view. Absent, the session
     * cannot say, and no lift is reported as drawing nothing.
     */
    readonly liftDrawn?: () => boolean;
    /**
     * Whether a selector's test matches an element, answered from what an earlier reading of the
     * same moment already tested ({@link createSelectorMatches}). Absent, every test is run.
     */
    readonly matches?: SelectorMatches;
    /**
     * Whether a binding that reads data paints an element, answered from what an earlier reading
     * of the same moment already worked out ({@link createPaintAnswers}). Absent, each is painted.
     */
    readonly paints?: PaintAnswers;
}

/**
 * Whether a selector's test matches the element on a row.
 * @param test - The selector's test.
 * @param index - The element's dense index.
 * @returns True when it matches.
 */
export type SelectorMatches = (test: ElementPredicate, index: number) => boolean;

/**
 * Selector answers kept per test, one byte per element row (0 untested, 1 no, 2 yes), so the
 * several readings a style panel takes of one moment test each layer's selector on each element
 * once between them (issue #7966: every reading tested every layer on all 50,000 nodes). Valid
 * only while nothing a selector reads changes: the caller drops it when the moment moves.
 * @returns The answers, filled as they are asked for.
 */
export function createSelectorMatches(): SelectorMatches {
    const kept = keptAnswers<ElementPredicate, undefined>(testSelector);
    return (test, index) => kept(test, index, undefined);
}

/**
 * Whether a binding that reads data paints the element on a row.
 * @param prepared - The binding.
 * @param index - The element's dense index.
 * @param columns - Where the element's value is read from.
 * @returns True when it paints the element.
 */
export type PaintAnswers = (prepared: PreparedBinding, index: number, columns: ElementColumns) => boolean;

/**
 * Paint answers kept per binding, one byte per element row, as {@link createSelectorMatches} keeps
 * selector answers: a run's layer landing at 100,000 nodes was painted per node by each layer's
 * count the legend took, by the Style panel's two agreements over its row, and once more to tell
 * a value outside the scale, only to learn whether it paints (issue #11868). Valid only while
 * nothing a binding reads changes: the caller drops it when the moment moves.
 * @returns The answers, filled as they are asked for.
 */
export function createPaintAnswers(): PaintAnswers {
    return keptAnswers(paintsElement);
}

/**
 * Work out whether one binding paints one element, counted.
 * @param prepared - The binding.
 * @param index - The element.
 * @param columns - Where its value is read from.
 * @returns True when it paints the element.
 */
function paintsElement(prepared: PreparedBinding, index: number, columns: ElementColumns): boolean {
    agreementCounters.paintsWorked++;
    return prepared.paint(prepared.path === null ? undefined : columns.value(index, prepared.path)) !== undefined;
}

/**
 * Yes-or-no answers kept per question and element row (0 unasked, 1 no, 2 yes).
 * @param work - Works one answer out.
 * @returns The answers, filled as they are asked for.
 */
function keptAnswers<K extends object, E>(
    work: (key: K, index: number, extra: E) => boolean,
): (key: K, index: number, extra: E) => boolean {
    const masks = new WeakMap<K, Uint8Array>();
    // The last question's mask: a walk asks one question of every element in a run (`groupByApplies`).
    let lastKey: K | null = null;
    let lastMask: Uint8Array | undefined;
    // One fixed argument, not a rest list: a rest list is an array made on every call, and a count
    // asks 100,000 of them (issue #11868).
    return (key, index, extra) => {
        let mask = key === lastKey ? lastMask : masks.get(key);
        if (mask === undefined || index >= mask.length) {
            const grown = new Uint8Array(Math.max(index + 1, (mask?.length ?? 0) * 2, 64));
            grown.set(mask ?? []);
            mask = grown;
            masks.set(key, mask);
        }
        lastKey = key;
        lastMask = mask;
        if (mask[index] === 0) {
            mask[index] = work(key, index, extra) ? 2 : 1;
        }
        return mask[index] === 2;
    };
}

/**
 * Run a selector's test once, counted.
 * @param test - The selector's test.
 * @param index - The element's dense index.
 * @returns True when it matches.
 */
function testSelector(test: ElementPredicate, index: number): boolean {
    agreementCounters.selectorTests++;
    return test(index);
}

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

/** What an element nothing painted is explained as. */
const NOTHING_PAINTED: StyleExplanation = Object.freeze({
    merged: Object.freeze({}),
    contributions: Object.freeze([]),
    channels: Object.freeze([]),
});

/** Nothing was unbound. */
const NONE_UNBOUND: readonly UnboundLayer[] = Object.freeze([]);

/** A detached layer needs no path. */
const NO_NEEDS: readonly Path[] = Object.freeze([]);

// ---------------------------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------------------------

/**
 * The refusal a call naming an element this session does not hold gets.
 * @param target - What was asked about.
 * @returns The error to throw.
 */
function unknownElement(target: ExplainTarget): GraphtyError {
    const kind = "node" in target ? "node" : "edge";
    const id = "node" in target ? target.node : target.edge;

    return new GraphtyError({
        code: "E_BAD_COMMAND",
        message: `There is no ${kind} with the id "${String(id)}" in this session.`,
        source: "style",
        details: { kind, id },
    });
}

/**
 * The refusal a call that cannot resolve a rule gets.
 * @param message - What is wrong, in a sentence.
 * @param layerId - The layer it named.
 * @param details - The offending values.
 * @returns The error to throw.
 */
function cannotResolve(message: string, layerId: LayerId, details: Readonly<Record<string, unknown>>): GraphtyError {
    return new GraphtyError({
        code: "E_BAD_COMMAND",
        message,
        source: "style",
        target: { kind: "layer", id: layerId },
        details,
    });
}

// ---------------------------------------------------------------------------------------------
// Walking the stack over one element
// ---------------------------------------------------------------------------------------------

/** Where one element sits, and what the session can read about it. */
interface Located {
    /** Whether it is a node or an edge. */
    readonly target: SelectorTarget;
    /** Its dense index. */
    readonly index: number;
}

/**
 * Find the element an explanation is about.
 * @param target - The node or edge it names.
 * @param sources - Where ids are resolved.
 * @returns Where it sits.
 * @throws A `GraphtyError` with code `E_BAD_COMMAND` when this session holds no such element.
 */
function locate(target: ExplainTarget, sources: ExplainSources): Located {
    if ("node" in target) {
        const index = sources.nodeIndex(target.node);

        if (index === undefined) {
            throw unknownElement(target);
        }

        return { target: "node", index };
    }

    const index = sources.edgeIndex(target.edge);

    if (index === undefined) {
        throw unknownElement(target);
    }

    return { target: "edge", index };
}

/** What one layer painted on the element, while the walk is still in progress. */
interface Painting {
    /** The layer that painted it. */
    readonly layer: Layer;
    /** The channels it painted, in the order it painted them. */
    readonly properties: Channel[];
    /** What it painted each of them. */
    readonly values: Record<string, unknown>;
}

/** Who won one channel, and how. */
interface Winner {
    /** The layer. */
    readonly layer: Layer;
    /** Whether it wrote a fixed value or worked one out from the data. */
    readonly mode: "static" | "encoded";
    /** The path the rule reads, when it is a rule. */
    readonly path: Path | null;
}

/**
 * Whether a layer has anything to say about this element.
 * @param entry - The compiled layer.
 * @param at - Where the element sits.
 * @param matches - Selector answers an earlier reading kept. Absent, the selector is tested.
 * @returns True when the layer is enabled, paints this kind of element, and matches it.
 */
function applies(entry: CompiledLayer, at: Located, matches?: SelectorMatches): boolean {
    const { layer, selector } = entry;

    if (!layer.enabled || layer.target !== at.target) {
        return false;
    }

    return selector.test === null || (matches ?? testSelector)(selector.test, at.index);
}

/** One layer of the stack with the bindings it paints from, looked up once per read. */
interface StackEntry {
    /** The compiled layer. */
    readonly entry: CompiledLayer;
    /** Its prepared bindings, in the order the repaint applies them. */
    readonly bindings: readonly PreparedBinding[];
}

/**
 * The stack, bottom first, with each layer's bindings looked up once.
 * @param sources - Where the stack and the bindings are read.
 * @returns The stack a walk reads.
 */
function prepareStack(sources: ExplainSources): readonly StackEntry[] {
    return sources.stack().map((entry) => ({ entry, bindings: sources.encoding(entry.layer.id) }));
}

/**
 * Walk the stack over one element, bottom first, and report every value a layer paints on it.
 *
 * THE ONE WALK. {@link explainStyle} and {@link styleAgreement} both read through this, so the
 * answer about one element and the answer about many cannot drift apart.
 * @param stack - The stack with its bindings.
 * @param at - Where the element sits.
 * @param columns - What the session can read about elements of its kind.
 * @param paint - Called once per value painted, in paint order; a later call for the same channel
 *     paints over an earlier one.
 * @param matches - Selector answers an earlier reading kept. Absent, each selector is tested.
 */
function paintOne(
    stack: readonly StackEntry[],
    at: Located,
    columns: ElementColumns,
    paint: (layer: Layer, prepared: PreparedBinding, result: unknown) => void,
    matches?: SelectorMatches,
): void {
    for (const { entry, bindings } of stack) {
        if (!applies(entry, at, matches)) {
            continue;
        }

        for (const prepared of bindings) {
            const value = prepared.path === null ? undefined : columns.value(at.index, prepared.path);
            const result = prepared.paint(value);

            if (result !== undefined) {
                paint(entry.layer, prepared, result);
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Whether a channel can be edited where it is
// ---------------------------------------------------------------------------------------------

/**
 * Why a channel cannot be edited on the layer that won it, or undefined when it can.
 * @param winner - The layer that won the channel and how.
 * @param channel - The channel.
 * @returns The fact, or undefined when a control may be offered.
 */
function refusal(winner: Winner, channel: Channel): { fact: CodedFact<ChannelRefusalCode> } | undefined {
    const { layer, mode, path } = winner;

    if (mode === "encoded") {
        return {
            fact: {
                code: "channel.encoded",
                params: { layerId: layer.id, name: layer.name, channel, path: String(path) },
            },
        };
    }

    return undefined;
}

// ---------------------------------------------------------------------------------------------
// The door
// ---------------------------------------------------------------------------------------------

/**
 * Answer why one element looks the way it does.
 *
 * SYNCHRONOUS. It walks the stack once for one element, asks each layer's compiled selector about
 * it, and asks each prepared binding for its value -- the same closures the repaint ran. Nothing
 * is parsed, nothing is measured and no column is walked.
 * @param target - The node or the edge to explain.
 * @param sources - The stack, the prepared encodings, the element columns and the id map.
 * @returns The merged style, who contributed what, and which channels a person may edit here.
 * @throws A `GraphtyError` with code `E_BAD_COMMAND` when the session holds no such element.
 */
export function explainStyle(target: ExplainTarget, sources: ExplainSources): StyleExplanation {
    const at = locate(target, sources);
    const style: Partial<ChannelValues> = {};
    const merged = style as Record<string, unknown>;
    const winners = new Map<Channel, Winner>();
    const painted = new Map<LayerId, Painting>();
    const order: Painting[] = [];

    const stack = prepareStack(sources);
    const useLayers = new Map<ShaderUse, LayerId>();
    paintOne(stack, at, columnsFor(sources.elements, at.target), (layer, prepared, result) => {
        const { channel } = prepared;
        // Label styles stack field by field, as the repaint stacks them, and a label field
        // channel lands in its label style: `merged` is what the canvas draws.
        const labelField = labelFieldOf(channel);
        if (labelField !== undefined) {
            merged[labelField.into] = mergeLabelStyle(merged[labelField.into], labelPatchOf(labelField.field, result));
        } else if (isShaderListChannel(channel)) {
            merged[channel] = mergeListValue(channel, merged[channel], result, layer.id, useLayers);
        } else if (CHANNEL_DESCRIPTORS[channel].accepts === "labelStyle") {
            merged[channel] = mergeChannelValue(channel, merged[channel], result as object);
        } else {
            merged[channel] = result;
        }
        winners.set(channel, { layer, mode: prepared.path === null ? "static" : "encoded", path: prepared.path });

        let painting = painted.get(layer.id);
        if (painting === undefined) {
            painting = { layer, properties: [], values: {} };
            painted.set(layer.id, painting);
            order.push(painting);
        }

        if (!painting.properties.includes(channel)) {
            painting.properties.push(channel);
        }

        painting.values[channel] = result;
    });

    if (order.length === 0) {
        return NOTHING_PAINTED;
    }

    const contributions = order.map((painting): StyleContribution => ({
        layerId: painting.layer.id,
        name: painting.layer.name,
        properties: Object.freeze([...painting.properties]),
        values: Object.freeze({ ...painting.values }),
    }));

    const covering = coveringShader(
        at.target,
        merged,
        useLayers,
        (channel) => winners.get(channel)?.layer.id,
        ranksOf(stack),
    );
    const channels: ChannelExplanation[] = [];
    for (const channel of CHANNELS) {
        const winner = winners.get(channel);

        if (winner === undefined) {
            continue;
        }

        const refused = refusal(winner, channel);
        channels.push({
            channel,
            layerId: winner.layer.id,
            mode: winner.mode,
            editable: refused === undefined,
            ...refused,
            ...(covering?.covers.includes(channel) === true ? { coveredBy: covering.layerId } : {}),
        });
    }

    return {
        merged: Object.freeze(style),
        contributions: Object.freeze(contributions),
        channels: Object.freeze(channels),
    };
}

/** A tally of one channel across the elements read so far. */
interface Tally {
    /** Each value and deciding layer, in the order met; see {@link shareOf}. */
    readonly shares: Share[];
    /** The shares of values an object holds, by a key that compares them by content. */
    readonly keyed: Map<string, Share>;
    /**
     * The shares of plain values (strings, numbers, booleans, null, undefined), by deciding layer and then
     * by the value itself, so finding one builds no key.
     */
    readonly plain: Map<LayerId, Map<unknown, Share>>;
    /**
     * The share each painted object last folded into, by identity: a ramp hands out the same color
     * object for every element in its step, so 50,000 elements are spelled as a key only once per
     * object rather than once each (issue #11798).
     */
    readonly byObject: Map<object, Share>;
    /** How many elements something painted on this channel. */
    painted: number;
    /** How many of those draw a shader instead of the channel. */
    covered: number;
    /** How many of those a layer outside `own` decides or a shader covers. */
    overridden: number;
}

/**
 * The key two answers fold together under: the deciding layer and the value, compared by content.
 * @param layerId - The deciding layer.
 * @param value - The painted value.
 * @returns The key.
 */
function shareKey(layerId: LayerId, value: unknown): string {
    agreementCounters.keys++;
    return JSON.stringify([layerId, typeof value, value]);
}

/** One value and deciding layer of a tally, and how many elements it was the answer on. */
interface Share {
    value: unknown;
    layerId: LayerId;
    count: number;
}

/**
 * The share an answer folds into, made when it is the first of its kind.
 *
 * A PLAIN VALUE IS ITS OWN KEY. A label read from each node's name is a different string on every node:
 * spelling each as a JSON key in a map that also kept the order met made the agreement over 50,000
 * labeled nodes about twice what it is now, on the click that turns labels on (issue #11695). A value an
 * object holds is still compared by content.
 * @param tally - The channel's tally.
 * @param layerId - The deciding layer.
 * @param value - The painted value.
 * @param byLayer - Fold every value the layer painted into one share.
 * @returns The share, its count not yet raised for this answer.
 */
function shareOf(tally: Tally, layerId: LayerId, value: unknown, byLayer: boolean): Share {
    if (!byLayer && value !== null && (typeof value === "object" || typeof value === "function")) {
        const same = tally.byObject.get(value);
        if (same?.layerId === layerId) {
            return same;
        }
        const key = shareKey(layerId, value);
        let share = tally.keyed.get(key);
        if (share === undefined) {
            share = { value, layerId, count: 0 };
            tally.keyed.set(key, share);
            tally.shares.push(share);
        }
        tally.byObject.set(value, share);
        return share;
    }

    let byValue = tally.plain.get(layerId);
    if (byValue === undefined) {
        byValue = new Map();
        tally.plain.set(layerId, byValue);
    }
    const key = byLayer ? ANY_VALUE : value;
    let share = byValue.get(key);
    if (share === undefined) {
        share = { value, layerId, count: 0 };
        byValue.set(key, share);
        tally.shares.push(share);
    }
    return share;
}

/** The one key every value of a layer folds under when an agreement compares layers alone. */
const ANY_VALUE = Symbol("any value");

/**
 * Count one element's answer on one channel into its tally.
 * @param tally - The channel's tally.
 * @param winner - The deciding layer and the value it painted.
 * @param winner.layerId - The deciding layer.
 * @param winner.value - The value it painted.
 * @param covered - Whether a shader draws in place of the channel on this element.
 * @param own - The layers of the row being read over, if any.
 * @param weight - How many elements this one stands for.
 * @param byLayer - Fold answers by deciding layer alone, whatever value it painted.
 */
function tallyOne(
    tally: Tally,
    winner: { readonly layerId: LayerId; readonly value: unknown },
    covered: boolean,
    own: ReadonlySet<LayerId> | undefined,
    weight: number,
    byLayer: boolean,
): void {
    const { layerId, value } = winner;
    tally.painted += weight;
    tally.covered += covered ? weight : 0;
    tally.overridden += covered || own?.has(layerId) === false ? weight : 0;
    shareOf(tally, layerId, value, byLayer).count += weight;
}

/** The channels whose data, per element, decides what a shader covers on every other channel. */
const SHADER_DECIDERS: readonly Channel[] = ["node.shaders", "edge.shaders", "node.shape"];

/**
 * The channels some binding of the stack paints from data.
 * @param stack - The stack.
 * @returns The channels.
 */
function dataChannels(stack: readonly StackEntry[]): ReadonlySet<Channel> {
    const channels = new Set<Channel>();
    for (const { bindings } of stack) {
        for (const { path, channel } of bindings) {
            if (path !== null) {
                channels.add(channel);
            }
        }
    }

    return channels;
}

/**
 * The stack cut down to the bindings that paint some of the channels, and the layers that hold them.
 * @param stack - The stack.
 * @param channels - The channels.
 * @returns The smaller stack.
 */
function stackOf(stack: readonly StackEntry[], channels: ReadonlySet<Channel>): StackEntry[] {
    return stack
        .map(({ entry, bindings }) => ({ entry, bindings: bindings.filter(({ channel }) => channels.has(channel)) }))
        .filter(({ bindings }) => bindings.length > 0);
}

/**
 * Walk a stack over each element and hand each channel's winner to the element's tally.
 * @param stack - The stack to walk.
 * @param how - How the elements are read.
 * @param how.target - Their kind.
 * @param how.columns - Their columns.
 * @param how.matches - Selector answers an earlier reading kept.
 * @param how.only - The one channel asked about, or every channel.
 * @param indices - The elements.
 * @param tallyAt - The tally for the element at a place in `indices`.
 */
function walkPerElement(
    stack: readonly StackEntry[],
    how: {
        readonly target: SelectorTarget;
        readonly columns: ElementColumns;
        readonly matches?: SelectorMatches;
        readonly only?: Channel;
    },
    indices: readonly number[],
    tallyAt: (at: number) => (channel: Channel, winner: { layerId: LayerId; value: unknown }) => void,
): void {
    const winners = new Map<Channel, { layerId: LayerId; value: unknown }>();
    indices.forEach((index, at) => {
        agreementCounters.valueWalks++;
        winners.clear();
        paintOne(
            stack,
            { target: how.target, index },
            how.columns,
            (layer, prepared, result) => {
                if (how.only === undefined || prepared.channel === how.only) {
                    winners.set(prepared.channel, { layerId: layer.id, value: result });
                }
            },
            how.matches,
        );
        const tally = tallyAt(at);
        for (const [channel, winner] of winners) {
            tally(channel, winner);
        }
    });
}

/** Work done by {@link styleAgreement}, for a test that counts it rather than times it. */
export const agreementCounters = {
    /** Walks of the stack over one element. */
    walks: 0,
    /** Walks of the bindings that read data over one element, for its own value. */
    valueWalks: 0,
    /** Selector tests run to find which layers apply to an element. */
    selectorTests: 0,
    /** Bindings painted on one element only to learn whether they paint it ({@link createPaintAnswers}). */
    paintsWorked: 0,
    /** Answers spelled as a text key to fold equal ones together (a value an object holds). */
    keys: 0,
    /** Bound bindings spelled as text for the key a kept agreement or count is held under. */
    bindingsSpelled: 0,
    /** Characters of the keys a count or an agreement is kept under, spelled for each reading. */
    keyChars: 0,
    /** Elements {@link valueReach} walked the stack over to find what a legend row reaches. */
    reachWalks: 0,
    /** Elements looked up in their look's group by key, not added to the run of elements before them. */
    groupLookups: 0,
};

/**
 * Answer how several elements look, channel by channel.
 *
 * ONE PASS over the elements, and each one is read through the same walk {@link explainStyle}
 * takes, so what this says about an element is what an explanation of it says.
 * @param elements - The nodes and edges to read, as dense indices.
 * @param sources - The stack, the prepared encodings and the element columns.
 * @param only - One channel to restrict the answer to. Absent, every channel is answered.
 * @param own - The layers of the row the elements were read over. Given, each channel also counts
 *     the elements those layers do not decide or a shader covers (`overridden`).
 * @param byLayer - Fold each channel's answers by deciding layer alone (`compare: "layer"`).
 * @returns Per channel, the value they agree on or how they split, and how many nothing painted.
 * @throws A `GraphtyError` with code `E_UNKNOWN_CHANNEL` when `only` names no channel.
 */
export function styleAgreement(
    elements: AgreementElements,
    sources: ExplainSources,
    only?: Channel,
    own?: ReadonlySet<LayerId>,
    byLayer = false,
): StyleAgreement {
    if (only !== undefined) {
        requireChannel(only);
    }

    const stack = prepareStack(sources);
    const tallies = new Map<Channel, Tally>();
    const totals = { node: 0, edge: 0 };
    const winners = new Map<Channel, { layerId: LayerId; value: unknown }>();
    const rankOf = ranksOf(stack);

    // WALKED ONCE PER LOOK, as styleCounts is: with no binding reading data, elements the same
    // layers apply to look alike, so one walk stands for all of them (issue #7966: a panel's
    // readings walked 50,000 nodes each after every filter change). Groups are tallied in the order
    // their first element came, which keeps the order shares were first met in.
    // SPLIT BY CHANNEL when only some channels read data: a label read from each node's name kept
    // every other channel from being walked once per look, and turning labels on at 10,000 nodes
    // walked all of them per node (issue #11462). The channels no data-reading binding paints are
    // walked once per look; the ones it paints are walked per element over only the bindings that
    // paint them. Not when the data reaches the shader list or the shape, which decide what a shader
    // covers on every channel.
    // COMPARING LAYERS ALONE, data is read only for whether each binding that reads it paints an
    // element (a value missing paints nothing and lets a layer below win), as styleCounts does:
    // elements alike in that and in which layers apply are alike, so one walk stands for each group
    // and no element's own value is tallied. A label read from each of 50,000 nodes' names was
    // walked and tallied per node on the click that turned labels on (issue #11695).
    const { perElement, split, byPaints, grouped } = walkPlan(stack, byLayer);
    /** What a shader covers on each look's elements, by the look's key, for the per-element walk. */
    const coverings = new Map<number | string, readonly Channel[]>();

    const tally = (
        channel: Channel,
        winner: { layerId: LayerId; value: unknown },
        covered: boolean,
        weight: number,
    ): void => {
        let held = tallies.get(channel);
        if (held === undefined) {
            held = {
                shares: [],
                keyed: new Map(),
                plain: new Map(),
                byObject: new Map(),
                painted: 0,
                covered: 0,
                overridden: 0,
            };
            tallies.set(channel, held);
        }

        tallyOne(held, winner, covered, own, weight, byLayer);
    };

    const one = (
        target: SelectorTarget,
        columns: ElementColumns,
        index: number,
        weight: number,
    ): readonly Channel[] => {
        agreementCounters.walks++;
        totals[target] += weight;
        winners.clear();
        const list: Channel = `${target}.shaders`;
        let uses: unknown;
        const useLayers = new Map<ShaderUse, LayerId>();
        let shapeLayer: LayerId | undefined;
        paintOne(
            stack,
            { target, index },
            columns,
            (layer, prepared, result) => {
                if (prepared.channel === list) {
                    uses = mergeListValue(list, uses, result, layer.id, useLayers);
                } else if (prepared.channel === "node.shape") {
                    shapeLayer = layer.id;
                }

                if (only === undefined || prepared.channel === only) {
                    const value = prepared.channel === list ? uses : result;
                    winners.set(prepared.channel, { layerId: layer.id, value });
                }
            },
            sources.matches,
        );
        const covering = coveringShader(
            target,
            { [list]: uses },
            useLayers,
            (channel) => (channel === "node.shape" ? shapeLayer : undefined),
            rankOf,
        );

        for (const [channel, winner] of winners) {
            if (!split || !perElement.has(channel)) {
                tally(channel, winner, covering?.covers.includes(channel) === true, weight);
            }
        }

        return covering?.covers ?? [];
    };

    // The bindings that paint a channel read per element, and the layers that hold them.
    const dataStack = split ? stackOf(stack, perElement) : [];

    const read = (target: SelectorTarget, indices: Iterable<number>): void => {
        const columns = columnsFor(sources.elements, target);
        const paints = byPaints ? paintsOf(stack, target, columns, sources.paints ?? createPaintAnswers()) : [];
        if (!grouped) {
            for (const index of indices) {
                one(target, columns, index, 1);
            }
            return;
        }

        const list = [...indices];
        const keys: (number | string)[] = [];
        coverings.clear();
        for (const [key, { index, weight }] of groupByApplies(stack, target, list, sources.matches, paints, keys)) {
            coverings.set(key, one(target, columns, index, weight));
        }
        if (!split || (only !== undefined && !perElement.has(only))) {
            return;
        }

        walkPerElement(dataStack, { target, columns, matches: sources.matches, only }, list, (at) => {
            const covers = coverings.get(keys[at] ?? 0) ?? [];
            return (channel, winner) => {
                tally(channel, winner, covers.includes(channel), 1);
            };
        });
    };

    read("node", elements.nodes);
    read("edge", elements.edges);

    const channels: ChannelAgreement[] = [];
    for (const channel of CHANNELS) {
        const tally = tallies.get(channel);

        if (tally === undefined) {
            continue;
        }

        const unpainted = totals[channel.startsWith("node.") ? "node" : "edge"] - tally.painted;
        const shares = [...tally.shares];
        const [first] = shares;
        const covered = {
            ...(tally.covered > 0 ? { covered: tally.covered } : {}),
            ...(own === undefined ? {} : { overridden: tally.overridden }),
        };

        if (shares.length === 1 && first !== undefined) {
            channels.push({
                channel,
                state: "agree",
                value: first.value,
                layerId: first.layerId,
                unpainted,
                ...covered,
            });
            continue;
        }

        // A stable sort: equal counts keep the order they were first met in.
        shares.sort((a, b) => b.count - a.count);
        const breakdown = shares.map((share): ChannelShare => Object.freeze({ ...share }));
        channels.push({ channel, state: "mixed", breakdown: Object.freeze(breakdown), unpainted, ...covered });
    }

    return { channels: Object.freeze(channels), elements: { nodes: totals.node, edges: totals.edge } };
}

/**
 * How {@link styleAgreement} walks a stack's elements.
 * @param stack - The stack.
 * @param byLayer - Whether answers are compared by deciding layer alone.
 * @returns The channels some binding paints from data; whether those are walked per element apart
 *     from the rest (`split`) or grouped by whether each such binding paints (`byPaints`); and
 *     whether elements are grouped at all.
 */
function walkPlan(
    stack: readonly StackEntry[],
    byLayer: boolean,
): { perElement: ReadonlySet<Channel>; split: boolean; byPaints: boolean; grouped: boolean } {
    const perElement = dataChannels(stack);
    // Data reaching the shader list or the shape decides what a shader covers on every channel.
    const apart = perElement.size > 0 && !SHADER_DECIDERS.some((channel) => perElement.has(channel));
    const byPaints = apart && byLayer;
    const split = apart && !byLayer;
    return { perElement, split, byPaints, grouped: perElement.size === 0 || apart };
}

/**
 * For each binding of a target's layers that reads data, whether it paints an element.
 * @param stack - The stack.
 * @param target - Nodes or edges.
 * @param columns - Their columns.
 * @param paints - The paint answers of this moment.
 * @returns One test per such binding.
 */
function paintsOf(
    stack: readonly StackEntry[],
    target: SelectorTarget,
    columns: ElementColumns,
    paints: PaintAnswers,
): ((index: number) => boolean)[] {
    return stack
        .filter(({ entry }) => entry.layer.target === target)
        .flatMap(({ bindings }) =>
            bindings.flatMap((prepared) =>
                prepared.path === null ? [] : [(index: number): boolean => paints(prepared, index, columns)],
            ),
        );
}

/**
 * Every channel a layer writes, each counted at 0.
 * @param layer - The layer.
 * @returns A tally with one key per channel the layer sets or encodes.
 */
function zeroPerChannel(layer: Layer): Partial<Record<Channel, number>> {
    const painted: Partial<Record<Channel, number>> = {};
    for (const name of [...Object.keys(layer.set ?? {}), ...Object.keys(layer.encode ?? {})]) {
        // A shader parameter's address paints its shader map.
        const channel = parseShaderParamAddress(name)?.channel ?? name;
        if (isChannel(channel)) {
            painted[channel] = 0;
        }
    }

    return painted;
}

/**
 * What one element carries for the fields a layer reads.
 * @param own - The layer's prepared bindings.
 * @param columns - What the session can read about elements of the layer's kind.
 * @param index - The element.
 * @param paints - The paint answers of this moment: with no value hidden, a binding paints exactly
 *     what it would paint ignoring hidden values, so the kept answer says whether a value is outside
 *     its scale without painting it again.
 * @returns Whether it lacks a value for some field, and whether some value has no place on its scale.
 */
function readValues(
    own: readonly PreparedBinding[],
    columns: ElementColumns,
    index: number,
    paints: PaintAnswers,
): { readonly missing: boolean; readonly outside: boolean } {
    let missing = false;
    let outside = false;
    for (const prepared of own) {
        if (prepared.path === null) {
            continue;
        }

        const value = columns.value(index, prepared.path);
        if (value === undefined || value === null) {
            missing = true;
        } else if (
            prepared.hidden.size === 0
                ? !paints(prepared, index, columns)
                : prepared.paintIgnoringHidden(value) === undefined
        ) {
            outside = true;
        }
    }

    return { missing, outside };
}

/**
 * Count what the element draws differently from what a layer worked out for one element.
 * @param own - The layer's prepared bindings.
 * @param columns - What the session can read about elements of the layer's kind.
 * @param index - The element.
 * @param tally - The counts so far, keyed by code and channel.
 * @param weight - How many elements this one stands for.
 */
function countAdjustments(
    own: readonly PreparedBinding[],
    columns: ElementColumns,
    index: number,
    tally: Map<string, { code: StyleAdjustmentCode; channel: Channel; count: number }>,
    weight: number,
): void {
    for (const prepared of own) {
        const code = prepared.adjustment(prepared.path === null ? undefined : columns.value(index, prepared.path));
        if (code === undefined) {
            continue;
        }

        const key = `${code} ${prepared.channel}`;
        const entry = tally.get(key);
        if (entry === undefined) {
            tally.set(key, { code, channel: prepared.channel, count: weight });
        } else {
            entry.count += weight;
        }
    }
}

/** The tallies {@link countWins} adds one element's wins to. */
interface WinTally {
    /** The tally to add to. */
    readonly painted: Partial<Record<Channel, number>>;
    /** The tally of the other layers that won a channel it writes. */
    readonly others: Map<LayerId, number>;
    /** The tally of the covering layers per channel. */
    readonly perChannel: Map<Channel, Map<LayerId, number>>;
    /** Told each element's walk, to count what the layer wins that draws nothing. */
    readonly undrawn: (found: ElementWins, weight: number, index: number) => void;
}

/**
 * Stack one layer's shader list over what lies beneath, as the repaint does, and note which layer
 * wrote each use.
 * @param channel - The list channel.
 * @param held - What the layers beneath resolved.
 * @param result - What this layer paints.
 * @param layerId - This layer.
 * @param useLayers - Which layer wrote each use, added to.
 * @returns The resolved list.
 */
function mergeListValue(
    channel: Channel,
    held: unknown,
    result: unknown,
    layerId: LayerId,
    useLayers: Map<ShaderUse, LayerId>,
): unknown {
    const merged = mergeChannelValue(channel, held, result as object) as readonly ShaderUse[];
    for (const use of merged) {
        if (!useLayers.has(use)) {
            useLayers.set(use, layerId);
        }
    }

    return merged;
}

/**
 * The shader drawn on an element at `paint` or `replace`, when it covers channels: its layer and
 * the channels it is drawn in place of.
 * @param target - Nodes or edges.
 * @param values - What the element is painted, read for `<target>.shaders`.
 * @param useLayers - Which layer wrote each use.
 * @param winnerOf - The layer that won a channel (read for `node.shape`).
 * @param rankOf - A layer's place in the stack, bottom first.
 * @returns The covering layer and its channels, or null when no shader that covers anything is
 *   drawn (none, an id the catalog does not list, or a `replace` under a shape a higher layer sets).
 */
function coveringShader(
    target: SelectorTarget,
    values: Readonly<Record<string, unknown>>,
    useLayers: ReadonlyMap<ShaderUse, LayerId>,
    winnerOf: (channel: Channel) => LayerId | undefined,
    rankOf: (layerId: LayerId) => number,
): { readonly layerId: LayerId; readonly covers: readonly Channel[] } | null {
    const uses = values[`${target}.shaders`];
    const { exclusive } = drawnUses(Array.isArray(uses) ? (uses as readonly ShaderUse[]) : undefined);
    const descriptor = exclusive === null ? undefined : projectShaderDescriptor(exclusive.use.shader);
    const layerId = exclusive === null ? undefined : useLayers.get(exclusive.use);
    if (exclusive === null || descriptor === undefined || layerId === undefined || descriptor.target !== target) {
        return null;
    }

    // A `replace` use and a shape: the topmost layer's is drawn.
    const shape = exclusive.place === "replace" ? winnerOf("node.shape") : undefined;
    if (shape !== undefined && rankOf(shape) > rankOf(layerId)) {
        return null;
    }

    return { layerId, covers: shaderCovers(descriptor, exclusive.place) };
}

/** Each prepared stack's rank lookup, built once per stack. */
const RANKS = new WeakMap<readonly StackEntry[], (layerId: LayerId) => number>();

/**
 * Each layer's place in the stack, bottom first.
 * @param stack - The stack.
 * @returns A lookup; a layer not in the stack ranks below every one.
 */
function ranksOf(stack: readonly StackEntry[]): (layerId: LayerId) => number {
    let lookup = RANKS.get(stack);
    if (lookup === undefined) {
        const ranks = new Map(stack.map(({ entry }, index) => [entry.layer.id, index]));
        lookup = (layerId) => ranks.get(layerId) ?? -1;
        RANKS.set(stack, lookup);
    }

    return lookup;
}

/** What one walk over one element found, for {@link countWins}. */
interface ElementWins {
    /** The winning layer per channel; a map channel's winner is its topmost writer. */
    readonly winners: Map<Channel, LayerId>;
    /** What the element is painted, map channels merged. */
    readonly values: Partial<Record<Channel, unknown>>;
    /** What the counted layer itself painted. */
    readonly own: Partial<Record<Channel, unknown>>;
    /** Which layer wrote each shader use. */
    readonly useLayers: ReadonlyMap<ShaderUse, LayerId>;
}

/**
 * Walk the stack over one element, keeping the winners, the merged values and one layer's own.
 * @param stack - The stack with its bindings.
 * @param at - Where the element sits.
 * @param columns - What the session can read about elements of its kind.
 * @param layerId - The layer whose own values are kept.
 * @returns What the walk found.
 */
function walkWins(stack: readonly StackEntry[], at: Located, columns: ElementColumns, layerId: LayerId): ElementWins {
    const winners = new Map<Channel, LayerId>();
    const values: Partial<Record<Channel, unknown>> = {};
    const own: Partial<Record<Channel, unknown>> = {};
    const useLayers = new Map<ShaderUse, LayerId>();
    paintOne(stack, at, columns, (winner, prepared, result) => {
        const { channel } = prepared;
        winners.set(channel, winner.id);
        values[channel] = isShaderListChannel(channel)
            ? mergeListValue(channel, values[channel], result, winner.id, useLayers)
            : result;
        if (winner.id === layerId) {
            // A bound shader parameter paints a patch to one use, not a list: merged, as the
            // repaint merges it.
            own[channel] = isShaderListChannel(channel)
                ? mergeChannelValue(channel, own[channel], result as object)
                : result;
        }
    });

    return { winners, values, own, useLayers };
}

/**
 * Count the channels one layer wins on one element, through the same walk `explain` takes.
 *
 * A shader list resolves rather than replaces, so a layer counts as painting it wherever it
 * writes it, and no layer above covers it. A channel a drawn shader covers
 * (a sprite's shape rows) is covered by the shader's layer.
 * @param stack - The stack with its bindings.
 * @param at - Where the element sits.
 * @param columns - What the session can read about elements of its kind.
 * @param layerId - The layer.
 * @param tally - The tallies to add to.
 * @param weight - How many elements this one stands for.
 */
function countWins(
    stack: readonly StackEntry[],
    at: Located,
    columns: ElementColumns,
    layerId: LayerId,
    tally: WinTally,
    weight: number,
): void {
    countCounters.walks++;
    const found = walkWins(stack, at, columns, layerId);
    const { painted, others, perChannel, undrawn } = tally;
    const covering = coveringShader(
        at.target,
        found.values,
        found.useLayers,
        (channel) => found.winners.get(channel),
        ranksOf(stack),
    );
    const cover = (channel: Channel, by: LayerId): void => {
        if (by !== layerId) {
            others.set(by, (others.get(by) ?? 0) + weight);
        }

        const covers = perChannel.get(channel) ?? new Map<LayerId, number>();
        covers.set(by, (covers.get(by) ?? 0) + weight);
        perChannel.set(channel, covers);
    };

    for (const [channel, winner] of found.winners) {
        if (!(channel in painted)) {
            continue;
        }

        if (covering?.covers.includes(channel) === true && (winner === layerId || channel in found.own)) {
            cover(channel, covering.layerId);
        } else if (winner === layerId || (isShaderListChannel(channel) && channel in found.own)) {
            painted[channel] = (painted[channel] ?? 0) + weight;
        } else {
            cover(channel, winner);
        }
    }

    undrawn(found, weight, at.index);
}

/** One shader fact being counted, by its key. */
type ShaderFactTally = Map<string, { code: UndrawnCode; params: Record<string, string | number> }>;

/**
 * Count one fact.
 * @param tally - The tally.
 * @param code - The fact's code.
 * @param params - Its values, without the count.
 * @param weight - How many elements it is counted for.
 */
function countFact(
    tally: ShaderFactTally,
    code: UndrawnCode,
    params: Record<string, string | number>,
    weight: number,
): void {
    const key = JSON.stringify([code, params]);
    const entry = tally.get(key);
    if (entry === undefined) {
        tally.set(key, { code, params: { ...params, count: weight } });
    } else {
        entry.params.count = Number(entry.params.count) + weight;
    }
}

/**
 * Check one shader use a layer wrote on its list.
 * @param tally - Where facts are counted.
 * @param channel - The list channel.
 * @param use - The use.
 * @param weight - How many elements it is counted for.
 */
function checkShaderUse(tally: ShaderFactTally, channel: Channel, use: ShaderUse, weight: number): void {
    const descriptor = projectShaderDescriptor(use.shader);
    const target = channel === "node.shaders" ? ["node", "group"] : ["edge"];
    if (descriptor === undefined) {
        countFact(tally, "shader.unknown", { channel, shader: use.shader }, weight);
    } else if (!target.includes(descriptor.target)) {
        countFact(
            tally,
            "shader.target-mismatch",
            {
                channel,
                shader: use.shader,
                expected: channel.slice(0, 4),
                found: descriptor.target,
            },
            weight,
        );
    } else if (use.off !== true && use.place !== undefined && !(descriptor.places ?? []).includes(use.place)) {
        countFact(tally, "shader.place-unsupported", { channel, shader: use.shader, place: use.place }, weight);
    }
}

/**
 * A tally of what a layer's shader list writes that draws nothing: an id the catalog does not
 * list, of the wrong target or at a place it does not allow, and stacking uses past the cap.
 * @param target - Nodes or edges.
 * @returns The tally, and a function to read it out as facts.
 */
function shaderTally(target: SelectorTarget): {
    readonly add: (found: ElementWins, weight: number) => void;
    readonly facts: () => readonly CodedFact<UndrawnCode>[];
} {
    const tally: ShaderFactTally = new Map();
    const list: Channel = `${target}.shaders`;
    let capped = 0;
    let left = 0;

    return {
        add({ own, values }, weight): void {
            const mine = own[list] as readonly ShaderUse[] | undefined;
            for (const use of mine ?? []) {
                checkShaderUse(tally, list, use, weight);
            }

            const lost = mine === undefined ? 0 : drawnUses(values[list] as readonly ShaderUse[]).left;
            if (lost > 0) {
                capped += weight;
                left = Math.max(left, lost);
            }
        },
        facts: () =>
            Object.freeze([
                ...[...tally.values()].map((entry) => ({ code: entry.code, params: entry.params })),
                ...(capped > 0
                    ? [{ code: "shader.stack-cap" as const, params: { left, limit: STACK_CAP, count: capped } }]
                    : []),
            ]),
    };
}

/** The arrow channel each end caption hangs from (`Edge.update` places a caption against its cap). */
const CAPTION_ARROW: Partial<Record<Channel, Channel>> = {
    "edge.arrowHeadText": "edge.arrowHead",
    "edge.arrowTailText": "edge.arrowTail",
};

/**
 * A tally of the end captions a layer wins on edges whose end draws no arrow.
 * @param directed - Whether the edge on a row is directed, which gives it a head no layer chose.
 * @returns The tally, and a function to read it out as facts.
 */
function captionTally(directed: (edge: number) => boolean): {
    readonly add: (channel: Channel, values: Partial<Record<Channel, unknown>>, weight: number, edge: number) => void;
    readonly facts: () => readonly CodedFact<UndrawnCode>[];
} {
    const counts = new Map<Channel, number>();

    return {
        add(channel, values, weight, edge): void {
            const arrow = CAPTION_ARROW[channel];
            if (arrow === undefined) {
                return;
            }

            // The same default the painter draws (StylePainter.edgePaintOf): a head no layer chose
            // only on a directed edge, never a tail.
            const type = values[arrow] ?? (arrow === "edge.arrowHead" && directed(edge) ? "normal" : "none");
            if (type === "none") {
                counts.set(channel, (counts.get(channel) ?? 0) + weight);
            }
        },
        facts: () =>
            Object.freeze(
                [...counts].map(([channel, count]) => ({
                    code: "caption.noArrow" as const,
                    params: { channel, arrow: CAPTION_ARROW[channel] ?? null, count },
                })),
            ),
    };
}

/**
 * Whether the edge on a row is directed, as the sources say: its own direction, else the graph's.
 * @param sources - The sources.
 * @returns A reader by edge row.
 */
function edgeDirectedOf(sources: ExplainSources): (edge: number) => boolean {
    const graph = sources.directed ?? ((): boolean => true);
    return sources.edgeDirected ?? ((): boolean => graph());
}

/** Work done by {@link styleCounts}, for a test that counts it rather than times it. */
export const countCounters = {
    /** Walks of the stack over one element. */
    walks: 0,
    /** Tests of the counted layer's own selector on one element. */
    ownTests: 0,
    /** Values read from the element columns for one count. */
    valueReads: 0,
    /** Elements copied into a count's own list of the elements it walks. */
    listed: 0,
};

/**
 * The columns, each element's value for a path read once for the life of one count: a count asks each element's value
 * of each of its bindings for what is missing, again for what a scale adjusted and again to group alike elements
 * (issue #11695: three reads of each of 50,000 names on the first count after labels were turned on).
 * @param columns - The columns.
 * @returns The same columns, each value kept once read.
 */
function readOnce(columns: ElementColumns): ElementColumns {
    const held = new Map<Path, { values: unknown[]; read: Uint8Array }>();
    // The last path's store: a walk reads one path of every element in a run.
    let lastPath: Path | null = null;
    let last: { values: unknown[]; read: Uint8Array } | undefined;
    return {
        ...columns,
        value: (index, path) => {
            let kept = path === lastPath ? last : held.get(path);
            if (kept === undefined || index >= kept.read.length) {
                const read = new Uint8Array(Math.max(index + 1, 2 * (kept?.read.length ?? 0), 64));
                read.set(kept?.read ?? []);
                kept = { values: kept?.values ?? [], read };
                held.set(path, kept);
            }
            lastPath = path;
            last = kept;
            if (kept.read[index] === 1) {
                return kept.values[index];
            }
            countCounters.valueReads++;
            const value = columns.value(index, path);
            kept.values[index] = value;
            kept.read[index] = 1;
            return value;
        },
    };
}

/** Whether {@link styleCounts} groups alike elements; off, it walks every element (a test's oracle). */
export const countGrouping = { enabled: true };

/**
 * The channels a layer's counts read ({@link styleCounts}): its own, the shader list and the
 * captions' arrows they depend on, and the shape. Another layer of its kind changes its counts
 * only through a binding on one of these.
 * @param layer - The layer.
 * @returns The channels.
 */
export function countedChannels(layer: Layer): ReadonlySet<Channel> {
    return countReads(layer.target, zeroPerChannel(layer)).all;
}

/**
 * The channels a count of one layer reads off a walk.
 * @param target - Nodes or edges.
 * @param painted - The channels the layer paints.
 * @returns Every channel read (those it paints, the shader list and the shape a drawn shader is
 *     weighed against, the arrows its end captions hang from), and those whose value is read, not
 *     only who painted them.
 */
function countReads(
    target: SelectorTarget,
    painted: Partial<Record<Channel, number>>,
): { readonly all: ReadonlySet<Channel>; readonly byValue: ReadonlySet<Channel> } {
    const channels = Object.keys(painted) as Channel[];
    const byValue = new Set<Channel>([`${target}.shaders`]);
    for (const channel of channels) {
        const arrow = CAPTION_ARROW[channel];
        if (arrow !== undefined) {
            byValue.add(arrow);
        }
    }
    if ("edge.lift" in painted) {
        byValue.add("edge.lift");
    }

    return { all: new Set<Channel>([...channels, ...byValue, "node.shape"]), byValue };
}

/**
 * Counts one element into the group of elements the same layers apply to, the first one standing
 * for the group.
 * @param groups - The groups by key.
 * @param key - The element's key ({@link appliesKey}).
 * @param index - The element.
 */
function countInGroup(
    groups: Map<number | string, { index: number; weight: number }>,
    key: number | string,
    index: number,
): void {
    agreementCounters.groupLookups++;
    const group = groups.get(key);
    if (group === undefined) {
        groups.set(key, { index, weight: 1 });
    } else {
        group.weight++;
    }
}

/**
 * Which layers of the stack apply to one element, as a key: equal keys walk alike.
 * @param stack - The stack.
 * @param at - Where the element sits.
 * @param matches - Selector answers an earlier reading kept. Absent, each selector is tested.
 * @returns One character per layer.
 */
function appliesKey(stack: readonly StackEntry[], at: Located, matches?: SelectorMatches): string {
    let key = "";
    for (const { entry } of stack) {
        // A layer of the other kind never applies: left out, the key is as long as the kind's stack.
        if (entry.layer.target === at.target) {
            key += applies(entry, at, matches) ? "1" : "0";
        }
    }

    return key;
}

/** Above this many layers of a kind (plus the facts that keep elements apart), an element's key is a string, not bits. */
const MOST_KEY_BITS = 30;

/**
 * The elements grouped by which layers apply to them ({@link appliesKey}), each group standing at
 * its first element, in the order the first elements come.
 *
 * LAYER BY LAYER, NOT ELEMENT BY ELEMENT. Each layer's selector is asked of every element in one
 * run, and an element's key is a number of one bit a layer: on 50,000 nodes a key spelled as a
 * string per element, one character a layer, took most of a style panel's 150 ms count (issue
 * #10557). Past {@link MOST_KEY_BITS} layers the string keys stand.
 * @param stack - The stack.
 * @param target - Nodes or edges.
 * @param indices - The elements.
 * @param matches - Selector answers an earlier reading kept. Absent, each selector is tested.
 * @param extras - More facts that keep elements apart (an edge's direction, whether a binding that
 *     reads data paints the element), one bit each.
 * @param keyOf - Given, receives each element's group key, at the element's place in `indices`.
 * @returns The groups.
 */
function groupByApplies(
    stack: readonly StackEntry[],
    target: SelectorTarget,
    indices: ArrayLike<number>,
    matches: SelectorMatches | undefined,
    extras: readonly ((index: number) => boolean)[],
    keyOf?: (number | string)[],
): Map<number | string, { index: number; weight: number }> {
    const groups = new Map<number | string, { index: number; weight: number }>();
    const own = stack.filter(({ entry }) => entry.layer.target === target);
    if (own.length + extras.length > MOST_KEY_BITS) {
        for (let i = 0; i < indices.length; i++) {
            const index = indices[i] ?? 0;
            const key =
                appliesKey(stack, { target, index }, matches) +
                extras.map((fact) => (fact(index) ? "1" : "0")).join("");
            keyOf?.push(key);
            countInGroup(groups, key, index);
        }
        return groups;
    }

    // ONE PASS OVER THE ELEMENTS. A layer that applies to every element sets its bit once for all
    // of them, a layer that lists its rows (a state's, a run's column) sets its bit from a mask of
    // those rows, kept per list, and the data facts are read in the same pass. After a run landed
    // at 100,000 nodes the base layer's count passed over every node six times (issue #11868).
    const { keys, always, listed } = layerBits(own, indices, matches ?? testSelector);
    const extraBase = own.length;
    // A run of elements with one key, the common case (one look for most of a graph), adds to the
    // group it is in with no lookup per element (issue #11868).
    let runKey = -1;
    let runGroup: { index: number; weight: number } | undefined;
    for (let i = 0; i < indices.length; i++) {
        const index = indices[i] ?? 0;
        const key = keyAt(index, (keys[i] ?? 0) | always, listed, extras, extraBase);
        keyOf?.push(key);
        if (key === runKey && runGroup !== undefined) {
            runGroup.weight++;
            continue;
        }
        countInGroup(groups, key, index);
        runKey = key;
        runGroup = groups.get(key);
    }
    return groups;
}

/**
 * One element's key ({@link groupByApplies}): its tested bits, with the bits of the layers that
 * list it and of the facts true of it.
 * @param index - The element.
 * @param tested - The bits already known for it.
 * @param listed - The mask of each layer that lists its rows.
 * @param extras - The facts.
 * @param extraBase - The bit of the first fact.
 * @returns The key.
 */
function keyAt(
    index: number,
    tested: number,
    listed: readonly { bit: number; mask: Uint8Array }[],
    extras: readonly ((index: number) => boolean)[],
    extraBase: number,
): number {
    let key = tested;
    for (const { bit, mask } of listed) {
        if (index < mask.length && mask[index] === 1) {
            key |= bit;
        }
    }
    let bit = 1 << extraBase;
    for (const fact of extras) {
        if (fact(index)) {
            key |= bit;
        }
        bit <<= 1;
    }
    return key;
}

/**
 * Where each layer of a kind applies, one bit a layer ({@link groupByApplies}).
 * @param own - The kind's layers.
 * @param indices - The elements.
 * @param test - Answers a selector's test on one element.
 * @returns By place in `indices`, the bits of the layers that test each element; the bits of the
 *     layers that apply to every element; and the mask of each layer that lists its rows.
 */
function layerBits(
    own: readonly StackEntry[],
    indices: ArrayLike<number>,
    test: SelectorMatches,
): { keys: Int32Array; always: number; listed: { bit: number; mask: Uint8Array }[] } {
    const keys = new Int32Array(indices.length);
    let always = 0;
    const listed: { bit: number; mask: Uint8Array }[] = [];
    own.forEach(({ entry: { layer, selector } }, at) => {
        const bit = 1 << at;
        if (!layer.enabled) {
            return;
        }
        if (selector.test === null) {
            always |= bit;
            return;
        }
        // A selector that lists its rows (a state's: the selection, the hovered node) sets its bit on those, not by
        // a test of every element: on 50,000 nodes the state layers' tests were most of a panel's agreement.
        const rows = selector.members?.() ?? null;
        if (rows !== null) {
            if (rows.length > 0) {
                listed.push({ bit, mask: keptRowMask(rows) });
            }
            return;
        }
        for (let i = 0; i < indices.length; i++) {
            if (test(selector.test, indices[i] ?? 0)) {
                keys[i] = (keys[i] ?? 0) | bit;
            }
        }
    });
    return { keys, always, listed };
}

/** Each list of rows' mask ({@link rowMask}), kept while the list is: a run's column lists its rows once. */
const rowMasks = new WeakMap<object, Uint8Array>();

/** Masks {@link keptRowMask} made, for a test that counts them. */
export const rowMaskCounters = { made: 0 };

/**
 * A list of rows as a mask, made once per list: every count of a moment reads the same run column's rows.
 * @param rows - The rows, which never change once listed.
 * @returns By row, 1 for a row listed.
 */
export function keptRowMask(rows: ArrayLike<number>): Uint8Array {
    let mask = rowMasks.get(rows);
    if (mask === undefined) {
        rowMaskCounters.made++;
        mask = rowMask(rows);
        rowMasks.set(rows, mask);
    }
    return mask;
}

/**
 * Rows as a mask.
 * @param rows - The rows.
 * @returns By row, 1 for a row listed.
 */
export function rowMask(rows: ArrayLike<number>): Uint8Array {
    let most = -1;
    for (let at = 0; at < rows.length; at++) {
        most = Math.max(most, rows[at] ?? -1);
    }
    const mask = new Uint8Array(most + 1);
    for (let at = 0; at < rows.length; at++) {
        mask[rows[at] ?? 0] = 1;
    }
    return mask;
}

/**
 * A list of elements that reads by place, as handed when it already does (a scope's kept typed list).
 * @param elements - The elements.
 * @returns The list, or null when it only iterates.
 */
function indexable(elements: Iterable<number>): (ArrayLike<number> & Iterable<number>) | null {
    return Array.isArray(elements) || ArrayBuffer.isView(elements)
        ? (elements as unknown as ArrayLike<number> & Iterable<number>)
        : null;
}

/**
 * Count what one layer covers and where it wins.
 *
 * ONE PASS over the elements of the layer's kind. Each matched element is read through the same
 * walk {@link explainStyle} takes, so "this layer decides the color of 77 nodes" agrees with an
 * explanation of each of those 77.
 * @param layerId - The layer.
 * @param elements - Every node and edge in the session, as dense indices.
 * @param sources - The stack, the prepared encodings and the element columns.
 * @param revision - What the caller says the counts are a reading of.
 * @param shown - The elements drawn, which a top within what is shown ranks.
 * @returns The counts.
 * @throws A `GraphtyError` with code `E_UNKNOWN_LAYER` when the stack holds no layer with that id.
 */
export function styleCounts(
    layerId: LayerId,
    elements: AgreementElements,
    sources: ExplainSources,
    revision: string,
    shown?: AgreementElements,
): StyleCounts {
    const { layer, selector, reads } = requireLayer(layerId, sources);
    const own = sources.encoding(layerId);
    const painted = zeroPerChannel(layer);
    const stack = prepareStack(sources);
    const columns = readOnce(columnsFor(sources.elements, layer.target));
    const paintsAt = sources.paints ?? createPaintAnswers();
    let matched = 0;
    const others = new Map<LayerId, number>();
    const edgeDirected = edgeDirectedOf(sources);
    const captions = captionTally(edgeDirected);
    const shaders = shaderTally(layer.target);
    // A lift the layer wins on an edge drawn flat; see `edge.lift-needs-flat-layout`.
    const liftFlat = layer.target === "edge" && sources.liftDrawn?.() === false;
    let flatLifts = 0;
    const perChannel = new Map<Channel, Map<LayerId, number>>();
    const handed = layer.target === "node" ? elements.nodes : elements.edges;

    const tally: WinTally = {
        painted,
        others,
        perChannel,
        undrawn: (found, weight, index) => {
            for (const [channel, winner] of found.winners) {
                if (winner === layerId) {
                    captions.add(channel, found.values, weight, index);
                }
            }

            const lift = found.values["edge.lift"];
            if (liftFlat && found.winners.get("edge.lift") === layerId && typeof lift === "number" && lift !== 0) {
                flatLifts += weight;
            }

            shaders.add(found, weight);
        },
    };
    const ownReadsData = own.some(({ path }) => path !== null);
    // What the layer reads of the element itself (`noValue`, `outsideScale`, `adjusted`): per
    // element when its bindings read data, worked out on the first read of one of those three, not
    // here. The legend and a layer list read only who wins, and a run's layer landing at 100,000
    // nodes read and painted every node's value once more for facts nobody showed (issue #11868).
    const ownAt: number[] = [];
    const ownWeights: number[] = [];
    const countOwn = (index: number, weight: number): void => {
        matched += weight;
        ownAt.push(index);
        ownWeights.push(weight);
    };
    let ownFacts: OwnFacts | null = null;
    const factsOfOwn = (): OwnFacts => {
        ownFacts ??= readOwnFacts(own, columns, paintsAt, ownAt, ownWeights);
        return ownFacts;
    };
    const count = (index: number, weight: number): void => {
        countOwn(index, weight);
        if (layer.enabled) {
            countWins(relevant, { target: layer.target, index }, columns, layerId, tally, weight);
        }
    };

    // ONLY THE LAYERS THAT CAN TAKE A CHANNEL FROM IT. A layer that writes none of the channels
    // this count reads cannot change it, so the walk leaves it out.
    const { all, byValue } = countReads(layer.target, painted);
    // Of those, only the bindings on a channel the count reads: a label another layer reads from
    // each node's name paints nothing a count of colors reads (issue #11639), and the counts are
    // kept by what these read (`countShapeOf` in StylesApi.ts).
    const relevant = stack
        .filter(
            ({ entry, bindings }) =>
                entry.layer.target === layer.target &&
                (entry.layer.id === layerId || bindings.some(({ channel }) => all.has(channel))),
        )
        .map(({ entry, bindings }) =>
            entry.layer.id === layerId
                ? { entry, bindings }
                : { entry, bindings: bindings.filter(({ channel }) => all.has(channel)) },
        );
    // WALKED ONCE PER LOOK. What an element is painted on the channels counted here depends only
    // on which of those layers apply to it and, for a binding that reads data, on whether it paints
    // the element at all (a value missing or hidden paints nothing and lets a layer below win), so
    // elements alike in both count alike: one walk stands for all of them (issue #7966: 50,000
    // nodes under a base row of fixed values took 450 ms a read; issue #10597: once a run's layer
    // read data, every count walked all 10,000 nodes). Only where a count reads the value itself
    // (a shader list, an arrow under a caption, a lift) does data walk every element. Groups are
    // counted in the order their first element came, which keeps every tally's order the
    // per-element walk gave.
    // A disabled layer walks nothing, so it has nothing to group.
    const dataBindings = relevant.flatMap(({ bindings }) =>
        bindings.filter(({ path, channel }) => path !== null && all.has(channel)),
    );
    const grouped =
        countGrouping.enabled && layer.enabled && dataBindings.every(({ channel }) => !byValue.has(channel));
    const paints = dataBindings.map(
        (prepared) =>
            (index: number): boolean =>
                paintsAt(prepared, index, columns),
    );
    // A selector that lists its rows (a state's) is walked over those, not tested on every element.
    const members = selector.members?.() ?? null;
    // A layer that matches every element (the base Everything layer) groups the list it is handed
    // as it is: no copy, no pass to select. After a run landed at 100,000 nodes the base layer's
    // count copied every node twice before grouping them (issue #11868).
    const whole = grouped && !ownReadsData && selector.test === null && members === null ? indexable(handed) : null;
    // Otherwise the elements once, as an array: the walk below and the tops' ranking both read them.
    const copied = whole === null ? [...handed] : [];
    countCounters.listed += copied.length;
    const indices = whole ?? copied;
    const inScope = members === null ? null : keptRowMask(members);
    const walked = inScope === null ? copied : copied.filter((at) => inScope[at] === 1);
    const selected: number[] = [];
    for (const index of walked) {
        // Through the kept answers when there are some: the walk of the stack below tests this
        // selector again on every element, and so does every other reading of this moment.
        if (inScope === null && selector.test !== null) {
            const { matches } = sources;
            if (matches === undefined) {
                countCounters.ownTests++;
            }
            if (!(matches === undefined ? selector.test(index) : matches(selector.test, index))) {
                continue;
            }
        }

        if (!grouped) {
            count(index, 1);
            continue;
        }
        selected.push(index);
        if (ownReadsData) {
            countOwn(index, 1);
        }
    }

    // An edge's own direction decides the head no layer chose, so edges of differing direction
    // never stand for each other.
    countCounters.listed += selected.length;
    const groups = grouped
        ? groupByApplies(relevant, layer.target, whole ?? selected, sources.matches, [
              ...(layer.target === "edge" ? [edgeDirected] : []),
              ...paints,
          ])
        : null;
    for (const { index, weight } of groups?.values() ?? []) {
        if (!ownReadsData) {
            countOwn(index, weight);
        }
        countWins(relevant, { target: layer.target, index }, columns, layerId, tally, weight);
    }

    const paintedBy = Object.freeze([...others].sort((a, b) => b[1] - a[1]).map(([id]) => id));
    return {
        matched,
        painted: Object.freeze(painted),
        get noValue(): number {
            return factsOfOwn().noValue;
        },
        get outsideScale(): number {
            return factsOfOwn().outsideScale;
        },
        reads,
        paintedBy,
        covers: coversOf(perChannel),
        undrawn: Object.freeze([
            ...captions.facts(),
            ...shaders.facts(),
            ...(flatLifts > 0 ? [{ code: "edge.lift-needs-flat-layout" as const, params: { count: flatLifts } }] : []),
        ]),
        ...topFacts(
            layer.selector,
            columns,
            indices,
            layer.target === "node" ? shown?.nodes : shown?.edges,
            sources.elements.workingGraph?.() === true,
        ),
        get adjusted(): readonly CodedFact<StyleAdjustmentCode>[] {
            return factsOfOwn().adjusted;
        },
        revision,
    };
}

/** What a layer's counts read of its matched elements' own values ({@link readOwnFacts}). */
interface OwnFacts {
    readonly noValue: number;
    readonly outsideScale: number;
    readonly adjusted: readonly CodedFact<StyleAdjustmentCode>[];
}

/** Walks of matched elements' own values by {@link readOwnFacts}, for a test that counts them. */
export const ownFactWalks = { walks: 0 };

/**
 * What the matched elements carry for the fields a layer reads: how many lack a value, how many
 * carry one its scale has no place for, and what the element draws differently ({@link styleCounts}).
 * @param own - The layer's prepared bindings.
 * @param columns - The element columns the count read.
 * @param paints - The paint answers of the count's moment.
 * @param at - The elements read: every matched one, or one per group when no binding reads data.
 * @param weights - How many elements each stands for, by place in `at`.
 * @returns The facts.
 */
function readOwnFacts(
    own: readonly PreparedBinding[],
    columns: ElementColumns,
    paints: PaintAnswers,
    at: readonly number[],
    weights: readonly number[],
): OwnFacts {
    ownFactWalks.walks++;
    let noValue = 0;
    let outsideScale = 0;
    const adjusted = new Map<string, { code: StyleAdjustmentCode; channel: Channel; count: number }>();
    at.forEach((index, place) => {
        const weight = weights[place] ?? 1;
        const { missing, outside } = readValues(own, columns, index, paints);
        noValue += missing ? weight : 0;
        outsideScale += outside ? weight : 0;
        countAdjustments(own, columns, index, adjusted, weight);
    });
    const facts = [...adjusted.values()].map(({ code, channel, count }): CodedFact<StyleAdjustmentCode> => ({
        code,
        params: { channel, count },
    }));
    return { noValue, outsideScale, adjusted: Object.freeze(facts) };
}

/**
 * A layer's counts with some fields put in or replaced, keeping the fields {@link styleCounts}
 * works out only when read: a spread would read them all.
 * @param counts - The counts.
 * @param fields - The fields to put in.
 * @returns New counts.
 */
export function countsWith(counts: StyleCounts, fields: Partial<StyleCounts>): StyleCounts {
    return Object.defineProperties(
        {},
        { ...Object.getOwnPropertyDescriptors(counts), ...Object.getOwnPropertyDescriptors(fields) },
    ) as StyleCounts;
}

/**
 * A value as a category name, the way the ordinal scale reads one (`readCategory` in encoding.ts).
 * @param value - Anything.
 * @returns The name, or null for a value no category list holds.
 */
function categoryName(value: unknown): string | null {
    if (typeof value === "string") {
        return value;
    }
    if (typeof value === "boolean") {
        return value ? "true" : "false";
    }
    return typeof value === "number" && Number.isFinite(value) ? String(value) : null;
}

/**
 * For each category one layer's binding meets among the elements the layer selects: how many
 * carry it, on how many the layer is the one the picture shows for the channel, and the layer
 * shown instead on the most of the rest. Read through the same walk as {@link styleCounts}.
 * @param layerId - The layer.
 * @param channel - The channel its binding paints.
 * @param elements - The elements to count over.
 * @param sources - The stack, the bindings and the element columns.
 * @returns The reach by category, or undefined when the layer binds no category on the channel.
 */
export function valueReach(
    layerId: LayerId,
    channel: Channel,
    elements: AgreementElements,
    sources: ExplainSources,
): ReadonlyMap<string, ValueReach> | undefined {
    const { layer, selector } = requireLayer(layerId, sources);
    const prepared = sources.encoding(layerId).find((each) => each.channel === channel);
    if (prepared?.path === null || prepared === undefined || prepared.categories.length === 0) {
        return undefined;
    }
    const { path } = prepared;
    // Only the bindings that paint the channel can win it: a label read from each node's name walked
    // every other binding of the stack on every node (issue #11462).
    const stack = stackOf(prepareStack(sources), new Set([channel]));
    const columns = columnsFor(sources.elements, layer.target);
    const tallies = new Map<string, { carried: number; shown: number; by: Map<LayerId, number> }>();
    for (const index of layer.target === "node" ? elements.nodes : elements.edges) {
        if (selector.test !== null && !selector.test(index)) {
            continue;
        }
        const name = categoryName(columns.value(index, path));
        if (name === null) {
            continue;
        }
        let winner: LayerId | undefined;
        agreementCounters.reachWalks++;
        paintOne(stack, { target: layer.target, index }, columns, (painter, each) => {
            if (each.channel === channel) {
                winner = painter.id;
            }
        });
        const tally = tallies.get(name) ?? { carried: 0, shown: 0, by: new Map<LayerId, number>() };
        tally.carried++;
        if (winner === layerId) {
            tally.shown++;
        } else if (winner !== undefined) {
            tally.by.set(winner, (tally.by.get(winner) ?? 0) + 1);
        }
        tallies.set(name, tally);
    }
    const reach = new Map<string, ValueReach>();
    for (const [name, { carried, shown, by }] of tallies) {
        const top = [...by].sort((a, b) => b[1] - a[1]).at(0)?.[0];
        reach.set(name, top === undefined ? { carried, shown } : { carried, shown, coveredBy: top });
    }
    return reach;
}

/**
 * The covering layers per channel, capped at {@link COVERS_LISTED} with the rest counted.
 * @param perChannel - Per channel, each covering layer and how many elements it covers.
 * @returns The covers.
 */
function coversOf(perChannel: ReadonlyMap<Channel, ReadonlyMap<LayerId, number>>): StyleCounts["covers"] {
    const covers: Partial<Record<Channel, ChannelCovers>> = {};
    for (const [channel, covering] of perChannel) {
        const ranked = [...covering].sort((a, b) => b[1] - a[1]);
        covers[channel] = Object.freeze({
            layers: Object.freeze(
                ranked.slice(0, COVERS_LISTED).map(([layerId, count]) => Object.freeze({ layerId, count })),
            ),
            more: Math.max(0, ranked.length - COVERS_LISTED),
        });
    }

    return Object.freeze(covers);
}

/** One "top N" a selector names. */
interface NamedTop {
    readonly path: Path;
    readonly n: number;
    readonly ties: TopTies;
    /** Whether it ranks only what is shown. */
    readonly visible?: boolean;
}

/**
 * Every "top N" a selector names, as a path, a count and a tie policy: a `top` selector, and each
 * `threshold` leaf with a `top` in a rule.
 * @param selector - The layer's selector.
 * @param shownByDefault - Whether a top that names no `within` ranks what is shown (`selectorScope`).
 * @returns The tops.
 */
function topsOf(selector: Layer["selector"], shownByDefault: boolean): NamedTop[] {
    if (selector.match === "top") {
        return [{ path: selector.path, n: selector.n, ties: selector.ties ?? "fewer" }];
    }
    if (selector.match !== "rule") {
        return [];
    }
    const found: NamedTop[] = [];
    const walk = (tree: RuleTree): void => {
        if (tree.kind === "threshold" && tree.top !== undefined) {
            found.push({
                path: tree.path,
                n: tree.top,
                ties: tree.ties ?? "fewer",
                ...(tree.within === "visible" || (tree.within === undefined && shownByDefault)
                    ? { visible: true }
                    : {}),
            });
        } else if (tree.kind === "all" || tree.kind === "any") {
            tree.of.forEach(walk);
        } else if (tree.kind === "not") {
            walk(tree.of);
        }
    };
    walk(selector.where);

    return found;
}

/**
 * What each top a selector names took, ranked by the same cut the selector runs
 * (`topOfRanking`), so the facts and the match count can never disagree.
 * @param selector - The layer's selector.
 * @param columns - The layer's kind of element.
 * @param elements - The elements of that kind, as dense indices.
 * @param shown - The elements drawn, which a top within what is shown ranks.
 * @param shownByDefault - Whether a top that names no `within` ranks what is shown.
 * @returns A `top.tie` fact per top a tie stopped short, and a fact per top for what it took.
 */
function topFacts(
    selector: Layer["selector"],
    columns: ElementColumns,
    elements: Iterable<number>,
    shown: Iterable<number> | undefined,
    shownByDefault: boolean,
): Pick<StyleCounts, "leftOut" | "tops"> {
    const leftOut: CodedFact<LeftOutCode>[] = [];
    const tops: CodedFact<TopFactCode>[] = [];
    for (const { path, n, ties, visible } of topsOf(selector, shownByDefault)) {
        const population: { id: NodeId; value: number }[] = [];
        // A top within what is shown is ranked over what is shown, as its selector ranks it.
        for (const index of visible === true && shown !== undefined ? shown : elements) {
            const value = columns.value(index, path);
            if (typeof value === "number" && Number.isFinite(value)) {
                population.push({ id: index, value });
            }
        }
        const ranking = rankEntries(population);
        const fewer = topOfRanking(ranking, n);
        const taken = topOfRanking(ranking, n, ties).entries.length;
        const tie = fewer.leftOut;
        if (tie !== null && ties === "fewer") {
            leftOut.push({ code: "top.tie", params: { path, n, taken, value: tie.value, count: tie.count } });
        }
        tops.push(topFact({ path, n, ties }, taken, tie, ranking.length));
    }

    return { leftOut: Object.freeze(leftOut), tops: Object.freeze(tops) };
}

/**
 * The fact for what one top took.
 * @param top - The top.
 * @param taken - How many it took.
 * @param tie - The tie group at the cut, when there is one.
 * @param measured - How many elements carry a number for its path.
 * @returns The fact.
 */
function topFact(
    top: NamedTop,
    taken: number,
    tie: { readonly value: number; readonly count: number } | null,
    measured: number,
): CodedFact<TopFactCode> {
    const params = { path: top.path, n: top.n, taken, ties: top.ties };
    if (tie !== null) {
        const code = top.ties === "all" ? "top.tiesTaken" : "top.tiesLeftOut";
        return { code, params: { ...params, value: tie.value, count: tie.count } };
    }

    return { code: measured < top.n ? "top.fewerMeasured" : "top.exact", params };
}

/**
 * The paths a layer reads: its selector's and every encoding's `by`.
 * @param entry - The compiled layer.
 * @returns The paths, without repeats.
 */
function readPaths(entry: CompiledLayer): Set<Path> {
    const wanted = new Set<Path>(entry.selector.paths);
    for (const binding of Object.values(entry.layer.encode ?? {})) {
        if (binding !== undefined && "by" in binding) {
            wanted.add(binding.by);
        }
    }
    return wanted;
}

/**
 * The layers that paint nothing because this session answers none of what they read.
 *
 * NOT A FAILURE, and that is why it is reported rather than thrown: a layer naming a run that has
 * not been started yet is a correct layer over a session that will answer it later, and a layer
 * imported with a style document may name a column the next dataset does have. What it must never
 * be is invisible -- a confident empty screen reads exactly like a correct answer of zero.
 * A `{match:"member"}` layer whose scope cannot be resolved -- a set this project does not hold --
 * is reported as detached, whatever the directory says.
 * @param sources - The stack and the path directory. With no directory only detached layers are
 *     reported.
 * @param exemptPaintsSet - Leave out a layer that sets values on every element, which it still
 *     paints (the default, for an import that turns unbound layers off). False reports it too, for
 *     an open that keeps every layer as it was left and only tells the reader what reads nothing.
 * @returns One entry per layer that reads only paths nothing answers (unless it sets values on every
 *     element and `exemptPaintsSet` holds) or is detached, bottom first.
 */
export function unboundLayers(sources: ExplainSources, exemptPaintsSet = true): readonly UnboundLayer[] {
    const directory = sources.paths;
    const unbound: UnboundLayer[] = [];

    for (const entry of sources.stack()) {
        const { layer, selector } = entry;
        // A scope that cannot be resolved (a set this project does not hold) is detached: kept,
        // reported, and painting nothing.
        const detached = selector.problem?.();

        if (detached !== undefined) {
            unbound.push({
                layerId: layer.id,
                fact: {
                    code: "layer.detached",
                    params: { layerId: layer.id, name: layer.name, error: detached.code },
                },
                needs: NO_NEEDS,
            });
            continue;
        }

        if (directory === undefined) {
            continue;
        }

        const wanted = readPaths(entry);

        if (wanted.size === 0) {
            continue;
        }

        const needs = [...wanted].filter((path) => !directory.answers(path, layer.target));
        // A selector that reads nothing matches every element, so the values the layer sets
        // paint whatever its encodings wait for.
        const paintsSet = exemptPaintsSet && selector.paths.length === 0 && Object.keys(layer.set ?? {}).length > 0;

        if (needs.length === wanted.size && !paintsSet) {
            unbound.push({
                layerId: layer.id,
                fact: { code: "layer.unanswered", params: { layerId: layer.id, name: layer.name, paths: needs } },
                needs: Object.freeze(needs),
            });
        }
    }

    return unbound.length === 0 ? NONE_UNBOUND : Object.freeze(unbound);
}

// ---------------------------------------------------------------------------------------------
// Turning a rule into a fixed value
// ---------------------------------------------------------------------------------------------

/**
 * The value the rule is asked about when the caller named no element.
 *
 * The largest group for an encoding that names categories, and the middle of the extent for one
 * that reads numbers. Both are a value the rule actually measured, which is what makes the fixed
 * value a color from this picture rather than an invented one.
 * @param prepared - The prepared binding.
 * @returns The value to ask it about, or undefined when it has nothing to be asked about.
 */
function representative(prepared: PreparedBinding): unknown {
    const [first] = prepared.categories;

    if (first !== undefined) {
        return first;
    }

    if (prepared.domain === null) {
        return undefined;
    }

    const [low, high] = prepared.domain;

    return low + (high - low) / 2;
}

/**
 * Turn what a channel is painted into what a layer is authored with.
 *
 * A color comes back from the encoding as parsed components with its hex string alongside, and a
 * layer is written with the string: a document that says `"#4b0082"` explains itself, and one
 * that says four numbers does not.
 * @param painted - What the encoding painted.
 * @returns The authored form.
 */
function authored(painted: unknown): ChannelValue {
    if (typeof painted === "object" && painted !== null && "hex" in painted && typeof painted.hex === "string") {
        return painted.hex;
    }

    return painted as ChannelValue;
}

/**
 * What one element carries for a path: `styles.valueAt`.
 * @param path - The column path.
 * @param target - The node or edge to read.
 * @param sources - Where the element columns and the id map are.
 * @returns The value, or undefined when the element carries none.
 * @throws A `GraphtyError` with code `E_BAD_COMMAND` when the session holds no such element.
 */
export function read(path: Path, target: ExplainTarget, sources: ExplainSources): unknown {
    const at = locate(target, sources);

    return columnsFor(sources.elements, at.target).value(at.index, path);
}

/**
 * Find one layer in the stack.
 * @param layerId - The layer.
 * @param sources - Where the stack is read.
 * @returns The layer with its compiled selector.
 * @throws A `GraphtyError` with code `E_UNKNOWN_LAYER` when the stack holds no layer with that id.
 */
function requireLayer(layerId: LayerId, sources: ExplainSources): CompiledLayer {
    const stack = sources.stack();
    const found = stack.find((entry) => entry.layer.id === layerId);

    if (found === undefined) {
        throw new GraphtyError({
            code: "E_UNKNOWN_LAYER",
            message: `There is no style layer with the id "${layerId}".`,
            source: "style",
            target: { kind: "layer", id: layerId },
            details: { id: layerId, known: stack.map((entry) => entry.layer.id) },
        });
    }

    return found;
}

/**
 * Work out the fixed value a rule reduces to, and the patch that writes it.
 *
 * THE PAIRED VERB OF {@link explainStyle}. A channel a layer works out from the data cannot carry
 * an editable control, because the rule beats the edit on the same repaint. This is what a "make
 * this a fixed value" button calls: it answers the value and the patch, and CHANGES NOTHING --
 * the caller applies the patch with `styles.update()`, which is a command, takes its turn in the
 * queue and repaints.
 * @param layerId - The layer carrying the rule.
 * @param channel - The channel the rule paints.
 * @param sources - The stack, the prepared encodings and the element columns.
 * @param at - The element whose painted value to fix on. Absent, the rule is asked about the
 *     largest group it found, or the middle of the extent it measured.
 * @returns The fixed value and the patch that writes it.
 * @throws A `GraphtyError`: `E_UNKNOWN_LAYER` when the stack holds no such layer, and `E_BAD_COMMAND` when that layer works the channel out from
 *     nothing or when the rule paints nothing at the value it was asked about.
 */
export function resolveToStatic(
    layerId: LayerId,
    channel: Channel,
    sources: ExplainSources,
    at?: ExplainTarget,
): StaticResolution {
    const { layer } = requireLayer(layerId, sources);

    const prepared = sources.encoding(layerId).find((binding) => binding.channel === channel && binding.path !== null);
    const path = prepared?.path;

    if (prepared === undefined || path === null || path === undefined) {
        throw cannotResolve(
            `"${layer.name}" does not work ${channel} out from the data, so there is no rule to resolve.`,
            layerId,
            { id: layerId, channel },
        );
    }

    const asked = at === undefined ? representative(prepared) : read(path, at, sources);
    const result = prepared.paint(asked);

    if (result === undefined) {
        throw cannotResolve(
            `"${layer.name}" paints nothing for ${channel} at the value it was asked about, so there is no fixed value to take.`,
            layerId,
            { id: layerId, channel, value: asked },
        );
    }

    const value = authored(result);
    const rest: Encoding = {};

    for (const [name, binding] of Object.entries(layer.encode ?? {})) {
        if (name !== channel && binding !== undefined && isChannel(name)) {
            rest[name] = binding;
        }
    }

    return {
        layerId,
        channel,
        value,
        patch: {
            set: { ...layer.set, [channel]: value },
            encode: Object.keys(rest).length === 0 ? undefined : rest,
        },
    };
}
