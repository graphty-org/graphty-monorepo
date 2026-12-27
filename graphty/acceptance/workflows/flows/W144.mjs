/**
 * W144 Debugging a Graph Data Model and Query in a Database Console: a developer loads what a Cypher
 * query returns, expands one account, and reads the result as a table to account for every node
 * and relationship drawn. Drawing the intended model and the database schema as meta-graphs is
 * missing, so those steps are pending.
 *
 * No database runs: fixtures/mock-neo4j.mjs answers the Neo4j Query API from
 * fixtures/mock-neo4j-bank.json in the prepare (page.route), and the load is the call the server
 * form's Load makes. The base open is "Open a file" with a small studio file (the app opens network
 * data only into a project); the network load replaces it.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W144.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { pathsFrom, serveNeo4j } from "../fixtures/mock-neo4j.mjs";
import { fileOf, loadNeo4j } from "../fixtures/prepared-state.mjs";

const ENDPOINT = "https://bank.example:7473";
const QUERY = 'MATCH (p:Person {name: "Dana Reyes"})-[r*1..2]-(m) RETURN p, r, m';
const BANK = JSON.parse(readFileSync(fileOf("mock-neo4j-bank.json"), "utf8"));
/** What the server answers under the form's Limit of 25 rows. */
const ANSWER = pathsFrom(BANK, "P-01", 2).slice(0, 25);
const DRAWN = new Set(ANSWER.flatMap((path) => path.filter((_, i) => i % 2 === 0)));
const NEIGHBORS = BANK.relationships
    .filter((r) => r.from === "ACC-0001" || r.to === "ACC-0001")
    .map((r) => (r.from === "ACC-0001" ? r.to : r.from));

export default {
    id: "W144",
    name: "Debugging a Graph Data Model and Query in a Database Console",
    data: "Stand-in Neo4j server (fixtures/mock-neo4j-bank.json): Dana Reyes's 2-hop neighborhood under Limit 25",

    async prepare(p) {
        await serveNeo4j(p.page, {
            endpoint: ENDPOINT,
            graph: BANK,
            queries: { [QUERY]: (g) => pathsFrom(g, "P-01", 2) },
        });
        await p.openFile("neighbors.csv");
        await loadNeo4j(p, { endpoint: ENDPOINT, query: QUERY, limit: 25 });
        // expand-a-node-from-a-network-source: ACC-0001's neighbors
        await p.session((s) => s.data.expand(["ACC-0001"], { depth: 1, direction: "both", limit: 25 }));
    },

    async walk(u) {
        await u.step("4. Read the result as a table", async () => {
            await u.key("Shift+T");
            await u.page.getByRole("tab", { name: "Nodes", exact: true }).click();
            // the Nodes tab counts every node drawn: the query's answer and the expand's
            const nodes = new Set([...DRAWN, ...NEIGHBORS]).size;
            await u.page
                .getByRole("region", { name: "Table" })
                .getByText(`${nodes.toLocaleString("en-US")} nodes`, { exact: true })
                .waitFor();
            await u.page.getByRole("tab", { name: "Edges", exact: true }).click();
        });
    },

    checks: {
        "the drawn nodes are what the server answered for the query under Limit 25, and the expand's": async (g) => {
            const ids = await g.session((s) =>
                s.data
                    .nodes()
                    .map((n) => String(n.id))
                    .sort(),
            );
            assert.deepEqual(ids, [...new Set([...DRAWN, ...NEIGHBORS])].sort());
        },
        "the table's Nodes tab counted every drawn node, and its Edges tab counts every relationship the graph holds":
            async (g) => {
                const edges = await g.session((s) => s.data.edges().length);
                const count = g.page
                    .getByRole("region", { name: "Table" })
                    .getByText(`${edges.toLocaleString("en-US")} edges`, { exact: true });
                assert.equal(await count.count(), 1, `the table reads "${edges} edges"`);
            },
        "an account's record carries every property the server returned": async (g) => {
            const record = await g.session((s) => s.data.node("ACC-0001"));
            const served = BANK.nodes.find((n) => n.id === "ACC-0001").properties;
            for (const [key, value] of Object.entries(served)) assert.equal(String(record[key]), String(value), key);
        },
    },

    pending: [
        {
            step: 1,
            action: "Draw the intended model before loading",
            reason: "missing capability schema-meta-graph: no model authoring",
        },
        {
            step: 3,
            action: "Draw the database schema as a meta-graph and diff it with the model",
            reason: "missing capability schema-meta-graph: no schema view",
        },
    ],
    knownBugs: [],
};
