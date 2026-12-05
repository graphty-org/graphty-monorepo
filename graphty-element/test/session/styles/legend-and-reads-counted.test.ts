/**
 * What a style change, a run and a legend read cost, counted (issue #10227): the legend is built
 * once while nothing it prints moves, one read of the stack asks the store for its snapshot a
 * fixed number of times however large the graph, a run's value is read from its column without
 * a record per element, an edge's attribute is read without a copy of its record, and a run
 * publishes its progress at most once a frame. Each answer stays what it was.
 */

import { afterEach, assert, describe, it, vi } from "vitest";

import { createGraphSession } from "../../../session";
import { GraphStore } from "../../../src/data/GraphStore";
import { createRunResult } from "../../../src/session/results";
import type { RunExecutionContext, RunOutcome } from "../../../src/session/runs";
import type { ElementSession } from "../../../src/session/types";

/** How many progress steps the test's run reports, as a chunked algorithm does. */
const REPORTS = 24;
/** How many nodes the test's run scores: the graph {@link chain} built last. */
let scoredNodes = 0;

/**
 * A run that reports progress many times, then scores every node by its row.
 * @param context - The run being executed.
 * @returns The outcome.
 */
async function scored(context: RunExecutionContext): Promise<RunOutcome> {
    const nodes = scoredNodes;
    for (let at = 1; at <= REPORTS; at++) {
        await Promise.resolve();
        context.report({ completed: at, total: REPORTS });
    }

    return {
        result: createRunResult({
            runId: context.runId,
            shape: "node-metric",
            fields: [
                {
                    name: "score",
                    plainName: "Score",
                    technicalName: "score",
                    kind: "node",
                    type: "number",
                    path: `results.${context.runId}.score`,
                },
            ],
            measured: { nodes, edges: 0 },
            nodes: Array.from({ length: nodes }, (_unused, i) => ({ id: `n${String(i)}`, values: { score: i } })),
            caveats: { exact: true, direction: "as-loaded", precision: "f64", method: "test", facts: [], notes: [] },
            durationMs: 1,
        }),
    };
}

/**
 * A chain of `count` nodes, each node and edge carrying a small number `w` and a `group`.
 * @param count - How many nodes.
 * @returns The session.
 */
async function chain(count: number): Promise<ElementSession> {
    scoredNodes = count;
    const session = createGraphSession({ workingGraph: false, runs: { execute: scored } }) as ElementSession;
    const nodes = Array.from({ length: count }, (_, i) => ({ id: `n${String(i)}`, w: i % 7, group: i % 3 }));
    const edges = Array.from({ length: count - 1 }, (_, i) => ({
        source: `n${String(i)}`,
        target: `n${String(i + 1)}`,
        w: i % 5,
    }));
    await session.data.import({ type: "json", config: { data: JSON.stringify({ nodes, edges }) } });
    await session.styles.add({
        name: "selected",
        target: "node",
        selector: { match: "state", state: "selected" },
        set: { "node.opacity": 0.5 },
    });
    await session.styles.add({
        name: "groups",
        target: "node",
        selector: { match: "has", path: "data.group" },
        encode: { "node.color": { by: "data.group", scale: "ordinal" } },
    });
    await session.styles.add({
        name: "widths",
        target: "edge",
        selector: { match: "everything" },
        encode: { "edge.width": { by: "data.w", range: [1, 4] } },
    });
    await session.styles.settled();
    return session;
}

/**
 * Count the store's snapshot reads while `work` runs.
 * @param work - The work.
 * @returns How many times the store was asked for its snapshot.
 */
function snapshotReads(work: () => void): number {
    let reads = 0;
    const original = GraphStore.prototype.getSnapshot;
    const spy = vi.spyOn(GraphStore.prototype, "getSnapshot").mockImplementation(function (this: GraphStore) {
        reads++;
        return original.call(this);
    });
    try {
        work();
    } finally {
        spy.mockRestore();
    }
    return reads;
}

/**
 * The legend once a read has caught the session up, checked to be kept: the read after hands
 * back the same blocks.
 * @param session - The session.
 * @returns The legend.
 */
function kept(session: ElementSession): ReturnType<ElementSession["styles"]["legend"]> {
    // The first read after a change may catch derived state up (a visibility mask) and so move
    // what the legend is keyed on; the reads after it are answered from the kept legend.
    session.styles.legend();
    const legend = session.styles.legend();
    assert.strictEqual(session.styles.legend(), legend, "a later read hands back the kept legend");
    return legend;
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe("the legend", () => {
    it("is built once while nothing it prints moves, and again after each change that moves it", async () => {
        const session = await chain(300);
        const first = kept(session);

        // A selection moves the state layer's count, which the legend prints.
        await session.selection.apply({ nodes: ["n1", "n2"] });
        await session.styles.settled();
        const selected = kept(session);
        assert.notStrictEqual(selected, first);

        // A value's name is written in place, so it is read by content.
        const groups = session.styles.list().find((layer) => layer.name === "groups");
        assert.isDefined(groups);
        await session.data.setValueLabel("data.group", 2, "Two");
        const named = kept(session);
        assert.notStrictEqual(named, selected);
        const block = named.find((each) => each.layerId === groups?.id);
        assert.strictEqual(block?.swatches.find((swatch) => swatch.value === 2)?.name, "Two");
        assert.deepStrictEqual(session.styles.legendOf(groups?.id ?? ""), block === undefined ? [] : [block]);

        // A style edit moves it too.
        await session.styles.update(groups?.id ?? "", { enabled: false });
        await session.styles.settled();
        assert.isUndefined(session.styles.legend().find((each) => each.layerId === groups?.id));
        session.dispose();
    });

    it("reads the snapshot a fixed number of times per build, however large the graph", async () => {
        const reads: number[] = [];
        for (const count of [200, 4000]) {
            const session = await chain(count);
            session.styles.legend();
            await session.selection.apply({ nodes: ["n3"] });
            await session.styles.settled();
            // The selection moved what the legend counts: this read builds it again.
            reads.push(snapshotReads(() => session.styles.legend()));
            session.dispose();
        }
        assert.strictEqual(reads[1], reads[0], `snapshot reads per build: ${reads.join(", ")}`);
        assert.isBelow(reads[0] ?? Infinity, 50);
    });
});

describe("a run's value", () => {
    it("is read from its column, with no record built per element", async () => {
        const session = await chain(2000);
        const run = session.runs.start("pagerank", undefined, { style: false });
        await run;
        const result = session.results.get(run);
        assert.isDefined(result);
        if (result === undefined) {
            return;
        }
        let records = 0;
        const node = result.node.bind(result);
        Object.defineProperty(result, "node", {
            configurable: true,
            value: (id: Parameters<typeof node>[0]) => {
                records++;
                return node(id);
            },
        });
        const { id } = await session.styles.add({
            name: "sized",
            target: "node",
            selector: { match: "has", path: `results.${run.id}.score` },
            encode: { "node.size": { by: `results.${run.id}.score`, range: [1, 3] } },
        });
        await session.styles.settled();
        const counts = session.styles.counts(id);
        assert.strictEqual(records, 0, "records built");
        assert.strictEqual(counts.matched, 2000);
        assert.strictEqual(counts.painted["node.size"], 2000);
        session.dispose();
    });
});

describe("an edge's attribute", () => {
    it("is read without a copy of the edge's record", async () => {
        const session = await chain(2000);
        const widths = session.styles.list().find((layer) => layer.name === "widths");
        let copies = 0;
        const fromEntries = Object.fromEntries.bind(Object);
        vi.spyOn(Object, "fromEntries").mockImplementation((entries) => {
            copies++;
            return fromEntries(entries) as Record<string, unknown>;
        });
        const counts = session.styles.counts(widths?.id ?? "");
        assert.strictEqual(counts.painted["edge.width"], 1999);
        assert.isBelow(copies, 10, "record copies");
        session.dispose();
    });
});

describe("a listener asking for one progress step a frame", () => {
    it("hears each phase and the end, and no second step of a phase within a frame", async () => {
        // The clock stands still: every step falls inside one frame.
        vi.spyOn(performance, "now").mockReturnValue(1000);
        const session = await chain(200);
        const every: string[] = [];
        const framed: string[] = [];
        const progress: string[] = [];
        session.on("run:changed", (change) => every.push(change.phase));
        session.on("run:changed", (change) => framed.push(change.phase), { progress: "frame" });
        session.on("progress:changed", (change) => progress.push(change.phase), { progress: "frame" });
        const run = session.runs.start("pagerank", undefined, { style: false });
        await run;
        await session.styles.settled();
        assert.isAtLeast(every.filter((phase) => phase === "progress").length, REPORTS, every.join(","));
        // One step of each phase of the work: "running" (the 24 reports), then "done".
        assert.deepEqual(framed, ["queued", "start", "progress", "progress", "end"]);
        assert.strictEqual(framed.at(-1), "end");
        assert.deepEqual(progress, ["progress", "progress", "end"]);
        session.dispose();
    });
});
