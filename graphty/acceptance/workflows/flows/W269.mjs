/**
 * W269 View an Explainer Subgraph: an explainer's subgraph around predicted node N0
 * (fixtures/explainer-edges.csv, fixtures/explainer-nodes.csv with mask weights), node kind
 * declared, filtered to N0's two-hop neighborhood, edge width and node color by mask. The walk keeps
 * the important edges and shows the legend.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W269.
 */
import assert from "node:assert/strict";

import { bindStyle, legendShows, loadTables, look, rises } from "../prepare-data.mjs";
import { filterDone, filterRange, filterStep, legend, newFilter } from "../steps.mjs";

export default {
    id: "W269",
    name: "View an Explainer Subgraph",
    data: "fixtures/explainer-edges.csv (40 edges among 25 nodes around N0; 15 with mask >= 0.5) and fixtures/explainer-nodes.csv",

    async prepare(p) {
        await loadTables(p, {
            nodes: "explainer-nodes.csv",
            edges: "explainer-edges.csv",
            roles: { nodes: { key: "id" }, edges: { source: "src", target: "dst" } },
            directed: false,
        });
        await p.session(async (s) => {
            // declare-a-field-role: type as the nodes' Kind
            await s.data.setRole({ kind: "node", name: "type" }, "kind");
            // filter-to-a-neighborhood: the card "Filter to neighbors" adds (graphty/src/workspace/inspector/NodeValues.tsx)
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "neighborhood", seeds: ["N0"], depth: 2 },
            });
        });
        await bindStyle(p, "edge.width", "mask");
        await bindStyle(p, "node.color", "mask");
    },

    async walk(u) {
        await u.step("7. Keep edges above an importance threshold", async () => {
            await newFilter(u, "edges", "All");
            await filterStep(u, "mask", "Keep");
            await filterRange(u, "mask", { from: 0.5 });
            await filterDone(u);
        });
        await u.step("12. Show the legend", () => legend(u));
    },

    checks: {
        "15 edges with mask >= 0.5 are shown within N0's neighborhood": async (g) => {
            const shown = await g.session((s) => s.data.edges({ scope: "visible" }).map((e) => e.mask));
            assert.equal(shown.length, 15);
            assert.ok(shown.every((m) => m >= 0.5));
        },
        "the Legend region lists the mask color scale and the edge width by mask": (g) =>
            legendShows(g, [
                ["node.color", "mask"],
                ["edge.width", "mask"],
            ]),
        "edge width and node color follow mask": async (g) => {
            rises(
                await g.session((s) => s.data.edges()),
                await look(g, "edge", "edge.width"),
                (e) => e.mask,
                "edge width",
            );
            const [nodes, colors] = [await g.session((s) => s.data.nodes()), await look(g, "node", "node.color")];
            const lo = nodes.reduce((a, b) => (a.mask < b.mask ? a : b));
            const hi = nodes.reduce((a, b) => (a.mask > b.mask ? a : b));
            assert.notEqual(colors[lo.id], colors[hi.id]);
        },
    },

    pending: [
        {
            step: 8,
            action: "Keep the top-k edges by cumulative mask weight",
            reason: "partial: Top N by a result exists, but not top-k by a data column or by cumulative weight",
        },
    ],
    knownBugs: [],
};
