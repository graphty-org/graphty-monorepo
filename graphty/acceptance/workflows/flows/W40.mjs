/**
 * W40 Path Queries Beyond One Shortest Path: on Paper citations (each citing paper -> cited paper),
 * the shortest citation path from paper-150 back to paper-001, every route of at most 4 citations
 * between them, then the path found again with its first stop excluded by a filter card. The walk
 * shows the legend and the checks read the highlighted route and its key entry. Tied paths, edge
 * types, time-respecting paths and a reason for "no path" are pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W40.
 */
import assert from "node:assert/strict";

import { legend } from "../steps.mjs";

// the two path runs and the node the filter excludes, recorded by the prepare
let made = null;

/**
 * Runs in the page: a path run's route, its node ids first to last.
 * @param s the session
 * @param id the run
 * @returns the route
 */
function routeOf(s, id) {
    const result = s.results.get(id);
    // the whole graph: the Avoid card hides the first route's stop, and a reader without a scope
    // reads only what is shown
    return s.data
        .nodes({ scope: "graph" })
        .map((n) => [n.id, result.node(n.id)])
        .filter(([, v]) => v?.onPath)
        .sort((a, b) => a[1].order - b[1].order)
        .map(([nid]) => nid);
}

/**
 * Every consecutive pair of a route is a citation (a directed edge) in the data.
 * @param route the node ids
 * @param edges every edge's source and target
 */
function followsEdges(route, edges) {
    const has = new Set(edges.map((e) => `${e.source}>${e.target}`));
    for (let i = 1; i < route.length; i++)
        assert.ok(has.has(`${route[i - 1]}>${route[i]}`), `${route[i - 1]} cites ${route[i]}`);
}

export default {
    id: "W40",
    name: "Path Queries Beyond One Shortest Path",
    data: "Sample: Paper citations (159 nodes, 453 directed edges, each citing paper -> cited paper; node columns year, topic)",

    async prepare(p) {
        await p.openSample("Paper citations");
        const first = await p.session(async (s) => {
            // find-a-node, then select-nodes-on-the-canvas: paper-150 found, then both ends selected
            const hit = s.find("paper-150");
            const found = hit.records.filter((r) => r.kind === "node").map((r) => r.id);
            await s.selection.apply({ nodes: found }, "replace", { cause: "user" });
            await s.selection.apply({ nodes: ["paper-150", "paper-001"] }, "replace", { cause: "user" });
            // find-a-path: following citations (out), as the Path form passes it
            const run = s.runs.start(
                "shortest-path",
                { source: "paper-150", target: "paper-001", direction: "out" },
                { style: { name: "Shortest path" } },
            );
            await run;
            // find-every-route: at most 4 citations, following citations
            await s.runs.start(
                "all-paths",
                { source: "paper-150", target: "paper-001", maxLength: 4, direction: "out" },
                { style: { name: "Every route" } },
            );
            return run.id;
        });
        // add-a-filter-card: the shortest path's first stop excluded, then the path found again
        const avoided = (await p.session(routeOf, first))[1];
        const second = await p.session(async (s, id) => {
            await s.visibility.addCondition({
                effect: "exclude",
                rule: { kind: "member", of: { nodes: [id] } },
                name: "Avoid",
            });
            const run = s.runs.start(
                "shortest-path",
                { source: "paper-150", target: "paper-001", direction: "out" },
                { style: { name: "Shortest path" } },
            );
            await run;
            return run.id;
        }, avoided);
        made = { first, second, avoided };
    },

    async walk(u) {
        await u.step("5. See the highlighted path and its legend entry (L)", () => legend(u));
    },

    checks: {
        "the first shortest path runs from paper-150 to paper-001 along citations": async (g) => {
            const edges = await g.session((s) =>
                s.data.edges({ scope: "graph" }).map((e) => ({ source: e.source, target: e.target })),
            );
            const path = await g.session(routeOf, made.first);
            assert.equal(path[0], "paper-150");
            assert.equal(path.at(-1), "paper-001");
            followsEdges(path, edges);
        },
        "every route is at most 4 citations from paper-150 to paper-001, along citations": async (g) => {
            const { paths, edges } = await g.session((s) => {
                const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "all-paths");
                return {
                    paths: s.results.get(run.id).graph.paths,
                    edges: s.data.edges({ scope: "graph" }).map((e) => ({ source: e.source, target: e.target })),
                };
            });
            assert.ok(paths.length > 0, "at least one route");
            for (const p of paths) {
                assert.ok(p.length <= 4, JSON.stringify(p));
                assert.equal(p.nodes[0], "paper-150");
                assert.equal(p.nodes.at(-1), "paper-001");
                followsEdges(p.nodes, edges);
            }
        },
        "the path found after the Avoid card does not pass the excluded paper": async (g) => {
            const path = await g.session(routeOf, made.second);
            assert.equal(path[0], "paper-150");
            assert.equal(path.at(-1), "paper-001");
            assert.ok(!path.includes(made.avoided), `${made.avoided} is not on ${JSON.stringify(path)}`);
        },
        "the route's papers are drawn in the route layer's color and the legend names it": async (g) => {
            const facts = await g.session((s, id) => {
                const ids = s.runs.layers(id)?.present ?? [];
                const layer = s.styles.list().find((l) => ids.includes(l.id) && l.target === "node");
                return { name: layer?.name, color: layer?.set?.["node.color"] ?? null };
            }, made.second);
            const [colors, path] = [await g.nodeLook("node.color"), await g.session(routeOf, made.second)];
            assert.ok(facts.color, `the route layer paints node color: ${JSON.stringify(facts)}`);
            for (const id of path) assert.equal(colors[id], String(facts.color).toUpperCase(), id);
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            assert.match(await region.innerText(), new RegExp(facts.name));
        },
        "a route paper carries its year and topic": async (g) => {
            const path = await g.session(routeOf, made.second);
            const record = (await g.nodes()).find((n) => n.id === path[1]);
            assert.equal(typeof record.year, "number", JSON.stringify(record));
            assert.ok(record.topic, JSON.stringify(record));
        },
    },

    pending: [
        {
            step: 7,
            action: "All tied shortest paths with their count; k shortest loopless paths",
            reason: "not offered in the Path form: no count of tied shortest paths and no k shortest loopless paths",
        },
        {
            step: 8,
            action: "Restrict the path to edge types",
            reason: "missing: no edge-type constraint on a path (Paper citations also has no edge type)",
        },
        {
            step: 10,
            action: "Time-respecting path (edges in time order)",
            reason: "pending shared step find-a-time-respecting-path (the Path form hides timeOrder, PathForm.tsx NOT_YET_SHOWN; only the Assistant passes it)",
        },
        {
            step: 12,
            action: "Get a reason when no path exists",
            reason: "missing: when no path exists the message gives no reason code",
        },
    ],
    knownBugs: [],
};
