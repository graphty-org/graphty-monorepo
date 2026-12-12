/**
 * W104 Network Analysis of a Criminal Group from Intelligence Records: an analyst keeps only links
 * graded reliable, ranks the members, combines the rankings into one score, simulates removing
 * the gatekeeper and looks for missing links. The links are a project fixture
 * (fixtures/build-table-projects.mjs); every runnable step is a shared step, prepared through
 * graphty-element. The largest component after each removal, comparing two sub-networks and
 * ranking stability are pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W104.
 * Profile score: session.data.deriveScore rescales each term to 0..1 over every node (smallest 0,
 * largest 1) before the weighted sum (graphty-element src/session/commands/derive.ts, scoreValues),
 * so the check reads rescaled Degree plus rescaled Betweenness.
 */
import assert from "node:assert/strict";

export default {
    id: "W104",
    name: "Network Analysis of a Criminal Group from Intelligence Records",
    data: "fixtures/w104-intel.graphty.json (w104-links.csv, built by fixtures/build-table-projects.mjs)",

    async prepare(p) {
        await p.openProject("w104-intel.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [10, 11],
            "the fixture is g1 to g10 and 11 graded links",
        );
        await p.session(async (s) => {
            const style = (name) => ({
                name,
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
            });
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "categories", attribute: "data.grade", values: ["A1", "A2", "B2"] },
                name: "Reliable grades",
            });
            // the per-link-type card is saved switched off, so the runs read every reliable relation
            const { id } = await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "categories", attribute: "data.relation", values: ["business"] },
                name: "Business ties",
            });
            await s.visibility.updateCondition(id, { on: false });
            await s.runs.start("components", {}, { style: style("Connected components") });
            await s.runs.start("degree", {}, { style: style("Degree") });
            await s.runs.start("betweenness", {}, { style: style("Betweenness") });
            await s.data.deriveScore(
                "Profile score",
                [
                    { path: s.results.path("degree"), weight: 1 },
                    { path: s.results.path("betweenness"), weight: 1 },
                ],
                { kind: "node" },
            );
            const bind = async (target, channel, spec) => {
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                const proposal = s.styles.proposeEncoding({ ...spec, channel });
                if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
            };
            await bind("node", "node.size", { run: "betweenness", field: "value" });
            await bind("edge", "edge.color", { column: { kind: "edge", name: "relation" } });
            await s.selection.apply({ nodes: ["g5"] }, "replace", { cause: "user" });
            await s.runs.start("removal-impact", { nodes: ["g5"] });
            await s.runs.start("link-prediction", {}, { style: style("Link prediction") });
        });
    },

    // every runnable step is a shared step: nothing is walked here
    async walk() {},

    checks: {
        "the C3 and E5 links (g6-g7, g8-g9) are hidden": async (g) => {
            const shown = await g.session((s) =>
                s.data.edges({ scope: "visible" }).map((e) => [e.source, e.target].map(String).sort().join("-")),
            );
            assert.equal(shown.length, 9, JSON.stringify(shown));
            assert.ok(!shown.includes("g6-g7") && !shown.includes("g8-g9"), JSON.stringify(shown));
        },
        "Betweenness ranks g5 and g4 at the top": async (g) => {
            const top = await g.session((s) => {
                const r = s.results.get("betweenness");
                return s.data
                    .nodes()
                    .map((n) => [String(n.id), r.node(n.id)?.value ?? -1])
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 2)
                    .map(([id]) => id);
            });
            assert.deepEqual(top, ["g5", "g4"]);
        },
        "the Profile score of each member is its rescaled Degree plus its rescaled Betweenness": async (g) => {
            const rows = await g.session((s) => {
                const dg = s.results.get("degree");
                const bt = s.results.get("betweenness");
                return s.data
                    .nodes({ scope: "graph" })
                    .map((n) => [String(n.id), n["Profile score"], dg.node(n.id)?.value, bt.node(n.id)?.value]);
            });
            const rescale = (at) => {
                const values = rows.map((r) => r[at]);
                const min = Math.min(...values);
                const span = Math.max(...values) - min;
                return (v) => (span > 0 ? (v - min) / span : 0);
            };
            const [degreeOf, betweennessOf] = [rescale(2), rescale(3)];
            assert.equal(rows.length, 10);
            for (const [id, score, degree, betweenness] of rows) {
                const want = degreeOf(degree) + betweennessOf(betweenness);
                assert.ok(
                    Math.abs(score - want) < 1e-9,
                    `${id}: ${score} is ${want} (Degree ${degree}, Betweenness ${betweenness})`,
                );
            }
        },
        "g5 is drawn larger than g1": async (g) => {
            const size = await g.session((s) =>
                ["g5", "g1"].map((id) => s.styles.explain({ node: id }).merged["node.size"]),
            );
            assert.ok(size[0] > size[1], JSON.stringify(size));
        },
        "removing g5 would cut off g6, g7 and g8, and nothing was removed": async (g) => {
            const facts = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "removal-impact");
                const r = s.results.get(run.id);
                return {
                    cut: s.data
                        .nodes()
                        .filter((n) => r.node(n.id)?.in === true)
                        .map((n) => String(n.id))
                        .sort(),
                    // the whole graph: the app keeps the working graph on, so no scope reads what the filters keep
                    counts: [s.data.nodes({ scope: "graph" }).length, s.data.edges({ scope: "graph" }).length],
                };
            });
            assert.deepEqual(facts, { cut: ["g6", "g7", "g8"], counts: [10, 11] });
        },
        "the shown graph's statistics are its size, components and density": async (g) => {
            const st = await g.session((s) => {
                const v = s.data.statistics({ scope: "visible" });
                return { nodes: v.nodeCount, edges: v.edgeCount, components: v.components.count, density: v.density };
            });
            assert.deepEqual([st.nodes, st.edges, st.components], [10, 9, 2]);
            assert.ok(Math.abs(st.density - 9 / 45) < 1e-9, `density ${st.density}`);
        },
    },

    pending: [
        {
            step: 12,
            action: "Track the largest component after each removal",
            reason: "element-only (removal-impact-analysis): graphty-element can do it but no app control reaches it: component counts before and after removal",
        },
        {
            step: 13,
            action: "Compare two sub-networks side by side",
            reason: "shared step compare-networks-side-by-side is pending (missing): Missing in the app and graphty-element. Prepare it from that shared step once it lands.",
        },
        {
            step: 15,
            action: "Test ranking stability under missing links",
            reason: "shared step check-result-stability is pending (element-only): graphty-element has runs.stability and runs.sweep; no app control reaches them. Prepare it from that shared step once it lands.",
        },
    ],
    knownBugs: [],
};
