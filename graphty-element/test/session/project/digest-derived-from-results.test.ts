import { assert, describe, it } from "vitest";

import { createGraphSession } from "../../../session";
import { createRunResult } from "../../../src/session/results";
import type { RunExecutionContext, RunOutcome } from "../../../src/session/runs";

const FRIENDS = "source,target,weight\nAva,Ben,3\nBen,Chloe,4\nChloe,Ava,5\nChloe,Dev,1\n";
const FRIENDS_V2 = "source,target,weight\nAva,Ben,1\nBen,Chloe,2\nChloe,Ava,1\nChloe,Dev,5\n";
const IDS = ["Ava", "Ben", "Chloe", "Dev"];

/** What the stand-in algorithm's numbers depend on: bumped when the data is replaced. */
let version = 0;

/**
 * A stand-in algorithm whose numbers change with the data it reads.
 * @param context - the run
 * @returns a score per node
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
                    plainName: "Score",
                    technicalName: "score",
                    kind: "node",
                    type: "number",
                    path: `results.${context.runId}.value`,
                },
            ],
            measured: { nodes: IDS.length, edges: 4 },
            nodes: IDS.map((id, index) => ({ id, values: { value: version === 0 ? index : (index * 7) % 5 } })),
            edges: [],
            caveats: { exact: true, direction: "as-loaded", precision: "f64", method: "test", facts: [], notes: [] },
            durationMs: 1,
        }),
    };
}

describe("a computed score over run results", () => {
    it("does not make the runs it reads stale after they are rerun", async () => {
        version = 0;
        const session = createGraphSession({ runs: { execute } });
        await session.data.import({ type: "csv", config: { data: FRIENDS } });
        const first = session.runs.start("degree", undefined, { style: false });
        await first;
        const second = session.runs.start("pagerank", undefined, { style: false });
        await second;
        await session.data.deriveScore("Hub score", [
            { path: session.results.path(first.id) },
            { path: session.results.path(second.id) },
        ]);
        assert.deepStrictEqual(
            session.runs
                .list()
                .filter((run) => run.stale !== null)
                .map((run) => run.id),
            [],
            "computing the score moves no run",
        );

        version = 1;
        await session.data.import({ type: "csv", config: { data: FRIENDS_V2 } });
        const staleIds = session.runs
            .list()
            .filter((run) => run.stale !== null)
            .map((run) => run.id);
        assert.sameMembers(staleIds, [first.id, second.id]);

        for (const id of staleIds) {
            await session.runs.get(id)?.rerun();
        }

        const still = session.runs
            .list()
            .filter((run) => run.stale !== null)
            .map((run) => `${run.id}: ${run.stale?.reason}`);
        assert.deepStrictEqual(still, []);
        session.dispose();
    });
});
