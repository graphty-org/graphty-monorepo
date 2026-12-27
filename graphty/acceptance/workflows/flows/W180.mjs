/**
 * W180 Review Machine-Extracted Historical Ties (NER and LLM Extraction): ties a tool extracted from
 * a text, two spellings of William Penn merged, only confident ties kept, ties the language model
 * inferred dashed. The walk reads one tie's evidence in the inspector and flags it with an error
 * note: reviewing evidence and flagging what was read is this workflow's purpose. Measuring
 * extraction precision and recall is not in the app.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W180.
 */
import assert from "node:assert/strict";

import { slashToFind } from "../steps.mjs";

const inspector = (g) => g.page.getByRole("complementary", { name: "Inspector" });

/**
 * The tie William Penn -> George Fox, as a record.
 * @param g the readers
 * @returns the record
 */
const tie = (g) =>
    g.session((s) =>
        s.data.edges().find((e) => String(e.source) === "William Penn" && String(e.target) === "George Fox"),
    );

export default {
    id: "W180",
    name: "Review Machine-Extracted Historical Ties (NER and LLM Extraction)",
    data: "fixtures/extracted-ties.csv (15 directed ties: type, confidence, page, method; rows 14-15 spell 'Wm. Penn')",

    async prepare(p) {
        await p.openFile("extracted-ties.csv");
        await p.session(async (s) => {
            await s.config.set({ data: { directed: true } });
            // fix-a-data-issue: none expected; an unknown end here would be a load error
            const ends = s.data.issues().filter((i) => i.code === "unknown-end");
            if (ends.length > 0) throw new Error(`unexpected unknown ends: ${JSON.stringify(ends)}`);
            // merge-matching-nodes: two spellings of one person
            await s.data.mergeNodes(["William Penn", "Wm. Penn"]);
            // add-a-filter-card
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "range", attribute: "data.confidence", min: 0.5 },
                name: "Confident",
            });
            // add-a-style-layer-with-a-condition
            await s.styles.add({
                name: "Inferred",
                target: "edge",
                selector: { match: "rule", where: { kind: "categories", attribute: "data.method", values: ["llm"] } },
                set: { "edge.style": "dash" },
            });
        });
    },

    async walk(u) {
        await u.step("1. Read an edge's evidence", async () => {
            await slashToFind(u);
            await u.type("George Fox");
            await u.page
                .getByRole("listbox", { name: "Find results" })
                .getByRole("option", { name: "William Penn -> George Fox", exact: true })
                .click();
            await inspector(u).getByRole("tab", { name: "Values", exact: true }).click();
        });
        await u.step("2. Flag an error on an edge", async () => {
            await u.key("n");
            await u.page.getByRole("textbox", { name: "Note", exact: true }).click();
            await u.type("Wrong relation type");
            await u.page.getByRole("textbox", { name: "Tags", exact: true }).click();
            await u.type("error");
            await u.key("Enter");
            // the tags' suggestion list covers Save note until it closes
            await u.key("Escape");
            await u.click("Save note");
        });
    },

    checks: {
        "the inspector shows the tie's page, method and confidence": async (g) => {
            const record = await tie(g);
            for (const column of ["page", "method", "confidence"]) {
                const shown = await inspector(g).getByRole("group", { name: column, exact: true }).innerText();
                assert.ok(shown.includes(String(record[column])), `${column}: ${shown} has ${record[column]}`);
            }
        },
        "the error note sits on that tie, and the Notes place lists it": async (g) => {
            const facts = await g.session((s) => {
                const edge = s.data
                    .edges()
                    .find((e) => String(e.source) === "William Penn" && String(e.target) === "George Fox");
                const note = s.notes.list().find((n) => n.text === "Wrong relation type");
                // a note saves an edge by its ends (s.notes.savedTarget), not by its session id
                return { tags: note?.tags, targets: note?.targets, saved: s.notes.savedTarget({ edge: edge.id }) };
            });
            assert.deepEqual(facts.tags, ["error"]);
            assert.ok(facts.saved, "the tie is in the graph");
            assert.deepEqual(facts.targets, [facts.saved]);
            assert.equal(
                await g.page
                    .getByRole("list", { name: "Notes" })
                    .getByRole("listitem", { name: "Wrong relation type", exact: true })
                    .count(),
                1,
            );
        },
        "Wm. Penn is merged into William Penn": async (g) =>
            assert.deepEqual(
                await g.session((s) => ["William Penn", "Wm. Penn"].filter((id) => s.data.node(id) !== undefined)),
                ["William Penn"],
            ),
        "the shown ties are the 10 with confidence 0.5 or more": async (g) => {
            const shown = await g.session((s) => s.data.edges({ scope: "visible" }).map((e) => e.confidence));
            assert.equal(shown.length, 10, JSON.stringify(shown));
            assert.ok(shown.every((c) => c >= 0.5));
        },
        "exactly the 5 ties the language model inferred are dashed": async (g) => {
            // every tie, shown or not: the Confident card hides three of the five inferred ones
            const rows = await g.session((s) =>
                s.data.edges({ scope: "graph" }).map((e) => ({
                    method: e.method,
                    style: s.styles.explain({ edge: e.id }).merged["edge.style"] ?? "solid",
                })),
            );
            assert.equal(rows.filter((r) => r.style === "dash").length, 5, JSON.stringify(rows));
            assert.ok(
                rows.every((r) => (r.method === "llm" ? r.style === "dash" : r.style === "solid")),
                JSON.stringify(rows),
            );
        },
    },

    pending: [
        {
            step: 3,
            action: "Measure extraction error on a sample",
            reason: "pending: element-only (shared step check-result-stability)",
        },
    ],
    knownBugs: [],
};
