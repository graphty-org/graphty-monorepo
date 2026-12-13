/**
 * W164 Null-Model Testing and Module Detection: module membership per species of a
 * plant-pollinator web, from one Louvain run (resolution 1), colored, in two rows. The web is a
 * project fixture (fixtures/build-brain-ecology-projects.mjs, pollination-web.graphty.json). Null
 * webs keeping row and column totals, and their z and p, are missing in the app.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W164.
 */
import assert from "node:assert/strict";

export default {
    id: "W164",
    name: "Null-Model Testing and Module Detection",
    data: "fixtures/pollination-web.graphty.json (pollination-visits.csv and pollination-species.csv, built by fixtures/build-brain-ecology-projects.mjs)",

    async prepare(p) {
        await p.openProject("pollination-web.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [9, 12],
            "the fixture is what its builder makes",
        );
        await p.session(async (s) => {
            // run-an-algorithm: Louvain, with the style the app's Run passes (graphty/src/workspace/analyze/run.ts)
            const run = await s.runs.start(
                "louvain",
                { resolution: 1 },
                {
                    style: {
                        name: "Louvain",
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
            // apply-a-layout: Two columns by level
            await s.layout.set("bipartite", { options: { groupBy: "data.level" } });
            await s.layout.settle();
            // bind-a-node-style-to-a-column: color by the Louvain group
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const proposal = s.styles.proposeEncoding({ run: run.runId, field: "group", channel: "node.color" });
            if (!proposal.ok) throw new Error(`no color by the Louvain group: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
        });
    },

    // Every runnable step of this workflow is a shared step, proven in its own test.
    async walk() {},

    checks: {
        "every one of the 9 species is in a module, and the run records Louvain at resolution 1": async (g) => {
            const facts = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "louvain");
                const result = s.results.get(run.id);
                return {
                    algorithm: run.record.algorithm,
                    resolution: run.record.params.resolution,
                    missing: s.data.nodes().filter((n) => result.node(n.id)?.group === undefined).length,
                    shown: s.data.nodes({ scope: "visible" }).length,
                };
            });
            assert.deepEqual(facts, { algorithm: "louvain", resolution: 1, missing: 0, shown: 9 });
        },
        "species in one module share a color, and modules differ": async (g) => {
            const by = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "louvain");
                const result = s.results.get(run.id);
                const out = {};
                for (const n of s.data.nodes())
                    out[result.node(n.id).group] = (out[result.node(n.id).group] ?? new Set()).add(
                        JSON.stringify(s.styles.explain({ node: n.id }).merged["node.color"]),
                    );
                return Object.values(out).map((c) => [...c]);
            });
            assert.ok(by.length > 1, `more than one module: ${JSON.stringify(by)}`);
            for (const colors of by) assert.equal(colors.length, 1, JSON.stringify(by));
            assert.equal(new Set(by.map((c) => c[0])).size, by.length);
        },
        "plants sit in one row and animals in another": async (g) => {
            const rows = await g.session((s) =>
                s.data.nodes().map((n) => ({ level: n.level, at: s.positions.get(n.id) })),
            );
            const line = (axis) => {
                const of = (level) => new Set(rows.filter((r) => r.level === level).map((r) => r.at[axis].toFixed(3)));
                const plant = of("plant");
                const animal = of("animal");
                return plant.size === 1 && animal.size === 1 && [...plant][0] !== [...animal][0];
            };
            assert.ok(line("y") || line("x"), JSON.stringify(rows));
        },
    },

    pending: [
        {
            step: 1,
            action: "Generate 1,000 randomized webs keeping row and column totals, with a recorded seed",
            reason: "pending: missing (shared step generate-a-null-ensemble): only an Erdos-Renyi Generator exists",
        },
        {
            step: 2,
            action: "Compute the index on each replicate and read z and p against a null histogram",
            reason: "missing: capability metric-histograms",
        },
    ],
    knownBugs: [],
};
