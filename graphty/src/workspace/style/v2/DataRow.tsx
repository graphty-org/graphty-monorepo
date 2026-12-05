/**
 * A Pie, Stripes, Chart or Record row drawing from data. The row shows what draws: its fixed values, or the parts its
 * data draws as swatches. Its link icon is the one way to add data: it opens the add list (columns, a Graph value,
 * columns starting with a name), whose checks draw on the Graph as they are picked and are one undo step on Done
 * (Escape takes them back). Each entry is a line under the row holding the one control that picks what it reads; the
 * row's pop-over lists every part (each column, or each word of a list) with its color, name and opacity. Every write is
 * one `styles.update` of the spec (`dataEntries.ts`); graphty-element counts, formats and colors, and the panel shows
 * its facts (`styles.dataFacts`).
 */

import { DataFieldPicker, PanelField, PopoutButton } from "@graphty/compact-mantine";
import {
    type Channel,
    type DataChannel,
    type DataEntry,
    type DataEntryFact,
    type DataFacts,
    formatValue,
    type GraphMeasure,
    writeChannelList,
} from "@graphty/graphty-element/catalog";
import type { HistoryStepId, NodeId } from "@graphty/graphty-element/session";
import { Button, Group, Tooltip } from "@mantine/core";
import React, { useId, useRef, useState } from "react";

import { GLYPHS } from "../../glyphs";
import { useWorkspace } from "../../state/WorkspaceContext";
import { shownChannel } from "../offered";
import type { RowContext } from "../PropertyRow";
import { dataUndrawnWords, graphValueWords } from "../words";
import { CalculateLines } from "./CalculatePopover";
import {
    draftAfter,
    entryId,
    entryName,
    failed,
    fieldsFor,
    holderOf,
    moved,
    NONE,
    partKey,
    plainKeys,
    pruned,
    sampleFacts,
    setWith,
    type Spec,
    specOf,
    word,
    writeSpec,
} from "./dataEntries";
import { ColorChip, DataGroups, EmptyLine, KeepLine, PaletteLine, TrackLine } from "./DataGroups";
import { BesidePopover, CommitText, InfoTip, OpacityLine, PopLine, PopPair, Segments, WordNumber } from "./dataLines";
import { FormatLines, MissingLine } from "./FormatPopover";
import { PointPair } from "./ItemFields";
import { coordinateDescriptor, firstColors, LISTS, type ListSpec } from "./lists";
import { lineFor } from "./rubric";
import { LineFrame, RubricLine } from "./RubricLine";
import { RowSettings } from "./ThingLine";
import { ValueButton } from "./ValueButton";

/**
 * The first fixed values a thing gets back when the reader unlinks it: a list thing's first item (stripes' first
 * two, as "+" Stripes writes: one band would read as a plain fill).
 * @param ctx - the row.
 * @param thing - the thing's id.
 * @param start - the thing's start channel.
 * @returns the values.
 */
function fixedStart(ctx: RowContext, thing: string, start: Channel): Partial<Record<Channel, string>> {
    const list: ListSpec | undefined = Object.hasOwn(LISTS, thing) ? LISTS[thing] : undefined;
    if (list === undefined) {
        return start === "node.shapeTexts" ? { "node.shapeTexts": '[["Field 1"]]' } : {};
    }
    const out: Partial<Record<Channel, string>> = {
        [list.colors]: writeChannelList(list.colors, firstColors(ctx).slice(0, thing === "stripes" ? 2 : 1)),
    };
    for (const each of list.numbers) {
        if (each.name === "Value") {
            out[each.channel] = "1";
        }
    }
    return out;
}

/** What the sample line asks graphty-element for. */
type Find = "next" | "undrawn" | "missing";

/** A new Graph value's first definition: a count of the node's edges, which Calculate then edits. */
const NEW_MEASURE: GraphMeasure = { over: "edges", measure: "count" };
/** A new Graph value entry. */
const NEW_GRAPH: DataEntry = { graph: NEW_MEASURE };
/** The add list's and an entry's picker's row that makes a Graph value (it opens Calculate). */
const GRAPH_ROW = { id: "graph", label: "Graph value..." } as const;

/** The add list's draft: the spec as it stood when the first pick was made, and the step its picks merge into. */
interface Draft {
    readonly base: Spec | undefined;
    step: HistoryStepId | undefined;
}

/**
 * The row's add list, opened by its link icon (layout rule 9): the one place entries are added. The columns and
 * results not yet in the list, a Graph value (opening Calculate) and, always at its foot, columns starting with a name.
 * Each check draws on the Graph at once, every check of one opening merged into one undo step; Done (or a click
 * outside) keeps them and Escape takes them back. Unlink returns the thing to its fixed values. A Record's "Text" adds
 * a fixed text entry and keeps the list open.
 * @param props - Component props
 * @param props.ctx - the row
 * @param props.channel - the data channel
 * @param props.title - the thing's name
 * @param props.picking - just added: the list opens at once
 * @param props.onGraph - opens a new Graph value's Calculate
 * @param props.onUnlink - returns the thing to its fixed values
 * @returns The link and its list
 */
function AddPicker({
    ctx,
    channel,
    title,
    picking,
    onGraph,
    onUnlink,
}: Readonly<{
    ctx: RowContext;
    channel: DataChannel;
    title: string;
    picking: boolean;
    onGraph: () => void;
    onUnlink: () => void;
}>): React.JSX.Element {
    const { store } = useWorkspace();
    const spec = specOf(ctx, channel);
    // on reload: fresh: in flight: the entries this opening added, drawn but not yet kept
    const [added, setAdded] = useState<readonly DataEntry[]>([]);
    // on reload: fresh: pointer: the list held open by the link
    const [open, setOpen] = useState(picking);
    const draft = useRef<Draft | null>(null);
    const chain = useRef<Promise<void>>(Promise.resolve());
    const { session } = ctx;
    const newest = (): HistoryStepId | undefined => session.history.steps[session.history.position - 1]?.id;
    // Takes back what this opening drew, while it is still the newest step.
    const takeBack = async (held: Draft): Promise<void> => {
        if (held.step !== undefined && newest() === held.step) {
            await session.undo();
        }
        held.step = undefined;
    };
    const draw = (next: readonly DataEntry[]): void => {
        draft.current ??= { base: spec, step: undefined };
        const held = draft.current;
        setAdded(next);
        chain.current = chain.current
            .then(async () => {
                const layer = holderOf(ctx, channel);
                if (layer === undefined) {
                    return;
                }
                if (next.length === 0 && held.base === undefined) {
                    await takeBack(held);
                    return;
                }
                const written: Spec = { ...held.base, entries: [...(held.base?.entries ?? []), ...next] };
                const after = held.step !== undefined && newest() === held.step ? held.step : undefined;
                await session.transaction(
                    `changing ${title.toLowerCase()}`,
                    async (tx) => {
                        const now = tx.styles.get(layer.id) ?? layer;
                        await tx.styles.update(layer.id, { set: setWith(now, channel, written) }, { keepEmpty: true });
                    },
                    after === undefined ? {} : { after },
                );
                held.step = after ?? newest();
            })
            .catch(failed(store, title));
    };
    const keep = (): void => {
        draft.current = null;
        setAdded([]);
    };
    // While picking, what the list opened on: the picks drawn since are the draft's, still checked in the list.
    const held = (draft.current === null ? spec : draft.current.base)?.entries ?? [];
    // The columns and patterns already listed when the list opened; a Graph value, Text or Value is never a field.
    const inList = new Set(
        held.filter((entry) => "field" in entry || "pattern" in entry).map((entry, at) => entryId(entry, at)),
    );
    const record = channel === "node.recordData";
    const label = `${title} by data`;
    return (
        <DataFieldPicker
            multiple
            defaultOpened={picking}
            label={`${title} data`}
            fields={fieldsFor(session, channel, added).filter((field) => !inList.has(field.id))}
            values={added.map((entry, at) => entryId(entry, at))}
            actions={[
                ...(spec === undefined ? [] : [{ id: "unlink", label: "Unlink", icon: <GLYPHS.unlink size={14} /> }]),
                ...(record ? [{ id: "text", label: "Text", keepsOpen: true }] : [GRAPH_ROW]),
            ]}
            matchHint={!record}
            matchExcept={false}
            onOpenChange={setOpen}
            trigger={
                // The Tooltip passes the trigger's click and ref to the button, but not its ARIA: it states its own.
                <Tooltip label={label}>
                    <PopoutButton
                        icon={<GLYPHS.link size={14} aria-hidden />}
                        aria-label={label}
                        aria-haspopup="dialog"
                        aria-expanded={open}
                        // Layout rules 9 and 12: a calculated value's link is drawn in the brand ink, shown at rest.
                        data-linked={spec === undefined ? undefined : ""}
                    />
                </Tooltip>
            }
            onChange={(checked) => {
                draw(draftAfter(added, checked));
            }}
            onMatch={(query) => {
                draw([...added, { pattern: query }]);
            }}
            onAction={(id) => {
                if (id === "text") {
                    draw([...added, { text: "Text" }]);
                    return;
                }
                keep();
                if (id === "unlink") {
                    onUnlink();
                } else {
                    onGraph();
                }
            }}
            onDone={keep}
            onCancel={() => {
                const back = draft.current;
                keep();
                if (back !== null) {
                    chain.current = chain.current.then(async () => takeBack(back)).catch(failed(store, title));
                }
            }}
        />
    );
}

/**
 * A row's words when it draws no colors (a record): its entries' names, or "None" with none.
 * @param ctx - the row.
 * @param entries - the entries.
 * @returns the words.
 */
function namesOf(ctx: RowContext, entries: readonly DataEntry[]): string {
    return entries.length === 0 ? NONE.label : entries.map((entry) => entryName(ctx.session, entry)).join(", ");
}

/**
 * The parts graphty-element draws for the sample, as the swatches a row's or the Slices line's button shows.
 * @param facts - the sample's facts.
 * @returns the CSS background, or "" with none.
 */
function partSwatches(facts: DataFacts | undefined): string {
    const colors = (facts?.categories ?? [])
        .filter((each) => each.role !== "missing" && each.unseen !== true)
        .map((each) => each.color);
    const stops = colors.flatMap((color, at) => [
        `${color} ${String((at / colors.length) * 100)}%`,
        `${color} ${String(((at + 1) / colors.length) * 100)}%`,
    ]);
    return colors.length === 0 ? "" : `linear-gradient(to right, ${stops.join(", ")})`;
}

/** Which pop-over an Entry pop-over has open beside it. */
type Beside = "calculate" | "format" | null;

/** What an entry pop-over's lines read and write. */
interface EntryArgs {
    readonly ctx: RowContext;
    readonly channel: DataChannel;
    readonly entry: DataEntry;
    readonly fact: DataEntryFact | undefined;
    readonly name: string;
    readonly put: (next: DataEntry) => void;
    readonly beside: Beside;
    readonly setBeside: (open: Beside) => void;
}

/**
 * The entry's options beside its source, for a write that changes its source.
 * @param entry - the entry.
 * @returns its options.
 */
function optionsOf(entry: DataEntry): Partial<DataEntry> {
    const { label, format, color, missing, each, at, style, opacity } = entry;
    return Object.fromEntries(
        Object.entries({ label, format, color, missing, each, at, style, opacity }).filter(([, v]) => v !== undefined),
    );
}

/**
 * An entry's one source control, on its line under the row and nowhere else (one path to any control): a Field's or a
 * pattern's picker, whose "Graph value..." row makes it a Graph value (opening Calculate beside), a Graph value's
 * picker naming it (its row opens Calculate again, a field switches it back), a fixed Value or Text.
 * @param props - Component props
 * @param props.args - the entry
 * @returns The control
 */
function SourceControl({ args }: Readonly<{ args: EntryArgs }>): React.JSX.Element {
    const { ctx, channel, entry, name, put, beside, setBeside } = args;
    // The Calculate pop-over a Graph value opens.
    const calculateId = useId();
    if ("field" in entry || "pattern" in entry || "graph" in entry) {
        const graph = "graph" in entry;
        const own = graph ? [{ id: "graph", label: graphValueWords(entry.graph) }] : [GRAPH_ROW];
        let actionValue: string | undefined;
        if ("pattern" in entry) {
            actionValue = "pattern";
        } else if (graph) {
            actionValue = "graph";
        }
        return (
            <>
                <DataFieldPicker
                    label="Field"
                    fields={fieldsFor(ctx.session, channel, []).filter((field) => field.group !== "Calculated")}
                    value={"field" in entry ? entry.field : null}
                    actionValue={actionValue}
                    actions={["pattern" in entry ? [{ id: "pattern", label: name }] : [], own].flat()}
                    onAction={(id) => {
                        if (id !== "graph") {
                            return;
                        }
                        if (!graph) {
                            put({ ...optionsOf(entry), ...NEW_GRAPH });
                        }
                        setBeside("calculate");
                    }}
                    onChange={(next) => {
                        if (next !== null) {
                            put({ ...optionsOf(entry), field: next });
                        }
                    }}
                />
                {graph ? (
                    <BesidePopover
                        id={calculateId}
                        title="Calculate"
                        opened={beside === "calculate"}
                        onOpenChange={(open) => {
                            setBeside(open ? "calculate" : null);
                        }}
                    >
                        <CalculateLines
                            session={ctx.session}
                            graph={entry.graph}
                            put={(next) => {
                                put({ ...optionsOf(entry), graph: next });
                            }}
                        />
                    </BesidePopover>
                ) : null}
            </>
        );
    }
    if ("value" in entry) {
        return (
            <PanelField
                label="Value"
                kind="number"
                width="fill"
                value={entry.value}
                onChange={(next) => {
                    put({ ...optionsOf(entry), value: Number(next) });
                }}
            />
        );
    }
    return (
        <CommitText
            label="Text"
            value={"text" in entry ? entry.text : ""}
            unset="Text"
            onCommit={(words) => {
                put({ ...optionsOf(entry), text: words });
            }}
        />
    );
}

/**
 * The Entry pop-over's "Each value" line, for a list field: Count or Equal share for a pie's or chart's words (a
 * record's: Count, Once or All), Each item or one statistic for numbers.
 * @param props - Component props
 * @param props.args - the entry
 * @returns The line, or nothing for an entry that does not spread
 */
function EachLine({ args }: Readonly<{ args: EntryArgs }>): React.JSX.Element | null {
    const { ctx, channel, entry, put } = args;
    // Whether the field holds lists, and of what, is the column's (graphty-element's `spread`), never one node's.
    const spread =
        "field" in entry
            ? ctx.session.data.readableValues().find((each) => each.path === entry.field && each.on === "node")?.spread
            : undefined;
    if (spread === undefined) {
        return null;
    }
    const words = spread === "categories";
    // A record writes a list of words as text (graphty-element counts it): counted, each word once, or every item.
    const record = channel === "node.recordData";
    const about = words
        ? "Count: each word's part is as large as the times the word appears. Equal share: every word the same size."
        : "Each item: every number of the list is its own part. Sum, Mean, Min, Max: one part from all of them.";
    return (
        <PopLine line="entry.each" name="Each value" modifier={<InfoTip about="Each value" text={about} />}>
            {words && record ? (
                <Segments
                    label="Each value"
                    value={entry.each === "equal" || entry.each === "items" ? entry.each : "count"}
                    options={[
                        ["count", "Count"],
                        ["equal", "Once"],
                        ["items", "All"],
                    ]}
                    onPick={(next) => {
                        put({ ...entry, each: next === "count" ? undefined : (next as DataEntry["each"]) });
                    }}
                />
            ) : null}
            {words && !record ? (
                <Segments
                    label="Each value"
                    value={entry.each === "equal" ? "equal" : "count"}
                    options={[
                        ["count", "Count"],
                        ["equal", "Equal share"],
                    ]}
                    onPick={(next) => {
                        put({ ...entry, each: next === "equal" ? "equal" : undefined });
                    }}
                />
            ) : null}
            {words ? null : (
                <PanelField
                    label="Each value"
                    kind="select"
                    width="fill"
                    value={entry.each ?? "items"}
                    data={[
                        { value: "items", label: "Each item" },
                        { value: "sum", label: "Sum" },
                        { value: "mean", label: "Mean" },
                        { value: "min", label: "Min" },
                        { value: "max", label: "Max" },
                    ]}
                    onChange={(next) => {
                        put({ ...entry, each: next === "items" ? undefined : (String(next) as DataEntry["each"]) });
                    }}
                />
            )}
        </PopLine>
    );
}

/**
 * A Points record entry's X / Y line: where its value is drawn, in the frame `node.shapeTexts` uses. Unset, the
 * value sits one line below the entry before it.
 * @param props - Component props
 * @param props.args - the entry
 * @returns The line
 */
function PlaceLine({ args }: Readonly<{ args: EntryArgs }>): React.JSX.Element | null {
    const { ctx, entry, name, put } = args;
    const descriptor = shownChannel(ctx.session, ctx.side, "node.shapeTexts", true);
    if (descriptor === undefined) {
        return null;
    }
    return (
        <PopLine line="entry.at" name="Position">
            <PointPair
                descriptor={coordinateDescriptor(descriptor)}
                label={`${name} point`}
                point={entry.at === undefined ? undefined : { x: entry.at[0], y: entry.at[1] }}
                onWrite={(point) => {
                    put({ ...entry, at: point === undefined ? undefined : [point.x, point.y] });
                }}
            />
        </PopLine>
    );
}

/**
 * A value the Format line's presets show the sample in: the entry's own number on the sample, its first part's when
 * it spreads, else a stand-in number.
 * @param fact - the entry's facts on the sample.
 * @returns the number.
 */
function sampleNumber(fact: DataEntryFact | undefined): number {
    if (typeof fact?.value === "number") {
        return fact.value;
    }
    const part = fact?.parts?.find((each) => typeof each.value === "number")?.value;
    return typeof part === "number" ? part : 1234.5;
}

/**
 * Whether an entry's value is a number (a text value takes no number format).
 * @param entry - the entry.
 * @param fact - its facts on the sample.
 * @returns whether it is.
 */
function numericEntry(entry: DataEntry, fact: DataEntryFact | undefined): boolean {
    if ("text" in entry) {
        return false;
    }
    if (!("field" in entry) || fact === undefined || fact.value === null) {
        return true;
    }
    return typeof fact.value === "number" || (fact.parts ?? []).some((part) => typeof part.value === "number");
}

/**
 * The Entry pop-over's Format line: the sample value in the entry's format, opening the Format pop-over beside, the
 * one place a format is set (owner, 2026-11-24: one path to any control).
 * @param props - Component props
 * @param props.args - the entry
 * @returns The line
 */
function FormatLine({ args }: Readonly<{ args: EntryArgs }>): React.JSX.Element {
    const { channel, entry, fact, name, put, beside, setBeside } = args;
    const numeric = numericEntry(entry, fact);
    const sample = numeric ? sampleNumber(fact) : (fact?.text ?? "Text");
    // The Format pop-over the line's button opens, named by the button (aria-controls).
    const formatId = useId();
    return (
        <PopLine line="entry.format" name="Format">
            <ValueButton
                label={`${name} format`}
                words={formatValue(sample, entry.format)}
                opens="dialog"
                controls={formatId}
                expanded={beside === "format"}
                onClick={() => {
                    setBeside(beside === "format" ? null : "format");
                }}
            />
            <BesidePopover
                id={formatId}
                title="Format"
                opened={beside === "format"}
                onOpenChange={(open) => {
                    setBeside(open ? "format" : null);
                }}
            >
                <FormatLines channel={channel} entry={entry} numeric={numeric} put={put} missing={false} />
            </BesidePopover>
        </PopLine>
    );
}

/**
 * A pattern entry's Match line: the columns starting with its words, or every other column.
 * @param props - Component props
 * @param props.args - the entry
 * @returns The line, or nothing for an entry that is not a pattern
 */
function MatchLine({ args }: Readonly<{ args: EntryArgs }>): React.JSX.Element | null {
    const { entry, put } = args;
    if (!("pattern" in entry)) {
        return null;
    }
    return (
        <PopLine line="entry.except" name="Columns">
            <Segments
                label="Columns"
                value={entry.except === true ? "except" : "starting"}
                options={[
                    ["starting", "Starting with"],
                    ["except", "All but these"],
                ]}
                onPick={(next) => {
                    put(pruned({ ...entry, except: next === "except" ? true : undefined }));
                }}
            />
        </PopLine>
    );
}

/**
 * The Entry pop-over's lines (spec 2.1, at most six): which columns a pattern reads, how a list spreads, a record's
 * name for it, its format and what a missing value does (a line of its own: it is not number formatting). A part's
 * color, name and opacity are the Slices list's, the one place a part is edited.
 * @param props - Component props
 * @param props.ctx - the row
 * @param props.channel - the data channel
 * @param props.spec - the spec
 * @param props.at - the entry's place
 * @param props.fact - its facts on the sample
 * @returns The lines
 */
function EntryLines({
    ctx,
    channel,
    spec,
    at,
    fact,
}: Readonly<{
    ctx: RowContext;
    channel: DataChannel;
    spec: Spec;
    at: number;
    fact: DataEntryFact | undefined;
}>): React.JSX.Element {
    const { store } = useWorkspace();
    // on reload: fresh: pointer: a picker opened beside the entry
    const [beside, setBeside] = useState<Beside>(null);
    const entry = spec.entries[at];
    const name = entryName(ctx.session, entry);
    const put = (next: DataEntry): void => {
        writeSpec(ctx, channel, { ...spec, entries: spec.entries.map((each, i) => (i === at ? next : each)) }).catch(
            failed(store, name),
        );
    };
    const args: EntryArgs = { ctx, channel, entry, fact, name, put, beside, setBeside };
    const record = channel === "node.recordData";
    return (
        <>
            <MatchLine args={args} />
            <EachLine args={args} />
            {record ? (
                <PopLine line="entry.label" name="Name">
                    <CommitText
                        label="Name"
                        value={entry.label}
                        unset={entryName(ctx.session, { ...entry, label: undefined })}
                        onCommit={(words) => {
                            put({ ...entry, label: words === "" ? undefined : words });
                        }}
                    />
                </PopLine>
            ) : null}
            <FormatLine args={args} />
            <MissingLine channel={channel} entry={entry} put={put} />
            {record && spec.layout === "points" ? <PlaceLine args={args} /> : null}
        </>
    );
}

/** The choices the Sample line offers, with their words. */
const SAMPLE_CHOICES: readonly (readonly [Find, string])[] = [
    ["next", "Next node"],
    ["undrawn", "A node that draws nothing"],
    ["missing", "A node with a missing value"],
];

/**
 * The Sample line: the sample node's name (with why it draws nothing, when it does not), and the choices that find
 * another (graphty-element's `dataSample`); a choice that finds none is disabled and says "None".
 * @param props - Component props
 * @param props.ctx - the row
 * @param props.channel - the data channel
 * @param props.facts - the sample's facts
 * @param props.onSample - called with the node found
 * @returns The line
 */
function SampleLine({
    ctx,
    channel,
    facts,
    onSample,
}: Readonly<{
    ctx: RowContext;
    channel: DataChannel;
    facts: DataFacts | undefined;
    onSample: (node: NodeId) => void;
}>): React.JSX.Element {
    const layer = holderOf(ctx, channel);
    const found = new Map(
        SAMPLE_CHOICES.map(([what]) => [
            what,
            layer === undefined ? null : ctx.session.styles.dataSample(layer.id, channel, what, facts?.node),
        ]),
    );
    const why = facts?.undrawn === null || facts === undefined ? "" : `: ${dataUndrawnWords(facts.undrawn)}`;
    const shown = facts === undefined ? "None" : facts.name + why;
    return (
        <PopLine
            line="data.sample"
            name="Sample"
            modifier={
                <InfoTip
                    about="Sample"
                    text="The node whose values the entries and the Slices list show. Pick another to check it."
                />
            }
        >
            <PanelField
                label="Sample"
                kind="select"
                width="fill"
                value="shown"
                data={[
                    { value: "shown", label: shown },
                    ...SAMPLE_CHOICES.map(([what, words]) => ({
                        value: what,
                        label: found.get(what) === null ? `${words}: None` : words,
                        disabled: found.get(what) === null,
                    })),
                ]}
                onChange={(next) => {
                    const node = found.get(next as Find);
                    if (node !== undefined && node !== null) {
                        onSample(node);
                    }
                }}
            />
        </PopLine>
    );
}

/** What a data pop-over's own lines read and write. */
interface SpecArgs {
    readonly ctx: RowContext;
    readonly channel: DataChannel;
    readonly spec: Spec;
    readonly facts: DataFacts | undefined;
    readonly put: (patch: Readonly<Record<string, unknown>>) => void;
}

/**
 * The Order line, a pie's and a chart's.
 * @param props - Component props
 * @param props.args - the spec
 * @returns The line
 */
function OrderLine({ args }: Readonly<{ args: SpecArgs }>): React.JSX.Element {
    const { spec, put } = args;
    return (
        <PopLine line="data.order" name="Order">
            <Segments
                label="Order"
                value={word(spec.order, "listed")}
                options={[
                    ["listed", "Listed"],
                    ["largest", "Largest"],
                    ["name", "Name"],
                ]}
                onPick={(next) => {
                    put({ order: next === "listed" ? undefined : next });
                }}
            />
        </PopLine>
    );
}

/**
 * A channel's own line in a data pop-over (a pie's Hole, a chart's Kind), as the thing's fixed pop-over draws it.
 * @param props - Component props
 * @param props.ctx - the row
 * @param props.channel - the channel
 * @returns The line, or nothing where the rubric has none
 */
function ChannelField({ ctx, channel }: Readonly<{ ctx: RowContext; channel: Channel }>): React.JSX.Element | null {
    const found = lineFor(ctx.side, channel);
    return found === undefined ? null : <RubricLine ctx={ctx} line={found.line} />;
}

/**
 * The Whole line, a pie's and stripes': Total, or Set max with Max beside.
 * @param props - Component props
 * @param props.args - the spec
 * @returns The line
 */
function WholeLine({ args }: Readonly<{ args: SpecArgs }>): React.JSX.Element {
    const { spec, put } = args;
    const whole = spec.whole as { max?: number; track?: string } | undefined;
    return (
        <PopPair>
            <PopLine line="data.whole" name="Whole">
                <Segments
                    label="Whole"
                    value={whole?.max === undefined ? "total" : "max"}
                    options={[
                        ["total", "Total"],
                        ["max", "Set max"],
                    ]}
                    onPick={(next) => {
                        // A gauge starts out of the largest total the layer's nodes hold (graphty-element's facts),
                        // so the fullest node fills its disc.
                        put({ whole: next === "total" ? undefined : { max: args.facts?.largestTotal ?? 1 } });
                    }}
                />
            </PopLine>
            {whole?.max === undefined ? null : (
                <PopLine line="data.wholeMax" name="Max">
                    <PanelField
                        label="Max"
                        kind="number"
                        width="fill"
                        value={whole.max}
                        onChange={(next) => {
                            put({ whole: Number(next) > 0 ? { ...whole, max: Number(next) } : undefined });
                        }}
                    />
                </PopLine>
            )}
        </PopPair>
    );
}

/** The list thing each drawn data channel is, whose name its parts' list takes ("Slices", "Stripes", "Values"). */
const LIST_THING: Readonly<Partial<Record<DataChannel, string>>> = {
    "node.pieData": "pie",
    "node.stripeData": "stripes",
    "node.chartData": "chart",
};

/** A part's own color, name and opacity, as the spec holds them. */
type PartLook = { color?: string; label?: string; opacity?: number };

/**
 * One part of the Slices list: its color and its name on one line (two parts of one list item, layout rule 8) with
 * its "-" when it is one entry, then its Opacity on a line of its own.
 * @param props - Component props
 * @param props.ctx - the row
 * @param props.name - the part's name as drawn
 * @param props.look - its own look, as set
 * @param props.color - the color graphty-element draws it in
 * @param props.opacity - whether it takes an opacity (Other takes none)
 * @param props.onLook - writes its look
 * @param props.onRemove - removes its entry, when it is one entry
 * @returns The lines
 */
function PartLines({
    ctx,
    name,
    look,
    color,
    opacity,
    onLook,
    onRemove,
}: Readonly<{
    ctx: RowContext;
    name: string;
    look: PartLook;
    color: string;
    opacity: boolean;
    onLook: (patch: PartLook) => void;
    onRemove: (() => void) | undefined;
}>): React.JSX.Element {
    return (
        <>
            <PopPair>
                <LineFrame
                    line={`data.part.${name}.color`}
                    name={null}
                    set
                    rule="R15"
                    control={
                        <ColorChip
                            ctx={ctx}
                            label={`${name} color`}
                            color={look.color}
                            shown={color}
                            onPick={(next) => {
                                onLook({ color: next });
                            }}
                        />
                    }
                    modifier={null}
                    removeName={onRemove === undefined ? undefined : `Remove ${name}`}
                    onRemove={onRemove ?? (() => undefined)}
                />
                <PopLine line={`data.part.${name}.name`} name={null}>
                    <CommitText
                        label={`${name} name`}
                        value={look.label}
                        unset={name}
                        onCommit={(words) => {
                            onLook({ label: words === "" ? undefined : words });
                        }}
                    />
                </PopLine>
            </PopPair>
            {opacity ? (
                <OpacityLine
                    line={`data.part.${name}.opacity`}
                    label={`${name} opacity`}
                    value={look.opacity}
                    onWrite={(next) => {
                        onLook({ opacity: next });
                    }}
                />
            ) : null}
        </>
    );
}

/**
 * The Slices (Stripes, Values) line: the parts graphty-element draws as swatches, opening the list of every part beside
 * the pop-over: each column, Graph value or word of a list with its color, name and opacity. It is the one place a part
 * is edited (design "Lists in pop-overs"): an entry's own look, a word's (`categories`) or Other's (`other`).
 * @param props - Component props
 * @param props.args - the spec
 * @returns The line and its list
 */
function PartsList({ args }: Readonly<{ args: SpecArgs }>): React.JSX.Element | null {
    const { ctx, channel, spec, facts, put } = args;
    // on reload: fresh: pointer: the list open beside the pop-over
    const [open, setOpen] = useState(false);
    const listId = useId();
    const thing = LIST_THING[channel];
    if (thing === undefined) {
        return null;
    }
    const listName = LISTS[thing].name;
    const plain = plainKeys(spec, facts);
    const overrides = (spec.categories ?? {}) as Readonly<Record<string, PartLook>>;
    const lines = (facts?.categories ?? [])
        // A saved look for a word no node holds now (unseen) stays listed, with its "-", so it can be seen and cleared.
        .filter((part) => part.role !== "missing")
        .map((part) => {
            if (part.role === "other") {
                const other = (spec.other ?? {}) as PartLook;
                return (
                    <PartLines
                        key="other"
                        ctx={ctx}
                        name={part.name === "" ? "Other" : part.name}
                        look={other}
                        color={part.color}
                        opacity={false}
                        onLook={(patch) => {
                            const next = pruned({ ...other, ...patch });
                            put({ other: Object.keys(next).length === 0 ? undefined : next });
                        }}
                        onRemove={undefined}
                    />
                );
            }
            const at = plain.has(part.key) ? spec.entries.findIndex((each, i) => partKey(each, i) === part.key) : -1;
            if (at >= 0) {
                const entry = spec.entries[at];
                return (
                    <PartLines
                        key={part.key}
                        ctx={ctx}
                        name={entryName(ctx.session, { ...entry, label: undefined })}
                        look={{ color: entry.color, label: entry.label, opacity: entry.opacity }}
                        color={part.color}
                        opacity
                        onLook={(patch) => {
                            const next = pruned<DataEntry>({ ...entry, ...patch });
                            put({ entries: spec.entries.map((each, i) => (i === at ? next : each)) });
                        }}
                        onRemove={() => {
                            put({ entries: spec.entries.filter((_, i) => i !== at) });
                        }}
                    />
                );
            }
            const own = overrides[part.key] ?? {};
            const rest = Object.fromEntries(Object.entries(overrides).filter(([key]) => key !== part.key));
            const keep = (all: Readonly<Record<string, PartLook>>): void => {
                put({ categories: Object.keys(all).length === 0 ? undefined : all });
            };
            return (
                <PartLines
                    key={part.key}
                    ctx={ctx}
                    name={part.name}
                    look={own}
                    color={part.color}
                    opacity
                    onLook={(patch) => {
                        const next = pruned({ ...own, ...patch });
                        keep(Object.keys(next).length === 0 ? rest : { ...rest, [part.key]: next });
                    }}
                    onRemove={
                        part.unseen === true
                            ? () => {
                                  keep(rest);
                              }
                            : undefined
                    }
                />
            );
        });
    const swatches = partSwatches(facts);
    return (
        <>
            <PopLine line="data.parts" name={listName}>
                <ValueButton
                    label={`Edit ${listName.toLowerCase()}`}
                    swatches={swatches === "" ? undefined : swatches}
                    words={swatches === "" ? NONE.label : undefined}
                    opens="dialog"
                    controls={listId}
                    expanded={open}
                    onClick={() => {
                        setOpen(!open);
                    }}
                />
            </PopLine>
            <BesidePopover id={listId} title={listName} opened={open} onOpenChange={setOpen}>
                <div data-list-popover="" style={{ maxHeight: "calc(7 * 28px)", overflowY: "auto" }}>
                    {/* Stripes and a chart have no Colors group (it would hold a line alone): their palette, and a
                        gauge's track, head the list. */}
                    {channel === "node.pieData" ? null : <PaletteLine args={args} />}
                    {channel === "node.stripeData" ? <TrackLine args={args} /> : null}
                    {lines}
                </div>
            </BesidePopover>
        </>
    );
}

/**
 * A pie's data lines: Hole, Whole, Order, Keep and On slices.
 * @param props - Component props
 * @param props.args - the spec
 * @returns The lines
 */
function PieLines({ args }: Readonly<{ args: SpecArgs }>): React.JSX.Element {
    const { ctx, spec, put } = args;
    return (
        <>
            <PartsList args={args} />
            <ChannelField ctx={ctx} channel="node.pieHole" />
            <WholeLine args={args} />
            <KeepLine args={args} partner={<OrderLine args={args} />} />
            <PopLine line="data.labels" name="On slices">
                <Segments
                    label="On slices"
                    value={word(spec.labels, "none")}
                    options={[
                        ["none", "None"],
                        ["value", "Value"],
                        ["percent", "Percent"],
                    ]}
                    onPick={(next) => {
                        put({ labels: next === "none" ? undefined : next });
                    }}
                />
            </PopLine>
        </>
    );
}

/**
 * The chart extent graphty-element draws the sample node at now, as a Set scale's start.
 * @param ctx - the row.
 * @param facts - the sample's facts.
 * @returns its min and max, 0 to 1 where none is drawn.
 */
function drawnExtent(ctx: RowContext, facts: DataFacts | undefined): { min: number; max: number } {
    let merged: Readonly<Record<string, unknown>> = {};
    if (facts !== undefined) {
        try {
            ({ merged } = ctx.session.styles.explain({ node: facts.node }));
        } catch {
            // The sample is gone: the default extent.
        }
    }
    const min = Number(merged["node.chartMin"]);
    const max = Number(merged["node.chartMax"]);
    return Number.isFinite(min) && Number.isFinite(max) && max > min ? { min, max } : { min: 0, max: 1 };
}

/**
 * Stripes' data lines: Direction, Whole, Order, Keep and No values (a pie's, without Hole and On slices: stripes draw
 * no text). No values is a line here, not a group of one line (owner, 2026-11-24), and keeps the pop-over at five rows.
 * @param props - Component props
 * @param props.args - the spec
 * @returns The lines
 */
function StripeLines({ args }: Readonly<{ args: SpecArgs }>): React.JSX.Element {
    return (
        <>
            <PartsList args={args} />
            <ChannelField ctx={args.ctx} channel="node.stripeDirection" />
            <WholeLine args={args} />
            <KeepLine args={args} partner={<OrderLine args={args} />} />
            <EmptyLine args={args} />
        </>
    );
}

/**
 * A chart's data lines: Kind, Series, Order, its palette and Scale.
 * @param props - Component props
 * @param props.args - the spec
 * @returns The lines
 */
function ChartLines({ args }: Readonly<{ args: SpecArgs }>): React.JSX.Element {
    const { ctx, spec, put } = args;
    const scale = (spec.scale ?? {}) as { readonly share?: string; readonly min?: number; readonly max?: number };
    const series = typeof spec.series === "object" ? (spec.series as { separator: string }) : undefined;
    let shared = "shared";
    if (scale.min !== undefined && scale.max !== undefined) {
        shared = "set";
    } else if (scale.share === "node") {
        shared = "node";
    }
    return (
        <>
            <PartsList args={args} />
            <ChannelField ctx={ctx} channel="node.chartKind" />
            <PopPair>
                <PopLine
                    line="data.series"
                    name="Series"
                    modifier={
                        <InfoTip
                            about="Series"
                            text="Each: every value is its own series. Name part: columns named alike up to a mark (sales_2021, sales_2022) are one series."
                        />
                    }
                >
                    <Segments
                        label="Series"
                        value={series === undefined ? "each" : "name"}
                        options={[
                            ["each", "Each"],
                            ["name", "Name part"],
                        ]}
                        onPick={(next) => {
                            put({ series: next === "each" ? undefined : { separator: "_" } });
                        }}
                    />
                </PopLine>
                {series === undefined ? null : (
                    <PopLine line="data.split" name="Split at">
                        <CommitText
                            label="Split at"
                            value={series.separator}
                            unset="_"
                            onCommit={(words) => {
                                put({ series: { separator: words === "" ? "_" : words } });
                            }}
                        />
                    </PopLine>
                )}
            </PopPair>
            <KeepLine args={args} partner={<OrderLine args={args} />} />
            <PopLine line="data.scale" name="Scale">
                <Segments
                    label="Scale"
                    value={shared}
                    options={[
                        ["shared", "Shared"],
                        ["node", "Per node"],
                        ["set", "Set"],
                    ]}
                    onPick={(next) => {
                        const { share: _share, min: _min, max: _max, ...rest } = scale;
                        const by: Readonly<Record<string, Record<string, unknown>>> = {
                            shared: rest,
                            node: { ...rest, share: "node" },
                            // Set starts at the extent drawn now, so no bar is clipped until the reader changes it.
                            set: { ...rest, ...drawnExtent(ctx, args.facts) },
                        };
                        const written = by[next];
                        put({ scale: Object.keys(written).length === 0 ? undefined : written });
                    }}
                />
            </PopLine>
        </>
    );
}

/**
 * A record's data lines: Layout, Header, Rows and Most rows.
 * @param props - Component props
 * @param props.args - the spec
 * @returns The lines
 */
function RecordLines({ args }: Readonly<{ args: SpecArgs }>): React.JSX.Element {
    const { ctx, channel, spec, put } = args;
    return (
        <>
            <PopLine line="data.layout" name="Layout">
                <Segments
                    label="Layout"
                    value={word(spec.layout, "table")}
                    options={[
                        ["table", "Table"],
                        ["points", "Points"],
                    ]}
                    onPick={(next) => {
                        put({ layout: next === "table" ? undefined : next });
                    }}
                />
            </PopLine>
            <PopLine line="data.header" name="Header">
                <DataFieldPicker
                    label="Header"
                    fields={fieldsFor(ctx.session, channel, []).filter((each) => each.group !== "Calculated")}
                    value={typeof spec.header === "string" ? spec.header : null}
                    actions={[NONE]}
                    actionValue={typeof spec.header === "string" ? undefined : NONE.id}
                    onAction={() => {
                        put({ header: undefined });
                    }}
                    onChange={(next) => {
                        put({ header: next ?? undefined });
                    }}
                />
            </PopLine>
            <PopPair>
                <PopLine line="data.rows" name="Rows">
                    <Segments
                        label="Rows"
                        value={word(spec.rows, "plain")}
                        options={[
                            ["plain", "Plain"],
                            ["lines", "Lines"],
                            ["zebra", "Zebra"],
                        ]}
                        onPick={(next) => {
                            put({ rows: next === "plain" ? undefined : next });
                        }}
                    />
                </PopLine>
                <PopLine line="data.most" name="Most rows">
                    <WordNumber
                        label="Most rows"
                        value={typeof spec.most === "number" ? spec.most : undefined}
                        unset="All"
                        min={1}
                        onWrite={(most) => {
                            put({ most: most !== undefined && most >= 1 ? Math.round(most) : undefined });
                        }}
                    />
                </PopLine>
            </PopPair>
        </>
    );
}

/**
 * The data pop-over's own lines before Sample, by channel, and its "..." groups.
 * @param props - Component props
 * @param props.ctx - the row
 * @param props.channel - the data channel
 * @param props.spec - the spec
 * @param props.facts - the sample's facts
 * @returns The lines
 */
function SpecLines({
    ctx,
    channel,
    spec,
    facts,
}: Readonly<{ ctx: RowContext; channel: DataChannel; spec: Spec; facts: DataFacts | undefined }>): React.JSX.Element {
    const { store } = useWorkspace();
    const put = (patch: Readonly<Record<string, unknown>>): void => {
        writeSpec(ctx, channel, pruned({ ...spec, ...patch })).catch(failed(store, "Data"));
    };
    const args: SpecArgs = { ctx, channel, spec, facts, put };
    let lines: React.JSX.Element = <RecordLines args={args} />;
    if (channel === "node.pieData") {
        lines = <PieLines args={args} />;
    } else if (channel === "node.chartData") {
        lines = <ChartLines args={args} />;
    } else if (channel === "node.stripeData") {
        lines = <StripeLines args={args} />;
    }
    return (
        <>
            {lines}
            <DataGroups ctx={ctx} channel={channel} spec={spec} facts={facts} put={put} />
        </>
    );
}

/**
 * One entry's line under the row: its one source control, its "..." (the Entry pop-over) and its "-". It is captioned
 * only by a name the reader gave it: the control already names the column it reads. Alt+ArrowUp and Alt+ArrowDown
 * move it.
 * @param props - Component props
 * @param props.ctx - the row
 * @param props.channel - the data channel
 * @param props.spec - the spec
 * @param props.at - the entry's place
 * @param props.fact - its facts on the sample
 * @param props.write - writes the entries
 * @returns The line
 */
function EntryLine({
    ctx,
    channel,
    spec,
    at,
    fact,
    write,
}: Readonly<{
    ctx: RowContext;
    channel: DataChannel;
    spec: Spec;
    at: number;
    fact: DataEntryFact | undefined;
    write: (entries: readonly DataEntry[]) => void;
}>): React.JSX.Element {
    const entry = spec.entries[at];
    const columns = "pattern" in entry ? (fact?.parts ?? []).filter((part) => part.column === true).length : undefined;
    const name = entryName(ctx.session, entry, columns);
    // on reload: fresh: pointer: a pop-over held open by its control
    const [open, setOpen] = useState(false);
    // on reload: fresh: pointer: a picker opened beside the entry
    const [beside, setBeside] = useState<Beside>(null);
    const args: EntryArgs = {
        ctx,
        channel,
        entry,
        fact,
        name,
        put: (next) => {
            write(spec.entries.map((each, i) => (i === at ? next : each)));
        },
        beside,
        setBeside,
    };
    return (
        // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- catches Alt+ArrowUp/Down bubbling from the line's own controls to move the entry; the line's controls are the keyboard's doors
        <div
            data-entry={at}
            onKeyDown={(event) => {
                if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
                    event.preventDefault();
                    const next = moved(spec.entries, at, event.key === "ArrowUp" ? -1 : 1);
                    if (next !== spec.entries) {
                        write(next);
                    }
                }
            }}
        >
            <LineFrame
                line={`${channel}.entries.${String(at)}`}
                name={entry.label ?? null}
                set
                rule="R12"
                control={<SourceControl args={args} />}
                modifier={
                    <RowSettings label={`${name} settings`} title={name} opened={open} onOpenChange={setOpen}>
                        <div data-thing-popover="">
                            <EntryLines ctx={ctx} channel={channel} spec={spec} at={at} fact={fact} />
                        </div>
                    </RowSettings>
                }
                removeName={`Remove ${name}`}
                onRemove={() => {
                    write(spec.entries.filter((_, i) => i !== at));
                }}
            />
        </div>
    );
}

/**
 * A Pie, Chart or Record row: see the file header.
 * @param props - Component props
 * @param props.ctx - the row
 * @param props.thing - the thing's id
 * @param props.start - its start channel (its first fixed list)
 * @param props.channel - its data channel
 * @param props.name - its row name
 * @param props.title - its name in titles
 * @param props.fixedSettings - while it holds fixed values: its fixed settings pop-over
 * @param props.removeLabel - its minus's name
 * @param props.onRemove - takes the whole thing off
 * @param props.fixedLines - while it holds fixed values: the fixed lines the layer sets, drawn under the row
 * @param props.fixedControl - while it holds fixed values: the row's control, showing them
 * @param props.picking - just added: its add list opens at once
 * @param props.heading - its data pop-over's title, when not its title
 * @returns The row and its entry lines
 */
export function DataRow({
    ctx,
    thing,
    start,
    channel,
    name,
    title,
    fixedSettings,
    removeLabel,
    onRemove,
    fixedLines,
    fixedControl,
    picking = false,
    heading,
}: Readonly<{
    ctx: RowContext;
    fixedControl: React.ReactNode;
    picking?: boolean;
    heading?: string;
    thing: string;
    start: Channel;
    channel: DataChannel;
    name: string;
    title: string;
    fixedSettings: React.ReactNode;
    removeLabel: string;
    onRemove: () => void;
    fixedLines: React.ReactNode;
}>): React.JSX.Element {
    const { store } = useWorkspace();
    // on reload: fresh: in flight: a node picked, not yet written
    const [picked, setPicked] = useState<NodeId | null>(null);
    // on reload: fresh: pointer: a pop-over held open by its control
    const [open, setOpen] = useState(false);
    // A Graph value the link's Graph value is defining, not yet written: only Calculate's Done writes it.
    // on reload: fresh: in flight: a Graph value being defined, not yet written
    const [calculating, setCalculating] = useState<GraphMeasure | null>(null);
    const spec = specOf(ctx, channel);
    const facts = spec === undefined ? undefined : sampleFacts(ctx, channel, picked);
    const swatches = partSwatches(facts);
    const write = (entries: readonly DataEntry[]): void => {
        if (spec !== undefined) {
            writeSpec(ctx, channel, { ...spec, entries }).catch(failed(store, title));
        }
    };
    const settings =
        spec === undefined ? (
            fixedSettings
        ) : (
            <RowSettings
                label={`${title} settings`}
                title={heading ?? title}
                changed
                opened={open}
                onOpenChange={setOpen}
            >
                <div data-thing-popover="">
                    <SpecLines ctx={ctx} channel={channel} spec={spec} facts={facts} />
                    <SampleLine ctx={ctx} channel={channel} facts={facts} onSample={setPicked} />
                </div>
            </RowSettings>
        );
    return (
        <>
            <LineFrame
                line={spec === undefined ? start : channel}
                name={name}
                set
                rule="R12"
                control={
                    <>
                        {spec === undefined ? (
                            fixedControl
                        ) : (
                            // What draws: its parts as swatches (a record, which has no colors, its entries' names),
                            // opening the row's pop-over and its Slices list.
                            <ValueButton
                                label={`Edit ${ctx.side} ${name.toLowerCase()}`}
                                swatches={swatches === "" ? undefined : swatches}
                                words={swatches === "" ? namesOf(ctx, spec.entries) : undefined}
                                opens="dialog"
                                expanded={open}
                                onClick={() => {
                                    setOpen(!open);
                                }}
                            />
                        )}
                        <BesidePopover
                            title="Calculate"
                            opened={calculating !== null}
                            onOpenChange={(next) => {
                                // Escape or a click outside drops the draft: only Done writes.
                                if (!next) {
                                    setCalculating(null);
                                }
                            }}
                        >
                            {calculating === null ? null : (
                                <>
                                    <CalculateLines session={ctx.session} graph={calculating} put={setCalculating} />
                                    <Group justify="flex-end">
                                        <Button
                                            size="compact-sm"
                                            onClick={() => {
                                                const entries = [...(spec?.entries ?? []), { graph: calculating }];
                                                setCalculating(null);
                                                writeSpec(ctx, channel, { ...spec, entries }).catch(
                                                    failed(store, title),
                                                );
                                            }}
                                        >
                                            Done
                                        </Button>
                                    </Group>
                                </>
                            )}
                        </BesidePopover>
                    </>
                }
                link={
                    <AddPicker
                        ctx={ctx}
                        channel={channel}
                        title={title}
                        picking={picking}
                        onGraph={() => {
                            setCalculating(NEW_MEASURE);
                        }}
                        onUnlink={() => {
                            writeSpec(ctx, channel, undefined, fixedStart(ctx, thing, start)).catch(
                                failed(store, title),
                            );
                        }}
                    />
                }
                modifier={settings}
                removeName={removeLabel}
                onRemove={onRemove}
            />
            {spec === undefined ? fixedLines : null}
            {(spec?.entries ?? []).map((entry, at) =>
                spec === undefined ? null : (
                    <EntryLine
                        // By place: a line keeps its pop-over open while its entry's kind or source changes.
                        // eslint-disable-next-line react/no-array-index-key -- keyed by place on purpose: an entry's own id changes with its source
                        key={String(at)}
                        ctx={ctx}
                        channel={channel}
                        spec={spec}
                        at={at}
                        fact={facts?.entries[at]}
                        write={write}
                    />
                ),
            )}
        </>
    );
}
