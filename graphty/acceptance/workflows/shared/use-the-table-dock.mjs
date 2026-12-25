/**
 * Use the Table dock: Table (Shift+T) lists the nodes with their columns; a header click sorts, a
 * row click selects its node, a node selected on the canvas is selected in the table, and a
 * column's header menu renames it or the Columns menu hides it
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Use the Table dock").
 */
import assert from "node:assert/strict";

import { canvasTool, centerNode, clickCanvasCenter, openFile } from "../steps.mjs";

const VOLUNTEERS = "volunteers.graphml";

/**
 * Open volunteers.graphml, then Table on the canvas toolbar.
 * @param u the user's hands
 */
async function openTable(u) {
    await u.step(`open ${VOLUNTEERS}`, () => openFile(u, VOLUNTEERS));
    await u.step("Table", async () => {
        await canvasTool(u, "Table").click();
        await u.page.getByRole("grid", { name: "Nodes" }).waitFor();
    });
}

/**
 * The Nodes table's header cell for a column.
 * @param page the page
 * @param column the column's name
 * @returns the header cell, as a locator
 */
const header = (page, column) =>
    page.getByRole("grid", { name: "Nodes" }).getByRole("columnheader", { name: new RegExp(String.raw`\b${column}$`) });

/**
 * A row's key cell in the Nodes table, by the node's id.
 * @param page the page
 * @param id the node's id
 * @returns the row header, as a locator
 */
const rowOf = (page, id) => page.getByRole("grid", { name: "Nodes" }).getByRole("rowheader", { name: id, exact: true });

export default {
    id: "use-the-table-dock",
    name: "Use the Table dock",
    cases: [
        {
            name: "sort",
            async walk(u) {
                await openTable(u);
                await u.step("hours' header", () => header(u.page, "hours").getByRole("button").first().click());
            },
            checks: {
                "the hours column is sorted, highest first": async (g) =>
                    assert.equal(await header(g.page, "hours").getAttribute("aria-sort"), "descending"),
                "the rows drawn follow hours, highest first": async (g) => {
                    const drawn = await g.page
                        .getByRole("grid", { name: "Nodes" })
                        .getByRole("rowheader")
                        .allInnerTexts();
                    const hours = await g.session((s) =>
                        Object.fromEntries(s.data.nodes().map((n) => [String(n.id), Number(n.hours)])),
                    );
                    const expected = Object.keys(hours).sort((a, b) => hours[b] - hours[a]);
                    assert.ok(drawn.length >= 5, `rows drawn: ${drawn.join(", ")}`);
                    assert.deepEqual(
                        drawn.map((id) => hours[id]),
                        expected.slice(0, drawn.length).map((id) => hours[id]),
                    );
                },
            },
        },
        {
            name: "select from table",
            async walk(u) {
                await openTable(u);
                await u.step("click the row of v05", () => rowOf(u.page, "v05").click());
            },
            checks: {
                "the selection is v05": async (g) =>
                    assert.deepEqual(await g.session((s) => s.selection.nodes.map(String)), ["v05"]),
            },
        },
        {
            name: "select on canvas shows in table",
            async walk(u) {
                await openTable(u);
                // A GraphML file names its nodes by a label field; this one has none (its people's
                // names are a plain name column), so the inspector and Find call each node by its id.
                await u.step(
                    "Find v05 (Priya Nair): it is centered; Camera > Focus selected off; select v01 (Maria Lopez) from Find",
                    () => centerNode(u, "v05", "v01"),
                );
                await u.step("click Priya Nair on the canvas", () => clickCanvasCenter(u));
            },
            checks: {
                "the selection is Priya Nair (v05)": async (g) =>
                    assert.deepEqual(await g.session((s) => s.selection.nodes.map(String)), ["v05"]),
                "her row is selected in the table, and no other": async (g) => {
                    const selected = await g.page
                        .getByRole("grid", { name: "Nodes" })
                        .getByRole("row", { selected: true })
                        .getByRole("rowheader")
                        .allInnerTexts();
                    assert.deepEqual(selected, ["v05"]);
                },
            },
        },
        {
            name: "rename a column",
            async walk(u) {
                await openTable(u);
                await u.step("role's header menu, Rename..., position, Enter", async () => {
                    await header(u.page, "role").getByTestId("data-table-header-menu").click();
                    await u.page.getByRole("menuitem", { name: /^Rename/ }).click();
                    await u.page.getByRole("textbox", { name: "Column name" }).waitFor();
                    await u.key("ControlOrMeta+a");
                    await u.type("position");
                    await u.key("Enter");
                });
            },
            checks: {
                "the nodes carry position, not role": async (g) =>
                    assert.deepEqual(
                        await g.session((s) => {
                            const n = s.data.nodes().find((x) => String(x.id) === "v01");
                            return [n.position, "role" in n];
                        }),
                        ["board", false],
                    ),
                "the table's header reads position": async (g) =>
                    assert.equal(await header(g.page, "position").count(), 1),
            },
        },
        {
            name: "hide a column",
            async walk(u) {
                await openTable(u);
                await u.step("Columns, phone off", async () => {
                    await u.page.getByRole("button", { name: /^Columns:/ }).click();
                    await u.page.getByRole("menuitemcheckbox", { name: "phone", exact: true }).click();
                    await u.key("Escape");
                });
            },
            checks: {
                "the phone column is not drawn": async (g) => assert.equal(await header(g.page, "phone").count(), 0),
                "the other columns still are": async (g) => assert.equal(await header(g.page, "hours").count(), 1),
            },
        },
    ],
};
