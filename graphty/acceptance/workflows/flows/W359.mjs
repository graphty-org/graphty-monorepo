/**
 * W359 Root Cause Analysis of Slow or Deviating Cases: only the selection runs. The
 * directly-follows graph fixtures/process-dfg.csv is opened as a CSV and the slow stretch Pick,
 * Pack, Ship is selected; graphty-element's selection statistics describe it. The reference set,
 * the ranked case-attribute drivers and the decision tree need an event log.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W359.
 */
import assert from "node:assert/strict";

import { selectNodes } from "../prepare-analysis.mjs";
import { waitsForEventLog } from "../fixtures/process-map-state.mjs";

export default {
    id: "W359",
    name: "Root Cause Analysis of Slow or Deviating Cases",
    data: "fixtures/process-dfg.csv (12 activities, 22 directly-follows edges), opened as a CSV",

    async prepare(p) {
        await p.openFile("process-dfg.csv");
        await selectNodes(p, ["Pick", "Pack", "Ship"]);
    },

    async walk() {},

    checks: {
        "the selection statistics describe Pick, Pack and Ship": async (g) => {
            const st = await g.session(async (s) => {
                const r = await s.selection.statistics();
                return { nodes: r.nodes, inducedEdges: r.inducedEdges, cutEdges: r.cutEdges, degree: r.degree };
            });
            // Pick -> Pack and Pack -> Ship inside; Approve -> Pick, Check credit -> Pick, Check
            // credit -> Pack, Check credit -> Ship and Ship -> Invoice cross out of it
            assert.deepEqual(st, { nodes: 3, inducedEdges: 2, cutEdges: 5, degree: { min: 3, max: 3 } });
        },
    },

    pending: [
        waitsForEventLog(1, "Define the reference set (all cases or a period)", "derive-a-process-map"),
        {
            ...waitsForEventLog(4, "Rank case attributes by influence with case counts and significance"),
            reason: "case-attribute-drivers missing: event-log import and process-map derivation are missing in both the app and graphty-element",
        },
        {
            ...waitsForEventLog(5, "Decision tree over attributes"),
            reason: "case-attribute-drivers missing: event-log import and process-map derivation are missing in both the app and graphty-element",
        },
    ],
    knownBugs: [],
};
