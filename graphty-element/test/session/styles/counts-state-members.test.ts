/**
 * A count of a `state` layer (the selection, the hovered node) walks the rows in that state, never
 * every element: the graphty app counts each layer again after every style edit, and on 50,000
 * nodes testing each state layer's selector on every node held each edit for about 150 ms
 * (issue #10557). What is asserted is counted work, and that the counts are the same answer.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession } from "../../../session";
import { countCounters } from "../../../src/session/styles/explain";
import type { ElementSession } from "../../../src/session/types";

/**
 * A chain of `count` nodes with two selected, one hovered, and a layer on each state.
 * @param count - How many nodes.
 * @returns The session and the layers, selected then hovered.
 */
async function chain(count: number): Promise<{ session: ElementSession; layers: string[] }> {
    const session = createGraphSession({ workingGraph: false }) as ElementSession;
    const nodes = Array.from({ length: count }, (_, i) => ({ id: `n${String(i)}` }));
    const edges = Array.from({ length: count - 1 }, (_, i) => ({
        source: `n${String(i)}`,
        target: `n${String(i + 1)}`,
    }));
    await session.data.import({ type: "json", config: { data: JSON.stringify({ nodes, edges }) } });
    await session.selection.apply({ nodes: ["n3", "n1"] });
    session.selection.hover("n7");
    const layers: string[] = [];
    for (const state of ["selected", "hovered"] as const) {
        const { id } = await session.styles.add({
            name: state,
            target: "node",
            selector: { match: "state", state },
            set: { "node.opacity": 0.5 },
        });
        layers.push(id);
    }

    await session.styles.settled();
    return { session, layers };
}

describe("a count of a state layer", () => {
    it("tests no element outside the state, however large the graph", async () => {
        for (const count of [200, 4000]) {
            const { session, layers } = await chain(count);
            const before = countCounters.ownTests;
            const [selected, hovered] = layers.map((id) => session.styles.counts(id));
            assert.strictEqual(countCounters.ownTests - before, 0, `${String(count)} nodes`);
            assert.strictEqual(selected?.matched, 2);
            assert.strictEqual(hovered?.matched, 1);
            assert.strictEqual(selected?.painted["node.opacity"], 2);
            session.dispose();
        }
    });
});
