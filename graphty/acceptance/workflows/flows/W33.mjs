/**
 * W33 Temporal and Influence Models Beyond SAOM: an event stream read as a directed, timed and
 * weighted graph with an actor table, the unknown sender added by the data fix, a monthly time
 * window, a seeded force layout and node color by outcome: the time-sliced views and the node and
 * edge records a modeler exports to R or Python. Every runnable step is a shared step, so the
 * prepare builds it and the walk shows the legend.
 *
 * Against the plan: the time window never hides anything (graphty-element/src/session/visibility/
 * VisibilityApi.ts), so each month's count is the timeline's count of what is inside the window
 * (session.time.inside); the per-window graph statistics the plan names are left out for the same reason.
 *
 * Fixtures: fixtures/rem-events.csv (time, sender, receiver, increment: 60 events among a01-a12, 10 a
 * month from January to June 2024; two name the sender a13, who is in no node table) and
 * fixtures/rem-actors.csv (id, outcome 0-10, group A or B: a01-a12). The plan names them events.csv
 * and actors.csv; actors.csv is taken in fixtures/ by a different table, so both carry a "rem-" prefix.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W33.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { legend } from "../steps.mjs";

// the data files beside the tests (a test may not import the runner, which imports it)
const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));
const text = (name) => readFileSync(`${FIXTURES}${name}`, "utf8");

export default {
    id: "W33",
    name: "Temporal and Influence Models Beyond SAOM",
    data: "fixtures/rem-events.csv (60 timed events) and fixtures/rem-actors.csv (12 actors with outcome and group)",

    async prepare(p) {
        await p.openFile("rem-events.csv");
        await p.session(
            async (s, { nodes, edges }) => {
                // load-tables-with-column-roles: the actor table and the event table, read again with their roles
                const file = (body, name) => new File([body], name, { type: "text/csv" });
                const draft = await s.data.prepare(
                    {
                        config: { nodeFile: file(nodes, "rem-actors.csv"), edgeFile: file(edges, "rem-events.csv") },
                        name: "rem-actors.csv + rem-events.csv",
                    },
                    { guess: "values" },
                );
                await draft.load({
                    mapping: {
                        tables: {
                            nodes: { rowsAre: "nodes", key: "id" },
                            edges: {
                                rowsAre: "edges",
                                source: "sender",
                                target: "receiver",
                                time: "time",
                                weight: "increment",
                            },
                        },
                    },
                    directed: true,
                    mode: "replace",
                });
                // fix-a-data-issue: the unknown end a13 is an "unknown-end" issue whose current choice is
                // already Add nodes (graphty-element/src/session/issues.ts: it offers only Leave out
                // to change it), so choosing Add nodes keeps it as loaded
                const unknown = s.data.issues().find((issue) => issue.code === "unknown-end");
                if (unknown?.current !== "add-nodes")
                    throw new Error(`expected a13 as an unknown end, added: ${JSON.stringify(s.data.issues())}`);
                // declare-a-field-role and move-the-timeline-window: the event times, a month at a time
                await s.time.setField({ edges: { start: "data.time" } }, { asDates: true });
                await s.time.setSettings({ step: "month" });
                await s.time.window({ from: "2024-01-01", to: "2024-02-01" });
                // apply-a-layout: force, ForceAtlas2, the app's starting seed
                await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
                await s.layout.settle();
                // bind-a-node-style-to-a-column: node color by outcome, into the Everything node layer
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                const proposal = s.styles.proposeEncoding({
                    column: { kind: "node", name: "outcome" },
                    channel: "node.color",
                });
                if (!proposal.ok) throw new Error(`no color binding for outcome: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
                await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
            },
            { nodes: text("rem-actors.csv"), edges: text("rem-events.csv") },
        );
    },

    async walk(u) {
        await u.step("show the legend (L)", () => legend(u));
    },

    checks: {
        "13 actors, a13 added by the fix, each with outcome and group from the table": async (g) => {
            const nodes = await g.nodes();
            assert.equal(nodes.length, 13);
            assert.ok(
                nodes.some((n) => n.id === "a13"),
                "a13 is a node",
            );
            for (const n of nodes.filter((x) => x.id !== "a13"))
                assert.ok(typeof n.outcome === "number" && ["A", "B"].includes(n.group), JSON.stringify(n));
        },
        "60 events, each with its time and increment": async (g) => {
            const edges = await g.edges();
            assert.equal(edges.length, 60);
            for (const e of edges) assert.ok(e.time && typeof e.increment === "number", JSON.stringify(e));
        },
        "each monthly window holds that month's 10 events": async (g) => {
            const months = await g.session(async (s) => {
                await s.time.window({ from: "2024-01-01", to: "2024-02-01" });
                const out = [];
                for (let m = 1; m <= 6; m++) {
                    if (m > 1) await s.time.stepBy(1);
                    out.push({
                        m,
                        from: new Date(s.time.current.from).toISOString().slice(0, 7),
                        inside: s.time.inside.edges,
                    });
                }
                return out;
            });
            for (const w of months) {
                assert.equal(w.from, `2024-0${w.m}`, JSON.stringify(months));
                assert.equal(w.inside, 10, `month ${w.m}: ${JSON.stringify(months)}`);
            }
        },
        "node color follows outcome": async (g) => {
            const [colors, nodes] = [await g.nodeLook("node.color"), await g.nodes()];
            const measured = nodes.filter((n) => typeof n.outcome === "number");
            assert.deepEqual(
                measured.filter((n) => colors[n.id] === null).map((n) => n.id),
                [],
                "every node with an outcome has a color",
            );
            const byOutcome = {};
            for (const n of measured) {
                byOutcome[n.outcome] ??= new Set();
                byOutcome[n.outcome].add(colors[n.id]);
            }
            for (const [v, set] of Object.entries(byOutcome)) assert.equal(set.size, 1, `outcome ${v} has one color`);
            assert.ok(new Set(measured.map((n) => colors[n.id])).size > 1, "colors vary with outcome");
        },
    },

    pending: [
        {
            step: 10,
            action: "Show many classroom networks or yearly waves as small multiples",
            reason: "missing capability small multiples: no grid of panels with shared positions in the app or graphty-element",
        },
        {
            step: 12,
            action: "Export an event table for relational event models (with NA dyads)",
            reason: "missing capability event-table export: the app's exports write the graph's current edges only, with no event table and no missing dyads",
        },
    ],
    knownBugs: [],
};
