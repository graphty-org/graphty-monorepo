/**
 * W341 Rule Compliance and Four-Eyes Check on a Process Map: only the path half runs. The
 * directly-follows graph fixtures/process-dfg.csv is opened as a plain CSV (its columns guessed)
 * and the shortest path from Approve to Ship is found with its style, the plain-graph form of
 * workflow step 2. Returning to the full log, the eventually-follows rule with a same-resource
 * condition, the matching cases and the segregation-of-duties rates all need an event log.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W341.
 */
import assert from "node:assert/strict";

import { layerMembers } from "../prepare-analysis.mjs";
import { latestPath } from "../prepare-data.mjs";
import { waitsForEventLog } from "../fixtures/process-map-state.mjs";

export default {
    id: "W341",
    name: "Rule Compliance and Four-Eyes Check on a Process Map",
    data: "fixtures/process-dfg.csv (12 activities, 22 directly-follows edges), opened as a CSV",

    async prepare(p) {
        await p.openFile("process-dfg.csv");
        // find-a-path: Approve to Ship, with the style the app's Shortest path passes
        await p.session(async (s) => {
            const run = s.runs.start(
                "shortest-path",
                { source: "Approve", target: "Ship" },
                { style: { name: "Shortest path" } },
            );
            await run;
            if (run.status !== "succeeded") throw new Error(`shortest-path ended ${run.status}`);
        });
    },

    async walk() {},

    checks: {
        "the path runs from Approve to Ship": async (g) => {
            const { nodes } = await latestPath(g);
            assert.equal(nodes[0], "Approve", nodes.join(" "));
            assert.equal(nodes.at(-1), "Ship", nodes.join(" "));
        },
        "the Shortest path layer paints exactly the path's nodes": async (g) => {
            const { nodes } = await latestPath(g);
            assert.deepEqual(await layerMembers(g, "Shortest path"), [...nodes].sort());
        },
    },

    pending: [
        waitsForEventLog(1, "Return to the full log with the map at full detail", "derive-a-process-map"),
        waitsForEventLog(
            3,
            "Turn the path into an eventually-follows rule with a same-resource condition",
            "filter-cases-by-rule",
        ),
        waitsForEventLog(4, "Copy matching cases into a named set and read each case", "drill-into-a-case"),
        waitsForEventLog(5, "Compare segregation-of-duties rates between segments", "filter-cases-by-rule"),
    ],
    knownBugs: [],
};
