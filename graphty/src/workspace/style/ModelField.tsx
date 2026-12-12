/**
 * The node models part of a property line (issue #3396): the Shape field holding a
 * model in place of a built-in shape, with its Models, Model settings and Parts pop-overs, and
 * Fill's Picture line with its Picture pop-over. `Field` asks `useAssetLine` and draws what it
 * returns in place of its own; on any other line it returns nothing.
 */

import { Popout, PopoutButton } from "@graphty/compact-mantine";
import type { ChannelDescriptor } from "@graphty/graphty-element/catalog";
import type { Channel, ChannelValue } from "@graphty/graphty-element/schema";
import type { TransactionScope } from "@graphty/graphty-element/session";
import { Tooltip } from "@mantine/core";
import React, { useCallback, useState } from "react";

import { modelName, pictureName, useModelStates } from "../canvas/models";
import { GLYPHS } from "../glyphs";
import { useWorkspace, useWorkspaceState } from "../state/WorkspaceContext";
import { CustomModelDialog, type ModelDraft } from "./CustomModelDialog";
import { ImageField } from "./ImageField";
import { ModelProblems } from "./ModelProblems";
import { ModelSettings } from "./ModelSettings";
import { ModelsPopover } from "./ModelsPopover";
import { modelProblemLines } from "./modelWords";
import { ValueListbox } from "./parts/ValueListbox";
import type { RowContext } from "./PropertyRow";
import { layerWord, lineIn, removeLine, without, writeIn, writeLine } from "./row";
import { ShaderEditorDialog } from "./ShaderEditorDialog";
import { focusSectionNext } from "./useFocusLine";
import { shaderHidden } from "./v2/drawn";
import { currentMember, familyOf, membersOf, pickReplace, replaceUse, switchMember } from "./v2/families";
import { ModelValueField, ValueField } from "./ValueField";
import {
    CUSTOM_MODEL,
    failureWords,
    fieldName,
    GALLERY_WORDS,
    MODEL_CHANNELS,
    MODEL_PICK,
    MODEL_TILE,
    NEW_REPLACE_PICK,
    PICTURE_WORD,
    REPLACE_PICK,
    SHAPE_LIST_SECTIONS,
    valueWords,
} from "./words";

/** The Model settings pop-over's width, as every Style panel pop-over. */
const POPOUT_WIDTH = 240;

/** What node models draw in a property line, in place of the line's own. */
export interface AssetLine {
    /** The field's accessible name, when not the property's own ("Node picture"). */
    readonly name?: string;
    /** The label column's word, when not the property's own ("Picture"). */
    readonly label?: string;
    /**
     * What the Shape line draws in place of a built-in shape, if anything: the model its own layer names, or (Style
     * panel v2) the shader drawn in the shapes' place.
     */
    readonly model?: string;
    /** The Shape list's Model... entry. */
    readonly extraChoices?: React.ComponentProps<typeof ValueField>["extraChoices"];
    /**
     * Takes a picked choice first: Model... opens the Models pop-over, and a built-in shape picked
     * while a model is set takes the model off. False leaves the write to the line.
     */
    readonly pick: (value: ChannelValue) => boolean;
    /** The value control, in place of the line's own. */
    readonly control?: React.ReactNode;
    /** Whether the vary column is node models' (Model settings, or empty for Picture). */
    readonly ownsVary: boolean;
    /** The vary column's contents, when `ownsVary`. */
    readonly varySlot?: React.ReactNode;
    /** The minus, in place of the line's own. */
    readonly remove?: () => void;
    /** What it draws under the line: the model's chips and the pop-overs. */
    readonly extras: React.ReactNode;
}

/** What `useAssetLine` needs of its line. */
interface AssetLineArgs {
    readonly ctx: RowContext;
    readonly descriptor: ChannelDescriptor;
    readonly pending: boolean;
    readonly box: React.RefObject<HTMLDivElement | null>;
    readonly onCancel: (() => void) | undefined;
    /** Says a refused write. */
    readonly fail: (error: unknown) => void;
}

/** The line, with the workspace store its words go to. */
interface LineHelpers extends AssetLineArgs {
    readonly store: ReturnType<typeof useWorkspace>["store"];
}

/**
 * The values a row's model is drawn with: its color and its model settings, where the row sets
 * them to a value (a binding varies by node, so no one picture shows it).
 * @param ctx - the row.
 * @returns the values, by channel.
 */
function modelStyleOf(ctx: RowContext): ModelDraft {
    const channels: readonly Channel[] = [
        "node.color",
        "node.texture",
        "node.wireframe",
        ...MODEL_CHANNELS.filter((c) => c !== "node.model"),
    ];
    return Object.fromEntries(
        channels.flatMap((channel) => {
            const value = lineIn(ctx, channel)?.value;
            return value === undefined ? [] : [[channel, value]];
        }),
    );
}

/**
 * The model a Shape line's own layer names, if any.
 * @param ctx - the row.
 * @param channel - the line's property.
 * @returns the line naming it and what it names, or nothing.
 */
function modelOf(ctx: RowContext, channel: Channel): { line: ReturnType<typeof lineIn>; ref?: string } {
    const line = channel === "node.shape" ? lineIn(ctx, "node.model") : undefined;
    const ref = typeof line?.value === "string" ? line.value : undefined;
    return { line, ref };
}

/**
 * The node models part of a property line: see the file's comment. Called on every
 * line, before it decides whether it draws; it returns nothing for a line that is not Shape or
 * Picture.
 * @param args - the line.
 * @returns what the line draws in place of its own, or undefined.
 */
export function useAssetLine(args: AssetLineArgs): AssetLine | undefined {
    const { ctx, descriptor, pending, box } = args;
    const { store } = useWorkspace();
    const line: LineHelpers = { ...args, store };
    const { session } = ctx;
    const { channel } = descriptor;
    const { ref: model } = modelOf(ctx, channel);
    // on reload: fresh: pointer: a list opened to pick from; nothing is written until a pick
    const [modelsOpen, setModelsOpen] = useState(false);
    // on reload: fresh: pointer: a pop-over opened for a change; each setting is written as it is made
    const [settingsOpen, setSettingsOpen] = useState(false);
    const states = useModelStates(session);
    // The Load custom model dialog, opened by the Models pop-over's Add custom model...: which row's
    // Shape line opened it is kept in the store's customModelOn, so a reload reopens it there.
    const rowKey = ctx.row.join(",");
    const customOpen = useWorkspaceState((state) => state.customModelOn) === rowKey;
    const setCustomOpen = useCallback(
        (open: boolean) => {
            store.set({ customModelOn: open ? rowKey : null });
        },
        [store, rowKey],
    );
    // Fill's Picture line, added with "+": its pop-over opens at once.
    // on reload: fresh: pointer: a list opened to pick from; nothing is written until a pick
    const [pictureOpen, setPictureOpen] = useState(() => channel === "node.texture" && pending);
    // Style panel v2's Shape list: its New shader... opens the code dialog, set to the shapes' place.
    // on reload: fresh: request: a one-time open of the code dialog
    const [replaceCode, setReplaceCode] = useState(false);
    // Focus back on the field, once the pop-over that took its place has gone.
    const focusField = useCallback(() => {
        requestAnimationFrame(() => {
            // The field's box, or Style panel v2's value list button.
            box.current?.querySelector<HTMLElement>(".ws-field-control input, [data-value-listbox]")?.focus();
        });
    }, [box]);
    const listed = channel === "node.shape" && ctx.listSections !== undefined;
    if (channel === "node.shape") {
        const base = shapeLine(line, {
            model,
            modelsOpen,
            setModelsOpen,
            settingsOpen,
            setSettingsOpen,
            problems: modelProblemLines(states.find((s) => s.ref === model)),
            customOpen,
            setCustomOpen,
            focusField,
        });
        return listed ? shapeList(line, base, { replaceCode, setReplaceCode }) : base;
    }
    if (listed) {
        return shapeList(line, undefined, { replaceCode, setReplaceCode });
    }
    if (channel === "node.texture") {
        return pictureLine(line, { pictureOpen, setPictureOpen, focusField });
    }
    return undefined;
}

/** What a shader member's key starts with in the Shape family (families.ts). */
const SHADER_MEMBER = "replace:";

/** The Shape family's basic shape member. */
const BASIC_MEMBER = "basic";

/** What the Shape list's entry for the model drawn now starts with: picked, it changes nothing. */
const CURRENT_MODEL = "+model:";

/** What Style panel v2's Shape list needs of `useAssetLine`'s state. */
interface ShapeListState {
    readonly replaceCode: boolean;
    readonly setReplaceCode: (open: boolean) => void;
}

/**
 * Style panel v2's Shape list (E378, E381): after the shapes, a Models section (with the node-models
 * experiment on: Model..., opening the Models gallery beside the list) and a Shaders section, "New shader..." first and then every
 * shader that declares it draws in the node's place, built-in and custom alike, by the catalog's place. It is the
 * one control choosing a basic shape, a model or a shader (owner, 2026-11-24: one path to any control): while a model
 * or a shader draws, the list names it and picks any other, the row's family switching with it.
 * @param args - the line.
 * @param base - what the node-models experiment draws for the line, if on.
 * @param state - the list's state.
 * @returns what it draws.
 */
function shapeList(args: LineHelpers, base: AssetLine | undefined, state: ShapeListState): AssetLine {
    const { ctx, store } = args;
    const family = familyOf(ctx.side, "shape");
    // Model... alone: the Models gallery it opens holds Add custom model... (owner, 2026-11-24: one path to any control).
    const models = (base?.extraChoices ?? []).map((choice) => ({ ...choice, section: SHAPE_LIST_SECTIONS.models }));
    // A shader drawn in the shapes' place: its list choice is the value shown.
    const members = family === undefined ? [] : membersOf(ctx, family);
    const now = family === undefined ? undefined : currentMember(ctx, family, members);
    const shader = now?.startsWith(SHADER_MEMBER) === true ? now.slice(SHADER_MEMBER.length) : undefined;
    // Picking a shader writes through the Shape family, so with no family the list offers none. A shader drawn only in
    // the other view is not listed, unless it is the one drawn now (design "Input rules", 2026-11-27).
    const shaders =
        family === undefined
            ? []
            : [
                  { value: NEW_REPLACE_PICK, label: GALLERY_WORDS.newShader, section: SHAPE_LIST_SECTIONS.shaders },
                  ...ctx.session.catalog
                      .shaders({ target: "node", place: "replace" })
                      .filter((each) => each.id === shader || !shaderHidden(ctx.session, each.views))
                      .map((each) => ({
                          value: `${REPLACE_PICK}${each.id}`,
                          label: each.plainName,
                          section: SHAPE_LIST_SECTIONS.shaders,
                      })),
              ];
    const fail = (error: unknown): void => {
        store.set({ notice: { message: failureWords("Shape", "changed", error), error: true } });
    };
    // A model: listed first in Models, so the list names it.
    const model = base?.model;
    const named =
        model === undefined
            ? []
            : [
                  {
                      value: `${CURRENT_MODEL}${model}`,
                      label: modelName(ctx.session, model),
                      section: SHAPE_LIST_SECTIONS.models,
                      glyph: <GLYPHS.model size={14} aria-hidden />,
                  },
              ];
    const choices = [...named, ...models, ...shaders];
    const pick = (value: ChannelValue): boolean => {
        if (typeof value === "string" && value.startsWith(CURRENT_MODEL)) {
            return true;
        }
        if (value === NEW_REPLACE_PICK) {
            state.setReplaceCode(true);
            return true;
        }
        if (typeof value === "string" && value.startsWith(REPLACE_PICK) && family !== undefined) {
            const id = value.slice(REPLACE_PICK.length);
            // From a basic shape or a model, a family switch, which holds what the row left for a switch back; from
            // another shader, only the shader changes.
            const done =
                shader === undefined && now !== undefined
                    ? switchMember(ctx, family, members, now, `${SHADER_MEMBER}${id}`, id)
                    : pickReplace(ctx, family, id);
            done.catch(fail);
            return true;
        }
        if (base?.pick(value) === true) {
            return true;
        }
        if (shader !== undefined && family !== undefined && now !== undefined) {
            // A basic shape picked while a shader draws: back to the basic member, with the shape picked.
            switchMember(ctx, family, members, now, BASIC_MEMBER, undefined, { "node.shape": value }).catch(fail);
            return true;
        }
        return false;
    };
    let current: string | undefined;
    if (shader !== undefined) {
        current = `${REPLACE_PICK}${shader}`;
    } else if (model !== undefined) {
        current = `${CURRENT_MODEL}${model}`;
    }
    const code =
        state.replaceCode && family !== undefined ? (
            <ShaderEditorDialog
                session={ctx.session}
                tab="node"
                put={(scope, id, params) => pickReplace(ctx, family, id, params, scope)}
                init={{ place: "replace" }}
                onClose={() => {
                    state.setReplaceCode(false);
                }}
            />
        ) : null;
    return {
        ...base,
        model: model ?? shader,
        extraChoices: choices,
        pick,
        // The list naming the model or shader drawn, as it names a basic shape.
        control:
            current === undefined ? undefined : (
                <ValueListbox
                    session={ctx.session}
                    descriptor={args.descriptor}
                    label={fieldName(args.descriptor.channel)}
                    value={current}
                    shown={undefined}
                    extraChoices={choices}
                    sections={ctx.listSections?.(args.descriptor.channel)}
                    counts={false}
                    onPick={(value) => {
                        pick(value);
                    }}
                />
            ),
        ownsVary: base?.ownsVary ?? false,
        extras: (
            <>
                {base?.extras}
                {code}
            </>
        ),
    };
}

/** The Shape line's state, held by `useAssetLine`. */
interface ShapeState {
    readonly model: string | undefined;
    readonly modelsOpen: boolean;
    readonly setModelsOpen: (open: boolean) => void;
    readonly settingsOpen: boolean;
    readonly setSettingsOpen: (open: boolean) => void;
    /** What graphty-element reports on the model, one line each, said on the Model settings tooltip. */
    readonly problems: readonly string[];
    readonly customOpen: boolean;
    readonly setCustomOpen: (open: boolean) => void;
    readonly focusField: () => void;
}

/**
 * Says a write once it is made, or its refusal.
 * @param line - the line.
 * @param done - the write.
 * @param words - what it said.
 */
function said(line: LineHelpers, done: Promise<unknown>, words: () => string): void {
    done.then(() => {
        line.store.set({ announcement: words() });
    }).catch(line.fail);
}

/**
 * The Shape line: its list ends in Model..., and while its layer names a
 * model the field shows the model, Model settings takes the vary column, the model's chips sit
 * under it, and the minus takes the model off.
 * @param args - the line.
 * @param state - its state.
 * @returns what it draws.
 */
function shapeLine(args: LineHelpers, state: ShapeState): AssetLine {
    const { ctx, descriptor, box, onCancel } = args;
    const { session } = ctx;
    const { channel } = descriptor;
    const { model, setModelsOpen, focusField } = state;
    const { line: modelLine } = modelOf(ctx, channel);
    const name = fieldName(channel);
    const own = lineIn(ctx, channel);
    // A built-in shape picked while the field holds a model: the model and its settings go, in one undo step.
    const shapeOverModel = (value: ChannelValue): void => {
        const { many } = ctx;
        const words = (): string => `${name} now ${valueWords(descriptor, value)}`;
        if (many !== undefined) {
            // ponytail: several rows take it as two steps (the shape, then the model off).
            said(
                args,
                many.write(channel, { value }).then(() => Promise.all(MODEL_CHANNELS.map((c) => many.clear(c)))),
                words,
            );
            return;
        }
        const holder = modelLine?.layer;
        const done = session.transaction(`changing ${name.toLowerCase()}`, async (tx) => {
            const target = tx.styles.get((own ?? modelLine)?.layer.id ?? "");
            if (target !== undefined) {
                await tx.styles.update(target.id, {
                    set: { ...target.set, [channel]: value },
                    encode: without(target.encode, channel),
                });
            }
            const after = holder === undefined ? undefined : tx.styles.get(holder.id);
            if (after !== undefined) {
                await removeLine(tx, after, ...MODEL_CHANNELS);
            }
        });
        said(args, done, words);
    };
    const pickModel = (
        ref: string,
        into: Channel,
        settings?: Readonly<Partial<Record<Channel, ChannelValue>>>,
        saveDefaults?: (tx: TransactionScope) => Promise<void>,
    ): void => {
        setModelsOpen(false);
        state.setCustomOpen(false);
        focusField();
        // The model, the layer's settings from the dialog and the model's own, in one undo step.
        let done: Promise<unknown>;
        const family = familyOf(ctx.side, "shape");
        if (into === "node.model" && family !== undefined && replaceUse(ctx) !== undefined) {
            // A shader draws in the shapes' place (Style panel v2): the Shape family switches to the model.
            const members = membersOf(ctx, family);
            const now = currentMember(ctx, family, members);
            // ponytail: the model's saved defaults are a second undo step here, after the switch.
            done = switchMember(ctx, family, members, now, "model", ref, { ...settings, "node.model": ref }).then(() =>
                saveDefaults === undefined
                    ? undefined
                    : session.transaction(`changing ${name.toLowerCase()}`, saveDefaults),
            );
        } else if (saveDefaults === undefined) {
            done = writeIn(ctx, into, { value: ref }, settings);
        } else if (ctx.many === undefined) {
            done = session.transaction(`changing ${name.toLowerCase()}`, async (tx) => {
                await saveDefaults(tx);
                await writeLine(tx, ctx.row, ctx.side, into, { value: ref }, ctx.fresh, settings);
            });
        } else {
            // Several rows: the model's settings, then the model merged into that step, one undo step.
            done = session
                .transaction(`changing ${name.toLowerCase()}`, saveDefaults)
                .then(() => writeIn(ctx, into, { value: ref }, settings, false, session.history.steps.at(-1)?.id));
        }
        said(args, done, () =>
            into === "node.model"
                ? `${name} now ${modelName(session, ref)}`
                : `Node picture now ${pictureName(session, ref)}`,
        );
    };
    // A picture named as the model (an old project, code): moved to node.texture, one undo step.
    const modelToPicture = (): void => {
        if (modelLine === undefined || model === undefined) {
            return;
        }
        const holder = modelLine.layer;
        const done = session.transaction(`using ${pictureName(session, model)} as picture`, async (tx) => {
            const layer = tx.styles.get(holder.id);
            if (layer !== undefined) {
                await tx.styles.update(layer.id, { set: { ...layer.set, "node.texture": model } });
                await removeLine(tx, tx.styles.get(layer.id) ?? layer, "node.model");
            }
        });
        said(args, done, () => `Node picture now ${pictureName(session, model)}`);
    };
    // The minus on a model line: the model, its settings and any shape the layer kept under it, in one step.
    const removeModel = (): void => {
        if (box.current?.contains(document.activeElement) === true) {
            focusSectionNext(session, box.current, channel);
        }
        onCancel?.();
        const { many } = ctx;
        const removed = (): string => `${name} removed`;
        if (many !== undefined) {
            said(args, Promise.all([...MODEL_CHANNELS, channel].map((c) => many.clear(c))), removed);
            return;
        }
        const holder = modelLine?.layer;
        const shaped = own?.layer;
        const done = session.transaction(
            `removing the model from ${holder === undefined ? "the default" : (layerWord(session, holder.id) ?? "the default")}`,
            async (tx) => {
                const layer = holder === undefined ? undefined : tx.styles.get(holder.id);
                if (layer !== undefined) {
                    await removeLine(tx, layer, ...MODEL_CHANNELS);
                }
                const kept = shaped === undefined ? undefined : tx.styles.get(shaped.id);
                if (kept !== undefined) {
                    await removeLine(tx, kept, channel);
                }
            },
        );
        said(args, done, removed);
    };
    const pick = (value: ChannelValue): boolean => {
        if (value === MODEL_PICK) {
            setModelsOpen(true);
            return true;
        }
        if (model !== undefined) {
            shapeOverModel(value);
            return true;
        }
        return false;
    };
    // Style panel v2's Shape list: Model... opens the Models gallery beside the list, which stays open (design "Input
    // rules", "Nesting": no pop-over in place, no back button). Its Add custom model... is the one way to the Load
    // custom model dialog (owner, 2026-11-24: one path to any control).
    const listed = ctx.listSections !== undefined;
    const gallery = (closeSelf: () => void, closeList: () => void): React.ReactNode => (
        <ModelsPopover
            opened
            beside
            anchor={box}
            current={model}
            onPick={(ref) => {
                closeList();
                pickModel(ref, "node.model");
            }}
            onCustom={() => {
                closeList();
                state.setCustomOpen(true);
            }}
            onClose={closeSelf}
        />
    );
    // Model... is one more row of the list, not a trailing action under a rule line, until
    // compact-mantine's select has one (issue #6233).
    const extraChoices = [
        {
            value: MODEL_PICK,
            label: MODEL_TILE,
            glyph: <GLYPHS.model size={14} aria-hidden />,
            ...(listed ? { beside: gallery } : {}),
        },
    ];
    const popover = listed ? null : (
        <ModelsPopover
            opened={state.modelsOpen}
            anchor={box}
            current={model}
            onPick={(ref) => {
                pickModel(ref, "node.model");
            }}
            onCustom={() => {
                setModelsOpen(false);
                state.setCustomOpen(true);
            }}
            onBack={() => {
                setModelsOpen(false);
                // The list again, in the pop-over's place, as the field opens it.
                requestAnimationFrame(() => {
                    box.current?.querySelector<HTMLElement>(".ws-field-control input")?.click();
                });
            }}
            onClose={() => {
                setModelsOpen(false);
                focusField();
            }}
        />
    );
    const dialogs = (
        <>
            {popover}
            {state.customOpen ? (
                <CustomModelDialog
                    forLayer
                    baseStyle={modelStyleOf(ctx)}
                    onAdd={(ref, settings, _refs, saveDefaults) => {
                        pickModel(ref, "node.model", settings, saveDefaults);
                    }}
                    onPicture={(ref) => {
                        pickModel(ref, "node.texture");
                    }}
                    onClose={() => {
                        state.setCustomOpen(false);
                        focusField();
                    }}
                />
            ) : null}
        </>
    );
    if (model === undefined) {
        return { extraChoices, pick, ownsVary: false, extras: dialogs };
    }
    return {
        model,
        extraChoices,
        pick,
        ownsVary: true,
        control: (
            <ModelValueField
                descriptor={descriptor}
                label={name}
                model={model}
                style={modelStyleOf(ctx)}
                name={modelName(session, model)}
                extraChoices={extraChoices}
                onChange={(value) => {
                    pick(value);
                }}
            />
        ),
        // A model does not vary by a value here yet (as for Picture, design 13.7): its settings
        // button takes the vary column, so the label column stays where every other field's is.
        varySlot: (
            <Popout opened={state.settingsOpen} onOpenChange={state.setSettingsOpen}>
                <Popout.Trigger>
                    <Tooltip
                        label={
                            <>
                                Model settings
                                {state.problems.map((line) => (
                                    <div key={line}>{line}</div>
                                ))}
                            </>
                        }
                    >
                        <PopoutButton
                            icon={<GLYPHS.settings size={14} aria-hidden />}
                            aria-label="Model settings"
                            aria-haspopup="dialog"
                            aria-expanded={state.settingsOpen}
                        />
                    </Tooltip>
                </Popout.Trigger>
                <Popout.Panel
                    width={POPOUT_WIDTH}
                    header={{ variant: "title", title: "Model settings" }}
                    closeLabel={CUSTOM_MODEL.closeSettings}
                >
                    <Popout.Content>
                        <ModelSettings ctx={ctx} model={model} />
                    </Popout.Content>
                </Popout.Panel>
            </Popout>
        ),
        remove: removeModel,
        extras: (
            <>
                <ModelProblems modelRef={model} anchor={box} onDone={focusField} onUseAsPicture={modelToPicture} />
                {dialogs}
            </>
        ),
    };
}

/** The Picture line's state, held by `useAssetLine`. */
interface PictureState {
    readonly pictureOpen: boolean;
    readonly setPictureOpen: (open: boolean) => void;
    readonly focusField: () => void;
}

/**
 * Fill's Picture line (node-models design 13.7): its field opens the Picture pop-over, which opens
 * at once when "+" adds the line; closed on a line that holds nothing yet, the line is taken back.
 * A picture does not vary by a value yet, so its vary column is empty. Delete on its closed field
 * removes it, as on every select.
 * @param args - the line.
 * @param state - its state.
 * @returns what it draws.
 */
function pictureLine(args: LineHelpers, state: PictureState): AssetLine {
    const { ctx, box, pending, onCancel } = args;
    const { session } = ctx;
    const { pictureOpen, setPictureOpen, focusField } = state;
    const name = `Node ${PICTURE_WORD.toLowerCase()}`;
    const own = lineIn(ctx, "node.texture");
    const ref = typeof own?.value === "string" ? own.value : undefined;
    const write = (value: string, into: Channel): void => {
        setPictureOpen(false);
        focusField();
        said(args, writeIn(ctx, into, { value }), () =>
            into === "node.texture"
                ? `${name} now ${pictureName(session, value)}`
                : `Node shape now ${modelName(session, value)}`,
        );
    };
    return {
        name,
        label: PICTURE_WORD,
        pick: () => false,
        ownsVary: true,
        varySlot: null,
        control: (
            <ImageField
                label={name}
                value={ref}
                defaultOpened={pictureOpen}
                onPick={(value) => {
                    write(value, "node.texture");
                }}
                onModel={(value) => {
                    write(value, "node.model");
                }}
                onDismiss={() => {
                    setPictureOpen(false);
                    if (pending && ref === undefined) {
                        // Just added with "+" and holding nothing: taken back, focus on the "+".
                        args.store.set({ announcement: `${name} not added` });
                        if (box.current !== null) {
                            focusSectionNext(session, box.current, "node.texture");
                        }
                        onCancel?.();
                        return;
                    }
                    focusField();
                }}
            />
        ),
        extras: null,
    };
}
