/**
 * @file The graphty app's Style panel reads two agreements over a run's row as soon as the run's
 * layer is listed, before the pass that paints it, and again once the pass lands. At 50,000 nodes
 * the second pair cost about 27 ms (issue #11798): the first read came between the slices of the
 * pass the run's result starts, the engine declined to prepare the new layer while that pass ran,
 * so the read took the layer as painting nothing and was read again once its own pass prepared
 * it. A clock that runs out every slice makes every pass yield, as a 50,000-node pass does.
 * Counted, never timed.
 */

import { assert, describe, it } from "vitest";

import type { GraphSession } from "../../../session";
import { createElementSession } from "../../../src/session/GraphSession";
import { createRunResult } from "../../../src/session/results";
import type { RunExecutionContext, RunOutcome } from "../../../src/session/runs";
import { agreementCounters } from "../../../src/session/styles/explain";

const NODES = 2000;

/**
 * A run that scores every node by its row, under the field a PageRank run's own layer reads.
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
            nodes: Array.from({ length: NODES }, (_unused, i) => ({ id: `n${String(i)}`, values: { value: i % 10 } })),
            caveats: { exact: true, direction: "as-loaded", precision: "f64", method: "test", facts: [], notes: [] },
            durationMs: 1,
        }),
    });
}

/**
 * The two reads the Style panel takes of a run's row.
 * @param session - The session.
 * @param row - The run's row.
 * @returns Both answers, spelled as text.
 */
function readRow(session: GraphSession, row: string): string {
    return JSON.stringify([
        session.styles.agreement("graph", undefined, { below: row, over: row }),
        session.styles.agreement("graph", undefined, { over: row }),
    ]);
}

/**
 * Run PageRank, reading the run's row on the first change that lists its layer (before its pass)
 * and again after the pass lands.
 * @param session - The session.
 * @returns The walks the read after the pass took, and whether both reads answered the same.
 */
async function runAndRead(session: GraphSession): Promise<{ walks: number; same: boolean; early: boolean }> {
    let first: { answer: string; ended: boolean } | undefined;
    let ended = false;
    const read = (): void => {
        const layer = session.styles.list().find((each) => each.source.by === "run");
        if (layer === undefined || first !== undefined) {
            return;
        }
        first = { answer: readRow(session, layer.row ?? layer.id), ended };
    };
    // As a panel does: it hears the change and renders on a later turn of the event loop, by when
    // the pass the run's result asked for has started.
    const later = (): void => {
        setImmediate(read);
    };
    const stops = [
        ...(["project:changed", "history:changed", "style:changed"] as const).map((event) => session.on(event, later)),
        session.on("run:changed", (change) => {
            later();
            ended ||= change.phase === "end";
        }),
    ];
    await session.runs.start("pagerank");
    await session.styles.settled();
    for (const stop of stops) {
        stop();
    }
    assert.isDefined(first, "the run added its layer");
    const layer = session.styles.list().find((each) => each.source.by === "run");
    assert.isDefined(layer);
    const { walks } = agreementCounters;
    const answer = readRow(session, layer.row ?? layer.id);
    return { walks: agreementCounters.walks - walks, same: answer === first.answer, early: !first.ended };
}

describe("an agreement read before a run's repaint is kept when the repaint lands (issue #11798)", () => {
    it("while the pass the run's result starts is still painting, run after run", async () => {
        let clock = 0;
        const session = createElementSession({ runs: { execute: scored } }, { now: () => (clock += 100) });
        await session.config.set({ startingRows: true });
        session.workingGraph = true;
        const nodes = Array.from({ length: NODES }, (_unused, i) => ({ id: `n${String(i)}` }));
        const edges = Array.from({ length: NODES - 1 }, (_unused, i) => ({
            source: `n${String(i)}`,
            target: `n${String(i + 1)}`,
        }));
        await session.data.import({ type: "json", config: { data: JSON.stringify({ nodes, edges }) } });
        await session.styles.settled();

        for (let rep = 0; rep < 3; rep++) {
            const { walks, same, early } = await runAndRead(session);
            assert.isTrue(early, `rep ${String(rep)}: the first read came before the run's repaint`);
            assert.strictEqual(walks, 0, `rep ${String(rep)}: the read after the repaint walks nothing`);
            assert.isTrue(same, `rep ${String(rep)}: the early read already answered what the repaint painted`);
            await session.undo();
            await session.styles.settled();
        }
        session.dispose();
    });
});
