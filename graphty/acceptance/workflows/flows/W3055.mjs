/**
 * W3055 Locate Closed Loops for Inconsistency Checks: ten treatment comparisons opened straight
 * from a CSV edge list, each comparison colored by its inconsistency p-value (prepared through
 * graphty-element); the walk shows the legend. Listing the loops and marking loops inside one
 * multi-arm study are pending.
 *
 * Correction to the plan's data line: three triangles P-A-B, P-B-C and A-C-D cannot be the only
 * closed triangles, since their edges also close P-A-C and A-B-C; the listing step that would count
 * them is pending, so nothing here depends on it.
 *
 * Data: fixtures/nma-comparisons.csv (10 comparisons among P and A-E; from
 * fixtures/make-law-genealogy-evidence-files.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-16.json, W3055.
 */
import assert from "node:assert/strict";

import { bindStyle, legendShows } from "../prepare-data.mjs";
import { legend } from "../steps.mjs";

export default {
    id: "W3055",
    name: "Locate Closed Loops for Inconsistency Checks",
    data: "fixtures/nma-comparisons.csv: 10 comparisons among 6 treatments, with studies and inconsistency_p",

    async prepare(p) {
        await p.openFile("nma-comparisons.csv");
        await bindStyle(p, "edge.color", "inconsistency_p");
    },

    async walk(u) {
        await u.step("3. Show the legend for the figure", () => legend(u));
    },

    checks: {
        "the key card shows the inconsistency_p scale": (g) => legendShows(g, [["edge.color", "inconsistency_p"]]),
        "6 treatments and 10 comparisons": async (g) =>
            assert.deepEqual(await g.session((s) => [s.data.nodes().length, s.data.edges().length]), [6, 10]),
        "the edge Everything layer binds edge color to inconsistency_p": async (g) => {
            const encode = await g.session(
                (s) => s.styles.list().find((l) => l.name === "Everything" && l.target === "edge").encode,
            );
            assert.match(JSON.stringify(encode["edge.color"]), /inconsistency_p/);
        },
    },

    pending: [
        {
            step: 1,
            action: "List triangles, quadrilaterals and independent loops",
            reason: "pending shared step search-for-a-pattern (missing)",
        },
        {
            step: 2,
            action: "Mark loops formed only inside one multi-arm study",
            reason: "missing capability multi-arm-study-polygons",
        },
    ],
    knownBugs: [],
};
