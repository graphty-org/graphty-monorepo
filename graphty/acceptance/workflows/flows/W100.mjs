/**
 * W100 Cell-Site, Timing-Advance and Radio-Survey Analysis: an analyst puts phones' cell events on
 * a map and keeps the phones seen at every scene's tower. The events and the towers' coordinates
 * are a project fixture (fixtures/build-table-projects.mjs); the rest is prepared through
 * graphty-element. Unit and time zone normalization and sector wedges are pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W100.
 * Corrections to the plan, from the source: 'One phone' stays off (the plan's note) and its check
 * reads what its rule holds through session.scope.resolve rather than switching it on.
 * The map layout takes no seed (graphty-element/src/layout/LocationMapLayoutEngine.ts), so it gets
 * the app's other starting values, mapScale 6 and flatNodeScale 2 (graphty/src/workspace/layout/methods.ts).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// the phone's events, not the "same-towers" edges the link join draws from it (those have no time)
const PHONE_RULE = { kind: "edges", where: "data.source == '+1555A' && data.time != null" };

export default {
    id: "W100",
    name: "Cell-Site, Timing-Advance and Radio-Survey Analysis",
    data: "fixtures/w100-locations.graphty.json (w100-events.csv and w100-cells.csv, built by fixtures/build-table-projects.mjs)",

    async prepare(p) {
        await p.openProject("w100-locations.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [7, 6],
            "the fixture is 4 phones and 3 towers with 6 events",
        );
        await p.session(
            async (s, { events, phoneRule }) => {
                await s.layout.set("location-map", { options: { mapScale: 6, flatNodeScale: 2 } });
                await s.layout.settle();
                // project-shared-value-edges: phones seen at both scene towers (Minimum shared 2)
                const file = new File([events], "w100-events.csv", { type: "text/csv" });
                const draft = await s.data.prepare({ config: { file }, name: "w100-events.csv" }, { onto: "graph" });
                await draft.load({
                    join: {
                        keys: [{ file: "phone", graph: "id" }],
                        shape: "link",
                        link: { columns: ["cell"], minShared: 2, kind: "same-towers" },
                    },
                });
                await s.visibility.addCondition({
                    effect: "keep",
                    // a "hops" leaf is valid only as a step of a "union" leaf: every node, then
                    // keep those within one hop of T1, then those within one hop of T2
                    rule: {
                        kind: "union",
                        side: "nodes",
                        within: "graph",
                        branches: [
                            {
                                start: "all",
                                steps: [
                                    { op: "keep", rule: { kind: "hops", of: { nodes: ["T1"] }, max: 1 } },
                                    { op: "keep", rule: { kind: "hops", of: { nodes: ["T2"] }, max: 1 } },
                                ],
                            },
                        ],
                    },
                    name: "At every scene",
                });
                await s.time.setField({ edges: { start: "data.time" } }, { asDates: true });
                await s.time.window({ from: "2026-07-01", to: "2026-07-03" });
                await s.selection.apply({ nodes: ["T1"] }, "replace", { cause: "user" });
                const { id } = await s.visibility.addCondition({ effect: "keep", rule: phoneRule, name: "One phone" });
                await s.visibility.updateCondition(id, { on: false });
                s.notes.add({ text: "Draft plot: not verified", targets: [{ node: "T3" }] });
            },
            { events: readFileSync(p.u.file("w100-events.csv"), "utf8"), phoneRule: PHONE_RULE },
        );
    },

    // every runnable step is a shared step: nothing is walked here
    async walk() {},

    checks: {
        "'At every scene' shows +1555A and +1555B, not +1555C or +1555D": async (g) => {
            const phones = await g.session((s) =>
                s.data
                    .nodes({ scope: "visible" })
                    .map((n) => String(n.id))
                    .filter((id) => id.startsWith("+"))
                    .sort(),
            );
            assert.deepEqual(phones, ["+1555A", "+1555B"]);
        },
        // 'At every scene' keeps only phones, so the towers are hidden and drawn nowhere: the map
        // layout's own positions say where it put them (the plan's deliverable check)
        "the map layout puts the towers apart, the farther north the higher": async (g) => {
            const towers = await g.session((s) =>
                ["T1", "T2", "T3"].map((id) => ({ id, lat: Number(s.data.node(id)?.lat), at: s.positions.get(id) })),
            );
            const north = towers.toSorted((a, b) => b.lat - a.lat);
            for (let i = 1; i < north.length; i++)
                assert.ok(north[i - 1].at.y > north[i].at.y, `north higher: ${JSON.stringify(towers)}`);
        },
        "'One phone' holds only +1555A's two events": async (g) => {
            const held = await g.session(async (s, where) => {
                const r = await s.scope.resolve({ define: { kind: "rule", where, reading: "clipped" } });
                return [...r.edges]
                    .map((id) => s.data.edge(id))
                    .map((e) => `${e.source}->${e.target}`)
                    .sort();
            }, PHONE_RULE);
            assert.deepEqual(held, ["+1555A->T1", "+1555A->T2"]);
        },
        "the not-verified note is on T3": async (g) => {
            const note = await g.session((s) => s.notes.list().find((n) => n.text === "Draft plot: not verified"));
            assert.deepEqual(note?.targets, [{ node: "T3" }]);
        },
    },

    pending: [
        {
            step: 3,
            action: "Normalize units and time zones",
            reason: "missing capability identifier-normalization: no app or package feature: distance unit and time zone normalization",
        },
        {
            step: 5,
            action: "Draw sector wedges and timing-advance arcs",
            reason: "missing capability geospatial-location-events: no app or package feature: sector wedges and timing-advance arcs",
        },
    ],
    knownBugs: [],
};
