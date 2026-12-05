/**
 * @file A repeat reduced by `sum`, `min` or `max` writes the combined weight into the surviving edge's
 * record as well as into its stored weight, so every reader of the weight attribute sees it (issue #11520).
 */

import type { DuplicatePolicy } from "@graphty/graph-format";
import { assert, describe, it } from "vitest";

import { createGraphSession } from "../../../src/session";

const CSV = "source,target,weight\nAva,Ben,3\nAva,Cy,1\nAva,Ben,5\n";

/**
 * The Ava-Ben edges' weight attributes after loading the CSV under a policy.
 * @param repeatedEdges - The policy.
 * @returns Each Ava-Ben edge's weight attribute.
 */
async function avaBen(repeatedEdges: DuplicatePolicy): Promise<unknown[]> {
    const session = createGraphSession({ config: { data: { knownFields: { repeatedEdges } } } });
    await session.data.import(
        { type: "csv", config: { data: CSV } },
        { mapping: { rowsAre: "edges", source: "source", target: "target", weight: "weight" } },
    );
    const weights = session.data
        .edges()
        .filter((edge) => edge.source === "Ava" && edge.target === "Ben")
        .map((edge) => edge.weight);
    session.dispose();
    return weights;
}

describe("repeatedEdges: the merged edge's record carries the merged weight", () => {
    for (const [policy, expected] of [
        ["sum", 8],
        ["min", 3],
        ["max", 5],
        ["first", 3],
        ["last", 5],
    ] as const) {
        it(`${policy} reads ${String(expected)}`, async () => {
            assert.deepEqual(await avaBen(policy), [expected]);
        });
    }
});
