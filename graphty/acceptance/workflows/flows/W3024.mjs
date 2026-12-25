/**
 * W3024 Search-First Exploration of a Stored Graph Too Large to Draw: a search in a company graph
 * database (Limit 25), the hub "Acme Holdings" found and expanded by one hop (Limit 10, of its 40
 * neighbors on the server), nodes left with no edge filtered out and the working subgraph saved as
 * a camera view. Every step of the workflow's own (a meta-graph of types, a hub warning, revealing
 * relationships among drawn nodes, undrawn-degree badges, a build record) is pending, so the walk
 * is empty and the checks read the saved subgraph.
 *
 * No database runs: fixtures/mock-neo4j.mjs answers the Neo4j Query API from
 * fixtures/mock-neo4j-acme.json (the plan's neo4j-acme/ folder) in the prepare (page.route), and the
 * load is the call the server form's Load makes. The base open is "Open a file" with a small studio
 * file, as the app opens network data only into a project; the network load replaces it.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-16.json, W3024.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { serveNeo4j } from "../fixtures/mock-neo4j.mjs";
import { fileOf, loadNeo4j } from "../fixtures/prepared-state.mjs";

const ENDPOINT = "https://graph.example:7473";
const QUERY = "MATCH (n)-[r]-(m) RETURN n, r, m";
const SERVER = JSON.parse(readFileSync(fileOf("mock-neo4j-acme.json"), "utf8"));
const VIEW = "Working subgraph";

export default {
    id: "W3024",
    name: "Search-First Exploration of a Stored Graph Too Large to Draw",
    data: "Stand-in Neo4j server (fixtures/mock-neo4j-acme.json): the search answers 30 relationships among 25 nodes, Limit 25 keeps its first 25 rows; Acme Holdings has 40 neighbors",

    async prepare(p) {
        await serveNeo4j(p.page, {
            endpoint: ENDPOINT,
            graph: SERVER,
            // the search: every relationship among the hub, the 12 people and the 12 companies
            queries: {
                [QUERY]: (g) => g.relationships.filter((r) => !r.to.startsWith("S-")).map((r) => [r.from, r.id, r.to]),
            },
        });
        await p.openFile("neighbors.csv");
        await loadNeo4j(p, {
            endpoint: ENDPOINT,
            query: QUERY,
            limit: 25,
            expand: { depth: 1, direction: "both", limit: 10 },
            name: "Neo4j graph.example",
        });
        // Limit 25 caps the query's rows (CALL { query } RETURN * LIMIT 25), so the server answers its
        // first 25 relationships, which already reach all 25 nodes; the last 5 wait behind the load's
        // "more" cursor and are not drawn
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [25, 25]);
        await p.session(async (s, view) => {
            const acme = s.data.nodes().find((n) => n.name === "Acme Holdings").id;
            await s.selection.apply({ nodes: [acme] }, "replace", { cause: "user" });
            await s.data.expand([acme], { depth: 1, direction: "both", limit: 10 });
            await s.visibility.addCondition({ effect: "exclude", name: "No edges", rule: { kind: "isolated" } });
            await s.views.save([{ name: view }]);
        }, VIEW);
    },

    // every step of the workflow's own is pending
    async walk() {},

    checks: {
        "the search's 25 nodes and up to 10 of Acme's neighbors are drawn": async (g) => {
            const n = await g.session((s) => s.data.nodes().length);
            assert.ok(n > 25 && n <= 35, `${n} nodes`);
        },
        "no shown node is without an edge": async (g) => {
            const lonely = await g.session((s) => {
                const ends = new Set(s.data.edges({ scope: "visible" }).flatMap((e) => [e.source, e.target]));
                return s.data
                    .nodes({ scope: "visible" })
                    .filter((n) => !ends.has(n.id))
                    .map((n) => n.id);
            });
            assert.deepEqual(lonely, []);
        },
        "the Working subgraph view is saved, and the project text holds it and the loaded subgraph": async (g) => {
            const r = await g.session(async (s) => ({
                views: [...s.views.keys()],
                text: (await s.project.save({ format: 1 })).text,
            }));
            assert.ok(r.views.includes(VIEW), JSON.stringify(r.views));
            for (const word of [VIEW, "Acme Holdings", "Subsidiary"]) assert.ok(r.text.includes(word), word);
        },
    },

    pending: [
        {
            step: 1,
            action: "Look at a meta-graph of node and relationship types",
            reason: "missing capability schema-meta-graph",
        },
        {
            step: 2,
            action: "Be warned before expanding a hub",
            reason: "missing: no hub threshold warning (supernode-safeguards partial; the Limit only caps)",
        },
        {
            step: 3,
            action: "Reveal relationships among nodes already drawn",
            reason: "missing capability reveal-relationships",
        },
        {
            step: 4,
            action: "Show each node's count of undrawn relationships as a badge",
            reason: "missing: hidden-degree badge on the node (the '+N on the server' line is in Expand... only)",
        },
        {
            step: 5,
            action: "Keep a record of the searches and expansions that built the subgraph",
            reason: "missing: no build record (analysis-provenance partial)",
        },
    ],
    knownBugs: [],
};
