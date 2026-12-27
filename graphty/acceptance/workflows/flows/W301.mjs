/**
 * W301 Query, Document and Relational Sources to a Graph: an analyst pulls a capped first page from a
 * graph database, loads the next page, expands one node, previews a query's size before loading it,
 * and reads where the loaded nodes came from. Opening a Maltego export is pending.
 *
 * No database runs: fixtures/mock-neo4j.mjs answers the Neo4j Query API in the prepare (page.route)
 * from a server graph made here: 30 items n01-n30 joined by 40 LINKS relationships, which the query
 * returns in order (the first 20 make a ring over n01-n20, the next 20 tie n21-n30 to it), and three
 * extra nodes x1-x3 tied to n01 by NEAR relationships, which only an expansion reaches. A load capped
 * at 20 rows asks for 20 rows and Load more for twice as many (graph-io's Cypher source), so the first
 * page is 20 nodes and 20 edges, the second brings n21-n30, and expanding n01 adds x1-x3. (The plan's
 * "20 nodes and 25 edges" for the first page cannot both hold for a page of 20 rows; the counts here
 * are what the source asks for.) The base open is "Open a file" with a small studio file (the app
 * opens network data only into a project); the network load replaces it.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W301.
 */
import assert from "node:assert/strict";

import { serveNeo4j } from "../fixtures/mock-neo4j.mjs";
import { loadNeo4j } from "../fixtures/prepared-state.mjs";
import { place } from "../steps.mjs";

const ENDPOINT = "https://items.example:7473";
const QUERY = "MATCH (a:Item)-[r:LINKS]->(b:Item) RETURN a, r, b";
const item = (k) => `n${String(k).padStart(2, "0")}`;
const LINKS = [
    ...Array.from({ length: 20 }, (_, i) => [item(i + 1), item(((i + 1) % 20) + 1)]),
    ...Array.from({ length: 10 }, (_, i) => [
        [item(i + 21), item(i + 1)],
        [item(i + 21), item(i + 2)],
    ]).flat(),
];
const SERVER = {
    nodes: [
        ...Array.from({ length: 30 }, (_, i) => ({
            id: item(i + 1),
            labels: ["Item"],
            properties: { name: `Item ${i + 1}` },
        })),
        ...["x1", "x2", "x3"].map((id) => ({ id, labels: ["Extra"], properties: { name: id } })),
    ],
    relationships: [
        ...LINKS.map(([from, to], i) => ({ id: `r${i + 1}`, type: "LINKS", from, to, properties: {} })),
        ...["x1", "x2", "x3"].map((to, i) => ({ id: `near${i + 1}`, type: "NEAR", from: "n01", to, properties: {} })),
    ],
};
const ROWS = SERVER.relationships.filter((r) => r.type === "LINKS").map((r) => [r.from, r.id, r.to]);

// facts read during the prepare, before Load more and the expansion changed them (Node side)
const before = {};

export default {
    id: "W301",
    name: "Query, Document and Relational Sources to a Graph",
    data: "Stand-in Neo4j server (fixtures/mock-neo4j.mjs): 40 LINKS rows over n01-n30, capped at 20; x1-x3 by expansion",

    async prepare(p) {
        await serveNeo4j(p.page, { endpoint: ENDPOINT, graph: SERVER, queries: { [QUERY]: () => ROWS } });
        await p.openFile("neighbors.csv");
        // load-from-a-network-source: capped at 20
        await loadNeo4j(p, { endpoint: ENDPOINT, query: QUERY, limit: 20, name: "Neo4j items.example" });
        Object.assign(
            before,
            await p.session((s) => ({
                nodes: s.data.nodes().length,
                edges: s.data.edges().length,
                source: s.data.sources()[0],
                // a capped load keeps where to read on: its record's next cursor (graphty-element SourceLoadRecord.next)
                next: s.data.loads().find((l) => l.key === s.data.sources()[0].loadKey)?.next ?? null,
            })),
        );
        // refresh-a-network-source: Load more; expand-a-node-from-a-network-source: the first node
        await p.session(async (s) => {
            await s.data.more({ load: s.data.sources()[0].loadKey });
            await s.data.expand(["n01"], { depth: 1 });
        });
        // the watcher: notes the Test preview's chips (its first row) each time the page changes
        await p.page.evaluate(() => {
            const record = { chips: null };
            globalThis.w301Preview = record;
            new MutationObserver(() => {
                const row = document.querySelector('[role="group"][aria-label="Preview"] > *');
                if (row !== null) record.chips = row.textContent;
            }).observe(document.body, { childList: true, subtree: true, characterData: true });
        });
    },

    async walk(u) {
        await u.step("1. Preview the result size before loading", async () => {
            await place(u, "Data");
            await u.page.getByRole("tab", { name: "Sources", exact: true }).click();
            await u.click(u.page.getByRole("button", { name: /^Add (a )?source/ }).first());
            await u.page.getByRole("menuitem", { name: /^Network data/ }).click();
            const form = u.page.getByRole("form", { name: "Network data" });
            await form.getByLabel("Kind", { exact: true }).click();
            await u.page.getByRole("option", { name: "Neo4j", exact: true }).click();
            for (const [field, text] of [
                ["Endpoint", ENDPOINT],
                ["Query", QUERY],
                ["Limit", "20"],
            ]) {
                await form.getByLabel(field, { exact: true }).click();
                await u.key("Control+a");
                await u.type(text);
            }
            await form.getByRole("button", { name: "Test", exact: true }).click();
            // Test is done when the preview counts its nodes (the node chip, spoken "Node 23", "Node 23+"
            // when more wait). Step 2 closes the form, so the watcher the prepare starts notes what the
            // preview showed, and the checks read the note.
            await form
                .getByRole("group", { name: "Preview" })
                .getByText(/^Node [\d,]+\+?$/)
                .first()
                .waitFor();
        });
        await u.step("2. Read where a node came from", async () => {
            await u.key("Escape");
            // a source opens in the inspector from its entry's header toggle (graphty/src/workspace/
            // data-place/Sources.tsx onOpenChange): opening it picks it, and the picked entry, open
            // by default, shows in the inspector again when its header closes it; a click elsewhere
            // on the entry inspects nothing
            await u.page
                .getByRole("list", { name: "Data sources" })
                .getByRole("listitem", { name: /^Neo4j items\.example/ })
                .getByRole("button", { name: /^(Collapse|Expand) Neo4j items\.example\b/ })
                .click();
        });
    },

    checks: {
        "the Test preview counts the 20 nodes Load would bring, and marks the read as capped": async (g) => {
            const chips = await g.page.evaluate(() => globalThis.w301Preview.chips);
            assert.match(String(chips), /^Node 20\+?Edge/, `the preview's chips: ${chips}`);
            // the chips run together ("...enforcedcapped"), so no word boundary
            assert.match(String(chips), /capped/, `the preview's chips: ${chips}`);
        },
        "the first page was 20 nodes and 20 edges and was marked as capped": async () => {
            assert.equal(before.edges, 20);
            assert.equal(before.nodes, 20);
            assert.notEqual(before.next, null, `the load has a next page: ${JSON.stringify(before.source)}`);
        },
        "the graph holds the 30 items of both pages and the 3 expanded neighbors, merged by id": async (g) => {
            const ids = await g.session((s) => s.data.nodes().map((n) => String(n.id)));
            assert.equal(new Set(ids).size, ids.length, "no id twice");
            assert.deepEqual(
                ids.sort(),
                [...Array.from({ length: 30 }, (_, i) => item(i + 1)), "x1", "x2", "x3"].sort(),
            );
        },
        "every node traces to the one network source": async (g) => {
            const { sources, untraced } = await g.session((s) => ({
                sources: s.data.sources().map((x) => x.key),
                untraced: s.data
                    .nodes()
                    .filter((n) => s.data.sourcesOf(n.id).length !== 1)
                    .map((n) => n.id),
            }));
            assert.equal(sources.length, 1);
            assert.deepEqual(untraced, []);
        },
        "the source entry and the element name the same endpoint": async (g) => {
            const endpoint = await g.session(
                (s) => s.data.sources()[0].endpoint ?? s.data.sourceSettings(s.data.sources()[0].key)?.endpoint,
            );
            assert.ok(String(endpoint).startsWith(ENDPOINT), `endpoint ${endpoint}`);
            // the source's details name its address and when it was retrieved (graphty/src/workspace/data-place/words.ts sourceFacts)
            assert.ok(await g.page.getByText("Retrieved", { exact: true }).first().isVisible(), "a Retrieved row");
            assert.ok(await g.page.getByText(ENDPOINT).first().isVisible(), "the address is shown");
        },
    },

    pending: [
        {
            step: 3,
            action: "Open a Maltego export",
            reason: "open-a-graph-file has no Maltego variant and no fixture; capability investigation-format-import (partial)",
        },
    ],
    knownBugs: [
        {
            // data.previewSource replaces the caller's limits.maxNodes (the form's Limit) with its own
            // preview size (25), so Test reads 25 rows (23 nodes, "+") and never reaches the Limit's cap
            check: "the Test preview counts the 20 nodes Load would bring, and marks the read as capped",
            bug: 11625,
        },
        {
            // data.source-expand adds x1-x3 with the expansion's key in _source.loads but writes no
            // provenance, so data.sourcesOf names no load for them (nodeSource still finds the load)
            check: "every node traces to the one network source",
            bug: 11686,
        },
    ],
};
