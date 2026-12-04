/**
 * @file One attribute of one edge, read from a session's record source. A leaf module, so the
 * style sources and the selection read it without loading the data service.
 */

import type { SessionRecordSource } from "./types";

/**
 * One attribute of one edge, read through {@link SessionRecordSource.edgeAttribute} when the
 * source has it: a pass reads one key of every edge, and copying each record to read it held a
 * 50,000-node open for most of a second (issue #10227).
 * @param records - Where the attributes are read.
 * @param index - The dense edge index.
 * @param key - The attribute key.
 * @returns The value, or undefined when the edge carries none.
 */
export function edgeAttributeOf(records: SessionRecordSource, index: number, key: string): unknown {
    return records.edgeAttribute === undefined
        ? records.edgeAttributes(index)?.[key]
        : records.edgeAttribute(index, key);
}
