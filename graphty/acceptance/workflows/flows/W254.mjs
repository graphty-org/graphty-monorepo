/**
 * W254 Single-Cell kNN Graph, Leiden Clusters and PAGA: 300 cells in 4 blocks, each linked to 8
 * others (fixtures/knn-edges.csv), with UMAP positions, sample and batch (fixtures/knn-cells.csv),
 * clustered with Leiden at two resolutions and colored by batch. The walk selects one cluster to
 * read its cells in the table, then filters to one sample.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W254.
 */
import assert from "node:assert/strict";

import { hideRunLayers } from "../prepare-analysis.mjs";
import { bindStyle, loadTables, look, runAlgorithm } from "../prepare-data.mjs";
import { filterDone, filterStep, filterValues, find, newFilter, table } from "../steps.mjs";

let lowRun = null;
// the Find box rule for the resolution 0.5 Leiden group of the first cell, C001
let clusterRule = null;

export default {
    id: "W254",
    name: "Single-Cell kNN Graph, Leiden Clusters and PAGA",
    data: "fixtures/knn-edges.csv (300 cells, 2,400 links) and fixtures/knn-cells.csv (sample, batch, umap_x, umap_y)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "knn-cells.csv",
            edges: "knn-edges.csv",
            roles: {
                nodes: { key: "id", x: "umap_x", y: "umap_y" },
                edges: { source: "cell_i", target: "cell_j", weight: "weight" },
            },
            directed: false,
        });
        lowRun = await runAlgorithm(p, "leiden", "Leiden", { resolution: 0.5 });
        const highRun = await runAlgorithm(p, "leiden", "Leiden", { resolution: 1.5 });
        await bindStyle(p, "node.color", "batch");
        // each run's group layers sit above the Everything layer and would paint the Leiden groups
        // over the batch colors: the reader switches them off, as the Style tree's switch does
        await hideRunLayers(p, [lowRun, highRun]);
        clusterRule = await p.session(
            (s, id) => `= ${s.results.path(id, "group")} == \`${s.results.get(id).node("C001").group}\``,
            lowRun,
        );
    },

    async walk(u) {
        await u.step("12. Select one Leiden cluster and see its cells in the table", async () => {
            // the find box selects every match of a rule
            await find(u, clusterRule);
            // the toolbar's Table: Shift+T pressed now would be typed into the Find box, which keeps focus
            await table(u, "Nodes");
        });
        await u.step("13. Filter to one sample", async () => {
            await newFilter(u, "nodes", "All");
            await filterStep(u, "sample", "Keep");
            await filterValues(u, "sample", ["s1"]);
            await filterDone(u);
        });
    },

    checks: {
        "the selection is exactly one Leiden group's members, from both batches, in the table": async (g) => {
            const { selected, members, batches } = await g.session((s, id) => {
                const r = s.results.get(id);
                const sel = [...s.selection.nodes].map(String).sort();
                const group = JSON.stringify(r.node(sel[0]));
                return {
                    selected: sel,
                    members: s.data
                        .nodes()
                        .filter((n) => JSON.stringify(r.node(n.id)) === group)
                        .map((n) => String(n.id))
                        .sort(),
                    batches: [...new Set(sel.map((id) => s.data.node(id).batch))].sort(),
                };
            }, lowRun);
            assert.ok(selected.length > 1);
            assert.deepEqual(selected, members);
            assert.deepEqual(batches, ["b1", "b2"]);
            const table = g.page.getByRole("region", { name: "Table", exact: true });
            assert.ok(
                await table
                    .getByRole("tab", { name: /^Nodes/ })
                    .first()
                    .isVisible(),
                "the Table dock is open",
            );
            assert.ok(
                await table.getByRole("columnheader", { name: /batch/ }).first().isVisible(),
                "the table shows the batch column",
            );
        },
        "the card keeps 150 of 300 cells, all from sample s1": async (g) => {
            const shown = await g.session((s) => s.data.nodes({ scope: "visible" }).map((n) => n.sample));
            assert.equal(shown.length, 150);
            assert.deepEqual([...new Set(shown)], ["s1"]);
        },
        "the graph is 300 cells and 2,400 links at the UMAP positions": async (g) => {
            const { n, e, at } = await g.session((s) => ({
                n: s.data.nodes({ scope: "graph" }).length,
                e: s.data.edges({ scope: "graph" }).length,
                at: s.data
                    .nodes({ scope: "graph" })
                    .map((x) => [x.id, x.umap_x, x.umap_y, s.positions.get(x.id).x, s.positions.get(x.id).y]),
            }));
            assert.deepEqual({ n, e }, { n: 300, e: 2400 });
            // the fixed layout spreads data positions closer than its spacing (3 scene units) apart by
            // one factor for the whole graph, keeping their proportions (graphty-element
            // FixedLayoutEngine.ts); kNN neighbors in UMAP are that close, so each position is the
            // column times that factor
            const widest = at.reduce((a, b) => (Math.abs(b[1]) > Math.abs(a[1]) ? b : a));
            const factor = widest[3] / widest[1];
            assert.ok(factor >= 1, `spread factor ${factor}`);
            const off = at
                .filter(
                    ([, ux, uy, x, y]) =>
                        Math.abs(x - factor * ux) > 1e-4 * factor || Math.abs(y - factor * uy) > 1e-4 * factor,
                )
                .map(([id, ux, uy, x, y]) => `${id}: ${x},${y} vs ${ux},${uy} x ${factor}`);
            assert.deepEqual(off, []);
        },
        "two Leiden runs record 0.5 and 1.5; the 0.5 run's 4 groups are the 4 blocks": async (g) => {
            const { res, groups } = await g.session((s, id) => {
                const r = s.results.get(id);
                const of = {};
                for (const n of s.data.nodes({ scope: "graph" })) {
                    const k = JSON.stringify(r.node(n.id));
                    const num = Number(String(n.id).slice(1));
                    const blockOf = [100, 180, 250, 300].findIndex((end) => num <= end);
                    of[k] ??= new Set();
                    of[k].add(blockOf);
                }
                return {
                    res: s.runs
                        .list()
                        .filter((x) => x.algorithm === "leiden")
                        .map((x) => x.params?.resolution ?? x.record?.params?.resolution)
                        .sort(),
                    groups: Object.values(of).map((set) => [...set]),
                };
            }, lowRun);
            assert.deepEqual(res, [0.5, 1.5]);
            assert.equal(groups.length, 4);
            for (const b of groups) assert.equal(b.length, 1, "a group holds one block");
        },
        "node color has the 2 batch values, both in every 0.5 group": async (g) => {
            const colors = await look(g, "node", "node.color");
            assert.equal(new Set(Object.values(colors)).size, 2);
            const groupOf = await g.session(
                (s, id) => Object.fromEntries(s.data.nodes().map((n) => [n.id, s.results.get(id).node(n.id).group])),
                lowRun,
            );
            const per = new Map();
            for (const [id, group] of Object.entries(groupOf))
                per.set(group, (per.get(group) ?? new Set()).add(colors[id]));
            for (const [group, seen] of per) assert.equal(seen.size, 2, `group ${group} holds both batches`);
        },
        "the sources name both files": async (g) => {
            // a node file and an edge file are one load (one source) that read two tables: the
            // files' names are its tables, each with the rows it held; the source's own name is
            // whatever the loader called it
            const tables = await g.session((s) =>
                Object.fromEntries(
                    s.data.sources().flatMap((x) => x.tables.map((t, i) => [t, x.tableRows?.[i] ?? null])),
                ),
            );
            assert.deepEqual(tables, { "knn-cells.csv": "nodes", "knn-edges.csv": "edges" });
        },
    },

    pending: [
        {
            step: 2,
            action: "Build the kNN graph from an embedding",
            reason: "missing: capability similarity-graph-construction: no kNN builder",
        },
        {
            step: 7,
            action: "Graph iLISI/cLISI and kBET",
            reason: "missing: capability homophily-mixing: no mixing metrics",
        },
        {
            step: 8,
            action: "Marker dot plot per cluster",
            reason: "missing: capability cluster-marker-panel: no dot plot; marker column coloring only",
        },
        {
            step: 9,
            action: "Compare clusterings across resolutions",
            reason: "compare-networks-side-by-side (pending: missing): Missing in the app and graphty-element.",
        },
        {
            step: 10,
            action: "Clustering stability",
            reason: "check-result-stability (pending: element-only): graphty-element has runs.stability and runs.sweep; no app control reaches them.",
        },
        {
            step: 11,
            action: "Collapse clusters into a coarse graph",
            reason: "collapse-a-group (pending: assistant only): Only the AI Assistant reaches group collapse (graphty-element's collapse); no form or menu does. The node menu's Collapse undoes a server Expand, not a grouping.",
        },
    ],
    knownBugs: [
        {
            // the fixed layout spreads data positions by one factor read from the median edge of the
            // graph it is built over (FixedLayoutEngine.ts spreadFor). With Shown nodes only on, the
            // sample filter rebuilds it over the 150 shown cells, whose median edge is shorter, so they
            // are redrawn at 1.443 x UMAP while the hidden cells keep 1.402 x UMAP
            check: "the graph is 300 cells and 2,400 links at the UMAP positions",
            bug: 11716,
        },
    ],
};
