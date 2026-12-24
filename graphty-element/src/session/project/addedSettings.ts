/**
 * @file The settings a version 1 file saved from 2026-10-25 until 2026-11-15 left out when they
 * held their default, read back as the value that default had. The version 1 reader and the
 * version 1 to 2 migration both read a file's settings through it.
 */

/**
 * The settings that files saved from 2026-10-25 until 2026-11-15 left out when they held their
 * default, with the value that default had. Every save now writes every setting, so a later
 * build that changes a default never changes an older file; one of these files reads its left-out
 * settings back as these frozen values, never as the reading build's defaults.
 */
const ADDED_SETTINGS: readonly (readonly [group: readonly string[], leaf: string, fallback: unknown])[] = [
    [["data", "knownFields"], "edgeWeightMeaning", null],
    [["selectionStyle"], "edgeColor", "#0077BB"],
    [["selectionStyle"], "edgeScale", 2.5],
    [["selectionStyle"], "edgeOpacity", 1],
];

/**
 * The object holding a setting.
 * @param config - The settings.
 * @param group - The path to the object holding the setting.
 * @returns The object, or undefined when one on the way is missing.
 */
function parentOf(config: Record<string, unknown>, group: readonly string[]): Record<string, unknown> | undefined {
    let at = config;
    for (const key of group) {
        if (!isObject(at[key])) {
            return undefined;
        }
        at = at[key];
    }

    return at;
}

/**
 * A file's settings with every added setting it leaves out set to its default, where the file
 * holds the setting's group (a file without `selectionStyle` leaves the session's as it was).
 * @param saved - The settings as the file holds them.
 * @returns A copy with the defaults filled in.
 */
export function withAddedDefaults(saved: unknown): Record<string, unknown> {
    const config = isObject(saved) ? structuredClone(saved) : {};
    for (const [group, leaf, fallback] of ADDED_SETTINGS) {
        const parent = parentOf(config, group);
        if (parent !== undefined && !(leaf in parent)) {
            parent[leaf] = fallback;
        }
    }

    return config;
}

/**
 * Whether a value is a plain object.
 * @param value - The value.
 * @returns True when it is.
 */
function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
