/**
 * The files of part `index` (1-based) of `count`, split so the parts' total times come out as even as they can:
 * the slowest file first, each to the part with the least time so far. The same files always give the same split.
 * @param files - the files (or any keys naming them).
 * @param index - the part, 1 to `count`.
 * @param count - how many parts.
 * @param seconds - what a file costs.
 */
export declare function balancedPart(
    files: readonly string[],
    index: number,
    count: number,
    seconds: (file: string) => number,
): string[];
/**
 * Each test file's times in some CI job logs of vitest's default reporter, one per log.
 * @param logs - the logs' text.
 */
export declare function logFileSeconds(logs: readonly string[]): Record<string, number[]>;
/**
 * The median of some numbers.
 * @param values - the numbers, at least one.
 */
export declare function median(values: readonly number[]): number;
