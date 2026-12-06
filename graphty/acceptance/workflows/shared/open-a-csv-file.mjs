/**
 * Open a CSV file from the start page: "Open a file" with an edge list loads at once, its From and
 * To guessed from the values; a table whose ends cannot be guessed loads as nodes and opens the Data
 * place, with the table dock maximized and the edge ends (Source and Target) to pick (design/user-research/app-coverage/
 * acceptance/common-functionality.md, "Open a CSV file from the start page").
 */
import assert from "node:assert/strict";

import { openFile } from "../steps.mjs";

export default {
    id: "open-a-csv-file",
    name: "Open a CSV file from the start page",
    cases: [
        {
            name: "an edge list whose From and To are guessed",
            async walk(u) {
                await u.step("Open a file, then friends.csv", () => openFile(u, "friends.csv"));
            },
            checks: {
                "one edge per row, 41, between the 20 people the rows name": async (g) =>
                    assert.deepEqual(
                        await g.session((s) => ({ nodes: s.data.nodes().length, edges: s.data.edges().length })),
                        { nodes: 20, edges: 41 },
                    ),
                "the edges run between the names in the rows (Ava to Ben first)": async (g) =>
                    assert.deepEqual(
                        await g.session((s) => {
                            const [first] = s.data.edges();
                            return [first.source, first.target];
                        }),
                        ["Ava", "Ben"],
                    ),
            },
        },
        {
            name: "a table whose ends are not guessed",
            async walk(u) {
                await u.step("Open a file, then club-years.csv", () =>
                    u.upload(u.page.getByRole("button", { name: /^Open a file/ }), "club-years.csv"),
                );
            },
            checks: {
                "the table's 4 rows load as 4 nodes and no edges": async (g) =>
                    assert.deepEqual(
                        await g.session((s) => ({ nodes: s.data.nodes().length, edges: s.data.edges().length })),
                        { nodes: 4, edges: 0 },
                    ),
                "the table dock is maximized": async (g) =>
                    assert.equal(
                        await g.page
                            .getByRole("button", { name: "Maximize table", exact: true })
                            .getAttribute("aria-pressed"),
                        "true",
                    ),
                "the Data place shows the Source and Target pickers for the edge ends": async (g) => {
                    const place = g.page.getByRole("region", { name: "Data place" });
                    for (const end of ["Source", "Target"])
                        assert.ok(
                            await place.getByRole("combobox", { name: end, exact: true }).isVisible(),
                            `the ${end} picker is shown in the Data place`,
                        );
                },
            },
        },
    ],
};
