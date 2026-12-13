import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { addValue, binOf, emptyHistogram, FACTOR, HI, LO, mergeInto, quantile } from "../../src/model/histogram.js";

/** A deterministic generator, so a failure reproduces. */
const rand = (seed: number) => () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;

const exact = (xs: number[], q: number) => [...xs].sort((a, b) => a - b)[Math.max(1, Math.ceil(q * xs.length)) - 1];

describe("log histogram", () => {
    it("reads median and p90 within one bin of the exact value", () => {
        const r = rand(7);
        for (let trial = 0; trial < 20; trial++) {
            const xs = Array.from({ length: 50 + trial * 20 }, () => LO * (HI / LO) ** r());
            const h = emptyHistogram();
            for (const x of xs) {
                addValue(h, x);
            }
            for (const q of [0.5, 0.9]) {
                const est = quantile(h, q)!;
                expect(Math.abs(Math.log(est / exact(xs, q)))).toBeLessThanOrEqual(Math.log(FACTOR));
            }
        }
    });

    it("merges to the histogram of the combined values", () => {
        const a = emptyHistogram();
        const b = emptyHistogram();
        const all = emptyHistogram();
        [5_000, 60_000, 3_600_000].forEach((x) => (addValue(a, x), addValue(all, x)));
        [7_000, 61_000].forEach((x) => (addValue(b, x), addValue(all, x)));
        mergeInto(a, b);
        expect(a).toEqual(all);
    });

    it("clamps values outside its range and is empty without values", () => {
        expect(binOf(1)).toBe(0);
        expect(binOf(HI * 10)).toBe(31);
        expect(quantile(emptyHistogram(), 0.5)).toBeUndefined();
    });

    it("moves a quantile within its bin as the ranks move (#11505)", () => {
        // ci.runner_wait's stored 5-minute rollups, 2026-12-04 13:05-15:10 UTC. Read as bin middles, the p90 of every
        // 1 h window ending 14:00 to 15:10 was 89.51 min, the middle of the 74.6-107.5 min bin, as the page showed.
        const buckets = JSON.parse(
            readFileSync(new URL("../fixtures/rollups/runner-wait-5m-2026-12-04.json", import.meta.url), "utf8"),
        ) as Record<string, number[]>;
        const hists = Object.values(buckets);
        const p90s: number[] = [];
        for (let end = 11; end < hists.length; end++) {
            const h = emptyHistogram();
            hists.slice(end - 11, end + 1).forEach((b) => mergeInto(h, b));
            p90s.push(quantile(h, 0.9)! / 60_000);
        }
        expect(p90s).toHaveLength(15);
        expect(new Set(p90s.map((v) => v.toFixed(2))).size).toBe(p90s.length);
        expect(Math.min(...p90s)).toBeCloseTo(76.88, 1);
        expect(Math.max(...p90s)).toBeCloseTo(97.11, 1);
        const lo = (LO * FACTOR ** 23) / 60_000;
        expect(p90s.every((v) => v >= lo && v <= lo * FACTOR)).toBe(true);
    });

    it("reads a bin's lone value as the bin's middle", () => {
        const h = emptyHistogram();
        addValue(h, 60_000);
        expect(quantile(h, 0.5)).toBeCloseTo(LO * FACTOR ** (binOf(60_000) + 0.5));
    });
});
