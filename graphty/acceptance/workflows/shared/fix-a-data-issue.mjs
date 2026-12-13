/**
 * Fix a data issue: an issue graphty-element found on load is counted on the source's issues chip in
 * the Data place, and applying a fix it offers (or Ignore) settles it, and the graph changes as the
 * fix says (design/user-research/app-coverage/acceptance/common-functionality.md, "Fix a data issue").
 *
 * The data: crew-shifts-messy.csv (an edge list whose kind column has a padded " day" and a
 * "Night" beside "night", and Ana to Ben twice), crew-members.csv with crew-shifts.csv (the edges
 * name fay, who has no node row), and crew-members-repeated.csv with crew-shifts.csv (ben's row
 * twice, a row with no id).
 */
import assert from "node:assert/strict";

import { openFiles, place } from "../steps.mjs";

/**
 * Data, then the source's issues chip, which opens its list of issues.
 * @param u the user's hands
 */
async function openIssues(u) {
    await place(u, "Data");
    await u.click(u.page.getByRole("button", { name: /^\d+ issues? in / }));
}

/**
 * In the open issue list, one issue's fix, by the issue's words and the fix's word.
 * @param u the user's hands
 * @param issue the issue's label, as a pattern ("1 repeated edge")
 * @param fix the fix's word ("Merge")
 */
async function applyFix(u, issue, fix) {
    const choice = u.page.getByRole("radiogroup", { name: new RegExp(`^Fix: ${issue}`) });
    await choice.getByText(fix, { exact: true }).click();
}

/**
 * Runs in the page: the issues of one code, with whether each is open, ignored or fixed.
 * @param s the session
 * @param code the issue code
 * @returns each issue's status and fix
 */
function issuesOf(s, code) {
    return s.data
        .issues({ includeIgnored: true, includeFixed: true })
        .filter((i) => i.code === code)
        .map((i) => ({ status: i.status, fixedBy: i.fixedBy ?? null }));
}

/**
 * One fix of one issue in one file: open, list the issues, apply the fix.
 * @param name the case's name
 * @param data the files, or { files, where } when the issue is listed in the maximized table dock
 *   (where: "table"), as the issues no one source owns are (repeated edges); else the source's issues
 *   chip in the Data place lists it
 * @param issue the issue's label pattern
 * @param fix the fix's word
 * @param code the issue's code
 * @param fixCode the fix's code
 * @param changed what else the fix did, as named checks
 * @returns the case
 */
const fixCase = (name, data, issue, fix, code, fixCode, changed) => ({
    name,
    async walk(u) {
        const { files, where } = Array.isArray(data) ? { files: data, where: "chip" } : data;
        await u.step(`Open a file, then ${files.join(" and ")}`, () => openFiles(u, files));
        await (where === "chip"
            ? u.step("Data, then the source's issues chip", () => openIssues(u))
            : u.step("Maximize table: its issue list", () => u.click(u.button("Maximize table"))));
        await u.step(`${fix} on "${issue}"`, () => applyFix(u, issue, fix));
    },
    checks: {
        [`the ${code} issue is settled by ${fixCode}`]: async (g) =>
            assert.deepEqual(await g.session(issuesOf, code), [{ status: "fixed", fixedBy: fixCode }]),
        ...changed,
    },
});

const MESSY = ["crew-shifts-messy.csv"];
const UNKNOWN = ["crew-members.csv", "crew-shifts.csv"];
const REPEATED = ["crew-members-repeated.csv", "crew-shifts.csv"];

/**
 * Runs in the page: each edge's kind value, sorted.
 * @param s the session
 * @returns the values
 */
const kinds = (s) =>
    s.data
        .edges()
        .map((e) => e.kind)
        .sort((a, b) => String(a).localeCompare(String(b)));

export default {
    id: "fix-a-data-issue",
    name: "Fix a data issue",
    cases: [
        fixCase(
            "Add nodes (unknown edge ends)",
            UNKNOWN,
            "1 edge with an unknown target",
            "Add nodes",
            "unknown-end",
            "add-nodes",
            {
                "fay is a node of her own, and her shift is kept": async (g) =>
                    assert.deepEqual(
                        await g.session((s) => ({
                            fay: s.data.nodes().some((n) => n.id === "fay"),
                            edges: s.data.edges().length,
                        })),
                        { fay: true, edges: 7 },
                    ),
            },
        ),
        fixCase(
            "Remove nodes and edges (unknown edge ends)",
            UNKNOWN,
            "1 edge with an unknown target",
            "Remove nodes and edges",
            "unknown-end",
            "leave-out",
            {
                "fay and her shift are gone": async (g) =>
                    assert.deepEqual(
                        await g.session((s) => ({ nodes: s.data.nodes().length, edges: s.data.edges().length })),
                        { nodes: 5, edges: 6 },
                    ),
            },
        ),
        fixCase("Merge rows (repeated ids)", REPEATED, "1 repeated id", "Merge rows", "repeated-id", "merge-rows", {
            "ben's node takes his later row's values": async (g) =>
                assert.deepEqual(
                    await g.session((s) => {
                        const ben = s.data.nodes().find((n) => n.id === "ben");
                        return [ben.name, ben.team];
                    }),
                    ["Benjamin", "orange"],
                ),
        }),
        fixCase(
            "Merge (repeated edges)",
            { files: MESSY, where: "table" },
            "1 repeated edge",
            "Merge",
            "repeated-edge",
            "merge",
            {
                "Ana to Ben is one edge, 6 in all": async (g) =>
                    assert.equal(await g.session((s) => s.data.edges().length), 6),
            },
        ),
        fixCase(
            "Merge case (case variants)",
            MESSY,
            String.raw`\d+ case variants?`,
            "Merge case",
            "case-variant",
            "merge-case",
            {
                "every night shift is spelled night": async (g) =>
                    assert.ok(!(await g.session(kinds)).includes("Night")),
            },
        ),
        fixCase(
            "Trim (whitespace)",
            MESSY,
            String.raw`\d+ values? with padded spaces`,
            "Trim",
            "padded-space",
            "trim",
            {
                "no kind keeps its padding": async (g) =>
                    assert.ok((await g.session(kinds)).every((k) => k === String(k).trim())),
            },
        ),
        {
            name: "Ignore (a blank id)",
            async walk(u) {
                await u.step(`Open a file, then ${REPEATED.join(" and ")}`, () => openFiles(u, REPEATED));
                await u.step("Data, then the source's issues chip", () => openIssues(u));
                await u.step("Ignore the blank id", () =>
                    u.click(u.page.getByRole("button", { name: /^Ignore 1 blank id/ })),
                );
            },
            checks: {
                "the blank-id issue is ignored, not open": async (g) =>
                    assert.deepEqual(
                        await g.session((s) =>
                            s.data
                                .issues({ includeIgnored: true })
                                .filter((i) => i.code === "blank-id")
                                .map((i) => i.ignored),
                        ),
                        [true],
                    ),
            },
        },
        {
            name: "keep first is a repeated id's state, not a fix",
            async walk(u) {
                await u.step(`Open a file, then ${REPEATED.join(" and ")}`, () => openFiles(u, REPEATED));
                await u.step("Data, then the source's issues chip", () => openIssues(u));
            },
            checks: {
                "the repeated-id issue is open with Keep first as its current state": async (g) =>
                    assert.deepEqual(
                        await g.session((s) =>
                            s.data
                                .issues()
                                .filter((i) => i.code === "repeated-id")
                                .map((i) => i.current),
                        ),
                        ["keep-first"],
                    ),
                "ben keeps his first row": async (g) =>
                    assert.equal(await g.session((s) => s.data.nodes().find((n) => n.id === "ben").name), "Ben"),
                "the list shows Keep first chosen on the repeated id": async (g) =>
                    assert.ok(
                        await g.page
                            .getByRole("radiogroup", { name: /^Fix: 1 repeated id/ })
                            .getByRole("radio", { name: "Keep first" })
                            .isChecked(),
                    ),
            },
        },
    ],
};
