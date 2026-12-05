import {
    ControlSection,
    EntityChip,
    FieldRow,
    focusWithRing,
    ListboxCheck,
    PanelLabelsProvider,
    SegmentedControl,
} from "@graphty/compact-mantine";
import type { GraphSession, LoadedSource, ValueType } from "@graphty/graphty-element/session";
import { ActionIcon, Select, Text, Tooltip } from "@mantine/core";
import React, { useEffect, useRef, useState } from "react";

import { MEANING_WORDS } from "../analyze/words";
import { sourceStepsOn } from "../features";
import { GLYPHS } from "../glyphs";
import { formatNumber } from "../inspector/words";
import { TIME_FIELD_EVENTS, useSessionEvents } from "../sessionEvents";
import type { WorkspaceStore } from "../state/store";
import { useWorkspace, useWorkspaceState } from "../state/WorkspaceContext";
import { AddButton, type AddOption } from "../style/Section";
import { failWords } from "../table/columns";
import { designate, unitOf } from "../time/timeActions";
import { UNIT_CHOICES } from "../time/timeWords";
import { pickEnd } from "./commands";
import { rowsAreOf, useHeldEnds } from "./readAs";
import { TypeGlyphIcon } from "./TypeGlyphIcon";
import {
    columnChoices,
    columnGlyph,
    DIRECTIONS,
    type EntryId,
    FIELD_ENTRIES,
    FIELD_ROWS,
    type FieldEntry,
    type FieldSide,
    fileKindChoices,
    isNumeric,
    KIND_OF,
    kindChoices,
    loadValue,
    LOCATION_ENTRIES,
    roleHolder,
    ROWS_ARE,
    sidesOf,
    tableRoles,
    type TypeGlyph,
    unusedWords,
} from "./words";

/** The Select value that means no column. */
const NONE = "__none__";

/** What an id that appears under two kinds makes. */
const SHARED_IDS = ["Same node", "Different nodes"];

/** The glyph each kind of entry wears. */
const ENTRY_GLYPHS: Readonly<Record<EntryId, (typeof GLYPHS)[keyof typeof GLYPHS]>> = {
    label: GLYPHS.label,
    kind: GLYPHS.category,
    kindName: GLYPHS.category,
    weight: GLYPHS.weight,
    time: GLYPHS.time,
    latitude: GLYPHS.location,
    longitude: GLYPHS.location,
    coordinates: GLYPHS.location,
    country: GLYPHS.location,
    region: GLYPHS.location,
    city: GLYPHS.location,
    x: GLYPHS.layout,
    y: GLYPHS.layout,
    z: GLYPHS.layout,
    edgeId: GLYPHS.key,
    sourceKind: GLYPHS.category,
    targetKind: GLYPHS.category,
};

/** A pick list's choice: a value, or a value with its label, its kind's glyph and a detail. */
type Choice =
    string | { readonly value: string; readonly label: string; readonly glyph?: TypeGlyph; readonly detail?: string };

/** The type an entry's column is read as, where it must be one: the rest list "N will not convert". */
const ENTRY_TYPES: Partial<Readonly<Record<EntryId, ValueType>>> = {
    weight: "number",
    time: "date",
    latitude: "number",
    longitude: "number",
    x: "number",
    y: "number",
    z: "number",
};

/**
 * An entry's column choices, each with its kind's glyph: the ones that fit first (already the
 * type the entry reads, then every value converting), then the rest, each saying how many of its
 * values will not convert, as the header's Type menu does.
 * @param session - the element's session.
 * @param attributes - `data.attributes()`.
 * @param side - nodes or edges.
 * @param entry - the entry.
 * @param names - the column names it offers.
 * @returns the choices.
 */
function columnOptions(
    session: GraphSession,
    attributes: ReturnType<GraphSession["data"]["attributes"]>,
    side: FieldSide,
    entry: EntryId,
    names: readonly string[],
): Choice[] {
    const kind = KIND_OF[side];
    const type = ENTRY_TYPES[entry];
    const ranked = names.map((name) => {
        const column = attributes.find((a) => a.kind === kind && a.name === name);
        if (column === undefined) {
            return { rank: 0, choice: { value: name, label: name } };
        }
        const glyph = columnGlyph(session, column);
        const already = type === undefined || (type === "number" ? isNumeric(column) : column.measurement === "time");
        const detail = already ? undefined : failWords(session, { kind, name }, type);
        let rank = 0;
        if (detail !== undefined) {
            rank = 2;
        } else if (!already) {
            rank = 1;
        }
        return { rank, choice: { value: name, label: name, glyph, ...(detail === undefined ? {} : { detail }) } };
    });
    ranked.sort((a, b) => a.rank - b.rank);
    return ranked.map((each) => each.choice);
}

/**
 * Draws a column choice: the list's check, its kind's glyph, its name and its detail.
 * @param input - Mantine's option.
 * @param input.option - the option.
 * @param input.option.value - its value.
 * @param input.option.label - its label.
 * @param choices - the choices, for their glyphs and details.
 * @returns the option's content.
 */
function renderChoice(
    { option }: { option: { value: string; label: string } },
    choices: readonly Choice[],
): React.ReactNode {
    const choice = choices.find((each) => typeof each !== "string" && each.value === option.value);
    const glyph = typeof choice === "string" ? undefined : choice?.glyph;
    const detail = typeof choice === "string" ? undefined : choice?.detail;
    return (
        <>
            <ListboxCheck />
            {glyph === undefined ? null : (
                // The type glyph at its own 14 px, as the table's headers draw it.
                <span aria-hidden="true" style={{ display: "inline-flex", flex: "none", marginInlineEnd: 6 }}>
                    <TypeGlyphIcon glyph={glyph} />
                </span>
            )}
            <span className="cm-listbox-label">{option.label}</span>
            {detail === undefined ? null : (
                <Text span size="xs" c="dimmed" ml="auto" pl="xs">
                    {detail}
                </Text>
            )}
        </>
    );
}

/** A side's word in a control's name. */
const SIDE_WORD: Readonly<Record<FieldSide, string>> = { nodes: "Node", edges: "Edge" };

/**
 * A drop-down that a `FieldRow` captions: the row reads `label` and draws it as the small label
 * above, so the drop-down takes it only as its accessible name (`name`, when that differs).
 * @param props - Mantine Select's props, and the caption
 * @param props.label - the caption above the drop-down
 * @param props.name - the drop-down's accessible name, when not the caption
 * @param props.note - a tooltip on the drop-down, when it needs one
 * @returns the drop-down
 */
function CaptionedSelect({
    label,
    name = label,
    note,
    ...props
}: Omit<React.ComponentProps<typeof Select>, "label"> & {
    readonly label: string;
    readonly name?: string;
    readonly note?: string;
}): React.JSX.Element {
    const select = <Select size="xs" allowDeselect={false} aria-label={name} aria-description={note} {...props} />;
    return note === undefined ? (
        select
    ) : (
        <Tooltip label={note}>
            <div style={{ width: "100%" }}>{select}</div>
        </Tooltip>
    );
}

/**
 * One dropdown row: a pick list of the choices under its small label, with `none` when asked for.
 * @param props - Component props
 * @param props.label - the row's label
 * @param props.name - the dropdown's accessible name, when not the label
 * @param props.withNone - whether `none` is offered
 * @param props.value - the choice now, or null for none
 * @param props.choices - what it offers, as values or as values with labels
 * @param props.onPick - takes the picked choice, or null for none
 * @returns the drop-down, for a `FieldRow`
 */
function PickField({
    label,
    name = label,
    value,
    choices,
    withNone = false,
    onPick,
}: Readonly<{
    label: string;
    name?: string;
    value: string | null;
    choices: readonly (string | { readonly value: string; readonly label: string })[];
    withNone?: boolean;
    onPick: (value: string | null) => void;
}>): React.JSX.Element {
    const none = withNone ? [{ value: NONE, label: "None" }] : [];
    return (
        <CaptionedSelect
            label={label}
            name={name}
            data={[
                ...none,
                ...choices.map((choice) => (typeof choice === "string" ? { value: choice, label: choice } : choice)),
            ]}
            value={value ?? (withNone ? NONE : null)}
            onChange={(picked) => {
                const next = picked === null || picked === NONE ? null : picked;
                if (next !== value) {
                    onPick(next);
                }
            }}
        />
    );
}

/**
 * One grouped-buttons row, for a choice of fewer than six: its small label above.
 * @param props - Component props
 * @param props.label - the caption above
 * @param props.name - the group's accessible name, when not the caption
 * @param props.value - the choice now
 * @param props.data - the choices
 * @param props.onPick - takes the picked choice
 * @returns the row
 */
function ChoiceRow({
    label,
    name = label,
    value,
    data,
    onPick,
}: Readonly<{
    label: string;
    name?: string;
    value: string;
    data: readonly { readonly value: string; readonly label: string }[];
    onPick: (value: string) => void;
}>): React.JSX.Element {
    return (
        <FieldRow>
            <SegmentedControl
                label={label}
                aria-label={name}
                fullWidth
                size="xs"
                value={value}
                data={data.map((each) => ({ value: each.value, label: each.label }))}
                onChange={(picked) => {
                    if (picked !== value) {
                        onPick(picked);
                    }
                }}
            />
        </FieldRow>
    );
}

/**
 * One entry of the Fields list: its column under the entry's name, its kind's glyph inside the
 * drop-down, and a minus. An entry the element lists but does not read is dimmed, and says why in
 * a tooltip and its description.
 * @param props - Component props
 * @param props.side - nodes or edges
 * @param props.entry - the kind of entry
 * @param props.name - the control's accessible name
 * @param props.value - the control's value, or null while it has none
 * @param props.choices - what the control offers
 * @param props.repick - whether picking the value shown again counts
 * @param props.note - why the element does not read it, when it does not
 * @param props.onPick - takes a pick
 * @param props.onRemove - the minus
 * @returns the entry
 */
function EntryRow({
    side,
    entry,
    name,
    value,
    choices,
    repick = false,
    note,
    onPick,
    onRemove,
}: Readonly<{
    side: FieldSide;
    entry: FieldEntry;
    name: string;
    value: string | null;
    choices: readonly Choice[];
    repick?: boolean;
    note?: string;
    onPick: (value: string) => void;
    onRemove: () => void;
}>): React.JSX.Element {
    const noun = `${SIDE_WORD[side].toLowerCase()} ${entry.name.toLowerCase()}`;
    return (
        <FieldRow
            data-entry={entry.id}
            data-unused={note === undefined ? undefined : true}
            className={note === undefined ? undefined : "dp-entry-unused"}
            trailing={
                <Tooltip label={`Remove ${noun}`}>
                    <ActionIcon variant="subtle" size="sm" aria-label={`Remove ${noun}`} onClick={onRemove}>
                        <GLYPHS.remove size={14} aria-hidden />
                    </ActionIcon>
                </Tooltip>
            }
        >
            <CaptionedSelect
                label={entry.name}
                name={name}
                note={note}
                leftSection={React.createElement(ENTRY_GLYPHS[entry.id], { size: 14, "aria-hidden": true })}
                data={choices.map((choice) =>
                    typeof choice === "string"
                        ? { value: choice, label: choice }
                        : { value: choice.value, label: choice.label },
                )}
                renderOption={(input) => renderChoice(input, choices)}
                value={value}
                onChange={(next) => {
                    if (next !== null && next !== value) {
                        onPick(next);
                    }
                }}
                onOptionSubmit={(next) => {
                    if (repick && next === value) {
                        onPick(next);
                    }
                }}
            />
        </FieldRow>
    );
}

/** The load entries whose values are kind names, not columns. */
const NAMED_LOADS: ReadonlySet<string> = new Set(["kindName", "sourceKind", "targetKind"]);

/**
 * What "+" offers for an entry not listed yet: the entry itself, added with the column the element
 * finds obvious for its role (`data.roleCandidate`) or the only kind name offered, or a submenu of
 * its columns. Time is always a submenu, the obvious column first. Each key is the
 * entry's id and the column, as `id=column`. An entry with no column to offer is left out.
 * @param session - the element's session.
 * @param kind - node or edge.
 * @param entry - the entry.
 * @param choices - its column's choices.
 * @returns the option, or none.
 */
function addOption(
    session: GraphSession,
    kind: "node" | "edge",
    entry: FieldEntry,
    choices: readonly Choice[],
): AddOption[] {
    const items = choices.map((choice) => (typeof choice === "string" ? { value: choice, label: choice } : choice));
    // A kind's name, not a column: when only one is offered (the file's name), it is the one.
    const onlyName = entry.load !== undefined && NAMED_LOADS.has(entry.load) && items.length === 1;
    let best: string | null = null;
    if (onlyName) {
        best = items[0].value;
    } else if (entry.role !== undefined) {
        best = session.data.roleCandidate(kind, entry.role);
    }
    if (best !== null && items.some((item) => item.value === best)) {
        if (entry.id !== "time") {
            return [{ key: `${entry.id}=${best}`, label: entry.name }];
        }
        // Time always asks, as it turns the timeline on: the element's best column leads the submenu.
        items.sort((a, b) => Number(b.value === best) - Number(a.value === best));
    }
    if (items.length === 0) {
        return [];
    }
    return [
        {
            key: entry.id,
            label: entry.name,
            choices: items.map((item) => ({
                key: `${entry.id}=${item.value}`,
                label: item.label,
                ...("detail" in item && item.detail !== undefined ? { detail: item.detail } : {}),
            })),
        },
    ];
}

/**
 * Hands focus to a group's "+" on the render after it is asked for.
 * @returns the group's ref and the call that asks.
 */
function useFocusPlus(): [React.RefObject<HTMLDivElement | null>, () => void] {
    const group = useRef<HTMLDivElement>(null);
    // on reload: fresh: request: a one-time ask to focus a group's "+", cleared once it has
    const [asked, setAsked] = useState(0);
    useEffect(() => {
        if (asked > 0) {
            group.current?.querySelector<HTMLElement>("[data-plus]")?.focus();
        }
    }, [asked]);
    return [
        group,
        () => {
            setAsked((n) => n + 1);
        },
    ];
}

/**
 * The time entry's designation (`session.time`), which the timeline reads with the column's unit.
 * The timeline reads one column: a pick on one side keeps the other side only when it names the
 * same column. The side's end and spells stay while its column does.
 * @param session - the element's session.
 * @param store - the chrome store.
 * @param side - nodes or edges.
 * @param start - the column, or null for none.
 * @param change - what was picked besides: the unit, or the end column (null for none).
 * @param change.unit - the unit, when picked.
 * @param change.end - the end column, when picked.
 */
function designateTime(
    session: GraphSession,
    store: WorkspaceStore,
    side: FieldSide,
    start: string | null,
    change: { readonly unit?: (typeof UNIT_CHOICES)[number]["value"]; readonly end?: string | null } = {},
): void {
    const now = session.time.field ?? {};
    const otherSide = side === "nodes" ? "edges" : "nodes";
    const other = now[otherSide];
    const keep = other !== undefined && (start === null || other.start === start);
    const own = now[side]?.start === start ? now[side] : undefined;
    const end = change.end === undefined ? own?.end : change.end;
    const unit = change.unit ?? own?.unit;
    const field = {
        ...(keep ? { [otherSide]: other } : {}),
        ...(start === null
            ? {}
            : {
                  [side]: {
                      start,
                      ...(unit === undefined ? {} : { unit }),
                      ...(end === undefined || end === null ? {} : { end }),
                      ...(own?.spells === undefined ? {} : { spells: own.spells }),
                      ...(own?.parseZone === undefined ? {} : { parseZone: own.parseZone }),
                  },
              }),
    };
    designate(session, store, Object.keys(field).length === 0 ? null : field);
}

/**
 * One side's group: its chip with a "+" at the right end, its fixed structure rows, then its
 * entries -- only the kinds of field the element reports (a role a column has, a location it
 * reads), so a detected one is listed with no action from the reader and nothing detected leaves
 * the list empty. "+" offers the kinds not listed yet: one with a column the element finds obvious
 * for it (`data.roleCandidate`) is added with that column, and any other (and Time always, its
 * obvious column first) opens a submenu of its columns, the entry added once one is picked. Either way focus goes to the new entry's column.
 * The minus takes the role away through the element, focus then going to "+".
 * @param props - Component props
 * @param props.side - nodes or edges
 * @param props.count - the chip's count
 * @param props.source - the selected load
 * @param props.attributes - `data.attributes()`, read once per render of the section
 * @param props.fixed - the fixed rows, drawn above the entries
 * @param props.onReload - reads the load again with new choices
 * @param props.onFail - called when the element refuses a change
 * @returns the group
 */
function SideGroup({
    side,
    count,
    source,
    attributes,
    fixed,
    onReload,
    onFail,
}: Readonly<{
    side: FieldSide;
    count: number;
    source: LoadedSource | undefined;
    attributes: ReturnType<GraphSession["data"]["attributes"]>;
    fixed: React.ReactNode;
    onReload: (choices: Parameters<GraphSession["data"]["reloadSource"]>[1]) => void;
    onFail: () => void;
}>): React.JSX.Element | null {
    const { session, store } = useWorkspace();
    const [group, focusPlus] = useFocusPlus();
    const kind = KIND_OF[side];
    const roles = tableRoles(source, side);
    const reloadable = source?.reloadable === true && roles !== undefined;
    // `located` is read once a render: it reads every node's values.
    const located = side === "nodes" ? session?.layout.locationColumns() : undefined;
    const locationOf = (entry: FieldEntry): string | null | undefined => {
        if (located === undefined || !LOCATION_ENTRIES.some((each) => each.id === entry.id)) {
            return undefined;
        }
        // The graph's location, listed under the load whose rows carry its column.
        const column = located.kinds[entry.id as keyof typeof located.kinds] ?? null;
        const own = source === undefined || attributes.some((each) => each.kind === kind && each.name === column);
        return own ? column : null;
    };
    const holderOf = (entry: FieldEntry): string | null => {
        const location = locationOf(entry);
        if (location !== undefined) {
            return location;
        }

        if (entry.role !== undefined) {
            return roleHolder(attributes, side, entry.role);
        }
        return entry.load !== undefined && reloadable ? loadValue(roles, entry.load) : null;
    };
    const present = (entry: FieldEntry): boolean => holderOf(entry) !== null;
    const available = (entry: FieldEntry): boolean => entry.load === undefined || reloadable;
    const entries = FIELD_ENTRIES[side].filter(available);
    const presentNow = new Set(entries.filter(present).map((entry) => entry.id));
    // An entry asked for -- just added from "+", or from elsewhere (the Overview's Set in Data) --
    // is brought into view and focused once it is listed.
    const wanted = useWorkspaceState((state) => state.fieldsEntry);
    const wantedHere = wanted?.startsWith(`${side}:`) === true ? wanted.slice(side.length + 1) : null;
    const ready = wantedHere !== null && presentNow.has(wantedHere as EntryId);
    useEffect(() => {
        if (!ready) {
            return;
        }
        const field = group.current?.querySelector<HTMLElement>(`[data-entry="${wantedHere}"] input`);
        if (field !== null && field !== undefined) {
            field.scrollIntoView({ block: "nearest" });
            focusWithRing(field);
        }
        store.set({ fieldsEntry: null });
    }, [ready, wantedHere, group, store]);
    if (session === null) {
        return null;
    }
    // What an entry's column offers, and what picking one does: the same from its row and from "+".
    const choicesOf = (entry: FieldEntry, holder: string | null): Choice[] => {
        const key = entry.load;
        if (key === "kindName") {
            return fileKindChoices(source, holder);
        }
        if (key === "sourceKind" || key === "targetKind") {
            return kindChoices(roles, holder);
        }
        return columnOptions(session, attributes, side, entry.id, columnChoices(attributes, source, side, holder));
    };
    const pickOf =
        (entry: FieldEntry) =>
        (picked: string): void => {
            const key = entry.load;
            if (key !== undefined) {
                if (source !== undefined) {
                    onReload({ mapping: { [side]: { [key]: picked } } });
                }
            } else if (entry.id === "time") {
                designateTime(session, store, side, picked);
            } else {
                session.data.setRole({ kind, name: picked }, entry.role ?? "label").catch(onFail);
            }
        };
    const offered = entries
        .filter((entry) => !presentNow.has(entry.id))
        .flatMap((entry) => addOption(session, kind, entry, choicesOf(entry, null)));
    const add = (key: string): void => {
        const at = key.indexOf("=");
        const entry = entries.find((each) => each.id === key.slice(0, at));
        if (at < 0 || entry === undefined) {
            return;
        }
        // Focus goes to the entry's column once the element lists it.
        store.set({ fieldsEntry: `${side}:${entry.id}` });
        pickOf(entry)(key.slice(at + 1));
    };
    const rowOf = (entry: FieldEntry): React.ReactNode => {
        if (!presentNow.has(entry.id)) {
            return null;
        }
        let name = entry.load === undefined ? `${SIDE_WORD[side]} ${entry.name.toLowerCase()}` : entry.name;
        if (locationOf(entry) !== undefined) {
            name = `${name} column`;
        }
        const holder = holderOf(entry);
        const common = { side, entry, name, value: holder };
        if (entry.load !== undefined) {
            const key = entry.load;
            return (
                <EntryRow
                    key={entry.id}
                    {...common}
                    choices={choicesOf(entry, holder)}
                    onPick={pickOf(entry)}
                    onRemove={() => {
                        focusPlus();
                        if (source !== undefined) {
                            onReload({ mapping: { [side]: { [key]: null } } });
                        }
                    }}
                />
            );
        }
        const numeric = entry.id === "weight";
        if (entry.id === "time") {
            return (
                <TimeEntry
                    key={entry.id}
                    session={session}
                    store={store}
                    common={common}
                    offered={attributes}
                    source={source}
                    onRemove={focusPlus}
                />
            );
        }
        const meaning = session.config.data.knownFields.edgeWeightMeaning ?? null;
        const isLocation = locationOf(entry) !== undefined;
        const unused = located?.unused.find((fact) => fact.params.kind === entry.id);
        return (
            <React.Fragment key={entry.id}>
                <EntryRow
                    {...common}
                    // A location the element found is only preselected: picking it designates it.
                    repick={isLocation && located?.from === "detected"}
                    note={unused === undefined ? undefined : unusedWords(unused)}
                    choices={choicesOf(entry, holder)}
                    onPick={pickOf(entry)}
                    onRemove={() => {
                        focusPlus();
                        if (holder !== null) {
                            session.data.setRole({ kind, name: holder }, null).catch(onFail);
                        }
                    }}
                />
                {numeric && side === "edges" && holder !== null ? (
                    <ChoiceRow
                        label="Higher means"
                        // Starts with the words on screen, so a reader who says them reaches it.
                        name="Higher means, edge weight"
                        // Unset is the element's default, not stated: shown as None.
                        value={meaning ?? NONE}
                        data={[
                            { value: NONE, label: "None" },
                            ...Object.entries(MEANING_WORDS).map(([value, label]) => ({ value, label })),
                        ]}
                        onPick={(picked) => {
                            const next = picked === NONE ? null : (picked as NonNullable<typeof meaning>);
                            session.config.set({ data: { knownFields: { edgeWeightMeaning: next } } }).catch(onFail);
                        }}
                    />
                ) : null}
            </React.Fragment>
        );
    };
    return (
        <div ref={group} data-fields-side={side}>
            <FieldRow trailing={<AddButton kind={kind} title="Attributes" options={offered} onAdd={add} />}>
                <Text size="xs" truncate>
                    {side === "nodes" ? "Nodes" : "Edges"}
                </Text>
                <span>
                    <EntityChip kind={kind}>{formatNumber(count)}</EntityChip>
                </span>
            </FieldRow>
            {side === "nodes" ? <RepeatedIds source={source} /> : null}
            {fixed}
            {entries.map(rowOf)}
        </div>
    );
}

/**
 * How many of a source's node rows were left out for repeating an earlier row's key (the node
 * keeps the first row's values), as graphty-element counts them; nothing when none was.
 * @param props - Component props
 * @param props.source - the load
 * @returns the row, or null
 */
function RepeatedIds({ source }: Readonly<{ source: LoadedSource | undefined }>): React.JSX.Element | null {
    const repeated = source?.rowsLeftOut?.["left-out:repeated-key"] ?? 0;
    if (repeated === 0) {
        return null;
    }
    return (
        <FieldRow>
            <Text size="xs" truncate>
                Repeated ids
            </Text>
            <Text size="xs">{formatNumber(repeated)}</Text>
        </FieldRow>
    );
}

/**
 * The Time entry: a column the timeline reads (`session.time`), the columns read as time first,
 * and under it, for a number column, the unit its numbers are in, and the column where each
 * element ends, which makes the field one of intervals.
 * @param props - Component props
 * @param props.session - the element's session
 * @param props.store - the chrome store
 * @param props.common - the entry's shared props
 * @param props.offered - the columns it can name
 * @param props.source - the selected load
 * @param props.onRemove - called once the minus was pressed
 * @returns the entry and its Unit and End rows
 */
function TimeEntry({
    session,
    store,
    common,
    offered,
    source,
    onRemove,
}: Readonly<{
    session: GraphSession;
    store: WorkspaceStore;
    common: Omit<React.ComponentProps<typeof EntryRow>, "choices" | "onPick" | "onRemove">;
    offered: ReturnType<GraphSession["data"]["attributes"]>;
    source: LoadedSource | undefined;
    onRemove: () => void;
}>): React.JSX.Element {
    const { side, value: holder } = common;
    const kind = KIND_OF[side];
    const names = columnOptions(session, offered, side, "time", columnChoices(offered, source, side, holder));
    const column = offered.find((a) => a.kind === kind && a.name === holder);
    const unit = unitOf(session);
    const designated = session.time.field?.[side];
    return (
        <>
            <EntryRow
                {...common}
                choices={names}
                onPick={(picked) => {
                    designateTime(session, store, side, picked);
                }}
                onRemove={() => {
                    onRemove();
                    designateTime(session, store, side, null);
                }}
            />
            {designated !== undefined && holder !== null && column !== undefined && isNumeric(column) ? (
                <ChoiceRow
                    label="Unit"
                    name={`${common.name} unit`}
                    value={unit}
                    data={UNIT_CHOICES}
                    onPick={(picked) => {
                        designateTime(session, store, side, holder, {
                            unit: UNIT_CHOICES.find((choice) => choice.value === picked)?.value,
                        });
                    }}
                />
            ) : null}
            {designated !== undefined && holder !== null ? (
                <FieldRow>
                    <PickField
                        label="End"
                        name={`${common.name} end`}
                        value={designated.end ?? null}
                        withNone
                        choices={offered.filter((a) => a.kind === kind && a.name !== holder).map((a) => a.name)}
                        onPick={(end) => {
                            designateTime(session, store, side, holder, { end });
                        }}
                    />
                </FieldRow>
            ) : null}
        </>
    );
}

/**
 * The columns a load's group lists: those its rows carry (graphty-element's
 * `AttributeDescriptor.sources`), so a second load's columns never show under the first. A column
 * two loads carry is listed under each. With no load, every column.
 * @param session - the element's session
 * @param source - the load, or undefined
 * @returns the columns
 */
function attributesOf(
    session: GraphSession,
    source: LoadedSource | undefined,
): ReturnType<GraphSession["data"]["attributes"]> {
    const all = session.data.attributes();
    return source === undefined ? all : all.filter((each) => each.sources?.includes(source.key) === true);
}

/**
 * Whether a join of a source's rows brought nodes, however the rows themselves were read.
 * @param session - the element's session.
 * @param source - the source.
 * @returns true when one did.
 */
function joinedNodes(session: GraphSession, source: LoadedSource | undefined): boolean {
    return (
        source !== undefined &&
        source.counts.nodes > 0 &&
        sourceStepsOn(session) &&
        session.data.steps().some((step) => step.source === source.key && step.op !== "join.add")
    );
}

/**
 * The sides Fields shows: a load's own and always Edges, or for a graph not loaded from one, each
 * side with columns.
 * @param attributes - `data.attributes()`.
 * @param source - the selected load.
 * @param broughtNodes - whether a join of the load's rows brought nodes.
 * @returns the sides.
 */
function sidesShown(
    attributes: ReturnType<GraphSession["data"]["attributes"]>,
    source: LoadedSource | undefined,
    broughtNodes = false,
): FieldSide[] {
    const sides = ["nodes", "edges"] as const;
    if (source === undefined) {
        return sides.filter((side) => attributes.some((a) => a.kind === KIND_OF[side]));
    }
    // A load always has Edges, whether or not it made any or carries columns for them (the owner,
    // 2026-11-07: "Edges should always be present"): a joined file makes edges its own rows are not.
    const own = sidesOf(source);
    return sides.filter((side) => side === "edges" || own === undefined || own.includes(side) || broughtNodes);
}

/**
 * The graph's direction, an edge-side row that is a setting of the whole graph.
 * @param props - Component props
 * @param props.session - the element's session
 * @param props.onFail - called when the element refuses a change
 * @returns the row
 */
function DirectionRow({
    session,
    onFail,
}: Readonly<{
    session: GraphSession;
    onFail: () => void;
}>): React.JSX.Element {
    const { directed } = session.config.data;
    return (
        <ChoiceRow
            label="Direction"
            value={String(directed)}
            data={DIRECTIONS}
            onPick={(picked) => {
                const next = picked === "auto" ? "auto" : picked === "true";
                session.config.set({ data: { directed: next } }).catch(onFail);
            }}
        />
    );
}

/**
 * Reads a load again with new choices, and says so when the element refuses.
 * @param session - the element's session
 * @param store - the chrome store
 * @param source - the load
 * @returns the fail notice, and the reload
 */
function reloadOf(
    session: GraphSession,
    store: WorkspaceStore,
    source: LoadedSource | undefined,
): {
    readonly fail: () => void;
    readonly reload: (choices: Parameters<GraphSession["data"]["reloadSource"]>[1]) => void;
} {
    const fail = (): void => {
        // An entry asked for by "+" will not be listed now: nothing waits to focus it.
        store.set({ notice: { message: "Field not changed" }, fieldsEntry: null });
    };
    return {
        fail,
        reload: (choices) => {
            if (source !== undefined) {
                session.data.reloadSource(source.key, choices).catch(fail);
            }
        },
    };
}

/**
 * What a load's rows offer to edit: the chrome store, the ends held while being picked, the load's
 * columns, and the reload that writes a change.
 * @param session - the element's session
 * @param source - the load, or undefined
 * @returns them
 */
function useLoadEdits(
    session: GraphSession,
    source: LoadedSource | undefined,
): ReturnType<typeof reloadOf> & {
    readonly store: WorkspaceStore;
    readonly ends: ReturnType<typeof useHeldEnds>;
    readonly attributes: ReturnType<GraphSession["data"]["attributes"]>;
} {
    const { store } = useWorkspace();
    const ends = useHeldEnds(source);
    return { store, ends, attributes: attributesOf(session, source), ...reloadOf(session, store, source) };
}

/**
 * The settings chosen when a load's rows are read, which read it again when changed: Rows are,
 * the node Id or an edge's Source and Target (on one line), and whether an id under two kinds is
 * one node. They sit in the load's Read as pop-over, and in its entry only while the ends of rows
 * just said to be edges are being picked.
 * @param props - Component props
 * @param props.session - the element's session
 * @param props.source - the load
 * @returns the rows
 */
export function ReadAsRows({
    session,
    source,
}: Readonly<{ session: GraphSession; source: LoadedSource }>): React.JSX.Element {
    const { store, ends, attributes, fail, reload } = useLoadEdits(session, source);
    const rowsAre = rowsAreOf(source, ends);
    const kinds = source.reloadable === true ? session.data.lastImport()?.kinds : undefined;
    const fixed = (side: FieldSide): React.ReactNode => {
        const roles = tableRoles(source, side);
        if (ends !== null || source.reloadable !== true || roles === undefined) {
            return null;
        }
        return (
            <FieldRow key={side} groupLabel={side === "edges" ? "Edge ends" : undefined}>
                {FIELD_ROWS.filter((row) => row.side === side).map((row) => {
                    const value = loadValue(roles, row.key);
                    return (
                        <PickField
                            key={row.key}
                            label={row.label}
                            withNone
                            value={value}
                            choices={columnChoices(attributes, source, side, value)}
                            onPick={(picked) => {
                                reload({ mapping: { [side]: { [row.key]: picked } } });
                            }}
                        />
                    );
                })}
            </FieldRow>
        );
    };
    return (
        <PanelLabelsProvider showLabels>
            <div className="dp-read-as">
                {rowsAre === undefined ? null : (
                    <ChoiceRow
                        label="Rows are"
                        value={rowsAre}
                        data={ROWS_ARE.map((side) => ({ value: side, label: side === "nodes" ? "Nodes" : "Edges" }))}
                        onPick={(picked) => {
                            if (picked === "edges") {
                                store.set({ ends: { load: source.key, source: null, target: null } });
                            } else if (ends === null) {
                                reload({ mapping: { rowsAre: "nodes" } });
                            } else {
                                store.set({ ends: null });
                            }
                        }}
                    />
                )}
                {ends === null ? null : (
                    <FieldRow groupLabel="Edge ends">
                        {(["source", "target"] as const).map((end) => (
                            <PickField
                                key={end}
                                label={end === "source" ? "Source" : "Target"}
                                withNone
                                value={ends[end]}
                                choices={columnChoices(attributes, source, "nodes", ends[end])}
                                onPick={(picked) => {
                                    pickEnd(store, session, source, end, picked).catch(fail);
                                }}
                            />
                        ))}
                    </FieldRow>
                )}
                {fixed("nodes")}
                {fixed("edges")}
                {ends !== null || kinds === undefined || kinds.sharedIds === 0 ? null : (
                    <ChoiceRow
                        label={`${String(kinds.sharedIds)} in both`}
                        name="Shared ids"
                        value={source.choices?.kindIds === "scoped" ? "scoped" : "shared"}
                        data={[
                            { value: "shared", label: SHARED_IDS[0] },
                            { value: "scoped", label: SHARED_IDS[1] },
                        ]}
                        onPick={(picked) => {
                            reload({ kindIds: picked === "scoped" ? "scoped" : "shared" });
                        }}
                    />
                )}
            </div>
        </PanelLabelsProvider>
    );
}

/**
 * One load's Fields (spec section 3.3): each side under its node or edge chip -- the graph's
 * direction on the edge side, then its list of special fields with a "+" at the chip's right end
 * (Label, Kind, Weight, Time, and Latitude, Longitude, Coordinates, Country, Region and City of
 * nodes; Weight, Time, Kind, Id and the kinds of the two ends of edges), each with its settings
 * under it. A setting row changes the element's role in place (`data.setRole`); an entry read
 * when the rows load reads the load again (`data.reloadSource`). How the rows are read (Rows are,
 * the Id, an edge's ends) is in the load's Read as pop-over; while the reader picks the ends of
 * rows just said to be edges, those rows stand here instead, as nothing else can be shown until
 * both are picked. Each change is one undo step.
 * @param props - Component props
 * @param props.session - the element's session
 * @param props.source - the load, or undefined when the graph was not loaded from one
 * @returns the rows
 */
export function SourceFields({
    session,
    source,
}: Readonly<{ session: GraphSession; source: LoadedSource | undefined }>): React.JSX.Element {
    const { ends, attributes, fail, reload } = useLoadEdits(session, source);
    const { totalNodes, totalEdges } = session.visibility.summary;
    if (ends !== null && source !== undefined) {
        return (
            <div className="dp-fields">
                <div className="dp-fields-group">
                    <EntityChip kind="edge">{formatNumber(source.counts.nodes)}</EntityChip>
                </div>
                <ReadAsRows session={session} source={source} />
            </div>
        );
    }
    const sides = sidesShown(attributes, source, joinedNodes(session, source));
    return (
        <PanelLabelsProvider showLabels>
            <div className="dp-fields">
                {sides.includes("nodes") ? (
                    <SideGroup
                        side="nodes"
                        // The nodes its rows supplied: not the ones only its edges' ends made (#10490).
                        count={source === undefined ? totalNodes : source.counts.nodes - (source.endNodes ?? 0)}
                        source={source}
                        attributes={attributes}
                        fixed={null}
                        onReload={reload}
                        onFail={fail}
                    />
                ) : null}
                {sides.includes("edges") ? (
                    <SideGroup
                        side="edges"
                        count={source?.counts.edges ?? totalEdges}
                        source={source}
                        attributes={attributes}
                        fixed={<DirectionRow session={session} onFail={fail} />}
                        onReload={reload}
                        onFail={fail}
                    />
                ) : null}
            </div>
        </PanelLabelsProvider>
    );
}

/**
 * The Attributes section of a graph not loaded from a file: its fields ungrouped. A loaded graph's
 * fields are in each source's own entry (`SourceEntry`).
 * @returns the section, or nothing before the element has come up
 */
export function UnloadedFields(): React.JSX.Element | null {
    const { session } = useWorkspace();
    useSessionEvents(session, TIME_FIELD_EVENTS);
    if (session === null) {
        return null;
    }
    return (
        <ControlSection label="Attributes" empty={sidesShown(attributesOf(session, undefined), undefined).length === 0}>
            <SourceFields session={session} source={undefined} />
        </ControlSection>
    );
}
