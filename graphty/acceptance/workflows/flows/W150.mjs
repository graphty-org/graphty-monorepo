/**
 * W150 Building a Database-Backed Graph View into an Application: a developer gets a click-to-expand
 * view of a graph database with no code of their own: the query's answer drawn with colors by kind
 * and widths by amount, and a double-click on a node fetching its neighbors. The walk double-clicks
 * a node on the canvas. A hub threshold that stops a hub from expanding everything is pending.
 *
 * No database runs: fixtures/mock-neo4j.mjs answers the Neo4j Query API from
 * fixtures/mock-neo4j-bank.json in the prepare (page.route), and the load is the call the server
 * form's Load makes, with "Expand on double-click" ticked. The base open is "Open a file" with a
 * small studio file (the app opens network data only into a project); the network load replaces it.
 *
 * The plan double-clicks ACC-0002, but every neighbor of ACC-0002 is within the query's 2 hops of
 * Dana Reyes and so already drawn: its expand adds nothing. The test double-clicks ACC-0101, a node
 * at the answer's edge whose owner the query did not reach. The walk cannot read the element, so
 * ACC-0101's place on the screen is read at the end of the prepare.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W150.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { pathsFrom, serveNeo4j } from "../fixtures/mock-neo4j.mjs";
import { bind, fileOf, loadNeo4j, screenPoint } from "../fixtures/prepared-state.mjs";

const ENDPOINT = "https://bank.example:7473";
const QUERY = 'MATCH (p:Person {name: "Dana Reyes"})-[r*1..2]-(m) RETURN p, r, m';
const BANK = JSON.parse(readFileSync(fileOf("mock-neo4j-bank.json"), "utf8"));
const NODE = "ACC-0101";
const DRAWN = new Set(pathsFrom(BANK, "P-01", 2).flatMap((path) => path.filter((_, i) => i % 2 === 0)));
const NEW = [
    ...new Set(
        BANK.relationships
            .filter((r) => r.from === NODE || r.to === NODE)
            .map((r) => (r.from === NODE ? r.to : r.from))
            .filter((id) => !DRAWN.has(id)),
    ),
];
/** Where NODE is drawn on the page, read at the end of the prepare. */
let nodeAt = null;

export default {
    id: "W150",
    name: "Building a Database-Backed Graph View into an Application",
    data: "Stand-in Neo4j server (fixtures/mock-neo4j-bank.json): Dana Reyes's 2-hop neighborhood, 40 nodes",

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
            limit: 1000,
            expand: { depth: 1, direction: "both", limit: 25 },
        });
        assert.equal(await p.session((s) => s.data.nodes().length), 40, "the query's answer is 40 nodes");
        await bind(p, { channel: "node.color", column: "kind" });
        await bind(p, { channel: "edge.width", column: "amount" });
        await p.session(async (s) => {
            await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
            await s.layout.settle();
        });
        nodeAt = await screenPoint(p, NODE);
    },

    async walk(u) {
        await u.step("2. Expand a node by double-clicking it", async () => {
            await u.page.mouse.dblclick(nodeAt.x, nodeAt.y);
        });
    },

    checks: {
        "the double-click added the node's neighbors the view did not hold": async (g) => {
            const ids = await g.session((s) => s.data.nodes().map((n) => String(n.id)));
            assert.ok(NEW.length > 0 && NEW.length <= 25, `the server holds ${NEW.length} more`);
            assert.equal(ids.length, 40 + NEW.length);
            for (const id of NEW) assert.ok(ids.includes(id), `${id} was added`);
        },
        "the new nodes are drawn near the node expanded": async (g) => {
            const { near, median } = await g.session(
                (s, a) => {
                    const at = s.positions.get(a.node);
                    const d = (id) => {
                        const q = s.positions.get(id);
                        return Math.hypot(q.x - at.x, q.y - at.y, q.z - at.z);
                    };
                    const all = s.data
                        .nodes()
                        .map((n) => d(n.id))
                        .sort((x, y) => x - y);
                    return { near: a.added.map((id) => d(id)), median: all[Math.floor(all.length / 2)] };
                },
                { node: NODE, added: NEW },
            );
            for (const d of near) assert.ok(d < median, `${d} is nearer than the median ${median}`);
        },
        "the new nodes take the kind colors": async (g) => {
            const wrong = await g.session((s, added) => {
                const color = (id) => JSON.stringify(s.styles.explain({ node: id }).merged["node.color"]);
                // one node of each kind the query drew, to compare with
                const seen = {};
                for (const n of s.data.nodes()) if (!added.includes(String(n.id))) seen[n.kind] ??= color(n.id);
                return added
                    .filter((id) => color(id) !== seen[s.data.node(id).kind])
                    .map((id) => `${id} (${s.data.node(id).kind}): ${color(id)} for ${seen[s.data.node(id).kind]}`);
            }, NEW);
            assert.deepEqual(wrong, []);
        },
        "the new edges take the amount widths: width never shrinks as the amount grows": async (g) => {
            const rows = await g.session(
                (s, node) =>
                    s.data
                        .edges()
                        .filter((e) => typeof e.amount === "number" || (e.amount !== undefined && e.amount !== ""))
                        .map((e) => ({
                            id: String(e.id),
                            added: String(e.source) === node || String(e.target) === node,
                            amount: Number(e.amount),
                            width: s.styles.explain({ edge: e.id }).merged["edge.width"],
                        })),
                NODE,
            );
            assert.ok(
                rows.some((r) => r.added),
                "the expand drew edges that carry an amount",
            );
            for (const r of rows) assert.ok(Number.isFinite(r.width), JSON.stringify(r));
            rows.sort((a, b) => a.amount - b.amount);
            for (let i = 1; i < rows.length; i++)
                assert.ok(
                    rows[i].width >= rows[i - 1].width,
                    `${JSON.stringify(rows[i - 1])} then ${JSON.stringify(rows[i])}`,
                );
        },
        "the new nodes' records carry every property the server returned": async (g) => {
            const records = await g.session((s, added) => added.map((id) => s.data.node(id)), NEW);
            for (const record of records) {
                const served = BANK.nodes.find((n) => n.id === String(record.id)).properties;
                for (const [key, value] of Object.entries(served))
                    assert.equal(String(record[key]), String(value), `${record.id}.${key}`);
            }
        },
    },

    pending: [
        {
            step: 3,
            action: "Keep a hub from expanding everything",
            reason: "missing capability supernode-safeguards: no hub threshold",
        },
    ],
    knownBugs: [],
};
