/**
 * @file What checking that a `data.` path names a column costs at 50,000 nodes and 500,000 edges, through the
 * real session with no renderer: the first check after a data change, which once described every column of every
 * record and computed the graph's statistics to answer it (issue #11585).
 *
 * This file prints the measurement; it asserts only counted work (no edge record read for a node column), because a
 * stopwatch on a busy machine measures the machine. The measurement is the median of seven rounds, each after a data
 * change. Run with:
 * npx vitest run --project=bench test/session/data-path-check.bench.test.ts
 */

import { assert, describe, it } from "vitest";

import { makeSession } from "./helpers";

// Timings are taken with strict state off, as a published build runs.
(globalThis as { __GRAPHTY_STRICT_STATE__?: boolean }).__GRAPHTY_STRICT_STATE__ = false;

const NODES = 50_000;
const EDGES = 500_000;
const ROUNDS = 7;

describe("checking a data path at 50,000 nodes and 500,000 edges", () => {
    it("reads no edge record for a node column, on the first check after each data change", () => {
        const harness = makeSession();
        harness.add(
            Array.from({ length: NODES }, (_, at) => ({ id: `n${String(at)}`, name: `node ${String(at)}` })),
            Array.from({ length: EDGES }, (_, at) => ({
                src: `n${String(at % NODES)}`,
                dst: `n${String((at * 7 + 1) % NODES)}`,
                w: at,
            })),
        );
        const { session, edgeAttributes } = harness;
        let reads = 0;
        const get = edgeAttributes.get.bind(edgeAttributes);
        edgeAttributes.get = (index) => {
            reads++;
            return get(index);
        };

        const times: number[] = [];
        for (let round = 0; round < ROUNDS; round++) {
            harness.touch();
            reads = 0;
            const start = performance.now();
            const check = session.catalog.validate("data.name != null", { kind: "filter" });
            times.push(performance.now() - start);
            assert.deepEqual(check.unresolvedPaths, []);
            assert.equal(reads, 0, "a node column reads no edge record");
        }

        times.sort((a, b) => a - b);
        console.log(`bench-row data-path-check ${JSON.stringify({ nodes: NODES, edges: EDGES, medianMs: times[3] })}`);
    });
});
