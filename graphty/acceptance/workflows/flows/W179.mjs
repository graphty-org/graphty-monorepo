/**
 * W179 Uncertainty, Provenance and Two-Mode Data in a Historical Database: letters as statements
 * from two sources, each with a certainty and a citation; uncertain statements dashed and a card
 * that keeps only the certain ones; a time window over 1650-1700. The walk reads one letter's
 * source in the inspector: reading provenance is this workflow's purpose.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W179.
 * Corrections to the plan: its phase 2 (the person-person projection of the Davis Southern Women
 * sample) needs a second base open in a fresh page and the source-steps experiment, which a
 * workflow test does not have (one test, one page, one base open, run without experiments). The
 * plan lists no step for it, so it is not run and not reported; the shared tests open-a-sample and
 * project-shared-value-edges cover its parts. From the source: the time window never hides anything
 * (graphty-element/src/session/visibility/VisibilityApi.ts), so the window's statements are the
 * shown edges not outside it.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { slashToFind } from "../steps.mjs";

const here = dirname(fileURLToPath(import.meta.url));

const inspector = (g) => g.page.getByRole("complementary", { name: "Inspector" });

export default {
    id: "W179",
    name: "Uncertainty, Provenance and Two-Mode Data in a Historical Database",
    data: "fixtures/letters.csv (20 statements: certainty, citation) and fixtures/letters-b.csv (5 statements, certainty 50-90)",

    async prepare(p) {
        await p.openFile("letters.csv");
        await p.session(
            async (s, second) => {
                await s.config.set({ data: { directed: true } });
                // add-a-second-source
                const file = new File([second], "letters-b.csv", { type: "text/csv" });
                await s.data.import(
                    { config: { file }, name: file.name },
                    { mode: "merge", directed: true, mapping: { rowsAre: "edges", source: "from", target: "to" } },
                );
                // add-a-filter-card: the certain statements
                await s.visibility.addCondition({
                    effect: "keep",
                    rule: { kind: "range", attribute: "data.certainty", min: 80 },
                    name: "Certain",
                });
                // add-a-style-layer-with-a-condition: the uncertain ones dashed
                await s.styles.add({
                    name: "Uncertain",
                    target: "edge",
                    selector: { match: "rule", where: { kind: "range", attribute: "data.certainty", max: 79.99 } },
                    set: { "edge.style": "dash" },
                });
                // declare-a-field-role (time) and move-the-timeline-window
                await s.time.setField({ edges: { start: "data.date" } }, { asDates: true });
                await s.time.window({ from: "1650-01-01", to: "1700-01-01" });
            },
            readFileSync(join(here, "../fixtures/letters-b.csv"), "utf8"),
        );
    },

    async walk(u) {
        await u.step("1. Read an item's source", async () => {
            await slashToFind(u);
            await u.type("p02");
            await u.page
                .getByRole("listbox", { name: "Find results" })
                .getByRole("option", { name: "p01 -> p02", exact: true })
                .click();
            await inspector(u).getByRole("tab", { name: "Values", exact: true }).click();
        });
    },

    checks: {
        "the inspector shows the letter's citation and certainty and names its source file": async (g) => {
            const record = await g.session((s) =>
                s.data.edges().find((e) => String(e.source) === "p01" && String(e.target) === "p02"),
            );
            for (const column of ["citation", "certainty"]) {
                const shown = await inspector(g).getByRole("group", { name: column, exact: true }).innerText();
                assert.ok(shown.includes(String(record[column])), `${column}: ${shown} has ${record[column]}`);
            }
            assert.match(await inspector(g).innerText(), /letters\.csv/);
        },
        "with Certain on, no shown statement is under 80; with it off, exactly those under 80 are dashed": async (
            g,
        ) => {
            const facts = await g.session(async (s) => {
                const card = s.visibility.conditions.find((c) => c.name === "Certain");
                const shownLow = s.data.edges({ scope: "visible" }).filter((e) => e.certainty < 80).length;
                await s.visibility.updateCondition(card.id, { on: false });
                const rows = s.data.edges({ scope: "visible" }).map((e) => ({
                    low: e.certainty < 80,
                    style: s.styles.explain({ edge: e.id }).merged["edge.style"] ?? "solid",
                }));
                await s.visibility.updateCondition(card.id, { on: true });
                return { shownLow, rows };
            });
            assert.equal(facts.shownLow, 0);
            assert.equal(facts.rows.length, 25);
            assert.ok(facts.rows.some((r) => r.low));
            assert.ok(
                facts.rows.every((r) => (r.low ? r.style === "dash" : r.style === "solid")),
                JSON.stringify(facts.rows),
            );
        },
        "every statement records which of the two sources it came from": async (g) => {
            const sources = await g.session((s) =>
                s.data
                    .sources()
                    .map((x) => [x.name, x.counts.edges])
                    .sort(),
            );
            assert.deepEqual(sources, [
                ["letters-b.csv", 5],
                ["letters.csv", 20],
            ]);
        },
        "the time window is 1650 to 1700 and shows every shown statement dated in it": async (g) => {
            const facts = await g.session(async (s) => {
                const outside = await s.scope.resolve({
                    define: { kind: "rule", where: { kind: "state", state: "outsideWindow" }, reading: "clipped" },
                });
                const shown = s.data.edges({ scope: "visible" });
                return {
                    window: [
                        new Date(s.time.current.from).getUTCFullYear(),
                        new Date(s.time.current.to).getUTCFullYear(),
                    ],
                    shown: shown.length,
                    inWindow: shown
                        .filter((e) => !outside.edges.has(e.id))
                        .map((e) => Number(String(e.date).slice(0, 4))),
                };
            });
            assert.deepEqual(facts.window, [1650, 1700]);
            // every letter in the fixtures is dated 1650-1699, so every shown one is in the window
            assert.ok(facts.shown > 0, JSON.stringify(facts));
            assert.equal(facts.inWindow.length, facts.shown, JSON.stringify(facts));
            assert.ok(
                facts.inWindow.every((year) => year >= 1650 && year <= 1699),
                JSON.stringify(facts),
            );
        },
    },

    pending: [],
    knownBugs: [
        {
            check: "the inspector shows the letter's citation and certainty and names its source file",
            bug: 11540,
        },
    ],
};
