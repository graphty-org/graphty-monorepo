// Chapter 8, Data management: Tom Hanks and three of his films, read from Neo4j's public movies demo
// database with a Cypher query in setup. Those four first nodes are orange (a layer made from the
// selection, "First query"); everything an expansion brings keeps the default blue, so the new nodes
// read as new. Films are labeled by title, people by name (a live "born > 0" layer, renamed "People",
// so whoever an expansion brings in is named). On camera the hand right-clicks The Green Mile,
// Expand..., Expand: its cast and director come in from the server; then it expands Tom Hanks the
// same way and the rest of his films come in. (A double-click on a node, the source's Expand on
// double-click, zoomed the camera to the node in a dry run and fetched nothing, so both expansions
// use the menu.) Needs the internet (demo.neo4jlabs.com). The demo's read-only login is Neo4j's
// published one (movies / movies), typed in setup into the Connection popout; no secret from .env.
//
// New nodes appear at their places at once (no glide from the seed: the Force row has no Transition
// to slow; app defect, reported), and the canvas reframes to the grown graph.
import { labelPixels } from "../r2-2-alzheimer/alz.js";
import { focusOff } from "../r6-1-basics/basics.js";
import { hideLegend, inspector, networkForm, nodeBox, nodeWhere, REST } from "./data.js";

const DEMO = "movies"; // Neo4j's public demo: database, user and password are all "movies"
const QUERY =
    "MATCH (p:Person {name: 'Tom Hanks'})-[r:ACTED_IN]->(m:Movie) " +
    "WHERE m.title IN ['The Green Mile', 'Apollo 13', 'Cast Away'] RETURN p, r, m";
const PEOPLE = "born > 0";

/**
 * Everything's row once it counts n or more nodes.
 * @param page - the Playwright page
 * @param n - the fewest nodes
 * @returns the row's locator
 */
const atLeast = (page, n) =>
    page.getByRole("treeitem", {
        name: new RegExp(
            String.raw`^Everything, .*\b(${Array.from({ length: 60 - n }, (_, i) => n + i).join("|")}) nodes\b`,
        ),
    });

/**
 * A node label from a column on the layer the inspector shows, in sans screen pixels (setup only).
 * @param page - the Playwright page
 * @param column - the column ("title")
 */
async function labelFrom(page, column) {
    await inspector(page).getByRole("tab", { name: "Style" }).click();
    await inspector(page).getByRole("button", { name: "Add to node text" }).click();
    await page.getByRole("menuitem", { name: "Label", exact: true }).click();
    await page
        .getByRole("dialog", { name: "Label" })
        .getByRole("option", { name: new RegExp(String.raw`^${column}\b`) })
        .first()
        .click();
    await page.keyboard.press("Escape");
    await labelPixels(page, 16, { sans: true });
}

/**
 * Rename a style layer through its row menu (setup only).
 * @param page - the Playwright page
 * @param row - the layer's row
 * @param name - the new name
 */
async function renameRow(page, row, name) {
    await row.click();
    await page.keyboard.press("Shift+F10");
    await page.getByRole("menu").getByRole("menuitem", { name: "Rename", exact: true }).click();
    const input = page.locator("input:focus");
    await input.fill(name);
    await input.press("Enter");
    await page.getByRole("treeitem", { name: new RegExp(`^${name}, `) }).waitFor();
}

/**
 * The orange fill on the layer the inspector shows (setup only).
 * @param page - the Playwright page
 */
async function orange(page) {
    await inspector(page).getByRole("button", { name: "Add to node fill" }).click();
    await page.getByRole("menuitem", { name: "Solid", exact: true }).click();
    const color = inspector(page)
        .getByRole("textbox", { name: /^Node color/ })
        .first();
    await color.fill("F97316");
    await color.press("Enter");
}

/** Empty canvas near its top right: the wheel zooms about the cursor, so zooming out here lifts the lowest nodes. */
const TOP_RIGHT = { x: 1520, y: 130, width: 80, height: 60 };

/**
 * A wheel turn out over the canvas's top right, after the app reframes the grown graph: the
 * reframe leaves the lowest nodes under the canvas toolbar (as ready2D's Fit does), and zooming out
 * about a point high on the canvas lifts them clear of it.
 * @param h - the hand
 */
async function notchOut(h) {
    await h.scroll(TOP_RIGHT, 150, { ms: 300 });
    await h.app.settled();
}

export default {
    id: "data-expand-node",
    chapter: 8,
    caption: "Pull in a node's neighbors on demand",
    async setup(h) {
        const { page } = h;
        const form = await networkForm(h, "Neo4j");
        await form.getByRole("textbox", { name: "Endpoint" }).fill("https://demo.neo4jlabs.com:7473/");
        await form.getByRole("button", { name: "More settings" }).click();
        await page.getByRole("menu").getByText("Connection", { exact: true }).click();
        const conn = page.getByRole("dialog", { name: "Connection" });
        for (const k of ["User", "Password", "Database"]) await conn.getByLabel(k, { exact: true }).fill(DEMO);
        await form.getByRole("textbox", { name: "Query" }).fill(QUERY);
        await form.getByRole("button", { name: "Load" }).click();
        await page
            .getByText(/\b4 nodes, 3 edges\b/)
            .first()
            .waitFor();
        await h.app.closeToast();
        await page.getByRole("button", { name: "Graph", exact: true }).click();
        await page.getByRole("treeitem", { name: /^Everything, / }).click();
        await labelFrom(page, "title");
        // people: the find box's rule, kept as a layer (it stays live, so people an expansion brings join it)
        const find = page.getByRole("combobox", { name: "Find" });
        await find.fill(PEOPLE);
        await page.getByRole("option", { name: /^born > 0/ }).waitFor();
        await find.press("Enter");
        await inspector(page).getByRole("button", { name: "Node actions" }).click();
        await page.getByRole("menuitem", { name: "New layer from selection" }).click();
        const people = page.getByRole("treeitem", { name: /^born above 0, / });
        await people.waitFor();
        await page.getByRole("button", { name: "Clear search" }).click();
        await renameRow(page, people, "People");
        await page.getByRole("treeitem", { name: /^People, / }).click();
        await labelFrom(page, "name");
        // the first four nodes: a layer from the selection (their ids), orange; new nodes stay blue
        const tree = page.getByRole("tree", { name: "Style layers" });
        const before = new Set(await tree.getByRole("treeitem").allInnerTexts());
        const ids = await page.evaluate(() =>
            globalThis.document
                .querySelector("graphty-element")
                .getNodes()
                .map((n) => n.id),
        );
        await focusOff(page); // a click on a node would fly the camera to it
        await h.app.ready2D();
        await page.keyboard.down("Shift");
        for (const id of ids) {
            const b = await nodeBox(h, id);
            await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
        }
        await page.keyboard.up("Shift");
        await inspector(page)
            .getByRole("button", { name: /actions$/ })
            .first()
            .click();
        await page.getByRole("menuitem", { name: "New layer from selection" }).click();
        await tree.getByRole("treeitem").nth(before.size).waitFor();
        const rows = await tree.getByRole("treeitem").all();
        let first;
        for (const r of rows) if (!before.has(await r.innerText())) first = r;
        await renameRow(page, first, "First query");
        await page.getByRole("treeitem", { name: /^First query, / }).click();
        await orange(page);
        await page.getByRole("treeitem", { name: /^Everything, / }).click();
        await hideLegend(page);
        // the project named, not Untitled
        await page.getByRole("button", { name: "Main menu" }).click();
        await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
        const title = page.locator("input:focus");
        await title.fill("Movies");
        await title.press("Enter");
        await page.getByText("Movies", { exact: true }).first().waitFor();
        await page.keyboard.press("Escape"); // nothing selected
        await h.app.ready2D();
        await h.park({ x: 1180, y: 900 });
    },
    leadMs: 400,
    async run(h) {
        const { page } = h;
        await h.rightClick(await nodeWhere(h, "title", "The Green Mile"));
        await h.click(page.getByRole("menuitem", { name: /^Expand\.\.\./ }));
        const dialog = page.getByRole("dialog", { name: "Expand" });
        await h.click(dialog.getByRole("button", { name: "Expand", exact: true }));
        h.mark("expand");
        await h.waitFor(atLeast(page, 6));
        h.mark("arrived");
        await dialog.waitFor({ state: "hidden" }); // it closes itself once the nodes are in
        await h.move(REST);
        await h.app.settled();
        await notchOut(h);
        h.mark("expanded");
        await h.pause(900);
        // how many nodes there are now (a read through graphty-element's public getNodes)
        const n = await page.evaluate(() => globalThis.document.querySelector("graphty-element").getNodes().length);
        await h.rightClick(await nodeWhere(h, "name", "Tom Hanks"));
        await h.click(page.getByRole("menuitem", { name: /^Expand\.\.\./ }));
        await h.click(dialog.getByRole("button", { name: "Expand", exact: true }));
        h.mark("expand 2");
        await h.waitFor(atLeast(page, n + 1));
        h.mark("arrived 2");
        await h.move(REST);
        await h.app.settled();
        await notchOut(h);
        // a click on empty canvas clears the selection ring and the canvas's focus outline
        await h.click(REST);
        h.mark("expanded 2");
    },
    holdMs: 2200,
};
