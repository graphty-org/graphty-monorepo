/**
 * W151 From Warehouse Tables to a Drawn Graph: a multi-hop question asked of a graph database,
 * capped at its limit, one account expanded, laid out, and the shortest path between two accounts
 * drawn. A mocked Cypher server (Neo4j's Query API, answered by page.route in the prepare) stands
 * in for the database. The warehouse steps (a property graph over warehouse tables, its schema
 * view) are missing in the app, so the test walks nothing and checks the combined state.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W151.
 * Correction to the plan, from the source: the app's Network data form sends the limit as the
 * load's node cap (graphty/src/workspace/server/commands.ts serverRequest: limits.maxNodes), not as
 * a config value, and the Cypher source runs the query capped as CALL { query } RETURN * LIMIT n
 * (graph-io/src/sources/cypher/index.ts); the mock answers any statement holding the path query
 * with the 8 path rows.
 */
import assert from "node:assert/strict";

const ENDPOINT = "http://cypher.test:7474";

// The accounts and transfers the mocked server holds.
const ACCOUNTS = Array.from({ length: 10 }, (_, i) => `A${i + 1}`);
const TRANSFERS = [
    ["A1", "A2"],
    ["A2", "A3"],
    ["A3", "A4"],
    ["A4", "A5"],
    ["A1", "A6"],
    ["A6", "A7"],
    ["A7", "A5"],
    ["A5", "A8"],
    ["A8", "A9"],
    ["A8", "A10"],
];
// The query's 8 answers, as paths of accounts: together every transfer but the expansion's two.
const PATHS = [
    ["A1", "A2"],
    ["A1", "A2", "A3"],
    ["A1", "A2", "A3", "A4"],
    ["A1", "A2", "A3", "A4", "A5"],
    ["A1", "A6"],
    ["A1", "A6", "A7"],
    ["A1", "A6", "A7", "A5"],
    ["A1", "A6", "A7", "A5", "A8"],
];

const node = (id) => ({
    $type: "Node",
    _value: { _element_id: id, _labels: ["Account"], _properties: { name: { $type: "String", _value: id } } },
});
const rel = ([from, to]) => ({
    $type: "Relationship",
    _value: {
        _element_id: `${from}-${to}`,
        _start_node_element_id: from,
        _end_node_element_id: to,
        _type: "TRANSFERRED",
        _properties: { amount: { $type: "Integer", _value: "100" } },
    },
});
const path = (ids) => ({
    $type: "Path",
    _value: ids.flatMap((id, i) => (i === 0 ? [node(id)] : [rel([ids[i - 1], id]), node(id)])),
});

/**
 * The mocked server's answer to one Query API statement.
 * @param statement the statement
 * @returns the answer's data
 */
function answer(statement) {
    if (statement.includes("dbms.components"))
        return {
            fields: ["name", "versions", "edition"],
            values: [["Neo4j Kernel", { $type: "List", _value: [{ $type: "String", _value: "5.26.0" }] }, "community"]],
        };
    if (statement.includes("TRANSFERRED*1..5")) return { fields: ["p"], values: PATHS.map((ids) => [path(ids)]) };
    // anything else is the expansion around A8: its two new accounts and the transfers to them
    return {
        fields: ["n", "r", "m"],
        values: TRANSFERS.slice(8).map(([from, to]) => [node(from), rel([from, to]), node(to)]),
    };
}

export default {
    id: "W151",
    name: "From Warehouse Tables to a Drawn Graph",
    data: "A mocked Cypher server at http://cypher.test:7474 (Neo4j Query API) over 10 accounts and 10 transfers; the path query answers 8 paths",

    async prepare(p) {
        await p.openSample("Florentine families");
        await p.page.route(`${ENDPOINT}/**`, async (route) => {
            const { statement } = JSON.parse(route.request().postData() ?? "{}");
            await route.fulfill({
                status: 202,
                contentType: "application/vnd.neo4j.query.v1.1",
                headers: { "Access-Control-Allow-Origin": "*" },
                body: JSON.stringify({ data: answer(String(statement ?? "")) }),
            });
        });
        await p.session(async (s, endpoint) => {
            // load-from-a-network-source, as the Network data form's Load does (graphty/src/workspace/server/ServerForm.tsx)
            await s.data.import(
                {
                    source: "neo4j",
                    config: { query: "MATCH p=(:Account)-[:TRANSFERRED*1..5]->(:Account) RETURN p" },
                    name: "transfers",
                },
                { mode: "replace", endpoint, limits: { maxNodes: 8, onLimit: "stop" } },
            );
            // expand-a-node-from-a-network-source
            await s.data.expand(["A8"], { depth: 1, direction: "out", limit: 10 });
            // apply-a-layout
            await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
            await s.layout.settle();
            // find-a-path: the params the Path form passes on a directed graph
            await s.runs.start(
                "shortest-path",
                { source: "A1", target: "A5", direction: "out" },
                { style: { name: "Shortest path" } },
            );
        }, ENDPOINT);
    },

    // Every runnable step of this workflow is a shared step, proven in its own test.
    async walk() {},

    checks: {
        "one network source is loaded, and its load hit the limit": async (g) => {
            const loads = await g.session((s) =>
                s.data.loads().map((l) => ({ source: l.source, capped: l.next !== null })),
            );
            assert.deepEqual(loads, [{ source: "neo4j", capped: true }]);
        },
        "after the expansion the graph holds A1-A10": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes()
                        .map((n) => String(n.id))
                        .sort((a, b) => a.localeCompare(b, "en", { numeric: true })),
                ),
                ACCOUNTS,
            ),
        "the shortest path from A1 to A5 is A1, A6, A7, A5, drawn in its own layer": async (g) => {
            const facts = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
                const r = s.results.get(run.id);
                return {
                    path: s.data
                        .nodes()
                        .filter((n) => r.node(n.id)?.onPath)
                        .sort((a, b) => r.node(a.id).order - r.node(b.id).order)
                        .map((n) => String(n.id)),
                    layer: s.styles.list().some((l) => l.name === "Shortest path"),
                };
            });
            assert.deepEqual(facts, { path: ["A1", "A6", "A7", "A5"], layer: true });
        },
        "every account is shown, so the CSV export writes all ten": async (g) =>
            assert.equal(await g.session((s) => s.data.nodes({ scope: "visible" }).length), 10),
    },

    pending: [
        {
            step: 1,
            action: "Declare the graph over warehouse tables (property graph over BigQuery, Spanner, Fabric or Oracle tables)",
            reason: "missing: capability schema-meta-graph; no warehouse connector (BigQuery, Spanner, Fabric, Oracle) in the Network data form; only Neo4j/Memgraph, Gremlin, SPARQL, NDEx and REST kinds",
        },
        {
            step: 2,
            action: "Look at the schema as node types joined by edge types with counts",
            reason: "missing: capability schema-meta-graph; no schema meta-graph view in the app or graphty-element",
        },
    ],
    knownBugs: [],
};
