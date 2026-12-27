/**
 * Select or filter the nodes of one source: with two sources in one graph, a source's menu > Select nodes
 * selects exactly the nodes that came from it, and a filter step on Data source keeps exactly them
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Select or filter the nodes of one
 * source").
 *
 * The graph is team.csv (12 people) with friends.csv (20 other people) added to it as rows, so the two
 * sources share no node and each source's nodes are the names in its own file.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

import { filterDone, filterStep, openFile, place } from "../steps.mjs";

/**
 * A data file's text, from fixtures/ or else the design studio's files, as `u.file` finds it. (Importing
 * the runner from a test file would wait on the runner's own loading.)
 * @param name the file
 * @returns its text
 */
function readData(name) {
    const fixture = new URL(`../fixtures/${name}`, import.meta.url);
    return readFileSync(
        existsSync(fixture) ? fixture : new URL(`../../../../design/ui/studio/tool/files/${name}`, import.meta.url),
        "utf8",
    );
}

/**
 * The names a source,target CSV file mentions: its nodes.
 * @param file the file
 * @returns the names, sorted
 */
function namesIn(file) {
    const rows = readData(file).trim().split("\n").slice(1);
    return [...new Set(rows.flatMap((row) => row.split(",").slice(0, 2)))].sort();
}

const FRIENDS = namesIn("friends.csv");

/**
 * team.csv opened, then friends.csv added to it as rows: Data place > Add source > File..., then the join
 * screen's Add rows.
 * @param u the user's hands
 */
async function twoSources(u) {
    await u.step("open team.csv", () => openFile(u, "team.csv"));
    await u.step("Data place > Add source > File... > friends.csv, added as rows", async () => {
        await place(u, "Data");
        await u.click("Add source");
        await u.upload(u.page.getByRole("menuitem", { name: /^File/ }), "friends.csv");
        const join = u.page.getByRole("region", { name: "Join friends.csv" });
        await join.getByRole("tab", { name: "Add rows", exact: true }).click();
        await join.getByRole("button", { name: "Add as rows", exact: true }).click();
        await join.waitFor({ state: "detached" });
    });
}

/** The check that the graph holds both files' people. */
const bothIn = {
    "the graph holds team.csv's 12 people and friends.csv's 20": async (g) =>
        assert.equal(await g.session((s) => s.data.statistics({ scope: "all" }).nodeCount), 32),
};

export default {
    id: "select-by-source",
    name: "Select or filter the nodes of one source",
    cases: [
        {
            name: "Select nodes",
            async walk(u) {
                await twoSources(u);
                await u.step("friends.csv's menu > Select nodes", async () => {
                    await u.click("friends.csv menu");
                    await u.page.getByRole("menuitem", { name: "Select nodes", exact: true }).click();
                });
            },
            checks: {
                ...bothIn,
                "exactly friends.csv's 20 people are selected": async (g) =>
                    assert.deepEqual((await g.session((s) => [...s.selection.nodes].map(String))).sort(), FRIENDS),
            },
        },
        {
            name: "a filter step on source",
            async walk(u) {
                await twoSources(u);
                await u.step("Add filter > Data source > friends.csv > Done", async () => {
                    // with two sources each has its own "Add filter"; the last is the one for every source
                    await u.page.getByRole("button", { name: "Add filter", exact: true }).last().click();
                    await filterStep(u, "Data source");
                    await u.page
                        .getByRole("group", { name: "Data source values" })
                        .last()
                        .getByRole("checkbox", { name: /^friends\.csv, / })
                        .click();
                    await filterDone(u);
                });
            },
            checks: {
                ...bothIn,
                "exactly friends.csv's 20 people are shown": async (g) =>
                    assert.deepEqual((await g.session((s) => [...s.visibility.nodes].map(String))).sort(), FRIENDS),
            },
        },
    ],
};
