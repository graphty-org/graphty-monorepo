/**
 * W321 Temporal Deliverables - Timelines, Animations and Small Multiples: a timed event network set
 * up for a caption. Prepared: the actor and event tables loaded with their roles, the events' time
 * declared, edges colored by layer, a seeded ForceAtlas2 layout, a one-day sliding window on the
 * first day and a note on p01. The walk sets the layout transition to Glide and applies Circle, then
 * shows the legend; the checks read the Glide setting the walk wrote, the Circle layout's places
 * and the caption's time parameters. session.positions holds the layout's answer at once and only
 * the drawn picture travels (graphty-element/src/transitions/LayoutTransitionRunner.ts), so the
 * glide itself is read as the setting that makes it, not as positions mid-move. Exporting the playback and small multiples are missing in the app.
 *
 * The time window never hides anything (common.json, move-the-timeline-window), so "8 edges shown"
 * is read as the 8 events inside the window (session.time.inside), not as visible edges.
 *
 * Data: fixtures/events.csv (64 timed events between p01..p08, 8 a day from 2024-03-01, layer
 * advice or friendship) and fixtures/event-actors.csv (the plan's actors.csv: that name holds another
 * table in fixtures/).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W321.
 */
import assert from "node:assert/strict";

import { declareLocation, legendNames, noteOn, showLegend } from "../prepare-analysis.mjs";
import { applyLayout, bindStyle, loadTables } from "../prepare-data.mjs";
import { canvasTool } from "../steps.mjs";

/**
 * Every node's position now, by id, without waiting for a move to end.
 * @param g the readers
 * @returns id to [x, y, z]
 */
const positions = (g) =>
    g.session((s) => Object.fromEntries(s.data.nodes().map((n) => [n.id, Object.values(s.positions.get(n.id))])));

/**
 * Whether every node is the same distance from the layout's center, the origin (Circle's default
 * center), within a small share. In the 2D view that is a circle; in the 3D view Circle spreads the
 * nodes over a sphere of that radius (layout/src/indexed/circular.ts), whose centroid is not its
 * center, so the distance is taken from the center itself.
 * @param at id to [x, y, z]
 * @returns true when every node lies on one circle or sphere about the center
 */
function circle(at) {
    const r = Object.values(at).map((p) => Math.hypot(p[0], p[1], p[2]));
    return Math.min(...r) > 0 && Math.max(...r) - Math.min(...r) <= 0.01 * Math.max(...r);
}

/**
 * The canvas toolbar's Layout, Layout settings, Transition: Glide over three seconds, then a layout
 * chosen from the list (which stays open) and its Apply.
 * @param u the user's hands
 * @param layout the layout, as the list names it
 */
async function glideTo(u, layout) {
    await u.click(canvasTool(u, "Layout"));
    const popover = u.page.getByRole("dialog", { name: "Layout" });
    await u.click(popover.getByRole("button", { name: "Layout settings", exact: true }));
    const settings = u.page.getByRole("dialog", { name: "Layout settings" });
    await u.click(settings.getByRole("combobox", { name: "Transition", exact: true }));
    await u.page.getByRole("option", { name: "Glide", exact: true }).click();
    await u.click(settings.getByRole("textbox", { name: /^Seconds/ }));
    await u.key("ControlOrMeta+a");
    await u.type("3");
    await u.key("Tab");
    await u.click(popover.getByRole("option", { name: new RegExp(String.raw`^${layout}\b`) }).first());
    await u.click(popover.getByRole("button", { name: "Apply", exact: true }));
}

export default {
    id: "W321",
    name: "Temporal Deliverables - Timelines, Animations and Small Multiples",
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
        await declareLocation(p);
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [8, 64]);
        await p.session(async (s) => {
            await s.time.setField({ edges: { start: "data.time" } }, { asDates: true });
        });
        await bindStyle(p, "edge.color", "layer");
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        await p.session(async (s) => {
            await s.time.setSettings({ step: "day", mode: "sliding" });
            await s.time.window({ from: "2024-03-01T00:00:00Z", to: "2024-03-02T00:00:00Z" });
        });
        await noteOn(p, "First day: one 8-cycle", "p01");
    },

    async walk(u) {
        await u.step("6. Animate layout changes smoothly", async () => {
            await glideTo(u, "Circle");
        });
        await u.step("8. Show the legend", () => showLegend(u));
    },

    checks: {
        "layout changes glide over three seconds": async (g) => {
            const transition = await g.session((s) => s.config.layoutTransition ?? null);
            assert.equal(transition?.transition, "glide", JSON.stringify(transition));
            assert.equal(transition?.seconds, 3, JSON.stringify(transition));
        },
        "the final layout is a circle": async (g) => {
            assert.equal(
                await g.session(async (s) => {
                    await s.layout.settle();
                    return s.layout.id;
                }),
                "circular",
            );
            assert.ok(circle(await positions(g)));
        },
        "the legend shows edge color by layer: advice and friendship": async (g) => {
            const values = await g.session((s) =>
                (s.styles.legend().find((b) => b.channel === "edge.color")?.swatches ?? [])
                    .map((w) => String(w.value))
                    .sort(),
            );
            assert.deepEqual(values, ["advice", "friendship"]);
            await legendNames(g, values);
        },
        "the window is the first day, one-day sliding steps, with 8 events inside": async (g) => {
            const t = await g.session((s) => ({
                from: Number(s.time.current?.from),
                to: Number(s.time.current?.to),
                step: s.time.settings.step,
                mode: s.time.settings.mode,
                inside: s.time.inside?.edges,
            }));
            assert.deepEqual(t, {
                from: Date.parse("2024-03-01T00:00:00Z"),
                to: Date.parse("2024-03-02T00:00:00Z"),
                step: "day",
                mode: "sliding",
                inside: 8,
            });
        },
        "the note on p01 is listed": async (g) =>
            assert.ok(await g.session((s) => s.notes.list().some((n) => n.text === "First day: one 8-cycle"))),
    },

    pending: [
        {
            step: 10,
            action: "Export the playback as HTML animation or video",
            reason: "playback-video-export (missing): timeline playback cannot be recorded",
        },
        {
            step: 11,
            action: "Small multiples for print",
            reason: "comparison-view (partial): no small multiples",
        },
    ],
    knownBugs: [],
};
