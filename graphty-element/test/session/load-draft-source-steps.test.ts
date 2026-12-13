/**
 * @file Under the source-steps experiment, a draft's measured report runs the pipeline the load
 * will, and the load leaves a complete report (#10905): the draft's report is the one
 * `lastImport()` reads after `draft.load()`, and keeps the facts the experiment-off load reports
 * (format, record counts, unmatched rows). The measure still holds the report to the session's
 * limits (#10879).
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

interface Reports {
    readonly draft: Record<string, unknown>;
    readonly loaded: Record<string, unknown> | null;
}

/**
 * A draft's report for a source, and the report its load leaves, in a session with these experiments.
 * @param features - the experiments
 * @param source - the source
 * @param limits - the session's limits
 * @returns the draft's report and `lastImport()` after the load
 */
async function reportsOf(
    features: readonly string[],
    source: { type: string; config: Record<string, unknown> },
    limits?: { renderCeiling: number },
): Promise<Reports> {
    const session = createGraphSession({ features, ...(limits === undefined ? {} : { limits }) });
    try {
        const draft = await session.data.prepare(source);
        const report = (await draft.report()) as unknown as Record<string, unknown>;
        if (limits !== undefined) {
            return { draft: report, loaded: null };
        }
        await draft.load();
        return { draft: report, loaded: session.data.lastImport() as unknown as Record<string, unknown> | null };
    } finally {
        session.dispose();
    }
}

/**
 * The facts the experiment does not change.
 * @param report - a report
 * @returns its format, record counts and unmatched rows
 */
function factsOf(report: Record<string, unknown>): unknown {
    const counts = report.counts as Record<string, unknown>;
    const rows = report.rows as { unmatched?: unknown } | undefined;
    return {
        format: report.format,
        nodeRecords: counts.nodeRecords,
        edgeRecords: counts.edgeRecords,
        unmatched: report.unmatched,
        unmatchedRows: rows?.unmatched ?? [],
    };
}

describe("a draft's report under source-steps", () => {
    for (const source of [JSON_WITH_STRAY, CSV]) {
        it(`is the report the load leaves (${source.type})`, async () => {
            const { draft, loaded } = await reportsOf(["source-steps"], source);
            assert.deepEqual(draft, loaded);
        });

        it(`keeps the experiment-off load's facts (${source.type})`, async () => {
            const on = await reportsOf(["source-steps"], source);
            const off = await reportsOf([], source);
            assert.deepEqual(factsOf(on.draft), factsOf(off.draft));
            assert.deepEqual(factsOf(off.draft), factsOf(off.loaded as Record<string, unknown>));
        });
    }

    it("is still held to the session's limits", async () => {
        const { draft } = await reportsOf(["source-steps"], CSV, { renderCeiling: 2 });
        assert.deepEqual(draft.tooLarge, { limit: 2, count: 3, of: "nodes", graph: { nodes: 0, edges: 0 } });
    });
});
