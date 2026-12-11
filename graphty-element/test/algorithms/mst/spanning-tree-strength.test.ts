/**
 * @file A spanning tree over a strength weight keeps the strongest links: the maximum spanning
 * tree, its total the summed strength. Over a distance it keeps the cheapest, as before.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession, type GraphSession } from "../../../src/session";
import type { Harness } from "../../session/helpers";
import { builtInRuns } from "../../session/sets/algorithms";

/** A triangle whose `w` is a strength: a-c is the strongest link, a-b the weakest. */
const EDGES = "source,target,w\na,b,1\nb,c,2\na,c,3";

/**
 * A session holding the triangle, `w` loaded as its weight with the meaning given.
 * @param meaning - What `w` means.
 * @returns The session.
 */
async function loaded(meaning: "strength" | "distance"): Promise<GraphSession> {
    let session: GraphSession | null = null;
    session = createGraphSession({ runs: { execute: builtInRuns(() => ({ session }) as Harness) } });
    await session.data.import(
        { type: "csv", config: { data: EDGES }, name: "e.csv" },
        { edges: { from: { column: "source" }, to: { column: "target" } } },
    );
    await session.data.setRole({ kind: "edge", name: "w" }, "weight");
    await session.config.set({ data: { knownFields: { edgeWeightMeaning: meaning } } });
    return session;
}

/**
 * Run a spanning tree to the end.
 * @param session - The session.
 * @param key - `kruskal` or `prim`.
 * @param params - Its parameters.
 * @returns The tree's edges as sorted "from-to" pairs, its total, and its weight caveats.
 */
async function tree(session: GraphSession, key: string, params: Record<string, unknown> = {}) {
    const run = session.runs.start(key, params, { style: false });
    const result = await run;
    assert.strictEqual(run.status, "succeeded", key);
    const kept = session.data
        .edges()
        .filter((edge) => result.edge(edge.id)?.in === true)
        .map((edge) => [String(edge.source), String(edge.target)].sort().join("-"))
        .sort();
    return { kept, total: result.graph.totalWeight, caveats: run.caveats };
}

describe("spanning tree over a strength weight", () => {
    for (const key of ["kruskal", "prim"]) {
        it(`${key} keeps the strongest links of a strength`, async () => {
            const session = await loaded("strength");
            const done = await tree(session, key);
            assert.deepStrictEqual(done.kept, ["a-c", "b-c"]);
            assert.strictEqual(done.total, 5);
            assert.deepStrictEqual(done.caveats.weight, { attribute: "w", meaning: "strength" });
            assert.isUndefined(done.caveats.weightSkipped);
            session.dispose();
        });

        it(`${key} keeps the cheapest links of a distance`, async () => {
            const session = await loaded("distance");
            const done = await tree(session, key);
            assert.deepStrictEqual(done.kept, ["a-b", "b-c"]);
            assert.strictEqual(done.total, 3);
            assert.deepStrictEqual(done.caveats.weight, { attribute: "w", meaning: "distance" });
            session.dispose();
        });

        it(`${key} reads a strength named for one run`, async () => {
            const session = await loaded("distance");
            const done = await tree(session, key, { weight: { attribute: "w", meaning: "strength" } });
            assert.deepStrictEqual(done.kept, ["a-c", "b-c"]);
            assert.strictEqual(done.total, 5);
            session.dispose();
        });
    }
});
