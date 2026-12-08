import { DataRow, FileSource, PanelField, Popout, useFileDrop } from "@graphty/compact-mantine";
import { type CodedFact, type GraphSession, GraphtyError, type PartAnswer } from "@graphty/graphty-element/session";
import { Button, Group, Input, Loader, Stack, Text, Tooltip } from "@mantine/core";
import React, { useEffect, useMemo, useRef, useState } from "react";

import { modelName } from "../canvas/models";
import { GLYPHS } from "../glyphs";
import { useWorkspace } from "../state/WorkspaceContext";
import { closedBy } from "./closedBy";
import { chipLine, middleCut, modelChip, roleWord } from "./modelWords";
import { CUSTOM_MODEL, logUnexpected } from "./words";

/** The pop-over's width: room for a part's name and its address. */
const WIDTH = 280;

/**
 * The model's main file name, as graphty-element's record of what the layer names gives it (a
 * waiting model's record carries it too), else the app's name for it.
 * @param session - the element's session.
 * @param modelRef - what the layer names.
 * @returns the file name, "police.glb".
 */
function mainFile(session: GraphSession, modelRef: string): string {
    const path = session.assets.find(modelRef)?.path;
    return path === undefined ? modelName(session, modelRef) : (path.split("/").pop() ?? path);
}

/**
 * Says a part row that appears while the pop-over is open (design 13.9): a supplied file that names
 * another part, such as a .gltf's .bin, adds its row.
 * @param parts - what the model waits for now.
 * @param opened - whether the pop-over is open.
 */
function useNewParts(parts: readonly CodedFact[], opened: boolean): void {
    const { store } = useWorkspace();
    const seen = useRef<ReadonlySet<string> | null>(null);
    useEffect(() => {
        const names = new Set(parts.map((p) => String(p.params.name ?? "")));
        const before = seen.current;
        seen.current = opened ? names : null;
        if (before === null || !opened) {
            return;
        }
        const added = [...names].filter((name) => name !== "" && !before.has(name));
        if (added.length > 0) {
            store.set({ announcement: added.map((name) => `${name.split("/").pop() ?? name} needed`).join(", ") });
        }
    }, [parts, opened, store]);
}

/** Props for PartsPopover. */
interface PartsPopoverProps {
    /** Whether it is open. */
    readonly opened: boolean;
    /** The row it opens beside. */
    readonly anchor: React.RefObject<HTMLElement | null>;
    /** What the layer's `node.model` names, which `assets.supply` takes. */
    readonly modelRef: string;
    /** What the model is waiting for: its `E_MODEL_MISSING_FILE`, `E_MODEL_PART_AMBIGUOUS` and `E_MODEL_AMBIGUOUS`, in order. */
    readonly parts: readonly CodedFact[];
    /** Closed by the reader, by Escape or its close button. */
    readonly onClose: () => void;
}

/**
 * What a call to `supply` that threw is, as a chip's fact.
 * @param error - what it threw.
 * @returns the fact.
 */
function thrown(error: unknown): CodedFact {
    return error instanceof GraphtyError
        ? { code: error.code, params: error.details as CodedFact["params"] }
        : { code: "E_MODEL_PARSE", params: {} };
}

/**
 * The glyph for a part's role.
 * @param props - Component props
 * @param props.role - `params.role`.
 * @returns the glyph.
 */
export function RoleGlyph({ role }: Readonly<{ role: unknown }>): React.JSX.Element {
    if (role === "texture") {
        return <GLYPHS.picture size={14} aria-hidden />;
    }
    if (role === "materials" || role === "other") {
        return <GLYPHS.file size={14} aria-hidden />;
    }
    return <GLYPHS.model size={14} aria-hidden />;
}

/** Props for PartRow. */
interface PartRowProps {
    /** The part the model is waiting for. */
    readonly part: CodedFact;
    /** The first row takes focus when the pop-over opens. */
    readonly first: boolean;
    /** Hands the answer to graphty-element; resolves with the problems about this part. */
    readonly supply: (answer: PartAnswer) => Promise<readonly CodedFact[]>;
    /** Says that Escape took back typed text. */
    readonly onDiscard: () => void;
    /**
     * The set's files nothing names: for a missing part, Use file comes first and its address
     * waits behind Address... (the file was most likely renamed). Default: none.
     */
    readonly unused?: readonly string[];
}

/** What a part row's controls need. */
interface PartControlsProps {
    readonly part: CodedFact;
    /** The part's name as the model names it (its path in the set), or "Model" for a set of several models. */
    readonly name: string;
    /** What the reader calls it: the name's last part, file name alone. */
    readonly label: string;
    readonly first: boolean;
    readonly url: string;
    readonly answer: (given: PartAnswer) => void;
    readonly onDiscard: () => void;
    readonly unused: readonly string[];
}

/**
 * Which file a part, or the model, is, when several could be: a select of the candidates.
 * @param props - Component props
 * @param props.part - the part
 * @param props.name - its name, as the model names it
 * @param props.label - the name the reader reads and hears
 * @param props.first - takes focus on open
 * @param props.answer - hands the choice over
 * @returns The controls
 */
function WhichFile({ part, name, label, first, answer }: Readonly<PartControlsProps>): React.JSX.Element {
    const main = part.code === "E_MODEL_AMBIGUOUS";
    const candidates = (part.params.candidates ?? []) as readonly string[];
    const more = typeof part.params.more === "number" ? part.params.more : 0;
    return (
        <>
            <Group gap={4} wrap="nowrap">
                <PanelField
                    label={main ? "Which file is the model" : `Which file is ${label}`}
                    kind="select"
                    width="fill"
                    value={null}
                    placeholder="Choose"
                    data={candidates.map((c) => ({ value: c, label: c }))}
                    data-autofocus={first ? true : undefined}
                    onChange={(next) => {
                        answer(main ? { main: String(next) } : { name, use: String(next) });
                    }}
                />
                {more > 0 ? <Text size="xs">{`+${String(more)} more`}</Text> : null}
            </Group>
            <LoadWithout part={part} name={name} label={label} answer={answer} />
        </>
    );
}

/**
 * The ways to hand a missing part over: compact-mantine's file loader as a row (its address, its
 * Choose button, and a drop on it), Use file first when files of the set nothing names may be it,
 * and Load without it when it may be left out.
 * @param props - Component props
 * @param props.part - the part
 * @param props.name - its name, as the model names it
 * @param props.label - the name the reader reads and hears
 * @param props.first - takes focus on open
 * @param props.url - the address the field shows
 * @param props.answer - hands the part over
 * @param props.onDiscard - says Escape took the typing back
 * @param props.unused - the set's files nothing names
 * @returns The controls
 */
function SupplyPart({
    part,
    name,
    label,
    first,
    url,
    answer,
    onDiscard,
    unused,
}: Readonly<PartControlsProps>): React.JSX.Element {
    return (
        <>
            {unused.length > 0 ? (
                <PanelField
                    label={`File for ${label}`}
                    kind="select"
                    width="fill"
                    value={null}
                    placeholder={CUSTOM_MODEL.useFile}
                    data={unused.map((file) => ({ value: file, label: file }))}
                    data-autofocus={first ? true : undefined}
                    onChange={(next) => {
                        answer({ name, use: String(next) });
                    }}
                />
            ) : null}
            <FileSource
                submitOnBlur
                variant="row"
                url
                autoFocus={first && unused.length === 0}
                label={`Choose ${label}`}
                chooseGlyph="fileUpload"
                placeholder={CUSTOM_MODEL.partAddressOrDrop(label)}
                urlLabel={CUSTOM_MODEL.partAddress(label)}
                dropLabel={CUSTOM_MODEL.dropPart(label)}
                // on reload: fresh: derived: the address graphty-element names for the part, or the one an error suggested
                defaultValue={url}
                onDiscard={onDiscard}
                onFiles={([file]) => {
                    answer({ name, file });
                }}
                onUrl={(address) => {
                    answer({ name, url: address });
                }}
            />
            <LoadWithout part={part} name={name} label={label} answer={answer} />
        </>
    );
}

/**
 * Load without it, for a part the model may be drawn without (a picture or a material).
 * @param props - Component props
 * @param props.part - the part
 * @param props.name - its name, as the model names it
 * @param props.label - the name the reader reads and hears
 * @param props.answer - hands the skip over
 * @returns The button, or nothing for a part the model needs
 */
function LoadWithout({
    part,
    name,
    label,
    answer,
}: Readonly<Pick<PartControlsProps, "part" | "name" | "label" | "answer">>): React.JSX.Element | null {
    if (part.params.optional !== true) {
        return null;
    }
    return (
        <Group gap={4}>
            <Tooltip label={`Load without ${label}`}>
                <Button
                    size="compact-xs"
                    variant="default"
                    aria-label={`Load without ${label}`}
                    onClick={() => {
                        answer({ name, skip: true });
                    }}
                >
                    Load without it
                </Button>
            </Tooltip>
        </Group>
    );
}

/**
 * What the element said about a part just handed over, with Retry for an address not reached and
 * Use file address for a web page that names its file.
 * @param props - Component props
 * @param props.errors - the problems about this part
 * @param props.onRetry - hands the last answer over again, when there is one
 * @param props.onUseAddress - fills in the file's own address
 * @returns The errors and buttons, or nothing
 */
function PartErrors({
    errors,
    onRetry,
    onUseAddress,
}: Readonly<{
    errors: readonly CodedFact[];
    onRetry: (() => void) | undefined;
    onUseAddress: (url: string) => void;
}>): React.JSX.Element | null {
    if (errors.length === 0) {
        return null;
    }
    const suggested = errors.find((e) => e.code === "E_MODEL_WEB_PAGE")?.params.suggested;
    return (
        <Group gap={4}>
            {/* Said as a field's error is, under the part's field: no chip. */}
            {errors.map((fact) => (
                <Input.Error key={fact.code}>{chipLine(fact)}</Input.Error>
            ))}
            {errors.some((e) => e.code === "E_MODEL_FETCH") && onRetry !== undefined ? (
                <Button size="compact-xs" variant="default" onClick={onRetry}>
                    Retry
                </Button>
            ) : null}
            {typeof suggested === "string" ? (
                <Button
                    size="compact-xs"
                    variant="default"
                    onClick={() => {
                        onUseAddress(suggested);
                    }}
                >
                    Use file address
                </Button>
            ) : null}
        </Group>
    );
}

/**
 * One part a model is waiting for, as a Figma property row: its name, its kind, and the ways to
 * hand it over (an address, a file, a drop on its file loader, or drawing without it when it may be
 * left out). An ambiguous part offers the files it could be; a set of several models offers which one.
 * @param props - Component props
 * @param props.part - the part
 * @param props.first - takes focus on open
 * @param props.supply - hands an answer over
 * @param props.onDiscard - says typed text was taken back
 * @param props.unused - the set's files nothing names, offered as Use file
 * @returns The row
 */
export function PartRow({ part, first, supply, onDiscard, unused = [] }: Readonly<PartRowProps>): React.JSX.Element {
    // A part the model names by an address graphty-element did not fetch (another site the reader
    // declined, or local files) comes with it filled in, so loading it from there is one click.
    // on reload: fresh: derived: the address graphty-element names for the part, or the one an error suggested
    const [url, setUrl] = useState(typeof part.params.url === "string" ? part.params.url : "");
    // on reload: fresh: in flight: a part being handed to graphty-element, which a reload ends
    const [busy, setBusy] = useState(false);
    // on reload: fresh: notice: why the last part given was refused
    const [errors, setErrors] = useState<readonly CodedFact[]>([]);
    // on reload: fresh: in flight: the last part given, for Retry beside its refusal
    const [last, setLast] = useState<PartAnswer | null>(null);
    const main = part.code === "E_MODEL_AMBIGUOUS";
    const name = main ? "Model" : String(part.params.name);
    // The full path is the tooltip; every name the reader hears or reads is the file's own.
    const label = name.split("/").pop() ?? name;
    const answer = (given: PartAnswer): void => {
        setBusy(true);
        setErrors([]);
        setLast(given);
        supply(given)
            .then(setErrors)
            .catch((error: unknown) => {
                setErrors([thrown(error)]);
            })
            .finally(() => {
                setBusy(false);
            });
    };
    const controls: PartControlsProps = { part, name, label, first, url, answer, onDiscard, unused };

    return (
        <div // eslint-disable-line jsx-a11y/prefer-tag-over-role -- an ARIA group naming one part's controls; a fieldset would draw its own border and legend
            className="ws-part-row"
            role="group"
            aria-label={label}
            aria-busy={busy || undefined}
        >
            <Group gap={4} wrap="nowrap">
                <RoleGlyph role={main ? "geometry" : part.params.role} />
                <Text size="xs" fw={600} title={name} className="ws-part-name">
                    {middleCut(label)}
                </Text>
                <Text size="xs" c="var(--cm-text-secondary)">
                    {main ? "Model" : roleWord(part.params.role)}
                </Text>
                {busy ? <Loader size={12} aria-label={`Loading ${label}`} /> : null}
            </Group>
            {main || part.code === "E_MODEL_PART_AMBIGUOUS" ? (
                <WhichFile {...controls} />
            ) : (
                <SupplyPart {...controls} />
            )}
            <PartErrors
                errors={errors}
                onRetry={
                    last === null
                        ? undefined
                        : () => {
                              answer(last);
                          }
                }
                onUseAddress={(suggested) => {
                    setUrl(suggested);
                    setErrors([]);
                }}
            />
        </div>
    );
}

/**
 * The Parts pop-over (node-models design 13.9), opened by the Shape field's Parts button: one
 * row per part the model waits for, in graphty-element's order. Files dropped anywhere outside a
 * row go to the element with no name, which matches each by its path, then its base name. A row
 * leaves when its part is in; the pop-over closes when the last one has.
 * @param props - Component props
 * @param props.opened - whether it is open
 * @param props.anchor - the row it opens beside
 * @param props.modelRef - what the layer names
 * @param props.parts - what the model waits for
 * @param props.onClose - closed by the reader
 * @returns The pop-over
 */
export function PartsPopover({
    opened,
    anchor,
    modelRef,
    parts,
    onClose,
}: Readonly<PartsPopoverProps>): React.JSX.Element | null {
    const { session, store } = useWorkspace();
    // on reload: fresh: notice: the files dropped that no part takes
    const [unused, setUnused] = useState<readonly CodedFact[]>([]);
    // Its content mounts only while open, in a portal: the drop target is the element itself.
    // on reload: fresh: read: the pop-over's own box, handed up as it mounts
    const [node, setNode] = useState<HTMLDivElement | null>(null);
    const target = useMemo(() => ({ current: node }), [node]);
    useNewParts(parts, opened);
    const dropAnywhere = (files: readonly File[]): void => {
        if (session === null) {
            return;
        }
        setUnused([]);
        void (async () => {
            const notes: CodedFact[] = [];
            for (const file of files) {
                const after = await session.assets.supply(modelRef, { file }).catch((error: unknown) => {
                    logUnexpected("assets.supply", error, []);
                    return undefined;
                });
                notes.push(
                    ...(after?.problems ?? []).filter(
                        (p) => p.code === "W_MODEL_PART_UNUSED" && p.params.fileName === file.name,
                    ),
                );
            }
            setUnused(notes);
        })();
    };
    // A drop outside a row's file loader goes to the element, which matches each file by name.
    const { over } = useFileDrop(
        target,
        (files) => {
            dropAnywhere(files);
        },
        { folders: true, disabled: session === null },
    );
    if (session === null) {
        return null;
    }
    const title = mainFile(session, modelRef);
    // Each part by its name, so a part that arrives is announced by the name the reader saw.
    const supply = async (answer: PartAnswer): Promise<readonly CodedFact[]> => {
        const named = "name" in answer && answer.name !== undefined ? answer.name : undefined;
        const after = await session.assets.supply(modelRef, answer);
        const still = after.problems.some((p) => p.code === "E_MODEL_MISSING_FILE" && p.params.name === named);
        if (named !== undefined && !still && !("skip" in answer)) {
            store.set({ announcement: `${named.split("/").pop() ?? named} added` });
        }
        return after.problems.filter((p) => p.params.part !== undefined && p.params.part === named);
    };

    return (
        <Popout opened={opened} onOpenChange={closedBy(onClose)}>
            <Popout.Panel width={WIDTH} anchorY={anchor} header={{ variant: "title", title }}>
                <Popout.Content>
                    <Stack
                        gap={8}
                        ref={setNode}
                        className="ws-parts"
                        data-testid="parts-popover"
                        data-over={over || undefined}
                    >
                        {parts.map((part, index) => (
                            <PartRow
                                key={`${part.code}:${String(part.params.name ?? "main")}`}
                                part={part}
                                first={index === 0}
                                supply={supply}
                                onDiscard={() => {
                                    store.set({ announcement: "Address discarded" });
                                }}
                            />
                        ))}
                        <Text size="xs" c="var(--cm-text-secondary)">
                            Drop files here
                        </Text>
                        {unused.map((fact) => {
                            const { word, tip } = modelChip(fact);
                            return <DataRow key={String(fact.params.fileName)} stat name={word} value={tip} />;
                        })}
                    </Stack>
                </Popout.Content>
            </Popout.Panel>
        </Popout>
    );
}
