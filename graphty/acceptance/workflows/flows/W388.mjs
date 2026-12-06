/**
 * W388 From Raw Trajectories to an OD Table: an origin-destination table cut to one time window:
 * the flows of 2 or more trips, each stamped with its hour, and the Timeline window typed as
 * 08:00 to 09:00 in the walk, holding the 08:00 flows. Turning raw location pings into stays and
 * trips, and zoning them, are missing: the test starts from the OD table.
 *
 * Where this differs from the plan: it checks the OD table as the visible edges after the window
 * moves, but a time window never hides anything (graphty-element's VisibilityApi; common.json,
 * move-the-timeline-window): the check reads what the window holds (session.time.inside).
 *
 * Data: fixtures/od-flows.csv (From from, To to, Weight trips, Time hour) with the design studio's
 * pantries.csv (Key id), directed; P13 left out, the repeated P03 -> P10 row merged.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W388.
 */
import assert from "node:assert/strict";

import { canvasTool } from "../steps.mjs";
import { card, rowsOf } from "../fixtures/process-map-state.mjs";
import { openFlows } from "../fixtures/survey-flow-genetics-state.mjs";

/** The flows stamped 08:00 with 2 or more trips, from the file (P05 -> P13 has no place). */
const EIGHT = [
    ...new Set(
        rowsOf("od-flows.csv")
            .filter((r) => r.hour === "2026-01-05T08:00" && Number(r.trips) >= 2 && r.to !== "P13")
            .map((r) => `${r.from}>${r.to}`),
    ),
].sort();

export default {
    id: "W388",
    name: "From Raw Trajectories to an OD Table",
    data: "fixtures/od-flows.csv (From from, To to, Weight trips, Time hour) with design/ui/studio/tool/files/pantries.csv (Key id), directed, unknown ends left out: 12 places, 17 flows after the repeated row is merged",

    async prepare(p) {
        await openFlows(p);
        await p.session((s) => s.time.setField({ edges: { start: "data.hour" } }, { asDates: true }));
        await card(p, "Trips of 2 or more", "edges", [
            { op: "keep", rule: { kind: "range", attribute: "data.trips", min: 2 } },
        ]);
    },

    async walk(u) {
        await u.step("3. Open the Timeline (T) and set the window to 08:00-09:00", async () => {
            const dock = u.page.getByRole("region", { name: "Timeline" });
            if (!(await dock.isVisible())) await u.click(canvasTool(u, "Timeline"));
            await u.click(dock.getByRole("button", { name: /^Time window / }));
            // To is the last included instant, as the readout writes it: an 08:00-09:00 window
            // reads "8:00 AM - 8:59 AM", so the reader types 08:59 there.
            for (const [label, value] of [
                ["From", "2026-01-05 08:00"],
                ["To", "2026-01-05 08:59"],
            ]) {
                await u.page.getByRole("textbox", { name: label, exact: true }).click();
                await u.key("ControlOrMeta+a");
                await u.type(value);
            }
            await u.click("Set");
        });
    },

    checks: {
        "the window is 08:00 to 09:00": async (g) => {
            const r = await g.session((s) => ({
                now: s.time.current && [Number(s.time.current.from), Number(s.time.current.to)],
                want: [s.time.parse("2026-01-05T08:00"), s.time.parse("2026-01-05T09:00")],
            }));
            assert.deepEqual(r.now, r.want);
        },
        "the window holds the 08:00 flows of 2 or more trips": async (g) => {
            const r = await g.session((s) => ({
                inside: s.time.inside?.edges,
                shown: s.data.edges({ scope: "visible" }).map((e) => `${e.source}>${e.target}`),
            }));
            assert.equal(r.inside, EIGHT.length, JSON.stringify(r));
            for (const pair of EIGHT) assert.ok(r.shown.includes(pair), pair);
        },
    },

    pending: [
        {
            step: 1,
            action: "Load raw device pings (user, time, lat, lon, accuracy)",
            reason: "data-import (missing): no reader that turns ping rows into stays",
        },
        {
            step: 2,
            action: "Detect stays, make trips, assign trip ends to zones and aggregate per time window",
            reason: "od-flow-import (missing): no stay detection, zoning or point-to-zone assignment",
        },
    ],
    knownBugs: [
        { check: "the window is 08:00 to 09:00", bug: 11480 },
        { check: "the window holds the 08:00 flows of 2 or more trips", bug: 11480 },
    ],
};
