/**
 * W396 Population Structure as a k-NN Graph from SNPs: a k-nearest-neighbor graph of 12 genotyped
 * samples, the 2 long cross-population edges filtered out, then Louvain, Connected components and
 * Degree run on what is left, color by Louvain group and size by degree. The walk opens the Table
 * and clicks a sample's row to select it on the graph, then shows the legend. Building the graph
 * from SNPs, Walktrap, Infomap, Fast-Greedy and the comparison panel are missing.
 *
 * Data: the plan's knn-edges.csv, written as fixtures/knn-snp-edges.csv because
 * fixtures/knn-edges.csv already holds another workflow's graph; populations joined from
 * fixtures/knn-samples.csv.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W396.
 */
import assert from "node:assert/strict";

import { bindStyle, joinOntoNodes } from "../prepare-data.mjs";
import { hideRunLayers, runFor } from "../prepare-analysis.mjs";
import { card, rowsOf } from "../fixtures/process-map-state.mjs";
import {
    binding,
    groupsOf,
    layout,
    legendByKey,
    legendLists,
    openTables,
    tableRow,
} from "../fixtures/survey-flow-genetics-state.mjs";

const POPULATION = Object.fromEntries(rowsOf("knn-samples.csv").map((r) => [r.id, r.population]));

export default {
    id: "W396",
    name: "Population Structure as a k-NN Graph from SNPs",
    data: "fixtures/knn-snp-edges.csv (From source, To target, Weight distance), undirected, with population and region joined from fixtures/knn-samples.csv on id: 12 samples, 20 edges",

    async prepare(p) {
        const counts = await openTables(p, {
            edges: "knn-snp-edges.csv",
            edge: { source: "source", target: "target", weight: "distance" },
            directed: false,
        });
        assert.deepEqual(counts, { nodes: 12, edges: 20 });
        await joinOntoNodes(p, "knn-samples.csv", "id", ["population", "region"]);
        await card(p, "Close neighbors", "edges", [
            { op: "keep", rule: { kind: "range", attribute: "data.distance", max: 0.2 } },
        ]);
        const louvain = await runFor(p, "louvain", "Louvain");
        const components = await runFor(p, "components", "Connected components");
        const degree = await runFor(p, "degree", "Degree");
        // each run's own layer sits above the Everything layer and paints over the bindings below
        await hideRunLayers(p, [louvain, components, degree]);
        await bindStyle(p, "node.color", { run: louvain });
        await bindStyle(p, "node.size", { run: degree });
        await layout(p, "force", { seed: 1 });
    },

    async walk(u) {
        await u.step("3. Open the Table dock (Shift+T) and click a row to select it on the graph", () =>
            tableRow(u, "s07"),
        );
        await u.step("5. Show the legend (L)", () => legendByKey(u));
    },

    checks: {
        "the Table lists the 12 samples with their population": async (g) => {
            const rows = await g.page
                .getByRole("region", { name: "Table" })
                .getByRole("grid", { name: "Nodes" })
                .getByRole("row")
                .allInnerTexts();
            for (const id of Object.keys(POPULATION))
                assert.ok(
                    rows.some((r) => r.includes(id) && r.includes(POPULATION[id])),
                    `${id} in ${rows.join(" | ")}`,
                );
        },
        "the clicked row's sample s07 is selected, and drawn as selected": async (g) => {
            const r = await g.session((s) => {
                const layer = s.styles.list().find((l) => l.name === "Selected" && l.target === "node");
                return {
                    nodes: [...s.selection.nodes].map(String),
                    drawn: layer ? s.styles.counts(layer.id).matched : null,
                };
            });
            assert.deepEqual(r, { nodes: ["s07"], drawn: 1 });
        },
        "the Legend lists the Louvain group colors and the degree size scale": async (g) =>
            legendLists(g, ["Louvain", "Degree"], ["node.color", "node.size"]),
        "with the cross-population edges out there are 3 components": async (g) =>
            assert.equal(await g.session((s) => s.data.statistics({ scope: "visible" }).components.count), 3),
        "Louvain finds the 3 populations": async (g) => {
            const groups = await groupsOf(g, "louvain");
            assert.equal(groups.length, 3, JSON.stringify(groups));
            for (const m of groups)
                assert.equal(new Set(m.map((id) => POPULATION[id])).size, 1, JSON.stringify(groups));
        },
        "color binds the Louvain group and size binds degree": async (g) => {
            assert.match(JSON.stringify((await binding(g, "node.color"))?.by), /louvain/i);
            assert.match(JSON.stringify((await binding(g, "node.size"))?.by), /degree/i);
        },
    },

    pending: [
        {
            step: 1,
            action: "Build a network from a distance or similarity matrix (k nearest neighbors or a threshold)",
            reason: "similarity-graph-construction (missing): capability similarity-graph-construction is missing in the app",
        },
        {
            step: 2,
            action: "Find communities with Walktrap, Infomap or Fast-Greedy",
            reason: "community-detection (missing): Walktrap, Infomap and Fast-Greedy are not offered",
        },
        {
            step: 4,
            action: "Show communities at several k side by side on one shared layout with linked cameras",
            reason: "comparison-view (missing): no side-by-side or overlaid comparison",
        },
    ],
    knownBugs: [],
};
