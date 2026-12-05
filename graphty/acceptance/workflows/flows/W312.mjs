/**
 * W312 Growing or Live Network History: a network source that grows between loads. Prepared: a
 * Neo4j load answering the 64 events as relationships, their time declared, a seeded ForceAtlas2
 * layout and a snapshot of the eight nodes' positions, then a refresh that answers three more events
 * and two new people, and a "Most recent window" card. Step 5 has no user input (the walk is empty):
 * after the refresh the new nodes must appear near their neighbors without moving the rest, which
 * the checks named after step 5 read. Following the latest time (a window pinned to the end) is
 * missing in the app.
 *
 * No database runs: fixtures/mock-neo4j.mjs answers the Neo4j Query API in the prepare (page.route),
 * first with fixtures/events.csv's 64 rows, then with those and the three added rows. The load is the
 * call the server form's Load makes. The base open is "Open a file" with a small studio file (the app
 * opens network data only into a project); the network load replaces it.
 *
 * Data: fixtures/events.csv (64 timed events between p01..p08), plus p09>p01, p10>p02 and p09>p10
 * on 2024-03-09.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W312.
 */
import assert from "node:assert/strict";

import { serveNeo4j } from "../fixtures/mock-neo4j.mjs";
import { loadNeo4j } from "../fixtures/prepared-state.mjs";
import { applyLayout, csvRows } from "../prepare-data.mjs";

const ENDPOINT = "https://events.example:7473";
const QUERY = "MATCH (a)-[r:SENT]->(b) RETURN a, r, b";
const ADDED = [
    ["p09", "p01", "2024-03-09T00:00:00Z"],
    ["p10", "p02", "2024-03-09T03:00:00Z"],
    ["p09", "p10", "2024-03-09T06:00:00Z"],
];

/**
 * A server graph of people and SENT relationships with their time.
 * @param rows [[source, target, time], ...]
 * @returns the graph mock-neo4j.mjs answers from
 */
function serverGraph(rows) {
    const ids = [...new Set(rows.flatMap(([a, b]) => [a, b]))].sort();
    return {
        nodes: ids.map((id) => ({ id, labels: ["Person"], properties: { name: id } })),
        relationships: rows.map(([from, to, time], i) => ({
            id: `r${i}`,
            type: "SENT",
            from,
            to,
            properties: { time },
        })),
    };
}

const FIRST = serverGraph(csvRows("events.csv").map((e) => [e.source, e.target, e.time]));
const SECOND = serverGraph([...csvRows("events.csv").map((e) => [e.source, e.target, e.time]), ...ADDED]);

// read in the prepare: the eight nodes' positions before the refresh, what the refresh reported, and
// every node's position once the refresh settled. The positions after are read before the "Most recent
// window" card: the app's Shown nodes only (on by default, graphty-element's layout.visibleOnly) lays
// the shown nodes out again when a filter changes, which is not the refresh's doing.
const before = { at: null, refreshed: null, after: null };

export default {
    id: "W312",
    name: "Growing or Live Network History",
    data: "Stand-in Neo4j server answering fixtures/events.csv's 64 rows (8 nodes), then 67 rows (10 nodes)",

    async prepare(p) {
        const server = await serveNeo4j(p.page, {
            endpoint: ENDPOINT,
            graph: FIRST,
            queries: { [QUERY]: (graph) => graph.relationships.map((r) => [r.from, r.id, r.to]) },
        });
        await p.openFile("neighbors.csv");
        await loadNeo4j(p, { endpoint: ENDPOINT, query: QUERY, limit: 1000, name: "Neo4j events.example" });
        assert.deepEqual(
            await p.session((s) => [s.data.nodes({ scope: "graph" }).length, s.data.edges({ scope: "graph" }).length]),
            [8, 64],
        );
        await p.session(async (s) => {
            await s.time.setField({ edges: { start: "data.time" } }, { asDates: true });
        });
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        before.at = await p.session((s) =>
            Object.fromEntries(s.data.nodes({ scope: "graph" }).map((n) => [n.id, s.positions.get(n.id)])),
        );
        server.use(SECOND);
        before.refreshed = await p.session(async (s) => {
            const load = s.data.loads().at(-1);
            const report = structuredClone(await s.data.refresh(load.key ?? load.load));
            await s.layout.settle();
            return report;
        });
        before.after = await p.session((s) =>
            Object.fromEntries(s.data.nodes({ scope: "graph" }).map((n) => [n.id, s.positions.get(n.id)])),
        );
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "keep",
                name: "Most recent window",
                rule: { kind: "range", attribute: "data.time", as: "time", min: Date.parse("2024-03-08T00:00:00Z") },
            });
        });
    },

    async walk() {},

    checks: {
        "after the refresh: 10 nodes and 67 edges, p01..p08 kept": async (g) => {
            const facts = await g.session((s) => ({
                // the whole graph: the "Most recent window" card hides what it does not keep
                nodes: s.data
                    .nodes({ scope: "graph" })
                    .map((n) => String(n.id))
                    .sort(),
                edges: s.data.edges({ scope: "graph" }).length,
            }));
            assert.equal(facts.edges, 67, `the refresh reported ${JSON.stringify(before.refreshed).slice(0, 600)}`);
            assert.deepEqual(facts.nodes, ["p01", "p02", "p03", "p04", "p05", "p06", "p07", "p08", "p09", "p10"]);
        },
        "the refresh reported 2 nodes and 3 edges added": async () =>
            // graphty-element's refresh report: { added: { nodes, edges }, removed, updated, fact }
            assert.deepEqual(before.refreshed?.added, { nodes: 2, edges: 3 }, JSON.stringify(before.refreshed)),
        "5. New nodes appear near their neighbors: p01..p08 did not move": async () => {
            const at = before.after;
            const span = Math.max(
                ...Object.values(before.at).flatMap((q) => [Math.abs(q.x), Math.abs(q.y), Math.abs(q.z)]),
                1,
            );
            for (const [id, q] of Object.entries(before.at))
                assert.ok(Math.hypot(q.x - at[id].x, q.y - at[id].y, q.z - at[id].z) <= span * 1e-3, `${id} moved`);
        },
        "5. New nodes appear near their neighbors: p09 and p10 lie near them": async () => {
            const at = before.after;
            const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
            const old = Object.keys(before.at);
            const pairs = old.flatMap((a, i) => old.slice(i + 1).map((b) => d(at[a], at[b])));
            const mean = pairs.reduce((x, y) => x + y, 0) / pairs.length;
            const neighbors = { p09: ["p01", "p10"], p10: ["p02", "p09"] };
            for (const [id, near] of Object.entries(neighbors)) {
                const c = ["x", "y", "z"].reduce(
                    (o, k) => ({ ...o, [k]: near.reduce((sum, n) => sum + at[n][k], 0) / near.length }),
                    {},
                );
                assert.ok(
                    d(at[id], c) < mean,
                    `${id} is ${d(at[id], c)} from its neighbors, the mean spacing is ${mean}`,
                );
            }
        },
        "a saved project keeps the time field and the network source": async (g) => {
            const saved = await g.session(async (s) => (await s.project.save({ format: 1 })).text);
            assert.match(saved, /events\.example/);
            assert.match(saved, /data\.time/);
        },
    },

    pending: [
        {
            step: 4,
            action: "Follow the latest time (window pinned to the end)",
            reason: "missing: neither the Timeline dock nor graphty-element's time API has a follow-latest mode (graphty/src/workspace/time, graphty-element/src/session/time/TimeApi.ts)",
        },
    ],
    knownBugs: [
        {
            // a seeded layout whose arrangement is its own starts over when data arrives
            // (graphty-element LayoutManager restartsForNewData), and the app seeds every layout
            check: "5. New nodes appear near their neighbors: p01..p08 did not move",
            bug: 11626,
        },
    ],
};
