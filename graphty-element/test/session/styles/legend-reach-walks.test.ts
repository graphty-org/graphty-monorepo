/**
 * @file A legend row is marked painted over only when a layer above paints its channel, so a block
 * with no such layer reads no element to find out (issue #11695: a label read from each of 50,000
 * names walked every node on the first read of its legend). Counted, never timed.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession } from "../../../src/session";
import { agreementCounters } from "../../../src/session/styles/explain";

const COUNT = 2_000;

describe("what a legend reads to mark a row painted over", () => {
    it("walks no element when nothing above paints the channel, and every one when a layer does", async () => {
        const s = createGraphSession();
        await s.data.addNodes(
            Array.from({ length: COUNT }, (_, i) => ({ id: `n${String(i)}`, name: `N${String(i)}` })),
        );
        const labels = await s.styles.add({
            name: "Labels",
            target: "node",
            selector: { match: "everything" },
            encode: { "node.label": { by: "data.name" } },
        });
        await s.styles.settled();

        let before = agreementCounters.reachWalks;
        const block = s.styles.legendOf(labels.id).find((each) => each.channel === "node.label");
        assert.equal(block?.kind, "categorical");
        assert.equal(agreementCounters.reachWalks - before, 0, "no layer above paints the label");
        assert.isTrue(block?.swatches.every((swatch) => swatch.paintedOverBy === undefined));

        const over = await s.styles.add({
            name: "Over",
            target: "node",
            selector: { match: "ids", nodes: ["n0"] },
            set: { "node.label": "zero" },
        });
        await s.styles.settled();

        before = agreementCounters.reachWalks;
        const marked = s.styles.legendOf(labels.id).find((each) => each.channel === "node.label");
        assert.equal(agreementCounters.reachWalks - before, COUNT, "a layer above paints the label");
        assert.equal(marked?.swatches.find((swatch) => swatch.value === "N0")?.paintedOverBy, over.id);
    });
});
