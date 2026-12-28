import { readFileSync } from "node:fs";

import { BaseSequencer, type TestSpecification } from "vitest/node";

import { balancedPart } from "../../tools/balanced-shard.mjs";

/**
 * Seconds each slow story file takes with its screenshots on a CI runner (ci.yml run 42341586884,
 * Story tests (graphty-1) and (graphty-2)). Every other file counts as DEFAULT_SECONDS.
 *
 * Vitest's own --shard splits by a hash of the file's path, and that hash puts StartScreen (about
 * 10 minutes: twelve stories of a 7,700 px tall page, two modes each) and StylePanel (about 7
 * minutes) in the same part, so one leg took 22 to 26 minutes while the other took 6 (issue #5161).
 * ponytail: measured once, by hand; when a leg drifts past about 15 minutes, re-read the legs'
 * per-file times and update these.
 */
export const STORY_SECONDS: Readonly<Record<string, number>> = {
    "src/workspace/start/StartScreen.stories.tsx": 620,
    "src/workspace/style/StylePanel.stories.tsx": 398,
    "src/workspace/project/Project.stories.tsx": 100,
    "src/workspace/frame/Frame.stories.tsx": 96,
    "src/stories/TimeDock.stories.tsx": 93,
    "src/workspace/inspector/Inspector.stories.tsx": 72,
};

/** What a story file not in STORY_SECONDS is taken to cost: about the median of the rest. */
export const DEFAULT_SECONDS = 40;

export { balancedPart } from "../../tools/balanced-shard.mjs";

/**
 * Whether a spec's project is the storybook project. A browser project's specs carry its instance's name,
 * "storybook (chromium)"; if vitest changes that form, story-shards.test.ts fails instead of the legs quietly
 * going back to the hash split.
 * @param name - the spec's project name.
 * @returns true for the storybook project.
 */
export function isStoryProject(name: string): boolean {
    return /^storybook(?: \(|$)/.test(name);
}

/**
 * Whether a spec's project is the real-element project or its experiments-on twin: its files mount the real
 * graphty-element and run one at a time (fileParallelism: false), so in a graphty-N or graphty-features-on-N part
 * they take most of the part's time. The twin once fell to vitest's hash split, and its parts ran 529 to 1,446 s.
 * @param name - the spec's project name.
 * @returns true for real-element and real-element-features-on (not large-graph, whose parts are one file each).
 */
export function isRealElementProject(name: string): boolean {
    return /^real-element(?:-features-on)?(?: \(|$)/.test(name);
}

/** What a real-element file costs before its tests: loading the element and the page, between files. */
export const FILE_SECONDS = 15;
/** What each real-element test costs on a CI runner. */
export const TEST_SECONDS = 3.2;

/**
 * Each real-element file's measured seconds on a CI runner, loading included: the graphty-N logs of full runs
 * 49143977391 and 51580472832 (all fourteen parts, 2026-12-13 and 2026-12-24), written by real-element-seconds.mjs.
 * The table of 2026-12-01 (full run 46541554895) lacked 40 files by 2026-12-24 and its parts ran 566 to 1,346 s;
 * graphty-features-on-5 went from about 11 to 15.5 minutes (#12067). The table of 2026-11-30 (full run
 * 46479566811) planned every part at about 1,262 s; most ran 735 to 1,000 s, but BatchedDrawing (then CosmographFlag) went from 83 s to
 * 198 s and graphty-10 ran 1,244 s and reached its deadline (#10823). The table of
 * 2026-11-28 (full run 46148647266) planned Timeline at 124 s, and after-frame listeners (#10812) made it 434 s, which
 * with the other files' rise put graphty-9 past its 1,560 s deadline (#10811). The table of 2026-11-16 before it
 * lacked 95 of the 296 files and had CustomModelDialog at 108 s for its 25 tests, since grown to 68 tests and
 * 225 s; the parts it planned at about 910 s each ran 795 to 1,454 s, and graphty-6 reached its 1,560 s deadline
 * (#10535). The test count below gave ProgramSamples, whose 60 tests come from three it.each, 18 s for a 289 s
 * file. The table before that, from the six-part runs of 2026-11-10 and 11, planned 661 s a part while the
 * parts ran 401 to 954 s, and lacked ModelFormats (64 tests from one it.each, counted as one: 212 s run) (#6620). The test count below missed by up to 130 s a file (Timeline 26 tests, 98 s counted,
 * 225 s run) and gave one part 1,440 s while another had 1,010 s (issue #6620).
 * ponytail: refreshed by hand; when a graphty-N part drifts more than about 100 s from the others, run
 * real-element-seconds.mjs on the newest full runs' graphty-N logs.
 */
export const REAL_ELEMENT_SECONDS: Readonly<Record<string, number>> = JSON.parse(
    readFileSync(new URL("real-element-seconds.json", import.meta.url), "utf8"),
) as Record<string, number>;

/**
 * What a real-element file the table has no time for yet (a new file) is taken to cost, from how many tests it
 * declares. Fitted to the 36 real-element files of full run 42537878114's graphty-4 part (about 8 s a file plus
 * 3.2 s a test, r = 0.65, and about 7 s between files).
 * @param source - the file's text.
 * @returns its seconds.
 */
export function realElementSeconds(source: string): number {
    const tests = source.match(/^\s*(?:it|test)(?:\.each\([^)]*\))?\(/gm)?.length ?? 0;
    return FILE_SECONDS + TEST_SECONDS * tests;
}

/**
 * The helpers of src/test/real-pointer.ts that switch Chromium's touch emulation on. Switched off again, the page
 * does not go back to a mouse: it matches `(hover: none)` and `(pointer: none)` until the browser closes, on this
 * machine and on a CI runner alike (no CDP call restores it; a new page starts with a mouse). Every real-element
 * file after one of these in a run shares that page, so a row's controls shown only on hover were drawn at rest and
 * StyleTree's "eye only while hovered" test waited out the 900 s hang guard (#11046).
 */
export const TOUCH_SCREEN_HELPERS = [
    "onTouchScreen",
    "pinchFrom",
    "pinchOver",
    "swipeAcross",
    "swipeOver",
    "tap",
    "touchDragCanceled",
    "touchHold",
] as const;

/**
 * Whether a test file turns the page into a touch screen for the rest of the run: it imports one of
 * TOUCH_SCREEN_HELPERS from real-pointer.
 * @param source - the file's text.
 * @returns true when it does.
 */
export function makesTouchScreen(source: string): boolean {
    const helpers = new Set<string>(TOUCH_SCREEN_HELPERS);
    return [...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*["'][^"']*\/real-pointer["']/g)].some((match) =>
        (match[1] ?? "").split(",").some((name) => helpers.has(name.trim())),
    );
}

/**
 * Vitest's sequencer with a --shard split by time where vitest's hash split comes out uneven: a run of the
 * storybook project alone (ci.yml's Story tests (graphty-N) legs) splits its story files by STORY_SECONDS, and a
 * run with the real-element project or its twin (the graphty-N and graphty-features-on-N parts) splits that
 * project's files by REAL_ELEMENT_SECONDS (realElementSeconds for a file it lacks) and every other file as vitest
 * splits it. Real-element files that make the page a touch screen (makesTouchScreen) run after the others, since
 * the page stays one for every file after them.
 */
export class StoryShardSequencer extends BaseSequencer {
    override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
        const sorted = await super.sort(files);
        const touch = new Set(
            sorted.filter(
                (spec) =>
                    isRealElementProject(spec.project.name) && makesTouchScreen(readFileSync(spec.moduleId, "utf8")),
            ),
        );
        return [...sorted.filter((spec) => !touch.has(spec)), ...touch];
    }

    override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
        const { index, count } = this.ctx.config.shard ?? { index: 1, count: 1 };
        const { root } = this.ctx.config;
        const rel = (spec: TestSpecification): string => spec.moduleId.slice(root.length + 1).replaceAll("\\", "/");
        if (files.length > 0 && files.every((f) => isStoryProject(f.project.name))) {
            const keep = new Set(
                balancedPart(files.map(rel), index, count, (file) => STORY_SECONDS[file] ?? DEFAULT_SECONDS),
            );
            return files.filter((spec) => keep.has(rel(spec)));
        }
        const timed = files.filter((f) => isRealElementProject(f.project.name));
        if (timed.length === 0) {
            return super.shard(files);
        }
        const cost = new Map(
            timed.map((spec) => [
                rel(spec),
                REAL_ELEMENT_SECONDS[rel(spec)] ?? realElementSeconds(readFileSync(spec.moduleId, "utf8")),
            ]),
        );
        const keep = new Set(balancedPart([...cost.keys()], index, count, (file) => cost.get(file) ?? FILE_SECONDS));
        const rest = files.filter((f) => !isRealElementProject(f.project.name));
        return [...timed.filter((spec) => keep.has(rel(spec))), ...(rest.length > 0 ? await super.shard(rest) : [])];
    }
}
