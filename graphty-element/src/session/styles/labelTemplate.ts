/**
 * @file Text built from several values: the `{ template: [...] }` binding of a text channel.
 *
 * A template is one string per line. `{path}` reads a value with the same path dialect as a
 * `by` binding; `{path|count}` is how many distinct values that path holds over the layer's
 * elements; `{path|rank}` is this element's value's 1-based place among them, sorted. A line with
 * any value missing is left out, which is how a row about a result disappears before the result
 * exists. Every substituted value is escaped, so data can never inject label markup. The consumer
 * writes every word; nothing here adds one. `{=key}` writes the binding's `values[key]`: a path
 * with its own format and missing-value rule, or fixed words.
 *
 * Nothing here reaches Babylon.js, Lit or the DOM.
 */

import { formatNumber, formatValue } from "../../catalog/data-lists";
import type { BindingNumberFormat, Channel, Path, TemplateValue } from "../../catalog/types";
import { GraphtyError } from "../../errors";
import { escapeLabelMarkup } from "../../utils/labelMarkup";
import { compareGroupKeys } from "../results/types";

/** The channels a template may write: the ones whose words are drawn as label markup. */
export const TEMPLATE_CHANNELS: readonly Channel[] = Object.freeze([
    "node.label",
    "edge.label",
    "node.tooltip",
    "edge.tooltip",
]);

/** What a placeholder asks of its path, and, for a `{=key}` one, how its value is written. */
type Placeholder = {
    readonly path: Path;
    readonly op: "value" | "count" | "rank";
    readonly format?: BindingNumberFormat;
    readonly missing?: "drop" | "skip" | { readonly text: string };
};

/** The values a template's `{=key}` placeholders write. */
type Values = Readonly<Record<string, TemplateValue>> | undefined;

/** One parsed line: literal text and placeholders, in order. */
type Line = readonly (string | Placeholder)[];

/** A template with its placeholders found, and every path it reads. */
export interface ParsedTemplate {
    readonly lines: readonly Line[];
    /** Every path any placeholder reads, without repeats. */
    readonly paths: readonly Path[];
}

/** A placeholder: `{path}` or `{path|op}`. */
const PLACEHOLDER = /\{([^{}|]*)(?:\|([^{}]*))?\}/g;

/**
 * The refusal a malformed template gets.
 * @param message - What is wrong.
 * @param details - The offending values.
 * @returns The error to throw.
 */
function badTemplate(message: string, details: Readonly<Record<string, unknown>>): GraphtyError {
    return new GraphtyError({ code: "E_BAD_LAYER", message, source: "style", details });
}

/**
 * The value a `{=key}` placeholder names, checked, when `values` holds the key.
 * @param raw - The placeholder's text before any `|`.
 * @param values - The binding's values.
 * @returns The value, or undefined when the placeholder is a path.
 * @throws A `GraphtyError` with code `E_BAD_LAYER` when the value is neither a path nor words, or its
 *   format is one `Intl.NumberFormat` refuses.
 */
function keyedValue(raw: string, values: Values): TemplateValue | undefined {
    const key = raw.startsWith("=") ? raw.slice(1) : undefined;
    if (key === undefined || values === undefined || !Object.hasOwn(values, key)) {
        return undefined;
    }

    const value = values[key] as unknown;
    const ok =
        typeof value === "object" &&
        value !== null &&
        (("path" in value && typeof value.path === "string" && value.path.trim() !== "") ||
            ("text" in value && typeof value.text === "string"));
    if (!ok) {
        throw badTemplate(`values.${key} is not a value: write { path } or { text }.`, { key, value });
    }

    const { format } = value as { format?: BindingNumberFormat };
    if (format !== undefined) {
        try {
            formatNumber(0, format);
        } catch (error) {
            throw badTemplate(`values.${key}.format is not one Intl.NumberFormat accepts.`, {
                key,
                format,
                reason: error instanceof Error ? error.message : String(error),
            });
        }
    }

    return value as TemplateValue;
}

/**
 * Find a template's placeholders.
 * @param template - The lines, as authored.
 * @param values - The binding's `values`, which `{=key}` placeholders write.
 * @returns The parsed template.
 * @throws A `GraphtyError` with code `E_BAD_LAYER` when the template is not a list of strings, a
 *   placeholder names no path, or it asks for something other than `count` or `rank`.
 */
export function parseTemplate(template: unknown, values?: Values): ParsedTemplate {
    if (!Array.isArray(template) || !template.every((line) => typeof line === "string")) {
        throw badTemplate('A template is a list of lines, such as ["<bold>{data.name}</bold>"].', { template });
    }

    const paths = new Set<Path>();
    const lines = template.map((text): Line => {
        const parts: (string | Placeholder)[] = [];
        let from = 0;

        for (const match of text.matchAll(PLACEHOLDER)) {
            const path = match[1].trim();
            const op = match[2]?.trim() ?? "value";
            const keyed = match[2] === undefined ? keyedValue(path, values) : undefined;

            if (keyed !== undefined) {
                // Fixed words are the template's own text; a path is a placeholder with its own format.
                parts.push(
                    text.slice(from, match.index),
                    "text" in keyed
                        ? keyed.text
                        : { path: keyed.path.trim(), op: "value", format: keyed.format, missing: keyed.missing },
                );
                if ("path" in keyed) {
                    paths.add(keyed.path.trim());
                }

                from = match.index + match[0].length;
                continue;
            }

            if (path === "" || (op !== "value" && op !== "count" && op !== "rank")) {
                throw badTemplate(`"${match[0]}" is not a placeholder: write {path}, {path|count} or {path|rank}.`, {
                    line: text,
                    placeholder: match[0],
                });
            }

            parts.push(text.slice(from, match.index), { path, op });
            paths.add(path);
            from = match.index + match[0].length;
        }

        parts.push(text.slice(from));

        return parts.filter((part) => part !== "");
    });

    return { lines, paths: [...paths] };
}

/**
 * Whether a value counts as missing.
 * @param value - The value.
 * @returns True for undefined and null.
 */
function isMissing(value: unknown): value is null | undefined {
    return value === undefined || value === null;
}

/**
 * A value as the words a label shows: a list or a record as JSON, anything else as itself.
 * @param value - A value that is present.
 * @returns The text.
 */
function textOf(value: unknown): string {
    switch (typeof value) {
        case "string":
            return value;
        case "number":
        case "boolean":
        case "bigint":
            return String(value);
        default:
            return JSON.stringify(value) ?? "";
    }
}

/**
 * Whether a template reads a whole column, so what one element shows depends on the others.
 * @param template - The lines, as authored.
 * @returns True when a placeholder asks for `count` or `rank`.
 */
export function readsWholeColumn(template: unknown): boolean {
    return parseTemplate(template).lines.some((line) =>
        line.some((part) => typeof part !== "string" && part.op !== "value"),
    );
}

/**
 * The distinct values of one column, sorted, so a rank is an index and a count a length.
 * @param column - The values.
 * @returns The sorted keys, and each key's 1-based place.
 */
function rankTable(column: Iterable<unknown>): { readonly count: number; readonly rank: Map<string, number> } {
    const distinct = new Set<string>();

    for (const value of column) {
        if (!isMissing(value)) {
            distinct.add(textOf(value));
        }
    }

    const sorted = [...distinct].sort(compareGroupKeys);

    return { count: sorted.length, rank: new Map(sorted.map((key, at) => [key, at + 1])) };
}

/**
 * Settle everything a template can know before it sees an element.
 * @param parsed - The parsed template.
 * @param columnOf - Every value one path holds over the layer's elements, for count and rank.
 * @param writeNumber - How a number a `{path}` reads is written, when the binding names a format.
 * @returns The text for one element, read through `read`, or undefined when every line dropped.
 */
export function prepareTemplate(
    parsed: ParsedTemplate,
    columnOf: (path: Path) => Iterable<unknown>,
    writeNumber: ((value: number) => string) | null = null,
): (read: (path: Path) => unknown) => string | undefined {
    const tables = new Map<Path, ReturnType<typeof rankTable>>();
    for (const line of parsed.lines) {
        for (const part of line) {
            if (typeof part !== "string" && part.op !== "value" && !tables.has(part.path)) {
                tables.set(part.path, rankTable(columnOf(part.path)));
            }
        }
    }

    /**
     * One placeholder's text for one element.
     * @param part - The placeholder.
     * @param read - Reads the element's value at a path.
     * @returns The escaped text, or undefined when the value is missing.
     */
    const fill = (part: Placeholder, read: (path: Path) => unknown): string | undefined => {
        const value = read(part.path);
        if (isMissing(value)) {
            const { missing } = part;
            if (missing === "skip") {
                return "";
            }

            return typeof missing === "object" ? escapeLabelMarkup(missing.text) : undefined;
        }

        if (part.format !== undefined) {
            return escapeLabelMarkup(formatValue(value, part.format));
        }

        const table = tables.get(part.path);
        if (part.op === "count") {
            return String(table?.count);
        }

        if (part.op === "rank") {
            const rank = table?.rank.get(textOf(value));
            return rank === undefined ? undefined : String(rank);
        }

        return escapeLabelMarkup(
            typeof value === "number" && writeNumber !== null ? writeNumber(value) : textOf(value),
        );
    };

    // A line with a placeholder that has nothing to fill it is left out whole.
    const fillLine = (line: (typeof parsed.lines)[number], read: (path: Path) => unknown): string | undefined => {
        let text = "";
        for (const part of line) {
            const filled = typeof part === "string" ? part : fill(part, read);
            if (filled === undefined) {
                return undefined;
            }

            text += filled;
        }

        return text;
    };

    return (read) => {
        const out: string[] = [];

        for (const line of parsed.lines) {
            const text = fillLine(line, read);
            if (text !== undefined) {
                out.push(text);
            }
        }

        return out.length === 0 ? undefined : out.join("\n");
    };
}

/**
 * One template line that reads one value: the words before it, and whether the line is bold.
 * `{ text: "Connections: ", path: "results.degree.value" }` is the line
 * `"Connections: {results.degree.value}"`; with `bold: true` it is wrapped in `<bold>`.
 */
export interface LabelTemplateRow {
    /** The words before the value, drawn as written (no markup). */
    readonly text: string;
    /** The path the value is read from, in the dialect of a `by` binding. */
    readonly path: Path;
    /** Whether the whole line is bold. @default false */
    readonly bold?: boolean;
}

/** A row line: optional `<bold>`, literal words (no markup but `<lt>`), one `{path}`, optional `</bold>`. */
const ROW_LINE = /^(<bold>)?((?:[^<{}]|<lt>)*)\{([^{}|]+)\}(<\/bold>)?$/;

/**
 * Read one template line as a row, when it is one: words, then one plain `{path}`, the whole
 * line bold or not. Any other line -- two values, `|count` or `|rank`, words after the value,
 * other markup -- is not a row and answers null, so an editor shows it as written.
 * @param line - One line of a `{ template }` binding.
 * @returns The row, or null when the line is not one.
 */
export function labelTemplateRow(line: string): LabelTemplateRow | null {
    const match = ROW_LINE.exec(line);
    const path = match?.[3].trim() ?? "";
    if (match === null || path === "" || (match[1] === undefined) !== (match[4] === undefined)) {
        return null;
    }

    return { text: match[2].replaceAll("<lt>", "<"), path, bold: match[1] !== undefined };
}

/**
 * Write a row as one template line; `labelTemplateRow` reads it back as the same row.
 * @param row - The row.
 * @returns The line.
 * @throws A `GraphtyError` with code `E_BAD_LAYER` when the words hold `{` or `}` (a template
 *   would read them as a placeholder) or the path is empty or holds `{`, `}` or `|`.
 */
export function labelTemplateLine(row: LabelTemplateRow): string {
    const path = row.path.trim();
    if (/[{}]/.test(row.text)) {
        throw badTemplate("A row's words cannot hold { or }.", { text: row.text });
    }

    if (path === "" || /[{}|]/.test(path)) {
        throw badTemplate("A row reads one path, such as data.name.", { path: row.path });
    }

    const line = `${escapeLabelMarkup(row.text)}{${path}}`;

    return row.bold === true ? `<bold>${line}</bold>` : line;
}

/**
 * One part of a formatted label's line, as an editor shows it: words, or a value.
 * Words are the template's own text, label markup included. A value reads a path; `op` asks for
 * how many distinct values the path holds (`count`) or this element's place among them (`rank`);
 * `format` and `missing` are its own (see {@link TemplateValue}).
 * @since 3.71.0
 */
export type LabelTemplatePart =
    | {
          /** Words written as they are, label markup included. */
          readonly text: string;
      }
    | {
          /** The value's path, in the dialect of a `by` binding, such as `data.name`. */
          readonly path: Path;
          /** `count`: how many distinct values the path holds; `rank`: this element's place among them. */
          readonly op?: "count" | "rank";
          /** How the value is written. Absent: the binding's `format`. */
          readonly format?: BindingNumberFormat;
          /** What a missing value writes: `"drop"` leaves the line out, `"skip"` the value, `{ text }` writes the text. */
          readonly missing?:
              | "drop"
              | "skip"
              | {
                    /** The words written in place of the missing value. */
                    readonly text: string;
                };
      };

/**
 * One line of a formatted label: its parts in order, and whether the whole line is bold.
 * @since 3.71.0
 */
export interface LabelTemplateParts {
    /** True when the whole line is bold. */
    readonly bold: boolean;
    /** The line's parts, in order. */
    readonly parts: readonly LabelTemplatePart[];
}

/**
 * The part one placeholder is: fixed words, or a value with its own format and missing-value rule.
 * @param match - The placeholder's match of {@link PLACEHOLDER}.
 * @param values - The binding's values.
 * @returns The part.
 */
function placeholderPart(match: RegExpMatchArray, values: Values): LabelTemplatePart {
    const raw = match[1].trim();
    const keyed = match[2] === undefined ? keyedValue(raw, values) : undefined;
    if (keyed === undefined) {
        const op = match[2]?.trim();
        return op === "count" || op === "rank" ? { path: raw, op } : { path: raw };
    }

    if ("text" in keyed) {
        return { text: keyed.text };
    }

    const { path, format, missing } = keyed;
    return {
        path: path.trim(),
        ...(format === undefined ? {} : { format }),
        ...(missing === undefined ? {} : { missing }),
    };
}

/** A whole line in bold: `<bold>...</bold>`. */
const BOLD_LINE = /^<bold>([\s\S]*)<\/bold>$/;

/**
 * Read a `{ template }` binding as lines of parts, for an editor: `writeLabelTemplate` writes them
 * back as the same template (its `{=key}` keys numbered anew). A `{path}` without a value of its own
 * is a part with no format, which the binding's `format` writes.
 * @param binding - The binding's lines and values.
 * @param binding.template - The lines, as authored.
 * @param binding.values - The values its `{=key}` placeholders write.
 * @returns The lines.
 * @throws A `GraphtyError` with code `E_BAD_LAYER` when the template does not parse.
 * @since 3.71.0
 */
export function parseLabelTemplate(binding: {
    readonly template: readonly string[];
    readonly values?: Readonly<Record<string, TemplateValue>>;
}): LabelTemplateParts[] {
    // Throws for a template that does not parse, before it is read part by part.
    parseTemplate(binding.template, binding.values);

    return binding.template.map((line): LabelTemplateParts => {
        const bold = BOLD_LINE.exec(line);
        const inner = bold === null ? line : bold[1];
        const parts: LabelTemplatePart[] = [];
        const words = (text: string): void => {
            const last = parts.at(-1);
            if (text === "") {
                return;
            }

            if (last !== undefined && "text" in last) {
                parts[parts.length - 1] = { text: last.text + text };
            } else {
                parts.push({ text });
            }
        };
        let from = 0;
        for (const match of inner.matchAll(PLACEHOLDER)) {
            words(inner.slice(from, match.index));
            from = match.index + match[0].length;
            const part = placeholderPart(match, binding.values);
            if ("text" in part) {
                words(part.text);
            } else {
                parts.push(part);
            }
        }

        words(inner.slice(from));
        return { bold: bold !== null, parts };
    });
}

/**
 * Write lines of parts as a `{ template }` binding's lines and values; `parseLabelTemplate` reads
 * them back as the same lines. A value with no format or missing-value rule of its own is a plain
 * `{path}`; any other is a `{=key}` with its entry in `values`, and words holding `{` or `}` are a
 * `{ text }` value.
 * @param lines - The lines.
 * @returns The template, and its values when it has any.
 * @since 3.71.0
 */
export function writeLabelTemplate(lines: readonly LabelTemplateParts[]): {
    /** The binding's lines. */
    template: string[];
    /** The values its `{=key}` placeholders write; absent when it has none. */
    values?: Record<string, TemplateValue>;
} {
    const values: Record<string, TemplateValue> = {};
    const keyFor = (value: TemplateValue): string => {
        const key = `v${String(Object.keys(values).length + 1)}`;
        values[key] = value;
        return `{=${key}}`;
    };
    const template = lines.map(({ bold, parts }) => {
        const text = parts
            .map((part) => {
                if ("text" in part) {
                    return /[{}]/.test(part.text) ? keyFor({ text: part.text }) : part.text;
                }

                const path = part.path.trim();
                if (part.op !== undefined) {
                    return `{${path}|${part.op}}`;
                }

                const plain = part.format === undefined && (part.missing === undefined || part.missing === "drop");
                return plain && !/[{}|]/.test(path) && !path.startsWith("=")
                    ? `{${path}}`
                    : keyFor({
                          path,
                          ...(part.format === undefined ? {} : { format: part.format }),
                          ...(part.missing === undefined || part.missing === "drop" ? {} : { missing: part.missing }),
                      });
            })
            .join("");
        return bold ? `<bold>${text}</bold>` : text;
    });

    return Object.keys(values).length === 0 ? { template } : { template, values };
}
