/**
 * @file A version 1 file's listed loads, read as a version 1 open reads them: the data member's
 * `sources` beside what the sources member lists, and the shape a listed load must have.
 */

import type { LoadedSource } from "../types";

/**
 * Whether a value is a plain JSON object.
 * @param value - The value.
 * @returns True for `{...}`.
 */
function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * What a load's entry in the data member's `sources` holds that the sources member does not: the
 * columns it read among them, which a replace takes off the rows it keeps (issue #11700).
 */
const HELD_CHOICES = ["join", "choices", "mapping", "leftOut", "readColumns"] as const;

/**
 * The loads a sources member lists, each with the join, choices and mapping the data member's
 * `sources` holds for the same key, which the sources member does not record.
 * @param listed - The loads the sources member lists.
 * @param held - The data member's `sources`.
 * @returns The loads, with what the data member held for each.
 */
export function withHeldChoices(listed: unknown, held: unknown): unknown {
    if (!Array.isArray(listed) || !Array.isArray(held)) {
        return listed;
    }

    const byKey = new Map(held.filter(isObject).map((each) => [each.key, each]));
    return listed.map((each: unknown) => {
        const saved = isObject(each) ? byKey.get(each.key) : undefined;
        if (saved === undefined) {
            return each;
        }

        const kept = HELD_CHOICES.filter((name) => saved[name] !== undefined).map((name): [string, unknown] => [
            name,
            saved[name],
        ]);
        return { ...(each as Record<string, unknown>), ...Object.fromEntries(kept) };
    });
}

/**
 * Whether a saved value is shaped like one entry of `data.sources()`: only then are a file's loads
 * listed, as a version 1 open lists them.
 * @param value - The saved value.
 * @returns True when it is.
 */
export function isLoadedSource(value: unknown): value is LoadedSource {
    if (!isObject(value) || !Array.isArray(value.tables) || !isObject(value.added)) {
        return false;
    }

    const { leftOut, tableRows, join, readColumns } = value;
    const names = (list: unknown): boolean => Array.isArray(list) && list.every((name) => typeof name === "string");
    const edgeOk = (edge: unknown): boolean =>
        isObject(edge) &&
        isObject(edge.values) &&
        (edge.line === undefined || typeof edge.line === "number") &&
        (edge.missingEnds === undefined ||
            (Array.isArray(edge.missingEnds) && edge.missingEnds.every((end) => end === "source" || end === "target")));
    const leftOutOk =
        leftOut === undefined ||
        (isObject(leftOut) &&
            typeof leftOut.rows === "number" &&
            typeof leftOut.values === "number" &&
            (leftOut.endColumns === undefined ||
                (isObject(leftOut.endColumns) &&
                    typeof leftOut.endColumns.source === "string" &&
                    typeof leftOut.endColumns.target === "string")) &&
            (leftOut.edges === undefined ||
                (Array.isArray(leftOut.edges) && leftOut.edges.every((edge) => edgeOk(edge)))));
    return (
        // A joined table's join carries the table it joins again from.
        (join === undefined ||
            (isObject(join) && isObject(join.table) && Array.isArray(join.table.rows) && isObject(join.choices))) &&
        (tableRows === undefined ||
            (Array.isArray(tableRows) && tableRows.every((rows) => rows === "nodes" || rows === "edges"))) &&
        (readColumns === undefined ||
            (isObject(readColumns) && names(readColumns.nodes) && names(readColumns.edges))) &&
        typeof value.added.nodes === "number" &&
        typeof value.added.edges === "number" &&
        leftOutOk
    );
}
