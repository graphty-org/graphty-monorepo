/**
 * W3006 Asset Correlation Trees Over Rolling Windows: three minimum spanning trees of 12 assets
 * (one per half-year window, each edge dated by its window's start), the assets' sectors joined
 * onto them, the edges' window_start declared as time, a six-month window on the first tree stepping
 * by quarter, a seeded ForceAtlas2 layout, node color by sector and Degree. The walk opens the
 * Timeline, sets results to rerun as the window moves, steps forward three quarters to the crisis
 * window, where the Degree ranking is read again, and shows the legend. Prices, correlations, side
 * by side windows and a per-window table are pending.
 *
 * The time window never hides anything (graphty-element's visibility leaves it to a layer), so the
 * tree's 11 edges are counted inside the window (session.time.inside), not as visible edges.
 *
 * Data: fixtures/asset-tree-edges.csv (33 edges: windows 2020-01-01, 2020-07-01, 2021-01-01; A01 the
 * hub of the first, A05 the center of a star in the third) and fixtures/asset-sectors.csv, built into
 * fixtures/asset-trees.graphty.json by fixtures/build-law-genealogy-evidence-projects.mjs.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-16.json, W3006.
 */
import assert from "node:assert/strict";

import { run } from "../fixtures/prepared-state.mjs";
import { hideRunLayers, legendNames } from "../prepare-analysis.mjs";
import { bindStyle } from "../prepare-data.mjs";
import { canvasTool, legend } from "../steps.mjs";

/** The Degree run's id and its top asset in the first window, set in the prepare. */
const SAVED = {};

/**
 * For checks: the asset ranked first by the latest Degree result, and its value.
 * @param g the readers
 * @returns [id, value] of the first and the second
 */
const ranking = (g) =>
    g.session((s) => {
        const runId = s.runs.list().findLast((r) => r.algorithm === "degree").id;
        const path = s.results.path(runId);
        return s.data
            .nodes()
            .map((n) => [String(n.id), s.styles.valueAt({ node: n.id }, path)])
            .sort((a, b) => b[1] - a[1])
            .slice(0, 2);
    });

export default {
    id: "W3006",
    name: "Asset Correlation Trees Over Rolling Windows",
    data: "fixtures/asset-trees.graphty.json: 12 assets with sector and industry, 33 tree edges dated by window_start",

    async prepare(p) {
        await p.openProject("asset-trees.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [12, 33]);
        await p.session(async (s) => {
            await s.time.setField({ edges: { start: "data.window_start" } }, { asDates: true });
            await s.time.setSettings({ step: "quarter" });
            await s.time.window({ from: s.time.parse("2020-01-01"), to: s.time.parse("2020-06-30") });
            await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
            await s.layout.settle();
        });
        await bindStyle(p, "node.color", "sector");
        SAVED.degree = await run(p, "degree", "Degree");
        // the run's color layer paints over the sector binding (and keeps it off the legend); the
        // reader switches it off, and a rerun keeps the run's id and so its layers as they are
        await hideRunLayers(p, [SAVED.degree]);
        SAVED.first = await p.session((s, id) => {
            const path = s.results.path(id);
            return s.data
                .nodes()
                .map((n) => [String(n.id), s.styles.valueAt({ node: n.id }, path)])
                .sort((a, b) => b[1] - a[1])[0][0];
        }, SAVED.degree);
    },

    async walk(u) {
        const dock = u.page.getByRole("region", { name: "Timeline" });
        await u.step("3. Open the Timeline and set results to rerun as the window moves", async () => {
            await u.click(canvasTool(u, "Timeline"));
            await dock.waitFor();
            await u.click(dock.getByRole("button", { name: "Timeline settings" }));
            await u.page.getByText("Rerun", { exact: true }).click();
            await u.key("Escape");
        });
        await u.step("4. Step to the crisis window and read the ranking again", async () => {
            // Three quarters reach Oct 2020 - Mar 2021, which holds the third tree (2021-01-01); the
            // data ends there, so the Timeline disables Step forward instead of a fourth step.
            for (let i = 0; i < 3; i++) await u.click(dock.getByRole("button", { name: "Step forward", exact: true }));
        });
        await u.step("7. Show the legend for the figure", () => legend(u));
    },

    checks: {
        "results rerun as the window moves": async (g) =>
            assert.equal(await g.session((s) => s.time.settings.results), "rerun"),
        "the window holds the third tree (2021-01-01) and not the second, with its 11 edges inside": async (g) => {
            const t = await g.session((s) => {
                const [from, to] = [Number(s.time.current.from), Number(s.time.current.to)];
                return {
                    third: from <= s.time.parse("2021-01-01") && to >= s.time.parse("2021-01-01"),
                    second: from <= s.time.parse("2020-07-01"),
                    edges: s.time.inside?.edges,
                };
            });
            assert.deepEqual(t, { third: true, second: false, edges: 11 });
            const forward = g.page
                .getByRole("region", { name: "Timeline" })
                .getByRole("button", { name: "Step forward", exact: true });
            assert.equal(await forward.isDisabled(), true, "the window is at the end of the data");
        },
        "Degree reran for the window: A05 tops it now, where A01 did in the first window": async (g) => {
            assert.equal(SAVED.first, "A01");
            const [top, next] = await ranking(g);
            assert.equal(top[0], "A05");
            assert.equal(top[1], 11);
            assert.ok(top[1] > next[1]);
        },
        "the key card lists the three sectors": (g) => legendNames(g, ["Tech", "Energy", "Finance"]),
        "12 assets, node color bound to sector": async (g) => {
            const r = await g.session((s) => ({
                nodes: s.data.nodes().length,
                color: JSON.stringify(
                    s.styles.list().find((l) => l.name === "Everything" && l.target === "node").encode["node.color"],
                ),
            }));
            assert.equal(r.nodes, 12);
            assert.match(r.color, /sector/);
        },
    },

    pending: [
        {
            step: 1,
            action: "Load daily prices and compute log returns",
            reason: "missing capability correlation-filtered-graphs",
        },
        {
            step: 2,
            action: "Correlate per rolling window and build the minimum spanning tree per window",
            reason: "pending shared step build-a-network-from-a-matrix (missing)",
        },
        {
            step: 5,
            action: "Compare a calm window with a crisis window side by side",
            reason: "pending shared step compare-networks-side-by-side (missing)",
        },
        {
            step: 6,
            action: "Export the measures of every window as one table",
            reason: "pending shared step export-per-window-metrics",
        },
    ],
    knownBugs: [
        // A run reads the visible graph, which a time window never narrows, so Degree in the first
        // window and its rerun after each step both count all three trees' edges (A05 tops both)
        { check: "Degree reran for the window: A05 tops it now, where A01 did in the first window", bug: 11098 },
    ],
};
