/**
 * W308 Time-Respecting Path Checks: the plain routes from p01 to p08 in a timed event network, the
 * nearest the app comes to a time-respecting path. Prepared: the actor and event tables loaded with
 * their roles, the events' time declared, p01 and p08 selected, the shortest path following edges
 * out, and every route of at most two hops. Every runnable step is a shared step, so the test is the
 * prepared state and the deliverable check; a waiting limit between hops, a path that respects event
 * order and validity windows are missing in the app.
 *
 * Data: fixtures/events.csv (64 timed events between p01..p08) and fixtures/event-actors.csv (the
 * plan's actors.csv: that name holds another table in fixtures/). p01 links out to p02..p05, and p04
 * and p05 link out to p08.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W308.
 */
import assert from "node:assert/strict";

import { loadTables, simpleRoutes, csvRows } from "../prepare-data.mjs";

const EDGES = csvRows("events.csv").map((e) => [e.source, e.target]);

export default {
    id: "W308",
    name: "Time-Respecting Path Checks",
    data: "fixtures/event-actors.csv (8 actors) and fixtures/events.csv (64 timed events), directed",

    async prepare(p) {
        await loadTables(p, {
            nodes: "event-actors.csv",
            edges: "events.csv",
            roles: {
                nodes: { key: "id", label: "name" },
                edges: { source: "source", target: "target", time: "time", weight: "amount" },
            },
            directed: true,
        });
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [8, 64]);
        await p.session(async (s) => {
            await s.time.setField({ edges: { start: "data.time" } }, { asDates: true });
            await s.selection.apply({ nodes: ["p01", "p08"] }, "replace", { cause: "user" });
            await s.runs.start(
                "shortest-path",
                { source: "p01", target: "p08", direction: "out" },
                { style: { name: "Shortest path" } },
            );
            await s.selection.apply({ nodes: ["p01", "p08"] }, "replace");
            await s.runs.start(
                "all-paths",
                { source: "p01", target: "p08", maxLength: 2, direction: "out" },
                { style: { name: "Every route" } },
            );
        });
    },

    async walk() {},

    checks: {
        "the shortest path is p01, then p04 or p05, then p08 (2 hops), each edge with its time": async (g) => {
            const path = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
                const result = s.results.get(run.id);
                const nodes = s.data
                    .nodes()
                    .filter((n) => result.node(n.id)?.onPath === true)
                    .sort((a, b) => result.node(a.id).order - result.node(b.id).order)
                    .map((n) => String(n.id));
                const times = s.data
                    .edges()
                    .filter((e) => result.edge?.(e.id)?.onPath === true)
                    .map((e) => e.time);
                return { nodes, times };
            });
            assert.equal(path.nodes.length, 3);
            assert.equal(path.nodes[0], "p01");
            assert.ok(["p04", "p05"].includes(path.nodes[1]), JSON.stringify(path));
            assert.equal(path.nodes[2], "p08");
            assert.ok(
                path.times.length >= 2 && path.times.every((t) => typeof t === "string" && t.length > 0),
                JSON.stringify(path),
            );
        },
        "the selection holds p01 and p08": async (g) =>
            assert.deepEqual(await g.session((s) => s.selection.nodes.map(String).sort()), ["p01", "p08"]),
        "every route of at most 2 hops is p01>p04>p08 and p01>p05>p08, and the shortest path is one of them": async (
            g,
        ) => {
            const facts = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "all-paths");
                return s.results
                    .get(run.id)
                    .graph.paths.map((p) => p.nodes.map(String).join(" "))
                    .sort();
            });
            assert.deepEqual(facts, ["p01 p04 p08", "p01 p05 p08"]);
            assert.deepEqual(facts, simpleRoutes(EDGES, "p01", "p08", 2, true));
        },
    },

    pending: [
        {
            step: 4,
            action: "Set a maximum waiting time between hops",
            reason: "time-respecting-paths (partial): the Path form hides timeOrder and has no waiting limit; only the AI Assistant reaches time order",
        },
        {
            step: 5,
            action: "Search for a path that respects event order",
            reason: "pending shared step find-a-time-respecting-path: graphty-element's path takes a time order (timeOrder, graphty-element/src/catalog/algorithms.ts) but the Path form hides it; only the AI Assistant reaches it",
        },
        {
            step: 9,
            action: "Check transmission validity windows (onset and exposure)",
            reason: "temporal-validity-checks (missing): no validity check against exposure windows",
        },
    ],
    knownBugs: [],
};
