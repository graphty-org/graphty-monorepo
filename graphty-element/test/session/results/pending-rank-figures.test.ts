/**
 * @file Describing a run's rank and percentile columns while they are still pending reads the
 * ranked values, without filling the columns: the fill sorted every element only to describe it,
 * about 15 ms of the PageRank click at 100,000 nodes (issue #11868). Counted, never timed, and
 * checked against the description of the filled columns.
 */

import { assert, describe, it } from "vitest";

import { describeColumn, describeNumberFigures } from "../../../src/session/attributes";
import { createRunResult } from "../../../src/session/results";
import {
    pendingRankFigures,
    rankedValueWalks,
    rankFillCounters,
    resultFieldColumn,
} from "../../../src/session/results/RunResult";
import type { RunResult } from "../../../src/session/results/types";

/**
 * A node-metric result with one value per node; undefined leaves a node unmeasured.
 * @param values - The values.
 * @returns The result.
 */
function metric(values: readonly (number | undefined)[]): RunResult {
    return createRunResult({
        runId: "run-1",
        shape: "node-metric",
        fields: [
            {
                name: "value",
                plainName: "Score",
                technicalName: "value",
                kind: "node",
                type: "number",
                path: "results.run-1.value",
            },
        ],
        measured: { nodes: values.length, edges: 0 },
        nodes: values.map((value, i) => ({ id: `n${String(i)}`, values: value === undefined ? {} : { value } })),
        caveats: { exact: true, direction: "as-loaded", precision: "f64", method: "test", facts: [], notes: [] },
        durationMs: 1,
    });
}

const CASES: Record<string, readonly (number | undefined)[]> = {
    "few distinct values, ties and unmeasured nodes": [3, undefined, 1, 3, 2, 3, Number.NaN, 0.5, 0.5, 7],
    "more distinct values than are counted": Array.from({ length: 600 }, (_, i) => ((i * 37) % 500) / 7),
    "every value the same": [2, 2, 2, 2],
    "one node measured": [undefined, 4, undefined],
    "nothing measured": [undefined, undefined],
};

describe("a pending rank column described from the ranked values", () => {
    for (const [name, values] of Object.entries(CASES)) {
        it(`describes ${name} as the filled column is described, with no fill`, () => {
            const result = metric(values);
            const { fills } = rankFillCounters;
            const { walks } = rankedValueWalks;
            const pending = ["rank", "percentile", "rank"].map((field) => {
                const figures = pendingRankFigures(result, "node", field);
                assert.isDefined(figures, `${field} is pending`);
                return describeNumberFigures(field, "node", values.length, figures);
            });
            // Before the fix describing either column filled both: a sort of every element.
            assert.strictEqual(rankFillCounters.fills - fills, 0, "fills while describing");
            // One walk of the ranked values for both columns and every later read; before, each
            // read walked them twice (four walks for the two columns).
            assert.strictEqual(rankedValueWalks.walks - walks, 1, "walks of the ranked values");
            pending.pop();

            const filled = ["rank", "percentile"].map((field) => {
                const column = resultFieldColumn(result, "node", field);
                return describeColumn(field, "node", values.length, (at) => column.at(at));
            });
            assert.strictEqual(rankFillCounters.fills - fills, 1, "reading the column fills it once");
            assert.deepEqual(pending, filled);
            assert.isUndefined(pendingRankFigures(result, "node", "rank"), "filled: no longer pending");
        });
    }
});
