/**
 * A row of the paint tree as the Style tab edits it: one or more of graphty-element's style layers
 * (a row may paint nodes and edges, one layer each). Every read is of the element's layer stack
 * and every write is one of its style verbs, so the row's look lives only in the element.
 *
 * "A bind edits the row it is on" (tier1-design.md 5.T9): a line is written into the topmost layer
 * of the row the reader may edit. The Everything row holds only the element's own base layers,
 * which are locked, so its first edit adds the reader's Everything layer directly above them,
 * marked in the layer's `userData` so the row keeps finding it.
 */

import {
    type ChannelDescriptor,
    channelDescriptor,
    DATA_FIXED_CHANNELS,
    type DataChannel,
    type ShaderUse,
} from "@graphty/graphty-element/catalog";
import type { Binding, Channel, ChannelValue, CombineMode, LayerId } from "@graphty/graphty-element/schema";
import {
    type ColumnRef,
    type GraphSession,
    type HistoryStepId,
    type Layer,
    OVERFLOW_SHAPES,
    type TransactionScope,
} from "@graphty/graphty-element/session";

import { findTreeRow, rowLayers as treeRowLayers, rowName } from "../graph-place/rows";
import type { BeneathValue, RowContext } from "./PropertyRow";
import {
    channelPhrase,
    type EncodeKey,
    hexOf,
    isAddress,
    isLabelField,
    isListItem,
    isShaderParam,
    logUnexpected,
    readableName,
} from "./words";

/** Which side of the Style tab: nodes or edges. */
export type Target = "node" | "edge";

/**
 * A layer's plain value under a key; an address never holds one.
 * @param layer - the layer.
 * @param key - the channel or address.
 * @returns the value, if the layer sets one.
 */
function setOf(layer: Layer, key: EncodeKey): ChannelValue | undefined {
    return isAddress(key) ? undefined : layer.set?.[key];
}

/** A binding that reads a value from the data. */
export type DataBinding = Extract<Binding, { by: string }>;

/** What the From data list hands back: a column of the file, or one field of a run's result. */
export type DataChoice =
    | { readonly kind: "column"; readonly column: ColumnRef }
    | { readonly kind: "result"; readonly runId: string; readonly field: string };

/** What a row says for one channel: the layer that says it, and the value or the binding. */
export interface Line {
    readonly layer: Layer;
    readonly value?: ChannelValue;
    readonly binding?: DataBinding;
    /** How a literal number meets what lies beneath, when not "replace". */
    readonly combine?: CombineMode;
    /** The lines of a `{ template }` binding: text built from several values. */
    readonly template?: readonly string[];
    /** The whole `{ template }` binding: its lines, its number format and its values. */
    readonly templateBinding?: TemplateWrite;
}

/** Text built from several values: a `{ template }` binding (its lines, and its format and values if any). */
export type TemplateWrite = Extract<Binding, { template: readonly string[] }>;

/** What a line writes: a literal, a binding to data, or a formatted string. */
export type LineWrite = LiteralWrite | { readonly binding: DataBinding } | TemplateWrite;

/** A literal value to write, and how it meets what lies beneath (a number only). */
export interface LiteralWrite {
    readonly value: ChannelValue;
    readonly combine?: CombineMode;
}

/**
 * The layers of the Everything row while no tree row selects every element: every layer that
 * selects every element, bottom first.
 * @param session - the element's session.
 * @returns their ids.
 */
export function everythingRow(session: GraphSession): LayerId[] {
    return session.styles
        .list()
        .filter((layer) => layer.selector.match === "everything")
        .map((layer) => layer.id);
}

/**
 * A row's layers on one side, bottom first (paint order).
 * @param session - the element's session.
 * @param ids - the row's layer ids.
 * @param target - nodes or edges.
 * @returns the layers.
 */
export function rowLayers(session: TransactionScope, ids: readonly LayerId[], target: Target): Layer[] {
    return session.styles.list().filter((layer) => layer.target === target && ids.includes(layer.id));
}

/**
 * What the row says for a channel: the topmost of its layers that sets or binds it.
 * @param layers - the row's layers on one side, bottom first.
 * @param channel - the channel.
 * @returns the line, or undefined when the row does not set it.
 */
export function lineOf(layers: readonly Layer[], channel: EncodeKey): Line | undefined {
    for (let i = layers.length - 1; i >= 0; i--) {
        const layer = layers[i];
        const bound = layer.encode?.[channel];
        if (bound !== undefined) {
            if ("by" in bound) {
                return { layer, binding: bound };
            }
            if ("template" in bound) {
                return { layer, template: bound.template, templateBinding: bound };
            }
            return bound.combine === undefined || bound.combine === "replace"
                ? { layer, value: bound.value }
                : { layer, value: bound.value, combine: bound.combine };
        }
        const value = setOf(layer, channel);
        if (value !== undefined) {
            return { layer, value };
        }
    }
    return undefined;
}

/**
 * Copies a record without some keys, or answers undefined when nothing is left (which clears the
 * key on `styles.update`).
 * @param record - the record, or undefined.
 * @param keys - the keys to drop.
 * @returns the rest, or undefined.
 */
export function without<T>(
    record: Partial<Record<Channel, T>> | undefined,
    ...keys: EncodeKey[]
): Partial<Record<Channel, T>> | undefined {
    const drop = new Set<string>(keys);
    const rest = Object.fromEntries(Object.entries(record ?? {}).filter(([channel]) => !drop.has(channel)));
    return Object.keys(rest).length === 0 ? undefined : rest;
}

/** How a label bound to a number writes it: three significant digits, not fifteen decimals. */
const NUMBER_FORMAT = { maximumSignificantDigits: 3 } as const;

/**
 * A text binding as the app writes it: a number value is written with three significant digits.
 * @param session - the element's session.
 * @param binding - the binding the element proposed.
 * @returns the binding, with a number format when it reads a number.
 */
export function textBinding(session: GraphSession, binding: DataBinding): DataBinding {
    const kind = session.data.readableValues().find((value) => value.path === binding.by)?.kind;
    return kind === "number" ? { ...binding, format: NUMBER_FORMAT } : binding;
}

/** The row a label line goes on, as the Style tab edits it, and what to inspect to show it. */
export interface LabelRow {
    readonly row: readonly LayerId[];
    readonly fresh?: NewLayer;
    readonly inspected: { readonly kind: "layer-row" | "everything-row"; readonly id?: string };
}

/**
 * The row "Add label line" writes to: the inspected layer row, else the row that paints the whole
 * graph, else a new layer -- the rows Text "+" writes to when the reader is on them.
 * @param session - the element's session.
 * @param inspected - what is inspected, if anything.
 * @returns the row.
 */
export function labelRow(
    session: GraphSession,
    inspected: { readonly kind: string; readonly id?: string } | null | undefined,
): LabelRow {
    const id = inspected?.id;
    if (inspected?.kind === "layer-row" && id !== undefined && findTreeRow(session.styles.tree(), id) !== undefined) {
        return { row: treeRowLayers(session, id), inspected: { kind: "layer-row", id } };
    }
    const whole = wholeGraphRow(session);
    return whole === undefined
        ? { row: everythingRow(session), fresh: EVERYTHING_LAYER, inspected: { kind: "everything-row" } }
        : { row: treeRowLayers(session, whole), inspected: { kind: "layer-row", id: whole } };
}

/**
 * Labels the nodes with a column on a row: the line Text "+" adds when the column is picked from
 * its source list -- only the words, no look and no size. One undoable step of the element's.
 * @param session - the element's session.
 * @param row - the row.
 * @param column - the node attribute.
 * @returns when it is written.
 */
export async function addLabelLine(session: GraphSession, row: LabelRow, column: ColumnRef): Promise<void> {
    const proposal = propose(session, { kind: "column", column }, "node.label");
    if (!proposal.ok) {
        throw new Error(`The element refused to label by ${column.name}: ${proposal.refusal.code}`);
    }
    await writeLine(
        session,
        row.row,
        "node",
        "node.label",
        { binding: textBinding(session, proposal.binding) },
        row.fresh,
    );
}

/** The layer a row's first edit adds when the row has no layer the reader may edit. */
export interface NewLayer {
    readonly name: string;
    readonly selector: Layer["selector"];
    readonly userData?: Record<string, unknown>;
    /** Whether the first edit adds a row painting nodes AND edges (`styles.addRow`), not one layer. */
    readonly both?: boolean;
    /** The unpinned row the first edit puts it directly above, in that row's folder; else the top. */
    readonly above?: string;
}

/**
 * The Everything row's first edit, while no tree row selects every element: a row like any other,
 * painting nodes and edges, which from then on is the row that paints the whole graph.
 */
export const EVERYTHING_LAYER: NewLayer = {
    name: "Everything",
    selector: { match: "everything" },
    both: true,
};

/**
 * The top layer of the stack: the topmost row's top layer.
 * @param session - the element's session.
 * @returns the layer, or undefined for an empty stack.
 */
export function topmostRow(session: TransactionScope): Layer | undefined {
    return session.styles.list().at(-1);
}

/**
 * Whether two id lists hold the same ids.
 * @param a - one list, or undefined for none.
 * @param b - the other.
 * @returns true when equal as sets.
 */
function sameIds(a: readonly (string | number)[] | undefined, b: readonly (string | number)[]): boolean {
    const mine = new Set(a ?? []);
    return mine.size === new Set(b).size && b.every((id) => mine.has(id));
}

/**
 * The selection's own row: the reader's layers whose selector is the selection's
 * (`selection.layerSelector`): the rule the selection was made from, or, by id, exactly the
 * selected nodes and edges. One selection has one row, so selecting the same things again edits
 * the same row.
 * @param session - the element's session.
 * @returns the row's layer ids, empty when the selection has no row yet.
 */
export function selectionRow(session: GraphSession): LayerId[] {
    const wanted = session.selection.layerSelector;
    return session.styles
        .list()
        .filter(({ source, selector }) => {
            if (source.by !== "user") {
                return false;
            }
            if (wanted.match !== "ids" || selector.match !== "ids") {
                return sameSelector(selector, wanted);
            }
            return sameIds(selector.nodes, wanted.nodes ?? []) && sameIds(selector.edges, wanted.edges ?? []);
        })
        .map((layer) => layer.id);
}

/**
 * The place directly above a row, in the folder that holds it (bottom-first index).
 * @param session - the element's session.
 * @param id - the row.
 * @returns the place, or undefined when the row is gone.
 */
function placeAbove(session: TransactionScope, id: string): { parent: string | null; index: number } | undefined {
    const found = findTreeRow(session.styles.tree(), id);
    if (found === undefined) {
        return undefined;
    }
    const parent = found.folders.at(-1);
    const siblings = parent?.children ?? session.styles.tree();
    return { parent: parent?.id ?? null, index: siblings.findIndex((row) => row.id === id) + 1 };
}

/**
 * Whether two selectors are the same.
 * @param a - one selector.
 * @param b - the other.
 * @returns true when equal.
 */
function sameSelector(a: Layer["selector"], b: Layer["selector"]): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Writes one line of a row: a literal value or a binding, into the topmost layer of the row the
 * reader may edit. One undoable step of the element's.
 *
 * On a row that paints everything (the Everything row) a binding to a run's result goes on a
 * layer of the row scoped to the elements the run measured, as graphty-element requires; every
 * other write goes on the row's layer that paints everything. The row keeps one line per channel:
 * the channel is taken off the row's other layers in the same step.
 * @param session - the element's session.
 * @param ids - the row's layer ids.
 * @param target - nodes or edges.
 * @param channel - the channel.
 * @param write - the value or the binding.
 * @param fresh - the layer the row's first edit adds when it has none the reader may edit, or
 *   undefined for a row that adds none (a run's row): the write then fails rather than land on a
 *   layer the row does not name.
 * @param also - values for other channels written in the same step where the layer has none.
 * @param alsoReplaces - write `also` over the values the layer has (one edit of several channels).
 * @returns the id of the layer written to.
 */
export async function writeLine(
    session: TransactionScope,
    ids: readonly LayerId[],
    target: Target,
    channel: EncodeKey,
    write: LineWrite,
    fresh: NewLayer | undefined,
    also?: Readonly<Partial<Record<Channel, ChannelValue>>>,
    alsoReplaces = false,
): Promise<LayerId> {
    const layers = rowLayers(session, ids, target);
    const everything = fresh?.selector.match === "everything";
    // A binding graphty-element refuses on a layer that paints everything goes on the layer it names instead.
    const scope =
        everything && "binding" in write
            ? session.styles
                  .validate({
                      name: write.binding.by,
                      target,
                      selector: { match: "everything" },
                      encode: { [channel]: write.binding },
                  })
                  .errors.find((error) => error.scope !== undefined)?.scope
            : undefined;
    const home = scope ?? fresh?.selector;
    const own = [...layers]
        .reverse()
        .find((layer) => !everything || home === undefined || sameSelector(layer.selector, home));
    // A literal that combines with what lies beneath is an encoding of the value; a plain one is set.
    // An address (a list's item, a shader's parameter) holds a literal only as an encoding of the value.
    const combined =
        "value" in write && ((write.combine !== undefined && write.combine !== "replace") || isAddress(channel));
    const literal = "value" in write && !combined ? { [channel]: write.value } : undefined;
    // Values written with it in the same step (a new label's size), where the layer has none.
    const extra = Object.fromEntries(
        Object.entries(also ?? {}).filter(([c]) => alsoReplaces || own?.set?.[c as Channel] === undefined),
    );
    const set = literal === undefined && Object.keys(extra).length === 0 ? undefined : { ...extra, ...literal };
    const encode = encodeOf(write, channel, combined);
    // On the Everything row, the other layers that write this channel, so the new line is its only one.
    const others = everything ? othersWriting(layers, own, channel) : [];
    if (own === undefined && fresh === undefined) {
        throw new Error(`The row has no ${target} layer to write ${channel} to`);
    }
    // Where a new layer goes when it lands above a row: just above it, among that row's siblings.
    const place = own === undefined && fresh?.above !== undefined ? placeAbove(session, fresh.above) : undefined;
    const plan: LinePlan = { session, layers, target, channel, fresh, home, own, set, encode, others, place };
    if (place !== undefined) {
        return session.transaction(`adding ${fresh?.name ?? "a layer"}`, async (tx) => applyLine(tx.styles, plan));
    }
    return others.length === 0
        ? applyLine(session.styles, plan)
        : session.transaction(`changing ${channelPhrase(channel)}`, async (tx) => applyLine(tx.styles, plan));
}

/**
 * The binding a line writes: a data binding, a text template, or a literal that combines with what
 * lies beneath.
 * @param write - the line's write.
 * @param channel - the channel.
 * @param combined - whether the literal combines with what lies beneath.
 * @returns the encode, or undefined for a plain literal.
 */
function encodeOf(write: LineWrite, channel: EncodeKey, combined: boolean): Layer["encode"] {
    if ("binding" in write) {
        return { [channel]: write.binding };
    }
    if ("template" in write) {
        return { [channel]: write };
    }
    if (!combined) {
        return undefined;
    }
    return write.combine === undefined
        ? { [channel]: { value: write.value } }
        : { [channel]: { value: write.value, combine: write.combine } };
}

/**
 * The row's other layers the reader may edit that write a channel.
 * @param layers - the row's layers.
 * @param own - the layer written to.
 * @param channel - the channel.
 * @returns the layers.
 */
function othersWriting(layers: readonly Layer[], own: Layer | undefined, channel: EncodeKey): Layer[] {
    return layers.filter(
        (layer) => layer !== own && (setOf(layer, channel) !== undefined || layer.encode?.[channel] !== undefined),
    );
}

/** What writeLine writes, and where. */
interface LinePlan {
    readonly session: TransactionScope;
    readonly layers: readonly Layer[];
    readonly target: Target;
    readonly channel: EncodeKey;
    readonly fresh: NewLayer | undefined;
    /** The selector a new line's layer takes on the Everything row. */
    readonly home: Layer["selector"] | undefined;
    /** The layer written to, when the row has one. */
    readonly own: Layer | undefined;
    readonly set: Partial<Record<Channel, ChannelValue>> | undefined;
    readonly encode: Layer["encode"];
    /** The other layers the channel is taken off. */
    readonly others: readonly Layer[];
    /** Where a new layer goes when it lands above a row. */
    readonly place: { parent: string | null; index: number } | undefined;
}

/**
 * Takes the channel off the plan's other layers, after the write, so a layer added above one of
 * them has it to stand on.
 * @param styles - the styles to write through.
 * @param plan - the write.
 */
async function stripOthers(styles: GraphSession["styles"], plan: LinePlan): Promise<void> {
    const { others, channel } = plan;
    for (const layer of others) {
        const rest = { set: without(layer.set, channel), encode: without(layer.encode, channel) };
        // A layer left writing nothing stays, as every layer does.
        await styles.update(layer.id, rest, { keepEmpty: true });
    }
}

/**
 * Writes the plan: into the row's layer, or a new layer when it has none.
 * @param styles - the styles to write through.
 * @param plan - the write.
 * @returns the id of the layer written to.
 */
async function applyLine(styles: GraphSession["styles"], plan: LinePlan): Promise<LayerId> {
    const { own, fresh, set, encode, channel } = plan;
    if (own === undefined && fresh !== undefined) {
        return addLine(styles, plan, fresh);
    }
    if (own === undefined) {
        throw new Error(`The row has no ${plan.target} layer to write ${channel} to`);
    }
    await styles.update(own.id, {
        set: set === undefined ? without(own.set, channel) : { ...without(own.set, channel), ...set },
        encode: encode === undefined ? without(own.encode, channel) : { ...own.encode, ...encode },
    });
    await stripOthers(styles, plan);
    return own.id;
}

/**
 * Writes the plan on the new layer the row's first edit adds, just above the row's topmost.
 * @param styles - the styles to write through.
 * @param plan - the write.
 * @param fresh - the new layer.
 * @returns the new layer's id.
 */
async function addLine(styles: GraphSession["styles"], plan: LinePlan, fresh: NewLayer): Promise<LayerId> {
    const { session, layers, home, set, encode, target, place } = plan;
    const base = layers.at(-1) ?? topmostRow(session);
    const spec = {
        name: fresh.name,
        selector: home ?? fresh.selector,
        ...(set === undefined ? {} : { set }),
        ...(encode === undefined ? {} : { encode }),
        ...(fresh.userData === undefined ? {} : { userData: fresh.userData }),
    };
    const at = base === undefined ? undefined : { above: base.id };
    // A row of both kinds only for the fresh layer's own selector: a scope narrowed to one kind's
    // result (`has`) is that kind's alone.
    let added: { readonly id: LayerId; readonly row: string };
    if (fresh.both === true && sameSelector(spec.selector, fresh.selector)) {
        const parts = await styles.addRow({ ...spec, target: "both" }, at);
        added = { id: parts[target] ?? parts.id, row: parts.id };
    } else {
        const layer = await styles.add({ ...spec, target }, at);
        added = { id: layer.id, row: layer.row ?? layer.id };
    }
    if (place !== undefined) {
        await styles.moveRow(added.row, place);
    }
    await stripOthers(styles, plan);
    return added.id;
}

/**
 * What a row writes for a channel: the line several rows share, or the row's own topmost.
 * @param ctx - the row.
 * @param channel - the channel.
 * @returns the line, or undefined.
 */
export function lineIn(ctx: Pick<RowContext, "many" | "layers">, channel: EncodeKey): Line | undefined {
    if (ctx.many === undefined) {
        return lineOf(ctx.layers, channel);
    }
    // Several rows edited together share plain channels only.
    return isAddress(channel) ? undefined : ctx.many.line(channel);
}

/**
 * Writes one value or binding to the row, or to every row of several edited together.
 * @param ctx - the row.
 * @param channel - the channel.
 * @param write - the value or the binding.
 * @param also - values for other channels written with it where the row has none.
 * @param alsoReplaces - write `also` over the values the row has.
 * @param after - several rows only: merges the writes into this undo step.
 * @returns when it is written.
 */
export function writeIn(
    ctx: Pick<RowContext, "many" | "session" | "row" | "side" | "fresh">,
    channel: EncodeKey,
    write: LineWrite,
    also?: Readonly<Partial<Record<Channel, ChannelValue>>>,
    alsoReplaces = false,
    after?: HistoryStepId,
): Promise<unknown> {
    const { many } = ctx;
    if (many === undefined) {
        return writeLine(ctx.session, ctx.row, ctx.side, channel, write, ctx.fresh, also, alsoReplaces);
    }
    // Several rows: the value and each extra value are written one after another, each merged into
    // the step before it, so Undo takes them back together.
    const stepNow = (): HistoryStepId | undefined => ctx.session.history.steps[ctx.session.history.position - 1]?.id;
    return many.write(channel, write, after).then(async () => {
        const first = stepNow();
        for (const [c, value] of Object.entries<ChannelValue | undefined>(also ?? {})) {
            if (value !== undefined && (alsoReplaces || many.line(c as Channel) === undefined)) {
                await many.write(c as Channel, { value }, first);
            }
        }
    });
}

/**
 * Removes a line (or every part of a compound line) from the layer that sets it. The layer stays
 * when nothing is left on it. One undoable step of the element's.
 * @param session - the element's session, or a transaction's scope.
 * @param layer - the layer that sets the line.
 * @param channels - the channel, or each part's channel.
 */
export async function removeLine(
    session: Pick<GraphSession, "styles">,
    layer: Layer,
    ...channels: EncodeKey[]
): Promise<void> {
    // The layer as the element holds it now, not the caller's snapshot: two removes in a row would
    // otherwise each write back the snapshot, and the second would restore what the first took.
    const now = session.styles.get(layer.id) ?? layer;
    const set = without(now.set, ...channels);
    const encode = without(now.encode, ...channels);
    // The layer stays when this was its last value: the panel removes properties one at a time.
    await session.styles.update(layer.id, { set, encode }, { keepEmpty: true });
}

/**
 * The value a line starts with when "+" adds it: on a selection's layer (a selector that names
 * ids), what the element's highlight paints for the channel, so the chosen things change at once;
 * otherwise the element's own default for the channel, else the least or first value the element
 * says it accepts, else no value for a text. The app never invents a graph value: a channel the
 * element states none of these for is an element defect.
 * @param descriptor - the channel.
 * @param session - the element's session, when the layer may be a selection's.
 * @param selector - the selector of the layer the line goes on, when known.
 * @returns the value.
 */
export function startingValue(
    descriptor: ChannelDescriptor,
    session?: GraphSession,
    selector?: Layer["selector"],
): ChannelValue {
    const value = startingValueOrNone(descriptor, session, selector);
    if (value === undefined) {
        throw new Error(`graphty-element states no starting value for ${descriptor.channel}`);
    }
    return value;
}

/**
 * `startingValue`, or undefined for a channel the element states no starting value for (a list,
 * an asset): one that waits for the reader's first pick.
 * @param descriptor - the channel.
 * @param session - the element's session, when the layer may be a selection's.
 * @param selector - the selector of the layer the line goes on, when known.
 * @returns the value, or undefined.
 */
function startingValueOrNone(
    descriptor: ChannelDescriptor,
    session?: GraphSession,
    selector?: Layer["selector"],
): ChannelValue | undefined {
    // graphty-element's first value for a channel whose default draws nothing (a pattern count of 10).
    if (descriptor.start !== undefined) {
        return descriptor.start;
    }
    const highlight =
        session !== undefined && selector?.match === "ids"
            ? session.styles.highlightStyle(descriptor.target)[descriptor.channel]
            : undefined;
    const value =
        highlight ??
        // What the element draws there now (no head on an undirected graph), else the catalog's:
        // its default, or the value that draws nothing (a label background with no color).
        session?.styles.defaultValue(descriptor.channel) ??
        descriptor.default ??
        descriptor.off ??
        (descriptor.accepts === "number" ? descriptor.min : undefined) ??
        (descriptor.accepts === "enum" ? descriptor.values?.[0] : undefined) ??
        (descriptor.accepts === "text" ? "" : undefined);
    return value;
}

/**
 * What `encode()` would store for a choice on a channel, from the element.
 * @param session - the element's session.
 * @param choice - the column or the run field.
 * @param channel - the channel.
 * @returns the element's proposal.
 */
export function propose(
    session: GraphSession,
    choice: DataChoice,
    channel: EncodeKey,
): ReturnType<GraphSession["styles"]["proposeEncoding"]> {
    const spec =
        choice.kind === "column"
            ? { column: choice.column, ...appRange(channel) }
            : { run: choice.runId, field: choice.field, ...appRange(channel) };
    // The two arms run the same call; they are split only so TypeScript narrows `channel` to one
    // spec shape each (a plain channel, or a shader parameter's, further label field's or list item's address).
    if (isShaderParam(channel) || isLabelField(channel) || isListItem(channel)) {
        return session.styles.proposeEncoding({ ...spec, channel });
    }
    return session.styles.proposeEncoding({ ...spec, channel });
}

/**
 * The app's own range for a channel that varies: an opacity never fades below 20%, so the faintest
 * element stays visible. The element's default range stays 0 to 1.
 * @param channel - the channel.
 * @returns `{ range }` for an opacity, else nothing.
 */
function appRange(channel: EncodeKey): { range?: [number, number] } {
    return OPACITY.test(channel) ? { range: [...OPACITY_RANGE] as [number, number] } : {};
}

/** The channels the app's opacity range applies to: every opacity. */
const OPACITY = /opacity$/i;

/** How faint to how solid a varying opacity draws: 20% to 100%. */
const OPACITY_RANGE: readonly [number, number] = [0.2, 1];

/**
 * Whether graphty-element answers the path a binding reads: its own check of the binding
 * (`styles.validate`), which reports a path nothing in the session answers. The app does not
 * search the data for it.
 * @param session - the element's session.
 * @param target - nodes or edges.
 * @param channel - the bound channel.
 * @param binding - the binding.
 * @returns true when the element reports the path unresolved.
 */
export function readsNothing(session: GraphSession, target: Target, channel: Channel, binding: DataBinding): boolean {
    const check = session.styles.validate({
        name: "check",
        target,
        selector: { match: "everything" },
        encode: { [channel]: binding },
    });
    return check.unresolvedPaths.includes(binding.by);
}

/**
 * The name of what a binding reads, for its line: the column's name, or the run's value by the
 * name every other surface gives it ("Connections", not the method's "Degree"), or a node's degree by
 * the name graphty-element gives it ("In-degree").
 * @param session - the element's session.
 * @param binding - the binding.
 * @returns the name, or null when nothing of this session has the binding's path.
 */
export function sourceName(session: GraphSession, binding: Pick<DataBinding, "by">): string | null {
    // The node id, and a column that only spells it, go by one name wherever they are listed.
    if (
        binding.by === "id" ||
        session.data.readableValues().some((each) => each.path === binding.by && each.holdsNodeIds === true)
    ) {
        return "Node id";
    }
    const column = session.data.attributes().find((attribute) => attribute.path === binding.by);
    if (column !== undefined) {
        return column.name;
    }
    const value = session.data.readableValues().find((each) => each.runId !== undefined && each.path === binding.by);
    if (value !== undefined) {
        return readableName(session, value).name;
    }
    const structure = session.data.structureValues().find((each) => each.path === binding.by);
    return structure?.plainName ?? null;
}

/**
 * A layer as the reader knows it: its tree row's name, or undefined for a layer with no row in the
 * tree (the floor graphty-element paints beneath every row), which the panel calls "the default".
 * @param session - the element's session.
 * @param id - the layer.
 * @returns the name, or undefined for a layer with no row.
 */
export function layerWord(session: GraphSession, id: LayerId): string | undefined {
    const layer = session.styles.get(id);
    if (layer === undefined) {
        return id;
    }
    // A row made from a file's styles goes by the words for its facts, as the tree names it.
    const row = layer.row ?? layer.id;
    return findTreeRow(session.styles.tree(), row) === undefined ? undefined : rowName(session, row);
}

/**
 * graphty-element's answer for what lies beneath a row, read over the row's own elements
 * (`over`): a row that matches nothing (Selected with nothing selected, Hovered) is read over
 * every element through the layers that match every element, its floor.
 * @param session - the element's session.
 * @param row - the tree row, or undefined for the stack as it is.
 * @param channel - one channel, or every channel.
 * @param scope - the elements a row not written yet reads over.
 * @returns the answer.
 */
function agreementBeneath(
    session: GraphSession,
    row: string | undefined,
    channel?: Channel,
    scope: "graph" | "selection" = "graph",
): ReturnType<GraphSession["styles"]["agreement"]> {
    if (row === undefined) {
        return session.styles.agreement(scope, channel);
    }
    try {
        return session.styles.agreement("graph", channel, { below: row, over: row });
    } catch (error) {
        // A row the element's tree does not hold (an element-owned layer, or one removed since) has no "beneath"
        // to read: the stack as it is, as for a row not written yet.
        logUnexpected("styles.agreement", error, ["E_UNKNOWN_LAYER"]);
        return session.styles.agreement("graph", channel);
    }
}

/**
 * What the layers beneath a row paint for each channel over the row's own elements, when they
 * paint one value on all of them: graphty-element's own answer (`styles.agreement` with `below`
 * and `over`). It is never shown; "+" starts a property from it, so adding a property over one
 * plain value changes nothing on the canvas, and over values that vary (a binding beneath) starts
 * from one plain value instead of copying a mapping.
 * @param session - the element's session.
 * @param row - the tree row the answer reads beneath and over, or undefined for the stack as it is.
 * @param scope - for a row not written yet, the elements it will paint: the selection's own row
 *     reads over the selection, so "+" there starts at what the selected elements draw now.
 * @returns a reader by channel.
 */
export function beneathOf(
    session: GraphSession,
    row: string | undefined,
    scope: "graph" | "selection" = "graph",
): (channel: Channel) => BeneathValue {
    const agreement = agreementBeneath(session, row, undefined, scope);
    return (channel) => {
        const entry = agreement.channels.find((c) => c.channel === channel);
        if (entry?.state === "mixed") {
            return { mixed: true };
        }
        return entry?.state === "agree" && entry.value !== undefined ? { value: entry.value } : {};
    };
}

/** Who paints a channel over a row's elements: its agreement entry, how many it paints, and each layer's share. */
interface RowShares {
    readonly covered: number;
    readonly painted: number;
    readonly shares: readonly { readonly layerId: LayerId; readonly count: number }[];
}

/**
 * graphty-element's answer over a row's own elements with the whole stack (`styles.agreement` with `over`), read by
 * channel.
 * @param session - the element's session.
 * @param row - the tree row.
 * @returns a reader by channel: undefined for every channel when the answer is not read over the row.
 */
function rowShares(session: GraphSession, row: string): (channel: Channel) => RowShares | undefined {
    let agreement: ReturnType<GraphSession["styles"]["agreement"]>;
    try {
        agreement = session.styles.agreement("graph", undefined, { over: row, compare: "layer" });
    } catch (error) {
        logUnexpected("styles.agreement", error, ["E_UNKNOWN_LAYER"]);
        return () => undefined;
    }
    if (agreement.readOver !== "row") {
        return () => undefined;
    }
    return (channel) => {
        const entry = agreement.channels.find((c) => c.channel === channel);
        if (entry === undefined) {
            return undefined;
        }
        const read = agreement.elements ?? { nodes: 0, edges: 0 };
        const painted = (channel.startsWith("node.") ? read.nodes : read.edges) - entry.unpainted;
        const shares =
            entry.state === "agree"
                ? [{ layerId: entry.layerId, count: painted }]
                : entry.breakdown.map((share) => ({ layerId: share.layerId, count: share.count }));
        return { covered: entry.covered ?? 0, painted, shares };
    };
}

/**
 * Which of a row's fields its own shader hides: a shader one of the row's own layers draws in place
 * of the channel (a sprite in place of the shape), while no layer above paints over it. Read from
 * graphty-element's answer over the row's own elements with the whole stack (`styles.agreement`
 * with `over`, comparing deciding layers alone: only who decides each channel is read, never
 * the values) and the row's counts (`styles.counts(...).covers`).
 * @param session - the element's session.
 * @param row - the tree row.
 * @param ids - the row's layers.
 * @returns a reader by channel: the hiding shader's name, or undefined where none hides it.
 */
export function hiddenByOf(
    session: GraphSession,
    row: string,
    ids: readonly LayerId[],
): (channel: Channel) => string | undefined {
    const sharesOf = rowShares(session, row);
    return (channel) => {
        const read = sharesOf(channel);
        if (read === undefined || read.covered === 0) {
            return undefined;
        }
        if (read.shares.some((share) => !ids.includes(share.layerId) && share.count > 0)) {
            return undefined;
        }
        const shaded = shaderCovers(session, ids, channel);
        if (shaded.length === 0 || !shaded.every((share) => ids.includes(share.layerId))) {
            return undefined;
        }
        return shaded.map((share) => ownShaderName(session, share.layerId, channel)).find((n) => n !== undefined);
    };
}

/**
 * Which of a row's fields a layer outside the row draws over on every one of the row's elements: a
 * layer above that paints the channel there, or one that draws a shader in place of it. Read from
 * graphty-element's answer over the row's own elements with the whole stack (`styles.agreement`
 * with `over`) and the row's counts (`styles.counts(...).covers`). A layer above that draws over
 * only some of them (Selected over a few) is not reported: the row's own value still draws.
 * @param session - the element's session.
 * @param row - the tree row.
 * @param ids - the row's layers.
 * @returns a reader by channel: the name of the layer drawn instead, or undefined.
 */
export function paintedOverOf(
    session: GraphSession,
    row: string,
    ids: readonly LayerId[],
): (channel: Channel) => string | undefined {
    const sharesOf = rowShares(session, row);
    const nameOf = (id: LayerId): string | undefined => session.styles.get(id)?.name;
    return (channel) => {
        const read = sharesOf(channel);
        if (read === undefined) {
            return undefined;
        }
        const { painted, shares } = read;
        if (painted > 0 && shares.every((share) => !ids.includes(share.layerId))) {
            return nameOf(shares[0].layerId);
        }
        if (read.covered < painted || painted === 0) {
            return undefined;
        }
        // A shader drawn in place of the channel on all of them, by a layer outside the row.
        const covers = shaderCovers(session, ids, channel);
        const top = covers.at(0);
        return top !== undefined && top.count >= painted && covers.every((share) => !ids.includes(share.layerId))
            ? nameOf(top.layerId)
            : undefined;
    };
}

/**
 * The name of the shader a layer draws in place of a node's shape (its last `replace` use, which
 * wins), from the catalog.
 * @param session - the element's session.
 * @param id - the layer.
 * @param channel - a channel of the target.
 * @returns the shader's name, or undefined when the layer draws none there.
 */
function ownShaderName(session: GraphSession, id: LayerId, channel: Channel): string | undefined {
    if (!channel.startsWith("node.")) {
        return undefined;
    }
    const uses = session.styles.get(id)?.set?.["node.shaders"];
    const shaders = session.catalog.shaders();
    const replacing = (Array.isArray(uses) ? (uses as readonly ShaderUse[]) : []).filter(
        (use) => use.off !== true && (use.place ?? shaders.find((each) => each.id === use.shader)?.place) === "replace",
    );
    const last = replacing.at(-1);
    return last === undefined ? undefined : shaders.find((each) => each.id === last.shader)?.plainName;
}

/**
 * The layers that draw a shader in place of a channel the row writes, from graphty-element's
 * counts of the row's own layers (`styles.counts(...).covers`), each with how many elements. The
 * row's own layer is among them when its own shader covers its own row (a sprite over Shape).
 * @param session - the element's session.
 * @param ids - the row's layers.
 * @param channel - the channel.
 * @returns the covering layers, most elements first.
 */
function shaderCovers(
    session: GraphSession,
    ids: readonly LayerId[],
    channel: Channel,
): { readonly layerId: LayerId; readonly count: number }[] {
    const found = new Map<LayerId, number>();
    for (const id of ids) {
        const covers = session.styles.get(id) === undefined ? undefined : session.styles.counts(id).covers[channel];
        for (const share of covers?.layers ?? []) {
            found.set(share.layerId, Math.max(found.get(share.layerId) ?? 0, share.count));
        }
    }
    return [...found].map(([layerId, count]) => ({ layerId, count })).sort((a, b) => b.count - a.count);
}

/**
 * How many of several rows edited together write a channel, while they do not all write it alike:
 * "Set on 1 of 2". Undefined when one row is edited, none of them writes it, or all write the
 * same.
 * @param ctx - the rows.
 * @param channels - the channel, or each channel of one entry.
 * @returns how many write it, of how many.
 */
export function partlySet(
    ctx: Pick<RowContext, "many">,
    ...channels: Channel[]
): { readonly set: number; readonly of: number } | undefined {
    const { many } = ctx;
    if (many === undefined || channels.some((channel) => many.line(channel) !== undefined)) {
        return undefined;
    }
    const set = Math.max(...channels.map((channel) => many.count(channel)));
    return set === 0 ? undefined : { set, of: many.of };
}

/**
 * The value "+" starts a property with: what the layers beneath paint when they paint one plain
 * value on the row's elements, else graphty-element's starting value for the channel.
 * @param ctx - the row.
 * @param descriptor - the property.
 * @returns the value.
 */
export function startFor(
    ctx: Pick<RowContext, "session" | "beneath" | "layers" | "fresh">,
    descriptor: ChannelDescriptor,
): ChannelValue {
    const value = startForOrNone(ctx, descriptor);
    if (value === undefined) {
        throw new Error(`graphty-element states no starting value for ${descriptor.channel}`);
    }
    return value;
}

/**
 * `startFor`, or undefined for a channel with no starting value, which waits for the reader's first pick.
 * @param ctx - the row.
 * @param descriptor - the property.
 * @returns the value, or undefined.
 */
export function startForOrNone(
    ctx: Pick<RowContext, "session" | "beneath" | "layers" | "fresh">,
    descriptor: ChannelDescriptor,
): ChannelValue | undefined {
    const beneath = ctx.beneath(descriptor.channel).value;
    // A channel graphty-element starts elsewhere (an animation speed of 1) does not start from a beneath that
    // draws nothing: its default, its off value or what the element draws with nothing set.
    const blank =
        descriptor.start !== undefined &&
        [descriptor.default, descriptor.off, ctx.session.styles.defaultValue(descriptor.channel)].includes(
            beneath as ChannelValue,
        );
    if (beneath !== undefined && !blank) {
        if (descriptor.accepts === "color") {
            const hex = hexOf(beneath);
            if (hex !== null) {
                return hex;
            }
        } else if (typeof beneath === "number" || typeof beneath === "string" || typeof beneath === "boolean") {
            return beneath;
        }
    }
    const selector = ctx.layers[0]?.selector ?? ctx.fresh?.selector;
    return startingValueOrNone(descriptor, ctx.session, selector);
}

/**
 * The values graphty-element says a style editor writes beside a channel when it adds it, beyond its needs
 * (`startsWith`: a plate behind the node starts as a card), for the partners the row does not set.
 * @param ctx - the row.
 * @param channel - the channel added.
 * @returns the partners' values.
 */
export function startsWithFor(
    ctx: Pick<RowContext, "many" | "layers">,
    channel: Channel,
): Partial<Record<Channel, ChannelValue>> {
    return Object.fromEntries(
        (channelDescriptor(channel)?.startsWith ?? [])
            .filter((partner) => lineIn(ctx, partner.channel) === undefined)
            .map((partner) => [partner.channel, partner.value]),
    );
}

/**
 * The values graphty-element says a channel needs written beside it to draw (`needs`, else its part's),
 * for the partners the row does not set and the layers beneath draw nothing for (an element default is
 * not a layer beneath: a border's default color draws nothing without a width). Nothing for a value that
 * switches the channel off.
 * @param ctx - the row.
 * @param channel - the channel written.
 * @param value - the value written, when a plain one.
 * @returns the partners' values.
 */
export function needsFor(
    ctx: Pick<RowContext, "session" | "beneath" | "layers" | "many">,
    channel: Channel,
    value?: unknown,
): Partial<Record<Channel, ChannelValue>> {
    const descriptor = channelDescriptor(channel);
    if (descriptor === undefined || value === false || value === "none" || value === descriptor.off) {
        return {};
    }
    const head = descriptor.modifies === undefined ? undefined : channelDescriptor(descriptor.modifies);
    const needs = descriptor.needs ?? head?.needs ?? [];
    // A data spec the row sets fills its fixed lists (a chart's colors): those need no value of their own, and
    // graphty-element refuses one beside the spec.
    const filled = new Set(
        (Object.keys(DATA_FIXED_CHANNELS) as DataChannel[])
            .filter((data) => lineIn(ctx, data) !== undefined)
            .flatMap((data) => DATA_FIXED_CHANNELS[data]),
    );
    return Object.fromEntries(
        needs
            .filter((need) => need.channel !== channel && lineIn(ctx, need.channel) === undefined)
            .filter((need) => !filled.has(need.channel))
            .filter((need) => {
                const partner = channelDescriptor(need.channel);
                const beneath = ctx.beneath(need.channel).value;
                // A width or an opacity draws above 0; a color draws unless it is the off value; any other
                // partner (a line style, a mesh detail) draws for this channel only at the value it needs.
                if (typeof need.value === "number") {
                    return !(typeof beneath === "number" && beneath > 0);
                }
                if (partner?.accepts === "color") {
                    return (
                        typeof beneath !== "string" || beneath === "" || beneath === "none" || beneath === partner.off
                    );
                }
                return String(beneath) !== String(need.value);
            })
            .map((need) => [need.channel, need.value]),
    );
}

/**
 * The row a write lands on when the reader has chosen none: the lowest row of the tree that selects
 * every element, whatever it is called and whoever made it.
 * @param session - the element's session.
 * @returns its id, or undefined when no row does.
 */
export function wholeGraphRow(session: GraphSession): string | undefined {
    const tree = session.styles.tree();
    return session.styles
        .list()
        .filter((layer) => layer.selector.match === "everything")
        .map((layer) => layer.row ?? layer.id)
        .find((id) => findTreeRow(tree, id) !== undefined);
}

/**
 * The layer the reader has selected: the style tree row last opened while the tree still holds it,
 * else the row that paints every element (`wholeGraphRow`).
 * @param session - the element's session.
 * @param styleRow - the row last opened, if any.
 * @returns its id, or undefined when neither exists.
 */
export function selectedLayerRow(session: GraphSession, styleRow: string | null): string | undefined {
    return styleRow !== null && findTreeRow(session.styles.tree(), styleRow) !== undefined
        ? styleRow
        : wholeGraphRow(session);
}

/**
 * The palettes a set of layers or groups can be told apart by: the categorical ones.
 * @param session - the element's session.
 * @returns the palettes.
 */
export function groupPalettes(session: GraphSession): ReturnType<GraphSession["catalog"]["palettes"]> {
    // Two-color highlight palettes name one value against the rest, never a set of groups.
    return session.catalog.palettes().filter((p) => p.kind === "categorical" && p.colors.length > 2);
}

/**
 * A painted value as it is written back as a plain value: a color's hex, a number or words.
 * @param paint - what the element paints.
 * @returns the value, or undefined when it paints nothing.
 */
function plainOf(paint: unknown): ChannelValue | undefined {
    if (typeof paint === "number" || typeof paint === "string") {
        return paint;
    }
    return hexOf(paint)?.toUpperCase();
}

/** What a binding across layers reads: a binding without a path, its `map` keyed by layer id. */
export type LayerBinding = Parameters<GraphSession["styles"]["sequence"]>[0];

/** One layer's values: the property's, and the overflow's second cue's when it steps one. */
export type LayerValues = Readonly<Partial<Record<ChannelDescriptor["channel"], ChannelValue>>>;

/**
 * A layer's paints as plain values, by channel.
 * @param paints - what a binding paints it, by channel.
 * @returns the plain values.
 */
function plainValues(paints: Readonly<Partial<Record<ChannelDescriptor["channel"], unknown>>>): LayerValues {
    return Object.fromEntries(
        Object.entries(paints).flatMap(([channel, paint]) => {
            const value = plainOf(paint);
            return value === undefined ? [] : [[channel, value]];
        }),
    );
}

/**
 * The plain values a binding across layers gives each layer, read from graphty-element's
 * `styles.layerGroups` (a layer's own map entry included): what closing the popover writes. Past
 * the given layers ("Also set those" goes on after them), the sequence continues without the map.
 * @param session - the element's session
 * @param binding - the binding
 * @param channel - the property
 * @param layers - the layers, top first
 * @param count - how many values, at least as many as the layers
 * @returns one entry per item, or null when the element refuses the binding
 */
export function layerValues(
    session: GraphSession,
    binding: LayerBinding,
    channel: ChannelDescriptor["channel"],
    layers: readonly LayerId[],
    count: number,
): LayerValues[] | null {
    try {
        const paints = new Map(
            session.styles.layerGroups(layers, binding, { channel }).map((g) => [g.value, g.paints]),
        );
        const first = layers.map((id) => plainValues(paints.get(id) ?? {}));
        if (count <= first.length) {
            return first.slice(0, count);
        }
        const { map: _map, ...rest } = binding;
        const seq = session.styles.sequence(rest, { channel, count });
        return [
            ...first,
            ...seq.values.slice(first.length).map((paint, at) =>
                plainValues({
                    [channel]: paint,
                    ...(seq.cue === null ? {} : { [seq.cue.channel]: seq.cue.values[first.length + at] }),
                }),
            ),
        ];
    } catch (error) {
        logUnexpected("styles.layerGroups", error);
        return null;
    }
}

/**
 * The shape list with the shapes graphty-element keeps apart past a palette first (its
 * "repeat colors, change shape" overflow), then the rest in the channel's order.
 * @param descriptor - the node shape channel.
 * @returns every shape, most distinct first.
 */
function shapesApartFirst(descriptor: ChannelDescriptor): string[] {
    const first: readonly string[] = OVERFLOW_SHAPES;
    return [...first, ...(descriptor.values ?? []).filter((shape) => !first.includes(shape))];
}

/**
 * The binding Vary by Layer starts from: the first group palette with a color for each layer, every
 * layer its own color, for a color, the shapes kept apart first for a shape, the app's range for a number.
 * @param session - the element's session.
 * @param descriptor - the property.
 * @param count - how many layers it varies across.
 * @returns the binding.
 */
function startingBinding(session: GraphSession, descriptor: ChannelDescriptor, count: number): LayerBinding {
    const isColor = descriptor.accepts === "color";
    // The first group palette with a color for every layer, so ten layers never draw three
    // near-identical colors past an eight-color palette's end; the first when none has room.
    const palettes = groupPalettes(session);
    const palette = isColor ? (palettes.find((p) => p.colors.length >= count) ?? palettes.at(0))?.id : undefined;
    const { range } = appRange(descriptor.channel);
    return {
        ...(palette === undefined ? {} : { palette }),
        ...(isColor ? { overflow: "extend" as const } : {}),
        ...(descriptor.channel === "node.shape" ? { choices: shapesApartFirst(descriptor) } : {}),
        ...(range === undefined ? {} : { range: [range[0], range[1]] }),
    };
}

/**
 * The binding Vary by Layer opens on: each layer's value now as its own entry (the map keyed by
 * layer id), over the starting binding.
 * @param session - the element's session.
 * @param descriptor - the property.
 * @param prefill - each layer's value now; none to start from the palette.
 * @param count - how many layers it varies across; by default, how many the prefill names.
 * @returns the binding.
 */
export function layersBinding(
    session: GraphSession,
    descriptor: ChannelDescriptor,
    prefill?: readonly { readonly id: LayerId; readonly value: ChannelValue }[],
    count = prefill?.length ?? 0,
): LayerBinding {
    const binding = startingBinding(session, descriptor, count);
    if (prefill === undefined) {
        return binding;
    }
    // Each layer's own value is its row's entry: nothing is kept between openings.
    const map = Object.fromEntries(prefill.map((each) => [each.id, each.value]));
    return { ...binding, map: map as LayerBinding["map"] };
}

/** The binding the popover holds while it is open: by Layer, or by a value of the data. */
export type Held =
    | { readonly kind: "layers"; readonly binding: LayerBinding }
    | { readonly kind: "data"; readonly binding: DataBinding };

/** Each layer's value when the popover opened by Layer. */
export type Prefill = readonly { readonly id: LayerId; readonly value: ChannelValue }[];

/**
 * An open popover, kept in the workspace store so a reload opens it again as the reader left it.
 */
export interface KeptBulk {
    /** The binding it holds. */
    readonly held: Held;
    /** By Layer: each layer's value when it opened, since each change is written at once. */
    readonly opened?: Prefill;
    /** The reader changed something in it: closing it writes, never cancels. */
    readonly changed?: true;
}

/**
 * What the popover holds when it opens.
 * @param session - the element's session
 * @param descriptor - the property
 * @param count - how many layers a write reaches
 * @param pick - what it reads: Layer, or a value of the data
 * @param prefill - by Layer: each layer's value now
 * @returns the binding, or null when the value cannot be read
 */
export function bulkHeld(
    session: GraphSession,
    descriptor: ChannelDescriptor,
    count: number,
    pick: DataChoice | "layer",
    prefill: Prefill | undefined,
): Held | null {
    if (pick === "layer") {
        return { kind: "layers", binding: layersBinding(session, descriptor, prefill, count) };
    }
    const proposal = propose(session, pick, descriptor.channel);
    return proposal.ok ? { kind: "data", binding: proposal.binding } : null;
}

/**
 * The popover as it opens: what it reads first, held on each layer's value now.
 * @param session - the element's session
 * @param descriptor - the property
 * @param count - how many layers a write reaches
 * @param start - what it reads first: Layer, or a value of the data
 * @param prefill - by Layer: each layer's value now
 * @returns what to keep, or undefined when the value cannot be read
 */
export function bulkOpened(
    session: GraphSession,
    descriptor: ChannelDescriptor,
    count: number,
    start: DataChoice | "layer",
    prefill: Prefill | undefined,
): KeptBulk | undefined {
    const held = bulkHeld(session, descriptor, count, start, prefill);
    if (held === null) {
        return undefined;
    }
    return start === "layer" && prefill !== undefined ? { held, opened: prefill } : { held };
}
