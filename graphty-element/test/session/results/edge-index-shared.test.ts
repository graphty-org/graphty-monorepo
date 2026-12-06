/**
 * @file A run over the whole graph reads its edges through the snapshot's edge ids, as it already
 * reads its nodes through the snapshot's node ids, and a layer on its edge field reads each edge's
 * value by row (issue #11593). Over 200,000 edges, building the result's own edge index cost about
 * 25 ms and a repaint's id lookup per edge about 20 ms, both on the way to the frame that shows a
 * shortest path.
 */

import { assert, describe, it, vi } from "vitest";

import type { RunResult } from "../../../src/session/results";
import { elementIdsOf, retentionOf } from "../../../src/session/results/RunResult";
import { type Harness, makeSession } from "../helpers";
import { builtInRuns } from "../sets/algorithms";

const NODES = 40;

/**
 * A chain of nodes with a route found from its first node to its last.
 * @returns The session and the route's result.
 */
async function routed(): Promise<{ session: Harness["session"]; result: RunResult }> {
    let harness: Harness | null = null;
    const h = makeSession({ runs: { execute: builtInRuns(() => harness as Harness) } });
    harness = h;
    h.add(
        Array.from({ length: NODES }, (_unused, i) => ({ id: `n${String(i)}` })),
        Array.from({ length: NODES - 1 }, (_unused, i) => ({ src: `n${String(i)}`, dst: `n${String(i + 1)}` })),
    );
    const { session } = h;
    await session.runs.start(
        "shortest-path",
        { source: "n0", target: `n${String(NODES - 1)}` },
        { as: "route", scope: "graph", style: false },
    );
    const result = session.results.get("route");
    assert.isDefined(result, "the route ran");

    return { session, result: result };
}

/**
 * The id index a result's edges read through.
 * @param result - The result.
 * @returns The index.
 */
function edgeIndexOf(result: RunResult): { indexOf: (id: string) => number } {
    const { indexes } = retentionOf(result);
    assert.lengthOf(indexes, 2, "one index for the nodes and one for the edges");

    return indexes[1].index as { indexOf: (id: string) => number };
}

describe("a run's edges over the snapshot's edge ids", () => {
    it("builds no edge index of its own", async () => {
        const { session, result } = await routed();
        assert.notProperty(edgeIndexOf(result), "positions", "the result built no id map of its own");
        assert.strictEqual(
            result.edge(String(elementIdsOf(result, "edge")[0]))?.onPath,
            true,
            "an edge is still found by its id",
        );
        assert.isUndefined(result.edge("no such edge"));
        session.dispose();
    });

    it("a layer on the run's edge field reads each edge by row, with no id lookup", async () => {
        const { session, result } = await routed();
        const lookups = vi.spyOn(edgeIndexOf(result), "indexOf");
        const layer = await session.styles.add({
            name: "Route",
            target: "edge",
            selector: { match: "expression", where: "results.route.onPath == `true`" },
            set: { "edge.color": "#d55e00" },
        });

        assert.strictEqual(
            session.styles.counts(layer.id).matched,
            NODES - 1,
            "every edge of the chain is on the route",
        );
        assert.strictEqual(lookups.mock.calls.length, 0, "no edge was looked up by its id");
        session.dispose();
    });
});
