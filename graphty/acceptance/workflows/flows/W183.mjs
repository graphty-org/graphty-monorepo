/**
 * W183 Kinship and Genealogical Network Analysis (GEDCOM, Ore Graph, P-Graph): a family of 12
 * people and 19 ties (descent, marriage, adopted) read as a directed kinship graph. The tree layout,
 * the line pattern by relation, the Descent only filter, the shortest path, every route and Steps away
 * are prepared through graphty-element (in that order: the paths run on what the filter shows); the
 * checks read the results. GEDCOM, the circuit census and pattern search are missing in the app, so
 * this workflow has no step of its own to walk.
 *
 * Differences from the plan, found in the source:
 *  - "Open a file" on kin-ties.csv adds k13, named only by an edge, as a node at once and raises no
 *    unknown-end issue, so the plan's add-nodes fix has nothing to fix; the test checks k13 is there.
 *  - The node table is loaded onto the edge list's nodes as a join on id (the join-columns-onto-nodes
 *    call), which is what the plan's two-table load amounts to for these files.
 *  - Steps away (bfs) follows every edge both ways (graphty-element/src/algorithms/BFSAlgorithm.ts reads
 *    the undirected view), so over the descent ties k02, k04, k06 and k10 are reached too, through
 *    their children: the plan's levels assumed it follows edges outward only.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W183.
 */
import assert from "node:assert/strict";
import { fileText } from "../prepare-data.mjs";

/**
 * Whether the drawing puts each group of nodes on its own row: some axis on which every node of a
 * group shares one coordinate, the groups in order along it.
 * @param positions node id to { x, y, z }
 * @param rows the groups, nearest the start first
 * @returns the axis, or null
 */
function rowAxis(positions, rows) {
    return (
        ["x", "y", "z"].find((axis) => {
            const at = rows.map((row) => row.map((id) => positions[id][axis]));
            const flat = at.every((values) => values.every((v) => Math.abs(v - values[0]) < 1e-3));
            const levels = at.map((values) => values[0]);
            const sign = Math.sign(levels[1] - levels[0]);
            return flat && sign !== 0 && levels.every((v, i) => i === 0 || Math.sign(v - levels[i - 1]) === sign);
        }) ?? null
    );
}

export default {
    id: "W183",
    name: "Kinship and Genealogical Network Analysis (GEDCOM, Ore Graph, P-Graph)",
    data: "fixtures/kin-ties.csv (19 ties) with fixtures/kin-people.csv (12 people) joined onto its nodes",

    async prepare(p) {
        await p.openFile("kin-ties.csv");
        await p.session(async (s, people) => {
            const palettes = s.catalog
                .palettes()
                .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                .map((palette) => palette.id);
            const style = (name) => ({
                name,
                groups: "layers",
                groupName: ({ rank, taken }) => {
                    let n = rank;
                    while (taken.includes(`Group ${n}`)) n += 1;
                    return `Group ${n}`;
                },
                groupPalettes: palettes,
            });
            // load-tables-with-column-roles: the people table onto the nodes, by id
            const file = new File([people], "kin-people.csv", { type: "text/csv" });
            await (
                await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" })
            ).load({ join: { keys: [{ file: "id", graph: "id" }], unmatchedRows: "add" } });
            await s.config.set({ data: { directed: true } });
            // apply-a-layout: Tree from k01
            await s.layout.set("hierarchical", { options: { start: "k01" } });
            await s.layout.settle();
            // bind-an-edge-style-to-a-column: line pattern by relation on the Everything edge layer
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
            const proposal = s.styles.proposeEncoding({
                column: { kind: "edge", name: "relation" },
                channel: "edge.style",
            });
            if (!proposal.ok) throw new Error(`no line pattern by relation: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "edge.style"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "edge.style": proposal.binding } });
            // add-a-filter-card: Descent only
            await s.visibility.addCondition({
                name: "Descent only",
                effect: "keep",
                rule: { kind: "categories", attribute: "data.relation", values: ["descent"] },
            });
            // find-a-path, find-every-route and Steps away, on what the filter shows
            await s.runs.start(
                "shortest-path",
                { source: "k11", target: "k12", direction: "all" },
                { style: { name: "Shortest path" } },
            );
            await s.selection.apply({ nodes: ["k07", "k10"] }, "replace");
            await s.runs.start(
                "all-paths",
                { source: "k07", target: "k10", direction: "all" },
                { style: { name: "Every route" } },
            );
            await s.runs.start("bfs", { source: "k01" }, { style: style("Steps away") });
        }, fileText("kin-people.csv"));
    },

    // Every step this workflow has of its own is pending (below).
    async walk() {},

    checks: {
        "12 people and k13, 19 ties, directed; k07 was born 1945 and has no death date": async (g) => {
            const facts = await g.session((s) => {
                const st = s.data.statistics({ scope: "all" });
                const k07 = s.data.node("k07");
                return {
                    nodes: st.nodeCount,
                    edges: st.edgeCount,
                    directed: st.directedness,
                    k13: s.data.node("k13") !== undefined,
                    born: Number(k07?.born),
                    died: k07?.died ?? "",
                };
            });
            assert.deepEqual(facts, { nodes: 13, edges: 19, directed: "directed", k13: true, born: 1945, died: "" });
        },
        "the Descent only card shows the 14 descent ties": async (g) =>
            assert.equal(await g.session((s) => s.data.statistics({ scope: "visible" }).edgeCount), 14),
        "the shortest path from k11 to k12 is 4 steps through k07 and k08": async (g) => {
            const on = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
                const result = s.results.get(run.id);
                return s.data
                    .nodes()
                    .filter((n) => result.node(n.id)?.onPath === true)
                    .map((n) => n.id)
                    .sort();
            });
            assert.ok(
                JSON.stringify(on) === JSON.stringify(["k03", "k07", "k08", "k11", "k12"]) ||
                    JSON.stringify(on) === JSON.stringify(["k04", "k07", "k08", "k11", "k12"]),
                `the route's nodes: ${JSON.stringify(on)}`,
            );
        },
        "every route between k07 and k10 is the one through k11": async (g) => {
            const facts = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "all-paths");
                const result = s.results.get(run.id);
                return {
                    status: run.status,
                    routes: result.graph.found,
                    on: s.data
                        .nodes()
                        .filter((n) => result.node(n.id)?.in === true)
                        .map((n) => n.id)
                        .sort(),
                };
            });
            assert.equal(facts.status, "succeeded");
            assert.deepEqual(facts.on, ["k07", "k10", "k11"]);
            assert.equal(facts.routes, 1);
        },
        "Steps away from k01 over descent ties, either way: k03 and k05, then k02 and k07 to k09, then the rest":
            async (g) => {
                const levels = await g.session((s) => {
                    const run = s.runs.list().find((r) => r.algorithm === "bfs");
                    const result = s.results.get(run.id);
                    return Object.fromEntries(s.data.nodes().map((n) => [n.id, result.node(n.id)?.level ?? null]));
                });
                assert.deepEqual(levels, {
                    k01: 0,
                    k02: 2,
                    k03: 1,
                    k04: 3,
                    k05: 1,
                    k06: 3,
                    k07: 2,
                    k08: 2,
                    k09: 2,
                    k10: 4,
                    k11: 3,
                    k12: 3,
                    k13: 3,
                });
            },
        "the Tree layout from k01 puts each node on the row of its hop distance over the descent ties it shows": async (
            g,
        ) => {
            const positions = await g.session((s) =>
                Object.fromEntries(s.data.nodes().map((n) => [n.id, s.positions.get(n.id)])),
            );
            // the layout lays out what the filters show (graphty-element/src/session/layoutRunner.ts), so
            // with Descent only on its rows are the hops over descent ties, either way: Steps away's levels
            const rows = [
                ["k01"],
                ["k03", "k05"],
                ["k02", "k07", "k08", "k09"],
                ["k04", "k06", "k11", "k12", "k13"],
                ["k10"],
            ];
            assert.ok(rowAxis(positions, rows), `rows by hop distance: ${JSON.stringify(positions)}`);
        },
        "the line pattern follows relation: descent, marriage and adopted differ": async (g) => {
            const byRelation = await g.session((s) => {
                const out = {};
                // the whole graph: the Descent only card hides the marriage and adopted ties
                for (const e of s.data.edges({ scope: "graph" })) {
                    out[e.relation] ??= new Set();
                    out[e.relation].add(JSON.stringify(s.styles.explain({ edge: e.id }).merged["edge.style"]));
                }
                return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
            });
            for (const [relation, styles] of Object.entries(byRelation))
                assert.equal(styles.length, 1, `every ${relation} tie has one pattern`);
            assert.equal(new Set(Object.values(byRelation).map((v) => v[0])).size, 3, JSON.stringify(byRelation));
        },
    },

    pending: [
        {
            step: 1,
            action: "Open a GEDCOM file as an Ore graph or a p-graph",
            reason: "missing capability: no GEDCOM import",
        },
        {
            step: 12,
            action: "Count matrimonial circuits and compute the relinking index",
            reason: "missing capability: no circuit census or relinking index",
        },
        {
            step: 13,
            action: "Search for marriage circuits as a pattern (for example a cousin marriage)",
            reason: "missing capability: no pattern search",
        },
    ],
    knownBugs: [],
};
