/**
 * W437 Embedded Network View for a Herb-Ingredient-Target Database: a database's typed subgraph (a
 * herb, its ingredients and their targets, with known and predicted links) drawn in rings around
 * the herb, predicted links dashed and width by confidence, then one ingredient expanded from the
 * database server without moving what was drawn. Every runnable step of the subgraph is a shared
 * step, so the test is the prepared state and the deliverable check.
 *
 * No database runs: fixtures/mock-neo4j.mjs answers the Neo4j Query API in the prepare
 * (page.route), and the load and the expansion are the calls the server form and the node's
 * Expand... make.
 *
 * Differences from the plan, from the source: a dashed edge is the style channel "edge.style" with
 * the value "dash" (graphty-element has no "edge.pattern"); the load-progress step opens another
 * file, which a workflow test cannot do in a second page (below).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W437.
 */
import assert from "node:assert/strict";

import { serveNeo4j } from "../fixtures/mock-neo4j.mjs";
import { selectNodes } from "../prepare-analysis.mjs";
import { applyLayout, bindStyle, look, rises, styleLayer } from "../prepare-data.mjs";

const ENDPOINT = "https://herbs.example:7473";
const QUERY = 'MATCH (i {id: "I3"}) RETURN i';
const SERVER = {
    nodes: [
        { id: "I3", labels: ["Ingredient"], properties: { name: "Ingredient 3", type: "ingredient" } },
        ...["G11", "G12", "G13"].map((id) => ({
            id,
            labels: ["Target"],
            properties: { name: `Target ${id.slice(1)}`, type: "target" },
        })),
    ],
    relationships: ["G11", "G12", "G13"].map((to, i) => ({
        id: `r${i + 1}`,
        type: "TARGETS",
        from: "I3",
        to,
        properties: { status: "predicted", confidence: 0.5 },
    })),
};

/** Every node's position just before the expansion, read in the prepare. */
const before = { positions: {} };

export default {
    id: "W437",
    name: "Embedded Network View for a Herb-Ingredient-Target Database",
    data: "fixtures/w437-subgraph.json (17 nodes, 22 edges), then 3 more targets of I3 from a stand-in Neo4j server",

    async prepare(p) {
        await serveNeo4j(p.page, { endpoint: ENDPOINT, graph: SERVER, queries: { [QUERY]: () => [["I3"]] } });
        await p.openFile("w437-subgraph.json");
        await bindStyle(p, "edge.width", "confidence");
        await styleLayer(p, {
            name: "Predicted",
            target: "edge",
            selector: { match: "rule", where: { kind: "categories", attribute: "data.status", values: ["predicted"] } },
            set: { "edge.style": "dash" },
        });
        await bindStyle(p, "node.color", "type");
        await selectNodes(p, ["H1"]);
        await applyLayout(p, "radial", { options: { root: "H1" } });
        await bindStyle(p, "node.tooltip", "name");
        // load-from-a-network-source, merged into the subgraph, so I3 is a node the server knows
        await p.session(
            async (s, a) => {
                await s.data.import(
                    { source: "neo4j", config: { query: a.query, database: "neo4j" }, name: "Neo4j herbs.example" },
                    { mode: "merge", endpoint: a.endpoint },
                );
            },
            { query: QUERY, endpoint: ENDPOINT },
        );
        before.positions = await p.session((s) =>
            Object.fromEntries(
                s.data.nodes().map((n) => {
                    const at = s.positions.get(n.id);
                    return [String(n.id), [at.x, at.y, at.z ?? 0]];
                }),
            ),
        );
        await p.session((s) => s.data.expand(["I3"], { depth: 1, direction: "both", limit: 10 }));
        await p.session(async (s) => {
            const card = await s.visibility.addCondition({
                effect: "keep",
                name: "Entity types",
                // the server's relationships carry a type of their own (TARGETS), so the leaf names its
                // reading: a keep leaf with none reads "ends", which keeps only nodes at the end of an
                // edge whose type passes, and no edge's type is herb or ingredient
                rule: { kind: "categories", attribute: "data.type", values: ["herb", "ingredient"], nodes: "all" },
            });
            await s.visibility.updateCondition(card.id, { on: false });
        });
    },

    async walk() {},

    checks: {
        "H1 is the center and the six ingredients sit on the first ring": async (g) => {
            const d = await g.session((s) => {
                const h = s.positions.get("H1");
                const dist = (id) => {
                    const a = s.positions.get(id);
                    return Math.hypot(a.x - h.x, a.y - h.y, (a.z ?? 0) - (h.z ?? 0));
                };
                return {
                    ingredients: ["I1", "I2", "I3", "I4", "I5", "I6"].map((id) => dist(id)),
                    targets: Array.from({ length: 10 }, (_, i) => dist(`G${i + 1}`)),
                };
            });
            const ring = d.ingredients[0];
            assert.ok(ring > 0);
            for (const r of d.ingredients) assert.ok(Math.abs(r - ring) < ring * 0.01, JSON.stringify(d.ingredients));
            for (const r of d.targets) assert.ok(r > ring * 1.01, JSON.stringify(d));
        },
        "exactly the 8 predicted edges of the subgraph are dashed": async (g) => {
            const styles = await look(g, "edge", "edge.style");
            const edges = await g.session((s) =>
                s.data.edges().map((e) => ({ id: e.id, status: e.status, server: !!e.type })),
            );
            const dashed = edges.filter((e) => styles[e.id] === "dash");
            const predicted = edges.filter((e) => e.status === "predicted");
            assert.deepEqual(dashed.map((e) => e.id).sort(), predicted.map((e) => e.id).sort());
            assert.equal(predicted.filter((e) => !e.server).length, 8);
        },
        "edge width grows with confidence": async (g) => {
            const widths = await look(g, "edge", "edge.width");
            const edges = await g.session((s) => s.data.edges().map((e) => ({ id: e.id, confidence: e.confidence })));
            rises(edges, widths, (e) => e.confidence, "edge width by confidence");
        },
        "the expansion added the 3 targets and moved no node drawn before it": async (g) => {
            const now = await g.session((s) =>
                Object.fromEntries(
                    s.data.nodes().map((n) => {
                        const at = s.positions.get(n.id);
                        return [String(n.id), [at.x, at.y, at.z ?? 0]];
                    }),
                ),
            );
            for (const id of ["G11", "G12", "G13"]) assert.ok(now[id], `${id} is a node`);
            assert.ok(Object.keys(before.positions).length >= 17);
            for (const [id, was] of Object.entries(before.positions))
                for (let i = 0; i < 3; i++) assert.ok(Math.abs(now[id][i] - was[i]) < 1e-3, `${id} moved`);
        },
        "turning 'Entity types' on hides every target": async (g) => {
            const shown = await g.session(async (s) => {
                const card = s.visibility.conditions.find((c) => c.name === "Entity types");
                await s.visibility.updateCondition(card.id, { on: true });
                const types = s.data.nodes({ scope: "visible" }).map((n) => n.type);
                await s.visibility.updateCondition(card.id, { on: false });
                return types;
            });
            assert.ok(shown.length === 7 && !shown.includes("target"), JSON.stringify(shown));
        },
    },

    pending: [
        {
            step: 1,
            action: "Open a large file and watch the load progress",
            reason: "a runner limit, not a plan gap: the plan walks this step in its own short test from the start page, and the runner gives a workflow test one case with one base open (tracked as bug workflow-test-has-one-case, #11728); nothing else proves the load progress yet, since open-a-sample's Large case is itself pending (offline)",
        },
        {
            step: 2,
            action: "Follow a link from a node to its record page on the database site",
            reason: "provenance-tracking (missing): no per-node link-out configured for a host site",
        },
        {
            step: 3,
            action: "Embed the typed subgraph on a page in about 15 lines",
            reason: "embeddable-query-viewer (element-only): a developer task on graphty-element, outside the app; the app has no embed code",
        },
    ],
    knownBugs: [
        {
            check: "the expansion added the 3 targets and moved no node drawn before it",
            bug: 11499,
        },
    ],
};
