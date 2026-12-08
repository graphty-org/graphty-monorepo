/**
 * @file A PageRank run landing in the graphty app at 100,000 nodes walks every node several times:
 * the result's ranking, the style stack's reads of the new layer, its counts and the legend. Each
 * walk paid per element for work that does not depend on the element (issue #11868): the ranking
 * printed every node's id to break ties that were not there, and every read of a run's value
 * looked the run up again, twice. Counted, never timed.
 */

import { assert, it } from "vitest";

import { createGraphSession } from "../../../session";
import { createRunResult } from "../../../src/session/results";
import { rankOrder } from "../../../src/session/results/statistics";
import { ManagedRun, type RunExecutionContext, type RunOutcome } from "../../../src/session/runs";

const NODES = 2000;

it("ranks distinct values without printing a single id, and ties still in printed-id order", () => {
    let printed = 0;
    const distinct = rankOrder(
        NODES,
        (position) => position * 0.5,
        (position) => {
            printed++;
            return `n${String(position)}`;
        },
    );
    // Before the fix every ranked element's id was printed (2,000).
    assert.strictEqual(printed, 0, "no id printed when no two values tie");
    assert.strictEqual(distinct[0], NODES - 1, "best first");
    assert.lengthOf(distinct, NODES);

    printed = 0;
    const values = [3, Number.NaN, 1, 3, 2, 3];
    const ids = ["c", "x", "z", "a", "y", "b"];
    const tied = rankOrder(
        values.length,
        (position) => values[position],
        (position) => {
            printed++;
            return ids[position];
        },
    );
    assert.deepEqual(
        [...tied].map((position) => ids[position]),
        ["a", "b", "c", "y", "z"],
    );
    assert.isAtMost(printed, 3, "only the tied elements' ids are printed");
});

/**
 * A run that scores every node with a distinct value.
 * @param context - The run being executed.
 * @returns The outcome.
 */
function scored(context: RunExecutionContext): Promise<RunOutcome> {
    return Promise.resolve({
        result: createRunResult({
            runId: context.runId,
            shape: "node-metric",
            fields: [
                {
                    name: "value",
                    plainName: "Score",
                    technicalName: "value",
                    kind: "node",
                    type: "number",
                    path: `results.${context.runId}.value`,
                },
            ],
            measured: { nodes: NODES, edges: 0 },
            nodes: Array.from({ length: NODES }, (_unused, i) => ({ id: `n${String(i)}`, values: { value: i } })),
            caveats: { exact: true, direction: "as-loaded", precision: "f64", method: "test", facts: [], notes: [] },
            durationMs: 1,
        }),
    });
}

it("reads a run's value for every node without looking the run's status up per node", async () => {
    const session = createGraphSession({ runs: { execute: scored } });
    await session.config.set({ startingRows: true });
    const nodes = Array.from({ length: NODES }, (_unused, i) => ({ id: `n${String(i)}` }));
    const edges = Array.from({ length: NODES - 1 }, (_unused, i) => ({
        source: `n${String(i)}`,
        target: `n${String(i + 1)}`,
    }));
    await session.data.import({ type: "json", config: { data: JSON.stringify({ nodes, edges }) } });
    await session.runs.start("pagerank");
    await session.styles.settled();
    const layer = session.styles.list().find((each) => each.source.by === "run");
    assert.isDefined(layer);

    const descriptor = Object.getOwnPropertyDescriptor(ManagedRun.prototype, "status");
    assert.isDefined(descriptor?.get);
    const real = descriptor.get;
    let reads = 0;
    Object.defineProperty(ManagedRun.prototype, "status", {
        ...descriptor,
        get(this: ManagedRun) {
            reads++;
            return real.call(this) as unknown;
        },
    });
    try {
        // A fresh walk of every node through the run's layer: its counts over the whole graph.
        const counts = session.styles.counts(layer.id, { scope: "graph" });
        assert.isAbove(counts.matched, 0);
    } finally {
        Object.defineProperty(ManagedRun.prototype, "status", descriptor);
    }

    // Before the fix each node's value read the run's status (about 2,000 and more per walk).
    assert.isBelow(reads, 50, `status reads during a walk of ${String(NODES)} nodes: ${String(reads)}`);
    session.dispose();
});
