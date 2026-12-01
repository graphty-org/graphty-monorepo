import type { AdHocData } from "../config";

/** Node records a reader yielded early, as the whole file reads them, where the early read differed. */
const LATE = new WeakMap<object, readonly AdHocData[]>();

/**
 * Keep the node records a reader yielded before it had read the whole file and that the whole
 * file reads differently (a node the file repeats later, its values merged into the first).
 * @param reader - The reader.
 * @param records - Each such node's record, as the whole file reads it.
 */
export function noteLateRecords(reader: object, records: readonly AdHocData[]): void {
    LATE.set(reader, records);
}

/**
 * The node records {@link noteLateRecords} kept for a reader, once it has yielded its last chunk.
 * @param reader - The reader.
 * @returns The records, empty when every early record stood.
 */
export function lateRecordsOf(reader: object): readonly AdHocData[] {
    return LATE.get(reader) ?? [];
}
