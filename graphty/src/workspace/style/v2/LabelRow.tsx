/**
 * A label, external label or tooltip row in Style panel v2 (design/ui/style-panel-v2/design.md,
 * sections 2.4, 2.5, 5.1 and 7.3): its name, its words (fixed text, with a link to a field or a formatted string:
 * layout rule 9) as the main control, its settings button and its minus; then its Size and
 * color common lines. Added with "+", the row waits empty with its source list open, and nothing
 * is written until a source is picked or a line is set. Size and Color are drawn under it whether set or not.
 */

import "./labelRename.css";

import { ContextMenu, InlineRename } from "@graphty/compact-mantine";
import { type Channel, type ChannelDescriptor, MAIN_LABEL_ID } from "@graphty/graphty-element/catalog";
import type { LabelStyle } from "@graphty/graphty-element/schema";
import React, { useCallback, useEffect, useRef, useState } from "react";

import { CommandMenuItem } from "../../frame/menus";
import { GLYPHS } from "../../glyphs";
import { useWorkspace } from "../../state/WorkspaceContext";
import { IconButton } from "../IconButtons";
import { FORMATTED_STRING, SourcePicker } from "../LabelSection";
import { shownChannel } from "../offered";
import type { RowContext } from "../PropertyRow";
import { type DataBinding, type Line, lineIn, propose, type TemplateWrite, textBinding, writeIn } from "../row";
import { ValueField } from "../ValueField";
import { failureWords } from "../words";
import { LinkedControl } from "./DataLink";
import { FormattedText } from "./FormattedText";
import { IconAction } from "./IconAction";
import { entryOf, entryWords, listChannel, nameFree, writeEntry } from "./labelEntries";
import { LabelFieldLine, type LabelLineContext, type LabelPatch } from "./LabelFieldLine";
import { LabelPopover } from "./LabelPopover";
import {
    flatOf,
    LABEL_COVERED,
    LABEL_RUBRIC,
    type LabelField,
    labelFieldDescriptor,
    labelLineFields,
    type TextThing,
} from "./labelRubric";
import { sharedWhere, sourceText, styleOf } from "./labelWords";
import { unsetIn } from "./lineWrites";
import { pairedLines } from "./pairs";
import { LineFrame } from "./RubricLine";
import { RowSettings } from "./ThingLine";
import { setOn } from "./things";
import { ValueButton } from "./ValueButton";

/**
 * What the Text "+" item that added a label starts it as (owner, 2026-11-28): typed words, a data or calculated value,
 * or a formatted string.
 */
export type TextStart = "fixed" | "calculated" | "formatted";

/**
 * How a text source "+" just added opens: its list (of values only, for Calculated), its words' field, or its
 * formatted string's editor.
 * @param opensAtOnce - just added, waiting for its first value.
 * @param opensAs - what "+" added it as.
 * @param canFormat - whether it can hold a formatted string.
 * @returns what opens.
 */
function startOf(
    opensAtOnce: boolean,
    opensAs: TextStart | undefined,
    canFormat: boolean,
): { readonly list: boolean; readonly typing: boolean; readonly valuesOnly: boolean; readonly formats: boolean } {
    const starts = opensAtOnce ? opensAs : undefined;
    const formats = starts === "formatted" && canFormat;
    return {
        list: opensAtOnce && starts !== "fixed" && !formats,
        typing: starts === "fixed",
        valuesOnly: starts === "calculated",
        formats,
    };
}

/**
 * Whether a text source's list shows the data and calculated values alone: from Calculated, until it first closes.
 * @param open - whether the list is open.
 * @param initial - whether "+" added it as Calculated.
 * @returns whether it does.
 */
function useValuesOnly(open: boolean, initial: boolean): boolean {
    // on reload: fresh: request: a one-time list of values only
    const [only, setOnly] = useState(initial);
    useEffect(() => {
        if (!open) {
            setOnly(false);
        }
    }, [open]);
    return only;
}

/**
 * A source list's Formatted string row, or none while it lists the values alone.
 * @param valuesOnly - whether it lists the data and calculated values alone.
 * @param rows - the rows' handlers.
 * @param rows.onFormatted - picks Formatted string, where the label can hold one.
 * @returns the handlers the list gets.
 */
function withoutWords(
    valuesOnly: boolean,
    rows: { readonly onFormatted: (() => void) | undefined },
): { readonly onFormatted?: () => void } {
    return valuesOnly ? {} : rows;
}

/**
 * A label "+" added as Fixed text: its words' field takes focus once the closing "+" menu has handed focus back, so
 * typing replaces the words it shows.
 * @param box - holds the field.
 * @param on - whether it was added so.
 */
function useFocusOnStart(box: React.RefObject<HTMLElement | null>, on: boolean): void {
    useEffect(() => {
        if (!on) {
            return undefined;
        }
        const frame = requestAnimationFrame(() => {
            box.current?.querySelector("input")?.focus();
        });
        return () => {
            cancelAnimationFrame(frame);
        };
    }, [box, on]);
}

/**
 * A label "+" added as Formatted string: writes an empty formatted string once, then opens its editor.
 * @param formats - whether it was added so and can hold one.
 * @param onTemplate - writes the formatted string.
 * @param onWritten - opens the editor.
 * @param fail - reports a failed write.
 */
function useFormattedStart(
    formats: boolean,
    onTemplate: ((binding: TemplateWrite) => Promise<unknown>) | undefined,
    onWritten: () => void,
    fail: (error: unknown) => void,
): void {
    const started = useRef(false);
    useEffect(() => {
        if (!formats || onTemplate === undefined || started.current) {
            return;
        }
        started.current = true;
        onTemplate({ template: [""] })
            .then(onWritten)
            .catch(fail);
    }, [formats, onTemplate, onWritten, fail]);
}

/**
 * The text source (R12, layout rule 9): the words' own field, fixed by default, and its link, whose list picks a
 * field or a formatted string; linked, the line names its source and the link's list holds Unlink.
 * @param props - Component props
 * @param props.ctx - the row
 * @param props.kind - the text thing
 * @param props.title - its name with its kind ("Node label")
 * @param props.opensAtOnce - just added: the list opens at once
 * @param props.opensAs - what "+" added it as: its words' field, its list of values only, or its formatted string
 * @param props.words - where the words come from now, if anywhere
 * @param props.also - where the label sits, said after its source when another label reads the same one
 * @param props.onWrite - writes picked or typed words
 * @param props.entry - a further label's id, when the row edits one
 * @param props.onTemplate - writes a formatted string; left out, the list has no Formatted string
 * @returns The control
 */
function TextSource({
    ctx,
    kind,
    title,
    opensAtOnce,
    opensAs,
    words,
    also,
    onWrite,
    entry,
    onTemplate,
}: Readonly<{
    ctx: RowContext;
    kind: TextThing;
    title: string;
    opensAtOnce: boolean;
    opensAs?: TextStart;
    words: Line | undefined;
    also: string;
    onWrite: (write: { readonly value: string } | { readonly binding: DataBinding }) => Promise<unknown>;
    entry: string | undefined;
    onTemplate?: (binding: TemplateWrite) => Promise<unknown>;
}>): React.JSX.Element {
    const { store } = useWorkspace();
    // What "+" added it as, while it waits for its first value.
    const start = startOf(opensAtOnce, opensAs, onTemplate !== undefined);
    // on reload: fresh: pointer: a pop-over held open by its control
    const [open, setOpen] = useState(start.list);
    // on reload: fresh: in flight: typed text not yet written
    const [typing, setTyping] = useState(start.typing);
    // Added as Calculated: its list opens on the data and calculated values alone, once.
    const valuesOnly = useValuesOnly(open, start.valuesOnly);
    // on reload: fresh: pointer: the formatting pop-over held open by its control
    const [formatting, setFormatting] = useState(false);
    const { session } = ctx;
    const source = sourceText(ctx, words);
    // Two labels that read one source say where each sits ("Node id, above").
    const said = words?.template === undefined ? source : FORMATTED_STRING;
    const shown = also === "" || said === "" ? said : `${said}, ${also}`;
    const bound = words?.binding !== undefined;
    const typed = words !== undefined && !bound && words.template === undefined && typeof words.value === "string";
    const fail = useCallback(
        (error: unknown): void => {
            store.set({ notice: { message: failureWords(title, "changed", error), error: true } });
        },
        [store, title],
    );
    const openFormatting = useCallback(() => {
        setFormatting(true);
    }, []);
    useFormattedStart(start.formats, onTemplate, openFormatting, fail);
    const box = useRef<HTMLDivElement>(null);
    useFocusOnStart(box, start.typing);
    const descriptor = shownChannel(session, ctx.side, kind.words, true);
    const template = words?.templateBinding;
    const linked = bound || template !== undefined;
    const linkLabel = `${title} by data`;
    // Layout rule 9: the words are fixed by default, the line holding them; once linked (a field or a formatted
    // string) it names its source, and its link, drawn linked, holds Unlink, which opens the words' field again.
    const control =
        (!linked || typing) && descriptor !== undefined ? (
            <div ref={box} style={{ display: "contents" }}>
                <ValueField
                    descriptor={descriptor}
                    label={`${title} text`}
                    value={typed ? source : undefined}
                    shown={undefined}
                    onChange={(next) => {
                        setTyping(false);
                        onWrite({ value: String(next) }).catch(fail);
                    }}
                />
            </div>
        ) : (
            <ValueButton
                label={`${title} source`}
                // Never empty (owner's input rules): with no source picked yet, the label draws no words.
                words={shown === "" ? NO_WORDS : shown}
                opens="dialog"
                expanded={open}
                // The source opens the link's list, where Formatted string opens its editor.
                onClick={() => {
                    setOpen(true);
                }}
            />
        );
    const link = (
        <SourcePicker
            target={ctx.side}
            channel={kind.words}
            title={title}
            opened={open}
            onOpenChange={setOpen}
            inUse={bound ? [words.binding.by] : []}
            formattedInForce={template !== undefined}
            before={
                linked && (
                    <IconButton
                        label={`Unlink ${title.toLowerCase()}`}
                        glyph="unlink"
                        onClick={() => {
                            setOpen(false);
                            // The words' field opens once the closing list has handed focus back.
                            requestAnimationFrame(() => {
                                setTyping(true);
                            });
                        }}
                    />
                )
            }
            {...withoutWords(valuesOnly, {
                onFormatted:
                    onTemplate === undefined
                        ? undefined
                        : () => {
                              setOpen(false);
                              // A new formatted string starts from what the label draws now: its value, else its words.
                              if (template === undefined) {
                                  onTemplate({ template: [startLine(words, source)] }).catch(fail);
                              }
                              requestAnimationFrame(() => {
                                  setFormatting(true);
                              });
                          },
            })}
            onPick={(choice) => {
                setOpen(false);
                setTyping(false);
                const proposal = propose(session, choice, kind.words);
                if (proposal.ok) {
                    onWrite({ binding: textBinding(session, proposal.binding) }).catch(fail);
                }
            }}
        >
            <IconAction
                label={linkLabel}
                glyph="link"
                aria-haspopup="dialog"
                aria-expanded={open}
                data-linked={linked ? "" : undefined}
            />
        </SourcePicker>
    );
    const line = <LinkedControl control={control} link={link} />;
    if (onTemplate === undefined) {
        return line;
    }
    return (
        <div style={{ position: "relative", flex: 1, minWidth: 0 }}>
            {line}
            <FormattedText
                ctx={ctx}
                channel={kind.words}
                title={title}
                binding={template}
                entry={entry}
                opened={formatting}
                onOpenChange={setFormatting}
                onWrite={(next) => {
                    onTemplate(next).catch(fail);
                }}
            />
        </div>
    );
}

/**
 * A new formatted string's first line: what the label draws now, its value as `{path}`, else its typed words.
 * @param words - where the words come from now.
 * @param source - the typed words, when they are.
 * @returns the line.
 */
function startLine(words: Line | undefined, source: string): string {
    if (words?.binding !== undefined) {
        return `{${words.binding.by}}`;
    }
    return typeof words?.value === "string" ? source : "";
}

/** The text channels graphty-element draws a formatted string (`{ template }`) on. */
const FORMATTED_CHANNELS: ReadonlySet<Channel> = new Set(["node.label", "edge.label", "node.tooltip"]);

/**
 * What writes a formatted string, where the label can hold one: the main label, edge label or tooltip, or a further
 * label's words (its text address), of one row or of several edited together.
 * @param ctx - the row.
 * @param kind - the text thing.
 * @param entry - the further label's id, if it is one.
 * @returns the writer, or undefined.
 */
function formattedWriter(
    ctx: RowContext,
    kind: TextThing,
    entry: string | undefined,
): ((binding: TemplateWrite) => Promise<unknown>) | undefined {
    if (!FORMATTED_CHANNELS.has(kind.words) || (entry !== undefined && ctx.many !== undefined)) {
        return undefined;
    }
    if (entry !== undefined) {
        return (binding) => writeEntry(ctx, entry, { binding });
    }
    return (binding) => writeIn(ctx, kind.words, binding);
}

/** What a label source reads while it has none: the label draws no words. */
const NO_WORDS = "No words";

/** Props for LabelRow. */
interface LabelRowProps {
    readonly ctx: RowContext;
    readonly kind: TextThing;
    /** The thing's name ("Label"). */
    readonly name: string;
    /** Its name with its kind ("Node label"). */
    readonly title: string;
    /** Every channel of the thing. */
    readonly channels: readonly Channel[];
    /** Just added with "+", waiting for its source. */
    readonly pending: boolean;
    /** What "+" added it as, while it waits for its source. */
    readonly opensAs?: TextStart;
    /** Its Switch to, when it has kinds (a node's Label: Text or Glyph). */
    readonly member?: React.ReactNode;
    readonly removeLabel: string;
    readonly onRemove: () => void;
    /** A further label's id (labelEntries.ts): the row edits that entry of the label list, not the main label. */
    readonly entry?: string;
    /** Whether its settings pop-over is open: held by the row, so a change of kind keeps it open. */
    readonly open?: boolean;
    readonly onOpenChange?: (open: boolean) => void;
}

/**
 * The fields graphty-element says a written field needs beside it to draw (`LabelStyleFieldDescriptor.needs`: an
 * alignment moves a one-line label only in a box wider than its words), for the partners the style does not set.
 * @param style - the layer's label style as written.
 * @param patch - the fields being written.
 * @returns the partners' values.
 */
function partnersOf(style: Readonly<LabelStyle>, patch: LabelPatch): LabelPatch {
    const set = (field: string): boolean => (style as Readonly<Record<string, unknown>>)[field] !== undefined;
    return Object.fromEntries(
        Object.entries(patch)
            .filter(([, value]) => value !== undefined)
            .flatMap(([field]) => labelFieldDescriptor(field as LabelField)?.needs ?? [])
            .filter((need) => !set(need.field) && !(need.field in patch))
            .map((need) => [need.field, need.value]),
    );
}

/**
 * One text thing's row: see the file header.
 * @param props - Component props
 * @param props.ctx - see LabelRowProps
 * @param props.kind - see LabelRowProps
 * @param props.name - see LabelRowProps
 * @param props.title - see LabelRowProps
 * @param props.channels - see LabelRowProps
 * @param props.pending - see LabelRowProps
 * @param props.opensAs - see LabelRowProps
 * @param props.member - see LabelRowProps
 * @param props.removeLabel - see LabelRowProps
 * @param props.onRemove - see LabelRowProps
 * @param props.entry - see LabelRowProps
 * @param props.open - see LabelRowProps
 * @param props.onOpenChange - see LabelRowProps
 * @returns The row and its common lines
 */
export function LabelRow({
    ctx,
    kind,
    name,
    title,
    channels,
    pending,
    opensAs,
    member,
    removeLabel,
    onRemove,
    entry,
    open,
    onOpenChange,
}: LabelRowProps): React.JSX.Element {
    const { store } = useWorkspace();
    // on reload: fresh: in flight: a rename under way
    const [renaming, setRenaming] = useState(false);
    const styleLine = entry === undefined ? lineIn(ctx, kind.style) : undefined;
    const style = entry === undefined ? styleOf(styleLine) : (entryOf(ctx, entry)?.style ?? {});
    const words = entry === undefined ? lineIn(ctx, kind.words) : entryWords(ctx, entry);
    const writeWords = (next: { readonly value: string } | { readonly binding: DataBinding }): Promise<unknown> =>
        entry === undefined
            ? writeIn(ctx, kind.words, next, {}, true)
            : writeEntry(ctx, entry, "binding" in next ? { binding: next.binding } : { text: next.value });
    const write = (patch: LabelPatch, drop: readonly Channel[] = []): void => {
        const next = Object.fromEntries(
            Object.entries({ ...partnersOf(style, patch), ...style, ...patch }).filter(
                ([, value]) => value !== undefined,
            ),
        ) as LabelStyle;
        const held = drop.filter((channel) => setOn(ctx, channel));
        let done: Promise<unknown>;
        if (entry !== undefined) {
            // A further label's style lives in its entry; it has no channels of its own to drop.
            done = writeEntry(ctx, entry, { style: next });
        } else if (Object.keys(next).length === 0) {
            done = unsetIn(ctx, [kind.style, ...held]);
        } else if (
            held.length > 0 &&
            ctx.many === undefined &&
            styleLine !== undefined &&
            !styleLine.layer.locked &&
            held.every((channel) => lineIn(ctx, channel)?.layer.id === styleLine.layer.id)
        ) {
            // The style keeps other fields: write it and take the dropped channels off, one undo step.
            const { id } = styleLine.layer;
            done = ctx.session.transaction(`changing ${title.toLowerCase()}`, async (tx) => {
                const own = tx.styles.get(id);
                const keep = <T,>(
                    record: Readonly<Partial<Record<Channel, T>>> | undefined,
                ): Partial<Record<Channel, T>> =>
                    Object.fromEntries(Object.entries(record ?? {}).filter(([c]) => !held.includes(c as Channel)));
                await tx.styles.update(
                    id,
                    { set: { ...keep(own?.set), [kind.style]: next }, encode: keep(own?.encode) },
                    { keepEmpty: true },
                );
            });
        } else {
            // ponytail: dropped channels on another layer, or several rows, go in a second undo step.
            done = writeIn(ctx, kind.style, { value: next }).then(() => unsetIn(ctx, held));
        }
        done.catch((error: unknown) => {
            store.set({ notice: { message: failureWords(title, "changed", error), error: true } });
        });
    };
    // A further label's lines are its entry's fields (`node.labels.<id>.<field>`), with no channels of their own.
    const label: LabelLineContext =
        entry === undefined
            ? { ctx, kind, title, style, write }
            : {
                  ctx,
                  kind: { ...kind, style: listChannel(ctx.side) },
                  title,
                  style,
                  write,
                  address: `${ctx.side}.labels.${entry}`,
              };
    // Each field's own channel a line draws in its place.
    const flats = new Set(
        [...LABEL_COVERED].flatMap((field) => {
            const flat = flatOf(ctx.side, label.kind.style, field);
            return flat === undefined ? [] : [flat];
        }),
    );
    // The thing's other set channels (a tooltip's size, an external label's offset): today's fields in Main.
    const others = channels.flatMap((channel): ChannelDescriptor[] => {
        if (
            channel === kind.words ||
            channel === kind.style ||
            channel === kind.distance ||
            flats.has(channel) ||
            !setOn(ctx, channel)
        ) {
            return [];
        }
        const descriptor = shownChannel(ctx.session, ctx.side, channel, true);
        return descriptor?.renderable === true ? [descriptor] : [];
    });
    const common = new Set(LABEL_RUBRIC.common.flatMap((line) => labelLineFields(line)));
    const commonFlats = new Set([...common].map((field) => flatOf(ctx.side, label.kind.style, field)));
    const changed =
        others.length > 0 ||
        Object.keys(style).some((field) => field !== "look" && !common.has(field as keyof LabelStyle)) ||
        [...flats].some((flat) => !commonFlats.has(flat) && setOn(ctx, flat));
    // A field set in the style or through its own channel; each field once, the unit lines left to the pop-over.
    const fieldSet = (field: LabelField): boolean => {
        const flat = flatOf(ctx.side, label.kind.style, field);
        return (
            (style as Readonly<Record<string, unknown>>)[field] !== undefined ||
            (flat !== undefined && setOn(ctx, flat))
        );
    };
    const seen = new Set<LabelField>();
    const setLines = [
        ...LABEL_RUBRIC.common,
        ...LABEL_RUBRIC.main,
        ...LABEL_RUBRIC.groups.flatMap((group) => group.lines),
    ].filter((line) => {
        const fields = labelLineFields(line);
        // A Unit shares its number's line (layout rule 8): drawn beside the row's Size, as its part.
        if (line.beside === true && LABEL_RUBRIC.common.includes(line)) {
            return true;
        }
        if (
            line.unit !== undefined ||
            fields.some((field) => seen.has(field)) ||
            // Size and Color are drawn on the row set or not (ia-design 2); every other line once set.
            (!fields.some((field) => fieldSet(field)) && !LABEL_RUBRIC.common.includes(line))
        ) {
            return false;
        }
        fields.forEach((field) => seen.add(field));
        return true;
    });
    const settings = (
        <RowSettings
            label={`${title} settings`}
            title={title}
            changed={changed}
            opened={open}
            onOpenChange={onOpenChange}
        >
            <LabelPopover label={label} others={others} first={member} />
        </RowSettings>
    );
    const frame = (
        <LineFrame
            line={entry === undefined ? kind.words : `${ctx.side}.labels.${entry}.text`}
            name={name}
            set
            rule="R12"
            control={
                <TextSource
                    ctx={ctx}
                    kind={kind}
                    title={title}
                    opensAtOnce={pending && words === undefined}
                    opensAs={opensAs}
                    words={words}
                    also={sharedWhere(ctx, kind, entry)}
                    onWrite={writeWords}
                    entry={entry}
                    onTemplate={formattedWriter(ctx, kind, entry)}
                />
            }
            modifier={settings}
            removeName={removeLabel}
            onRemove={onRemove}
        />
    );
    // A label is renamed in place (its entry's name; the main label's is the entry with its id): a double-click on
    // its name, F2 on the row, or the row's menu (a right-click, a touch held, Shift+F10). An empty name, its own or
    // another label's writes nothing. A tooltip or an external label keeps its thing's name.
    const named = entry ?? (kind.list === undefined ? undefined : MAIN_LABEL_ID);
    const rename = (typed: string): void => {
        setRenaming(false);
        const next = typed.trim();
        if (named === undefined || !nameFree(ctx, named, next)) {
            return;
        }
        writeEntry(ctx, named, { name: next }).catch((error: unknown) => {
            store.set({ notice: { message: failureWords(title, "renamed", error), error: true } });
        });
    };
    const startRename = (): void => {
        setRenaming(true);
    };
    const head =
        named === undefined ? (
            frame
        ) : (
            <ContextMenu
                target={
                    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- only catches a double-click on the name and F2 bubbling from the row's own controls; the menu's Rename is the keyboard and touch door
                    <div
                        className="sp2-label-head"
                        data-renaming={renaming ? "" : undefined}
                        onDoubleClick={(event) => {
                            if ((event.target as Element).closest('[data-testid="control-group-label"]') !== null) {
                                startRename();
                            }
                        }}
                        onKeyDown={(event) => {
                            if (event.key === "F2") {
                                event.preventDefault();
                                startRename();
                            }
                        }}
                    >
                        {renaming ? (
                            <InlineRename
                                value={name}
                                label={`${title} name`}
                                onCommit={rename}
                                onCancel={() => {
                                    setRenaming(false);
                                }}
                            />
                        ) : null}
                        {frame}
                    </div>
                }
            >
                <CommandMenuItem
                    icon={<GLYPHS.rename size={14} aria-hidden />}
                    label="Rename"
                    shortcut="F2"
                    reason={null}
                    onRun={startRename}
                />
            </ContextMenu>
        );
    return (
        <>
            {head}
            {/* Every line of the label the layer sets, in the pop-over's order, named (design 2.5). */}
            {pairedLines(
                setLines,
                (line, half) => (
                    <LabelFieldLine
                        key={`${line.field}-${line.name ?? ""}`}
                        label={label}
                        line={line}
                        named
                        half={half}
                    />
                ),
                () => true,
                (line) => `${line.field}-${line.name ?? ""}`,
            )}
        </>
    );
}
