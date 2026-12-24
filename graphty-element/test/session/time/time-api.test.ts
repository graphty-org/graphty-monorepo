import { assert, describe, it, vi } from "vitest";

import { createGraphSession, type GraphSession, type RunChange } from "../../../session";
import { GraphtyError } from "../../../src/errors";
import { createRunResult } from "../../../src/session/results";
import type { RunExecutionContext, RunOutcome } from "../../../src/session/runs";
import { addSteps, alignTo, readInstant } from "../../../src/session/time/parse";
import type { TimeStepEvent } from "../../../src/session/time/TimeApi";
import { windowCount, windowNodeIds } from "../../helpers/time-window";
import { type Harness, makeSession } from "../helpers";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 1);

/** Five nodes in a line; each edge happens one day after the last, and node e has none. */
function emails(): Harness {
    const harness = makeSession();
    harness.add(
        [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }, { id: "e" }, { id: "f" }],
        [
            { src: "a", dst: "b", sent: "2026-01-01" },
            { src: "b", dst: "c", sent: "2026-01-02T00:00:00" },
            { src: "c", dst: "d", sent: "2026-01-03T00:00:00Z" },
            { src: "d", dst: "e", sent: "2026-01-04T00:00:00Z" },
            { src: "e", dst: "f" },
        ],
    );

    return harness;
}

/**
 * Brute force: what the window should leave, by the design's definition of nodes "ends".
 * @param harness - The session.
 * @param from - The window start.
 * @param to - The window end.
 * @returns The visible node ids, sorted.
 */
function bruteNodes(harness: Harness, from: number, to: number): string[] {
    const graph = harness.session.data.snapshot();
    const kept = new Set<string>();
    for (let edge = 0; edge < graph.edgeCount; edge++) {
        const value = harness.edgeAttributes.get(edge)?.sent;
        const at = value === undefined ? null : readInstant(value, "ms").at;
        if (at === null || (at >= from && at < to)) {
            kept.add(String(graph.ids.idOf(graph.edgeSource(edge))));
            kept.add(String(graph.ids.idOf(graph.edgeTarget(edge))));
        }
    }

    return [...kept].sort();
}

describe("time.spanOf", () => {
    /**
     * Brute force: the half-open span of the rows' `sent` values.
     * @param harness - The session.
     * @param edgeRows - The edge rows.
     * @returns The span, or null when none has a time.
     */
    function bruteSpan(harness: Harness, edgeRows: readonly number[]): { from: number; to: number } | null {
        const times = edgeRows.flatMap((row) => {
            const value = harness.edgeAttributes.get(row)?.sent;
            return value === undefined ? [] : [readInstant(value, "ms").at];
        });
        return times.length === 0 ? null : { from: Math.min(...times), to: Math.max(...times) + 1 };
    }

    it("spans the given edges, and the edges at the given nodes with incident", async () => {
        const harness = emails();
        const { time } = harness.session;
        await time.setField({ edges: { start: "sent" } });
        const edges = [...harness.session.visibility.edges];
        assert.deepEqual(time.spanOf({ edges: [edges[1], edges[2]] }), bruteSpan(harness, [1, 2]));
        assert.deepEqual(time.spanOf({ nodes: ["c"], incident: true }), bruteSpan(harness, [1, 2]));
        assert.deepEqual(time.spanOf({ nodes: ["a"], edges: [edges[3]], incident: true }), bruteSpan(harness, [0, 3]));
    });

    it("is null for elements with no time, and with nothing designated", async () => {
        const harness = emails();
        const { time } = harness.session;
        assert.isNull(time.spanOf({ nodes: ["c"], incident: true }));
        await time.setField({ edges: { start: "sent" } });
        assert.isNull(time.spanOf({ nodes: ["c"] }), "nodes carry no time without incident");
        assert.isNull(time.spanOf({ nodes: ["f"], incident: true }), "f's only edge has no time");
        assert.isNull(time.spanOf({ nodes: ["nobody"], incident: true }));
        assert.isNull(time.spanOf({}));
    });

    it("spans nodes on a field of node time", async () => {
        const harness = makeSession();
        harness.add([{ id: "a", born: 1850 }, { id: "b", born: 1900 }, { id: "c", born: 1990 }, { id: "d" }]);
        const { time } = harness.session;
        await time.setField({ nodes: { start: "born", unit: "ordinal" } });
        assert.deepEqual(time.spanOf({ nodes: ["a", "b", "d"] }), { from: 1850, to: 1901 });
        assert.isNull(time.spanOf({ nodes: ["d"] }));
    });

    it("gives a span the window takes as it is", async () => {
        const harness = emails();
        const { time } = harness.session;
        await time.setField({ edges: { start: "sent" } });
        const span = time.spanOf({ nodes: ["c"], incident: true });
        assert.isNotNull(span);
        await time.window(span);
        assert.strictEqual(time.current?.from, T0 + DAY);
        assert.strictEqual(time.current?.to, T0 + 2 * DAY + 1);
    });
});

describe("undoing window moves", () => {
    /**
     * Two edges three days apart, on a history clock the test drives.
     * @param now - The clock.
     * @returns The session.
     */
    function fourDays(now: () => number): Harness {
        const harness = makeSession({ internals: { now } });
        harness.add(
            [{ id: "a" }, { id: "b" }, { id: "c" }],
            [
                { src: "a", dst: "b", sent: "2026-01-01" },
                { src: "b", dst: "c", sent: "2026-01-04" },
            ],
        );
        return harness;
    }

    it("merges moves made in quick succession into one step, and commit records its own", async () => {
        let now = 0;
        const harness = fourDays(() => now);
        const { time } = harness.session;
        await time.setField({ edges: { start: "sent" } });
        now += 60_000;
        await time.window({ from: T0, to: T0 + DAY, step: "day" });
        await time.stepBy(1);
        await time.seek("end");
        await time.seek(T0 + DAY, { commit: false });
        await time.commit();

        await harness.session.undo();
        assert.notStrictEqual(time.current?.from, T0 + DAY, "commit was its own step");
        assert.isNotNull(time.current);
        await harness.session.undo();
        assert.isNull(time.current, "the moves before it were one step");
        harness.session.dispose();
    });

    it("merges consecutive moves however far apart in time", async () => {
        let now = 0;
        const harness = fourDays(() => now);
        const { time } = harness.session;
        await time.setField({ edges: { start: "sent" } });
        now += 60_000;
        await time.window({ from: T0, to: T0 + DAY, step: "day" });
        now += 60_000;
        await time.stepBy(1);

        await harness.session.undo();
        assert.isNull(time.current, "both moves were one step");
        harness.session.dispose();
    });
});

describe("time.committed", () => {
    it("holds the recorded window while a slide moves the current one", async () => {
        const harness = emails();
        const { time } = harness.session;
        const before = time.committed;
        assert.isNull(before);
        await time.setField({ edges: { start: "sent" } });
        await time.window({ from: T0, to: T0 + DAY, step: "day" });
        const recorded = harness.session.visibility.window;
        assert.strictEqual(time.committed, recorded);

        await time.seek(T0 + 2 * DAY, { commit: false });
        assert.strictEqual(time.current?.from, T0 + 2 * DAY);
        assert.strictEqual(time.committed, recorded);

        await time.commit();
        assert.strictEqual(time.committed?.from, T0 + 2 * DAY);
        assert.strictEqual(time.committed, harness.session.visibility.window);
    });

    it("follows every step of a stepped play", async () => {
        const { session } = emails();
        const { time } = session;
        await time.setField({ edges: { start: "sent" } });
        await time.window({ from: T0, to: T0 + DAY, step: "day" });
        const seen: unknown[][] = [];
        session.on("time:step", (step) => seen.push([step.from, time.current?.from, time.committed?.from]));
        await new Promise<void>((resolve) => {
            session.on("time:end", () => {
                resolve();
            });
            time.play({ interval: 0, motion: "steps" });
        });
        assert.isNotEmpty(seen);
        for (const [from, current, committed] of seen) {
            assert.strictEqual(current, from);
            assert.strictEqual(committed, from);
        }
    });
});

describe("reading instants", () => {
    it("reads strict ISO 8601 in UTC, including zone-less date-times and expanded years", () => {
        assert.strictEqual(readInstant("2026-01-02T00:00:00", "ms").at, T0 + DAY);
        assert.strictEqual(readInstant("2026-01-02T01:00:00+01:00", "ms").at, T0 + DAY);
        assert.strictEqual(readInstant("2026-03", "ms").at, Date.UTC(2026, 2, 1));
        const bce = new Date(0);
        bce.setUTCFullYear(-500, 0, 1);
        assert.strictEqual(readInstant("-000500", "ms").at, bce.getTime());
        assert.strictEqual(readInstant("0099", "ms").how, "strict");
        assert.strictEqual(new Date(readInstant("0099", "ms").at).getUTCFullYear(), 99);
    });

    it("reads numbers by unit, counts loose and unparsed text, and rejects impossible dates", () => {
        assert.strictEqual(readInstant(1_700_000_000, "s").at, 1_700_000_000_000);
        assert.strictEqual(readInstant("1850", "ordinal").at, 1850);
        assert.strictEqual(readInstant("Jan 5 2026", "ms").how, "loose");
        assert.strictEqual(readInstant("not a date", "ms").how, "unparsed");
        assert.strictEqual(readInstant("2026-02-30", "ms").how, "loose");
        assert.strictEqual(readInstant(null, "ms").how, "missing");
    });

    it("steps calendars in UTC and clamps to the end of a short month", () => {
        assert.strictEqual(addSteps(Date.UTC(2026, 0, 31), "month", 1), Date.UTC(2026, 1, 28));
        assert.strictEqual(addSteps(Date.UTC(2026, 0, 31), "quarter", -1), Date.UTC(2025, 9, 31));
        assert.strictEqual(alignTo(Date.UTC(2026, 0, 7, 13), "week"), Date.UTC(2026, 0, 5));
        assert.strictEqual(alignTo(Date.UTC(2026, 4, 7), "quarter"), Date.UTC(2026, 3, 1));
    });
});

describe("session.time: the designated field", () => {
    it("designates an edge field, counts what parsed, and makes the column time", async () => {
        const harness = emails();
        const { time } = harness.session;
        assert.isNull(time.field);
        assert.isNull(time.extent());

        const result = await time.setField({ edges: { start: "sent" } });

        assert.deepStrictEqual(result.field, { edges: { start: "sent" } });
        assert.deepStrictEqual(result.edges, { timed: 4, untimed: 1, unparsed: 0 });
        assert.deepStrictEqual(time.extent(), {
            from: T0,
            to: T0 + 3 * DAY + 1,
            nodes: { timed: 0, untimed: 0, unparsed: 0 },
            edges: { timed: 4, untimed: 1, unparsed: 0 },
        });
        const column = harness.session.data.attributes().find((each) => each.kind === "edge" && each.name === "sent");
        assert.strictEqual(column?.measurement, "time");
        harness.session.dispose();
    });

    it("never runs a time:ready listener inside a read, and still tells it once the index is built", async () => {
        const harness = emails();
        const { session } = harness;
        await session.time.setField({ edges: { start: "sent" } });
        // New data makes the next read rebuild the index.
        harness.add([{ id: "g" }], [{ src: "f", dst: "g", sent: "2026-01-05T00:00:00Z" }]);

        let reading = false;
        const heard: { duringRead: boolean; extent: unknown }[] = [];
        const ready = new Promise<void>((resolve) => {
            session.on("time:ready", () => {
                heard.push({ duringRead: reading, extent: session.time.extent() });
                resolve();
            });
        });

        reading = true;
        assert.deepStrictEqual(session.time.field, { edges: { start: "sent" } });
        reading = false;
        await ready;

        assert.lengthOf(heard, 1);
        assert.isFalse(heard[0].duringRead);
        assert.isNotNull(heard[0].extent);
        session.dispose();
    });

    it("with asDates, makes a text column of dates a date column in the same undoable step", async () => {
        const harness = emails();
        const { session } = harness;
        const typeOf = (): string | undefined =>
            session.data.attributes().find((each) => each.kind === "edge" && each.name === "sent")?.type;
        assert.strictEqual(typeOf(), "string");
        const steps = session.history.steps.length;

        await session.time.setField({ edges: { start: "sent" } }, { asDates: true });

        // A date column reads as type "time".
        assert.strictEqual(typeOf(), "time");
        assert.deepStrictEqual(session.time.field, { edges: { start: "sent" } });
        assert.strictEqual(session.history.steps.length, steps + 1);
        await session.undo();
        assert.isNull(session.time.field);
        assert.strictEqual(typeOf(), "string");
        session.dispose();
    });

    it("without asDates, leaves a text column's type alone", async () => {
        const harness = emails();
        const { session } = harness;
        await session.time.setField({ edges: { start: "sent" } });
        const column = session.data.attributes().find((each) => each.kind === "edge" && each.name === "sent");
        assert.strictEqual(column?.type, "string");
        session.dispose();
    });

    it("is one undoable step", async () => {
        const harness = emails();
        await harness.session.time.setField({ edges: { start: "sent" } });
        await harness.session.undo();
        assert.isNull(harness.session.time.field);
        harness.session.dispose();
    });

    it("reports unparsed values and numbers that look like epoch seconds", async () => {
        const harness = makeSession();
        harness.add(
            [{ id: "a" }, { id: "b" }],
            [
                { src: "a", dst: "b", at: 1_700_000_000 },
                { src: "b", dst: "a", at: "not a date" },
            ],
        );
        const result = await harness.session.time.setField({ edges: { start: "at" } });
        const codes = result.notices.map((notice) => notice.code).sort();
        assert.deepStrictEqual(codes, ["time.unit-suspect", "time.unparsed"]);
        assert.deepStrictEqual(result.notices.find((n) => n.code === "time.unparsed")?.params.examples, ["not a date"]);
        harness.session.dispose();
    });

    it("refuses a column declared as something else", async () => {
        const harness = emails();
        await harness.session.data.declare({ kind: "edge", name: "sent" }, { measurement: "categorical" });
        try {
            await harness.session.time.setField({ edges: { start: "sent" } });
            assert.fail("expected a refusal");
        } catch (error) {
            assert.instanceOf(error, GraphtyError);
            assert.strictEqual(error.details?.reason, "declared-not-time");
        }

        harness.session.dispose();
    });
});

describe("session.time: bins", () => {
    it("sum to the timed total, by count and by calendar step", async () => {
        const harness = emails();
        const { time } = harness.session;
        await time.setField({ edges: { start: "sent" } });

        const bins = time.bins({ count: 7 }) ?? [];
        assert.lengthOf(bins, 7);
        assert.strictEqual(
            bins.reduce((sum, bin) => sum + bin.edges, 0),
            4,
        );
        const days = time.bins({ step: "day" }) ?? [];
        assert.deepStrictEqual(
            days.map((bin) => bin.edges),
            [1, 1, 1, 1],
        );
        assert.strictEqual(days[0].start, T0);
        harness.session.dispose();
    });

    it("count only the given elements, or only what passes the filter", async () => {
        const harness = emails();
        const { time } = harness.session;
        await time.setField({ edges: { start: "sent" } });
        const edges = [...harness.session.visibility.edges];
        const ofTwo = time.bins({ step: "day", of: { edges: edges.slice(0, 2) } }) ?? [];
        assert.deepStrictEqual(
            ofTwo.map((bin) => bin.edges),
            [1, 1, 0, 0],
        );
        // Node c's edges are b-c (day 2) and c-d (day 3); incident counts them for a node selection.
        const ofC = time.bins({ step: "day", of: { nodes: ["c"], incident: true } }) ?? [];
        assert.deepStrictEqual(
            ofC.map((bin) => bin.edges),
            [0, 1, 1, 0],
        );
        const withoutIncident = time.bins({ step: "day", of: { nodes: ["c"] } }) ?? [];
        assert.strictEqual(
            withoutIncident.reduce((sum, bin) => sum + bin.edges, 0),
            0,
        );

        await time.window({ from: T0, to: T0 + 2 * DAY });
        const visible = time.bins({ step: "day", scope: "visible" }) ?? [];
        assert.deepStrictEqual(
            visible.map((bin) => bin.edges),
            [1, 1, 1, 1],
            "the window does not narrow it",
        );
        harness.session.dispose();
    });

    it("fill bounds left out: from the window, else one step at the start of the data", async () => {
        const harness = emails();
        const { time } = harness.session;
        await time.setField({ edges: { start: "sent" } });
        await time.window({ step: "day" });
        assert.deepInclude(time.current, { from: T0, to: T0 + DAY, step: "day" });
        await time.window({ mode: "cumulative" });
        assert.deepInclude(time.current, { from: T0, to: T0 + DAY, step: "day", mode: "cumulative" });
        harness.session.dispose();
    });

    for (const mode of ["sliding", "cumulative"] as const) {
        it(`open one step at a given from with no window yet (${mode})`, async () => {
            const harness = emails();
            const { time } = harness.session;
            await time.setField({ edges: { start: "sent" } });
            await time.window({ from: T0 + DAY, step: "day", mode });
            assert.deepInclude(time.current, { from: T0 + DAY, to: T0 + 2 * DAY });
            harness.session.dispose();
        });

        it(`start at the data with only to and no window yet (${mode})`, async () => {
            const harness = emails();
            const { time } = harness.session;
            await time.setField({ edges: { start: "sent" } });
            await time.window({ to: T0 + 3 * DAY, step: "day", mode });
            assert.deepInclude(time.current, { from: T0, to: T0 + 3 * DAY });
            await time.window({ from: T0 + DAY, to: T0 + 2 * DAY, step: "day", mode });
            assert.deepInclude(time.current, { from: T0 + DAY, to: T0 + 2 * DAY });
            harness.session.dispose();
        });
    }

    for (const patch of [{ missing: "outside" }, { timeZone: "UTC" }, { results: "keep" }] as const) {
        it(`keep the window's own step when settings change ${Object.keys(patch)[0]} alone`, async () => {
            const harness = emails();
            const { time } = harness.session;
            await time.setField({ edges: { start: "sent" } });
            await time.window({ from: T0, to: T0 + DAY, step: "day" });
            await time.setSettings(patch);
            assert.deepInclude(time.committed, { from: T0, to: T0 + DAY, step: "day" });
            harness.session.dispose();
        });
    }

    it("keep a one-day window one day wide under a new time zone", async () => {
        const harness = emails();
        const { time } = harness.session;
        await time.setField({ edges: { start: "sent" } });
        await time.window({ from: T0, to: T0 + DAY, step: "day" });
        await time.setSettings({ timeZone: "America/New_York" });
        const window = time.committed;
        assert.strictEqual(window?.step, "day");
        assert.strictEqual(Number(window?.to) - Number(window?.from), DAY);
        harness.session.dispose();
    });

    it("keep the current window's to when only from is given", async () => {
        const harness = emails();
        const { time } = harness.session;
        await time.setField({ edges: { start: "sent" } });
        await time.window({ from: T0, to: T0 + 3 * DAY, step: "day" });
        await time.window({ from: T0 + DAY });
        assert.deepInclude(time.current, { from: T0 + DAY, to: T0 + 3 * DAY });
        harness.session.dispose();
    });

    it("start a first calendar window on the step's boundary", async () => {
        const harness = makeSession();
        harness.add([{ id: "a" }, { id: "b" }], [{ src: "a", dst: "b", sent: "2026-01-01T08:05:00Z" }]);
        const { time } = harness.session;
        await time.setField({ edges: { start: "sent" } });
        await time.window({ step: "day" });
        assert.deepInclude(time.current, { from: T0, to: T0 + DAY });
        harness.session.dispose();
    });

    it("refuse a calendar step on ordinal time", async () => {
        const harness = makeSession();
        harness.add([
            { id: "a", year: 1850 },
            { id: "b", year: 1900 },
        ]);
        await harness.session.time.setField({ nodes: { start: "year", unit: "ordinal" } });
        assert.throws(() => harness.session.time.bins({ step: "year" }), /calendar step/);
        assert.deepStrictEqual(
            (harness.session.time.bins({ step: 10 }) ?? []).map((bin) => bin.nodes),
            [1, 0, 0, 0, 0, 1],
        );
        harness.session.dispose();
    });
});

describe("session.time: the window", () => {
    it("fills in the attribute and keeps only nodes at the ends of edges inside it", async () => {
        const harness = emails();
        const { time, visibility } = harness.session;
        await time.setField({ edges: { start: "sent" } });

        for (const [from, to] of [
            [T0, T0 + DAY],
            [T0 + DAY, T0 + 3 * DAY],
            [T0 + 10 * DAY, T0 + 11 * DAY],
        ]) {
            await time.window({ from, to });
            assert.strictEqual(visibility.window?.attribute, "data.sent");
            assert.strictEqual(visibility.window?.nodes, "ends");
            assert.deepStrictEqual(windowNodeIds(harness.session).sort(), bruteNodes(harness, from, to));
        }

        harness.session.dispose();
    });

    it("hides elements with no time under missing: outside", async () => {
        const harness = emails();
        const { time, visibility } = harness.session;
        await time.setField({ edges: { start: "sent" } });
        await time.window({ from: T0, to: T0 + 10 * DAY });
        assert.strictEqual(windowCount(visibility).edges, 5);
        await time.window({ from: T0, to: T0 + 10 * DAY, missing: "outside" });
        assert.strictEqual(windowCount(visibility).edges, 4);
        assert.notInclude(windowNodeIds(harness.session), "f");
        assert.isTrue(visibility.isVisible("f"), "left out of the window, never out of the data");
        harness.session.dispose();
    });

    it("leaves a window passed by hand to visibility.setWindow as it was", async () => {
        const harness = emails();
        await harness.session.time.setField({ edges: { start: "sent" } });
        await harness.session.visibility.setWindow({ attribute: "data.sent", from: T0, to: T0 + DAY });
        // No "ends": every node stays, only edges outside the window go.
        assert.strictEqual(windowCount(harness.session.visibility).nodes, 6);
        assert.strictEqual(windowCount(harness.session.visibility).edges, 2);
        harness.session.dispose();
    });

    it("refuses with E_NO_TIME_FIELD when nothing is designated", () => {
        const harness = emails();
        assert.throws(() => {
            void harness.session.time.window({ from: 0, to: 1 });
        }, /No time field/);
        harness.session.dispose();
    });

    it("steps, seeks and lists what entered and left", async () => {
        const harness = emails();
        const { time } = harness.session;
        await time.setField({ edges: { start: "sent" } });
        await time.window({ from: T0, to: T0 + DAY, step: "day" });

        const stepped = await time.stepBy(1);
        assert.include(stepped, { index: 1, from: T0 + DAY, to: T0 + 2 * DAY, cause: "step" });
        assert.deepStrictEqual(stepped.entered, { nodes: 1, edges: 1 });
        assert.deepStrictEqual(stepped.left, { nodes: 1, edges: 1 });
        // e -> f has no time, so it stays in every window and keeps e and f.
        assert.deepStrictEqual([...time.changes().entered.nodes].map(String), ["c"]);
        assert.deepStrictEqual([...time.changes().left.nodes].map(String), ["a"]);

        const sought = await time.seek(T0 + 3 * DAY);
        assert.include(sought, { index: 3, from: T0 + 3 * DAY, cause: "seek" });
        const back = await time.stepBy(-3);
        assert.strictEqual(back.from, T0);
        harness.session.dispose();
    });
});

describe("session.time: playback", () => {
    /**
     * Play to the end and collect the steps.
     * @param session - The session.
     * @param options - Play options.
     * @returns The steps it published.
     */
    async function playToEnd(
        session: GraphSession,
        options: Parameters<GraphSession["time"]["play"]>[0],
    ): Promise<TimeStepEvent[]> {
        const steps: TimeStepEvent[] = [];
        const stop = session.on("time:step", (step) => steps.push(step));
        await new Promise<void>((resolve) => {
            const off = session.on("time:end", () => {
                off();
                resolve();
            });
            session.time.play(options);
        });
        stop();

        return steps;
    }

    it("starts again from the first window when played at the end with a step", async () => {
        const { session } = emails();
        await session.time.setField({ edges: { start: "sent" } });
        const first = await playToEnd(session, { interval: 0, motion: "steps", step: "day" });
        const second = await playToEnd(session, { interval: 0, motion: "steps", step: "day" });
        assert.isAbove(first.length, 1);
        assert.deepEqual(
            second.map((step) => step.from),
            first.map((step) => step.from),
        );
    });

    it("plays a sliding window to the end as one undoable step, and pauses", async () => {
        const harness = emails();
        const { session } = harness;
        await session.time.setField({ edges: { start: "sent" } });
        await session.time.window({ from: T0, to: T0 + DAY, step: "day" });
        const before = session.visibility.window;
        const historyBefore = session.history.steps.length;
        const paused: unknown[] = [];
        session.on("time:pause", (detail) => paused.push(detail));

        const steps = await playToEnd(session, { interval: 0 });

        assert.deepStrictEqual(
            steps.map((step) => step.index),
            [1, 2, 3],
        );
        assert.isFalse(session.time.playing);
        assert.lengthOf(paused, 1);
        assert.strictEqual(session.history.steps.length, historyBefore + 1);
        await session.undo();
        assert.deepStrictEqual(session.visibility.window, before);
        session.dispose();
    });

    it("plays a cumulative window that grows from the start", async () => {
        const harness = emails();
        const { session } = harness;
        await session.time.setField({ edges: { start: "sent" } });
        await session.time.window({ from: T0, to: T0 + DAY, step: "day", mode: "cumulative" });

        const steps = await playToEnd(session, { interval: 0 });

        assert.deepStrictEqual(
            steps.map((step) => [step.from, step.visible.edges]),
            [
                [T0, 3],
                [T0, 4],
                [T0, 5],
            ],
        );
        session.dispose();
    });

    it("runs one loop when paused and played again while a step is still recording", async () => {
        const harness = emails();
        const { session } = harness;
        await session.time.setField({ edges: { start: "sent" } });
        await session.time.window({ from: T0, to: T0 + DAY, step: "day" });
        const after: number[] = [];
        let restarted = false;
        session.on("time:step", (step) => {
            if (step.cause !== "play") {
                return;
            }

            if (restarted) {
                after.push(step.index);
                return;
            }

            // The first step is published while its tick still awaits: pause and play again then.
            restarted = true;
            session.time.pause();
            session.time.play({ interval: 1000, motion: "steps" });
        });

        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
            session.time.play({ interval: 1000, motion: "steps" });
            await vi.advanceTimersByTimeAsync(1000);
            assert.isTrue(restarted);
            // One interval of the new play is one step, not one per loop.
            await vi.advanceTimersByTimeAsync(1000);
            assert.deepStrictEqual(after, [2]);
        } finally {
            session.time.pause();
            vi.useRealTimers();
            session.dispose();
        }
    });

    it("opens a window at the start of the data when there is none", async () => {
        const harness = emails();
        const { session } = harness;
        await session.time.setField({ edges: { start: "sent" } });
        const steps = await playToEnd(session, { interval: 0, step: "day" });
        assert.strictEqual(steps[0].from, T0);
        assert.strictEqual(steps.at(-1)?.from, T0 + 3 * DAY);
        session.dispose();
    });
});

/**
 * A stand-in algorithm that counts the nodes it ran over.
 * @param context - The run.
 * @returns One value per node in scope.
 */
async function execute(context: RunExecutionContext): Promise<RunOutcome> {
    await Promise.resolve();
    return {
        result: createRunResult({
            runId: context.runId,
            shape: "node-metric",
            fields: [
                {
                    name: "value",
                    plainName: "Value",
                    technicalName: "value",
                    kind: "node",
                    type: "number",
                    path: `results.${context.runId}.value`,
                },
            ],
            measured: { nodes: 1, edges: 0 },
            nodes: [{ id: "A", values: { value: 1 } }],
            edges: [],
            caveats: { exact: true, direction: "as-loaded", precision: "f64", method: "test", facts: [], notes: [] },
            durationMs: 1,
        }),
    };
}

describe("session.time: what a window move does to finished runs", () => {
    const CSV = "source,target,sent\nA,B,2026-01-01\nB,C,2026-01-02\nC,D,2026-01-03\n";

    /**
     * A session with a designated field, a first window and one finished run over it.
     * @param results - The window's policy.
     * @returns The session and the run id.
     */
    async function withRun(results?: "keep" | "stale" | "rerun"): Promise<{
        session: GraphSession;
        id: string;
        executions: () => number;
        scopes: { nodes: number; edges: number }[];
    }> {
        let count = 0;
        const scopes: { nodes: number; edges: number }[] = [];
        const session = createGraphSession({
            runs: {
                execute: (context) => {
                    count++;
                    scopes.push({ nodes: context.scope.nodeCount, edges: context.scope.edgeCount });
                    return execute(context);
                },
            },
        });
        await session.data.import({ type: "csv", config: { data: CSV } });
        await session.time.setField({ edges: { start: "sent" } });
        if (results !== undefined) {
            await session.time.setSettings({ results });
        }

        await session.time.window({ from: T0, to: T0 + DAY, step: "day" });
        const run = session.runs.start("degree", undefined, { style: false });
        await run;

        return { session, id: run.id, executions: () => count, scopes };
    }

    it("marks them out of date by default, as a window set by hand does", async () => {
        const { session, id } = await withRun();
        await session.time.stepBy(1);
        const stale = session.runs.get(id)?.stale;
        assert.strictEqual(stale?.reason, "window-moved");
        // The note names the window the run was computed in and what it left visible then.
        assert.deepStrictEqual(stale?.window, {
            code: "window-moved",
            params: { from: T0, to: T0 + DAY, nodes: 2, edges: 1 },
        });
        assert.deepInclude(session.runs.get(id)?.caveats.window, { from: T0, to: T0 + DAY, nodes: 2, edges: 1 });
        session.dispose();
    });

    it("keeps them current under results: keep", async () => {
        const { session, id } = await withRun("keep");
        await session.time.stepBy(1);
        assert.isNull(session.runs.get(id)?.stale);
        await session.time.stepBy(1);
        assert.isNull(session.runs.get(id)?.stale);
        session.dispose();
    });

    it("runs them again over the new window under results: rerun", async () => {
        const { session, id, executions } = await withRun("rerun");
        assert.strictEqual(executions(), 1);
        await session.time.stepBy(1);
        assert.strictEqual(executions(), 2);
        assert.isNull(session.runs.get(id)?.stale);
        session.dispose();
    });

    it("re-runs them over the elements inside the new window, not the whole graph (#11098)", async () => {
        const { session, id, scopes } = await withRun("rerun");
        // A-B happens on the first day: two nodes and one edge, not the whole four-node line.
        assert.deepStrictEqual(scopes, [{ nodes: 2, edges: 1 }]);
        await session.time.stepBy(1);
        // B-C on the second day.
        assert.deepStrictEqual(scopes, [
            { nodes: 2, edges: 1 },
            { nodes: 2, edges: 1 },
        ]);
        assert.isNull(session.runs.get(id)?.stale);
        session.dispose();
    });

    it("says on run:changed that the window re-ran them, and nothing for a caller's run", async () => {
        const { session, id } = await withRun("rerun");
        const changes: RunChange[] = [];
        session.on("run:changed", (change) => changes.push(change));
        // A run's end is announced after its pass, which can be after the promise that started it.
        const nextEnd = (): Promise<RunChange> =>
            new Promise((resolve) => {
                const stop = session.on("run:changed", (change) => {
                    if (change.run.id === id && change.phase === "end") {
                        stop();
                        resolve(change);
                    }
                });
            });

        let ended = nextEnd();
        await session.time.stepBy(1);
        assert.strictEqual((await ended).trigger, "time-window");
        const rerun = changes.filter((change) => change.run.id === id);
        assert.isTrue(
            rerun.every((change) => change.trigger === "time-window"),
            "every moment of the re-run",
        );

        changes.length = 0;
        ended = nextEnd();
        await session.runs.get(id)?.rerun();
        assert.isFalse("trigger" in (await ended), "a caller's re-run carries none");
        assert.isNotEmpty(changes);
        assert.isTrue(changes.every((change) => !("trigger" in change)));
        session.dispose();
    });

    it("says the timeline re-ran them when the policy flips to rerun", async () => {
        const { session, id } = await withRun();
        await session.time.stepBy(1);
        assert.strictEqual(session.runs.get(id)?.stale?.reason, "window-moved");
        // The re-run's end is announced after its pass, which can be after the setting's promise.
        const ended = new Promise<RunChange>((resolve) => {
            session.on("run:changed", (change) => {
                if (change.run.id === id && change.phase === "end") {
                    resolve(change);
                }
            });
        });

        await session.time.setSettings({ results: "rerun" });
        assert.strictEqual((await ended).trigger, "time-window");
        session.dispose();
    });

    it("lets a play keep its pace under results: rerun, re-running one at a time (#9278)", async () => {
        let count = 0;
        let release = (): void => undefined;
        const session = createGraphSession({
            runs: {
                execute: async (context) => {
                    count++;
                    // The first re-run is slow: it runs until the test lets it finish.
                    if (count === 2) {
                        await new Promise<void>((resolve) => {
                            release = resolve;
                        });
                    }

                    return execute(context);
                },
            },
        });
        const rows = Array.from(
            { length: 12 },
            (_, day) => `n${String(day)},n${String(day + 1)},${String(T0 + day * DAY)}`,
        );
        await session.data.import({ type: "csv", config: { data: `source,target,sent\n${rows.join("\n")}\n` } });
        await session.time.setField({ edges: { start: "sent" } });
        await session.time.setSettings({ results: "rerun" });
        await session.time.window({ from: T0, to: T0 + DAY, step: "day" });
        const run = session.runs.start("degree", undefined, { style: false });
        await run;
        let steps = 0;
        session.on("time:step", (step) => {
            if (step.cause === "play") {
                steps++;
            }
        });
        let reran = 0;
        const caughtUp = new Promise<void>((resolve) => {
            session.on("run:changed", (change) => {
                if (change.run.id === run.id && change.phase === "end" && change.trigger === "time-window") {
                    reran++;
                    if (reran === 2) {
                        resolve();
                    }
                }
            });
        });

        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
            session.time.play({ interval: 100, motion: "steps" });
            for (let step = 0; step < 4; step++) {
                await vi.advanceTimersByTimeAsync(100);
            }

            // Four steps while the first re-run still runs: the play did not wait, and started no
            // second re-run beside it.
            assert.strictEqual(steps, 4);
            assert.strictEqual(count, 1 + 1);

            session.time.pause();
            release();
            await caughtUp;
            // The three steps it missed are caught up by one re-run over the newest window.
            assert.strictEqual(count, 1 + 2);
            assert.isNull(session.runs.get(run.id)?.stale);
        } finally {
            vi.useRealTimers();
            session.dispose();
        }
    });

    it("saves the designation and the window with the project", async () => {
        const { session } = await withRun("keep");
        const { text } = await session.project.save();
        const reopened = createGraphSession({ runs: { execute } });
        await reopened.project.open(text);
        assert.deepStrictEqual(reopened.time.field, { edges: { start: "sent" } });
        assert.strictEqual(reopened.time.settings.results, "keep");
        assert.strictEqual(reopened.visibility.window?.nodes, "ends");
        session.dispose();
        reopened.dispose();
    });
});
