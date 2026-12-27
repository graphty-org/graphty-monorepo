/**
 * W236 Statistical Network Analysis in R (statnet and igraph): the network a statistician exported
 * from R, with Degree run, the fitted tie probabilities joined onto its edges, nodes colored by role
 * and edges as wide as their probability. The notebook widget and the triad census are missing.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W236.
 * fixtures/tie-probabilities.csv has one row per edge of volunteers.graphml (source, target, p_tie);
 * the highest, 0.95, is on v20-v22. simulated.graphml is not made: the observed versus simulated
 * comparison is not prepared.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { bindStyle, fixturePath, legendShows } from "../prepare-data.mjs";
import { hideRunLayers, joinSuggested, resultValues, runFor, showLegend, legendNames } from "../prepare-analysis.mjs";

export default {
    id: "W236",
    name: "Statistical Network Analysis in R (statnet and igraph)",
    data: "volunteers.graphml (24 nodes, 63 edges) from design/ui/studio/tool/files/, fixtures/tie-probabilities.csv (63 rows)",

    async prepare(p) {
        await p.openFile("volunteers.graphml");
        const degree = await runFor(p, "degree", "Degree");
        // the Degree run's own color layer sits above the Everything layer and would paint over the
        // role colors, so the statistician switches it off
        await hideRunLayers(p, [degree]);
        const join = await joinSuggested(
            p,
            "tie-probabilities.csv",
            readFileSync(fixturePath("tie-probabilities.csv"), "utf8"),
            { columns: ["p_tie"] },
        );
        assert.deepEqual(join, { shape: "edge-values", matched: 63, notInGraph: 0 }, "the table names every edge");
        await p.session((s) => s.config.set({ data: { knownFields: { edgeWeightMeaning: "strength" } } }));
        await bindStyle(p, "node.color", "role");
        await bindStyle(p, "edge.width", { column: { kind: "edge", name: "p_tie" } });
    },

    async walk(u) {
        await u.step("3. Read the legend card the styling drew", () =>
            showLegend(u, ["Color: role", "Edge width: p_tie"]),
        );
    },

    checks: {
        "the legend names the role colors and the p_tie width": async (g) => {
            await legendNames(g, ["Color: role", "Edge width: p_tie"]);
            await legendShows(g, [
                ["node.color", "role"],
                ["edge.width", "p_tie"],
            ]);
        },
        "still 63 edges, each carrying p_tie": async (g) => {
            const edges = await g.session((s) => s.data.edges().map((e) => e.p_tie));
            assert.equal(edges.length, 63);
            assert.ok(
                edges.every((v) => typeof v === "number"),
                JSON.stringify(edges),
            );
        },
        "the edge with the highest p_tie is the widest": async (g) => {
            const widths = await g.session((s) =>
                s.data.edges().map((e) => ({
                    pair: `${e.source}-${e.target}`,
                    p: e.p_tie,
                    w: s.styles.explain({ edge: e.id }).merged["edge.width"],
                })),
            );
            const widest = widths.reduce((a, b) => (b.w > a.w ? b : a));
            assert.equal(widest.pair, "v20-v22", JSON.stringify(widest));
            assert.ok(widths.filter((x) => x.w === widest.w).length === 1, "one widest edge");
        },
        "two volunteers with different roles get different colors": async (g) => {
            const colors = await g.session((s) => {
                const byRole = {};
                for (const n of s.data.nodes()) byRole[n.role] ??= n.id;
                return Object.values(byRole).map((id) =>
                    JSON.stringify(s.styles.explain({ node: id }).merged["node.color"]),
                );
            });
            assert.ok(colors.length >= 2);
            assert.notEqual(colors[0], colors[1]);
        },
        "every node carries Degree": async (g) => {
            const values = await resultValues(g, "degree");
            assert.deepEqual(
                Object.entries(values).filter(([, v]) => typeof v !== "number"),
                [],
            );
        },
    },

    pending: [
        {
            step: 1,
            action: "Display the graph inside an R or Python notebook",
            reason: "show-the-graph-in-a-notebook is missing",
        },
        {
            step: 2,
            action: "Count triads and motifs (triad census)",
            reason: "search-for-a-pattern is missing: only Every route exists",
        },
    ],
    knownBugs: [],
};
