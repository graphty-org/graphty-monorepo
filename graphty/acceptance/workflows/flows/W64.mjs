/**
 * W64 Ranking Likely Source Cases in a TB Cluster: a candidate edge list scored outside the app (lower
 * score is likelier), source -> case. An investigator reads one case's candidates ranked by score,
 * keeps the best candidates by a score cut, and draws the inferred network top to bottom.
 *
 * The plant: t09 has three candidates scored 2, 5 and 9 and is the source of no candidate; every
 * case has at most one candidate scored 4 or less, 12 of the 28 edges in all.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W64.
 */
import assert from "node:assert/strict";

import { timeField, weightMeaning } from "../prepare.mjs";
import { bindStyle, loadTables } from "../prepare-data.mjs";
import {
    filterDone,
    filterRange,
    filterStep,
    find,
    follow,
    layeredLayout,
    newFilter,
    relativeStep,
    table,
    tableSort,
    useFilter,
} from "../steps.mjs";

export default {
    id: "W64",
    name: "Ranking Likely Source Cases in a TB Cluster",
    data: "fixtures/tb-cases.csv (15 cases) and fixtures/tb-candidates.csv (28 scored candidate edges)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "tb-cases.csv",
            edges: "tb-candidates.csv",
            roles: {
                nodes: { key: "id" },
                edges: { source: { column: "source" }, target: { column: "target" }, weight: "score" },
            },
            directed: true,
        });
        await weightMeaning(p, "distance");
        await timeField(p, "infectious_start", "infectious_end");
        // bind-an-edge-style-to-a-column, reversed so a low (likely) score draws wide
        await bindStyle(p, "edge.width", "score", { range: [16, 2] });
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [15, 28]);
    },

    async walk(u) {
        await u.step("2. Read one case's candidate sources ranked by score", async () => {
            await find(u, "t09");
            await u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("button", { name: /^Degree/ })
                .click();
            await follow(u, "In");
            await u.page.getByRole("group", { name: /^t09 and 3 connections/ }).waitFor();
            await newFilter(u, "edges");
            // the neighbor list selects t09's neighborhood, so the card names t09 itself
            await relativeStep(u, "Edges touching", "t09");
            await filterDone(u);
            const grid = (await table(u, "Edges")).getByRole("grid", { name: "Edges" });
            await tableSort(u, "score", "ascending");
            // the three rows into t09, by score, read before the score cut changes what is shown
            const rows = grid.getByRole("row");
            await rows
                .nth(1)
                .and(grid.getByRole("row", { name: /^t06 t09 .* 2$/ }))
                .waitFor();
            await rows
                .nth(2)
                .and(grid.getByRole("row", { name: /^t07 t09 .* 5$/ }))
                .waitFor();
            await rows
                .nth(3)
                .and(grid.getByRole("row", { name: /^t08 t09 .* 9$/ }))
                .waitFor();
        });
        await u.step("3. Keep only the best candidate per case by a score cut and read what is left", async () => {
            await useFilter(u, null, false);
            await newFilter(u, "edges");
            await filterStep(u, "score");
            await filterRange(u, "score", { to: 4 });
            await filterDone(u);
        });
        await u.step("4. Draw the inferred network top to bottom", () => layeredLayout(u, "TB"));
    },

    checks: {
        "every shown edge scores 4 or less, at most one into each case: 12 of 28": async (g) => {
            const edges = await g.session((s) => s.data.edges({ scope: "visible" }).map((e) => [e.target, e.score]));
            assert.equal(edges.length, 12);
            assert.ok(edges.every(([, score]) => score <= 4));
            assert.equal(new Set(edges.map(([t]) => t)).size, edges.length, "one candidate per case");
            assert.ok(
                await g.page
                    .getByRole("list", { name: "Filters" })
                    .getByRole("group", { name: /\b12 of 28 edges\b/ })
                    .isVisible(),
            );
        },
        "the layered layout places every source above its case": async (g) => {
            const st = await g.session((s) => ({
                layout: s.layout.id,
                edges: s.data
                    .edges({ scope: "visible" })
                    .map((e) => [e.source, e.target, s.positions.get(e.source).y, s.positions.get(e.target).y]),
            }));
            assert.equal(st.layout, "graphviz-dot");
            for (const [a, b, ya, yb] of st.edges) assert.ok(ya > yb, `${a} (${ya}) above ${b} (${yb})`);
        },
    },

    pending: [
        {
            step: 1,
            action: "Filter candidates and compute the four-part score inside the app",
            reason: "computed-attributes (no formula editor; Combine into a score sums only result columns, not data columns) and interval-overlap-edges",
        },
        {
            step: 5,
            action: "Re-run with alternative infectious-period lengths and see whether the top source changes",
            reason: "computed-attributes (score is precomputed; no in-app rescoring)",
        },
        {
            step: 6,
            action: "Rank venues by stay overlap with infectious periods",
            reason: "interval-overlap-edges (no edges from overlapping intervals)",
        },
        {
            step: 7,
            action: "Show score confidence as an uncertainty mark",
            reason: "uncertainty-encoding (no ready three-state or confidence mark)",
        },
    ],
    knownBugs: [],
};
