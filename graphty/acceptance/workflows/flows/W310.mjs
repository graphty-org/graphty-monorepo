/**
 * W310 Signals to Per-Window Networks (Dynamic Functional Connectivity): an event network standing
 * for per-window connectivity (amount is the connectivity weight), read one day at a time over its
 * strong links. Prepared: the actor and event tables loaded with their roles, the events' time
 * declared, a "Strong links" card keeping amount 200 and up (rows 20..63, 44 edges), a one-day
 * sliding window on 2024-03-03 and Louvain. The walk opens the Timeline, sets 'When window moves' to
 * Rerun, steps forward and reads the graph overview. Building networks from a signal matrix and
 * clustering windows into states are missing in the app.
 *
 * The plan reads the window's 8 edges from the Overview. The time window never hides anything from
 * session.visibility (common.json, move-the-timeline-window), but graphty-element's "visible" scope
 * is documented as what the filters and the time window leave showing (ScopeApi.ts), so the
 * window's statistics must count its 8 strong edges. They count all 44 strong links: the same
 * defect that makes the rerun ignore the window, marked as a known bug.
 *
 * Data: fixtures/events.csv (64 timed events between p01..p08, 8 a day from 2024-03-01, amount
 * 100 + 5 per row) and fixtures/event-actors.csv (the plan's actors.csv: that name holds another
 * table in fixtures/).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W310.
 */
import assert from "node:assert/strict";

import { runFor } from "../prepare-analysis.mjs";
import { filterCard, loadTables } from "../prepare-data.mjs";
import { canvasTool, graphValues, place } from "../steps.mjs";

/**
 * One labeled value of the inspector's Overview section while a filter is on, as a number: the
 * first of "Nodes showing 8 of 8".
 * @param g the readers
 * @param name the value's label ("Nodes" or "Edges")
 * @returns the number
 */
async function overview(g, name) {
    const row = g.page
        .getByRole("complementary", { name: "Inspector" })
        .getByRole("group", { name: "Overview" })
        .getByRole("group", { name: `${name} showing`, exact: true });
    return Number(/showing\s+([\d,]+)/.exec(await row.innerText())[1].replaceAll(",", ""));
}

export default {
    id: "W310",
    name: "Signals to Per-Window Networks (Dynamic Functional Connectivity)",
    data: "fixtures/event-actors.csv (8 actors) and fixtures/events.csv (64 timed events; amount is the connectivity weight), directed",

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
        });
        await filterCard(p, {
            name: "Strong links",
            side: "edges",
            steps: [{ op: "keep", rule: { kind: "range", attribute: "data.amount", min: 200 } }],
        });
        assert.equal(await p.session((s) => s.visibility.edges.size), 44, "Strong links keeps rows 20..63");
        await p.session(async (s) => {
            await s.time.setSettings({ step: "day", mode: "sliding" });
            await s.time.window({ from: "2024-03-03T00:00:00Z", to: "2024-03-04T00:00:00Z" });
        });
        await runFor(p, "louvain", "Louvain");
    },

    async walk(u) {
        const dock = u.page.getByRole("region", { name: "Timeline" });
        await u.step("6. Make Louvain rerun for every window", async () => {
            // the canvas toolbar's Timeline (T), pressed unless the dock is open
            const timeline = canvasTool(u, "Timeline");
            if ((await timeline.getAttribute("aria-pressed")) !== "true") await u.click(timeline);
            await dock.waitFor();
            await u.click(dock.getByRole("button", { name: "Timeline settings" }));
            await u.page.getByText("Rerun", { exact: true }).click();
            await u.key("Escape");
            await u.click(dock.getByRole("button", { name: "Step forward" }));
        });
        await u.step("7. Read graph-wide statistics for the window", async () => {
            await place(u, "Graph");
            await graphValues(u);
        });
    },

    checks: {
        "the results policy is Rerun and the window is 2024-03-04, holding 8 strong events": async (g) => {
            const t = await g.session((s) => [
                s.time.settings.results,
                Number(s.time.current.from),
                Number(s.time.current.to),
                s.time.inside?.edges,
            ]);
            assert.deepEqual(t, ["rerun", Date.parse("2024-03-04T00:00:00Z"), Date.parse("2024-03-05T00:00:00Z"), 8]);
        },
        "Louvain reran for the window and is not stale": async (g) => {
            const facts = await g.session((s) => {
                const run = s.runs.list().findLast((r) => r.algorithm === "louvain");
                return [
                    run.status,
                    run.stale ?? null,
                    Number(run.record?.scope?.live?.visible?.window?.from) === Number(s.time.current.from),
                ];
            });
            assert.deepEqual(facts, ["succeeded", null, true]);
        },
        "Louvain's groups are the window's four linked pairs": async (g) => {
            // on 2024-03-04 (rows 24..31) each actor's only strong events are with the actor four
            // along, so the window's network is four separate pairs
            const groups = await g.session((s) => {
                const run = s.runs.list().findLast((r) => r.algorithm === "louvain");
                const path = s.results.path(run.id);
                const by = {};
                for (const n of s.data.nodes()) {
                    const group = s.styles.valueAt({ node: n.id }, path);
                    by[group] = [...(by[group] ?? []), String(n.id)];
                }
                return Object.values(by)
                    .map((ids) => ids.sort().join(" "))
                    .sort();
            });
            assert.deepEqual(groups, ["p01 p05", "p02 p06", "p03 p07", "p04 p08"]);
        },
        "the Overview's nodes and edges equal graphty-element's visible statistics": async (g) => {
            const st = await g.session((s) => {
                const v = s.data.statistics({ scope: "visible" });
                return [v.nodeCount, v.edgeCount];
            });
            assert.deepEqual([await overview(g, "Nodes"), await overview(g, "Edges")], st);
        },
        "the window's statistics count its 8 strong edges, and the Overview shows 8": async (g) => {
            const edges = await g.session((s) => s.data.statistics({ scope: "visible" }).edgeCount);
            assert.equal(edges, 8, "graphty-element's visible statistics for the 2024-03-04 window");
            assert.equal(await overview(g, "Edges"), 8, "the Overview's edges");
        },
    },

    pending: [
        {
            step: 1,
            action: "Import a node-by-time signal matrix or a matrix stack and build a network per window",
            reason: "matrix-stack-import (missing): no matrix or matrix-stack importer; correlation per window is outside the app",
        },
        {
            step: 8,
            action: "Cluster windows into recurring states and report dwell times",
            reason: "per-window-metrics (partial): no window clustering or per-window metric export",
        },
    ],
    knownBugs: [
        { check: "Louvain's groups are the window's four linked pairs", bug: 11098 },
        {
            check: "the window's statistics count its 8 strong edges, and the Overview shows 8",
            bug: 11098,
        },
    ],
};
