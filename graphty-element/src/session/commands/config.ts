/**
 * @file `config.set`: change project settings, one undoable step per call.
 *
 * The project settings are the keys of the `config` slice, one key per leaf, named by its dotted
 * path: every leaf of the zod `DataConfig` schema under `data.` (the id, label, weight and time
 * paths, the repeated-edge policy, the position scale, the id coercion, the on-load algorithms and
 * the direction), whether the on-load algorithms run, the background, the selection style, the pinned style, and
 * three layout-behavior keys, the author stamped on notes, and the project's name. The `DataConfig` leaves are read from the schema when this module
 * loads, so a field added there joins the slice without an edit here.
 *
 * The slice holds only what has been set, as the caller gave it; a key that is absent reads as
 * its default. Setting a key to `undefined` removes it, which returns it to its default.
 * Everything else a graph is configured with -- the camera distance, the view mode, the
 * interaction and throughput preferences -- is not saved in a project file, is not a key here,
 * and `config.set` refuses it. See design/undo/undo-design.md sections 3.1, 3.2 and 10.1.
 */

import {
    type GraphBackgroundConfig,
    type GraphSelectionStyleConfig,
    type LayoutTransitionConfig,
} from "../../config/GraphStyle";
import { GraphtyError } from "../../errors/GraphtyError";
import { CONFIG_KEYS } from "../configKeys";
import type { UndoableContext, UndoableDefinition } from "../project/Dispatcher";
import { deepFreeze } from "../project/draft";
import { deepEquals } from "../styles/predicate";
import type { TimelineHiddenLook } from "../styles/rows";
import type { GraphFraming, ProjectConfig, ProjectConfigPatch, RunPlacement, SessionDataConfig } from "../types";
import { dropUnusedShaderCopies, namedShaders, settleShaderCopies, shaderIdsIn } from "./shaderCopies";

/** `config.set`: write project settings. */
export interface ConfigSetCommand {
    readonly op: "config.set";
    readonly values: ProjectConfigPatch;
}

/**
 * Whether a value is a plain object, which a patch recurses into.
 *
 * Twin of `utils/isPlainObject`, kept apart on purpose: that one also accepts a null-prototype
 * object, and a config patch does not, so merging them would change what `config.set` accepts.
 * @param value - The value.
 * @returns True for `{...}`.
 */
function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;
}

/**
 * The error of a patch that names something that is not a project setting, or a value a setting
 * cannot take.
 * @param message - What is wrong.
 * @param details - The key and value.
 * @param cause - The schema's own complaint, when there is one.
 * @returns The error.
 */
function badPatch(message: string, details: Readonly<Record<string, unknown>>, cause?: unknown): GraphtyError {
    return new GraphtyError({
        code: "E_BAD_COMMAND",
        message,
        source: "config",
        details,
        ...(cause === undefined ? {} : { cause }),
    });
}

/**
 * The leaves a patch writes, checked: every path is a key of the slice, and every value one the
 * key takes. Plain objects are recursed into until a key is reached; a key's value is taken
 * whole.
 * @param values - The patch.
 * @returns Each key written and its value, `undefined` for a key returned to its default.
 * @throws A `GraphtyError` with `E_BAD_COMMAND` naming the first path that is not a project
 *     setting or the first value its key refuses. Nothing is written then.
 */
function configLeaves(values: ProjectConfigPatch): [string, unknown][] {
    const leaves: [string, unknown][] = [];
    const visit = (given: unknown, path: string): void => {
        // `null` clears the author or the name, and one that is empty or only white space is none.
        const value =
            (path === "author" || path === "name") &&
            (given === null || (typeof given === "string" && !/\S/u.test(given)))
                ? undefined
                : given;
        const key = CONFIG_KEYS.get(path);
        if (key !== undefined) {
            if (value !== undefined) {
                // A transform can throw rather than refuse (a color it cannot parse): refused all the same.
                let parsed: ReturnType<typeof key.schema.safeParse>;
                try {
                    parsed = key.schema.safeParse(value);
                } catch (cause) {
                    throw badPatch(
                        `${JSON.stringify(value)} is not a value the setting "${path}" takes.`,
                        { key: path, value },
                        cause,
                    );
                }

                if (!parsed.success) {
                    throw badPatch(
                        `${JSON.stringify(value)} is not a value the setting "${path}" takes: ${parsed.error.issues[0]?.message ?? "refused"}.`,
                        { key: path, value },
                        parsed.error,
                    );
                }
            }

            leaves.push([path, value]);
            return;
        }

        const within = path === "" ? "" : `${path}.`;
        if (!isPlainObject(value) || ![...CONFIG_KEYS.keys()].some((each) => each.startsWith(within))) {
            throw badPatch(
                `"${path}" is not a project setting, so config.set cannot change it. The settings are: ${[...CONFIG_KEYS.keys()].join(", ")}.`,
                { key: path },
            );
        }

        for (const [name, child] of Object.entries(value)) {
            visit(child, `${within}${name}`);
        }
    };

    visit(values, "");
    return leaves;
}

/**
 * The value at a dotted path of the settings in effect.
 * @param config - The settings.
 * @param path - The key, such as `data.knownFields.nodeTimePath`.
 * @returns The value, or undefined.
 */
function readPath(config: ProjectConfig, path: string): unknown {
    return path.split(".").reduce<unknown>((at, name) => (at as Record<string, unknown> | undefined)?.[name], config);
}

/**
 * The step's name: the one setting it changed, or how many.
 * @param command - The command.
 * @returns The label.
 */
function labelOf(command: ConfigSetCommand): string {
    const keys = configLeaves(command.values).map(([path]) => path);
    return keys.length === 1 ? `Changed the setting "${keys[0]}"` : `Changed ${keys.length} settings`;
}

const configSet: UndoableDefinition<ConfigSetCommand> = {
    op: "config.set",
    moves: false,
    // The background and the selection highlight are drawn.
    draws: true,
    // One round-trip fixture per group of keys.
    variants: [...new Set([...CONFIG_KEYS.values()].map((key) => key.group))],
    lane: { kind: "immediate" },
    // A background naming a catalog shader copies it into the project in this step.
    keys: (command) => [...configLeaves(command.values).map(([path]) => `config/${path}`), "shaders"],
    undo: {
        kind: "undoable",
        label: labelOf,
        fact: (command) => ({
            code: "config.set",
            params: { keys: configLeaves(command.values).map(([path]) => path) },
        }),
        // Dragging a color picker is one step: consecutive sets of the same keys merge.
        coalesce: (command) =>
            `config:${configLeaves(command.values)
                .map(([path]) => path)
                .sort()
                .join(",")}`,
    },
    execute: (command, ctx) => {
        const effective = ctx.services.config?.();
        const named = namedShaders(ctx.state);
        settleShaderCopies(shaderIdsIn(command.values), ctx.draft, ctx.services);
        let addDefaultRows = false;
        for (const [path, value] of configLeaves(command.values)) {
            // What the key reads as now, and whether this write changes it.
            const current = effective === undefined ? undefined : readPath(effective, path);
            const same =
                effective !== undefined &&
                deepEquals(value === undefined ? undefined : CONFIG_KEYS.get(path)?.schema.parse(value), current);
            if (same && value !== undefined && !ctx.state.config.has(path)) {
                // An unset key already reads as its default: writing that default changes nothing.
                continue;
            }

            if (value === undefined) {
                ctx.draft.config.delete(path);
            } else {
                ctx.draft.config.set(path, value);
            }

            // Turning `startingRows` on writes the default rows; writing the value already in effect
            // (a project opened over the same settings) writes none.
            addDefaultRows ||= path === "startingRows" && value === true && !same;
        }

        dropUnusedShaderCopies(named, ctx.state, ctx.draft, ctx.services);

        // The default rows arrive with the setting, in its step: undo takes both back. Written once
        // every key is, so they take the `pinnedStyle`, `hoveredStyle` and selection look written
        // with it. They are plain data from then on: no later setting adds, removes or rewrites one.
        if (addDefaultRows) {
            ctx.services.styles?.execute({ op: "style.patch", action: "addDefaultRows" }, ctx.draft);
        }

        addTimelineRowOnce(ctx);
    },
};

/**
 * The timeline's row arrives the first time a project with the starting rows has a time field,
 * once: `timelineHiddenAdded` records that it came, in the same step, so turning the timeline off
 * and on again, or deleting the row, never brings it back. Written after the other default rows,
 * it lands at the bottom of the top-pinned rows, beneath Filtered Out.
 * @param ctx - The `config.set` being executed, its keys already written.
 */
function addTimelineRowOnce(ctx: UndoableContext): void {
    const after = ctx.services.config?.();
    const known = after?.data.knownFields;
    const timed = (known?.nodeTimePath ?? known?.edgeTimePath ?? null) !== null;
    if (after?.startingRows !== true || after.timelineHiddenAdded || !timed) {
        return;
    }

    ctx.draft.config.set("timelineHiddenAdded", true);
    ctx.services.styles?.execute({ op: "style.patch", action: "addDefaultRows", timelineHidden: true }, ctx.draft);
}

/**
 * An object's keys whose values are set, so an unset setting is absent rather than `undefined`.
 * @param values - The values.
 * @returns The same object less its `undefined` keys.
 */
function definedOnly<T extends object>(values: T): Partial<T> {
    return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as Partial<T>;
}

/**
 * The project settings a slice holds, with every absent key at its default.
 * @param slice - The `config` slice.
 * @param base - The data configuration an absent `data.` key reads from: the element's defaults,
 *     or what a headless session was built with.
 * @returns The settings, frozen.
 */
export function readProjectConfig(slice: ReadonlyMap<string, unknown>, base: SessionDataConfig): ProjectConfig {
    // The parsed values are fresh objects, so freezing them reaches nothing the caller holds.
    const read = (path: string): unknown => deepFreeze(CONFIG_KEYS.get(path)?.schema.parse(slice.get(path)));
    const data: Record<string, unknown> = { ...base, knownFields: { ...base.knownFields } };
    for (const path of CONFIG_KEYS.keys()) {
        if (path.startsWith("data.") && slice.has(path)) {
            const [, first, second] = path.split(".");
            if (second === undefined) {
                data[first] = read(path);
            } else {
                (data[first] as Record<string, unknown>)[second] = read(path);
            }
        }
    }

    Object.freeze(data.knownFields);
    const author = slice.get("author");
    const name = slice.get("name");
    const layoutTransition = read("layoutTransition") as LayoutTransitionConfig | undefined;
    const viewRotation = read("viewRotation") as number | undefined;
    const framing = read("framing") as GraphFraming | undefined;
    const minMarkSize = read("minMarkSize") as ProjectConfig["minMarkSize"];
    const pinned = slice.has("pinnedStyle") ? (read("pinnedStyle") as GraphSelectionStyleConfig) : undefined;
    const hovered = slice.has("hoveredStyle") ? (read("hoveredStyle") as GraphSelectionStyleConfig) : undefined;
    return Object.freeze({
        data: Object.freeze(data) as SessionDataConfig,
        runAlgorithmsOnLoad: read("runAlgorithmsOnLoad") as boolean,
        background: read("background") as GraphBackgroundConfig,
        selectionStyle: read("selectionStyle") as GraphSelectionStyleConfig,
        ...(pinned === undefined ? {} : { pinnedStyle: pinned }),
        ...(hovered === undefined ? {} : { hoveredStyle: hovered }),
        startingRows: read("startingRows") as boolean,
        hideUnpainted: read("hideUnpainted") as boolean,
        editableBase: read("editableBase") as boolean,
        timelineHiddenLook: read("timelineHiddenLook") as TimelineHiddenLook,
        timelineHiddenAdded: read("timelineHiddenAdded") as boolean,
        startingCamerasWritten: read("startingCamerasWritten") as boolean,
        runPlacement: read("runPlacement") as RunPlacement,
        layoutBehavior: Object.freeze({
            preSteps: read("layoutBehavior.preSteps") as number,
            stepMultiplier: read("layoutBehavior.stepMultiplier") as number,
            minDelta: read("layoutBehavior.minDelta") as number,
        }),
        ...definedOnly({ layoutTransition, viewRotation, framing, minMarkSize }),
        ...(typeof author === "string" ? { author } : {}),
        ...(typeof name === "string" ? { name } : {}),
    });
}

/** The config op's definition. */
export const CONFIG_DEFINITIONS = [configSet] as const;
