/**
 * W339 Build an Event Log from Source Tables: a case table and an event table become one table of
 * cases, each carrying its events. Only the source-table half runs: the case table is opened, the
 * events are joined onto the cases (one-to-many, so each event column becomes a list per case) and
 * the join report says how many events name a case the table does not hold. Choosing the case
 * notion, turning a timestamp into an activity and reading one case's history wait for event-log
 * import.
 *
 * The plan's cases.csv and events.csv names are taken in fixtures/ by other tests' data, so the
 * files are fixtures/service-cases.csv (40 cases) and fixtures/case-events.csv (300 events, 5 of
 * them on cases C091..C095), made by fixtures/make-notes-process-and-review-tables.mjs. The join
 * is made as the join screen makes one (session.data.prepare onto the graph, then load with the
 * join); its report is the one the screen shows, read before the load.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W339.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { fixturePath } from "../prepare-data.mjs";

const EVENTS = "case-events.csv";
const rows = readFileSync(fixturePath(EVENTS), "utf8")
    .trim()
    .split("\n")
    .slice(1)
    .map((l) => l.split(","));
/** Events per case in the file, for the cases the case table holds. */
const perCase = {};
for (const [, c] of rows) if (/^C0[0-4]\d$/.test(c)) perCase[c] = (perCase[c] ?? 0) + 1;
let report = null;

export default {
    id: "W339",
    name: "Build an Event Log from Source Tables",
    data: "fixtures/service-cases.csv (40 cases, Key case_id) and fixtures/case-events.csv (300 events, 5 on unknown cases)",

    async prepare(p) {
        await p.openFile("service-cases.csv");
        report = await p.session(
            async (s, f) => {
                const draft = await s.data.prepare(
                    { config: { file: new File([f.text], f.name) }, name: f.name },
                    { onto: "graph" },
                );
                const join = {
                    keys: [{ file: "case_id", graph: "id" }],
                    shape: "node-values",
                    columns: ["event_id", "activity", "timestamp"],
                    aggregate: { event_id: "list", activity: "list", timestamp: "list" },
                    unmatchedRows: "leave-out",
                };
                const r = structuredClone(draft.joinReport(join));
                await draft.load({ join });
                return { notInGraph: r.notInGraph, repeatedKeys: r.repeatedKeys, matched: r.matched };
            },
            { name: EVENTS, text: readFileSync(fixturePath(EVENTS), "utf8") },
        );
        assert.equal(await p.session((s) => s.data.nodes().length), 40, "the case table is 40 cases");
    },

    async walk() {},

    checks: {
        "the join report counts the 5 events whose case is not in the table": async () =>
            assert.equal(report.notInGraph, 5, JSON.stringify(report)),
        "the join report counts the cases with several events": async () =>
            assert.equal(
                report.repeatedKeys,
                Object.values(perCase).filter((n) => n > 1).length,
                JSON.stringify(report),
            ),
        "each case carries the list of its events, 295 in all": async (g) => {
            const lists = await g.session((s) =>
                s.data.nodes().map((n) => [String(n.id), Array.isArray(n.event_id) ? n.event_id.length : n.event_id]),
            );
            for (const [id, count] of lists) assert.equal(count, perCase[id], `${id}: ${count}`);
            assert.equal(
                lists.reduce((sum, [, n]) => sum + n, 0),
                295,
            );
        },
    },

    pending: [
        {
            step: 3,
            action: "Choose the case-notion columns, activity and timestamp roles",
            reason: "shared step import-an-event-log is pending: event-log import and process-map derivation are missing in both the app and graphty-element",
        },
        {
            step: 4,
            action: "Turn a timestamp column on the case row into its own activity",
            reason: "shared step import-an-event-log is pending: event-log import and process-map derivation are missing in both the app and graphty-element",
        },
        {
            step: 6,
            action: "Open one case's event history to compare with the source system",
            reason: "shared step drill-into-a-case is pending: event-log import and process-map derivation are missing in both the app and graphty-element",
        },
    ],
    knownBugs: [],
};
