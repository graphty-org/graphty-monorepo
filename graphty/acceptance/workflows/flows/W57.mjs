/**
 * W57 Science Overlay Map for Benchmarking: a fixed base map of 20 science categories (a GEXF with
 * positions, which opens on Keep positions) with a unit's 2022 publication counts joined onto it,
 * size by count, a tooltip of the count, three categories selected for their total, a saved camera
 * and the legend. Every runnable step but the year comparison is a shared step, so the prepare
 * builds it and the walk shows the legend.
 *
 * Against the plan: its one walked step, comparing 2022 with 2023 on the join workspace's Before /
 * After switch, needs the source-steps experiment, which the runner turns on for a whole run, not
 * for one test, so that step is pending (as the compare-before-and-after shared step is). Its count
 * of changed values does not need the workspace: a check reads the 2023 file's draft onto the graph
 * (its join report, nothing committed) and expects 6 categories whose count changes.
 *
 * Fixtures: fixtures/science-base-map.gexf (20 category nodes c01-c20 with labels and viz:position x
 * and y, 35 similarity edges), fixtures/unit-counts-2022.csv and fixtures/unit-counts-2023.csv
 * (category, count 0-50: 20 rows each, differing on 6 categories; the 2023 file is read only by the
 * changed-values check).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W57.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { legend } from "../steps.mjs";

// the data files beside the tests (a test may not import the runner, which imports it)
const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));
const text = (name) => readFileSync(`${FIXTURES}${name}`, "utf8");
const SELECTED = ["c01", "c02", "c03"];

// each category's x and y as the GEXF places it
const PLACED = Object.fromEntries(
    [
        ...text("science-base-map.gexf").matchAll(/<node id="(c\d+)"[^>]*><viz:position x="([-\d.]+)" y="([-\d.]+)"/g),
    ].map(([, id, x, y]) => [id, [Number(x), Number(y)]]),
);

export default {
    id: "W57",
    name: "Science Overlay Map for Benchmarking",
    data: "fixtures/science-base-map.gexf (20 categories with positions, 35 edges) and fixtures/unit-counts-2022.csv",

    async prepare(p) {
        await p.openFile("science-base-map.gexf");
        await p.session(
            async (s, { counts, selected }) => {
                // join-columns-onto-nodes: the 2022 count onto each category, by category = id
                // session.data.import ignores a join choice (issue #11096), so the join is
                // made as the app's join screen makes it: a draft onto the graph, loaded with the join
                await (
                    await s.data.prepare(
                        {
                            config: { file: new File([counts], "unit-counts-2022.csv", { type: "text/csv" }) },
                            name: "unit-counts-2022.csv",
                        },
                        { onto: "graph" },
                    )
                ).load({ join: { keys: [{ file: "category", graph: "id" }], columns: ["count"] } });
                // bind-a-node-style-to-a-column: size by count; add-a-tooltip: the count
                for (const channel of ["node.size", "node.tooltip"]) {
                    const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                    const proposal = s.styles.proposeEncoding({ column: { kind: "node", name: "count" }, channel });
                    if (!proposal.ok) throw new Error(`no ${channel} binding for count: ${JSON.stringify(proposal)}`);
                    const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                    await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
                }
                // select-nodes-on-the-canvas: three categories
                await s.selection.apply({ nodes: selected }, "replace", { cause: "user" });
                // save-and-open-a-camera-view: Base map
                await s.views.save([{ name: "Base map" }]);
            },
            { counts: text("unit-counts-2022.csv"), selected: SELECTED },
        );
    },

    async walk(u) {
        await u.step("show the legend (L)", () => legend(u));
    },

    checks: {
        "8. the 2023 counts' draft reports 6 categories whose count changes": async (g) => {
            const report = await g.session(async (s, counts) => {
                const draft = await s.data.prepare(
                    {
                        config: { file: new File([counts], "unit-counts-2023.csv", { type: "text/csv" }) },
                        name: "unit-counts-2023.csv",
                    },
                    { onto: "graph" },
                );
                const joined = draft.joinReport({
                    keys: [{ file: "category", graph: "id" }],
                    columns: ["count"],
                    clash: { count: "overwrite" },
                });
                draft.dispose();
                return { matched: joined.matched, updatedNodes: joined.updatedNodes };
            }, text("unit-counts-2023.csv"));
            assert.deepEqual(report, { matched: 20, updatedNodes: 6 });
        },
        "every category sits at the GEXF's x and y": async (g) => {
            const at = await g.session((s) =>
                Object.fromEntries(
                    s.data.nodes().map((n) => {
                        const p = s.positions.get(n.id);
                        return [n.id, [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10]];
                    }),
                ),
            );
            assert.equal(Object.keys(PLACED).length, 20);
            assert.deepEqual(at, PLACED);
        },
        "every category carries its 2022 count, and size grows with it": async (g) => {
            const rows = await g.session((s) =>
                s.data.nodes().map((n) => ({
                    id: n.id,
                    count: n.count,
                    size: s.styles.explain({ node: n.id }).merged["node.size"] ?? null,
                })),
            );
            assert.deepEqual(
                rows.filter((r) => typeof r.count !== "number" || r.size === null).map((r) => r.id),
                [],
            );
            const sorted = rows.sort((a, b) => a.count - b.count);
            for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i].size >= sorted[i - 1].size, sorted[i].id);
        },
        "the selection is c01-c03 and its summary totals their counts": async (g) => {
            const facts = await g.session(async (s) => {
                const st = await s.selection.statistics();
                return {
                    selected: [...s.selection.nodes].sort(),
                    sum: st.attributes.find((a) => a.path === "data.count")?.sum ?? null,
                    worked: s.selection.nodes.reduce((total, id) => total + s.data.node(id).count, 0),
                };
            });
            assert.deepEqual(facts.selected, SELECTED);
            assert.equal(facts.sum, facts.worked);
        },
        "the Base map camera is saved": async (g) => assert.ok(await g.session((s) => s.views.has("Base map"))),
        "the legend is shown": async (g) => {
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            assert.doesNotMatch(await region.innerText(), /No styles/);
        },
    },

    pending: [
        {
            step: 8,
            action: "Compare two years before and after: the count join edited to unit-counts-2023.csv in the join workspace, Before / After (B)",
            reason: "the app does this only in the join workspace of the source-steps experiment (?features=source-steps), and the runner turns an experiment on for a whole run (--features), not for one test",
        },
        {
            step: 7,
            action: "Combine counts into a share",
            reason: "shared step combine-results-into-a-score covers result columns only, not data columns, so counts cannot be combined into a share in the app",
        },
        {
            step: 9,
            action: "Rao-Stirling diversity",
            reason: "missing: no Rao-Stirling diversity in the app or packages",
        },
    ],
    knownBugs: [],
};
