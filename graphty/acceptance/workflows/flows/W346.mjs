/**
 * W346 Clinical Pathway Analysis from EHR Data: synthetic patients with their admissions, and the
 * reader's check that nothing leaves the machine. The patient table is opened and the admissions
 * joined onto it (one-to-many, so each admission column becomes a list per patient). A record of
 * every request the page makes is started before the patient file is opened; the walk reads the
 * privacy chip, and the check finds no request carrying a patient or admission id. Choosing the
 * case notion, the pathway map, replay and guideline checks need an event log; code consolidation
 * feeds only that log and is not prepared.
 *
 * Data: fixtures/patients.csv (P001..P050) and fixtures/admissions.csv (A001..A120, every patient
 * with at least one).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W346.
 */
import assert from "node:assert/strict";

import { fileArg, rowsOf, waitsForEventLog } from "../fixtures/process-map-state.mjs";

const ADMISSIONS = rowsOf("admissions.csv");
const PER_PATIENT = {};
for (const r of ADMISSIONS) PER_PATIENT[r.patient_id] = (PER_PATIENT[r.patient_id] ?? 0) + 1;
/** Every request the page made: its address and body. */
const requests = [];
let report = null;

export default {
    id: "W346",
    name: "Clinical Pathway Analysis from EHR Data",
    data: "fixtures/patients.csv (50 patients, Key patient_id) with fixtures/admissions.csv joined on patient_id (120 admissions, lists per patient)",

    async prepare(p) {
        p.page.on("request", (r) => requests.push({ url: r.url(), body: r.postData() ?? "" }));
        await p.openFile("patients.csv");
        report = await p.session(async (s, f) => {
            const draft = await s.data.prepare(
                { config: { file: new File([f.text], f.name) }, name: f.name },
                { onto: "graph" },
            );
            const join = {
                keys: [{ file: "patient_id", graph: "id" }],
                shape: "node-values",
                columns: ["admission_id", "code", "admitted"],
                aggregate: { admission_id: "list", code: "list", admitted: "list" },
            };
            const r = draft.joinReport(join);
            await draft.load({ join });
            return { matched: r.matched, notInGraph: r.notInGraph, repeatedKeys: r.repeatedKeys };
        }, fileArg("admissions.csv"));
    },

    async walk(u) {
        await u.step("7. Confirm the processing stays local", () =>
            u.page.getByRole("button", { name: "Local only", exact: true }).hover(),
        );
    },

    checks: {
        "each patient carries the list of their admissions": async (g) => {
            const lists = await g.session((s) =>
                s.data.nodes().map((n) => [String(n.id), [n.admission_id].flat().length]),
            );
            assert.equal(lists.length, 50);
            for (const [id, n] of lists) assert.equal(n, PER_PATIENT[id], id);
        },
        "the join report counts the patients with several admissions": async () =>
            assert.equal(
                report.repeatedKeys,
                Object.values(PER_PATIENT).filter((n) => n > 1).length,
                JSON.stringify(report),
            ),
        "the privacy chip reads Local only, and resting on it says the files stay on this computer": async (g) => {
            assert.ok(await g.page.getByRole("button", { name: "Local only", exact: true }).isVisible());
            const tip = await g.page.getByRole("tooltip").innerText();
            assert.match(tip, /^(Nothing is sent|Your files stay on this computer)/, tip);
        },
        "no request carried a patient or admission id": async () => {
            const leaked = requests.filter(
                (r) => /\b(P0\d\d|A\d{3})\b/.test(r.body) || /\b(P0\d\d|A\d{3})\b/.test(decodeURIComponent(r.url)),
            );
            assert.deepEqual(leaked, []);
        },
    },

    pending: [
        waitsForEventLog(3, "Choose the case notion and repair timestamps, flagging tied ones", "import-an-event-log"),
        waitsForEventLog(4, "Map with frequency on nodes and performance on edges", "derive-a-process-map"),
        waitsForEventLog(5, "Animate in relative mode", "replay-cases-on-the-map"),
        waitsForEventLog(6, "Check guideline rules against the log", "overlay-conformance"),
    ],
    knownBugs: [],
};
