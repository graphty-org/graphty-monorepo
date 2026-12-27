/**
 * W403 Corpus to Word Co-occurrence Network in KH Coder: a 20-word co-occurrence network (three
 * topics of six words and two bridging words) cut to its 50 strongest edges, Louvain communities and
 * Betweenness on what is left, words sized by frequency, edges as wide as their Jaccard weight, laid
 * out with Spring. The walk turns on Hide overlapping labels and reads the legend. Turning raw text
 * into the network, within- versus between-community edge patterns, drill-back to passages and one
 * network per group on shared positions are missing in the app.
 *
 * Data: fixtures/text-words.graphty.json (text-words-nodes.csv and text-words-edges.csv loaded with
 * their roles, built by fixtures/build-research-network-projects.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W403.
 */
import assert from "node:assert/strict";

import { hideRunLayers, legendNames, runFor, showLegend } from "../prepare-analysis.mjs";
import { applyLayout, bindStyle, look, rises } from "../prepare-data.mjs";

const TOPICS = {
    health: ["patient", "doctor", "hospital", "nurse", "care", "treatment"],
    economy: ["market", "price", "trade", "bank", "money", "growth"],
    climate: ["weather", "rain", "storm", "heat", "ocean", "carbon"],
};

export default {
    id: "W403",
    name: "Corpus to Word Co-occurrence Network in KH Coder",
    data: "fixtures/text-words.graphty.json (20 words, 54 co-occurrence edges weighted by jaccard)",

    async prepare(p) {
        await p.openProject("text-words.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [20, 54]);
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "keep",
                name: "Top 50 by jaccard",
                rule: { kind: "threshold", path: "data.jaccard", top: 50 },
            });
        });
        // the runs read the filtered graph, as a reader who filters first gets
        await runFor(p, "louvain", "Louvain");
        const betweenness = await runFor(p, "betweenness", "Betweenness");
        // the Betweenness run's color layer sits above the Louvain groups and paints over them, so
        // the legend hides their block: the reader switches it off to read the groups
        await hideRunLayers(p, [betweenness]);
        await bindStyle(p, "node.size", "frequency");
        await bindStyle(p, "edge.width", "jaccard");
        await applyLayout(p, "force", { engine: "spring", options: { seed: 1 } });
    },

    async walk(u) {
        await u.step("3. Turn on 'Hide overlapping labels'", async () => {
            await u.click("Graph settings");
            await u.page.getByRole("switch", { name: "Hide overlapping labels" }).click();
        });
        await u.step("4. Read the Legend card for the deliverable", () => showLegend(u));
    },

    checks: {
        "the switch reads on and the element hides overlapping labels": async (g) => {
            assert.ok(await g.page.getByRole("switch", { name: "Hide overlapping labels" }).isChecked());
            assert.equal(await g.element((e) => e.layoutBehavior?.labels?.declutter), true);
        },
        "the top-50 card shows 50 of the 54 edges": async (g) => {
            const summary = await g.session((s) => ({ ...s.visibility.summary }));
            assert.equal(summary.visibleEdges, 50, JSON.stringify(summary));
            assert.equal(summary.totalEdges, 54);
        },
        "each topic's six words share one Louvain group, and the three topics are three groups": async (g) => {
            const groups = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "louvain");
                const result = s.results.get(run.id);
                return Object.fromEntries(s.data.nodes().map((n) => [n.id, result.node(n.id)?.group ?? null]));
            });
            assert.ok(
                Object.values(groups).every((v) => v !== null),
                `every word has a group: ${JSON.stringify(groups)}`,
            );
            const per = Object.values(TOPICS).map((words) => new Set(words.map((w) => groups[w])));
            for (const set of per) assert.equal(set.size, 1, JSON.stringify(groups));
            assert.equal(new Set(per.map((set) => [...set][0])).size, 3, JSON.stringify(groups));
        },
        "policy has the highest Betweenness": async (g) => {
            const values = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "betweenness");
                const result = s.results.get(run.id);
                return Object.fromEntries(s.data.nodes().map((n) => [n.id, result.node(n.id)?.value ?? 0]));
            });
            const top = Object.entries(values).sort((a, b) => b[1] - a[1])[0][0];
            assert.equal(top, "policy", JSON.stringify(values));
        },
        "words are never smaller for a higher frequency, and policy is the largest": async (g) => {
            const nodes = await g.session((s) => s.data.nodes());
            const size = await look(g, "node", "node.size");
            rises(nodes, size, (n) => n.frequency, "node size by frequency");
            const top = Object.entries(size).sort((a, b) => b[1] - a[1])[0][0];
            assert.equal(top, "policy");
        },
        "edges are never thinner for a higher jaccard": async (g) => {
            const edges = await g.session((s) => s.data.edges());
            rises(edges, await look(g, "edge", "edge.width"), (e) => e.jaccard, "edge width by jaccard");
        },
        "the Legend card names every Louvain group": async (g) => {
            const names = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "louvain");
                return s.styles
                    .list()
                    .filter((l) => l.source?.by === "run" && l.source.runId === run.id && /^Group \d+$/.test(l.name))
                    .map((l) => l.name);
            });
            assert.ok(names.length >= 3, JSON.stringify(names));
            await legendNames(g, names);
        },
        "the Louvain run's record names its algorithm and settings (what Copy methods text writes)": async (g) => {
            const record = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "louvain");
                const r = s.runs.get(run.id).record;
                return { algorithm: r.algorithm, params: typeof r.params };
            });
            assert.deepEqual(record, { algorithm: "louvain", params: "object" });
        },
    },

    pending: [
        {
            step: 1,
            action: "Turn raw text into a word co-occurrence network (tokenize, drop stopwords, count co-occurrence per sentence, paragraph or N-word window, Jaccard or cosine weight)",
            reason: "missing (text-to-network): No text source in the app or packages; the test prepares the word network as a CSV instead",
        },
        {
            step: 2,
            action: "Draw edges inside a community solid and edges between communities dashed",
            reason: "missing (visual-encoding-edges): No edge rule that compares the community of both ends; only a precomputed edge column could be bound to Pattern",
        },
        {
            step: 5,
            action: "Click a word or edge to reach the passages behind it",
            reason: "element-only (provenance-tracking): graphty-element's data.lineage is not shown by the app; no drill-back to source records",
        },
        {
            step: 6,
            action: "Draw one network per group or day on the same positions",
            reason: "Drawing one network per group or day on shared positions is small multiples, which the app does not have (shared step compare-networks-side-by-side is pending: missing).",
        },
    ],
    knownBugs: [],
};
