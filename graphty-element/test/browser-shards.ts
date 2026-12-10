/**
 * @file A --shard split by measured time. Vitest's own split sorts the files by a hash of their path and cuts the
 * list into parts of equal count, so where the slow files land is chance: in full runs 46231552863 and 46266064746
 * the twelve graphty-element-browser parts held from 478 to 1,511 s of tests, and the heaviest reached the job's
 * deadline (#10807). This sequencer gives each part about the same seconds instead.
 */
import { readFileSync } from "node:fs";

import { BaseSequencer, type TestSpecification } from "vitest/node";

import { balancedPart } from "../../tools/balanced-shard.mjs";

/**
 * Each file's measured seconds on a CI runner, by project ("browser (chromium) test/browser/x.test.ts"): the
 * graphty-element-browser-N and graphty-element-forced-batched-N logs of full runs 48368589390 and 48483893504
 * (2026-12-09 and 10), written by browser-file-seconds.mjs. The table before them lacked 130 files, among them
 * globe-routes-steady-on-pull-back (90 to 161 s, counted as the median); one new file moved it into
 * graphty-element-browser-9, which ran 1,124 s of tests and reached its deadline (#11939). Before that, the
 * graphty-element-browser-N logs of full run 46541554895 (2026-12-01). The
 * table before it (full runs 46231552863 and 46266064746, 2026-11-29) lacked 24 files, among them style-novel-matrix
 * (120 s, counted as the median), and graphty-element-browser-5 ran 1,032 s of tests and reached its deadline
 * (#10823). The "forced-batched" and "minimum-work-batched" rows are the graphty-element-forced-batched-N logs of full
 * runs 46641914899, 46709739021 and 46775042987 (2026-12-01 and 02): without them every file of those shards counted
 * as the median, so the split was by count, and their parts held from 225 to 1,123 s of tests (#10976).
 * ponytail: refreshed by hand; when a graphty-element-browser-N part drifts more than about 100 s from the others,
 * or a graphty-element-forced-batched-N part does, run browser-file-seconds.mjs on the newest full runs' logs of both.
 */
export const FILE_SECONDS: Readonly<Record<string, number>> = JSON.parse(
    readFileSync(new URL("browser-file-seconds.json", import.meta.url), "utf8"),
) as Record<string, number>;

/** What a file costs beyond its tests' time: loading it and its page, between files (vitest's Duration less its files' times, a file). */
export const LOAD_SECONDS = 3;

/** What a file the table has no time for costs (a new file, or a project the table does not cover): the median. */
export const DEFAULT_SECONDS = ((): number => {
    const all = Object.values(FILE_SECONDS).sort((a, b) => a - b);
    return all.length === 0 ? 1 : (all[Math.floor(all.length / 2)] ?? 1);
})();

/**
 * What one spec costs. A "-features-on" twin runs the same tests as its project, so it is counted at the project's time.
 * @param key - "<project name> <file>", as {@link specKey} gives it.
 * @returns Seconds.
 */
export function specSeconds(key: string): number {
    return (
        LOAD_SECONDS + (FILE_SECONDS[key] ?? FILE_SECONDS[key.replace(/^(\S+)-features-on /, "$1 ")] ?? DEFAULT_SECONDS)
    );
}

/**
 * A spec's key: its project's name and its path from the package root.
 * @param project - The project's name, as vitest gives it ("browser (chromium)").
 * @param file - The file's path from the package root.
 * @returns The key.
 */
export function specKey(project: string, file: string): string {
    return `${project} ${file}`;
}

/** Vitest's sequencer, with a --shard split by {@link FILE_SECONDS}. */
export class TimedShardSequencer extends BaseSequencer {
    override shard(files: TestSpecification[]): Promise<TestSpecification[]> {
        const { index, count } = this.ctx.config.shard ?? { index: 1, count: 1 };
        const { root } = this.ctx.config;
        const key = (spec: TestSpecification): string =>
            specKey(spec.project.name, spec.moduleId.slice(root.length + 1).replaceAll("\\", "/"));
        const keep = new Set(balancedPart(files.map(key), index, count, specSeconds));
        return Promise.resolve(files.filter((spec) => keep.has(key(spec))));
    }
}
