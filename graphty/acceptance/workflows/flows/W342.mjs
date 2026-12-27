/**
 * W342 Object-Centric Process Exploration in an Enterprise Platform: only the object-type pattern
 * runs. The directly-follows graph fixtures/process-dfg.csv is opened as a CSV and its edges' line
 * pattern is bound to object_type (order, item, delivery), so the type reads without color; the
 * walk shows the legend. Loading object types, building a lead-object log, the multi-object map
 * and its KPIs need an event log.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W342.
 */
import assert from "node:assert/strict";

import { legendNames, showLegend } from "../prepare-analysis.mjs";
import { bindStyle } from "../prepare-data.mjs";
import { oneLookPerValue } from "../fixtures/prepared-state.mjs";
import { looks, waitsForEventLog } from "../fixtures/process-map-state.mjs";

export default {
    id: "W342",
    name: "Object-Centric Process Exploration in an Enterprise Platform",
    data: "fixtures/process-dfg.csv (12 activities, 22 directly-follows edges, object_type order | item | delivery), opened as a CSV",

    async prepare(p) {
        await p.openFile("process-dfg.csv");
        await bindStyle(p, "edge.style", "object_type");
    },

    async walk(u) {
        await u.step("4. Show the legend so object type reads without color", () => showLegend(u));
    },

    checks: {
        "each object type has its own line pattern": async (g) =>
            oneLookPerValue(g, { kind: "edge", column: "object_type", channel: "edge.style" }, 3),
        "the object types share one edge color": async (g) =>
            assert.equal(new Set(Object.values(await looks(g, "edge", "edge.color"))).size, 1),
        "the legend names the three object types": async (g) => {
            const block = await g.session((s) => s.styles.legend().find((b) => b.channel === "edge.style"));
            assert.deepEqual(block?.swatches.map((w) => String(w.value)).sort(), ["delivery", "item", "order"]);
            await legendNames(g, ["order", "item", "delivery"]);
        },
    },

    pending: [
        waitsForEventLog(1, "Load object types, event types and relationships", "import-an-event-log"),
        waitsForEventLog(2, "Build an event log around a lead object and preview", "import-an-event-log"),
        waitsForEventLog(3, "Explore the multi-object map with per-type sliders", "derive-a-process-map"),
        waitsForEventLog(5, "Pick KPIs (case frequency, throughput time, variants)", "list-process-variants"),
    ],
    knownBugs: [],
};
