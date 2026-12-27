/**
 * W60 Funder Portfolio Map: grants from institutions to research fields drawn on a fixed base map
 * (the node table's X and Y), the padded "I03 " merged into I03, a card keeping Funder A's
 * grants, Degree and Louvain, the file's positions kept, size by Degree (a stand-in for the sum of
 * amounts, which is not a node column), edge width by amount, the award date as the time field in a
 * 2019-2021 window, three institutions selected for their totals, and the legend. Every runnable
 * step is a shared step, so the prepare builds it and the walk shows the legend.
 *
 * Against the plan: its fix-a-data-issue step ("Trim" on "I03 ") has no issue to fix: graphty-element's
 * data issues leave id and edge-end columns alone (graphty-element/src/session/issues.ts,
 * isIdColumn), so "I03 " (an unknown end) comes in as a node of its own. The prepare merges it into I03 with
 * session.data.mergeNodes, the route the merge-matching-nodes shared step documents for two
 * spellings of one name.
 *
 * Also against the plan: the time window never hides anything (graphty-element/src/session/visibility/
 * VisibilityApi.ts), so each period is read from the timeline's count of what is inside the window
 * (session.time.inside), not from the visible edges.
 *
 * Also against the plan: it expects the selection summary (session.selection.statistics) to give the
 * three institutions' grant totals. That summary reads the attributes of the selected elements only:
 * a node selection carries no sum over its nodes' edges' amounts (graphty-element/src/session/
 * selection/SelectionApi.ts, statistics), so the totals are pending and the check compares the node
 * count and degrees it does report.
 *
 * Fixtures: fixtures/funder-nodes.csv (id, kind, x, y: 12 fields F01-F12 and 15 institutions
 * I01-I15) and fixtures/funder-grants.csv (source, target, funder, amount, award_date: 60 grants,
 * Funder A 40 and Funder B 20, 30 before 2022 and 30 from 2022, one source written "I03 ").
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W60.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { legend } from "../steps.mjs";

// the data files beside the tests (a test may not import the runner, which imports it)
const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));
const text = (name) => readFileSync(`${FIXTURES}${name}`, "utf8");
const SELECTED = ["I01", "I02", "I03"];

// each node's x and y as the node table gives them
const PLACED = Object.fromEntries(
    text("funder-nodes.csv")
        .trim()
        .split("\n")
        .slice(1)
        .map((row) => row.split(","))
        .map(([id, , x, y]) => [id, [Number(x), Number(y)]]),
);

export default {
    id: "W60",
    name: "Funder Portfolio Map",
    data: "fixtures/funder-nodes.csv (27 nodes with x and y) and fixtures/funder-grants.csv (60 dated grants)",

    async prepare(p) {
        await p.openFile("funder-grants.csv");
        await p.session(
            async (s, { nodes, edges, selected }) => {
                const file = (body, name) => new File([body], name, { type: "text/csv" });
                // load-tables-with-column-roles: the node table (Key, Kind, X, Y) and the grants (From, To, Weight)
                const draft = await s.data.prepare(
                    {
                        config: {
                            nodeFile: file(nodes, "funder-nodes.csv"),
                            edgeFile: file(edges, "funder-grants.csv"),
                        },
                        name: "funder-nodes.csv + funder-grants.csv",
                    },
                    { guess: "values" },
                );
                await draft.load({
                    mapping: {
                        tables: {
                            nodes: { rowsAre: "nodes", key: "id", kind: "kind" },
                            edges: { rowsAre: "edges", source: "source", target: "target", weight: "amount" },
                        },
                    },
                    directed: true,
                    mode: "replace",
                });
                await s.data.setRole({ kind: "node", name: "x" }, "x");
                await s.data.setRole({ kind: "node", name: "y" }, "y");
                // fix-a-data-issue: graphty-element raises no Trim issue for a padded edge end (its value
                // fixes skip id and end columns: graphty-element/src/session/issues.ts isIdColumn), so the
                // padded name is a node of its own; it is merged into the trimmed one, the
                // merge-matching-nodes way
                for (const n of s.data.nodes()) {
                    const clean = String(n.id).trim();
                    if (clean !== n.id && s.data.node(clean)) await s.data.mergeNodes([clean, n.id], { into: clean });
                }
                // add-a-filter-card: Funder A's grants
                await s.visibility.addCondition({
                    effect: "keep",
                    rule: { kind: "edges", where: "data.funder == 'Funder A'" },
                    name: "Funder A",
                });
                // run-an-algorithm: Degree and Louvain (seeded), with the style the app's Run passes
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
                const degree = s.runs.start("degree", {}, { style: style("Degree") });
                await degree;
                await s.runs.start("louvain", {}, { seed: 1, style: style("Louvain") });
                // apply-a-layout: Keep positions, so the base map does not move
                await s.layout.set("fixed");
                await s.layout.settle();
                // bind-a-node-style-to-a-column and bind-an-edge-style-to-a-column
                for (const [target, spec] of [
                    ["node", { run: degree.id, field: "value", channel: "node.size" }],
                    ["edge", { column: { kind: "edge", name: "amount" }, channel: "edge.width" }],
                ]) {
                    const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                    const proposal = s.styles.proposeEncoding(spec);
                    if (!proposal.ok) throw new Error(`no ${spec.channel} binding: ${JSON.stringify(proposal)}`);
                    const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== spec.channel));
                    await s.styles.update(own.id, { set, encode: { ...own.encode, [spec.channel]: proposal.binding } });
                }
                // declare-a-field-role and move-the-timeline-window: award dates, 2019 to 2021
                await s.time.setField({ edges: { start: "data.award_date" } }, { asDates: true });
                await s.time.window({ from: "2019-01-01", to: "2022-01-01" });
                // select-nodes-on-the-canvas: three institutions
                await s.selection.apply({ nodes: selected }, "replace", { cause: "user" });
            },
            { nodes: text("funder-nodes.csv"), edges: text("funder-grants.csv"), selected: SELECTED },
        );
    },

    async walk(u) {
        await u.step("show the legend (L)", () => legend(u));
    },

    checks: {
        "every node sits at the node table's x and y": async (g) => {
            const at = await g.session((s) =>
                Object.fromEntries(
                    s.data.nodes().map((n) => {
                        const p = s.positions.get(n.id);
                        return [n.id, [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10]];
                    }),
                ),
            );
            assert.deepEqual(at, PLACED);
        },
        "the padded I03 was trimmed into I03: 27 nodes and 60 grants": async (g) => {
            // the whole graph: with the Funder A card on, the default (working graph) scope is what is shown
            const facts = await g.session((s) => ({
                ids: s.data.nodes({ scope: "graph" }).map((n) => n.id),
                edges: s.data.edges({ scope: "graph" }).length,
                ends: s.data
                    .edges({ scope: "graph" })
                    .flatMap((e) => [e.source, e.target])
                    .filter((id) => id !== String(id).trim()),
            }));
            assert.equal(facts.ids.length, 27);
            assert.equal(facts.edges, 60);
            assert.deepEqual(facts.ends, []);
        },
        "every shown grant is Funder A's": async (g) => {
            const funders = await g.session((s) => s.data.edges({ scope: "visible" }).map((e) => e.funder));
            assert.equal(funders.length, 40);
            assert.deepEqual([...new Set(funders)], ["Funder A"]);
        },
        "edge width grows with amount": async (g) => {
            const [widths, edges] = [await g.edgeLook("edge.width"), await g.edges()];
            assert.deepEqual(
                Object.keys(widths).filter((id) => widths[id] === null),
                [],
            );
            const sorted = [...edges].sort((a, b) => a.amount - b.amount);
            for (let i = 1; i < sorted.length; i++)
                assert.ok(widths[sorted[i].id] >= widths[sorted[i - 1].id], sorted[i].id);
        },
        "the 2019-2021 window holds Funder A's earlier grants, and the 2022-2024 window the rest": async (g) => {
            const periods = await g.session(async (s) => {
                const read = (from, to) => ({
                    from: new Date(s.time.current.from).toISOString().slice(0, 10),
                    inside: s.time.inside.edges,
                    shownInData: s.data.edges({ scope: "visible" }).filter((e) => {
                        const t = Date.parse(e.award_date);
                        return t >= Date.parse(from) && t < Date.parse(to);
                    }).length,
                });
                await s.time.window({ from: "2019-01-01", to: "2022-01-01" });
                const first = read("2019-01-01", "2022-01-01");
                await s.time.window({ from: "2022-01-01", to: "2025-01-01" });
                const second = read("2022-01-01", "2025-01-01");
                await s.time.window({ from: "2019-01-01", to: "2022-01-01" });
                return [first, second];
            });
            assert.deepEqual(
                periods.map((p) => p.from),
                ["2019-01-01", "2022-01-01"],
            );
            for (const p of periods) assert.equal(p.inside, p.shownInData, JSON.stringify(periods));
            assert.equal(periods[0].shownInData + periods[1].shownInData, 40);
        },
        "the three selected institutions' summary matches their grants": async (g) => {
            const facts = await g.session(async (s) => {
                const st = await s.selection.statistics();
                const degree = (id) => s.data.edges().filter((e) => e.source === id || e.target === id).length;
                const ds = s.selection.nodes.map((id) => degree(id));
                return {
                    selected: [...s.selection.nodes].sort(),
                    nodes: st.nodes,
                    degree: st.degree,
                    worked: { min: Math.min(...ds), max: Math.max(...ds) },
                };
            });
            assert.deepEqual(facts.selected, SELECTED);
            assert.equal(facts.nodes, 3);
            assert.deepEqual(facts.degree, facts.worked);
        },
        "the legend is shown": async (g) => {
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            assert.doesNotMatch(await region.innerText(), /No styles/);
        },
    },

    pending: [
        {
            step: "deliverable",
            action: "The selection summary gives the three institutions' grant totals (sum of amount)",
            reason: "missing in graphty-element: session.selection.statistics() sums the selected elements' own attributes, and a node selection has no total of its edges' amounts (graphty-element/src/session/selection/SelectionApi.ts)",
        },
        {
            step: 1,
            action: "Load grant records from OpenAlex/Dimensions/NIH RePORTER",
            reason: "missing: no OpenAlex, Dimensions or NIH RePORTER grant reader",
        },
        {
            step: 14,
            action: "Compare two periods (new, removed, persistent)",
            reason: "pending shared step compare-networks-side-by-side (missing: no period comparison of new, removed and persistent ties)",
        },
    ],
    knownBugs: [],
};
