/**
 * @file `project`, `capture` and `immersive`: the project's settings and name, pictures and video
 * of the graph (handed to the host, never to the model), and VR and AR. All three are on-demand.
 */

import { z } from "zod";

import type { MeasurementDeclaration } from "../../../catalog/types";
import type { ModelDefaultsPatch } from "../../../session/assets/AssetsApi";
import { DEFAULT_BACKGROUND_IMAGE_SIZE, prepareBackgroundImage } from "../../../session/backgroundImage";
import { CONFIG_KEYS, unwrap } from "../../../session/configKeys";
import type { ProjectConfigPatch } from "../../../session/types";
import { MAX_STRING, text } from "../fields";
import { toJson } from "../shape";
import {
    type ActionContext,
    type ActionSpec,
    gated,
    GateHold,
    type JsonObject,
    type ToolDefinition,
    ToolRefusal,
} from "../types";
import { coded, ok } from "./common";

/** The longest run name `runs.rename` takes. */
const MAX_RUN_NAME = 1024;

/**
 * The project's setting groups, each a field of `config.set`. The session validates the values;
 * each group is a catalog entry `catalog` search finds.
 */
export const SETTING_GROUPS = Object.freeze({
    background: "The background color or skybox behind the graph.",
    selectionStyle: "How selected nodes and edges are drawn.",
    layoutBehavior: "Whether the layout restarts on edits and how it settles.",
    runAlgorithmsOnLoad: "Whether the configured algorithms run when data loads.",
    data: "How records are read: the id, label, endpoint and weight columns, and whether edges are directed or undirected.",
    author: "The project's author.",
    name: "The project's name.",
    framing: "How the camera frames the graph.",
    layoutTransition: "How nodes move to a new layout.",
    minMarkSize: "The smallest size nodes and edges are drawn.",
    pinnedStyle: "How pinned nodes are drawn.",
    hoveredStyle: "How the hovered node is drawn.",
    runPlacement: "Where a run's style layers go in the stack.",
    startingRows: "The style rows a new project starts with.",
    startingCamerasWritten: "Whether the starting cameras were written into this project.",
    viewRotation: "How the view turns.",
} as const);

/** One setting group. */
type SettingGroup = keyof typeof SETTING_GROUPS;

/** A tree of setting leaves by path, which becomes nested objects. */
interface LeafTree {
    [name: string]: LeafTree | z.ZodType;
}

/**
 * Nested objects of a tree of leaves, every key optional: a group's settings merge key by key.
 * @param tree - The leaves.
 * @returns The object schema.
 */
function objectOf(tree: LeafTree): z.ZodObject {
    return z.strictObject(
        Object.fromEntries(
            Object.entries(tree).map(([name, node]) => [
                name,
                (node instanceof z.ZodType ? node : objectOf(node)).optional(),
            ]),
        ),
    );
}

/**
 * One setting group's schema, generated from the project settings the session declares
 * (`config.set`'s keys): a group named for a setting takes its value, any other an object of its
 * settings by path.
 * @param group - The group.
 * @returns Its schema.
 */
export function settingSchema(group: SettingGroup): z.ZodType {
    const leaves = [...CONFIG_KEYS].filter(([, key]) => key.group === group);
    const own = leaves.find(([path]) => path === group);
    if (own !== undefined) {
        // Without its default, so validating a patch never fills in a key the call did not name.
        return unwrap(own[1].schema);
    }

    const tree: LeafTree = {};
    for (const [path, key] of leaves) {
        const parts = path.split(".").slice(1);
        let at = tree;
        for (const part of parts.slice(0, -1)) {
            at[part] ??= {};
            at = at[part] as LeafTree;
        }

        at[parts.at(-1) ?? ""] = unwrap(key.schema);
    }

    return objectOf(tree);
}

const settings = Object.fromEntries(
    (Object.keys(SETTING_GROUPS) as SettingGroup[]).map((group) => [
        group,
        settingSchema(group).optional().describe(SETTING_GROUPS[group]),
    ]),
);

/**
 * The longest side a background picture may be kept at on this device: the background image
 * default, or the GPU's own texture limit when it is smaller.
 * @param graph - The renderer, when there is one.
 * @returns Pixels.
 */
function backgroundSizeLimit(graph: unknown): number {
    const caps = (graph as { engine?: { getCaps?: () => { maxTextureSize?: number } } }).engine?.getCaps?.();
    return Math.min(DEFAULT_BACKGROUND_IMAGE_SIZE, caps?.maxTextureSize ?? DEFAULT_BACKGROUND_IMAGE_SIZE);
}

/**
 * Make a picture with the provider's image model and set it as the background. The reader is
 * asked first (gate `"paid"`, preview `{ provider, model, costUsd }`), since the provider bills it;
 * once made it is drawn at once, and one undo of the message brings the previous background back.
 * @param context - The action's context.
 * @param prompt - What the picture shows.
 * @param projection - A photo dome around the graph, or flat behind it.
 * @returns What was made: its size as stored, the model and the cost.
 */
async function generateBackground(
    context: ActionContext,
    prompt: string,
    projection: "dome" | "flat",
): Promise<JsonObject> {
    const { host, message, tx, signal } = context;
    const provider = host.provider ?? "";
    if (host.image === undefined) {
        // The procedural alternative, offered by name: a background shader (`shaders` add).
        throw new ToolRefusal("AI_NOT_AVAILABLE", {
            name: "generate_background",
            requirement: "image-model",
            provider,
            alternative: "shaders",
        });
    }

    const quote = { provider, model: host.image.model.id, costUsd: host.image.model.costUsd };
    if (gated(message, "paid")) {
        throw new GateHold("paid", quote);
    }

    const made = await host.image.generate(prompt, signal);
    if (made.code !== "AI_COMPLETED") {
        throw new ToolRefusal(made.code, made.params);
    }

    const prepared = await prepareBackgroundImage(made.image, { maxSize: backgroundSizeLimit(context.graph) });
    if (!prepared.ok) {
        throw new ToolRefusal(prepared.problem.code, prepared.problem.params as JsonObject);
    }

    const background = {
        backgroundType: "skybox" as const,
        data: prepared.data,
        ...(projection === "flat" ? { projection } : {}),
    };
    await coded(() => tx.config.set({ background }));
    const { width, height, scaled } = prepared;
    return { ...quote, projection, width, height, scaled, bytes: prepared.data.length };
}

/** The `project` tool. */
export const projectTool: ToolDefinition = {
    name: "project",
    plainName: "Project",
    core: false,
    description:
        "Project settings (background, selection style, layout behavior, data columns, direction), a model's own settings, its name, what a column measures, and whether it has unsaved changes; a background picture made from a prompt. Saving is the reader's application's. The data source's own name is import_data rename_source.",
    example: { action: "settings", data: { knownFields: { nodeLabelPath: "name" } } },
    actions: [
        {
            name: "model_settings",
            summary: "a model's own settings; null removes",
            fields: {
                model: z.string().max(MAX_STRING).describe("The model's asset id or URL, as node.model names it."),
                values: z
                    .record(
                        z.string().max(100),
                        z.union([z.string().max(MAX_STRING), z.number(), z.boolean(), z.null()]),
                    )
                    .optional()
                    .describe("node.model* values every node drawing it starts from."),
                hiddenTextures: z
                    .array(z.string().max(MAX_STRING))
                    .max(256)
                    .optional()
                    .describe("Picture names (inspect pictures) drawn without."),
            },
            effect: "write",
            reaches: [{ door: "AssetsApi.setDefaults" }, { op: "asset.defaults" }],
            run: async ({ tx }, args) => {
                const record = await coded(() =>
                    tx.assets.setDefaults(text(args.model), {
                        ...(args.values === undefined ? {} : { style: args.values as ModelDefaultsPatch["style"] }),
                        ...(Array.isArray(args.hiddenTextures)
                            ? { hiddenTextures: args.hiddenTextures as string[] }
                            : {}),
                    }),
                );
                return ok(record.defaults ?? null, { model: record.id });
            },
        },
        {
            name: "settings",
            summary: "Change project settings; only the groups given change.",
            fields: settings,
            effect: "write",
            reaches: [
                { op: "config.set" },
                { door: "SessionConfig.set" },
                ...Object.keys(SETTING_GROUPS).map((key) => ({ catalog: `settings/${key}` })),
            ],
            run: async ({ tx }, args) => {
                const patch = Object.fromEntries(Object.entries(args).filter(([key]) => key in SETTING_GROUPS));
                if (Object.keys(patch).length === 0) {
                    throw new ToolRefusal("AI_ARG_INVALID", { path: "settings", allowed: Object.keys(SETTING_GROUPS) });
                }

                await coded(() => tx.config.set(patch as ProjectConfigPatch));
                return ok(undefined, { changed: Object.keys(patch).join(",") });
            },
        },
        {
            name: "generate_background",
            summary:
                "Make a picture from a prompt with the provider's image model and set it as the background: a photo dome around the graph, or flat behind it (a texture or backdrop). The provider bills each picture; the reader approves the cost first. Without an image model, a background shader (shaders) draws one instead.",
            fields: {
                prompt: z.string().min(1).max(MAX_STRING).describe("What the picture shows."),
                projection: z
                    .enum(["dome", "flat"])
                    .optional()
                    .describe("dome (default) wraps the graph and turns with the camera; flat stays still behind it."),
            },
            effect: "write",
            keywords: ["image", "picture", "photo", "skybox", "wallpaper", "backdrop"],
            reaches: [{ op: "config.set" }, { door: "SessionConfig.set" }],
            run: async (context, args) =>
                ok(
                    undefined,
                    await generateBackground(context, text(args.prompt), args.projection === "flat" ? "flat" : "dome"),
                ),
        },
        {
            name: "rename",
            summary: "Rename the project.",
            fields: { name: z.string().max(200).describe("The new name.") },
            effect: "write",
            reaches: [{ door: "ProjectApi.rename" }, { op: "config.set" }],
            run: async ({ tx }, args) => {
                await coded(() => tx.project.rename(text(args.name)));
                return ok(undefined, { name: text(args.name) });
            },
        },
        {
            name: "rename_run",
            summary: "Give an algorithm run its own name; null for the default.",
            fields: {
                run: z.string().max(200).describe("The run's id."),
                runName: z.string().max(MAX_RUN_NAME).nullable().describe("The new name."),
            },
            effect: "write",
            reaches: [{ door: "RunsApi.rename" }, { op: "algo.rename" }],
            run: async ({ tx }, args) => {
                const run = text(args.run);
                const name = args.runName === null ? null : text(args.runName);
                if (tx.runs.get(run) === undefined) {
                    throw new ToolRefusal("AI_UNKNOWN_RUN", { run, runs: tx.runs.list().map((each) => each.id) });
                }

                await coded(() => tx.runs.rename(run, name));
                return ok(undefined, { run, name });
            },
        },
        {
            name: "declare",
            summary: "Say what an attribute measures, so it is colored and binned right.",
            fields: {
                column: z.string().max(200).describe("Attribute name."),
                on: z.enum(["node", "edge"]).optional().describe("Default node."),
                measurement: z.enum(["categorical", "quantitative", "time", "ordinal"]).describe("What it measures."),
                order: z
                    .array(z.union([z.string().max(MAX_STRING), z.number()]))
                    .max(100)
                    .optional()
                    .describe("For ordinal: the order."),
            },
            effect: "write",
            reaches: [{ op: "data.declare" }, { door: "SessionDataApi.declare" }],
            run: async ({ tx }, args) => {
                const kind = args.on === "edge" ? "edge" : "node";
                const name = text(args.column).replace(/^data\./, "");
                const declaration: MeasurementDeclaration =
                    args.measurement === "ordinal"
                        ? { measurement: "ordinal", order: (args.order ?? []) as (string | number)[] }
                        : { measurement: args.measurement as "categorical" | "quantitative" | "time" };
                await coded(() => tx.data.declare({ kind, name }, declaration));
                return ok(undefined, { column: name, measurement: declaration.measurement });
            },
        },
        {
            name: "status",
            summary: "The project's name, settings, unsaved changes and undo depth.",
            fields: {},
            effect: "read",
            reaches: [
                { door: "ProjectApi.id" },
                { door: "ProjectApi.name" },
                { door: "ProjectApi.dirty" },
                { door: "SessionConfig.hideUnpainted" },
                { door: "SessionConfig.timelineHiddenLook" },
                { door: "SessionConfig.timelineHiddenAdded" },
                ...Object.keys(SETTING_GROUPS).map((group) => ({ door: `SessionConfig.${group}` })),
            ],
            run: ({ tx, session }) =>
                Promise.resolve(
                    ok({
                        id: tx.project.id,
                        name: tx.project.name,
                        dirty: tx.project.dirty,
                        undoable: session.history.position,
                        hideUnpainted: tx.config.hideUnpainted,
                        timelineHiddenLook: tx.config.timelineHiddenLook,
                        timelineHiddenAdded: tx.config.timelineHiddenAdded,
                        // Every setting group, as it reads now.
                        settings: Object.fromEntries(
                            Object.keys(SETTING_GROUPS).map((group) => [
                                group,
                                toJson(tx.config[group as SettingGroup]),
                            ]),
                        ),
                    }),
                ),
        },
    ] satisfies ActionSpec[],
};

/** What only the renderer captures. */
interface Capturer {
    captureScreenshot(
        options: object,
    ): Promise<{ blob: Blob; metadata: { width: number; height: number; format: string; byteSize: number } }>;
    captureAnimation(
        options: object,
    ): Promise<{ blob: Blob; metadata: { width: number; height: number; format: string; duration: number } }>;
    cancelAnimationCapture(): boolean;
    stopAnimationCapture(): boolean;
    isVRSupported(): Promise<boolean>;
    isARSupported(): Promise<boolean>;
}

/**
 * The renderer, or a refusal in a headless session.
 * @param context - The action's context.
 * @param member - The member needed.
 * @returns The renderer.
 */
function capturer(context: ActionContext, member: keyof Capturer): Capturer {
    const graph = context.graph as unknown as Partial<Capturer>;
    if (typeof graph[member] !== "function") {
        throw new ToolRefusal("AI_NOT_AVAILABLE", { name: member, requirement: "renderer" });
    }

    return graph as Capturer;
}

const side = z.number().int().min(16).max(4096).optional().describe("Pixels, at most 4096.");

/** The `capture` tool. */
export const captureTool: ToolDefinition = {
    name: "capture",
    plainName: "Capture",
    core: false,
    description:
        "Takes a picture or records a short video of the graph and hands it to the reader's application. You receive only its size.",
    example: { action: "screenshot", width: 1600, height: 900 },
    actions: [
        {
            name: "screenshot",
            summary: "Capture a still picture.",
            fields: {
                width: side,
                height: side,
                format: z.enum(["png", "jpeg", "webp"]).optional().describe("Default png."),
            },
            effect: "read",
            reaches: [{ door: "Graph.captureScreenshot" }],
            run: async (context, args) => {
                const result = await coded(() =>
                    capturer(context, "captureScreenshot").captureScreenshot({
                        ...(args.width === undefined ? {} : { width: args.width }),
                        ...(args.height === undefined ? {} : { height: args.height }),
                        ...(args.format === undefined ? {} : { format: args.format }),
                    }),
                );
                context.host.emit({
                    type: "ai-export-ready",
                    format: result.metadata.format,
                    data: result.blob,
                    losses: [],
                });
                const { width, height, format, byteSize } = result.metadata;
                return ok(undefined, { format, width, height, bytes: byteSize });
            },
        },
        {
            name: "animation",
            summary: "Record a short video while the camera and layout move, or record a saved tour.",
            fields: {
                seconds: z
                    .number()
                    .min(1)
                    .max(30)
                    .optional()
                    .describe("How long, 1 to 30 seconds; a tour sets its own."),
                tour: z.string().min(1).max(MAX_STRING).optional().describe("A saved tour's name, to record it."),
                width: side,
                height: side,
            },
            effect: "read",
            reaches: [{ door: "Graph.captureAnimation" }],
            run: (context, args) => {
                if (args.seconds === undefined && args.tour === undefined) {
                    throw new ToolRefusal("AI_ARG_INVALID", { path: "seconds", expected: "seconds or tour" });
                }

                const graph = capturer(context, "captureAnimation");
                // A recording takes seconds: it settles after the batch commits, when it is the
                // batch's last call, and a canceled message stops it.
                return Promise.resolve({
                    settle: async ({ signal, host }) => {
                        const stop = (): void => {
                            graph.cancelAnimationCapture();
                        };
                        signal.addEventListener("abort", stop, { once: true });
                        let result: Awaited<ReturnType<Capturer["captureAnimation"]>>;
                        try {
                            result = await coded(() =>
                                graph.captureAnimation({
                                    ...(args.seconds === undefined ? {} : { duration: Number(args.seconds) * 1000 }),
                                    ...(args.tour === undefined ? {} : { tour: text(args.tour) }),
                                    ...(args.width === undefined ? {} : { width: args.width }),
                                    ...(args.height === undefined ? {} : { height: args.height }),
                                }),
                            );
                        } finally {
                            signal.removeEventListener("abort", stop);
                        }

                        host.emit({
                            type: "ai-export-ready",
                            format: result.metadata.format,
                            data: result.blob,
                            losses: [],
                        });
                        const { width, height, format } = result.metadata;
                        return ok(undefined, { format, width, height, bytes: result.blob.size });
                    },
                });
            },
        },
        {
            name: "cancel",
            summary: "Stop a video recording.",
            fields: {},
            effect: "exempt",
            reaches: [{ door: "Graph.cancelAnimationCapture" }],
            run: (context) =>
                Promise.resolve(
                    ok(undefined, { canceled: capturer(context, "cancelAnimationCapture").cancelAnimationCapture() }),
                ),
        },
        {
            name: "stop",
            summary: "End a video recording now and keep what it has recorded.",
            fields: {},
            effect: "exempt",
            reaches: [{ door: "Graph.stopAnimationCapture" }],
            run: (context) =>
                Promise.resolve(
                    ok(undefined, { stopped: capturer(context, "stopAnimationCapture").stopAnimationCapture() }),
                ),
        },
    ] satisfies ActionSpec[],
};

/** The `immersive` tool. */
export const immersiveTool: ToolDefinition = {
    name: "immersive",
    plainName: "VR and AR",
    core: false,
    description: "Enters or leaves virtual or augmented reality, and says whether this device supports them.",
    example: { action: "enter", mode: "vr" },
    actions: [
        {
            name: "enter",
            summary: "Enter VR or AR.",
            fields: { mode: z.enum(["vr", "ar"]).describe("vr or ar.") },
            effect: "exempt",
            reaches: [{ op: "view.immersive" }],
            run: async ({ tx }, args) => {
                await coded(() => tx.execute({ op: "view.immersive", mode: args.mode as "vr" | "ar" }));
                return ok(undefined, { mode: text(args.mode) });
            },
        },
        {
            name: "exit",
            summary: "Leave VR or AR.",
            fields: {},
            effect: "exempt",
            reaches: [{ op: "view.immersive" }],
            run: async ({ tx }) => {
                await coded(() => tx.execute({ op: "view.immersive", mode: null }));
                return ok();
            },
        },
        {
            name: "support",
            summary: "Whether this device can enter VR and AR.",
            fields: {},
            effect: "read",
            reaches: [{ door: "Graph.isVRSupported" }, { door: "Graph.isARSupported" }],
            run: async (context) => {
                const graph = capturer(context, "isVRSupported");
                return ok({ vr: await graph.isVRSupported(), ar: await graph.isARSupported() });
            },
        },
    ] satisfies ActionSpec[],
};
