/**
 * W1139 Alliance and Conflict Dyad-Years to Yearly Networks Among States: 50 dyad-year rows among 12
 * states (3 of them listed again the other way round) become 47 edges once the repeats are merged;
 * edges are colored by type, alliances kept, Louvain and Degree run, the force layout seeded, and a
 * timeline window steps through the years. The walk places the states on a flat map (the Layout
 * form's Shape 2D; the 3D view's map is otherwise a globe) with the window kept. Yearly small multiples are pending.
 *
 * Differences from the plan, from the source:
 *  - the tables are loaded through graphty-element after "Open a file" (load-tables-with-column-roles'
 *    own call), with year as the edges' time column and lat and lon declared as the location roles;
 *  - the year is read as a plain ordered number (unit "ordinal": the timeline steps by 1), not as a
 *    date, and a window holds its start up to, not including, its end, so the year 2000 is 2000 to 2001;
 *  - the time window never hides anything (graphty-element/src/session/visibility/VisibilityApi.ts),
 *    so what a year shows is read with session.visibility.windowCounts();
 *  - the window steps from 2000 to 2001 in the prepare, so the positions before and after the step
 *    are read before the walk moves every node onto the map.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W1139.
 */
import assert from "node:assert/strict";

import { applyLayout, bindStyle, csvRows, fixIssues, loadTables, look } from "../prepare-data.mjs";
import { declareLocation, runFor } from "../prepare-analysis.mjs";
import { canvasTool } from "../steps.mjs";

const DYADS = csvRows("w1139-dyads.csv").slice(0, 47);
const STATES = csvRows("w1139-states.csv");

/** What the prepare read: the repeat issue before its fix, and positions across the window's step. */
const seen = { repeats: null, before: null, after: null };

const positions = (p) =>
    p.session((s) =>
        Object.fromEntries(
            s.data.nodes().map((n) => [String(n.id), [s.positions.get(n.id).x, s.positions.get(n.id).y]]),
        ),
    );

export default {
    id: "W1139",
    name: "Alliance and Conflict Dyad-Years to Yearly Networks Among States",
    data: "fixtures/w1139-dyads.csv (50 dyad-years, 3 listed both ways) and w1139-states.csv (12 states with lat and lon)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "w1139-states.csv",
            edges: "w1139-dyads.csv",
            roles: { nodes: { key: "id" }, edges: { source: "state_a", target: "state_b" } },
            directed: false,
        });
        await declareLocation(p, "lat", "lon");
        seen.repeats = await p.session((s) =>
            s.data
                .issues()
                .filter((i) => i.code === "repeated-edge")
                .map((i) => i.count),
        );
        await fixIssues(p, { "repeated-edge": "merge" });
        await bindStyle(p, "edge.color", "type");
        await p.session((s) =>
            s.visibility.addCondition({
                effect: "keep",
                name: "Alliances only",
                rule: {
                    kind: "union",
                    side: "edges",
                    within: "graph",
                    branches: [
                        {
                            start: "all",
                            steps: [
                                {
                                    op: "keep",
                                    rule: { kind: "categories", attribute: "data.type", values: ["alliance"] },
                                },
                            ],
                        },
                    ],
                },
            }),
        );
        await runFor(p, "louvain", "Louvain");
        await runFor(p, "degree", "Degree");
        await applyLayout(p, "force", { options: { seed: 1 } });
        await p.session(async (s) => {
            await s.time.setField({ edges: { start: "data.year", unit: "ordinal" } });
            await s.time.setSettings({ step: 1, mode: "sliding" });
            // a window holds from its start up to, not including, its end
            await s.time.window({ from: 2000, to: 2001 });
        });
        seen.before = await positions(p);
        await p.session((s) => s.time.stepBy(1));
        seen.after = await positions(p);
    },

    async walk(u) {
        await u.step("1. Place states on a map", async () => {
            await canvasTool(u, "Layout").click();
            await u.page.getByRole("listbox", { name: "Layouts" }).getByRole("option", { name: /^Map/ }).click();
            // in the 3D view the map starts as a globe; Shape 2D asks for the flat map, whose x
            // follows longitude (the check reads positions as a flat projection)
            const form = u.page.getByRole("form", { name: "Map" });
            await form.getByText("2D", { exact: true }).click();
            await form.getByRole("button", { name: "Apply" }).click();
        });
    },

    checks: {
        "before the fix one repeated-edge issue counted 3; after it none, and 47 edges are left": async (g) => {
            assert.deepEqual(seen.repeats, [3]);
            const { left, edges } = await g.session((s) => ({
                left: s.data.issues().filter((i) => i.code === "repeated-edge").length,
                edges: s.data.edges({ scope: "graph" }).length,
            }));
            assert.deepEqual({ left, edges }, { left: 0, edges: 47 });
        },
        "the window is at 2001, holding that year's alliances": async (g) => {
            const { from, to, counts } = await g.session((s) => ({
                from: Number(s.time.current.from),
                to: Number(s.time.current.to),
                counts: s.visibility.windowCounts(),
            }));
            assert.deepEqual([from, to], [2001, 2002]);
            assert.equal(
                counts.edges,
                DYADS.filter((d) => d.year === 2001 && d.type === "alliance").length,
                JSON.stringify(counts),
            );
        },
        "with 'Alliances only' on, only alliance edges show": async (g) => {
            // the working graph: what the filters show, the time window aside ("visible" would also
            // apply the 2001 window)
            const types = await g.session((s) => s.data.edges().map((e) => e.type));
            assert.equal(types.length, DYADS.filter((d) => d.type === "alliance").length);
            assert.ok(types.every((t) => t === "alliance"));
        },
        "alliances and disputes are drawn in different colors": async (g) => {
            // disputes are hidden by "Alliances only": read every edge of the graph
            const colors = await look(g, "edge", "edge.color", "graph");
            const types = await g.session((s) => s.data.edges({ scope: "graph" }).map((e) => [e.id, e.type]));
            const a = types.find(([, t]) => t === "alliance")[0];
            const d = types.find(([, t]) => t === "dispute")[0];
            assert.notEqual(colors[a], colors[d]);
        },
        "the Louvain groups and Degree exist": async (g) => {
            const status = await g.session((s) => s.runs.list().map((r) => [r.algorithm, r.status]));
            assert.deepEqual(status.sort(), [
                ["degree", "succeeded"],
                ["louvain", "succeeded"],
            ]);
        },
        "no node moved when the window stepped": async () => {
            for (const [id, was] of Object.entries(seen.before))
                assert.ok(
                    Math.abs(seen.after[id][0] - was[0]) < 1e-6 && Math.abs(seen.after[id][1] - was[1]) < 1e-6,
                    `${id} moved`,
                );
        },
        "on the map every state is placed (no unplaced notice), each at its own spot, with the window kept": async (
            g,
        ) => {
            assert.equal(await g.session((s) => s.layout.id), "location-map");
            assert.equal(await g.page.getByText(/nodes? unplaced/).count(), 0);
            // each state at its latitude and longitude: a map projection draws x in proportion to
            // longitude and y in latitude's order (north up or down, the same way for every state)
            const at = await g.session(
                (s, ids) => ids.map((id) => [s.positions.get(id).x, s.positions.get(id).y]),
                STATES.map((r) => r.id),
            );
            const perDegree = (at.at(-1)[0] - at[0][0]) / (STATES.at(-1).lon - STATES[0].lon);
            assert.ok(perDegree > 0, `x grows with longitude: ${JSON.stringify(at)}`);
            STATES.forEach((r, i) => {
                const want = at[0][0] + perDegree * (r.lon - STATES[0].lon);
                assert.ok(Math.abs(at[i][0] - want) <= Math.abs(perDegree) * 0.01, `${r.id} x ${at[i][0]} is ${want}`);
            });
            const north = Math.sign(at.at(-1)[1] - at[0][1]);
            assert.notEqual(north, 0);
            for (let i = 1; i < at.length; i++)
                assert.equal(Math.sign(at[i][1] - at[i - 1][1]), north, `${STATES[i].id} y follows latitude`);
            assert.equal(await g.session((s) => Number(s.time.current?.from)), 2001);
        },
    },

    pending: [
        {
            step: 2,
            action: "Show yearly panels as small multiples",
            reason: "network-collection-small-multiples (pending: missing; shared step compare-networks-side-by-side): no small-multiples view",
        },
    ],
    knownBugs: [],
};
