/**
 * W108 Active Directory Attack Path Analysis in BloodHound: a red teamer marks the account they own,
 * drops relations that cannot be abused, finds the shortest and every route to Domain Admins, fades
 * what is off the path and reads what the owned account can reach. The directory export is a
 * project fixture (fixtures/build-table-projects.mjs); every runnable step is a shared step,
 * prepared through graphty-element. SharpHound import, set-to-set paths, path grouping and run
 * comparisons are pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W108.
 * The Tree's align names how its layers stand (layout/src/indexed/multipartite.ts): "vertical" layers
 * are columns, laid left to right from the start node, so the plan's left-to-right Tree is
 * align "vertical" (its "horizontal" stacks the layers as rows).
 */
import assert from "node:assert/strict";

import { hideRunLayers } from "../prepare-analysis.mjs";

const PATH = ["alice", "helpdesk", "ws01", "svc-sql", "srv01", "it-admins", "domain-admins"];

export default {
    id: "W108",
    name: "Active Directory Attack Path Analysis in BloodHound",
    data: "fixtures/ad-graph.graphty.json (ad-edges.csv and ad-objects.csv, built by fixtures/build-table-projects.mjs)",

    async prepare(p) {
        await p.openProject("ad-graph.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [9, 11],
            "the fixture is 9 directory objects and 11 relations",
        );
        const runs = await p.session(async (s) => {
            const owned = await s.sets.createFrom({ where: "data.owned == 'yes'" }, { name: "Owned" });
            const hit = s.find("alice").records.find((r) => r.kind === "node");
            await s.selection.apply({ nodes: [hit.id] }, "replace", { cause: "user" });
            await s.selection.apply({ nodes: ["alice"] }, "replace", { cause: "user" });
            await s.visibility.addCondition({
                effect: "exclude",
                rule: { kind: "categories", attribute: "data.kind", values: ["SameDepartment"] },
                name: "Abusable edges",
            });
            const path = await s.runs.start(
                "shortest-path",
                { source: "alice", target: "domain-admins", direction: "out" },
                { style: { name: "Shortest path" } },
            );
            await s.selection.apply({ nodes: ["alice", "domain-admins"] }, "replace");
            const routes = await s.runs.start(
                "all-paths",
                { source: "alice", target: "domain-admins", direction: "out", maxLength: 8 },
                { style: { name: "Every route" } },
            );
            await s.styles.add({
                name: "Off the path",
                target: "node",
                selector: { match: "expression", where: `!(${s.results.path(path.runId, "onPath")} == \`true\`)` },
                set: { "node.opacity": 0.2 },
            });
            await s.layout.set("hierarchical", { options: { start: "alice", align: "vertical" } });
            await s.layout.settle();
            await s.selection.apply({ neighborsOf: ["it-admins"], depth: 1 }, "replace", { cause: "user" });
            const bind = async (target, channel, column) => {
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                const proposal = s.styles.proposeEncoding({ column: { kind: target, name: column }, channel });
                if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
            };
            await bind("node", "node.color", "type");
            await bind("edge", "edge.color", "kind");
            const { id } = await s.visibility.addCondition({
                effect: "keep",
                // a "hops" leaf is valid only as a step of a "union" leaf
                rule: {
                    kind: "union",
                    side: "nodes",
                    within: "graph",
                    branches: [
                        {
                            start: "none",
                            steps: [
                                { op: "add", rule: { kind: "hops", of: { set: owned }, direction: "out", max: 3 } },
                            ],
                        },
                    ],
                },
                name: "Reach of owned",
            });
            await s.visibility.updateCondition(id, { on: false });
            // hover-a-node, prepared last: a real pointer move would replace it
            s.selection.hover("svc-sql");
            return [path.runId, routes.runId];
        });
        // the runs' layers paint every node on the path vermilion over the Everything layer's type
        // colors (alice, helpdesk and ws01 all lie on it): the reader switches them off to read the
        // type colors, as the Style tree's switch does
        await hideRunLayers(p, runs);
    },

    // every runnable step is a shared step: nothing is walked here
    async walk() {},

    checks: {
        // tier0 and owned hold only yes and no, which graphty-element offers to read as yes/no;
        // the steps match them as text, so those two offers are the only issues the data raises
        "the fixture raised no data issue but the two yes/no offers": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .issues()
                        .map((issue) => `${issue.code}:${issue.column?.kind}.${issue.column?.name}`)
                        .sort(),
                ),
                ["could-be-yes-no:node.owned", "could-be-yes-no:node.tier0"],
            ),
        "the shortest path from alice to domain-admins runs through svc-sql": async (g) => {
            const path = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
                const r = s.results.get(run.id);
                return s.data
                    .nodes()
                    .filter((n) => r.node(n.id)?.onPath)
                    .sort((a, b) => r.node(a.id).order - r.node(b.id).order)
                    .map((n) => String(n.id));
            });
            assert.deepEqual(path, PATH);
        },
        "Every route lists exactly that one route": async (g) => {
            const routes = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "all-paths");
                return s.results.get(run.id).graph.paths.map((p) => p.nodes.map(String));
            });
            assert.deepEqual(routes, [PATH]);
        },
        "the set 'Owned' holds alice": async (g) => {
            const members = await g.session(async (s) => {
                const set = s.sets.list().find((x) => x.name === "Owned");
                return [...(await s.scope.resolve({ set: set.id })).nodes].map(String);
            });
            assert.deepEqual(members, ["alice"]);
        },
        "'Off the path' paints the 2 nodes not on it, bob and dc01": async (g) => {
            const count = await g.session((s) => {
                const layer = s.styles.list().find((l) => l.name === "Off the path");
                return s.styles.counts(layer.id).matched;
            });
            assert.equal(count, 2);
        },
        "User, Group and Computer nodes get three colors": async (g) => {
            const colors = await g.session((s) =>
                ["alice", "helpdesk", "ws01"].map((id) =>
                    JSON.stringify(s.styles.explain({ node: id }).merged["node.color"]),
                ),
            );
            assert.equal(new Set(colors).size, 3, JSON.stringify(colors));
        },
        "the Tree puts alice left of domain-admins": async (g) => {
            const x = await g.session((s) => ["alice", "domain-admins"].map((id) => s.positions.get(id)?.x));
            assert.ok(x[0] < x[1], JSON.stringify(x));
        },
    },

    pending: [
        {
            step: 1,
            action: "Ingest a SharpHound zip",
            reason: "missing capability security-format-import: no app or package feature: SharpHound / AzureHound reader",
        },
        {
            step: 10,
            action: "Paths from all owned to all high value",
            reason: "missing capability set-to-set-paths: no app or package feature: source-set to target-set path query",
        },
        {
            step: 13,
            action: "Group near-duplicate paths",
            reason: "missing capability path-grouping: no app or package feature: path grouping",
        },
        {
            step: 22,
            action: "Compare analysis runs",
            reason: "shared step diff-two-graph-versions is pending (element-only): graphty-element has a compare join the app never reaches. Prepare it from that shared step once it lands.",
        },
        {
            step: 23,
            action: "Compare two states side by side",
            reason: "shared step compare-networks-side-by-side is pending (missing): Missing in the app and graphty-element. Prepare it from that shared step once it lands.",
        },
    ],
    knownBugs: [],
};
