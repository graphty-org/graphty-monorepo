/**
 * Open a sample: a sample chosen on the start page opens as a new project with the counts its card
 * states (design/user-research/app-coverage/acceptance/common-functionality.md, "Open a sample").
 */
import assert from "node:assert/strict";

import { openSample } from "../steps.mjs";

/**
 * One featured sample: its card opens it, and the graph and the Everything layer hold the card's counts.
 * @param name the sample as its card names it
 * @param nodes the card's node count
 * @param edges the card's edge count
 * @returns the case
 */
const sample = (name, nodes, edges) => ({
    name,
    async walk(u) {
        await u.step(`open the ${name} sample`, () => openSample(u, name));
    },
    checks: {
        [`the graph holds the card's ${nodes} nodes and ${edges} edges`]: async (g) =>
            assert.deepEqual(await g.session((s) => ({ nodes: s.data.nodes().length, edges: s.data.edges().length })), {
                nodes,
                edges,
            }),
        [`the Everything layer reads ${nodes} nodes`]: async (g) =>
            assert.equal(
                await g.page
                    .getByRole("treeitem", { name: new RegExp(String.raw`^Everything, .*\b${nodes} nodes\b`) })
                    .count(),
                1,
            ),
    },
});

export default {
    id: "open-a-sample",
    name: "Open a sample",
    cases: [
        sample("Les Miserables", 77, 254),
        sample("Zachary's karate club", 34, 78),
        sample("College football", 115, 613),
        sample("Florentine families", 15, 20),
        {
            name: "a Large sample",
            pending: [
                {
                    step: 1,
                    action: "Open a sample marked Large (BioPlex 3.0): its size dialog, then load progress, then the graph",
                    reason: "Large samples download from graphty.app's dataset server; the run serves only the build and stays offline",
                },
            ],
        },
    ],
};
