/**
 * Select a neighborhood: with a node selected, Neighborhood (G) grows the selection to the node's
 * neighbors within the inspector's Hops, following the edges' direction its Follow picks
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Select a neighborhood").
 */
import assert from "node:assert/strict";

import { setHops, walkToNeighborhood } from "../steps.mjs";

/**
 * The check that the selection is the node's neighborhood, as graphty-element works it out.
 * @param center the node at the center
 * @param depth how many hops
 * @param [direction] which way edges are followed: "out", "in" or "all"
 * @returns the checks
 */
const selectsNeighborhood = (center, depth, direction = "all") => ({
    [`the selection is ${center} and its neighbors within ${depth} hop(s), following ${direction}`]: async (g) => {
        const { selected, expected } = await g.session(
            async (s, a) => ({
                selected: s.selection.nodes.map(String).sort(),
                expected: (
                    await s.selection.members({ neighborsOf: [a.center], depth: a.depth, direction: a.direction })
                ).nodes
                    .map(String)
                    .sort(),
            }),
            { center, depth, direction },
        );
        assert.ok(expected.length > 1, "the neighborhood holds more than its center");
        assert.deepEqual(selected, expected);
    },
});

export default {
    id: "select-a-neighborhood",
    name: "Select a neighborhood",
    cases: [
        {
            name: "1 hop",
            async walk(u) {
                await walkToNeighborhood(u, { sample: "Les Miserables" }, "Javert");
            },
            checks: {
                ...selectsNeighborhood("Javert", 1),
                "the inspector lists Javert's neighborhood": async (g) =>
                    assert.equal(await g.page.getByRole("group", { name: /^Javert and \d+ connections$/ }).count(), 1),
            },
        },
        {
            name: "2 hops",
            async walk(u) {
                await walkToNeighborhood(u, { sample: "Les Miserables" }, "Javert");
                await u.step("Hops 2", () => setHops(u, 2));
            },
            checks: selectsNeighborhood("Javert", 2),
        },
        {
            name: "directed",
            async walk(u) {
                await walkToNeighborhood(u, { file: "directed-messages-by-month.graphml" }, "Ana", "Out");
            },
            checks: {
                ...selectsNeighborhood("Ana", 1, "out"),
                "the selection is Ana and the two people she wrote to": async (g) =>
                    assert.deepEqual((await g.session((s) => s.selection.nodes.map(String))).sort(), [
                        "Ana",
                        "Ben",
                        "Cal",
                    ]),
            },
        },
    ],
};
