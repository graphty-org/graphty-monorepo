/**
 * @file Reading one field of one element from a run result answers what the element's record
 * answers, and builds no record: a style layer reads one field per element, and building a record
 * per read cost about 300 ms over 10,000 nodes (issue #10597).
 */

import { fromEdgeArrays } from "@graphty/graph-format";
import { assert, describe, it, vi } from "vitest";

import type { FieldDescriptor } from "../../../src/catalog/types";
import { createRunResult, resultFieldOf } from "../../../src/session/results/RunResult";

const COUNT = 50;

/**
 * A per-node field descriptor.
 * @param name - The field.
 * @param type - Its type.
 * @returns The descriptor.
 */
function field(name: string, type: FieldDescriptor["type"]): FieldDescriptor {
    return { name, plainName: name, technicalName: name, kind: "node", type, path: `results.degree.${name}` };
}

/**
 * A degree result over integer node ids, every third node unmeasured, its ranks still pending.
 * @returns The result and the published ids.
 */
function degree(): { result: ReturnType<typeof createRunResult>; ids: number[] } {
    const snapshot = fromEdgeArrays({
        src: new Uint32Array(0),
        dst: new Uint32Array(0),
        nodeCount: COUNT,
        directed: false,
    });
    const ids = Array.from({ length: COUNT }, (_, row) => snapshot.ids.idOf(row) as number);
    const value = Float64Array.from(ids, (_, row) => (row % 3 === 0 ? Number.NaN : row % 7));
    const result = createRunResult({
        runId: "degree",
        shape: "node-metric",
        fields: [field("value", "integer"), field("rank", "integer"), field("percentile", "number")],
        measured: { nodes: COUNT, edges: 0 },
        nodes: { ids, columns: { value } },
        snapshotIds: snapshot.ids,
        caveats: { exact: true, direction: "undirected", precision: "f64", method: "degree", facts: [], notes: [] },
        durationMs: 1,
    });
    return { result, ids };
}

describe("one field of one element", () => {
    it("answers what the element's record answers, for every field and every element", () => {
        const { result, ids } = degree();
        for (const id of [...ids, 999]) {
            for (const name of ["value", "rank", "percentile", "absent", "toString"]) {
                const record = result.node(id);
                const expected = record && Object.hasOwn(record, name) ? record[name] : undefined;
                assert.deepStrictEqual(resultFieldOf(result, "node", id, name), expected, `${id} ${name}`);
            }
        }
    });

    it("finds an integer id by its other spelling, as node() does", () => {
        const { result, ids } = degree();
        assert.strictEqual(resultFieldOf(result, "node", String(ids[4]), "value"), result.node(ids[4])?.value);
    });

    it("builds no record", () => {
        const { result, ids } = degree();
        const freeze = vi.spyOn(Object, "freeze");
        try {
            for (const id of ids) {
                resultFieldOf(result, "node", id, "rank");
            }
            assert.strictEqual(freeze.mock.calls.length, 0);
        } finally {
            freeze.mockRestore();
        }
    });
});
