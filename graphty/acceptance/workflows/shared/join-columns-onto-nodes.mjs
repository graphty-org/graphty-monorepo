/**
 * Join a table's columns onto nodes: a second table's columns attach to the nodes whose id matches its key
 * column, through the join screen that Data place > Add source > File... opens
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Join a table's columns onto
 * nodes").
 *
 * The graph is messages.csv: 23 emails among people p01 to p13. people.csv names and teams p01 to p12;
 * people-and-visitors.csv adds two visitors, p14 and p15, who sent no email.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

import { openFile, place } from "../steps.mjs";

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
 * A CSV file's rows, as objects by its header.
 * @param file the file
 * @returns the rows
 */
function rowsOf(file) {
    const [head, ...rows] = readData(file).trim().split("\n");
    const columns = head.split(",");
    return rows.map((row) => Object.fromEntries(row.split(",").map((v, i) => [columns[i], v])));
}

const PEOPLE = rowsOf("people.csv");

/**
 * messages.csv opened, then the table added through Add source > File... and joined with the join
 * screen's own suggestion (its id column matched to the node ids), once the screen shows the counts it
 * should: its Matches list reads each of `counts`, and a row that matches no node is left out.
 * @param u the user's hands
 * @param table the table
 * @param counts the words of each count the Matches list shows, such as "12 matched"
 */
async function joinTable(u, table, counts) {
    await u.step("open messages.csv", () => openFile(u, "messages.csv"));
    await u.step(`Data place > Add source > File... > ${table} > Join`, async () => {
        await place(u, "Data");
        await u.click("Add source");
        await u.upload(u.page.getByRole("menuitem", { name: /^File/ }), table);
        const join = u.page.getByRole("region", { name: `Join ${table}` });
        const matches = join.getByRole("list", { name: "Matches" });
        for (const count of counts) await matches.getByText(count, { exact: true }).waitFor();
        // the choice is a segmented control, whose radio input is visually hidden: wait for it checked, not shown
        if (counts.some((count) => count.endsWith("not in graph")))
            await matches.getByRole("radio", { name: "Leave out", checked: true }).waitFor({ state: "attached" });
        await join.getByRole("button", { name: "Join", exact: true }).click();
        await join.waitFor({ state: "detached" });
    });
}

/** The checks every case shares: the 12 people carry their columns, p13 carries none. */
const joined = {
    "each of the 12 matched nodes carries its row's name and team": async (g) => {
        const nodes = await g.session(
            (s, ids) => s.data.nodes().filter((n) => ids.includes(String(n.id))),
            PEOPLE.map((p) => p.id),
        );
        assert.deepEqual(
            nodes
                .map((n) => ({ id: String(n.id), name: n.name, team: n.team }))
                .sort((a, b) => a.id.localeCompare(b.id)),
            PEOPLE,
        );
    },
    "p13, who is in no row, carries no name or team": async (g) => {
        const p13 = await g.session((s) => s.data.nodes().find((n) => String(n.id) === "p13"));
        assert.ok(p13, "p13 is still a node");
        assert.equal(p13?.name, undefined);
        assert.equal(p13?.team, undefined);
    },
};

export default {
    id: "join-columns-onto-nodes",
    name: "Join a table's columns onto nodes",
    cases: [
        {
            name: "one key, all matched",
            async walk(u) {
                await joinTable(u, "people.csv", ["12 matched"]);
            },
            checks: {
                ...joined,
                "the graph keeps its 13 nodes and 23 edges": async (g) =>
                    assert.deepEqual(await g.session((s) => [s.data.nodes().length, s.data.edges().length]), [13, 23]),
            },
        },
        {
            name: "some unmatched (left out)",
            async walk(u) {
                await joinTable(u, "people-and-visitors.csv", ["12 matched", "2 not in graph"]);
            },
            checks: {
                ...joined,
                "the two visitors' rows, matching no node, are left out: the graph keeps its 13 nodes": async (g) => {
                    const ids = await g.session((s) => s.data.nodes().map((n) => String(n.id)));
                    assert.equal(ids.length, 13);
                    assert.ok(!ids.includes("p14") && !ids.includes("p15"), "no node for p14 or p15");
                },
            },
        },
        {
            name: "one-to-many (repeated keys reduced to a list or a count)",
            pending: [
                {
                    step: 1,
                    action: "Join a table whose key repeats, its repeated rows reduced to a list or a count per column",
                    reason: "reducing repeated keys to a list or a count is offered only by the join workspace of the source-steps experiment (?features=source-steps; the app's join screen without it keeps the first row or both), and the runner turns an experiment on for a whole run (--features), not for one test",
                },
            ],
        },
    ],
};
