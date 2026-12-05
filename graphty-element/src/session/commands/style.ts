/**
 * @file The style ops: `style.patch`, `style.encode` and `style.template`. Every edit to the
 * style stack is one of them, and each is one undoable step.
 *
 * All three run on the immediate lane: the new stack is written when the command is dispatched,
 * so `styles.list()` shows it as soon as the verb returns, and the repaint follows on the
 * derivation lane. The stack is one frozen array of compiled layers (the `styles` slice), so a
 * step keeps the stack before and after by reference, and undo puts the identical, already
 * compiled layers back. See design/undo/undo-design.md sections 3.4, 5.2 and 11.3.
 *
 * What an edit does to the stack is worked out by the session's style compiler (the
 * {@link StyleService} its styles API registers), because compiling a layer needs the session's
 * columns and scales. This module says how each op behaves under undo.
 */

import type { Channel, LayerId, LayerSpec, PaletteToSave, RunId, StyleDocument } from "../../catalog/types";
import { GraphtyError } from "../../errors/GraphtyError";
import type { UndoableDefinition } from "../project/Dispatcher";
import type { Draft } from "../project/draft";
import type { ProjectState } from "../project/state";
import type { CodedFact } from "../shared";
import type { BindingPreview, RuleBinding } from "../styles/encoding";
import type { EncodingSpec } from "../styles/EncodingSpec";
import type { ExplainTarget } from "../styles/explain";
import type { LayerPosition, ValidationResult } from "../styles/Layer";
import type { RowSpec, RowWrite } from "../styles/rows";
import type { HighlightSpec, MarkSpec, TemplatePosition } from "../styles/StylesApi";
import { findRow, palettesOf, rowsOf, type StyleRowId, type StyleRowPin, type StyleRowPlace } from "../styles/tree";
import type { HistoryCode } from "../types";

/** The values of `style.patch`'s discriminant (`action`): one per styles verb that reaches it. */
export const STYLE_PATCH_ACTIONS = Object.freeze([
    "add",
    "update",
    "remove",
    "move",
    "removeBySource",
    "highlight",
    "mark",
    "resolveToStatic",
    "addRow",
    "writeRow",
    "addFolder",
    "renameRow",
    "moveRow",
    "pinRow",
    "lockRow",
    "hideRow",
    "deleteRow",
    "duplicateRow",
    "addDefaultRows",
    "savePalette",
    "removeSavedPalette",
] as const);

/** `style.patch`: one change to the stack, said the way the styles verb that made it says it. */
export type StylePatchCommand =
    | {
          readonly op: "style.patch";
          readonly action: "add";
          readonly spec: LayerSpec;
          /** Which neighbor to sit next to; the top of the stack when absent. */
          readonly at?: LayerPosition;
      }
    | {
          readonly op: "style.patch";
          readonly action: "update";
          readonly id: LayerId;
          /** Applied over the layer's specification one key deep; `undefined` clears a key. */
          readonly patch: Partial<LayerSpec>;
          /** `styles.update`'s `keepEmpty`: kept for callers; every layer may write nothing. */
          readonly keepEmpty?: boolean;
      }
    | { readonly op: "style.patch"; readonly action: "remove"; readonly id: LayerId }
    | {
          readonly op: "style.patch";
          readonly action: "move";
          readonly id: LayerId;
          /** The layer to sit immediately below, or null for the top of the stack. */
          readonly before: LayerId | null;
      }
    | {
          readonly op: "style.patch";
          readonly action: "removeBySource";
          /** The layers the sweep matched when it was dispatched. */
          readonly ids: readonly LayerId[];
      }
    | {
          readonly op: "style.patch";
          readonly action: "highlight";
          readonly spec: Omit<HighlightSpec, "run"> & { readonly run: RunId };
          /** Placed beneath the authored layers driving the same color, as auto-apply places it. */
          readonly beneathAuthored?: boolean;
      }
    | {
          readonly op: "style.patch";
          readonly action: "mark";
          readonly spec: Omit<MarkSpec, "run"> & { readonly run: RunId };
          /** Placed beneath the authored layers driving the same channel, as auto-apply places it. */
          readonly beneathAuthored?: boolean;
      }
    | {
          readonly op: "style.patch";
          readonly action: "resolveToStatic";
          readonly id: LayerId;
          readonly channel: Channel;
          readonly at?: ExplainTarget;
      }
    | {
          readonly op: "style.patch";
          readonly action: "addFolder";
          readonly name: string;
          /** Where it goes; the top of the unpinned top-level rows when absent. */
          readonly at?: StyleRowPlace;
      }
    /**
     * Write the default rows once, as plain data (the project setting `startingRows` turning on);
     * with `timelineHidden`, only the timeline's Timeline Hidden row (the timeline turning on).
     */
    | { readonly op: "style.patch"; readonly action: "addDefaultRows"; readonly timelineHidden?: true }
    | { readonly op: "style.patch"; readonly action: "renameRow"; readonly id: StyleRowId; readonly name: string }
    | { readonly op: "style.patch"; readonly action: "moveRow"; readonly id: StyleRowId; readonly to: StyleRowPlace }
    | { readonly op: "style.patch"; readonly action: "pinRow"; readonly id: StyleRowId; readonly pin: StyleRowPin }
    | { readonly op: "style.patch"; readonly action: "lockRow"; readonly id: StyleRowId; readonly locked: boolean }
    | { readonly op: "style.patch"; readonly action: "hideRow"; readonly id: StyleRowId; readonly hidden: boolean }
    | { readonly op: "style.patch"; readonly action: "deleteRow"; readonly id: StyleRowId }
    | {
          readonly op: "style.patch";
          readonly action: "duplicateRow";
          readonly id: StyleRowId;
          /** The copy's name; the source's when absent. */
          readonly name?: string;
      }
    | {
          readonly op: "style.patch";
          readonly action: "addRow";
          readonly spec: RowSpec;
          /** Which neighbor to sit next to; the top of the stack when absent. */
          readonly at?: LayerPosition;
      }
    | { readonly op: "style.patch"; readonly action: "writeRow"; readonly id: LayerId; readonly write: RowWrite }
    /** Save a palette in the project; the stack's layers are unchanged. */
    | { readonly op: "style.patch"; readonly action: "savePalette"; readonly palette: PaletteToSave }
    | { readonly op: "style.patch"; readonly action: "removeSavedPalette"; readonly id: string };

/** `style.encode`: paint a run's measurement onto a channel. */
export interface StyleEncodeCommand {
    readonly op: "style.encode";
    readonly spec: Omit<EncodingSpec, "run"> & { readonly run: RunId };
    /** Placed beneath the authored layers driving the same channel, as auto-apply places it. */
    readonly beneathAuthored?: boolean;
}

/** `style.template`: add the layers of a style document. */
interface StyleTemplateCommand {
    readonly op: "style.template";
    readonly document: StyleDocument;
    /** Recorded as the template on every layer that names no source of its own. */
    readonly templateId?: string;
    /** Where the layers go; the top of the stack when absent. */
    readonly at?: TemplatePosition;
    /** What to do with the document's shaders: hold them (absent), run them, or refuse to run them (still kept, held, so a save carries them). */
    readonly shaders?: "run" | "hold" | "refuse";
    /** Whether a layer that reads nothing keeps its own `enabled` instead of being added disabled. */
    readonly keepEnabled?: boolean;
}

/** Every style op. */
export type StyleCommand = StylePatchCommand | StyleEncodeCommand | StyleTemplateCommand;

/** The session's style compiler, as the style ops reach it. */
export interface StyleService {
    /**
     * Work out the stack a command produces and write it through the draft. Throws a
     * `GraphtyError` to refuse, before anything is written.
     * @param command - The command.
     * @param draft - The draft of the command's step.
     * @returns What the verb resolves with.
     */
    execute(command: StyleCommand, draft: Draft): unknown;
    /**
     * What a binding paints over a column of values, prepared as a repaint prepares it.
     * @param binding - The binding, as written.
     * @param channel - The channel it paints.
     * @param column - The values.
     * @returns The preview.
     */
    previewColumn?(binding: RuleBinding, channel: Channel, column: readonly unknown[]): BindingPreview;
    /**
     * Check one layer specification against this session, writing nothing.
     * @param spec - The specification.
     * @returns The check's result.
     */
    validate?(spec: LayerSpec): ValidationResult;
    /**
     * The id a command that adds a layer or a folder will give it, against the stack as it
     * stands, so the step's fact can name it before it runs.
     * @param command - The command.
     * @returns The id: a row's for a row of two parts; undefined for a command that adds none.
     */
    mintedId?(command: StylePatchCommand): string | undefined;
}

/** What a style op's step is keyed on: the stack, one frozen value. */
// A write may copy a catalog shader into the project in its own step (the style service's execute).
const STYLES_KEY = ["styles", "shaders"] as const;

/**
 * The name of a layer in the stack, for a label.
 * @param state - The state.
 * @param id - The layer.
 * @returns Its name in quotes, or its id when the stack does not hold it.
 */
function nameOf(state: ProjectState, id: LayerId): string {
    return `"${layerOf(state, id)}"`;
}

/**
 * The name of a layer in the stack, for a fact.
 * @param state - The state.
 * @param id - The layer.
 * @returns Its name, or its id when the stack does not hold it.
 */
function layerOf(state: ProjectState, id: LayerId): string {
    return state.styles.find((entry) => entry.layer.id === id)?.layer.name ?? id;
}

/**
 * The name of a row of the style tree, for a fact.
 * @param state - The state.
 * @param id - The row.
 * @returns A folder's name, a layer row's layer name, or the id when the tree holds no such row.
 */
function rowOf(state: ProjectState, id: StyleRowId): string {
    const found = findRow(rowsOf(state.styles), id);
    return found?.row.kind === "folder" ? (found.row.name ?? id) : layerOf(state, id);
}

/**
 * The name of a saved palette, for a fact or a label.
 * @param state - The state.
 * @param id - The palette.
 * @returns Its name, or its id when the project does not hold it.
 */
function paletteOf(state: ProjectState, id: string): string {
    return palettesOf(state.styles).find((palette) => palette.id === id)?.name ?? id;
}

/**
 * The fact of a `style.patch` step.
 * @param command - The command.
 * @param state - The state before it runs.
 * @param services - The session's services, whose style compiler knows the id an added layer gets.
 * @param services.styles - The style compiler.
 * @returns `style.add-layer` with the layer's name and id, and the like.
 */
function patchFact(
    command: StylePatchCommand,
    state: ProjectState,
    services: { readonly styles?: StyleService },
): CodedFact<HistoryCode> {
    const minted = (): string | null => services.styles?.mintedId?.(command) ?? null;
    switch (command.action) {
        case "add":
        case "addRow":
            return { code: "style.add-layer", params: { layer: command.spec.name, layerId: minted() } };
        case "writeRow":
            return { code: "style.update-layer", params: { ...layerParams(state, command.id), channels: [] } };
        case "removeBySource":
            return { code: "style.remove-layers", params: { count: command.ids.length } };
        case "highlight":
            return { code: "style.highlight", params: { run: command.spec.run } };
        case "mark":
            return {
                code: "style.add-layer",
                params: { layer: command.spec.name ?? command.spec.run, layerId: minted() },
            };
        case "resolveToStatic":
            return {
                code: "style.fix-channel",
                params: { channel: command.channel, ...layerParams(state, command.id) },
            };
        case "addFolder":
            return { code: "style.add-folder", params: { name: command.name, rowId: minted() } };
        case "renameRow":
            return { code: "style.rename-row", params: { ...rowParams(state, command.id), name: command.name } };
        case "moveRow":
            return { code: "style.move-row", params: rowParams(state, command.id) };
        case "deleteRow":
            return { code: "style.delete-row", params: rowParams(state, command.id) };
        case "duplicateRow":
            return {
                code: "style.duplicate-row",
                params: { ...rowParams(state, command.id), copyId: minted() },
            };
        case "addDefaultRows":
            return { code: "style.add-default-rows", params: {} };
        case "savePalette":
            return { code: "style.save-palette", params: { palette: command.palette.name } };
        case "removeSavedPalette":
            return { code: "style.remove-palette", params: { palette: paletteOf(state, command.id) } };
        case "pinRow":
            return { code: "style.pin-row", params: { ...rowParams(state, command.id), pin: command.pin } };
        case "lockRow":
            return { code: "style.lock-row", params: { ...rowParams(state, command.id), locked: command.locked } };
        case "hideRow":
            return { code: "style.hide-row", params: { ...rowParams(state, command.id), hidden: command.hidden } };
        case "update":
            return {
                code: "style.update-layer",
                params: { ...layerParams(state, command.id), channels: changedChannels(command, state) },
            };
        default:
            // remove and move: one layer, named.
            return { code: `style.${command.action}-layer`, params: layerParams(state, command.id) };
    }
}

/**
 * A fact's params naming a layer: its name, and its id, so two layers of one name stay apart.
 * @param state - The state.
 * @param id - The layer.
 * @returns `layer` and `layerId`.
 */
function layerParams(state: ProjectState, id: LayerId): { layer: string; layerId: LayerId } {
    return { layer: layerOf(state, id), layerId: id };
}

/**
 * A fact's params naming a row of the style tree: its name, and its id.
 * @param state - The state.
 * @param id - The row.
 * @returns `row` and `rowId`.
 */
function rowParams(state: ProjectState, id: StyleRowId): { row: string; rowId: StyleRowId } {
    return { row: rowOf(state, id), rowId: id };
}

/**
 * The channels whose set value or binding an update changes, so an application can say what
 * changed ("Size") and not only which layer.
 * @param command - The update.
 * @param state - The state before it runs.
 * @returns The channels, in the order the layer and the patch name them; empty when only the
 * layer's name, selector or other keys change.
 */
function changedChannels(command: Extract<StylePatchCommand, { action: "update" }>, state: ProjectState): Channel[] {
    const layer = state.styles.find((entry) => entry.layer.id === command.id)?.layer;
    const changed = new Set<Channel>();
    for (const key of ["set", "encode"] as const) {
        if (!(key in command.patch)) {
            continue;
        }
        const before: Partial<Record<Channel, unknown>> = layer?.[key] ?? {};
        const after: Partial<Record<Channel, unknown>> = command.patch[key] ?? {};
        for (const channel of Object.keys({ ...before, ...after }) as Channel[]) {
            if (JSON.stringify(before[channel]) !== JSON.stringify(after[channel])) {
                changed.add(channel);
            }
        }
    }
    return [...changed];
}

/**
 * The label of a `style.patch` step.
 * @param command - The command.
 * @param state - The state before it runs.
 * @returns The label.
 */
function patchLabel(command: StylePatchCommand, state: ProjectState): string {
    switch (command.action) {
        case "add":
        case "addRow":
            return `Added layer "${command.spec.name}"`;
        case "writeRow":
            return `Changed layer ${nameOf(state, command.id)}`;
        case "update":
            return `Changed layer ${nameOf(state, command.id)}`;
        case "remove":
            return `Removed layer ${nameOf(state, command.id)}`;
        case "move":
            return `Moved layer ${nameOf(state, command.id)}`;
        case "removeBySource":
            return command.ids.length === 1 ? "Removed 1 layer" : `Removed ${String(command.ids.length)} layers`;
        case "highlight":
            return `Highlighted ${command.spec.run}`;
        case "mark":
            return `Marked ${command.spec.run}`;
        case "resolveToStatic":
            return `Fixed ${command.channel} on layer ${nameOf(state, command.id)}`;
        case "addFolder":
            return `Added folder "${command.name}"`;
        case "renameRow":
            return `Renamed "${rowOf(state, command.id)}" to "${command.name}"`;
        case "moveRow":
            return `Moved "${rowOf(state, command.id)}"`;
        case "pinRow":
            return command.pin === "none"
                ? `Unpinned "${rowOf(state, command.id)}"`
                : `Pinned "${rowOf(state, command.id)}" to the ${command.pin}`;
        case "lockRow":
            return `${command.locked ? "Locked" : "Unlocked"} "${rowOf(state, command.id)}"`;
        case "hideRow":
            return `${command.hidden ? "Hid" : "Showed"} "${rowOf(state, command.id)}"`;
        case "deleteRow":
            return `Deleted "${rowOf(state, command.id)}"`;
        case "duplicateRow":
            return `Duplicated "${rowOf(state, command.id)}"`;
        case "addDefaultRows":
            return "Added the default layers";
        case "savePalette":
            return `Saved the palette "${command.palette.name}"`;
        case "removeSavedPalette":
            return `Removed the palette "${paletteOf(state, command.id)}"`;
        default:
            return "Changed the style layers";
    }
}

/**
 * The session's style compiler, or the refusal of a dispatcher that has none.
 * @param service - The registered service.
 * @returns It.
 */
function required(service: StyleService | undefined): StyleService {
    if (service === undefined) {
        throw new GraphtyError({
            code: "E_INTERNAL",
            message: "This dispatcher has no styles API registered, so it cannot run a style op.",
            source: "history",
        });
    }

    return service;
}

/** Shared by the three ops. */
const COMMON = {
    moves: false,
    draws: true,
    keys: () => STYLES_KEY,
    lane: { kind: "immediate" },
    byReference: ["userData"],
} as const;

const stylePatch: UndoableDefinition<StylePatchCommand> = {
    ...COMMON,
    op: "style.patch",
    variants: STYLE_PATCH_ACTIONS,
    undo: {
        kind: "undoable",
        label: patchLabel,
        fact: patchFact,
        // A drag of a color picker is one step: consecutive updates of the same keys of one layer
        // merge while each changes only channels the step already changes (History's
        // sameChannels), whatever the time between them. A transaction is a step of its own.
        coalesce: (command) =>
            command.action === "update" ? `style:${command.id}:${Object.keys(command.patch).sort().join(",")}` : null,
    },
    execute: (command, ctx) => required(ctx.services.styles).execute(command, ctx.draft),
};

const styleEncode: UndoableDefinition<StyleEncodeCommand> = {
    ...COMMON,
    op: "style.encode",
    undo: {
        kind: "undoable",
        label: (command) => `Encoded ${command.spec.channel} from ${command.spec.run}`,
        fact: (command) => ({ code: "style.encode", params: { channel: command.spec.channel, run: command.spec.run } }),
    },
    execute: (command, ctx) => required(ctx.services.styles).execute(command, ctx.draft),
};

const styleTemplate: UndoableDefinition<StyleTemplateCommand> = {
    ...COMMON,
    op: "style.template",
    undo: {
        kind: "undoable",
        label: () => "Applied a style document",
        fact: () => ({ code: "style.template", params: {} }),
    },
    // Its document's shaders and fonts join the project in the same step.
    keys: () => ["styles", "shaders", "fonts"],
    execute: (command, ctx) => required(ctx.services.styles).execute(command, ctx.draft),
};

/** The style ops' definitions. */
export const STYLE_DEFINITIONS = [stylePatch, styleEncode, styleTemplate] as const;
