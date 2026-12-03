/**
 * The version 2 save and open dialogs: Save as with its sections,
 * presets, copy or reference per source and file form; Open with its sections, runs, referenced
 * sources and binding; and the report either shows after. Every fact comes from graphty-element
 * (`project.describe`, `project.inspect`, the save and open reports); the words are the app's.
 */

import { FileSource, ModalFooter, SegmentedControl } from "@graphty/compact-mantine";
import {
    DOCUMENT_SECTIONS,
    type DocumentSection,
    type DocumentSectionFacts,
    type ProjectFileFacts,
    projectFileName,
    type ProjectFileSection,
    type ProjectOpenOptions,
    type ProjectSaveFacts,
    type ProjectSourceChoice,
    type SourceStorage,
} from "@graphty/graphty-element/session";
import { Alert, Button, Group, Input, Modal, MultiSelect, Select, Stack, Switch, Table, Text } from "@mantine/core";
import React, { useEffect, useRef, useState } from "react";

import { useSessionEvents } from "../sessionEvents";
import type { WorkspaceState, WorkspaceStore } from "../state/store";
import { useWorkspace, useWorkspaceState } from "../state/WorkspaceContext";
import type { saveProjectAsV2 } from "./actions";
import { type AdvancedGroup, AdvancedModal } from "./AdvancedModal";
import { NameField } from "./NameField";
import { OPEN_V2_DIALOG, openQuestion, REPORT_V2_DIALOG, shownReport } from "./saveV2";
import {
    aboutRows,
    type ColumnMap,
    columnNeedWords,
    heldWords,
    needRows,
    refreshFailedWords,
    refusedWords,
    type ReportLine,
    type SavePreset,
    savePresets,
    SECTION_LABELS,
    sectionSummary,
    sourceDetail,
} from "./saveV2Words";

const SECONDARY = "var(--cm-text-secondary)";

/** A preset's value in the Sections list, apart from the sections' own. */
const PRESET = "preset:";

/**
 * The sections, as one drop-down of many: each with what it holds, and for Save as the presets
 * first, a pick of one choosing its sections.
 * @param props - Component props
 * @param props.sections - the sections to list, with what graphty-element said each holds.
 * @param props.chosen - the sections chosen.
 * @param props.onChange - takes the new choice.
 * @param props.summary - a section's line, when not its plain summary.
 * @param props.presets - the presets listed first, if any.
 * @returns the field.
 */
function SectionsField({
    sections,
    chosen,
    onChange,
    summary = sectionSummary,
    presets = [],
}: Readonly<{
    sections: readonly DocumentSectionFacts[];
    chosen: readonly DocumentSection[];
    onChange: (next: DocumentSection[]) => void;
    summary?: (facts: DocumentSectionFacts) => string;
    presets?: readonly SavePreset[];
}>): React.JSX.Element {
    const sectionItems = sections.map((facts) => ({ value: facts.section, label: SECTION_LABELS[facts.section] }));
    const data =
        presets.length === 0
            ? sectionItems
            : [
                  {
                      group: "Presets",
                      items: presets.map(({ value, label }) => ({ value: `${PRESET}${value}`, label })),
                  },
                  { group: "Sections", items: sectionItems },
              ];
    return (
        <MultiSelect
            label="Sections"
            data={data}
            value={[...chosen]}
            renderOption={({ option }) => {
                const facts = sections.find((each) => each.section === option.value);
                return facts === undefined ? (
                    option.label
                ) : (
                    <Stack gap={0}>
                        <Group gap={6}>
                            {option.label}
                            {facts.held === undefined ? null : (
                                <Text span size="xs" c={SECONDARY}>
                                    Held
                                </Text>
                            )}
                        </Group>
                        <Text size="xs" c={SECONDARY}>
                            {summary(facts)}
                        </Text>
                    </Stack>
                );
            }}
            onChange={(next) => {
                const preset = presets.find((each) => next.includes(`${PRESET}${each.value}`));
                onChange(
                    preset === undefined
                        ? DOCUMENT_SECTIONS.filter((section) => next.includes(section))
                        : [...preset.sections],
                );
            }}
        />
    );
}

/** A held source's refresh from the report: running, done, or why it failed. */
type RefreshState = "running" | "done" | { readonly failed: string };

/**
 * A report: each thing a save or open left out, kept or changed, and why; a held source's line has
 * a Refresh button when the report is given one.
 * @param props - Component props
 * @param props.lines - the report's lines.
 * @param props.onRefresh - refreshes a held source by its record id; its line shows the outcome.
 * @returns the table.
 */
export function ReportTable({
    lines,
    onRefresh,
}: Readonly<{
    lines: readonly ReportLine[];
    onRefresh?: (source: string) => Promise<string | null>;
}>): React.JSX.Element {
    // Each refreshed source: running, done, or why it failed.
    // on reload: fresh: in flight: refreshes under way in a report, which a reload does not reopen
    const [refreshed, setRefreshed] = useState<ReadonlyMap<string, RefreshState>>(new Map());
    const refreshes = onRefresh !== undefined && lines.some((line) => line.refresh !== undefined);
    const refresh = (source: string): void => {
        setRefreshed((now) => new Map(now).set(source, "running"));
        void onRefresh?.(source).then((failed) => {
            setRefreshed((now) => new Map(now).set(source, failed === null ? "done" : { failed }));
        });
    };
    return (
        <Table fz="sm" verticalSpacing={4}>
            <Table.Thead>
                <Table.Tr>
                    <Table.Th>Item</Table.Th>
                    <Table.Th>Result</Table.Th>
                    <Table.Th>Why</Table.Th>
                    {refreshes ? <Table.Th aria-label="Actions" /> : null}
                </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
                {lines.map((line) => {
                    const state = line.refresh === undefined ? undefined : refreshed.get(line.refresh);
                    const done = state === "done";
                    const failed = typeof state === "object" ? state.failed : undefined;
                    return (
                        <Table.Tr key={`${line.item}\n${line.outcome}\n${line.reason}`}>
                            <Table.Td>{line.item}</Table.Td>
                            <Table.Td>{done ? "Refreshed" : line.outcome}</Table.Td>
                            <Table.Td c={SECONDARY}>{done ? "" : (failed ?? line.reason)}</Table.Td>
                            {refreshes ? (
                                <Table.Td>
                                    {line.refresh === undefined || done ? null : (
                                        <Button
                                            size="xs"
                                            variant="default"
                                            aria-label={`Refresh ${line.item}`}
                                            loading={state === "running"}
                                            onClick={() => {
                                                refresh(line.refresh as string);
                                            }}
                                        >
                                            Refresh
                                        </Button>
                                    )}
                                </Table.Td>
                            ) : null}
                        </Table.Tr>
                    );
                })}
            </Table.Tbody>
        </Table>
    );
}

/**
 * The file's form: a full file, or a section file, which only one section can be.
 * @param props - Component props
 * @param props.sectionFile - whether a section file is chosen.
 * @param props.oneSection - whether exactly one section is chosen.
 * @param props.onChange - takes the new form.
 * @returns the control.
 */
export function FileForm({
    sectionFile,
    oneSection,
    onChange,
}: Readonly<{
    sectionFile: boolean;
    oneSection: boolean;
    onChange: (form: "full" | "section") => void;
}>): React.JSX.Element {
    return (
        <Input.Wrapper label="File">
            <SegmentedControl
                value={sectionFile ? "section" : "full"}
                data={[
                    { value: "full", label: "Full file" },
                    { value: "section", label: "Section file", disabled: !oneSection },
                ]}
                onChange={(value) => {
                    onChange(value === "section" ? "section" : "full");
                }}
            />
        </Input.Wrapper>
    );
}

/** How every source is kept: one choice, with "..." for each source's own. */
type Keep = "copy" | "reference";

/**
 * Copy or Reference, as grouped buttons named by the label around them.
 * @param props - Component props
 * @param props.value - the choice now.
 * @param props.referable - whether Reference can be chosen.
 * @param props.onChange - takes how the source is kept.
 * @returns the control.
 */
function KeepChoice({
    value,
    referable,
    onChange,
}: Readonly<{ value: Keep; referable: boolean; onChange: (kept: SourceStorage) => void }>): React.JSX.Element {
    return (
        <SegmentedControl
            value={value}
            data={[
                { value: "copy", label: "Copy" },
                { value: "reference", label: "Reference", disabled: !referable },
            ]}
            onChange={(next) => {
                onChange(next === "reference" ? "referenced" : "embedded");
            }}
        />
    );
}

/** What the sources' controls are given. */
type SourcesProps = Readonly<{
    /** What graphty-element said of each source. */
    sources: readonly ProjectSourceChoice[];
    /** Each source's choice, by record id. */
    storage: Readonly<Record<string, SourceStorage>>;
    /** Takes the new choices. */
    onChange: (next: Record<string, SourceStorage>) => void;
}>;

/**
 * The sources' copy or reference choice, one for all; a source graphty-element says cannot be
 * referenced stays a copy, and a lone source says why.
 * @param props - Component props
 * @param props.sources - what graphty-element said of each source.
 * @param props.storage - each source's choice, by record id.
 * @param props.onChange - takes the new choices.
 * @returns the control.
 */
function SourcesChoice({ sources, storage, onChange }: SourcesProps): React.JSX.Element {
    const referable = sources.filter((source) => source.referable);
    const all: Keep =
        referable.length > 0 && referable.every((source) => storage[source.id] === "referenced") ? "reference" : "copy";
    // One source has no "..." of its own: why it cannot be referenced is said here.
    const only = sources.length === 1 ? sources[0] : undefined;
    return (
        <Input.Wrapper label="Sources" description={only === undefined ? undefined : refusedWords(only)}>
            <KeepChoice
                value={all}
                referable={referable.length > 0}
                onChange={(kept) => {
                    onChange({ ...storage, ...Object.fromEntries(referable.map((source) => [source.id, kept])) });
                }}
            />
        </Input.Wrapper>
    );
}

/**
 * Each source's own copy or reference choice, one line each, its name the label above: the
 * pop-over beside Save as. A source graphty-element says cannot be referenced says why.
 * @param props - Component props
 * @param props.sources - what graphty-element said of each source.
 * @param props.storage - each source's choice, by record id.
 * @param props.onChange - takes the new choices.
 * @returns the lines.
 */
function EachSource({ sources, storage, onChange }: SourcesProps): React.JSX.Element {
    return (
        <Stack gap="sm">
            {sources.map((source) => {
                const refused = refusedWords(source);
                return (
                    <Input.Wrapper
                        key={source.id}
                        label={source.kind === "reader" ? "Your changes" : source.name}
                        description={
                            refused === undefined ? sourceDetail(source) : `${sourceDetail(source)} . ${refused}`
                        }
                    >
                        <KeepChoice
                            value={storage[source.id] === "referenced" ? "reference" : "copy"}
                            referable={source.referable}
                            onChange={(kept) => {
                                onChange({ ...storage, [source.id]: kept });
                            }}
                        />
                    </Input.Wrapper>
                );
            })}
        </Stack>
    );
}

/**
 * The sources Save as asks about: only when the data is saved.
 * @param facts - what graphty-element said a save would write, or null before it answers.
 * @param chosen - the sections chosen.
 * @returns the sources.
 */
function savedSources(
    facts: ProjectSaveFacts | null,
    chosen: readonly DocumentSection[],
): readonly ProjectSourceChoice[] {
    return facts !== null && chosen.includes("data") ? facts.sources : [];
}

/**
 * Save as's "..." group: each source's own choice, offered once there are two or more sources.
 * @param sources - what graphty-element said of each source.
 * @param storage - each source's choice, by record id.
 * @param onChange - takes the new choices.
 * @returns the group, or none.
 */
function eachSourceGroup(
    sources: readonly ProjectSourceChoice[],
    storage: Readonly<Record<string, SourceStorage>>,
    onChange: (next: Record<string, SourceStorage>) => void,
): AdvancedGroup[] {
    if (sources.length < 2) {
        return [];
    }
    return [{ label: "Each source", content: <EachSource sources={sources} storage={storage} onChange={onChange} /> }];
}

/**
 * Each source's choice as graphty-element keeps it when not told, the reader's own changes left out.
 * @param facts - what graphty-element said a save would write.
 * @returns the choices, by record id.
 */
function storageOf(facts: ProjectSaveFacts): Record<string, SourceStorage> {
    return Object.fromEntries(
        facts.sources.filter((source) => source.kind !== "reader").map((source) => [source.id, source.storage]),
    );
}

/**
 * Closes Save as and says why when graphty-element could not tell what a save would write.
 * @param store - the workspace store.
 */
function cannotDescribe(store: WorkspaceStore): void {
    store.set({
        dialog: null,
        notice: { message: "This project cannot be saved as a version 2 file.", error: true },
    });
}

/** The events after which Save as asks graphty-element again what a save would write. */
const PROJECT_EVENTS = ["project:changed"] as const;

/** What the workspace hands the lazily loaded dialogs, so they import nothing of actions.ts. */
export interface SaveFilesV2DialogsProps {
    /** The dialog id Save as opens. */
    readonly saveAsDialog: string;
    /** Saves as the reader chose. */
    readonly save: typeof saveProjectAsV2;
}

/**
 * Save as... (`#/project-menu/save-as`): the name, the sections (a preset per use case first) with
 * what each holds, copy or reference for the sources (each source's own behind "..."), and the
 * file's form. The
 * whole project is kept in this browser, as Save as keeps it; anything else downloads as a copy.
 * @param props - the dialog id and the save.
 * @param props.saveAsDialog - the dialog id Save as opens.
 * @param props.save - saves as the reader chose.
 * @returns the dialog.
 */
function SaveAsV2Dialog({ saveAsDialog, save: saveAs }: SaveFilesV2DialogsProps): React.JSX.Element {
    const workspace = useWorkspace();
    const { session } = workspace;
    const opened = useWorkspaceState((state) => state.dialog === saveAsDialog);
    const current = useWorkspaceState((state) => state.project?.name ?? "");
    // What the reader chose is kept in the workspace's saveAsDraft as it changes, and read back
    // as the dialog opens, so a reload reopens Save as on it.
    // on reload: fresh: derived: read from the kept saveAsDraft as the dialog opens
    const [name, setName] = useState(current);
    // on reload: fresh: read: read again from graphty-element as the dialog opens
    const [facts, setFacts] = useState<ProjectSaveFacts | null>(null);
    // on reload: fresh: derived: read from the kept saveAsDraft as the dialog opens
    const [chosen, setChosen] = useState<DocumentSection[]>([...DOCUMENT_SECTIONS]);
    // on reload: fresh: derived: graphty-element's default for each source, under the kept saveAsDraft's
    const [storage, setStorage] = useState<Record<string, SourceStorage>>({});
    // on reload: fresh: derived: read from the kept saveAsDraft as the dialog opens
    const [form, setForm] = useState<"full" | "section">("full");
    // on reload: fresh: in flight: a save under way
    const [saving, setSaving] = useState(false);
    // Whether the reader asked to save (Save or Enter) before graphty-element answered: the save
    // then runs once it does, and Save shows it is waiting.
    // on reload: fresh: in flight: a save asked for before graphty-element answered
    const [pending, setPending] = useState(false);
    // Whether the save chosen is the project or a copy, as graphty-element says, and for which
    // choice: a verdict for an earlier choice is no verdict, so Save waits for the current one.
    // on reload: fresh: read: asked of graphty-element again for the choice now
    const [verdict, setVerdict] = useState<{
        readonly chosen: readonly DocumentSection[];
        readonly form: "full" | "section";
        readonly project: boolean;
    } | null>(null);
    // Whether another dialog took the slot during a save: the save then leaves the slot to it.
    const left = useRef(false);
    const stillHere = (): boolean => !left.current;

    useEffect(() => {
        if (!opened || session === null) {
            left.current = true;
            return;
        }
        const kept = workspace.store.get().saveAsDraft;
        setName(kept?.name ?? workspace.store.get().project?.name ?? "");
        setChosen([...(kept?.chosen ?? DOCUMENT_SECTIONS)]);
        setForm(kept?.form ?? "full");
        setFacts(null);
        setPending(false);
    }, [opened, session, workspace.store]);

    // Asked again as the project changes: a reload reopens the dialog before its work is back in.
    const changes = useSessionEvents(opened ? session : null, PROJECT_EVENTS, true);
    useEffect(() => {
        if (!opened || session === null) {
            return undefined;
        }
        let live = true;
        session.project.describe().then(
            (described) => {
                if (live) {
                    setFacts(described);
                    setStorage({ ...storageOf(described), ...workspace.store.get().saveAsDraft?.storage });
                }
            },
            () => {
                if (live) {
                    cannotDescribe(workspace.store);
                }
            },
        );
        return () => {
            live = false;
        };
    }, [opened, session, workspace.store, changes]);

    const presets = savePresets(DOCUMENT_SECTIONS);
    const one = chosen.length === 1 ? chosen[0] : null;
    const sectionFile = one !== null && form === "section";
    const fileForm = sectionFile ? "section" : "full";

    useEffect(() => {
        if (!opened || session === null || chosen.length === 0) {
            return undefined;
        }
        let live = true;
        session.project.describe({ sections: chosen, form: fileForm }).then(
            (described) => {
                if (live) {
                    setVerdict({ chosen, form: fileForm, project: described.project });
                }
            },
            // Never swallowed: without a verdict Save would wait forever and say nothing.
            () => {
                if (live) {
                    cannotDescribe(workspace.store);
                }
            },
        );
        return () => {
            live = false;
        };
    }, [opened, session, chosen, fileForm, workspace.store]);

    const whole = verdict?.chosen === chosen && verdict.form === fileForm ? verdict.project : null;
    const trimmed = name.trim();
    const close = (): void => {
        workspace.store.set({ dialog: null, saveAsDraft: null });
    };
    // Each change is kept as the reader makes it, so a reload reopens Save as on it.
    const keep = (next: Partial<NonNullable<WorkspaceState["saveAsDraft"]>>): void => {
        workspace.store.set({ saveAsDraft: { name, chosen, form, storage, ...next } });
    };
    const blocked = trimmed === "" || chosen.length === 0;
    const sources = savedSources(facts, chosen);
    const writeStorage = (next: Record<string, SourceStorage>): void => {
        setStorage(next);
        keep({ storage: next });
    };
    const ready = facts !== null && whole !== null;
    const save = async (): Promise<void> => {
        if (blocked || saving) {
            return;
        }
        if (facts === null || whole === null) {
            setPending(true);
            return;
        }
        setPending(false);
        setSaving(true);
        left.current = false;
        try {
            await saveAs(workspace, trimmed, { sections: chosen, form: fileForm, embed: storage }, whole);
            // A function call, since the narrowing from the reset above does not see the await.
            if (stillHere()) {
                close();
            }
        } finally {
            setSaving(false);
        }
    };

    // An early Save or Enter saves once graphty-element answers.
    useEffect(() => {
        if (pending && ready) {
            void save();
        }
    });

    return (
        <AdvancedModal
            opened={opened}
            onClose={close}
            title={`Save ${current} as`}
            size="lg"
            centered={false}
            advancedLabel="Each source"
            advanced={eachSourceGroup(sources, storage, writeStorage)}
        >
            <form
                onSubmit={(event) => {
                    event.preventDefault();
                    void save();
                }}
            >
                <Stack gap="sm">
                    <NameField
                        value={name}
                        onChange={(next) => {
                            setName(next);
                            keep({ name: next });
                        }}
                    />
                    {facts === null ? null : (
                        <SectionsField
                            sections={facts.sections}
                            presets={presets}
                            chosen={chosen}
                            onChange={(next) => {
                                setChosen(next);
                                keep({ chosen: next });
                            }}
                            summary={(section) =>
                                facts.sections.find((each) => each.section === section.section)?.saved === false
                                    ? `${sectionSummary(section)} . off by default`
                                    : sectionSummary(section)
                            }
                        />
                    )}
                    {sources.length > 0 ? (
                        <SourcesChoice sources={sources} storage={storage} onChange={writeStorage} />
                    ) : null}
                    <FileForm
                        sectionFile={sectionFile}
                        oneSection={one !== null}
                        onChange={(next) => {
                            setForm(next);
                            keep({ form: next });
                        }}
                    />
                    {whole === false ? (
                        <Text size="sm" ff="monospace" c={SECONDARY}>
                            {projectFileName(trimmed, sectionFile ? { section: one } : {})}
                        </Text>
                    ) : null}
                </Stack>
                <ModalFooter mt="md">
                    <Button variant="default" onClick={close}>
                        Cancel
                    </Button>
                    <Button
                        type="submit"
                        // Enabled while graphty-element is still answering, so an early Enter is
                        // kept (a form with a disabled default button drops it); it then waits.
                        disabled={blocked}
                        loading={saving || (pending && !blocked)}
                    >
                        {whole === false ? "Save copy" : "Save"}
                    </Button>
                </ModalFooter>
            </form>
        </AdvancedModal>
    );
}

/**
 * One run in the Open dialog: rerun (the default) or restore its saved results; a run that cannot
 * be replayed exactly only restores.
 * @param props - Component props
 * @param props.name - the run's name.
 * @param props.replayable - whether it can be replayed.
 * @param props.restorable - whether its saved results load.
 * @param props.rerun - whether it reruns now.
 * @param props.onChange - takes the reader's choice.
 * @returns the row.
 */
function RunRow({
    name,
    replayable,
    restorable,
    rerun,
    onChange,
}: Readonly<{
    name: string;
    replayable: boolean;
    restorable: boolean;
    rerun: boolean;
    onChange: (rerun: boolean) => void;
}>): React.JSX.Element {
    if (!replayable) {
        return (
            <Input.Wrapper label={name} labelElement="div">
                <Text size="sm" c={SECONDARY}>
                    {restorable ? "Restores saved results" : "Not run: no saved results"}
                </Text>
            </Input.Wrapper>
        );
    }
    return (
        <Input.Wrapper label={name}>
            <SegmentedControl
                value={rerun || !restorable ? "rerun" : "restore"}
                data={[
                    { value: "rerun", label: "Rerun" },
                    { value: "restore", label: "Restore", disabled: !restorable },
                ]}
                onChange={(value) => {
                    onChange(value === "rerun");
                }}
            />
        </Input.Wrapper>
    );
}

/**
 * A referenced source in the Open dialog, its name the label above: where it is read from, and
 * the file picker for a local file.
 * @param props - Component props
 * @param props.name - its name.
 * @param props.where - its address or path.
 * @param props.picked - the file the reader picked for it, if any.
 * @param props.onPick - takes the picked file; absent for a source read from the web.
 * @returns the line.
 */
function ReferencedRow({
    name,
    where,
    picked,
    onPick,
}: Readonly<{ name: string; where: string; picked?: File; onPick?: (file: File) => void }>): React.JSX.Element {
    return (
        <Input.Wrapper label={name} labelElement="div" description={picked?.name ?? where}>
            {onPick === undefined ? null : (
                <FileSource
                    variant="button"
                    label="Locate..."
                    onFiles={(files) => {
                        const file = files.at(0);
                        if (file !== undefined) {
                            onPick(file);
                        }
                    }}
                />
            )}
        </Input.Wrapper>
    );
}

/**
 * The facts a section file gives of itself, as rows of a label and a value.
 * @param props - Component props
 * @param props.rows - the rows.
 * @returns the table.
 */
function AboutTable({ rows }: Readonly<{ rows: readonly [string, string][] }>): React.JSX.Element {
    return (
        <Table fz="sm" verticalSpacing={2} withRowBorders={false}>
            <Table.Tbody>
                {rows.map(([label, value]) => (
                    <Table.Tr key={label}>
                        <Table.Td c={SECONDARY} w={110}>
                            {label}
                        </Table.Td>
                        <Table.Td>{value}</Table.Td>
                    </Table.Tr>
                ))}
            </Table.Tbody>
        </Table>
    );
}

/**
 * What a section file needs from the open data, and whether the open data has it.
 * @param props - Component props
 * @param props.facts - what graphty-element read of the section.
 * @param props.columns - the reader's column mapping.
 * @returns the table, or nothing when it needs nothing.
 */
function NeedsTable({
    facts,
    columns,
}: Readonly<{ facts: ProjectFileSection; columns: ColumnMap }>): React.JSX.Element | null {
    const rows = needRows(facts, columns);
    if (rows.length === 0) {
        return null;
    }
    return (
        <Table fz="sm" verticalSpacing={4}>
            <Table.Thead>
                <Table.Tr>
                    <Table.Th>Needs</Table.Th>
                    <Table.Th>Open data</Table.Th>
                    <Table.Th>State</Table.Th>
                </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
                {rows.map((row) => (
                    <Table.Tr key={row.need}>
                        <Table.Td>{row.need}</Table.Td>
                        <Table.Td>{row.found}</Table.Td>
                        <Table.Td c={SECONDARY}>{row.state}</Table.Td>
                    </Table.Tr>
                ))}
            </Table.Tbody>
        </Table>
    );
}

/**
 * The column mapping step: each column a section file names, paired with one of the open data's
 * columns in the same table. A column left unpaired is read as the file names it.
 * @param props - Component props
 * @param props.facts - what graphty-element read of the section, before any mapping.
 * @param props.columns - the mapping so far.
 * @param props.onChange - takes the new mapping.
 * @returns the table.
 */
function ColumnMapping({
    facts,
    columns,
    onChange,
}: Readonly<{
    facts: ProjectFileSection;
    columns: ColumnMap;
    onChange: (next: ColumnMap) => void;
}>): React.JSX.Element {
    const { session } = useWorkspace();
    const attributes = (session?.data.attributes() ?? []).filter((attribute) => attribute.origin !== "result");
    const needs = facts.needs.filter((need) => need.kind === "column");
    return (
        <Table fz="sm" verticalSpacing={4}>
            <Table.Thead>
                <Table.Tr>
                    <Table.Th>Expected</Table.Th>
                    <Table.Th>Needs</Table.Th>
                    <Table.Th>Open data</Table.Th>
                </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
                {needs.map((need) => {
                    const table = need.table ?? "node";
                    const names = [
                        ...new Set(attributes.filter((each) => each.kind === table).map((each) => each.name)),
                    ];
                    const value = columns[table]?.[need.name] ?? (need.found === true ? need.name : null);
                    return (
                        <Table.Tr key={`${table}:${need.name}`}>
                            <Table.Td>{need.name}</Table.Td>
                            <Table.Td c={SECONDARY}>{columnNeedWords(need.schema)}</Table.Td>
                            <Table.Td>
                                <Select
                                    size="xs"
                                    aria-label={`Open column for ${need.name}`}
                                    placeholder="Unpaired"
                                    clearable
                                    data={names}
                                    value={value}
                                    onChange={(picked) => {
                                        const { [need.name]: _was, ...rest } = columns[table] ?? {};
                                        const paired =
                                            picked === null || picked === need.name
                                                ? rest
                                                : { ...rest, [need.name]: picked };
                                        onChange({ ...columns, [table]: paired });
                                    }}
                                />
                            </Table.Td>
                        </Table.Tr>
                    );
                })}
            </Table.Tbody>
        </Table>
    );
}

/**
 * The column mapping as an open option: only the tables that pair anything.
 * @param columns - the mapping.
 * @returns the option, or undefined when nothing is paired.
 */
function columnsOption(columns: ColumnMap): ColumnMap | undefined {
    const tables = Object.entries(columns).filter(([, renames]) => Object.keys(renames).length > 0);
    return tables.length === 0 ? undefined : Object.fromEntries(tables);
}

/**
 * Adding a section file other than data to the project: what it is, what it adds and needs from the
 * open data, and its column mapping step.
 * @param props - Component props
 * @param props.opened - whether the dialog shows.
 * @param props.fileName - the file's name.
 * @param props.adds - what graphty-element read of the section, before any mapping.
 * @param props.mapped - the same, with the mapping so far.
 * @param props.columns - the mapping so far.
 * @param props.onColumns - takes the new mapping.
 * @param props.bindChoice - the bind-by-key choice, if any.
 * @param props.applyChoice - the section's own choice: apply a recipe, or replace the style.
 * @param props.onCancel - cancels the open.
 * @param props.onAdd - adds the section.
 * @returns the dialog.
 */
function AddSectionDialog({
    opened,
    fileName,
    adds,
    mapped,
    columns,
    onColumns,
    bindChoice,
    applyChoice,
    onCancel,
    onAdd,
}: Readonly<{
    opened: boolean;
    fileName: string;
    adds: ProjectFileSection;
    mapped: ProjectFileSection;
    columns: ColumnMap;
    onColumns: (next: ColumnMap) => void;
    bindChoice: React.ReactNode;
    applyChoice: React.ReactNode;
    onCancel: () => void;
    onAdd: () => void;
}>): React.JSX.Element {
    // on reload: fresh: in flight: the open asked about, which a reload ends (its dialog is not reopened)
    const [mapping, setMapping] = useState(false);
    const label = SECTION_LABELS[adds.section];
    const addButton = (
        <Button data-autofocus disabled={adds.held !== undefined} onClick={onAdd}>
            {`Add ${label.toLowerCase()}`}
        </Button>
    );
    if (mapping) {
        return (
            <Modal opened={opened} onClose={onCancel} title={`Map ${fileName}`} size="lg">
                <ColumnMapping facts={adds} columns={columns} onChange={onColumns} />
                <ModalFooter mt="md">
                    <Button
                        variant="default"
                        onClick={() => {
                            setMapping(false);
                        }}
                    >
                        Back
                    </Button>
                    {addButton}
                </ModalFooter>
            </Modal>
        );
    }
    return (
        <Modal opened={opened} onClose={onCancel} title={`Add ${fileName}`} size="lg">
            <Stack gap="sm">
                {adds.held === undefined ? null : (
                    <Alert color="yellow" title={`${label}: ${heldWords(adds.held.reason, adds.held.version)}`} />
                )}
                <AboutTable rows={aboutRows(adds)} />
                <NeedsTable facts={mapped} columns={columns} />
                {applyChoice}
                {bindChoice}
            </Stack>
            <ModalFooter mt="md">
                <Button variant="default" onClick={onCancel}>
                    Cancel
                </Button>
                {adds.needs.some((need) => need.kind === "column") ? (
                    <Button
                        variant="default"
                        onClick={() => {
                            setMapping(true);
                        }}
                    >
                        Map columns
                    </Button>
                ) : null}
                {addButton}
            </ModalFooter>
        </Modal>
    );
}

/**
 * The open's style mode: a style file replaces the open project's style rows, or is added beside
 * them; any other file names none.
 * @param addsStyle - whether the file is a style file added to the project.
 * @param replace - whether the reader left Replace on.
 * @returns the option.
 */
function styleModeOption(addsStyle: boolean, replace: boolean): Pick<ProjectOpenOptions, "styleMode"> {
    if (!addsStyle) {
        return {};
    }
    return { styleMode: replace ? "replace" : "add" };
}

/**
 * A style file opened onto other data takes the place of its style, so the style applies as
 * saved; the reader can add it to the open style instead.
 * @param props - the props.
 * @param props.checked - whether it replaces.
 * @param props.onChange - takes the reader's choice.
 * @returns the switch.
 */
function ReplaceStyleChoice({
    checked,
    onChange,
}: Readonly<{ checked: boolean; onChange: (checked: boolean) => void }>): React.JSX.Element {
    return (
        <Switch
            label="Replace this graph's style"
            checked={checked}
            onChange={(event) => {
                onChange(event.currentTarget.checked);
            }}
        />
    );
}

/**
 * The sections an open would load by default: every one the file holds that is not held.
 * @param facts - what graphty-element read of the file.
 * @returns the sections.
 */
function loadable(facts: ProjectFileFacts | undefined): DocumentSection[] {
    return (facts?.sections ?? []).filter((section) => section.held === undefined).map((section) => section.section);
}

/**
 * Open: a version 2 file is asked about before it opens -- a warning per
 * held section, the sections to load, each run rerun or restored, its referenced sources (fetching
 * one is the reader's click) and whether sections written on other data bind by key. A section
 * file other than data is added to the project, so it shows what it is, what it adds and what it
 * needs from the open data.
 * @returns the dialog.
 */
function OpenV2Dialog(): React.JSX.Element {
    const { store, session } = useWorkspace();
    const opened = useWorkspaceState((state) => state.dialog === OPEN_V2_DIALOG);
    const question = opened ? openQuestion(store) : undefined;
    const facts = question?.facts;
    // The Open dialog asks about a file being opened, which a reload ends: it is not reopened.
    // on reload: fresh: in flight: the open asked about, which a reload ends
    const [chosen, setChosen] = useState<DocumentSection[]>([]);
    // on reload: fresh: in flight: the open asked about, which a reload ends
    const [restore, setRestore] = useState<ReadonlySet<string>>(new Set());
    // on reload: fresh: in flight: the open asked about, which a reload ends
    const [fetch, setFetch] = useState(false);
    // on reload: fresh: in flight: the open asked about, which a reload ends
    const [bind, setBind] = useState(false);
    // Whether a recipe the file holds runs on the open data, or is only kept for the next save.
    // on reload: fresh: in flight: the open asked about, which a reload ends
    const [apply, setApply] = useState(false);
    // Whether a style file takes the place of the open project's style, or is added to it.
    // on reload: fresh: in flight: the open asked about, which a reload ends
    const [replaceStyle, setReplaceStyle] = useState(true);
    // on reload: fresh: in flight: the open asked about, which a reload ends
    const [files, setFiles] = useState<Record<string, File>>({});
    // The column mapping of a section file added to the project.
    // on reload: fresh: in flight: the open asked about, which a reload ends
    const [columns, setColumns] = useState<ColumnMap>({});
    // How each bound section would bind with the sections chosen, as graphty-element says.
    // on reload: fresh: read: asked of graphty-element again
    const [bound, setBound] = useState<ProjectFileFacts | undefined>(undefined);

    useEffect(() => {
        if (!opened) {
            return undefined;
        }
        setChosen(loadable(openQuestion(store)?.facts));
        setRestore(new Set());
        setFetch(false);
        setBind(false);
        // A file with no data (a recipe, a starting kit) is opened onto the data open now, so its
        // recipe runs there unless the reader turns it off; a project's recipe is only kept.
        setApply(!(openQuestion(store)?.facts.sections ?? []).some((section) => section.section === "data"));
        setReplaceStyle(true);
        setFiles({});
        setColumns({});
        // Closed without an answer (another dialog took the slot): the open is canceled.
        return () => {
            openQuestion(store)?.answer(null);
        };
    }, [opened, store]);

    const file = question?.file;
    useEffect(() => {
        setBound(undefined);
        if (file === undefined || session === null) {
            return undefined;
        }
        let live = true;
        const mapped = columnsOption(columns);
        session.project.inspect(file, { sections: chosen, ...(mapped === undefined ? {} : { columns: mapped }) }).then(
            (read) => {
                if (live) {
                    setBound(read);
                }
            },
            () => undefined,
        );
        return () => {
            live = false;
        };
    }, [file, session, chosen, columns]);

    const finish = (options: ProjectOpenOptions | null): void => {
        question?.answer(options);
        store.set({ dialog: null });
    };
    const sections = facts?.sections ?? [];
    const runs = facts?.runs ?? [];
    const results = chosen.includes("results");
    const referenced = (facts?.sources ?? []).filter((source) => source.storage === "referenced");
    const other = (bound?.sections ?? [])
        .filter((section) => section.binding === "other-data")
        .map((section) => section.section);
    const applying = apply && chosen.includes("recipe");
    // A section file other than data is added to the project.
    const only = sections.at(0);
    const adds = facts?.form === "section" && only !== undefined && only.section !== "data" ? only : undefined;
    const addsStyle = adds?.section === "style";
    const open = (): void => {
        const mapped = columnsOption(columns);
        finish({
            ...(mapped === undefined ? {} : { columns: mapped }),
            sections: chosen,
            rerun: true,
            runs: Object.fromEntries(runs.map((run) => [run.id, !(results && run.restorable && restore.has(run.id))])),
            fetchSources: fetch,
            bindOtherData: bind,
            ...(applying ? { applyRecipe: true } : {}),
            ...styleModeOption(addsStyle, replaceStyle),
            ...(Object.keys(files).length === 0 ? {} : { files }),
        });
    };
    const cancel = (): void => {
        finish(null);
    };
    // Sections written on other data load only when the reader binds them by key.
    const bindChoice =
        other.length > 0 ? (
            <Switch
                label="Bind to this data by key"
                description={`Written on other data: ${other.map((section) => SECTION_LABELS[section]).join(", ")}`}
                checked={bind}
                onChange={(event) => {
                    setBind(event.currentTarget.checked);
                }}
            />
        ) : null;
    // A recipe is kept for the next save unless the reader applies it: its filters, sets, runs and
    // layout then run on the open data, in order.
    const applyChoice = chosen.includes("recipe") ? (
        <Switch
            label="Apply recipe to this data"
            checked={apply}
            onChange={(event) => {
                setApply(event.currentTarget.checked);
            }}
        />
    ) : null;
    // Its runs and its referenced sources are the less used choices, behind "...".
    const showReferenced = chosen.includes("data") && referenced.length > 0;
    const advanced: AdvancedGroup[] = [];
    if (chosen.includes("view") && runs.length > 0) {
        advanced.push({
            label: "Runs",
            changed: restore.size > 0,
            content: (
                <Stack gap="sm">
                    {runs.map((run) => (
                        <RunRow
                            key={run.id}
                            name={run.id === "layout" ? "Layout" : (run.name ?? run.algorithm ?? run.id)}
                            replayable={run.replayable}
                            restorable={results && run.restorable}
                            rerun={!restore.has(run.id)}
                            onChange={(rerun) => {
                                setRestore((now) => {
                                    const next = new Set(now);
                                    if (rerun) {
                                        next.delete(run.id);
                                    } else {
                                        next.add(run.id);
                                    }
                                    return next;
                                });
                            }}
                        />
                    ))}
                </Stack>
            ),
        });
    }
    if (showReferenced) {
        advanced.push({
            label: "Referenced sources",
            changed: Object.keys(files).length > 0,
            content: (
                <Stack gap="sm">
                    {referenced.map((source) => (
                        <ReferencedRow
                            key={source.id}
                            name={source.name}
                            where={source.url ?? source.path ?? ""}
                            picked={files[source.id]}
                            {...(source.url === undefined
                                ? {
                                      onPick: (picked: File) => {
                                          setFiles((now) => ({ ...now, [source.id]: picked }));
                                      },
                                  }
                                : {})}
                        />
                    ))}
                </Stack>
            ),
        });
    }
    if (adds !== undefined) {
        return (
            <AddSectionDialog
                opened={opened}
                fileName={question?.fileName ?? ""}
                adds={adds}
                mapped={bound?.sections.find((section) => section.section === adds.section) ?? adds}
                columns={columns}
                onColumns={setColumns}
                bindChoice={bindChoice}
                applyChoice={
                    addsStyle ? <ReplaceStyleChoice checked={replaceStyle} onChange={setReplaceStyle} /> : applyChoice
                }
                onCancel={cancel}
                onAdd={open}
            />
        );
    }

    return (
        <AdvancedModal
            opened={opened}
            onClose={cancel}
            title={`Open ${question?.fileName ?? ""}`}
            size="lg"
            centered={false}
            advancedLabel="More for this file"
            advanced={advanced}
        >
            <Stack gap="sm">
                {sections
                    .filter((section) => section.held !== undefined)
                    .map((section) => (
                        <Alert
                            key={section.section}
                            color="yellow"
                            title={`${SECTION_LABELS[section.section]}: ${heldWords(section.held?.reason, section.held?.version)}`}
                        >
                            Kept as is; {SECTION_LABELS[section.section].toLowerCase()} changes are not saved.
                        </Alert>
                    ))}
                <SectionsField
                    sections={sections}
                    chosen={chosen}
                    onChange={setChosen}
                    summary={(section) =>
                        section.section === "recipe"
                            ? `${sectionSummary(section)} . ${applying ? "applied" : "kept, not applied"}`
                            : sectionSummary(section)
                    }
                />
                {showReferenced && referenced.some((source) => source.url !== undefined) ? (
                    <Switch
                        label="Fetch referenced sources"
                        checked={fetch}
                        onChange={(event) => {
                            setFetch(event.currentTarget.checked);
                        }}
                    />
                ) : null}
                {applyChoice}
                {bindChoice}
            </Stack>
            <ModalFooter mt="md">
                <Button
                    variant="default"
                    onClick={() => {
                        finish(null);
                    }}
                >
                    Cancel
                </Button>
                <Button data-autofocus disabled={chosen.length === 0} onClick={open}>
                    Open
                </Button>
            </ModalFooter>
        </AdvancedModal>
    );
}

/**
 * What a version 2 save or open reported: each thing left out, kept or changed, and why.
 * @returns the dialog.
 */
function ReportV2Dialog(): React.JSX.Element {
    const { store, session } = useWorkspace();
    const opened = useWorkspaceState((state) => state.dialog === REPORT_V2_DIALOG);
    const report = opened ? shownReport(store) : undefined;
    const close = (): void => {
        store.set({ dialog: null });
    };
    // The click is the permission: graphty-element fetches the held source and builds it.
    const refresh = (source: string): Promise<string | null> =>
        session === null
            ? Promise.resolve(refreshFailedWords(null))
            : session.data.refresh(source).then(
                  () => null,
                  (error: unknown) => refreshFailedWords(error),
              );
    return (
        <Modal opened={opened} onClose={close} title={report?.title ?? ""} size="lg">
            <ReportTable key={report?.title} lines={report?.lines ?? []} onRefresh={refresh} />
            <ModalFooter mt="md">
                <Button data-autofocus onClick={close}>
                    Done
                </Button>
            </ModalFooter>
        </Modal>
    );
}

/**
 * The version 2 Save as, Open and report dialogs, which the workspace loads on first use.
 * @param props - what the workspace hands them.
 * @returns the dialogs.
 */
export function SaveFilesV2Dialogs(props: SaveFilesV2DialogsProps): React.JSX.Element {
    return (
        <>
            <SaveAsV2Dialog {...props} />
            <OpenV2Dialog />
            <ReportV2Dialog />
        </>
    );
}
