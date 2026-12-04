/**
 * W155 Group-Representative Brain Network, Consensus Modules and Hubs: one group network at its
 * atlas positions in 3D, Louvain modules colored, Degree beside them for the hub table. The network
 * is a project fixture (fixtures/build-brain-ecology-projects.mjs). Averaging subjects, consensus
 * over many Louvain runs, participation coefficient and the module-ordered matrix are missing in
 * the app, so the test checks the single-run partition and walks nothing.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W155.
 */
import assert from "node:assert/strict";

import { assertAtCoordinates } from "./W152.mjs";

// Degree runs first: each run's own color layer goes on top of the stack
// (graphty-element/src/session/styles/autoApply.ts, beneathAuthored), so Louvain's Group layers,
// run last, are what the nodes show; run after Louvain, Degree's color ramp would paint over them.
// Louvain reads no weight (weight: null): the four cross-hemisphere edges weigh -0.2, and Louvain
// rightly refuses a negative weight ("it needs finite, non-negative weights").
const RUNS = [
    ["degree", "Degree", {}],
    ["louvain", "Louvain", { resolution: 1, weight: null }],
];

export default {
    id: "W155",
    name: "Group-Representative Brain Network, Consensus Modules and Hubs",
    data: "fixtures/brain-network.graphty.json (brain-regions.csv and brain-edges.csv, built by fixtures/build-brain-ecology-projects.mjs)",

    async prepare(p) {
        await p.openProject("brain-network.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [12, 34],
            "the fixture is what its builder makes",
        );
        // run-an-algorithm, with the style the app's Run passes (graphty/src/workspace/analyze/run.ts)
        await p.session(async (s, runs) => {
            const palettes = s.catalog
                .palettes()
                .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                .map((palette) => palette.id);
            for (const [key, name, params] of runs)
                await s.runs.start(key, params, {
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
                });
        }, RUNS);
        await p.session(async (s) => {
            // bind-a-node-style-to-a-column: node color by the Louvain group on the Everything layer
            const louvain = s.runs.list().find((r) => r.algorithm === "louvain");
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const proposal = s.styles.proposeEncoding({ run: louvain.id, field: "group", channel: "node.color" });
            if (!proposal.ok) throw new Error(`no color binding by the Louvain group: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
            // switch-2d-and-3d
            await s.layout.setDimension("3d");
        });
    },

    // Every runnable step of this workflow is a shared step, proven in its own test.
    async walk() {},

    checks: {
        "Louvain finds the two hemispheres, L01-L06 and R01-R06": async (g) => {
            const groups = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "louvain");
                const result = s.results.get(run.id);
                const by = {};
                for (const n of s.data.nodes())
                    by[result.node(n.id)?.group] = [...(by[result.node(n.id)?.group] ?? []), String(n.id)];
                return Object.values(by)
                    .map((ids) => ids.sort().join(" "))
                    .sort();
            });
            assert.deepEqual(groups, ["L01 L02 L03 L04 L05 L06", "R01 R02 R03 R04 R05 R06"]);
        },
        "each hemisphere is one color, and the two differ": async (g) => {
            const colors = await g.session((s) => {
                const by = { L: new Set(), R: new Set() };
                for (const n of s.data.nodes())
                    by[String(n.id)[0]].add(JSON.stringify(s.styles.explain({ node: n.id }).merged["node.color"]));
                return { L: [...by.L], R: [...by.R] };
            });
            assert.equal(colors.L.length, 1, JSON.stringify(colors));
            assert.equal(colors.R.length, 1, JSON.stringify(colors));
            assert.notEqual(colors.L[0], colors.R[0]);
        },
        "Degree has a value on all 12 regions": async (g) =>
            assert.deepEqual(
                await g.session((s) => {
                    const run = s.runs.list().find((r) => r.algorithm === "degree");
                    const result = s.results.get(run.id);
                    return s.data.nodes().filter((n) => typeof result.node(n.id)?.value !== "number").length;
                }),
                0,
            ),
        "the drawing is 3D with every region at its x, y, z, up to one scale": async (g) => {
            assert.equal(await g.session((s) => s.layout.dimension), "3d");
            await assertAtCoordinates(g);
        },
    },

    pending: [
        {
            step: 1,
            action: "Average subject matrices (or keep edges present in a share of subjects) into one group network",
            reason: "pending: missing (shared step load-a-graph-set): no per-subject sets or averaging",
        },
        {
            step: 2,
            action: "Run Louvain many times, build an agreement matrix and a consensus partition; sweep gamma",
            reason: "missing: capability community-detection; one run per click; no consensus or resolution sweep",
        },
        {
            step: 3,
            action: "Compute participation coefficient and within-module degree z-score",
            reason: "missing: capability computed-attributes; neither measure exists; Combine into a score only sums results",
        },
        {
            step: 4,
            action: "Show the matrix reordered by module with block outlines",
            reason: "pending: missing (shared step show-an-adjacency-matrix): no matrix view",
        },
    ],
    knownBugs: [],
};
