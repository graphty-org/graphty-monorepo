import { EntityChip, Popout, PopoutManager, SegmentedControl, TooltipShortcut } from "@graphty/compact-mantine";
import type { AiPointing } from "@graphty/graphty-element/ai";
import { ActionIcon, Button, Group, Indicator, Input, Stack, Switch, Text, Textarea, Tooltip } from "@mantine/core";
import React, { useEffect, useRef, useState } from "react";

import {
    type AssistantChoice,
    effortLevels,
    effortOf,
    providerDescriptor,
    writeAssistantChoice,
} from "../assistant-door/provider";
import { GLYPHS } from "../glyphs";
import { TOOLBAR_EVENTS, useSessionEvents } from "../sessionEvents";
import { formatNumber } from "../settings/numberFormat";
import { useWorkspace, useWorkspaceState } from "../state/WorkspaceContext";
import { answerQuestion, failureOf, link, type ScopeKind, scopeKind, send } from "./connection";
import { Talk } from "./Talk";
import { type AssistantView, isRunning } from "./useAssistantView";
import { effortRows, endWords, optionsSelectionTip, WORDS } from "./words";

/** The scope a message goes with. */
interface Scope {
    /** What the next message is about. */
    readonly kind: ScopeKind;
    /** How many nodes and edges are selected now. */
    readonly nodes: number;
    readonly edges: number;
}

/**
 * What the next message is about: the whole graph, unless the reader picked Selection in the
 * options and something is still selected. Workspace drops the pick when the selection empties.
 * @returns The scope
 */
function useScope(): Scope {
    const { session } = useWorkspace();
    useSessionEvents(session, TOOLBAR_EVENTS);
    const picked = useWorkspaceState((state) => state.assistantScopeSelection);
    return {
        kind: scopeKind(session, picked),
        nodes: session?.selection.nodes.length ?? 0,
        edges: session?.selection.edges.length ?? 0,
    };
}

/** Props for Options. */
interface OptionsProps {
    readonly choice: AssistantChoice;
    readonly scope: Scope;
    readonly running: boolean;
    readonly model: string;
}

/**
 * The cog at the composer's left: a pop-over of what to ask about and the effort level (grouped
 * buttons), whether what Talk heard is sent when talking ends, and the model, which opens Settings.
 * A dot on the cog marks a message about the selection.
 * @param props - Component props
 * @param props.choice - the provider and model
 * @param props.scope - what the next message is about
 * @param props.running - whether a message runs
 * @param props.model - the model's name
 * @returns The cog and its pop-over
 */
function Options({ choice, scope, running, model }: Readonly<OptionsProps>): React.JSX.Element {
    const { store, element, run } = useWorkspace();
    // on reload: fresh: pointer: an open pop-over closes, as a menu does
    const [opened, setOpened] = useState(false);
    const levels = effortLevels(choice);
    const effort = effortOf(choice);
    const about = scope.kind === "selection";
    const any = scope.nodes + scope.edges > 0;
    const pickEffort = (picked: string): void => {
        const level = levels.find((entry) => entry === picked);
        if (element === null || level === undefined || effort === level) {
            return;
        }
        const next = { ...choice, effort: level };
        // The assistant takes a new level by being set up again, as Settings' Save does; the
        // choice is kept only once it has, so the two never disagree.
        link(element, store, next).then(
            () => {
                writeAssistantChoice(next);
            },
            (error: unknown) => {
                const failed = failureOf(error, "AI_NOT_ENABLED");
                const words = endWords(failed.code, failed.params, next.provider, false);
                store.set({ notice: { message: words?.line ?? failed.code, error: true } });
            },
        );
    };
    const chips = (
        <Group gap={2} wrap="nowrap" component="span">
            {scope.nodes > 0 ? <EntityChip kind="node">{formatNumber(scope.nodes)}</EntityChip> : null}
            {scope.edges > 0 ? <EntityChip kind="edge">{formatNumber(scope.edges)}</EntityChip> : null}
        </Group>
    );
    return (
        <Indicator inline size={7} offset={5} withBorder disabled={!about}>
            <PopoutManager>
                <Popout opened={opened} onOpenChange={setOpened}>
                    <Popout.Trigger>
                        <Tooltip
                            label={about ? optionsSelectionTip(scope.nodes, scope.edges) : WORDS["assistant.options"]}
                        >
                            <ActionIcon
                                variant="subtle"
                                color="gray"
                                aria-label={about ? WORDS["assistant.options.selection"] : WORDS["assistant.options"]}
                            >
                                <GLYPHS.settings size={16} aria-hidden />
                            </ActionIcon>
                        </Tooltip>
                    </Popout.Trigger>
                    <Popout.Panel
                        width={260}
                        placement="top"
                        alignment="start"
                        header={{ variant: "title", title: WORDS["assistant.options"] }}
                        closeLabel={WORDS["assistant.close"]}
                    >
                        <Popout.Content>
                            <Stack gap="xs">
                                <Input.Wrapper label={WORDS["assistant.scope.about"]} size="xs">
                                    <SegmentedControl
                                        fullWidth
                                        size="xs"
                                        value={about ? "selection" : "graph"}
                                        data={[
                                            { value: "graph", label: WORDS["assistant.scope.graph"] },
                                            {
                                                value: "selection",
                                                disabled: !any,
                                                tooltip: WORDS["assistant.scope.selection"],
                                                label: (
                                                    <Group gap={4} wrap="nowrap" justify="center" component="span">
                                                        {WORDS["assistant.scope.selection"]}
                                                        {chips}
                                                    </Group>
                                                ),
                                            },
                                        ]}
                                        onChange={(picked) => {
                                            store.set({ assistantScopeSelection: picked === "selection" });
                                        }}
                                    />
                                </Input.Wrapper>
                                {levels.length > 0 ? (
                                    <Input.Wrapper label={WORDS["assistant.provider.effort"]} size="xs">
                                        <SegmentedControl
                                            fullWidth
                                            size="xs"
                                            disabled={running}
                                            value={effort ?? ""}
                                            data={effortRows(levels)}
                                            onChange={pickEffort}
                                        />
                                    </Input.Wrapper>
                                ) : null}
                                <Switch
                                    size="xs"
                                    label={WORDS["assistant.talk.send"]}
                                    checked={choice.sendSpoken !== false}
                                    onChange={(event) => {
                                        // Read at the end of each press, so the next one goes the new way.
                                        writeAssistantChoice({ ...choice, sendSpoken: event.currentTarget.checked });
                                    }}
                                />
                                <Button
                                    size="compact-xs"
                                    variant="subtle"
                                    justify="flex-start"
                                    onClick={() => {
                                        setOpened(false);
                                        run("settings.assistant");
                                    }}
                                >
                                    {`${model}...`}
                                </Button>
                            </Stack>
                        </Popout.Content>
                    </Popout.Panel>
                </Popout>
            </PopoutManager>
        </Indicator>
    );
}

/** Props for Composer. */
interface ComposerProps {
    readonly choice: AssistantChoice;
    readonly view: AssistantView;
    /** The model's name, in the options because the reader pays for it. */
    readonly model: string;
}

/**
 * The composer, pinned at the panel's foot: one box holding the message field over a row of
 * icons -- the options cog, Talk, and Send, which is Stop while a message runs. The field stays
 * typable through a run, and Send and Stop are one button, so focus survives the change.
 * @param props - Component props
 * @param props.choice - the provider and model
 * @param props.view - what the element reports
 * @param props.model - the model's name
 * @returns The composer
 */
export function Composer({ choice, view, model }: Readonly<ComposerProps>): React.JSX.Element {
    const { store, element } = useWorkspace();
    const draft = useWorkspaceState((state) => state.assistantDraft);
    const composerCalls = useWorkspaceState((state) => state.composerCalls);
    const spoken = useWorkspaceState((state) => state.assistantSpoken);
    // on reload: fresh: notice: a line about the last Talk press
    const [voiceLine, setVoiceLine] = useState<string | null>(null);
    const field = useRef<HTMLTextAreaElement>(null);
    const scope = useScope();
    useEffect(() => {
        const box = field.current;
        if (composerCalls > 0 && box !== null) {
            box.focus();
            // A field drawn with its words already in it holds the caret at 0; new words go after old.
            box.setSelectionRange(box.value.length, box.value.length);
        }
    }, [composerCalls]);
    const running = isRunning(view.status);
    const empty = draft.trim() === "";
    const question = view.questions.at(0);
    const asking = view.approvals.length === 0 && question !== undefined;
    const waiting = view.approvals.length > 0 || question !== undefined;
    const about =
        scope.kind === "selection"
            ? WORDS["assistant.composer.placeholder.selection"]
            : WORDS["assistant.composer.placeholder"];
    const placeholder = asking ? WORDS["assistant.composer.answer"] : about;
    const submitText = (text: string, said: { pointing?: AiPointing } | null): void => {
        if (element === null || running || text.trim() === "") {
            return;
        }
        if (asking) {
            void answerQuestion(element, store, choice, question.id, text, text);
            return;
        }
        void send(element, store, choice, text, {
            scope: scope.kind,
            ...(said === null ? {} : { via: "voice" as const, ...said }),
        });
    };
    const submit = (): void => {
        submitText(draft, spoken);
    };
    const sendName = running ? WORDS["assistant.stop"] : WORDS["assistant.send"];
    // Stop is a gray fill, never the accent: the accent stays on Send alone.
    let sendVariant = waiting ? "default" : "filled";
    if (running) {
        sendVariant = "light";
    }
    return (
        <div className="ws-assistant-foot">
            <div className="ws-assistant-box" data-panel-always="">
                <Textarea
                    ref={field}
                    variant="unstyled"
                    classNames={{ input: "ws-assistant-input" }}
                    aria-label={WORDS["assistant.composer.name"]}
                    placeholder={placeholder}
                    // The browser does not read a named field's placeholder, so its words describe it too.
                    aria-description={placeholder}
                    data-assistant-composer=""
                    // An emptied composer holds no edit of its own, so Mod+Z is the app's Undo.
                    data-committed={draft === "" ? "" : undefined}
                    autosize
                    minRows={1}
                    maxRows={6}
                    value={draft}
                    onChange={(event) => {
                        const text = event.currentTarget.value;
                        store.set({
                            assistantDraft: text,
                            assistantRefused: false,
                            // An erased transcript takes what was said, and pointed at, with it.
                            ...(text.trim() === "" ? { assistantSpoken: null } : {}),
                        });
                    }}
                    onKeyDown={(event) => {
                        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                            event.preventDefault();
                            submit();
                        } else if (event.key === "Escape" && view.status?.canCancel === true) {
                            event.preventDefault();
                            element?.cancelAiCommand();
                        }
                    }}
                />
                <Group gap={2} wrap="nowrap">
                    <Options choice={choice} scope={scope} running={running} model={model} />
                    <Group gap={4} wrap="nowrap" ml="auto">
                        <Talk
                            provider={providerDescriptor(choice.provider).plainName}
                            linked={view.linked}
                            onLine={setVoiceLine}
                            onHeard={(text, pointing) => {
                                if (choice.sendSpoken !== false) {
                                    submitText(text, { pointing });
                                }
                            }}
                        />
                        <Tooltip label={<TooltipShortcut label={sendName} shortcut={running ? "Esc" : "Enter"} />}>
                            <ActionIcon
                                className="ws-assistant-send"
                                radius="xl"
                                variant={sendVariant}
                                color={running ? "gray" : undefined}
                                aria-label={sendName}
                                aria-disabled={!running && empty}
                                aria-keyshortcuts={running ? "Escape" : "Enter"}
                                onClick={() => {
                                    if (running) {
                                        element?.cancelAiCommand();
                                    } else {
                                        submit();
                                    }
                                    field.current?.focus();
                                }}
                            >
                                {running ? (
                                    <GLYPHS.stop size={14} fill="currentColor" aria-hidden />
                                ) : (
                                    <GLYPHS.send size={14} aria-hidden />
                                )}
                            </ActionIcon>
                        </Tooltip>
                    </Group>
                </Group>
            </div>
            {/* Over the log's foot, so the line coming and going never moves the composer. */}
            {voiceLine === null ? null : (
                <Text size="xs" className="ws-assistant-voice">
                    {voiceLine}
                </Text>
            )}
        </div>
    );
}
