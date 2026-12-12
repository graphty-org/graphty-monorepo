/**
 * W271 Port a Graph Algorithm to Another Engine: a developer checks graphty's PageRank on the
 * karate club against a known answer before trusting a port, and compares it with Degree in one
 * score. The known answer is fixtures/karate-pagerank-reference.json, computed outside the app with
 * networkx 2.8.8 (the plan names networkx 3.1, whose PageRank is the same power iteration) on the
 * app's own sample file, graphty/public/samples/karate.gml: node ids 1-34 and no edge weights.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W271.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { fixturePath, runAlgorithm, scoreOf } from "../prepare-data.mjs";
import { canvasTool } from "../steps.mjs";

const reference = JSON.parse(readFileSync(fixturePath("karate-pagerank-reference.json"), "utf8")).pagerank;

export default {
    id: "W271",
    name: "Port a Graph Algorithm to Another Engine",
    data: "Sample 'Zachary's karate club' (graphty/public/samples/karate.gml: 34 nodes with ids 1-34, 78 unweighted edges)",

    async prepare(p) {
        await p.openSample("Zachary's karate club");
        const pagerank = await runAlgorithm(p, "pagerank", "PageRank");
        const degree = await runAlgorithm(p, "degree", "Degree");
        await p.session(
            async (s, ids) => {
                // combine-results-into-a-score: PageRank weight 1, Degree weight -1
                await s.data.deriveScore(
                    "Comparison",
                    [
                        { path: s.results.path(ids.pagerank), weight: 1 },
                        { path: s.results.path(ids.degree), weight: -1 },
                    ],
                    { kind: "node" },
                );
                // bind-a-node-style-to-a-column: node color by the PageRank result on the Everything layer
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                const proposal = s.styles.proposeEncoding({ run: ids.pagerank, field: "value", channel: "node.color" });
                if (!proposal.ok) throw new Error(`no color binding for PageRank: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
                await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
            },
            { pagerank, degree },
        );
    },

    async walk(u) {
        await u.step("7. Show the legend", async () => {
            const legend = canvasTool(u, "Legend");
            if ((await legend.getAttribute("aria-pressed")) !== "true") await u.click(legend);
        });
    },

    checks: {
        "the Legend region is shown with the PageRank color scale": async (g) => {
            assert.ok(await g.page.getByRole("region", { name: "Legend" }).isVisible(), "the Legend region is visible");
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => ({ channel: b.channel, path: JSON.stringify(b.field?.path ?? null) })),
            );
            assert.ok(
                blocks.some((b) => b.channel === "node.color" && b.path.includes("pagerank")),
                `a node color block by PageRank, in ${JSON.stringify(blocks)}`,
            );
        },
        "PageRank matches the known answer within 1e-4 on every node": async (g) => {
            const got = await g.session((s) => {
                const r = s.runs.list().find((run) => run.algorithm === "pagerank")?.result;
                return Object.fromEntries(s.data.nodes().map((n) => [String(n.id), r?.node(n.id)?.value]));
            });
            assert.deepEqual(
                Object.keys(got).sort(),
                Object.keys(reference).sort(),
                `the same 34 nodes: ${Object.keys(got)}`,
            );
            for (const [id, want] of Object.entries(reference))
                assert.ok(Math.abs(got[id] - want) < 1e-4, `node ${id}: ${got[id]} is ${want}`);
            const top = Object.keys(got)
                .sort((a, b) => got[b] - got[a])
                .slice(0, 2);
            assert.deepEqual(top, ["34", "1"], "nodes 34 and 1 (the Officer and Mr. Hi) rank highest");
        },
        "Comparison is PageRank minus Degree, each rescaled, on all 34 nodes": async (g) => {
            const rows = await g.session((s) => {
                const pr = s.runs.list().find((run) => run.algorithm === "pagerank")?.result;
                const dg = s.runs.list().find((run) => run.algorithm === "degree")?.result;
                return s.data.nodes().map((n) => [n.Comparison, pr.node(n.id).value, dg.node(n.id).value]);
            });
            assert.equal(rows.length, 34);
            const want = scoreOf([rows.map((r) => r[1]), rows.map((r) => r[2])], [1, -1]);
            rows.forEach(([score], at) => assert.ok(Math.abs(score - want[at]) < 1e-9, `${score} is ${want[at]}`));
        },
        "node color follows PageRank": async (g) => {
            const pairs = await g.session((s) => {
                const r = s.runs.list().find((run) => run.algorithm === "pagerank")?.result;
                return s.data
                    .nodes()
                    .map((n) => [r.node(n.id).value, s.styles.explain({ node: n.id }).merged["node.color"]]);
            });
            const byValue = new Map(pairs.map(([v, c]) => [v, JSON.stringify(c)]));
            assert.ok(new Set(byValue.values()).size > 5, "nodes of different PageRank are drawn in different colors");
        },
    },

    pending: [],
    knownBugs: [],
};
