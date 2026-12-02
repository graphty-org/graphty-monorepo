import { ModalFooter, PageList, SegmentedControl } from "@graphty/compact-mantine";
import type { AccelerationStatus } from "@graphty/graphty-element/session";
import {
    Anchor,
    Button,
    Group,
    Input,
    type MantineColorScheme,
    Modal,
    Stack,
    Switch,
    Text,
    TextInput,
    Title,
    useMantineColorScheme,
} from "@mantine/core";
import React, { useEffect, useRef, useState } from "react";

import { siteFileStyles } from "../../siteConfig";
import { AiProviderPage, type PageCommit } from "../assistant-door/AssistantPlace";
import { AI_PROVIDER_SECTION } from "../assistant-door/commands";
import { providerDisclosure } from "../assistant-door/provider";
import { Explained } from "../Explained";
import { fileStylesOn } from "../features";
import { useAccelerationStatus } from "../frame/useAccelerationStatus";
import { ANONYMOUS_COUNTS, answerUsageData, useAnalyticsSends, useUsageAnswer } from "../privacy/usageData";
import { UsageDataText } from "../privacy/UsageDataText";
import { useAssistantSendsTo } from "../privacy/useAssistantSendsTo";
import { useWorkspace, useWorkspaceState } from "../state/WorkspaceContext";
import { keepProjectStyle, readDefaultStyle, writeDefaultStyle } from "./defaultStyle";
import { setNumberFormat, useNumberFormats } from "./numberFormat";
import {
    ACCELERATION,
    fileStylesChoice,
    MAP_DEPTH_INDEPENDENT_SIZE,
    NUMBER_FORMAT,
    readAuthor,
    readPreference,
    SINGLE_KEY_SHORTCUTS,
    TIMELINE_STYLE,
    writeAuthor,
    writeFileStylesChoice,
    writePreference,
} from "./preferences";

const SECTIONS = [
    { id: "general", name: "General" },
    { id: "privacy", name: "Privacy" },
    { id: "accessibility", name: "Accessibility and input" },
    { id: "performance", name: "Performance" },
    AI_PROVIDER_SECTION,
] as const;

type SectionId = (typeof SECTIONS)[number]["id"];

/**
 * Your name: kept in this browser and written on the open project's author setting, which
 * graphty-element stamps on each note added. Taken when the field is left or Enter is pressed.
 * @returns The field
 */
function YourName(): React.JSX.Element {
    const { session } = useWorkspace();
    const [name, setName] = useState(readAuthor);
    const take = (): void => {
        writeAuthor(name);
        const next = name.trim() === "" ? undefined : name.trim();
        if (session !== null && session.config.author !== next) {
            void session.config.set({ author: next ?? null });
        }
    };
    return (
        <Explained name="Your name" help="Signed on the notes you write.">
            <TextInput
                label="Your name"
                value={name}
                maxLength={256}
                onChange={(event) => {
                    setName(event.currentTarget.value);
                }}
                onBlur={take}
                onKeyDown={(event) => {
                    if (event.key === "Enter") {
                        take();
                    }
                }}
            />
        </Explained>
    );
}

/**
 * Default style: the open project's style kept in this browser and added to every new project
 * before its data, or none.
 * @returns The field
 */
function DefaultStyleField(): React.JSX.Element {
    const { session } = useWorkspace();
    const projectName = useWorkspaceState((state) => state.project?.name ?? null);
    // on reload: fresh: read: the kept style's name is read again from the browser's storage
    const [kept, setKept] = useState(() => readDefaultStyle()?.name ?? null);
    // on reload: fresh: read: the choice is read again from the browser's storage
    const [onSaved, setOnSaved] = useState(() => readDefaultStyle()?.saved === true);
    // on reload: fresh: notice: the browser's refusal to keep it is said again on the next try
    const [refused, setRefused] = useState(false);
    const keepThis = async (): Promise<void> => {
        if (session === null || projectName === null) {
            return;
        }
        const ok = await keepProjectStyle(session, projectName);
        setRefused(!ok);
        setKept(ok ? projectName : (readDefaultStyle()?.name ?? null));
    };
    // The state, as a fact: which project's style is kept, or none. What it does is behind the "i".
    let description = "None";
    if (refused) {
        description = "This browser would not keep it.";
    } else if (kept !== null) {
        description = `From ${kept}.`;
    }
    return (
        <Explained name="Default style" help="Added to every new graph you open.">
            <Input.Wrapper label="Default style" description={description}>
                <Group gap="xs" mt={4}>
                    <Button
                        size="compact-xs"
                        variant="default"
                        disabled={session === null || projectName === null}
                        onClick={() => {
                            void keepThis();
                        }}
                    >
                        Use this project's style
                    </Button>
                    <Button
                        size="compact-xs"
                        variant="default"
                        disabled={kept === null}
                        onClick={() => {
                            writeDefaultStyle(null);
                            setKept(null);
                            setOnSaved(false);
                            setRefused(false);
                        }}
                    >
                        Clear
                    </Button>
                </Group>
                <Switch
                    mt="xs"
                    label="Also on saved projects"
                    checked={onSaved}
                    disabled={kept === null}
                    onChange={(event) => {
                        const next = event.currentTarget.checked;
                        const style = readDefaultStyle();
                        if (style !== null && writeDefaultStyle({ ...style, saved: next })) {
                            setOnSaved(next);
                        }
                    }}
                />
            </Input.Wrapper>
        </Explained>
    );
}

/**
 * General: Your name, Theme (the app's chrome only), Number format, Default timeline style, Default
 * style, Import styles from files and the map layout's node size rule.
 * @returns The section
 */
function General(): React.JSX.Element {
    const { colorScheme, setColorScheme } = useMantineColorScheme();
    const numberFormat = useNumberFormats().choice;
    const [importStyles, setImportStyles] = useState(() => fileStylesChoice() === "file");
    // The switch belongs to the element's file styles experiment; the stored preference is kept. The
    // start screen has no session yet, so there the site's feature list decides, as the element will.
    const { session, store } = useWorkspace();
    const styled = session ? fileStylesOn(session) : siteFileStyles();
    const [timelineStyle, setTimelineStyle] = useState(() => readPreference(TIMELINE_STYLE));
    const mapAuto = useWorkspaceState((state) => state.mapDepthIndependentSize);
    return (
        <Stack gap="md">
            <YourName />
            <Explained name="Theme" help="The app's panels and menus.">
                <Input.Wrapper label="Theme">
                    <SegmentedControl
                        value={colorScheme}
                        onChange={(value) => {
                            setColorScheme(value as MantineColorScheme);
                        }}
                        data={[
                            { value: "auto", label: "System" },
                            { value: "light", label: "Light" },
                            { value: "dark", label: "Dark" },
                        ]}
                    />
                </Input.Wrapper>
            </Explained>
            <Explained
                name="Number format"
                help="Used in the table, the inspector and legends. Exports keep plain numbers."
            >
                <Input.Wrapper label="Number format">
                    <SegmentedControl
                        value={numberFormat}
                        onChange={(value) => {
                            const next = NUMBER_FORMAT.values.find((v) => v === value) ?? NUMBER_FORMAT.fallback;
                            setNumberFormat(next);
                        }}
                        data={[
                            { value: "system", label: "System" },
                            { value: "period", label: "1,234.5" },
                            { value: "comma", label: "1.234,5" },
                            { value: "space", label: "1 234,5" },
                        ]}
                    />
                </Input.Wrapper>
            </Explained>
            <Explained
                name="Default timeline style"
                help="How a new project draws what lies outside the time window. Hidden leaves it out; Ghost draws it nearly transparent."
            >
                <Input.Wrapper label="Default timeline style">
                    <SegmentedControl
                        value={timelineStyle}
                        onChange={(value) => {
                            const next = TIMELINE_STYLE.values.find((v) => v === value) ?? TIMELINE_STYLE.fallback;
                            setTimelineStyle(next);
                            writePreference(TIMELINE_STYLE, next);
                            // The open project's row comes when its timeline first turns on, so the
                            // choice applies to it too; a row already there is never rewritten.
                            if (session !== null && session.config.timelineHiddenLook !== next) {
                                void session.config.set({ timelineHiddenLook: next });
                            }
                        }}
                        data={[
                            { value: "hidden", label: "Hidden" },
                            { value: "ghost", label: "Ghost" },
                        ]}
                    />
                </Input.Wrapper>
            </Explained>
            <DefaultStyleField />
            {styled ? (
                <Explained
                    name="Import styles from files"
                    help="When a file gives its nodes and edges colors, sizes or shapes, draw them as style layers."
                >
                    <Switch
                        label="Import styles from files"
                        checked={importStyles}
                        onChange={(event) => {
                            const next = event.currentTarget.checked;
                            setImportStyles(next);
                            writeFileStylesChoice(next);
                        }}
                    />
                </Explained>
            ) : null}
            <Explained
                name="Map layout automatically enables depth-independent size"
                help="While the map layout is drawn, nodes keep their size on screen at any depth and zoom."
            >
                <Switch
                    label="Map layout automatically enables depth-independent size"
                    checked={mapAuto}
                    onChange={(event) => {
                        const next = event.currentTarget.checked;
                        store.set({ mapDepthIndependentSize: next });
                        writePreference(MAP_DEPTH_INDEPENDENT_SIZE, next ? "on" : "off");
                    }}
                />
            </Explained>
        </Stack>
    );
}

/**
 * Privacy: the usage data switch with the owner's words, and where the reader's data goes. With
 * a provider saved, the provider is named and no line says otherwise.
 * @returns The section
 */
function Privacy(): React.JSX.Element {
    const on = useUsageAnswer() === "share";
    const sendsTo = useAssistantSendsTo();
    const analytics = useAnalyticsSends();
    let usageOff = sendsTo === null ? "Usage data: off. Nothing is sent." : "Usage data: off.";
    if (analytics) {
        usageOff =
            sendsTo === null
                ? `Usage data: off. Anonymous counts are still sent: ${ANONYMOUS_COUNTS}.`
                : "Usage data: off. Anonymous counts are still sent.";
    }
    return (
        <Stack gap="md">
            <Stack gap={6}>
                <Switch
                    label="Share usage data"
                    checked={on}
                    onChange={(event) => {
                        answerUsageData(event.currentTarget.checked ? "share" : "declined");
                    }}
                />
                <UsageDataText headline={false} assistantSends={sendsTo !== null} />
            </Stack>
            <Stack gap={4}>
                <Text size="sm" fw={600}>
                    Where your data goes
                </Text>
                <Text size="xs">
                    {sendsTo === null
                        ? "Files you open: read on this computer, never uploaded."
                        : "Files you open: read on this computer. Only what the assistant reads from them is sent."}
                </Text>
                {sendsTo === null ? null : <Text size="xs">Assistant: {providerDisclosure(sendsTo)}</Text>}
                <Text size="xs">Your project: saved where you save it.</Text>
                <Text size="xs">
                    {on ? "Usage data: sent with content masked, only while Share usage data is on." : usageOff}
                </Text>
                {analytics && !on ? (
                    <Text size="xs">
                        Anonymous counts: while Share is off, with no cookies or stored id (PostHog, US).
                    </Text>
                ) : null}
                {analytics ? (
                    <Anchor href="/privacy.html" target="_blank" rel="noopener noreferrer" size="xs">
                        Privacy details
                    </Anchor>
                ) : null}
            </Stack>
        </Stack>
    );
}

/**
 * Accessibility and input: Single-key shortcuts. Reduced motion is not drawn until
 * graphty-element honors it.
 * @returns The section
 */
function Accessibility(): React.JSX.Element {
    const { store } = useWorkspace();
    const singleKey = useWorkspaceState((state) => state.singleKeyShortcuts);
    return (
        <Explained
            name="Single-key shortcuts"
            help="Off, a shortcut that is one key with no Ctrl or Cmd does nothing, so speech input cannot set one off by accident."
        >
            <Switch
                label="Single-key shortcuts"
                checked={singleKey}
                onChange={(event) => {
                    const next = event.currentTarget.checked;
                    store.set({ singleKeyShortcuts: next });
                    writePreference(SINGLE_KEY_SHORTCUTS, next ? "on" : "off");
                }}
            />
        </Explained>
    );
}

/**
 * The words for where acceleration stands, from the document graphty-element publishes.
 * @param status - the element's acceleration status, or null before it has come up.
 * @returns one line for the reader.
 */
function accelerationLine(status: AccelerationStatus | null): string {
    if (status === null || status.state === "probing") {
        return "Now: looking for a GPU...";
    }
    if (status.state === "active" || status.state === "idle") {
        const hardware = [status.vendor, status.architecture].filter((part) => part !== undefined).join(" ");
        return hardware === "" ? "Now: on" : `Now: on (${hardware})`;
    }
    if (status.state === "off") {
        return "Now: off";
    }
    return `Now: off. ${status.reason ?? "No GPU is available."}`;
}

/**
 * Performance: the GPU acceleration policy, written on the element and kept in this browser,
 * and where acceleration stands now, as the element reports it.
 * @returns The section
 */
function Performance(): React.JSX.Element {
    const { element } = useWorkspace();
    const [policy, setPolicy] = useState(() => readPreference(ACCELERATION));
    const status = useAccelerationStatus();
    return (
        <Explained
            name="GPU acceleration"
            help="Automatic uses the GPU when this browser has one and the CPU otherwise. Required refuses to run without one."
        >
            <Input.Wrapper label="GPU acceleration">
                <SegmentedControl
                    value={policy}
                    onChange={(value) => {
                        const next = ACCELERATION.values.find((v) => v === value) ?? ACCELERATION.fallback;
                        setPolicy(next);
                        writePreference(ACCELERATION, next);
                        if (element !== null) {
                            element.acceleration = next;
                        }
                    }}
                    data={[
                        { value: "auto", label: "Automatic" },
                        { value: "off", label: "Off" },
                        { value: "required", label: "Required" },
                    ]}
                />
                <Text size="xs" mt={6}>
                    {accelerationLine(status)}
                </Text>
            </Input.Wrapper>
        </Explained>
    );
}

/**
 * Settings (tier1-design.md section 2.12): one dialog, a section list down the left, closed with
 * X or Esc. Open while the workspace dialog is "settings" (General) or "settings:<section>".
 * @returns The dialog
 */
export function SettingsDialog(): React.JSX.Element {
    const { store } = useWorkspace();
    const dialog = useWorkspaceState((state) => state.dialog);
    const opened = dialog === "settings" || (dialog?.startsWith("settings:") ?? false);
    const asked = dialog?.split(":")[1];
    const section: SectionId = SECTIONS.find((s) => s.id === asked)?.id ?? "general";
    const close = (): void => {
        store.set({ dialog: null });
    };
    // Done commits what the open page holds, as its own Save does; X and Esc cancel.
    const commit: PageCommit = useRef(null);
    const done = async (): Promise<void> => {
        const taken = section === AI_PROVIDER_SECTION.id && (await commit.current?.()) === true;
        if (!taken) {
            close();
        }
    };
    // Mantine's modal sees Escape before anything inside it: a pop-out on a page closes alone.
    const [popoutOpen, setPopoutOpen] = useState(false);
    // Saving a provider sends focus to the composer, not back to what opened Settings.
    const [toComposer, setToComposer] = useState(false);
    useEffect(() => {
        if (opened) {
            setToComposer(false);
        }
    }, [opened]);

    // The single-key choice is the reader's, kept in this browser; the key map reads it from
    // the workspace state, which starts with it on.
    useEffect(() => {
        if (readPreference(SINGLE_KEY_SHORTCUTS) === "off") {
            store.set({ singleKeyShortcuts: false });
        }
    }, [store]);

    // Opened from the start page (no project open), it takes the page's look: start.css.
    const onStart = useWorkspaceState((state) => state.project === null);
    const title = SECTIONS.find((s) => s.id === section)?.name ?? "";
    return (
        <Modal
            opened={opened}
            onClose={close}
            closeOnEscape={!popoutOpen}
            title="Settings"
            size="lg"
            returnFocus={!toComposer}
            withOverlay={onStart ? true : undefined}
            overlayProps={onStart ? { color: "#0a0c12", backgroundOpacity: 0.45 } : undefined}
            radius={onStart ? 16 : undefined}
            classNames={onStart ? { content: "ws-land-settings" } : undefined}
        >
            <div className="ws-dialog-columns">
                <PageList
                    label="Settings sections"
                    items={SECTIONS}
                    current={section}
                    onCurrentChange={(id) => {
                        store.set({ dialog: `settings:${id}` });
                    }}
                />
                <section className="ws-dialog-page" aria-label={title}>
                    <Title order={2} size="sm" mb="sm">
                        {title}
                    </Title>
                    {section === "general" ? <General /> : null}
                    {section === "privacy" ? <Privacy /> : null}
                    {section === "accessibility" ? <Accessibility /> : null}
                    {section === "performance" ? <Performance /> : null}
                    {section === AI_PROVIDER_SECTION.id ? (
                        <AiProviderPage
                            onSaved={() => {
                                setToComposer(true);
                            }}
                            commit={commit}
                            onPopoutOpen={setPopoutOpen}
                        />
                    ) : null}
                </section>
            </div>
            <ModalFooter>
                <Button
                    className={onStart ? "ws-land-settings-done" : undefined}
                    onClick={() => {
                        void done();
                    }}
                >
                    Done
                </Button>
            </ModalFooter>
        </Modal>
    );
}
