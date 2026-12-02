/**
 * The sample library's two dialogs: what a large dataset costs to open, before it downloads, and a
 * generator's parameters, before it builds a graph.
 */

import { InfoCircle, SegmentedControl, Slider } from "@graphty/compact-mantine";
import type {
    DatasetMeta,
    GeneratorDescriptor,
    GeneratorParamDescriptor,
    GeneratorParams,
} from "@graphty/graphty-element/catalog";
import { Anchor, Button, Group, Input, Modal, NumberInput, Select, Stack, Switch, Text } from "@mantine/core";
import React, { useState } from "react";

import { AdvancedModal } from "../project/AdvancedModal";
import { countWords, megabytes } from "./library";

/** One parameter's value, as a generator takes it. */
type ParamValue = GeneratorParams[string];

/**
 * A dataset's size in words: its node and edge counts and its download size.
 * @param dataset - The dataset
 * @returns The sentence
 */
function sizeOf(dataset: DatasetMeta): string {
    return `${countWords(dataset.nodes)} nodes and ${countWords(dataset.edges)} edges, a ${megabytes(dataset.bytes)} download.`;
}

/**
 * What opening a large dataset takes, asked before it downloads: its size, its download and how
 * long it takes, then where the data comes from.
 * @param props - Component props
 * @param props.dataset - The dataset, or null when the dialog is closed
 * @param props.onOpen - Opens it
 * @param props.onClose - Closes the dialog
 * @returns The dialog
 */
export function DatasetDialog({
    dataset,
    onOpen,
    onClose,
}: Readonly<{
    dataset: DatasetMeta | null;
    onOpen: (dataset: DatasetMeta) => void;
    onClose: () => void;
}>): React.JSX.Element {
    const size = dataset === null ? "" : sizeOf(dataset);
    return (
        <Modal opened={dataset !== null} onClose={onClose} title={dataset?.title ?? ""} centered>
            {dataset === null ? null : (
                <Stack gap="sm">
                    <Group gap={4} wrap="nowrap">
                        <Text size="sm">{size}</Text>
                        <InfoCircle label="Opening time">
                            A graph this size takes a while to open: first the download, then laying it out and drawing
                            it. Expect anything from several seconds to a minute or two, depending on your computer.
                        </InfoCircle>
                    </Group>
                    <Text size="xs" c="dimmed">
                        Data from{" "}
                        <Anchor href={dataset.source} target="_blank" rel="noopener noreferrer" size="xs">
                            {new URL(dataset.source).hostname}
                        </Anchor>
                        . License: {dataset.license}
                    </Text>
                    <Group justify="flex-end">
                        <Button variant="default" onClick={onClose}>
                            Cancel
                        </Button>
                        <Button
                            onClick={() => {
                                onOpen(dataset);
                            }}
                        >
                            Open
                        </Button>
                    </Group>
                </Stack>
            )}
        </Modal>
    );
}

/**
 * Every parameter at its default.
 * @param generator - The generator.
 * @returns The values.
 */
function defaultsOf(generator: GeneratorDescriptor): Record<string, ParamValue> {
    return Object.fromEntries(generator.params.map((param) => [param.name, param.default]));
}

/** The most lines the dialog shows above its buttons (the input rules: six rows, the buttons one of them). */
const MAX_LINES = 5;

/** The widest range of whole numbers a slider is drawn for; a wider one is a number field. */
const SLIDER_SPAN = 1000;

/**
 * Whether a parameter is a range a slider can pick from: a number with both ends, narrow enough to drag.
 * @param param - The parameter.
 * @returns true for a slider.
 */
function isRange(param: GeneratorParamDescriptor): param is GeneratorParamDescriptor & { min: number; max: number } {
    if (param.min === undefined || param.max === undefined || param.type === "boolean" || param.type === "choice") {
        return false;
    }
    return param.type === "number" || param.max - param.min <= SLIDER_SPAN;
}

/**
 * The parameters as lines: a smallest and largest of the same thing (minX then maxX) share one.
 * @param params - The parameters, in order.
 * @returns The lines.
 */
function linesOf(params: readonly GeneratorParamDescriptor[]): GeneratorParamDescriptor[][] {
    const lines: GeneratorParamDescriptor[][] = [];
    for (let at = 0; at < params.length; at++) {
        const param = params[at];
        const next = params.at(at + 1);
        if (next !== undefined && param.name.startsWith("min") && next.name === `max${param.name.slice(3)}`) {
            lines.push([param, next]);
            at += 1;
        } else {
            lines.push([param]);
        }
    }
    return lines;
}

/**
 * The lines the dialog shows, and the ones behind its "...": the seed always, and, while there are
 * more than {@link MAX_LINES}, first the open-ended real numbers (exponents and the like), then the last lines.
 * @param params - The parameters.
 * @returns The two sets of lines.
 */
function arrangeParams(params: readonly GeneratorParamDescriptor[]): {
    main: GeneratorParamDescriptor[][];
    advanced: GeneratorParamDescriptor[][];
} {
    const lines = linesOf(params);
    const advanced = lines.filter((line) => line[0].name === "seed");
    let main = lines.filter((line) => line[0].name !== "seed");
    const openEnded = (line: GeneratorParamDescriptor[]): boolean =>
        line.length === 1 && line[0].type === "number" && line[0].max === undefined;
    for (let at = main.length - 1; at > 0 && main.length > MAX_LINES; at--) {
        if (openEnded(main[at])) {
            advanced.unshift(main[at]);
            main = main.filter((_, index) => index !== at);
        }
    }
    while (main.length > MAX_LINES) {
        const last = main.pop();
        if (last !== undefined) {
            advanced.unshift(last);
        }
    }
    return { main, advanced };
}

/**
 * One parameter's control: a switch, grouped buttons or a drop-down for a choice, a slider with its
 * number for a range, else a number field; each with its name as the small label above.
 * @param props - Component props
 * @param props.param - The parameter
 * @param props.value - Its value
 * @param props.onChange - Takes a new value
 * @returns The control
 */
function ParamControl({
    param,
    value,
    onChange,
}: Readonly<{
    param: GeneratorParamDescriptor;
    value: ParamValue;
    onChange: (value: ParamValue) => void;
}>): React.JSX.Element {
    if (param.type === "boolean") {
        return (
            <Switch
                label={param.plainName}
                checked={value === true}
                onChange={(event) => {
                    onChange(event.currentTarget.checked);
                }}
            />
        );
    }
    if (param.type === "choice") {
        const choices = [...(param.choices ?? [])];
        return choices.length < 6 ? (
            <Input.Wrapper label={param.plainName}>
                <SegmentedControl data={choices} value={String(value)} onChange={onChange} fullWidth />
            </Input.Wrapper>
        ) : (
            <Select
                label={param.plainName}
                data={choices}
                value={String(value)}
                allowDeselect={false}
                onChange={(next) => {
                    if (next !== null) {
                        onChange(next);
                    }
                }}
            />
        );
    }
    const step = param.type === "number" && (param.max ?? Infinity) <= 1 ? 0.01 : 1;
    const write = (next: number | string): void => {
        if (typeof next === "number") {
            onChange(next);
        }
    };
    const field = (
        <NumberInput
            label={isRange(param) ? undefined : param.plainName}
            aria-label={isRange(param) ? param.plainName : undefined}
            value={value as number}
            min={param.min}
            max={param.max}
            allowDecimal={param.type === "number"}
            step={step}
            w={isRange(param) ? 80 : undefined}
            onChange={write}
        />
    );
    if (!isRange(param)) {
        return field;
    }
    return (
        <Input.Wrapper label={param.plainName} labelElement="div">
            <Group gap="sm" wrap="nowrap">
                <Slider
                    style={{ flex: 1 }}
                    min={param.min}
                    max={param.max}
                    step={step}
                    value={value as number}
                    label={null}
                    thumbLabel={param.plainName}
                    onChange={write}
                />
                {field}
            </Group>
        </Input.Wrapper>
    );
}

/**
 * Lines of parameter controls, two on a line where a smallest and largest share one.
 * @param props - Component props
 * @param props.lines - The lines
 * @param props.values - The values so far
 * @param props.onChange - Takes one parameter's new value
 * @returns The lines
 */
function ParamLines({
    lines,
    values,
    onChange,
}: Readonly<{
    lines: readonly GeneratorParamDescriptor[][];
    values: Record<string, ParamValue>;
    onChange: (name: string, value: ParamValue) => void;
}>): React.JSX.Element {
    return (
        <>
            {lines.map((line) => (
                <Group key={line[0].name} grow gap="sm" align="flex-start">
                    {line.map((param) => (
                        <ParamControl
                            key={param.name}
                            param={param}
                            value={values[param.name] ?? param.default}
                            onChange={(value) => {
                                onChange(param.name, value);
                            }}
                        />
                    ))}
                </Group>
            ))}
        </>
    );
}

/**
 * The values a generator's dialog shows: the reader's edits to this generator, else its defaults.
 * @param generator - the generator, or null when the dialog is closed.
 * @param edited - the reader's edits, and the generator they were made to.
 * @returns the values.
 */
function valuesFor(
    generator: GeneratorDescriptor | null,
    edited: { name: string; values: Record<string, ParamValue> } | null,
): Record<string, ParamValue> {
    if (generator === null) {
        return {};
    }
    return edited?.name === generator.name ? edited.values : defaultsOf(generator);
}

/**
 * A generator's parameters at their defaults, and Generate, which opens the graph it builds. The
 * less used ones (the seed, and lines past five) are behind the "..." in the header, beside the dialog.
 * @param props - Component props
 * @param props.generator - The generator, or null when the dialog is closed
 * @param props.onGenerate - Opens the graph
 * @param props.onClose - Closes the dialog
 * @returns The dialog
 */
export function GeneratorDialog({
    generator,
    onGenerate,
    onClose,
}: Readonly<{
    generator: GeneratorDescriptor | null;
    onGenerate: (generator: GeneratorDescriptor, params: GeneratorParams) => void;
    onClose: () => void;
}>): React.JSX.Element {
    // Each generator starts from its own defaults.
    // on reload: fresh: in flight: a generator's settings before Generate, which a reload ends
    const [edited, setEdited] = useState<{ name: string; values: Record<string, ParamValue> } | null>(null);
    const values = valuesFor(generator, edited);
    const write = (name: string, value: ParamValue): void => {
        if (generator !== null) {
            setEdited({ name: generator.name, values: { ...values, [name]: value } });
        }
    };
    const { main, advanced } = arrangeParams(generator?.params ?? []);
    const changed = advanced.flat().some((param) => values[param.name] !== param.default);
    return (
        <AdvancedModal
            opened={generator !== null}
            onClose={onClose}
            title={generator?.plainName ?? ""}
            advancedLabel="More settings"
            advanced={
                advanced.length === 0
                    ? []
                    : [
                          {
                              label: "More settings",
                              changed,
                              content: (
                                  <Stack gap="sm">
                                      <ParamLines lines={advanced} values={values} onChange={write} />
                                  </Stack>
                              ),
                          },
                      ]
            }
        >
            {generator === null ? null : (
                <form
                    onSubmit={(event) => {
                        event.preventDefault();
                        onGenerate(generator, values);
                    }}
                >
                    <Stack gap="sm">
                        {generator.params.length === 0 ? null : (
                            <ParamLines lines={main} values={values} onChange={write} />
                        )}
                        {/* What the model builds is behind a circled "i", never a paragraph over the settings. */}
                        <Group justify="space-between" wrap="nowrap">
                            <InfoCircle label={generator.plainName}>
                                {generator.description}
                                {generator.params.length === 0 ? " This graph is always the same." : null}
                            </InfoCircle>
                            <Group gap="xs" wrap="nowrap">
                                <Button variant="default" onClick={onClose}>
                                    Cancel
                                </Button>
                                <Button type="submit">Generate</Button>
                            </Group>
                        </Group>
                    </Stack>
                </form>
            )}
        </AdvancedModal>
    );
}
