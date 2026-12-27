/**
 * A stand-in Neo4j server for the workflow tests that load from a graph database: Playwright's
 * page.route() answers the Neo4j Query API (POST <endpoint>/db/<database>/query/v2) from a server
 * graph held in memory, so no database runs. Used only in a test's prepare, never in a walk.
 *
 * It answers the statements graphty-element's neo4j source sends (graph-io/src/sources/cypher):
 *  - a user query, sent wrapped as `CALL { <query> } RETURN * LIMIT <n>` when the load has a node
 *    cap and as written when it has none: answered by the test's own `queries` entry for that query
 *    text, a function giving the answer's paths in order; with a cap, the first <n> are returned;
 *  - a one-hop expansion (`MATCH (s) WHERE elementId(s) IN $ids OPTIONAL MATCH p = (s)-[:TYPES*1..1]-(x) ...`):
 *    the seeds' neighbors in the server graph along the relationship types and direction asked, one
 *    path per relationship, ordered by the neighbor's id, after `$after`, capped by the statement's
 *    LIMIT, with each path node's server degree;
 *  - the version probe (`CALL dbms.components()`).
 * Anything else is answered with a Neo4j error, so a statement the mock does not know fails loudly.
 *
 * The server graph is { nodes: [{ id, labels, properties }], relationships: [{ id, type, from, to,
 * properties }] }; node ids are the element ids the source reads, so they are the graph's node ids.
 */

const TYPED = "application/vnd.neo4j.query.v1.1";

/**
 * A value in Neo4j's typed JSON.
 * @param v the value
 * @returns the typed value
 */
function typed(v) {
    if (v === null || v === undefined) return { $type: "Null", _value: null };
    if (typeof v === "boolean") return { $type: "Boolean", _value: v };
    if (typeof v === "number")
        return Number.isInteger(v) ? { $type: "Integer", _value: String(v) } : { $type: "Float", _value: String(v) };
    if (Array.isArray(v)) return { $type: "List", _value: v.map((x) => typed(x)) };
    return { $type: "String", _value: String(v) };
}

const props = (p) => Object.fromEntries(Object.entries(p ?? {}).map(([k, v]) => [k, typed(v)]));

/**
 * Start answering the Neo4j Query API at an endpoint.
 * @param page the Playwright page
 * @param options the server
 * @param options.endpoint the server's address, as the source is given it ("https://bank.example:7473")
 * @param options.graph the server graph
 * @param options.queries { "<the user query, as typed>": (graph) => [[nodeId, relId, nodeId, ...], ...] }:
 *   each answer path as alternating node and relationship ids
 * @returns an object whose use(graph) answers from another server graph from the next request
 *   on, and whose statements are the statements answered so far
 */
export async function serveNeo4j(page, { endpoint, graph, queries = {} }) {
    let current = index(graph);
    const statements = [];
    await page.route(`${endpoint.replace(/\/$/, "")}/db/*/query/v2`, async (route) => {
        const { statement, parameters = {} } = JSON.parse(route.request().postData() ?? "{}");
        statements.push(statement);
        let data;
        try {
            data = answer(current, queries, statement, parameters);
        } catch (err) {
            await route.fulfill({
                status: 400,
                contentType: "application/json",
                body: JSON.stringify({
                    errors: [{ code: "Neo.ClientError.Statement.SyntaxError", message: err.message }],
                }),
            });
            return;
        }
        await route.fulfill({ status: 202, contentType: TYPED, body: JSON.stringify({ data }) });
    });
    return {
        use(next) {
            current = index(next);
        },
        statements,
    };
}

/**
 * The server graph, indexed.
 * @param graph the server graph
 * @returns the graph with lookups
 */
function index(graph) {
    const node = new Map(graph.nodes.map((n) => [n.id, n]));
    const rel = new Map(graph.relationships.map((r) => [r.id, r]));
    const around = new Map(graph.nodes.map((n) => [n.id, []]));
    for (const r of graph.relationships) {
        around.get(r.from)?.push(r);
        if (r.to !== r.from) around.get(r.to)?.push(r);
    }
    return { graph, node, rel, around };
}

const nodeValue = (g, id) => {
    const n = g.node.get(id);
    if (n === undefined) throw new Error(`the server graph has no node ${id}`);
    return { $type: "Node", _value: { _element_id: n.id, _labels: n.labels, _properties: props(n.properties) } };
};

const relValue = (g, id) => {
    const r = g.rel.get(id);
    return {
        $type: "Relationship",
        _value: {
            _element_id: r.id,
            _start_node_element_id: r.from,
            _end_node_element_id: r.to,
            _type: r.type,
            _properties: props(r.properties),
        },
    };
};

const pathValue = (g, ids) => ({
    $type: "Path",
    _value: ids.map((id, i) => (i % 2 === 0 ? nodeValue(g, id) : relValue(g, id))),
});

// Order two strings by code units.
const byText = (a, b) => {
    if (a === b) return 0;
    return a < b ? -1 : 1;
};

/**
 * The answer to a one-hop expansion: one row per relationship of each seed along the types and
 * direction asked, by neighbor id, after $after, capped by the statement's LIMIT.
 * @param g the indexed server graph
 * @param around the statement's pattern match: [, left arrow, types, right arrow]
 * @param statement the statement
 * @param parameters its parameters
 * @returns the Query API's data: fields and values
 */
function expansion(g, around, statement, parameters) {
    const [, left, types, right] = around;
    const wanted = types === undefined ? null : types.split("|").map((t) => t.replaceAll("`", ""));
    let direction = "both";
    if (left === "<-") direction = "in";
    else if (right === "->") direction = "out";
    const along = (r, seed) => direction === "both" || (direction === "out" ? r.from === seed : r.to === seed);
    const limit = /LIMIT (\d+)/.exec(statement);
    const rows = [];
    for (const seed of parameters.ids) {
        const steps = (g.around.get(seed) ?? [])
            .filter((r) => (wanted === null || wanted.includes(r.type)) && along(r, seed))
            .map((r) => ({ r, x: r.from === seed ? r.to : r.from }))
            .filter(({ x }) => parameters.after === undefined || x > parameters.after)
            .sort((a, b) => byText(a.x, b.x) || byText(a.r.id, b.r.id));
        for (const { r, x } of steps) rows.push({ seed, path: [seed, r.id, x], key: x });
        if (steps.length === 0) rows.push({ seed, path: null, key: null });
    }
    const page = limit === null ? rows : rows.slice(0, Number(limit[1]));
    const degreeOf = (id) => typed([id, (g.around.get(id) ?? []).length]);
    return {
        fields: ["s", "p", "key", "degrees"],
        values: page.map(({ seed, path, key }) => [
            nodeValue(g, seed),
            path === null ? typed(null) : pathValue(g, path),
            typed(key),
            { $type: "List", _value: (path === null ? [seed] : [path[0], path[2]]).map((id) => degreeOf(id)) },
        ]),
    };
}

/**
 * The answer to one statement.
 * @param g the indexed server graph
 * @param queries the user queries' answers
 * @param statement the statement
 * @param parameters its parameters
 * @returns the Query API's data: fields and values
 */
function answer(g, queries, statement, parameters) {
    if (statement.startsWith("CALL dbms.components()"))
        return {
            fields: ["name", "versions", "edition"],
            values: [[typed("Neo4j Kernel"), typed(["5.26.0"]), typed("community")]],
        };
    const wrapped = /^CALL \{\n([\s\S]*)\n\}\nRETURN \* LIMIT (\d+)$/.exec(statement);
    if (wrapped !== null) {
        const [, query, limit] = wrapped;
        const paths = queries[query.trim()];
        if (paths === undefined) throw new Error(`the mock has no answer for the query ${query}`);
        return {
            fields: ["p"],
            values: paths(g.graph)
                .slice(0, Number(limit))
                .map((ids) => [pathValue(g, ids)]),
        };
    }
    // a user query loaded without a node cap is sent as written
    const bare = queries[statement.trim()];
    if (bare !== undefined) return { fields: ["p"], values: bare(g.graph).map((ids) => [pathValue(g, ids)]) };
    const around =
        /^MATCH \(s\) WHERE elementId\(s\) IN \$ids OPTIONAL MATCH p = \(s\)(<?-)\[(?::([^*\]]+))?\*1\.\.1\](->?)\(x\)/.exec(
            statement,
        );
    if (around !== null) return expansion(g, around, statement, parameters);
    throw new Error(`the mock does not answer: ${statement.slice(0, 120)}`);
}

/**
 * Every path of 1 to `hops` relationships from a node, no relationship twice, in the order Neo4j
 * would walk them here: each relationship of the start in the graph's order, then the paths through it.
 * @param graph the server graph
 * @param start the start node's id
 * @param hops the longest path
 * @returns the paths, as alternating node and relationship ids
 */
export function pathsFrom(graph, start, hops) {
    const { around } = index(graph);
    const out = [];
    const walk = (path, used) => {
        if (path.length > 1) out.push(path);
        if ((path.length - 1) / 2 >= hops) return;
        const at = path.at(-1);
        for (const r of around.get(at) ?? []) {
            if (used.has(r.id)) continue;
            walk([...path, r.id, r.from === at ? r.to : r.from], new Set([...used, r.id]));
        }
    };
    walk([start], new Set());
    return out;
}
