import "./assistant.css";

import { AdvancedButton, Popout, PopoutManager } from "@graphty/compact-mantine";
import {
    AI_PROVIDER_DESCRIPTORS,
    type AiProviderDescriptor,
    type AiProviderId,
    checkApiKeyShape,
} from "@graphty/graphty-element/catalog";
import {
    ActionIcon,
    Alert,
    Anchor,
    Button,
    Checkbox,
    Group,
    Input,
    Menu,
    PasswordInput,
    Select,
    Stack,
    Tabs,
    Text,
    Tooltip,
} from "@mantine/core";
import React, { useEffect, useId, useRef, useState } from "react";

import type { PageCommit } from "../assistant-door/AssistantPlace";
import { goToComposer } from "../assistant-door/commands";
import {
    type AssistantChoice,
    effortOf,
    providerDescriptor,
    useAssistantChoice,
    writeAssistantChoice,
} from "../assistant-door/provider";
import { GLYPHS } from "../glyphs";
import { useWorkspace, useWorkspaceState } from "../state/WorkspaceContext";
import { failureOf, link, linked, unlink } from "./connection";
import { PROVIDER_PAGES } from "./providerPages";
import { endWords, keyHelpWords, keyShapeWords, providerWords, WORDS } from "./words";

/** What a reader can pick: the test stand-in and the in-browser model, not drawn until it works, stay out. */
const PROVIDERS = AI_PROVIDER_DESCRIPTORS.filter((entry) => !entry.testOnly && entry.id !== "webllm");
/** Where the Provider field starts. */
const FIRST_PROVIDER: AiProviderId = "google";
/**
 * The app's own pick where it differs from the element's default model: GPT-5.4 mini answered the
 * assistant's walk right where GPT-4o did not, and as fast. Claude Haiku 5.5 colored just the
 * largest community where Haiku 4.5 colored them all in two walks of three. The older models stay
 * in the list.
 */
const APP_MODELS: Partial<Record<AiProviderId, string>> = { openai: "gpt-5.4-mini", anthropic: "claude-haiku-5-5" };

/**
 * The model the Model field starts at for a provider.
 * @param provider - the provider.
 * @returns the model id.
 */
function startingModel(provider: AiProviderDescriptor): string {
    return APP_MODELS[provider.id] ?? provider.defaultModel;
}

/**
 * The models a provider offers that can use the assistant's tools.
 * @param provider - the provider.
 * @returns the select's rows.
 */
function modelRows(provider: AiProviderDescriptor): readonly { value: string; label: string }[] {
    return provider.models
        .filter((model) => model.supportsTools)
        .map((model) => ({ value: model.id, label: model.plainName }));
}

/**
 * The key field's (?) button: a click popover with the steps to make a key and the key page's link,
 * the page's one link to it.
 * A click, not a hover, so touch and the keyboard open it; Escape closes it.
 * @param props - Component props
 * @param props.id - the provider's id
 * @param props.provider - the provider's name
 * @param props.page - its key page
 * @param props.onOpenChange - called as it opens or closes
 * @returns The button, or nothing for a provider with no help
 */
function KeyHelp({
    id,
    provider,
    page,
    onOpenChange,
}: Readonly<{
    id: string;
    provider: string;
    page: string;
    onOpenChange?: (open: boolean) => void;
}>): React.JSX.Element | null {
    const help = keyHelpWords(id, provider);
    // Gone while open (another provider picked), it no longer holds Esc for itself.
    useEffect(
        () => () => {
            onOpenChange?.(false);
        },
        [onOpenChange],
    );
    if (help === null) {
        return null;
    }
    return (
        // Its own floating layer, as each pop-out place in the app has.
        <PopoutManager>
            <Popout onOpenChange={onOpenChange}>
                <Popout.Trigger>
                    <Tooltip label={help.name}>
                        <ActionIcon variant="subtle" color="gray" size="xs" aria-label={help.name}>
                            <GLYPHS.unknown size={12} aria-hidden />
                        </ActionIcon>
                    </Tooltip>
                </Popout.Trigger>
                <Popout.Panel
                    width={260}
                    placement="bottom"
                    alignment="start"
                    header={{ variant: "title", title: help.name }}
                    closeLabel={WORDS["assistant.close"]}
                >
                    <Popout.Content>
                        <Stack gap={6}>
                            <ol className="ws-assistant-key-steps">
                                {help.steps.map((step) => (
                                    <li key={step}>
                                        <Text size="xs">{step}</Text>
                                    </li>
                                ))}
                            </ol>
                            <Text size="xs" c="dimmed">
                                {help.note}
                            </Text>
                            <Anchor href={page} target="_blank" rel="noreferrer" size="xs">
                                {WORDS["assistant.key-help.open"]}
                            </Anchor>
                        </Stack>
                    </Popout.Content>
                </Popout.Panel>
            </Popout>
        </PopoutManager>
    );
}

/**
 * Settings' AI provider section (design 4.2): the capability's one home. The element keeps the key.
 * @param props - Component props
 * @param props.onSaved - called as Save closes Settings
 * @param props.commit - set to what Settings' Done runs: Save, when the page holds something unsaved
 * @param props.onPopoutOpen - called as the key help opens or closes
 * @returns The section
 */
export default function AiProviderSection({
    onSaved,
    commit,
    onPopoutOpen,
}: Readonly<{ onSaved: () => void; commit?: PageCommit; onPopoutOpen?: (open: boolean) => void }>): React.JSX.Element {
    const { store, element } = useWorkspace();
    const links = useWorkspaceState((state) => state.assistantLinks);
    const saved = useAssistantChoice();
    // on reload: fresh: derived: starts at the saved choice; a provider picked and not saved is one menu pick
    const [provider, setProvider] = useState<AiProviderId>(
        PROVIDERS.find((entry) => entry.id === saved?.provider)?.id ?? FIRST_PROVIDER,
    );
    const descriptor = providerDescriptor(provider);
    // on reload: fresh: derived: starts at the saved choice; a model picked and not saved is one menu pick
    const [model, setModel] = useState(
        saved?.provider === provider ? saved.model : startingModel(providerDescriptor(FIRST_PROVIDER)),
    );
    // Effort's one home is the composer's options: Save keeps the level picked there for the same
    // model, and a new provider or model starts at the model's default.
    const kept = saved?.provider === provider && saved.model === model ? saved.effort : undefined;
    const shownEffort = effortOf({ provider, model, effort: kept });
    // on reload: fresh: secret: an API key typed and not saved is never written to storage
    const [key, setKey] = useState("");
    // on reload: fresh: derived: starts at the saved choice
    const [remember, setRemember] = useState(saved?.remember ?? false);
    // on reload: fresh: notice: why the last Save failed
    const [problem, setProblem] = useState<string | null>(null);
    // on reload: fresh: pointer: an open confirm closes
    const [confirming, setConfirming] = useState(false);
    // on reload: fresh: pointer: an open menu closes
    const [menuOpen, setMenuOpen] = useState(false);
    // The "..." menu and its confirm each hold Esc while open. Mantine closes the menu after its
    // item opened the confirm, so the two are told to Settings together, never one after the other.
    useEffect(() => {
        onPopoutOpen?.(menuOpen || confirming);
    }, [menuOpen, confirming, onPopoutOpen]);
    // on reload: fresh: read: whether graphty-element holds a key for the provider, read again
    const [keySaved, setKeySaved] = useState(false);
    const keyField = useRef<HTMLInputElement>(null);
    const keyFieldId = useId();
    // A run that ended out of credit on this provider warns here too, until the next run or a new key clears it.
    const ended = useWorkspaceState((state) => state.assistantEnded);
    const saveButton = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (element !== null && saved !== null) {
            linked(element, store, saved).catch((error: unknown) => {
                const failed = failureOf(error, "AI_NOT_ENABLED");
                setProblem(endWords(failed.code, failed.params, saved.provider, false)?.line ?? null);
            });
        }
    }, [element, store, saved]);
    useEffect(() => {
        setKeySaved(element?.getApiKeyManager()?.hasKey(provider) === true);
    }, [element, provider, links, saved]);
    const words = providerWords(descriptor.plainName);
    const more = useRef<HTMLButtonElement>(null);
    const keyPage = PROVIDER_PAGES[provider]?.key;
    const outOfCredit =
        ended?.code === "AI_PROVIDER_ERROR" && (ended.params.provider ?? saved?.provider) === provider
            ? endWords(ended.code, ended.params, provider, false)
            : null;
    const checkKey = (typed: string): string | null =>
        keyShapeWords(checkApiKeyShape(provider, typed), descriptor.plainName);

    const save = async (): Promise<void> => {
        if (element === null) {
            return;
        }
        const typed = key.trim();
        const needsKey = descriptor.requiresKey && (typed !== "" || !keySaved);
        const line = needsKey ? checkKey(typed) : null;
        setProblem(line);
        if (line !== null) {
            keyField.current?.focus();
            return;
        }
        const choice: AssistantChoice = {
            provider,
            model,
            remember,
            ...(shownEffort === undefined ? {} : { effort: shownEffort }),
            ...(saved?.sendSpoken === undefined ? {} : { sendSpoken: saved.sendSpoken }),
        };
        try {
            await link(element, store, choice, typed === "" ? undefined : typed);
            writeAssistantChoice(choice);
        } catch (error) {
            const failed = failureOf(error, "AI_CONFIG_INVALID");
            setProblem(endWords(failed.code, failed.params, provider, false)?.line ?? null);
            keyField.current?.focus();
            return;
        }
        onSaved();
        store.set({ dialog: null, assistantEnded: null });
        goToComposer(store);
    };

    const unsaved =
        key.trim() !== "" ||
        (saved !== null &&
            (saved.provider !== provider ||
                saved.model !== model ||
                saved.remember !== remember ||
                effortOf(saved) !== shownEffort));
    useEffect(() => {
        if (commit === undefined) {
            return undefined;
        }
        commit.current = unsaved
            ? async () => {
                  await save();
                  return true;
              }
            : null;
        return () => {
            commit.current = null;
        };
    });

    const forget = async (): Promise<void> => {
        if (element === null) {
            return;
        }
        unlink(element);
        await element.forgetAiKeys();
        writeAssistantChoice(null);
        store.set({ assistantEnded: null });
        setKey("");
        setKeySaved(false);
    };

    const deleteAll = async (): Promise<void> => {
        if (element === null) {
            return;
        }
        await element.clearAiHistory();
        store.set({ assistantEnded: null });
        confirm(false);
    };
    // The confirm is its own pop-over beside "...", and holds Esc for itself as the key help does.
    const confirm = (open: boolean): void => {
        setConfirming(open);
    };

    return (
        // The provider is the page's defining one-of: each changes the models, the key and its help,
        // so it is a tab strip at the top (the input rules). ponytail: three providers; at six or
        // more the rules want a drop-down here.
        <Tabs
            value={provider}
            onChange={(picked) => {
                const next = PROVIDERS.find((entry) => entry.id === picked);
                if (next !== undefined) {
                    setProvider(next.id);
                    setModel(startingModel(next));
                    setKey("");
                    setProblem(null);
                }
            }}
        >
            <Tabs.List aria-label={WORDS["assistant.provider.provider"]} mb="sm">
                {PROVIDERS.map((entry) => (
                    <Tabs.Tab key={entry.id} value={entry.id}>
                        {entry.plainName}
                    </Tabs.Tab>
                ))}
            </Tabs.List>
            <Tabs.Panel value={provider}>
                <Stack gap="sm">
                    <Select
                        label={WORDS["assistant.provider.model"]}
                        size="xs"
                        allowDeselect={false}
                        value={model}
                        data={modelRows(descriptor)}
                        onChange={(picked) => {
                            if (picked !== null) {
                                setModel(picked);
                            }
                        }}
                    />
                    {outOfCredit?.billing === undefined ? null : (
                        <Alert color="yellow" role="note" p="xs" icon={<GLYPHS.warning size={14} aria-hidden />}>
                            <Stack gap={4} align="flex-start">
                                <Text size="xs">{outOfCredit.line}</Text>
                                <Anchor href={outOfCredit.billing} target="_blank" rel="noreferrer" size="xs">
                                    {WORDS["assistant.add-credit"]}
                                </Anchor>
                            </Stack>
                        </Alert>
                    )}
                    <Stack gap={4}>
                        {/* The label sits beside the (?) button, not around it, so the field's name stays "API key". */}
                        <Group gap={2} wrap="nowrap">
                            <Input.Label htmlFor={keyFieldId} size="xs">
                                {WORDS["assistant.provider.key"]}
                            </Input.Label>
                            {keyPage === undefined || !descriptor.requiresKey ? null : (
                                <KeyHelp
                                    id={provider}
                                    provider={descriptor.plainName}
                                    page={keyPage}
                                    onOpenChange={onPopoutOpen}
                                />
                            )}
                        </Group>
                        <PasswordInput
                            ref={keyField}
                            id={keyFieldId}
                            visibilityToggleButtonProps={{ tabIndex: 0 }}
                            size="xs"
                            autoComplete="off"
                            placeholder={keySaved ? WORDS["assistant.provider.key-saved"] : undefined}
                            value={key}
                            error={problem}
                            onChange={(event) => {
                                setKey(event.currentTarget.value);
                                setProblem(null);
                            }}
                            onBlur={(event) => {
                                // Save checks the key itself: a line drawn on the way to Save moves Save from under the press.
                                if (key.trim() !== "" && event.relatedTarget !== saveButton.current) {
                                    setProblem(checkKey(key.trim()));
                                }
                            }}
                        />
                    </Stack>
                    <Checkbox
                        label={WORDS["assistant.provider.remember"]}
                        description={WORDS["assistant.provider.remember-note"]}
                        checked={remember}
                        onChange={(event) => {
                            setRemember(event.currentTarget.checked);
                        }}
                    />
                    <Stack gap={4}>
                        <Text size="xs">{words.disclosure}</Text>
                        <Text size="xs">{WORDS["assistant.provider.history-note"]}</Text>
                    </Stack>
                    <Group gap={6}>
                        <Button
                            ref={saveButton}
                            size="xs"
                            onClick={() => {
                                void save();
                            }}
                        >
                            {WORDS["assistant.provider.save"]}
                        </Button>
                        {/* The less common actions, under "..." (the input rules); its confirm opens beside it. */}
                        <Menu position="right-start" onChange={setMenuOpen}>
                            <Menu.Target>
                                <AdvancedButton
                                    ref={more}
                                    label={WORDS["assistant.provider.more"]}
                                    icon={<GLYPHS.more size={14} aria-hidden />}
                                />
                            </Menu.Target>
                            <Menu.Dropdown>
                                {keySaved ? (
                                    <Menu.Item
                                        onClick={() => {
                                            void forget();
                                        }}
                                    >
                                        {WORDS["assistant.provider.forget"]}
                                    </Menu.Item>
                                ) : null}
                                <Menu.Item
                                    onClick={() => {
                                        confirm(true);
                                    }}
                                >
                                    {`${WORDS["assistant.provider.delete-all"]}...`}
                                </Menu.Item>
                            </Menu.Dropdown>
                        </Menu>
                        {/* Delete all asks in its own pop-over beside "...", never in place of the Save line. */}
                        <PopoutManager>
                            <Popout opened={confirming} onOpenChange={confirm}>
                                <Popout.Panel
                                    width={220}
                                    anchorX={more}
                                    anchorY={more}
                                    placement="right"
                                    alignment="end"
                                    header={{ variant: "title", title: WORDS["assistant.provider.delete-all-confirm"] }}
                                    closeLabel={WORDS["assistant.close"]}
                                >
                                    <Popout.Content>
                                        <Group gap={6}>
                                            <Button
                                                size="compact-xs"
                                                variant="default"
                                                onClick={() => {
                                                    void deleteAll();
                                                }}
                                            >
                                                {WORDS["assistant.provider.delete-all-yes"]}
                                            </Button>
                                            <Button
                                                size="compact-xs"
                                                variant="default"
                                                onClick={() => {
                                                    confirm(false);
                                                }}
                                            >
                                                {WORDS["assistant.provider.delete-all-no"]}
                                            </Button>
                                        </Group>
                                    </Popout.Content>
                                </Popout.Panel>
                            </Popout>
                        </PopoutManager>
                    </Group>
                </Stack>
            </Tabs.Panel>
        </Tabs>
    );
}
