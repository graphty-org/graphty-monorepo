/**
 * W86 Internal-Link Audit and Migration Simulation: a site crawl's pages (section, sessions) and its
 * links (nav, footer and body links, followed or not), with footer and nofollow links filtered out
 * and PageRank and Louvain run. An SEO lead lists high-traffic pages with low PageRank, compares
 * communities with site sections, and loads the proposed crawl to see /pricing's PageRank rise.
 *
 * Where the plan differs from the app: the plan loads pages and links as one source. Replace with
 * file takes a whole source, and the proposed crawl is a links file only, so replacing a combined
 * source would drop the pages' columns. The pages open first (the base open) and the links are
 * added as a second source, so Replace with file swaps only the links.
 * The plant: /pricing has the second most sessions but a body link from one page only, so its
 * PageRank is below the median; the proposed crawl adds body links to it from the three nav pages
 * (the highest PageRank), which lifts it above the median.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W86.
 */
import assert from "node:assert/strict";

import { addSource, filterCard as addCard, runAlgorithm } from "../prepare-data.mjs";
import { layerAction, openResult, replaceSource, rerunResult, table, tableColumns, tableSort } from "../steps.mjs";

/**
 * /pricing's PageRank against the median of all pages, as graphty-element's result holds it.
 * @param s the session
 * @returns /pricing's PageRank and the median
 */
const pricingAgainstMedian = (s) => {
    const result = s.results.get(s.runs.list().find((r) => r.algorithm === "pagerank").id);
    const values = s.data
        .nodes({ scope: "graph" })
        .map((n) => result.node(n.id).value)
        .sort((a, b) => a - b);
    return { pricing: result.node("/pricing").value, median: (values[39] + values[40]) / 2 };
};

export default {
    id: "W86",
    name: "Internal-Link Audit and Migration Simulation",
    data: "fixtures/crawl-pages.csv (80 pages), fixtures/crawl-links.csv and fixtures/crawl-links-v2.csv",

    async prepare(p) {
        await p.openFile("crawl-pages.csv");
        await addSource(p, "crawl-links.csv");
        await p.session(async (s) => {
            await s.config.set({ data: { directed: true } });
        });
        await addCard(p, {
            name: "Clean links",
            side: "edges",
            steps: [
                { op: "except", rule: { kind: "categories", attribute: "data.position", values: ["footer"] } },
                { op: "except", rule: { kind: "expression", where: "data.follow == `false`" } },
            ],
        });
        await runAlgorithm(p, "pagerank", "PageRank");
        await runAlgorithm(p, "louvain", "Louvain");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes({ scope: "graph" }).length, s.data.edges({ scope: "graph" }).length]),
            [80, 625],
        );
        // the planted starting point: /pricing's PageRank sits below the median
        const before = await p.session(pricingAgainstMedian);
        assert.ok(before.pricing < before.median, `before: ${JSON.stringify(before)}`);
    },

    async walk(u) {
        await u.step("1. List high-traffic pages with low internal PageRank", async () => {
            const grid = (await table(u, "Nodes")).getByRole("grid", { name: "Nodes" });
            await tableColumns(u, ["PageRank", "sessions"]);
            await tableSort(u, "sessions", "descending");
            // /pricing is row 2 by sessions (the header row comes first)
            await grid
                .getByRole("row")
                .nth(2)
                .and(grid.getByRole("row", { name: /^\/pricing / }))
                .waitFor();
        });
        await u.step("2. Compare communities with site sections", async () => {
            await openResult(u, "Louvain");
            await layerAction(u, "Group 1", "Select what it paints", "Louvain");
            const inspector = u.page.getByRole("complementary", { name: "Inspector" });
            await inspector.getByRole("tab", { name: "Values", exact: true }).click();
            // the inspector moves to the PageRank rerun in step 3, so its Summary is read here
            const section = inspector.getByRole("group", { name: "section", exact: true });
            await section.waitFor();
            const counts = (await section.innerText()).match(/\d+/g).map(Number);
            const total = counts.reduce((a, b) => a + b, 0);
            assert.ok(Math.max(...counts) / total > 0.5, `Group 1's Summary reads ${await section.innerText()}`);
        });
        await u.step(
            "3. Simulate the migration's new links by loading the proposed crawl and rerunning PageRank",
            async () => {
                await replaceSource(u, "crawl-links-v2.csv", "crawl-links.csv");
                await rerunResult(u, "PageRank");
            },
        );
    },

    checks: {
        "the Clean links card hides every footer and nofollow link": async (g) =>
            assert.deepEqual(
                await g.session(
                    (s) =>
                        s.data
                            .edges({ scope: "visible" })
                            .filter((e) => e.position === "footer" || String(e.follow) === "false").length,
                ),
                0,
            ),
        "each Louvain group is dominated by one site section": async (g) => {
            const groups = await g.session((s) => {
                const result = s.results.get(s.runs.list().find((r) => r.algorithm === "louvain").id);
                const by = {};
                for (const n of s.data.nodes({ scope: "graph" })) {
                    const tally = (by[result.node(n.id).group] ??= {});
                    tally[n.section] = (tally[n.section] ?? 0) + 1;
                }
                return Object.values(by).map((tally) => Object.values(tally).sort((a, b) => b - a));
            });
            for (const counts of groups) {
                const total = counts.reduce((a, b) => a + b, 0);
                assert.ok(counts[0] / total > 0.5, `a group's largest section is ${counts[0]} of ${total}`);
            }
        },
        "after the proposed crawl /pricing's PageRank is above the median": async (g) => {
            const after = await g.session(pricingAgainstMedian);
            assert.ok(after.pricing > after.median, JSON.stringify(after));
        },
    },

    pending: [
        {
            step: 4,
            action: "Show the per-page PageRank difference between the two crawls",
            reason: "graph-diff (element-only): shared step diff-two-graph-versions is pending",
        },
        {
            step: 5,
            action: "Put the before and after graphs side by side as images",
            reason: "comparison-view: shared step compare-networks-side-by-side is pending",
        },
    ],
    knownBugs: [],
};
