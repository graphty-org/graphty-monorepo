/**
 * W282 Building a Live Service Map: a service map loaded from a telemetry REST API, laid out as a call
 * tree from the entry service, edges widthed by call rate and colored by errors with a flowing edge
 * shader, a tooltip with each service's success and error share, and in-degree ranking the busiest
 * service. The reader refreshes from telemetry: the two changed calls take their new rate and errors
 * while every service keeps its place. Drawing success and error as a ring and refreshing on a timer
 * are pending.
 *
 * No telemetry server runs: page.route() in the prepare answers the REST source's requests at
 * https://telemetry.example.org with a canned service map (6 services, 8 calls), and after the
 * prepare with a second answer in which svc-a -> svc-b and svc-d -> svc-f changed. The source is
 * graphty-element's generic "rest" source with a mapping for that answer. The base open is "Open a
 * file" with a small studio file (the app opens network data only into a project); the network load
 * replaces it.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W282.
 */
import assert from "node:assert/strict";

import { bind, run } from "../fixtures/prepared-state.mjs";
import { place } from "../steps.mjs";

const ENDPOINT = "https://telemetry.example.org";
const MAPPING = {
    version: 1,
    endpoint: ENDPOINT,
    load: "map",
    directed: true,
    requests: { map: { path: "/service-map", records: ".", entity: "map" } },
    entities: {
        map: {
            id: "name",
            node: false,
            edges: [
                {
                    each: "calls[]",
                    from: "from",
                    to: "to",
                    type: "calls",
                    entity: "service",
                    fields: { rate: "rate", errors: "errors" },
                },
            ],
            embedded: [{ at: "services[]", entity: "service" }],
        },
        service: {
            id: "id",
            fields: { success_share: "success_share", error_share: "error_share", inbound: "inbound" },
        },
    },
};
const SERVICES = ["a", "b", "c", "d", "e", "f"].map((x) => `svc-${x}`);
// from, to, rate, errors; svc-d has the most inbound calls (3)
const CALLS = [
    ["svc-a", "svc-b", 120, 1],
    ["svc-a", "svc-c", 80, 0],
    ["svc-b", "svc-d", 60, 2],
    ["svc-c", "svc-d", 40, 0],
    ["svc-c", "svc-e", 30, 5],
    ["svc-d", "svc-f", 50, 1],
    ["svc-e", "svc-d", 20, 0],
    ["svc-b", "svc-e", 25, 3],
];
const CHANGED = { "svc-a>svc-b": [300, 9], "svc-d>svc-f": [5, 20] };

/**
 * The telemetry API's answer.
 * @param refreshed whether the second answer is given
 * @returns the body
 */
function telemetry(refreshed) {
    const inbound = (id) => CALLS.filter(([, to]) => to === id).length;
    return {
        name: "service map",
        services: SERVICES.map((id, i) => ({
            id,
            success_share: 1 - i / 20,
            error_share: i / 20,
            inbound: inbound(id),
        })),
        calls: CALLS.map(([from, to, rate, errors]) => {
            const [r, e] = (refreshed && CHANGED[`${from}>${to}`]) || [rate, errors];
            return { from, to, rate: r, errors: e };
        }),
    };
}

// read by the checks (Node side)
const before = { positions: {}, widths: {}, colors: {} };
let refreshed = false;

export default {
    id: "W282",
    name: "Building a Live Service Map",
    data: "Stand-in REST telemetry API (page.route): 6 services, 8 calls, and a second answer after Refresh",

    async prepare(p) {
        refreshed = false;
        await p.page.route(`${ENDPOINT}/**`, (route) =>
            route.fulfill({
                status: 200,
                headers: { "access-control-allow-origin": "*", "content-type": "application/json" },
                body: JSON.stringify(telemetry(refreshed)),
            }),
        );
        await p.openFile("neighbors.csv");
        // load-from-a-network-source: the call the server form's Load makes (graphty/src/workspace/server/ServerForm.tsx)
        await p.session(
            (s, mapping) =>
                s.data.import(
                    { source: "rest", config: { mapping }, name: "REST API telemetry.example.org" },
                    { mode: "replace" },
                ),
            MAPPING,
        );
        // apply-a-layout: the call tree from the entry service (the bfs engine takes a start and no seed)
        await p.session(async (s) => {
            await s.layout.set("hierarchical", { options: { start: "svc-a" } });
            await s.layout.settle();
        });
        await bind(p, { channel: "edge.width", column: "rate" });
        await bind(p, { channel: "edge.color", column: "errors" });
        await p.session(async (s) => {
            // add-a-shader: a flow shader (fiber-packets: packets running along each edge) on the Everything edge layer
            // a catalog shader, added to the project as the Style tab's gallery does (graphty/src/workspace/style/shaderSlots.ts)
            const entry = s.catalog
                .shaders()
                .find((d) => d.target === "edge" && /packets/i.test(`${d.id} ${d.plainName}`));
            if (entry === undefined)
                throw new Error(
                    `no fiber-packets edge shader in ${JSON.stringify(s.catalog.shaders().map((d) => [d.id, d.target]))}`,
                );
            const shader = { id: await s.shaders.fromCatalog(entry.id) };
            const edges = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
            await s.styles.update(
                edges.id,
                { set: { ...edges.set, "edge.shaders": [{ shader: shader.id }] } },
                { keepEmpty: true },
            );
            // add-a-tooltip: success and error share on the Everything node layer
            const nodes = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            // a text template: one line per value (graphty-element/src/session/styles/labelTemplate.ts)
            const path = (name) => `data.${name}`;
            await s.styles.update(nodes.id, {
                encode: {
                    ...nodes.encode,
                    "node.tooltip": {
                        template: [`success {${path("success_share")}}`, `errors {${path("error_share")}}`],
                    },
                },
            });
        });
        await run(p, "degree", "Degree", { direction: "in" });
        // the call tree is deterministic, so a refresh that re-ran it would put every service back where
        // it was: svc-f is moved off its layout spot (not pinned) so a re-layout would move it again
        await p.session(async (s) => {
            const at = s.positions.get("svc-f");
            await s.positions.set([{ id: "svc-f", x: at.x + 7, y: at.y - 5, z: at.z ?? 0 }]);
        });
        Object.assign(
            before,
            await p.session((s) => ({
                positions: Object.fromEntries(s.data.nodes().map((n) => [n.id, s.positions.get(n.id)])),
                widths: Object.fromEntries(
                    s.data
                        .edges()
                        .map((e) => [`${e.source}>${e.target}`, s.styles.explain({ edge: e.id }).merged["edge.width"]]),
                ),
                colors: Object.fromEntries(
                    s.data
                        .edges()
                        .map((e) => [
                            `${e.source}>${e.target}`,
                            JSON.stringify(s.styles.explain({ edge: e.id }).merged["edge.color"]),
                        ]),
                ),
            })),
        );
        assert.deepEqual(Object.keys(before.positions).sort(), SERVICES, "the stand-in API's six services loaded");
        // from here on the API answers with the changed calls
        refreshed = true;
    },

    async walk(u) {
        await u.step("2. Refresh from telemetry and check positions are kept", async () => {
            await place(u, "Data");
            await u.page.getByRole("tab", { name: "Sources", exact: true }).click();
            // the source card's Refresh button (shown while the card is hovered), not an item of its menu
            const card = u.page.getByRole("list", { name: "Data sources" }).getByRole("listitem").first();
            await card.hover();
            await card.getByRole("button", { name: "Refresh", exact: true }).click();
        });
    },

    checks: {
        "the two changed calls carry the new rate and errors": async (g) => {
            const edges = await g.session((s) =>
                Object.fromEntries(s.data.edges().map((e) => [`${e.source}>${e.target}`, [e.rate, e.errors]])),
            );
            assert.equal(Object.keys(edges).length, 8);
            for (const [pair, now] of Object.entries(CHANGED)) assert.deepEqual(edges[pair], now, pair);
        },
        // the width binding's domain is settled against the rate column (no domain is written), so
        // svc-a>svc-b, already the busiest call at 120, stays at the widest width at 300: the widths
        // are read as a ranking of the new rates, not against the old pixel widths
        "the changed calls' widths follow the new rates: svc-a>svc-b widest, svc-d>svc-f thinnest": async (g) => {
            const rows = await g.session((s) =>
                s.data.edges().map((e) => ({
                    pair: `${e.source}>${e.target}`,
                    rate: e.rate,
                    width: s.styles.explain({ edge: e.id }).merged["edge.width"],
                })),
            );
            assert.equal(rows.length, 8);
            const widths = Object.fromEntries(rows.map((r) => [r.pair, r.width]));
            for (const r of rows) {
                if (r.pair === "svc-a>svc-b") continue;
                assert.ok(
                    widths["svc-a>svc-b"] > r.width,
                    `svc-a>svc-b (300) is wider than ${r.pair}: ${JSON.stringify(rows)}`,
                );
            }
            for (const r of rows) {
                if (r.pair === "svc-d>svc-f") continue;
                assert.ok(
                    widths["svc-d>svc-f"] < r.width,
                    `svc-d>svc-f (5) is thinner than ${r.pair}: ${JSON.stringify(rows)}`,
                );
            }
            assert.ok(widths["svc-d>svc-f"] < before.widths["svc-d>svc-f"], "svc-d>svc-f is thinner at the lower rate");
            const byRate = [...rows].sort((a, b) => a.rate - b.rate);
            for (let i = 1; i < byRate.length; i++)
                assert.ok(byRate[i].width >= byRate[i - 1].width, `widths follow the rates: ${JSON.stringify(byRate)}`);
        },
        "the changed calls' colors follow the new error counts": async (g) => {
            const colors = await g.session((s) =>
                Object.fromEntries(
                    s.data
                        .edges()
                        .map((e) => [
                            `${e.source}>${e.target}`,
                            JSON.stringify(s.styles.explain({ edge: e.id }).merged["edge.color"]),
                        ]),
                ),
            );
            for (const pair of Object.keys(CHANGED)) assert.notEqual(colors[pair], before.colors[pair], pair);
        },
        "every service keeps its place through the refresh": async (g) => {
            const now = await g.session((s) =>
                Object.fromEntries(s.data.nodes().map((n) => [n.id, s.positions.get(n.id)])),
            );
            assert.equal(Object.keys(now).length, 6);
            for (const [id, at] of Object.entries(before.positions))
                for (const axis of ["x", "y", "z"])
                    assert.ok(Math.abs((now[id]?.[axis] ?? 0) - (at?.[axis] ?? 0)) < 1e-6, `${id}.${axis} moved`);
        },
        "in-degree ranks svc-d first": async (g) => {
            const first = await g.session((s) => {
                const result = s.results.get(s.runs.list().find((r) => r.algorithm === "degree").id);
                return [...s.data.nodes()].sort((a, b) => result.node(b.id).value - result.node(a.id).value)[0].id;
            });
            assert.equal(first, "svc-d");
        },
    },

    pending: [
        {
            step: 1,
            action: "Draw each node's success and error fractions as a ring",
            reason: "shared step draw-node-pie-charts is pending (experiment file-styles and an open pull request)",
        },
        {
            step: 3,
            action: "Refresh automatically every N seconds",
            reason: "capability live-attribute-updates (missing part): no periodic refresh",
        },
    ],
    // #11626: a refresh lays the graph out again, so svc-f, moved off its spot, goes back. Fixed on
    // master (layoutBehavior.layout.holdDrawnNodes, turned on by the app) after this branch was cut:
    // the marker reports "passes now" once the branch takes master
    knownBugs: [{ check: "every service keeps its place through the refresh", bug: 11626 }],
};
