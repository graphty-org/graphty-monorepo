/**
 * W413 Multilayer Network from Cytoscape to 3D Layers (Arena3Dweb): a drug, protein and disease
 * network with a layer column, laid out as Columns by group on that column (the stand-in for stacked
 * layer planes), Louvain, Degree with node size bound to it, edges patterned by kind (intra or
 * inter), the shortest path from Metformin to Inflammation, and 3D. The walk reads the legend.
 * Stacking layers as 3D planes is missing in the app.
 *
 * Against the plan: the deliverable check reopens the saved project through "Open a file"; that
 * upload is the shared step save-and-reopen-a-project's own test, so this test opens the saved
 * project through the session (session.project.open) and compares positions and the route layer.
 *
 * Data: fixtures/multilayer.graphml (made by fixtures/make-research-network-files.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W413.
 */
import assert from "node:assert/strict";

import { hideRunLayers, legendNames, runFor, showLegend } from "../prepare-analysis.mjs";
import { applyLayout, bindStyle, latestPath, legendShows, look, rises } from "../prepare-data.mjs";

export default {
    id: "W413",
    name: "Multilayer Network from Cytoscape to 3D Layers (Arena3Dweb)",
    data: "fixtures/multilayer.graphml (9 nodes in three layers, 9 edges marked intra or inter)",

    async prepare(p) {
        await p.openFile("multilayer.graphml");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [9, 9]);
        assert.deepEqual(await p.session((s) => s.data.issues().map((i) => i.code)), []);
        await applyLayout(p, "layers", { options: { groupBy: "data.layer" } });
        await runFor(p, "louvain", "Louvain");
        const degree = await runFor(p, "degree", "Degree");
        await bindStyle(p, "node.size", { run: degree, field: "value" });
        // Degree's own color layer sits above the Louvain group layers and would paint over them all
        await hideRunLayers(p, [degree]);
        await bindStyle(p, "edge.style", "kind");
        await p.session(async (s) => {
            await s.runs.start("shortest-path", { source: "D1", target: "Z2" }, { style: { name: "Shortest path" } });
            await s.layout.setDimension("3d");
        });
    },

    async walk(u) {
        await u.step("2. Read the Legend card for the deliverable", () => showLegend(u));
    },

    checks: {
        "the route from Metformin to Inflammation is D1, P1, P3, P4, Z2": async (g) =>
            assert.deepEqual((await latestPath(g)).nodes, ["D1", "P1", "P3", "P4", "Z2"]),
        "the route has its layer": async (g) =>
            assert.ok(await g.session((s) => s.styles.list().some((l) => l.name === "Shortest path"))),
        "edges are patterned by kind: one pattern per kind, two in all": async (g) => {
            const edges = await g.session((s) => s.data.edges());
            const styles = await look(g, "edge", "edge.style");
            const by = {};
            for (const e of edges) {
                by[e.kind] ??= new Set();
                by[e.kind].add(JSON.stringify(styles[e.id]));
            }
            assert.deepEqual(Object.keys(by).sort(), ["inter", "intra"]);
            for (const set of Object.values(by)) assert.equal(set.size, 1, JSON.stringify(by));
            assert.notEqual([...by.inter][0], [...by.intra][0]);
        },
        "nodes are never smaller for a higher degree": async (g) => {
            const degree = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "degree");
                const result = s.results.get(run.id);
                return s.data.nodes().map((n) => ({ id: n.id, value: result.node(n.id).value }));
            });
            rises(degree, await look(g, "node", "node.size"), (n) => n.value, "node size by degree");
        },
        "the graph is drawn in 3D": async (g) => assert.equal(await g.session((s) => s.layout.dimension), "3d"),
        "the Legend card shows the Louvain groups and the edge pattern by kind": async (g) => {
            await legendShows(g, [["edge.style", "kind"]]);
            const groups = await g.session((s) =>
                s.styles
                    .list()
                    .filter((l) => l.source?.by === "run" && /^Group \d+$/.test(l.name))
                    .map((l) => l.name),
            );
            assert.ok(groups.length >= 2, JSON.stringify(groups));
            await legendNames(g, groups);
        },
        // the last check: it opens the saved project again in place of the live one
        "the saved project, opened again, has the same positions and the route layer": async (g) => {
            const facts = await g.session(async (s) => {
                const where = () =>
                    Object.fromEntries(
                        s.data.nodes().map((n) => {
                            const at = s.positions.get(n.id);
                            return [n.id, [at.x, at.y, at.z]];
                        }),
                    );
                const before = where();
                await s.project.open((await s.project.save({ format: 1 })).text);
                return { before, after: where(), route: s.styles.list().some((l) => l.name === "Shortest path") };
            });
            assert.equal(facts.route, true, "the route layer is back");
            assert.deepEqual(Object.keys(facts.after).sort(), Object.keys(facts.before).sort());
            for (const [id, at] of Object.entries(facts.before)) {
                for (const [i, v] of at.entries()) {
                    assert.ok(Math.abs(facts.after[id][i] - v) < 1e-6, `${id}: ${facts.after[id]} after, ${at} before`);
                }
            }
        },
    },

    pending: [
        {
            step: 1,
            action: "Stack layers as planes, zig-zag, star or cube in 3D",
            reason: "missing (multilayer-networks): No multilayer view",
        },
    ],
    knownBugs: [],
};
