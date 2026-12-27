/**
 * Find a node: the Graph place's Find box finds nodes by name, by a whole value (exact:), by a
 * pattern (regex:), in one attribute (<attribute>:) or by a rule (= column op value), and Enter
 * selects what it found (design/user-research/app-coverage/acceptance/common-functionality.md,
 * "Find a node").
 */
import assert from "node:assert/strict";

import { openFile, openSample, selectWhere, slashToFind } from "../steps.mjs";

/**
 * "/" to the Find box, the text typed, then Enter once the box has found it: Enter picks the first
 * row of the list, or runs a pattern or rule once the line under the box says Enter will.
 * @param u the user's hands
 * @param text what the user types
 * @param ready what shows once the find is ready: the name of the list's first row, or "hint" for the line
 */
async function find(u, text, ready) {
    await slashToFind(u);
    await u.type(text);
    const row = u.page.getByRole("listbox", { name: "Find results" }).getByRole("option").first();
    await (
        ready === "hint"
            ? u.page.getByText(/press Enter to select/i).first()
            : row.and(u.page.getByRole("option", { name: ready, exact: true }))
    ).waitFor();
    await u.key("Enter");
}

/**
 * The checks of a find that selects exactly the nodes a test picks from the records.
 * @param what what is selected, in words
 * @param picks whether a node record should be selected
 * @returns the checks
 */
const selects = (what, picks) => ({
    [`the selection is ${what}`]: async (g) => {
        const { selected, records } = await g.session((s) => ({
            selected: s.selection.nodes.map(String),
            records: s.data.nodes(),
        }));
        const expected = records.filter((n) => picks(n)).map((n) => String(n.id));
        assert.ok(expected.length > 0, "the data holds what the find looks for");
        assert.deepEqual(selected.sort(), expected.sort());
    },
});

export default {
    id: "find-a-node",
    name: "Find a node",
    cases: [
        {
            name: "by name",
            async walk(u) {
                await u.step("open the Les Miserables sample", () => openSample(u, "Les Miserables"));
                await u.step("Find, Javert, Enter", () => find(u, "Javert", "Javert"));
            },
            checks: {
                ...selects("Javert", (n) => n.name === "Javert"),
                "the inspector shows Javert": async (g) =>
                    assert.equal(await g.page.getByRole("heading", { name: "Javert", level: 2 }).count(), 1),
            },
        },
        {
            name: "exact:",
            async walk(u) {
                await u.step("open the Les Miserables sample", () => openSample(u, "Les Miserables"));
                // plain "Thenardier" also finds MmeThenardier; exact: finds only the whole value
                await u.step("Find, exact:Thenardier, Enter", () => find(u, "exact:Thenardier", "Thenardier"));
            },
            checks: selects("Thenardier alone", (n) => n.name === "Thenardier"),
        },
        {
            name: "regex:",
            async walk(u) {
                await u.step("open the Les Miserables sample", () => openSample(u, "Les Miserables"));
                await u.step("Find, regex:^Mme, Enter", () => find(u, "regex:^Mme", "hint"));
            },
            checks: selects("every node whose name starts with Mme", (n) => String(n.name).startsWith("Mme")),
        },
        {
            name: "attribute:",
            async walk(u) {
                await u.step("open volunteers.graphml", () => openFile(u, "volunteers.graphml"));
                await u.step("Find, role:board, then its Values row", () => selectWhere(u, "role", "board"));
            },
            checks: selects("every board member", (n) => n.role === "board"),
        },
        {
            name: "a rule",
            async walk(u) {
                await u.step("open volunteers.graphml", () => openFile(u, "volunteers.graphml"));
                await u.step("Find, =hours >= `20`, Enter", () => find(u, "=hours >= `20`", "hint"));
            },
            checks: selects("every volunteer with 20 or more hours", (n) => n.hours >= 20),
        },
    ],
};
