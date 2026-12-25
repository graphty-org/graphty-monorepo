/**
 * W148 Pulling a Database Subgraph into a Notebook or Gephi: an analyst pulls the subgraph a Cypher
 * query returns, selects the accounts of interest, lays it out and ranks it with PageRank, ready
 * for an export to a notebook or Gephi. Every runnable step is shared, so the walk is empty and the
 * checks read the graph the export would write. Opening a saved query result and recording the
 * query in the export are pending.
 *
 * No database runs: fixtures/mock-neo4j.mjs answers the Neo4j Query API from
 * fixtures/mock-neo4j-bank.json in the prepare (page.route), and the load is the call the server
 * form's Load makes. The base open is "Open a file" with a small studio file (the app opens network
 * data only into a project); the network load replaces it.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W148.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { pathsFrom, serveNeo4j } from "../fixtures/mock-neo4j.mjs";
import { fileOf, loadNeo4j, run } from "../fixtures/prepared-state.mjs";

const ENDPOINT = "https://bank.example:7473";
const QUERY = 'MATCH (p:Person {name: "Dana Reyes"})-[r*1..2]-(m) RETURN p, r, m';
const BANK = JSON.parse(readFileSync(fileOf("mock-neo4j-bank.json"), "utf8"));

export default {
    id: "W148",
    name: "Pulling a Database Subgraph into a Notebook or Gephi",
    data: "Stand-in Neo4j server (fixtures/mock-neo4j-bank.json): Dana Reyes's 2-hop neighborhood, 40 nodes and 55 relationships",

    async prepare(p) {
        await serveNeo4j(p.page, {
            endpoint: ENDPOINT,
            graph: BANK,
            queries: { [QUERY]: (g) => pathsFrom(g, "P-01", 2) },
        });
        await p.openFile("neighbors.csv");
        await loadNeo4j(p, { endpoint: ENDPOINT, query: QUERY, limit: 100 });
        await p.session(async (s) => {
            await s.selection.apply({ nodes: ["ACC-0001", "ACC-0002", "P-01"] }, "replace", { cause: "user" });
            await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
            await s.layout.settle();
        });
        await run(p, "pagerank", "PageRank");
    },

    // every runnable step is a shared step, prepared above
    async walk() {},

    checks: {
        "the subgraph is the 40 nodes and 55 relationships the server answered": async (g) =>
            assert.deepEqual(await g.session((s) => [s.data.nodes().length, s.data.edges().length]), [40, 55]),
        "every node and edge carries every property the server returned, and each node its PageRank": async (g) => {
            const { nodes, edges } = await g.session((s) => {
                const rank = s.results.get("pagerank");
                return {
                    nodes: s.data.nodes().map((n) => ({ record: n, rank: rank.node(n.id)?.value })),
                    edges: s.data.edges(),
                };
            });
            for (const { record, rank } of nodes) {
                const served = BANK.nodes.find((n) => n.id === String(record.id)).properties;
                for (const [key, value] of Object.entries(served))
                    assert.equal(String(record[key]), String(value), `${record.id}.${key}`);
                assert.ok(Number.isFinite(rank), `${record.id} has a PageRank`);
            }
            for (const e of edges) {
                const same = BANK.relationships.filter(
                    (r) =>
                        r.from === String(e.source) &&
                        r.to === String(e.target) &&
                        Object.entries(r.properties).every(([key, value]) => String(e[key]) === String(value)),
                );
                assert.ok(same.length > 0, `${e.source} > ${e.target} carries a served relationship's properties`);
            }
        },
        // The bank's accounts made repeated transfers (ACC-0003 to ACC-0004 twice, ACC-0005 to
        // ACC-0006 three times, ...): 5 transfers repeat 4 pairs, and their edges are kept, so the
        // export writes every transfer. The other issue is the planted hub's account number: every
        // account number is digits ("000001") except ACC-HUB's "HUB", so the number column holds one
        // value that is not a number (graphty-element/src/session/issues.ts, columnIssues).
        "the data issues are the 5 repeated transfers over 4 account pairs, kept, and the hub's account number": async (
            g,
        ) => {
            const issues = await g.session((s) =>
                s.data.issues().map((i) =>
                    i.code === "repeated-edge"
                        ? { code: i.code, count: i.count, pairs: i.params?.pairs, current: i.current }
                        : {
                              code: i.code,
                              count: i.count,
                              column: `${i.column?.kind}:${i.column?.name}`,
                              examples: i.params?.examples,
                          },
                ),
            );
            assert.deepEqual(issues, [
                { code: "repeated-edge", count: 5, pairs: 4, current: "keep" },
                { code: "not-a-number", count: 1, column: "node:number", examples: ["HUB"] },
            ]);
        },
        "the PageRank run records what it ran over": async (g) => {
            const r = await g.session((s) => {
                const record = s.runs.get("pagerank")?.record;
                return { status: record?.status, scope: record?.scope };
            });
            assert.equal(r.status, "succeeded");
            assert.ok(r.scope !== undefined && r.scope !== null, JSON.stringify(r));
        },
    },

    pending: [
        {
            step: 2,
            action: "Open a saved Cypher or CONSTRUCT result file",
            reason: "missing capability query-result-import: only CSV results load",
        },
        {
            step: 8,
            action: "Record the source, query text and time in the exported file",
            reason: "missing capability provenance-tracking: no query provenance stored on the graph",
        },
    ],
    knownBugs: [],
};
