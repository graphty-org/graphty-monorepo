/**
 * W249 Single-Cell Gene Regulatory Networks: 4 transcription factors and 26 targets
 * (fixtures/grn-edges.csv, fixtures/grn-nodes.csv with the SCENIC+ positions), strong links kept,
 * centralities run, activating and inhibitory links colored and the factors drawn as boxes. The walk
 * selects TF_A's direct shown targets and shows the legend.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W249.
 */
import assert from "node:assert/strict";

import { filterCard, loadTables, look, runAlgorithm, styleLayer } from "../prepare-data.mjs";
import { findNode, follow, legend, neighborhood, setHops } from "../steps.mjs";

const TFS = ["TF_A", "TF_B", "TF_C", "TF_D"];

export default {
    id: "W249",
    name: "Single-Cell Gene Regulatory Networks (pySCENIC, SCENIC+, CellOracle, Pando, Dictys, FigR)",
    data: "fixtures/grn-edges.csv (60 links from 4 factors; 35 with importance >= 5, 20 negative) and fixtures/grn-nodes.csv (30 genes with x, y)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "grn-nodes.csv",
            edges: "grn-edges.csv",
            roles: { nodes: { key: "id", x: "x", y: "y" }, edges: { source: "tf", target: "target" } },
            directed: true,
        });
        await filterCard(p, {
            name: "Strong links",
            side: "edges",
            steps: [{ op: "keep", rule: { kind: "range", attribute: "data.importance", min: 5 } }],
        });
        await runAlgorithm(p, "degree", "Degree");
        await runAlgorithm(p, "betweenness", "Betweenness");
        await runAlgorithm(p, "eigenvector", "Eigenvector");
        await styleLayer(p, {
            name: "Activating",
            target: "edge",
            selector: { match: "expression", where: "coef > `0`" },
            set: { "edge.color": "#F57C00" },
        });
        await styleLayer(p, {
            name: "Inhibitory",
            target: "edge",
            selector: { match: "expression", where: "coef < `0`" },
            set: { "edge.color": "#9E9E9E" },
        });
        await styleLayer(p, {
            name: "TFs",
            target: "node",
            selector: { match: "expression", where: "is_tf == true" },
            set: { "node.shape": "box" },
        });
    },

    async walk(u) {
        await u.step("9. Select TF_A's direct targets", async () => {
            await findNode(u, "TF_A");
            await neighborhood(u, "TF_A");
            await setHops(u, 1);
            await follow(u, "Out");
        });
        await u.step("13. Show the legend", () => legend(u));
    },

    checks: {
        "the selection is TF_A and its shown targets, and no filter was made": async (g) => {
            const { selected, want, cards } = await g.session((s) => ({
                selected: [...s.selection.nodes].map(String).sort(),
                want: [
                    "TF_A",
                    ...s.data
                        .edges({ scope: "visible" })
                        .filter((e) => e.source === "TF_A")
                        .map((e) => String(e.target)),
                ].sort(),
                cards: s.visibility.conditions.length,
            }));
            assert.deepEqual(selected, want);
            assert.equal(cards, 1, "only the Strong links card");
        },
        "the Legend region lists the Activating and Inhibitory colors and the TFs shape": async (g) => {
            assert.ok(await g.page.getByRole("region", { name: "Legend" }).isVisible(), "the Legend region is shown");
            // a layer that writes a fixed value has a legend block with no field: find it by its layer
            const missing = await g.session(
                (s, want) => {
                    const blocks = s.styles.legend();
                    return want
                        .filter(([channel, name]) => {
                            const id = s.styles.list().find((l) => l.name === name)?.id;
                            return !blocks.some(
                                (b) => b.channel === channel && (b.layerId === id || (b.layers ?? []).includes(id)),
                            );
                        })
                        .map(([channel, name]) => `${channel} of ${name}`);
                },
                [
                    ["edge.color", "Activating"],
                    ["edge.color", "Inhibitory"],
                    ["node.shape", "TFs"],
                ],
            );
            assert.deepEqual(missing, []);
        },
        "35 of 60 links are shown": async (g) =>
            assert.equal(await g.session((s) => s.data.edges({ scope: "visible" }).length), 35),
        "Degree, Betweenness and Eigenvector are on every node, and the top Betweenness node is a factor": async (
            g,
        ) => {
            const { missing, top } = await g.session((s) => {
                const keys = ["degree", "betweenness", "eigenvector"];
                const nodes = s.data.nodes({ scope: "graph" });
                const resultOf = (k) => s.results.get(s.runs.list().find((r) => r.algorithm === k)?.id);
                const b = resultOf("betweenness");
                return {
                    missing: keys.flatMap((k) =>
                        nodes
                            .filter((n) => typeof resultOf(k)?.node(n.id)?.value !== "number")
                            .map((n) => `${k}:${n.id}`),
                    ),
                    top: nodes.map((n) => [String(n.id), b.node(n.id).value]).sort((x, y) => y[1] - x[1])[0][0],
                };
            });
            assert.deepEqual(missing, []);
            assert.ok(TFS.includes(top), `${top} is a factor`);
        },
        "shown links are orange when activating and gray when inhibitory": async (g) => {
            const [edges, colors] = [
                await g.session((s) => s.data.edges({ scope: "visible" })),
                await look(g, "edge", "edge.color"),
            ];
            for (const e of edges)
                assert.equal(colors[e.id], e.coef > 0 ? "#F57C00" : "#9E9E9E", `${e.source}>${e.target}`);
        },
        "exactly the 4 factors are boxes": async (g) => {
            const shapes = await look(g, "node", "node.shape");
            assert.deepEqual(
                Object.keys(shapes)
                    .filter((id) => shapes[id] === "box")
                    .sort(),
                TFS,
            );
        },
        "the positions are the table's x and y": async (g) => {
            // positions are held as 32-bit floats, so 155.35 reads back as Math.fround(155.35)
            const off = await g.session((s) =>
                s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => {
                        const at = s.positions.get(n.id);
                        return at.x !== Math.fround(n.x) || at.y !== Math.fround(n.y);
                    })
                    .map((n) => n.id),
            );
            assert.deepEqual(off, []);
        },
    },

    pending: [
        {
            step: 9,
            action: "Filter to TF_A's directed one-hop neighborhood",
            reason: "The inspector draws 'Filter to neighbors' only when Follow is All (graphty/src/workspace/inspector/NodeValues.tsx), and the filter's 'Downstream of' step has no hop limit; a directed neighborhood filter of a set depth is missing",
        },
        {
            step: 11,
            action: "Compare a gene score across cluster networks",
            reason: "compare-networks-side-by-side (pending: missing): Missing in the app and graphty-element.",
        },
        {
            step: 12,
            action: "Cluster networks as small multiples",
            reason: "missing: capability network-collection-small-multiples: no small multiples",
        },
    ],
    knownBugs: [
        // data.neighbors() in the visible scope keeps only shown neighbor nodes and never drops a
        // hidden edge, so TF_A's weak links the Strong links card hides (G01, G04, ...) still count
        {
            check: "the selection is TF_A and its shown targets, and no filter was made",
            bug: 11551,
        },
    ],
};
