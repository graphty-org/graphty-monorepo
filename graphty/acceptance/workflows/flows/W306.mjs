/**
 * W306 Time-Sliced Evolution of a Research Field: two clusters of co-authorship that formed in turn,
 * joined by one bridge. Prepared: the edges' year declared as their time (in years), Leiden,
 * Betweenness, nodes colored by Leiden group, and a one-year window on 2010 (the timeline's step a
 * year, so a step has a known start to move from). The walk opens the Leiden result in Data >
 * Calculated to profile its groups, opens the Timeline and steps forward, and shows the legend.
 * Building one network per slice and tracking communities across slices are missing in the app.
 *
 * Data: fixtures/field-papers.csv (source,target,year; a1..a5 linked 2010..2014, b1..b5 linked
 * 2016..2020, the bridge a5-b1 in 2015; 10 nodes, 17 edges), undirected.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W306.
 */
import assert from "node:assert/strict";

import { hideRunLayers, legendNames, runFor, showLegend } from "../prepare-analysis.mjs";
import { bindStyle } from "../prepare-data.mjs";
import { canvasTool, place } from "../steps.mjs";

const PER_YEAR = [2, 2, 2, 1, 1, 1, 2, 2, 2, 1, 1];

export default {
    id: "W306",
    name: "Time-Sliced Evolution of a Research Field",
    data: "fixtures/field-papers.csv (source,target,year; 10 nodes, 17 edges, 2010 to 2020), undirected",

    async prepare(p) {
        await p.openFile("field-papers.csv");
        await p.session(async (s) => {
            await s.config.set({ data: { directed: false } });
            await s.time.setField({ edges: { start: "data.year", unit: "year" } });
        });
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [10, 17]);
        const leiden = await runFor(p, "leiden", "Leiden");
        const betweenness = await runFor(p, "betweenness", "Betweenness");
        await bindStyle(p, "node.color", { run: leiden });
        // the runs' own color layers sit above the Everything layer and would paint over the binding
        await hideRunLayers(p, [leiden, betweenness]);
        await p.session(async (s) => {
            await s.time.setSettings({ step: "year", mode: "sliding" });
            await s.time.window({ from: "2010-01-01T00:00:00Z", to: "2011-01-01T00:00:00Z" });
        });
    },

    async walk(u) {
        await u.step("5. Profile each cluster: size and members", async () => {
            await place(u, "Data");
            await u.page.getByRole("tab", { name: "Calculated", exact: true }).click();
            await u.page
                .getByRole("list", { name: "Results" })
                .getByRole("button", { name: /^Leiden/ })
                .first()
                .click();
            const panel = u.page.getByRole("complementary", { name: "Inspector" });
            await u.click(panel.getByRole("tab", { name: "Values", exact: true }));
            await panel
                .getByRole("button", { name: /^Group 1\b/ })
                .first()
                .waitFor();
            await panel
                .getByRole("button", { name: /^Group 2\b/ })
                .first()
                .waitFor();
        });
        const dock = u.page.getByRole("region", { name: "Timeline" });
        await u.step("8. Find bursts: read the year histogram and step the window", async () => {
            // the canvas toolbar's Timeline (T), pressed unless the dock is open
            const timeline = canvasTool(u, "Timeline");
            if ((await timeline.getAttribute("aria-pressed")) !== "true") await u.click(timeline);
            await dock.waitFor();
            await u.click(dock.getByRole("button", { name: "Step forward" }));
        });
        await u.step("10. Show the legend", () => showLegend(u));
    },

    checks: {
        "Leiden finds two groups of 5: a1..a5 and b1..b5": async (g) => {
            const groups = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "leiden");
                const path = s.results.path(run.id);
                const by = {};
                for (const n of s.data.nodes()) {
                    const group = s.styles.valueAt({ node: n.id }, path);
                    by[group] = [...(by[group] ?? []), String(n.id)];
                }
                return Object.values(by)
                    .map((ids) => ids.sort().join(" "))
                    .sort();
            });
            assert.deepEqual(groups, ["a1 a2 a3 a4 a5", "b1 b2 b3 b4 b5"]);
        },
        "the inspector lists the two groups, 5 nodes each": async (g) => {
            const panel = g.page.getByRole("complementary", { name: "Inspector" });
            for (const group of ["Group 1", "Group 2"])
                assert.match(
                    await panel
                        .getByRole("button", { name: new RegExp(String.raw`^${group}\b`) })
                        .first()
                        .innerText(),
                    /\b5\b/,
                );
        },
        "the years hold 2,2,2,1,1,1,2,2,2,1,1 edges for 2010..2020, and each Timeline bar equals graphty-element's bin":
            async (g) => {
                // the dock's bars are graphty-element's bins at the step that fits the dock's width (months
                // here, not the window's year); asked for as many bins as the dock drew, it picks the same step
                const shown = await g.page.getByRole("region", { name: "Timeline" }).getByRole("row").allInnerTexts();
                const counts = shown.map((t) => Number(t.split(/\t|\n/).at(-1).trim().replaceAll(",", "")));
                const { years, bins } = await g.session(
                    (s, n) => ({
                        years: s.time.bins({ step: "year" }).map((b) => b.edges),
                        bins: s.time.bins({ maxCount: n, scope: "all" }).map((b) => b.edges),
                    }),
                    counts.length,
                );
                assert.deepEqual(years, PER_YEAR);
                assert.deepEqual(counts, bins, JSON.stringify(shown));
                assert.equal(
                    counts.reduce((a, b) => a + b, 0),
                    17,
                );
            },
        "stepping moved the window from 2010 to 2011": async (g) =>
            assert.deepEqual(
                await g.session((s) => s.time.current && [Number(s.time.current.from), Number(s.time.current.to)]),
                [Date.parse("2011-01-01T00:00:00Z"), Date.parse("2012-01-01T00:00:00Z")],
            ),
        "Betweenness is highest at a5 and b1, the bridge's ends": async (g) => {
            const top = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "betweenness");
                const path = s.results.path(run.id);
                return s.data
                    .nodes()
                    .map((n) => [String(n.id), s.styles.valueAt({ node: n.id }, path)])
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 2)
                    .map(([id]) => id)
                    .sort();
            });
            assert.deepEqual(top, ["a5", "b1"]);
        },
        "the legend has one entry per Leiden group, in two distinct colors": async (g) => {
            const swatches = await g.session((s) =>
                (s.styles.legend().find((b) => b.channel === "node.color")?.swatches ?? []).map((w) => ({
                    name: String(w.name ?? w.value),
                    color: w.color,
                })),
            );
            assert.equal(swatches.length, 2, JSON.stringify(swatches));
            assert.equal(new Set(swatches.map((w) => w.color)).size, 2);
            await legendNames(
                g,
                swatches.map((w) => w.name),
            );
        },
    },

    pending: [
        {
            step: 3,
            action: "Build one network per time slice and merge the slices",
            reason: "network-collection-small-multiples (missing): no per-slice network collection or small multiples in the app",
        },
        {
            step: 9,
            action: "Track when communities formed, merged or split across slices",
            reason: "community-evolution-tracking (missing): no community matching across time slices",
        },
    ],
    knownBugs: [],
};
