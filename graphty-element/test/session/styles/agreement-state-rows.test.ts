/**
 * @file An agreement over a stack with state layers (the selection, the hovered node) reads those layers from the rows
 * in the state, not by a selector test of every element (issue #11695: on 50,000 nodes the state layers' tests were
 * most of the first agreement the Style panel read after turning labels on). Counted, never timed: the selector tests
 * one agreement runs do not grow with the graph, and the answer still says what the selected node shows.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession } from "../../../src/session";
import { agreementCounters } from "../../../src/session/styles/explain";

/**
 * The selector tests one agreement over the whole graph runs, with one node selected.
 * @param count - How many nodes.
 * @returns The tests, and the selected node's color as the agreement reads it.
 */
async function testsAt(count: number): Promise<{ tests: number; selectedColor: number }> {
    const s = createGraphSession();
    await s.data.addNodes(Array.from({ length: count }, (_, i) => ({ id: `n${String(i)}`, name: `N${String(i)}` })));
    await s.styles.add({
        name: "Labels",
        target: "node",
        selector: { match: "everything" },
        encode: { "node.label": { by: "data.name" } },
        set: { "node.color": "#888888" },
    });
    await s.styles.add({
        name: "Hovered",
        target: "node",
        selector: { match: "state", state: "hovered" },
        set: { "node.color": "#00ff00" },
    });
    const selected = await s.styles.add({
        name: "Selected",
        target: "node",
        selector: { match: "state", state: "selected" },
        set: { "node.color": "#ff0000" },
    });
    await s.selection.apply({ nodes: ["n3"] });
    await s.styles.settled();

    const before = agreementCounters.selectorTests;
    const color = s.styles.agreement("graph").channels.find((each) => each.channel === "node.color");
    const tests = agreementCounters.selectorTests - before;
    const shares = color?.state === "mixed" ? color.breakdown : [];
    const selectedColor = shares.find((share) => share.layerId === selected.id)?.count ?? 0;
    s.dispose();
    return { tests, selectedColor };
}

describe("an agreement over state layers", () => {
    it("reads the state layers from their rows, whatever the graph's size", async () => {
        const small = await testsAt(1000);
        const large = await testsAt(4000);
        assert.strictEqual(small.selectedColor, 1, "the selected node is painted red");
        assert.strictEqual(large.selectedColor, 1, "the selected node is painted red");
        assert.strictEqual(large.tests, small.tests, "selector tests do not grow with the node count");
    });
});
