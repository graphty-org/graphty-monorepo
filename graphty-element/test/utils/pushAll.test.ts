// Issue #11315: spreading a list that grows with the graph into one call -- push(...items),
// Math.max(...values) -- throws RangeError: Maximum call stack size exceeded past about 120,000
// items, which a 100k-node graph's edges, rows or cells reach.
import { assert, describe, it } from "vitest";

import { generateHistogram } from "../../src/ai/schema/utils";
import { pushAll } from "../../src/utils/pushAll";

const MANY = 300_000;

describe("pushAll", () => {
    it("appends every item in order, from an array or a set", () => {
        const into = [1];
        pushAll(into, [2, 3]);
        pushAll(into, new Set([4, 5]));
        assert.deepEqual(into, [1, 2, 3, 4, 5]);
    });

    it("appends more items than one call can take as arguments", () => {
        const into: number[] = [];
        pushAll(
            into,
            Array.from({ length: MANY }, (_, i) => i),
        );
        assert.equal(into.length, MANY);
        assert.equal(into[MANY - 1], MANY - 1);
    });
});

describe("generateHistogram", () => {
    it("bins more values than one call can take as arguments", () => {
        const bins = generateHistogram(Array.from({ length: MANY }, (_, i) => i));
        assert.equal(
            bins.reduce((sum, bin) => sum + bin.count, 0),
            MANY,
        );
        assert.equal(bins[0].min, 0);
        assert.equal(bins.at(-1)?.max, MANY - 1);
    });
});
