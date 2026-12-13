/**
 * @file A layer's counts read each element's value for a binding once, not once for what is missing, again for what a
 * scale adjusted and again to group alike elements (issue #11695: the Inspector's first count after labels were turned
 * on at 50,000 nodes read every name three times). Counted, never timed.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession } from "../../../src/session";
import { countCounters } from "../../../src/session/styles/explain";

const COUNT = 2000;

describe("the values one count reads", () => {
    it("reads a label's value once a node", async () => {
        const s = createGraphSession({ workingGraph: false });
        await s.data.addNodes(
            Array.from({ length: COUNT }, (_, i) => ({
                id: `n${String(i)}`,
                ...(i % 4 === 0 ? {} : { name: `N${String(i)}` }),
            })),
        );
        const labels = await s.styles.add({
            name: "Labels",
            target: "node",
            selector: { match: "everything" },
            encode: { "node.label": { by: "data.name" } },
        });
        await s.styles.settled();

        const before = countCounters.valueReads;
        const counts = s.styles.counts(labels.id);
        const reads = countCounters.valueReads - before;
        assert.strictEqual(counts.matched, COUNT);
        assert.strictEqual(counts.noValue, COUNT / 4, "every fourth node has no name");
        assert.strictEqual(reads, COUNT, "values read for one count: once a node");
    });
});
