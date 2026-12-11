import {
    ComboInput,
    CompactColorInput,
    ControlGroup,
    PanelField,
    Popout,
    PopoutButton,
    VariablePill,
} from "@graphty/compact-mantine";
import { type ChannelDescriptor, channelsFor } from "@graphty/graphty-element/catalog";
import type { Channel, ChannelValue, LayerId } from "@graphty/graphty-element/schema";
import type { GraphSession, HistoryStepId, Layer, LayerGroup, LegendBlock } from "@graphty/graphty-element/session";
import { ActionIcon, Button, Tooltip, VisuallyHidden } from "@mantine/core";
import React, { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { factSentence, paintWords, swatchName } from "../canvas/legendWords";
import { focusIsLost } from "../frame/focus";
import { GLYPHS } from "../glyphs";
import { count } from "../inspector/words";
import { useKeptEntry } from "../state/useKeptEntry";
import { useWorkspace, useWorkspaceState } from "../state/WorkspaceContext";
import { BindingPopover } from "./BindingPopover";
import { BulkBinding, type LayerSequence } from "./BulkBinding";
import { useChangeSource } from "./changeSource";
import { DraftScope, linkBulkKey, RowScope } from "./draftScope";
import { FieldHint } from "./fieldHint";
import { useAssetLine } from "./ModelField";
import type { ValueSection } from "./parts/ValueListbox";
import {
    bulkOpened,
    type DataBinding,
    type DataChoice,
    type KeptBulk,
    layersBinding,
    layerWord,
    type Line,
    lineIn,
    type LiteralWrite,
    needsFor,
    type NewLayer,
    partlySet,
    propose,
    readsNothing,
    removeLine,
    sourceName,
    startForOrNone,
    startingValue,
    type Target,
    type TemplateWrite,
    writeIn,
} from "./row";
import { ScrubSlots } from "./scrubSlots";
import {
    focusLineNext,
    focusSectionNext,
    lineTarget,
    listOpensNext,
    openListNext,
    useFocusOnRemoval,
} from "./useFocusLine";
import { useTypedWords } from "./useTypedWords";
import { LinkedControl } from "./v2/DataLink";
import { ModelNameField, ValueField } from "./ValueField";
import { ValuePicker } from "./ValuePicker";
import {
    bindingTitle,
    bindLabel,
    channelWord,
    colorName,
    colorPalettes,
    COMBINE_WORDS,
    type EncodeKey,
    enumWords,
    failureWords,
    fieldName,
    firstValueWords,
    hexOf,
    hiddenByWords,
    isPercent,
    LAYER_TOKEN,
    listWords,
    paletteWord,
    SCALE_WORDS,
    scrubLetter,
    takesBinding,
    valueWords,
} from "./words";

/** The width of a field's pop-outs (the vary list, a binding, a row's settings): 240 px at every window size. */
const POPOUT_WIDTH = 240;

/** Style panel v2's link dialog: two choices to a line (design "Input rules"). */
const LINK_DIALOG_WIDTH = 312;

/** The first choice of a vary list that keeps the field's own value. */

/**
 * What the layers beneath a row paint for one channel, when they paint one plain value on all of
 * its elements. Never shown: "+" starts a property from it.
 */
export interface BeneathValue {
    readonly value?: unknown;
    /** The layers beneath paint different values on the row's elements (no one `value`). */
    readonly mixed?: true;
}

/** Everything a field of one row needs: the row, where it writes, and what lies beneath it. */
export interface RowContext {
    readonly session: GraphSession;
    /** The row's layers. */
    readonly row: readonly LayerId[];
    /** Nodes or edges. */
    readonly side: Target;
    /** The row's layers on this side, bottom first. */
    readonly layers: readonly Layer[];
    /** The layer the row's first edit adds, when the row adds one. */
    readonly fresh?: NewLayer;
    /** What the layers beneath the row paint for a channel, for "+" to start from. */
    readonly beneath: (channel: Channel) => BeneathValue;
    /** The colors the document already uses, offered in the color picker. */
    readonly documentColors: readonly string[];
    /** Several rows edited together: what they share, and writes that reach every one of them. */
    readonly many?: ManyRows;
    /** Which of the row's fields its own shader hides, by the shader's name, where the row is a tree row. */
    readonly hiddenBy?: (channel: Channel) => string | undefined;
    /** The layer outside the row drawn instead of a field on every one of the row's elements, by its name. */
    readonly paintedOverBy?: (channel: Channel) => string | undefined;
    /** `"listbox"`: a choice property picks from a named, searchable list with the graph's values first. */
    readonly pickers?: "listbox";
    /** A long value list's sections, so its picker shows one at a time (Style panel v2 only). */
    readonly listSections?: (channel: Channel) => readonly ValueSection[] | undefined;
    /** Style panel v2: a value bound to data is its column's name alone, its range only in its tooltip (#8739). */
    readonly namesOnly?: boolean;
    /** Style panel v2: a write brings the values graphty-element says it needs to draw (`needsFor`). */
    readonly withNeeds?: boolean;
}

/** Several rows edited as one: each write reaches every row, one undo step. */
export interface ManyRows {
    /** The line every row writes alike, or undefined when none writes it or they differ. */
    readonly line: (channel: Channel) => Line | undefined;
    /** How many of the rows write the channel. */
    readonly count: (channel: Channel) => number;
    /** How many rows are edited together. */
    readonly of: number;
    /** Writes one value or binding to every row; `after` merges it into that undo step. */
    readonly write: (
        channel: EncodeKey,
        write: LiteralWrite | { readonly binding: DataBinding } | TemplateWrite,
        after?: HistoryStepId,
    ) => Promise<unknown>;
    /** Takes the channels off every row, one undo step. */
    readonly clear: (channel: Channel, ...more: Channel[]) => Promise<unknown>;
    /**
     * Which rows set the channel, which do not, how many values they set it to, and the locked
     * rows an edit leaves alone.
     */
    readonly breakdown?: (channel: Channel) => Breakdown;
    /**
     * The plain values the layers a write reaches hold, one per layer in list order (top first),
     * when they hold different plain values; undefined when they share one or one holds a binding.
     */
    readonly plain?: (channel: Channel) => readonly LayerValue[] | undefined;
    /** Copies a binding into each layer a write reaches, as its own rule; `after` merges it into that undo step. */
    readonly vary?: (channel: Channel, binding: DataBinding, after?: HistoryStepId) => Promise<unknown>;
    /**
     * The layers Vary by Layer gives a value each, in list order (top first): of those a write
     * reaches, one layer per row, with the row's name.
     */
    readonly inOrder?: (channel: EncodeKey) => readonly { readonly id: LayerId; readonly name: string }[];
    /** Writes each layer of `inOrder` its own plain values, met with the layers beneath by `combine`, as one undo step. */
    readonly writeEach?: (
        channel: Channel,
        sequence: LayerSequence,
        combine?: DataBinding["combine"],
        after?: HistoryStepId,
    ) => Promise<unknown>;
    /** What the last write of the channel did, while it is the last write. */
    readonly receipt?: (channel: Channel) => BulkReceipt | undefined;
    /** Writes the last write again to the rows it left unset. */
    readonly alsoSet?: (channel: Channel) => Promise<unknown>;
    /** Puts the receipt away. */
    readonly dismiss?: () => void;
}

/** One layer's own plain value for a channel, with its row's name. */
interface LayerValue {
    readonly id: LayerId;
    readonly name: string;
    readonly value: ChannelValue;
}

/** Who sets a channel among several rows edited together. */
interface Breakdown {
    readonly set: readonly string[];
    readonly unset: readonly string[];
    readonly values: number;
    readonly locked: readonly string[];
}

/** What a write to several rows did: shown under the field it came from. */
export interface BulkReceipt {
    /** How many layers it changed. */
    readonly changed: number;
    /** The rows it left unset because they did not set the property, by name. */
    readonly unset: readonly string[];
    /** How many locked layers it skipped. */
    readonly locked: number;
    /** Of the rows left unset, those that reach every element: setting them paints over everything. */
    readonly everything?: readonly string[];
}

/**
 * The words under a Mixed field: "3 layers set fill, to 3 values; not set: Top 10 labels".
 * @param name - the property's name.
 * @param breakdown - who sets it.
 * @param breakdown.set - the rows that set it.
 * @param breakdown.unset - the rows that do not.
 * @param breakdown.values - how many values they set.
 * @param breakdown.locked - the locked rows an edit leaves alone.
 * @param spread - the field shows each layer's value: only the rows it leaves out are named.
 * @returns the words.
 */
function breakdownWords(name: string, { set, unset, values, locked }: Breakdown, spread: boolean): string {
    const plural = (n: number, noun: string): string => `${String(n)} ${noun}${n === 1 ? "" : "s"}`;
    const verb = set.length === 1 ? "sets" : "set";
    const toValues = values > 1 ? `, to ${plural(values, "value")}` : "";
    const setWords = `${plural(set.length, "layer")} ${verb} ${name.toLowerCase()}${toValues}`;
    const words = [
        ...(spread ? [] : [setWords]),
        ...(unset.length === 0 ? [] : [`not set: ${namesWords(unset)}`]),
        ...(locked.length === 0 ? [] : [`locked, left alone: ${namesWords(locked)}`]),
    ].join("; ");
    // Under the spread values the line starts with what was a later clause: "Not set: Labels".
    return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Some row names, the first three and how many more.
 * @param names - the names.
 * @returns the words.
 */
function namesWords(names: readonly string[]): string {
    return names.length <= 3
        ? listWords(names)
        : `${names.slice(0, 3).join(", ")} and ${String(names.length - 3)} more`;
}

/**
 * The receipt under a field after a write to several rows: "Fill: 5 changed, 1 left unset, 1
 * locked skipped", with "Also set those 1" and Undo.
 * @param props - Component props
 * @param props.ctx - the rows
 * @param props.channel - the channel written
 * @param props.name - the property's name
 * @param props.receipt - what the write did
 * @returns The receipt
 */
function Receipt({
    ctx,
    channel,
    name,
    receipt,
}: Readonly<{ ctx: RowContext; channel: Channel; name: string; receipt: BulkReceipt }>): React.JSX.Element {
    const { store } = useWorkspace();
    const words = [
        `${String(receipt.changed)} changed`,
        ...(receipt.unset.length === 0 ? [] : [`${String(receipt.unset.length)} left unset`]),
        ...(receipt.locked === 0 ? [] : [`${String(receipt.locked)} locked skipped`]),
    ].join(", ");
    const everything = receipt.everything ?? [];
    const coverVerb = everything.length === 1 ? "covers" : "cover";
    const sideWord = ctx.side === "node" ? "node" : "edge";
    const covers =
        everything.length === 0
            ? null
            : `${namesWords(everything)} ${coverVerb} every ${sideWord}: setting ${name.toLowerCase()} there paints over all the others`;
    // Each write's receipt is spoken once by the status line already on the page, its words only:
    // the receipt arrives with them, and its buttons are not part of the sentence.
    const spoken = covers === null ? `${name}: ${words}` : `${name}: ${words}. ${covers}`;
    useEffect(() => {
        // Once per write: a new receipt is a new write, even with the same words.
        store.set({ announcement: spoken });
    }, [receipt, spoken, store]);
    return (
        <div className="ws-bulk-receipt" data-receipt={channel}>
            {receipt.unset.length > 0 && (
                <Button
                    size="compact-xs"
                    variant="subtle"
                    title={`Set ${name.toLowerCase()} on ${namesWords(receipt.unset)} too`}
                    onClick={() => {
                        void ctx.many?.alsoSet?.(channel);
                    }}
                >
                    {`Also set those ${String(receipt.unset.length)}`}
                </Button>
            )}
            {/* What the write did is in Undo's tooltip, never a line in the sidebar (#8739). */}
            <Tooltip label={spoken}>
                <Button
                    size="compact-xs"
                    variant="subtle"
                    // Named for its edit, so it is not a second plain "Undo" beside the top bar's.
                    aria-label={`Undo the ${name.toLowerCase()} change`}
                    onClick={() => {
                        ctx.many?.dismiss?.();
                        store.set({ announcement: `Undid changing ${name.toLowerCase()}` });
                        void ctx.session.undo();
                    }}
                >
                    Undo
                </Button>
            </Tooltip>
        </div>
    );
}

/**
 * A change's words with how many elements the written layer paints with it: "Node color now
 * orange, on 77 nodes". The words alone when the write named no layer.
 * @param session - the element's session.
 * @param id - what the write resolved to: the layer written, for one row.
 * @param channel - the channel written.
 * @param side - nodes or edges.
 * @param words - the change.
 * @returns the words.
 */
function reachWords(session: GraphSession, id: unknown, channel: Channel, side: Target, words: string): string {
    if (typeof id !== "string") {
        return words;
    }
    const counts = session.styles.counts(id);
    return `${words}, on ${count(counts.painted[channel] ?? counts.matched, side)}`;
}

/** What a field's caption says when the element draws nothing for the value it sets, by the element's code. */
const UNDRAWN_WORDS: Readonly<Partial<Record<string, string>>> = { "edge.lift-needs-flat-layout": "Flat in this view" };

/**
 * The element's code for why a channel a layer sets draws nothing, among the ones a field words.
 * @param session - the element's session.
 * @param layer - the layer.
 * @param channel - the channel.
 * @returns the code, or undefined when it draws.
 */
function undrawnCode(session: GraphSession, layer: LayerId, channel: Channel): string | undefined {
    if (channel !== "edge.lift") {
        return undefined;
    }
    return session.styles.counts(layer).undrawn.find((fact) => UNDRAWN_WORDS[fact.code] !== undefined)?.code;
}

/**
 * The control of a line keyboard focus is on, or on its way to: a Tab out of a box that writes
 * moves focus on as the write redraws the line, so the control it was going to can leave the page
 * before focus lands on it. Module state, so the line's copy in a tab drawn anew (a selection's
 * first value makes its layer) takes it up.
 */
let kept: { readonly element: HTMLElement; readonly line: string; readonly label: string | null } | null = null;

/**
 * Forgets the kept control once focus lands outside its line (a pop-over's field, a menu, another project's
 * tab): a control kept as it left the page with no next focus (a pop-over's settings button as its tab closed)
 * would otherwise pull focus back to its line the next time focus falls to the page, out of whatever the reader
 * is typing in (E495: a pop-over field tabbed past jumped to the sidebar's first line).
 * @param event - the focus that arrived.
 */
function forgetKept(event: FocusEvent): void {
    const line = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-line]") : null;
    if (kept !== null && line?.dataset.line !== kept.line) {
        kept = null;
    }
}
if (typeof document !== "undefined") {
    document.addEventListener("focusin", forgetKept, true);
}

/** What can take keyboard focus inside a line. */
const LINE_CONTROL = "button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex='-1'])";

/**
 * Keeps keyboard focus in a line whose controls are drawn anew in place: the first value of a line
 * "+" added turns its waiting field into the set one, an Undo puts a binding's pill back where a
 * color box was, a Tab out of a box writes and the line is redrawn under the control it moved to.
 * The control focus was on (or going to) leaves the page, so focus would fall to the page and then
 * to whatever had it before (the section's "+", the Style tab); it goes to the same control in the
 * line's new drawing instead: the control of the same name, else the line's field.
 * @param box - the line.
 */
function useFocusKept(box: React.RefObject<HTMLElement | null>): void {
    useEffect(() => {
        const node = box.current;
        if (node === null) {
            return undefined;
        }
        const keep = (element: EventTarget | null): void => {
            if (element instanceof HTMLElement) {
                kept = { element, line: node.dataset.line ?? "", label: element.getAttribute("aria-label") };
            }
        };
        const onIn = (event: FocusEvent): void => {
            keep(event.target);
        };
        const onOut = (event: FocusEvent): void => {
            const to = event.relatedTarget;
            if (to instanceof HTMLElement && node.contains(to)) {
                // On its way to another control of the line: that is the one to keep.
                keep(to);
            } else if (to instanceof Node) {
                kept = null;
            }
            // No next focus: the control is leaving the page, so the line takes focus back.
        };
        // A press anywhere puts focus where the reader pressed: a control kept from before is no
        // longer on its way anywhere, and must not take focus from a tab the press opens (a press
        // on a tab draws its panel before the browser focuses the tab, #8927).
        const onPress = (): void => {
            kept = null;
        };
        node.addEventListener("focusin", onIn);
        node.addEventListener("focusout", onOut);
        node.ownerDocument.addEventListener("pointerdown", onPress, true);
        return () => {
            node.removeEventListener("focusin", onIn);
            node.removeEventListener("focusout", onOut);
            node.ownerDocument.removeEventListener("pointerdown", onPress, true);
        };
    }, [box]);
    // No dependency list: the control is drawn anew on whatever render the element's change causes.
    useLayoutEffect(() => {
        const node = box.current;
        const was = kept;
        if (node === null || was === null || was.line !== node.dataset.line || was.element.isConnected) {
            return;
        }
        if (!focusIsLost()) {
            return;
        }
        const same = [...node.querySelectorAll<HTMLElement>(LINE_CONTROL)].find(
            (control) => was.label !== null && control.getAttribute("aria-label") === was.label,
        );
        (same ?? lineTarget(node))?.focus();
    });
}

/** Props for Field. */
interface FieldProps {
    /** The row the field belongs to. */
    readonly ctx: RowContext;
    /** The property. */
    readonly descriptor: ChannelDescriptor;
    /** The name drawn in the label column, when not the property's own ("Color" in an effect's pop-out). */
    readonly word?: string;
    /**
     * The property was just added with "+" and the row (or none of several rows) sets it yet. The
     * field shows what its elements draw now and writes once a value is picked.
     */
    readonly pending?: boolean;
    /** Takes a property added with "+" away again before any row sets it. */
    readonly onCancel?: () => void;
    /** A style's own "+", beside its name, that adds the style's settings under its row. */
    readonly settings?: React.ReactNode;
    /** The property is a setting drawn under its style's row, indented under it. */
    readonly setting?: boolean;
    /**
     * A thing's row in Style panel v2: the field is the thing's main control, its first trailing
     * slot holds `slot` (the thing's settings button) in place of the vary glyph, and its minus
     * removes the whole thing. `name` is drawn in the label column; null draws none, the control
     * spanning it.
     */
    readonly thing?: {
        readonly name: string | null;
        readonly slot: React.ReactNode;
        readonly removeLabel: string;
        readonly onRemove: () => void;
        /** What the control takes, as its tooltip ("Character or icon" for a Glyph). */
        readonly hint?: string;
    };
    /**
     * Drawn as an unset line of Style panel v2: the layer does not set it, so it has no minus and
     * no vary glyph, and is not marked set; its first value sets it.
     */
    readonly unsetLine?: boolean;
}

/** The workspace store. */
type Store = ReturnType<typeof useWorkspace>["store"];

/** A write from a property row: a value, or a binding. */
type FieldWrite = LiteralWrite | { binding: DataBinding };

/** Several rows that do not all set a property alike. */
type Partly = ReturnType<typeof partlySet>;

/** Several layers each on its own plain value. */
type Spread = readonly LayerValue[] | undefined;

/** What a property row reads of its rows. */
interface FieldLines {
    /** The row's own line. */
    readonly own: Line | undefined;
    /** Several rows that set it differently. */
    readonly partly: Partly;
    /** Several layers holding different plain values: each one's value, and a click edits them. */
    readonly spread: Spread;
}

/**
 * What a property row reads of its rows.
 * @param ctx - the row.
 * @param channel - the property's channel.
 * @param pending - whether it was just added with "+".
 * @returns its own line, how many rows set it, and each layer's plain value.
 */
function fieldLines(ctx: RowContext, channel: Channel, pending: boolean): FieldLines {
    const own = lineIn(ctx, channel);
    if (own !== undefined) {
        return { own, partly: undefined, spread: undefined };
    }
    return { own, partly: partlySet(ctx, channel), spread: pending ? undefined : ctx.many?.plain?.(channel) };
}

/**
 * Says a refused write.
 * @param store - the workspace store.
 * @param channel - the property's channel.
 * @returns the handler.
 */
function failureOf(store: Store, channel: Channel): (error: unknown) => void {
    return (error) => {
        store.set({ notice: { message: failureWords(channelWord(channel), "changed", error), error: true } });
    };
}

/**
 * A row's write. A change to one layer is said once it is written, with how many it reaches: "Node
 * color now orange, on 77 nodes". Several layers: the receipt says it.
 * @param ctx - the row.
 * @param channel - the property's channel.
 * @param store - the workspace store.
 * @returns the write, with the words that say it.
 */
function fieldWrite(ctx: RowContext, channel: Channel, store: Store): (next: FieldWrite, words?: string) => void {
    const fail = failureOf(store, channel);
    return (next, words) => {
        const needs =
            ctx.withNeeds === true ? needsFor(ctx, channel, "value" in next ? next.value : undefined) : undefined;
        writeIn(ctx, channel, next, needs)
            .then(async (id) => {
                if (words !== undefined && ctx.many === undefined) {
                    // Said once the change is on the screen: counting it and re-rendering for the
                    // words would otherwise hold back the frame that draws it.
                    await ctx.session.afterFrame();
                    store.set({ announcement: reachWords(ctx.session, id, channel, ctx.side, words) });
                }
            })
            .catch(fail);
    };
}

/**
 * Writes from the binding popover of several layers: each change as it is made, merged into the
 * first one's undo step; the last, when the popover closes, ends the step. Then focus goes to the
 * receipt's first action, where the next step is: the field's own tooltip would cover the receipt.
 * Closed by Escape, or with no receipt, to the field's pill that opened the popover, never to the
 * page.
 * @param session - the element's session.
 * @param box - the row.
 * @param fail - says a refused write.
 * @param onLast - told when the last write is made.
 * @returns the write, and the flag the popover's Escape sets.
 */
function useBulkWrites(
    session: GraphSession,
    box: React.RefObject<HTMLDivElement | null>,
    fail: (error: unknown) => void,
    onLast: () => void,
): {
    readonly escapedBulk: React.RefObject<boolean>;
    readonly bulkWrite: (
        run: (after: HistoryStepId | undefined) => Promise<unknown> | undefined,
        last: boolean,
    ) => void;
} {
    // Its writes, one at a time, as one undo step: each change shows on the drawing as it is made.
    const bulkStep = useRef<HistoryStepId | undefined>(undefined);
    // The several-layer popover was closed by Escape: focus goes back to the pill.
    const escapedBulk = useRef(false);
    const bulkChain = useRef<Promise<unknown>>(Promise.resolve());
    const afterBulk = (done: Promise<unknown>): void => {
        const toPill = escapedBulk.current;
        escapedBulk.current = false;
        done.then(() => {
            requestAnimationFrame(() => {
                const row = box.current;
                const receipt = toPill ? null : row?.querySelector<HTMLElement>("[data-receipt] button");
                (receipt ?? row?.querySelector<HTMLElement>(".ws-varied button"))?.focus();
            });
        }).catch(fail);
    };
    const bulkWrite = (
        run: (after: HistoryStepId | undefined) => Promise<unknown> | undefined,
        last: boolean,
    ): void => {
        const done = bulkChain.current.then(async () => {
            const at = session.history.position;
            await run(bulkStep.current);
            if (bulkStep.current === undefined && session.history.position !== at) {
                bulkStep.current = session.history.steps[session.history.position - 1]?.id;
            }
            if (last) {
                bulkStep.current = undefined;
            }
        });
        bulkChain.current = done.catch(fail);
        if (last) {
            onLast();
            afterBulk(done);
        }
    };
    return { escapedBulk, bulkWrite };
}

/** What removing a property from a row needs. */
interface RemoveField {
    readonly ctx: RowContext;
    readonly channel: Channel;
    readonly name: string;
    readonly lines: FieldLines;
    readonly box: React.RefObject<HTMLDivElement | null>;
    readonly store: Store;
    readonly onCancel: (() => void) | undefined;
}

/**
 * Removes a property from a row, so the layers beneath show through.
 * @param remove - what it needs.
 */
function removeField(remove: RemoveField): void {
    const { ctx, channel, name, lines, box, store, onCancel } = remove;
    const { session } = ctx;
    const { own, partly } = lines;
    const fail = failureOf(store, channel);
    // A style goes with its settings (graphty-element's `modifies`): no setting stays behind
    // meaning nothing.
    const settings = channelsFor(ctx.side).flatMap((d) => (d.modifies === channel ? [d.channel] : []));
    store.set({ announcement: `${name} removed` });
    // Focus goes to the section's "+", never onto the line that slides up into this one's place.
    if (box.current?.contains(document.activeElement) === true) {
        focusSectionNext(session, box.current, channel);
    }
    // A property "+" added is no longer waiting, set or not.
    onCancel?.();
    const { many } = ctx;
    if (many !== undefined && (own !== undefined || partly !== undefined)) {
        const held = settings.filter((each) => many.count(each) > 0);
        held.reduce((done, each) => done.then(() => many.clear(each)), many.clear(channel)).catch(fail);
        return;
    }
    // Added with "+" and set on no row yet: nothing to write.
    if (own === undefined) {
        return;
    }
    // One step, named so Undo reads "Undid removing node size from Key people".
    session
        .transaction(
            `removing ${name.toLowerCase()} from ${layerWord(session, own.layer.id) ?? "the default"}`,
            async (tx) => {
                const layer = tx.styles.get(own.layer.id);
                if (layer !== undefined) {
                    const held = settings.filter(
                        (each) => layer.set?.[each] !== undefined || layer.encode?.[each] !== undefined,
                    );
                    await removeLine(tx, layer, channel, ...held);
                }
            },
        )
        .catch(fail);
}

/** What the keyboard's remove on a property row needs. */
interface FieldKeys {
    /** Whether the property can vary by a value, which "=" opens. */
    readonly varies: boolean;
    readonly descriptor: ChannelDescriptor;
    /** Just added with "+", and set on no row yet. */
    readonly unset: boolean;
    readonly openVary: () => void;
    readonly cancel: () => void;
    readonly remove: () => void;
}

/**
 * The keyboard's remove: empty a typed field and press Enter, or Delete / Backspace on a closed
 * select or a color chit. "=" opens the value picker; Escape before any value is picked takes back
 * the line "+" added, and Enter on it with nothing typed leaves it waiting.
 * @param event - the key.
 * @param keys - what the keys do.
 */
function fieldKeyDown(event: React.KeyboardEvent<HTMLDivElement>, keys: FieldKeys): void {
    const target = event.target as HTMLElement;
    // A key from a popover the row opened (its settings) reaches here through React's portal: it
    // is that popover's line's, never this row's.
    if (!event.currentTarget.contains(target) || target.closest(".ws-field-control") === null) {
        return;
    }
    const input = target instanceof HTMLInputElement ? target : undefined;
    let act: (() => void) | undefined;
    if (event.key === "=" && keys.varies && keys.descriptor.accepts !== "text" && input !== undefined) {
        act = keys.openVary;
    } else if (event.key === "Escape" && keys.unset && target.getAttribute("aria-expanded") !== "true") {
        act = keys.cancel;
    } else if (!(keys.unset && event.key === "Enter") && removesField(event.key, input, target)) {
        // A line still waiting for its first value stays waiting on Enter: Escape takes it back.
        act = keys.remove;
    }
    if (act !== undefined) {
        event.preventDefault();
        event.stopPropagation();
        act();
    }
}

/**
 * Whether a key removes the property: Enter in an emptied typed field, or Delete / Backspace on a
 * closed select or a color chit.
 * @param key - the key.
 * @param input - the focused input, if it is one.
 * @param target - the focused element.
 * @returns whether it removes.
 */
function removesField(key: string, input: HTMLInputElement | undefined, target: HTMLElement): boolean {
    const typed = input !== undefined && !input.readOnly;
    if (key === "Enter") {
        return typed && input.value.trim() === "";
    }
    return (key === "Delete" || key === "Backspace") && !typed && target.getAttribute("aria-expanded") !== "true";
}

/** What a property row's value control needs. */
interface FieldControlProps {
    readonly ctx: RowContext;
    readonly descriptor: ChannelDescriptor;
    readonly name: string;
    readonly lines: FieldLines;
    readonly pending: boolean;
    /** Every layer a write reaches, those holding no value among them. */
    readonly reached: number;
    readonly write: (next: FieldWrite, words?: string) => void;
    readonly writeValue: (value: ChannelValue) => void;
    /** Writes a picked choice: a shader that joins the list (Shape's sprites) is written as a shader. */
    readonly pick: (value: ChannelValue) => void;
    /** The shaders a list offers after its own choices, if any. */
    readonly extraChoices: ExtraChoices;
    readonly bind: (choice: DataChoice) => void;
    readonly onLayers: () => void;
}

/** The shaders a list offers after its own choices. */
type ExtraChoices = React.ComponentProps<typeof ValueField>["extraChoices"];

/**
 * A property row's value control: each layer's value, Mixed, the bound pill, or the field for the
 * one value it sets.
 * @param props - what it needs.
 * @returns the control.
 */
function fieldControl(props: FieldControlProps): React.ReactNode {
    const { ctx, descriptor, name, lines, pending, write, writeValue, pick, extraChoices, bind } = props;
    const { own, partly, spread } = lines;
    if (spread !== undefined) {
        // Drawn as a field bound to data is, with Layer as its source.
        return (
            <BoundValue
                ctx={ctx}
                descriptor={descriptor}
                source={{ kind: "layers", values: spread, count: props.reached, onOpen: props.onLayers }}
            />
        );
    }
    if (own === undefined) {
        // Several rows that set it differently: Mixed, with no value borrowed from any of them,
        // and a typed or picked value writes to them. Just added with "+": a field not set yet,
        // until a value is picked, holding what the elements draw now, else the element's starting
        // value (a color shows neither and only opens its picker there).
        const fresh = pending && partly === undefined;
        if (fresh && descriptor.accepts === "color") {
            // The same field the color has once set, so its picker stays open over the first pick.
            return (
                <OneValue
                    ctx={ctx}
                    descriptor={descriptor}
                    name={name}
                    value={undefined}
                    combine={undefined}
                    writeValue={pick}
                    pick={pick}
                    extraChoices={extraChoices}
                    waiting
                />
            );
        }
        return (
            <ValueField
                descriptor={descriptor}
                label={name}
                value={undefined}
                shown={
                    // A channel with no starting value (a label style, a list) waits empty for the first pick.
                    fresh ? (ctx.beneath(descriptor.channel).value ?? startForOrNone(ctx, descriptor)) : undefined
                }
                mixed={!fresh}
                waiting={fresh}
                swatches={ctx.documentColors}
                extraChoices={extraChoices}
                {...listOf(ctx, descriptor)}
                onChange={pick}
            />
        );
    }
    if (own.binding !== undefined) {
        return (
            <BoundValue
                ctx={ctx}
                descriptor={descriptor}
                source={{ kind: "data", layer: own.layer, binding: own.binding, write, bind }}
            />
        );
    }
    return (
        <OneValue
            ctx={ctx}
            descriptor={descriptor}
            name={name}
            value={own.value}
            combine={own.combine}
            writeValue={writeValue}
            pick={pick}
            extraChoices={extraChoices}
        />
    );
}

/**
 * The field for the one value a layer sets: a color, a list, a number or typed words.
 * @param props - Component props
 * @param props.ctx - the row
 * @param props.descriptor - the property
 * @param props.name - the property's name
 * @param props.value - the value it sets
 * @param props.combine - how it meets the layers beneath, when not replacing them
 * @param props.writeValue - writes a new value
 * @param props.pick - writes a picked choice, a shader as a shader
 * @param props.extraChoices - the shaders a list offers after its own choices
 * @param props.waiting - just added with "+", no value picked yet (a color only)
 * @returns The field
 */
function OneValue({
    ctx,
    descriptor,
    name,
    value,
    combine,
    writeValue,
    pick,
    extraChoices,
    waiting = false,
}: Readonly<{
    ctx: RowContext;
    descriptor: ChannelDescriptor;
    name: string;
    value: Line["value"];
    combine: Line["combine"];
    writeValue: (value: ChannelValue) => void;
    pick: (value: ChannelValue) => void;
    extraChoices: ExtraChoices;
    waiting?: boolean;
}>): React.JSX.Element {
    const scope = useContext(DraftScope);
    if (descriptor.accepts === "color") {
        return (
            <ColorValue
                ctx={ctx}
                descriptor={descriptor}
                name={name}
                value={value}
                writeValue={writeValue}
                waiting={waiting}
            />
        );
    }
    if (descriptor.accepts === "enum" || descriptor.accepts === "boolean") {
        return (
            <ValueField
                descriptor={descriptor}
                label={name}
                value={value}
                shown={value}
                extraChoices={extraChoices}
                {...listOf(ctx, descriptor)}
                onChange={pick}
            />
        );
    }
    if (descriptor.accepts === "number") {
        return (
            <NumberValue descriptor={descriptor} name={name} value={value} combine={combine} writeValue={writeValue} />
        );
    }
    if (descriptor.channel === "node.model") {
        return <ModelNameField label={name} value={value} />;
    }
    return (
        <TextValue
            keptAs={`${scope}|${ctx.side}:${ctx.row.join(",")}:${descriptor.channel}`}
            name={name}
            value={value}
            writeValue={writeValue}
        />
    );
}

/** What a color box just added with "+" says it takes, in place of a color nobody chose. */
const COLOR_CUE = "Pick or type";

/**
 * The color a layer sets, with its opacity box when it carries one: the box reads and writes the
 * opacity channel as a percent, and the color stays six digits.
 * @param props - Component props
 * @param props.ctx - the row
 * @param props.descriptor - the property
 * @param props.name - the property's name
 * @param props.value - the color it sets
 * @param props.writeValue - writes a new color
 * @param props.waiting - just added with "+": an empty swatch, a box that says what it takes, and
 *     the picker opening on the color the elements draw now
 * @returns The field
 */
function ColorValue({
    ctx,
    descriptor,
    name,
    value,
    writeValue,
    waiting = false,
}: Readonly<{
    ctx: RowContext;
    descriptor: ChannelDescriptor;
    name: string;
    value: Line["value"];
    writeValue: (value: ChannelValue) => void;
    waiting?: boolean;
}>): React.JSX.Element {
    const shown = waiting ? (ctx.beneath(descriptor.channel).value ?? startForOrNone(ctx, descriptor)) : value;
    const hex = hexOf(shown) ?? "#000000";
    return (
        <CompactColorInput
            palettes={colorPalettes(ctx.session)}
            aria-label={name}
            // The box is read with the color's word beside its hex: "Color, set, red".
            valueText={waiting ? undefined : colorName(hex)}
            width="100%"
            color={waiting ? undefined : hex}
            defaultColor={hex}
            // Waiting: an empty swatch, and words in the box saying what it takes, never a color
            // nobody chose (Enter on it would write it).
            emptySwatch={waiting}
            emptyText={waiting ? COLOR_CUE : undefined}
            // Opacity inherits apart from the color, so it is a line of its own with its own "-" (owner, 2026-11-28).
            showOpacity={false}
            showReset={false}
            swatches={ctx.documentColors}
            onChangeEnd={(next) => {
                if (next !== undefined && (waiting || next.slice(0, 7).toUpperCase() !== hex)) {
                    writeValue(next.slice(0, 7).toUpperCase());
                }
            }}
        />
    );
}

/**
 * A number a layer sets; an opacity reads and types as a percent, as a color field's opacity does.
 * @param props - Component props
 * @param props.descriptor - the property
 * @param props.name - the property's name
 * @param props.value - the value it sets
 * @param props.combine - how it meets the layers beneath, when not replacing them
 * @param props.writeValue - writes a new value
 * @returns The field
 */
function NumberValue({
    descriptor,
    name,
    value,
    combine,
    writeValue,
}: Readonly<{
    descriptor: ChannelDescriptor;
    name: string;
    value: unknown;
    combine: Line["combine"];
    writeValue: (value: ChannelValue) => void;
}>): React.JSX.Element {
    const prefix = combine === undefined ? undefined : COMBINE_WORDS[combine].prefix;
    const percent = isPercent(descriptor);
    const scale = percent ? 100 : 1;
    const { min, max } = descriptor;
    const scrub = React.useContext(ScrubSlots);
    const letter = scrub ? scrubLetter(name) : undefined;
    return (
        <ComboInput
            label={name}
            width="100%"
            numeric
            options={[]}
            value={typeof value === "number" ? Math.round(value * scale * 100) / 100 : ""}
            suffix={percent ? "%" : undefined}
            glyph={prefix === undefined ? letter : <span>{prefix}</span>}
            min={min === undefined ? undefined : min * scale}
            max={max === undefined ? undefined : max * scale}
            step={!percent && max !== undefined && max <= 1 ? 0.1 : 1}
            onChange={(next) => {
                if (typeof next === "number") {
                    writeValue(next / scale);
                }
            }}
        />
    );
}

/**
 * Typed words a layer sets. The words typed and not yet written are kept in the workspace store, so
 * a reload puts them back in the field.
 * @param props - Component props
 * @param props.keptAs - the key its typed words are kept under (`node:<row ids>:<channel>`)
 * @param props.name - the property's name
 * @param props.value - the value it sets
 * @param props.writeValue - writes a new value
 * @returns The field
 */
function TextValue({
    keptAs,
    name,
    value,
    writeValue,
}: Readonly<{
    keptAs: string;
    name: string;
    value: unknown;
    writeValue: (value: ChannelValue) => void;
}>): React.JSX.Element {
    const text = typeof value === "string" ? value : "";
    // The words typed and not yet written, kept in the workspace store until the field is left.
    const typed = useTypedWords(keptAs, text, writeValue);
    return (
        <PanelField
            // Keyed by the value, so Undo, Redo or another edit shows the new text.
            key={text}
            kind="text"
            width="fill"
            title={React.useContext(FieldHint)}
            label={name}
            // on reload: fresh: derived: the kept words typed, else the words the layer sets
            defaultValue={typed.kept ?? text}
            onChange={typed.onWords}
            onBlur={(event) => {
                typed.commit(event.currentTarget.value);
            }}
            onKeyDown={(event) => {
                // Enter commits and keeps focus in the field (drawn again with the new text,
                // it takes focus back), never on the page.
                if (event.key === "Enter") {
                    typed.commit(event.currentTarget.value);
                }
            }}
        />
    );
}

/**
 * A bound value's link, where its vary glyph sat: it opens the line's link dialog, whose unlink icon is the way
 * back to a single value.
 * @param props - Component props
 * @param props.name - the bound property's name
 * @returns The button
 */
export function StopVarying({ name }: Readonly<{ name: string }>): React.JSX.Element {
    // Layout rules 9 and 12: a calculated line's slot is its link, in the brand ink and shown at rest. It opens
    // the line's link dialog (the pill's), whose unlink icon returns the value to fixed.
    const linkName = `${name} by data`;
    return (
        <Tooltip label={linkName}>
            <ActionIcon
                variant="subtle"
                size="sm"
                aria-label={linkName}
                // It opens the pill's dialog by pressing the pill, which states the dialog's ARIA itself.
                data-linked=""
                onClick={(event) => {
                    event.currentTarget.closest(".ws-row")?.querySelector<HTMLElement>(".ws-varied button")?.click();
                }}
            >
                <GLYPHS.link size={14} aria-hidden />
            </ActionIcon>
        </Tooltip>
    );
}

/**
 * Keeps the field just picked for a property of several layers edited together, so the vary glyph
 * of another property of the same layers opens on it, as a single layer's property opens on its own
 * binding.
 * @param store - the workspace store
 * @param ctx - the row
 * @param choice - the field
 */
function keepBulkField(store: Store, ctx: RowContext, choice: DataChoice): void {
    if (ctx.many === undefined) {
        return;
    }
    const key = bulkFieldKey(ctx);
    store.set((state) => ({ bulkFields: { ...state.bulkFields, [key]: choice } }));
}

/**
 * Where the field last picked for several layers is kept: by side and the rows edited together.
 * @param ctx - the row
 * @returns the key
 */
function bulkFieldKey(ctx: RowContext): string {
    return `${ctx.side}:${ctx.row.join(",")}`;
}

/** What a property row's vary column needs. */
interface VarySlotProps {
    readonly ctx: RowContext;
    readonly descriptor: ChannelDescriptor;
    readonly name: string;
    readonly lines: FieldLines;
    readonly varies: boolean;
    readonly reached: number;
    readonly store: Store;
    readonly write: (next: FieldWrite, words?: string) => void;
    readonly bind: (choice: DataChoice) => void;
    readonly onLayers: () => void;
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
}

/**
 * A property row's vary column: a bound field's Stop varying, the one value for several layers'
 * own values, or the vary glyph.
 * @param props - what it needs.
 * @returns the column's contents.
 */
function varySlotOf(props: VarySlotProps): React.ReactNode {
    const { ctx, descriptor, name, lines, store, write } = props;
    const { own, spread } = lines;
    const { channel } = descriptor;
    if (own?.binding !== undefined) {
        return <StopVarying name={name} />;
    }
    if (spread !== undefined) {
        // Several layers each on its own value: the same detach, giving them all the top one's.
        const { value } = spread[0];
        const words = valueWords(descriptor, value);
        const reached = String(props.reached);
        const oneName = `Give all ${reached} layers one ${name.toLowerCase()}`;
        return (
            <Tooltip label={oneName}>
                <ActionIcon
                    variant="subtle"
                    size="sm"
                    aria-label={oneName}
                    onClick={() => {
                        focusLineNext(ctx.session, channel);
                        store.set({ announcement: `${name} is ${words} on every layer` });
                        write({ value });
                    }}
                >
                    <GLYPHS.unlink size={14} aria-hidden />
                </ActionIcon>
            </Tooltip>
        );
    }
    if (!props.varies) {
        return null;
    }
    return (
        <VaryButton
            ctx={ctx}
            descriptor={descriptor}
            onPick={props.bind}
            onLayer={props.onLayers}
            remembers
            open={props.open}
            onOpenChange={props.onOpenChange}
        />
    );
}

/**
 * Whether a property can vary by a value from its row: one value set here, or several rows, or
 * just added with "+".
 * @param ctx - the row.
 * @param descriptor - the property.
 * @param own - the row's own line.
 * @param pending - whether it was just added with "+".
 * @returns whether the vary glyph shows.
 */
function variesFrom(ctx: RowContext, descriptor: ChannelDescriptor, own: Line | undefined, pending: boolean): boolean {
    if (!takesBinding(descriptor)) {
        return false;
    }
    return own === undefined ? ctx.many !== undefined || pending : own.binding === undefined;
}

/**
 * Who sets it, where not every row sets it alike; with each layer's value shown, only who does
 * not.
 * @param ctx - the row.
 * @param channel - the property's channel.
 * @param word - the property's name in the label column.
 * @param lines - what the row reads.
 * @param pending - whether it was just added with "+".
 * @returns the words, or "".
 */
function fieldBreakdown(ctx: RowContext, channel: Channel, word: string, lines: FieldLines, pending: boolean): string {
    const { many } = ctx;
    const { own, partly, spread } = lines;
    if (many?.breakdown === undefined || (pending && partly === undefined)) {
        return "";
    }
    if (own !== undefined && many.count(channel) >= many.of) {
        return "";
    }
    return breakdownWords(word, many.breakdown(channel), spread !== undefined);
}

/** What fieldNotes reads. */
interface FieldNotesProps {
    ctx: RowContext;
    channel: Channel;
    own: FieldLines["own"];
    pending: boolean;
    hiddenBy: string | undefined;
    label: string;
    breakdown: string;
}

/**
 * What a reader may need to know about a property row, said in the row's minus button's tooltip, never as a line in
 * the sidebar (#8739): the shader that hides it, a value the element draws nothing for, the first value
 * of a selection with no layer yet, and how several rows set it.
 * @param props - what to read
 * @param props.ctx - the row
 * @param props.channel - the property
 * @param props.own - the row's own line
 * @param props.pending - just added with "+", waiting for a value
 * @param props.hiddenBy - the row's own shader drawn instead of the node, hiding it
 * @param props.label - the name drawn in the label column
 * @param props.breakdown - how several rows set it, or empty
 * @returns the notes, none for most rows
 */
function fieldNotes({ ctx, channel, own, pending, hiddenBy, label, breakdown }: Readonly<FieldNotesProps>): string[] {
    const { session } = ctx;
    // Just added on a selection with no layer yet: the value drawn is not set, and the first one
    // picked makes the layer.
    const firstValue =
        pending && own === undefined && ctx.many === undefined && ctx.layers.length === 0 && ctx.fresh !== undefined;
    // A value the element draws nothing for here (a lift outside a flat layout in 3D).
    const undrawn = own === undefined ? undefined : undrawnCode(session, own.layer.id, channel);
    return [
        // The row's own shader draws instead of the node: the value is kept, and comes back when the
        // shader moves to another place.
        hiddenBy === undefined ? "" : hiddenByWords(hiddenBy),
        undrawn === undefined ? "" : (UNDRAWN_WORDS[undrawn] ?? ""),
        firstValue ? firstValueWords(label) : "",
        breakdown,
    ].filter((note) => note !== "");
}

/**
 * The minus's name on a property row.
 * @param ctx - the row.
 * @param name - the property's name.
 * @returns the words.
 */
function removeNameOf(ctx: RowContext, name: string): string {
    return ctx.many === undefined ? `Remove ${name.toLowerCase()}` : `Remove ${name.toLowerCase()} from every layer`;
}

/**
 * How a choice field's list is drawn: a named, searchable list (with its sections, and without
 * counts in Style panel v2), or today's select.
 * @param ctx - the row.
 * @param descriptor - the property.
 * @returns the list's props for ValueField.
 */
function listOf(
    ctx: RowContext,
    descriptor: ChannelDescriptor,
): Pick<React.ComponentProps<typeof ValueField>, "listbox" | "sections" | "counts"> {
    return {
        listbox: ctx.pickers === "listbox" ? ctx.session : undefined,
        sections: ctx.listSections?.(descriptor.channel),
        counts: ctx.namesOnly !== true,
    };
}

/**
 * A property row's one line: its name in the label column (none, the control spanning it, for a
 * Style panel v2 thing its section names), then the control and the trailing columns. In Style panel
 * v2 (`above`) the name is never beside the control: it is compact-mantine's small label above it, a
 * `ControlGroup` legend over the line, so the control, its link or settings button and its minus keep the whole
 * line (owner, 2026-11-24). Not `Input.Wrapper`: its label would rename every control inside it (a segment line's
 * radio group takes the wrapper's label in place of its own name) and its ids are for one input, not a line.
 * @param props - Component props
 * @param props.name - the name, or null for none
 * @param props.settings - a style's own "+" beside its name
 * @param props.above - Style panel v2: the name above the line, never beside it
 * @param props.children - the control and the trailing columns
 * @returns The line
 */
export function FieldLine({
    name,
    settings,
    above = false,
    children,
}: Readonly<{
    name: string | null;
    settings: React.ReactNode;
    above?: boolean;
    children: React.ReactNode;
}>): React.JSX.Element {
    if (name === null) {
        return <div className="ws-field ws-varies">{children}</div>;
    }
    if (above) {
        return (
            <ControlGroup label={name} actions={settings ?? undefined}>
                <div className="ws-field ws-varies">{children}</div>
            </ControlGroup>
        );
    }
    return (
        <div className="ws-field ws-varies" data-named="">
            <span className="ws-field-label">
                <span className="ws-field-name" title={name} aria-hidden data-control-label="">
                    {name}
                </span>
                {settings}
            </span>
            {children}
        </div>
    );
}

/**
 * The name a field's line draws: the thing's for a Style panel v2 thing row, else the field's; none for a Style panel
 * v2 color named only "Color", which its swatch already says (design "Input rules").
 * @param descriptor - the property.
 * @param label - the field's name.
 * @param thing - the thing whose row it is, if any.
 * @returns the name, or null.
 */
function lineNameOf(descriptor: ChannelDescriptor, label: string, thing: FieldProps["thing"]): string | null {
    const name = thing === undefined ? label : thing.name;
    return descriptor.accepts === "color" && name === "Color" ? null : name;
}

/**
 * A field's vary glyph, minus and set mark, or none of them for an unset Style panel v2 line.
 * @param unset - whether the line is unset.
 * @param vary - its vary glyph.
 * @param minus - its minus.
 * @returns what it draws.
 */
function unsetSlots(
    unset: boolean,
    vary: React.ReactNode,
    minus: React.ReactNode,
): { readonly vary: React.ReactNode; readonly minus: React.ReactNode; readonly set: "" | undefined } {
    return unset ? { vary: null, minus: null, set: undefined } : { vary, minus, set: "" };
}

/**
 * A field's minus. The field's notes are its tooltip, never a caption under it (#8739): the control
 * keeps its own tooltip, and a pop-over it opens is never inside another.
 * @param props - Component props
 * @param props.name - its name ("Remove node size")
 * @param props.notes - the field's notes
 * @param props.onRemove - what it removes
 * @returns The minus
 */
function FieldMinus({
    name,
    notes,
    onRemove,
}: Readonly<{ name: string; notes: readonly string[]; onRemove: () => void }>): React.JSX.Element {
    return (
        <Tooltip
            label={
                notes.length === 0 ? (
                    name
                ) : (
                    <>
                        {name}
                        {notes.map((note) => (
                            <div key={note}>{note}</div>
                        ))}
                    </>
                )
            }
        >
            <ActionIcon variant="subtle" size="sm" aria-label={name} onClick={onRemove}>
                <GLYPHS.remove size={14} aria-hidden />
            </ActionIcon>
        </Tooltip>
    );
}

/**
 * One property this layer sets (the owner's style panel design, 2026-10-13): its name, its value,
 * the vary glyph, and a minus that removes it so the layers beneath show through. A property the
 * layer does not set has no row at all, so nothing here ever shows a value from beneath. Several
 * rows edited together that do not all set it alike read "Set on 1 of 2" with no value.
 * Delete or Backspace on a closed select or color chit, or Enter in an emptied typed field, removes
 * it too.
 * @param props - Component props
 * @param props.ctx - the row
 * @param props.descriptor - the property
 * @param props.word - the name drawn in the label column, when not the property's own
 * @param props.pending - just added with "+", waiting for a value
 * @param props.onCancel - takes a just-added property away again
 * @param props.settings - a style's own "+" beside its name, adding its settings
 * @param props.setting - drawn as a setting under its style's row
 * @param props.thing - drawn as a Style panel v2 thing row: its name, settings slot and whole-thing minus
 * @param props.unsetLine - drawn as an unset Style panel v2 line: no minus, no vary glyph
 * @returns The row, or nothing when the layer does not set the property
 */
export function Field({
    ctx,
    descriptor,
    word,
    pending = false,
    onCancel,
    settings,
    setting = false,
    thing,
    unsetLine = false,
}: Readonly<FieldProps>): React.JSX.Element | null {
    const { store } = useWorkspace();
    const box = useRef<HTMLDivElement>(null);
    const { session } = ctx;
    const { channel } = descriptor;
    // "=" in a field opens the value picker, as Figma's "apply variable" does (a typed text keeps
    // its "="). A Tooltip just added opens it at once: an empty tooltip says nothing.
    // on reload: fresh: pointer: a list opened to pick from; nothing is written until a pick
    const [varyOpen, setVaryOpen] = useState(() => listOpensNext(channel));
    // Several layers: the binding popover opened from Vary (by Layer, or by a value of the data),
    // kept in the workspace store so a reload opens it again as the reader left it.
    const [bulk, keepBulk] = useKeptEntry(
        "bulkBindings",
        `${useContext(DraftScope)}|${ctx.side}:${ctx.row.join(",")}:${channel}`,
    );
    const fail = failureOf(store, channel);
    useFocusOnRemoval(box);
    useFocusKept(box);
    // The Shape (a model in place of a shape) and Picture lines.
    const asset = useAssetLine({ ctx, descriptor, pending, box, onCancel, fail });
    const lines = fieldLines(ctx, channel, pending);
    const { own, partly, spread } = lines;
    if (own === undefined && partly === undefined && !pending && asset?.model === undefined) {
        return null;
    }
    const name = asset?.name ?? fieldName(channel);
    const label = word ?? asset?.label ?? channelWord(channel);
    const receipt = ctx.many?.receipt?.(channel);
    // The row's own shader draws instead of the node (a shown row only).
    const hiddenBy = own?.layer.enabled ? ctx.hiddenBy?.(channel) : undefined;
    const write = fieldWrite(ctx, channel, store);
    const writeValue = (value: ChannelValue): void => {
        // A list's new value is read by the list itself as it closes; a typed or picked value is not.
        const listed = descriptor.accepts === "enum" || descriptor.accepts === "boolean";
        write(
            own?.combine === undefined ? { value } : { value, combine: own.combine },
            listed ? undefined : `${name} now ${valueWords(descriptor, value)}`,
        );
    };
    // A property's own list offers only its own choices (shaders are added in the Shaders section),
    // and Shape's Model....
    const extraChoices: ExtraChoices = asset?.extraChoices;
    const pick = (value: ChannelValue): void => {
        if (asset?.pick(value) !== true) {
            writeValue(value);
        }
    };
    const remove =
        thing?.onRemove ??
        asset?.remove ??
        ((): void => {
            removeField({ ctx, channel, name, lines, box, store, onCancel });
        });
    // Every layer a write reaches, those holding no value among them.
    const reachedLayers = ctx.many?.inOrder?.(channel) ?? [];
    const pickedField = (choice: DataChoice): void => {
        keepBulkField(store, ctx, choice);
    };
    const openBulk = (start: DataChoice | "layer"): void => {
        if (start !== "layer") {
            pickedField(start);
        }
        keepBulk(bulkOpened(session, descriptor, reachedLayers.length, start, start === "layer" ? spread : undefined));
    };
    const onLayers = (): void => {
        openBulk("layer");
    };
    const bind = (choice: DataChoice): void => {
        const proposal = propose(session, choice, channel);
        // Several layers: the binding popover holds it, and closing it copies it into each.
        if (proposal.ok && ctx.many !== undefined) {
            openBulk(choice);
        } else if (proposal.ok) {
            write(
                { binding: proposal.binding },
                `${name} varies by ${sourceName(session, proposal.binding) ?? proposal.binding.by}`,
            );
        }
    };
    const varies = asset?.ownsVary !== true && variesFrom(ctx, descriptor, own, pending);
    const keys: FieldKeys = {
        varies,
        descriptor,
        unset: pending && own === undefined && partly === undefined,
        openVary: () => {
            setVaryOpen(true);
        },
        cancel: () => {
            store.set({ announcement: `${name} not added` });
            onCancel?.();
        },
        remove,
    };
    const reached = reachedLayers.length;
    const control =
        asset?.control ??
        fieldControl({
            ctx,
            descriptor,
            name,
            lines,
            pending,
            reached,
            write,
            writeValue,
            pick,
            extraChoices,
            bind,
            onLayers,
        });
    const varySlot =
        asset?.ownsVary === true
            ? asset.varySlot
            : varySlotOf({
                  ctx,
                  descriptor,
                  name,
                  lines,
                  varies,
                  reached,
                  store,
                  write,
                  bind,
                  onLayers,
                  open: varyOpen,
                  onOpenChange: setVaryOpen,
              });
    const notes = fieldNotes({
        ctx,
        channel,
        own,
        pending,
        hiddenBy,
        label,
        breakdown: fieldBreakdown(ctx, channel, label, lines, pending),
    });
    const lineName = lineNameOf(descriptor, label, thing);
    const removeName = thing?.removeLabel ?? removeNameOf(ctx, name);
    // An unset Style panel v2 line has no vary glyph and no minus, and is not marked set.
    const {
        vary: shownVary,
        minus,
        set,
    } = unsetSlots(unsetLine, varySlot, <FieldMinus name={removeName} notes={notes} onRemove={remove} />);
    return (
        <InField.Provider value>
            <div
                ref={box}
                className="ws-row"
                data-line={channel}
                data-set={set}
                data-setting={setting ? "" : undefined}
                data-accepts={descriptor.accepts}
                data-bound={own?.binding === undefined ? undefined : ""}
                onKeyDownCapture={(event) => {
                    fieldKeyDown(event, keys);
                }}
            >
                {/* One line: the name, the field, then two reserved 24 px columns, vary and minus,
                so the field keeps its width (Figma's property row). */}
                <FieldLine name={lineName} settings={settings} above>
                    <div
                        className="ws-field-control"
                        title={thing?.hint}
                        data-notes={notes.length === 0 ? undefined : notes.join(" ")}
                    >
                        {/* Layout rules 9 and 12: a thing row's slot holds its "...", so once its value is calculated
                        the brand-ink link sits right after its control, shown at rest. */}
                        {thing?.slot !== undefined &&
                        own?.binding !== undefined &&
                        shownVary !== null &&
                        shownVary !== undefined ? (
                            <LinkedControl
                                control={<FieldHint.Provider value={thing.hint}>{control}</FieldHint.Provider>}
                                link={shownVary}
                            />
                        ) : (
                            <FieldHint.Provider value={thing?.hint}>{control}</FieldHint.Provider>
                        )}
                    </div>
                    {/* `[link or ...] [-]`: right after the control, the minus right-most (design "Input rules"). */}
                    {/* "=" opens the value picker on a thing row too (design 2.4): while it is open, its link stands in
                    the slot the row's "..." holds at rest, the picker opening beside it. */}
                    <span className="ws-slot ws-vary">
                        {varyOpen && own?.binding === undefined && shownVary !== null && shownVary !== undefined
                            ? shownVary
                            : (thing?.slot ?? shownVary)}
                    </span>
                    <span className="ws-slot">{minus}</span>
                </FieldLine>
                {asset?.extras}
                {bulk === undefined ? null : (
                    <RowBulk ctx={ctx} descriptor={descriptor} kept={bulk} onKeep={keepBulk} box={box} />
                )}
                {receipt === undefined ? null : <Receipt ctx={ctx} channel={channel} name={label} receipt={receipt} />}
            </div>
        </InField.Provider>
    );
}

/** Inside a Field, which draws several layers' binding pop-over for its own links. */
const InField = createContext(false);

/**
 * Several layers' binding pop-over, opened from a line's link (by Layer, or by a value of the data), beside the line.
 * @param props - Component props
 * @param props.ctx - the row
 * @param props.descriptor - the property
 * @param props.kept - the pop-over as the reader left it
 * @param props.onKeep - keeps a change to it; undefined closes it
 * @param props.box - the line
 * @returns The pop-over
 */
function RowBulk({
    ctx,
    descriptor,
    kept,
    onKeep,
    box,
}: Readonly<{
    ctx: RowContext;
    descriptor: ChannelDescriptor;
    kept: KeptBulk;
    onKeep: (next: KeptBulk | undefined) => void;
    box: React.RefObject<HTMLDivElement | null>;
}>): React.JSX.Element {
    const { store } = useWorkspace();
    const { channel } = descriptor;
    const { escapedBulk, bulkWrite } = useBulkWrites(ctx.session, box, failureOf(store, channel), () => {
        onKeep(undefined);
    });
    // Several layers: the field last picked for them, which their own values' popover reads in one click.
    const remembered = useWorkspaceState((state) =>
        ctx.many === undefined ? undefined : (state.bulkFields[bulkFieldKey(ctx)] as DataChoice | undefined),
    );
    return (
        <BulkBinding
            session={ctx.session}
            descriptor={descriptor}
            layers={ctx.many?.inOrder?.(channel) ?? []}
            kept={kept}
            onKeep={onKeep}
            onPicked={(choice) => {
                keepBulkField(store, ctx, choice);
            }}
            remembered={remembered}
            anchor={box}
            onApplyEach={(sequence, combine, last) => {
                bulkWrite((after) => ctx.many?.writeEach?.(channel, sequence, combine, after), last);
            }}
            onApplyBinding={(binding, last) => {
                bulkWrite((after) => ctx.many?.vary?.(channel, binding, after), last);
            }}
            onEscaped={() => {
                escapedBulk.current = true;
            }}
            onCancel={() => {
                onKeep(undefined);
                // Closed unchanged: focus goes back to the field's pill, as on one layer.
                requestAnimationFrame(() => {
                    box.current?.querySelector<HTMLElement>(".ws-varied button")?.focus();
                });
            }}
        />
    );
}

/**
 * The binding pop-over a link outside a Field opens for several layers, drawn beside the link's line while the link
 * is mounted.
 * @param props - Component props
 * @param props.ctx - the row
 * @param props.descriptor - the property
 * @param props.bulkKey - where the pop-over is kept
 * @param props.slot - the link's slot, inside its line
 * @returns The pop-over, or nothing while it is closed
 */
function LinkBulk({
    ctx,
    descriptor,
    bulkKey,
    slot,
}: Readonly<{
    ctx: RowContext;
    descriptor: ChannelDescriptor;
    bulkKey: string;
    slot: React.RefObject<HTMLSpanElement | null>;
}>): React.JSX.Element | null {
    const [kept, keep] = useKeptEntry("bulkBindings", bulkKey);
    const line = useRef<HTMLDivElement | null>(null);
    useLayoutEffect(() => {
        line.current = slot.current?.closest<HTMLDivElement>(".ws-row") ?? null;
    });
    return kept === undefined ? null : (
        <RowBulk ctx={ctx} descriptor={descriptor} kept={kept} onKeep={keep} box={line} />
    );
}

/**
 * The vary glyph in its reserved 24 px column, for a field drawn outside a property row (an effect
 * entry): picking a value binds the channel on the row.
 * @param props - Component props
 * @param props.ctx - the row
 * @param props.descriptor - the property
 * @param props.to - where the binding is written, when not the descriptor's channel
 * @param props.label - the glyph's name, when the property has no channel word
 * @param props.onFail - says a refused binding
 * @param props.anyKind - offers a binding whatever the channel's kind
 * @param props.which - a line of two values (a pair, "Offset X Y"): each value, the first the descriptor's
 * @returns The column, empty when the channel takes no binding
 */
export function VarySlot({
    ctx,
    descriptor: first,
    to: firstTo = first.channel,
    label,
    onFail,
    anyKind = false,
    which,
}: Readonly<{
    ctx: RowContext;
    descriptor: ChannelDescriptor;
    /** Where the binding is written: a shader parameter's address, whose descriptor names its list channel. */
    to?: EncodeKey;
    /** Offers a binding on a channel of any kind (Style panel v2's Visibility, a boolean). */
    anyKind?: boolean;
    /** The glyph's name, when the property is not a channel of its own (a shader parameter). */
    label?: string;
    /** Says a refused binding, when the property has no channel word. */
    onFail?: (error: unknown) => void;
    /** A line of two values: each one's name ("X") and where it is bound; the list opens with a choice of which. */
    which?: readonly VaryTarget[];
}>): React.JSX.Element {
    const { store } = useWorkspace();
    // on reload: fresh: pointer: a list opened to pick from; nothing is written until a pick
    const [open, setOpen] = useState(false);
    // on reload: fresh: pointer: which of several values is shown, picked for a look
    const [picked, setPicked] = useState(0);
    const chosen = which?.[picked];
    const descriptor = chosen?.descriptor ?? first;
    const to = chosen?.to ?? (chosen === undefined ? firstTo : descriptor.channel);
    // Several layers: a plain channel's link opens the same binding popover its row's field does (the row's Field
    // draws it from this kept entry), from a value of the data or from each layer's own value.
    // Written to the store under the row's own scope, never held by this link: the row's Field draws the binding
    // pop-over and keeps the entry while it is mounted, and the settings pop-over this link sits in may close.
    const scope = useContext(DraftScope);
    const rowScope = useContext(RowScope);
    // Outside a Field, no field draws the pop-over: the link draws it beside its own line, kept under a key of its own
    // so a Field the line turns into meanwhile does not draw it too.
    const drawsBulk = !useContext(InField);
    const bulkKey = drawsBulk
        ? linkBulkKey(scope, ctx, to)
        : `${rowScope ?? scope}|${ctx.side}:${ctx.row.join(",")}:${to}`;
    const slot = useRef<HTMLSpanElement>(null);
    const keepBulk = (next: KeptBulk | undefined): void => {
        store.set((state) => {
            const { [bulkKey]: _was, ...rest } = state.bulkBindings;
            return { bulkBindings: next === undefined ? rest : { ...rest, [bulkKey]: next } };
        });
    };
    const reached = ctx.many !== undefined && to === descriptor.channel ? (ctx.many.inOrder?.(to) ?? []) : [];
    const bulk =
        reached.length === 0
            ? undefined
            : (start: DataChoice | "layer"): void => {
                  setOpen(false);
                  if (start !== "layer") {
                      keepBulkField(store, ctx, start);
                  }
                  const { spread } = fieldLines(ctx, descriptor.channel, false);
                  keepBulk(
                      bulkOpened(
                          ctx.session,
                          descriptor,
                          reached.length,
                          start,
                          start === "layer" ? spread : undefined,
                      ),
                  );
              };
    const bind = (choice: DataChoice): void => {
        const proposal = propose(ctx.session, choice, to);
        if (!proposal.ok) {
            return;
        }
        if (bulk !== undefined) {
            bulk(choice);
            return;
        }
        const name = label?.replace(/ by attribute$/, "") ?? fieldName(descriptor.channel);
        const { binding } = proposal;
        writeIn(ctx, to, { binding })
            .then(async (id) => {
                // Said once the change is on the screen, as a typed value is (fieldWrite).
                if (ctx.many === undefined) {
                    await ctx.session.afterFrame();
                    const words = `${name} varies by ${sourceName(ctx.session, binding) ?? binding.by}`;
                    store.set({ announcement: reachWords(ctx.session, id, descriptor.channel, ctx.side, words) });
                }
            })
            .catch((error: unknown) => {
                if (onFail !== undefined) {
                    onFail(error);
                    return;
                }
                store.set({
                    notice: { message: failureWords(channelWord(descriptor.channel), "changed", error), error: true },
                });
            });
    };
    return (
        <span ref={slot} className="ws-slot ws-vary">
            {drawsBulk && reached.length > 0 && (
                <LinkBulk ctx={ctx} descriptor={descriptor} bulkKey={bulkKey} slot={slot} />
            )}
            {(anyKind || takesBinding(descriptor)) && (
                <VaryButton
                    ctx={ctx}
                    descriptor={descriptor}
                    to={to}
                    // One name for the link wherever it is drawn: its first value's, never the value last picked
                    // in its list ("Node shape by attribute", even after the model was bound from it).
                    label={label ?? (which === undefined ? undefined : bindLabel(first))}
                    onPick={bind}
                    onLayer={
                        bulk === undefined || reached.length < 2
                            ? undefined
                            : () => {
                                  bulk("layer");
                              }
                    }
                    remembers={bulk !== undefined}
                    open={open}
                    onOpenChange={setOpen}
                    which={
                        which === undefined || which.length < 2 ? undefined : (
                            <WhichValue which={which} picked={picked} onPick={setPicked} />
                        )
                    }
                />
            )}
        </span>
    );
}

/**
 * A two-value line's link list's choice of which value it binds: a drop-down (layout rule 10: words are never
 * buttons).
 * @param props - Component props
 * @param props.which - the values
 * @param props.picked - the value chosen
 * @param props.onPick - chooses one
 * @returns The choice
 */
function WhichValue({
    which,
    picked,
    onPick: setPicked,
}: Readonly<{
    which: readonly VaryTarget[];
    picked: number;
    onPick: (at: number) => void;
}>): React.JSX.Element {
    return (
        <PanelField
            label="Which value"
            kind="select"
            width="fill"
            value={String(picked)}
            onChange={(next) => {
                setPicked(Number(next));
            }}
            data={which.map((each, at) => ({ value: String(at), label: each.name }))}
        />
    );
}

/** One value of a line VarySlot binds: its name on the line ("X") and its channel, or where it is bound. */
export interface VaryTarget {
    readonly name: string;
    readonly descriptor: ChannelDescriptor;
    readonly to?: EncodeKey;
}

/**
 * The vary glyph: opens the list of values the property can follow.
 * @param props - Component props
 * @param props.ctx - the row
 * @param props.descriptor - the property
 * @param props.to - where the binding is written, when not the descriptor's channel
 * @param props.label - the button's name, when not the channel's
 * @param props.onPick - binds the property to the picked value
 * @param props.onLayer - several layers: gives each its own value
 * @param props.remembers - several layers: a click binds the field last picked for them
 * @param props.open - whether the picker is open
 * @param props.onOpenChange - opens or closes it
 * @param props.which - a pair's choice of which value the list binds, drawn above it
 * @returns The button and its pop-out
 */
function VaryButton({
    ctx,
    descriptor,
    to,
    label: named,
    onPick,
    onLayer,
    remembers = false,
    open,
    onOpenChange: setOpen,
    which,
}: Readonly<{
    /** A pair's choice of which value the list binds. */
    which?: React.ReactNode;
    ctx: RowContext;
    descriptor: ChannelDescriptor;
    /** Where the binding is written, when not the descriptor's channel: a shader parameter's address. */
    to?: EncodeKey;
    /** The button's name, when not the channel's ("Spin by attribute"). */
    label?: string;
    onPick: (choice: DataChoice) => void;
    /** Several layers: gives each its own value ("Layer" in the list). */
    onLayer?: () => void;
    /**
     * Several layers: a click binds the field last picked for them, without the list. Only where the
     * binding then opens in a popover whose Change source reaches the list again.
     */
    remembers?: boolean;
    /** Whether the picker is open; the field opens it on "=" too. */
    open: boolean;
    onOpenChange: (open: boolean) => void;
}>): React.JSX.Element {
    const { store } = useWorkspace();
    const channel = to ?? descriptor.channel;
    // Several layers: the field last picked for any of their properties, which this one takes at
    // once (the binding's own Change source picks another).
    const lastField = useWorkspaceState((state) =>
        !remembers || ctx.many === undefined
            ? undefined
            : (state.bulkFields[bulkFieldKey(ctx)] as DataChoice | undefined),
    );
    const openList = (next: boolean): void => {
        if (next && lastField !== undefined && propose(ctx.session, lastField, channel).ok) {
            onPick(lastField);
            return;
        }
        if (!next) {
            openListNext(null);
        }
        setOpen(next);
    };
    const label = named ?? bindLabel(descriptor);
    const layers = ctx.many?.inOrder?.(channel).length ?? 0;
    return (
        <LinkPopout label={label} open={open} onOpenChange={openList}>
            {which}
            <ValuePicker
                title={label}
                target={ctx.side}
                channel={channel}
                // Layout rule 9 (owner, 2026-12-03): a value is fixed until linked, so the link's list has no
                // "Fixed ..." row.
                byLayer={
                    onLayer === undefined || layers < 2
                        ? undefined
                        : {
                              count: layers,
                              onPick: () => {
                                  openList(false);
                                  onLayer();
                              },
                          }
                }
                onFixed={() => {
                    openList(false);
                    // The field keeps its value; focus goes to it to change it, and the list
                    // closing is said, not silent.
                    store.set({
                        announcement: `${named === undefined ? fieldName(descriptor.channel) : label} stays a fixed value`,
                    });
                    focusLineNext(ctx.session, channel);
                }}
                onPick={(choice) => {
                    openList(false);
                    // Several layers: the preview opens first, and Apply moves focus on.
                    if (ctx.many === undefined) {
                        focusLineNext(ctx.session, channel, true);
                    }
                    keepBulkField(store, ctx, choice);
                    onPick(choice);
                }}
                onClose={() => {
                    openList(false);
                }}
            />
        </LinkPopout>
    );
}

/**
 * The calculated link icon and the pop-out it opens: the one link every line draws to make a value calculated, whatever
 * the pop-out lists (a channel's values, a data row's sources).
 * @param props - Component props
 * @param props.label - one name for the button, its tooltip and its pop-out
 * @param props.open - whether the pop-out is open
 * @param props.onOpenChange - opens or closes it
 * @param props.linked - whether the value is calculated now
 * @param props.children - the pop-out's contents
 * @returns The link
 */
function LinkPopout({
    label,
    open,
    onOpenChange,
    linked = false,
    children,
}: Readonly<{
    label: string;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** Whether the value is calculated now: its link is drawn in the brand ink, shown at rest (layout rules 1, 9). */
    linked?: boolean;
    children: React.ReactNode;
}>): React.JSX.Element {
    return (
        <Popout opened={open} onOpenChange={onOpenChange}>
            <Popout.Trigger>
                {/* The Tooltip passes the trigger's click and ref to the button, but not its ARIA,
                    so the button states its own. */}
                <Tooltip label={label}>
                    <PopoutButton
                        icon={<GLYPHS.link size={14} aria-hidden />}
                        // One name for the button, its tooltip and the pop-out it opens.
                        aria-label={label}
                        aria-haspopup="dialog"
                        aria-expanded={open}
                        // Layout rules 9 and 12: a calculated value's link is drawn in the brand ink, shown at rest.
                        data-linked={linked ? "" : undefined}
                    />
                </Tooltip>
            </Popout.Trigger>
            <Popout.Panel
                width={POPOUT_WIDTH}
                header={{ variant: "title", title: label }}
                closeLabel={`Close ${label}`}
            >
                {children}
            </Popout.Panel>
        </Popout>
    );
}

/**
 * What a bound field reads: one layer's binding of a value of the data, or several layers each
 * holding its own plain value (the Layer source, while they are edited together).
 */
export type BoundSource =
    | {
          readonly kind: "data";
          /** The layer that holds the binding. */
          readonly layer: Layer;
          readonly binding: DataBinding;
          /** Writes the field. */
          readonly write: (next: LiteralWrite | { binding: DataBinding }) => void;
          /** Binds the field to another value. */
          readonly bind: (choice: DataChoice) => void;
      }
    | {
          readonly kind: "layers";
          /** Each layer's own value, top first. */
          readonly values: readonly LayerValue[];
          /** How many layers a write reaches, those holding no value among them. */
          readonly count: number;
          /** Opens the binding popover by Layer. */
          readonly onOpen: () => void;
      };

/**
 * A varied value: what it reads and its range or palette, as a value pill that opens the binding
 * popover, and under it the line of its colors or values. One drawing for a layer bound to data
 * and for several layers each on its own value: the second shows Layer where the first shows the
 * source's name.
 * @param props - Component props
 * @param props.ctx - the row
 * @param props.descriptor - the property
 * @param props.source - what it reads
 * @returns The pill and its popover
 */
export function BoundValue({
    ctx,
    descriptor,
    source,
}: Readonly<{ ctx: RowContext; descriptor: ChannelDescriptor; source: BoundSource }>): React.JSX.Element {
    const { session } = ctx;
    const { store } = useWorkspace();
    // The binding pop-out is open, and for several layers the edits it holds until it closes, when
    // they are written to every layer: kept in the workspace store so a reload opens it again.
    const [kept, keep] = useKeptEntry(
        "bindingDrafts",
        `${useContext(DraftScope)}|${ctx.side}:${ctx.row.join(",")}:${descriptor.channel}`,
    );
    const open = kept?.open === true;
    const draft = kept?.draft ?? null;
    const setOpen = (next: boolean): void => {
        keep(next ? (was) => ({ ...was, open: true }) : undefined);
    };
    const setDraft = (next: DataBinding): void => {
        keep((was) => ({ ...was, draft: next }));
    };
    const pill = useRef<HTMLDivElement>(null);
    const describedId = useId();
    const { channel } = descriptor;
    const isColor = descriptor.accepts === "color";
    const view =
        source.kind === "layers" ? layersView(session, descriptor, source) : dataView(session, descriptor, source);
    const described = describedWords(view.list);
    const groups = groupWords(descriptor, view.list);
    const groupsTail = groups === "" ? "" : `: ${groups}`;
    const drawn = (onClick: () => void): React.JSX.Element => (
        <>
            <VariablePill
                name={view.name}
                // The pill names the column ("donations"); its range ("From 1 to 3") and notes are in
                // the tooltip, never a line under it (#8739).
                value={ctx.namesOnly !== true && (isColor || view.list === undefined) ? view.detail : undefined}
                tooltip={[...new Set([view.plain ?? view.name, view.detail, described])]
                    .filter((w) => w !== undefined && w !== "")
                    .join("\n")}
                tone={view.tone}
                swatch={isColor ? stripOf(view.list, view.fallback) : undefined}
                swatchWidth={isColor ? SWATCH_STRIP : undefined}
                width="100%"
                aria-label={`${fieldName(channel)}: ${view.spoken}${groupsTail}`}
                aria-describedby={described === "" ? undefined : describedId}
                onClick={onClick}
            />
            {described === "" ? null : <VisuallyHidden id={describedId}>{described}</VisuallyHidden>}
        </>
    );
    // Change source is the link dialog's header button, its list beside the dialog.
    const changeSource = useChangeSource({
        descriptor,
        inUse: source.kind === "layers" ? [] : [(draft ?? source.binding).by],
        onSource: source.kind === "layers" ? source.onOpen : source.bind,
    });
    if (source.kind === "layers") {
        // The popover is the row's BulkBinding, opened by Layer on each layer's value.
        return <div className="ws-varied">{drawn(source.onOpen)}</div>;
    }
    const { binding, layer, write, bind } = source;
    const sourceWords = view.name;
    // The pill opens the popover itself (no Popout.Trigger), so it takes focus back itself: on
    // Escape or Done, while focus is still in the popover or has fallen to the page, never after a
    // click elsewhere took it.
    const openChange = (next: boolean): void => {
        const inside = focusIsLost() || document.activeElement?.closest("[role=dialog]") !== null;
        setOpen(next);
        if (!next && draft !== null) {
            write({ binding: draft });
        }
        if (!next && inside) {
            pill.current?.querySelector<HTMLElement>("button")?.focus();
        }
    };

    // A property set for a few groups only (tier3 decisions, round 6): the row keeps the one value
    // every other group paints, editable here, and a second line says which groups differ.
    const { otherwise } = binding;
    const few =
        otherwise === undefined ? null : (
            <>
                <ValueField
                    descriptor={descriptor}
                    label={fieldName(channel)}
                    value={otherwise}
                    shown={otherwise}
                    swatches={ctx.documentColors}
                    onChange={(next) => {
                        write({ binding: { ...binding, otherwise: typeof next === "boolean" ? String(next) : next } });
                    }}
                />
                <Button
                    size="compact-xs"
                    variant="subtle"
                    className="ws-varied-few"
                    aria-label={`${fieldName(channel)}: ${entriesWords(descriptor, binding)} by ${sourceWords}`}
                    onClick={() => {
                        setOpen(true);
                    }}
                >
                    {entriesWords(descriptor, binding)}
                </Button>
            </>
        );
    return (
        // No Popout.Trigger: its click would also fire for the pill's detach button inside it, so
        // the pill opens the panel itself and the panel docks to it.
        <Popout opened={open} onOpenChange={openChange}>
            <div ref={pill} className="ws-varied">
                {few ??
                    drawn(() => {
                        setOpen(true);
                    })}
            </div>
            <Popout.Panel
                // Wider, for its pairs (Scale | Clamp outliers, More values than colors | No value).
                width={LINK_DIALOG_WIDTH}
                placement="left"
                alignment="start"
                anchorY={pill}
                header={{ variant: "title", title: bindingTitle(channel, sourceWords) }}
                closeLabel={`Close ${bindingTitle(channel, sourceWords)}`}
                actions={[
                    changeSource.action,
                    // Layout rule 9 (owner, 2026-12-03): the link dialog's unlink icon returns the value to
                    // its fixed value.
                    {
                        id: "unlink",
                        label: `Stop varying ${fieldName(channel).toLowerCase()} by data`,
                        icon: <GLYPHS.unlink size={14} aria-hidden />,
                        onClick: () => {
                            setOpen(false);
                            const value = binding.otherwise ?? startingValue(descriptor, session, layer.selector);
                            // Focus goes to the property's field, now holding the one value, and the change is said.
                            focusLineNext(session, channel, "fixed");
                            store.set({
                                announcement: `${fieldName(channel)} no longer varies by data, now ${valueWords(descriptor, value)}`,
                            });
                            write({ value });
                        },
                    },
                ]}
            >
                <Popout.Content>
                    {changeSource.picker}
                    <BindingPopover
                        descriptor={descriptor}
                        layerId={layer.id}
                        binding={draft ?? binding}
                        source={sourceWords}
                        held={ctx.many !== undefined}
                        onChange={(next) => {
                            if (ctx.many === undefined) {
                                write({ binding: next });
                            } else {
                                setDraft(next);
                            }
                        }}
                        onSource={bind}
                    />
                </Popout.Content>
            </Popout.Panel>
        </Popout>
    );
}

/** What a bound field's pill and line draw, from either source. */
interface BoundView {
    /** The source's name in the pill: "Louvain", or the Layer token. */
    readonly name: string;
    /** The name without the token's marks, where words are read rather than set off: "Layer". */
    readonly plain?: string;
    readonly tone?: "component";
    /** The pill's second fact: a palette's name, a range, "reads nothing"; a color's tooltip line. */
    readonly detail?: string;
    /** What the pill says after the field's name. */
    readonly spoken: string;
    readonly list?: LineList;
    /** The colors the strip draws when the list has none (a path that reads nothing). */
    readonly fallback?: readonly string[];
}

/**
 * A layer's binding of a value of the data, as its pill and line draw it.
 * @param session - the element's session.
 * @param descriptor - the property.
 * @param source - the layer and its binding.
 * @param source.layer - the layer.
 * @param source.binding - its binding.
 * @returns the view.
 */
function dataView(
    session: GraphSession,
    descriptor: ChannelDescriptor,
    { layer, binding }: Readonly<{ layer: Layer; binding: DataBinding }>,
): BoundView {
    const word = channelWord(descriptor.channel);
    // Whether the path answers is graphty-element's call (its validate), not a search of the data.
    const unresolved = readsNothing(session, descriptor.target, descriptor.channel, binding);
    const name = sourceName(session, binding) ?? binding.by;
    // The layer's own block: a copy the legend folds with others is still read on its own.
    const block = session.styles.legendOf(layer.id).find((b) => b.channel === descriptor.channel);
    // The binding's palette, else the one the element paints with by default.
    const paletteId = binding.palette ?? block?.palette?.name;
    const palette = paletteId === undefined ? undefined : session.catalog.palettes().find((p) => p.id === paletteId);
    // Never empty, so two fields reading one source never share an accessible name -- except a
    // text field (Tooltip), whose words are the source's own values: it shows the source.
    // A pill with no swatch shows its detail in place of the source's name, so a shape or a
    // pattern by data shows the source ("Louvain"), never the property's own name.
    let detail: string | undefined = palette === undefined ? word : paletteWord(palette.id, palette.plainName);
    if (descriptor.accepts !== "color") {
        detail = undefined;
    }
    if (unresolved) {
        detail = "reads nothing";
    } else if (binding.range !== undefined) {
        detail = `${String(binding.range[0])} to ${String(binding.range[1])}`;
    }
    const list = block === undefined ? undefined : lineOfBlock(block);
    // The count always: "Louvain, 6 groups, Okabe-Ito"; "Degree, 1 to 36, Purple to yellow".
    let size: string | undefined;
    if (unresolved) {
        size = undefined;
    } else if (list?.kind === "categorical") {
        // The groups the binding reads, as its group list holds them: the legend keeps only the values that paint
        // something, so a model by data before any value is mapped to a model has rows for none of them.
        size = count(session.styles.groups(layer.id, binding.by).length, "group");
    } else if (list?.ends !== undefined) {
        size = `${list.ends[0]} to ${list.ends[1]}`;
    }
    const spoken = [name, size, detail === word ? undefined : detail].filter((w) => w !== undefined).join(", ");
    return { name, detail, spoken, list, fallback: palette?.colors };
}

/**
 * Several layers each on its own value, as the Layer source's pill and line draw them: one group
 * per layer, top first, read from graphty-element's `styles.layerGroups` as the popover reads them.
 * @param session - the element's session.
 * @param descriptor - the property.
 * @param source - each layer's value, and how many layers a write reaches.
 * @param source.values - each layer's value, top first.
 * @param source.count - how many layers a write reaches.
 * @returns the view.
 */
function layersView(
    session: GraphSession,
    descriptor: ChannelDescriptor,
    { values, count: reached }: Readonly<{ values: readonly LayerValue[]; count: number }>,
): BoundView {
    const { channel } = descriptor;
    const groups = session.styles.layerGroups(
        values.map((each) => each.id),
        layersBinding(session, descriptor, values),
        { channel },
    );
    // The line shows what the layers paint now: a layer painted over everywhere, or hidden, adds
    // nothing to the drawing, so it adds nothing to the line (the popover still lists it).
    const painting = groups.filter(
        (group) => !group.hidden && (session.styles.counts(group.value).painted[channel] ?? 0) > 0,
    );
    const list = lineOfLayers(descriptor, painting.length === 0 ? groups : painting);
    const isColor = descriptor.accepts === "color";
    const distinct = new Set(values.map((each) => (isColor ? hexOf(each.value) : null) ?? JSON.stringify(each.value)))
        .size;
    const none = reached - values.length;
    // "from each layer, 10 layers, 7 colors, 1 has no value": the guillemets are never spoken.
    const spoken = [
        "from each layer",
        count(reached, "layer"),
        count(distinct, isColor ? "color" : "value"),
        ...(none > 0 ? [`${String(none)} ${none === 1 ? "has" : "have"} no value`] : []),
    ].join(", ");
    return {
        name: LAYER_TOKEN,
        // The tooltip says what the name says ("from each layer, 10 layers"), in the same words.
        plain: "From each layer",
        tone: "component",
        // A color's pill shows only the name; this is its tooltip's second line.
        detail: isColor ? count(reached, "layer") : undefined,
        spoken,
        list,
    };
}

/**
 * The groups a property set for a few groups gives a value of their own, by value: "Box for 1
 * group", "Box for 2 groups, Star for 1 group".
 * @param descriptor - the property.
 * @param binding - its binding.
 * @returns the words.
 */
function entriesWords(descriptor: ChannelDescriptor, binding: DataBinding): string {
    const counts = new Map<string, number>();
    for (const entry of Object.values(binding.map ?? {})) {
        const words = valueWords(descriptor, entry);
        counts.set(words, (counts.get(words) ?? 0) + 1);
    }
    if (counts.size === 0) {
        return "No group has its own";
    }
    return [...counts]
        .map(
            ([words, n]) =>
                `${words.charAt(0).toUpperCase()}${words.slice(1)} for ${String(n)} ${n === 1 ? "group" : "groups"}`,
        )
        .join(", ");
}

/** One group a varied field's line draws: its name, its color, what it paints in words. */
interface LineEntry {
    readonly name: string;
    readonly color?: string;
    readonly words: string;
}

/**
 * What a varied field's second line draws, the same from one layer's legend block and from
 * several layers' own values, so both draw alike.
 */
interface LineList {
    /** Groups (chits, or words when none has a color), or a ramp (its ends). */
    readonly kind: "categorical" | "continuous";
    /** The groups in list order, Other left out; for a ramp, its colors. */
    readonly entries: readonly LineEntry[];
    /** The bucket the paint lumped the smaller groups into. */
    readonly other?: LineEntry;
    /** Groups the element left out of the entries (its row cap). */
    readonly hidden: number;
    /** A ramp's domain ends, as words. */
    readonly ends?: readonly [string, string];
    /** A number's output range. */
    readonly range?: readonly [number, number];
    /** A note for each non-neutral setting ("Log scale"), and the legend's facts. */
    readonly notes: readonly string[];
}

/** How many groups' paints a varied field's second line names, for a property that is not a color. */
const MAX_WORDS = 3;

/** Up to this many groups, the line draws a chit for every one; past it, the first `SHOWN_CHITS` and "+N". */
const ALL_CHITS = 6;

/** How many chits the line draws past `ALL_CHITS`, so "+N" is never "+1". */
const SHOWN_CHITS = 5;

/** The scales a varied field's second line says nothing about: the neutral ones. */
const NEUTRAL_SCALES: ReadonlySet<string> = new Set(["linear", "ordinal", "passthrough"]);

/**
 * One layer's legend block for a field, as its line draws it.
 * @param block - the block.
 * @returns the line's list.
 */
function lineOfBlock(block: LegendBlock): LineList {
    const notes = [
        ...(block.scale === undefined || NEUTRAL_SCALES.has(block.scale.kind)
            ? []
            : [`${SCALE_WORDS[block.scale.kind] ?? enumWords(block.scale.kind)} scale`]),
        // Painting over is the style tree's painted-over mark, not a note on the field.
        ...block.facts.flatMap((fact) => {
            const sentence = fact.code === "legend.painted-over" ? null : factSentence(fact);
            return sentence === null ? [] : [sentence.charAt(0).toUpperCase() + sentence.slice(1)];
        }),
    ];
    const entry = (swatch: LegendBlock["swatches"][number]): LineEntry => ({
        name: swatchName(block, swatch),
        color: swatch.color,
        words: paintWords(swatch) ?? swatchName(block, swatch),
    });
    if (block.kind === "categorical") {
        const other = block.swatches.find((s) => s.role === "other");
        return {
            kind: "categorical",
            entries: block.swatches.filter((s) => s.role !== "other").map(entry),
            ...(other === undefined ? {} : { other: entry(other) }),
            hidden: block.overflow?.hidden ?? 0,
            notes,
        };
    }
    const end = (n: number): string => String(Number(n.toPrecision(4)));
    const { range, domain } = block;
    return {
        kind: "continuous",
        entries: block.swatches.map(entry),
        hidden: 0,
        ...(range === undefined ? {} : { range: [range.min, range.max] as const }),
        ...(range !== undefined || domain === undefined ? {} : { ends: [end(domain.min), end(domain.max)] as const }),
        notes,
    };
}

/**
 * Several layers' groups (`styles.layerGroups`), as the line draws them: one entry per layer, top first.
 * @param descriptor - the property.
 * @param groups - the groups.
 * @returns the line's list.
 */
function lineOfLayers(descriptor: ChannelDescriptor, groups: readonly LayerGroup[]): LineList {
    return {
        kind: "categorical",
        entries: groups.map((group) => {
            const value = group.paints[descriptor.channel];
            const color = descriptor.accepts === "color" ? hexOf(value) : null;
            return { name: group.name, words: valueWords(descriptor, value), ...(color === null ? {} : { color }) };
        }),
        hidden: 0,
        notes: [],
    };
}

/**
 * The groups a line draws and how many it leaves to "+N": every one up to 6, else the first 5.
 * For words (no color), the first 3.
 * @param list - the line's list.
 * @returns the entries drawn and how many more there are.
 */
function shownOf(list: LineList): { readonly shown: readonly LineEntry[]; readonly more: number } {
    const total = list.entries.length + list.hidden;
    const colored = list.entries.some((e) => e.color !== undefined);
    let cap = MAX_WORDS;
    if (colored) {
        cap = total <= ALL_CHITS ? ALL_CHITS : SHOWN_CHITS;
    }
    const shown = list.entries.slice(0, cap);
    return { shown, more: total - shown.length };
}

/**
 * The groups a bound pill's line draws, each with its color or value in words, "and N more" past
 * the ones it draws: part of the pill's name, so a reader hears which group paints what without
 * reaching the chits, which are not controls. Empty for a ramp or a number.
 * @param descriptor - the property.
 * @param list - the line's list.
 * @returns the words.
 */
function groupWords(descriptor: ChannelDescriptor, list: LineList | undefined): string {
    if (list?.kind !== "categorical") {
        return "";
    }
    const { shown, more } = shownOf(list);
    const words = (e: LineEntry): string =>
        `${e.name} ${e.color === undefined ? e.words : valueWords(descriptor, e.color)}`;
    const entries = [...shown, ...(list.other === undefined ? [] : [list.other])].map(words).join(", ");
    return more > 0 ? `${entries} and ${String(more)} more` : entries;
}

/**
 * What a screen reader hears after a bound pill's name: a ramp's or a number's ends, then the
 * notes. A list of groups is in the name itself (`groupWords`).
 * @param list - the line's list.
 * @returns the words.
 */
function describedWords(list: LineList | undefined): string {
    if (list === undefined) {
        return "";
    }
    return [endsWords(list), ...list.notes].filter((w) => w !== "").join(", ");
}

/**
 * A ramp's or a number's ends, in words; a list of groups says its groups in the name instead.
 * @param list - the line's list.
 * @returns the words, or "".
 */
function endsWords(list: LineList): string {
    if (list.kind === "categorical") {
        return "";
    }
    if (list.range !== undefined) {
        return `From ${String(list.range[0])} to ${String(list.range[1])}`;
    }
    return list.ends === undefined ? "" : `From ${list.ends[0]} to ${list.ends[1]}`;
}

/** How wide a bound color's strip is at rest: a ramp, or up to four group colors side by side. */
const SWATCH_STRIP = 24;

/**
 * A bound color's strip: groups as hard stops, the first 4 in list order; a ramp as a gradient.
 * The strip never carries a count.
 * @param list - the line's list.
 * @param fallback - the palette's colors, when the list has none.
 * @returns the strip's background.
 */
function stripOf(list: LineList | undefined, fallback: readonly string[] | undefined): string {
    const painted = list?.entries.flatMap((e) => (e.color === undefined ? [] : [e.color])) ?? [];
    const colors = painted.length > 0 ? painted : fallback;
    if (colors === undefined || colors.length === 0) {
        return "var(--mantine-color-gray-5)";
    }
    return `linear-gradient(to right, ${(list?.kind === "categorical" ? chits(colors) : colors).join(", ")})`;
}

/**
 * Category colors as hard gradient stops, so each reads as its own chit: at most four, each at
 * least 6 px of the 24 px strip.
 * @param colors - the colors.
 * @returns the stops.
 */
function chits(colors: readonly string[]): string[] {
    const shown = colors.slice(0, 4);
    const step = 100 / shown.length;
    return shown.map((c, i) => `${c} ${String(i * step)}% ${String((i + 1) * step)}%`);
}
