/**
 * W340 First Process Map, Bottleneck and Handover View: only the drawing half runs. A
 * directly-follows graph exported by a process-mining script (fixtures/process-dfg.csv, 12
 * activities, 22 edges, no cycle) stands in for the map the app would derive from an event log;
 * it is loaded with its count as the weight and drawn by the Tree layout's Layered engine top to
 * bottom, so Start is drawn on the first rank and End on the last. Every step that reads the log
 * (import, the derived map, detail sliders, variants, slow cases, the bottleneck, replay and the
 * handover map) waits for event-log import.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W340.
 */
import assert from "node:assert/strict";

import { layered, loadProcessMap, waitsForEventLog } from "../fixtures/process-map-state.mjs";

export default {
    id: "W340",
    name: "First Process Map, Bottleneck and Handover View",
    data: "fixtures/process-dfg.csv (12 activities, 22 directly-follows edges; From from, To to, Weight count), directed",

    async prepare(p) {
        await loadProcessMap(p);
        await layered(p, "TB");
    },

    async walk() {},

    checks: {
        "the layout is the Layered engine": async (g) =>
            assert.equal(await g.session((s) => s.layout.id), "graphviz-dot"),
        "Start is drawn on the first rank and End on the last": async (g) => {
            const y = await g.session((s) =>
                Object.fromEntries(s.data.nodes().map((n) => [n.id, s.positions.get(n.id).y])),
            );
            const others = Object.entries(y)
                .filter(([id]) => id !== "Start" && id !== "End")
                .map(([, v]) => v);
            const down = others.every((v) => y.Start > v && y.End < v);
            const up = others.every((v) => y.Start < v && y.End > v);
            assert.ok(down || up, `Start ${y.Start}, End ${y.End}, others ${others}`);
        },
    },

    pending: [
        waitsForEventLog(
            1,
            "Open the event log and map columns to case, activity, timestamp, resource",
            "import-an-event-log",
        ),
        waitsForEventLog(2, "Read the derived process map with start and end and frequencies", "derive-a-process-map"),
        waitsForEventLog(4, "Lower the paths and activities sliders", "set-process-detail"),
        waitsForEventLog(5, "Read case duration distribution and variant list", "list-process-variants"),
        waitsForEventLog(6, "Filter cases with duration above a threshold into a named set", "drill-into-a-case"),
        waitsForEventLog(7, "Switch to performance view and name the bottleneck edge", "derive-a-process-map"),
        waitsForEventLog(8, "Animate cases along the map", "replay-cases-on-the-map"),
        waitsForEventLog(9, "Make role the node attribute to see handovers", "derive-a-process-map"),
    ],
    knownBugs: [],
};
