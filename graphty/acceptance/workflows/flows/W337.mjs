/**
 * W337 Microbial Co-occurrence Network, Built and Thresholded with a Robustness Check: a taxon
 * association network at a strength cutoff, and the cutoff swept to see whether its modules hold.
 * Prepared: taxa and associations loaded (3 associations naming a taxon taxa.csv lacks left out,
 * their issue set aside), a "Cutoff 0.6" card keeping the healthy associations with
 * abs_coefficient 0.6 or more and p_adj under 0.05, a "No isolated taxa" card, node color by
 * phylum, edge color diverging around 0 by coefficient, edge width by abs_coefficient (bindings
 * have no absolute-value scale), a seeded force layout and Louvain. The walk sweeps the cutoff:
 * the Cutoff 0.6 card duplicated three times (More > Duplicate, each copy's abs_coefficient from
 * set to 0.4, 0.5 and 0.7, Done), then each cutoff switched on alone with the cards' Use boxes and
 * Louvain rerun (Data place > Calculated > Louvain > Rerun), ending at 0.7. A walk cannot read the
 * element between its steps, so the sweep table is checked through each card's own count (edges
 * fall as the cutoff rises) and the end state at 0.7. Zi / Pi keystones and comparing the two
 * conditions side by side are missing.
 *
 * Data: fixtures/microbe-taxa.csv (150 taxa in 6 phyla; the plan's taxa.csv name is taken in
 * fixtures/ by another test's data) and fixtures/taxa-associations.csv (1,200 rows; OTU001 --
 * OTU002 at 0.7 and OTU003 -- OTU004 at -0.7).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W337.
 */
import assert from "node:assert/strict";

import { runFor } from "../prepare-analysis.mjs";
import { bindStyle } from "../prepare-data.mjs";
import { filterCard, filterDone, filterRange, place, rerunResult } from "../steps.mjs";
import { card, loadWithRoles, looks, rowsOf } from "../fixtures/process-map-state.mjs";

const ROWS = rowsOf("taxa-associations.csv");
const TAXA = new Set(rowsOf("microbe-taxa.csv").map((r) => r.id));
/**
 * The associations a cutoff keeps, from the file.
 * @param cutoff the least abs_coefficient kept
 * @returns how many
 */
const kept = (cutoff) =>
    ROWS.filter(
        (r) =>
            TAXA.has(r.taxon_a) &&
            TAXA.has(r.taxon_b) &&
            r.condition === "healthy" &&
            Number(r.abs_coefficient) >= cutoff &&
            Number(r.p_adj) < 0.05,
    ).length;
const SWEEP = [0.4, 0.5, 0.6, 0.7];

export default {
    id: "W337",
    name: "Microbial Co-occurrence Network, Built and Thresholded with a Robustness Check",
    data: "fixtures/microbe-taxa.csv (150 taxa; Key id) and fixtures/taxa-associations.csv (From taxon_a, To taxon_b, Weight abs_coefficient), undirected, unmatched ends left out",

    async prepare(p) {
        await p.openFile("taxa-associations.csv");
        await loadWithRoles(p, {
            nodes: "microbe-taxa.csv",
            edges: "taxa-associations.csv",
            node: { key: "id" },
            // the weight is the association's strength: Louvain reads strengths and refuses a negative one
            edge: { source: "taxon_a", target: "taxon_b", weight: "abs_coefficient" },
            directed: false,
            unmatched: "leave-out",
        });
        await p.session(async (s) => {
            for (const issue of s.data.issues().filter((i) => i.code === "unknown-end"))
                await s.data.ignoreIssue(issue);
        });
        assert.deepEqual(
            await p.session((s) => s.data.count()),
            { nodes: 150, edges: 1197 },
            "the 3 rows to unknown taxa are left out",
        );
        await card(p, "Cutoff 0.6", "edges", [
            { op: "keep", rule: { kind: "categories", attribute: "data.condition", values: ["healthy"] } },
            { op: "keep", rule: { kind: "range", attribute: "data.abs_coefficient", min: 0.6 } },
            { op: "keep", rule: { kind: "range", attribute: "data.p_adj", max: 0.05 } },
        ]);
        await card(p, "No isolated taxa", "nodes", [{ op: "except", rule: { kind: "isolated" } }]);
        await bindStyle(p, "node.color", "phylum");
        await bindStyle(p, "edge.color", "coefficient", { midpoint: 0 });
        await bindStyle(p, "edge.width", "abs_coefficient");
        await p.session(async (s) => {
            await s.layout.set("force", { options: { seed: 1 } });
            await s.layout.settle();
        });
        await runFor(p, "louvain", "Louvain");
    },

    async walk(u) {
        await u.step(
            "9. Sweep the cutoff over 0.4, 0.5, 0.6, 0.7 by switching duplicated filter cards, rerunning Louvain at each",
            async () => {
                await place(u, "Data");
                const cutoffs = () =>
                    u.page.getByRole("list", { name: "Filters" }).getByRole("group", { name: /^Cutoff 0\.6/ });
                for (const [i, value] of [0.4, 0.5, 0.7].entries()) {
                    await filterCard(u, "Cutoff 0.6").first().getByRole("button", { name: "More" }).click();
                    await u.page.getByRole("menuitem", { name: /^Duplicate/ }).click();
                    await filterRange(u, "abs_coefficient", { from: value });
                    await filterDone(u);
                    await cutoffs()
                        .nth(i + 1)
                        .waitFor();
                }
                // every copy keeps the name "Cutoff 0.6" and a copy goes in above the card it was made
                // from, so each card is found by how many associations it keeps ("127 of 1,197
                // edges" at 0.7), which the file gives for each cutoff and which is the same on or off
                const cutoff = (value) =>
                    u.page
                        .getByRole("list", { name: "Filters" })
                        .getByRole("group", { name: new RegExp(String.raw`^Cutoff 0\.6, ${kept(value)} of `) });
                for (const at of SWEEP) {
                    for (const other of SWEEP) {
                        const box = cutoff(other).getByRole("checkbox", { name: "Use" });
                        if ((await box.isChecked()) !== (other === at)) await box.click();
                    }
                    await rerunResult(u, "Louvain");
                    await place(u, "Data");
                    await u.page.getByRole("tab", { name: "Sources", exact: true }).click();
                }
            },
        );
    },

    checks: {
        "the four cutoff cards hold 0.4, 0.5, 0.6 and 0.7, and only 0.7 is on": async (g) => {
            const cards = await g.session((s) =>
                s.visibility.conditions
                    .filter((c) => c.name === "Cutoff 0.6")
                    .map((c) => [
                        c.rule.branches[0].steps.find((st) => st.rule.attribute === "data.abs_coefficient").rule.min,
                        c.on !== false,
                    ])
                    .sort((a, b) => a[0] - b[0]),
            );
            assert.deepEqual(cards, [
                [0.4, false],
                [0.5, false],
                [0.6, false],
                [0.7, true],
            ]);
        },
        "each cutoff card keeps the file's associations, fewer as the cutoff rises": async (g) => {
            const counts = await g.session((s) => {
                const all = s.visibility.conditionCounts();
                return s.visibility.conditions
                    .filter((c) => c.name === "Cutoff 0.6")
                    .map((c) => [
                        c.rule.branches[0].steps.find((st) => st.rule.attribute === "data.abs_coefficient").rule.min,
                        all.find((x) => x.id === c.id)?.edges?.matched,
                    ])
                    .sort((a, b) => a[0] - b[0]);
            });
            assert.deepEqual(
                counts,
                SWEEP.map((c) => [c, kept(c)]),
            );
            assert.ok(kept(0.4) > kept(0.5) && kept(0.5) > kept(0.6) && kept(0.6) > kept(0.7));
        },
        "at 0.7 every shown association is healthy, at least 0.7 strong, with p_adj under 0.05": async (g) => {
            const edges = await g.session((s) => s.data.edges({ scope: "visible" }));
            assert.equal(edges.length, kept(0.7));
            for (const e of edges)
                assert.ok(e.condition === "healthy" && e.abs_coefficient >= 0.7 && e.p_adj < 0.05, JSON.stringify(e));
        },
        "a negative and a positive association differ in color, and -0.7 is as wide as 0.7": async (g) => {
            const r = await g.session((s) => {
                const find = (a, b) =>
                    s.data.edges().find((e) => [e.source, e.target].sort().join(" ") === `${a} ${b}`).id;
                const look = (id) => s.styles.explain({ edge: id }).merged;
                const pos = look(find("OTU001", "OTU002"));
                const neg = look(find("OTU003", "OTU004"));
                return {
                    colors: [pos["edge.color"]?.hex, neg["edge.color"]?.hex],
                    widths: [pos["edge.width"], neg["edge.width"]],
                };
            });
            assert.notEqual(r.colors[0], r.colors[1]);
            assert.equal(r.widths[0], r.widths[1]);
        },
        "Louvain was rerun on the 0.7 graph and is current": async (g) => {
            const r = await g.session((s) => {
                const run = [...s.runs.list()].reverse().find((x) => x.algorithm === "louvain");
                return {
                    status: run.status,
                    stale: run.stale,
                    // a Run's scope is a ResolvedScope: edges is the id set, edgeCount its size
                    edges: run.scope.edgeCount,
                    shown: s.data.edges({ scope: "visible" }).length,
                    modularity: s.results.get(run.id)?.graph?.modularity,
                };
            });
            assert.equal(r.status, "succeeded");
            assert.equal(r.stale, null);
            assert.equal(r.edges, r.shown);
            assert.equal(typeof r.modularity, "number");
        },
        "the edge colors are a diverging scale on coefficient": async (g) => {
            const color = await looks(g, "edge", "edge.color", "visible");
            assert.ok(new Set(Object.values(color)).size > 2);
        },
        "at 0.7 Louvain's modularity and group count equal an independent run over the same filter": async (g) => {
            const r = await g.session(async (s) => {
                const groupsOf = (run) => {
                    const path = s.results.path(run.id);
                    return new Set(
                        s.data
                            .nodes({ scope: "visible" })
                            .map((n) => JSON.stringify(s.styles.valueAt({ node: n.id }, path))),
                    ).size;
                };
                const app = s.runs.list().find((x) => x.algorithm === "louvain");
                const own = s.runs.start("louvain", { ...app.params }, { style: false });
                await own;
                return {
                    app: [s.results.get(app.id).graph.modularity, groupsOf(app)],
                    own: [s.results.get(own.id).graph.modularity, groupsOf(own)],
                };
            });
            assert.deepEqual(r.app, r.own);
            assert.ok(r.app[1] > 1, `${r.app[1]} groups`);
        },
        // fails on a known bug (#11397: the Isolated rule reads the whole graph, so a taxon whose
        // every association the cutoff card hides is not dropped)
        "no shown taxon is isolated, and the summary says how many were dropped": async (g) => {
            const r = await g.session((s) => {
                const degree = {};
                for (const e of s.data.edges({ scope: "visible" }))
                    for (const end of [e.source, e.target]) degree[end] = (degree[end] ?? 0) + 1;
                return {
                    lonely: s.data.nodes({ scope: "visible" }).filter((n) => !degree[n.id]).length,
                    summary: s.visibility.summary,
                };
            });
            assert.equal(r.lonely, 0);
            assert.ok(r.summary.visibleNodes < r.summary.totalNodes, JSON.stringify(r.summary));
        },
    },

    pending: [
        {
            step: 9,
            action: "Read the sweep table's modules and modularity at 0.4, 0.5 and 0.6",
            reason: "Rerun recomputes the Louvain run in place under the same id (graphty-element Run.rerun), so after the walk only the last cutoff's modularity and groups can be read, and a walk cannot read the element between its steps; the edges column is checked through each card's count, and 0.7 against an independent run",
        },
        {
            step: 8,
            action: "Compute within-module degree (Zi) and participation (Pi) and flag keystones",
            reason: "community-profiling missing: hub and connector roles are not computed",
        },
        {
            step: 10,
            action: "Compare the conditions side by side at the same cutoff",
            reason: "shared step compare-networks-side-by-side is pending: no side-by-side or overlay of two graphs",
        },
    ],
    knownBugs: [{ check: "no shown taxon is isolated, and the summary says how many were dropped", bug: 11397 }],
};
