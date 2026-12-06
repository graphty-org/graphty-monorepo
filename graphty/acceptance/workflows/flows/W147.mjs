/**
 * W147 Working Around Result Caps in Graph Database Front Ends: an analyst loads a query capped at
 * 100 rows, sees the load marked as capped, loads the next page, expands one account and keeps
 * the accounts; when the drawing is not enough, they read what is loaded as a table. The walk opens
 * the table's Nodes tab and switches Records to All. Revealing relationships among drawn nodes is
 * pending.
 *
 * No database runs: fixtures/mock-neo4j.mjs answers the Neo4j Query API from
 * fixtures/mock-neo4j-bank.json in the prepare (page.route), and the load is the call the server
 * form's Load makes. A load capped at N rows asks for N rows; Load more asks again for twice as
 * many (graph-io's Cypher source), and the server answers its first rows each time. The base open
 * is "Open a file" with a small studio file (the app opens network data only into a project); the
 * network load replaces it.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W147.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { serveNeo4j } from "../fixtures/mock-neo4j.mjs";
import { fileOf, loadNeo4j } from "../fixtures/prepared-state.mjs";

const ENDPOINT = "https://bank.example:7473";
const QUERY = "MATCH (a:Account)-[r:TRANSFERRED]->(b) RETURN a, r, b";
const BANK = JSON.parse(readFileSync(fileOf("mock-neo4j-bank.json"), "utf8"));
const TRANSFERS = BANK.relationships.filter((r) => r.type === "TRANSFERRED").map((r) => [r.from, r.id, r.to]);
const ends = (rows) => new Set(rows.flatMap(([a, , b]) => [a, b]));
/** Counts after each stage, from the server graph. */
const FIRST = ends(TRANSFERS.slice(0, 100)).size;
const SECOND = ends(TRANSFERS.slice(0, 200)).size;
/** Facts read during the prepare, before Load more changed them. */
const before = {};

export default {
    id: "W147",
    name: "Working Around Result Caps in Graph Database Front Ends",
    data: "Stand-in Neo4j server (fixtures/mock-neo4j-bank.json): every TRANSFERRED relationship, capped at 100 rows",

    async prepare(p) {
        await serveNeo4j(p.page, { endpoint: ENDPOINT, graph: BANK, queries: { [QUERY]: () => TRANSFERS } });
        await p.openFile("neighbors.csv");
        await loadNeo4j(p, { endpoint: ENDPOINT, query: QUERY, limit: 100 });
        Object.assign(
            before,
            await p.session((s) => ({
                nodes: s.data.nodes().length,
                edges: s.data.edges().length,
                next: s.data.loads()[0]?.next ?? null,
            })),
        );
        // refresh-a-network-source: Load more
        await p.session(async (s) => s.data.more({ load: s.data.loads()[0].key }));
        before.afterMore = await p.session((s) => s.data.nodes().length);
        // expand-a-node-from-a-network-source: ACC-0003
        await p.session((s) => s.data.expand(["ACC-0003"], { depth: 1, limit: 25 }));
        before.afterExpand = await p.session((s) => s.data.nodes().length);
        await p.session((s) =>
            s.visibility.addCondition({
                effect: "keep",
                name: "Accounts",
                rule: { kind: "categories", attribute: "data.kind", values: ["Account"] },
            }),
        );
    },

    async walk(u) {
        await u.step("7. Fall back to a table of what is loaded", async () => {
            await u.key("Shift+T");
            await u.page.getByRole("tab", { name: "Nodes", exact: true }).click();
            await u.page.getByRole("radiogroup", { name: "Records" }).getByText("All", { exact: true }).click();
        });
    },

    checks: {
        "the first load drew the first 100 transfers and was marked as capped": async () => {
            assert.equal(before.edges, 100);
            assert.equal(before.nodes, FIRST);
            // a capped load keeps where the server's next page starts (Load more)
            assert.notEqual(before.next, null, "the load is marked as having more on the server");
        },
        "Load more drew the next page, and the expand added at most 25": async () => {
            assert.equal(before.afterMore, SECOND);
            assert.ok(before.afterExpand - before.afterMore <= 25, `${before.afterExpand - before.afterMore} added`);
        },
        "the Accounts card keeps only accounts, fewer than every loaded node": async (g) => {
            // every loaded node, shown or not: data.nodes() alone reads only what the card keeps
            const { shown, accounts, nodes } = await g.session((s) => ({
                shown: s.visibility.summary.visibleNodes,
                accounts: s.data.nodes({ scope: "graph" }).filter((n) => n.kind === "Account").length,
                nodes: s.data.nodes({ scope: "graph" }).length,
            }));
            assert.equal(shown, accounts);
            // so Shown would read "K of N nodes": only the switch to All makes it read "N nodes"
            assert.ok(shown < nodes, `${shown} shown of ${nodes}`);
        },
        "with Records on All, the table's count reads every loaded node": async (g) => {
            const nodes = await g.session((s) => s.data.nodes({ scope: "graph" }).length);
            const count = g.page
                .getByRole("region", { name: "Table" })
                .getByText(`${nodes.toLocaleString("en-US")} nodes`, { exact: true });
            assert.equal(await count.count(), 1, `the table reads "${nodes} nodes"`);
        },
    },

    pending: [
        {
            step: 5,
            action: "Reveal relationships among drawn nodes",
            reason: "missing capability reveal-relationships: no such command",
        },
    ],
    knownBugs: [],
};
