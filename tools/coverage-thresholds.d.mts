/** Each sharded package's thresholds (percent), also its vitest config's thresholds for an unsharded run. */
export declare const SHARDED_THRESHOLDS: {
    "graphty-element": { lines: number; functions: number; branches: number; statements: number };
};
type Counts = [hit: number, found: number];
export declare function unionTotals(reports: string[]): {
    lines: Counts;
    functions: Counts;
    branches: Counts;
    statements: Counts;
};
export declare function shortfalls(
    totals: ReturnType<typeof unionTotals>,
    thresholds: Record<string, number>,
): string[];
