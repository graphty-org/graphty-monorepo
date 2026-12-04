/**
 * Typed text as the span it names, to the finest field written: a form's last value ends where
 * that value ends, a minute at the next minute and a day at the next midnight in its zone.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession } from "../../../session";
import { readTimeSpan } from "../../../src/session/time/parse";

const NEW_YORK = "America/New_York";

/**
 * The span text names, read in UTC as epoch milliseconds.
 * @param text - The text.
 * @returns `[from, to]`.
 */
function utcSpan(text: string): readonly [number, number] | null {
    const span = readTimeSpan(text, "ms", "UTC");
    return span === null ? null : [span.from, span.to];
}

describe("readTimeSpan", () => {
    it("ends text at the end of its finest written field", () => {
        assert.deepEqual(utcSpan("2026-01-05 08:59"), [Date.UTC(2026, 0, 5, 8, 59), Date.UTC(2026, 0, 5, 9)]);
        assert.deepEqual(utcSpan("Jan 5, 2026, 8:59 AM"), [Date.UTC(2026, 0, 5, 8, 59), Date.UTC(2026, 0, 5, 9)]);
        assert.deepEqual(utcSpan("2026-01-05T08:59:30"), [
            Date.UTC(2026, 0, 5, 8, 59, 30),
            Date.UTC(2026, 0, 5, 8, 59, 31),
        ]);
        assert.deepEqual(utcSpan("2026-01-05T08:59:30.250Z"), [
            Date.UTC(2026, 0, 5, 8, 59, 30, 250),
            Date.UTC(2026, 0, 5, 8, 59, 30, 251),
        ]);
        assert.deepEqual(utcSpan("2026-01-05"), [Date.UTC(2026, 0, 5), Date.UTC(2026, 0, 6)]);
        assert.deepEqual(utcSpan("Jan 5, 2026"), [Date.UTC(2026, 0, 5), Date.UTC(2026, 0, 6)]);
        assert.deepEqual(utcSpan("Jan 2026"), [Date.UTC(2026, 0, 1), Date.UTC(2026, 1, 1)]);
        assert.deepEqual(utcSpan("2026-01"), [Date.UTC(2026, 0, 1), Date.UTC(2026, 1, 1)]);
        assert.deepEqual(utcSpan("2026"), [Date.UTC(2026, 0, 1), Date.UTC(2027, 0, 1)]);
        assert.isNull(utcSpan("not a date"));
    });

    it("reads numbers by the unit", () => {
        assert.deepEqual(readTimeSpan("1995", "year", NEW_YORK), {
            from: Date.UTC(1995, 0, 1),
            to: Date.UTC(1996, 0, 1),
        });
        assert.deepEqual(readTimeSpan("7", "ordinal"), { from: 7, to: 8 });
        assert.deepEqual(readTimeSpan("10", "s"), { from: 10_000, to: 11_000 });
        assert.deepEqual(readTimeSpan("1767600000000", "ms"), { from: 1_767_600_000_000, to: 1_767_600_000_001 });
    });

    it("ends a day at the next midnight in the zone, 23 hours on the day the clocks go forward", () => {
        assert.deepEqual(readTimeSpan("2025-03-09", "ms", NEW_YORK), {
            from: Date.UTC(2025, 2, 9, 5),
            to: Date.UTC(2025, 2, 10, 4),
        });
    });
});

describe("session.time.parseSpan", () => {
    it("reads in the zone asked for, as parse does", async () => {
        const session = createGraphSession();
        await session.data.import({
            type: "json",
            config: { data: JSON.stringify({ edges: [{ source: "a", target: "b", at: "2026-01-05T08:00Z" }] }) },
        });
        await session.time.setField({ edges: { start: "at" } });
        const span = session.time.parseSpan("2026-01-05 08:59", { timeZone: NEW_YORK });
        assert.deepEqual(span, { from: Date.UTC(2026, 0, 5, 13, 59), to: Date.UTC(2026, 0, 5, 14) });
        assert.strictEqual(span?.from, session.time.parse("2026-01-05 08:59", { timeZone: NEW_YORK }));
        assert.isNull(session.time.parseSpan("  "));
        session.dispose();
    });

    it("with asDate, reads a four-digit number as a year whatever the unit, and other numbers as nothing", async () => {
        const session = createGraphSession();
        await session.data.import({
            type: "json",
            config: { data: JSON.stringify({ edges: [{ source: "a", target: "b", at: 1_767_600_000 }] }) },
        });
        await session.time.setField({ edges: { start: "at", unit: "s" } });
        assert.deepEqual(session.time.parseSpan("2005"), { from: 2_005_000, to: 2_006_000 }, "seconds by default");
        assert.deepEqual(session.time.parseSpan("2005", { asDate: true }), {
            from: Date.UTC(2005, 0, 1),
            to: Date.UTC(2006, 0, 1),
        });
        assert.deepEqual(session.time.parseSpan("2005", { asDate: true, timeZone: NEW_YORK }), {
            from: Date.UTC(2005, 0, 1, 5),
            to: Date.UTC(2006, 0, 1, 5),
        });
        assert.deepEqual(session.time.parseSpan("2005-01-01 08:59", { asDate: true }), {
            from: Date.UTC(2005, 0, 1, 8, 59),
            to: Date.UTC(2005, 0, 1, 9),
        });
        for (const typing of ["2", "20", "200", "2005.5", "-3"]) {
            assert.isNull(session.time.parseSpan(typing, { asDate: true }), typing);
        }
        session.dispose();
    });
});
