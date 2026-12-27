/**
 * W411 Correlation Network from a Table in Graphia: Jaccard stands in for the Pearson correlation of
 * a prepared correlation edge list. Prepared: a "Correlation at least 0.7, no singletons" card (its
 * nodes read as the ends of passing edges), 3D, Markov clustering, Degree and Betweenness combined
 * into a Hub score, and node color bound to the Markov clusters, with the runs' own
 * color layers switched off so the binding shows. Every runnable step of this
 * workflow is a shared step, so the walk is empty and the test is the prepared state plus the
 * deliverable check. The correlation wizard and the per-node top-k rule are missing in the app.
 *
 * Data: fixtures/text-words.graphty.json (built by fixtures/build-research-network-projects.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W411.
 */
import assert from "node:assert/strict";

import { hideRunLayers, runFor, score } from "../prepare-analysis.mjs";
import { bindStyle, csvRows, look } from "../prepare-data.mjs";

const TOPICS = {
    health: ["patient", "doctor", "hospital", "nurse", "care", "treatment"],
    economy: ["market", "price", "trade", "bank", "money", "growth"],
    climate: ["weather", "rain", "storm", "heat", "ocean", "carbon"],
};
const STRONG = csvRows("text-words-edges.csv")
    .filter((r) => r.jaccard >= 0.7)
    .map((r) => [r.word_a, r.word_b].sort().join("-"))
    .sort();

export default {
    id: "W411",
    name: "Correlation Network from a Table in Graphia",
    data: "fixtures/text-words.graphty.json (20 words, 54 edges; jaccard stands in for the correlation)",

    async prepare(p) {
        await p.openProject("text-words.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [20, 54]);
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "keep",
                name: "Correlation at least 0.7, no singletons",
                rule: { kind: "range", attribute: "data.jaccard", min: 0.7, nodes: "ends" },
            });
            await s.layout.setDimension("3d");
        });
        const clusters = await runFor(p, "markov-clustering", "Markov clustering");
        const degree = await runFor(p, "degree", "Degree");
        const betweenness = await runFor(p, "betweenness", "Betweenness");
        await score(p, "Hub score", [degree, betweenness]);
        await bindStyle(p, "node.color", { run: clusters, field: "group" });
        // the runs' own color layers sit above the Everything layer and would paint over the binding
        await hideRunLayers(p, [clusters, degree, betweenness]);
    },

    async walk() {
        // every runnable step of this workflow is a shared step, prepared above
    },

    checks: {
        "only the topic edges of 0.7 or more are shown, and the two bridge words are hidden": async (g) => {
            const shown = await g.session((s) => ({
                edges: s.data
                    .edges()
                    .filter((e) => s.visibility.edges.has(e.id))
                    .map((e) => [String(e.source), String(e.target)].sort().join("-"))
                    .sort(),
                nodes: [...s.visibility.nodes].map(String),
            }));
            assert.deepEqual(shown.edges, STRONG);
            assert.equal(shown.nodes.length, 18, JSON.stringify(shown.nodes));
            assert.ok(!shown.nodes.includes("policy") && !shown.nodes.includes("data"), JSON.stringify(shown.nodes));
        },
        "the graph is drawn in 3D": async (g) => assert.equal(await g.session((s) => s.layout.dimension), "3d"),
        "Markov clustering puts each topic's words in one cluster": async (g) => {
            const groups = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "markov-clustering");
                const result = s.results.get(run.id);
                return Object.fromEntries(s.data.nodes().map((n) => [n.id, result.node(n.id)?.group ?? null]));
            });
            for (const words of Object.values(TOPICS))
                assert.equal(new Set(words.map((w) => groups[w])).size, 1, JSON.stringify(groups));
        },
        "every shown word has a Hub score": async (g) => {
            const missing = await g.session((s) =>
                s.data
                    .nodes({ scope: "visible" })
                    .filter((n) => typeof n["Hub score"] !== "number")
                    .map((n) => n.id),
            );
            assert.deepEqual(missing, []);
        },
        "words are colored by their cluster": async (g) => {
            const colors = await look(g, "node", "node.color");
            for (const words of Object.values(TOPICS))
                assert.equal(new Set(words.map((w) => colors[w])).size, 1, JSON.stringify(colors));
            assert.equal(new Set(Object.values(TOPICS).map((words) => colors[words[0]])).size, 3);
        },
        "the filter card records 0.7": async (g) => {
            const rules = await g.session((s) => s.visibility.conditions.map((c) => JSON.stringify(c.rule)));
            assert.ok(
                rules.some((r) => r.includes('"min":0.7')),
                JSON.stringify(rules),
            );
        },
    },

    pending: [
        {
            step: 1,
            action: "Open a numeric table in a correlation wizard and build a Pearson network at threshold 0.7",
            reason: "missing (similarity-graph-construction): No correlation builder; the test opens a prepared edge list",
        },
        {
            step: 2,
            action: "Keep the top k edges per node",
            reason: "missing (backbone-extraction): No per-node top-k rule",
        },
    ],
    knownBugs: [],
};
