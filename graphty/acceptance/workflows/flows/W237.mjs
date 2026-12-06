/**
 * W237 Biology Lab - Gene List to a Clustered, Enriched Protein Network (Cytoscape and STRING): the
 * yeast galactose network with the lab's fold changes joined onto its genes by name, colored on a
 * diverging scale around 0 and clustered with Markov clustering. The STRING query and the
 * enrichment per cluster are missing.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W237.
 * Differences from the plan, by the source: the app has no sample named "Yeast galactose
 * perturbation network (galFiltered)" (graphty/src/data/sampleManifest.ts lists "Yeast expression",
 * 331 nodes and 362 edges, downloaded from graphty.app), so the base open is the same network as a
 * file, design/ui/studio/tool/files/yeast-galactose.graphml (331 nodes, 361 edges), the GraphML
 * variant the plan names. Its genes are 330 distinct names and one blank, so the 326 fold-change rows
 * that match leave 5 genes without a value: the check reads log2fc on the 326 matched genes, not on
 * every node. fixtures/fold-changes.csv: GCN3 is -2, NAB2 is +2, CRM1 and SRM1 are both 0.5, and 5
 * rows name genes not in the network.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { applyLayout, bindStyle, fixturePath } from "../prepare-data.mjs";
import { hideRunLayers, joinSuggested, resultValues, runFor, showLegend, legendNames } from "../prepare-analysis.mjs";

const FOLD = readFileSync(fixturePath("fold-changes.csv"), "utf8");
const matchedNames = FOLD.trim()
    .split("\n")
    .slice(1)
    .map((line) => line.split(",")[0])
    .filter((name) => !name.startsWith("NOTINNET"));

export default {
    id: "W237",
    name: "Biology Lab - Gene List to a Clustered, Enriched Protein Network (Cytoscape and STRING)",
    data: "yeast-galactose.graphml (331 nodes, 361 edges) from design/ui/studio/tool/files/, fixtures/fold-changes.csv (331 rows)",

    async prepare(p) {
        await p.openFile("yeast-galactose.graphml");
        const join = await joinSuggested(p, "fold-changes.csv", FOLD, {
            shape: "node-values",
            keys: [{ file: "name", graph: "name" }],
            columns: ["log2fc", "p_value"],
        });
        assert.deepEqual(
            { matched: join.matched, notInGraph: join.notInGraph },
            { matched: 326, notInGraph: 5 },
            "the join report counts 326 matched and 5 unmatched fold-change rows",
        );
        const components = await runFor(p, "components", "Connected components");
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        await bindStyle(p, "node.color", "log2fc", { midpoint: 0 });
        const markov = await runFor(p, "markov-clustering", "Markov clustering");
        // both runs' color layers sit above the Everything layer and paint every node, so the log2fc
        // scale would show nowhere: the biologist switches them off (the clusters stay in the results)
        await hideRunLayers(p, [components, markov]);
    },

    async walk(u) {
        await u.step("2. Read the legend card the styling drew", () => showLegend(u, ["Color: log2fc"]));
    },

    checks: {
        "the legend shows log2fc on a diverging scale": async (g) => {
            await legendNames(g, ["Color: log2fc"]);
            assert.ok(await g.page.getByRole("region", { name: "Legend" }).isVisible());
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => ({ channel: b.channel, kind: b.kind, text: JSON.stringify(b) })),
            );
            assert.ok(
                blocks.some((b) => b.channel === "node.color" && b.kind === "diverging" && b.text.includes("log2fc")),
                JSON.stringify(blocks),
            );
        },
        "every matched gene carries log2fc, and every node a component and a Markov cluster": async (g) => {
            const log2fc = await g.session((s) => Object.fromEntries(s.data.nodes().map((n) => [n.name, n.log2fc])));
            assert.deepEqual(
                matchedNames.filter((name) => typeof log2fc[name] !== "number"),
                [],
            );
            for (const key of ["components", "markov-clustering"]) {
                const values = await resultValues(g, key);
                assert.deepEqual(
                    Object.entries(values).filter(([, v]) => v === undefined || v === null),
                    [],
                    key,
                );
            }
        },
        "-2 and +2 get different colors while two equal values match": async (g) => {
            const color = await g.session((s) =>
                Object.fromEntries(
                    s.data
                        .nodes()
                        .filter((n) => ["GCN3", "NAB2", "CRM1", "SRM1"].includes(n.name))
                        .map((n) => [n.name, JSON.stringify(s.styles.explain({ node: n.id }).merged["node.color"])]),
                ),
            );
            assert.notEqual(color.GCN3, color.NAB2);
            assert.equal(color.CRM1, color.SRM1);
        },
        "the Markov clusters are listed with sizes that cover the network": async (g) => {
            const groups = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "markov-clustering");
                return {
                    sizes: (s.results.get(run.id).groups() ?? []).map((x) => x.size),
                    nodes: s.data.nodes().length,
                };
            });
            assert.ok(groups.sizes.length > 1, JSON.stringify(groups));
            assert.equal(
                groups.sizes.reduce((a, b) => a + b, 0),
                groups.nodes,
            );
        },
    },

    pending: [
        {
            step: 1,
            action: "Query STRING with a pasted identifier list and organism",
            reason: "data-import is partial: no STRING query; open an exported network file instead",
        },
        {
            step: 3,
            action: "Retrieve functional enrichment per cluster",
            reason: "community-profiling is partial: no enrichment against GO or pathways; Over-represented values only covers node columns",
        },
    ],
    knownBugs: [],
};
