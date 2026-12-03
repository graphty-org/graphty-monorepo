/**
 * @file `session.data.distances()`: the whole graph's diameter, radius and average path length,
 * exact on a small graph and sampled, with `exact: false`, when the work would be too large.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession } from "../../src/session";
import type { GraphSession } from "../../src/session/types";

/**
 * A session holding an undirected path a - b - c - d and a separate pair x - y.
 * @returns The session.
 */
async function pathGraph(): Promise<GraphSession> {
    const session = createGraphSession({ config: { data: { directed: false } } });
    const csv = "source,target\na,b\nb,c\nc,d\nx,y\n";
    await session.data.import({ type: "csv", config: { data: csv } });
    return session;
}

describe("data.distances", () => {
    it("measures the largest component exactly on a small graph", async () => {
        const session = await pathGraph();
        const distances = session.data.distances();
        assert.strictEqual(distances.diameter, 3);
        assert.strictEqual(distances.radius, 2);
        // Ordered pairs on a 4-node path: 6 at 1 hop, 4 at 2, 2 at 3 -> 20 / 12.
        assert.closeTo(distances.averagePathLength, 20 / 12, 1e-9);
        assert.isTrue(distances.exact);
        assert.strictEqual(distances.sourcesSearched, 6);
        assert.strictEqual(session.data.distances(), distances, "cached per snapshot");
        session.dispose();
    });

    it("samples when asked to search from fewer nodes than the graph holds", async () => {
        const session = await pathGraph();
        const distances = session.data.distances({ sources: 2 });
        assert.isFalse(distances.exact);
        assert.strictEqual(distances.sourcesSearched, 2);
        session.dispose();
    });

    it("refuses a sources that is not a whole number of one or more", async () => {
        const session = await pathGraph();
        assert.throws(() => session.data.distances({ sources: 0 }), /whole number of one or more/);
        session.dispose();
    });
});
