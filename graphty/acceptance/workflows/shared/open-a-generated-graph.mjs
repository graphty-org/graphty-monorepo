/**
 * Open a generated graph: a generator's card makes a seeded random graph whose size follows the
 * parameters the user set, and the same parameters and seed make the same graph again, from the
 * start page or from the Data place's Sources "+" (design/user-research/app-coverage/acceptance/
 * common-functionality.md, "Open a generated graph").
 */
import assert from "node:assert/strict";

import { opened } from "../steps.mjs";

/**
 * Replace a text box's value as a user does: click it, select all, type.
 * @param u the user's hands
 * @param box the text box
 * @param value what to type
 */
async function typeInto(u, box, value) {
    await box.click();
    await u.key("ControlOrMeta+A");
    await u.type(value);
}

/**
 * Set each named field of a generator's dialog, then its seed under More settings, then Generate.
 * @param u the user's hands
 * @param name the generator, as its dialog is titled
 * @param fields field name to the value typed into it
 * @param seed the seed typed under More settings
 */
async function fillAndGenerate(u, name, fields, seed) {
    const dialog = u.page.getByRole("dialog", { name, exact: true });
    for (const [field, value] of Object.entries(fields))
        await typeInto(u, dialog.getByRole("textbox", { name: field }), value);
    await dialog.getByRole("button", { name: "More settings", exact: true }).click();
    await typeInto(u, u.page.getByRole("textbox", { name: "Seed", exact: true }), seed);
    await dialog.getByRole("button", { name: "Generate", exact: true }).click();
    await opened(u);
}

/**
 * The start page's "Generate a graph" card for one generator, then its dialog.
 * @param u the user's hands
 * @param name the generator, as its card names it
 * @param fields field name to value
 * @param seed the seed
 */
async function generateFromStart(u, name, fields, seed) {
    await u.click(u.button(`Generate a graph: ${name}`));
    await fillAndGenerate(u, name, fields, seed);
}

/**
 * In an open project: Data, then Sources "+", Generator..., and the generator's "as a separate
 * graph" card, then its dialog.
 * @param u the user's hands
 * @param name the generator
 * @param fields field name to value
 * @param seed the seed
 */
async function generateInProject(u, name, fields, seed) {
    await u.page.getByRole("toolbar", { name: "Places" }).getByRole("button", { name: "Data", exact: true }).click();
    await u.click(u.button("Add source"));
    await u.page.getByRole("menuitem", { name: "Generator..." }).click();
    await u.click(u.button(`Open ${name} as a separate graph`));
    await fillAndGenerate(u, name, fields, seed);
}

/**
 * Runs in the page: the graph's size and a fingerprint of its edge list (every edge's ends, in the
 * element's order, hashed), so two opens can be compared without holding the list.
 * @param s the session
 * @returns nodes, edges and the fingerprint
 */
function shape(s) {
    const text = s.data
        .edges()
        .map((e) => `${e.source}>${e.target}`)
        .join(",");
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ (text.codePointAt(i) ?? 0), 16777619) >>> 0;
    return { nodes: s.data.nodes().length, edges: s.data.edges().length, fingerprint: hash.toString(16) };
}

// Erdos-Renyi with 60 nodes, edge probability 0.05 and seed 7: the graph graph-samples makes for these
// parameters (generateGraph("erdos-renyi", { n: 60, p: 0.05, seed: 7 }) in Node: 89 edges, the first 0 to
// 5), fingerprinted as shape() does, so every open, from either way in, must make this same edge list.
const ERDOS_RENYI = { Nodes: "60", "Edge probability": "0.05" };
const ERDOS_RENYI_GRAPH = { nodes: 60, edges: 89, fingerprint: "82a6d6e9" };

// LFR with 200 nodes (not the dialog's default of 250) and seed 3, the rest at their defaults:
// generateGraph("lfr", { n: 200, seed: 3 }) makes 584 edges with this fingerprint.
const LFR_GRAPH = { nodes: 200, edges: 584, fingerprint: "141a0873" };

// Planted partition with 3 groups of 20 and seed 5, the rest at their defaults:
// generateGraph("planted-partition", { groups: 3, groupSize: 20, seed: 5 }) makes 96 edges, 89 of
// them inside a group, with this fingerprint.
const PLANTED_GRAPH = { nodes: 60, edges: 96, fingerprint: "6a9216a1" };

export default {
    id: "open-a-generated-graph",
    name: "Open a generated graph",
    cases: [
        {
            name: "Erdos-Renyi from the start page",
            async walk(u) {
                await u.step("Generate a graph: Erdos-Renyi, 60 nodes, seed 7", () =>
                    generateFromStart(u, "Erdos-Renyi", ERDOS_RENYI, "7"),
                );
            },
            checks: {
                "the graph has the 60 nodes asked for": async (g) =>
                    assert.equal(await g.session((s) => s.data.nodes().length), 60),
                "seed 7 makes the same edge list on every open": async (g) =>
                    assert.deepEqual(await g.session(shape), ERDOS_RENYI_GRAPH),
            },
        },
        {
            name: "Erdos-Renyi again from the Sources menu",
            async walk(u) {
                await u.step("open the Florentine families sample", async () => {
                    await u.click(u.button("Samples"));
                    await u.click(u.button(/^Open the Florentine families sample: /));
                    await opened(u);
                });
                await u.step("Sources +, Generator..., Erdos-Renyi as a separate graph, 60 nodes, seed 7", () =>
                    generateInProject(u, "Erdos-Renyi", ERDOS_RENYI, "7"),
                );
            },
            checks: {
                "the same parameters and seed make the same graph as the start page's card": async (g) =>
                    assert.deepEqual(await g.session(shape), ERDOS_RENYI_GRAPH),
            },
        },
        {
            name: "LFR benchmark",
            async walk(u) {
                await u.step("Generate a graph: LFR benchmark, 200 nodes, seed 3", () =>
                    generateFromStart(u, "LFR benchmark", { Nodes: "200" }, "3"),
                );
            },
            checks: {
                "the graph has the 200 nodes asked for, not the default 250": async (g) =>
                    assert.equal(await g.session((s) => s.data.nodes().length), 200),
                "seed 3 makes the edge list graph-samples makes for these parameters": async (g) =>
                    assert.deepEqual(await g.session(shape), LFR_GRAPH),
                // LFR erases repeated pairs, so degrees come out approximate (graph-samples/src/generators/lfr.ts);
                // the planted communities are exact: every node is in one, sized 20 to 60 as asked
                "every node is in a planted community of 20 to 60 nodes": async (g) => {
                    const sizes = await g.session((s) => {
                        const count = new Map();
                        for (const n of s.data.nodes()) count.set(n.community, (count.get(n.community) ?? 0) + 1);
                        return [...count].map(([community, size]) => ({ community, size }));
                    });
                    assert.ok(
                        sizes.every((c) => c.community !== undefined && c.size >= 20 && c.size <= 60),
                        JSON.stringify(sizes),
                    );
                },
            },
        },
        {
            name: "planted partition",
            async walk(u) {
                await u.step("Generate a graph: Planted partition, 3 groups of 20, seed 5", () =>
                    generateFromStart(u, "Planted partition", { Groups: "3", "Group size": "20" }, "5"),
                );
            },
            checks: {
                "the graph has 3 groups of 20, 60 nodes": async (g) =>
                    assert.equal(await g.session((s) => s.data.nodes().length), 60),
                "seed 5 makes the edge list graph-samples makes for these parameters": async (g) =>
                    assert.deepEqual(await g.session(shape), PLANTED_GRAPH),
                "most edges join two nodes of the same group (89 of 96)": async (g) =>
                    assert.equal(
                        await g.session((s) => {
                            const group = new Map(s.data.nodes().map((n) => [n.id, n.community]));
                            return s.data.edges().filter((e) => group.get(e.source) === group.get(e.target)).length;
                        }),
                        89,
                    ),
            },
        },
    ],
};
