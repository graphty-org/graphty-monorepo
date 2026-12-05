/**
 * W142 Search Phrase to Saved Scene in a Graph Database Explorer: an investigator starts from a
 * person in a bank's graph database, expands an account's transfers, finds the path between two
 * accounts, keeps mid-sized amounts inside a time window, ranks by PageRank, folds the transfer
 * rows into one edge per pair and saves the scene. Every runnable step is shared, so the walk is
 * empty and the checks read the scene. Saved parameterized searches, revealing relationships among
 * drawn nodes and deep links are pending.
 *
 * No database runs: fixtures/mock-neo4j.mjs answers the Neo4j Query API from
 * fixtures/mock-neo4j-bank.json in the prepare (page.route), and the load is the call the server
 * form's Load makes. The base open is "Open a file" with a small studio file (the app opens network
 * data only into a project); the network load replaces it. The runner opens the app without the
 * source-steps experiment, so the transfers table is joined as the join screen joins it. The plan's
 * deliverable reopens the saved scene in a fresh page; a test has one base open, so the checks read
 * the saved project's text for what the reopened scene would hold. The plan loads with Limit 100,
 * but the query answers 71 rows, so that load is not capped and the deliverable's capped source
 * cannot happen; the test loads with Limit 25. The plan hovers Dana Reyes (P-01), but the loaded
 * relationships of hers are OWNS rows with no amount and no date, so once the Mid amounts card
 * and the time window are on she is the one node left unshown (the Filter chip reads 28 of 29
 * nodes, 39 of 46 edges: the 7 hidden edges are her OWNS rows) and no pointer can rest on her; the
 * test hovers ACC-0001, the account the investigation expands, which stays shown.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W142.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { pathsFrom, serveNeo4j } from "../fixtures/mock-neo4j.mjs";
import { addFile, bind, fileOf, loadNeo4j, run } from "../fixtures/prepared-state.mjs";

const ENDPOINT = "https://bank.example:7473";
const QUERY = 'MATCH (p:Person {name: "Dana Reyes"})-[r*1..2]-(m) RETURN p, r, m';
const BANK = JSON.parse(readFileSync(fileOf("mock-neo4j-bank.json"), "utf8"));
/** Each pair's rows in neo4j-transfers.csv. */
const PAIRS = (() => {
    const out = {};
    for (const line of readFileSync(fileOf("neo4j-transfers.csv"), "utf8").trim().split("\n").slice(1)) {
        const [from, to] = line.split(",");
        out[`${from}>${to}`] = (out[`${from}>${to}`] ?? 0) + 1;
    }
    return out;
})();

/**
 * Every time window a saved project holds: each object with an attribute, a from and a to.
 * @param value the parsed project, or a part of it
 * @returns the windows found
 */
function windowsIn(value) {
    if (value === null || typeof value !== "object") return [];
    const own = "attribute" in value && "from" in value && "to" in value ? [value] : [];
    return [...own, ...Object.values(value).flatMap((part) => windowsIn(part))];
}

export default {
    id: "W142",
    name: "Search Phrase to Saved Scene in a Graph Database Explorer",
    data: "Stand-in Neo4j server (fixtures/mock-neo4j-bank.json) and fixtures/neo4j-transfers.csv (30 rows)",

    async prepare(p) {
        await serveNeo4j(p.page, {
            endpoint: ENDPOINT,
            graph: BANK,
            queries: { [QUERY]: (g) => pathsFrom(g, "P-01", 2) },
        });
        await p.openFile("neighbors.csv");
        await loadNeo4j(p, {
            endpoint: ENDPOINT,
            query: QUERY,
            limit: 25,
            expand: { depth: 1, direction: "both", limit: 25 },
        });
        await p.session(async (s) => {
            await s.selection.apply({ nodes: ["P-01"] }, "replace", { cause: "user" });
            await s.data.expand(["ACC-0001"], { depth: 1, relationshipTypes: ["TRANSFERRED"], limit: 25 });
        });
        await run(p, "shortest-path", "Shortest path", { source: "ACC-0001", target: "ACC-0002" });
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "keep",
                name: "Mid amounts",
                rule: { kind: "range", attribute: "data.amount", min: 500, max: 50_000 },
            });
            await s.time.setField({ edges: { start: "date" } }, { asDates: true });
            await s.time.setSettings({ step: "month" });
            await s.time.window({ from: s.time.parse("2024-01-01"), to: s.time.parse("2024-06-30") });
            await s.time.stepBy(1);
        });
        await run(p, "pagerank", "PageRank");
        await bind(p, { channel: "node.size", run: "pagerank", field: "value" });
        await addFile(p, "neo4j-transfers.csv", {
            join: {
                shape: "edges",
                keys: [
                    { file: "from", graph: "id" },
                    { file: "to", graph: "id" },
                ],
                aggregate: { from: "count", amount: "sum" },
                names: { "from (count)": "rows" },
            },
        });
        await p.session(async (s) => {
            await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
            await s.layout.settle();
            // hover-a-node, prepared last, on a node the cards leave shown
            s.selection.hover("ACC-0001");
        });
    },

    // every runnable step is a shared step, prepared above
    async walk() {},

    checks: {
        "the load is capped: at most the Limit's rows and the expand's 25": async (g) => {
            const { nodes, next } = await g.session((s) => ({
                // every loaded node: the cards hide some, which would hide an over-full load
                nodes: s.data.nodes({ scope: "graph" }).filter((n) => n.kind !== undefined).length,
                next: s.data.loads().find((load) => load.source === "neo4j")?.next ?? null,
            }));
            const limited = new Set(
                pathsFrom(BANK, "P-01", 2)
                    .slice(0, 25)
                    .flatMap((path) => path.filter((_, i) => i % 2 === 0)),
            );
            assert.ok(nodes <= limited.size + 25, `${nodes} nodes`);
            // a capped load keeps where the server's next page starts (Load more)
            assert.notEqual(next, null, "the load is marked as having more on the server");
        },
        "the Hovered layer paints one node": async (g) => {
            const { painted, hovered, shown } = await g.session((s) => ({
                painted: s.styles.counts(s.styles.list().find((l) => l.name === "Hovered").id).matched,
                hovered: s.selection.hovered,
                shown: [...s.visibility.nodes].map(String).includes("ACC-0001"),
            }));
            assert.ok(shown, "ACC-0001 is shown");
            assert.equal(String(hovered), "ACC-0001");
            assert.equal(painted, 1);
        },
        "the PageRank run records what was showing when it ran": async (g) => {
            const r = await g.session((s) => {
                const run = s.runs.list().find((x) => x.algorithm === "pagerank");
                return { status: run?.status, scope: run?.record.scope };
            });
            assert.equal(r.status, "succeeded");
            assert.ok(r.scope !== undefined && r.scope !== null, JSON.stringify(r));
        },
        "each transfers pair's edge counts its rows": async (g) => {
            const flows = await g.session((s) => {
                const key = s.data.sources().find((x) => x.name === "neo4j-transfers.csv").key;
                // every joined edge, shown or not: the Mid amounts card may hide a pair's sum
                return s.data
                    .edges({ scope: "graph" })
                    .filter((e) => s.data.sourcesOf(e.id, { kind: "edge" }).includes(key))
                    .map((e) => [`${e.source}>${e.target}`, e.rows]);
            });
            assert.equal(flows.length, Object.keys(PAIRS).length);
            for (const [pair, rows] of flows) assert.equal(rows, PAIRS[pair], pair);
        },
        "the saved scene holds the cards, the time window and the styles": async (g) => {
            const { saved, current } = await g.session(async (s) => ({
                saved: (await s.project.save({ format: 1 })).text,
                current: s.time.current,
            }));
            for (const word of ['"Mid amounts"', "data.amount", "PageRank"])
                assert.ok(saved.includes(word), `the saved scene holds ${word}`);
            // the window, as stepped one month on from January to June 2024
            const found = windowsIn(JSON.parse(saved));
            const windows = found.map((w) => [w.from, w.to]);
            assert.ok(current !== null, "a time window is set");
            // the scene's own window is its session member's visibility.window; the PageRank run's
            // record keeps the window in force when it ran too (graphty-element RunScopeRecord's
            // live.window), and PageRank ran after the step, so every window found is the same one
            const member = JSON.parse(saved).members?.find((m) => m.kind === "graphty-session");
            const scene = member?.visibility?.window;
            assert.ok(scene, `the saved scene holds a window of its own: ${JSON.stringify(member?.visibility)}`);
            assert.deepEqual([scene.from, scene.to], [current.from, current.to]);
            for (const w of windows) assert.deepEqual(w, [current.from, current.to], JSON.stringify(windows));
        },
    },

    pending: [
        {
            step: 2,
            action: "Run a saved, parameterized search phrase",
            reason: "missing capability parameterized-saved-searches: no templates with typed inputs",
        },
        {
            step: 7,
            action: "Reveal relationships among nodes already shown",
            reason: "missing capability reveal-relationships: no command fetches only relationships among shown nodes",
        },
        {
            step: 20,
            action: "Send a deep link that opens the scene",
            reason: "missing capability deep-links: the app reads no such link",
        },
    ],
    knownBugs: [],
};
