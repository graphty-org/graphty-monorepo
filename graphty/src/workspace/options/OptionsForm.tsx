import "./options.css";

import {
    CompactColorInput,
    ControlGroup,
    DataRow,
    FieldRow,
    PanelField,
    PanelLabelsProvider,
    ResetButton,
    SegmentedControl,
    Slider,
} from "@graphty/compact-mantine";
import type { OptionDescriptor } from "@graphty/graphty-element/catalog";
import type { GraphSession } from "@graphty/graphty-element/session";
import {
    ActionIcon,
    Checkbox,
    Group,
    type MantineSpacing,
    Select,
    Stack,
    Text,
    TextInput,
    Tooltip,
} from "@mantine/core";
import React, { useEffect, useState } from "react";

import { type Meaning, weightName, weightRead } from "../analyze/words";
import { GLYPHS } from "../glyphs";
import { runName } from "../runWords";
import { shortNumber } from "../settings/numberFormat";
import { drawnYet } from "./notYetDrawn";
import { splitOptions } from "./splitOptions";

/** One name for one idea across the algorithms and layouts, by option. */
const ONE_NAME: Readonly<Partial<Record<string, string>>> = {
    randomSeed: "Seed",
    seed: "Seed",
    threshold: "Tolerance",
    tolerance: "Tolerance",
};

/**
 * A catalog's Title Case name in sentence case, as the forms' other names are: "Max iterations",
 * with a name's own capitals kept ("LinLog mode").
 * @param name - the name.
 * @returns the name in sentence case.
 */
const sentenceCase = (name: string): string =>
    name.replaceAll(/ ([A-Z])(?=[a-z])/gu, (_all, letter: string) => ` ${letter.toLowerCase()}`);

/** What the app calls one option, and each of its choices. */
interface OptionLabel {
    readonly label: string;
    readonly choice: (value: string) => string;
    /** What a number option whose default is no value means while left empty ("Every node"). */
    readonly empty?: string;
}

/** Props for OptionsForm. */
interface OptionsFormProps {
    session: GraphSession;
    /** The element's option descriptors, in catalog order. */
    options: readonly OptionDescriptor[];
    /** The values set; an option missing here shows its default. */
    values: Readonly<Record<string, unknown>>;
    /** Called with an option's name and its new value. */
    onChange: (name: string, value: unknown) => void;
    /** The app's words for an option. */
    words: (option: OptionDescriptor) => OptionLabel;
    /** Whether a node option offers "Use selected node" (off where the selection fills it). */
    canUseSelectedNode?: boolean;
    /** More controls after the last option (a layout's Seed and Reshuffle). */
    after?: React.ReactNode;
    /**
     * The meaning of weight the algorithm reads (`descriptor.weightMeaning`): when set, its
     * `weight` option is drawn as the Weight line, listing the loaded weight first.
     */
    weightReads?: Meaning;
    /** The algorithm the form sets up: the element's plan for it says whether the loaded weight is read. */
    algorithm?: string;
    /** Insets the fields from the section's content edge. */
    fieldInset?: MantineSpacing;
    /**
     * Controls drawn after an option's field, on its line: a shader parameter's vary glyph and its
     * minus. Left out, the field fills the line.
     */
    trailing?: (option: OptionDescriptor) => React.ReactNode;
    /** A short line under an option's field (a warning about what it read), or null for none. */
    note?: (option: OptionDescriptor) => string | null;
    /** Why an option cannot be changed in this view, or null when it can; a disabled field says why. */
    disabledReason?: (option: OptionDescriptor) => string | null;
    /** Why a column an option lists does not fit it, for the entries the element refused. */
    choiceNote?: (option: OptionDescriptor, refusal: { readonly code: string }) => string;
    /** Options drawn side by side, each group in one row, by name. */
    rows?: readonly (readonly string[])[];
    /** Draw the options in catalog order with no "Advanced" word between the key and advanced ones. */
    flat?: boolean;
}

/**
 * A value if it is a number.
 * @param value - the value.
 * @returns the number, or undefined.
 */
function num(value: unknown): number | undefined {
    return typeof value === "number" ? value : undefined;
}

/**
 * What to call a choice that is a run's result column: the run's name, and the column's name
 * after it when the run offers more than one. Any other choice keeps the element's label.
 * @param session - The element's session.
 * @param choices - Every choice of the option.
 * @param choice - The choice.
 * @param choice.value - Its value: an attribute name or a result path.
 * @param choice.label - The element's label for it.
 * @returns The label.
 */
function choiceLabel(
    session: GraphSession,
    choices: readonly { readonly value: string }[],
    choice: { readonly value: string; readonly label: string },
): string {
    const root = session.results.roots.find((each) => each.fields.some((field) => field.path === choice.value));
    const run = root === undefined ? undefined : session.runs.get(root.runId);
    if (root === undefined || run === undefined) {
        return choice.label;
    }

    const name = runName(session, run);
    const field = root.fields.find((each) => each.path === choice.value);
    const offered = choices.filter((each) => root.fields.some((f) => f.path === each.value)).length;
    return offered === 1 || field === undefined ? name : `${name}: ${field.plainName}`;
}

/** Props for one field. */
interface FieldProps extends Omit<
    OptionsFormProps,
    "options" | "values" | "after" | "fieldInset" | "trailing" | "rows" | "flat"
> {
    option: OptionDescriptor;
    value: unknown;
}

/**
 * An attribute or partition option as a choice among the attributes the graph carries on the
 * option's side (nodes unless it says edges). A partition the element has resolved lists the
 * element's choices (its groupable columns, a run's community among them); otherwise it lists
 * attributes that are not plain numbers. An attribute option with no default can be left at None (null),
 * or at the app's word for what empty means there ("Automatic").
 * @param props - Component props
 * @param props.session - The element's session
 * @param props.option - The option descriptor
 * @param props.value - The value set
 * @param props.label - The app's words for it
 * @param props.empty - What leaving it empty means, when not "None"
 * @param props.onChange - Called with the new value
 * @param props.note - A short line under the field, or null
 * @param props.disabled - Whether the field is disabled
 * @param props.choiceNote - Why a column the element refused does not fit
 * @returns The select
 */
function AttributeField({
    session,
    option,
    value,
    label,
    empty,
    onChange,
    note,
    disabled,
    choiceNote,
}: Readonly<
    Pick<FieldProps, "session" | "option" | "value" | "choiceNote"> & {
        label: string;
        empty: string | undefined;
        onChange: (v: unknown) => void;
        note?: string | null;
        disabled?: boolean;
    }
>): React.JSX.Element {
    const on = option.on ?? "node";
    // The element's own list, when it resolved one: the columns that fit first, the rest refused.
    const notes = new Map<string, string>();
    const data: { value: string; label: string; disabled?: boolean }[] =
        option.values !== undefined && (option.type === "partition" || option.values.length > 0)
            ? option.values.map((choice) => {
                  if (choice.refusal !== undefined && choiceNote !== undefined) {
                      notes.set(choice.value, choiceNote(option, choice.refusal));
                  }
                  return {
                      value: choice.value,
                      label: choiceLabel(session, option.values ?? [], choice),
                      ...(choice.refusal === undefined ? {} : { disabled: true }),
                  };
              })
            : session.data
                  .attributes()
                  .filter((a) => a.kind === on && (option.type !== "partition" || a.type !== "number"))
                  .map((a) => ({ value: a.name, label: a.plainName }));
    // An attribute or a partition with no default can be left at None, which the box then shows.
    const optional =
        (option.type === "attribute" || option.type === "partition") &&
        (option.default === undefined || option.default === null || option.default === "");
    if (optional) {
        data.unshift({ value: "", label: empty ?? "None" });
    }
    const fallback = typeof option.default === "string" && option.default !== "" ? option.default : null;
    const none = optional ? "" : null;
    return (
        <Select
            size="xs"
            label={label}
            value={typeof value === "string" && value !== "" ? value : (fallback ?? none)}
            data={data}
            description={note ?? undefined}
            disabled={disabled}
            allowDeselect={false}
            // The list stays inside a popover, so picking from it is not an outside click.
            comboboxProps={{ withinPortal: false }}
            renderOption={({ option: item }) =>
                notes.has(item.value) ? (
                    <Stack gap={0}>
                        <Text size="xs">{item.label}</Text>
                        <Text size="xs" c="dimmed">
                            {notes.get(item.value)}
                        </Text>
                    </Stack>
                ) : (
                    item.label
                )
            }
            onChange={(picked) => {
                // None is the element's own "unweighted" default.
                onChange(picked === "" ? null : picked);
            }}
        />
    );
}

/** The Weight line's value for "the loaded weight": the option left absent. */
const LOADED = "\u0000loaded";

/**
 * The Weight line (tier2-design.md section 5): the loaded weight first, then None, then the
 * graph's other number edge columns, each with the meaning this run would read it as. Absent
 * reads the loaded weight, null none, a column name overrides it for this run. Whether the loaded
 * weight would be read is the element's rule: its plan for the run says. The box shows what the
 * run will read, so a loaded weight it would leave unread shows None, with the reason under the
 * box, and is listed as "not read" but cannot be chosen.
 * @param props - Component props
 * @param props.session - The element's session
 * @param props.value - The value set
 * @param props.label - The app's words for it
 * @param props.algorithm - The algorithm, for the element's plan
 * @param props.onChange - Called with the new value
 * @returns The select
 */
function WeightField({
    session,
    value,
    label,
    algorithm,
    onChange,
}: Readonly<{
    session: GraphSession;
    value: unknown;
    label: string;
    algorithm: string | undefined;
    onChange: (v: unknown) => void;
}>): React.JSX.Element {
    const loaded = session.data.loadedWeight();
    // The plan is asked again when the loaded weight or its meaning changes.
    const loadedAttribute = loaded?.attribute;
    const loadedMeaning = loaded?.meaning;
    // Why the run would leave the loaded weight unread, or null when it would read it.
    // on reload: fresh: read: the element's plan for the run, asked again at start
    const [unread, setUnread] = useState<string | null>(null);
    useEffect(() => {
        let live = true;
        if (algorithm === undefined || loadedAttribute === undefined) {
            setUnread(null);
            return undefined;
        }
        void session.plan({ op: "algo.run", algorithm, params: {} }).then(({ caveats }) => {
            if (live) {
                setUnread(caveats.weightSkipped === undefined ? null : weightRead(caveats).note);
            }
        });
        return () => {
            live = false;
        };
    }, [session, algorithm, loadedAttribute, loadedMeaning]);
    const data = weightChoices(session, loaded, unread);
    const shown = shownWeight(value, loaded, unread);
    const unreadLoaded = unread !== null && (value === undefined || value === loaded?.attribute);
    return (
        <Select
            size="xs"
            label={label}
            value={shown}
            // "Not read -- weight's meaning is not set, and a path needs a distance.", under None.
            description={unreadLoaded ? unread : undefined}
            data={data}
            allowDeselect={false}
            comboboxProps={{ withinPortal: false }}
            onChange={(picked) => {
                if (picked === LOADED) {
                    onChange(undefined);
                } else {
                    onChange(picked === "" ? null : picked);
                }
            }}
        />
    );
}

/** The weight the graph was loaded with, as the element reports it. */
type LoadedWeight = ReturnType<GraphSession["data"]["loadedWeight"]>;

/**
 * The weight box's choices: the loaded weight, None, and every other number edge column, each by
 * its name alone. A loaded
 * weight the run would leave unread is listed, so the reader sees it is there, but not offered:
 * choosing it would run exactly as None does.
 * @param session - The element's session
 * @param loaded - The loaded weight, or null
 * @param unread - Why the run would leave the loaded weight unread, or null
 * @returns The choices
 */
function weightChoices(
    session: GraphSession,
    loaded: LoadedWeight,
    unread: string | null,
): { value: string; label: string; disabled?: boolean }[] {
    const data: { value: string; label: string; disabled?: boolean }[] = [];
    if (loaded !== null) {
        const note = unread === null ? "loaded" : "loaded, not read";
        data.push({
            value: LOADED,
            label: weightName(loaded.attribute, loaded.meaning, note),
            ...(unread === null ? {} : { disabled: true }),
        });
    }
    data.push({ value: "", label: "None" });
    for (const column of session.data.attributes()) {
        const isNumber = column.type === "number" || column.type === "integer";
        if (column.kind === "edge" && isNumber && column.name !== loaded?.attribute) {
            data.push({ value: column.name, label: weightName(column.plainName, null) });
        }
    }
    return data;
}

/**
 * What the weight box shows: what the run will read, the loaded weight when it is read, else None.
 * @param value - The value set
 * @param loaded - The loaded weight, or null
 * @param unread - Why the run would leave the loaded weight unread, or null
 * @returns The box's value
 */
function shownWeight(value: unknown, loaded: LoadedWeight, unread: string | null): string {
    if (value === undefined || (loaded !== null && value === loaded.attribute)) {
        return loaded === null || unread !== null ? "" : LOADED;
    }
    return typeof value === "string" ? value : "";
}

/** Props of one option's control. */
interface ControlProps {
    option: OptionDescriptor;
    value: unknown;
    label: string;
    empty: string | undefined;
    onChange: (v: unknown) => void;
}

/** Props of a number with a range: its slider and its number field, under one small label. */
interface RangeFieldProps {
    readonly label: string;
    readonly value: number;
    readonly min: number;
    readonly max: number;
    readonly step?: number;
    readonly decimalScale?: number;
    readonly unit?: string;
    readonly trailing?: React.ReactNode;
    readonly onChange: (next: number) => void;
}

/**
 * A number picked from a range (owner, 2026-11-23: a range uses a slider): the slider, and the number field beside
 * it for an exact value, under the option's small label.
 * @param props - Component props
 * @param props.label - The option's name
 * @param props.value - The value in force
 * @param props.min - The range's start
 * @param props.max - The range's end
 * @param props.step - The step
 * @param props.decimalScale - The decimals the number field keeps
 * @param props.unit - The unit after the number
 * @param props.trailing - A control at the line's end (Reset)
 * @param props.onChange - Called with the new value
 * @returns The line
 */
export function RangeField({
    label,
    value,
    min,
    max,
    step,
    decimalScale,
    unit,
    trailing,
    onChange,
}: Readonly<RangeFieldProps>): React.JSX.Element {
    const sliderStep = step ?? (max - min) / 100;
    return (
        <div data-range={label}>
            <ControlGroup label={label}>
                <PanelLabelsProvider showLabels={false}>
                    <FieldRow trailing={trailing}>
                        <Slider
                            size="xs"
                            min={min}
                            max={max}
                            step={sliderStep}
                            value={Math.min(max, Math.max(min, value))}
                            // The number field beside it writes the value: a label over the thumb would cover the line.
                            label={null}
                            thumbLabel={label}
                            onChange={onChange}
                        />
                        <PanelField
                            label={label}
                            kind="number"
                            // Short to read; the exact value stays the owner's until the reader edits it.
                            value={shortNumber(value)}
                            min={min}
                            max={max}
                            step={step}
                            decimalScale={decimalScale}
                            unit={unit}
                            onChange={(next) => {
                                onChange(Number(next));
                            }}
                        />
                    </FieldRow>
                </PanelLabelsProvider>
            </ControlGroup>
        </div>
    );
}

/**
 * A number or integer option: a slider with its number field when the option has a range, else a number box.
 * @param props - Component props
 * @param props.option - The option descriptor
 * @param props.value - The value set
 * @param props.label - The app's words for it
 * @param props.empty - What an empty box means, when the default is no value
 * @param props.onChange - Called with the new value
 * @returns The line
 */
function NumberOption({ option, value, label, empty, onChange }: Readonly<ControlProps>): React.JSX.Element {
    const integer = option.type === "integer";
    // The value in force, the default included: an option always has one, so the box never says
    // "not set" beside it. At the default there is nothing to reset: no Reset is drawn.
    const shown = num(value) ?? num(option.default);
    const changed = num(value) !== undefined && num(value) !== num(option.default);
    const reset = changed ? (
        <ResetButton
            label={label}
            onClick={() => {
                // A reset sets the default itself, so a run reset to what it used is unchanged.
                onChange(typeof option.default === "number" ? option.default : undefined);
            }}
        />
    ) : undefined;
    const min = num(option.min);
    const max = num(option.max);
    const step = option.step ?? (integer ? 1 : undefined);
    if (min !== undefined && max !== undefined && shown !== undefined && max > min) {
        return (
            <RangeField
                label={label}
                value={shown}
                min={min}
                max={max}
                step={step}
                decimalScale={integer ? 0 : undefined}
                trailing={reset}
                onChange={onChange}
            />
        );
    }
    return (
        <FieldRow trailing={reset}>
            <PanelField
                label={label}
                kind="number"
                width="fill"
                value={shown === undefined ? null : shortNumber(shown)}
                // A default of no value (a sample size left to every node) is an empty box
                // that says what empty means, never a 0 the run would not use.
                placeholder={option.default === null ? (empty ?? "Not set") : undefined}
                min={min}
                max={max}
                step={step}
                decimalScale={integer ? 0 : undefined}
                onChange={(v) => {
                    onChange(Number(v));
                }}
            />
        </FieldRow>
    );
}

/** The most choices drawn as grouped buttons (owner, 2026-11-23: fewer than six options). */
const MOST_BUTTONS = 5;

/**
 * An enum option: grouped buttons for two to five values, else a drop-down of its values.
 * @param props - Component props
 * @param props.option - The option descriptor
 * @param props.value - The value set
 * @param props.label - The app's words for it
 * @param props.empty - What an empty box means, when the default is no value
 * @param props.choice - The app's words for a value
 * @param props.onChange - Called with the new value
 * @param props.disabled - Whether the select is disabled
 * @returns The select
 */
function EnumOption({
    option,
    value,
    label,
    empty,
    choice,
    onChange,
    disabled,
}: Readonly<ControlProps & { choice: (value: string) => string; disabled?: boolean }>): React.JSX.Element {
    const fallback = typeof option.default === "string" ? option.default : null;
    const values = option.values ?? [];
    const picked = typeof value === "string" ? value : fallback;
    if (values.length >= 2 && values.length <= MOST_BUTTONS && picked !== null) {
        return (
            <FieldRow>
                <SegmentedControl
                    label={label}
                    fullWidth
                    size="xs"
                    disabled={disabled}
                    value={picked}
                    data={values.map(({ value: v }) => ({ value: v, label: choice(v) }))}
                    onChange={onChange}
                />
            </FieldRow>
        );
    }
    return (
        <Select
            size="xs"
            label={label}
            disabled={disabled}
            value={picked}
            // A default of no value says what empty means, like a number's empty box.
            placeholder={option.default === null ? (empty ?? "Not set") : undefined}
            data={values.map(({ value: v }) => ({ value: v, label: choice(v) }))}
            allowDeselect={false}
            comboboxProps={{ withinPortal: false }}
            onChange={onChange}
        />
    );
}

/**
 * A node option as a label and value row, with "Use selected node" when a different node is selected.
 * @param props - Component props
 * @param props.session - The element's session
 * @param props.label - The app's words for it
 * @param props.value - The value set
 * @param props.canUseSelectedNode - Whether to offer the selected node
 * @param props.onChange - Called with the new value
 * @returns The row, or nothing when there is no node and none to offer
 */
function NodeOption({
    session,
    label,
    value,
    canUseSelectedNode,
    onChange,
}: Readonly<{
    session: GraphSession;
    label: string;
    value: unknown;
    canUseSelectedNode: boolean;
    onChange: (v: unknown) => void;
}>): React.JSX.Element | null {
    const selected = session.selection.nodes.at(0);
    const offer = canUseSelectedNode && selected !== undefined && selected !== value;
    const id = typeof value === "string" || typeof value === "number" ? value : undefined;
    if (id === undefined && !offer) {
        return null;
    }
    const name = id === undefined ? "None" : session.data.nodeName(id).name;
    // A node is a fact of the run, drawn as the same label and value row as the others.
    return (
        <DataRow
            stat
            name={label}
            value={name}
            trailing={
                offer ? (
                    <Tooltip label="Use selected node">
                        <ActionIcon
                            variant="subtle"
                            aria-label={`Use selected node as ${label}`}
                            onClick={() => {
                                onChange(selected);
                            }}
                        >
                            <GLYPHS.pick size={14} />
                        </ActionIcon>
                    </Tooltip>
                ) : undefined
            }
        />
    );
}

/**
 * One option, drawn from the element's option descriptor.
 * @param props - Component props
 * @param props.session - The element's session
 * @param props.option - The option descriptor
 * @param props.value - The value set, or undefined for the default
 * @param props.onChange - Called with the option's name and new value
 * @param props.words - The app's words for an option
 * @param props.canUseSelectedNode - Whether a node option offers "Use selected node"
 * @param props.weightReads - The meaning of weight the algorithm reads, or null
 * @param props.algorithm - The algorithm the form sets up
 * @returns The control, or nothing for an option the form does not draw
 */
function OptionField(props: Readonly<FieldProps>): React.JSX.Element | null {
    const reason = props.disabledReason?.(props.option) ?? null;
    const field = <OptionControl {...props} disabled={reason !== null} />;
    // A disabled field says why on hover and focus; the wrapper takes the pointer the field ignores.
    return reason === null ? (
        field
    ) : (
        <Tooltip label={reason} withinPortal={false}>
            <div aria-description={reason}>{field}</div>
        </Tooltip>
    );
}

/**
 * The control of one option.
 * @param props - Component props, as for {@link OptionField}
 * @param props.disabled - Whether the control is disabled
 * @param props.session - The element's session
 * @param props.option - The option descriptor
 * @param props.value - The value set, or undefined for the default
 * @param props.onChange - Called with the option's name and new value
 * @param props.words - The app's words for an option
 * @param props.canUseSelectedNode - Whether a node option offers "Use selected node"
 * @param props.weightReads - The meaning of weight the algorithm reads, or null
 * @param props.algorithm - The algorithm the form sets up
 * @param props.note - A short line under the field, or null
 * @param props.choiceNote - Why a column the element refused does not fit
 * @returns The control, or nothing for an option the form does not draw
 */
function OptionControl({
    session,
    option,
    value,
    onChange,
    words,
    canUseSelectedNode = false,
    weightReads = null,
    algorithm,
    note,
    choiceNote,
    disabled = false,
}: Readonly<FieldProps & { disabled?: boolean }>): React.JSX.Element | null {
    const { label: named, choice, empty } = words(option);
    const label = ONE_NAME[option.name] ?? sentenceCase(named);
    const set = (v: unknown): void => {
        onChange(option.name, v);
    };
    switch (option.type) {
        case "number":
        case "integer":
            return <NumberOption option={option} value={value} label={label} empty={empty} onChange={set} />;
        case "enum":
            return (
                <EnumOption
                    option={option}
                    value={value}
                    label={label}
                    empty={empty}
                    choice={choice}
                    onChange={set}
                    disabled={disabled}
                />
            );
        case "color": {
            const fallback = typeof option.default === "string" ? option.default.toUpperCase() : "#999999";
            const shown = typeof value === "string" ? value.toUpperCase() : fallback;
            return (
                <CompactColorInput
                    label={label}
                    width="100%"
                    color={shown}
                    defaultColor={fallback}
                    showOpacity={false}
                    showReset={false}
                    onChangeEnd={(next) => {
                        if (next !== undefined && next.toUpperCase() !== shown) {
                            set(next.toUpperCase());
                        }
                    }}
                />
            );
        }
        case "boolean": {
            const box = {
                checked: typeof value === "boolean" ? value : option.default === true,
                onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
                    set(event.currentTarget.checked);
                },
            };
            // The name to the box's right, never to its left (owner, 2026-11-24).
            return <Checkbox size="xs" label={label} {...box} />;
        }
        case "string": {
            return (
                <TextInput
                    size="xs"
                    label={label}
                    value={typeof value === "string" ? value : ""}
                    // The default shows until the reader types; a field refilled on clear could not be retyped.
                    placeholder={typeof option.default === "string" ? option.default : undefined}
                    onChange={(event) => {
                        // Cleared is unset: the element's own default applies.
                        const text = event.currentTarget.value;
                        set(text === "" ? undefined : text);
                    }}
                />
            );
        }
        case "attribute":
        case "partition":
            if (weightReads !== null && option.name === "weight" && option.on === "edge") {
                return (
                    <WeightField session={session} value={value} label={label} algorithm={algorithm} onChange={set} />
                );
            }
            return (
                <AttributeField
                    session={session}
                    option={option}
                    value={value}
                    label={label}
                    empty={empty}
                    onChange={set}
                    note={note?.(option)}
                    disabled={disabled}
                    choiceNote={choiceNote}
                />
            );
        case "node-id":
            return (
                <NodeOption
                    session={session}
                    label={label}
                    value={value}
                    canUseSelectedNode={canUseSelectedNode}
                    onChange={set}
                />
            );
        default:
            return null;
    }
}

/**
 * The options form shared by every method editor (an algorithm's short form, a run's Made with,
 * a layout's form): the key options first, then the advanced ones, all in place. It never opens
 * anything of its own: a caller that keeps the advanced ones out of its row draws them in a
 * SettingsPopout, with {@link splitOptions}. Internal options are never drawn.
 * @param props - Component props
 * @param props.session - The element's session
 * @param props.options - The element's option descriptors
 * @param props.values - The values set
 * @param props.onChange - Called with an option's name and its new value
 * @param props.words - The app's words for an option
 * @param props.canUseSelectedNode - Whether a node option offers "Use selected node"
 * @param props.weightReads - The meaning of weight the algorithm reads, or null
 * @param props.algorithm - The algorithm the form sets up
 * @param props.after - More controls after the last option
 * @param props.fieldInset - Insets the fields from the section's content edge
 * @param props.trailing - Controls after an option's field, on its line
 * @param props.rows - Options drawn side by side, each group in one row
 * @param props.flat - Whether to leave out the "Advanced" word
 * @returns The fields
 */
export function OptionsForm({
    options,
    values,
    after: more,
    fieldInset,
    trailing,
    rows = [],
    flat = false,
    ...rest
}: Readonly<OptionsFormProps>): React.JSX.Element {
    const { key, advanced } = splitOptions(options.filter((option) => drawnYet(rest.algorithm, option.name)));
    const list = [...key, ...advanced];
    const field = (option: OptionDescriptor): React.JSX.Element => {
        const own = <OptionField key={option.name} option={option} value={values[option.name]} {...rest} />;
        const after = trailing?.(option);
        return after === undefined || after === null ? (
            own
        ) : (
            <div key={option.name} className="ws-option-line" data-option={option.name}>
                <div className="ws-option-field">{own}</div>
                {after}
            </div>
        );
    };
    // Options that share a row are drawn side by side where the row's first one stands.
    const rowOf = (option: OptionDescriptor): readonly string[] | undefined =>
        rows.find((r) => r.includes(option.name));
    // The advanced options sit under a quiet word: the key ones lead.
    const placed = list.flatMap((option) => {
        const row = rowOf(option);
        if (row === undefined) {
            return !flat && key.length > 0 && option === advanced[0]
                ? [
                      <Text key="advanced" size="xs" c="dimmed" className="ws-options-more">
                          Advanced
                      </Text>,
                      field(option),
                  ]
                : [field(option)];
        }
        if (row[0] !== option.name) {
            return [];
        }
        const members = row.flatMap((name) => list.filter((o) => o.name === name));
        return [
            <Group key={`row-${option.name}`} gap={8} grow wrap="nowrap" align="flex-start">
                {members.map(field)}
            </Group>,
        ];
    });
    // Every field's small label above it (owner, 2026-11-24: labels never left of an input).
    return (
        <PanelLabelsProvider showLabels>
            {fieldInset === undefined ? (
                <>
                    {placed}
                    {more}
                </>
            ) : (
                <Stack gap={8} px={fieldInset}>
                    {placed}
                    {more}
                </Stack>
            )}
        </PanelLabelsProvider>
    );
}
