/**
 * W1012 Reviewing a Potential Match and Correcting a Golden Record: system A's 10 customers are
 * open and system B's 8 are added; 5 of B's ids are also A's. The walk opens B's Join card, answers
 * Merge for the overlapping ids and takes B's email where both have one; 13 customers remain.
 * Duplicate suggestions, a per-pair decision, a stored "not a match", editing one value and
 * write-back are pending.
 *
 * The Join card is the source-steps experiment, which a run turns on with
 * `--features source-steps`. In a run without it the test has no walk and no checks, so the runner
 * reports its case pending (not a pass): the runner cannot yet open the app with an experiment for
 * one test (tracked as bug workflow-test-cannot-declare-features, #11728). With it, B is staged in the prepare (as "Open a file" stages a second file)
 * and left waiting for its Join card.
 *
 * Difference from the plan, from the source: select-by-source cannot be prepared after the walk, so
 * the check reads which nodes B supplied (session.data.sourcesOf, what the source rule selects).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W1012.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { fixturePath } from "../prepare-data.mjs";
import { place } from "../steps.mjs";

// The experiments this run opened the app with (run.mjs passes --features to every browser it starts).
const FEATURES = process.argv.includes("--features") ? process.argv[process.argv.indexOf("--features") + 1] : "";
const SOURCE_STEPS = FEATURES.split(",").includes("source-steps");

const B = "w1012-system-b.csv";
const NEEDS =
    "the plan runs with ?features=source-steps (its notes; the Join card), and the runner opens the app with no experiment unless the whole run is given --features source-steps (tracked as bug workflow-test-cannot-declare-features, #11728)";

const plain = {
    id: "W1012",
    name: "Reviewing a Potential Match and Correcting a Golden Record",
    data: "fixtures/w1012-system-a.csv (10 customers) and w1012-system-b.csv (8 customers, 5 ids shared)",

    async prepare(p) {
        await p.openFile("w1012-system-a.csv");
        assert.equal(await p.session((s) => s.data.nodes().length), 10, "system A opens as 10 customers");
    },

    pending: [
        {
            step: 1,
            action: "Pick up a queue of suggested duplicates with confidence",
            reason: "entity-resolution-review (missing): no duplicate suggestions or review queue",
        },
        {
            step: 4,
            action: "Keep separate the one pair that is a different person while merging the other 4",
            reason: "entity-resolution-review and match-decision-record (missing): the Join card takes one Merge or Keep separate answer per source, with no per-pair decision",
        },
        {
            step: 6,
            action: "Mark a pair 'not a match' so it stops reappearing, with who and when",
            reason: "match-decision-record (missing): no stored per-pair decision",
        },
        {
            step: 7,
            action: "Edit one wrong value on the merged record",
            reason: "in-place-data-editing (partial): the app has no control for it; shared step ask-the-assistant is pending: assistant only",
        },
        {
            step: 8,
            action: "Write the corrected golden record back to the hub, scoped to what the steward may see",
            reason: "permission-scoped-graph (missing): no write-back and no permission-scoped graph",
        },
        ...(SOURCE_STEPS
            ? []
            : [
                  {
                      step: 2,
                      action: "Open the second source's Join card matched on id and read the overlap question",
                      reason: NEEDS,
                  },
                  { step: 3, action: "Answer Merge for the overlapping ids", reason: NEEDS },
                  { step: 5, action: "Choose the winning email per conflicting attribute", reason: NEEDS },
              ]),
    ],
    knownBugs: [],
};

const joined = {
    ...plain,

    async prepare(p) {
        await plain.prepare(p);
        // add-a-second-source with source-steps on: B staged, waiting for its Join card
        await p.session(
            async (s, f) => {
                await s.data.stage(
                    { config: { file: new File([f.text], f.name, { type: "text/csv" }) }, name: f.name },
                    { guess: "values" },
                );
            },
            { name: B, text: readFileSync(fixturePath(B), "utf8") },
        );
    },

    async walk(u) {
        const ws = u.page.locator("dialog.jw-modal");
        await u.step("2. Open the second source's Join card matched on id and read the overlap question", async () => {
            await place(u, "Data");
            await u.page.getByRole("tab", { name: "Sources", exact: true }).click();
            // pick the staged source, then Join (Shift+J) opens the join workspace on it
            await u.page.getByRole("listitem", { name: B, exact: true }).getByText(B, { exact: true }).first().click();
            await u.key("Shift+J");
            await ws.waitFor();
            const joinType = ws
                .getByRole("textbox", { name: /^Join type/ })
                .or(ws.getByRole("combobox", { name: /^Join type/ }));
            if (await joinType.first().isVisible()) {
                await joinType.first().click();
                await u.page
                    .getByRole("option", { name: /^Merge/ })
                    .first()
                    .click();
            }
            await ws.getByText(/^Same .+\?$/).waitFor();
            await ws.getByText(/\b5 of 8\b/).waitFor();
        });
        await u.step("3. Answer Merge for the overlapping ids", async () => {
            await ws.getByRole("button", { name: "Merge", exact: true }).click();
        });
        await u.step("5. Choose the winning email per conflicting attribute", async () => {
            // the card's "Both have email" select: B's value wins
            await ws
                .getByRole("textbox", { name: "Both have email", exact: true })
                .or(ws.getByRole("combobox", { name: "Both have email", exact: true }))
                .first()
                .click();
            await u.page.getByRole("option", { name: /^Use incoming/ }).click();
            await ws.getByRole("button", { name: "Done", exact: true }).click();
            await ws.waitFor({ state: "hidden" });
        });
    },

    checks: {
        "one Merge answer leaves 10 + 8 - 5 = 13 customers": async (g) =>
            assert.equal(await g.session((s) => s.data.nodes().length), 13),
        "the 3 customers whose emails disagreed carry system B's email": async (g) => {
            const emails = await g.session((s) => ["CU01", "CU02", "CU03"].map((id) => s.data.node(id)?.email));
            assert.deepEqual(emails, ["c1@b.example", "c2@b.example", "c3@b.example"]);
        },
        "selecting by source w1012-system-b holds the 5 merged and the 3 new customers": async (g) => {
            const ids = await g.session(async (s, name) => {
                const key = s.data.sources().find((x) => x.name === name).key;
                await s.selection.apply(
                    {
                        scope: {
                            define: {
                                kind: "rule",
                                where: { kind: "source", sources: [key], side: "nodes" },
                                reading: "clipped",
                            },
                        },
                    },
                    "replace",
                    { cause: "user" },
                );
                return s.selection.nodes.map(String).sort();
            }, B);
            assert.deepEqual(ids, ["CU01", "CU02", "CU03", "CU04", "CU05", "CU11", "CU12", "CU13"]);
        },
    },
};

export default SOURCE_STEPS ? joined : plain;
