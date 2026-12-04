/**
 * W281 Building the Query-and-Expand Investigation View: an investigator seeds a workspace from a
 * database search, expands the main subject, merges a second search into it, colors entities by
 * kind, merges a duplicate entity, hides accounts, notes the subject for a colleague, and saves the
 * workspace for that colleague, who reopens it. Rendering the report image on a server is pending.
 *
 * No database runs: fixtures/mock-neo4j.mjs answers the Neo4j Query API in the prepare (page.route)
 * from a server graph made here: the seed search returns entities e1-e6 (persons, companies and
 * accounts with a first_seen date) and 7 relationships; expanding e1 reaches 4 more entities f1-f4
 * that only an expansion finds; the second search returns 3 entities, 2 of them already loaded (e2,
 * e3) and one new (g1). e5 and e6 are one company written in two cases ("Acme Ltd", "ACME LTD").
 * After merging, the graph is 10 entities (6 + 4 + 1, less one for e5 and e6) and 13 relationships.
 * The base open is "Open a file" with a small studio file (the app opens network data only into a
 * project); the network load replaces it, so the project keeps that file's name, "neighbors".
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W281.
 */
import assert from "node:assert/strict";

import { serveNeo4j } from "../fixtures/mock-neo4j.mjs";
import { bind, loadNeo4j } from "../fixtures/prepared-state.mjs";
import { find } from "../steps.mjs";

const ENDPOINT = "https://cases.example:7473";
const SEED = "MATCH (a:Entity)-[r:LINK]->(b:Entity) RETURN a, r, b";
const SECOND = "MATCH (a:Entity)-[r:SEEN_WITH]->(b:Entity) RETURN a, r, b";
const entity = (id, kind, name, date) => ({ id, labels: ["Entity"], properties: { kind, name, first_seen: date } });
const rel = (id, type, from, to) => ({ id, type, from, to, properties: {} });
const SERVER = {
    nodes: [
        entity("e1", "person", "Ana Ortiz", "2024-01-03"),
        entity("e2", "company", "Blue Harbor", "2024-01-05"),
        entity("e3", "account", "ACC-301", "2024-01-08"),
        entity("e4", "person", "Ben Cole", "2024-02-01"),
        entity("e5", "company", "Acme Ltd", "2024-02-10"),
        entity("e6", "company", "ACME LTD", "2024-02-12"),
        entity("f1", "account", "ACC-410", "2024-03-01"),
        entity("f2", "person", "Cy Dunn", "2024-03-02"),
        entity("f3", "company", "Delta Holdings", "2024-03-03"),
        entity("f4", "account", "ACC-412", "2024-03-04"),
        entity("g1", "person", "Eve Fox", "2024-04-01"),
    ],
    relationships: [
        rel("r1", "LINK", "e1", "e2"),
        rel("r2", "LINK", "e1", "e3"),
        rel("r3", "LINK", "e2", "e3"),
        rel("r4", "LINK", "e4", "e2"),
        rel("r5", "LINK", "e4", "e5"),
        rel("r6", "LINK", "e2", "e6"),
        rel("r7", "LINK", "e3", "e5"),
        ...["f1", "f2", "f3", "f4"].map((f, i) => rel(`k${i + 1}`, "KNOWS", "e1", f)),
        rel("s1", "SEEN_WITH", "e2", "g1"),
        rel("s2", "SEEN_WITH", "e3", "g1"),
    ],
};
const rows = (type) => SERVER.relationships.filter((r) => r.type === type).map((r) => [r.from, r.id, r.to]);

/**
 * Save (Control+S) under a name, Main menu > Back to start, then the project's tile in Recent
 * projects (shared/save-and-reopen-a-project.mjs walks the same controls).
 * @param u the user's hands
 * @param name the name the project is saved under
 */
async function saveAndReopen(u, name) {
    await u.key("Control+s");
    const dialog = u.page.getByRole("dialog", { name: /^Save .* as$/ });
    await dialog.getByRole("textbox", { name: "Name", exact: true }).click();
    await u.key("Control+a");
    await u.type(name);
    await u.click(dialog.getByRole("button", { name: "Save", exact: true }));
    await dialog.waitFor({ state: "hidden" });
    await u.click("Main menu");
    await u.page.getByRole("menuitem", { name: "Back to start", exact: true }).click();
    await u.page.getByRole("gridcell", { name: new RegExp(`^${name}`) }).click();
    await u.page.getByRole("button", { name: `Project: ${name}` }).waitFor();
}

export default {
    id: "W281",
    name: "Building the Query-and-Expand Investigation View",
    data: "Stand-in Neo4j server (fixtures/mock-neo4j.mjs): a seed search, an expansion of e1 and a second search",

    async prepare(p) {
        await serveNeo4j(p.page, {
            endpoint: ENDPOINT,
            graph: SERVER,
            queries: { [SEED]: () => rows("LINK"), [SECOND]: () => rows("SEEN_WITH") },
        });
        await p.openFile("neighbors.csv");
        // load-from-a-network-source: the seed search, at most 50
        await loadNeo4j(p, { endpoint: ENDPOINT, query: SEED, limit: 50, name: "Neo4j cases.example" });
        await p.session(
            async (s, a) => {
                // expand-a-node-from-a-network-source: e1, one hop, at most 10
                await s.data.expand(["e1"], { depth: 1, limit: 10 });
                // load-from-a-network-source: the second search, merged
                await s.data.import(
                    {
                        source: "neo4j",
                        config: { query: a.second, database: "neo4j" },
                        name: "Neo4j cases.example second search",
                    },
                    { mode: "merge", endpoint: a.endpoint, limits: { maxNodes: 50, onLimit: "stop" } },
                );
            },
            { second: SECOND, endpoint: ENDPOINT },
        );
        await bind(p, { channel: "node.color", column: "kind" });
        await p.session(async (s) => {
            // declare-a-field-role: first_seen as the nodes' time
            const firstSeen = "data.first_seen";
            await s.time.setField({ nodes: { start: firstSeen } }, { asDates: true });
            // merge-matching-nodes: e5 and e6 are one company
            await s.data.mergeNodes(["e5", "e6"]);
            // add-a-filter-card: no accounts
            const kind = "data.kind";
            await s.visibility.addCondition({
                effect: "exclude",
                rule: { kind: "categories", attribute: kind, values: ["account"] },
                name: "No accounts",
            });
        });
        // the whole graph: the No accounts card hides 3 accounts and 6 of their relationships
        const counts = await p.session((s) => [
            s.data.nodes({ scope: "graph" }).length,
            s.data.edges({ scope: "graph" }).length,
        ]);
        assert.deepEqual(
            counts,
            [10, 13],
            "seed, expansion and second search, merged by id, less the merged duplicate",
        );
    },

    async walk(u) {
        await u.step("1. Annotate an entity for the colleague", async () => {
            await find(u, "Ana Ortiz");
            await u.key("n");
            await u.page.getByRole("textbox", { name: "Note" }).waitFor();
            await u.type("primary subject");
            await u.click("Save note");
        });
        await u.step("2. Save the workspace and reopen it as the colleague would", async () => {
            await saveAndReopen(u, "Investigation");
            // the reopened project, its No accounts card on: 7 of the 10 entities and 7 of the 13 relationships shown
            await u.page.getByRole("button", { name: /^Filter: 7 of 10 nodes, 7 of 13 edges\b/ }).waitFor();
        });
    },

    checks: {
        "the reopened graph is 10 entities and 13 relationships, no id twice": async (g) => {
            const { ids, edges } = await g.session((s) => ({
                ids: s.data.nodes({ scope: "graph" }).map((n) => String(n.id)),
                edges: s.data.edges({ scope: "graph" }).length,
            }));
            assert.equal(new Set(ids).size, ids.length);
            assert.equal(ids.length, 10);
            assert.equal(edges, 13);
        },
        "the note on e1 survived": async (g) => {
            const notes = await g.session((s) => s.notes.list().map((n) => ({ text: n.text, targets: n.targets })));
            assert.equal(notes.length, 1, JSON.stringify(notes));
            assert.equal(notes[0].text, "primary subject");
            assert.match(JSON.stringify(notes[0].targets), /"e1"/);
        },
        "the No accounts card is on and hides every account": async (g) => {
            const { cards, accountsShown } = await g.session((s) => ({
                cards: s.visibility.conditions.map((c) => ({ name: c.name, on: c.on })),
                accountsShown: s.data.nodes({ scope: "visible" }).filter((n) => n.kind === "account").length,
            }));
            assert.deepEqual(cards, [{ name: "No accounts", on: true }]);
            assert.equal(accountsShown, 0);
        },
        "entities are colored by kind": async (g) => {
            const byKind = await g.session((s) => {
                const out = {};
                for (const n of s.data.nodes({ scope: "graph" })) {
                    out[n.kind] ??= new Set();
                    out[n.kind].add(JSON.stringify(s.styles.explain({ node: n.id }).merged["node.color"]));
                }
                return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
            });
            for (const kind of ["person", "company", "account"])
                assert.equal(byKind[kind]?.length, 1, JSON.stringify(byKind));
            assert.equal(new Set(Object.values(byKind).map((c) => c[0])).size, 3);
        },
    },

    pending: [
        {
            step: 3,
            action: "Render the report image on a server",
            reason: "capability headless-image-rendering (missing): no offscreen or server rendering",
        },
    ],
    knownBugs: [],
};
