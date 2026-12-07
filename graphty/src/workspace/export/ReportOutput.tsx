import { MenuCheckItem, ModalFooter, pickFiles } from "@graphty/compact-mantine";
import type { DataIssue } from "@graphty/graphty-element/session";
import {
    ActionIcon,
    Button,
    Group,
    Input,
    Menu,
    NumberInput,
    Select,
    Stack,
    Text,
    Textarea,
    TextInput,
    Tooltip,
} from "@mantine/core";
import React, { useState } from "react";

import { imageKey } from "../canvas/legendWords";
import { GLYPHS } from "../glyphs";
import { runName } from "../runWords";
import { useKeptEntry } from "../state/useKeptEntry";
import { useWorkspace, useWorkspaceState } from "../state/WorkspaceContext";
import { useDataVersion } from "../style/useStyleVersion";
import {
    cameraScreenshotOptions,
    DEFAULT_CAMERA_IMAGE,
    failureWords,
    fileName,
    REPORT_SECTIONS,
    type ReportChoices,
    type ReportSection,
    saveBlob,
} from "./choices";
import { GroupedSettings, type SettingsGroup } from "./GroupedSettings";
import { cleaningSteps, issuesCsv, pinnedRuns, reportMarkdown, sectionCounts, validationIssues } from "./report";
import {
    choicesWithConfig,
    configFromChoices,
    deleteReportConfig,
    parseReportConfigFile,
    readReportConfigs,
    type ReportConfig,
    reportConfigFile,
    saveReportConfig,
} from "./reportConfigs";

/** Props for ReportOutput. */
interface ReportOutputProps {
    choices: ReportChoices;
    onChange: (choices: ReportChoices) => void;
    onCancel: () => void;
    /** Closes the dialog with a notice, and lists the file under Recent. */
    onDone: (message: string, file?: string) => void;
    /** Called when one of the report's settings pop-overs opens or closes. */
    onSettingsOpen?: (opened: boolean) => void;
}

/** The issue lists that save on their own, with the file name's part. */
const ISSUE_FILES: readonly {
    readonly label: string;
    readonly what: string;
    readonly list: typeof validationIssues;
}[] = [
    { label: "Validation report", what: "validation", list: validationIssues },
    { label: "Data changes", what: "data-changes", list: cleaningSteps },
];

/**
 * A file's contents as a data URL, for an image inside the Markdown.
 * @param blob - the file.
 * @returns the data URL.
 */
function dataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.addEventListener("load", () => {
            resolve(reader.result as string);
        });
        reader.addEventListener("error", () => {
            reject(reader.error ?? new Error("the image could not be read"));
        });
        reader.readAsDataURL(blob);
    });
}

/**
 * The Report output, five rows (design/ui/input-rules.md): Saved (the report configurations kept in
 * this browser, loaded by choosing one, the plus saving this one under its title), Title, Sections
 * (a drop-down of check items, each with what it holds), Summary and Findings. Its one "..." lists
 * Tables (the row cap), Pinned items (each pinned result's note and its Unpin, while any is pinned)
 * and the saved report's Import, Export and Delete. Then Export (the report as Markdown, the canvas inside it as graphty-element's
 * `captureScreenshot` draws it) and Save issues (the validation report
 * or the data changes alone, as JSON or CSV).
 * @param props - Component props
 * @param props.choices - The report's choices
 * @param props.onChange - Takes the changed choices
 * @param props.onCancel - Closes the dialog
 * @param props.onDone - Closes the dialog with a notice
 * @param props.onSettingsOpen - Told when a settings pop-over opens or closes
 * @returns The output's body and footer
 */
export function ReportOutput({
    choices,
    onChange,
    onCancel,
    onDone,
    onSettingsOpen,
}: Readonly<ReportOutputProps>): React.JSX.Element {
    const { element, session, store } = useWorkspace();
    const project = useWorkspaceState((state) => state.project?.name ?? "untitled");
    const legendShown = useWorkspaceState((state) => state.legendShown);
    // on reload: fresh: read: the saved reports, read again from the browser's storage
    const [configs, setConfigs] = useState<readonly ReportConfig[]>(readReportConfigs);
    // The saved report picked comes back on reload while the output is open.
    const [saved, keepSaved] = useKeptEntry("textDrafts", "export:report:saved");
    const savedName = saved?.typing ?? null;
    const setSavedName = (name: string | null): void => {
        keepSaved(name === null ? undefined : { typing: name });
    };
    const pins = useWorkspaceState((state) => state.reportPins);
    // Counted on each draw, which a data change brings: a dialog a reload reopens is drawn before
    // the work is back.
    useDataVersion(session, element);
    const counts = session === null ? null : sectionCounts(session);
    const pinned = session === null ? [] : pinnedRuns(session, pins);
    const countOf = (id: ReportSection): number | undefined => (id === "pinned" ? pinned.length : counts?.[id]);
    const setNote = (run: string, note: string): void => {
        store.set((state) => ({
            reportPins: state.reportPins.map((pin) => (pin.run === run ? { ...pin, note } : pin)),
        }));
    };
    const unpin = (run: string): void => {
        store.set((state) => ({ reportPins: state.reportPins.filter((pin) => pin.run !== run) }));
    };
    const Unpin = GLYPHS.unpin;
    const set = (patch: Partial<ReportChoices>): void => {
        onChange({ ...choices, ...patch });
    };
    const toggle = (id: ReportSection, on: boolean): void => {
        set({
            sections: REPORT_SECTIONS.map((each) => each.id).filter((each) =>
                each === id ? on : choices.sections.includes(each),
            ),
        });
    };

    const generate = async (): Promise<void> => {
        if (session === null) {
            return;
        }
        let image: string | undefined;
        if (choices.sections.includes("image") && element !== null && countOf("image") !== 0) {
            try {
                // What is on screen now: a layout still moving is taken as it stands.
                const shot = await element.captureScreenshot({
                    ...cameraScreenshotOptions(DEFAULT_CAMERA_IMAGE, {}),
                    legend: legendShown ? imageKey(session) : [],
                    timing: { waitForSettle: false },
                });
                image = await dataUrl(shot.blob);
            } catch (error) {
                store.set({ notice: { message: failureWords(error, true), error: true } });
                return;
            }
        }
        const name = fileName(project, "report", "md");
        saveBlob(new Blob([reportMarkdown(session, choices, project, pins, image)], { type: "text/markdown" }), name);
        onDone(`Exported ${name}`, name);
    };

    /** The name the report is kept under: its title, else the project's name. */
    const configName = choices.title.trim() === "" ? project : choices.title.trim();
    const load = (name: string | null): void => {
        const config = configs.find((each) => each.name === name);
        setSavedName(config?.name ?? null);
        if (config !== undefined) {
            onChange(choicesWithConfig(choices, config));
        }
    };
    const save = (): void => {
        setConfigs(saveReportConfig(configFromChoices(configName, choices)));
        setSavedName(configName);
    };
    const importConfig = async (): Promise<void> => {
        const file = (await pickFiles({ accept: ".json,application/json" })).at(0);
        if (file === undefined) {
            return;
        }
        const config = parseReportConfigFile(await file.text());
        if (config === undefined) {
            store.set({ notice: { message: `${file.name} is not a report`, error: true } });
            return;
        }
        setConfigs(saveReportConfig(config));
        setSavedName(config.name);
        onChange(choicesWithConfig(choices, config));
    };
    const exportConfig = (): void => {
        const name = fileName(configName, "report", "json");
        saveBlob(
            new Blob([reportConfigFile(configFromChoices(configName, choices))], { type: "application/json" }),
            name,
        );
        onDone(`Exported ${name}`, name);
    };
    const Add = GLYPHS.add;

    const saveIssues = (what: string, issues: readonly DataIssue[], format: "json" | "csv"): void => {
        const name = fileName(project, what, format);
        const text = format === "json" ? `${JSON.stringify(issues, null, 2)}\n` : issuesCsv(issues);
        saveBlob(new Blob([text], { type: format === "json" ? "application/json" : "text/csv" }), name);
        onDone(`Exported ${name}`, name);
    };

    const sectionsFace = `${String(choices.sections.length)} of ${String(REPORT_SECTIONS.length)}`;
    // The report's "..." groups: the tables' row cap, and the pinned results' notes when any is pinned.
    const settingsGroups: SettingsGroup[] = [
        {
            id: "tables",
            title: "Tables",
            content: (
                <NumberInput
                    label="Row cap"
                    min={0}
                    allowDecimal={false}
                    value={choices.rowCap}
                    onChange={(value) => {
                        set({ rowCap: typeof value === "number" ? value : 0 });
                    }}
                />
            ),
        },
        ...(session === null || pinned.length === 0
            ? []
            : [
                  {
                      id: "pinned",
                      title: "Pinned items",
                      changed: pinned.some(({ pin }) => pin.note !== ""),
                      content: (
                          <Stack gap={8}>
                              {pinned.map(({ pin, run }) => {
                                  const name = runName(session, run);
                                  return (
                                      <TextInput
                                          key={pin.run}
                                          label={name}
                                          placeholder="Note"
                                          value={pin.note}
                                          onChange={(event) => {
                                              setNote(pin.run, event.currentTarget.value);
                                          }}
                                          rightSection={
                                              <Tooltip label="Unpin from report">
                                                  <ActionIcon
                                                      variant="subtle"
                                                      color="gray"
                                                      aria-label={`Unpin ${name}`}
                                                      onClick={() => {
                                                          unpin(pin.run);
                                                      }}
                                                  >
                                                      <Unpin size={14} aria-hidden />
                                                  </ActionIcon>
                                              </Tooltip>
                                          }
                                      />
                                  );
                              })}
                          </Stack>
                      ),
                  },
              ]),
    ];

    return (
        <>
            <section className="ws-export-main" aria-label="Report">
                <Text component="h3" fw={550} size="md" m={0}>
                    Report
                </Text>
                <Group gap={4} align="flex-end" wrap="nowrap">
                    <Select
                        label="Saved"
                        placeholder="None"
                        flex={1}
                        clearable
                        data={configs.map((each) => each.name)}
                        value={savedName}
                        onChange={load}
                    />
                    <Tooltip label="Save report">
                        <ActionIcon variant="subtle" color="gray" aria-label="Save report" onClick={save}>
                            <Add size={14} aria-hidden />
                        </ActionIcon>
                    </Tooltip>
                    <GroupedSettings
                        label="Report settings"
                        groups={settingsGroups}
                        actions={{
                            heading: "Saved",
                            items: [
                                { label: "Import report...", onRun: () => void importConfig() },
                                { label: "Export report (JSON)", onRun: exportConfig },
                                {
                                    label: "Delete report",
                                    disabled: savedName === null,
                                    onRun: () => {
                                        if (savedName !== null) {
                                            setConfigs(deleteReportConfig(savedName));
                                            setSavedName(null);
                                        }
                                    },
                                },
                            ],
                        }}
                        onOpenChange={onSettingsOpen}
                    />
                </Group>
                <TextInput
                    label="Title"
                    placeholder={project}
                    value={choices.title}
                    onChange={(event) => {
                        set({ title: event.currentTarget.value });
                    }}
                />
                <Input.Wrapper size="xs" label="Sections">
                    <Menu closeOnItemClick={false} position="bottom-start">
                        <Menu.Target>
                            <Button
                                size="xs"
                                variant="default"
                                display="block"
                                // Named with its label word, which the face alone does not say.
                                aria-label={`Sections, ${sectionsFace}`}
                            >
                                {sectionsFace}
                            </Button>
                        </Menu.Target>
                        <Menu.Dropdown aria-label="Sections">
                            {REPORT_SECTIONS.map((each) => (
                                <MenuCheckItem
                                    key={each.id}
                                    checked={choices.sections.includes(each.id)}
                                    onClick={() => {
                                        toggle(each.id, !choices.sections.includes(each.id));
                                    }}
                                >
                                    {countOf(each.id) === undefined
                                        ? each.name
                                        : `${each.name} (${String(countOf(each.id))})`}
                                </MenuCheckItem>
                            ))}
                        </Menu.Dropdown>
                    </Menu>
                </Input.Wrapper>
                <Textarea
                    label="Summary"
                    autosize
                    minRows={2}
                    value={choices.summary}
                    onChange={(event) => {
                        set({ summary: event.currentTarget.value });
                    }}
                />
                <Textarea
                    label="Findings"
                    autosize
                    minRows={2}
                    value={choices.findings}
                    onChange={(event) => {
                        set({ findings: event.currentTarget.value });
                    }}
                />
            </section>
            <ModalFooter className="ws-export-footer">
                <span className="ws-export-note" />
                <Button variant="default" onClick={onCancel}>
                    Cancel
                </Button>
                <Menu position="top-end">
                    <Menu.Target>
                        <Button variant="default" disabled={session === null}>
                            Save issues
                        </Button>
                    </Menu.Target>
                    <Menu.Dropdown>
                        {ISSUE_FILES.flatMap((file) =>
                            (["json", "csv"] as const).map((format) => (
                                <Menu.Item
                                    key={`${file.what}-${format}`}
                                    onClick={() => {
                                        if (session !== null) {
                                            saveIssues(file.what, file.list(session), format);
                                        }
                                    }}
                                >
                                    {`${file.label} (${format.toUpperCase()})`}
                                </Menu.Item>
                            )),
                        )}
                    </Menu.Dropdown>
                </Menu>
                <Button disabled={session === null} onClick={() => void generate()}>
                    Generate report
                </Button>
            </ModalFooter>
        </>
    );
}
