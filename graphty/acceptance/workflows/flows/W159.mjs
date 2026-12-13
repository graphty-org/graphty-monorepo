/**
 * W159 Nodal Metric Map on the Cortex: the ball-and-stick stand-in for a cortical map, regions
 * colored by their Degree on a diverging palette with one color bar, and two saved cameras. The
 * network is a project fixture (fixtures/build-brain-ecology-projects.mjs). Parcel surfaces are
 * missing in the app, so the test walks nothing and checks the prepared figure.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W159.
 * A diverging palette is chosen only when the binding has a midpoint (common.json,
 * bind-an-edge-style-to-a-column); the midpoint here is the mean Degree.
 * Correction to the plan, from the source: the plan binds the color on the Everything layer, but
 * the Degree run's own layer is placed above it and colors every node
 * (graphty-element/src/session/styles/autoApply.ts, beneathAuthored), so the binding goes on the
 * Degree layer.
 */
import assert from "node:assert/strict";

export default {
    id: "W159",
    name: "Nodal Metric Map on the Cortex",
    data: "fixtures/brain-network.graphty.json (brain-regions.csv and brain-edges.csv, built by fixtures/build-brain-ecology-projects.mjs)",

    async prepare(p) {
        await p.openProject("brain-network.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [12, 34],
            "the fixture is what its builder makes",
        );
        await p.session(async (s) => {
            // run-an-algorithm: Degree, with the style the app's Run passes (graphty/src/workspace/analyze/run.ts)
            const run = await s.runs.start(
                "degree",
                {},
                {
                    style: {
                        name: "Degree",
                        groups: "layers",
                        groupName: ({ rank, taken }) => {
                            let n = rank;
                            while (taken.includes(`Group ${n}`)) n += 1;
                            return `Group ${n}`;
                        },
                        groupPalettes: s.catalog
                            .palettes()
                            .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                            .map((palette) => palette.id),
                    },
                },
            );
            // bind-a-node-style-to-a-column: node color by Degree, diverging around the mean
            const result = s.results.get(run.runId);
            const values = s.data.nodes().map((n) => result.node(n.id).value);
            const midpoint = values.reduce((a, b) => a + b, 0) / values.length;
            // The run's own "Degree" layer sits above Everything and colors every node, so a binding
            // on Everything would be painted over; the diverging binding goes on the Degree row,
            // as the Style panel edits that row.
            const own = s.styles.list().find((l) => l.name === "Degree" && l.target === "node");
            if (own === undefined) throw new Error("the Degree run made no node layer");
            const proposal = s.styles.proposeEncoding({ run: run.runId, field: "value", channel: "node.color" });
            if (!proposal.ok) throw new Error(`no color binding by Degree: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
            // The proposal names the default sequential palette, and the legend's kind is the
            // palette's kind, so a midpoint alone draws no diverging bar: name a diverging palette.
            const palette = s.catalog.palettes().find((each) => each.kind === "diverging").id;
            await s.styles.update(own.id, {
                set,
                encode: { ...own.encode, "node.color": { ...proposal.binding, palette, midpoint } },
            });
            // save-and-open-a-camera-view
            await s.views.save([{ name: "Left lateral" }]);
            await s.views.save([{ name: "Left medial" }]);
        });
    },

    // Every runnable step of this workflow is a shared step, proven in its own test.
    async walk() {},

    checks: {
        "regions of equal Degree share a color, and the two degrees differ": async (g) => {
            const byDegree = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "degree");
                const result = s.results.get(run.id);
                const out = {};
                for (const n of s.data.nodes())
                    out[result.node(n.id).value] = (out[result.node(n.id).value] ?? new Set()).add(
                        JSON.stringify(s.styles.explain({ node: n.id }).merged["node.color"]),
                    );
                return Object.fromEntries(Object.entries(out).map(([d, c]) => [d, [...c]]));
            });
            const degrees = Object.keys(byDegree);
            assert.ok(degrees.length > 1, JSON.stringify(byDegree));
            for (const d of degrees) assert.equal(byDegree[d].length, 1, `degree ${d}: ${JSON.stringify(byDegree)}`);
            assert.equal(new Set(degrees.map((d) => byDegree[d][0])).size, degrees.length);
        },
        "the legend shows one diverging color bar for the Degree binding": async (g) => {
            assert.ok(await g.page.getByRole("region", { name: "Legend" }).isVisible(), "the Legend region is visible");
            const blocks = await g.session((s) =>
                s.styles
                    .legend()
                    // the color bars: blocks bound to a value (a literal color is no bar)
                    .filter((b) => b.channel === "node.color" && b.field !== undefined)
                    .map((b) => ({ kind: b.kind, path: JSON.stringify(b.field?.path ?? null) })),
            );
            assert.equal(blocks.length, 1, JSON.stringify(blocks));
            assert.equal(blocks[0].kind, "diverging", JSON.stringify(blocks));
            assert.match(blocks[0].path, /degree/);
        },
        "the views Left lateral and Left medial are saved": async (g) =>
            assert.deepEqual(await g.session((s) => ["Left lateral", "Left medial"].filter((n) => s.views.has(n))), [
                "Left lateral",
                "Left medial",
            ]),
        "the style file's content holds the Degree binding": async (g) => {
            const doc = await g.session((s) => JSON.stringify(s.styles.toDocument()));
            assert.match(doc, /node\.color/);
            assert.match(doc, /degree/);
        },
    },

    pending: [
        {
            step: 1,
            action: "Join the value to atlas labels and render parcels colored by it",
            reason: "pending: missing (shared step draw-parcel-nodes): no parcel rendering",
        },
    ],
    knownBugs: [],
};
