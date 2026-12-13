/**
 * @file What the join workspace's draw costs with six 20,000-row sources (issue #10205): a pick builds the
 * draft once and runs each source it adds once, the first draw of the cards after it builds once at most,
 * and drawing them again builds nothing and reads the steps' conflicts no more. Every draw used to
 * rebuild the graph before the step a card is and read each step's conflicts afresh, which froze the page
 * for seconds per input. And a pick builds only from the step it changes, going on from what the steps
 * before it built, where it used to build every step again. The key-overlap question a pick's new source
 * asks reads the graph its add builds, and the draft's build goes on from that graph, where it used to run
 * the add a second time. A pick at an earlier card runs no step of a later card that reads nothing the
 * steps before it read or built: what that card's steps built on their own is copied in. What is kept for the
 * next pick is made while the page is idle a step or a slice of a copy a task, where it took one task of seconds.
 */

import { assert, describe, it, vi } from "vitest";

import { createGraphSession } from "../../../src/session";
import { build, buildCounters, builtSteps } from "../../../src/session/sources/steps/build";
import { conflictReport } from "../../../src/session/sources/steps/provenance";
import type { BuildResult } from "../../../src/session/sources/steps/types";
import type { SourceDraft, SourceJoinAct, SourceJoinMatch } from "../../../src/session/types";

vi.mock("../../../src/session/sources/steps/build", async (original) => {
    const real = await original<typeof import("../../../src/session/sources/steps/build")>();
    return { ...real, build: vi.fn(real.build), builtSteps: vi.fn(real.builtSteps) };
});

/** The work left for when the page is idle, each a task of its own: run by {@link madeAhead}. */
const idle: (() => void)[] = [];
vi.mock("../../../src/session/nextTask", async (original) => {
    const real = await original<typeof import("../../../src/session/nextTask")>();
    return {
        ...real,
        whenIdle: (work: () => void) => {
            idle.push(work);
        },
    };
});

vi.mock("../../../src/session/sources/steps/provenance", async (original) => {
    const real = await original<typeof import("../../../src/session/sources/steps/provenance")>();
    return { ...real, conflictReport: vi.fn(real.conflictReport) };
});

const ROWS = 20_000;

/**
 * The sources whose `join.add` ran since the mocks were last cleared, once per run: every step a build
 * or a key-overlap question's steps ran, from the step it went on from.
 * @returns The sources, in the order their adds ran.
 */
function addsRun(): string[] {
    const runs = [
        ...vi.mocked(build).mock.calls.map(([input], at) => ({
            input,
            from: (vi.mocked(build).mock.results[at].value as BuildResult).from,
        })),
        ...vi.mocked(builtSteps).mock.calls.map(([input], at) => ({
            input,
            from: (vi.mocked(builtSteps).mock.results[at].value as ReturnType<typeof builtSteps>).from,
        })),
    ];
    return runs.flatMap(({ input, from }) =>
        input.steps.slice(from ?? 0).flatMap((step) => (step.op === "join.add" ? [step.source] : [])),
    );
}

/**
 * Run what is made ahead while the page is idle, one task at a time: each runs one step of a build at most, or
 * copies one slice of a graph, so a reader's input never waits on more. It all used to run in one task, seconds
 * long at six sources.
 * @returns The steps the tasks ran.
 */
function madeAhead(): number {
    let tasks = 0;
    let steps = 0;
    for (let work = idle.shift(); work !== undefined; work = idle.shift()) {
        const was = { ...buildCounters };
        work();
        tasks++;
        const ran = buildCounters.steps - was.steps;
        const copied = buildCounters.copied - was.copied;
        steps += ran;
        assert.isAtMost(ran, 1, `idle task ${String(tasks)} runs one step at most`);
        assert.isAtMost(copied, 10_000, `idle task ${String(tasks)} copies one slice at most`);
        assert.isFalse(ran > 0 && copied > 0, `idle task ${String(tasks)} steps or copies, not both`);
    }
    return steps;
}

/**
 * A CSV of `ROWS` rows.
 * @param header - Its header.
 * @param row - Its row at a place.
 * @returns The text.
 */
const csv = (header: string, row: (i: number) => string): string =>
    [header, ...Array.from({ length: ROWS }, (_, i) => row(i))].join("\n");

/** The six files, each with its key, as the owner's sample files have them. */
const FILES: Readonly<Record<string, readonly [string, string | undefined]>> = {
    people: [csv("person_id,badge,name", (i) => `P${String(i)},B${String(i)},n${String(i)}`), "person_id"],
    buildings: [csv("building,city", (i) => `D${String(i)},c${String(i % 50)}`), "building"],
    entries: [
        csv("entry,person,badge,building,hour", (i) => {
            const p = String((i * 7) % ROWS);
            return `E${String(i)},P${p},B${p},D${String(i % 300)},${String(i % 24)}`;
        }),
        "entry",
    ],
    accounts: [csv("account,name", (i) => `A${String(i)},a${String(i)}`), "account"],
    identifiers: [
        csv("account_id,phone,device", (i) => `A${String(i % (ROWS / 2))},ph${String(i)},dv${String(i % 900)}`),
        undefined,
    ],
    watchlist: [csv("value,risk", (i) => `${i % 2 === 0 ? "dv" : "ph"}${String(i)},r${String(i % 3)}`), "value"],
};

/**
 * Make an act on a draft.
 * @param draft - The draft.
 * @param act - The act.
 */
function make(draft: SourceDraft, act: SourceJoinAct): void {
    if (act.act === "merge") {
        draft.merge(act.options);
    } else if (act.act === "connect") {
        draft.connect(act.options);
    } else {
        assert.fail(`unexpected act ${act.act}`);
    }
}

describe("source-steps drafts: six 20,000-row sources in the join workspace", () => {
    it("a pick builds the draft once, and drawing the cards again builds nothing", async () => {
        // What a build keeps is made again once the task that built is done, as between a reader's inputs: stepped here.
        const session = createGraphSession({ features: ["source-steps"] });
        const keys: Record<string, string> = {};
        for (const [name, [data, key]] of Object.entries(FILES)) {
            keys[name] = await session.data.stage(
                { type: "csv", config: { data }, name: `${name}.csv` },
                key === undefined ? {} : { key },
            );
        }
        const draft = session.data.draft({ askOverlap: true });
        draft.add(keys.people);
        const a = { source: keys.entries };
        const b = { source: keys.people };
        const match: SourceJoinMatch = { a: { ...a, field: "person" }, b: { ...b, field: "person_id" } };
        // The card as the reader picks its fields: what its match can make.
        const offered = draft.joinOutcomes({ matches: [match] }).outcomes;
        const [act] = offered[0].acts;
        draft.preview();
        madeAhead();

        const builds = vi.mocked(build);
        const reports = vi.mocked(conflictReport);
        builds.mockClear();
        vi.mocked(builtSteps).mockClear();
        make(draft, act);
        // People, the one source added asking its overlap question, is worked out again as data.add would add
        // it (drafts-counted-work.test.ts), on the graph its add built and kept: nothing is built for it.
        assert.strictEqual(builds.mock.calls.length, 1, "the pick builds the draft once");
        assert.deepEqual(addsRun(), [keys.entries], "the pick runs the add of the source it adds once");

        // What the workspace reads to draw the cards: the steps, the preview and each card's counts.
        const step = draft.steps().at(-1);
        assert.isDefined(step);
        const index = step?.index ?? -1;
        const draw = (): void => {
            draft.steps();
            draft.preview().made([index]);
            draft.joinOutcomes({ step: index });
            draft.joinOutcomes({ matches: [match], step: index });
            draft.sideFields(a, { before: index });
            draft.sideFields(b, { before: index });
            draft.joinRows({ a, b, match, before: index, limit: 0 });
            if (step?.act !== null && step?.act !== undefined) {
                draft.matchCounts({ from: step.act.from, into: step.act.into }, { before: index });
            }
            draft.steps();
        };
        builds.mockClear();
        reports.mockClear();
        draw();
        // The graph before the step is the one the card was offered on; only its fan-out count reads that
        // graph with the source the step adds, built once.
        assert.isAtMost(builds.mock.calls.length, 1, "the first draw after the pick builds once at most");
        assert.isAtMost(reports.mock.calls.length, 1, "it reads the steps' conflicts once");
        builds.mockClear();
        for (let again = 0; again < 3; again++) {
            draw();
        }
        assert.strictEqual(builds.mock.calls.length, 0, "drawing again builds nothing");
        assert.isAtMost(reports.mock.calls.length, 1, "nor reads the conflicts again");

        builds.mockClear();
        assert.isTrue(draft.undo());
        draft.steps();
        draft.preview();
        draft.joinOutcomes({ matches: [match] });
        assert.strictEqual(builds.mock.calls.length, 0, "an undo draws the card as it was, building nothing");

        builds.mockClear();
        assert.isTrue(draft.redo());
        draw();
        assert.strictEqual(builds.mock.calls.length, 0, "a redo draws the card as it was, building nothing");

        draft.dispose();
        session.dispose();
    });

    it("a pick builds only from the step it changes, on what the steps before it built", async () => {
        // What a build keeps is copied once the task that built is done: stepped here.
        const session = createGraphSession({ features: ["source-steps"] });
        const keys: Record<string, string> = {};
        for (const [name, [data, key]] of Object.entries(FILES)) {
            keys[name] = await session.data.stage(
                { type: "csv", config: { data }, name: `${name}.csv` },
                key === undefined ? {} : { key },
            );
        }
        const draft = session.data.draft({ askOverlap: true });
        let aheadSteps = 0;
        draft.add(keys.people);
        const builds = vi.mocked(build);
        // Where each build of the draft's whole value, `steps` steps or more, went on from.
        const from = (steps: number): (number | undefined)[] =>
            builds.mock.calls.flatMap(([input], at) =>
                input.steps.length >= steps ? [(builds.mock.results[at].value as BuildResult).from] : [],
            );
        const pair = (a: string, af: string, b: string, bf: string): SourceJoinMatch => ({
            a: { source: keys[a], field: af },
            b: { source: keys[b], field: bf },
        });
        for (const match of [
            pair("entries", "person", "people", "person_id"),
            pair("entries", "building", "buildings", "building"),
            pair("identifiers", "account_id", "accounts", "account"),
        ]) {
            const [act] = draft.joinOutcomes({ matches: [match] }).outcomes[0].acts;
            draft.preview();
            aheadSteps += madeAhead();
            const before = draft.steps().length;
            builds.mockClear();
            vi.mocked(builtSteps).mockClear();
            make(draft, act);
            // A new card's pick adds its source and its join after the steps there were.
            assert.isAbove(draft.steps().length, before);
            assert.isNotEmpty(from(before + 1));
            assert.isTrue(
                from(before + 1).every((place) => place !== undefined && place >= before),
                "a pick at the end builds only its own steps",
            );
            // Each source it adds is added once: the key-overlap question its add asks reads the graph the add
            // built, and the draft's build goes on from that graph instead of adding it again.
            const added = draft
                .steps()
                .slice(before)
                .filter((row) => row.op === "join.add").length;
            assert.isAbove(added, 0);
            const adds = addsRun();
            assert.strictEqual(adds.length, added, `the pick runs each add once: ${adds.join(", ")}`);
            assert.strictEqual(new Set(adds).size, added, "and no source's add twice");
            // Nor builds any value of the draft from its first step: the overlap questions its adds ask again
            // (the third card adds two sources, so asks of the first source's add too) go on from what was kept.
            assert.deepEqual(
                from(1).filter((place) => place === undefined),
                [],
                "no build starts from nothing",
            );
        }

        const picked = (index: number): void => {
            const other = draft
                .joinOutcomes({ step: index })
                .outcomes.find((each) => each.current !== true && each.acts.length === 1);
            assert.isDefined(other);
            draft.preview();
            aheadSteps += madeAhead();
            builds.mockClear();
            draft.replaceStep(index, other?.acts[0] ?? assert.fail("no other outcome"));
        };
        const joins = draft.steps().filter((row) => row.act !== null && row.act !== undefined);
        const last = joins.at(-1)?.index ?? -1;
        assert.strictEqual(last, draft.steps().length - 1);
        picked(last);
        assert.sameMembers([...new Set(from(last + 1))], [last], "another outcome at the last step builds that step");

        // The first card's step, a merge of the entries into the people, picked as an edge step instead: an
        // edge step reads its source's add forward, so it builds from that add, the step before it.
        const first = joins[0].index;
        picked(first);
        assert.strictEqual(draft.steps()[first].op, "join.edges");
        assert.sameMembers([...new Set(from(first + 1))], [first - 1], "a pick at an earlier step builds from there");
        assert.isAbove(first - 1, 0, "not from the start");
        // The last card joins two sources no step before it reads: what its steps built on their own is kept,
        // and copied in after the steps the pick changed, so the pick runs only the steps from its own card to it.
        const tail = draft.steps().findIndex((row) => row.source === keys.identifiers || row.source === keys.accounts);
        assert.isAbove(tail, first);
        const whole = builds.mock.calls.flatMap(([input], at) =>
            input.steps.length === draft.steps().length ? [[input, builds.mock.results[at].value] as const] : [],
        );
        assert.isNotEmpty(whole);
        for (const [input, result] of whole as (readonly [(typeof whole)[number][0], BuildResult])[]) {
            assert.strictEqual(result.tail, tail, "the pick copies in the last card's steps");
            assert.strictEqual(
                (result.tail ?? input.steps.length) - (result.from ?? 0),
                tail - (first - 1),
                "the pick runs the steps from its card's add to the last card, none after",
            );
        }
        // And builds what building every step from nothing builds.
        const [input, result] = whole.at(-1) as readonly [(typeof whole)[number][0], BuildResult];
        const copies = vi.mocked(build).mock.calls.at(-1)?.[1] ?? assert.fail("no build");
        const fresh = build(input, new Map([...copies].map(([k, v]) => [k, structuredClone(v)])));
        assert.isUndefined(fresh.from, "built from nothing");
        const { from: _from, tail: _tail, ...kept } = result;
        assert.deepEqual([...result.nodes.keys()], [...fresh.nodes.keys()], "the nodes in the same order");
        assert.deepEqual([...result.edges.keys()], [...fresh.edges.keys()], "the edges in the same order");
        assert.deepEqual(kept, fresh, "the same graph, counts and fates");
        assert.isAbove(aheadSteps, 0, "steps were run ahead, a task each");

        draft.dispose();
        session.dispose();
    });
});
