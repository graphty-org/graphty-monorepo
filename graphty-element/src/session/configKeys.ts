/**
 * @file The keys of the project settings `config.set` writes, one per leaf, named by its dotted
 * path, each with its group and its schema: every leaf of the zod `DataConfig` schema under
 * `data.`, whether the on-load algorithms run, the background, the selection style, the pinned style, the starting rows, the run placement, three
 * layout-behavior keys, the layout transition, the view rotation, the framing, the minimum mark size, the author stamped on notes, and the project's name. Kept apart from the
 * command so a reader of the settings (the assistant's `project` tool) loads the schemas alone.
 */

import { z } from "zod";

import { DataConfig } from "../config/DataConfig";
import { FRAMING_EXTENT_VALUES } from "../config/Framing";
import { GraphBehaviorOpts } from "../config/GraphBehavior";
import { GraphStyle, LayoutTransition } from "../config/GraphStyle";

/** Which part of the project settings a key belongs to: the discriminant of `config.set`. */
type ConfigGroup =
    | "data"
    | "runAlgorithmsOnLoad"
    | "background"
    | "selectionStyle"
    | "pinnedStyle"
    | "hoveredStyle"
    | "startingRows"
    | "startingCamerasWritten"
    | "runPlacement"
    | "layoutBehavior"
    | "layoutTransition"
    | "viewRotation"
    | "framing"
    | "minMarkSize"
    | "author"
    | "name";

/** One key of the `config` slice. */
interface ConfigKey {
    readonly group: ConfigGroup;
    /** Validates a value set, and reads a stored value (or `undefined`) as the setting. */
    readonly schema: z.ZodType;
}

/**
 * Strip the default, prefault and optional wrappers off a schema.
 * @param schema - The schema.
 * @returns The schema inside them.
 */
export function unwrap(schema: z.ZodType): z.ZodType {
    let inner = schema;
    while ("innerType" in inner.def) {
        inner = inner.def.innerType as z.ZodType;
    }

    return inner;
}

/**
 * Every leaf of an object schema, by dotted path.
 * @param shape - The object's shape.
 * @param prefix - The path of the object.
 * @returns The leaves and their schemas.
 */
function leavesOf(shape: Readonly<Record<string, z.ZodType>>, prefix: string): [string, z.ZodType][] {
    return Object.entries(shape).flatMap(([name, schema]): [string, z.ZodType][] => {
        const inner = unwrap(schema);
        return inner instanceof z.ZodObject
            ? leavesOf(inner.shape, `${prefix}${name}.`)
            : [[`${prefix}${name}`, schema]];
    });
}

const LAYOUT = unwrap(GraphBehaviorOpts.shape.layout) as z.ZodObject;

/** Every key of the `config` slice, with its group and schema. */
export const CONFIG_KEYS: ReadonlyMap<string, ConfigKey> = new Map<string, ConfigKey>([
    ...leavesOf(DataConfig.shape, "data.").map(([path, schema]): [string, ConfigKey] => [
        path,
        { group: "data", schema },
    ]),
    ["runAlgorithmsOnLoad", { group: "runAlgorithmsOnLoad", schema: z.boolean().default(false) }],
    ["background", { group: "background", schema: GraphStyle.shape.background }],
    ["selectionStyle", { group: "selectionStyle", schema: unwrap(GraphStyle.shape.selection).prefault({}) }],
    // Unset by default: set, the starting rows gain the Pinned row, drawing this ring.
    ["pinnedStyle", { group: "pinnedStyle", schema: unwrap(GraphStyle.shape.selection) }],
    // Unset by default: set, the starting Hovered row draws this halo.
    ["hoveredStyle", { group: "hoveredStyle", schema: unwrap(GraphStyle.shape.selection) }],
    ["startingRows", { group: "startingRows", schema: z.boolean().default(false) }],
    // Whether an element no shown layer paints is drawn hidden. Grouped with the starting rows,
    // whose Everything row is what paints every element: one round-trip fixture covers both.
    ["hideUnpainted", { group: "startingRows", schema: z.boolean().default(false) }],
    // Deprecated alias of `hideUnpainted`, still read so a caller that sets it keeps its picture.
    ["editableBase", { group: "startingRows", schema: z.boolean().default(false) }],
    // How the Timeline Hidden starting row starts, read only when the row is added.
    ["timelineHiddenLook", { group: "startingRows", schema: z.enum(["hidden", "ghost"]).default("hidden") }],
    // Whether the timeline has written its Timeline Hidden row: set with the row, so it is written once.
    ["timelineHiddenAdded", { group: "startingRows", schema: z.boolean().default(false) }],
    // Whether the session's starting cameras were written into this project: set when they are, so once.
    ["startingCamerasWritten", { group: "startingCamerasWritten", schema: z.boolean().default(false) }],
    ["runPlacement", { group: "runPlacement", schema: z.enum(["beneath", "top"]).default("beneath") }],
    ...(["preSteps", "stepMultiplier", "minDelta"] as const).map((name): [string, ConfigKey] => [
        `layoutBehavior.${name}`,
        { group: "layoutBehavior", schema: LAYOUT.shape[name] as z.ZodType },
    ]),
    ["layoutTransition", { group: "layoutTransition", schema: LayoutTransition.optional() }],
    ["viewRotation", { group: "viewRotation", schema: z.number().min(-360).max(360).optional() }],
    [
        "framing",
        {
            group: "framing",
            schema: z
                .strictObject({
                    extent: z.enum(FRAMING_EXTENT_VALUES),
                    padding: z.number().min(0).optional(),
                    box: z
                        .strictObject({
                            min: z.tuple([z.number(), z.number()]).readonly(),
                            max: z.tuple([z.number(), z.number()]).readonly(),
                        })
                        .refine((b) => b.min[0] < b.max[0] && b.min[1] < b.max[1], "box.min must be below box.max")
                        .optional(),
                    maxZoom: z.number().positive().optional(),
                })
                .optional(),
        },
    ],
    // Unset by default: every mark is drawn at the size its layers paint.
    [
        "minMarkSize",
        {
            group: "minMarkSize",
            schema: z
                .strictObject({ node: z.number().min(0).optional(), edge: z.number().min(0).optional() })
                .optional(),
        },
    ],
    // Who is writing, stamped on each note. Never blank: a blank name is written as no name.
    [
        "author",
        {
            group: "author",
            schema: z.string().refine((name) => Array.from(name).length <= 256, "An author is at most 256 characters."),
        },
    ],
    // The project's name, which a project file carries. Never blank, as the author.
    [
        "name",
        {
            group: "name",
            schema: z.string().refine((name) => Array.from(name).length <= 256, "A name is at most 256 characters."),
        },
    ],
]);

/**
 * Whether an element no shown layer paints is drawn hidden: `hideUnpainted`, or its deprecated
 * alias `editableBase`.
 * @param config - The `config` slice.
 * @returns True to hide what nothing paints.
 */
export function hidesUnpainted(config: ReadonlyMap<string, unknown>): boolean {
    return config.get("hideUnpainted") === true || config.get("editableBase") === true;
}
