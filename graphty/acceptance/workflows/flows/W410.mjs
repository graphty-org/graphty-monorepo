/**
 * W410 Topic Model or Embeddings to a Topic or Document Network: the 20 words stand in for topics or
 * documents, Jaccard for their similarity, share for the topic proportion and year for the period.
 * Prepared: a "Similarity at least 0.12" card and a "Largest component" card, Louvain, Spring, size by
 * share, color by year (the Louvain run's color layer switched off), the date column declared as the nodes' time and the timeline window on 2020.
 * The walk reads the legend. Building the similarity graph from a matrix is missing in the app.
 *
 * Data: fixtures/text-words.graphty.json (built by fixtures/build-research-network-projects.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W410.
 */
import assert from "node:assert/strict";

import { hideRunLayers, runFor, showLegend } from "../prepare-analysis.mjs";
import { applyLayout, bindStyle, legendShows } from "../prepare-data.mjs";

export default {
    id: "W410",
    name: "Topic Model or Embeddings to a Topic or Document Network",
    data: "fixtures/text-words.graphty.json (20 words, 54 similarity edges)",

    async prepare(p) {
        await p.openProject("text-words.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [20, 54]);
        assert.deepEqual(await p.session((s) => s.data.issues().map((i) => i.code)), []);
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "keep",
                name: "Similarity at least 0.12",
                rule: { kind: "range", attribute: "data.jaccard", min: 0.12 },
            });
            // the largest component's number, read before the rule is written
            const id = s.data.statistics().components.componentOf("policy");
            await s.visibility.addCondition({
                effect: "keep",
                name: "Largest component",
                rule: { kind: "component", id },
            });
        });
        const louvain = await runFor(p, "louvain", "Louvain");
        await applyLayout(p, "force", { engine: "spring", options: { seed: 1 } });
        await bindStyle(p, "node.size", "share");
        await bindStyle(p, "node.color", "year");
        // Louvain's run adds a color layer above Everything that paints every node by its cluster,
        // and the app's key lists only what is drawn: the reader switches it off to see the years
        await hideRunLayers(p, [louvain]);
        await p.session(async (s) => {
            await s.time.setField({ nodes: { start: "data.date" } }, { asDates: true });
            await s.time.window({ from: "2020-01-01", to: "2020-12-31" });
        });
    },

    async walk(u) {
        await u.step("2. Read the Legend card for the deliverable", () => showLegend(u));
    },

    checks: {
        "with the similarity card on, the shown graph is one component": async (g) =>
            assert.equal(await g.session((s) => s.data.statistics({ scope: "visible" }).components.count), 1),
        "the similarity card drops data-weather (0.10) and policy-heat (0.11)": async (g) => {
            const hidden = await g.session((s) =>
                // every edge, filtered out or not: edges() alone lists only the ones the cards keep
                s.data
                    .edges({ scope: "graph" })
                    .filter((e) => !s.visibility.edges.has(e.id))
                    .map((e) => [String(e.source), String(e.target)].sort().join("-"))
                    .sort(),
            );
            assert.deepEqual(hidden, ["data-weather", "heat-policy"]);
        },
        "the 2020 window holds 8 words: the economy words and both bridges": async (g) =>
            assert.equal(await g.session((s) => s.visibility.windowCounts().nodes), 8),
        "every shown word carries a Louvain cluster": async (g) => {
            const missing = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "louvain");
                const result = s.results.get(run.id);
                return s.data
                    .nodes({ scope: "visible" })
                    .filter((n) => result.node(n.id)?.group === undefined)
                    .map((n) => n.id);
            });
            assert.deepEqual(missing, []);
        },
        "the filter cards record the threshold 0.12": async (g) => {
            const rules = await g.session((s) => s.visibility.conditions.map((c) => JSON.stringify(c.rule)));
            assert.ok(
                rules.some((r) => r.includes('"min":0.12')),
                JSON.stringify(rules),
            );
        },
        "the Legend card shows the year color scale, from 2019 to 2021": async (g) => {
            await legendShows(g, [["node.color", "year"]]);
            // year is a number column, so its color is a scale the key labels at its two ends (2020
            // lies between them), written with the key's digit grouping; read by the scale's accessible
            // name, since its label and ends are separate lines of the card's text
            assert.equal(
                await g.page
                    .getByRole("region", { name: "Legend" })
                    .getByRole("img", { name: "Color: year 2,019 2,021", exact: true })
                    .count(),
                1,
            );
        },
    },

    pending: [
        {
            step: 1,
            action: "Build a similarity graph from a topic correlation or embedding matrix (threshold or k nearest neighbors)",
            reason: "missing (backbone-extraction): No similarity-graph builder; the test opens a prepared edge list",
        },
    ],
    knownBugs: [],
};
