/**
 * W304 Load Temporal Data and Play It Back (Gephi Style): a dynamic GEXF file played one day at a
 * time. Prepared: the edges' start and end declared as their time, a seeded ForceAtlas2 layout, a
 * "Degree 2+" card (it keeps all 8 nodes), a one-day sliding window on 2024-03-01 and Degree. The
 * walk opens the Timeline and steps forward (positions stay put), then sets 'When window moves' to
 * Rerun and steps again (Degree reruns for the new day). Time validity checks and exporting the
 * playback as video are missing in the app.
 *
 * The time window never hides anything from session.visibility (common.json, move-the-timeline-window),
 * so "the visible edges are rows 16..23" is read as the events inside the window.
 *
 * Data: fixtures/dynamic.gexf (GEXF 1.3, mode dynamic: p01..p08, the 64 events of fixtures/events.csv
 * as edges e0..e63 with start and end; 8 events a day from 2024-03-01).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W304.
 */
import assert from "node:assert/strict";

import { runFor } from "../prepare-analysis.mjs";
import { applyLayout } from "../prepare-data.mjs";
import { canvasTool } from "../steps.mjs";

// every node's position before the walk, read at the end of the prepare
let before = null;

export default {
    id: "W304",
    name: "Load Temporal Data and Play It Back (Gephi Style)",
    data: "fixtures/dynamic.gexf (8 nodes, 64 directed edges with start and end, 2024-03-01 to 2024-03-08)",

    async prepare(p) {
        await p.openFile("dynamic.gexf");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [8, 64]);
        await p.session(async (s) => {
            await s.time.setField({ edges: { start: "data.start", end: "data.end" } }, { asDates: true });
        });
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        await p.session(async (s) => {
            await s.visibility.addCondition({ effect: "keep", name: "Degree 2+", rule: { kind: "degree", min: 2 } });
            await s.time.setSettings({ step: "day", mode: "sliding" });
            await s.time.window({ from: "2024-03-01T00:00:00Z", to: "2024-03-02T00:00:00Z" });
        });
        await runFor(p, "degree", "Degree");
        assert.equal(await p.session((s) => s.visibility.nodes.size), 8, "Degree 2+ keeps all 8 nodes");
        before = await p.session((s) =>
            Object.fromEntries(s.data.nodes().map((n) => [n.id, Object.values(s.positions.get(n.id))])),
        );
    },

    async walk(u) {
        const dock = u.page.getByRole("region", { name: "Timeline" });
        await u.step("8. Keep node positions fixed while the window moves", async () => {
            // the canvas toolbar's Timeline (T), pressed unless the dock is open
            const timeline = canvasTool(u, "Timeline");
            if ((await timeline.getAttribute("aria-pressed")) !== "true") await u.click(timeline);
            await dock.waitFor();
            await u.click(dock.getByRole("button", { name: "Step forward" }));
        });
        await u.step("9. Make Degree rerun for every window", async () => {
            await u.click(dock.getByRole("button", { name: "Timeline settings" }));
            await u.page.getByText("Rerun", { exact: true }).click();
            await u.key("Escape");
            await u.click(dock.getByRole("button", { name: "Step forward" }));
        });
    },

    checks: {
        "the window is 2024-03-03 after two steps, holding rows 16..23 (8 events)": async (g) => {
            const w = await g.session((s) => [
                Number(s.time.current.from),
                Number(s.time.current.to),
                s.time.inside?.edges,
            ]);
            assert.deepEqual(w, [Date.parse("2024-03-03T00:00:00Z"), Date.parse("2024-03-04T00:00:00Z"), 8]);
        },
        "positions equal the snapshot from before the steps": async (g) => {
            const at = await g.session((s) =>
                Object.fromEntries(s.data.nodes().map((n) => [n.id, Object.values(s.positions.get(n.id))])),
            );
            for (const id of Object.keys(before))
                before[id].forEach((v, i) => assert.ok(Math.abs(v - at[id][i]) <= 1e-6 * Math.max(1, Math.abs(v)), id));
        },
        "the results policy is Rerun": async (g) =>
            assert.equal(await g.session((s) => s.time.settings.results), "rerun"),
        "Degree reran for the window, is not stale, and every node has degree 2 there": async (g) => {
            const facts = await g.session((s) => {
                const run = s.runs.list().findLast((r) => r.algorithm === "degree");
                const path = s.results.path(run.id);
                return {
                    status: run.status,
                    stale: run.stale ?? null,
                    from: Number(run.record?.scope?.live?.visible?.window?.from),
                    now: Number(s.time.current.from),
                    degrees: s.data.nodes().map((n) => s.styles.valueAt({ node: n.id }, path)),
                };
            });
            assert.deepEqual([facts.status, facts.stale, facts.from], ["succeeded", null, facts.now]);
            assert.deepEqual(facts.degrees, [2, 2, 2, 2, 2, 2, 2, 2]);
        },
    },

    pending: [
        {
            step: 10,
            action: "Check time validity: overlapping spells, edges outside their nodes' lifetimes",
            reason: "temporal-validity-checks (missing): no temporal validity check in graphty-element or the app",
        },
        {
            step: 12,
            action: "Export the playback as a video or image sequence",
            reason: "playback-video-export (missing): the only video export is a camera tour (Views > Tours > Export video...); timeline playback cannot be recorded",
        },
    ],
    knownBugs: [
        {
            check: "Degree reran for the window, is not stale, and every node has degree 2 there",
            bug: 11098,
        },
    ],
};
