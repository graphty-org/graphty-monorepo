/**
 * W345 Conformance Checking Against a Discovered or Reference Model: only the reference model
 * opens. A yEd BPMN diagram of the order process (fixtures/reference-bpmn.graphml: 12 activities,
 * 14 sequence flows, yEd geometry) is opened as a GraphML file and its activities read. Discovering
 * a model from a log, the deviations, fitness and precision, the skipped activity's cases and replay
 * need an event log. yEd shapes and colors are drawn only with the file-styles experiment; the
 * counts do not need it.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W345.
 */
import assert from "node:assert/strict";

import { waitsForEventLog } from "../fixtures/process-map-state.mjs";

const ACTIVITIES = [
    "Approve",
    "Check credit",
    "Close",
    "End",
    "Invoice",
    "Pack",
    "Pay",
    "Pick",
    "Register",
    "Reject",
    "Ship",
    "Start",
];

export default {
    id: "W345",
    name: "Conformance Checking Against a Discovered or Reference Model",
    data: "fixtures/reference-bpmn.graphml (yEd BPMN diagram: 12 activities, 14 sequence flows)",

    async prepare(p) {
        await p.openFile("reference-bpmn.graphml");
    },

    async walk() {},

    checks: {
        "the reference model is 12 activities and 14 flows": async (g) =>
            assert.deepEqual(await g.session((s) => s.data.count()), { nodes: 12, edges: 14 }),
        "its activities carry their names": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes()
                        .map((n) => String(n.name))
                        .sort(),
                ),
                ACTIVITIES,
            ),
    },

    pending: [
        waitsForEventLog(1, "Import the log and discover a model", "derive-a-process-map"),
        waitsForEventLog(3, "Turn on deviations (log moves, model moves) on the model", "overlay-conformance"),
        waitsForEventLog(4, "Read fitness, precision or conformance rate", "overlay-conformance"),
        waitsForEventLog(5, "Select the most-skipped activity and open its cases", "drill-into-a-case"),
        waitsForEventLog(6, "Animate the log on the model", "replay-cases-on-the-map"),
    ],
    knownBugs: [],
};
