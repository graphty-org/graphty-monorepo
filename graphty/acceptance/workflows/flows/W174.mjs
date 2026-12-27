/**
 * W174 From a Historical Source to Node and Edge Tables (Manual Coding): a correspondents table and
 * a letters table coded from an archive, the unknown correspondent left out, a duplicate person
 * merged, the letters replaced by a corrected copy, and uncertain ties dashed. The walk reads one
 * letter's citation in the inspector: reading provenance is this workflow's own check.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W174.
 * Data: fixtures/correspondents-duplicate.csv is fixtures/correspondents.csv (12 people) with the
 * plan's 13th row, p01b "Alma  Reyes" (the name correspondents.csv already uses is kept for the
 * 12-row table other workflows read); fixtures/letters.csv and fixtures/letters-v2.csv.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { slashToFind } from "../steps.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const text = (name) => readFileSync(join(here, "../fixtures", name), "utf8");

/**
 * The inspector's region.
 * @param g the readers (or the hands)
 * @returns the inspector, as a locator
 */
const inspector = (g) => g.page.getByRole("complementary", { name: "Inspector" });

/**
 * The letter p01 -- p02, as a record.
 * @param g the readers
 * @returns the record
 */
const letter = (g) =>
    g.session((s) => s.data.edges().find((e) => [String(e.source), String(e.target)].sort().join() === "p01,p02"));

export default {
    id: "W174",
    name: "From a Historical Source to Node and Edge Tables (Manual Coding)",
    data: "fixtures/correspondents-duplicate.csv (13 rows, p01b repeats p01), fixtures/letters.csv (20 letters, row 20 names the unknown p13) and fixtures/letters-v2.csv (row 20 fixed, row 5 certainty 99)",

    async prepare(p) {
        await p.openFile("correspondents-duplicate.csv");
        await p.session(
            async (s, { letters, v2 }) => {
                const csv = (body, name) => ({ config: { file: new File([body], name, { type: "text/csv" }) }, name });
                const mapping = { rowsAre: "edges", source: "from", target: "to" };
                // add-a-second-source: the letters, between the people already there
                await s.data.import(csv(letters, "letters.csv"), { mode: "merge", directed: true, mapping });
                // fix-a-data-issue: the unknown end p13 left out
                for (const issue of s.data.issues().filter((i) => i.code === "unknown-end"))
                    await s.data.fix(issue, "leave-out");
                // merge-matching-nodes: p01b is p01
                await s.data.mergeNodes(["p01", "p01b"]);
                // replace-a-source-with-a-file: the corrected letters, as the app's Replace with file... does
                const key = s.data.sources().find((x) => x.name === "letters.csv").key;
                await s.data.replaceSource(key, csv(v2, "letters-v2.csv"), { mapping });
                // add-a-style-layer-with-a-condition: uncertain ties dashed
                await s.styles.add({
                    name: "Uncertain",
                    target: "edge",
                    selector: {
                        match: "rule",
                        where: {
                            kind: "any",
                            of: [
                                { kind: "range", attribute: "data.certainty", min: 99, max: 99 },
                                { kind: "range", attribute: "data.certainty", max: 79.99 },
                            ],
                        },
                    },
                    set: { "edge.style": "dash" },
                });
            },
            { letters: text("letters.csv"), v2: text("letters-v2.csv") },
        );
    },

    async walk(u) {
        await u.step("1. Read an edge's citation in the inspector", async () => {
            // Find lists an edge by its ends' names, joined as the inspector writes them (" -> " on
            // this directed graph), never by its ends' ids (FindBox.tsx, session.find)
            await slashToFind(u);
            await u.type("Alma Reyes -> Ben Okafor");
            await u.page
                .getByRole("listbox", { name: "Find results" })
                .getByRole("option", { name: "Alma Reyes -> Ben Okafor", exact: true })
                .click();
            await inspector(u).getByRole("tab", { name: "Values", exact: true }).click();
        });
    },

    checks: {
        "the inspector shows the letter's citation and date": async (g) => {
            const record = await letter(g);
            for (const column of ["citation", "date"]) {
                const shown = await inspector(g).getByRole("group", { name: column, exact: true }).innerText();
                assert.ok(
                    shown.includes(String(record[column]).slice(0, 10)),
                    `${column}: ${shown} has ${record[column]}`,
                );
            }
            assert.match(String(record.citation), /^Box \d+, f\. 1$/);
        },
        "12 people and 20 letters with no open issue; p01b is merged into p01": async (g) =>
            assert.deepEqual(
                await g.session((s) => ({
                    people: s.data.nodes().length,
                    p01b: s.data.nodes().some((n) => String(n.id) === "p01b"),
                    letters: s.data.edges().length,
                    issues: s.data.issues().map((i) => i.code),
                })),
                { people: 12, p01b: false, letters: 20, issues: [] },
            ),
        "after the replace, the 20th letter joins p03 and p12, and every letter carries its citation": async (g) => {
            const facts = await g.session((s) => ({
                row20: s.data
                    .edges()
                    .filter((e) => e.citation === "Box 2, f. 20")
                    .map((e) => `${e.source}-${e.target}`),
                cited: s.data.edges().every((e) => typeof e.citation === "string" && e.citation.startsWith("Box")),
            }));
            assert.deepEqual(facts, { row20: ["p03-p12"], cited: true });
        },
        "exactly the uncertain letters are dashed: row 5 (certainty 99) and rows 15-19": async (g) => {
            const rows = await g.session((s) =>
                s.data.edges().map((e) => ({
                    citation: e.citation,
                    style: s.styles.explain({ edge: e.id }).merged["edge.style"] ?? "solid",
                })),
            );
            const dashed = rows
                .filter((r) => r.style === "dash")
                .map((r) => Number(r.citation.split("f. ")[1]))
                .sort((a, b) => a - b);
            assert.deepEqual(dashed, [5, 15, 16, 17, 18, 19], JSON.stringify(rows));
            assert.ok(
                rows.every((r) => r.style === "dash" || r.style === "solid"),
                JSON.stringify(rows),
            );
        },
    },

    pending: [],
    knownBugs: [],
};
