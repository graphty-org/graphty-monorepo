/**
 * W47 Two-Mode Data and Very Large Graphs: the plan pairs a small two-mode study (part A) with a very
 * large graph (part B). Part A runs here: the Davis Southern Women memberships read as a node table
 * (kind = woman or event) and an edge table, laid out in two columns, projected through a join into
 * edges between women who share an event, and filtered to the pairs sharing two or more. Part B's
 * only runnable step, rendering and navigating BioPlex 3, is pending because that sample is marked
 * Large and downloads from graphty.app, and acceptance runs stay offline. Every runnable step of
 * part A is a shared step, so the walk is empty.
 *
 * Fixtures: fixtures/memberships.csv (member, event: 89 rows, 18 women and 14 events, from the
 * Davis Southern Women data as graph-samples publishes it) and fixtures/memberships-nodes.csv (id,
 * kind = woman or event: 32 rows).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W47.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// the data files beside the tests (a test may not import the runner, which imports it)
const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));
const text = (name) => readFileSync(`${FIXTURES}${name}`, "utf8");

// what the prepare recorded before the projection, and the projection's shared-count column
let made = null;

export default {
    id: "W47",
    name: "Two-Mode Data and Very Large Graphs",
    data: "Part A: fixtures/memberships-nodes.csv (32 nodes) and fixtures/memberships.csv (89 memberships); part B (BioPlex 3) pending",

    async prepare(p) {
        await p.openFile("memberships.csv");
        made = await p.session(
            async (s, { nodes, edges }) => {
                const file = (body, name) => new File([body], name, { type: "text/csv" });
                // load-tables-with-column-roles: the node table with Kind, and the membership table
                const draft = await s.data.prepare(
                    {
                        config: {
                            nodeFile: file(nodes, "memberships-nodes.csv"),
                            edgeFile: file(edges, "memberships.csv"),
                        },
                        name: "memberships-nodes.csv + memberships.csv",
                    },
                    { guess: "values" },
                );
                await draft.load({
                    mapping: {
                        tables: {
                            nodes: { rowsAre: "nodes", key: "id", kind: "kind" },
                            edges: { rowsAre: "edges", source: "member", target: "event" },
                        },
                    },
                    directed: false,
                    mode: "replace",
                });
                // apply-a-layout: Two columns by kind
                await s.layout.set("bipartite", { options: { groupBy: "kind" } });
                await s.layout.settle();
                const columns = { woman: new Set(), event: new Set() };
                for (const n of s.data.nodes()) columns[n.kind].add(Math.round(s.positions.get(n.id).x * 1000));
                const before = {
                    nodes: s.data.nodes().length,
                    edges: s.data.edges().length,
                    columns: { woman: [...columns.woman], event: [...columns.event] },
                };
                const membership = new Set(s.data.edges().map((e) => e.id));
                // join-columns-onto-nodes: the membership table joined as edges between women sharing an event
                // session.data.import ignores a join choice (issue #11096), so the join is
                // made as the app's join screen makes it: a draft onto the graph, loaded with the join
                await (
                    await s.data.prepare(
                        { config: { file: file(edges, "memberships.csv") }, name: "memberships.csv" },
                        { onto: "graph" },
                    )
                ).load({
                    join: {
                        keys: [{ file: "member", graph: "id" }],
                        shape: "link",
                        // a projection counts every shared event: no event is too big to link its
                        // members (the default cap of 10 would drop E8's 14 and E9's 12 women)
                        link: { columns: ["event"], as: "edges", maxShared: before.nodes },
                    },
                });
                // the snapshot keeps edges in source-node order, not load order, so the projection's
                // edges are the ones whose ids the membership edges did not have
                const projected = s.data.edges().filter((e) => !membership.has(e.id));
                const shared = Object.keys(projected[0] ?? {}).find(
                    (k) => !["id", "source", "target"].includes(k) && typeof projected[0][k] === "number",
                );
                // add-a-filter-card: the pairs sharing two or more events
                await s.visibility.addCondition({
                    effect: "keep",
                    rule: { kind: "edges", where: `data.${shared} >= \`2\`` },
                    name: "Shared 2+",
                });
                return { before, shared, projected: projected.map((e) => e.id) };
            },
            { nodes: text("memberships-nodes.csv"), edges: text("memberships.csv") },
        );
    },

    // every runnable step of part A is a shared step, prepared above
    async walk() {},

    checks: {
        "before the projection, 32 nodes (18 women, 14 events): women in one column, events in another": async () => {
            assert.equal(made.before.nodes, 32);
            assert.equal(made.before.columns.woman.length, 1, JSON.stringify(made.before.columns));
            assert.equal(made.before.columns.event.length, 1, JSON.stringify(made.before.columns));
            assert.notEqual(made.before.columns.woman[0], made.before.columns.event[0]);
        },
        "the projection joins women who share an event, with a shared count": async (g) => {
            assert.ok(made.shared, "the projected edges carry a shared count");
            const facts = await g.session((s, ids) => {
                // the whole graph: the Shared 2+ card hides the membership edges, which carry no shared count
                const kind = new Map(s.data.nodes({ scope: "graph" }).map((n) => [n.id, n.kind]));
                const events = new Map();
                const all = s.data.edges({ scope: "graph" });
                for (const e of all) {
                    if (ids.includes(e.id)) continue;
                    const [w, ev] = kind.get(e.source) === "woman" ? [e.source, e.target] : [e.target, e.source];
                    (events.get(w) ?? events.set(w, new Set()).get(w)).add(ev);
                }
                return all
                    .filter((e) => ids.includes(e.id))
                    .map((e) => ({
                        ends: [kind.get(e.source), kind.get(e.target)],
                        common: [...(events.get(e.source) ?? [])].filter((ev) => events.get(e.target)?.has(ev)).length,
                        count: e[
                            Object.keys(e).find(
                                (k) => !["id", "source", "target"].includes(k) && typeof e[k] === "number",
                            )
                        ],
                    }));
            }, made.projected);
            assert.ok(facts.length > 0, "the join made edges");
            for (const f of facts) {
                assert.deepEqual(f.ends, ["woman", "woman"]);
                assert.ok(f.common > 0, "the two women share an event");
                assert.equal(f.count, f.common, "the shared count is the number of events they share");
            }
        },
        "with Shared 2+ on, every shown projected edge's shared count is 2 or more": async (g) => {
            const shown = await g.session(
                (s, { ids, shared }) =>
                    s.data
                        .edges({ scope: "visible" })
                        .filter((e) => ids.includes(e.id))
                        .map((e) => e[shared]),
                { ids: made.projected, shared: made.shared },
            );
            assert.ok(shown.length > 0);
            assert.deepEqual(
                shown.filter((v) => v < 2),
                [],
            );
        },
    },

    pending: [
        {
            step: 8,
            action: "Render and navigate the large graph (part B)",
            reason: "BioPlex 3 (HCT116) is a Large sample that downloads from graphty.app, and the acceptance run stays offline",
        },
        {
            step: 5,
            action: "Extract a backbone (disparity filter, SDSM) from the projection",
            reason: "missing: no backbone extraction (disparity filter, SDSM); only threshold and Top N filters",
        },
        {
            step: 10,
            action: "Collapse a community into one node",
            reason: "pending shared step collapse-a-group (assistant only: no form or menu collapses a group; the node menu's Collapse undoes a server Expand)",
        },
        {
            step: 11,
            action: "Minimap overview",
            reason: "element-only: graphty-element's minimap is never switched on by the app",
        },
        { step: 12, action: "Fit an SBM", reason: "missing: no stochastic block model in the app or packages" },
    ],
    knownBugs: [],
};
