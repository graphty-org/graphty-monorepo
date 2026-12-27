/**
 * W408 Text Network with Gaps and Drill-Back (InfraNodus): a lemma network opened from a GML file,
 * Louvain topics, Betweenness with node size bound to it, laid out with ForceAtlas2, and policy
 * hovered. The walk hides the two most connected words with a new filter card (Betweenness, by
 * position, top 2, Except) to reveal the concepts underneath. Building the network from pasted text,
 * finding gaps between clusters and reading the statements behind a word are missing in the app.
 *
 * Data: fixtures/text-words.gml (built by fixtures/build-research-network-projects.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W408.
 */
import assert from "node:assert/strict";

import { hideRunLayers, runFor } from "../prepare-analysis.mjs";
import { applyLayout, bindStyle, look, rises } from "../prepare-data.mjs";
import { filterDone, filterStep, newFilter, stepExcept } from "../steps.mjs";

/**
 * For checks: each node's value of the last run of one algorithm's field, for every node, the ones
 * the hub card hides too (without { scope: "graph" } only the 18 shown ones are read).
 * @param g the readers
 * @param algorithm the algorithm
 * @param field the field
 * @returns id to value
 */
const values = (g, algorithm, field) =>
    g.session(
        (s, o) => {
            const run = s.runs.list().find((r) => r.algorithm === o.algorithm);
            const result = s.results.get(run.id);
            return Object.fromEntries(
                s.data.nodes({ scope: "graph" }).map((n) => [n.id, result.node(n.id)?.[o.field] ?? null]),
            );
        },
        { algorithm, field },
    );

export default {
    id: "W408",
    name: "Text Network with Gaps and Drill-Back (InfraNodus)",
    data: "fixtures/text-words.gml (20 words, 54 edges)",

    async prepare(p) {
        await p.openFile("text-words.gml");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [20, 54]);
        await runFor(p, "louvain", "Louvain");
        const betweenness = await runFor(p, "betweenness", "Betweenness");
        await bindStyle(p, "node.size", { run: betweenness, field: "value" });
        // Betweenness's Run adds a color layer above Louvain's topic layers and paints every word by
        // its score; the plan colors words by topic and sizes them by Betweenness, so that one color
        // layer is switched off (the size binding is on the Everything layer and stays)
        await hideRunLayers(p, [betweenness]);
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        // hover-a-node, prepared last: a later pointer move replaces it
        await p.session((s) => s.selection.hover("policy"));
    },

    async walk(u) {
        await u.step("4. Hide the most connected words to reveal the concepts underneath", async () => {
            await newFilter(u, "nodes");
            await filterStep(u, "Betweenness");
            await u.page.getByRole("button", { name: "Settings for Betweenness", exact: true }).click();
            await u.page.getByRole("radiogroup", { name: "Test" }).getByText("By position", { exact: true }).click();
            await u.click("Close Betweenness");
            await u.page.getByRole("textbox", { name: "Betweenness: how many" }).click();
            await u.type("2");
            await u.key("Tab");
            // the step is named by the run and the field the catalog calls Bridging
            await stepExcept(u, "nodes", "Betweenness: Bridging");
            await filterDone(u);
        });
    },

    checks: {
        "the two words with the highest Betweenness, policy and data, are hidden; the other 18 show": async (g) => {
            const b = await values(g, "betweenness", "value");
            const top = Object.entries(b)
                .sort((x, y) => y[1] - x[1])
                .slice(0, 2)
                .map(([id]) => id)
                .sort();
            assert.deepEqual(top, ["data", "policy"], JSON.stringify(b));
            const shown = await g.session((s) => [...s.visibility.nodes].map(String).sort());
            assert.equal(shown.length, 18, JSON.stringify(shown));
            for (const id of top) assert.ok(!shown.includes(id), `${id} is hidden`);
        },
        "every word carries a Louvain topic and is colored by it": async (g) => {
            const groups = await values(g, "louvain", "group");
            const colors = await look(g, "node", "node.color", "graph");
            const by = {};
            for (const [id, group] of Object.entries(groups)) {
                assert.notEqual(group, null, `${id} has a topic`);
                by[group] ??= new Set();
                by[group].add(colors[id]);
            }
            for (const set of Object.values(by)) assert.equal(set.size, 1, JSON.stringify({ groups, colors }));
            assert.equal(new Set(Object.values(by).map((set) => [...set][0])).size, Object.keys(by).length);
        },
        "words are never smaller for a higher Betweenness": async (g) => {
            const b = await values(g, "betweenness", "value");
            const nodes = Object.keys(b).map((id) => ({ id }));
            rises(nodes, await look(g, "node", "node.size", "graph"), (n) => b[n.id], "node size by Betweenness");
        },
        "the shown words carry the topic column an export writes": async (g) => {
            const facts = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "louvain");
                const path = s.results.path(run.id, "group");
                return s.data
                    .nodes({ scope: "visible" })
                    .map((n) => s.styles.valueAt({ node: n.id }, path))
                    .filter((v) => v === undefined || v === null).length;
            });
            assert.equal(facts, 0);
        },
    },

    pending: [
        {
            step: 1,
            action: "Paste text and build a 4-word-window lemma network",
            reason: "missing (text-to-network): No text source; the test opens a prepared GML file",
        },
        {
            step: 2,
            action: "Find structural gaps between clusters and a bridging question",
            reason: "missing (community-detection): No gap finder",
        },
        {
            step: 3,
            action: "Select a keyword and read the statements containing it",
            reason: "missing (details-on-demand): No drill-back to source text",
        },
    ],
    knownBugs: [],
};
