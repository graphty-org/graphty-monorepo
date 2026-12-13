/**
 * W185 Family Tree to Relationship Graph or Wall Chart (GEDCOM, Gramps, Graphviz): the family of
 * W183 drawn as a tree around Gunnar Holm (k07), cut to his two-step neighborhood, with the
 * relationship path from Knut (k11) to Hilde (k08) and the living hidden for a public wall chart. All
 * of it is prepared through graphty-element in the workflow's order (the path runs inside the
 * neighborhood and before Hide living); the checks read the result. GEDCOM import and naming the
 * relationship are missing in the app, so this workflow has no step of its own to walk.
 *
 * Differences from the plan, found in the source:
 *  - "Open a file" on kin-ties.csv adds k13 at once and raises no unknown-end issue, so the plan's
 *    add-nodes fix has nothing to fix.
 *  - The people table is joined onto the edge list's nodes by id (the join-columns-onto-nodes call).
 *  - "died is empty" is graphty-element's text rule with an empty pattern (a value is there), negated.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W185.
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
    id: "W185",
    name: "Family Tree to Relationship Graph or Wall Chart (GEDCOM, Gramps, Graphviz)",
    data: "fixtures/kin-ties.csv (19 ties) with fixtures/kin-people.csv (12 people) joined onto its nodes",

    async prepare(p) {
        await p.openFile("kin-ties.csv");
        await p.session(async (s, people) => {
            // load-tables-with-column-roles: the people table onto the nodes, by id
            const file = new File([people], "kin-people.csv", { type: "text/csv" });
            await (
                await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" })
            ).load({ join: { keys: [{ file: "id", graph: "id" }], unmatchedRows: "add" } });
            await s.config.set({ data: { directed: true } });
            // apply-a-layout: Tree from k07
            await s.layout.set("hierarchical", { options: { start: "k07" } });
            await s.layout.settle();
            // filter-to-a-neighborhood: two steps around k07, both ways
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "neighborhood", seeds: ["k07"], depth: 2 },
            });
            // bind-an-edge-style-to-a-column: line pattern by relation
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
            const proposal = s.styles.proposeEncoding({
                column: { kind: "edge", name: "relation" },
                channel: "edge.style",
            });
            if (!proposal.ok) throw new Error(`no line pattern by relation: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "edge.style"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "edge.style": proposal.binding } });
            // find-a-path: k11 to k08, both ways
            await s.runs.start(
                "shortest-path",
                { source: "k11", target: "k08", direction: "all" },
                { style: { name: "Shortest path" } },
            );
            // add-a-filter-card: Hide living (those with no death date)
            await s.visibility.addCondition({
                name: "Hide living",
                effect: "exclude",
                rule: { kind: "not", of: { kind: "text", reads: "data.died", mode: "regex", text: "" } },
            });
        }, fileText("kin-people.csv"));
    },

    // Every step this workflow has of its own is pending (below).
    async walk() {},

    checks: {
        "the two-step neighborhood of k07 is the nine people graphty-element reaches": async (g) => {
            // a neighborhood walk stays inside what is shown, and Hide living hides k07 itself: read it
            // with that card off, as the tree looked before the living were hidden
            const reached = await g.session(async (s) => {
                const card = s.visibility.conditions.find((c) => c.name === "Hide living");
                await s.visibility.updateCondition(card.id, { on: false });
                const members = [...(await s.selection.members({ neighborsOf: ["k07"], depth: 2 })).nodes].sort();
                await s.visibility.updateCondition(card.id, { on: true });
                return members;
            });
            assert.deepEqual(reached, ["k01", "k02", "k03", "k04", "k05", "k07", "k08", "k10", "k11"]);
        },
        "with Hide living on, exactly k01 to k05 are shown": async (g) =>
            assert.deepEqual(await g.session((s) => [...s.visibility.nodes].sort()), [
                "k01",
                "k02",
                "k03",
                "k04",
                "k05",
            ]),
        "the path from k11 to k08 is 3 steps through k07": async (g) => {
            const on = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
                const result = s.results.get(run.id);
                // Hide living hides most of the route: read every node, not only the shown ones
                return s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => result.node(n.id)?.onPath === true)
                    .map((n) => n.id)
                    .sort();
            });
            assert.ok(
                ["k03,k07,k08,k11", "k04,k07,k08,k11"].includes(on.join(",")),
                `the route's nodes: ${JSON.stringify(on)}`,
            );
        },
        "adopted, marriage and descent ties have three different line patterns": async (g) => {
            const byRelation = await g.session((s) => {
                const out = {};
                // every tie, shown or not: the neighborhood and Hide living cards hide the adopted ones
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
        "the Tree layout from k07 puts each node on the row of its hop distance": async (g) => {
            // the layout lays out what the filters show, and Hide living hides k07, the tree's start:
            // read the tree with that card off, as it was drawn before the living were hidden
            const positions = await g.session(async (s) => {
                const card = s.visibility.conditions.find((c) => c.name === "Hide living");
                await s.visibility.updateCondition(card.id, { on: false });
                await s.layout.settle();
                const at = Object.fromEntries(s.data.nodes().map((n) => [n.id, s.positions.get(n.id)]));
                await s.visibility.updateCondition(card.id, { on: true });
                await s.layout.settle();
                return at;
            });
            const rows = [["k07"], ["k03", "k04", "k10", "k11"], ["k01", "k02", "k05", "k08"]];
            assert.ok(rowAxis(positions, rows), `rows by hop distance: ${JSON.stringify(positions)}`);
        },
    },

    pending: [
        { step: 1, action: "Open the GEDCOM export", reason: "missing capability: no GEDCOM import" },
        {
            step: 11,
            action: "Name the relationship (for example second cousin once removed)",
            reason: "missing capability: no kinship naming",
        },
    ],
    knownBugs: [],
};
