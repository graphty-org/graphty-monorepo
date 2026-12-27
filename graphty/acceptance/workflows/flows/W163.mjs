/**
 * W163 From Field Observations to a Plotted Bipartite Web and Index Table: a plant-pollinator web
 * from field visits, two spellings of one pollinator merged, one site kept, plants and animals in
 * two rows, links as wide as their visits, species sized by partners, and labels kept apart. The
 * web is a project fixture (fixtures/build-brain-ecology-projects.mjs,
 * pollination-web-variants.graphty.json). The nestedness-sorted matrix and the two-mode indices are
 * missing in the app.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W163.
 * Correction to the plan, from the source: the two label switches are kept in the app's place,
 * stashed with graphty-element's autosaved work (graphty/src/workspace/state/store.ts stashPlace),
 * not in a localStorage key a test can seed. common.json's other way for set-graph-display-options
 * is to walk the switch, so the walk turns on Hide overlapping labels ("Move labels off nodes and
 * edges" is on by default).
 */
import assert from "node:assert/strict";

const S1 = ["P1-A1", "P1-A1", "P1-A2", "P2-A1", "P2-A3", "P3-A2", "P4-A4"];

export default {
    id: "W163",
    name: "From Field Observations to a Plotted Bipartite Web and Index Table",
    data: "fixtures/pollination-web-variants.graphty.json (pollination-visits-variants.csv and pollination-species.csv, built by fixtures/build-brain-ecology-projects.mjs)",

    async prepare(p) {
        await p.openProject("pollination-web-variants.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [10, 13],
            "the fixture is what its builder makes: a1 is a node of its own",
        );
        await p.session(async (s) => {
            // merge-matching-nodes: a1 is A1 written in lower case
            await s.data.mergeNodes(["A1", "a1"]);
            // add-a-filter-card
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "categories", attribute: "data.site", values: ["S1"] },
                name: "Site S1",
            });
            // apply-a-layout: Two columns by level
            await s.layout.set("bipartite", { options: { groupBy: "data.level" } });
            await s.layout.settle();
            // bind-an-edge-style-to-a-column: width by visits
            const edgeLayer = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
            const width = s.styles.proposeEncoding({ column: { kind: "edge", name: "visits" }, channel: "edge.width" });
            if (!width.ok) throw new Error(`no width by visits: ${JSON.stringify(width)}`);
            await s.styles.update(edgeLayer.id, {
                set: Object.fromEntries(Object.entries(edgeLayer.set ?? {}).filter(([c]) => c !== "edge.width")),
                encode: { ...edgeLayer.encode, "edge.width": width.binding },
            });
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
            // bind-a-node-style-to-a-column: size by Degree
            const nodeLayer = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const size = s.styles.proposeEncoding({ run: run.runId, field: "value", channel: "node.size" });
            if (!size.ok) throw new Error(`no size by Degree: ${JSON.stringify(size)}`);
            await s.styles.update(nodeLayer.id, {
                set: Object.fromEntries(Object.entries(nodeLayer.set ?? {}).filter(([c]) => c !== "node.size")),
                encode: { ...nodeLayer.encode, "node.size": size.binding },
            });
        });
    },

    async walk(u) {
        await u.step("set-graph-display-options. Graph settings, Hide overlapping labels", async () => {
            await u.click("Graph settings");
            await u.page.getByRole("switch", { name: "Hide overlapping labels" }).click();
        });
    },

    checks: {
        "a1 is merged into A1: 9 species and 13 visits": async (g) =>
            assert.deepEqual(
                // the whole graph: the Site S1 card shows only 7 of the 13 visits
                await g.session((s) => ({
                    nodes: s.data.nodes({ scope: "graph" }).length,
                    edges: s.data.edges({ scope: "graph" }).length,
                    a1: s.data.nodes({ scope: "graph" }).some((n) => String(n.id) === "a1"),
                })),
                { nodes: 9, edges: 13, a1: false },
            ),
        "the repeated pair P1-A1 is a data issue": async (g) => {
            const issues = await g.session((s) => s.data.issues().map((i) => ({ code: i.code, count: i.count })));
            assert.ok(
                issues.some((i) => i.code === "repeated-edge" && i.count === 1),
                JSON.stringify(issues),
            );
        },
        "the shown visits are the 7 at site S1": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .edges({ scope: "visible" })
                        .map((e) => [String(e.source), String(e.target)].sort().reverse().join("-"))
                        .sort(),
                ),
                S1,
            ),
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
        "links are wider as their visits rise": async (g) => {
            const rows = await g.session((s) =>
                s.data.edges().map((e) => ({
                    visits: e.visits,
                    width: Number(s.styles.explain({ edge: e.id }).merged["edge.width"]),
                })),
            );
            const sorted = rows.toSorted((a, b) => a.visits - b.visits);
            for (let i = 1; i < sorted.length; i++)
                assert.ok(sorted[i].width >= sorted[i - 1].width, JSON.stringify(sorted));
            assert.ok(sorted.at(-1).width > sorted[0].width);
        },
        "overlapping labels are hidden and labels move off nodes and edges": async (g) =>
            assert.deepEqual(
                await g.element((e) => {
                    const labels = e.layoutBehavior?.labels ?? {};
                    return [labels.declutter, labels.avoidNodesAndEdges];
                }),
                [true, true],
            ),
        "the shown web's counts and density are what the index table reads": async (g) => {
            const st = await g.session((s) => {
                const v = s.data.statistics({ scope: "visible" });
                return [v.nodeCount, v.edgeCount, v.density > 0];
            });
            // the 8 species with a visit at S1 (A5 was seen only at S2) and their 7 visits
            assert.deepEqual(st, [8, 7, true]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Draw the matrix sorted by totals (nestedness)",
            reason: "pending: missing (shared step show-an-adjacency-matrix): no matrix view",
        },
        {
            step: 2,
            action: "Compute connectance, nestedness, H2', d'",
            reason: "missing: capability bipartite-metrics; no two-mode indices",
        },
    ],
    knownBugs: [],
};
