/**
 * W421 Exploring a Running Software System as a 3D City (ExplorViz): a call graph with package
 * containment, laid out as a Tree (the stand-in for a city), colored by package, calls as wide as
 * their count. The walk answers "what depends on core.Service": core.Service found, Neighborhood
 * (G), Follow In, two hops; with Follow In the neighborhood view draws no "Filter to neighbors", so
 * the selection is the answer. Trace import, the city layout and multi-user VR are missing in the
 * app.
 *
 * Data: fixtures/callgraph.graphml (made by fixtures/make-research-network-files.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W421.
 */
import assert from "node:assert/strict";

import { applyLayout, bindStyle, look, rises } from "../prepare-data.mjs";
import { find, follow, neighborhood, setHops } from "../steps.mjs";

export default {
    id: "W421",
    name: "Exploring a Running Software System as a 3D City (ExplorViz)",
    data: "fixtures/callgraph.graphml (3 packages, 6 classes, 6 contains and 5 calls edges)",

    async prepare(p) {
        await p.openFile("callgraph.graphml");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [9, 11]);
        // the Tree grows from the ui package, where the calls start (the layout needs a start node)
        await applyLayout(p, "hierarchical", { options: { start: "pkg.ui" } });
        await bindStyle(p, "node.color", "package");
        await bindStyle(p, "edge.width", "count");
    },

    async walk(u) {
        await u.step("3. Find what depends on core.Service", async () => {
            await find(u, "core.Service");
            // Neighborhood (G) where the Find pick leaves the keyboard: an Escape first, outside a
            // field, would clear the selection G acts on, and the view would never open
            await neighborhood(u, "core.Service");
            await follow(u, "In");
            await setHops(u, 2);
        });
    },

    checks: {
        "the selection is core.Service and everything that reaches it within two hops": async (g) => {
            // selection.members is async and answers { nodes, edges }
            const facts = await g.session(async (s) => ({
                selected: [...s.selection.nodes].map(String).sort(),
                members: (await s.selection.members({ neighborsOf: ["core.Service"], depth: 2, direction: "in" })).nodes
                    .map(String)
                    .sort(),
            }));
            const want = ["core.Service", "pkg.core", "pkg.ui", "ui.Controller", "ui.View"].sort();
            assert.deepEqual(facts, { selected: want, members: want });
        },
        "calls are never thinner for a larger count, and Service -> Cache is the widest": async (g) => {
            const edges = await g.session((s) => s.data.edges().filter((e) => typeof e.count === "number"));
            const widths = await look(g, "edge", "edge.width");
            rises(edges, widths, (e) => e.count, "edge width by count");
            const widest = edges.sort((a, b) => widths[b.id] - widths[a.id])[0];
            assert.equal(`${widest.source}->${widest.target}`, "core.Service->core.Cache");
        },
        "the classes are colored by package": async (g) => {
            const nodes = await g.session((s) => s.data.nodes().filter((n) => n.kind === "class"));
            const colors = await look(g, "node", "node.color");
            const by = {};
            for (const n of nodes) {
                by[n.package] ??= new Set();
                by[n.package].add(colors[n.id]);
            }
            assert.deepEqual(Object.keys(by).sort(), ["core", "db", "ui"]);
            for (const set of Object.values(by)) assert.equal(set.size, 1, JSON.stringify(colors));
            assert.equal(new Set(Object.values(by).map((set) => [...set][0])).size, 3);
        },
    },

    pending: [
        {
            step: 1,
            action: "Import OpenTelemetry traces",
            reason: "missing (data-import): No trace import; the test opens a prepared call graph",
        },
        {
            step: 2,
            action: "Draw it as a city (containment as districts, classes as buildings)",
            reason: "missing (layout-hierarchical): No city or treemap layout",
        },
        {
            step: 4,
            action: "Explore together in VR",
            reason: "missing (multi-user-session): No shared session",
        },
    ],
    knownBugs: [],
};
