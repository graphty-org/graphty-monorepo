/**
 * W433 Gut Microbe and Metabolite Correlation Network for a Herbal Treatment: a researcher loads a
 * taxon-metabolite correlation table, keeps the significant strong correlations with two filter
 * cards, colors edges by the sign of r, adds the compound-target network and traces a path from a
 * taxon to a target. Every step the app can do is a shared step, so the test is the prepared state
 * and the deliverable check; building the edge list from r and p matrices is pending.
 *
 * Differences from the plan, from the source:
 *  - the tables are loaded through graphty-element after "Open a file" (load-tables-with-column-roles'
 *    own call), not from a saved project;
 *  - the compound-target table is added as a second source (session.data.import, mode "merge"),
 *    which adds its compound, pathway and target nodes, as the join screen's "add as a source" does
 *    with the source-steps experiment off (the workflow runner opens the app with no experiment);
 *  - the edge weight is abs_r (|r|, a column of the fixture), not the signed r the plan names, since
 *    Louvain needs non-negative strengths;
 *  - the taxon-to-target path has two shortest routes of four edges (through M2 and C1, or through
 *    M3 and C2), so the check reads the route's node kinds in order, not one fixed route.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W433.
 */
import assert from "node:assert/strict";

import {
    addSource,
    applyLayout,
    bindStyle,
    filterCard,
    fixIssues,
    latestPath,
    loadTables,
    look,
} from "../prepare-data.mjs";
import { hideRunLayers, runFor } from "../prepare-analysis.mjs";

const isCorrelation = (e) => /^T\d$/.test(String(e.source)) || /^T\d$/.test(String(e.target));

export default {
    id: "W433",
    name: "Gut Microbe and Metabolite Correlation Network for a Herbal Treatment",
    data: "fixtures/w433-correlations.csv (41 rows), w433-nodes.csv (13 nodes) and w433-compound-target.csv (6 edges)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "w433-nodes.csv",
            edges: "w433-correlations.csv",
            roles: {
                nodes: { key: "id", kind: "kind" },
                // the weight is the correlation's strength |r|: Louvain reads strengths and refuses a
                // negative one; the signed r stays a column for the color and the cards
                edges: { source: "taxon", target: "metabolite", weight: "abs_r" },
            },
            directed: false,
        });
        const issues = await fixIssues(p, { "repeated-edge": "merge" });
        assert.ok(issues.includes("repeated-edge"), `the repeated T1-M1 row is an issue: ${issues}`);
        await filterCard(p, {
            name: "p < 0.05",
            side: "edges",
            steps: [{ op: "keep", rule: { kind: "range", attribute: "data.p", max: 0.0499 } }],
        });
        // |r| >= 0.6 as two Keep groups: graphty-element has no absolute-value rule
        await p.session(async (s) => {
            const keep = (rule) => ({ start: "all", steps: [{ op: "keep", rule }] });
            await s.visibility.addCondition({
                effect: "keep",
                name: "|r| >= 0.6",
                rule: {
                    kind: "union",
                    side: "edges",
                    within: "graph",
                    branches: [
                        keep({ kind: "range", attribute: "data.r", min: 0.6 }),
                        keep({ kind: "range", attribute: "data.r", max: -0.6 }),
                    ],
                },
            });
        });
        await bindStyle(p, "edge.color", "r", { midpoint: 0 });
        await bindStyle(p, "edge.width", "r");
        await bindStyle(p, "node.color", "kind");
        await applyLayout(p, "bipartite", { options: { groupBy: "kind" } });
        const runs = [await runFor(p, "degree", "Degree"), await runFor(p, "louvain", "Louvain")];
        // the reader switches the runs' own layers off, so the color by kind shows
        await hideRunLayers(p, runs);
        await addSource(p, "w433-compound-target.csv");
        // find-a-path over the whole graph: the two edge cards hide the joined edges, which have no p or r
        await p.session(async (s) => {
            await s.runs.start(
                "shortest-path",
                { source: "T1", target: "G1" },
                { scope: "graph", style: { name: "Shortest path" } },
            );
        });
        await bindStyle(p, "node.tooltip", "name");
    },

    async walk() {},

    checks: {
        "the two cards 'p < 0.05' and '|r| >= 0.6' are on": async (g) => {
            const cards = await g.session((s) => s.visibility.conditions.map((c) => [c.name, c.on !== false]));
            assert.deepEqual(cards, [
                ["p < 0.05", true],
                ["|r| >= 0.6", true],
            ]);
        },
        "6 correlation edges show, 4 positive and 2 negative": async (g) => {
            const shown = await g.session((s) => s.data.edges({ scope: "visible" }).map((e) => ({ ...e })));
            const corr = shown.filter((e) => isCorrelation(e));
            assert.equal(corr.length, 6, JSON.stringify(corr.map((e) => [e.source, e.target])));
            assert.equal(corr.filter((e) => e.r > 0).length, 4);
            assert.equal(corr.filter((e) => e.r < 0).length, 2);
        },
        "a positive and a negative edge are drawn in different colors, on a diverging scale": async (g) => {
            const colors = await look(g, "edge", "edge.color");
            const edges = await g.session((s) => s.data.edges().map((e) => ({ id: e.id, r: e.r })));
            const pos = edges.find((e) => e.r >= 0.6);
            const neg = edges.find((e) => e.r <= -0.6);
            assert.notEqual(colors[pos.id], colors[neg.id]);
            const kinds = await g.session((s) => s.styles.legend().map((b) => `${b.channel}:${b.kind}`));
            assert.ok(kinds.includes("edge.color:diverging"), JSON.stringify(kinds));
        },
        "each kind of node off the path has one color of its own": async (g) => {
            const colors = await look(g, "node", "node.color");
            const kinds = await g.session((s) => s.data.nodes().map((n) => [n.id, n.kind]));
            // the Shortest path layer paints the taxon and metabolite on the route over the color by kind
            const onPath = new Set((await latestPath(g)).nodes);
            const byKind = {};
            for (const [id, kind] of kinds) {
                if (!kind || onPath.has(String(id))) continue;
                byKind[kind] ??= new Set();
                byKind[kind].add(colors[id]);
            }
            assert.deepEqual(
                Object.values(byKind).map((set) => set.size),
                [1, 1],
            );
            assert.notEqual([...byKind.taxon][0], [...byKind.metabolite][0]);
        },
        "Degree and Louvain finished with a value on every correlation node": async (g) => {
            const out = await g.session((s) =>
                ["degree", "louvain"].map((key) => {
                    const run = s.runs.list().find((r) => r.algorithm === key);
                    const result = run && s.results.get(run.id);
                    const ids = s.data
                        .nodes()
                        .filter((n) => n.kind)
                        .map((n) => n.id);
                    return [key, run?.status, ids.filter((id) => result?.node(id) === undefined).length];
                }),
            );
            assert.deepEqual(out, [
                ["degree", "succeeded", 0],
                ["louvain", "succeeded", 0],
            ]);
        },
        "the repeated T1-M1 pair is one edge": async (g) => {
            // over the whole graph: the 'p < 0.05' card hides T1-M1 (p 0.2)
            const n = await g.session(
                (s) =>
                    s.data
                        .edges({ scope: "graph" })
                        .filter((e) => [e.source, e.target].map(String).sort().join("-") === "M1-T1").length,
            );
            assert.equal(n, 1);
        },
        "the joined compound, pathway and target exist and the path runs taxon, metabolite, compound, pathway, target":
            async (g) => {
                const ids = await g.session((s) => ["C1", "PW1", "G1"].filter((id) => s.data.node(id)));
                assert.deepEqual(ids, ["C1", "PW1", "G1"]);
                const { nodes } = await latestPath(g);
                assert.deepEqual(
                    nodes.map((id) => id.replace(/\d+$/, "")),
                    ["T", "M", "C", "PW", "G"],
                    JSON.stringify(nodes),
                );
            },
        "turning '|r| >= 0.6' off shows the 12 significant correlation edges": async (g) => {
            const shown = await g.session(async (s) => {
                const card = s.visibility.conditions.find((c) => c.name === "|r| >= 0.6");
                await s.visibility.updateCondition(card.id, { on: false });
                const n = s.data
                    .edges({ scope: "visible" })
                    .filter((e) => /^T\d$/.test(String(e.source)) || /^T\d$/.test(String(e.target))).length;
                await s.visibility.updateCondition(card.id, { on: true });
                return n;
            });
            assert.equal(shown, 12);
        },
    },

    pending: [
        {
            step: 1,
            action: "Turn the Spearman r and p matrices into a signed bipartite edge list inside the app",
            reason: "similarity-graph-construction (pending: missing; shared step build-a-network-from-a-matrix): no matrix-to-network builder (correlation plus p-value matrices to signed edges); today the user writes the long-form edge list outside the app",
        },
    ],
    knownBugs: [],
};
