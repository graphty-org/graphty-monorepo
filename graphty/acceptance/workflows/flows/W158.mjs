/**
 * W158 Building and Inspecting a Structural Connectome from Diffusion MRI: the connectome at the
 * regions' positions with edge width by weight and edge color by fiber length, and three regions
 * selected to inspect the connections between them. The network is a project fixture
 * (fixtures/build-brain-ecology-projects.mjs); its length column stands for the joined mean edge
 * length. Tractography, the hemisphere-block matrix and parcel meshes are outside the app or missing,
 * so the test walks nothing and checks the prepared figure.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W158.
 */
import assert from "node:assert/strict";

import { assertAtCoordinates } from "./W152.mjs";

export default {
    id: "W158",
    name: "Building and Inspecting a Structural Connectome from Diffusion MRI",
    data: "fixtures/brain-network.graphty.json (brain-regions.csv and brain-edges.csv, built by fixtures/build-brain-ecology-projects.mjs)",

    async prepare(p) {
        await p.openProject("brain-network.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [12, 34],
            "the fixture is what its builder makes",
        );
        await p.session(async (s) => {
            // bind-an-edge-style-to-a-column: width by weight, color by length, on the edge Everything layer
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
            const width = s.styles.proposeEncoding({ column: { kind: "edge", name: "weight" }, channel: "edge.width" });
            const color = s.styles.proposeEncoding({ column: { kind: "edge", name: "length" }, channel: "edge.color" });
            if (!width.ok || !color.ok) throw new Error(`no edge binding: ${JSON.stringify([width, color])}`);
            const set = Object.fromEntries(
                Object.entries(own.set ?? {}).filter(([c]) => c !== "edge.width" && c !== "edge.color"),
            );
            await s.styles.update(own.id, {
                set,
                encode: { ...own.encode, "edge.width": width.binding, "edge.color": color.binding },
            });
            // select-nodes-on-the-canvas
            await s.selection.apply({ nodes: ["L01", "L02", "R01"] }, "replace", { cause: "user" });
        });
    },

    // Every runnable step of this workflow is a shared step, proven in its own test.
    async walk() {},

    checks: {
        "edges of weight 0.9 are drawn wider than edges of weight 0.3": async (g) => {
            const widths = await g.session((s) => {
                const by = {};
                for (const e of s.data.edges())
                    by[e.weight] = (by[e.weight] ?? new Set()).add(
                        Number(s.styles.explain({ edge: e.id }).merged["edge.width"]),
                    );
                return Object.fromEntries(Object.entries(by).map(([w, set]) => [w, [...set]]));
            });
            assert.equal(widths["0.9"].length, 1, JSON.stringify(widths));
            assert.equal(widths["0.3"].length, 1, JSON.stringify(widths));
            assert.ok(widths["0.9"][0] > widths["0.3"][0], JSON.stringify(widths));
        },
        "edge color varies with length: equal lengths share a color, the shortest and longest differ": async (g) => {
            const rows = await g.session((s) =>
                s.data.edges().map((e) => ({
                    length: e.length,
                    color: JSON.stringify(s.styles.explain({ edge: e.id }).merged["edge.color"]),
                })),
            );
            const by = {};
            for (const r of rows) by[r.length] = (by[r.length] ?? new Set()).add(r.color);
            for (const [length, colors] of Object.entries(by)) assert.equal(colors.size, 1, `length ${length}`);
            const lengths = Object.keys(by).map(Number);
            const [lo, hi] = [Math.min(...lengths), Math.max(...lengths)];
            assert.notEqual([...by[lo]][0], [...by[hi]][0]);
        },
        "the selection is 3 regions with 2 edges between them (L01-L02 and L01-R01)": async (g) => {
            const facts = await g.session(async (s) => {
                const st = await s.selection.statistics();
                const ids = new Set(s.selection.nodes.map(String));
                return {
                    nodes: st.nodes,
                    induced: st.inducedEdges,
                    between: s.data
                        .edges()
                        .filter((e) => ids.has(String(e.source)) && ids.has(String(e.target)))
                        .map((e) => `${e.source}-${e.target}`)
                        .sort(),
                };
            });
            assert.deepEqual(facts, { nodes: 3, induced: 2, between: ["L01-L02", "L01-R01"] });
        },
        "positions follow x, y, z: every region at its coordinates, up to one scale": (g) => assertAtCoordinates(g),
    },

    pending: [
        {
            step: 1,
            action: "Preprocess diffusion images, track streamlines and build weight and length matrices",
            reason: "pending: missing (shared step import-an-adjacency-matrix): out of the app: done in MRtrix; the app starts from the matrices",
        },
        {
            step: 2,
            action: "Inspect the matrix as a heatmap expecting two hemisphere blocks",
            reason: "pending: missing (shared step show-an-adjacency-matrix): no matrix view",
        },
        {
            step: 3,
            action: "Draw nodes as parcel meshes and edges as exemplar streamline tubes",
            reason: "pending: missing (shared step draw-parcel-nodes): no atlas meshes; edge bends (Style > Edge > Route) cannot take streamline geometry",
        },
    ],
    knownBugs: [],
};
