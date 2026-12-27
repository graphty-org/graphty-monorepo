/**
 * W91 Reporter's Spreadsheet to a Network Without Code: a reporter's hand-built people and ties
 * sheets become a chart of brokers and clusters. Every step is a shared step, so the test opens
 * the tables (a project fixture built by fixtures/build-table-projects.mjs), prepares the rest
 * through graphty-element and checks the combined deliverable.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W91.
 * Corrections to the plan, from the source: graphty-element raises an "unknown-end" issue only for
 * an end the load added (graphty-element/src/session/issues.ts, loadIssues); a row left out at load
 * raises none. So the fixture loads with unknown ends added, x9 among them, and "Add nodes" settles
 * the issue keeping x9. Leiden's grouping field is "group".
 */
import assert from "node:assert/strict";

export default {
    id: "W91",
    name: "Reporter's Spreadsheet to a Network Without Code",
    data: "fixtures/w91-newsroom.graphty.json (newsroom-people.csv and newsroom-ties.csv, built by fixtures/build-table-projects.mjs)",

    async prepare(p) {
        await p.openProject("w91-newsroom.graphty.json");
        const facts = await p.session((s) => ({ nodes: s.data.nodes().length, edges: s.data.edges().length }));
        assert.deepEqual(facts, { nodes: 11, edges: 14 }, "the fixture is the 10 people and companies, x9 and 14 ties");
        const unknown = await p.session((s) =>
            s.data
                .issues()
                .filter((issue) => issue.code === "unknown-end")
                .flatMap((issue) => issue.params.examples.map(String)),
        );
        assert.deepEqual(unknown, ["x9"], "before the fix, one unknown-end issue names x9");
        await p.session(async (s) => {
            // fix-a-data-issue: the edge p8-x9 names the unknown node x9; Add nodes
            for (const issue of s.data.issues()) if (issue.code === "unknown-end") await s.data.fix(issue, "add-nodes");
            // apply-a-layout: the force layout with the app's starting seed
            await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
            await s.layout.settle();
            // add-a-filter-card, before the runs so they rank the shown graph
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "range", attribute: "data.weight", min: 2 },
                name: "Ties 2 and over",
            });
            // run-an-algorithm, twice, with the style the app's Run passes (graphty/src/workspace/analyze/run.ts)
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
            await s.runs.start("betweenness", {}, { style: style("Betweenness") });
            await s.runs.start("leiden", { randomSeed: 1 }, { style: style("Leiden") });
            // bind node size, node color, edge width and the tooltip, written into the Everything
            // layers as the Style panel does (graphty/src/workspace/style/row.ts)
            const bind = async (target, entries) => {
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                const encode = { ...own.encode };
                for (const [channel, spec] of entries) {
                    const proposal = s.styles.proposeEncoding({ ...spec, channel });
                    if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                    encode[channel] = proposal.binding;
                }
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => !(c in encode)));
                await s.styles.update(own.id, { set, encode });
            };
            await bind("node", [
                ["node.size", { run: "betweenness", field: "value" }],
                ["node.color", { run: "leiden", field: "group" }],
                ["node.tooltip", { column: { kind: "node", name: "label" } }],
            ]);
            await bind("edge", [["edge.width", { column: { kind: "edge", name: "weight" } }]]);
            // save-and-open-a-camera-view and build-and-play-a-tour
            await s.views.save([{ name: "Published chart" }]);
            await s.tours.save([{ name: "Walk-through", tour: { stops: [{ view: "Published chart" }] } }]);
        });
    },

    // every step of this workflow is a shared step: nothing is walked here
    async walk() {},

    checks: {
        "Add nodes keeps x9 and no data issue is left": async (g) => {
            const { ids, issues } = await g.session((s) => ({
                ids: s.data.nodes().map((n) => String(n.id)),
                issues: s.data.issues().map((i) => i.code),
            }));
            assert.equal(ids.length, 11);
            assert.ok(ids.includes("x9"), "x9 is a node");
            assert.deepEqual(issues, [], "no data issue is left");
        },
        "'Ties 2 and over' shows 12 of the 14 ties, without p7-p8 and p8-c2": async (g) => {
            const { visible, counts } = await g.session((s) => {
                const card = s.visibility.conditions.find((c) => c.name === "Ties 2 and over");
                return {
                    visible: s.data
                        .edges({ scope: "visible" })
                        .map((e) => [e.source, e.target].map(String).sort().join("-")),
                    counts: s.visibility.conditionCounts().find((c) => c.id === card.id)?.edges,
                };
            });
            assert.equal(visible.length, 12);
            assert.ok(!visible.includes("p7-p8") && !visible.includes("c2-p8"), JSON.stringify(visible));
            assert.deepEqual([counts?.matched, counts?.total], [12, 14]);
        },
        "the two brokers p4 and p5 have the highest Betweenness": async (g) => {
            const top = await g.session((s) => {
                const r = s.results.get("betweenness");
                return s.data
                    .nodes()
                    .map((n) => [String(n.id), r.node(n.id)?.value ?? -1])
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 2)
                    .map(([id]) => id)
                    .sort();
            });
            assert.deepEqual(top, ["p4", "p5"]);
        },
        "Leiden puts p1 and p6 in different groups, with a Leiden folder of Group layers": async (g) => {
            const { p1, p6, groups, folder } = await g.session((s) => {
                const r = s.results.get("leiden");
                const names = s.styles.list().map((l) => l.name);
                return {
                    p1: r.node("p1")?.group,
                    p6: r.node("p6")?.group,
                    groups: new Set(s.data.nodes().map((n) => r.node(n.id)?.group)).size,
                    folder: names.filter((n) => /^Group \d+$/.test(n)).length,
                };
            });
            assert.notEqual(p1, p6);
            assert.equal(folder, groups, "one Group layer per Leiden group");
        },
        "p4 is drawn larger than p1, and p1 and p6 in different colors": async (g) => {
            const look = await g.session((s) =>
                Object.fromEntries(["p1", "p4", "p6"].map((id) => [id, s.styles.explain({ node: id }).merged])),
            );
            assert.ok(look.p4["node.size"] > look.p1["node.size"], JSON.stringify(look));
            assert.notDeepEqual(look.p1["node.color"], look.p6["node.color"]);
        },
        "the weight-5 tie p1-p2 is wider than the weight-3 tie p3-p4": async (g) => {
            const width = await g.session((s) => {
                const of = (a, b) => {
                    const e = s.data.edges().find((x) => String(x.source) === a && String(x.target) === b);
                    return s.styles.explain({ edge: e.id }).merged["edge.width"];
                };
                return { strong: of("p1", "p2"), weak: of("p3", "p4") };
            });
            assert.ok(width.strong > width.weak, JSON.stringify(width));
        },
        "the graph is undirected and the tour 'Walk-through' plays 'Published chart'": async (g) => {
            const facts = await g.session((s) => ({
                directed: s.config.data.directed,
                view: s.views.has("Published chart"),
                tour: s.tours.get("Walk-through")?.stops.map((stop) => stop.view),
            }));
            assert.deepEqual(facts, { directed: false, view: true, tour: ["Published chart"] });
        },
    },

    pending: [],
    knownBugs: [],
};
