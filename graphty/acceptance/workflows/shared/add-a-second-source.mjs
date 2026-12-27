/**
 * Add a second source: with a graph open, Data place > Sources "Add source" > File... adds another file.
 * Without the source-steps experiment the file opens the join screen, whose choice (Join, Add rows) adds it
 * as a second source (design/user-research/app-coverage/acceptance/common-functionality.md, "Add a second
 * source").
 */
import assert from "node:assert/strict";

import { openFile, place } from "../steps.mjs";

/**
 * Data place > Add source > File..., the file chosen, then one of the join screen's tabs and its button.
 * @param u the user's hands
 * @param file the second file
 * @param how the join screen's tab ("Join" or "Add rows")
 * @param button the tab's button ("Join" or "Add as rows")
 */
async function addFile(u, file, how, button = how) {
    await place(u, "Data");
    await u.click("Add source");
    await u.upload(u.page.getByRole("menuitem", { name: /^File/ }), file);
    const join = u.page.getByRole("region", { name: `Join ${file}` });
    await join.getByRole("tab", { name: how, exact: true }).click();
    await join.getByRole("button", { name: button, exact: true }).click();
    await join.waitFor({ state: "detached" });
}

/**
 * The checks that both files are listed as sources, in the element and in the Data place.
 * @param first the first file
 * @param second the second file
 * @returns the checks
 */
const bothListed = (first, second) => ({
    [`the element lists ${first} and ${second} as two sources`]: async (g) => {
        const sources = await g.session((s) => s.data.sources().map((x) => ({ key: x.key, name: x.name })));
        assert.deepEqual(
            sources.map((x) => x.name),
            [first, second],
        );
        assert.equal(new Set(sources.map((x) => x.key)).size, 2, "each source has its own key");
    },
    [`the Data place lists ${first} and ${second}`]: async (g) => {
        const list = g.page.getByRole("list", { name: "Data sources" });
        for (const name of [first, second])
            assert.equal(await list.getByRole("listitem", { name, exact: true }).count(), 1, name);
    },
});

export default {
    id: "add-a-second-source",
    name: "Add a second source",
    cases: [
        {
            name: "second CSV table",
            async walk(u) {
                await u.step("open messages.csv", () => openFile(u, "messages.csv"));
                await u.step("Add source > File... > people.csv > Join", () => addFile(u, "people.csv", "Join"));
            },
            checks: {
                ...bothListed("messages.csv", "people.csv"),
                "people.csv's 12 rows are read, and the graph keeps messages.csv's 13 nodes and 23 edges": async (g) =>
                    assert.deepEqual(
                        await g.session((s) => ({
                            people: s.data.sources().find((x) => x.name === "people.csv")?.counts,
                            graph: [s.data.nodes().length, s.data.edges().length],
                        })),
                        { people: { nodes: 12, edges: 0 }, graph: [13, 23] },
                    ),
            },
        },
        {
            name: "second graph file",
            async walk(u) {
                await u.step("open team.csv", () => openFile(u, "team.csv"));
                await u.step("Add source > File... > friends.csv > Add rows > Add as rows", () =>
                    addFile(u, "friends.csv", "Add rows", "Add as rows"),
                );
            },
            checks: {
                ...bothListed("team.csv", "friends.csv"),
                "the graph holds both files: 12 + 20 nodes and 16 + 41 edges": async (g) =>
                    assert.deepEqual(await g.session((s) => [s.data.nodes().length, s.data.edges().length]), [32, 57]),
            },
        },
        {
            name: "staged in the Sources list",
            pending: [
                {
                    step: 1,
                    action: "Add source > File...: the file arrives staged in the Sources list and is drawn as its own nodes until joined",
                    reason: "the app stages a second source only with the source-steps experiment (?features=source-steps), and the runner turns an experiment on for a whole run (--features), not for one test",
                },
            ],
        },
    ],
};
