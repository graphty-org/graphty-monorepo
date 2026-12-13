/**
 * W270 Embeddings Against Communities and Labels: 200 nodes in 4 communities
 * (fixtures/embed-edges.csv) drawn at their UMAP positions (fixtures/embed-nodes.csv), grouped by
 * Louvain and colored by label; three communities hold one label each and the fourth mixes two.
 * The walk shows the legend and selects the mixed group to read its label mix.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W270.
 */
import assert from "node:assert/strict";

import { hideRunLayers } from "../prepare-analysis.mjs";
import { bindStyle, legendShows, loadTables, look, runAlgorithm } from "../prepare-data.mjs";
import { find, legend } from "../steps.mjs";

// the Find box rule for the Louvain group of E151, the community that mixes two labels
let mixedRule = null;

export default {
    id: "W270",
    name: "Embeddings Against Communities and Labels",
    data: "fixtures/embed-edges.csv (200 nodes, 600 edges in 4 communities) and fixtures/embed-nodes.csv (umap_x, umap_y, label)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "embed-nodes.csv",
            edges: "embed-edges.csv",
            roles: { nodes: { key: "id", x: "umap_x", y: "umap_y" }, edges: { source: "source", target: "target" } },
            directed: false,
        });
        const louvain = await runAlgorithm(p, "louvain", "Louvain");
        await bindStyle(p, "node.color", "label");
        // the run's own group colors sit above the Everything layer and paint over the label binding
        await hideRunLayers(p, [louvain]);
        mixedRule = await p.session(
            (s, id) => `= ${s.results.path(id, "group")} == \`${s.results.get(id).node("E151").group}\``,
            louvain,
        );
    },

    async walk(u) {
        await u.step("5. Show the legend", () => legend(u));
        await u.step("6. Select one Louvain group and read its label mix", () => find(u, mixedRule));
    },

    checks: {
        "the selected group holds two labels, and every other group one": async (g) => {
            const { selected, mix } = await g.session((s) => {
                const r = s.runs.list().find((run) => run.algorithm === "louvain").result;
                const labels = {};
                for (const n of s.data.nodes()) {
                    const group = r.node(n.id).group;
                    labels[group] ??= new Set();
                    labels[group].add(n.label);
                }
                const sel = [...s.selection.nodes];
                return {
                    selected: [...new Set(sel.map((id) => s.data.node(id).label))].sort(),
                    mix: Object.values(labels)
                        .map((set) => set.size)
                        .sort(),
                };
            });
            assert.deepEqual(selected, ["delta", "gamma"]);
            assert.deepEqual(mix, [1, 1, 1, 2]);
        },
        "the inspector Summary counts the selection": async (g) => {
            const n = await g.session((s) => s.selection.nodes.length);
            assert.equal(n, 50);
            assert.match(await g.page.getByRole("complementary", { name: "Inspector" }).innerText(), /\b50\b/);
        },
        "the Legend region lists the 4 label colors": async (g) => {
            await legendShows(g, [["node.color", "label"]]);
            const text = await g.page.getByRole("region", { name: "Legend" }).innerText();
            for (const l of ["alpha", "beta", "gamma", "delta"]) assert.match(text, new RegExp(l));
        },
        "the nodes sit at their UMAP positions with 4 label colors": async (g) => {
            const at = await g.session((s) =>
                s.data
                    .nodes({ scope: "graph" })
                    .map((n) => [n.id, n.umap_x, n.umap_y, s.positions.get(n.id).x, s.positions.get(n.id).y]),
            );
            // the fixed layout spreads data positions closer than its spacing (3 scene units) apart by one
            // factor for the whole graph, keeping their proportions (graphty-element FixedLayoutEngine.ts,
            // spreadFor); UMAP coordinates are that close, so each position is the column times that factor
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
            assert.equal(new Set(Object.values(await look(g, "node", "node.color"))).size, 4);
        },
    },

    pending: [
        {
            step: 8,
            action: "Compare graph layout and embedding",
            reason: "compare-networks-side-by-side (pending: missing): Missing in the app and graphty-element.",
        },
    ],
    knownBugs: [],
};
