/**
 * @file Building a run's result does no work a reader has not asked for: it reads its nodes
 * through the snapshot's id index rather than building a Map of its own, it numbers the `rank` and
 * `percentile` fields only when one is first read and without ranking the elements, it ranks every
 * element once however often a whole ranking is read, and a summary ranks only its best few. And
 * starting a run does work in proportion to the graph.
 */

import { fromEdgeArrays } from "@graphty/graph-format";
import { afterEach, assert, beforeEach, describe, it, type MockInstance, vi } from "vitest";

import { createGraphSession } from "../../../session";
import type { FieldDescriptor } from "../../../src/catalog/types";
import { createRunResult, retentionOf } from "../../../src/session/results/RunResult";
import { rankOrder } from "../../../src/session/results/statistics";
import type { Caveats } from "../../../src/session/runs/types";
import { assertScalesLinearly, visitsDuring } from "../../helpers/cost";

vi.mock("../../../src/session/results/statistics", async (actual) => {
    const real = await actual<typeof import("../../../src/session/results/statistics")>();
    return { ...real, rankOrder: vi.fn(real.rankOrder) };
});

const CAVEATS: Caveats = {
    exact: true,
    direction: "undirected",
    precision: "f64",
    method: "degree",
    facts: [],
    notes: [],
};
const COUNT = 1_000;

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
 * A degree result over a snapshot's nodes, published as columns as the degree adapter does.
 * @returns The result and the snapshot's id index.
 */
function degreeOverSnapshot(): {
    result: ReturnType<typeof createRunResult>;
    ids: ReturnType<typeof fromEdgeArrays>["ids"];
} {
    const snapshot = fromEdgeArrays({
        src: new Uint32Array(0),
        dst: new Uint32Array(0),
        nodeCount: COUNT,
        directed: false,
    });
    const published = Array.from({ length: COUNT }, (_, row) => snapshot.ids.idOf(row));
    const value = Float64Array.from(published, (_, row) => row % 7);
    const result = createRunResult({
        runId: "degree",
        shape: "node-metric",
        fields: [field("value", "integer"), field("rank", "integer"), field("percentile", "number")],
        measured: { nodes: COUNT, edges: 0 },
        nodes: { ids: published, columns: { value } },
        snapshotIds: snapshot.ids,
        caveats: CAVEATS,
        durationMs: 1,
    });

    return { result, ids: snapshot.ids };
}

describe("building a run result", () => {
    let mapSets: MockInstance<Map<unknown, unknown>["set"]>;

    beforeEach(() => {
        vi.mocked(rankOrder).mockClear();
        mapSets = vi.spyOn(Map.prototype, "set");
    });

    afterEach(() => {
        mapSets.mockRestore();
    });

    it("reads through the snapshot's id index and builds no Map of ids", () => {
        const { result, ids } = degreeOverSnapshot();

        // A handful of bookkeeping entries (the columns by name), never one per node.
        assert.isBelow(mapSets.mock.calls.length, 20);
        assert.strictEqual(retentionOf(result).indexes[0].index, ids);
        assert.strictEqual(result.node(ids.idOf(3))?.value, 3);
    });

    it("sorts nothing until a rank is read, and sorts once however often ranks are read", () => {
        const { result, ids } = degreeOverSnapshot();
        assert.strictEqual(vi.mocked(rankOrder).mock.calls.length, 0, "built");

        // The value and the range need no ranking; neither does a record whose rank is not read.
        const record = result.node(ids.idOf(6));
        assert.strictEqual(record?.value, 6);
        assert.strictEqual(result.graph.max, 6);
        assert.strictEqual(result.column("value").max, 6);
        assert.strictEqual(vi.mocked(rankOrder).mock.calls.length, 0, "values read");

        assert.strictEqual(record?.rank, 1);
        assert.strictEqual(vi.mocked(rankOrder).mock.calls.length, 0, "ranks numbered without a ranking");

        assert.deepStrictEqual(Object.keys(result.node(ids.idOf(0)) ?? {}), ["value", "rank", "percentile"]);
        result.top("value", 10);
        assert.strictEqual(vi.mocked(rankOrder).mock.calls.length, 1, "a top ranks every element");
        result.ranking("value", 5);
        result.summary();
        result.column("rank");
        result.ranking("value");
        assert.strictEqual(vi.mocked(rankOrder).mock.calls.length, 1, "every later read");
    });

    it("ranks only the best few for a summary, and numbers the rank column without ranking", () => {
        const { result, ids } = degreeOverSnapshot();
        const summary = result.summary();
        assert.strictEqual(result.column("rank").min, 1);
        const rankedFor = vi.mocked(rankOrder).mock.calls.map(([length]) => length);
        // Before the fix the summary's top ten ranked all 1,000 elements.
        assert.deepStrictEqual(rankedFor, [], "no element ranked by comparison");

        const whole = degreeOverSnapshot().result.ranking("value");
        assert.deepStrictEqual(
            summary.top.map(({ id, value, rank, percentile }) => ({ id, value, rank, percentile })),
            whole
                .slice(0, summary.top.length)
                .map(({ id, value, rank, percentile }) => ({ id, value, rank, percentile })),
            "the same top as the whole ranking, ties in the same order",
        );
        for (const entry of whole) {
            assert.strictEqual(result.node(entry.id)?.rank, entry.rank);
            assert.strictEqual(result.node(entry.id)?.percentile, entry.percentile);
        }
        assert.strictEqual(result.node(ids.idOf(6))?.rank, 1);
    });

    it("numbers the rank and percentile columns of a fully measured run with no walk of an element list", async () => {
        const { result, ids } = degreeOverSnapshot();
        let rank: unknown;
        const visits = await visitsDuring(() => {
            rank = result.node(ids.idOf(6))?.rank;
        });
        assert.strictEqual(rank, 1);
        // Before the fix each column was built a slot per element, filled, then checked element by
        // element and copied to be sealed: about 4,000 elements walked over 1,000 nodes (issue #11868).
        assert.isBelow(visits, 50, `elements walked to number the ranks of ${String(COUNT)} nodes`);
    });
});

describe("starting a run", () => {
    it("RunsApi.start: no more than linear in the graph", async () => {
        await assertScalesLinearly(
            async (size) => {
                // The executor publishes a degree-shaped column at once, so the work counted is
                // RunsApi.start's own: admitting, publishing and recording the run.
                let published: string[] = [];
                const session = createGraphSession({
                    runs: {
                        execute: (context) =>
                            Promise.resolve({
                                result: createRunResult({
                                    runId: context.runId,
                                    shape: "node-metric",
                                    fields: [{ ...field("value", "integer"), path: `results.${context.runId}.value` }],
                                    measured: { nodes: size, edges: size },
                                    nodes: published.map((id, at) => ({ id, values: { value: at % 7 } })),
                                    caveats: CAVEATS,
                                    durationMs: 1,
                                }),
                            }),
                    },
                });
                await session.data.generate("cycle", { n: size });
                published = session.data.nodes().map((node) => String(node.id));
                const visits = await visitsDuring(() => session.runs.start("degree", undefined, { style: false }));
                assert.strictEqual(session.runs.list().length, 1);
                session.dispose();
                return visits;
            },
            { sizes: [200, 800], growth: "linear", counter: "elements visited by RunsApi.start" },
        );
    });
});
