/**
 * One thing's row in Style panel v2 (design/ui/style-panel-v2/design.md, section 2.4): its name
 * (none where its section names it), its main control, its settings button and a minus that takes
 * the whole thing off the layer in one undo step.
 */

import { type Channel, type ChannelDescriptor } from "@graphty/graphty-element/catalog";
import React, { useEffect, useRef, useState } from "react";

import { useModelStates } from "../../canvas/models";
import { useWorkspace } from "../../state/WorkspaceContext";
import { ImageField } from "../ImageField";
import { ModelNotes } from "../ModelSettings";
import { modelProblemLines } from "../modelWords";
import { shownChannel } from "../offered";
import { GradientButton } from "../parts/GradientRow";
import { Field, type RowContext } from "../PropertyRow";
import { lineIn, writeIn } from "../row";
import { ShaderParams } from "../ShaderParams";
import {
    bindingsOf,
    paramsOf,
    placeOf,
    shaderEntries,
    type ShaderEntry,
    shadersChannel,
    unbindParam,
    writeParam,
} from "../shaderSlots";
import { failureWords } from "../words";
import { swatchesOf } from "./colorItems";
import { alsoWritten, dataChannelOf } from "./dataEntries";
import { DataRow } from "./DataRow";
import { dimOf } from "./drawn";
import { familyOf, replaceUse } from "./families";
import { ItemListEditor } from "./ItemListEditor";
import { kindGroupOf, type KindMember } from "./kindGroups";
import { removeEntry } from "./labelEntries";
import { LabelRow, type TextStart } from "./LabelRow";
import { TEXT_THINGS, type TextThing } from "./labelRubric";
import { unsetIn } from "./lineWrites";
import { firstItemWords, ITEM_LISTS, type ItemList, listOf, type ListSpec } from "./lists";
import { listChanged } from "./listState";
import { EntryLookMenu, KindMenu, MemberMenu } from "./MemberMenu";
import { lineKey, pairedLines } from "./pairs";
import { popoverRepeats } from "./popoverLines";
import { takeReopening } from "./reopening";
import { rowNames } from "./rowNames";
import {
    lineChannels,
    type LineSpec,
    rubricChannels,
    rubricOf,
    SHAPE_REPLACE_RUBRIC,
    type ThingRubric,
} from "./rubric";
import { ByDataLink, LineFrame, type RowSlots, RubricLine } from "./RubricLine";
import { RowSettings } from "./ThingLine";
import { type ExtraGroup, FirstLines, ThingPopover } from "./ThingPopover";
import { gradientSet, mainOf, setOn, shapeTargets, type ThingSpec } from "./things";
import { ValueButton } from "./ValueButton";

/**
 * A shader use's parameters in Style panel v2 (design 7.1, R16): no Uses or Cost lines, and a
 * parameter the use does not set is empty, its "-" there once it is written.
 * @param props - Component props
 * @param props.ctx - the row
 * @param props.entry - the use
 * @param props.only - the parameters drawn; every one when left out
 * @returns The parameters, or nothing for a shader the catalog does not know
 */
export function UseParams({
    ctx,
    entry,
    only,
}: Readonly<{ ctx: RowContext; entry: ShaderEntry; only?: readonly string[] }>): React.JSX.Element | null {
    const { store } = useWorkspace();
    if (entry.descriptor === undefined) {
        return null;
    }
    const fail = (error: unknown): void => {
        store.set({
            notice: { message: failureWords(entry.descriptor?.plainName ?? "Shader", "changed", error), error: true },
        });
    };
    return (
        <ShaderParams
            ctx={ctx}
            descriptor={entry.descriptor}
            channel={shadersChannel(ctx.side)}
            values={paramsOf(entry)}
            bindings={bindingsOf(ctx, entry)}
            facts={false}
            unsetRemoves
            only={only}
            onChange={(param, value) => {
                writeParam(ctx, entry, param, value).catch(fail);
            }}
            onUnbind={(param) => {
                unbindParam(ctx, entry, param).catch(fail);
            }}
        />
    );
}

/**
 * How many of the shapes'-place shader's parameters the Shape pop-over's main lines hold: under its tab strip and
 * Rotation line, so the pop-over stays 6 rows tall (owner's input rules).
 */
const REPLACE_MAIN_PARAMS = 3;

/** The most lines a group pop-over holds (owner's input rules). */
const GROUP_LINES = 6;

/**
 * The parameters of the shader drawn in the shapes' place (design 7.1): the first few in the Shape pop-over's main
 * lines, the rest in groups of its "..." menu, at most 6 each; a single one left over stays in the main lines, as a
 * group of one line joins them (owner's input rules, 2026-11-24).
 * @param ctx - the row.
 * @param replacing - the shader use drawn in the shapes' place, if any.
 * @returns the main lines, and the groups; nothing with no shader there.
 */
function replaceParams(
    ctx: RowContext,
    replacing: unknown,
): { main: React.ReactNode; groups: readonly ExtraGroup[] } | undefined {
    if (replacing === undefined) {
        return undefined;
    }
    const entry = shaderEntries(ctx).find((each) => placeOf(each) === "replace");
    const names = entry?.descriptor?.params.map((param) => param.name) ?? [];
    if (entry === undefined) {
        return { main: undefined, groups: [] };
    }
    const kept = names.length - REPLACE_MAIN_PARAMS === 1 ? names.length : REPLACE_MAIN_PARAMS;
    const rest = names.slice(kept);
    const values = paramsOf(entry);
    const groups: ExtraGroup[] = [];
    for (let at = 0; at < rest.length; at += GROUP_LINES) {
        const only = rest.slice(at, at + GROUP_LINES);
        groups.push({
            name: at === 0 ? "More parameters" : `More parameters ${String(at / GROUP_LINES + 1)}`,
            node: <UseParams ctx={ctx} entry={entry} only={only} />,
            set: only.some((name) => name in values),
            // One parameter at a time: each write reads the use the one before it left.
            unset: () =>
                only.reduce<Promise<void>>(
                    (done, name) => done.then(() => writeParam(ctx, entry, name, undefined)),
                    Promise.resolve(),
                ),
        });
    }
    return { main: <UseParams ctx={ctx} entry={entry} only={names.slice(0, kept)} />, groups };
}

/**
 * The rubric's lines the layer sets, but the row's own and an advanced one, in the pop-over's order, each once: the
 * lines a row draws under it in the sidebar (design 2.5).
 * @param ctx - the row.
 * @param rubric - the thing's rubric, if any.
 * @param main - the row's main channel.
 * @param always - its common lines are drawn set or not (a label row's Size and Color, ia-design 2).
 * @returns the lines.
 */
function setLinesOf(
    ctx: RowContext,
    rubric: ThingRubric | undefined,
    main: Channel,
    always = false,
): readonly LineSpec[] {
    if (rubric === undefined) {
        return [];
    }
    const seen = new Set<Channel>([main, ...(rubric.row === undefined ? [] : lineChannels(rubric.row))]);
    return [...(rubric.common ?? []), ...rubric.main, ...(rubric.groups ?? []).flatMap((group) => group.lines)].filter(
        (line) => {
            const channels = lineChannels(line);
            if (
                line.unit !== undefined ||
                line.advanced === true ||
                channels.some((channel) => seen.has(channel)) ||
                (!channels.some((channel) => setOn(ctx, channel)) &&
                    !(always && rubric.common?.includes(line) === true))
            ) {
                return false;
            }
            channels.forEach((channel) => seen.add(channel));
            return true;
        },
    );
}

/**
 * A row's pop-over title: its name with its kind ("Node pie"), Stripes' its name alone (stripes design 3, 4).
 * @param thing - the thing's id.
 * @param name - the row's name.
 * @param title - its name with its kind.
 * @returns the title.
 */
function headingOf(thing: string, name: string, title: string): string {
    return thing === "stripes" ? name : title;
}

/**
 * A data thing's row while it holds fixed values: a list thing's colors as swatches, a Record's first words, opening
 * its pop-over.
 * @param ctx - the row.
 * @param name - the thing's name.
 * @param list - its color list, for a list thing.
 * @param items - its item list, for a Record.
 * @param onOpen - opens its pop-over.
 * @returns The control
 */
function fixedValue(
    ctx: RowContext,
    name: string,
    list: ListSpec | undefined,
    items: ItemList | undefined,
    onOpen: () => void,
): React.JSX.Element {
    return (
        <ValueButton
            label={`Edit ${ctx.side} ${name.toLowerCase()}`}
            swatches={list === undefined ? undefined : swatchesOf(ctx, list)}
            words={
                list !== undefined || items === undefined
                    ? undefined
                    : firstItemWords(items, lineIn(ctx, items.channel)?.value)
            }
            onClick={onOpen}
        />
    );
}

/**
 * The pop-over's first main line, the row's main value's: none where a list (strands, stripes, a record's fields)
 * edits it, as the list is its one editor (owner, 2026-11-24), and none on a Shape, whose row's drop-down is the one
 * control choosing its shape, model or shader (owner, 2026-11-24: one path to any control).
 * @param rubric - the thing's rubric.
 * @param main - the row's main channel.
 * @param listed - whether the pop-over draws a list of it, or is a Shape's.
 * @returns the line, if any.
 */
function popoverHead(rubric: ThingRubric, main: Channel, listed: boolean): LineSpec | undefined {
    if (rubric.row !== undefined) {
        return rubric.row;
    }
    // A gradient's colors are edited by the row's gradient bar alone (design 2.6): no line in the pop-over.
    if (main === "node.gradientColors" || main === "edge.gradientColors") {
        return undefined;
    }
    return listed ? undefined : { channel: main };
}

/**
 * Whether the row's model varies by data (a binding on `node.model`).
 * @param ctx - the row.
 * @returns true when it does.
 */
function modelBound(ctx: RowContext): boolean {
    return lineIn(ctx, "node.model")?.binding !== undefined;
}

/**
 * A basic Shape row's by-data link: its list opens with a choice of which value varies, the shape or the model, so the
 * model varies by data from the one link the row already has (owner, 2026-11-24: one path to any control; every style
 * stays editable).
 * @param ctx - the row.
 * @param plainShape - whether the row is a basic Shape's; any other row with no "..." has no link here.
 * @returns the link.
 */
function shapeLink(ctx: RowContext, plainShape: boolean): React.ReactNode {
    if (!plainShape) {
        return null;
    }
    return <ByDataLink ctx={ctx} targets={shapeTargets(ctx)} />;
}

/**
 * A row's rubric channels, and on a Shape its shape too: while a shader draws, the row's drop-down is the shape's one
 * control; while a model draws, its rubric's Fallback shape line sets the shape under it (owner, 2026-11-25).
 * @param thingId - the thing.
 * @param covered - its rubric's channels.
 * @returns the channels no other line draws.
 */
function withShape(thingId: string, covered: ReadonlySet<Channel>): ReadonlySet<Channel> {
    return thingId === "shape" ? new Set([...covered, "node.shape"]) : covered;
}

/**
 * The pop-over's line for the row's main value (`popoverHead`), none without a rubric.
 * @param rubric - the thing's rubric, if any.
 * @param thingId - the thing.
 * @param main - the row's main channel.
 * @param listed - whether the pop-over draws a list of it.
 * @returns the line, if any.
 */
function headOf(
    rubric: ThingRubric | undefined,
    thingId: string,
    main: Channel,
    listed: boolean,
): LineSpec | undefined {
    return rubric === undefined ? undefined : popoverHead(rubric, main, headless(thingId, listed));
}

/**
 * Whether a pop-over has no line for the row's main value: a list edits it, or it is a Shape's, whose row draws its
 * one control (the drop-down choosing the shape, model or shader, or a model varying by data's binding): a model's
 * pop-over has no Model line (owner, 2026-11-24: one path to any control).
 * @param thingId - the thing.
 * @param listed - whether the pop-over draws a list of it.
 * @returns true when it has none.
 */
function headless(thingId: string, listed: boolean): boolean {
    return listed || thingId === "shape";
}

/**
 * Whether the pop-over draws a Combine line for the row's main value (`FirstLines`): a number the layer combines.
 * @param ctx - the row.
 * @param main - the row's main value.
 * @returns true when it does.
 */
function combined(ctx: RowContext, main: ChannelDescriptor): boolean {
    const own = lineIn(ctx, main.channel);
    return main.accepts === "number" && typeof own?.value === "number" && own.combine !== undefined;
}

/**
 * Whether a row's pop-over would only repeat its panel lines: a rubric, nothing in `beyond`, no Combine line, and every line it shows drawn on the row
 * or under it (`popoverRepeats`).
 * @param ctx - the row.
 * @param rubric - the thing's rubric.
 * @param main - the row's main value.
 * @param head - the pop-over's line for the main value, if any.
 * @param setLines - the lines drawn under the row.
 * @param beyond - what only its pop-over draws, each undefined when it has none: its Switch to, a shader's
 * parameters, the list it edits.
 * @returns true when it holds nothing more.
 */
function repeatsPanel(
    ctx: RowContext,
    rubric: ThingRubric | undefined,
    main: ChannelDescriptor,
    head: LineSpec | undefined,
    setLines: readonly LineSpec[],
    beyond: readonly unknown[],
): boolean {
    if (rubric === undefined || beyond.some((each) => each !== undefined)) {
        return false;
    }
    const onPanel = new Set<Channel>([
        main.channel,
        ...(rubric.row === undefined ? [] : lineChannels(rubric.row)),
        ...(rubric.rowOwns ?? []),
        ...setLines.flatMap((line) => lineChannels(line)),
    ]);
    return !combined(ctx, main) && popoverRepeats(ctx, rubric, head, onPanel);
}

/** What a thing row's main line is drawn from: see `MainLine`. */
interface MainLineProps {
    ctx: RowContext;
    thing: ThingSpec;
    main: ChannelDescriptor;
    row: LineSpec | undefined;
    replacing: string | undefined;
    pending: boolean;
    onCancel: () => void;
    slots: RowSlots;
    hint?: string;
}

/**
 * A thing row's main line: a shader drawn in the shapes' place, a gradient Fill's bar (today's
 * gradient editor, design 7.1), the rubric's own line for the row, else today's field.
 * @param props - Component props
 * @param props.ctx - the row
 * @param props.thing - the thing
 * @param props.main - its main value
 * @param props.row - its rubric's line for the row, if any
 * @param props.replacing - the shader drawn in the shapes' place, if any
 * @param props.pending - added with "+" and waiting for its first value
 * @param props.onCancel - takes a waiting thing away again
 * @param props.slots - its settings button and whole-thing minus
 * @param props.hint - what its control takes, as its tooltip, for a kind's row
 * @returns The line
 */
function MainLine(props: Readonly<MainLineProps>): React.JSX.Element {
    // A row graphty-element draws nothing for now (a raised edge on a round shape) is dimmed, its tooltip saying why.
    // A rubric line drawing the row dims itself.
    const dimmed =
        props.replacing === undefined && props.row === undefined ? dimOf(props.ctx, props.main.channel) : undefined;
    // The same box dimmed or not, so the row's control (and a pop-over it holds open) is never drawn anew when a
    // value elsewhere starts or stops drawing it (a Size pop-over's Fit to label).
    return (
        <div className="ws-dim" data-dimmed={dimmed === undefined ? undefined : ""} title={dimmed}>
            <MainControl {...props} />
        </div>
    );
}

/**
 * A thing row's main line's control and frame: see `MainLine`.
 * @param props - Component props
 * @param props.ctx - the row
 * @param props.thing - the thing
 * @param props.main - its main value
 * @param props.row - its rubric's line for the row, if any
 * @param props.replacing - the shader drawn in the shapes' place, if any
 * @param props.pending - added with "+" and waiting for its first value
 * @param props.onCancel - takes a waiting thing away again
 * @param props.slots - its settings button and whole-thing minus
 * @param props.hint - what its control takes, as its tooltip, for a kind's row
 * @returns The line
 */
function MainControl({
    ctx,
    thing,
    main,
    row,
    replacing,
    pending,
    onCancel,
    slots,
    hint,
}: Readonly<MainLineProps>): React.JSX.Element {
    // A thing its section does not name (Pie, Stripes, Inner lines) keeps its name column (design 2.4).
    const name = thing.unnamed === true ? null : thing.name;
    const frame = (line: string, rule: string, control: React.ReactNode): React.JSX.Element => (
        <LineFrame
            line={line}
            name={name}
            set
            rule={rule}
            control={control}
            modifier={slots.slot}
            removeName={slots.removeLabel}
            onRemove={slots.onRemove}
        />
    );
    if (
        (main.channel === "node.gradientColors" || main.channel === "edge.gradientColors") &&
        (setOn(ctx, main.channel) || gradientSet(ctx, main.channel))
    ) {
        return frame(main.channel, "R16", <GradientButton ctx={ctx} />);
    }
    const list = listOf(ctx.side, thing.id, main.channel);
    if (main.channel === list?.colors) {
        // A list thing's row (R15r): its swatches, opening its pop-over on the list.
        const strip = (
            <ValueButton
                label={`Edit ${ctx.side} ${thing.name.toLowerCase()}`}
                swatches={swatchesOf(ctx, list)}
                onClick={slots.onOpen}
            />
        );
        return frame(main.channel, "R15r", strip);
    }
    const items = ITEM_LISTS[main.channel];
    if (items !== undefined && setOn(ctx, main.channel)) {
        // A list thing's row (R15r): its first item, opening its pop-over on the list.
        const strip = (
            <ValueButton
                label={`Edit ${ctx.side} ${thing.name.toLowerCase()}`}
                words={firstItemWords(items, lineIn(ctx, main.channel)?.value)}
                onClick={slots.onOpen}
            />
        );
        return frame(main.channel, "R15r", strip);
    }
    if (row !== undefined) {
        return <RubricLine ctx={ctx} line={row} row={slots} />;
    }
    // A model or a shader drawn in the shapes' place: the row is still the Shape list, naming what it draws, so one
    // drop-down chooses a basic shape, a model or a shader in every state (owner, 2026-11-24: one path to any control).
    // A model varying by data draws its binding instead, as every bound row does.
    const shapeList =
        thing.id === "shape" && (replacing !== undefined || (main.channel === "node.model" && !modelBound(ctx)))
            ? shownChannel(ctx.session, "node", "node.shape", false)
            : undefined;
    return (
        <Field
            ctx={ctx}
            descriptor={shapeList ?? main}
            pending={shapeList === undefined && (pending || !setOn(ctx, main.channel))}
            onCancel={onCancel}
            thing={{ name: thing.unnamed === true ? null : thing.name, hint, ...slots }}
        />
    );
}

/**
 * The text thing a row edits the label style of: its thing's, or for a kind's row the one whose words are its main
 * channel (an End caption's Target is the target end's caption, kindGroups.ts).
 * @param ctx - the row.
 * @param thing - the thing.
 * @param kind - the kind the row draws, if any.
 * @param main - the row's main channel.
 * @returns the text thing, or undefined.
 */
function textThingOf(
    ctx: RowContext,
    thing: ThingSpec,
    kind: KindMember | undefined,
    main: Channel,
): TextThing | undefined {
    const own = TEXT_THINGS[ctx.side][thing.id] as TextThing | undefined;
    // A Label row with its Tooltip preset edits the tooltip's words and style.
    if (kind?.preset !== true && (own !== undefined || kind === undefined)) {
        return own;
    }
    return Object.values(TEXT_THINGS[ctx.side]).find((each) => each.words === main);
}

/**
 * A row's Switch to: its graphty-element family's members, or its kind group's kinds.
 * @param ctx - the row.
 * @param thing - the thing.
 * @param kind - the kind the row draws, for a kind group's row.
 * @returns the menu, or nothing for a thing with neither.
 */
function switchTo(ctx: RowContext, thing: ThingSpec, kind: KindMember | undefined): React.ReactNode {
    const family = familyOf(ctx.side, thing.id);
    // The Shape's members are the Shape list's sections (basic shapes, Models, Shaders): its row's drop-down is
    // their one control, so no tabs or buttons choose them again (owner, 2026-11-24).
    if (family !== undefined) {
        return thing.id === "shape" ? undefined : <MemberMenu ctx={ctx} family={family} />;
    }
    const kinds = kindGroupOf(ctx.side, thing.id);
    return kinds === undefined || kind === undefined ? undefined : <KindMenu ctx={ctx} group={kinds} now={kind} />;
}

/**
 * A thing's rubric: the Shape's while a shader draws in the shapes' place, else its own for its main channel.
 * @param ctx - the row.
 * @param thing - the thing's id.
 * @param main - its main channel.
 * @param replacing - whether a shader draws in the shapes' place.
 * @returns the rubric, or undefined.
 */
function rubricFor(ctx: RowContext, thing: string, main: Channel, replacing: boolean): ThingRubric | undefined {
    return replacing ? SHAPE_REPLACE_RUBRIC : rubricOf(ctx.side, thing, main);
}

/**
 * A thing's set lines its rubric has no line for (or, with no rubric yet, every other set line).
 * @param ctx - the row.
 * @param channels - every channel the thing holds.
 * @param main - its main channel.
 * @param covered - the channels its rubric has lines for.
 * @returns their descriptors.
 */
function othersOf(
    ctx: RowContext,
    channels: readonly Channel[],
    main: Channel,
    covered: ReadonlySet<Channel>,
): ChannelDescriptor[] {
    return channels.flatMap((channel) => {
        const descriptor =
            channel === main || covered.has(channel) || !setOn(ctx, channel)
                ? undefined
                : shownChannel(ctx.session, ctx.side, channel, true);
        return descriptor?.renderable === true ? [descriptor] : [];
    });
}

/**
 * What a Shape row drawing a model says is wrong with it: on its "..." tooltip, and as plain rows in its pop-over.
 * @param ctx - the row
 * @param thingId - the row's thing
 * @param title - the row's name with its kind ("Node shape")
 * @param states - the element's model states
 * @returns the tooltip (none while nothing is wrong) and the rows
 */
function modelSays(
    ctx: RowContext,
    thingId: string,
    title: string,
    states: ReturnType<typeof useModelStates>,
): { readonly tip: string | undefined; readonly notes: React.ReactNode } {
    const ref = thingId === "shape" ? lineIn(ctx, "node.model")?.value : undefined;
    if (typeof ref !== "string") {
        return { tip: undefined, notes: null };
    }
    const lines = modelProblemLines(states.find((change) => change.ref === ref));
    return {
        tip: lines.length === 0 ? undefined : [`${title} settings`, ...lines].join("\n"),
        notes: <ModelNotes ctx={ctx} model={ref} />,
    };
}

/**
 * One thing's row: see the file header.
 * @param props - Component props
 * @param props.ctx - the row and kind
 * @param props.thing - the thing
 * @param props.channels - every channel the thing holds
 * @param props.pending - added with "+" and waiting for its first value
 * @param props.opening - just added: opens its pop-over on its list, or an Image's picker (design 5.1)
 * @param props.onOpened - told once it has opened
 * @param props.opensAs - a label's: what the Text "+" item that added it starts it as
 * @param props.onCancel - takes a waiting thing away again
 * @param props.kind - the kind it draws, for a kind group's row (its channels are that kind's)
 * @param props.entry - a further label's row (labelEntries.ts): its id and its place among the labels, 2 on
 * @returns The row, or nothing when the element offers none of its main channels here
 */
export function ThingRow({
    ctx,
    thing,
    channels,
    pending,
    opening = false,
    onOpened,
    opensAs,
    onCancel,
    kind,
    entry,
}: Readonly<{
    ctx: RowContext;
    thing: ThingSpec;
    channels: readonly Channel[];
    pending: boolean;
    kind?: KindMember;
    opening?: boolean;
    onOpened?: () => void;
    opensAs?: TextStart;
    onCancel: () => void;
    entry?: { readonly id: string; readonly n: number };
}>): React.JSX.Element | null {
    const { store } = useWorkspace();
    // Held here, so the pop-over stays open while a switch redraws the row's main control.
    // on reload: fresh: pointer: a pop-over held open by its control
    const [open, setOpen] = useState(false);
    // on reload: fresh: pointer: a picker held open by the pointer
    const [picking, setPicking] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    // Whether the last draw showed the row's "..." with its pop-over open.
    const settingsShown = useRef(false);
    // A pop-over "+" opened on a row with no "..." closes again.
    useEffect(() => {
        if (open && !settingsShown.current) {
            setOpen(false);
        }
    }, [open]);
    // A Pie, Chart or Record opens its data picker instead (DataRow).
    const fromData = dataChannelOf(ctx, thing.id, entry?.id) !== undefined;
    useEffect(() => {
        if (!opening) {
            return;
        }
        if (thing.id === "image") {
            setPicking(true);
        } else if (!fromData) {
            setOpen(true);
        }
        onOpened?.();
    }, [opening, thing.id, onOpened, fromData]);
    // A row drawn for the kind its pop-over just switched to opens that pop-over again.
    useEffect(() => {
        if (kind !== undefined && takeReopening(`${ctx.side}:${kind.id}`)) {
            setOpen(true);
        }
    }, [ctx.side, kind]);
    const modelStates = useModelStates(ctx.session);
    // A kind group's row (a Label of kind Text or Glyph) edits its kind's main channel.
    const main = mainOf(ctx, kind === undefined ? thing : { ...thing, main: [kind.head], start: kind.head }, channels);
    if (main === undefined) {
        return null;
    }
    const text = textThingOf(ctx, thing, kind, main.channel);
    const { name, title } = rowNames(ctx, thing, kind, entry);
    const member = entry === undefined ? switchTo(ctx, thing, kind) : <EntryLookMenu ctx={ctx} entry={entry.id} />;
    const list = listOf(ctx.side, thing.id, main.channel);
    // A shader drawn in the shapes' place is the Shape row's member (design 5): its row names it.
    const replacing = thing.id === "shape" ? replaceUse(ctx) : undefined;
    const rubric = rubricFor(ctx, thing.id, main.channel, replacing !== undefined);
    const params = replaceParams(ctx, replacing);
    const covered = new Set(rubric === undefined ? [] : rubricChannels(rubric));
    // Every channel the minus takes off: the thing's own and every line of its rubric.
    // A data row's thing takes off what its data wrote beside its spec too (a chart's place).
    const all = [...new Set([...channels, ...covered, ...alsoWritten(dataChannelOf(ctx, thing.id, entry?.id))])];
    // The thing's set lines its rubric has no line for (or, with no rubric yet, every other set line).
    const others = othersOf(ctx, channels, main.channel, withShape(thing.id, covered));
    const common = rubric?.common ?? [];
    // A label row (its Glyph kind here) always draws its Size and Color lines (ia-design 2).
    const setLines = setLinesOf(ctx, rubric, main.channel, thing.id === "label");
    const commonChannels = new Set(common.flatMap((line) => [line.channel, ...(line.units ?? [])]));
    const changed =
        others.length > 0 ||
        listChanged(ctx, list) ||
        [...covered].some((channel) => channel !== main.channel && !commonChannels.has(channel) && setOn(ctx, channel));
    const items = ITEM_LISTS[main.channel];
    const listed = list ?? items;
    const popoverList =
        listed === undefined ? undefined : <ItemListEditor ctx={ctx} channel={main.channel} list={listed} />;
    const head = headOf(rubric, thing.id, main.channel, listed !== undefined);
    const { tip, notes } = modelSays(ctx, thing.id, title, modelStates);
    // Every thing's pop-over holds at least its main value's line, which varies by data (design 2.6, 7.1).
    const settings = (
        <RowSettings
            label={`${title} settings`}
            title={headingOf(thing.id, name, title)}
            tip={tip}
            changed={changed}
            opened={open}
            onOpenChange={setOpen}
        >
            {rubric === undefined ? (
                <>
                    {notes}
                    {member}
                    {others.map((descriptor) => (
                        <Field key={descriptor.channel} ctx={ctx} descriptor={descriptor} />
                    ))}
                </>
            ) : (
                <ThingPopover
                    ctx={ctx}
                    rubric={rubric}
                    others={others}
                    first={
                        <>
                            {notes}
                            {member}
                            <FirstLines ctx={ctx} main={main} />
                        </>
                    }
                    head={head}
                    extra={params?.main}
                    moreGroups={params?.groups}
                    after={popoverList}
                />
            )}
        </RowSettings>
    );
    const remove = (): void => {
        onCancel();
        (entry === undefined
            ? unsetIn(ctx, all, { name: title, shape: thing.id === "shape" })
            : removeEntry(ctx, entry.id)
        )
            .then(() => {
                // Said as its minus names it ("Node shape removed").
                store.set({ announcement: `${title} removed` });
            })
            .catch((error: unknown) => {
                store.set({ notice: { message: failureWords(name, "removed", error), error: true } });
            });
    };
    const removeLabel = `Remove ${title.toLowerCase()}`;
    // A data or text row below always draws its "...": its pop-over may stay open (the row's last draw is reset
    // further down for every other row).
    settingsShown.current = open;
    // A node's Pie, Chart or Record: its row picks data entries or Fixed, and draws its entries under it.
    const data = dataChannelOf(ctx, thing.id, entry?.id);
    if (data !== undefined) {
        return (
            <div ref={box} data-thing={thing.id}>
                <DataRow
                    ctx={ctx}
                    // Every data row just added opens its add list at once, as Pie, Stripes and Chart alike (design 5.1).
                    picking={opening}
                    heading={headingOf(thing.id, name, title)}
                    thing={thing.id}
                    start={thing.start ?? main.channel}
                    channel={data}
                    name={name}
                    title={title}
                    fixedSettings={settings}
                    // Fixed by default: the row shows its fixed values (a list's swatches, a record's first words),
                    // opening its pop-over; its link makes it draw from data.
                    fixedControl={fixedValue(ctx, thing.name, list, items, () => {
                        setOpen(true);
                    })}
                    removeLabel={removeLabel}
                    onRemove={remove}
                    fixedLines={setLines.map((line) => (
                        <RubricLine key={line.channel} ctx={ctx} line={line} named />
                    ))}
                />
            </div>
        );
    }
    if (text?.words === main.channel) {
        return (
            <div data-thing={thing.id} data-label-entry={entry?.id}>
                <LabelRow
                    ctx={ctx}
                    kind={text}
                    name={name}
                    title={title}
                    channels={channels}
                    pending={pending}
                    opensAs={opensAs}
                    member={member}
                    removeLabel={removeLabel}
                    onRemove={remove}
                    entry={entry?.id}
                    open={open}
                    onOpenChange={setOpen}
                />
            </div>
        );
    }
    const picker =
        thing.id === "image" && picking ? (
            // The row "+" added, its picture picker open at once: compact-mantine's ImagePicker.
            <LineFrame
                line="node.image:pick"
                name={name}
                set={false}
                rule="R16"
                control={
                    <ImageField
                        label={name}
                        value={undefined}
                        defaultOpened
                        onPick={(ref) => {
                            setPicking(false);
                            writeIn(ctx, "node.image", { value: ref }).catch((error: unknown) => {
                                store.set({
                                    notice: { message: failureWords(thing.name, "added", error), error: true },
                                });
                            });
                        }}
                        onDismiss={() => {
                            setPicking(false);
                            // Escape before a pick takes the row "+" added back, and says so.
                            if (!setOn(ctx, "node.image")) {
                                onCancel();
                                store.set({ announcement: `${title} not added` });
                            }
                        }}
                    />
                }
                modifier={null}
                removeName={undefined}
                onRemove={() => undefined}
            />
        ) : null;
    // A basic shape's row has no settings pop-over (owner, 2026-11-23): its drop-down picks the shape, a model or a
    // shader, and the lines a layer sets (Rotation, Corners, Custom shape) are drawn under it.
    const plainShape = thing.id === "shape" && replacing === undefined && main.channel === "node.shape";
    // A row whose pop-over would only repeat its panel lines has no "..." (design "Input rules", 2026-11-27): its link
    // (none for a value list spanning channels, a Finish's Shading) is on its own line. An open pop-over stays until
    // closed, so writing its last unset line never takes it away under the pointer.
    const repeats = repeatsPanel(ctx, rubric, main, head, setLines, [member, params, listed]);
    const bare = repeats && !settingsShown.current;
    settingsShown.current = open && !bare;
    const slots: RowSlots =
        plainShape || bare
            ? { slot: shapeLink(ctx, plainShape), removeLabel, onRemove: remove }
            : {
                  slot: settings,
                  removeLabel,
                  onRemove: remove,
                  onOpen: () => {
                      setOpen(true);
                  },
              };
    const mainProps: MainLineProps = {
        ctx,
        thing: { ...thing, name },
        hint: kind?.hint,
        main,
        row: rubric?.row,
        replacing: replacing?.shader,
        pending,
        onCancel,
        slots,
    };
    return (
        <RowLines
            ctx={ctx}
            id={thing.id}
            mainProps={mainProps}
            picker={picker}
            setLines={setLines}
            order={orderOf(rubric)}
            others={others}
            box={box}
        />
    );
}

/**
 * A rubric's lines in the pop-over's order: its common lines, its main lines, then its groups' lines.
 * @param rubric - the thing's rubric, if any.
 * @returns the lines.
 */
function orderOf(rubric: ThingRubric | undefined): readonly LineSpec[] {
    return rubric === undefined
        ? []
        : [...(rubric.common ?? []), ...rubric.main, ...(rubric.groups ?? []).flatMap((group) => group.lines)];
}

/**
 * A thing row's lines: its main line (or an Image's picker), its set lines and other fields.
 * @param props - Component props
 * @param props.ctx - the row
 * @param props.id - the thing's id
 * @param props.mainProps - its main line's
 * @param props.picker - an Image's picker, open in place of its main line
 * @param props.setLines - the rubric lines the layer sets
 * @param props.order - every rubric line in the pop-over's order, which says which set lines share a line (rule 8)
 * @param props.others - set values its rubric has no line for
 * @param props.box - the row's box
 * @returns The lines
 */
function RowLines({
    ctx,
    id,
    mainProps,
    picker,
    setLines,
    order,
    others,
    box,
}: Readonly<{
    ctx: RowContext;
    id: string;
    mainProps: MainLineProps;
    picker: React.ReactNode;
    setLines: readonly LineSpec[];
    order: readonly LineSpec[];
    others: readonly ChannelDescriptor[];
    box: React.RefObject<HTMLDivElement | null>;
}>): React.JSX.Element {
    // Every line of the thing the layer sets, in the pop-over's order, named, each with its minus (design 2.5); a
    // number's Unit the rubric marks `beside` shares its line (rule 8).
    return (
        <div ref={box} data-thing={id}>
            {picker ?? <MainLine {...mainProps} />}
            {pairedLines(
                order,
                (line, side) => (
                    <RubricLine key={lineKey(line)} ctx={ctx} line={line} named half={side} />
                ),
                (line) => setLines.includes(line),
            )}
            {others.map((descriptor) => (
                <Field key={descriptor.channel} ctx={ctx} descriptor={descriptor} />
            ))}
        </div>
    );
}
