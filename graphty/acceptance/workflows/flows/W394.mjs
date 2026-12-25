/**
 * W394 Bayesian Convergence, Summary and Dated Tree: the summary tree (an edge-list stand-in, as
 * no tree reader exists) with support labels on its branches, then its tips placed on a map at
 * their sampling sites. The walk shows the legend. Trace logs, tree files, the tree-set overlay,
 * the time axis with HPD bars and ancestral-range pies are missing.
 *
 * The hierarchical (Tree) layout is given its required start node, R: the plan passes no
 * options, which the layout refuses (common.json, apply-a-layout).
 *
 * Data: fixtures/tree-edges.csv (14 branches), then lat and lon joined from fixtures/tree-tips.csv.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W394.
 */
import assert from "node:assert/strict";

import { bindStyle, joinOntoNodes } from "../prepare-data.mjs";
import { declareLocation, mapLayout } from "../prepare-analysis.mjs";
import { looks } from "../fixtures/process-map-state.mjs";
import { layout, layoutNow, legendByKey, legendLists, openTree } from "../fixtures/survey-flow-genetics-state.mjs";

export default {
    id: "W394",
    name: "Bayesian Convergence, Summary and Dated Tree",
    data: "fixtures/tree-edges.csv (From parent, To child, Weight length), directed, with lat and lon joined from fixtures/tree-tips.csv on id: 15 nodes, 14 branches",

    async prepare(p) {
        await openTree(p);
        await joinOntoNodes(p, "tree-tips.csv", "id", ["lat", "lon"]);
        await layout(p, "hierarchical", { start: "R" });
        await bindStyle(p, "edge.label", "support");
        await declareLocation(p);
        await mapLayout(p);
    },

    async walk(u) {
        await u.step("6. Show the legend (L)", () => legendByKey(u));
    },

    checks: {
        // the card gives a label binding no section by design: the drawn text is its own key
        // (graphty/src/workspace/canvas/legendWords.ts, TEXT_PART); graphty-element's legend holds it
        "the Legend is shown and graphty-element's legend holds the support label binding": async (g) => {
            await legendLists(g, []);
            const fields = await g.session((s) =>
                s.styles
                    .legend()
                    .filter((b) => b.channel === "edge.label" && b.kind !== "literal")
                    .map((b) => JSON.stringify(b.field?.path ?? null)),
            );
            assert.ok(
                fields.some((f) => f.includes("support")),
                JSON.stringify(fields),
            );
        },
        "inner branches label their support": async (g) => {
            const labels = await looks(g, "edge", "edge.label");
            const inner = await g.session((s) =>
                s.data
                    .edges()
                    .filter((e) => e.support !== "" && e.support !== undefined && e.support !== null)
                    .map((e) => [String(e.id), String(e.support)]),
            );
            assert.equal(inner.length, 6);
            for (const [id, v] of inner) assert.equal(String(labels[id]), v, id);
        },
        "on the map every tip with coordinates is placed": async (g) => {
            assert.equal((await layoutNow(g)).id, "location-map");
            const r = await g.session((s) =>
                s.data
                    .nodes()
                    .filter((n) => typeof n.lat === "number")
                    .map((n) => {
                        const at = s.positions.get(n.id);
                        return Boolean(at) && Number.isFinite(at.x) && Number.isFinite(at.y);
                    }),
            );
            assert.equal(r.length, 8);
            assert.ok(r.every(Boolean));
        },
    },

    pending: [
        {
            step: 1,
            action: "Check the MCMC trace for convergence (burn-in, ESS)",
            reason: "metric-histograms (missing): trace logs are out of the app's reach",
        },
        {
            step: 2,
            action: "Open the tree file (Newick or NEXUS) with support values and annotations",
            reason: "tree-import-and-axes (missing): capability tree-import-and-axes is missing in the app",
        },
        {
            step: 3,
            action: "Overlay thousands of sampled trees on shared tips (DensiTree)",
            reason: "tree-set-overlay (missing): capability tree-set-overlay is missing in the app",
        },
        {
            step: 4,
            action: "Draw a reversed time axis with HPD bars at nodes",
            reason: "tree-import-and-axes (missing): no time-scaled tree axis or HPD bars",
        },
        {
            step: 5,
            action: "Draw each node as a pie of ancestral range probabilities",
            reason: "node-glyph-charts (in-development): needs the file-styles experiment and an open pull request",
        },
    ],
    knownBugs: [],
};
