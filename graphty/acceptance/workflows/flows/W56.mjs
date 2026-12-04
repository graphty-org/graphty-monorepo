/**
 * W56 Main Path Analysis and Algorithmic Historiography: on Paper citations (papers cite older
 * papers, so a directed route runs back in time), every citation route of at most 5 steps from
 * paper-150 to paper-001 and the shortest one, citations received (in-degree) for size, columns by
 * year, and a card keeping the papers on or next to the shortest route. Every runnable step is a
 * shared step, so the walk is empty and the test is the prepared state plus the plan's deliverable
 * check; the main path itself (search path counts) is pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W56.
 */
import assert from "node:assert/strict";

// the shortest route's papers, first to last, recorded by the prepare
let route = null;

export default {
    id: "W56",
    name: "Main Path Analysis and Algorithmic Historiography",
    data: "Sample: Paper citations (159 nodes, 453 directed edges; node columns year, topic)",

    async prepare(p) {
        await p.openSample("Paper citations");
        route = await p.session(async (s) => {
            // select-nodes-on-the-canvas, then find-every-route: at most 5 citations, following citations
            await s.selection.apply({ nodes: ["paper-150", "paper-001"] }, "replace", { cause: "user" });
            await s.runs.start(
                "all-paths",
                { source: "paper-150", target: "paper-001", maxLength: 5, direction: "out" },
                { style: { name: "Every route" } },
            );
            // find-a-path: following citations, as the Path form passes it
            const path = s.runs.start(
                "shortest-path",
                { source: "paper-150", target: "paper-001", direction: "out" },
                { style: { name: "Shortest path" } },
            );
            await path;
            const result = s.results.get(path.id);
            const onRoute = s.data
                .nodes()
                .map((n) => [n.id, result.node(n.id)])
                .filter(([, v]) => v?.onPath)
                .sort((a, b) => a[1].order - b[1].order)
                .map(([id]) => id);
            // run-an-algorithm: Degree (in), citations received
            const degree = s.runs.start("degree", { direction: "in" }, { style: { name: "Degree", groups: "layers" } });
            await degree;
            // apply-a-layout: Columns by group, on the year
            await s.layout.set("layers", { options: { groupBy: "year" } });
            await s.layout.settle();
            // add-a-filter-card: within one hop of the route's papers, selected first
            await s.selection.apply({ nodes: onRoute }, "replace", { cause: "user" });
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "neighborhood", seeds: onRoute, depth: 1 },
                name: "Path neighborhood",
            });
            // bind-a-node-style-to-a-column: node size by citations received
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const proposal = s.styles.proposeEncoding({ run: degree.id, field: "value", channel: "node.size" });
            if (!proposal.ok) throw new Error(`no size binding for in-degree: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.size"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "node.size": proposal.binding } });
            return onRoute;
        });
    },

    // every runnable step of this workflow is a shared step, prepared above
    async walk() {},

    checks: {
        "the graph statistics report its component count": async (g) => {
            const count = await g.session((s) => s.data.statistics({ scope: "all" }).components.count);
            assert.ok(Number.isInteger(count) && count >= 1, String(count));
        },
        "every route is at most 5 citations from paper-150 to paper-001, along citations": async (g) => {
            const { paths, edges } = await g.session((s) => {
                const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "all-paths");
                return {
                    paths: s.results.get(run.id).graph.paths,
                    // the whole graph: the Path neighborhood card hides the edges of routes away from the shortest
                    edges: s.data.edges({ scope: "graph" }).map((e) => `${e.source}>${e.target}`),
                };
            });
            const has = new Set(edges);
            assert.ok(paths.length > 0, "at least one route");
            for (const p of paths) {
                assert.ok(p.length <= 5, JSON.stringify(p));
                assert.equal(p.nodes[0], "paper-150");
                assert.equal(p.nodes.at(-1), "paper-001");
                for (let i = 1; i < p.nodes.length; i++)
                    assert.ok(has.has(`${p.nodes[i - 1]}>${p.nodes[i]}`), JSON.stringify(p));
            }
        },
        "along the shortest route the years never increase": async (g) => {
            const years = await g.session((s, ids) => ids.map((id) => s.data.node(id).year), route);
            assert.equal(route[0], "paper-150");
            assert.equal(route.at(-1), "paper-001");
            for (let i = 1; i < years.length; i++) assert.ok(years[i] <= years[i - 1], JSON.stringify(years));
        },
        "papers of one year share a column, and x increases with year": async (g) => {
            const byYear = await g.session((s) => {
                const out = {};
                for (const n of s.data.nodes()) {
                    out[n.year] ??= new Set();
                    out[n.year].add(Math.round(s.positions.get(n.id).x * 1000));
                }
                return Object.entries(out).map(([year, xs]) => [Number(year), [...xs]]);
            });
            for (const [year, xs] of byYear) assert.equal(xs.length, 1, `year ${year}: ${xs}`);
            const xs = byYear.sort((a, b) => a[0] - b[0]).map(([, x]) => x[0]);
            for (let i = 1; i < xs.length; i++) assert.ok(xs[i] > xs[i - 1], JSON.stringify(xs));
        },
        "every shown paper is on the shortest route or next to it": async (g) => {
            const facts = await g.session((s, ids) => {
                // a neighborhood card reads the whole graph's edges, not only the shown ones
                const near = new Set(ids);
                for (const e of s.data.edges({ scope: "graph" })) {
                    if (ids.includes(e.source)) near.add(e.target);
                    if (ids.includes(e.target)) near.add(e.source);
                }
                return { shown: s.data.nodes({ scope: "visible" }).map((n) => n.id), near: [...near] };
            }, route);
            assert.deepEqual([...facts.shown].sort(), [...facts.near].sort());
        },
        "node size grows with citations received": async (g) => {
            const rows = await g.session((s) => {
                const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "degree");
                return s.data.nodes().map((n) => ({
                    id: n.id,
                    degree: s.results.get(run.id).node(n.id).value,
                    size: s.styles.explain({ node: n.id }).merged["node.size"] ?? null,
                }));
            });
            assert.deepEqual(
                rows.filter((r) => r.size === null).map((r) => r.id),
                [],
            );
            const sorted = rows.sort((a, b) => a.degree - b.degree);
            for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i].size >= sorted[i - 1].size, sorted[i].id);
        },
    },

    pending: [
        {
            step: 3,
            action: "Make acyclic and compute SPC traversal weights; find the main path",
            reason: "missing: no acyclic conversion, no search path count (SPC) traversal weights and no main path search in the app or packages",
        },
    ],
    knownBugs: [],
};
