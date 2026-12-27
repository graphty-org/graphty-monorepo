/**
 * W1132 Who Still Uses This Application Before We Retire It: an enterprise architecture model (12
 * applications, 6 interfaces, 8 capabilities, 4 data objects, 60 relations); keeping only "uses"
 * links and what lies upstream of the Ledger application leaves the 7 applications that use it,
 * directly or through another. Two in-degree runs (integrations and capabilities), each rescaled to
 * 0..1, combine into a Complexity score. Every runnable step is a shared step, so the test is the prepared state and the
 * deliverable check; capability rollup, collapsing a group and comparing with last quarter are pending.
 *
 * Differences from the plan, from the source:
 *  - the tables are loaded through graphty-element after "Open a file" (load-tables-with-column-roles'
 *    own call), not from a saved project;
 *  - the nodes' type is their kind, so "kind = uses" is a card on the edges alone (an edge branch),
 *    or it would also test the nodes' kind;
 *  - the two in-degree runs are runs of their own (the start option `as` names them), each made with
 *    the edge card set to its kind and the Ledger card off, then the cards are put back.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W1132.
 */
import assert from "node:assert/strict";

import { applyLayout, bindStyle, loadTables, look, scoreOf } from "../prepare-data.mjs";
import { hideRunLayers } from "../prepare-analysis.mjs";

const USERS = ["APP02", "APP03", "APP04", "APP05", "APP06", "APP07", "APP08"];
const kindRule = (kind) => ({
    kind: "union",
    side: "edges",
    within: "graph",
    branches: [
        { start: "all", steps: [{ op: "keep", rule: { kind: "categories", attribute: "data.kind", values: [kind] } }] },
    ],
});

export default {
    id: "W1132",
    name: "Who Still Uses This Application Before We Retire It",
    data: "fixtures/w1132-items.csv (30 items) and w1132-relations.csv (60 relations)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "w1132-items.csv",
            edges: "w1132-relations.csv",
            roles: { nodes: { key: "id", kind: "type" }, edges: { source: "from", target: "to" } },
            directed: true,
        });
        await p.session(
            async (s, o) => {
                const hit = s.find("Ledger").records.find((r) => r.kind === "node");
                await s.selection.apply({ nodes: [hit.id] }, "replace", { cause: "user" });
                const usage = await s.visibility.addCondition({ effect: "keep", name: "Usage only", rule: o.uses });
                const upstream = await s.visibility.addCondition({
                    effect: "keep",
                    name: "Uses Ledger",
                    rule: {
                        kind: "union",
                        side: "nodes",
                        within: "graph",
                        branches: [
                            {
                                start: "none",
                                steps: [
                                    { op: "add", rule: { kind: "hops", of: { nodes: [hit.id] }, direction: "in" } },
                                ],
                            },
                        ],
                    },
                });
                await s.visibility.updateCondition(upstream.id, { on: false });
                await s.runs.start("degree", { direction: "in" }, { as: "degree-integrations" });
                await s.visibility.updateCondition(usage.id, { rule: o.realizes });
                await s.runs.start("degree", { direction: "in" }, { as: "degree-capabilities" });
                await s.visibility.updateCondition(usage.id, { rule: o.uses });
                await s.visibility.updateCondition(upstream.id, { on: true });
                await s.data.deriveScore(
                    "Complexity",
                    [
                        { path: s.results.path("degree-integrations"), weight: 1 },
                        { path: s.results.path("degree-capabilities"), weight: 1 },
                    ],
                    { kind: "node" },
                );
            },
            { uses: kindRule("uses"), realizes: kindRule("realizes") },
        );
        // each Degree run adds a color layer above Everything ("Connections"), which would paint over
        // the type binding: the reader hides them, as the Style tree's switch does
        await hideRunLayers(p, ["degree-integrations", "degree-capabilities"]);
        await bindStyle(p, "node.color", "type");
        await applyLayout(p, "hierarchical", { options: { start: "APP01" } });
    },

    async walk() {},

    checks: {
        "the visible applications are Ledger and exactly the 7 that use it": async (g) => {
            const shown = await g.session((s) =>
                s.data
                    .nodes({ scope: "visible" })
                    .map((n) => String(n.id))
                    .sort(),
            );
            assert.deepEqual(shown, ["APP01", ...USERS]);
        },
        "each affected application carries its owner": async (g) => {
            const owners = await g.session((s, ids) => ids.map((id) => s.data.node(id).owner), USERS);
            assert.ok(
                owners.every((o) => typeof o === "string" && o.startsWith("team")),
                JSON.stringify(owners),
            );
        },
        "the Complexity column adds the two in-degree runs, each rescaled": async (g) => {
            const rows = await g.session((s) =>
                s.data
                    .nodes({ scope: "graph" })
                    .map((n) => [
                        String(n.id),
                        n.Complexity,
                        s.results.get("degree-integrations").node(n.id)?.value,
                        s.results.get("degree-capabilities").node(n.id)?.value,
                    ]),
            );
            // a score rescales each term to 0..1 by its smallest and largest (session.data.deriveScore)
            const want = scoreOf([rows.map((r) => r[2]), rows.map((r) => r[3])], [1, 1]);
            assert.ok(want.some((w) => w !== null));
            rows.forEach(([id, got], at) => {
                if (want[at] === null) assert.ok(got === null || got === undefined, `${id}: ${got} is none`);
                else assert.ok(Math.abs(got - want[at]) < 1e-9, `${id}: ${got} is ${want[at]}`);
            });
        },
        "each type has one color of its own": async (g) => {
            // "Uses Ledger" shows only applications: read every node of the graph
            const colors = await look(g, "node", "node.color", "graph");
            const types = await g.session((s) => s.data.nodes({ scope: "graph" }).map((n) => [String(n.id), n.type]));
            const by = {};
            for (const [id, type] of types) {
                by[type] ??= new Set();
                by[type].add(colors[id]);
            }
            assert.equal(Object.keys(by).length, 4);
            for (const [type, set] of Object.entries(by)) assert.equal(set.size, 1, type);
        },
        "the tree puts Ledger on its own level and its direct users on the next (each level a column)": async (g) => {
            const y = await g.session((s) =>
                Object.fromEntries(["APP01", "APP02", "APP03", "APP04"].map((id) => [id, s.positions.get(id).x])),
            );
            assert.ok(Math.abs(y.APP02 - y.APP03) < 1e-6 && Math.abs(y.APP03 - y.APP04) < 1e-6, JSON.stringify(y));
            assert.ok(Math.abs(y.APP01 - y.APP02) > 1e-3, JSON.stringify(y));
        },
    },

    pending: [
        {
            step: 1,
            action: "Roll realized capabilities up the capability hierarchy and flag ones with no other realizer",
            reason: "containment-hierarchy-rollup (missing): no hierarchy rollup",
        },
        {
            step: 2,
            action: "Collapse a group of applications into one node",
            reason: "group-collapse (partial): the app has no control for it; shared step ask-the-assistant is pending: assistant only",
        },
        {
            step: 3,
            action: "Compare the model with last quarter's export",
            reason: "graph-diff (pending: element-only; shared step diff-two-graph-versions): the element's compare join is not in the app",
        },
    ],
    knownBugs: [],
};
