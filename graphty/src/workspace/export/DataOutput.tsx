import { EntityChip, MenuCheckItem, ModalFooter } from "@graphty/compact-mantine";
import type { ExportLoss, PendingWorkProgress } from "@graphty/graphty-element";
import type { OptionDescriptor } from "@graphty/graphty-element/catalog";
import { type GraphSession, isGraphtyError, projectFileName } from "@graphty/graphty-element/session";
import { Alert, Box, Button, Group, Input, Menu, Select, Stack, Text } from "@mantine/core";
import React, { useEffect, useRef, useState } from "react";

import { allowlisted, count } from "../../lib/analytics";
import { sourceName } from "../data-place/words";
import { fileStylesOn } from "../features";
import { useAsyncValue } from "../inspector/hooks";
import { formatNumber } from "../inspector/words";
import { OptionsForm } from "../options/OptionsForm";
import { splitOptions } from "../options/splitOptions";
import { useSessionEvents, VISIBILITY_EVENTS } from "../sessionEvents";
import { useWorkspace, useWorkspaceState } from "../state/WorkspaceContext";
import {
    type DataChoices,
    dataExportOptions,
    type DataScope,
    failureWords,
    fileName,
    formatRows,
    previewOf,
    waitingWords,
    writesNoStyles,
} from "./choices";
import { GroupedSettings, type SettingsGroup } from "./GroupedSettings";
import { isStyleLoss, layersBackWords, listedStyleLosses, type LossRow, lossRows, lossSummary } from "./lossWords";

/** Why a file was not written: the export's refusals (its E_ losses) as rows, else a label from its error code. */
type Failure = readonly LossRow[] | string;

/**
 * Why a file was not written (graphty-element's messages are for developers).
 * @param error - what the export threw.
 * @param losses - the export's losses, when it got that far; its refusals (E_ codes) say why.
 * @returns the refusals' rows, or a label.
 */
function failureOf(error: unknown, losses: readonly ExportLoss[] = []): Failure {
    const refused = lossRows(losses.filter((loss) => loss.code.startsWith("E_")));
    if (refused.length > 0) {
        return refused;
    }
    // Worded by its code, as the image's failures are; an unknown code shows as itself.
    return isGraphtyError(error) && error.code === "E_UNSUPPORTED"
        ? "Format cannot hold this graph"
        : failureWords(error);
}

/**
 * A loss row's count: a node or edge chip for nodes or edges; a plain number for anything else,
 * unless the row's column chips already say how many.
 * @param props - Component props
 * @param props.row - the row.
 * @returns the count, or nothing.
 */
function LossCount({ row }: Readonly<{ row: LossRow }>): React.JSX.Element | null {
    if (row.count === null) {
        return null;
    }
    if (row.kind !== null) {
        return <EntityChip kind={row.kind}>{formatNumber(row.count)}</EntityChip>;
    }
    return row.columns.length > 0 ? null : (
        <Text size="xs" c="dimmed" span>
            {formatNumber(row.count)}
        </Text>
    );
}

/**
 * What a file cannot hold, one compact row per loss: what is lost, the columns it is about as
 * chips, and how many nodes or edges (as a node or edge chip).
 * @param props - Component props
 * @param props.rows - the rows.
 * @returns the list.
 */
function LossList({ rows }: Readonly<{ rows: readonly LossRow[] }>): React.JSX.Element {
    return (
        <ul className="ws-export-losses">
            {rows.map((row) => (
                <li key={`${row.what}|${String(row.kind)}`}>
                    <Text size="xs" span>
                        {row.what}
                    </Text>
                    {row.columns.length === 0 ? null : (
                        // The columns as plain words, never text pills (owner, 2026-11-07).
                        <Text size="xs" c="dimmed" span>
                            {row.columns.join(", ")}
                        </Text>
                    )}
                    <LossCount row={row} />
                </li>
            ))}
        </ul>
    );
}

/**
 * What a file loses, as one counted line with a Details disclosure that shows the rows (tier 4,
 * R14).
 * @param props - Component props
 * @param props.lead - the words before the line, such as "Lost in GEXF"; none when a title says it.
 * @param props.rows - the loss rows.
 * @returns the line and, when open, the rows.
 */
function LossSummary({ lead, rows }: Readonly<{ lead?: string; rows: readonly LossRow[] }>): React.JSX.Element {
    // on reload: fresh: pointer: the loss rows opened for a look
    const [open, setOpen] = useState(false);
    const line = lossSummary(rows);
    return (
        <>
            <Group gap={4} wrap="nowrap" align="baseline">
                <Text size="xs" span>
                    {lead === undefined ? line.charAt(0).toUpperCase() + line.slice(1) : `${lead}: ${line}`}
                </Text>
                <Button
                    size="xs"
                    variant="subtle"
                    aria-expanded={open}
                    onClick={() => {
                        setOpen(!open);
                    }}
                >
                    Details
                </Button>
            </Group>
            {open ? <LossList rows={rows} /> : null}
        </>
    );
}

/**
 * A catalog option name in sentence case, as every label in the app is ("Include Styles" reads
 * "Include styles"): each word after the first lower case, but a word with two capitals (an
 * acronym, "IDs").
 * @param name - the catalog's plain name.
 * @returns the label.
 */
function sentenceCase(name: string): string {
    return name
        .split(" ")
        .map((word, index) => (index === 0 || /[A-Z].*[A-Z]/.test(word) ? word : word.toLowerCase()))
        .join(" ");
}

/** The Format list's groups: the formats a spreadsheet opens, then every network file. */
const TABLE_FORMATS: ReadonlySet<string> = new Set(["csv"]);

/** Props for DataOutput. */
interface DataOutputProps {
    choices: DataChoices;
    onChange: (choices: DataChoices) => void;
    onCancel: () => void;
    /** Called when the format's settings popover opens or closes: the dialog leaves Escape to it. */
    onSettingsOpen?: (opened: boolean) => void;
    /** Closes the dialog with a notice, and lists the file under Recent. */
    onDone: (message: string, file?: string) => void;
}

/** One column a data export can write. */
interface ExportColumn {
    /** What `exportGraph`'s `columns` takes: the attribute's name or the result's path. */
    readonly name: string;
    /** Hidden with `data.setHidden`, so left out unless the reader adds it back. */
    readonly hidden: boolean;
}

/**
 * The columns a data export can write: the records' attributes, then each run's result.
 * @param session - the element's session.
 * @param kinds - the record kinds the file holds.
 * @returns the columns, without repeats.
 */
function exportColumns(session: GraphSession, kinds: readonly ("node" | "edge")[]): ExportColumn[] {
    const columns = new Map<string, ExportColumn>();
    for (const attribute of session.data.attributes()) {
        if (kinds.includes(attribute.kind) && attribute.origin !== "result" && !columns.has(attribute.name)) {
            columns.set(attribute.name, { name: attribute.name, hidden: attribute.hidden === true });
        }
    }
    for (const kind of kinds) {
        for (const column of session.data.resultColumns(kind)) {
            columns.set(column.path, { name: column.path, hidden: false });
        }
    }
    return [...columns.values()];
}

/** How many nodes and edges a scope covers. */
interface Rows {
    readonly nodes: number;
    readonly edges: number;
}

/** One scope the reader can pick, with how many nodes and edges it covers. */
interface ScopeOption {
    readonly value: DataScope;
    readonly name: string;
    readonly rows: Rows;
}

/**
 * The scopes on offer and their counts: All, Shown, Selection (when something is selected), each
 * kept set that holds a node or an edge and, with two or more sources loaded, each source.
 * @param session - the element's session.
 * @returns the options; All first.
 */
async function scopeOptions(session: GraphSession): Promise<ScopeOption[]> {
    const { nodeCount, edgeCount } = session.data.statistics({ scope: "all" });
    const loads = session.data.sources();
    const [shown, selected, bySource, ...sets] = await Promise.all([
        session.scope.count("visible"),
        session.scope.count("selection"),
        Promise.all(
            (loads.length > 1 ? loads : []).map(async (load) => ({
                load,
                count: await session.scope.count({
                    define: { kind: "rule", where: { kind: "source", sources: [load.key] }, reading: "clipped" },
                }),
            })),
        ),
        ...session.sets.list().map(async (set) => ({ set, count: await session.scope.count({ set: set.id }) })),
    ]);
    const holds = (rows: Rows): boolean => rows.nodes + rows.edges > 0;
    return [
        { value: "all", name: "All", rows: { nodes: nodeCount, edges: edgeCount } },
        { value: "shown", name: "Shown", rows: shown },
        ...(holds(selected) ? [{ value: "selection" as const, name: "Selection", rows: selected }] : []),
        ...sets
            .filter(({ count }) => holds(count))
            .map(({ set, count }) => ({ value: `set:${set.id}` as const, name: set.name, rows: count })),
        ...bySource.map(({ load, count }) => ({
            value: `source:${load.key}` as const,
            name: sourceName(load),
            rows: count,
        })),
    ];
}

/**
 * How many of a kind a scope writes, against the whole graph's: "18", or "17 of 18".
 * @param part - the scope's count.
 * @param whole - the whole graph's count.
 * @returns the words.
 */
function ofWhole(part: number, whole: number): string {
    return part === whole ? formatNumber(whole) : `${formatNumber(part)} of ${formatNumber(whole)}`;
}

/**
 * A scope's entry in the Scope list, counting the rows the file holds: the chosen table's (nodes or
 * edges), or nodes and edges for a network file.
 * @param option - the scope.
 * @param all - the whole graph's counts.
 * @param kinds - what the file holds.
 * @returns the label, "Shown 17 of 18" or "All 12 nodes, 14 edges".
 */
function scopeLabel(option: ScopeOption, all: Rows, kinds: readonly ("node" | "edge")[]): string {
    if (kinds.length === 1) {
        const kind = kinds[0] === "edge" ? "edges" : "nodes";
        return `${option.name} ${ofWhole(option.rows[kind], all[kind])}`;
    }
    return `${option.name} ${ofWhole(option.rows.nodes, all.nodes)} nodes, ${ofWhole(option.rows.edges, all.edges)} edges`;
}

/**
 * The part an export writes, for its file name: the part named in its options, or the graph.
 * @param part - the options' part.
 * @returns the part's name.
 */
function partName(part: unknown): string {
    return typeof part === "string" ? part : "graph";
}

/**
 * A writer option's words: the element's plain name and its choices' labels.
 * @param option - the option.
 * @returns the label and the choice words.
 */
function optionWords(option: OptionDescriptor): { label: string; choice: (value: string) => string } {
    return {
        label: sentenceCase(option.plainName),
        choice: (value) => option.values?.find((entry) => entry.value === value)?.label ?? value,
    };
}

/** One row of the Format list. */
type Row = ReturnType<typeof formatRows>[number];

/**
 * The file an export writes: the row's key options, a CSV's table (from its variant or its
 * options: what the file holds) and the file's name.
 * @param choices - the data choices.
 * @param row - the chosen format row.
 * @param project - the project's name.
 * @returns the key options, the table and the file name.
 */
function exportTarget(
    choices: DataChoices,
    row: Row | undefined,
    project: string,
): { keyed: Record<string, unknown>; table: string | undefined; name: string } {
    const keyed = row === undefined ? {} : dataExportOptions(row, { ...choices, columns: undefined });
    const table = typeof keyed.table === "string" ? keyed.table : undefined;
    const extension = row?.extensions[0]?.replace(/^\./, "") ?? choices.format;
    const name =
        choices.format === "graphty"
            ? projectFileName(project)
            : fileName(project, table ?? partName(keyed.part), extension);
    return { keyed, table, name };
}

/**
 * The columns an export can write, the ones chosen, and the list to write.
 * @param session - the element's session.
 * @param table - a CSV's table, when the file holds one.
 * @param choices - the data choices.
 * @returns the record kinds the file holds, the columns, the chosen names, and the names to write
 *     (undefined for every column).
 */
function columnsWritten(
    session: GraphSession | null,
    table: string | undefined,
    choices: DataChoices,
): {
    kinds: readonly ("node" | "edge")[];
    columns: ExportColumn[];
    chosen: readonly string[];
    written: readonly string[] | undefined;
} {
    let kinds: ("node" | "edge")[] = ["node", "edge"];
    if (table !== undefined) {
        kinds = table === "edges" ? ["edge"] : ["node"];
    }
    const columns = session === null ? [] : exportColumns(session, kinds);
    const chosen = choices.columns ?? columns.filter((column) => !column.hidden).map((column) => column.name);
    // Every column is written when none is left out, so the export keeps what this list cannot name.
    const written = chosen.length === columns.length ? undefined : chosen;
    return { kinds, columns, chosen, written };
}

/**
 * The row's options the reader can set: with no edges there is only the node table to write, so no
 * Table choice.
 * @param session - the element's session.
 * @param row - the chosen format row.
 * @returns the options.
 */
function writableOptions(session: GraphSession, row: Row): readonly OptionDescriptor[] {
    return session.data.statistics({ scope: "all" }).edgeCount === 0
        ? row.options.filter((option) => option.name !== "table")
        : row.options;
}

/**
 * How many records of each kind the file holds the scope writes, one chip per kind.
 * @param props - Component props
 * @param props.kinds - the record kinds the file holds.
 * @param props.rows - the scope's rows.
 * @param props.all - every row.
 * @returns the chips.
 */
function ScopeChips({
    kinds,
    rows,
    all,
}: Readonly<{ kinds: readonly ("node" | "edge")[]; rows: Rows; all: Rows }>): React.JSX.Element {
    return (
        <>
            {kinds.map((kind) => {
                const part = kind === "edge" ? "edges" : "nodes";
                return (
                    <span key={kind}>
                        <EntityChip kind={kind}>{formatNumber(rows[part])}</EntityChip>
                        {rows[part] === all[part] ? null : ` of ${formatNumber(all[part])}`}
                    </span>
                );
            })}
        </>
    );
}

/**
 * What the previewed file loses: a warning for what changes the data, a quiet line for what the
 * format never holds (the element's `expected` losses, such as positions in CSV).
 * @param props - Component props
 * @param props.formatName - the format's name.
 * @param props.warnings - the rows that change the data.
 * @param props.notes - the rows the format never holds.
 * @returns the warning and the line, each when it has rows.
 */
function PreviewLosses({
    formatName,
    warnings,
    notes,
}: Readonly<{ formatName: string; warnings: readonly LossRow[]; notes: readonly LossRow[] }>): React.JSX.Element {
    return (
        <>
            {warnings.length > 0 ? (
                <Alert color="yellow" role="note">
                    <LossSummary lead={`Lost in ${formatName}`} rows={warnings} />
                </Alert>
            ) : null}
            {notes.length > 0 ? (
                <Box component="output" c="dimmed" display="block">
                    <LossSummary lead={`Not in ${formatName}`} rows={notes} />
                </Box>
            ) : null}
        </>
    );
}

/**
 * Why the file was not written.
 * @param props - Component props
 * @param props.failure - the refusals' rows, or a label.
 * @returns the alert.
 */
function FailureAlert({ failure }: Readonly<{ failure: Failure }>): React.JSX.Element {
    return (
        <Alert color="red" title="Not written" role="alert">
            {typeof failure === "string" ? failure : <LossList rows={failure} />}
        </Alert>
    );
}

/** The writer options about ids and edge directions, in the format's settings' second group. */
const IDS_AND_DIRECTIONS = new Set(["sanitizeIds", "sanitizeKeys", "onMixedDirection"]);

/** The writer options that add the session's own data to the file, in the third group. */
const INCLUDED = new Set(["notes", "groupRanks", "styles"]);

/**
 * A format's rarer settings in the groups its "..." lists: the format's own (File), what to do
 * with ids and directions the format cannot hold, and what else to include. Empty groups go.
 * @param options - the advanced options, in catalog order.
 * @returns the groups.
 */
function settingsGroups(
    options: readonly OptionDescriptor[],
): { id: string; title: string; options: OptionDescriptor[] }[] {
    const of = (test: (name: string) => boolean): OptionDescriptor[] => options.filter((o) => test(o.name));
    return [
        { id: "file", title: "File", options: of((name) => !IDS_AND_DIRECTIONS.has(name) && !INCLUDED.has(name)) },
        { id: "ids", title: "Ids and directions", options: of((name) => IDS_AND_DIRECTIONS.has(name)) },
        { id: "include", title: "Include", options: of((name) => INCLUDED.has(name)) },
    ].filter((group) => group.options.length > 0);
}

/**
 * A field's row with a control at its end, as a Select's `inputContainer`.
 * @param trailing - the control, if any.
 * @returns what draws the row around the field.
 */
function withTrailing(trailing: React.ReactNode): (input: React.ReactNode) => React.JSX.Element {
    return (input) => (
        <Group gap={4} wrap="nowrap">
            <div style={{ flex: 1, minWidth: 0 }}>{input}</div>
            {trailing}
        </Group>
    );
}

/**
 * The Data output: one Format row per file type graphty-element writes (each format's export
 * variants, such as CSV's tables), the row's key options and the rest behind an Advanced fold, the
 * scope and the columns written, what the format cannot hold (the export's losses, as compact
 * rows), and a preview of the file's first lines. Every run's results are columns headed by their result path, so a readable run id
 * reads as a readable header.
 * @param props - Component props
 * @param props.choices - The data choices
 * @param props.onChange - Called with new choices
 * @param props.onCancel - Closes the dialog
 * @param props.onSettingsOpen - Called when the format's settings popover opens or closes
 * @param props.onDone - Closes the dialog with a notice
 * @returns The output's body and footer
 */
export function DataOutput({
    choices,
    onChange,
    onCancel,
    onSettingsOpen,
    onDone,
}: Readonly<DataOutputProps>): React.JSX.Element {
    const { element, session } = useWorkspace();
    const project = useWorkspaceState((state) => state.project?.name ?? "untitled");
    // on reload: fresh: derived: rebuilt from the chosen format and the graph
    const [preview, setPreview] = useState<{
        lines: string;
        /** What the format holds differently from the graph: shown as a warning. */
        warnings: readonly LossRow[];
        /** What the format never holds (the element's `expected` losses): shown as a quiet note. */
        notes: readonly LossRow[];
    } | null>(null);
    // on reload: fresh: notice: why the last preview or save failed
    const [failure, setFailure] = useState<Failure | null>(null);
    // on reload: fresh: in flight: a save under way
    const [busy, setBusy] = useState(false);
    // on reload: fresh: in flight: the graph work the preview or a save is waiting behind
    const [waiting, setWaiting] = useState<PendingWorkProgress | null>(null);
    /** The style losses of the export the reader asked to save, until they save anyway or choose again. */
    // on reload: fresh: in flight: a save waiting on the reader to save anyway or choose again
    const [styleLosses, setStyleLosses] = useState<readonly ExportLoss[] | null>(null);
    const formatField = useRef<HTMLInputElement>(null);

    const formats = session?.catalog.formats() ?? [];
    const rows = formatRows(formats);
    const format = formats.find((entry) => entry.id === choices.format);
    const rowId = choices.variant === undefined ? choices.format : `${choices.format}/${choices.variant}`;
    const row = rows.find((entry) => entry.id === rowId);
    const { keyed, table, name } = exportTarget(choices, row, project);
    const binary = format?.binary === true;
    const formatName = row?.plainName ?? format?.plainName ?? choices.format;
    // Writing styles into a file is the element's file styles experiment: off, nothing says styles.
    const styled = fileStylesOn(session);
    // The one hint where styles are lost; the project file (Graphty JSON) holds the whole project.
    const noStyles = styled && choices.format !== "graphty" && writesNoStyles(format);
    const formatItems = (table: boolean): { value: string; label: string }[] =>
        rows
            .filter((entry) => TABLE_FORMATS.has(entry.format) === table)
            .map((entry) => ({ value: entry.id, label: entry.plainName }));

    const { kinds, columns, chosen, written } = columnsWritten(session, table, choices);
    // Read again as the data changes: a dialog reopened by a reload opens before its data is in.
    const dataVersion = useSessionEvents(session, VISIBILITY_EVENTS, true);
    const scopes = useAsyncValue(
        () => (session === null ? null : scopeOptions(session)),
        session === null ? -1 : dataVersion,
    );
    const scope = scopes?.find((option) => option.value === choices.scope);
    const all = scopes?.[0]?.rows;
    const options = row === undefined ? {} : dataExportOptions(row, choices, written);
    const optionsKey = JSON.stringify(options);

    useEffect(() => {
        if (element === null) {
            return undefined;
        }
        let live = true;
        setPreview(null);
        setStyleLosses(null);
        let losses: readonly ExportLoss[] = [];
        // The options as a key, since they are a new object every render.
        const asked = JSON.parse(optionsKey) as Readonly<Record<string, unknown>>;
        const onProgress = (fact: PendingWorkProgress): void => {
            if (live) {
                setWaiting(fact);
            }
        };
        element
            .exportGraph(choices.format, { ...asked, onProgress, reuse: true })
            .then(async (result) => {
                ({ losses } = result);
                const lines = binary ? `${formatName}: no preview` : await previewOf(result);
                if (live) {
                    setPreview({
                        lines,
                        warnings: lossRows(result.losses.filter((loss) => !loss.expected)),
                        notes: lossRows(result.losses.filter((loss) => loss.expected)),
                    });
                    setFailure(null);
                }
            })
            .catch((error: unknown) => {
                if (live) {
                    setFailure(failureOf(error, losses));
                }
            });
        return () => {
            live = false;
        };
    }, [element, choices.format, optionsKey, binary, formatName]);

    /**
     * Writes the file and hands it over; first, unless the reader already said to save anyway,
     * stops at a warning when a format that keeps styles loses part of them.
     * @param anyway - the reader saw the warning and chose to save.
     */
    const save = async (anyway = false): Promise<void> => {
        if (element === null) {
            return;
        }
        setBusy(true);
        let losses: readonly ExportLoss[] = [];
        try {
            // The preview's export, when nothing has changed since it was made: the file is built once.
            const result = await element.exportGraph(choices.format, {
                ...options,
                onProgress: setWaiting,
                reuse: true,
            });
            ({ losses } = result);
            // A refusal (an E_ code) means the file cannot be written: say why, never offer "Save anyway".
            if (losses.some((loss) => loss.code.startsWith("E_"))) {
                setStyleLosses(null);
                setFailure(failureOf(undefined, losses));
                return;
            }
            // A format that writes no styles at all says so under Format ("No styles"), so its
            // export saves at once; only a format that keeps some styles and loses others stops.
            const lost = noStyles || !styled ? [] : result.losses.filter(isStyleLoss);
            if (!anyway && lost.length > 0) {
                setStyleLosses(lost);
                return;
            }
            setStyleLosses(null);
            await element.downloadGraph(result, { fileName: name });
            count("export_done", {
                kind: "graph",
                format: allowlisted(choices.format, new Set(formats.map((entry) => entry.id))),
                destination: "download",
            });
            onDone(`Exported ${name}`, name);
        } catch (error) {
            setFailure(failureOf(error, losses));
        } finally {
            setBusy(false);
        }
    };

    const { key, advanced } = splitOptions(row === undefined || session === null ? [] : writableOptions(session, row));
    const optionsOf = (shown: readonly OptionDescriptor[]): React.JSX.Element | null =>
        session === null ? null : (
            <OptionsForm
                session={session}
                options={shown}
                values={keyed}
                words={optionWords}
                onChange={(option, value) => {
                    onChange({ ...choices, values: { ...choices.values, [option]: value } });
                }}
            />
        );

    return (
        <>
            <div className="ws-export-main">
                <Text fw={550} size="md" role="heading" aria-level={3}>
                    Data
                </Text>
                <div className="ws-export-fields">
                    <Select
                        ref={formatField}
                        label="Format"
                        description={noStyles ? "No styles" : undefined}
                        // The hint under the box, so Format lines up with the field beside it.
                        inputWrapperOrder={["label", "input", "description", "error"]}
                        data={[
                            { group: "Tables", items: formatItems(true) },
                            { group: "Network files", items: formatItems(false) },
                        ]}
                        value={rowId}
                        allowDeselect={false}
                        // The format's rarer settings: the settings button at the end of its row.
                        inputContainer={withTrailing(
                            advanced.length === 0 ? null : (
                                <GroupedSettings
                                    key={row?.id}
                                    label="Format settings"
                                    groups={settingsGroups(advanced).map(
                                        ({ id, title, options: shown }): SettingsGroup => ({
                                            id,
                                            title,
                                            changed: shown.some((o) => keyed[o.name] !== undefined),
                                            content: <Stack gap={8}>{optionsOf(shown)}</Stack>,
                                        }),
                                    )}
                                    onOpenChange={onSettingsOpen}
                                />
                            ),
                        )}
                        onChange={(id) => {
                            const picked = rows.find((entry) => entry.id === id);
                            if (picked !== undefined) {
                                onChange({ ...choices, format: picked.format, variant: picked.variant });
                            }
                        }}
                    />
                    {optionsOf(key)}
                    <Select
                        label="Scope"
                        data={(scopes ?? []).map((option) => ({
                            value: option.value,
                            label: all === undefined ? option.name : scopeLabel(option, all, kinds),
                        }))}
                        value={scope === undefined ? null : choices.scope}
                        placeholder="--"
                        allowDeselect={false}
                        onChange={(value) => {
                            onChange({ ...choices, scope: (value ?? "all") as DataScope });
                        }}
                    />
                    <Input.Wrapper size="xs" label="Columns">
                        <Group gap={6} wrap="nowrap">
                            <Menu closeOnItemClick={false} position="bottom-start">
                                <Menu.Target>
                                    <Button size="xs" variant="default">
                                        {`${String(chosen.length)} of ${String(columns.length)}`}
                                    </Button>
                                </Menu.Target>
                                <Menu.Dropdown mah={280} style={{ overflow: "auto" }}>
                                    {columns.map((column) => (
                                        <MenuCheckItem
                                            key={column.name}
                                            checked={chosen.includes(column.name)}
                                            onClick={() => {
                                                onChange({
                                                    ...choices,
                                                    columns: chosen.includes(column.name)
                                                        ? chosen.filter((name) => name !== column.name)
                                                        : [...chosen, column.name],
                                                });
                                            }}
                                        >
                                            {column.name}
                                        </MenuCheckItem>
                                    ))}
                                </Menu.Dropdown>
                            </Menu>
                            {scope === undefined || all === undefined ? null : (
                                <ScopeChips kinds={kinds} rows={scope.rows} all={all} />
                            )}
                        </Group>
                    </Input.Wrapper>
                </div>
                {failure !== null ? <FailureAlert failure={failure} /> : null}
                {failure === null && styleLosses !== null ? (
                    <Alert color="orange" role="alertdialog" title={`Styles lost in ${formatName}`}>
                        <LossSummary rows={lossRows(listedStyleLosses(format, styleLosses))} />
                        <Text size="xs" c="dimmed">
                            {layersBackWords(format, styleLosses)}
                        </Text>
                        <Group gap="xs" mt="xs">
                            <Button size="xs" disabled={busy} onClick={() => void save(true)}>
                                Save anyway
                            </Button>
                            <Button
                                size="xs"
                                variant="default"
                                onClick={() => {
                                    setStyleLosses(null);
                                    formatField.current?.focus();
                                }}
                            >
                                Choose another format
                            </Button>
                        </Group>
                    </Alert>
                ) : null}
                {failure === null && styleLosses === null && preview !== null ? (
                    <PreviewLosses formatName={formatName} warnings={preview.warnings} notes={preview.notes} />
                ) : null}
                <pre
                    className="ws-export-text"
                    tabIndex={0} // eslint-disable-line jsx-a11y/no-noninteractive-tabindex -- a scrolling region must take focus so a keyboard can scroll it
                    aria-label="Preview of the exported data"
                >
                    {preview?.lines ?? waitingWords(waiting) ?? "Writing the preview..."}
                </pre>
            </div>
            <ModalFooter className="ws-export-footer">
                <Text component="span" size="sm" c="dimmed" className="ws-export-note">
                    {busy ? waitingWords(waiting) : null}
                </Text>
                <Button variant="default" onClick={onCancel}>
                    Cancel
                </Button>
                <Button disabled={busy || element === null} onClick={() => void save()}>
                    Export
                </Button>
            </ModalFooter>
        </>
    );
}
