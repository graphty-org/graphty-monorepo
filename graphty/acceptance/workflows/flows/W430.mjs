/**
 * W430 Herbal Formula to Mechanism Network Pipeline: two herbs, seven compounds, seven targets and two
 * pathways with ADME values, disease-gene flags and PPI confidence. Prepared, in the plan's order: an
 * "ADME" card taking out compounds that fail oral bioavailability or drug-likeness, a "Disease
 * targets" layer, a "Targets" card and a "PPI 0.7, connected only" card, Degree, Betweenness,
 * Closeness and Eigenvector on that PPI view, a "Core targets" card (top 2 on all four), a Hub score,
 * Louvain, node size by Degree, then the node table replaced by a newer copy (CASP3 now a disease
 * gene) and every stale run rerun. The walk reads the legend. Identifier mapping and MCODE are
 * missing in the app.
 *
 * What the reader saw before the replacement is read at that point of the prepare and checked with
 * the rest. Top 2 stands in for the workflow's top 10: the fixture has 5 PPI targets.
 *
 * Data: fixtures/herb.graphty.json (herb-nodes.csv as one source and herb-edges.csv as a second, so
 * the node table can be replaced alone; built by fixtures/build-research-network-projects.mjs) and
 * fixtures/herb-nodes-v2.csv.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W430.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { legendNames, runFor, score, showLegend } from "../prepare-analysis.mjs";
import { bindStyle, fixturePath } from "../prepare-data.mjs";

const MEASURES = [
    ["degree", "Degree"],
    ["betweenness", "Betweenness"],
    ["closeness", "Closeness"],
    ["eigenvector", "Eigenvector"],
];

// what the reader saw before the node table was replaced
let before = null;

export default {
    id: "W430",
    name: "Herbal Formula to Mechanism Network Pipeline",
    data: "fixtures/herb.graphty.json (18 nodes, 35 edges) and fixtures/herb-nodes-v2.csv (CASP3 a disease gene)",

    async prepare(p) {
        await p.openProject("herb.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [18, 35]);
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "exclude",
                name: "ADME",
                rule: {
                    kind: "all",
                    of: [
                        { kind: "categories", attribute: "data.type", values: ["compound"] },
                        {
                            kind: "not",
                            of: {
                                kind: "all",
                                of: [
                                    { kind: "range", attribute: "data.ob", min: 30 },
                                    { kind: "range", attribute: "data.dl", min: 0.18 },
                                ],
                            },
                        },
                    ],
                },
            });
            await s.styles.add({
                name: "Disease targets",
                target: "node",
                selector: { match: "expression", where: "data.type == 'target' && data.disease_gene == 'yes'" },
                set: { "node.color": "#C62828" },
            });
        });
        // no repeated ids; the one open issue is the advice that the yes/no disease_gene column could be
        // read as true/false, left as text because the Disease targets layer compares it to 'yes'
        assert.deepEqual(await p.session((s) => s.data.issues().map((i) => [i.code, i.column?.name])), [
            ["could-be-yes-no", "disease_gene"],
        ]);
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "keep",
                name: "Targets",
                rule: { kind: "categories", attribute: "data.type", values: ["target"] },
            });
            await s.visibility.addCondition({
                effect: "keep",
                name: "PPI 0.7, connected only",
                rule: { kind: "range", attribute: "data.score", min: 0.7, nodes: "ends" },
            });
        });
        const runs = [];
        for (const [key, name] of MEASURES) runs.push(await runFor(p, key, name));
        await p.session(async (s, ids) => {
            await s.visibility.addCondition({
                effect: "keep",
                name: "Core targets",
                rule: { kind: "all", of: ids.map((id) => ({ kind: "threshold", path: s.results.path(id), top: 2 })) },
            });
        }, runs);
        await score(p, "Hub score", runs);
        await runFor(p, "louvain", "Louvain");
        await bindStyle(p, "node.size", { run: runs[0], field: "value" });
        before = await p.session((s, ids) => {
            const ppi = s.visibility.conditions.find((c) => c.name === "PPI 0.7, connected only");
            const core = s.visibility.conditions.find((c) => c.name === "Core targets");
            const disease = s.styles.list().find((l) => l.name === "Disease targets");
            // the top 2 of each measure, from its results
            const tops = ids.map((id) => {
                const result = s.results.get(id);
                return s.data
                    .nodes()
                    .map((n) => [String(n.id), result.node(n.id)?.value])
                    .filter(([, v]) => typeof v === "number")
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 2)
                    .map(([id2]) => id2);
            });
            const shown = [...s.visibility.nodes].map(String).sort();
            return {
                tops,
                core: shown,
                // the PPI view alone, without the Core targets card
                ppi: { ppi: ppi.id, core: core.id },
                // over the whole graph: the cards above leave only the core targets shown
                disease: s.styles.counts(disease.id, { scope: "graph" }).matched,
            };
        }, runs);
        // the PPI view: Core targets switched off for one read, then back on
        before.view = await p.session(async (s, id) => {
            await s.visibility.updateCondition(id, { on: false });
            const view = {
                nodes: [...s.visibility.nodes].map(String).sort(),
                edges: s.visibility.edges.size,
            };
            await s.visibility.updateCondition(id, { on: true });
            return view;
        }, before.ppi.core);
        // replace-a-source-with-a-file, then rerun-a-stale-result
        await p.session(
            async (s, text) => {
                const source = s.data.sources().find((x) => String(x.name ?? "").includes("herb-nodes"));
                const file = new File([text], "herb-nodes-v2.csv", { type: "text/csv" });
                await s.data.replaceSource(source.key, { config: { file }, name: file.name });
                for (const run of s.runs.list().filter((r) => r.stale)) await s.runs.get(run.id).rerun();
            },
            readFileSync(fixturePath("herb-nodes-v2.csv"), "utf8"),
        );
    },

    async walk(u) {
        await u.step("3. Read the Legend card for the deliverable", () => showLegend(u));
    },

    checks: {
        "before the replacement, the PPI view showed AKT1, TNF, IL6, VEGFA and CASP3 with 6 edges": () =>
            assert.deepEqual(before.view, { nodes: ["AKT1", "CASP3", "IL6", "TNF", "VEGFA"], edges: 6 }),
        "the Core targets card kept the targets in all four top-2 sets: AKT1 and IL6": () => {
            const all = before.tops.reduce((acc, top) => acc.filter((id) => top.includes(id)));
            assert.deepEqual(all.sort(), ["AKT1", "IL6"], JSON.stringify(before.tops));
            assert.deepEqual(before.core, ["AKT1", "IL6"]);
        },
        "before the replacement, Disease targets counted 4": () => assert.equal(before.disease, 4),
        "after the replacement and reruns no run is stale": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.runs
                        .list()
                        .filter((r) => r.stale)
                        .map((r) => r.algorithm),
                ),
                [],
            ),
        "after the replacement Disease targets counts 5": async (g) =>
            assert.equal(
                await g.session(
                    (s) =>
                        s.styles.counts(s.styles.list().find((l) => l.name === "Disease targets").id, {
                            scope: "graph",
                        }).matched,
                ),
                5,
            ),
        "the graph is still 18 nodes and 35 edges, and each rerun scored the shown nodes": async (g) => {
            const facts = await g.session(
                (s, keys) => {
                    // how many nodes each measure's newest run gave a number to
                    const scored = keys.map((key) => {
                        const run = s.runs.list().findLast((r) => r.algorithm === key);
                        const result = run && s.results.get(run.id);
                        return [
                            key,
                            result
                                ? s.data
                                      .nodes({ scope: "graph" })
                                      .filter((n) => typeof result.node(n.id)?.value === "number").length
                                : -1,
                        ];
                    });
                    return {
                        all: [s.data.nodes({ scope: "graph" }).length, s.data.edges({ scope: "graph" }).length],
                        shown: s.data.statistics({ scope: "visible" }).nodeCount,
                        scored,
                    };
                },
                MEASURES.map(([key]) => key),
            );
            assert.deepEqual(facts.all, [18, 35]);
            assert.deepEqual(
                facts.scored,
                MEASURES.map(([key]) => [key, facts.shown]),
            );
        },
        "the Legend card names the Louvain modules and Disease targets": async (g) => {
            const groups = await g.session((s) =>
                s.styles
                    .list()
                    .filter((l) => l.source?.by === "run" && /^Group \d+$/.test(l.name))
                    .map((l) => l.name),
            );
            assert.ok(groups.length >= 1, JSON.stringify(groups));
            await legendNames(g, [...groups, "Disease targets"]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Normalize protein names to gene symbols",
            reason: "map-identifiers (pending: missing): Missing.",
        },
        {
            step: 2,
            action: "Find dense clusters (MCODE)",
            reason: "missing (dense-region-detection): No MCODE",
        },
    ],
    knownBugs: [
        // the Hub score is rewritten from the runs' results each time one finishes, which changes the
        // data digest every run recorded, so each run reads stale (data-changed) after its rerun
        { check: "after the replacement and reruns no run is stale", bug: 11689 },
    ],
};
