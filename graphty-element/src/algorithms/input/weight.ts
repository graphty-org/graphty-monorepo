/**
 * @file Which edge weight a run reads: the run's `weight` option, else the weight the graph was
 * loaded with, checked against the meaning the algorithm reads.
 *
 * One rule for every algorithm with a weighted form, so the same column is never a strength to
 * one run and a distance to the next. A weight whose meaning the algorithm cannot read is left
 * unread -- the run counts edges -- and the run says so with a code, because reading a strength as
 * a distance gives a wrong answer, not a worse one.
 *
 * Nothing here reaches Babylon.js, Lit or the DOM.
 */

import { GraphtyError } from "../../errors";
import type { WeightMeaning, WeightSkip } from "../../session/runs/types";

/** The meaning of a weight an algorithm reads: `"strength"`, `"distance"` or `"capacity"`. */
export type WeightReads = WeightMeaning["meaning"];

/** The weight a graph was loaded with: its column, and its meaning, or null when the load did not say. */
export interface LoadedWeightFact {
    readonly attribute: string;
    readonly meaning: WeightReads | null;
    /** Under source-steps: the edges' weights mix meanings (design 8.6), with their sources. */
    readonly mixed?: { readonly sources: readonly string[] };
}

/** What a run reads, and what its input is built with. */
export interface WeightReading {
    /** The weight the run read, as its `caveats.weight` states it; null when it read none. */
    readonly weight: WeightMeaning | null;
    /** Present when a weight was there but left unread. */
    readonly skipped?: WeightSkip;
    /**
     * What the run's input is asked for: undefined keeps the weights the graph was loaded with,
     * null reads the graph unweighted, a weight reads that column.
     */
    readonly input: WeightMeaning | null | undefined;
}

/**
 * The edge column runs read as the weight: the configured weight path when it names an edge column
 * the last load did not read weights from (a role given after the load), none when the weight role
 * was taken away, else the column the last load read.
 * @param path - `data.knownFields.edgeWeightPath`; null when no column has the weight role.
 * @param loaded - The column the last load read weights from, or null.
 * @param isEdgeColumn - Whether an edge column of that name exists.
 * @returns The column, or null.
 */
export function designatedWeight(
    path: string | null,
    loaded: string | null,
    isEdgeColumn: (name: string) => boolean,
): string | null {
    if (path === null) {
        return null;
    }

    return path !== loaded && isEdgeColumn(path) ? path : loaded;
}

const MEANINGS: readonly unknown[] = ["strength", "distance", "capacity"] satisfies WeightReads[];

/**
 * The run's `weight` option, checked: absent, null, a column name, or a column and its meaning.
 * @param asked - The option as passed.
 * @returns The weight asked for, its meaning null when only a column was named.
 * @throws A `GraphtyError` with `E_OPTION_RANGE` for anything else.
 */
function readAsked(asked: unknown): LoadedWeightFact | null | undefined {
    if (asked === undefined || asked === null) {
        return asked;
    }

    if (typeof asked === "string" && asked !== "") {
        return { attribute: asked, meaning: null };
    }

    const { attribute, meaning } = (typeof asked === "object" ? asked : {}) as Record<string, unknown>;
    if (typeof attribute === "string" && attribute !== "" && MEANINGS.includes(meaning)) {
        return { attribute, meaning: meaning as WeightReads };
    }

    throw new GraphtyError({
        code: "E_OPTION_RANGE",
        message:
            'The "weight" option takes null, an edge column\'s name, or { attribute, meaning } with a meaning of "strength", "distance" or "capacity".',
        source: "run",
        details: { option: "weight", value: asked },
    });
}

/**
 * Which weight a run reads.
 *
 * - An algorithm that reads no weight reads none, whatever was asked.
 * - `asked` null reads none. Absent, the loaded weight; a column name or `{ attribute, meaning }`
 *   overrides it for this run. A column named alone is taken to mean what the algorithm reads.
 * - A strength reader reads a strength, or a weight whose meaning nobody stated; a distance reader
 *   only a distance; a capacity reader only a capacity. Anything else is left unread, with a skip.
 * - A weight read with no stated meaning carries `assumed: true`.
 * @param reads - The meaning the algorithm reads, or null for an algorithm with no weighted form.
 * @param asked - The run's `weight` option.
 * @param loaded - The weight the graph was loaded with, or null.
 * @param stored - The column the store's weights were filled from at load, when it differs from
 *   `loaded` (a weight role given or taken away after the load).
 * @returns What the run reads.
 * @throws A `GraphtyError` with `E_OPTION_RANGE` for a malformed `weight` option.
 */
export function resolveRunWeight(
    reads: WeightReads | null,
    asked: unknown,
    loaded: LoadedWeightFact | null,
    stored: string | null = loaded?.attribute ?? null,
): WeightReading {
    // A class with no weighted form leaves the option to its own schema, whatever it holds.
    if (reads === null) {
        return { weight: null, input: undefined };
    }

    const named = readAsked(asked);

    if (named === null) {
        return { weight: null, input: null };
    }

    if (named === undefined && loaded?.mixed !== undefined) {
        // The one weight rule (design 8.6): weights of several meanings are read as none.
        return {
            weight: null,
            input: null,
            skipped: Object.freeze({
                code: "weight.meaning-mixed",
                params: Object.freeze({ sources: Object.freeze([...loaded.mixed.sources]) }),
            }),
        };
    }

    const candidate = named === undefined ? loaded : { attribute: named.attribute, meaning: named.meaning ?? reads };

    if (candidate === null) {
        // No weight: the store's weights all read 1, unless a load filled them from a column whose
        // weight role was taken away since.
        return { weight: null, input: stored === null ? undefined : null };
    }

    if (candidate.meaning === reads || (reads === "strength" && candidate.meaning === null)) {
        // A meaning nobody stated is the algorithm's own assumption, and the run says so.
        const weight: WeightMeaning = Object.freeze({
            attribute: candidate.attribute,
            meaning: reads,
            ...(candidate.meaning === null ? { assumed: true as const } : {}),
        });
        // The loaded column is the store's own weights: read them rather than the column again.
        return { weight, input: candidate.attribute === stored ? undefined : weight };
    }

    return {
        weight: null,
        input: null,
        skipped: Object.freeze({
            code: "weight.meaning-mismatch",
            params: Object.freeze({ attribute: candidate.attribute, meaning: candidate.meaning, reads }),
        }),
    };
}

/**
 * A distance reader's reading with the strength it left unread read after all, for an algorithm
 * that has its own use for a strength (a spanning tree keeps the strongest edges; a route with
 * `invertStrength` crosses an edge at 1 / weight). Any other reading is returned as it is.
 * @param reading - What the distance reader reads.
 * @returns The reading, with a skipped strength read.
 */
export function readSkippedStrength(reading: WeightReading): WeightReading {
    if (reading.skipped?.params.meaning !== "strength") {
        return reading;
    }

    const { attribute } = reading.skipped.params as { attribute: string };
    const weight = Object.freeze({ attribute, meaning: "strength" as const });
    // The column is read again for this run: the input left it out as unreadable.
    return { weight, input: weight };
}

/** What a layout's warning about its weight says: a code and its parameters, never a sentence. */
interface LayoutWeightWarning {
    readonly code: "W_WEIGHT_MEANING_ASSUMED" | "W_WEIGHT_MEANING_MISMATCH" | "W_WEIGHT_MEANING_MIXED";
    readonly params: Readonly<Record<string, unknown>>;
}

/** What a layout that reads edge weights reads them as. */
export interface LayoutWeightReading {
    /**
     * `"strength"`: a larger weight is a stronger connection, drawn shorter. `"distance"`: a larger
     * weight is a longer edge. null: the weight is left unread and every edge counts the same.
     */
    readonly meaning: "strength" | "distance" | null;
    /** Present when the meaning was assumed or the weight was left unread. */
    readonly warning?: LayoutWeightWarning;
}

/**
 * How a layout reads the weight the graph was loaded with.
 *
 * The same rule as {@link resolveRunWeight}, run for a layout that can read either a strength or a
 * distance: a distance is read as a distance, a strength as a strength, a weight whose meaning
 * nobody stated as a strength (and the layout says so), and any other meaning -- a capacity -- is
 * left unread (and the layout says so).
 * @param loaded - The weight the graph was loaded with, or null.
 * @returns What the layout reads.
 */
export function resolveLayoutWeight(loaded: LoadedWeightFact | null): LayoutWeightReading {
    const reading = resolveRunWeight(loaded?.meaning === "distance" ? "distance" : "strength", undefined, loaded);
    if (reading.skipped?.code === "weight.meaning-mixed") {
        return { meaning: null, warning: { code: "W_WEIGHT_MEANING_MIXED", params: reading.skipped.params } };
    }
    if (reading.skipped !== undefined) {
        const { attribute, meaning } = reading.skipped.params;
        return { meaning: null, warning: { code: "W_WEIGHT_MEANING_MISMATCH", params: { attribute, meaning } } };
    }

    const { weight } = reading;
    return {
        meaning: weight?.meaning === "distance" ? "distance" : "strength",
        ...(weight?.assumed === true
            ? {
                  warning: {
                      code: "W_WEIGHT_MEANING_ASSUMED",
                      params: { attribute: weight.attribute, meaning: "strength" },
                  },
              }
            : {}),
    };
}

/**
 * A stored weight as the attraction a layout pulls with: a strength as it is, a distance inverted
 * (zero and below clamped, so a zero distance is the strongest pull a float holds).
 * @param weight - The stored weight.
 * @param meaning - What it means.
 * @returns The strength.
 */
export function asStrength(weight: number, meaning: "strength" | "distance"): number {
    return meaning === "distance" ? 1 / Math.max(weight, 1e-6) : weight;
}

/**
 * The `weight` a run asks for: its own option, else the default its algorithm's `weight` option
 * declares (an algorithm whose weighted form is opt-in declares null). Absent from both, the run
 * reads the weight the graph was loaded with.
 * @param asked - The run's `weight` option.
 * @param options - The algorithm's option descriptors.
 * @returns What to hand {@link resolveRunWeight} as `asked`.
 */
export function askedWeight(
    asked: unknown,
    options: readonly { readonly name: string; readonly default?: unknown }[] | undefined,
): unknown {
    return asked === undefined ? options?.find((option) => option.name === "weight")?.default : asked;
}
