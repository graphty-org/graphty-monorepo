/**
 * W404 Corpus to Semantic Network in Gephi (Nocodefunctions, quanteda, textnets): a term network
 * opened from a GML file, cut to its 50 strongest edges (the stand-in for a backbone), Louvain
 * communities with seed 1, labels colored by community, nodes small and edges hidden, laid out with
 * ForceAtlas2. The walk turns on Hide overlapping labels and reads the legend. Building the term
 * network from documents and the disparity-filter backbone are missing in the app.
 *
 * Data: fixtures/text-words.gml (the text-words project written by graphty-element's GML writer,
 * built by fixtures/build-research-network-projects.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W404.
 */
import assert from "node:assert/strict";

import { legendNames, runFor, showLegend } from "../prepare-analysis.mjs";
import { applyLayout, bindStyle, look } from "../prepare-data.mjs";

export default {
    id: "W404",
    name: "Corpus to Semantic Network in Gephi (Nocodefunctions, quanteda, textnets)",
    data: "fixtures/text-words.gml (20 nodes, 54 edges, edge weight jaccard)",

    async prepare(p) {
        await p.openFile("text-words.gml");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [20, 54]);
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "keep",
                name: "Top 50 by jaccard",
                rule: { kind: "threshold", path: "data.jaccard", top: 50 },
            });
        });
        const louvain = await runFor(p, "louvain", "Louvain", {}, { seed: 1 });
        await bindStyle(p, "node.labelColor", { run: louvain, field: "group" });
        await p.session(async (s) => {
            const nodes = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            await s.styles.update(nodes.id, { set: { ...nodes.set, "node.size": 0.5 } });
            const edges = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
            await s.styles.update(edges.id, { set: { ...edges.set, "edge.visible": false } });
        });
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
    },

    async walk(u) {
        await u.step("3. Turn on 'Hide overlapping labels' to remove label overlap", async () => {
            await u.click("Graph settings");
            await u.page.getByRole("switch", { name: "Hide overlapping labels" }).click();
        });
        await u.step("4. Read the Legend card for the deliverable", () => showLegend(u));
    },

    checks: {
        "overlapping labels are hidden: the switch reads on and the element declutters": async (g) => {
            assert.ok(await g.page.getByRole("switch", { name: "Hide overlapping labels" }).isChecked());
            assert.equal(await g.element((e) => e.layoutBehavior?.labels?.declutter), true);
        },
        "the top-50 card keeps 50 of the 54 edges": async (g) => {
            const summary = await g.session((s) => ({ ...s.visibility.summary }));
            assert.deepEqual([summary.visibleEdges, summary.totalEdges], [50, 54]);
        },
        "each label is colored by its Louvain group: one color per group, a different one for each": async (g) => {
            const groups = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "louvain");
                const result = s.results.get(run.id);
                return Object.fromEntries(s.data.nodes().map((n) => [n.id, result.node(n.id)?.group]));
            });
            // graphty-element reports a label field inside its label style: node.labelColor lands in
            // explain()'s merged["node.labelStyle"].color, not in a merged["node.labelColor"] of its own
            const colors = await g.session((s) =>
                Object.fromEntries(
                    s.data.nodes().map((n) => {
                        const color = s.styles.explain({ node: n.id }).merged["node.labelStyle"]?.color;
                        return [n.id, typeof color === "string" ? color.toUpperCase() : null];
                    }),
                ),
            );
            const byGroup = {};
            for (const [id, group] of Object.entries(groups)) {
                byGroup[group] ??= new Set();
                byGroup[group].add(colors[id]);
            }
            for (const set of Object.values(byGroup)) assert.equal(set.size, 1, JSON.stringify({ groups, colors }));
            const used = Object.values(byGroup).map((set) => [...set][0]);
            assert.ok(used.length >= 3, JSON.stringify(byGroup));
            assert.equal(new Set(used).size, used.length, "each group has its own color");
            assert.ok(
                used.every((c) => typeof c === "string" && c.startsWith("#")),
                JSON.stringify(used),
            );
        },
        "no edge is drawn": async (g) => {
            const visible = await look(g, "edge", "edge.visible");
            assert.ok(
                Object.values(visible).every((v) => v === false),
                JSON.stringify(visible),
            );
        },
        "the Louvain run holds its seed": async (g) =>
            assert.equal(
                await g.session((s) => {
                    const run = s.runs.list().find((r) => r.algorithm === "louvain");
                    const record = s.runs.get(run.id).record;
                    return record.params.seed ?? record.seed;
                }),
                1,
            ),
        "the Legend card names the Louvain groups": async (g) => {
            const names = await g.session((s) =>
                s.styles
                    .list()
                    .filter((l) => l.source?.by === "run" && /^Group \d+$/.test(l.name))
                    .map((l) => l.name),
            );
            assert.ok(names.length >= 3, JSON.stringify(names));
            await legendNames(g, names);
        },
    },

    pending: [
        {
            step: 1,
            action: "Turn documents into a term network (stopwords, n-grams, tf-idf top terms, window weight or PMI)",
            reason: "missing (text-to-network): No text source; the test prepares the term network as a GML file",
        },
        {
            step: 2,
            action: "Apply a disparity-filter backbone at alpha 0.2-0.6",
            reason: "missing (backbone-extraction): No disparity filter in the app or packages",
        },
    ],
    knownBugs: [],
};
