import "./server.css";

import {
    ActionRow,
    AdvancedButton,
    FieldRow,
    MenuCheckItem,
    PANEL_GRID,
    PanelField,
    PanelLabelsProvider,
    Popout,
    PopoutManager,
    SegmentedControl,
    Slider,
    ToggleRow,
} from "@graphty/compact-mantine";
import type { SourceCatalogEntry } from "@graphty/graphty-element/catalog";
import { type CodedFact, type SourceParamDescriptor, type SourcePreview } from "@graphty/graphty-element/session";
import {
    Button,
    Group,
    Input,
    Loader,
    Menu,
    NumberInput,
    PasswordInput,
    Stack,
    Tabs,
    Text,
    Textarea,
    Tooltip,
} from "@mantine/core";
import React, { useEffect, useRef, useState } from "react";

import { sourceName } from "../data-place/words";
import { GLYPHS } from "../glyphs";
import { replaceWith } from "../replace/commands";
import { INSPECTOR_EVENTS, useSessionEvents } from "../sessionEvents";
import { addSource, urlSource } from "../start/open";
import { useKeptEntry } from "../state/useKeptEntry";
import { useWorkspace, useWorkspaceState } from "../state/WorkspaceContext";
import {
    EXPAND_DEFAULTS,
    formFromSettings,
    formReady,
    freshForm,
    SERVER_DIALOG,
    type ServerFormState,
    serverKinds,
    serverLoad,
    START_WORDS,
    undeclaredParams,
    withStart,
} from "./commands";
import { CodeChip, PreviewRows } from "./PreviewRows";
import { codeWords, failureOf, kindName } from "./words";

/** The params the form draws as its own rows, not as the source's generic rows. */
const OWN_ROWS = new Set(["mode"]);

/** Params few readers change, drawn after the main rows with the source's own advanced ones. */
const RARE_PARAMS = new Set(["transport"]);

/** Params that say where to connect, drawn in the Connection group with the sign-in. */
const CONNECTION_PARAMS = new Set(["database"]);

/**
 * Load from URL's params that read a CSV or TSV file: how the file is split, and its columns.
 * ponytail: graph-io's descriptor cannot say which params apply to which Format, or which belong
 * together (#10612), so the app names them; read the descriptor's facts once it has them.
 */
const CSV_PARAMS = new Set(["delimiter", "header", "table"]);
const COLUMN_PARAMS = new Set(["sourceColumn", "targetColumn", "idColumn", "directed"]);

/** The choice of an enum with no default that leaves it to the source. */
const AUTO = "__auto__";

/** The "..." button's name and tooltip. */
const MORE_NAME = "More settings";

/** The width of the form and of each group's pop-over. */
const PANEL_WIDTH = 240;

/** Up to this many choices are grouped buttons (the input rules: fewer than six). */
const MAX_SEGMENTS = 5;

/**
 * Whether choices fit one grouped-buttons line as wide as a row's field: about 5 px a letter and
 * 14 px of padding a button. Longer ones are a drop-down: grouped buttons cannot wrap.
 * @param labels - the choices' words.
 * @returns true when they fit.
 */
function fitsSegments(labels: readonly string[]): boolean {
    return labels.length <= MAX_SEGMENTS && labels.join("").length * 5 + labels.length * 14 <= PANEL_GRID.BODY;
}

/**
 * A number field's value as a param takes it: a number, or undefined for a blank.
 * @param value - what the field reported.
 * @returns the number, or undefined.
 */
function numberOf(value: string | number): number | undefined {
    if (value === "") {
        return undefined;
    }
    const number = Number(value);
    return Number.isFinite(number) ? number : undefined;
}

/**
 * A pick from a small range as a slider with its value beside it.
 * @param props - Component props
 * @param props.label - its name, the small label above.
 * @param props.min - the smallest value.
 * @param props.max - the largest value.
 * @param props.value - the value.
 * @param props.onChange - takes the new value.
 * @param props.width - its width; a row's field by default.
 * @returns the line.
 */
function RangeLine({
    label,
    min,
    max,
    value,
    onChange,
    width = PANEL_GRID.BODY,
}: Readonly<{
    label: string;
    min: number;
    max: number;
    value: number;
    onChange: (next: number) => void;
    width?: number | string;
}>): React.JSX.Element {
    return (
        <Input.Wrapper label={label} size="xs" w={width}>
            <Group gap={6} wrap="nowrap">
                <Slider
                    size="xs"
                    style={{ flex: 1 }}
                    min={min}
                    max={max}
                    step={1}
                    value={value}
                    label={null}
                    thumbLabel={label}
                    onChange={onChange}
                />
                <Text size="xs" w={16} ta="end" aria-hidden>
                    {value}
                </Text>
            </Group>
        </Input.Wrapper>
    );
}

/** What an expansion fetches, as the form and the node menu's Expand... edit it. */
type ExpandWith = ServerFormState["expandWith"];

/**
 * The rows of an expansion: depth, direction, edge types, limit, and whether the layout runs again
 * (Continue) or every node drawn before stays where it is (Keep).
 * @param props - Component props
 * @param props.value - what it fetches now.
 * @param props.onChange - takes the change.
 * @returns the rows.
 */
export function ExpandFields({
    value,
    onChange,
}: Readonly<{ value: ExpandWith; onChange: (next: ExpandWith) => void }>): React.JSX.Element {
    return (
        <>
            <RangeLine
                label="Depth"
                min={1}
                max={5}
                value={value.depth}
                onChange={(depth) => {
                    onChange({ ...value, depth });
                }}
            />
            <Input.Wrapper label="Direction" size="xs" w={PANEL_GRID.BODY}>
                <SegmentedControl
                    size="xs"
                    aria-label="Direction"
                    fullWidth
                    data={[
                        { value: "out", label: "Out" },
                        { value: "in", label: "In" },
                        { value: "both", label: "Both" },
                    ]}
                    value={value.direction}
                    onChange={(direction) => {
                        onChange({ ...value, direction: direction as ExpandWith["direction"] });
                    }}
                />
            </Input.Wrapper>
            <FieldRow>
                <PanelField
                    label="Edge types"
                    placeholder="any"
                    value={value.types}
                    onChange={(types) => {
                        onChange({ ...value, types: String(types) });
                    }}
                />
            </FieldRow>
            <FieldRow>
                <PanelField
                    label="Expand limit"
                    kind="number"
                    min={1}
                    decimalScale={0}
                    value={value.limit}
                    onChange={(limit) => {
                        onChange({ ...value, limit: numberOf(limit) ?? EXPAND_DEFAULTS.limit });
                    }}
                />
            </FieldRow>
            <Input.Wrapper label="Layout" size="xs" w={PANEL_GRID.BODY}>
                <SegmentedControl
                    size="xs"
                    aria-label="Layout"
                    fullWidth
                    data={[
                        { value: "continue", label: "Continue" },
                        { value: "none", label: "Keep" },
                    ]}
                    value={value.layout}
                    onChange={(layout) => {
                        onChange({ ...value, layout: layout as ExpandWith["layout"] });
                    }}
                />
            </Input.Wrapper>
        </>
    );
}

/**
 * A param's value as a control shows it: a list joined with commas, an object as JSON.
 * @param value - the value.
 * @returns the text.
 */
function shownText(value: unknown): string {
    if (Array.isArray(value)) {
        return value.join(", ");
    }
    if (typeof value === "object" && value !== null) {
        return JSON.stringify(value, null, 2);
    }
    return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

/**
 * The value a param holds when nothing is set: its default, or undefined.
 * @param param - the param.
 * @param value - what the form holds.
 * @returns the value to show.
 */
function shownValue(param: SourceParamDescriptor, value: unknown): unknown {
    return value === undefined || value === "" ? param.default : value;
}

/**
 * A picked value as the form keeps it: undefined when it is the param's default, so an unchanged
 * param stays unset.
 * @param param - the param.
 * @param value - the value picked.
 * @returns the value to keep.
 */
function keptValue(param: SourceParamDescriptor, value: unknown): unknown {
    return value === param.default ? undefined : value;
}

/**
 * Whether a param holds a value other than its default.
 * @param param - the param.
 * @param value - what the form holds.
 * @returns true when set.
 */
function isSet(param: SourceParamDescriptor, value: unknown): boolean {
    if (value === undefined || value === null || value === param.default) {
        return false;
    }
    return shownText(value).trim() !== "" || typeof value === "boolean";
}

/**
 * An enum's choices: the descriptor's, after the automatic one when it has no default ("Detect"
 * for a file, else "Auto"), so a choice always shows.
 * @param param - the param.
 * @param auto - the word for the automatic choice.
 * @returns the choices.
 */
function choicesOf(param: SourceParamDescriptor, auto: string): { value: string; label: string }[] {
    const values = (param.values ?? []).map((each) => ({ value: each.value, label: each.label }));
    return param.default === undefined ? [{ value: AUTO, label: auto }, ...values] : values;
}

/**
 * One of a source's own params as a row, by its type.
 * @param props - Component props
 * @param props.param - the param.
 * @param props.value - its value.
 * @param props.auto - the word for an enum's automatic choice.
 * @param props.onChange - takes the new value.
 * @returns the row.
 */
function ParamRow({
    param,
    value,
    auto = "Auto",
    onChange,
}: Readonly<{
    param: SourceParamDescriptor;
    value: unknown;
    auto?: string;
    onChange: (next: unknown) => void;
}>): React.JSX.Element {
    const label = param.plainName;
    const shown = shownValue(param, value);
    if (param.type === "boolean") {
        return (
            <ToggleRow
                label={label}
                checked={shown === true}
                onChange={(checked) => {
                    onChange(keptValue(param, checked));
                }}
            />
        );
    }
    if (param.type === "query" || param.type === "text") {
        return (
            <Textarea
                size="xs"
                w={PANEL_GRID.BODY}
                label={label}
                autosize
                minRows={2}
                maxRows={8}
                styles={{ input: { fontFamily: "var(--mantine-font-family-monospace)" } }}
                value={shownText(value)}
                onChange={(event) => {
                    onChange(event.currentTarget.value);
                }}
            />
        );
    }
    if (param.type === "enum") {
        const choices = choicesOf(param, auto);
        const picked = typeof shown === "string" ? shown : AUTO;
        const pick = (next: string | null): void => {
            onChange(next === AUTO || next === null ? undefined : keptValue(param, next));
        };
        if (fitsSegments(choices.map((each) => each.label))) {
            return (
                <Input.Wrapper label={label} size="xs" w={PANEL_GRID.BODY}>
                    <SegmentedControl
                        size="xs"
                        aria-label={label}
                        fullWidth
                        data={choices}
                        value={picked}
                        onChange={pick}
                    />
                </Input.Wrapper>
            );
        }
        return (
            <FieldRow>
                <PanelField
                    label={label}
                    kind="select"
                    data={choices}
                    value={picked}
                    onChange={(next) => {
                        pick(String(next));
                    }}
                />
            </FieldRow>
        );
    }
    if (param.type === "integer" || param.type === "number") {
        return (
            <FieldRow>
                <PanelField
                    label={label}
                    kind="number"
                    min={param.min}
                    max={param.max}
                    decimalScale={param.type === "integer" ? 0 : undefined}
                    value={typeof shown === "number" ? shown : null}
                    onChange={(next) => {
                        onChange(keptValue(param, numberOf(next)));
                    }}
                />
            </FieldRow>
        );
    }
    return (
        <FieldRow>
            <PanelField
                label={label}
                value={shownText(value)}
                onChange={(next) => {
                    onChange(String(next));
                }}
            />
        </FieldRow>
    );
}

/**
 * Whether a param belongs out of the main rows: the source marks it advanced, or few readers
 * change it.
 * @param param - the param.
 * @returns true for a row in a group.
 */
function isRare(param: SourceParamDescriptor): boolean {
    return param.advanced === true || (RARE_PARAMS.has(param.name) && param.required !== true);
}

/**
 * Which of a source's params apply now: every one a form need not hide, but the query only for a
 * Query start and the seeds and depth only for a Seed nodes start.
 * ponytail: the descriptor cannot say when a param applies (#10612), so the app reads it from the
 * param's type and name; read the descriptor's fact once it has one.
 * @param entry - the source.
 * @param mode - the Start picked, if the source has one.
 * @returns the params.
 */
function applyingParams(entry: SourceCatalogEntry, mode: unknown): readonly SourceParamDescriptor[] {
    const hasMode = entry.descriptor.params.some((p) => p.name === "mode");
    return entry.descriptor.params.filter((param) => {
        if (OWN_ROWS.has(param.name) || param.name === entry.descriptor.endpointParam) {
            return false;
        }
        if (hasMode && param.type === "query") {
            return mode === "query";
        }
        if (hasMode && (param.type === "node-id" || param.name === "depth")) {
            return mode === "neighborhood";
        }
        return true;
    });
}

/**
 * The sign-in lines, User and Password (or Token), and the API key, for a source that takes them.
 * The secret and key are never saved: the load remembers them in the element's credential store.
 * @param entry - the source.
 * @param form - the form.
 * @param change - takes a change.
 * @returns the lines, none for a source that takes no sign-in.
 */
function signInLines(
    entry: SourceCatalogEntry,
    form: ServerFormState,
    change: (next: Partial<ServerFormState>) => void,
): React.JSX.Element[] {
    const { auth = [], authRequired, apiKey } = entry.descriptor;
    if (authRequired === "none") {
        return [];
    }
    const lines: React.JSX.Element[] = [];
    const basic = auth.includes("basic");
    if (basic) {
        lines.push(
            <FieldRow key="user">
                <PanelField
                    label="User"
                    autoComplete="off"
                    value={form.user}
                    onChange={(next) => {
                        change({ user: String(next) });
                    }}
                />
            </FieldRow>,
        );
    }
    if (basic || auth.includes("bearer")) {
        lines.push(
            <PasswordInput
                key="secret"
                size="xs"
                w={PANEL_GRID.BODY}
                label={basic ? "Password" : "Token"}
                autoComplete="off"
                value={form.secret}
                onChange={(event) => {
                    change({ secret: event.currentTarget.value });
                }}
            />,
        );
    }
    if (auth.includes("api-key") && apiKey !== undefined) {
        lines.push(
            <PasswordInput
                key="api-key"
                size="xs"
                w={PANEL_GRID.BODY}
                label="API key"
                placeholder={authRequired === "required" ? "key" : "optional"}
                autoComplete="off"
                value={form.apiKey}
                onChange={(event) => {
                    change({ apiKey: event.currentTarget.value });
                }}
            />,
        );
    }
    return lines;
}

/**
 * A plain text param's field, for a line of two.
 * @param param - the param.
 * @param value - its value.
 * @param setParam - takes a new value.
 * @returns the field.
 */
function textField(
    param: SourceParamDescriptor,
    value: unknown,
    setParam: (name: string, value: unknown) => void,
): React.JSX.Element {
    return (
        <PanelField
            key={param.name}
            label={param.plainName}
            value={shownText(value)}
            onChange={(next) => {
                setParam(param.name, String(next));
            }}
        />
    );
}

/**
 * The main params as lines: two plain text params side by side share a line (OpenAlex's Work and
 * Author, the two places a read starts from); every other param is a line of its own.
 * @param params - the params, in order.
 * @param line - one param's line.
 * @param field - a plain text param's field.
 * @returns the lines.
 */
function pairedLines(
    params: readonly SourceParamDescriptor[],
    line: (param: SourceParamDescriptor) => React.JSX.Element,
    field: (param: SourceParamDescriptor) => React.JSX.Element,
): React.JSX.Element[] {
    const lines: React.JSX.Element[] = [];
    for (let at = 0; at < params.length; at++) {
        const param = params[at];
        const next = at + 1 < params.length ? params[at + 1] : undefined;
        if (param.type === "string" && param.required !== true && next?.type === "string" && next.required !== true) {
            lines.push(
                <FieldRow key={param.name}>
                    {field(param)}
                    {field(next)}
                </FieldRow>,
            );
            at++;
        } else {
            lines.push(line(param));
        }
    }
    return lines;
}

/** A group of settings behind the form's "...": its name, its lines, and whether it is set. */
interface Group {
    readonly name: string;
    readonly lines: readonly React.JSX.Element[];
    readonly set: boolean;
    /** Whether it stays a group with one line. */
    readonly fixed?: boolean;
}

/**
 * The form's "...": with one group it opens it, with more a menu of them, each marked when set.
 * @param props - Component props
 * @param props.groups - the groups.
 * @param props.open - the group open now.
 * @param props.onOpen - opens a group, or closes the open one.
 * @returns the button, or nothing without groups.
 */
function MoreButton({
    groups,
    open,
    onOpen,
}: Readonly<{
    groups: readonly Group[];
    open: string | null;
    onOpen: (name: string | null) => void;
}>): React.JSX.Element | null {
    if (groups.length === 0) {
        return null;
    }
    const [only] = groups;
    const changed = groups.some((group) => group.set);
    const icon = <GLYPHS.more size={14} aria-hidden />;
    if (groups.length === 1) {
        return (
            <Tooltip label={MORE_NAME}>
                <AdvancedButton
                    label={MORE_NAME}
                    changed={changed}
                    icon={icon}
                    aria-expanded={open === only.name}
                    onClick={() => {
                        onOpen(open === only.name ? null : only.name);
                    }}
                />
            </Tooltip>
        );
    }
    return (
        <Menu position="bottom-start" withinPortal>
            <Menu.Target>
                <Tooltip label={MORE_NAME}>
                    <AdvancedButton label={MORE_NAME} changed={changed} icon={icon} />
                </Tooltip>
            </Menu.Target>
            <Menu.Dropdown>
                {groups.map((group) => (
                    <MenuCheckItem
                        key={group.name}
                        checked={group.set}
                        onClick={() => {
                            onOpen(group.name);
                        }}
                    >
                        {group.name}
                    </MenuCheckItem>
                ))}
            </Menu.Dropdown>
        </Menu>
    );
}

/**
 * Each group's own pop-over beside the form, one open at a time; the form stays open.
 * @param props - Component props
 * @param props.groups - the groups.
 * @param props.open - the group open now.
 * @param props.onOpen - opens a group, or closes the open one.
 * @returns the pop-overs.
 */
function GroupPanels({
    groups,
    open,
    onOpen,
}: Readonly<{
    groups: readonly Group[];
    open: string | null;
    onOpen: (name: string | null) => void;
}>): React.JSX.Element {
    return (
        <>
            {groups.map((group) => (
                <Popout
                    key={group.name}
                    opened={open === group.name}
                    onOpenChange={(next) => {
                        if (!next && open === group.name) {
                            onOpen(null);
                        }
                    }}
                >
                    <Popout.Panel
                        width={PANEL_WIDTH}
                        header={{ variant: "title", title: group.name }}
                        closeLabel={`Close ${group.name}`}
                        placement="right"
                        alignment="start"
                    >
                        <Popout.Content>
                            <PanelLabelsProvider showLabels>
                                <Stack gap={4}>{group.lines}</Stack>
                            </PanelLabelsProvider>
                        </Popout.Content>
                    </Popout.Panel>
                </Popout>
            ))}
        </>
    );
}

/**
 * Whether the form holds an endpoint or a sign-in the reader typed.
 * @param form - the form.
 * @returns true when any is typed.
 */
function signedIn(form: ServerFormState): boolean {
    return [form.endpoint, form.user, form.secret, form.apiKey].some((typed) => typed !== "");
}

/**
 * The Start line, a tab strip Query / Everything / Seed nodes, for a source with a Start: each Start
 * draws its own settings under it, so its alternatives are tabs, not grouped buttons (input rules).
 * @param props - Component props
 * @param props.modes - the source's Start values.
 * @param props.value - the Start picked.
 * @param props.onChange - takes a new Start.
 * @returns the line, or nothing for a source with no Start.
 */
function StartLine({
    modes,
    value,
    onChange,
}: Readonly<{
    modes: NonNullable<SourceParamDescriptor["values"]>;
    value: unknown;
    onChange: (mode: string) => void;
}>): React.JSX.Element | null {
    if (modes.length === 0) {
        return null;
    }
    const picked = typeof value === "string" ? value : (modes[0]?.value ?? "");
    return (
        <Tabs
            value={picked}
            onChange={(next) => {
                if (next !== null && next !== picked) {
                    onChange(next);
                }
            }}
        >
            <Tabs.List aria-label="Start" grow>
                {modes.map((each) => (
                    <Tabs.Tab key={each.value} value={each.value}>
                        {START_WORDS[each.value] ?? each.label}
                    </Tabs.Tab>
                ))}
            </Tabs.List>
        </Tabs>
    );
}

/** Which of a source's params the form draws where, for its Start and Format now. */
interface Layout {
    /** The param that holds the address, for a source whose address is a param (Load from URL). */
    readonly addressParam: SourceParamDescriptor | undefined;
    /** Whether the source has a default endpoint, which moves Endpoint into Connection. */
    readonly hasDefaultEndpoint: boolean;
    /** A Seed nodes start's depth, drawn beside Limit. */
    readonly depthParam: SourceParamDescriptor | undefined;
    readonly connectionParams: readonly SourceParamDescriptor[];
    readonly mainParams: readonly SourceParamDescriptor[];
    readonly filterParams: readonly SourceParamDescriptor[];
    readonly readingParams: readonly SourceParamDescriptor[];
    readonly csvParams: readonly SourceParamDescriptor[];
    readonly columnParams: readonly SourceParamDescriptor[];
    /** Whether Load from URL reads a CSV or TSV file, or detects the format, so the CSV groups apply. */
    readonly readsCsv: boolean;
}

/**
 * Where the form draws each param: the main lines, or a group behind "...".
 * @param entry - the source.
 * @param form - the form.
 * @returns the layout.
 */
function layoutOf(entry: SourceCatalogEntry, form: ServerFormState): Layout {
    const { descriptor } = entry;
    const addressParam = descriptor.params.find((p) => p.name === descriptor.endpointParam);
    const applying = applyingParams(entry, form.params.mode);
    const depthParam = applying.find((p) => p.name === "depth" && !isRare(p));
    const connectionParams = applying.filter((p) => CONNECTION_PARAMS.has(p.name) && !isRare(p));
    const rare = applying.filter((p) => isRare(p));
    const { format } = form.params;
    return {
        addressParam,
        hasDefaultEndpoint: addressParam === undefined && typeof descriptor.defaultEndpoint === "string",
        depthParam,
        connectionParams,
        mainParams: applying.filter((p) => !isRare(p) && p !== depthParam && !connectionParams.includes(p)),
        filterParams: rare.filter((p) => p.role === "filter"),
        readingParams: [
            ...rare.filter((p) => p.role !== "filter" && !CSV_PARAMS.has(p.name) && !COLUMN_PARAMS.has(p.name)),
            ...undeclaredParams(entry, form.params),
        ],
        csvParams: rare.filter((p) => CSV_PARAMS.has(p.name)),
        columnParams: rare.filter((p) => COLUMN_PARAMS.has(p.name)),
        readsCsv: addressParam !== undefined && (format === undefined || format === "csv"),
    };
}

/**
 * The Endpoint line. A default endpoint shows in the field until another is typed.
 * @param props - Component props
 * @param props.descriptor - the source's descriptor.
 * @param props.hasDefault - whether the source has a default endpoint.
 * @param props.value - the typed endpoint; blank for the default.
 * @param props.onChange - takes the typed endpoint, blank when it is the default.
 * @returns the line.
 */
function EndpointLine({
    descriptor,
    hasDefault,
    value,
    onChange,
}: Readonly<{
    descriptor: SourceCatalogEntry["descriptor"];
    hasDefault: boolean;
    value: string;
    onChange: (endpoint: string) => void;
}>): React.JSX.Element {
    const fallback = hasDefault ? (descriptor.defaultEndpoint ?? "") : "";
    return (
        <FieldRow>
            <PanelField
                label="Endpoint"
                placeholder={hasDefault ? undefined : "https://"}
                value={value === "" ? fallback : value}
                onChange={(endpoint) => {
                    const typed = String(endpoint);
                    onChange(typed === fallback ? "" : typed);
                }}
            />
        </FieldRow>
    );
}

/**
 * The Expand on double-click group's lines: the toggle, and while on, what an expansion fetches.
 * @param entry - the source.
 * @param form - the form.
 * @param change - takes a change.
 * @returns the lines, none for a source that cannot expand.
 */
function expandLines(
    entry: SourceCatalogEntry,
    form: ServerFormState,
    change: (next: Partial<ServerFormState>) => void,
): React.JSX.Element[] {
    if (!entry.features.expand) {
        return [];
    }
    const toggle = (
        <ToggleRow
            key="expand"
            label="Expand on double-click"
            checked={form.expand}
            onChange={(expand) => {
                change({ expand });
            }}
        />
    );
    if (!form.expand) {
        return [toggle];
    }
    return [
        toggle,
        <ExpandFields
            key="fields"
            value={form.expandWith}
            onChange={(expandWith) => {
                change({ expandWith });
            }}
        />,
    ];
}

/**
 * The caps on what a load fetches: Limit, and for a Seed nodes start its Depth beside it.
 * @param props - Component props
 * @param props.depthParam - the source's depth, for a Seed nodes start.
 * @param props.depth - the depth the form holds.
 * @param props.limit - the node cap; 0 for none.
 * @param props.onDepth - takes a depth, undefined for the default.
 * @param props.onLimit - takes a node cap, 0 for none.
 * @returns the line.
 */
function CapsLine({
    depthParam,
    depth,
    limit,
    onDepth,
    onLimit,
}: Readonly<{
    depthParam: SourceParamDescriptor | undefined;
    depth: unknown;
    limit: number;
    onDepth: (depth: unknown) => void;
    onLimit: (limit: number) => void;
}>): React.JSX.Element {
    if (depthParam === undefined) {
        return (
            <FieldRow>
                <PanelField
                    label="Limit"
                    kind="number"
                    min={0}
                    decimalScale={0}
                    placeholder="none"
                    value={limit === 0 ? null : limit}
                    onChange={(next) => {
                        onLimit(numberOf(next) ?? 0);
                    }}
                />
            </FieldRow>
        );
    }
    const shown = shownValue(depthParam, depth);
    return (
        <Group gap={8} wrap="nowrap" w={PANEL_GRID.BODY} align="flex-end">
            <RangeLine
                label={depthParam.plainName}
                min={depthParam.min ?? 1}
                max={depthParam.max ?? 10}
                width={104}
                value={typeof shown === "number" ? shown : 1}
                onChange={(next) => {
                    onDepth(keptValue(depthParam, next));
                }}
            />
            <NumberInput
                size="xs"
                label="Limit"
                style={{ flex: 1 }}
                min={0}
                decimalScale={0}
                placeholder="none"
                value={limit === 0 ? "" : limit}
                onChange={(next) => {
                    onLimit(numberOf(next) ?? 0);
                }}
            />
        </Group>
    );
}

/**
 * The network data form (spec section 3.9): Kind, Endpoint, Start, the query or the source's main
 * params, Limit, and Test and Load, at most six lines (design/ui/input-rules.md). Everything else
 * is in groups behind the "..." beside Test: Connection (a default endpoint, the sign-in, a
 * database), Expand on double-click, Filters, Reading, and Load from URL's CSV and Columns; a group
 * of one line joins the main lines. Rows a source cannot use are absent. Test reads a preview, Load
 * loads. Closing it during a Load stops the Load.
 * @param props - Component props
 * @param props.onClose - closes the pop-over.
 * @returns the form.
 */
function ServerForm({ onClose }: Readonly<{ onClose: () => void }>): React.JSX.Element {
    const { session, element, store } = useWorkspace();
    const kinds = serverKinds();
    const editing = store.get().serverEdit;
    // The form as the reader left it lives in the workspace store, so a reload puts it back; until
    // it is changed it is the one it opened on: the source the store names, else the first listed
    // (NDEx, which needs no sign-in), and an edit filled in with what the load holds.
    const [work, setWork] = useKeptEntry("serverWork", `form:${editing ?? store.get().serverKind ?? ""}`);
    // on reload: fresh: secret: the password and API key are never kept; Load asks for them again
    const [signIn, setSignIn] = useState<Pick<ServerFormState, "secret" | "apiKey">>({ secret: "", apiKey: "" });
    const openedOn = (): Omit<ServerFormState, "secret" | "apiKey"> => {
        const asked = store.get().serverKind;
        const opened = kinds.find((each) => each.id === asked) ?? kinds[0];
        const settings = editing === null ? undefined : session?.data.sourceSettings(editing);
        const {
            secret: _secret,
            apiKey: _apiKey,
            ...kept
        } = settings === undefined ? freshForm(opened) : formFromSettings(opened, settings);
        return kept;
    };
    const form: ServerFormState = { ...(work?.form ?? openedOn()), ...signIn };
    const setForm = (next: ServerFormState | ((was: ServerFormState) => ServerFormState)): void => {
        const { secret, apiKey, ...kept } = typeof next === "function" ? next(form) : next;
        setSignIn({ secret, apiKey });
        setWork((was) => ({ ...was, form: kept }));
    };
    const loading = useRef<AbortController | null>(null);
    useEffect(() => () => loading.current?.abort(), []);
    // on reload: fresh: notice: Test's sample rows; Test reads them again
    const [preview, setPreview] = useState<SourcePreview | null>(null);
    // on reload: fresh: notice: what Test or Load refused with, said until the reader changes something
    const [failure, setFailure] = useState<CodedFact | null>(null);
    // on reload: fresh: in flight: a Test or a Load under way, which the reload ends
    const [busy, setBusy] = useState<"test" | "load" | null>(null);
    // on reload: fresh: pointer: a group of settings opened for a look
    const [openGroup, setOpenGroup] = useState<string | null>(null);
    const entry = kinds.find((each) => each.id === form.kind);
    if (entry === undefined) {
        return <Stack gap={4} />;
    }
    const { descriptor } = entry;
    const modes = descriptor.params.find((p) => p.name === "mode")?.values ?? [];
    const change = (next: Partial<ServerFormState>): void => {
        setForm((was) => ({ ...was, ...next }));
        setPreview(null);
        setFailure(null);
    };
    const setParam = (name: string, value: unknown): void => {
        change({ params: { ...form.params, [name]: value } });
    };
    const auto = descriptor.kind === "file-host" ? "Detect" : "Auto";
    const paramLine = (param: SourceParamDescriptor): React.JSX.Element => (
        <ParamRow
            key={param.name}
            param={param}
            value={form.params[param.name]}
            auto={auto}
            onChange={(value) => {
                setParam(param.name, value);
            }}
        />
    );
    const paramsSet = (params: readonly SourceParamDescriptor[]): boolean =>
        params.some((param) => isSet(param, form.params[param.name]));

    const ready = formReady(entry, form);
    const { addressParam, hasDefaultEndpoint, depthParam, connectionParams, mainParams, readsCsv, ...rare } = layoutOf(
        entry,
        form,
    );

    const endpointLine = (
        <EndpointLine
            key="endpoint"
            descriptor={descriptor}
            hasDefault={hasDefaultEndpoint}
            value={form.endpoint}
            onChange={(endpoint) => {
                change({ endpoint });
            }}
        />
    );
    const groups: Group[] = [
        {
            name: "Connection",
            lines: [
                ...(hasDefaultEndpoint ? [endpointLine] : []),
                ...signInLines(entry, form, change),
                ...connectionParams.map((param) => paramLine(param)),
            ],
            set: signedIn(form) || paramsSet(connectionParams),
        },
        {
            name: "Expand on double-click",
            fixed: true,
            lines: expandLines(entry, form, change),
            set:
                entry.features.expand &&
                (!form.expand || JSON.stringify(form.expandWith) !== JSON.stringify(EXPAND_DEFAULTS)),
        },
        ...(
            [
                ["Filters", rare.filterParams],
                ["Reading", rare.readingParams],
                ...(readsCsv
                    ? ([
                          ["CSV", rare.csvParams],
                          ["Columns", rare.columnParams],
                      ] as const)
                    : []),
            ] as const
        ).map(([name, params]) => ({
            name,
            lines: params.map((param) => paramLine(param)),
            set: paramsSet(params),
        })),
    ];
    // A group of one line is no menu entry: it joins the main lines (design/ui/input-rules.md). The
    // expand toggle stays a group while off, so turning it on shows its rows where it was.
    const menuGroups = groups.filter(
        (group) => group.lines.length > 1 || (group.fixed === true && group.lines.length > 0),
    );
    const mainJoined = groups
        .filter((group) => group.lines.length === 1 && group.fixed !== true)
        .flatMap((group) => group.lines);

    const limitLine = (
        <CapsLine
            depthParam={depthParam}
            depth={depthParam === undefined ? undefined : form.params[depthParam.name]}
            limit={form.limit}
            onDepth={(depth) => {
                if (depthParam !== undefined) {
                    setParam(depthParam.name, depth);
                }
            }}
            onLimit={(limit) => {
                change({ limit });
            }}
        />
    );

    const test = (): void => {
        if (session === null || busy !== null || !ready) {
            return;
        }
        const { input, options, credential } = serverLoad(entry, form);
        setBusy("test");
        setFailure(null);
        session.data
            .previewSource(input, {
                maxNodes: 25,
                // Load's cap: what Test refuses, Load would too.
                ...(options.limits === undefined ? {} : { limits: options.limits }),
                ...(options.endpoint === undefined ? {} : { endpoint: options.endpoint }),
                ...(credential === undefined ? {} : { credential }),
            })
            .then(setPreview, (error: unknown) => {
                setPreview(null);
                setFailure(failureOf(error));
            })
            .finally(() => {
                setBusy(null);
            });
    };

    const load = async (): Promise<void> => {
        if (session === null || busy !== null || !ready) {
            return;
        }
        const { input, options, credential, endpoint } = serverLoad(entry, form);
        setBusy("load");
        setFailure(null);
        loading.current = new AbortController();
        try {
            // Remembered in memory, never in the file, so Load more, Refresh and Expand find it.
            if (credential !== undefined && element !== null && endpoint !== undefined) {
                await element.credentials.remember({ source: entry.id, endpoint }, credential);
            }
            const edited = session.data.sources().find((each) => each.key === editing);
            const address = input.config[descriptor.endpointParam ?? ""];
            if (
                edited === undefined &&
                descriptor.kind === "file-host" &&
                typeof address === "string" &&
                session.data.sources().length > 0
            ) {
                // A file at an address into a graph that holds data is a second file, as Paste
                // takes it: a copy of a loaded source replaces it, anything else opens the join screen.
                // ponytail: the form's CSV options and sign-in do not reach that read; pass them
                // once the join screen reads a network source.
                addSource({ workspace: store, session, element }, urlSource(address));
            } else if (edited === undefined) {
                await session.data.import(input, {
                    ...options,
                    signal: loading.current.signal,
                    ...(session.data.sources().length > 0 ? { mode: "merge" as const } : {}),
                });
            } else {
                // A read that changed is named as a new load from the form is; else the source keeps its name.
                const before = session.data.sourceSettings(edited.key);
                const same =
                    before !== undefined &&
                    JSON.stringify(before.config) === JSON.stringify(input.config) &&
                    (options.endpoint ?? before.endpoint) === before.endpoint;
                const { name: _name, ...unnamed } = input;
                await replaceWith(
                    store,
                    session,
                    edited.key,
                    same ? { source: unnamed, name: sourceName(edited) } : { source: input, name: input.name ?? "" },
                    {
                        ...options,
                        signal: loading.current.signal,
                    },
                );
            }
            onClose();
        } catch (error) {
            setFailure(failureOf(error));
        } finally {
            setBusy(null);
        }
    };

    return (
        <form // eslint-disable-line jsx-a11y/no-noninteractive-element-interactions -- the handler only marks an Escape the dropdown inside already used
            aria-label="Network data"
            onSubmit={(event) => {
                event.preventDefault();
                void load();
            }}
            onKeyDown={(event) => {
                // Escape in an open dropdown closes only the dropdown: the pop-over leaves a used
                // Escape alone, and compact-mantine's select (Figma-locked) does not mark its own (#6356).
                if (event.key === "Escape" && (event.target as HTMLElement).ariaExpanded === "true") {
                    event.preventDefault();
                }
            }}
        >
            <PanelLabelsProvider showLabels>
                <Stack gap={4}>
                    <FieldRow>
                        <PanelField
                            label="Kind"
                            kind="select"
                            disabled={editing !== null}
                            data={kinds.map((each) => ({ value: each.id, label: kindName(each) }))}
                            value={form.kind}
                            onChange={(id) => {
                                const next = kinds.find((each) => each.id === id);
                                if (next !== undefined) {
                                    setForm(freshForm(next));
                                    setOpenGroup(null);
                                    setPreview(null);
                                    setFailure(null);
                                }
                            }}
                        />
                    </FieldRow>
                    {addressParam === undefined ? null : paramLine(addressParam)}
                    {addressParam === undefined && !hasDefaultEndpoint ? endpointLine : null}
                    <StartLine
                        modes={modes}
                        value={form.params.mode}
                        onChange={(mode) => {
                            change({ params: withStart(entry, form, mode).params });
                        }}
                    />
                    {pairedLines(
                        mainParams,
                        (param) => paramLine(param),
                        (param) => textField(param, form.params[param.name], setParam),
                    )}
                    {mainJoined}
                    {limitLine}
                    <ActionRow
                        state={failure === null ? null : <CodeChip fact={failure} />}
                        stateTitle={failure === null ? undefined : codeWords(failure)}
                        busy={busy !== null}
                        actions={
                            <>
                                <MoreButton groups={menuGroups} open={openGroup} onOpen={setOpenGroup} />
                                {/* aria-disabled while busy, not disabled, so the pressed button keeps focus. */}
                                <Button
                                    size="xs"
                                    variant="default"
                                    disabled={!ready}
                                    aria-disabled={busy !== null}
                                    leftSection={busy === "test" ? <Loader size={10} /> : null}
                                    onClick={test}
                                >
                                    Test
                                </Button>
                                <Button
                                    size="xs"
                                    type="submit"
                                    disabled={!ready}
                                    aria-disabled={busy !== null}
                                    leftSection={busy === "load" ? <Loader size={10} color="white" /> : null}
                                >
                                    Load
                                </Button>
                            </>
                        }
                    />
                    {preview === null ? null : <PreviewRows preview={preview} />}
                </Stack>
            </PanelLabelsProvider>
            <GroupPanels groups={menuGroups} open={openGroup} onOpen={setOpenGroup} />
        </form>
    );
}

/**
 * A reopened project's loads that wait for the reader (spec section 3.2, requirement 27): one row
 * each, with Approve. Nothing fetches until the reader approves.
 * @returns the rows, or nothing when no load waits.
 */
function WaitingLoads(): React.JSX.Element | null {
    const { session } = useWorkspace();
    useSessionEvents(session, INSPECTOR_EVENTS);
    // on reload: fresh: notice: an Approve that failed; the load still waits and Approve tries again
    const [failed, setFailed] = useState<Readonly<Partial<Record<string, CodedFact>>>>({});
    const waiting = session?.data.pendingSourceLoads() ?? [];
    if (session === null || waiting.length === 0) {
        return null;
    }
    const names = new Map(serverKinds().map((each) => [each.id, kindName(each)]));
    return (
        <div // eslint-disable-line jsx-a11y/prefer-tag-over-role -- a <ul>/<li> would bring list styling and spacing the compact rows do not use; the role gives the same semantics
            role="list"
            aria-label="Waiting loads"
            className="sv-waiting"
        >
            {waiting.map((load) => {
                const host = load.endpoint !== null && URL.canParse(load.endpoint) ? new URL(load.endpoint).host : "";
                const name = `${names.get(load.source) ?? load.source} ${host}`.trim();
                const fact = failed[load.id];
                return (
                    <div // eslint-disable-line jsx-a11y/prefer-tag-over-role -- a <ul>/<li> would bring list styling and spacing the compact rows do not use; the role gives the same semantics
                        key={load.id}
                        role="listitem"
                        aria-label={name}
                        className="dp-source"
                    >
                        <span className="dp-source-icon">
                            <GLYPHS.server size={14} aria-hidden />
                        </span>
                        <span className="dp-source-name">{name}</span>
                        {fact === undefined ? null : <CodeChip fact={fact} />}
                        <Button
                            size="compact-xs"
                            variant="light"
                            onClick={() => {
                                session.data.runPendingSourceLoad(load.id).catch((error: unknown) => {
                                    setFailed((was) => ({ ...was, [load.id]: failureOf(error) }));
                                });
                            }}
                        >
                            Approve
                        </Button>
                    </div>
                );
            })}
        </div>
    );
}

/**
 * The server place in the left sidebar: the loads waiting for approval, and the anchor the
 * network data form opens beside, as a pop-over, while the dialog is `"server"`. Nothing until the
 * session is up.
 * @returns the place, or nothing.
 */
export function ServerPlace(): React.JSX.Element | null {
    const { store, session } = useWorkspace();
    const anchor = useRef<HTMLDivElement>(null);
    const opened = useWorkspaceState((state) => state.dialog === SERVER_DIALOG);
    const formKey = useWorkspaceState((state) => state.serverEdit ?? state.serverKind ?? "");
    const close = (): void => {
        if (store.get().dialog === SERVER_DIALOG) {
            store.set({ dialog: null });
        }
    };
    if (session === null) {
        return null;
    }
    return (
        <>
            <WaitingLoads />
            <div className="sv-anchor" ref={anchor} aria-hidden />
            {/* Opened from Sources "+", so there is no Popout.Trigger: the panel opens beside the
                sidebar, level with the Sources section. */}
            <PopoutManager>
                <Popout
                    opened={opened}
                    onOpenChange={(open) => {
                        if (!open) {
                            close();
                        }
                    }}
                >
                    <Popout.Panel
                        width={240}
                        header={{ variant: "title", title: "Network data" }}
                        closeLabel="Close Network data"
                        anchorX={anchor}
                        anchorY={anchor}
                        placement="right"
                        alignment="start"
                    >
                        <Popout.Content>{opened ? <ServerForm key={formKey} onClose={close} /> : null}</Popout.Content>
                    </Popout.Panel>
                </Popout>
            </PopoutManager>
        </>
    );
}
