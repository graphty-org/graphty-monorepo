import type { AdHocData } from "../config";

/** Readers whose consumer draws an early chunk and writes the late records after it. */
const EARLY = new WeakSet();

/**
 * Let a reader yield its first nodes before it has read the whole file. Only a consumer that writes
 * {@link lateRecordsOf} once the reader ends may ask, so every other caller of `getData()` gets
 * one whole read, as before.
 * @param reader - The reader.
 */
export function allowEarlyRecords(reader: object): void {
    EARLY.add(reader);
}

/**
 * Whether {@link allowEarlyRecords} was called for a reader.
 * @param reader - The reader.
 * @returns True when the reader may yield early.
 */
export function earlyRecordsAllowed(reader: object): boolean {
    return EARLY.has(reader);
}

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

/** Every node record a reader holds from its next chunk on, once it has read them all. */
const AHEAD = new WeakMap<object, readonly AdHocData[]>();

/**
 * Say which node records a reader is about to yield, before its first chunk of them: a load can then
 * count the graph it ends with before it stores any of them.
 * @param reader - The reader.
 * @param records - The node records of this chunk and every chunk after it.
 */
export function noteNodesAhead(reader: object, records: readonly AdHocData[]): void {
    AHEAD.set(reader, records);
}

/**
 * The node records {@link noteNodesAhead} kept for a reader, handed over once.
 * @param reader - The reader.
 * @returns The records, or undefined when none were noted since the last take.
 */
export function takeNodesAhead(reader: object): readonly AdHocData[] | undefined {
    const records = AHEAD.get(reader);
    AHEAD.delete(reader);
    return records;
}
