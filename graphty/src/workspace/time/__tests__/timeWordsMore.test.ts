/**
 * The timeline's remaining words: each notice from designating a time field, why a column is
 * refused, a unit's button label, and ranges at a year's or an hour's grain, in a named zone.
 */
import type { CodedFact, TimeNoticeCode } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";

import {
    autoLabel,
    instantWords,
    noticeOf,
    readoutRange,
    refusalWords,
    stepLabel,
    unitLabel,
    zoneChoices,
} from "../timeWords";

const HOUR = 3_600_000;

/**
 * A notice.
 * @param code - its code.
 * @param params - its facts.
 * @returns the notice.
 */
const notice = (code: TimeNoticeCode, params: Record<string, unknown>): CodedFact<TimeNoticeCode> =>
    ({ code, params }) as CodedFact<TimeNoticeCode>;

describe("the timeline's notices and refusals", () => {
    it("words each notice, and the unit a suggestion sets", () => {
        assert.strictEqual(
            noticeOf(notice("time.unparsed", { path: "sent", count: 3 })).message,
            "3 values in sent are not times",
        );
        assert.strictEqual(
            noticeOf(notice("time.unparsed", { path: "sent" })).message,
            "0 values in sent are not times",
        );
        assert.strictEqual(
            noticeOf(notice("time.parsed-loosely", { path: "sent", count: 2 })).message,
            "2 values in sent read loosely as dates",
        );
        assert.strictEqual(
            noticeOf(notice("time.parsed-loosely", { path: "sent" })).message,
            "0 values in sent read loosely as dates",
        );
        assert.deepEqual(noticeOf(notice("time.unit-suspect", { path: "born", suggested: "year" })), {
            message: "born looks like years",
            unit: "year",
        });
        assert.deepEqual(noticeOf(notice("time.unit-suspect", { path: "at" })), {
            message: "at looks like seconds",
        });
    });

    it("says why a column cannot be the time field", () => {
        assert.strictEqual(refusalWords("name", "no-times"), "name has no times");
        assert.strictEqual(refusalWords("born", "declared-not-time"), "born is set as another kind");
        assert.strictEqual(refusalWords("x", "something-newer"), "x cannot be the time field");
    });

    it("labels each unit, and a unit it has no label for by its own name", () => {
        assert.strictEqual(unitLabel("s"), "Epoch s");
        assert.strictEqual(unitLabel("ordinal"), "Number");
        assert.strictEqual(unitLabel("decade" as never), "decade");
    });

    it("labels a step, Auto with the step it picked, and offers no zone twice", () => {
        assert.strictEqual(stepLabel("week"), "Week");
        assert.strictEqual(stepLabel(10), "10");
        assert.strictEqual(autoLabel(undefined), "Auto");
        assert.strictEqual(autoLabel("month"), "Auto (Month)");
        assert.strictEqual(zoneChoices("UTC").filter((choice) => choice.value === "UTC").length, 1);
    });
});

describe("the timeline's instants and readouts", () => {
    it("writes years as years unless a step finer than a year asks for more", () => {
        const at = Date.UTC(1995, 5, 15);
        assert.strictEqual(instantWords(at, "year"), "1995");
        assert.strictEqual(instantWords(at, "year", 400 * 86_400_000), "1995");
        assert.notStrictEqual(instantWords(at, "year", "month"), "1995");
        assert.strictEqual(instantWords(Number.NaN, "ms", "day"), "");
        assert.strictEqual(instantWords(2.5, "ordinal"), "2.5");
    });

    it("names the zone on a readout finer than a day, and none on an ordinal one", () => {
        const at = Date.UTC(2025, 2, 10, 12);
        assert.match(readoutRange([at, at + HOUR], "ms", "hour"), / UTC$/);
        assert.match(readoutRange([at, at + HOUR], "ms", HOUR, "Asia/Tokyo"), /GMT\+9$/);
        assert.strictEqual(readoutRange([1.5, 2.5], "ordinal", 1), "1.5 - 2.5");
        assert.notMatch(readoutRange([at, at + 7 * 86_400_000], "ms", "week"), /UTC/);
    });
});
