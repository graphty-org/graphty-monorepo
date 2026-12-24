/**
 * @file The graphty app's Style panel reads two agreements over a run's row each render: what lies
 * beneath the row and what paints over it. At 50,000 nodes after Analyze > Run PageRank they cost
 * about 45 ms (issue #11798): each read narrowed the graph to the drawn elements again, and each
 * element's color was spelled as a text key to fold equal answers together. Counted, never timed.
 */

import { assert, it } from "vitest";

import { createGraphSession } from "../../../session";
import { createRunResult } from "../../../src/session/results";
import type { RunExecutionContext, RunOutcome } from "../../../src/session/runs";
import { agreementCounters } from "../../../src/session/styles/explain";
import { shownCounters } from "../../../src/session/styles/StylesApi";

const NODES = 2000;
/** How many distinct scores the run hands out. */
const SCORES = 10;

/**
 * A run that scores every node one of {@link SCORES} values.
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
            nodes: Array.from({ length: NODES }, (_unused, i) => ({
                id: `n${String(i)}`,
                values: { value: i % SCORES },
            })),
            caveats: { exact: true, direction: "as-loaded", precision: "f64", method: "test", facts: [], notes: [] },
            durationMs: 1,
        }),
    });
}

it("reads beneath and over a run's row narrowing the graph once and spelling each painted color once", async () => {
    const session = createGraphSession({ runs: { execute: scored } });
    await session.config.set({ startingRows: true });
    session.workingGraph = true;
    const nodes = Array.from({ length: NODES }, (_unused, i) => ({ id: `n${String(i)}` }));
    const edges = Array.from({ length: NODES - 1 }, (_unused, i) => ({
        source: `n${String(i)}`,
        target: `n${String(i + 1)}`,
    }));
    await session.data.import({ type: "json", config: { data: JSON.stringify({ nodes, edges }) } });
    await session.runs.start("pagerank");
    await session.styles.settled();
    const run = session.styles.list().find((layer) => layer.source.by === "run");
    assert.isDefined(run);
    const row = run.row ?? run.id;

    const { filters } = shownCounters;
    const { keys } = agreementCounters;
    const beneath = session.styles.agreement("graph", undefined, { below: row, over: row });
    const over = session.styles.agreement("graph", undefined, { over: row });

    // Before the fix each read narrowed the graph to the drawn elements (2), and each node's color was
    // spelled as a key (about 2,000).
    assert.strictEqual(shownCounters.filters - filters, 1, "both reads share one narrowing");
    assert.isAtMost(agreementCounters.keys - keys, 4 * SCORES, "a key per distinct answer, not per element");

    // The answers still fold equal colors together and count every node.
    assert.strictEqual(beneath.elements?.nodes, NODES);
    const color = over.channels.find((entry) => entry.channel === "node.color");
    assert.isDefined(color);
    assert.strictEqual(color.state, "mixed");
    if (color.state === "mixed") {
        assert.lengthOf(color.breakdown, SCORES);
        assert.strictEqual(
            color.breakdown.reduce((sum, share) => sum + share.count, 0),
            NODES - color.unpainted,
        );
    }
    session.dispose();
});
