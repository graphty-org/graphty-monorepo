/**
 * W109 Enterprise Attack Path Management and Choke Point Remediation: a defender marks Tier Zero,
 * paints everything with a path into it, ranks the choke points and asks what removing one would
 * cut off. The directory export is a project fixture (fixtures/build-table-projects.mjs); every
 * runnable step is a shared step, prepared through graphty-element. Set-to-set paths and comparing
 * runs over time are pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W109.
 * The Tree's align names how its layers stand (layout/src/indexed/multipartite.ts): "vertical" layers
 * are columns, laid left to right from the start node, so the plan's left-to-right Tree is
 * align "vertical" (its "horizontal" stacks the layers as rows).
 */
import assert from "node:assert/strict";

export default {
    id: "W109",
    name: "Enterprise Attack Path Management and Choke Point Remediation",
    data: "fixtures/ad-graph.graphty.json (ad-edges.csv and ad-objects.csv, built by fixtures/build-table-projects.mjs)",

    async prepare(p) {
        await p.openProject("ad-graph.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [9, 11],
            "the fixture is 9 directory objects and 11 relations",
        );
        await p.session(async (s) => {
            const tier0 = await s.sets.createFrom({ where: "data.tier0 == 'yes'" }, { name: "Tier Zero" });
            // a "hops" leaf is valid only as a step of a "union" leaf
            const upstream = {
                kind: "union",
                side: "nodes",
                within: "graph",
                branches: [
                    {
                        start: "none",
                        steps: [{ op: "add", rule: { kind: "hops", of: { set: tier0 }, direction: "in" } }],
                    },
                ],
            };
            await s.styles.add({
                name: "Upstream of Tier Zero",
                target: "node",
                selector: { match: "rule", where: upstream },
                set: { "node.color": "#FFA500" },
            });
            await s.runs.start(
                "betweenness",
                {},
                {
                    style: {
                        name: "Betweenness",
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
            await s.selection.apply({ nodes: ["svc-sql"] }, "replace", { cause: "user" });
            await s.runs.start("removal-impact", { nodes: ["svc-sql"] });
            await s.visibility.addCondition({
                effect: "exclude",
                rule: { kind: "categories", attribute: "data.kind", values: ["SameDepartment"] },
                name: "Abusable edges",
            });
            await s.runs.start(
                "shortest-path",
                { source: "bob", target: "domain-admins", direction: "out" },
                { style: { name: "Shortest path" } },
            );
            await s.selection.apply({ nodes: ["alice", "domain-admins"] }, "replace");
            await s.runs.start(
                "all-paths",
                { source: "alice", target: "domain-admins", direction: "out", maxLength: 8 },
                { style: { name: "Every route" } },
            );
            const { id } = await s.visibility.addCondition({ effect: "keep", rule: upstream, name: "Into Tier Zero" });
            await s.visibility.updateCondition(id, { on: false });
            await s.layout.set("hierarchical", { options: { start: "alice", align: "vertical" } });
            await s.layout.settle();
            await s.time.setField({ edges: { start: "data.time" } }, { asDates: true });
        });
    },

    // every runnable step is a shared step: nothing is walked here
    async walk() {},

    checks: {
        "Betweenness ranks svc-sql among the top two of the nodes upstream of Tier Zero": async (g) => {
            const top = await g.session(async (s) => {
                const r = s.results.get(s.runs.list().find((run) => run.algorithm === "betweenness").id);
                const layer = s.styles.list().find((l) => l.name === "Upstream of Tier Zero");
                const up = await s.scope.resolve({
                    define: { kind: "rule", where: layer.selector.where, reading: "clipped" },
                });
                return [...up.nodes]
                    .map((id) => [String(id), r.node(id)?.value ?? -1])
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 2)
                    .map(([id]) => id);
            });
            assert.ok(top.includes("svc-sql"), JSON.stringify(top));
        },
        "removing svc-sql cuts nothing off (removal impact reads edges either way) and removes nothing": async (g) => {
            const facts = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "removal-impact");
                const r = s.results.get(run.id);
                return {
                    cut: s.data.nodes({ scope: "graph" }).filter((n) => r.node(n.id)?.in === true).length,
                    pieces: r.graph.componentsAfter,
                    counts: [s.data.nodes({ scope: "graph" }).length, s.data.edges({ scope: "graph" }).length],
                };
            });
            assert.deepEqual(facts, { cut: 0, pieces: 1, counts: [9, 11] });
        },
        "'Upstream of Tier Zero' paints every node with a path into the set": async (g) => {
            const painted = await g.session(async (s) => {
                const layer = s.styles.list().find((l) => l.name === "Upstream of Tier Zero");
                const r = await s.scope.resolve({
                    define: { kind: "rule", where: layer.selector.where, reading: "clipped" },
                });
                return { nodes: [...r.nodes].map(String), matched: s.styles.counts(layer.id).matched };
            });
            // every object but dc01 reaches domain-admins or dc01; dc01 is in the set itself
            for (const id of ["alice", "bob", "helpdesk", "ws01", "svc-sql", "srv01", "it-admins", "domain-admins"])
                assert.ok(painted.nodes.includes(id), `${id} in ${JSON.stringify(painted)}`);
            assert.equal(painted.matched, painted.nodes.length);
        },
        "with the time field set, ws01->dc01 is the only relation from 2026-11-01": async (g) => {
            const facts = await g.session((s) => ({
                field: s.time.field?.edges?.start,
                late: s.data
                    .edges({ scope: "graph" })
                    .filter((e) => s.time.parse(String(e.time)) >= s.time.parse("2026-11-01"))
                    .map((e) => `${e.source}->${e.target}`),
            }));
            assert.match(facts.field, /time/);
            assert.deepEqual(facts.late, ["ws01->dc01"]);
        },
    },

    pending: [
        {
            step: 10,
            action: "Paths from a source set to the zone",
            reason: "missing capability set-to-set-paths: no app or package feature: set-to-set path query",
        },
        {
            step: 15,
            action: "Compare runs over time",
            reason: "shared step diff-two-graph-versions is pending (element-only): graphty-element has a compare join the app never reaches. Prepare it from that shared step once it lands.",
        },
        {
            step: 16,
            action: "Compare two runs side by side",
            reason: "shared step compare-networks-side-by-side is pending (missing): Missing in the app and graphty-element. Prepare it from that shared step once it lands.",
        },
    ],
    knownBugs: [],
};
