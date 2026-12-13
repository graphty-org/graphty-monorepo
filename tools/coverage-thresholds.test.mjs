// tools/coverage-thresholds.mjs: a sharded package is judged on the union of its shards, not on any one shard.
//
//   node --test tools/coverage-thresholds.test.mjs
import assert from "node:assert/strict";
import { it } from "node:test";

import { shortfalls, unionTotals } from "./coverage-thresholds.mjs";

const shard = (da, fnda, brda) =>
    ["SF:src/a.ts", ...da.map((h, i) => `DA:${i + 1},${h}`), ...fnda.map((h, i) => `FNDA:${h},f${i}`)]
        .concat(
            brda.map((h, i) => `BRDA:1,0,${i},${h}`),
            "end_of_record",
        )
        .join("\n");

it("counts a line, function or branch hit by any shard as hit", () => {
    const totals = unionTotals([shard([1, 0], [1, 0], [1, "-"]), shard([0, 2], [0, 0], [0, 3])]);
    assert.deepEqual(totals.lines, [2, 2]);
    assert.deepEqual(totals.statements, [2, 2]);
    assert.deepEqual(totals.functions, [1, 2]);
    assert.deepEqual(totals.branches, [2, 2]);
});

it("names each measure under its threshold", () => {
    const totals = unionTotals([shard([1, 0], [1, 0], [1, 0])]);
    assert.deepEqual(shortfalls(totals, { lines: 50, functions: 90, branches: 50 }), [
        "functions 50.00% (1/2) is under 90%",
    ]);
});
