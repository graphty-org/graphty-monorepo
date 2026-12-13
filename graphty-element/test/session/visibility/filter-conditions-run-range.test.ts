/**
 * @file A keep condition on a run's value and a node attribute the edges carry too (#11465): two
 * degree runs, in and out, and the notes nobody links to kept by "kind is note and in-degree
 * between 0 and 0". A keep condition reads a value leaf with no reading as "the nodes at the ends
 * of its passing edges"; that default is about a value only the edges carry, so the nodes, which
 * carry a kind of their own, are judged by it even though every edge's kind is "link".
 */

import { assert, describe, it } from "vitest";

import { createRunResult } from "../../../src/session/results";
import type { RunExecutionContext, RunOutcome } from "../../../src/session/runs";
import { type Harness, makeSession } from "../helpers";

/**
 * A session whose runs publish the in- or out-degree of every node, as its `direction` says.
 * @returns The harness.
 */
function harnessOf(): Harness {
    const execute = (context: RunExecutionContext): Promise<RunOutcome> => {
        const snapshot = harness.store.getSnapshot();
        const direction = (context.params as { direction?: "in" | "out" } | undefined)?.direction;
        const degrees = new Array<number>(snapshot.nodeCount).fill(0);
        const { src, dst } = snapshot.edgeList();
        for (let edge = 0; edge < snapshot.edgeCount; edge++) {
            if (direction !== "in") {
                degrees[src[edge]] += 1;
            }
            if (direction !== "out") {
                degrees[dst[edge]] += 1;
            }
        }
        const nodes = [];
        for (let index = 0; index < snapshot.nodeCount; index++) {
            nodes.push({ id: snapshot.ids.idOf(index), values: { value: degrees[index] } });
        }

        return Promise.resolve({
            result: createRunResult({
                runId: context.runId,
                shape: "node-metric",
                fields: [
                    {
                        name: "value",
                        plainName: "Connections",
                        technicalName: "degree",
                        kind: "node",
                        type: "number",
                        path: `results.${context.runId}.value`,
                    },
                ],
                measured: { nodes: snapshot.nodeCount, edges: snapshot.edgeCount },
                graph: { normalization: "none" },
                nodes,
                caveats: {
                    exact: true,
                    direction: "as-loaded",
                    precision: "f64",
                    method: "degree",
                    facts: [],
                    notes: [],
                },
                durationMs: 1,
            }),
        });
    };

    const harness = makeSession({ directed: true, runs: { execute } });
    harness.add(
        [
            { id: "a", kind: "note" },
            { id: "b", kind: "note" },
            { id: "c", kind: "tag" },
            { id: "d", kind: "note" },
            { id: "e", kind: "note" },
        ],
        [
            { src: "a", dst: "b", kind: "link", relation: "cites" },
            { src: "c", dst: "a", kind: "link" },
        ],
    );

    return harness;
}

describe("a keep condition on a run's value and a kind both halves carry", () => {
    it("keeps the notes whose in-degree lies in the range", async () => {
        const { session } = harnessOf();
        const inRun = session.runs.start("degree", { direction: "in" });
        await inRun;
        await session.runs.start("degree", { direction: "out" });

        const path = session.results.path(inRun);
        assert.strictEqual(session.styles.valueAt({ node: "d" }, path), 0);

        await session.visibility.addCondition({
            effect: "keep",
            name: "Orphans",
            rule: {
                kind: "all",
                of: [
                    { kind: "categories", attribute: "data.kind", values: ["note"] },
                    { kind: "range", attribute: path, min: 0, max: 0 },
                ],
            },
        });

        // a has in-degree 1 (from c), b 1, c 0 but a tag; d and e have none.
        assert.deepStrictEqual([...session.visibility.nodes].map(String).sort(), ["d", "e"]);
        session.dispose();
    });

    it("still keeps only the nodes at the ends of a passing edge for a value only the edges carry", async () => {
        const { session } = harnessOf();
        await session.visibility.addCondition({
            effect: "keep",
            rule: { kind: "categories", attribute: "data.relation", values: ["cites"] },
        });

        assert.deepStrictEqual([...session.visibility.nodes].map(String).sort(), ["a", "b"]);
        session.dispose();
    });

    it('keeps a node only when it passes and is an end, when the rule writes "ends" itself', async () => {
        const { session } = harnessOf();
        await session.visibility.addCondition({
            effect: "keep",
            rule: { kind: "categories", attribute: "data.kind", values: ["note", "link"], nodes: "ends" },
        });

        assert.deepStrictEqual([...session.visibility.nodes].map(String).sort(), ["a", "b"]);
        session.dispose();
    });
});
