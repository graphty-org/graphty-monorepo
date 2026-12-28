/**
 * @file A legend block lists the categories its layer's drawn elements carry, and walks them to find out only when
 * some are not drawn or the layer selects only some (issue #11695: a label read from each of 50,000 names counted
 * every node on the first read of its legend, with nothing filtered out). Counted, never timed.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession } from "../../../src/session";
import { drawnCounters } from "../../../src/session/styles/StylesApi";

const COUNT = 2_000;

describe("what a legend walks to find the categories shown", () => {
    it("walks no element when every element is drawn, and the drawn ones when a filter hides some", async () => {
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

        let before = drawnCounters.shownWalks;
        const block = s.styles.legendOf(labels.id).find((each) => each.channel === "node.label");
        assert.equal(drawnCounters.shownWalks - before, 0, "every node is drawn");
        assert.equal((block?.swatches.length ?? 0) + (block?.overflow?.hidden ?? 0), COUNT, "every name is a row");

        await s.visibility.set({ kind: "member", of: { nodes: ["n0", "n1", "n2"] } });
        await s.styles.settled();

        before = drawnCounters.shownWalks;
        const shown = s.styles.legendOf(labels.id).find((each) => each.channel === "node.label");
        assert.equal(drawnCounters.shownWalks - before, 1, "a filter hides most nodes");
        assert.deepEqual(
            shown?.swatches.map((swatch) => swatch.value),
            ["N0", "N1", "N2"],
            "only the drawn nodes' names are rows",
        );
    });
});
