/**
 * @file A layer's counts and the legend's drawn counts are kept across changes that cannot move
 * them (issue #10296): a layout switch, an edit of a color or a size, and a selection change for a
 * layer that reads the time window. The graphty app reads every layer's counts on each of these,
 * and each read walked the whole graph again.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession, type GraphSession } from "../../../session";
import type { LayerSpec } from "../../../src/catalog/types";
import { createRunResult } from "../../../src/session/results";
import type { RunExecutionContext, RunOutcome } from "../../../src/session/runs";
import { agreementCounters, countCounters, type StyleCounts } from "../../../src/session/styles/explain";
import { drawnCounters } from "../../../src/session/styles/StylesApi";

const NODES = 2000;
/** How many nodes the run scores: the graph {@link chain} built last. */
let scoredNodes = NODES;

const KIND_ONE: LayerSpec = {
    name: "Kind one",
    target: "node",
    selector: { match: "rule", where: { kind: "categories", attribute: "data.kind", values: ["k1"] } },
    set: { "node.color": "#d55e00", "node.size": 2 },
};
const ARROWS: LayerSpec = {
    name: "Arrows",
    target: "edge",
    selector: { match: "everything" },
    set: { "edge.arrowHead": "normal", "edge.arrowHeadText": "to" },
};
const WINDOW: LayerSpec = {
    name: "Outside the window",
    target: "node",
    selector: { match: "state", state: "outsideWindow" },
    set: { "node.opacity": 0.2 },
};

/**
 * A run that scores every node of the chain by its row.
 * @param context - The run being executed.
 * @returns The outcome.
 */
function scored(context: RunExecutionContext): Promise<RunOutcome> {
    return scoredAs("score", context);
}

/**
 * A run that scores every node of the chain by its row, under a field name of the caller's.
 * @param field - The field's name: `value` is the one a PageRank run's own layer reads.
 * @param context - The run being executed.
 * @returns The outcome.
 */
function scoredAs(field: string, context: RunExecutionContext): Promise<RunOutcome> {
    return Promise.resolve({
        result: createRunResult({
            runId: context.runId,
            shape: "node-metric",
            fields: [
                {
                    name: field,
                    plainName: "Score",
                    technicalName: field,
                    kind: "node",
                    type: "number",
                    path: `results.${context.runId}.${field}`,
                },
            ],
            measured: { nodes: scoredNodes, edges: 0 },
            nodes: Array.from({ length: scoredNodes }, (_unused, i) => ({
                id: `n${String(i)}`,
                values: { [field]: i },
            })),
            caveats: { exact: true, direction: "as-loaded", precision: "f64", method: "test", facts: [], notes: [] },
            durationMs: 1,
        }),
    });
}

/**
 * A chain of nodes with a node layer, an edge layer and a time-window layer.
 * @param count - How many nodes.
 * @returns The session.
 */
async function chain(
    count = NODES,
    execute: (context: RunExecutionContext) => Promise<RunOutcome> = scored,
): Promise<GraphSession> {
    scoredNodes = count;
    const session = createGraphSession({ runs: { execute } });
    await session.config.set({ startingRows: true });
    const nodes = Array.from({ length: count }, (_unused, i) => ({ id: `n${String(i)}`, kind: `k${String(i % 4)}` }));
    const edges = Array.from({ length: count - 1 }, (_unused, i) => ({
        source: `n${String(i)}`,
        target: `n${String(i + 1)}`,
    }));
    await session.data.import({ type: "json", config: { data: JSON.stringify({ nodes, edges }) } });
    for (const spec of [KIND_ONE, ARROWS, WINDOW]) {
        await session.styles.add(spec);
    }
    await session.styles.settled();
    // A pass after the layers are added prepares the ones that matched nothing yet.
    const kind = session.styles.list().find((layer) => layer.name === KIND_ONE.name)?.id;
    assert.isDefined(kind);
    await session.styles.update(kind, { set: KIND_ONE.set });
    await session.styles.settled();
    return session;
}

/**
 * Every layer's counts and the legend, as a panel reads them.
 * @param session - The session.
 * @returns The counts by layer name, without the revision they carry.
 */
function readAll(session: GraphSession): Record<string, Omit<StyleCounts, "revision">> {
    session.styles.legend();
    return Object.fromEntries(
        session.styles.list().map((layer) => {
            const { revision: _revision, ...counts } = session.styles.counts(layer.id);
            return [layer.name, counts];
        }),
    );
}

/**
 * The walks a step costs the readers.
 * @param session - The session.
 * @param step - The change.
 * @returns The walks of the stack over an element and of the drawn elements through a selector.
 */
async function walksOf(session: GraphSession, step: () => PromiseLike<unknown>): Promise<number> {
    // The first reads of a new session settle what it reads lazily.
    readAll(session);
    readAll(session);
    const before = countCounters.walks + drawnCounters.walks;
    await step();
    await session.styles.settled();
    readAll(session);
    readAll(session);
    return countCounters.walks + drawnCounters.walks - before;
}

/**
 * The id of a layer by its name.
 * @param session - The session.
 * @param name - The name.
 * @returns The id.
 */
function idOf(session: GraphSession, name: string): string {
    const id = session.styles.list().find((layer) => layer.name === name)?.id;
    assert.isDefined(id);
    return id;
}

describe("styles.counts keeps what a change cannot move", () => {
    it("walks nothing for a switch between two flat layouts", async () => {
        const session = await chain();
        await session.layout.set("circular");
        await session.styles.settled();
        assert.strictEqual(await walksOf(session, () => session.layout.set("grid")), 0);
        session.dispose();
    });

    it("walks nothing for a color edit or a size edit", async () => {
        const session = await chain();
        const id = idOf(session, "Kind one");
        const edit = (set: LayerSpec["set"]) => () => session.styles.update(id, { set });
        assert.strictEqual(await walksOf(session, edit({ "node.color": "#0072b2", "node.size": 2 })), 0, "color");
        assert.strictEqual(await walksOf(session, edit({ "node.color": "#0072b2", "node.size": 3 })), 0, "size");
        session.dispose();
    });

    it("walks nothing for a selection change on a layer that reads the time window", async () => {
        const session = await chain();
        const id = idOf(session, "Outside the window");
        session.styles.counts(id);
        const before = countCounters.walks + drawnCounters.walks;
        await session.selection.apply({ ids: ["n1"] });
        session.styles.counts(id);
        await session.selection.apply({ ids: [] });
        session.styles.counts(id);
        assert.strictEqual(countCounters.walks + drawnCounters.walks - before, 0);
        session.dispose();
    });

    it("answers what a fresh session answers after each kept change", async () => {
        const session = await chain();
        readAll(session);
        await session.layout.set("grid");
        await session.styles.update(idOf(session, "Kind one"), {
            set: { "node.color": "#0072b2", "node.size": 3 },
        });
        await session.styles.settled();
        const kept = readAll(session);

        const fresh = createGraphSession();
        await fresh.config.set({ startingRows: true });
        const nodes = Array.from({ length: NODES }, (_unused, i) => ({
            id: `n${String(i)}`,
            kind: `k${String(i % 4)}`,
        }));
        const edges = Array.from({ length: NODES - 1 }, (_unused, i) => ({
            source: `n${String(i)}`,
            target: `n${String(i + 1)}`,
        }));
        await fresh.data.import({ type: "json", config: { data: JSON.stringify({ nodes, edges }) } });
        await fresh.layout.set("grid");
        for (const spec of [{ ...KIND_ONE, set: { "node.color": "#0072b2", "node.size": 3 } }, ARROWS, WINDOW]) {
            await fresh.styles.add(spec);
        }
        await fresh.styles.settled();
        assert.deepEqual(kept, readAll(fresh));
        session.dispose();
        fresh.dispose();
    });

    it("walks only the layers that paint labels when a label is added to one (issue #11639)", async () => {
        // The graphty app reads every layer's counts as the click that turns a label on redraws its
        // panels: on 10,000 nodes that recount of every other layer was most of the click.
        const label = async (session: GraphSession): Promise<void> => {
            await session.styles.update(idOf(session, "Kind one"), {
                set: KIND_ONE.set,
                encode: { "node.label": { by: "data.kind" } },
            });
            await session.styles.settled();
        };
        // Every layer but those that write a label, whose counts the new label covers.
        const others = (session: GraphSession): Record<string, Omit<StyleCounts, "revision">> =>
            Object.fromEntries(
                session.styles
                    .list()
                    .filter(
                        (layer) =>
                            layer.set?.["node.label"] === undefined && layer.encode?.["node.label"] === undefined,
                    )
                    .map((layer) => {
                        const { revision: _revision, ...counts } = session.styles.counts(layer.id);
                        return [layer.name, counts];
                    }),
            );
        const session = await chain();
        others(session);
        const before = countCounters.walks + drawnCounters.walks;
        await label(session);
        const kept = others(session);
        assert.strictEqual(countCounters.walks + drawnCounters.walks - before, 0, "no layer without a label walked");
        const labeled = session.styles.counts(idOf(session, "Kind one")).painted["node.label"];
        assert.strictEqual(labeled, NODES / 4, "the labeled layer is counted again");

        const fresh = await chain();
        await label(fresh);
        assert.deepEqual(kept, others(fresh), "what a session that counted after the label answers");
        session.dispose();
        fresh.dispose();
    });

    it("walks nothing while a run computes: its start moves no value a count reads (issue #11593)", async () => {
        const session = await chain();
        readAll(session);
        readAll(session);
        // The graphty app redraws its layer list as a run starts, reading every layer's counts; on
        // 100,000 nodes that walk held the frame that would draw the run's result.
        const atStart: number[] = [];
        const stop = session.on("run:changed", ({ phase }) => {
            if (phase === "start") {
                const before = countCounters.walks + drawnCounters.walks;
                readAll(session);
                atStart.push(countCounters.walks + drawnCounters.walks - before);
            }
        });
        await session.runs.start("degree", undefined, { style: false });
        stop();
        assert.deepEqual(atStart, [0]);
        session.dispose();
    });

    it("counts again after an edit of a value a count reads", async () => {
        const session = await chain();
        const id = idOf(session, "Arrows");
        const captions = (): number =>
            session.styles.counts(id).undrawn.filter((fact) => fact.code === "caption.noArrow").length;
        assert.strictEqual(captions(), 0);
        await session.styles.update(id, { set: { "edge.arrowHead": "none", "edge.arrowHeadText": "to" } });
        await session.styles.settled();
        assert.strictEqual(captions(), 1, "a caption on an end with no arrow is counted");
        session.dispose();
    });

    it("counts again after a set's members change, for a layer that names the set", async () => {
        const session = await chain();
        const set = session.sets.create({ kind: "fixed", nodes: ["n0", "n1"], reading: "listed" });
        const layer = await session.styles.add({
            name: "In the set",
            target: "node",
            selector: { match: "member", of: { set } },
            set: { "node.color": "#cc79a7" },
        });
        await session.styles.settled();
        const drawn = (): number | undefined => session.styles.counts(layer.id).visible?.matched;
        const legend = (): number | undefined =>
            session.styles.legend().find((block) => block.layerId === layer.id)?.scope?.count;
        assert.strictEqual(drawn(), 2);
        assert.strictEqual(legend(), 2);
        session.sets.redefine(set, { kind: "fixed", nodes: ["n0", "n1", "n2", "n3", "n4"], reading: "listed" });
        await session.styles.settled();
        assert.strictEqual(session.styles.counts(layer.id).matched, 5);
        assert.strictEqual(drawn(), 5, "the drawn count follows the set");
        assert.strictEqual(legend(), 5, "and so does the legend");
        session.dispose();
    });

    it("counts the drawn elements again when the time window's layer turns from hiding to ghosting", async () => {
        /**
         * A timed chain with a window over its first half, its outside layer in one look.
         * @param look - The outside layer's look.
         * @returns The session.
         */
        const windowed = async (look: "hidden" | "ghost"): Promise<GraphSession> => {
            const session = createGraphSession();
            await session.config.set({ startingRows: true, timelineHiddenLook: look });
            const nodes = Array.from({ length: 8 }, (_unused, i) => ({ id: `n${String(i)}`, t: i }));
            await session.data.import({ type: "json", config: { data: JSON.stringify({ nodes, edges: [] }) } });
            await session.time.setField({ nodes: { start: "t" } });
            await session.time.window({ from: 0, to: 3 });
            await session.styles.settled();
            return session;
        };
        const outside = (session: GraphSession): ReturnType<GraphSession["styles"]["list"]>[number] => {
            const layer = session.styles
                .list()
                .find(
                    (each) =>
                        each.target === "node" &&
                        each.selector.match === "state" &&
                        each.selector.state === "outsideWindow",
                );
            assert.isDefined(layer);
            return layer;
        };
        const drawn = (session: GraphSession): readonly unknown[] =>
            session.styles.list().map((layer) => session.styles.counts(layer.id).visible);

        const session = await windowed("hidden");
        const ghosted = await windowed("ghost");
        drawn(session);
        session.styles.legend();
        const layer = outside(session);
        await session.styles.update(layer.id, { set: outside(ghosted).set });
        await session.styles.settled();
        // What is drawn reads whether the window's layer hides: the drawn counts are read again.
        const before = drawnCounters.walks;
        assert.deepEqual(drawn(session), drawn(ghosted), "the drawn counts follow the look");
        assert.isAbove(drawnCounters.walks, before, "read again, not kept from the hiding look");
        session.dispose();
        ghosted.dispose();
    });

    it("still moves the revision a count carries on every style change", async () => {
        const session = await chain();
        const id = idOf(session, "Kind one");
        const before = session.styles.counts(id).revision;
        await session.styles.update(id, { set: { "node.color": "#0072b2", "node.size": 2 } });
        await session.styles.settled();
        assert.notStrictEqual(session.styles.counts(id).revision, before);
        session.dispose();
    });
});

/**
 * What the Style panel reads: every layer's counts, the legend, and the agreement beneath the
 * edited row.
 * @param session - The session.
 * @returns The counts by layer name, without the revision they carry, and the agreement.
 */
function readPanel(session: GraphSession): { counts: ReturnType<typeof readAll>; beneath: unknown } {
    const row = idOf(session, KIND_ONE.name);
    return {
        counts: readAll(session),
        beneath: session.styles.agreement("graph", undefined, { below: row, over: row }),
    };
}

/**
 * The work the counts and the agreements have done so far.
 * @returns The walks of the stack over one element (or one look), and the selector tests: a
 *     count's own selector on each element, and the stack's selectors on each element a walk reads.
 */
function work(): { walks: number; tests: number } {
    return {
        walks: countCounters.walks + drawnCounters.walks + agreementCounters.walks,
        tests: countCounters.ownTests + agreementCounters.selectorTests,
    };
}

/**
 * The work reading everything costs after a step.
 * @param session - The session.
 * @param step - The change.
 * @returns The counts' work and the agreement's.
 */
async function workOf(
    session: GraphSession,
    step: () => PromiseLike<unknown>,
): Promise<{ walks: number; tests: number }> {
    readPanel(session);
    readPanel(session);
    const before = work();
    await step();
    await session.styles.settled();
    readPanel(session);
    readPanel(session);
    const after = work();
    return { walks: after.walks - before.walks, tests: after.tests - before.tests };
}

describe("a run's layer keeps what it cannot move (issue #11696)", () => {
    for (const count of [1000, 4000]) {
        it(`walks nothing for a result no layer reads, at ${String(count)} nodes`, async () => {
            const session = await chain(count);
            const done = await workOf(session, () => session.runs.start("pagerank", undefined, { style: false }));
            assert.deepEqual(done, { walks: 0, tests: 0 });
            session.dispose();
        });

        it(`recounts only the layers the added layer can cover, at ${String(count)} nodes`, async () => {
            const session = await chain(count);
            const run = session.runs.start("pagerank", undefined, { style: false });
            await run;
            readPanel(session);
            const sized = (): ReturnType<GraphSession["styles"]["add"]> =>
                session.styles.add({
                    name: "Sized",
                    target: "node",
                    selector: { match: "has", path: `results.${run.id}.score` },
                    encode: { "node.size": { by: `results.${run.id}.score`, range: [1, 3] } },
                });
            // The layers that paint no node size: their counts are kept, and so is the agreement
            // beneath a row under the new layer.
            const others = (session_: GraphSession): Record<string, unknown> =>
                Object.fromEntries(
                    // every layer of the name: a row of both kinds (the default look) is two layers with one name
                    Object.entries(readPanel(session_).counts).filter(([name]) =>
                        session_.styles
                            .list()
                            .filter((each) => each.name === name)
                            .every(
                                (layer) =>
                                    layer.set?.["node.size"] === undefined && layer.encode?.["node.size"] === undefined,
                            ),
                    ),
                );
            const before = others(session);
            const { beneath } = readPanel(session);
            const mark = { ...work(), agreement: agreementCounters.walks };
            await sized();
            await session.styles.settled();
            const kept = others(session);
            assert.strictEqual(readPanel(session).beneath, beneath, "the agreement beneath the row is kept");
            const done = work();
            // Recounted: the new layer, and the layers whose counts read the size it paints, each
            // testing its selector once per node. Every other layer's count, and the agreement
            // beneath the row, walk nothing; so the walks do not grow with the graph. The few tests
            // past those are the walks of each look over the stack.
            const recounted = session.styles
                .list()
                .filter(
                    (layer) =>
                        layer.target === "node" &&
                        (layer.set?.["node.size"] ?? layer.encode?.["node.size"]) !== undefined,
                ).length;
            assert.strictEqual(
                agreementCounters.walks - mark.agreement,
                0,
                "the agreement beneath the row walks nothing",
            );
            assert.isAtMost(done.walks - mark.walks, 3 * recounted, "walks per recounted layer, not per node");
            assert.isAtMost(
                done.tests - mark.tests,
                (recounted + 1) * count + 16,
                "selector tests of the recounted layers",
            );
            assert.deepEqual(kept, before);
            session.dispose();
        });
    }

    it("answers what a session that read only after the layer answers", async () => {
        const session = await chain(1000);
        const run = session.runs.start("pagerank", undefined, { style: false });
        await run;
        readPanel(session);
        const spec = {
            name: "Sized",
            target: "node" as const,
            selector: { match: "has" as const, path: `results.${run.id}.score` },
            encode: { "node.size": { by: `results.${run.id}.score`, range: [1, 3] as [number, number] } },
        };
        await session.styles.add(spec);
        await session.styles.settled();
        const kept = readPanel(session);

        const fresh = await chain(1000);
        const again = fresh.runs.start("pagerank", undefined, { style: false });
        await again;
        await fresh.styles.add(spec);
        await fresh.styles.settled();
        assert.deepEqual(JSON.parse(JSON.stringify(kept)), JSON.parse(JSON.stringify(readPanel(fresh))));
        session.dispose();
        fresh.dispose();
    });
});

/**
 * What the graphty app's Style panel reads for a run's own layer: every layer's counts, the
 * legend, and the agreement over the layer's row and beneath it.
 * @param session - The session.
 * @param row - The run layer's row.
 */
function readRunRow(session: GraphSession, row: string): void {
    readAll(session);
    session.styles.agreement("graph", undefined, { over: row });
    session.styles.agreement("graph", undefined, { below: row, over: row });
}

describe("a run's own layer is walked once while its repaint lands (issue #11696)", () => {
    for (const count of [1000, 4000]) {
        it(`reads on every event after the first walk nothing, at ${String(count)} nodes`, async () => {
            const session = await chain(count);
            readAll(session);
            readAll(session);
            const seen: { mark?: { walks: number; tests: number } } = {};
            // As a panel listening without waiting for the frame does: a read on every event the
            // run tells, from the change that adds its layer to the run's "end" after its repaint.
            const read = (): void => {
                const layer = session.styles.list().find((each) => each.source.by === "run");
                if (layer === undefined) {
                    return;
                }
                readRunRow(session, layer.row ?? layer.id);
                seen.mark ??= work();
            };
            const stops = (["project:changed", "run:changed", "history:changed", "style:changed"] as const).map(
                (event) => session.on(event, read),
            );
            await session.runs.start("pagerank");
            await session.styles.settled();
            read();
            for (const stop of stops) {
                stop();
            }
            const { mark } = seen;
            assert.isDefined(mark, "the run added its layer");
            const done = work();
            assert.deepEqual(
                { walks: done.walks - mark.walks, tests: done.tests - mark.tests },
                { walks: 0, tests: 0 },
                "the reads after the first, as the result is told and the repaint lands, walk nothing",
            );
            session.dispose();
        });
    }
});

describe("a reading taken before a run's layer is repainted is kept (issue #11770)", () => {
    it("is not walked again when the repaint lands", async () => {
        // Scored under the field the run's own layer reads, so the layer paints what it matches.
        const session = await chain(2000, (context) => scoredAs("value", context));
        readAll(session);
        readAll(session);
        const seen: { first?: { work: { walks: number; tests: number }; ended: boolean; over: string } } = {};
        let ended = false;
        // One reading, taken on the first change that shows the run's layer: before the pass that
        // paints it, which the run's "end" waits for.
        const read = (): void => {
            const layer = session.styles.list().find((each) => each.source.by === "run");
            if (layer === undefined || seen.first !== undefined) {
                return;
            }
            const row = layer.row ?? layer.id;
            readRunRow(session, row);
            seen.first = {
                work: work(),
                ended,
                over: JSON.stringify(session.styles.agreement("graph", undefined, { over: row })),
            };
        };
        const stops = [
            ...(["project:changed", "history:changed", "style:changed"] as const).map((event) =>
                session.on(event, read),
            ),
            session.on("run:changed", (change) => {
                read();
                ended ||= change.phase === "end";
            }),
        ];
        await session.runs.start("pagerank");
        await session.styles.settled();
        for (const stop of stops) {
            stop();
        }
        const { first } = seen;
        assert.isDefined(first, "the run added its layer");
        assert.isFalse(first.ended, "the reading was taken before the run's repaint ended it");
        const layer = session.styles.list().find((each) => each.source.by === "run");
        assert.isDefined(layer);
        const row = layer.row ?? layer.id;
        readRunRow(session, row);
        const done = work();
        assert.deepEqual(
            { walks: done.walks - first.work.walks, tests: done.tests - first.work.tests },
            { walks: 0, tests: 0 },
            "the reading after the repaint walks nothing",
        );
        assert.strictEqual(
            JSON.stringify(session.styles.agreement("graph", undefined, { over: row })),
            first.over,
            "the reading before the repaint already answered what the repaint painted",
        );
        session.dispose();
    });
});

describe("a run landing keeps the counts of the layers that read no result (issue #11798)", () => {
    /**
     * The walks and selector tests one read of each layer's counts costs.
     * @param session - The session.
     * @returns The work by layer name.
     */
    const workByLayer = (session: GraphSession): Record<string, number> =>
        Object.fromEntries(
            session.styles.list().map((layer) => {
                const before = countCounters.walks + countCounters.ownTests + drawnCounters.walks;
                session.styles.counts(layer.id);
                return [layer.name, countCounters.walks + countCounters.ownTests + drawnCounters.walks - before];
            }),
        );

    it("walks only the layers the run's result reaches", async () => {
        const session = await chain(2000, (context) => scoredAs("value", context));
        readAll(session);
        readAll(session);
        await session.runs.start("pagerank");
        await session.styles.settled();
        const work = workByLayer(session);
        const run = session.styles.list().find((layer) => layer.source.by === "run");
        assert.isDefined(run);
        // Before the fix every layer was counted again: the time window's layer walked 2,000 nodes. The run's
        // layer paints over the color of the first kind's layer, so that one is counted again.
        assert.deepInclude(work, { [ARROWS.name]: 0, [WINDOW.name]: 0 });
        assert.isAbove(work[KIND_ONE.name], 0, "the run's layer paints over its color");
        assert.isAbove(work[run.name], 0, "the run's own layer reads the result");
        assert.deepEqual(
            Object.values(workByLayer(session)).filter((walks) => walks > 0),
            [],
            "a second read walks nothing",
        );
        session.dispose();
    });

    it("counts a layer that reads a result again when a re-run moves it, by path or by a measure step", async () => {
        // Each execution scores a different share of the nodes 1: half, then a quarter, then an eighth.
        let executions = 0;
        const session = await chain(1000, (context) => {
            executions++;
            const share = 1000 / 2 ** executions;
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
                    measured: { nodes: 1000, edges: 0 },
                    nodes: Array.from({ length: 1000 }, (_unused, i) => ({
                        id: `n${String(i)}`,
                        values: { value: i < share ? 1 : 0 },
                    })),
                    caveats: {
                        exact: true,
                        direction: "as-loaded",
                        precision: "f64",
                        method: "t",
                        facts: [],
                        notes: [],
                    },
                    durationMs: 1,
                }),
            });
        });
        await session.runs.start("pagerank", undefined, { style: false });
        const [run] = session.runs.list();
        assert.isDefined(run);
        await session.styles.add({
            name: "Scored one",
            target: "node",
            selector: { match: "rule", where: { kind: "range", attribute: `results.${run.id}.value`, min: 1, max: 1 } },
            set: { "node.size": 3 },
        });
        // A union rule's measure step reads an algorithm's result by naming the algorithm, never a path.
        await session.styles.add({
            name: "Measured",
            target: "node",
            selector: {
                match: "rule",
                where: {
                    kind: "union",
                    side: "nodes",
                    within: "graph",
                    branches: [
                        {
                            start: "all",
                            steps: [
                                {
                                    op: "keep",
                                    rule: {
                                        kind: "measure",
                                        algorithm: "pagerank",
                                        field: "value",
                                        test: { kind: "range", min: 1 },
                                    },
                                },
                            ],
                        },
                    ],
                },
            },
            set: { "node.opacity": 0.5 },
        });
        await session.styles.settled();
        const ones = (each: (typeof session.runs.list extends () => readonly (infer R)[] ? R : never) | undefined) =>
            session.data.nodes().filter((node) => each?.result?.node(node.id)?.value === 1).length;
        const scored = idOf(session, "Scored one");
        const measured = idOf(session, "Measured");
        const before = {
            scored: session.styles.counts(scored).matched,
            measured: session.styles.counts(measured).matched,
        };
        assert.strictEqual(before.scored, ones(run));
        // Re-run every PageRank run: the one the path names and the one the measure step started.
        for (const each of session.runs.list()) {
            await each.rerun();
        }
        await session.styles.settled();
        const after = {
            scored: session.styles.counts(scored).matched,
            measured: session.styles.counts(measured).matched,
        };
        assert.strictEqual(after.scored, ones(session.runs.list().find((each) => each.id === run.id)));
        assert.notStrictEqual(after.scored, before.scored, "the re-run's result is counted");
        assert.notStrictEqual(after.measured, before.measured, "the measure step's re-run is counted");
        session.dispose();
    });
});
