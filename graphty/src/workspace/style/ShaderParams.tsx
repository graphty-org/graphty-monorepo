import {
    ComboInput,
    CompactColorInput,
    ControlGroup,
    PanelField,
    SegmentedControl,
    Slider,
    useScrub,
} from "@graphty/compact-mantine";
import {
    type ShaderClockBinding,
    type ShaderDescriptor,
    shaderParamChannel,
    type ShaderParamDescriptor,
    type ShaderParamValue,
} from "@graphty/graphty-element/catalog";
import type { Channel, ShaderParamAddress } from "@graphty/graphty-element/schema";
import { ActionIcon, Group, Text, Tooltip } from "@mantine/core";
import React, { useLayoutEffect, useRef, useState } from "react";

import { GLYPHS } from "../glyphs";
import { useWorkspace } from "../state/WorkspaceContext";
import { type RowContext, VarySlot } from "./PropertyRow";
import { type DataBinding, sourceName } from "./row";
import { segmentLabels } from "./segmentTips";
import {
    clockWords,
    colorName,
    colorPalettes,
    enumWords,
    failureWords,
    scrubLetter,
    SHADER_FACT_WORDS,
    usesWords,
} from "./words";

/** One parameter's value: a number, a color or a word, a switch, or a clock binding. */
type Value = ShaderParamValue;

/**
 * A value bound to a clock, as a use or a shader's default writes it.
 * @param value - a parameter's value.
 * @returns the binding, or undefined for a plain value.
 */
function clockOf(value: unknown): ShaderClockBinding | undefined {
    return typeof value === "object" && value !== null && "by" in value ? (value as ShaderClockBinding) : undefined;
}

/** Props for ShaderParams. */
interface ShaderParamsProps {
    /** The row, for the vary glyph; left out (the background), a parameter does not vary. */
    readonly ctx?: RowContext;
    readonly descriptor: ShaderDescriptor;
    /** The list channel the use is on (`node.shaders`, `edge.shaders`), whose address a binding to data takes. */
    readonly channel?: Channel;
    /** The values the layer sets; a parameter left out draws its default. */
    readonly values: Readonly<Record<string, Value>>;
    /** The parameters the layer binds to data, by parameter id. */
    readonly bindings?: Readonly<Record<string, DataBinding>>;
    /** Sets one parameter; undefined clears it back to its default. */
    readonly onChange: (name: string, value: Value | undefined) => void;
    /** Stops a parameter varying by data. */
    readonly onUnbind?: (name: string) => void;
    /** Whether its Uses and Cost lines are drawn under the parameters (not in Style panel v2, #8739). */
    readonly facts?: boolean;
    /**
     * Style panel v2: the minus of a parameter the use sets reads Remove (an unset one shows its default,
     * design "Input rules": every input has a value).
     */
    readonly unsetRemoves?: boolean;
    /** The parameters drawn, by id, in the catalog's order; every one when left out. */
    readonly only?: readonly string[];
}

/** How far a whole bounded range is scrubbed across, in CSS pixels. */
const SCRUB_RANGE_PX = 200;

/**
 * A number parameter's bounds, where they are numbers.
 * @param option - the parameter.
 * @returns its smallest and largest values.
 */
function boundsOf(option: ShaderParamDescriptor): { min?: number; max?: number } {
    return {
        ...(typeof option.min === "number" ? { min: option.min } : {}),
        ...(typeof option.max === "number" ? { max: option.max } : {}),
    };
}

/**
 * A number parameter's one arrow step: its own, 1 for an integer, else a hundredth of its range.
 * @param option - the parameter.
 * @returns the step.
 */
function stepOf(option: ShaderParamDescriptor): number {
    if (option.step !== undefined) {
        return option.step;
    }
    if (option.type === "integer") {
        return 1;
    }
    const { min, max } = boundsOf(option);
    return min !== undefined && max !== undefined && max > min ? Math.max((max - min) / 100, 0.001) : 0.1;
}

/**
 * A value on a parameter's grid: inside its bounds and rounded to its step's decimals.
 * @param option - the parameter.
 * @param value - the value.
 * @returns the value on the grid.
 */
function onGrid(option: ShaderParamDescriptor, value: number): number {
    const { min: lo = -Infinity, max: hi = Infinity } = boundsOf(option);
    const step = stepOf(option);
    const decimals = Math.max(0, Math.min(6, Math.ceil(-Math.log10(step))));
    const clamped = Math.min(hi, Math.max(lo, value));
    return Number((option.type === "integer" ? Math.round(clamped) : clamped).toFixed(decimals));
}

/**
 * A number parameter's control: the panel's number field, bounded by the parameter's range and
 * step, and the label column scrubs it (Figma's label scrub): the value follows the drag live and
 * is written once on release, so a drag is one undo step. A bounded range is crossed in 200 px.
 * @param props - Component props
 * @param props.option - the parameter
 * @param props.label - its name
 * @param props.lettered - Style panel v2: the field's own scrub letter, its name above it
 * @param props.value - the value in force
 * @param props.onCommit - writes a value
 * @param props.children - the label column
 * @returns The label column and the field
 */
function NumberParam({
    option,
    label,
    value,
    onCommit,
    lettered = false,
    children,
}: Readonly<{
    option: ShaderParamDescriptor;
    label: string;
    value: number | undefined;
    onCommit: (value: number) => void;
    /** Style panel v2: the field's own scrub letter, its name above it rather than a scrubbing name beside it. */
    lettered?: boolean;
    children: (scrub: ReturnType<typeof useScrub>) => React.ReactNode;
}>): React.JSX.Element {
    // on reload: fresh: pointer: the value under a drag, written when the drag ends
    const [live, setLive] = useState<number | null>(null);
    const base = useRef(0);
    const latest = useRef<number | null>(null);
    const { min, max } = boundsOf(option);
    const rate =
        min !== undefined && max !== undefined && max > min ? (max - min) / SCRUB_RANGE_PX : stepOf(option) / 2;
    const scrub = useScrub(true, document.dir === "rtl", {
        onStart: () => {
            base.current = value ?? 0;
            latest.current = null;
        },
        onMove: (_delta, total) => {
            latest.current = onGrid(option, base.current + total * rate);
            setLive(latest.current);
        },
        onEnd: () => {
            const next = latest.current;
            latest.current = null;
            setLive(null);
            if (next !== null && next !== value) {
                onCommit(next);
            }
        },
    });
    const field = (
        <ComboInput
            label={label}
            width="100%"
            numeric
            variant="outlined"
            options={[]}
            glyph={lettered ? scrubLetter(label) : undefined}
            value={live ?? value ?? ""}
            min={min}
            max={max}
            step={stepOf(option)}
            onChange={(next) => {
                if (typeof next === "number") {
                    onCommit(onGrid(option, next));
                }
            }}
        />
    );
    // v2: a fixed range is a slider with its number beside it (owner's input rules: a range is a slider), as an
    // opacity is.
    if (lettered && min !== undefined && max !== undefined && max > min) {
        return (
            <>
                {children(scrub)}
                <div className="ws-field-control">
                    <Group gap={4} wrap="nowrap" className="ws-percent">
                        <Slider
                            size="xs"
                            style={{ flex: 1, minWidth: 0 }}
                            min={min}
                            max={max}
                            step={stepOf(option)}
                            value={live ?? value ?? min}
                            label={null}
                            thumbLabel={label}
                            onChange={setLive}
                            onChangeEnd={(next) => {
                                setLive(null);
                                const picked = onGrid(option, next);
                                if (picked !== value) {
                                    onCommit(picked);
                                }
                            }}
                        />
                        <div style={{ flex: "0 0 64px", minWidth: 0 }}>{field}</div>
                    </Group>
                </div>
            </>
        );
    }
    return (
        <>
            {children(scrub)}
            <div className="ws-field-control">{field}</div>
        </>
    );
}

/**
 * The pictures of an integer parameter that picks one of a set (an icon, a pattern): a grid of
 * its choices' glyphs, the one in force pressed.
 * @param props - Component props
 * @param props.option - the parameter
 * @param props.label - its name
 * @param props.value - the value in force
 * @param props.onPick - writes a value
 * @returns The grid
 */
function ChoiceGrid({
    option,
    label,
    value,
    onPick,
}: Readonly<{
    option: ShaderParamDescriptor;
    label: string;
    value: unknown;
    onPick: (value: number) => void;
}>): React.JSX.Element {
    return (
        <div // eslint-disable-line jsx-a11y/prefer-tag-over-role -- an ARIA group naming a row of toggle buttons; a fieldset would draw its own border and legend
            className="ws-param-choices"
            role="group"
            aria-label={label}
        >
            {(option.choices ?? []).map((choice) => (
                <Tooltip key={choice.value} label={choice.plainName}>
                    <ActionIcon
                        variant={choice.value === value ? "light" : "subtle"}
                        size="sm"
                        aria-label={choice.plainName}
                        aria-pressed={choice.value === value}
                        data-choice={choice.value}
                        onClick={() => {
                            onPick(choice.value);
                        }}
                    >
                        <svg viewBox="0 0 24 24" width={16} height={16} aria-hidden>
                            <path
                                d={choice.glyph.path}
                                fill={choice.glyph.outline === true ? "none" : "currentColor"}
                                fillRule="evenodd"
                                stroke={choice.glyph.outline === true ? "currentColor" : "none"}
                                strokeWidth={2}
                            />
                        </svg>
                    </ActionIcon>
                </Tooltip>
            ))}
        </div>
    );
}

/**
 * A parameter's value as a list control reads it: an enum's string, a boolean as "on" / "off".
 * @param option - the parameter.
 * @param value - its value.
 * @returns the list's value.
 */
function listValue(option: ShaderParamDescriptor, value: unknown): string | null {
    if (option.type === "boolean") {
        if (value === undefined) {
            return null;
        }
        return value === true ? "on" : "off";
    }
    return typeof value === "string" ? value : null;
}

/** The minus's word: Remove where unsetting removes the parameter (Style panel v2), else Reset to the default. */
const MINUS_WORDS: Readonly<Record<string, string>> = { true: "Remove", false: "Reset" };

/**
 * The value a parameter's control shows: the one the use sets, else its default.
 * @param option - the parameter.
 * @param value - the value the use sets.
 * @returns the value shown.
 */
function shownValue(option: ShaderParamDescriptor, value: Value | undefined): Value | undefined {
    return value ?? (option.default as Value | undefined);
}

/** Props for one parameter's row. */
interface ParamRowProps {
    readonly ctx: RowContext | undefined;
    readonly channel: Channel | undefined;
    readonly descriptor: ShaderDescriptor;
    readonly option: ShaderParamDescriptor;
    readonly value: Value | undefined;
    readonly binding: DataBinding | undefined;
    readonly onChange: (name: string, value: Value | undefined) => void;
    readonly onUnbind: ((name: string) => void) | undefined;
    readonly unsetRemoves: boolean;
}

/**
 * One parameter as the panel's property row (the owner's style panel design, 2026-10-13): its name
 * in the label column, its field, the vary glyph, and one minus that takes a set value back to its
 * default. A bound parameter names its source, and its vary glyph stops the varying.
 * @param props - Component props
 * @param props.ctx - the row, for the vary glyph
 * @param props.channel - the map channel the parameters land in
 * @param props.descriptor - the shader
 * @param props.option - the parameter
 * @param props.value - the value the layer sets
 * @param props.binding - the parameter's binding to data
 * @param props.onChange - sets or clears it
 * @param props.onUnbind - stops it varying
 * @param props.unsetRemoves - its minus reads Remove, not Reset
 * @returns The row
 */
function ParamRow({
    ctx,
    channel,
    descriptor,
    option,
    value,
    binding,
    onChange,
    onUnbind,
    unsetRemoves,
}: Readonly<ParamRowProps>): React.JSX.Element {
    const { store } = useWorkspace();
    const label = option.plainName;
    const lower = option.plainName.toLowerCase();
    const shown = shownValue(option, value);
    const minusWord = MINUS_WORDS[String(unsetRemoves)];
    const set = value !== undefined;
    const write = (next: Value): void => {
        onChange(option.name, next);
    };

    let vary: React.ReactNode = <span className="ws-slot ws-vary" />;
    if (binding !== undefined && onUnbind !== undefined) {
        vary = (
            <span className="ws-slot ws-vary">
                <Tooltip label={`Stop varying ${lower} by data`}>
                    <ActionIcon
                        variant="subtle"
                        size="sm"
                        aria-label={`Stop varying ${lower} by data`}
                        onClick={() => {
                            onUnbind(option.name);
                        }}
                    >
                        <GLYPHS.unlink size={14} aria-hidden />
                    </ActionIcon>
                </Tooltip>
            </span>
        );
    } else if (option.varies === true && ctx !== undefined && channel !== undefined) {
        // The vary list reads the parameter as the element binds it: its own descriptor, written
        // under its address, so a pick writes encode on that address.
        const address = `${channel}.${descriptor.id}.${option.name}` as ShaderParamAddress;
        vary = (
            <VarySlot
                ctx={ctx}
                descriptor={shaderParamChannel(address)}
                to={address}
                label={`${option.plainName} by attribute`}
                onFail={(error) => {
                    store.set({ notice: { message: failureWords(option.plainName, "varied", error), error: true } });
                }}
            />
        );
    }
    const minus = (
        <span className="ws-slot">
            {set && binding === undefined && (
                <Tooltip label={`${minusWord} ${lower}`} position="top">
                    <ActionIcon
                        variant="subtle"
                        size="sm"
                        aria-label={`${minusWord} ${lower}`}
                        onClick={() => {
                            onChange(option.name, undefined);
                        }}
                    >
                        <GLYPHS.remove size={14} aria-hidden />
                    </ActionIcon>
                </Tooltip>
            )}
        </span>
    );
    // Style panel v2 draws the name above the line (the built-in field label), never beside it (owner, 2026-11-24).
    const above = unsetRemoves;
    const name = (scrub?: ReturnType<typeof useScrub>): React.ReactNode => paramName(above, label, scrub);
    const numeric = (option.type === "number" || option.type === "integer") && option.choices === undefined;

    const clock = clockOf(shown);
    let body: React.ReactNode;
    if (clock !== undefined && binding === undefined) {
        // A parameter bound to a clock is an ordinary row whose value shows the binding.
        body = (
            <>
                {name()}
                <div className="ws-field-control">
                    <Text size="xs" truncate data-param-clock title={clockWords(clock)}>
                        {clockWords(clock)}
                    </Text>
                </div>
            </>
        );
    } else if (binding !== undefined) {
        body = (
            <>
                {name()}
                <div className="ws-field-control">
                    <Text size="xs" truncate data-param-bound>
                        {ctx === undefined ? binding.by : (sourceName(ctx.session, binding) ?? binding.by)}
                    </Text>
                </div>
            </>
        );
    } else if (numeric) {
        body = (
            <NumberParam
                option={option}
                label={label}
                value={typeof shown === "number" ? shown : undefined}
                onCommit={write}
                lettered={above}
            >
                {(scrub) => name(scrub)}
            </NumberParam>
        );
    } else {
        const control = (
            <ParamControl ctx={ctx} option={option} label={label} shown={shown} write={write} segments={unsetRemoves} />
        );
        body = (
            <>
                {name()}
                <div className="ws-field-control">{control}</div>
            </>
        );
    }
    return (
        <div className="ws-row" data-option={option.name} data-set={set ? "" : undefined}>
            <ParamLine label={label} above={above} swatch={option.type === "color"}>
                {body}
                {vary}
                {minus}
            </ParamLine>
        </div>
    );
}

/**
 * A parameter's name in the label column, where it scrubs a number; none in Style panel v2, which names the line
 * above it (ParamLine).
 * @param above - Style panel v2.
 * @param label - the name.
 * @param scrub - the scrub handlers, for a number.
 * @returns the name, or null.
 */
function paramName(above: boolean, label: string, scrub: ReturnType<typeof useScrub> | undefined): React.ReactNode {
    if (above) {
        return null;
    }
    return (
        <span className="ws-field-label" data-scrub={scrub === undefined ? undefined : ""} {...scrub}>
            <span className="ws-field-name" title={label} aria-hidden>
                {label}
            </span>
        </span>
    );
}

/**
 * A parameter's line: its name in the label column, or in Style panel v2 compact-mantine's legend above
 * it, never beside it (owner, 2026-11-24); a color named only "Color" has none, its swatch saying as much.
 * @param props - Component props
 * @param props.label - the parameter's name
 * @param props.above - Style panel v2: the name above the line, not in the label column
 * @param props.swatch - a color, whose swatch says it is one
 * @param props.children - the name column, the control, the vary and minus slots
 * @returns The line
 */
function ParamLine({
    label,
    above,
    swatch,
    children,
}: Readonly<{ label: string; above: boolean; swatch: boolean; children: React.ReactNode }>): React.JSX.Element {
    const field = (
        <div className="ws-field ws-varies" data-named={above ? undefined : ""}>
            {children}
        </div>
    );
    return !above || (swatch && label === "Color") ? field : <ControlGroup label={label}>{field}</ControlGroup>;
}

/**
 * A parameter's control, for one that is not a number: its choices as a grid of glyphs, a color
 * chip, or a select of its values (On and Off for a boolean).
 * @param props - Component props
 * @param props.ctx - the row, for its document colors
 * @param props.option - the parameter
 * @param props.label - its name
 * @param props.shown - the value shown
 * @param props.write - sets it
 * @param props.segments - Style panel v2: fewer than six choices are grouped buttons (design "Input rules")
 * @returns The control
 */
export function ParamControl({
    ctx,
    option,
    label,
    shown,
    write,
    segments = false,
}: Readonly<{
    ctx: RowContext | undefined;
    option: ShaderParamDescriptor;
    label: string;
    shown: unknown;
    write: (next: Value) => void;
    segments?: boolean;
}>): React.ReactNode {
    let control: React.ReactNode;
    if (option.choices !== undefined) {
        control = <ChoiceGrid option={option} label={label} value={shown} onPick={write} />;
    } else if (option.type === "color") {
        const fallback = typeof option.default === "string" ? option.default.toUpperCase() : "#000000";
        const hex = typeof shown === "string" ? shown.toUpperCase() : fallback;
        control = (
            <CompactColorInput
                palettes={colorPalettes(ctx?.session ?? null)}
                aria-label={label}
                valueText={colorName(hex)}
                width="100%"
                color={hex}
                defaultColor={hex}
                showOpacity={false}
                showReset={false}
                swatches={ctx?.documentColors}
                onChangeEnd={(next) => {
                    if (next !== undefined && next.toUpperCase() !== hex) {
                        write(next.toUpperCase());
                    }
                }}
            />
        );
    } else {
        const data =
            option.type === "boolean"
                ? [
                      { value: "on", label: "On" },
                      { value: "off", label: "Off" },
                  ]
                : (option.values ?? []).map(({ value: v }) => ({ value: v, label: enumWords(v) }));
        const pick = (picked: string): void => {
            write(option.type === "boolean" ? picked === "on" : picked);
        };
        // v2: fewer than six choices are grouped buttons, six or more a drop-down (design "Input rules"); buttons are
        // icons (owner, 2026-11-28), so choices that are not all icons are a drop-down too.
        const labels = segmentLabels(
            data.map((each) => ({ name: each.label })),
            false,
        );
        control =
            segments && data.length < 6 && labels !== undefined ? (
                <SegmentedControl
                    label={label}
                    value={listValue(option, shown) ?? ""}
                    data={data.map((each, at) => ({ value: each.value, label: labels[at] }))}
                    onChange={pick}
                />
            ) : (
                <PanelField
                    label={label}
                    kind="select"
                    width="fill"
                    value={listValue(option, shown)}
                    data={data}
                    onChange={(picked) => {
                        if (typeof picked === "string") {
                            pick(picked);
                        }
                    }}
                />
            );
    }
    return control;
}

/**
 * A read-only line in the parameters' label column layout: Uses, and Cost.
 * @param props - Component props
 * @param props.label - its name
 * @param props.testId - its test id
 * @param props.children - its words
 * @returns The line
 */
function FactRow({
    label,
    testId,
    children,
}: Readonly<{ label: string; testId: string; children: string }>): React.JSX.Element {
    return (
        <div className="ws-row" data-testid={testId}>
            <div className="ws-field" data-named="">
                <span className="ws-field-label">
                    <span className="ws-field-name">{label}</span>
                </span>
                <Text size="xs" className="ws-field-control" truncate>
                    {children}
                </Text>
                <span className="ws-slot" />
                <span className="ws-slot" />
            </div>
        </div>
    );
}

/**
 * A shader's settings pop-out (decisions-v2, section 2.1), as the panel's property rows: one row
 * per parameter the catalog declares, the name in the label column (it scrubs a number), the
 * field bounded by the parameter's range and step, the vary glyph, and one minus as the only
 * reset. An integer that picks one of a set shows its pictures; a parameter bound to a clock shows
 * the binding. Minimum size is a row only when the shader declares it (the catalog lists it as a
 * parameter then). Under them, what it reads and one cost line, from the same fact the gallery
 * tile shows. Focus starts in the first field.
 * @param props - Component props
 * @param props.ctx - the row; left out, no parameter varies
 * @param props.descriptor - the shader
 * @param props.channel - the list channel its use is on
 * @param props.values - the values the layer sets
 * @param props.bindings - the parameters bound to data
 * @param props.onChange - sets or clears one parameter
 * @param props.onUnbind - stops one varying
 * @param props.facts - whether its Uses and Cost lines are drawn
 * @param props.unsetRemoves - a set parameter's minus reads Remove, not Reset
 * @param props.only - the parameters drawn; every one when left out
 * @returns The rows
 */
export function ShaderParams({
    ctx,
    descriptor,
    channel,
    values,
    bindings = {},
    onChange,
    onUnbind,
    facts = true,
    unsetRemoves = false,
    only,
}: Readonly<ShaderParamsProps>): React.JSX.Element {
    const box = useRef<HTMLDivElement>(null);
    // The pop-out puts focus on the field marked to take it: the first parameter's.
    useLayoutEffect(() => {
        box.current?.querySelector<HTMLElement>("input, button")?.setAttribute("data-autofocus", "");
    }, []);
    const drawn = descriptor.params.filter((option) => only === undefined || only.includes(option.name));
    // Style panel v2 (layout rule 6): switches last. Each parameter is set and removed on its own: a line each (rule 8).
    const ordered = unsetRemoves
        ? [
              ...drawn.filter((option) => option.type !== "boolean"),
              ...drawn.filter((option) => option.type === "boolean"),
          ]
        : drawn;
    const row = (option: ShaderParamDescriptor): React.JSX.Element => (
        <ParamRow
            key={option.name}
            ctx={ctx}
            channel={channel}
            descriptor={descriptor}
            option={option}
            value={values[option.name]}
            binding={bindings[option.name]}
            onChange={onChange}
            onUnbind={onUnbind}
            unsetRemoves={unsetRemoves}
        />
    );
    return (
        <div ref={box} className="ws-shader-params" data-shader={descriptor.id}>
            {ordered.map((option) => row(option))}
            {facts && (
                <>
                    <FactRow label="Uses" testId="shader-uses">
                        {usesWords(descriptor.reads)}
                    </FactRow>
                    <FactRow label="Cost" testId="shader-cost">
                        {SHADER_FACT_WORDS.cost(descriptor.cost)}
                    </FactRow>
                </>
            )}
        </div>
    );
}
