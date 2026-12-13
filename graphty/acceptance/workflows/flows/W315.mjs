/**
 * W315 Regulatory SAR Output from a Graph Investigation: an event network read as transfers between
 * accounts, narrowed to a suspicious period for a report. Prepared: the actor and event tables loaded
 * with their roles, an "Overview" camera, a "Suspicious period" card keeping 2024-03-03 and
 * 2024-03-04, p01..p04 selected, the shortest path from p01 to p08, Degree, Betweenness and a Risk
 * score adding the two. Every runnable step is a shared step, so the test is the prepared state and
 * the deliverable check; marking the deliverable with handling caveats is missing in the app.
 *
 * Data: fixtures/events.csv (64 timed events between p01..p08, 8 a day from 2024-03-01) and
 * fixtures/event-actors.csv (the plan's actors.csv: that name holds another table in fixtures/).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W315.
 */
import assert from "node:assert/strict";

import { runFor, score, selectNodes } from "../prepare-analysis.mjs";
import { filterCard, loadTables } from "../prepare-data.mjs";

export default {
    id: "W315",
    name: "Regulatory SAR Output from a Graph Investigation",
    data: "fixtures/event-actors.csv (8 accounts) and fixtures/events.csv (64 timed transfers), directed",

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
            await s.views.save([{ name: "Overview" }]);
        });
        await filterCard(p, {
            name: "Suspicious period",
            side: "edges",
            steps: [
                {
                    op: "keep",
                    rule: {
                        kind: "range",
                        attribute: "data.time",
                        as: "time",
                        min: Date.parse("2024-03-03T00:00:00Z"),
                        max: Date.parse("2024-03-05T00:00:00Z") - 1,
                    },
                },
            ],
        });
        await selectNodes(p, ["p01", "p02", "p03", "p04"]);
        await p.session(async (s) => {
            await s.runs.start(
                "shortest-path",
                { source: "p01", target: "p08", direction: "out" },
                { style: { name: "Shortest path" } },
            );
        });
        const degree = await runFor(p, "degree", "Degree");
        const betweenness = await runFor(p, "betweenness", "Betweenness");
        await score(p, "Risk", [degree, betweenness]);
    },

    async walk() {},

    checks: {
        "the 'Suspicious period' card shows the 16 events of 2024-03-03 and 2024-03-04 (the CSV Scope 'Shown' writes)":
            async (g) => {
                const times = await g.session((s) =>
                    s.data
                        .edges()
                        .filter((e) => s.visibility.edges.has(e.id))
                        .map((e) => e.time.slice(0, 10)),
                );
                assert.equal(times.length, 16);
                assert.deepEqual([...new Set(times)].sort(), ["2024-03-03", "2024-03-04"]);
            },
        "the selection summary counts the four selected accounts": async (g) => {
            const facts = await g.session(async (s) => ({
                selected: s.selection.nodes.map(String).sort(),
                summary: (await s.selection.statistics()).nodes,
            }));
            assert.deepEqual(facts, { selected: ["p01", "p02", "p03", "p04"], summary: 4 });
        },
        "the path from p01 to p08 is 2 hops": async (g) => {
            const onPath = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
                const result = s.results.get(run.id);
                return s.data.nodes().filter((n) => result.node(n.id)?.onPath === true).length;
            });
            assert.equal(onPath, 3);
        },
        "the Risk column holds a finite value on every shown node": async (g) => {
            const risk = await g.session((s) =>
                s.data
                    .nodes()
                    .filter((n) => s.visibility.nodes.has(n.id))
                    .map((n) => n.Risk),
            );
            assert.equal(risk.length, 8);
            assert.ok(
                risk.every((v) => Number.isFinite(v)),
                JSON.stringify(risk),
            );
        },
        "the 'Overview' view exists": async (g) => assert.ok(await g.session((s) => s.views.has("Overview"))),
    },

    pending: [
        {
            step: 11,
            action: "Mark the deliverable with handling caveats",
            reason: "deliverable-handling-marking (missing): no handling or classification marking in exports",
        },
    ],
    knownBugs: [],
};
