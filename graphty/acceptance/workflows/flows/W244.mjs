/**
 * W244 Causal Signed Network from Phosphoproteomics or Expression: a signed, directed signaling
 * network (fixtures/causal-edges.csv) with measured changes joined on, inhibitions drawn with a
 * tee, laid out top to bottom. The walk finds the shortest directed path EGFR to RPS6KB1, every
 * route between them up to length 4, then keeps only significant edges, sees the routes go stale
 * and reruns them.
 *
 * Against the plan: the plan names the layout "hierarchical" with the Layered (Graphviz) engine;
 * in graphty-element "hierarchical" is the Tree layout, and the Layout dialog's "Layered" is the
 * layout "graphviz-dot" with a rank direction, which the test applies.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W244.
 */
import assert from "node:assert/strict";

import {
    applyLayout,
    bindStyle,
    csvRows,
    joinOntoNodes,
    latestPath,
    loadTables,
    look,
    runAlgorithm,
    simpleRoutes,
    styleLayer,
} from "../prepare-data.mjs";
import { everyRoute, filterDone, filterRange, filterStep, newFilter, pathBetween, rerunResult } from "../steps.mjs";

// the fixture's edges, read here to work out every route
const EDGES = csvRows("causal-edges.csv").map((r) => [r.source, r.target]);
// the edges with p at most 0.05, which the filter keeps
const SIGNIFICANT = csvRows("causal-edges.csv")
    .filter((r) => r.p <= 0.05)
    .map((r) => [r.source, r.target]);

/**
 * For checks: every Every route run in the order they ran, each route as its node ids joined by
 * spaces (sorted), with its direction and stale note.
 * @param g the readers
 * @returns the runs
 */
const routeRuns = (g) =>
    g.session((s) =>
        s.runs
            .list()
            .filter((r) => r.algorithm === "all-paths")
            .map((run) => ({
                routes: (s.results.get(run.id)?.graph?.paths ?? []).map((p) => p.nodes.map(String).join(" ")).sort(),
                direction: run.params?.direction ?? null,
                stale: run.stale ?? null,
            })),
    );
const NEGATIVE = ["PTEN>AKT1", "AKT1>GSK3B", "PTEN>MTOR", "MAPK3>GSK3B"];

/**
 * For checks: every node's color as the reader's own layers paint it, leaving out the layers runs
 * added (Degree's color layer and the path and route highlights sit above the Everything layer and
 * paint over the change colors on the nodes they mark), by graphty-element's explanation of each node.
 * @param g the readers
 * @returns id to "#RRGGBB", or null
 */
const ownColors = (g) =>
    g.session((s) => {
        const byRun = new Set(
            s.styles
                .list()
                .filter((l) => l.source?.by === "run")
                .map((l) => l.id),
        );
        const out = {};
        for (const n of s.data.nodes()) {
            const own = s.styles
                .explain({ node: n.id })
                .contributions.filter((c) => !byRun.has(c.layerId) && c.values["node.color"] !== undefined);
            const v = own.at(-1)?.values["node.color"];
            out[n.id] = v && typeof v === "object" && "hex" in v ? v.hex.toUpperCase() : (v ?? null);
        }
        return out;
    });

export default {
    id: "W244",
    name: "Causal Signed Network from Phosphoproteomics or Expression",
    data: "fixtures/causal-edges.csv (10 genes, 14 signed directed edges) and fixtures/causal-changes.csv (9 of the genes and one not in it)",

    async prepare(p) {
        await loadTables(p, {
            edges: "causal-edges.csv",
            roles: { edges: { source: "source", target: "target" } },
            directed: true,
        });
        await joinOntoNodes(p, "causal-changes.csv", "gene", ["change"]);
        await styleLayer(p, {
            name: "Inhibition",
            target: "edge",
            selector: { match: "expression", where: "sign == `-1`" },
            set: { "edge.arrowHead": "tee", "edge.color": "#1565C0" },
        });
        await bindStyle(p, "node.color", "change", { midpoint: 0 });
        await applyLayout(p, "graphviz-dot", { options: { rankdir: "TB" } });
        await runAlgorithm(p, "degree", "Degree");
    },

    async walk(u) {
        await u.step("8. Find the shortest directed path from EGFR to RPS6KB1", () =>
            pathBetween(u, "EGFR", "RPS6KB1", { follow: "Out" }),
        );
        await u.step("9. Show every route between EGFR and RPS6KB1 up to length 4", () =>
            everyRoute(u, "EGFR", "RPS6KB1", 4),
        );
        await u.step("11. Keep only significant edges, then check the routes again", async () => {
            // the graph's own Filters (every source), not the first source's: after the join the
            // causal-changes.csv source is listed too, and a card of one source judges only its rows
            // (the first source's card left all 14 edges shown, so nothing went out of date)
            await newFilter(u, "edges", "All", null);
            await filterStep(u, "p", "Keep");
            await filterRange(u, "p", { to: 0.05 });
            await filterDone(u);
            await rerunResult(u, "Every route");
        });
    },

    checks: {
        "the shortest path follows the arrows from EGFR to RPS6KB1 in 3 steps": async (g) => {
            const { nodes, params } = await latestPath(g);
            assert.equal(params.direction, "out", "Follow: out");
            assert.equal(nodes[0], "EGFR");
            assert.equal(nodes.at(-1), "RPS6KB1");
            assert.equal(nodes.length, 4, JSON.stringify(nodes));
            const edges = new Set(EDGES.map(([x, y]) => `${x}>${y}`));
            for (let i = 1; i < nodes.length; i++)
                assert.ok(edges.has(`${nodes[i - 1]}>${nodes[i]}`), `${nodes[i - 1]} -> ${nodes[i]} is an edge`);
        },
        "a Shortest path layer is drawn": async (g) =>
            assert.ok(
                (await g.session((s) => s.styles.list().map((l) => l.name))).some((n) => /Shortest path/.test(n)),
            ),
        "the path run's record names the algorithm and its ends": async (g) => {
            const record = await g.session((s) => {
                const run = s.runs.list().findLast((r) => r.algorithm === "shortest-path");
                return JSON.stringify(s.runs.get(run.id).record);
            });
            for (const want of ["shortest-path", "EGFR", "RPS6KB1"])
                assert.ok(record.includes(want), `${want} in ${record}`);
        },
        "Every route lists every route of at most 4 edges, the shortest path among them": async (g) => {
            const { routes, direction } = (await routeRuns(g))[0];
            assert.deepEqual(routes, simpleRoutes(EDGES, "EGFR", "RPS6KB1", 4, direction === "out"));
            for (const route of ["EGFR SRC MAPK1 RPS6KB1", "EGFR AKT1 MTOR RPS6KB1", "EGFR SRC AKT1 MTOR RPS6KB1"])
                assert.ok(routes.includes(route), `${route} is listed`);
        },
        "the filter card keeps 10 of 14 edges, all with p at most 0.05": async (g) => {
            const visible = await g.session((s) => s.data.edges({ scope: "visible" }).map((e) => e.p));
            assert.equal(visible.length, 10);
            assert.ok(visible.every((p) => p <= 0.05));
        },
        "the first Every route result is marked out of date after the filter": async (g) =>
            assert.notEqual((await routeRuns(g))[0].stale, null),
        "Rerun lists only the routes made of shown edges": async (g) => {
            const runs = await routeRuns(g);
            assert.equal(runs.length, 2, "the rerun is a second Every route run");
            const { routes, direction, stale } = runs[1];
            assert.equal(stale, null);
            assert.deepEqual(routes, simpleRoutes(SIGNIFICANT, "EGFR", "RPS6KB1", 4, direction === "out"));
        },
        "exactly the 4 negative edges end in a tee in the Inhibition color": async (g) => {
            // every edge of the graph: the significance filter hides MAPK3>GSK3B and PTEN>MTOR
            const edges = await g.session((s) => s.data.edges({ scope: "graph" }));
            const [heads, colors] = [
                await look(g, "edge", "edge.arrowHead", "graph"),
                await look(g, "edge", "edge.color", "graph"),
            ];
            const tees = edges.filter((e) => heads[e.id] === "tee");
            assert.deepEqual(tees.map((e) => `${e.source}>${e.target}`).sort(), [...NEGATIVE].sort());
            for (const e of tees) assert.equal(colors[e.id], "#1565C0");
        },
        "node color follows change; GSK3B, with no value, keeps the default": async (g) => {
            const [nodes, colors] = [await g.session((s) => s.data.nodes()), await ownColors(g)];
            const valued = nodes.filter((n) => typeof n.change === "number");
            assert.equal(valued.length, 9);
            assert.ok(!valued.some((n) => colors[n.id] === colors.GSK3B), "GSK3B's color is no value's");
            const lo = valued.reduce((a, b) => (a.change < b.change ? a : b));
            const hi = valued.reduce((a, b) => (a.change > b.change ? a : b));
            assert.notEqual(colors[lo.id], colors[hi.id]);
        },
        "the layout is layered top to bottom: every edge's source sits above its target": async (g) => {
            const { id, ends } = await g.session((s) => ({
                id: s.layout.id,
                ends: s.data.edges().map((e) => [s.positions.get(e.source).y, s.positions.get(e.target).y]),
            }));
            assert.equal(id, "graphviz-dot");
            for (const [a, b] of ends) assert.ok(a > b, `source y ${a} is above target y ${b}`);
        },
        "a Degree result is on every node": async (g) =>
            assert.ok(
                await g.session((s) =>
                    s.data
                        .nodes()
                        .every(
                            (n) =>
                                typeof s.results
                                    .get(s.runs.list().findLast((r) => r.algorithm === "degree")?.id)
                                    ?.node(n.id)?.value === "number",
                        ),
                ),
            ),
    },

    pending: [
        {
            step: 10,
            action: "Check whether path signs agree with the data",
            reason: "missing: capability signed-edges: no sign-consistency check along a path",
        },
    ],
    knownBugs: [],
};
