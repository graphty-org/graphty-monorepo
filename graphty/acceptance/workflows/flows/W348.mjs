/**
 * W348 Task Mining and Customer Journey Maps: only the named segment card runs. The
 * directly-follows graph fixtures/process-dfg.csv is opened as a CSV with a "Mobile" card that
 * keeps the mobile segment's edges; the prepare ends by reading that only mobile edges show, and
 * the walk switches the card off with its Use box, as the deliverable's on / off comparison asks.
 * Mapping sessions to cases, discovering the journey map and conformance shares need an event log;
 * collapsing a task group is only offered through the AI Assistant.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W348.
 */
import assert from "node:assert/strict";

import { place, useFilter } from "../steps.mjs";
import { card, rowsOf, waitsForEventLog } from "../fixtures/process-map-state.mjs";

const MOBILE = rowsOf("process-dfg.csv").filter((r) => r.segment === "mobile").length;

export default {
    id: "W348",
    name: "Task Mining and Customer Journey Maps",
    data: "fixtures/process-dfg.csv (12 activities, 22 directly-follows edges, segment web | mobile), opened as a CSV",

    async prepare(p) {
        await p.openFile("process-dfg.csv");
        await card(p, "Mobile", "edges", [
            { op: "keep", rule: { kind: "categories", attribute: "data.segment", values: ["mobile"] } },
        ]);
        const segments = await p.session((s) => [...new Set(s.data.edges({ scope: "visible" }).map((e) => e.segment))]);
        assert.deepEqual(segments, ["mobile"], "with Mobile on, only mobile edges show");
        assert.equal(await p.session((s) => s.data.edges({ scope: "visible" }).length), MOBILE);
    },

    async walk(u) {
        await u.step("deliverable: switch Mobile off", async () => {
            await place(u, "Data");
            await useFilter(u, "Mobile", false);
        });
    },

    checks: {
        "with Mobile off, all 22 edges show": async (g) =>
            assert.equal(await g.session((s) => s.data.edges({ scope: "visible" }).length), 22),
    },

    pending: [
        waitsForEventLog(1, "Map session as case and touchpoint as activity", "import-an-event-log"),
        waitsForEventLog(2, "Discover the journey map", "derive-a-process-map"),
        {
            step: 4,
            action: "Collapse UI actions into a task group and expand it",
            reason: "shared step collapse-a-group is pending: only through the AI Assistant, which needs a cloud key; no visible control",
        },
        waitsForEventLog(5, "Share of journeys conforming to each designed journey", "overlay-conformance"),
    ],
    knownBugs: [],
};
