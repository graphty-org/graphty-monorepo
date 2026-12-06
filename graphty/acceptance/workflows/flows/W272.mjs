/**
 * W272 Check a Sampled Training Graph or Split: a machine-learning engineer checks one sampled
 * mini-batch for leakage: keeping only the validation and test edges shows which target edges feed
 * message passing, moving the timeline's window end to the seed's prediction time shows which of
 * them is also from the future, and the verdict goes in a note on the seed. Marking each edge
 * against its own seed's time is pending.
 * Data: fixtures/minibatch-nodes.csv (seed s0, hop-1 n1-n4, hop-2 n5-n12; n7 is val and n11 test)
 * and fixtures/minibatch-edges.csv (12 directed edges dated 2024-01-01 to 2024-01-12; n2->n7 is a
 * val edge of 2024-01-05 and n4->n11 a test edge of 2024-01-12). The prediction time is 2024-01-10.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W272.
 */
import assert from "node:assert/strict";

import { bind, loadTables } from "../fixtures/prepared-state.mjs";
import { addNote, canvasTool, filterDone, filterValues, findNode, newFilter } from "../steps.mjs";

const VERDICT = "LEAK: n2->n7 val target in message passing; n4->n11 test target after t";
const PREDICTION = Date.parse("2024-01-10T00:00:00Z");
const DAY = 24 * 3600 * 1000;

/**
 * The open filter card's first Value step on an edge column. The attribute list names the column
 * twice on an edge card, once under Data (the edges' own) and once under "Nodes (edge ends)"; the
 * step is on the edges' own.
 * @param u the user's hands
 * @param column the column
 */
async function edgeValueStep(u, column) {
    await u.page
        .getByRole("dialog", { name: /^Filters/ })
        .getByRole("button", { name: "Value", exact: true })
        .click();
    await u.page
        .getByRole("listbox", { name: "Attributes" })
        .getByRole("group", { name: "Data", exact: true })
        .getByRole("option", { name: new RegExp(`^${column}(,|$)`) })
        .click();
}

export default {
    id: "W272",
    name: "Check a Sampled Training Graph or Split",
    data: "fixtures/minibatch-nodes.csv (Key: id) and fixtures/minibatch-edges.csv (From: source, To: target), directed",

    async prepare(p) {
        await p.openFile("minibatch-nodes.csv");
        await loadTables(
            p,
            "minibatch-nodes.csv",
            "minibatch-edges.csv",
            { key: "id", source: "source", target: "target" },
            { directed: true, unmatched: "leave-out" },
        );
        // apply-a-layout: rings around the seed (radial takes a root and no seed)
        await p.session(async (s) => {
            await s.layout.set("radial", { options: { root: "s0" } });
            await s.layout.settle();
        });
        await bind(p, { channel: "node.color", column: "hop" });
        await bind(p, { channel: "edge.color", column: "split" });
        // declare-a-field-role: the edges' time, read as dates
        await p.session((s) => s.time.setField({ edges: { start: "data.time" } }, { asDates: true }));
    },

    async walk(u) {
        await u.step(
            "1. Keep only validation and test edges, the ones that must never feed message passing",
            async () => {
                await newFilter(u, "edges");
                await edgeValueStep(u, "split");
                await filterValues(u, "split", ["val", "test"]);
                await filterDone(u);
            },
        );
        await u.step("2. Open the Timeline and move the window end to the seed's prediction time", async () => {
            // the Timeline canvas tool: T toggles the dock only once the keyboard has left every field (shared/declare-a-field-role.mjs)
            await u.click(canvasTool(u, "Timeline"));
            const end = u.page.getByRole("region", { name: "Timeline" }).getByRole("slider", { name: "Window end" });
            await end.focus();
            await u.key("End");
            // counted work: the thumb moves one bin, an hour here (the edges' bins are hourly), per press;
            // at most the hours the twelve days of edges span
            for (
                let presses = 0;
                presses < 12 * 24 &&
                !/\b(Jan(uary)?\s+10|2024-01-10)\b/.test((await end.getAttribute("aria-valuetext")) ?? "");
                presses++
            )
                await u.key("ArrowLeft");
        });
        await u.step("4. Record the verdict as a note on the seed", async () => {
            await findNode(u, "s0");
            await addNote(u, VERDICT);
        });
    },

    checks: {
        "the split card keeps exactly the val and test edges n2->n7 and n4->n11": async (g) => {
            const card = await g.session((s) => {
                const c = s.visibility.conditions[0];
                const counts = s.visibility.conditionCounts().find((x) => x.id === c?.id);
                return {
                    count: s.visibility.conditions.length,
                    rule: JSON.stringify(c?.rule),
                    on: c?.on,
                    edges: counts?.edges && { matched: counts.edges.matched, total: counts.edges.total },
                };
            });
            assert.equal(card.count, 1);
            assert.equal(card.on, true);
            assert.match(card.rule, /split/);
            assert.match(card.rule, /"val"/);
            assert.match(card.rule, /"test"/);
            assert.doesNotMatch(card.rule, /"train"/);
            assert.deepEqual(card.edges, { matched: 2, total: 12 });
        },
        "the timeline window ends at the prediction time, 2024-01-10": async (g) => {
            const to = await g.session((s) => s.visibility.window?.to);
            // the window is half-open, [from, to): its last included instant is on the prediction day
            const last = (typeof to === "number" ? to : Date.parse(to)) - 1;
            assert.ok(last >= PREDICTION && last < PREDICTION + DAY, `window end ${to}`);
        },
        "under the window n2->n7 stays shown and n4->n11 is hidden": async (g) => {
            // a time window never narrows scope "visible" (the filter's edges); it hides by drawing:
            // the Timeline's layer for what lies outside the window sets edge.visible false
            const shown = await g.session((s) =>
                s.data
                    .edges({ scope: "visible" })
                    .filter((e) => s.styles.explain({ edge: e.id }).merged["edge.visible"] !== false)
                    .map((e) => `${e.source}->${e.target}`),
            );
            assert.deepEqual(shown, ["n2->n7"]);
        },
        "one note on s0 records the verdict naming both leaks": async (g) => {
            const notes = await g.session((s) => s.notes.list().map((n) => ({ text: n.text, targets: n.targets })));
            assert.equal(notes.length, 1, JSON.stringify(notes));
            assert.match(notes[0].text, /^LEAK/);
            assert.match(notes[0].text, /n2->n7/);
            assert.match(notes[0].text, /n4->n11/);
            assert.match(JSON.stringify(notes[0].targets), /"s0"/);
        },
    },

    pending: [
        {
            step: 3,
            action: "Mark each edge as before or after its own seed's prediction time",
            reason: "capability temporal-analysis (missing): the timeline has one global window, no per-seed time rule",
        },
    ],
    knownBugs: [],
};
