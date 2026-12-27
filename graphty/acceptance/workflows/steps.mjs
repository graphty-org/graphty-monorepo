/**
 * Steps several workflow tests walk, through the user's hands only (README.md, "The user's hands"):
 * the dry run's steps (../routes.mjs) and the ones the workflow tests add. The runner holds every
 * function here to the same guard as a walk.
 */
import { steps } from "../routes.mjs";

export const {
    opened,
    openSample,
    graphValues,
    openFile,
    newLayer,
    openWhich,
    addCondition,
    yesOrNo,
    fill,
    match,
    everything,
    byAttribute,
    analyze,
    edgeCondition,
    line,
} = steps;

/**
 * A button on the canvas toolbar ("Canvas tools"), by the start of its name ("Mode" for "Mode, 3D").
 * @param u the user's hands
 * @param name the button's name, or the start of it
 * @returns the button, as a locator
 */
export const canvasTool = (u, name) =>
    u.page.getByRole("toolbar", { name: "Canvas tools" }).getByRole("button", { name: new RegExp(`^${name}(,|$)`) });

// ---------------------------------------------------------------- data, filters, find and node actions

/**
 * The Places toolbar's button for one place ("Data", "Graph", "Views", "Notes", ...).
 * @param u the user's hands
 * @param name the place
 */
export async function place(u, name) {
    await u.page.getByRole("toolbar", { name: "Places" }).getByRole("button", { name, exact: true }).click();
}

/**
 * Data place > Sources > the first source's "Add filter", Nodes or Edges, and where the card starts.
 * @param u the user's hands
 * @param side "nodes" or "edges"
 * @param start "No" or "All" (the card's "Start with")
 * @param [source] the source whose filters get the card, by name, when there are several; null for
 *   a card of every source (the Filters section under Data sources, shown when there are several)
 */
export async function newFilter(u, side = "nodes", start = "No", source) {
    await place(u, "Data");
    await u.page.getByRole("tab", { name: "Sources", exact: true }).click();
    const sources = u.page.getByRole("list", { name: "Data sources" });
    if (source === null) {
        // each source's own Filters section comes first, inside the list; every source's is last
        await u.page
            .getByRole("tabpanel", { name: "Sources" })
            .getByRole("group", { name: "Filters", exact: true })
            .last()
            .getByRole("button", { name: "Add filter", exact: true })
            .last()
            .click();
    } else {
        const host = source ? sources.getByRole("listitem", { name: source, exact: true }) : sources;
        const expand = host.getByRole("button", { name: /^Expand / }).first();
        if (source && (await expand.isVisible())) await expand.click();
        await host.getByRole("button", { name: "Add filter", exact: true }).first().click();
    }
    const editor = u.page.getByRole("dialog", { name: /^Filters/ });
    if (side === "edges")
        await editor.getByRole("radiogroup", { name: "Filter on" }).getByText("Edges", { exact: true }).click();
    const all = `${start} ${side}`;
    const box = editor.getByRole("radiogroup", { name: "Start with" }).last();
    if ((await box.getByRole("radio", { name: all }).isChecked()) === false)
        await box.getByText(all, { exact: true }).click();
    // a segmented control's radio input is drawn hidden (its label is what shows), so the wait is on
    // the checked input being there, not on it being visible
    await box.getByRole("radio", { name: all, checked: true }).waitFor({ state: "attached" });
}

/**
 * A Value step on a column in the open filter card (the card's first "Value", or "Condition" for a
 * further step), and what the step does: Add, Keep or Except.
 * @param u the user's hands
 * @param column the column or calculated value, as the attribute list names it
 * @param does "Add", "Keep" or "Except"; a card's first step can only do the card's own verb (Keep on
 *   a card that starts with all, Add on one that starts with none), which needs no click
 */
export async function filterStep(u, column, does) {
    const editor = u.page.getByRole("dialog", { name: /^Filters/ });
    const value = editor.getByRole("button", { name: "Value", exact: true });
    const condition = editor.getByRole("button", { name: "Condition", exact: true }).last();
    // An empty card shows its Value; a card holding a step shows Condition instead. Read which is
    // there only once one is, or a card still opening reads as one with a step.
    await value.or(condition).first().waitFor();
    const first = await value.isVisible();
    // A card's first step takes the card's own verb (Keep when it starts with all, Add when it
    // starts with none) and shows no verb control (graphty/src/workspace/selection/SelectionEditor.tsx).
    // The start is read before the pick, when the step's verb is decided: the card redraws after it.
    const startsAll =
        first &&
        (await editor
            .getByRole("radiogroup", { name: "Start with" })
            .last()
            .getByRole("radio", { name: /^All / })
            .isChecked());
    await (first ? value : condition).click();
    // The card's own kind's fields list first; a column of the same name on the other kind follows
    // under "Nodes (edge ends)" or "Edges (nodes touching)" (graphty/src/workspace/selection/values.ts).
    await u.page
        .getByRole("listbox", { name: "Attributes" })
        .getByRole("option", { name: new RegExp(`^${column}(,|$)`) })
        .first()
        .click();
    const own = startsAll ? "Keep" : "Add";
    if (does && !(first && does === own)) {
        const what = editor.getByRole("radiogroup", { name: `What ${column} does` }).last();
        await what.getByText(does, { exact: true }).click();
    }
}

/**
 * A number step's range: its "from" and "to" boxes, typed.
 * @param u the user's hands
 * @param column the column
 * @param range the range's ends, either may be left out
 * @param range.from the "from" box's value
 * @param range.to the "to" box's value
 */
export async function filterRange(u, column, { from, to }) {
    for (const [end, value] of [
        ["from", from],
        ["to", to],
    ]) {
        if (value === undefined) continue;
        const box = u.page.getByRole("textbox", { name: `${column} ${end}, number`, exact: true }).last();
        await box.click();
        await u.key("Control+a");
        await u.type(String(value));
        await u.key("Tab");
    }
}

/**
 * A category step's values ticked.
 * @param u the user's hands
 * @param column the column
 * @param values the values, as the step lists them
 */
export async function filterValues(u, column, values) {
    const group = u.page.getByRole("group", { name: `${column} values`, exact: true }).last();
    for (const v of values) await group.getByRole("checkbox", { name: new RegExp(`^${v}, `) }).click();
}

/**
 * The open filter card's Done.
 * @param u the user's hands
 */
export async function filterDone(u) {
    await u.page
        .getByRole("dialog", { name: /^Filters/ })
        .getByRole("button", { name: "Done", exact: true })
        .click();
}

/**
 * A filter card in Data place > Filters, by its name.
 * @param u the user's hands
 * @param name the card's name
 * @returns the card, as a locator
 */
export const filterCard = (u, name) =>
    u.page.getByRole("list", { name: "Filters" }).getByRole("group", { name: new RegExp(`^${name}(,|$)`) });

/**
 * The Graph place's Find box, cleared, typed into, then Enter: it selects what matches.
 * @param u the user's hands
 * @param text what to type ("web-02", or "= local == `true`" for every match of a rule)
 */
export async function find(u, text) {
    await place(u, "Graph");
    await u.page.getByRole("combobox", { name: "Find" }).click();
    await u.key("Control+a");
    await u.type(text);
    await u.key("Enter");
}

/**
 * A node added to the selection: its name typed into the Find box, then its result Shift-clicked.
 * @param u the user's hands
 * @param name the node's name
 */
export async function findAlso(u, name) {
    await place(u, "Graph");
    await u.page.getByRole("combobox", { name: "Find" }).click();
    await u.key("Control+a");
    await u.type(name);
    await u.page
        .getByRole("listbox", { name: "Find results" })
        .getByRole("option", { name, exact: true })
        .click({ modifiers: ["Shift"] });
}

/**
 * The inspector's "Node actions" (or another actions button), then one of its items.
 * @param u the user's hands
 * @param item the menu item
 * @param menu the actions button's name
 */
export async function inspectorAction(u, item, menu = "Node actions") {
    await u.page.getByRole("complementary", { name: "Inspector" }).getByRole("button", { name: menu }).click();
    await u.page.getByRole("menuitem", { name: item, exact: true }).click();
}

/**
 * Node actions > "Path between..." from the selected node, then To typed and chosen, then "Find path".
 * @param u the user's hands
 * @param to the To node, as its name is typed
 */
export async function pathTo(u, to) {
    await inspectorAction(u, "Path between...");
    await u.page.getByRole("combobox", { name: "To node" }).click();
    await u.type(to);
    await u.page.getByRole("listbox", { name: "To nodes" }).getByRole("option", { name: to, exact: true }).click();
    await u.click("Find path");
}

/**
 * Find a node by name and Enter: it is selected, and the inspector opens on it.
 * @param u the user's hands
 * @param name the node's name
 */
export async function findNode(u, name) {
    await find(u, name);
    await u.page.getByRole("heading", { name, level: 2 }).waitFor();
}

/**
 * Put a node in the middle of the canvas, where a walk can point at it: with the reader's system
 * set to reduce motion (the app follows it), the Find box centers the node it finds at once (Camera
 * > Focus selected, on by default). With `thenSelect`, Focus selected is switched off, the
 * selection cleared (Escape leaves the empty Find box, Escape on the drawing clears), and that node
 * added with a Shift-click on its row in the Find box's list, which never moves the camera: the
 * centered node is then not selected, and `thenSelect` is. It returns once the camera is on the node
 * (`u.still()`), so a pointer at the middle of the drawing lands on it.
 * @param u the user's hands
 * @param name the node to center
 * @param [thenSelect] a node to select afterwards without moving the camera
 */
export async function centerNode(u, name, thenSelect) {
    await u.page.emulateMedia({ reducedMotion: "reduce" });
    await findNode(u, name);
    // the camera reaches the node over the next frames, after the opening's framing ends; switching
    // Focus selected off or pointing before then left it on the whole-graph view
    await u.still();
    if (thenSelect === undefined) return;
    await canvasTool(u, "Camera").click();
    await u.page.getByRole("menuitemcheckbox", { name: "Focus selected" }).click();
    const menu = u.page.getByRole("menu", { name: "Camera" });
    if (await menu.isVisible()) await u.key("Escape");
    await menu.waitFor({ state: "hidden" });
    await u.key("/");
    await u.key("Escape");
    await u.key("Escape");
    await u.page.getByRole("treeitem", { name: /^Selected, .*\b0 nodes\b/ }).waitFor();
    await slashToFind(u);
    await u.type(thenSelect);
    await u.page
        .getByRole("listbox", { name: "Find results" })
        .getByRole("option", { name: thenSelect, exact: true })
        .click({ modifiers: ["Shift"] });
    await u.page.getByRole("treeitem", { name: /^Selected, .*\b1 node\b/ }).waitFor();
}

/**
 * The middle of the graph drawing, on the page.
 * @param u the user's hands
 * @returns the point's x and y
 */
async function canvasCenter(u) {
    const box = await u.page.getByRole("img", { name: "Graph drawing" }).boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/**
 * Click the middle of the graph drawing, holding modifier keys.
 * @param u the user's hands
 * @param [keys] modifier keys held for the click ("Shift", "Control")
 */
export async function clickCanvasCenter(u, keys = []) {
    const { x, y } = await canvasCenter(u);
    for (const key of keys) await u.page.keyboard.down(key);
    await u.page.mouse.click(x, y);
    for (const key of keys) await u.page.keyboard.up(key);
}

/**
 * Rest the pointer on the middle of the graph drawing.
 * @param u the user's hands
 */
export async function hoverCanvasCenter(u) {
    const { x, y } = await canvasCenter(u);
    await u.page.mouse.move(x, y);
}

/**
 * Neighborhood (G) on the selected node: the inspector lists it and its neighbors. G is pressed
 * where the keyboard already is (a Find pick leaves it on the inspector's title); no Escape first,
 * since Escape outside a field clears the selection G acts on. G waits for focus to leave the Find
 * box, where it would be typed instead.
 * @param u the user's hands
 * @param name the selected node's name
 */
export async function neighborhood(u, name) {
    await u.page.getByRole("combobox", { name: "Find" }).and(u.page.locator(":focus")).waitFor({ state: "detached" });
    await u.key("g");
    await u.page.getByRole("group", { name: new RegExp(String.raw`^${name} and \d+ connections?`) }).waitFor();
}

/**
 * The neighborhood view's Hops, typed.
 * @param u the user's hands
 * @param hops how many hops
 */
export async function setHops(u, hops) {
    const box = u.page.getByRole("spinbutton", { name: "Hops" });
    // already that far out (the view opens at 1 hop): nothing changes, so the status line says nothing
    if ((await box.inputValue()) === String(hops)) return;
    await box.click();
    await u.key("ControlOrMeta+a");
    await u.type(String(hops));
    // a number field applies typing only on Enter, Tab or blur
    await u.key("Enter");
    // the status line names the new neighborhood once it is selected: past one hop it says how far
    // it reaches ("Javert and 40 connections within 2 hops"), at one hop it ends on the count
    await u.page
        .getByRole("status")
        .filter({ hasText: hops > 1 ? `within ${hops} hops` : /\d connections?$/ })
        .first()
        .waitFor();
}

/**
 * A relative step in the open filter card ("Downstream of", "Upstream of", "Within hops of", ...)
 * and its reference: the selection ("Selected") or a node typed and chosen.
 * @param u the user's hands
 * @param relation the step, as the attribute list names it
 * @param reference "Selected", or a node's name
 */
export async function relativeStep(u, relation, reference = "Selected") {
    await filterStep(u, relation);
    await u.page
        .getByRole("dialog", { name: /^Filters/ })
        .getByRole("button", { name: "Reference" })
        .last()
        .click();
    const list = u.page.getByRole("listbox", { name: "References" });
    if (reference !== "Selected") await u.type(reference);
    await list
        .getByRole("option", {
            name: reference === "Selected" ? /^Selected/ : reference,
            exact: reference !== "Selected",
        })
        .first()
        .click();
}

/**
 * The Table dock (toolbar "Table"), open, on its Nodes or Edges tab.
 * @param u the user's hands
 * @param tab "Nodes" or "Edges"
 * @returns the Table region
 */
export async function table(u, tab = "Nodes") {
    const region = u.page.getByRole("region", { name: "Table" });
    if (!(await region.isVisible())) await canvasTool(u, "Table").click();
    await region.getByRole("tab", { name: tab, exact: true }).click();
    return region;
}

/**
 * The Table's "Columns" menu with these columns ticked (ones already shown are left on).
 * @param u the user's hands
 * @param names the columns, as the menu names them
 */
export async function tableColumns(u, names) {
    await u.page
        .getByRole("region", { name: "Table" })
        .getByRole("button", { name: /^Columns/ })
        .click();
    for (const name of names) {
        const item = u.page.getByRole("menuitemcheckbox", { name, exact: true });
        if ((await item.getAttribute("aria-checked")) !== "true") await item.click();
    }
    await u.key("Escape");
}

/**
 * A Table column's options, then Sort ascending or Sort descending.
 * @param u the user's hands
 * @param column the column
 * @param direction "ascending" or "descending"
 */
export async function tableSort(u, column, direction) {
    await u.page
        .getByRole("region", { name: "Table" })
        .getByRole("button", { name: `Options for ${column}`, exact: true })
        .click();
    await u.page.getByRole("menuitem", { name: `Sort ${direction}`, exact: true }).click();
}

/**
 * A style layer in the Graph place's tree (inside its folder, opened), then its inspector's
 * "Layer actions" and one of its items.
 * @param u the user's hands
 * @param layer the layer's name ("Group 1")
 * @param item the menu item ("Select what it paints")
 * @param folder the folder that holds it, if any ("Louvain")
 */
export async function layerAction(u, layer, item, folder) {
    await place(u, "Graph");
    const tree = u.page.getByRole("tree", { name: "Style layers" });
    const row = tree.getByRole("treeitem", { name: new RegExp(`^${layer},`) });
    if (folder && !(await row.isVisible())) {
        await tree.getByRole("treeitem", { name: new RegExp(`^${folder}, folder`) }).click();
        await u.key("ArrowRight");
    }
    await row.click();
    await inspectorAction(u, item, "Layer actions");
}

/**
 * Data place > Calculated, a result's "More for" menu, then one of its items.
 * @param u the user's hands
 * @param result the result's name ("PageRank")
 * @param item the menu item ("Rerun")
 */
export async function resultAction(u, result, item) {
    await place(u, "Data");
    await u.page.getByRole("tab", { name: "Calculated", exact: true }).click();
    await u.click(`More for ${result}`);
    await u.page.getByRole("menuitem", { name: new RegExp(`^${item}`) }).click();
}

/**
 * Data place > Sources, a source's menu (the first source's, or the one named) > "Replace with
 * file...", and the file chosen.
 * @param u the user's hands
 * @param file the new file
 * @param [source] the source to replace, by name
 */
export async function replaceSource(u, file, source) {
    await place(u, "Data");
    await u.page.getByRole("tab", { name: "Sources", exact: true }).click();
    const sources = u.page.getByRole("list", { name: "Data sources" });
    const host = source ? sources.getByRole("listitem", { name: source, exact: true }) : sources;
    await host
        .getByRole("button", { name: / menu$/ })
        .first()
        .click();
    await u.upload(u.page.getByRole("menuitem", { name: "Replace with file..." }), file);
}

// ---------------------------------------------------------------- legend, notes, cameras, paths and routes

/**
 * The canvas toolbar's Legend (L), pressed unless it is on already.
 * @param u the user's hands
 */
export async function legend(u) {
    const button = canvasTool(u, "Legend");
    if ((await button.getAttribute("aria-pressed")) !== "true") await button.click();
    await u.page.getByRole("region", { name: "Legend" }).waitFor();
}

/**
 * The neighborhood view's Follow: Out, In or All.
 * @param u the user's hands
 * @param way "Out", "In" or "All"
 */
export async function follow(u, way) {
    await u.page.getByRole("radiogroup", { name: "Follow" }).getByText(way, { exact: true }).click();
}

/**
 * The neighborhood view's "Filter to neighbors" (drawn while Follow is All).
 * @param u the user's hands
 */
export async function filterToNeighbors(u) {
    await u.click("Filter to neighbors");
}

/**
 * Type into the Find box and click the first match of one kind ("Nodes" or "Edges"); with
 * `add`, Shift-click it, which adds it to the selection.
 * @param u the user's hands
 * @param text what to type
 * @param kind the results' group: "Nodes" or "Edges"
 * @param add true to add to the selection
 */
export async function findAndPick(u, text, kind = "Nodes", add = false) {
    // the Find box is in the Graph place, as find() opens it (a filter card leaves the Data place open)
    await place(u, "Graph");
    await u.page.getByRole("combobox", { name: "Find" }).click();
    await u.key("ControlOrMeta+a");
    await u.type(text);
    await u.page
        .getByRole("listbox", { name: "Find results" })
        .getByRole("group", { name: kind })
        .getByRole("option")
        .first()
        .click({ modifiers: add ? ["Shift"] : [] });
}

/**
 * The Notes place's "Add note" about what is selected: the note's text, its tags (each typed and
 * Enter), then "Save note". A click, not N: after a Find pick the keyboard sits in the inspector,
 * where the Escape that would first leave a text box clears the selection, and N pressed right after
 * the Find box's Enter can reach the box before the pick moves the keyboard out (FindBox.tsx, pickHit).
 * @param u the user's hands
 * @param text the note
 * @param tags its tags
 */
export async function addNote(u, text, tags = []) {
    await place(u, "Notes");
    await u.click("Add note");
    await u.page.getByRole("textbox", { name: "Note", exact: true }).click();
    await u.type(text);
    if (tags.length > 0) {
        await u.page.getByRole("textbox", { name: "Tags", exact: true }).click();
        for (const tag of tags) {
            await u.type(tag);
            await u.key("Enter");
        }
        // the tags' suggestion list covers Save note until it closes
        await u.key("Escape");
    }
    await u.click("Save note");
}

/**
 * Views, Save camera, and the new camera named.
 * @param u the user's hands
 * @param name its name
 */
export async function saveCamera(u, name) {
    await place(u, "Views");
    await u.click("Save camera");
    await u.page.getByRole("textbox", { name: /^Rename Camera/ }).waitFor();
    await u.key("ControlOrMeta+a");
    await u.type(name);
    await u.key("Enter");
    await u.page.getByRole("button", { name: `Go to ${name}` }).waitFor();
}

/**
 * One end of the Shortest path form: its box, the node's name typed, and the node chosen.
 * @param u the user's hands
 * @param end "From" or "To"
 * @param name the node's name
 */
async function pathEnd(u, end, name) {
    const box = u.page.getByRole("combobox", { name: `${end} node` });
    await box.click();
    await u.key("ControlOrMeta+a");
    await u.type(name);
    await u.page
        .getByRole("listbox", { name: `${end} nodes` })
        .getByRole("option", { name, exact: true })
        .click();
}

/**
 * "Path between..." (P): From and To chosen, Follow and Weight set when asked, then "Find path".
 * @param u the user's hands
 * @param from the From node's name
 * @param to the To node's name
 * @param o `follow` ("Out" or "All", on a directed graph) and `weight` (the weight column)
 */
export async function pathBetween(u, from, to, o = {}) {
    await u.key("Escape");
    await u.key("p");
    const form = u.page.getByRole("form", { name: "Shortest path" });
    await form.waitFor();
    await pathEnd(u, "From", from);
    await pathEnd(u, "To", to);
    if (o.follow) await form.getByRole("radiogroup", { name: "Follow" }).getByText(o.follow, { exact: true }).click();
    if (o.weight) {
        await form.getByRole("combobox", { name: "Weight" }).click();
        await u.page.getByRole("option", { name: o.weight, exact: true }).click();
    }
    await form.getByRole("button", { name: "Find path" }).click();
}

/**
 * Every route between two nodes: the two found and selected (the second Shift-picked), Analyze,
 * "Every route", its longest route typed, then Run.
 * @param u the user's hands
 * @param from the first node's name
 * @param to the second node's name
 * @param longest the longest route, in edges
 */
export async function everyRoute(u, from, to, longest) {
    await findAndPick(u, from);
    await findAndPick(u, to, "Nodes", true);
    await u.key("Escape");
    await canvasTool(u, "Analyze").click();
    await u.type("every route");
    await u.page.getByRole("option", { name: "Every route", exact: true }).click();
    // the longest route is in the analysis's own settings dialog, a "Max length" text box
    await u.click("Settings for Every route");
    await u.page.getByRole("dialog", { name: "Every route" }).getByRole("textbox", { name: "Max length" }).click();
    await u.key("ControlOrMeta+a");
    await u.type(String(longest));
    await u.click("Run Every route");
}

/**
 * An existing filter card's Edit, one number step's range typed, then Done.
 * @param u the user's hands
 * @param card the card's name
 * @param column the step's column
 * @param range { from, to }
 */
export async function editRangeCard(u, card, column, range) {
    await place(u, "Data");
    await filterCard(u, card).getByRole("button", { name: "Edit" }).click();
    await filterRange(u, column, range);
    await filterDone(u);
}

/**
 * A filter card's "Use" box, set on or off.
 * @param u the user's hands
 * @param card the card's name, or null for the first card
 * @param on true for on
 */
export async function useFilter(u, card, on) {
    const cards = u.page.getByRole("list", { name: "Filters" });
    const box = (card === null ? cards.getByRole("group").first() : filterCard(u, card)).getByRole("checkbox", {
        name: "Use",
    });
    if ((await box.isChecked()) !== on) await box.click();
}

/**
 * Data place > Calculated, a result's row (it opens in the inspector), then the inspector's Rerun.
 * @param u the user's hands
 * @param result the result's name
 */
export async function rerunResult(u, result) {
    await place(u, "Data");
    await u.page.getByRole("tab", { name: "Calculated", exact: true }).click();
    await u.page
        .getByRole("list", { name: "Results" })
        .getByRole("button", { name: new RegExp(`^${result}`) })
        .first()
        .click();
    await u.page.getByRole("complementary", { name: "Inspector" }).getByRole("button", { name: "Rerun" }).click();
}

/**
 * Canvas toolbar Layout, "Layered" (Graphviz), its rank direction, then Apply.
 * @param u the user's hands
 * @param direction the rank direction, as the form names it
 */
export async function layeredLayout(u, direction) {
    await canvasTool(u, "Layout").click();
    await u.page
        .getByRole("listbox", { name: "Layouts" })
        .getByRole("option", { name: /^Layered/ })
        .click();
    await u.page.getByRole("combobox", { name: /^Rank direction/ }).click();
    await u.page.getByRole("option", { name: direction }).click();
    await u.click("Apply");
}

/**
 * Data place > Calculated, a grouping result's row, its Values tab (a result whose groups have
 * layers opens on Style), the group's row under Sizes, and that group's Values tab.
 * @param u the user's hands
 * @param result the result's name ("Louvain")
 * @param group the group's row name, as the result lists it
 */
export async function openGroupProfile(u, result, group) {
    await place(u, "Data");
    await u.page.getByRole("tab", { name: "Calculated", exact: true }).click();
    await u.page
        .getByRole("list", { name: "Results" })
        .getByRole("button", { name: new RegExp(`^${result}`) })
        .first()
        .click();
    const inspector = u.page.getByRole("complementary", { name: "Inspector" });
    await inspector.getByRole("tab", { name: "Values", exact: true }).click();
    await inspector
        .getByRole("button", { name: new RegExp(String.raw`^${group}\b`) })
        .first()
        .click();
    await inspector.getByRole("tab", { name: "Values", exact: true }).click();
}

/**
 * {@link openGroupProfile}, then its Over-represented section.
 * @param u the user's hands
 * @param result the result's name ("Louvain")
 * @param group the group's row name, as the result lists it
 */
export async function overRepresented(u, result, group) {
    await openGroupProfile(u, result, group);
    await u.page.getByRole("group", { name: "Over-represented" }).waitFor();
}

/**
 * Open a sample or a file, find a node and open its neighborhood (G), each as a named step.
 * @param u the user's hands
 * @param data what to open: { sample } (as its card names it) or { file }
 * @param center the node at the center
 * @param [follow] the neighborhood view's Follow choice on a directed graph: "Out", "In" or "All"
 */
export async function walkToNeighborhood(u, data, center, follow) {
    if (data.sample) await u.step(`open the ${data.sample} sample`, () => openSample(u, data.sample));
    else await u.step(`open ${data.file}`, () => openFile(u, data.file));
    await u.step(`Find ${center}, Enter`, () => findNode(u, center));
    await u.step("Neighborhood (G)", () => neighborhood(u, center));
    if (follow) await u.step(`Follow ${follow}`, () => u.page.getByText(follow, { exact: true }).click());
}

// ---------------------------------------------------------------- analyses with settings

/**
 * Analyze, an analysis typed and chosen, its Settings opened and set by `settings(u)`, closed, then
 * its Run button.
 * @param u the user's hands
 * @param analysis the analysis, as its Run button names it ("Every route")
 * @param settings what to do in its settings dialog (and its "More settings" dialog)
 */
export async function analyzeWith(u, analysis, settings) {
    await u.key("Escape");
    await canvasTool(u, "Analyze").click();
    await u.type(analysis.toLowerCase());
    await u.key("Enter");
    await u.page.getByRole("button", { name: new RegExp(`^Settings for ${analysis}`) }).click();
    await settings(u);
    await u.click(`Close ${analysis}`);
    await u.click(`Run ${analysis}`);
}

/**
 * Every route between the two selected nodes, following edges Out only: Settings > More settings >
 * Follow edges Out, then Run.
 * @param u the user's hands
 */
export async function everyRouteOut(u) {
    await analyzeWith(u, "Every route", async () => {
        await u.click("More settings");
        await u.page.getByRole("radiogroup", { name: "Follow edges" }).getByText("Out", { exact: true }).click();
        await u.click("Close Advanced");
    });
}

/**
 * Connected components with Connected set to "Both directions": the strongly connected components.
 * @param u the user's hands
 */
export async function strongComponents(u) {
    await analyzeWith(u, "Connected components", async () => {
        await u.page
            .getByRole("radiogroup", { name: "Connected" })
            .getByText("Both directions", { exact: true })
            .click();
    });
}

/**
 * The open filter card's step on a node column of an edge filter: which edge ends must match,
 * Both or Either, set in the step's settings.
 * @param u the user's hands
 * @param column the column
 * @param ends "Both" or "Either"
 */
export async function edgeEnds(u, column, ends) {
    await u.page
        .getByRole("button", { name: `Settings for ${column}`, exact: true })
        .last()
        .click();
    await u.page.getByRole("radiogroup", { name: "Edge ends" }).getByText(ends, { exact: true }).click();
    await u.click(`Close ${column}`);
}

/**
 * Data place > Calculated, a result's "More for" > "Combine into a score...", then the Custom
 * score dialog: each metric chosen with its weight (the first is the result it opened from), the
 * score's name, then Create.
 * @param u the user's hands
 * @param result the result it opens from ("Degree")
 * @param metrics metric name to weight, in order, the first being `result`
 * @param name the score's name
 */
export async function combineScore(u, result, metrics, name) {
    await resultAction(u, result, "Combine into a score");
    const dialog = u.page.getByRole("dialog", { name: "Custom score" });
    let at = 0;
    for (const [metric, weight] of Object.entries(metrics)) {
        at += 1;
        if (at > 1) {
            await dialog.getByRole("button", { name: "Add metric" }).click();
            await dialog.getByRole("textbox", { name: `Metric ${at}` }).click();
            await u.page
                .getByRole("option", { name: new RegExp(`^${metric}`) })
                .first()
                .click();
        }
        const box = dialog.getByRole("spinbutton", { name: `Weight ${at}` });
        await box.click();
        await u.key("ControlOrMeta+a");
        await u.type(String(weight));
    }
    await dialog.getByRole("textbox", { name: "Name" }).click();
    await u.key("ControlOrMeta+a");
    await u.type(name);
    await dialog.getByRole("button", { name: "Create" }).click();
}

/**
 * A relative step's settings: "Edges where ...", then an edge column and the values whose edges it
 * follows, ticked.
 * @param u the user's hands
 * @param relation the step ("Downstream of", "Upstream of", ...)
 * @param column the edge column
 * @param values the values to follow
 */
export async function followOnly(u, relation, column, values) {
    await u.page
        .getByRole("button", { name: `Settings for ${relation}`, exact: true })
        .last()
        .click();
    // choosing "Edges where ..." closes the settings and adds the step's edge value button
    await u.page.getByRole("dialog", { name: relation }).getByText("Edges where ...", { exact: true }).click();
    await u.page
        .getByRole("button", { name: /^Edge value/ })
        .last()
        .click();
    await u.page
        .getByRole("listbox", { name: "Attributes" })
        .getByRole("option", { name: new RegExp(`^${column}(,|$)`) })
        .click();
    await filterValues(u, column, values);
}

/**
 * The open card's first step turned into an Except: its values ticked first, then the card's
 * "Start with" switched to all, which offers what the step does, and Except chosen.
 * @param u the user's hands
 * @param side "nodes" or "edges"
 * @param column the step's column
 */
export async function stepExcept(u, side, column) {
    const editor = u.page.getByRole("dialog", { name: /^Filters/ });
    await editor
        .getByRole("radiogroup", { name: "Start with" })
        .last()
        .getByText(`All ${side}`, { exact: true })
        .click();
    await editor
        .getByRole("radiogroup", { name: `What ${column} does` })
        .last()
        .getByText("Except", { exact: true })
        .click();
}

/**
 * Node actions > "Add note" on the selected node, the note typed, then "Save note".
 * @param u the user's hands
 * @param text the note
 */
export async function noteOnNode(u, text) {
    await inspectorAction(u, "Add note");
    await u.page.getByRole("textbox", { name: "Note", exact: true }).click();
    await u.type(text);
    await u.click("Save note");
}

/**
 * "/" to the Find box, then the wait for the caret in it, as a reader looks before typing: the app
 * focuses the box on the next frame, and letters typed before it would land on the drawing's
 * shortcuts (L toggles the legend), issue #11259.
 * @param u the user's hands
 */
export async function slashToFind(u) {
    await u.key("/");
    await u.page.getByRole("combobox", { name: "Find" }).and(u.page.locator(":focus")).waitFor();
}

/**
 * "/" to the Find box, then Escape on the empty box, which hands the keyboard to the drawing
 * (FindBox.tsx), and the wait for the caret to leave the box, so a shortcut letter pressed next
 * reaches the drawing instead of being typed into Find.
 * @param u the user's hands
 */
export async function keyboardToDrawing(u) {
    await slashToFind(u);
    await u.key("Escape");
    await u.page.getByRole("combobox", { name: "Find" }).and(u.page.locator(":focus")).waitFor({ state: "detached" });
}

/**
 * "/" to the Find box, an attribute search typed ("role:board"), then its Values row ("Select where
 * role is board"), which selects every node with that value.
 * @param u the user's hands
 * @param column the attribute
 * @param value its value
 */
export async function selectWhere(u, column, value) {
    await slashToFind(u);
    await u.type(`${column}:${value}`);
    await u.page
        .getByRole("listbox", { name: "Find results" })
        .getByRole("option", { name: new RegExp(`^Select where ${column} is ${value} `) })
        .click();
}

/**
 * Data place > Calculated, a result's row (it opens in the inspector), then the inspector's Values tab.
 * @param u the user's hands
 * @param result the result's name ("Betweenness")
 */
export async function openResult(u, result) {
    await place(u, "Data");
    await u.page.getByRole("tab", { name: "Calculated", exact: true }).click();
    await u.page
        .getByRole("list", { name: "Results" })
        .getByRole("button", { name: new RegExp(`^${result}`) })
        .first()
        .click();
    const inspector = u.page.getByRole("complementary", { name: "Inspector" });
    await inspector.getByRole("heading", { name: result, level: 2 }).waitFor();
    await inspector.getByRole("tab", { name: "Values", exact: true }).click();
}

/**
 * "Open a file" with several files chosen at once in the browser's chooser (a node table and an edge
 * table open as one source), then the wait for the graph.
 * @param u the user's hands
 * @param files the files, as `u.file` finds them
 */
export async function openFiles(u, files) {
    const chooser = u.page.waitForEvent("filechooser");
    await u.click(u.page.getByRole("button", { name: /^Open a file/ }));
    await (await chooser).setFiles(files.map((f) => u.file(f)));
    await opened(u);
}

/**
 * Quick actions on the canvas toolbar, the command typed into its search, then its option.
 * @param u the user's hands
 * @param command the command's name ("New from data...")
 */
export async function quickAction(u, command) {
    await u.click(canvasTool(u, "Quick actions"));
    await u.type(command);
    await u.page.getByRole("listbox", { name: "Quick actions" }).getByRole("option", { name: command }).click();
}

/**
 * From an open project: Quick actions > New from data..., then the Data page's Choose file with the
 * files chosen in the browser's chooser; waits until the page has read them (their column roles show).
 * @param u the user's hands
 * @param files the files
 */
export async function newFromData(u, files) {
    // The usage data card sits over the bottom right corner, where the Data page's Load is: answer it.
    // The answer line ("Usage data stays off. ...") then takes the same corner until it is closed, so
    // close it too, or every click on Load lands on the line instead. That the line covers Load at
    // all is an app defect (issue #11258); a reader
    // closes it the same way.
    const card = u.page.getByRole("complementary", { name: "Usage data" });
    if (await card.isVisible()) {
        await card.getByRole("button", { name: "No thanks", exact: true }).click();
        const line = u.page.getByRole("paragraph").filter({ hasText: /^Usage data stays off\./ });
        await u.click(line.locator("xpath=..").getByRole("button", { name: "Close", exact: true }));
        await line.waitFor({ state: "detached" });
    }
    await quickAction(u, "New from data...");
    const page = u.page.getByRole("region", { name: "Data page" });
    const chooser = u.page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Choose file" }).click();
    await (await chooser).setFiles(files.map((f) => u.file(f)));
    await page.getByRole("group", { name: "Column roles" }).waitFor();
}

/**
 * The canvas toolbar's Legend (L) used as a reader uses it: when the card is shown (it shows by
 * default once a style draws a key), Legend hides it and then shows it again; when it is hidden,
 * Legend shows it. Each press waits for the card and the button's pressed state to follow, so a
 * press that does nothing fails the step. It ends with the card shown.
 * @param u the user's hands
 */
export async function toggleLegend(u) {
    const button = (pressed) =>
        u.page.getByRole("toolbar", { name: "Canvas tools" }).getByRole("button", { name: /^Legend(,|$)/, pressed });
    const card = u.page.getByRole("region", { name: "Legend" });
    if (await card.isVisible()) {
        await u.click(button(true));
        await card.waitFor({ state: "hidden" });
        await button(false).waitFor();
    }
    await u.click(button(false));
    await card.waitFor();
    await button(true).waitFor();
}

/**
 * Waits until the legend card lists each of these entries, as a reader finds them in it.
 * @param u the user's hands
 * @param entries the entries (a value's name, a group's name), as graphty-element's legend gives them
 */
export async function legendLists(u, entries) {
    const card = u.page.getByRole("region", { name: "Legend" });
    for (const entry of entries) await card.getByText(entry).first().waitFor();
}

/**
 * Main menu > Back to start (Discard, when the project has unsaved changes), then "Open a file" with a
 * large graph: the canvas's loading card
 * ("Reading <project>", with counts and a progress bar) appears and then goes away, and the graph
 * opens. A graph of tens of thousands of nodes takes long enough to read that the card is seen.
 * @param u the user's hands
 * @param file the graph file, as u.file finds it
 */
export async function openLargeFromStart(u, file) {
    await u.click(u.page.getByRole("button", { name: /^Main menu/ }));
    await u.page.getByRole("menuitem", { name: /^Back to start/ }).click();
    // a project with unsaved changes asks first: they are thrown away, as the reader chooses to
    const open = u.page.getByRole("button", { name: /^Open a file/ });
    const discard = u.page.getByRole("dialog", { name: "Discard unsaved changes?" });
    await open.or(discard).first().waitFor();
    if (await discard.isVisible()) await discard.getByRole("button", { name: "Discard", exact: true }).click();
    await u.upload(open, file);
    const reading = u.page.getByRole("region", { name: /^Reading / });
    await reading.waitFor();
    await reading.waitFor({ state: "hidden" });
    await opened(u);
}

/**
 * Waits until the histogram an open condition card draws for a column has exactly these bars: as many
 * bars of each count as the counts list, each count read from its bar's tooltip ("0.64 to 0.7: 3"),
 * and no other bar.
 * @param u the user's hands
 * @param column the column the card filters on, the histogram's name
 * @param counts every bar's count, in any order
 */
export async function cardShows(u, column, counts) {
    const drawing = u.page.getByRole("img", { name: column, exact: true });
    await drawing.waitFor();
    const times = new Map();
    for (const count of counts) times.set(count, (times.get(count) ?? 0) + 1);
    for (const [count, n] of times) {
        const bars = drawing.getByTitle(new RegExp(`: ${count.toLocaleString("en-US")}$`));
        await bars.nth(n - 1).waitFor({ state: "attached" });
        await bars.nth(n).waitFor({ state: "detached" });
    }
    await drawing
        .getByTitle(/: [\d,]+$/)
        .nth(counts.length)
        .waitFor({ state: "detached" });
}

/**
 * The mouse wheel turned toward the reader over the middle of the canvas, as a reader zooms in:
 * a few notches, enough to carry the drawing's edges past the canvas's.
 * @param u the user's hands
 * @param [notches] how many notches
 */
export async function wheelZoomIn(u, notches = 6) {
    const box = await u.page.getByRole("img", { name: "Graph drawing" }).boundingBox();
    await u.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let n = 0; n < notches; n += 1) await u.page.mouse.wheel(0, -240);
}
