/**
 * W143 Search, Expand and Investigate with Supernode Safeguards: an investigator expands a hub
 * account only part of the way, hides the hubs, keeps a time window, lists every route between two
 * of the person's accounts, sums the transfer rows per pair and saves the investigation with a note
 * and a camera. Every runnable step is shared, so the walk is empty and the checks read the
 * investigation. The hub threshold question and templates with typed inputs are pending.
 *
 * No database runs: fixtures/mock-neo4j.mjs answers the Neo4j Query API from
 * fixtures/mock-neo4j-bank.json in the prepare (page.route), and the load is the call the server
 * form's Load makes. The base open is "Open a file" with a small studio file (the app opens network
 * data only into a project); the network load replaces it. The runner opens the app without the
 * source-steps experiment, so the transfers table is joined as the join screen joins it. The plan's
 * deliverable reopens the saved investigation in a fresh page; a test has one base open, so the
 * checks read the saved project's text for what the reopened investigation would hold.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W143.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { pathsFrom, serveNeo4j } from "../fixtures/mock-neo4j.mjs";
import { addFile, bind, fileOf, loadNeo4j, run } from "../fixtures/prepared-state.mjs";

const ENDPOINT = "https://bank.example:7473";
const QUERY = 'MATCH (p:Person {name: "Dana Reyes"})-[r*1..2]-(m) RETURN p, r, m';
const BANK = JSON.parse(readFileSync(fileOf("mock-neo4j-bank.json"), "utf8"));
/**
 * The project's own time window in a saved project: the `graphty-session` member's
 * `visibility.window`. A run's saved scope also records the window it ran under, so that copy is
 * left out.
 * @param value the parsed project, or a part of it
 * @returns the session members' windows found
 */
function windowsIn(value) {
    if (value === null || typeof value !== "object") return [];
    if (value.kind === "graphty-session") return value.visibility?.window ? [value.visibility.window] : [];
    return Object.values(value).flatMap((part) => windowsIn(part));
}

/** Each pair's summed amount in neo4j-transfers.csv. */
const SUMS = (() => {
    const out = {};
    for (const line of readFileSync(fileOf("neo4j-transfers.csv"), "utf8").trim().split("\n").slice(1)) {
        const [from, to, amount] = line.split(",");
        out[`${from}>${to}`] = (out[`${from}>${to}`] ?? 0) + Number(amount);
    }
    return out;
})();

export default {
    id: "W143",
    name: "Search, Expand and Investigate with Supernode Safeguards",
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
            limit: 100,
            expand: { depth: 1, direction: "both", limit: 25 },
        });
        await p.session(async (s) => {
            await s.selection.apply({ nodes: ["P-01"] }, "replace", { cause: "user" });
            // expand-a-node-from-a-network-source: part of the hub's transfers
            await s.data.expand(["ACC-HUB"], {
                depth: 1,
                direction: "out",
                relationshipTypes: ["TRANSFERRED"],
                limit: 50,
            });
        });
        await run(p, "degree", "Degree");
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "keep",
                name: "Accounts, no hubs",
                rule: {
                    kind: "all",
                    of: [
                        { kind: "categories", attribute: "data.kind", values: ["Account"] },
                        { kind: "degree", max: 20 },
                    ],
                },
            });
            await s.time.setField({ edges: { start: "date" } }, { asDates: true });
            await s.time.window({ from: s.time.parse("2024-01-01"), to: s.time.parse("2024-09-30") });
            await s.selection.apply({ nodes: ["ACC-0001", "ACC-0002"] }, "replace", { cause: "user" });
        });
        await run(p, "all-paths", "Every route", { source: "ACC-0001", target: "ACC-0002", maxLength: 4 });
        await addFile(p, "neo4j-transfers.csv", {
            join: {
                shape: "edges",
                keys: [
                    { file: "from", graph: "id" },
                    { file: "to", graph: "id" },
                ],
                aggregate: { amount: "sum" },
            },
        });
        await bind(p, { channel: "node.color", column: "kind" });
        await bind(p, { channel: "node.size", run: "degree", field: "value" });
        await p.session(async (s) => {
            await s.notes.add({
                text: "Ring around Dana Reyes: ACC-0001 and ACC-0002 cycle funds",
                tags: ["ring"],
                targets: [{ node: "P-01" }],
            });
            await s.views.save([{ name: "Ring" }]);
        });
    },

    // every runnable step is a shared step, prepared above
    async walk() {},

    checks: {
        "the hub expand added at most 50 of its 520 neighbors": async (g) => {
            // every loaded edge: the Accounts, no hubs card hides the hub and its edges
            const drawn = await g.session(
                (s) =>
                    s.data
                        .edges({ scope: "graph" })
                        .filter((e) => String(e.source) === "ACC-HUB" || String(e.target) === "ACC-HUB").length,
            );
            const before = BANK.relationships.filter(
                (r) =>
                    (r.from === "ACC-HUB" || r.to === "ACC-HUB") &&
                    pathsFrom(BANK, "P-01", 2).some((path) => path.includes(r.id)),
            ).length;
            assert.ok(drawn - before <= 50 && drawn > before, `${drawn - before} of the hub's relationships added`);
        },
        "Every route lists every simple route of 4 or fewer between ACC-0001 and ACC-0002": async (g) => {
            const r = await g.session((s) => {
                const run = s.runs.list().find((x) => x.algorithm === "all-paths");
                const result = s.results.get(run.id);
                // the graph the run read: the shown nodes and edges, less the transfers table's
                // edges, which were joined after the run
                const transfers = s.data.sources().find((x) => x.name === "neo4j-transfers.csv")?.key;
                const shown = new Set([...s.visibility.nodes].map(String));
                const next = new Map();
                for (const e of s.data.edges()) {
                    const [a, b] = [String(e.source), String(e.target)];
                    if (!s.visibility.isVisible(e.id) || !shown.has(a) || !shown.has(b)) continue;
                    const from = s.data.sourcesOf(e.id, { kind: "edge" });
                    if (from.length === 1 && from[0] === transfers) continue;
                    for (const [x, y] of [
                        [a, b],
                        [b, a],
                    ])
                        next.set(x, new Set([...(next.get(x) ?? []), y]));
                }
                // every simple route of 4 edges or fewer, either way along an edge (direction "all")
                const routes = [];
                const walk = (path) => {
                    const at = path.at(-1);
                    if (at === "ACC-0002") return void routes.push(path.join(" "));
                    if (path.length > 4) return;
                    for (const y of next.get(at) ?? []) if (!path.includes(y)) walk([...path, y]);
                };
                walk(["ACC-0001"]);
                return {
                    ends: ["ACC-0001", "ACC-0002"].filter((id) => shown.has(id)).length,
                    edges: [...next.values()].reduce((n, ys) => n + ys.size, 0) / 2,
                    status: run.status,
                    complete: result?.graph.complete,
                    listed: (result?.graph.paths ?? []).map((row) => (row.nodes ?? row).map(String).join(" ")),
                    routes,
                };
            });
            assert.equal(r.status, "succeeded");
            assert.equal(r.complete, true, "every route was listed");
            // The read graph is real (both accounts shown, transfers among the shown accounts), so an
            // empty list is a true answer and not a broken read. In mock-neo4j-bank.json ACC-0001's only
            // transfer goes to ACC-HUB, which "Accounts, no hubs" hides, so the run finds no route: the
            // ring between the two accounts is in neo4j-transfers.csv, joined after the run.
            assert.equal(r.ends, 2, "both accounts are shown");
            assert.ok(r.edges > 0, "the shown accounts have transfers between them");
            assert.deepEqual([...new Set(r.listed)].sort(), r.routes.sort());
        },
        "each transfers pair's summed amount equals its rows' sum": async (g) => {
            const flows = await g.session((s) => {
                const key = s.data.sources().find((x) => x.name === "neo4j-transfers.csv").key;
                // every joined edge, shown or not: the card hides the edges of a hidden account
                return s.data
                    .edges({ scope: "graph" })
                    .filter((e) => s.data.sourcesOf(e.id, { kind: "edge" }).includes(key))
                    .map((e) => [`${e.source}>${e.target}`, Number(e.amount)]);
            });
            assert.equal(flows.length, Object.keys(SUMS).length);
            for (const [pair, sum] of flows) assert.equal(sum, SUMS[pair], pair);
        },
        "the saved investigation keeps the note, the card, the window, the Ring camera and the runs": async (g) => {
            const r = await g.session(async (s) => ({
                text: (await s.project.save({ format: 1 })).text,
                notes: s.notes.list().map((n) => n.tags ?? []),
                ring: s.views.has("Ring"),
                current: s.time.current,
                expected: [s.time.parse("2024-01-01"), s.time.parse("2024-09-30")],
            }));
            assert.ok(r.notes.some((tags) => tags.includes("ring")));
            assert.ok(r.ring);
            for (const word of ['"Accounts, no hubs"', '"Ring"', "Ring around Dana Reyes", "all-paths", "degree"])
                assert.ok(r.text.includes(word), `the saved investigation holds ${word}`);
            // the window the reopened investigation would keep: January to September 2024
            const saved = windowsIn(JSON.parse(r.text)).map((w) => [w.from, w.to]);
            assert.deepEqual(saved, [[r.current?.from, r.current?.to]], JSON.stringify(saved));
            assert.deepEqual([r.current?.from, r.current?.to], r.expected);
        },
        "ACC-HUB's Expand... names the neighbors still on the server": async (g) => {
            // The node menu's Expand... reads "Expand... (+N on the server)" from this count
            // (graphty/src/workspace/server/commands.ts, node.expand): 520 less the ones drawn.
            const r = await g.session((s) => {
                const drawn = new Set();
                // every loaded edge: the card hides the hub and its edges
                for (const e of s.data.edges({ scope: "graph" })) {
                    if (String(e.source) === "ACC-HUB") drawn.add(String(e.target));
                    if (String(e.target) === "ACC-HUB") drawn.add(String(e.source));
                }
                return { hidden: s.data.nodeSource("ACC-HUB")?.hiddenNeighbors, drawn: drawn.size };
            });
            assert.equal(r.hidden, 520 - r.drawn, JSON.stringify(r));
        },
    },

    pending: [
        {
            step: 5,
            action: "Ask before expanding a node above a hub threshold",
            reason: "missing capability supernode-safeguards: no hub threshold; double-click expand is not stopped for hubs",
        },
        {
            step: 6,
            action: "Run a template with typed inputs",
            reason: "missing capability parameterized-saved-searches: no templates",
        },
    ],
    knownBugs: [],
};
