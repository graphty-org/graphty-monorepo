/**
 * W177 Scripted Historical Network Analysis Handed to an Interactive View (NetworkX or R): the
 * measures a script would compute (a shortest path, five centralities and communities, a combined
 * broker score) prepared through graphty-element on an undirected weighted edge list, colored by
 * community, and written to GEXF with its columns. Robustness under subsampling is missing in the
 * app, so the test walks nothing.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W177.
 * Correction to the plan, from the source: "Open a file" reads a CSV edge list as directed until
 * the reader says otherwise, so the prepare sets it undirected.
 */
import assert from "node:assert/strict";

const RUNS = [
    ["degree", "Degree"],
    ["betweenness", "Betweenness"],
    ["eigenvector", "Eigenvector"],
    ["clustering-coefficient", "Clustering coefficient"],
    ["louvain", "Louvain"],
];

export default {
    id: "W177",
    name: "Scripted Historical Network Analysis Handed to an Interactive View (NetworkX or R)",
    data: "design/ui/studio/tool/files/messages.csv (from,to,emails; 23 rows over p01-p13), undirected and weighted by emails",

    async prepare(p) {
        await p.openFile("messages.csv");
        await p.session(async (s, runs) => {
            await s.config.set({ data: { directed: false } });
            // find-a-path: the params the Path form passes on an undirected graph
            await s.runs.start("shortest-path", { source: "p07", target: "p10" }, { style: { name: "Shortest path" } });
            // run-an-algorithm, with the style the app's Run passes (graphty/src/workspace/analyze/run.ts)
            const palettes = s.catalog
                .palettes()
                .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                .map((palette) => palette.id);
            for (const [key, name] of runs)
                await s.runs.start(
                    key,
                    {},
                    {
                        style: {
                            name,
                            groups: "layers",
                            groupName: ({ rank, taken }) => {
                                let n = rank;
                                while (taken.includes(`Group ${n}`)) n += 1;
                                return `Group ${n}`;
                            },
                            groupPalettes: palettes,
                        },
                    },
                );
            const idOf = (key) => s.runs.list().find((r) => r.algorithm === key).id;
            // combine-results-into-a-score
            await s.data.deriveScore(
                "Broker score",
                [
                    { path: s.results.path(idOf("betweenness")), weight: 1 },
                    { path: s.results.path(idOf("eigenvector")), weight: 1 },
                ],
                { kind: "node" },
            );
            // bind-a-node-style-to-a-column: color by Louvain group
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const color = s.styles.proposeEncoding({ run: idOf("louvain"), field: "group", channel: "node.color" });
            if (!color.ok) throw new Error(`no color by the Louvain group: ${JSON.stringify(color)}`);
            await s.styles.update(own.id, {
                set: Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color")),
                encode: { ...own.encode, "node.color": color.binding },
            });
        }, RUNS);
    },

    // Every runnable step of this workflow is a shared step, proven in its own test.
    async walk() {},

    checks: {
        "the overview's density, components and largest component are read": async (g) => {
            const st = await g.session((s) => {
                const all = s.data.statistics();
                return [all.nodeCount, all.density > 0, all.components.count, all.components.largestSize];
            });
            // 13 people: the last row, p11 to p13, adds p13
            assert.deepEqual(st, [13, true, 1, 13]);
        },
        "the shortest path runs p07 to p10 in 3 hops": async (g) => {
            const path = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
                const r = s.results.get(run.id);
                return s.data
                    .nodes()
                    .filter((n) => r.node(n.id)?.onPath)
                    .sort((a, b) => r.node(a.id).order - r.node(b.id).order)
                    .map((n) => String(n.id));
            });
            assert.equal(path.length, 4, JSON.stringify(path));
            assert.deepEqual([path[0], path[3]], ["p07", "p10"]);
        },
        "every person carries the five results and a Broker score of the two rescaled terms": async (g) => {
            const rows = await g.session(
                (s, keys) => {
                    const result = (key) => s.results.get(s.runs.list().find((r) => r.algorithm === key).id);
                    return s.data.nodes().map((n) => ({
                        missing: keys.filter((key) => !result(key).node(n.id)),
                        b: result("betweenness").node(n.id).value,
                        e: result("eigenvector").node(n.id).value,
                        score: n["Broker score"],
                    }));
                },
                RUNS.map(([key]) => key),
            );
            const range = (pick) => [Math.min(...rows.map((r) => pick(r))), Math.max(...rows.map((r) => pick(r)))];
            const [minB, maxB] = range((r) => r.b);
            const [minE, maxE] = range((r) => r.e);
            for (const r of rows) {
                assert.deepEqual(r.missing, []);
                const want = (r.b - minB) / (maxB - minB) + (r.e - minE) / (maxE - minE);
                assert.ok(Math.abs(r.score - want) < 1e-9, `Broker score ${r.score} is ${want}`);
            }
        },
        "the GEXF export of the graph carries the five result columns and the Broker score column": async (g) => {
            const gexf = await g.element(async (element) => (await element.exportGraph("gexf")).text());
            assert.match(gexf, /<gexf/);
            assert.match(gexf, /Broker score/);
            // each run's primary field is written as a column named by its result path
            const paths = await g.session(
                (s, keys) => keys.map((key) => s.results.path(s.runs.list().find((r) => r.algorithm === key).id)),
                RUNS.map(([key]) => key),
            );
            for (const path of paths) assert.ok(gexf.includes(path), `the GEXF has a column ${path}`);
        },
    },

    pending: [
        {
            step: 1,
            action: "Check robustness of centrality under subsampling",
            reason: "pending: element-only (shared step check-result-stability): no subsampling or rerun spread",
        },
    ],
    knownBugs: [],
};
