/**
 * The empty-load rule, written once for both load pipelines (issue #10877): the ingest path and,
 * under the source-steps experiment, the sources-and-steps path call it, so a load that read
 * nothing is refused the same way whichever pipeline ran it.
 */

import { GraphtyError } from "../errors/GraphtyError";

/** The rows a source rejected, and how many of each category. */
interface Rejected {
    readonly count: number;
    readonly byCategory: Readonly<Record<string, number>>;
}

const NONE_REJECTED: Rejected = { count: 0, byCategory: {} };

/**
 * The refusal of a load that read no node and no edge. A file of edges alone is not empty: its
 * ends become nodes. A file the parser could not read is not an empty file either; that is
 * `E_PARSE_FAILED`, checked before this.
 * @param format - The format the source was read as.
 * @param read - How many node and edge rows the load read.
 * @param read.nodes - Node rows.
 * @param read.edges - Edge rows.
 * @param rejected - The rows the source rejected, when it counted them.
 * @returns A `GraphtyError` with `E_EMPTY_LOAD`, or null when the load read a row.
 */
export function emptyLoadRefusal(
    format: string | undefined,
    read: { readonly nodes: number; readonly edges: number },
    rejected: Rejected = NONE_REJECTED,
): GraphtyError | null {
    return read.nodes + read.edges > 0 ? null : emptyLoadError(format, rejected);
}

/**
 * The `E_EMPTY_LOAD` error, for a caller that already knows the load read no row.
 * @param format - The format the source was read as.
 * @param rejected - The rows the source rejected, when it counted them.
 * @returns The error.
 */
export function emptyLoadError(format: string | undefined, rejected: Rejected = NONE_REJECTED): GraphtyError {
    const type = String(format);
    return new GraphtyError({
        code: "E_EMPTY_LOAD",
        source: "data",
        message:
            rejected.count > 0
                ? `Every row of the ${type} source was rejected (${rejected.count} errors by category: ` +
                  `${JSON.stringify(rejected.byCategory)}), so there was nothing to load.`
                : `The ${type} source held no nodes and no edges, so there was nothing to load. ` +
                  "Check the file, or the format it was read as.",
        details: { format, rowErrors: rejected.count },
    });
}
