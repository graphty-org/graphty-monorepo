/**
 * @file A PageRank run landing in the graphty app at 100,000 nodes walks every node several times:
 * the result's ranking, the style stack's reads of the new layer, its counts and the legend. Each
 * walk paid per element for work that does not depend on the element (issue #11868): the ranking
 * printed every node's id to break ties that were not there, and every read of a run's value
 * looked the run up again, twice. Counted, never timed.
 */

import { assert, it } from "vitest";

import { createGraphSession } from "../../../session";
import { detachedRunContext } from "../../../src/algorithms/metrics/context";
import type { MetricMeasurement } from "../../../src/algorithms/metrics/types";
import { PageRankAlgorithm } from "../../../src/algorithms/PageRankAlgorithm";
import type { NodeId } from "../../../src/catalog/types";
import { createRunResult } from "../../../src/session/results";
import { rankOrder } from "../../../src/session/results/statistics";
import { ManagedRun, type RunExecutionContext, type RunOutcome } from "../../../src/session/runs";
import { columnSorts } from "../../../src/session/styles/encoding";
import {
    agreementCounters,
    countCounters,
    countGrouping,
    ownFactWalks,
    rowMaskCounters,
} from "../../../src/session/styles/explain";
import type { Layer } from "../../../src/session/styles/Layer";
import { createSessionGraph } from "../../helpers/session-graph";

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

/**
 * A session over a path of NODES nodes with a scored PageRank run landed and its layer painted.
 * @returns The session and the run's layer.
 */
async function landedRun(): Promise<{ session: ReturnType<typeof createGraphSession>; layer: Layer }> {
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
    return { session, layer };
}

it("reads a run's value for every node without looking the run's status up per node", async () => {
    const { session, layer } = await landedRun();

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

it("looks a run's result up once per walk of every node, not once per node", async () => {
    const { session, layer } = await landedRun();

    const real = ManagedRun.prototype.resultUnlessRemoved;
    let lookups = 0;
    ManagedRun.prototype.resultUnlessRemoved = function (this: ManagedRun) {
        lookups++;
        return real.call(this) as unknown;
    };
    try {
        // A fresh walk of every node through the run's layer: its selector and its binding read
        // the run's value of each node.
        const counts = session.styles.counts(layer.id, { scope: "graph" });
        assert.isAbove(counts.matched, 0);
    } finally {
        ManagedRun.prototype.resultUnlessRemoved = real;
    }

    // Before the fix every value read looked the run up again: 8,001 lookups for 2,000 nodes.
    assert.isBelow(lookups, 50, `run lookups during a walk of ${String(NODES)} nodes: ${String(lookups)}`);
    session.dispose();
});

it("reads each node's run value about twice across the legend, the counts and the row's agreements", async () => {
    const { session, layer } = await landedRun();
    const result = session.runs.list()[0]?.result;
    assert.isDefined(result);
    const proto = Object.getPrototypeOf(result) as { fieldAt: (...args: unknown[]) => unknown };
    const real = proto.fieldAt;
    let reads = 0;
    proto.fieldAt = function (this: unknown, ...args: unknown[]) {
        reads++;
        return real.apply(this, args);
    };
    try {
        // What the graphty app reads of one moment after the run lands: the legend (the counts of
        // the run's layer and of the base layer beneath it), and the Style panel's two
        // agreements over the run's row.
        assert.isNotEmpty(session.styles.legend());
        session.styles.agreement("graph", undefined, { over: layer.id, compare: "layer" });
        session.styles.agreement("graph", "node.color", { below: layer.id, over: layer.id });
        for (const each of session.styles.list()) {
            session.styles.counts(each.id);
        }
    } finally {
        proto.fieldAt = real;
    }

    // Once to test the layer's "has a value" selector and once for the value it paints. Before
    // the fix every reading tested the selector again and painted every node again only to learn
    // whether it paints: 14,000 reads for 2,000 nodes.
    assert.isAtMost(reads, 2 * NODES + 50, `run value reads over ${String(NODES)} nodes: ${String(reads)}`);
    session.dispose();
});

/** PageRank's measurement, reached as a run reaches it. */
class MeasuredPageRank extends PageRankAlgorithm {
    /**
     * Measure every node of the graph.
     * @param nodeIds - The nodes.
     * @returns What the run publishes.
     */
    measureAll(nodeIds: readonly NodeId[]): Promise<MetricMeasurement> {
        return this.measure(detachedRunContext("run-1"), nodeIds);
    }
}

it("publishes PageRank's ranks as a column, with no object per node", async () => {
    const graph = await createSessionGraph({
        nodes: Array.from({ length: NODES }, (_unused, i) => ({ id: `n${String(i)}` })),
        edges: Array.from({ length: NODES - 1 }, (_unused, i) => ({
            srcId: `n${String(i)}`,
            dstId: `n${String(i + 1)}`,
        })),
    });
    const ids = Array.from({ length: NODES }, (_unused, i) => `n${String(i)}`);
    const { nodes } = await new MeasuredPageRank(graph).measureAll(ids);

    // Before the fix each node was published as an object of its own (2,000 of them), which the
    // result read back into a column.
    const objects = "columns" in nodes ? 0 : nodes.length;
    assert.strictEqual(objects, 0, "objects published, one per node");
    if ("columns" in nodes) {
        assert.deepEqual(nodes.ids, ids);
        const ranks = nodes.columns.value;
        assert.isDefined(ranks);
        assert.lengthOf(ranks, NODES);
        const sum = ranks.reduce((total, rank) => total + rank, 0);
        assert.closeTo(sum, 1, 1e-6, "the ranks sum to one");
    }
});

it("reads the agreement over a run's row without copying the shown elements or walking an edge", async () => {
    const { session, layer } = await landedRun();
    const row = layer.row ?? layer.id;

    // Every element a typed index list hands out, counted: the shown nodes and edges are such lists.
    const typed = Object.getPrototypeOf(Uint32Array.prototype) as { [Symbol.iterator]: () => Iterator<number> };
    const real = Object.getOwnPropertyDescriptor(typed, Symbol.iterator);
    assert.isDefined(real);
    const values = real.value as (this: unknown) => Iterator<number>;
    let stepped = 0;
    Object.defineProperty(typed, Symbol.iterator, {
        ...real,
        value(this: unknown): Iterator<number> {
            const inner = values.call(this);
            return {
                next: (): IteratorResult<number> => {
                    stepped++;
                    return inner.next();
                },
            };
        },
    });
    let readOver: string | undefined;
    try {
        ({ readOver } = session.styles.agreement("graph", undefined, { over: row, compare: "layer" }));
    } finally {
        Object.defineProperty(typed, Symbol.iterator, real);
    }

    assert.strictEqual(readOver, "row", "read over the row's own nodes");
    // Before the fix every shown node and every shown edge was copied for a row of node layers
    // (about 4,000 steps over 2,000 nodes), and the nodes were then walked again.
    assert.isAtMost(stepped, NODES + 50, `typed list steps over ${String(NODES)} nodes: ${String(stepped)}`);
    session.dispose();
});

/**
 * A run that scores every second node, so its `has` layer selects half of them.
 * @param context - The run being executed.
 * @returns The outcome.
 */
function scoredEven(context: RunExecutionContext): Promise<RunOutcome> {
    const scored = Array.from({ length: NODES / 2 }, (_unused, i) => ({
        id: `n${String(2 * i)}`,
        values: { value: i },
    }));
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
            measured: { nodes: NODES / 2, edges: 0 },
            nodes: scored,
            caveats: { exact: true, direction: "as-loaded", precision: "f64", method: "test", facts: [], notes: [] },
            durationMs: 1,
        }),
    });
}

/**
 * A session with a run over every second node landed, and the legend read before it as the app reads it.
 * @returns The session and the run's layer.
 */
async function landedEvenRun(): Promise<{ session: ReturnType<typeof createGraphSession>; layer: Layer }> {
    const session = createGraphSession({ runs: { execute: scoredEven } });
    await session.config.set({ startingRows: true });
    const nodes = Array.from({ length: NODES }, (_unused, i) => ({ id: `n${String(i)}` }));
    await session.data.import({ type: "json", config: { data: JSON.stringify({ nodes, edges: [] }) } });
    session.styles.legend();
    await session.runs.start("pagerank");
    await session.styles.settled();
    const layer = session.styles.list().find((each) => each.source.by === "run");
    assert.isDefined(layer);
    return { session, layer };
}

it("counts a run's layer for the legend without testing its selector or reading its own values on each node", async () => {
    const { session, layer } = await landedEvenRun();

    const { selectorTests: tests } = agreementCounters;
    const { walks } = ownFactWalks;
    assert.isNotEmpty(session.styles.legend());
    const counts = session.styles.counts(layer.id);
    const selectorTests = agreementCounters.selectorTests - tests;
    // Before the fix the legend's count tested the run layer's `has` selector on every node
    // (2,000 tests), and read and painted each matched node's value again for facts it never shows.
    assert.isBelow(selectorTests, NODES / 2, `selector tests for the legend: ${String(selectorTests)}`);
    assert.strictEqual(ownFactWalks.walks - walks, 0, "the legend read no element's own facts");

    // Read as a panel reads them: worked out once, on the first read, and equal to a per-element walk.
    const read = { noValue: counts.noValue, outsideScale: counts.outsideScale, adjusted: counts.adjusted };
    assert.strictEqual(counts.noValue, read.noValue);
    assert.strictEqual(ownFactWalks.walks - walks, 1, "own facts walked once, when first read");

    const oracle = await landedEvenRun();
    countGrouping.enabled = false;
    let walked;
    try {
        walked = oracle.session.styles.counts(oracle.layer.id);
    } finally {
        countGrouping.enabled = true;
    }
    assert.strictEqual(counts.matched, NODES / 2, "the layer selects the scored nodes");
    assert.deepEqual(
        { ...counts, revision: undefined },
        { ...walked, revision: undefined },
        "the counts the legend read equal a walk of every node",
    );
    session.dispose();
    oracle.session.dispose();
});

it("reads beneath and over a run's row through the rows its column lists, testing no node", async () => {
    const { session, layer } = await landedEvenRun();
    const row = layer.row ?? layer.id;

    const { selectorTests: tests } = agreementCounters;
    const beneath = session.styles.agreement("graph", undefined, { below: row, over: row });
    const selectorTests = agreementCounters.selectorTests - tests;
    // Before the fix the row's elements were found by testing its `has` selector on every node (2,000).
    assert.strictEqual(selectorTests, 0, `selector tests for the row's elements: ${String(selectorTests)}`);
    assert.strictEqual(beneath.elements?.nodes, NODES / 2, "read over the scored nodes, and only those");
    assert.strictEqual(beneath.readOver, "row");
    session.dispose();
});

it("prepares a run layer's color over its column without sorting the column", async () => {
    const { sorts } = columnSorts;
    const { session, layer } = await landedRun();
    assert.isAbove(session.styles.counts(layer.id).matched, 0);
    assert.isNotEmpty(session.styles.legend());
    // Before the fix preparing the layer's linear color sorted the run's column once per
    // preparation, only to read its lowest and highest value.
    assert.strictEqual(columnSorts.sorts - sorts, 0, "column sorts");

    // A clamp at percentiles reads the sorted column: sorted once, when it is first read.
    const clamped = await session.styles.add({
        name: "Clamped",
        target: "node",
        selector: { match: "everything" },
        encode: {
            "node.size": {
                by: layer.selector.match === "has" ? layer.selector.path : "",
                scale: "linear",
                clamp: [5, 95],
            },
        },
    });
    await session.styles.settled();
    assert.isAbove(columnSorts.sorts - sorts, 0, "a clamped binding sorts its column");
    assert.isDefined(session.styles.get(clamped.id));
    session.dispose();
});

it("groups a count's elements by look with a lookup per run of one look, not per element", async () => {
    const { session, layer } = await landedRun();
    const base = session.styles.list().filter((each) => each.selector.match === "everything" && each.target === "node");
    assert.isNotEmpty(base);

    const { groupLookups } = agreementCounters;
    for (const each of [...base, layer]) {
        session.styles.counts(each.id);
    }
    const lookups = agreementCounters.groupLookups - groupLookups;
    // Every node of the path draws one look: before the fix each node was looked up in its group,
    // 2,000 lookups a count.
    assert.isBelow(lookups, 50, `group lookups over ${String(NODES)} nodes: ${String(lookups)}`);
    session.dispose();
});

it("counts the base layer under a run's layer with no copy of the nodes, reading the run's rows from the mask its own count kept", async () => {
    const { session, layer } = await landedRun();
    const base = session.styles.list().find((each) => each.selector.match === "everything" && each.target === "node");
    assert.isDefined(base);

    // As the graphty app reads them after the run: the legend counts the run's layer, then the
    // style tree counts every row, the base layer among them.
    assert.isNotEmpty(session.styles.legend());
    session.styles.counts(layer.id);
    const { listed } = countCounters;
    const { made } = rowMaskCounters;
    const counts = session.styles.counts(base.id);
    // Before the fix the base layer's count copied every node into a list twice (4,000 for 2,000
    // nodes) and placed each node again to find the run's rows among them.
    assert.strictEqual(countCounters.listed - listed, 0, "nodes copied for the base layer's count");
    // The run's rows were masked once already, for its own layer's count.
    assert.strictEqual(rowMaskCounters.made - made, 0, "masks made for the base layer's count");
    assert.strictEqual(counts.matched, NODES);

    const oracle = await landedRun();
    const oracleBase = oracle.session.styles.get(base.id);
    assert.isDefined(oracleBase);
    countGrouping.enabled = false;
    let walked;
    try {
        walked = oracle.session.styles.counts(base.id);
    } finally {
        countGrouping.enabled = true;
    }
    assert.deepEqual(
        { ...counts, revision: undefined },
        { ...walked, revision: undefined },
        "the base layer's counts equal a walk of every node",
    );
    session.dispose();
    oracle.session.dispose();
});
