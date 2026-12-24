/**
 * @file The data digest a run records is made while the page is idle after the data moves, so
 * starting a run hashes no graph (#10801: at 100k nodes the first Analyze Run spent about 0.7 s
 * of its click hashing the whole graph).
 */

import { assert, describe, it } from "vitest";

import { createGraphSession, type GraphSession } from "../../../session";
import { whenIdle } from "../../../src/session/nextTask";
import { digestCounters } from "../../../src/session/project/digest";
import { createRunResult } from "../../../src/session/results";
import type { RunExecutionContext, RunOutcome } from "../../../src/session/runs";

/**
 * A stand-in run: a standalone session runs no algorithm of its own.
 * @param context - the run
 * @returns an empty node metric
 */
async function execute(context: RunExecutionContext): Promise<RunOutcome> {
    await Promise.resolve();
    return {
        result: createRunResult({
            runId: context.runId,
            shape: "node-metric",
            fields: [
                {
                    name: "value",
                    plainName: "Value",
                    technicalName: "value",
                    kind: "node",
                    type: "number",
                    path: `results.${context.runId}.value`,
                },
            ],
            measured: { nodes: 0, edges: 0 },
            nodes: [],
            edges: [],
            caveats: { exact: true, direction: "as-loaded", precision: "f64", method: "test", facts: [], notes: [] },
            durationMs: 1,
        }),
    };
}

/**
 * A loaded ring of nodes.
 * @param count - How many nodes.
 * @returns The session, loaded.
 */
async function ring(count: number): Promise<GraphSession> {
    const session = createGraphSession({ runs: { execute } });
    await session.data.addNodes(Array.from({ length: count }, (_, at) => ({ id: `n${String(at)}` })));
    await session.data.addEdges(
        Array.from({ length: count }, (_, at) => ({
            source: `n${String(at)}`,
            target: `n${String((at + 1) % count)}`,
        })),
    );
    return session;
}

/**
 * Settle once the idle work asked for so far has run: idle work runs in the order it was asked for.
 * @returns Settles after it.
 */
function idle(): Promise<void> {
    return new Promise<void>((done) => {
        whenIdle(done);
    });
}

/**
 * Settle once the session has made as many data digests as asked, a slice at a time while idle.
 * @param made - How many digests, counted from the start of the test file.
 */
async function digestsMade(made: number): Promise<void> {
    while (digestCounters.dataMade < made) {
        await idle();
    }
}

describe("a run's data digest is made while idle (#10801)", () => {
    for (const count of [1000, 4000]) {
        it(`starting a run after a load hashes no graph, at ${String(count)} nodes`, async () => {
            const before = digestCounters.dataMade;
            const session = await ring(count);
            await digestsMade(before + 1);

            const made = digestCounters.dataBuilds;
            const run = session.runs.start("degree", undefined, { style: false });
            assert.strictEqual(digestCounters.dataBuilds - made, 0, "the digest was made while idle");
            await run;
            assert.strictEqual(session.runs.get(run.id)?.status, "succeeded");
            session.dispose();
        });
    }

    it("waits while the layout runs, and is made once it pauses (#11749)", async () => {
        const before = digestCounters.dataBuilds;
        const made = digestCounters.dataMade;
        const session = await ring(4000);
        await session.layout.play();
        assert.strictEqual(session.layout.motion, "running");
        // The digest's idle turn was asked for at the load, before this one.
        await idle();
        assert.strictEqual(session.layout.motion, "running", "the layout is still running");
        assert.strictEqual(digestCounters.dataBuilds - before, 0, "no pass started while the layout runs");

        await session.layout.pause();
        await digestsMade(made + 1);
        assert.strictEqual(digestCounters.dataBuilds - before, 1, "made once the layout stopped");
        session.dispose();
    });

    it("is made again once the data moves, once", async () => {
        const loaded = digestCounters.dataMade;
        const session = await ring(1000);
        await digestsMade(loaded + 1);
        const made = digestCounters.dataBuilds;

        const moved = digestCounters.dataMade;
        await session.data.addNodes([{ id: "late" }]);
        await digestsMade(moved + 1);
        assert.strictEqual(digestCounters.dataBuilds - made, 1, "made once for the new data");

        const run = session.runs.start("degree", undefined, { style: false });
        assert.strictEqual(digestCounters.dataBuilds - made, 1, "and read by the run");
        await run;
        session.dispose();
    });
});
