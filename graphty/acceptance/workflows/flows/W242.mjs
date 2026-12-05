/**
 * W242 Several Sites or Time Points per Protein on a STRING Network: per-protein site values
 * (fixtures/yeast-sites.csv) joined onto the yeast galactose network, filtered to the 25
 * significant proteins, grouped, laid out and windowed to the first time point. The walk shows the
 * legend.
 *
 * Against the plan: the time window never hides anything (graphty-element's visibility ignores
 * it, common.json move-the-timeline-window), so the 10 proteins first seen at time point 1 are
 * read as what the element counts inside its window (session.time.inside), not as the visible nodes.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W242.
 */
import assert from "node:assert/strict";

import { legendNames } from "../prepare-analysis.mjs";
import { applyLayout, cardCount, filterCard, joinOntoNodes, layoutOf, runAlgorithm } from "../prepare-data.mjs";
import { legend } from "../steps.mjs";

// the join's report, as the join screen shows it
let joinReport = null;

export default {
    id: "W242",
    name: "Several Sites or Time Points per Protein on a STRING Network",
    data: "yeast-galactose.graphml (331 genes, 361 interactions) and fixtures/yeast-sites.csv (40 genes of it and 3 ids not in it)",

    async prepare(p) {
        await p.openFile("yeast-galactose.graphml");
        // add-a-second-source and join-columns-onto-nodes: one load of the table, joined on id
        joinReport = await joinOntoNodes(p, "yeast-sites.csv", "id", ["site_log_ratios", "adj_p", "first_seen"]);
        await filterCard(p, {
            name: "Significant sites",
            side: "nodes",
            steps: [{ op: "keep", rule: { kind: "range", attribute: "data.adj_p", max: 0.01 } }],
        });
        await runAlgorithm(p, "louvain", "Louvain");
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        await p.session(async (s) => {
            await s.time.setField({ nodes: { start: "data.first_seen" } });
            // a window's end is the first instant past it, so time point 1 alone is 1 to 2
            await s.time.window({ from: 1, to: 2 });
        });
    },

    async walk(u) {
        await u.step("10. Show the legend", () => legend(u));
    },

    checks: {
        "the Legend region lists the Louvain group colors": async (g) => {
            await legendNames(g, ["Louvain", "Group 1"]);
            const louvain = await g.session((s) => {
                const run = s.runs.list().findLast((each) => each.algorithm === "louvain");
                return s.styles.legend().filter((b) => b.channel === "node.color" && b.runId === run?.id).length;
            });
            assert.ok(louvain > 0, "graphty-element's legend has a node color block of the Louvain run");
        },
        "the join matched 40 rows and left out NOTAGENE1-3": async (g) => {
            assert.deepEqual(
                { matched: joinReport.matched, notInGraph: joinReport.notInGraph },
                { matched: 40, notInGraph: 3 },
            );
            // every node of the graph, not only the 25 the Significant sites filter shows
            const joined = await g.session(
                (s) => s.data.nodes({ scope: "graph" }).filter((n) => n.adj_p !== undefined).length,
            );
            assert.equal(joined, 40);
            const notIn = await g.session((s) =>
                ["NOTAGENE1", "NOTAGENE2", "NOTAGENE3"].filter((id) => s.data.node(id) !== undefined),
            );
            assert.deepEqual(notIn, [], "the 3 unknown ids are not nodes");
        },
        "the filter card shows 25 of the 331 nodes": async (g) => {
            assert.deepEqual(await cardCount(g, "nodes"), { shown: 25, total: 331 });
            assert.equal(await g.session((s) => s.data.nodes({ scope: "visible" }).length), 25);
        },
        "every shown protein carries its site values and a Louvain group": async (g) => {
            const shown = await g.session((s) => {
                const run = s.runs.list().findLast((each) => each.algorithm === "louvain");
                const r = run && s.results.get(run.id);
                return s.data.nodes({ scope: "visible" }).map((n) => ({
                    id: n.id,
                    sites: n.site_log_ratios,
                    group: r?.node(n.id)?.group,
                }));
            });
            for (const n of shown) {
                assert.equal(String(n.sites ?? "").split(" ").length, 3, `${n.id} carries 3 site values`);
                assert.ok(n.group !== undefined && n.group !== null, `${n.id} has a group`);
            }
        },
        "the time window holds exactly the 10 significant proteins first seen at time point 1": async (g) => {
            const { field, window, inside, want } = await g.session((s) => {
                const cur = s.time.current;
                return {
                    field: s.time.field?.nodes?.start,
                    window: cur && [cur.from, cur.to],
                    // what graphty-element draws as inside the window, after every filter
                    inside: s.time.inside?.nodes,
                    want: s.data.nodes({ scope: "visible" }).filter((n) => n.first_seen === 1).length,
                };
            });
            assert.deepEqual(
                { field, window, inside, want },
                { field: "data.first_seen", window: [1, 2], inside: 10, want: 10 },
            );
        },
        "the layout is force with seed 1": async (g) =>
            assert.deepEqual(await layoutOf(g), {
                id: "force",
                seed: 1,
            }),
    },

    pending: [
        {
            step: 2,
            action: "Keep several site rows per protein from a long table (one row per site)",
            reason: "missing: a join keeps one row per key; per-site values arrive only pre-packed into one cell",
        },
        {
            step: 5,
            action: "Draw a donut ring per node, one slice per site or time point",
            reason: "draw-node-pie-charts (pending: experiment and open PR): Needs the file-styles experiment and open PR 10588 (a node chart replaces the node's shape), not on master.",
        },
    ],
    knownBugs: [],
};
