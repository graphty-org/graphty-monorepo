/**
 * @file A run's record says how to compute it again: every randomized built-in records the seed it
 * used, starting `record.repeat` gives the same values, and a re-run keeps the results it replaced
 * until the run is removed.
 */

import { assert, describe, it } from "vitest";

import type { RunResult } from "../../../src/session/results/types";
import { type Harness, makeSession } from "../helpers";
import { builtInRuns } from "../sets/algorithms";

const NODES = ["a", "b", "c", "d", "e", "f", "g", "h"];
const EDGES = [
    ["a", "b"],
    ["b", "c"],
    ["a", "c"],
    ["c", "d"],
    ["d", "e"],
    ["e", "f"],
    ["d", "f"],
    ["f", "g"],
    ["g", "h"],
    ["e", "h"],
] as const;

/**
 * A session over two joined triangles and a tail, running built-in algorithms.
 * @returns The harness.
 */
function fixture(): Harness {
    let harness: Harness | null = null;
    const made = makeSession({ directed: false, runs: { execute: builtInRuns(() => harness as Harness) } });
    harness = made;
    made.add(
        NODES.map((id) => ({ id })),
        EDGES.map(([src, dst]) => ({ src, dst })),
    );
    return made;
}

/**
 * Every node's value of one field, in node order.
 * @param result - The result.
 * @param field - The field.
 * @returns The values.
 */
function column(result: RunResult, field: string): unknown[] {
    return NODES.map((id) => result.node(id)?.[field]);
}

/** Randomized built-ins, the parameters that make them random, and a field to compare. */
const RANDOMIZED: readonly [string, Record<string, unknown>, string][] = [
    ["leiden", {}, "group"],
    ["spectral-clustering", { clusters: 2 }, "group"],
    ["label-propagation", { randomSeed: 7 }, "group"],
];

describe("a randomized run's record", () => {
    for (const [algorithm, params, field] of RANDOMIZED) {
        it(`records the seed ${algorithm} used, and repeating it gives the same values`, async () => {
            const h = fixture();
            const first = await h.session.runs.start(algorithm, params, { as: "first", scope: "graph", style: false });
            const { repeat } = h.session.runs.get("first")?.record ?? assert.fail("no record");

            assert.isTrue(Number.isInteger(repeat.options.seed), "the seed it used is recorded");
            assert.strictEqual(repeat.algorithm, algorithm);

            const again = await h.session.runs.start(repeat.algorithm, repeat.params, {
                ...repeat.options,
                as: "again",
                style: false,
            });
            assert.deepEqual(column(again, field), column(first, field));
            assert.strictEqual(h.session.runs.get("again")?.record.repeat.options.seed, repeat.options.seed);
        });
    }

    it("records Karger's seed, which an unseeded min cut uses every time", async () => {
        const h = fixture();
        await h.session.runs.start("min-cut", { useKarger: true }, { as: "cut", scope: "graph", style: false });
        const record = h.session.runs.get("cut")?.record;

        assert.strictEqual(record?.repeat.options.seed, 42);
        assert.strictEqual(record?.caveats.seed, 42);
    });

    it("records no seed for a run with nothing random", async () => {
        const h = fixture();
        await h.session.runs.start("degree", {}, { as: "deg", scope: "graph", style: false });

        assert.notProperty(h.session.runs.get("deg")?.record.repeat.options ?? {}, "seed");
        assert.strictEqual(h.session.runs.get("deg")?.record.repeat.options.scope, "graph");
    });

    it("leaves record.seed as the seed the run was asked for", async () => {
        const h = fixture();
        await h.session.runs.start("leiden", {}, { as: "lone", scope: "graph", style: false });

        assert.isNull(h.session.runs.get("lone")?.record.seed);
    });
});

describe("runs.earlier()", () => {
    it("keeps the results a re-run replaced, with their records, until the run is removed", async () => {
        const h = fixture();
        const first = await h.session.runs.start("leiden", {}, { as: "comm", scope: "graph", style: false });
        const run = h.session.runs.get("comm") ?? assert.fail("no run");
        const firstSeed = run.record.repeat.options.seed;
        assert.lengthOf(h.session.runs.earlier("comm"), 0);

        await run.rerun();
        const kept = h.session.runs.earlier("comm");
        assert.lengthOf(kept, 1);
        assert.strictEqual(kept[0].result, first);
        assert.strictEqual(kept[0].record.repeat.options.seed, firstSeed);

        h.session.runs.remove("comm");
        assert.lengthOf(h.session.runs.earlier("comm"), 0);
    });

    it("is empty for a run the session does not hold", () => {
        assert.lengthOf(fixture().session.runs.earlier("nothing"), 0);
    });
});
