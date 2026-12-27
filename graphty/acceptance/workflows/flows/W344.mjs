/**
 * W344 Code-First Process Mining with PM4Py or bupaR: a directly-follows graph a script exported
 * (fixtures/process-dfg.csv) is the supported way in. It is loaded with its count as the weight,
 * drawn by the Layered engine top to bottom, its edges' width and label bound to count, and a
 * "Frequent" card keeps the edges with count 20 or more. The nodes' positions are read before the
 * card is added, so the check sees that filtering does not move what stays. XES import, variants,
 * handover networks and replay need an event log.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W344.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import {
    card,
    layered,
    loadProcessMap,
    looks,
    neverFalls,
    rowsOf,
    waitsForEventLog,
} from "../fixtures/process-map-state.mjs";

const FREQUENT = rowsOf("process-dfg.csv").filter((r) => Number(r.count) >= 20).length;
let before = null;

export default {
    id: "W344",
    name: "Code-First Process Mining with PM4Py or bupaR",
    data: "fixtures/process-dfg.csv (12 activities, 22 directly-follows edges; From from, To to, Weight count), directed",

    async prepare(p) {
        await loadProcessMap(p);
        await layered(p, "TB");
        await bindStyle(p, "edge.width", "count");
        await bindStyle(p, "edge.label", "count");
        before = await p.session((s) => Object.fromEntries(s.data.nodes().map((n) => [n.id, s.positions.get(n.id)])));
        await card(p, "Frequent", "edges", [{ op: "keep", rule: { kind: "range", attribute: "data.count", min: 20 } }]);
    },

    async walk() {},

    checks: {
        "only the edges with count 20 or more are shown": async (g) => {
            const r = await g.session((s) => ({
                summary: s.visibility.summary,
                counts: s.data.edges({ scope: "visible" }).map((e) => e.count),
            }));
            assert.equal(r.summary.visibleEdges, FREQUENT);
            assert.ok(
                r.counts.every((c) => c >= 20),
                JSON.stringify(r.counts),
            );
        },
        "the shown nodes stay where they were before the filter": async (g) => {
            const now = await g.session((s) =>
                Object.fromEntries(s.data.nodes({ scope: "visible" }).map((n) => [n.id, s.positions.get(n.id)])),
            );
            for (const [id, at] of Object.entries(now)) {
                assert.ok(
                    Math.abs(at.x - before[id].x) < 1e-6 && Math.abs(at.y - before[id].y) < 1e-6,
                    `${id} moved: ${JSON.stringify([before[id], at])}`,
                );
            }
        },
        "edge width never falls as count rises": async (g) => {
            const width = await looks(g, "edge", "edge.width");
            const counts = await g.session((s) => s.data.edges().map((e) => [e.id, e.count]));
            neverFalls(
                counts.map(([id, c]) => [c, width[id]]),
                "edge width by count",
            );
        },
        "each edge's label is its count": async (g) => {
            const wrong = await g.session((s) =>
                s.data
                    .edges()
                    .filter((e) => String(s.styles.explain({ edge: e.id }).merged["edge.label"]) !== String(e.count)),
            );
            assert.deepEqual(wrong, []);
        },
    },

    pending: [
        waitsForEventLog(1, "Load an XES file or event data frame", "import-an-event-log"),
        waitsForEventLog(3, "Clean cases and keep top-k variants", "list-process-variants"),
        waitsForEventLog(7, "Handover-of-work network from resources", "derive-a-process-map"),
        waitsForEventLog(8, "Animate the log", "replay-cases-on-the-map"),
    ],
    knownBugs: [],
};
