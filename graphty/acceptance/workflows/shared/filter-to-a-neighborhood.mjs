/**
 * Filter to a node's neighborhood: with a node selected, Neighborhood (G) opens the inspector's
 * neighborhood view, and with Follow at All its "Filter to neighbors" shows only the node and its
 * neighbors within the Hops (design/user-research/app-coverage/acceptance/common-functionality.md,
 * "Filter to a node's neighborhood").
 */
import assert from "node:assert/strict";

import { setHops, walkToNeighborhood } from "../steps.mjs";

/**
 * Filter to neighbors, in the inspector's neighborhood view.
 * @param u the user's hands
 * @returns the click
 */
const filterToNeighbors = (u) => u.click("Filter to neighbors");

/**
 * The check that what is shown is exactly the node's neighborhood, as graphty-element works it out.
 * @param center the node at the center
 * @param depth how many hops
 * @returns the checks
 */
const showsNeighborhood = (center, depth) => ({
    [`the shown nodes are ${center} and its neighbors within ${depth} hop(s)`]: async (g) => {
        const { shown, expected } = await g.session(
            async (s, a) => ({
                shown: [...s.visibility.nodes].map(String).sort(),
                expected: (await s.selection.members({ neighborsOf: [a.center], depth: a.depth })).nodes
                    .map(String)
                    .sort(),
            }),
            { center, depth },
        );
        assert.ok(expected.length > 1, "the neighborhood holds more than its center");
        assert.deepEqual(shown, expected);
    },
});

export default {
    id: "filter-to-a-neighborhood",
    name: "Filter to a node's neighborhood",
    cases: [
        {
            name: "1 hop",
            async walk(u) {
                await walkToNeighborhood(u, { sample: "Les Miserables" }, "Javert");
                await u.step("Filter to neighbors", () => filterToNeighbors(u));
            },
            checks: showsNeighborhood("Javert", 1),
        },
        {
            name: "2 hops",
            async walk(u) {
                await walkToNeighborhood(u, { sample: "Les Miserables" }, "Javert");
                await u.step("Hops 2", () => setHops(u, 2));
                await u.step("Filter to neighbors", () => filterToNeighbors(u));
            },
            checks: showsNeighborhood("Javert", 2),
        },
        {
            name: "Follow Out offers no Filter to neighbors",
            async walk(u) {
                await walkToNeighborhood(u, { file: "directed-messages-by-month.graphml" }, "Ana", "Out");
            },
            checks: {
                "Follow reads Out and the neighborhood view is still shown": async (g) => {
                    const follow = g.page.getByRole("radiogroup", { name: "Follow" });
                    assert.equal(await follow.getByRole("radio", { name: "Out" }).isChecked(), true);
                    assert.equal(await g.page.getByRole("group", { name: /^Ana and \d+ connections?/ }).count(), 1);
                },
                "the selection is Ana and her out-neighbors only": async (g) => {
                    const { selected, expected } = await g.session(async (s) => ({
                        selected: [...s.selection.nodes].map(String).sort(),
                        expected: (
                            await s.selection.members({ neighborsOf: ["Ana"], depth: 1, direction: "out" })
                        ).nodes
                            .map(String)
                            .sort(),
                    }));
                    assert.ok(expected.length > 1, "Ana has out-neighbors");
                    assert.deepEqual(selected, expected);
                },
                "there is no Filter to neighbors button": async (g) =>
                    assert.equal(await g.page.getByRole("button", { name: "Filter to neighbors" }).count(), 0),
            },
        },
    ],
};
