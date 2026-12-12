/**
 * W347 Object-Centric Event Log Exploration (OCEL 2.0): only the pattern and the neighborhood run.
 * The directly-follows graph fixtures/process-dfg.csv is opened as a CSV, its edges' line pattern
 * bound to object_type, and the canvas filtered to Approve and its neighbors; the walk shows the
 * legend. Loading an OCEL 2.0 log, the object-centric discovery and flattening on one object type
 * need an event log.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W347.
 */
import assert from "node:assert/strict";

import { legendNames, showLegend } from "../prepare-analysis.mjs";
import { bindStyle } from "../prepare-data.mjs";
import { oneLookPerValue } from "../fixtures/prepared-state.mjs";
import { rowsOf, shown, waitsForEventLog } from "../fixtures/process-map-state.mjs";

/** Approve and every activity one edge away, in either direction, from the file. */
const AROUND = [
    ...new Set([
        "Approve",
        ...rowsOf("process-dfg.csv")
            .filter((r) => r.from === "Approve" || r.to === "Approve")
            .map((r) => (r.from === "Approve" ? r.to : r.from)),
    ]),
].sort();

export default {
    id: "W347",
    name: "Object-Centric Event Log Exploration (OCEL 2.0)",
    data: "fixtures/process-dfg.csv (12 activities, 22 directly-follows edges, object_type order | item | delivery), opened as a CSV",

    async prepare(p) {
        await p.openFile("process-dfg.csv");
        await bindStyle(p, "edge.style", "object_type");
        // filter-to-a-neighborhood: Approve, one hop
        await p.session((s) =>
            s.visibility.addCondition({
                effect: "keep",
                name: "Neighbors of Approve",
                rule: { kind: "neighborhood", seeds: ["Approve"], depth: 1 },
            }),
        );
    },

    async walk(u) {
        await u.step("3. Show the legend for the edge object types", () => showLegend(u));
    },

    checks: {
        "each object type has its own line pattern": async (g) =>
            oneLookPerValue(g, { kind: "edge", column: "object_type", channel: "edge.style" }, 3),
        "the legend names the three object types": async (g) => legendNames(g, ["order", "item", "delivery"]),
        "only Approve and its neighbors are shown": async (g) => assert.deepEqual(await shown(g), AROUND),
    },

    pending: [
        waitsForEventLog(1, "Load an OCEL 2.0 log and read object-type summary", "import-an-event-log"),
        waitsForEventLog(2, "Discover the object-centric DFG", "derive-a-process-map"),
        waitsForEventLog(4, "Flatten on one object type and compare counts", "derive-a-process-map"),
    ],
    knownBugs: [],
};
