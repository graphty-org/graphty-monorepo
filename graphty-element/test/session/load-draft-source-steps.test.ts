/**
 * @file A guard that a draft's measured report under the source-steps experiment is unchanged now
 * that the scratch session measuring it carries the experiments with the limits (#10879): the
 * report keeps the file's own facts and its tooLarge. The measure still dispatches past the steps
 * compile step, so the experiment cannot show in the report yet; routing the measure through the
 * steps pipeline (#10905) is expected to replace the first test.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession } from "../../src/session";

const CSV = { type: "csv", config: { data: "id,name\na,A\nb,B\nc,C\n" } };
const JSON_WITH_STRAY = {
    type: "json",
    config: {
        data: JSON.stringify({
            nodes: [{ id: "a" }, { id: "b" }],
            edges: [
                { source: "a", target: "b" },
                { source: "a", target: "z" },
            ],
        }),
    },
};

/**
 * A draft's report for a source, in a session with these experiments.
 * @param features - the experiments
 * @param source - the source
 * @param limits - the session's limits
 * @returns the report
 */
async function reportOf(
    features: readonly string[],
    source: { type: string; config: Record<string, unknown> },
    limits?: { renderCeiling: number },
): Promise<unknown> {
    const session = createGraphSession({ features, ...(limits === undefined ? {} : { limits }) });
    try {
        const draft = await session.data.prepare(source);
        return await draft.report();
    } finally {
        session.dispose();
    }
}

describe("a measured report under source-steps (guard: unchanged)", () => {
    it("is still the report the experiment-off session measures", async () => {
        for (const source of [CSV, JSON_WITH_STRAY]) {
            assert.deepEqual(await reportOf(["source-steps"], source), await reportOf([], source));
        }
    });

    it("is still held to the session's limits", async () => {
        const report = (await reportOf(["source-steps"], CSV, { renderCeiling: 2 })) as { tooLarge: unknown };
        assert.deepEqual(report.tooLarge, { limit: 2, count: 3, of: "nodes", graph: { nodes: 0, edges: 0 } });
    });
});
