/**
 * @file The options the layered layouts (bfs, bipartite and multipartite) share.
 */

import type { F32 } from "@graphty/graph-format";
import type { LayoutResult } from "@graphty/layout";
import { z } from "zod";

import type { OptionsSchema } from "../config";
import { sceneUnits } from "./SnapshotLayoutEngine";

const alignSchema = z.enum(["vertical", "horizontal"]).default("vertical");
const scaleSchema = z.number().positive().default(1);
const aspectRatioSchema = z
    .number()
    .positive()
    .default(4 / 3);

/**
 * The align, scale and aspectRatio entries of a column layout's options schema.
 * @param alignDescription - what the align option's description says
 * @param aspectRatioDescription - what the aspectRatio option's description says
 * @returns the option entries, to spread into defineOptions
 */
export function columnLayoutOptions(alignDescription: string, aspectRatioDescription: string): OptionsSchema {
    return {
        align: {
            schema: alignSchema,
            meta: { label: "Alignment", description: alignDescription },
        },
        scale: {
            schema: scaleSchema,
            meta: { label: "Scale", description: "Scale factor for the layout", step: 0.1 },
        },
        aspectRatio: {
            schema: aspectRatioSchema,
            meta: { label: "Aspect Ratio", description: aspectRatioDescription, step: 0.1 },
        },
    };
}

/** The align, scale, center and aspectRatio fields of a column layout's parsed configuration. */
export const columnLayoutConfigShape = {
    align: alignSchema,
    scale: scaleSchema,
    center: z.array(z.number()).length(2).or(z.null()).default(null),
    aspectRatio: aspectRatioSchema,
};

/**
 * Put the first layer of a layered layout on the top row when its layers are rows (`horizontal`). `@graphty/layout`
 * gives the first layer the smallest y, as NetworkX does, and graphty-element's y runs up, so unmirrored the first
 * layer would be the bottom row and a tree would grow upward. Mirrors y about the center in place; `vertical` (each
 * layer a column, the first on the left) is left as it is.
 * @param result - the layout, mutated
 * @param align - the layout's alignment
 * @param center - the center the layout was asked for, or null for the origin
 * @returns `result`
 */
function firstLayerOnTop(result: LayoutResult, align: string, center: readonly number[] | null): LayoutResult {
    if (align === "horizontal") {
        const cy = center?.[1] ?? 0;
        for (let i = 1; i < result.positions.length; i += result.dim) {
            result.positions[i] = 2 * cy - result.positions[i];
        }
    }
    return result;
}

/** The options every layered layout passes through to `@graphty/layout`. */
interface LayeredOptions {
    readonly align: "vertical" | "horizontal";
    readonly scale: number;
    readonly center: number[] | undefined;
}

/**
 * Run a layered layout and turn its result into scene coordinates, with the first layer on top when the layers are
 * rows.
 * @param config - the engine's parsed configuration
 * @param config.align - the layer direction
 * @param config.scale - the layout scale
 * @param config.center - the center, or null for the origin
 * @param config.scalingFactor - scene units per layout unit
 * @param run - runs the layout with the shared options
 * @returns the coordinates, in scene units
 */
export function drawLayers(
    config: {
        readonly align: "vertical" | "horizontal";
        readonly scale: number;
        readonly center: number[] | null;
        readonly scalingFactor: number;
    },
    run: (options: LayeredOptions) => LayoutResult,
): F32 {
    const { align, scale, center } = config;
    return sceneUnits(
        firstLayerOnTop(run({ align, scale, center: center ?? undefined }), align, center),
        config.scalingFactor,
    );
}
