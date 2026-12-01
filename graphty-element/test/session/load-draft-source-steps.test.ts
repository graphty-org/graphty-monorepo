/**
 * @file A draft's measured report under the source-steps experiment: the scratch session that
 * measures it carries the experiment and the session's limits together (#10879), and the report
 * keeps the file's own facts, as it does with the experiment off.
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

describe("a measured report under source-steps", () => {
    it("is the report the experiment-off session measures", async () => {
        for (const source of [CSV, JSON_WITH_STRAY]) {
            assert.deepEqual(await reportOf(["source-steps"], source), await reportOf([], source));
        }
    });

    it("is held to the session's limits as well", async () => {
        const report = (await reportOf(["source-steps"], CSV, { renderCeiling: 2 })) as { tooLarge: unknown };
        assert.deepEqual(report.tooLarge, { limit: 2, count: 3, of: "nodes", graph: { nodes: 0, edges: 0 } });
    });
});
