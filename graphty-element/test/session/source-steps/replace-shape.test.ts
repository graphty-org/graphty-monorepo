/**
 * @file A replacement file of another shape than the load it replaces (an edge file for a node
 * file, or a node file for an edge file) is refused under the source-steps experiment with
 * `E_UNSUPPORTED`, leaving the graph as it was -- never read into the wrong table, which built an
 * empty graph and resolved (issue #10896).
 */

import { assert, describe, it } from "vitest";

import { isGraphtyError } from "../../../src/errors";
import { createGraphSession } from "../../../src/session";

/**
 * A CSV source.
 * @param name - Its name.
 * @param data - Its lines.
 * @returns What `import` and `replaceSource` take.
 */
function csv(name: string, ...data: string[]): { type: string; config: { data: string }; name: string } {
    return { type: "csv", config: { data: data.join("\n") }, name };
}

const PERSON = { type: "person", space: "person" } as const;

const CASES = {
    "a node file replaced by an edge file": [
        csv("people.csv", "id,name", "p1,Ann", "p2,Bo"),
        csv("knows.csv", "source,target", "p1,p9", "p2,p1"),
    ],
    "an edge file replaced by a node file": [
        csv("edges.csv", "source,target,w", "a,b,2", "b,c,3"),
        csv("nodes.csv", "id,label", "a,A", "z,Z"),
    ],
} as const;

describe("source-steps: replaceSource with a file of another shape", () => {
    for (const [name, [held, newer]] of Object.entries(CASES)) {
        it(`${name} is refused with E_UNSUPPORTED and the graph is kept`, async () => {
            const session = createGraphSession({ features: ["source-steps"] });
            try {
                await session.data.import(held, PERSON);
                const [{ key }] = session.data.sources();
                const before = { nodes: session.data.nodes().length, edges: session.data.edges().length };
                assert.isAbove(before.nodes, 0);
                let caught: unknown = "no refusal";
                try {
                    await session.data.replaceSource(key, newer);
                } catch (error) {
                    caught = error;
                }
                assert.isTrue(isGraphtyError(caught), String(caught));
                const { code, details } = caught as { code: string; details: { reason?: string } };
                assert.deepStrictEqual([code, details.reason], ["E_UNSUPPORTED", "shape"]);
                assert.deepStrictEqual(
                    { nodes: session.data.nodes().length, edges: session.data.edges().length },
                    before,
                );
            } finally {
                session.dispose();
            }
        });
    }
});
