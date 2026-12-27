/**
 * Join an edge table between existing nodes: a second table whose rows name two nodes becomes edges
 * between them, through the join screen that Data place > Add source > File... opens
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Join an edge table between
 * existing nodes").
 *
 * players.csv is ten players (s01 to s10) and no edges; passes.csv is 18 rows of passes between them, one
 * of them to s11, who is not a player. team.csv and team-v2.csv are two versions of one network: the second
 * holds the first's 16 rows and 5 more, among the first's 12 people and two newcomers, Mo and Nia.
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

/** passes.csv's rows between two players (s11 is not one), as "from>to", sorted. */
const PLAYER_PASSES = readData("passes.csv")
    .trim()
    .split("\n")
    .slice(1)
    .map((row) => row.split(",").slice(0, 2).join(">"))
    .filter((pair) => !pair.includes("s11"))
    .sort();

/**
 * Data place > Add source > File..., the file chosen, and the join screen open on it.
 * @param u the user's hands
 * @param file the file
 * @returns the join screen, as a locator
 */
async function addFile(u, file) {
    await place(u, "Data");
    await u.click("Add source");
    await u.upload(u.page.getByRole("menuitem", { name: /^File/ }), file);
    const join = u.page.getByRole("region", { name: `Join ${file}` });
    await join.waitFor();
    return join;
}

/**
 * Every edge's ends, as "source>target" in the page.
 * @param s the session
 * @returns the pairs
 */
const pairs = (s) => s.data.edges().map((e) => `${String(e.source)}>${String(e.target)}`);

export default {
    id: "join-an-edge-table",
    name: "Join an edge table between existing nodes",
    cases: [
        {
            name: "per row",
            async walk(u) {
                await u.step("open players.csv", () => openFile(u, "players.csv"));
                await u.step(
                    "Add source > File... > passes.csv > Rows are Edges > 1 unknown end: Leave out > Join",
                    async () => {
                        const join = await addFile(u, "passes.csv");
                        await join
                            .getByRole("radiogroup", { name: "Rows are" })
                            .getByText("Edges", { exact: true })
                            .click();
                        // the row to s11, who is not a player, is the one unknown end
                        await join
                            .getByRole("radiogroup", { name: "1 unknown end" })
                            .getByText("Leave out", { exact: true })
                            .click();
                        await join.getByRole("button", { name: "Join", exact: true }).click();
                        await join.waitFor({ state: "detached" });
                    },
                );
            },
            checks: {
                "one edge per row between two players: exactly passes.csv's 17 such rows": async (g) =>
                    assert.deepEqual((await g.session(pairs)).sort(), PLAYER_PASSES),
                "no node is added for s11: the graph keeps its 10 players": async (g) =>
                    assert.equal(await g.session((s) => s.data.nodes().length), 10),
                "the players keep their names": async (g) =>
                    assert.equal(
                        await g.session((s) => s.data.nodes().find((n) => String(n.id) === "s01")?.name),
                        "Ana Torres",
                    ),
            },
        },
        {
            name: "union of two networks",
            async walk(u) {
                await u.step("open team.csv", () => openFile(u, "team.csv"));
                await u.step("Add source > File... > team-v2.csv > Add rows", async () => {
                    const join = await addFile(u, "team-v2.csv");
                    await join.getByRole("tab", { name: "Add rows", exact: true }).click();
                    await join.getByRole("button", { name: "Add as rows", exact: true }).click();
                    await join.waitFor({ state: "detached" });
                });
            },
            checks: {
                "the nodes are the union of both versions' people: 12 + Mo and Nia": async (g) =>
                    assert.equal(await g.session((s) => s.data.nodes().length), 14),
                "one edge per row of both files: 16 + 21": async (g) =>
                    assert.equal(await g.session((s) => s.data.edges().length), 37),
            },
        },
        ...["per pair with Sum", "per pair with Count"].map((name) => ({
            name,
            pending: [
                {
                    step: 1,
                    action: `Join workspace > edge table > Edges: Per pair (${name.slice(14)}): repeated rows for one pair fold into one edge whose value is their ${name.slice(14).toLowerCase()}`,
                    reason: "folding repeated rows into one edge per pair is offered only by the join workspace of the source-steps experiment (?features=source-steps), and the runner turns an experiment on for a whole run (--features), not for one test",
                },
            ],
        })),
    ],
};
