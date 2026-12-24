/**
 * The style tree's row commands on the REAL graphty-element, driven by real input: the pins and
 * their refusals, Move up and Move down at the ends of a list and inside a folder, a folder of the
 * reader's own (no Run settings, Ungroup), Select what it paints on a row that paints nothing, the
 * lock key, and the same commands in Quick actions, which say why they cannot run on what is
 * inspected. Every assertion reads the element's own tree or what the page shows.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, beforeAll, describe, it } from "vitest";
import { type Locator, page, userEvent } from "vitest/browser";

import { render, screen, waitFor } from "../../../test/test-utils";
import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { findTreeRow } from "../rows";

/**
 * A new project holding a small graph, with two layers of the reader's own: Key people (nodes 1
 * and 2) under Cover (every node).
 * @returns the store, the session and the layers' ids.
 */
async function openScene(): Promise<{ store: WorkspaceStore; session: GraphSession; key: string; cover: string }> {
    const store = createWorkspaceStore({ project: { name: "Untitled", id: 1 } });
    render(<Workspace store={store} />);
    const session = await waitFor<GraphSession>(() => {
        const found = document.querySelector("graphty-element")?.session;
        if (found === undefined) {
            throw new Error("the element is not up yet");
        }
        return found;
    });
    await session.data.addNodes([1, 2, 3, 4].map((id) => ({ id, name: `N${String(id)}` })));
    await session.data.addEdges([
        { source: 1, target: 2 },
        { source: 2, target: 3 },
        { source: 3, target: 4 },
    ]);
    const key = await session.styles.add({
        name: "Key people",
        target: "node",
        selector: { match: "ids", nodes: [1, 2] },
        set: { "node.color": "#ff0000" },
    });
    const cover = await session.styles.add({
        name: "Cover",
        target: "node",
        selector: { match: "everything" },
        set: { "node.color": "#0000ff" },
    });
    await session.styles.settled();
    await waitFor(() => {
        assert.isTrue(row("Cover").query() !== null);
    });
    return { store, session, key: key.id, cover: cover.id };
}

/**
 * A tree row by its name.
 * @param name - the row's visible name.
 * @returns the row's locator.
 */
function row(name: string): Locator {
    return page.getByRole("tree", { name: "Style layers" }).getByRole("treeitem", { name: new RegExp(`^${name}, `) });
}

/**
 * Opens a row's menu from the keyboard, as Shift+F10 does on the focused row.
 * @param name - the row's name.
 * @returns the menu's locator.
 */
async function rowMenu(name: string): Promise<Locator> {
    await userEvent.click(row(name));
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    await screen.findByRole("menu");
    return page.getByRole("menu");
}

/**
 * A menu item by the words it starts with.
 * @param menu - the menu.
 * @param words - its label.
 * @returns the item.
 */
function item(menu: Locator, words: string): HTMLElement {
    return menu.getByRole("menuitem", { name: new RegExp(`^${words}`) }).element() as HTMLElement;
}

/**
 * The row ids at the top level, bottom first, as the element keeps them.
 * @param session - the session.
 * @returns the ids.
 */
function topIds(session: GraphSession): string[] {
    return session.styles.tree().map((each) => each.id);
}

/**
 * Opens Quick actions and searches it.
 * @param words - what to type.
 */
async function quickActions(words: string): Promise<void> {
    await userEvent.keyboard("{Control>}k{/Control}");
    await userEvent.type(page.getByPlaceholder("Search commands", { exact: true }), words);
}

/**
 * A Quick actions option by its label.
 * @param label - the command's label.
 * @returns the option.
 */
async function option(label: string): Promise<HTMLElement> {
    return screen.findByRole("option", { name: new RegExp(`^${label}`) });
}

describe("the style tree's row commands on the real element", () => {
    beforeAll(async () => {
        await page.viewport(1366, 768);
    });

    it("pins a row to the top, then refuses Pin to top there and offers Unpin, which takes the pin off", async () => {
        const { session, key } = await openScene();
        await userEvent.click((await rowMenu("Key people")).getByRole("menuitem", { name: /^Pin to top/ }));
        await waitFor(() => {
            assert.equal(findTreeRow(session.styles.tree(), key)?.row.pin, "top");
        });

        const menu = await rowMenu("Key people");
        const pinTop = item(menu, "Pin to top");
        assert.equal(pinTop.getAttribute("aria-disabled"), "true");
        assert.include(pinTop.textContent, "Already pinned there");
        assert.notEqual(item(menu, "Pin to bottom").getAttribute("aria-disabled"), "true");
        await userEvent.click(menu.getByRole("menuitem", { name: /^Unpin/ }));
        await waitFor(() => {
            assert.equal(findTreeRow(session.styles.tree(), key)?.row.pin, "none");
        });
    });

    it("refuses Move up on the top row and Move down on the bottom one, and moves a row down and up a folder", async () => {
        const { session, key, cover } = await openScene();
        const unpinned = session.styles.tree().filter((each) => each.pin === "none");
        assert.deepEqual(
            unpinned.slice(-2).map((each) => each.id),
            [key, cover],
        );

        const coverMenu = await rowMenu("Cover");
        const up = item(coverMenu, "Move up");
        assert.equal(up.getAttribute("aria-disabled"), "true");
        assert.include(up.textContent, "Already at the top");
        await userEvent.click(coverMenu.getByRole("menuitem", { name: /^Move down/ }));
        await waitFor(() => {
            const ids = topIds(session);
            assert.isBelow(ids.indexOf(cover), ids.indexOf(key));
        });

        // Inside a folder: Cover first (bottom), Key people above it; Move up takes Cover above.
        const folder = await session.styles.addFolder("Annotations");
        await session.styles.moveRow(key, { parent: folder.id, index: 0 });
        await session.styles.moveRow(cover, { parent: folder.id, index: 0 });
        await session.styles.settled();
        const children = (): string[] =>
            findTreeRow(session.styles.tree(), folder.id)?.row.children.map((each) => each.id) ?? [];
        assert.deepEqual(children(), [cover, key]);
        // ArrowRight opens the folder, drawing its rows.
        await userEvent.click(row("Annotations"));
        await userEvent.keyboard("{ArrowRight}");
        await waitFor(() => {
            assert.isNotNull(row("Cover").query());
        });
        const downMenu = await rowMenu("Cover");
        const down = item(downMenu, "Move down");
        assert.equal(down.getAttribute("aria-disabled"), "true");
        assert.include(down.textContent, "Already at the bottom");
        await userEvent.click(downMenu.getByRole("menuitem", { name: /^Move up/ }));
        await waitFor(() => {
            assert.deepEqual(children(), [key, cover]);
        });
    });

    it("offers no Run settings on a folder of the reader's own, and Ungroup lets its rows out", async () => {
        const { store, session, key } = await openScene();
        const folder = await session.styles.addFolder("Annotations");
        await session.styles.moveRow(key, { parent: folder.id, index: 0 });
        await session.styles.settled();

        const menu = await rowMenu("Annotations");
        const settings = item(menu, "Run settings");
        assert.equal(settings.getAttribute("aria-disabled"), "true");
        assert.include(settings.textContent, "Not made by a run");
        await userEvent.click(menu.getByRole("menuitem", { name: /^Ungroup/ }));
        await waitFor(() => {
            assert.isUndefined(findTreeRow(session.styles.tree(), folder.id));
            assert.include(topIds(session), key);
            // Cleared once the element's transaction settles, a moment after its tree changes.
            assert.isNull(store.get().inspected);
        });
    });

    it("says a row paints nothing when Select what it paints finds nothing", async () => {
        const { session } = await openScene();
        await session.styles.add({
            name: "Nobody",
            target: "node",
            selector: { match: "ids", nodes: [99] },
            set: { "node.color": "#00ff00" },
        });
        await session.styles.settled();
        await userEvent.click(
            (await rowMenu("Nobody")).getByRole("menuitem", { name: "Select what it paints", exact: true }),
        );
        await screen.findByText("Nobody: nothing painted");
        assert.equal(session.selection.size, 0);
    });

    it("locks the focused row by its key, and the same key unlocks it", async () => {
        const { session, key } = await openScene();
        await userEvent.click(row("Key people"));
        await userEvent.keyboard("{Shift>}{Control>}l{/Control}{/Shift}");
        await waitFor(() => {
            assert.isTrue(findTreeRow(session.styles.tree(), key)?.row.locked);
        });
        await userEvent.keyboard("{Shift>}{Control>}l{/Control}{/Shift}");
        await waitFor(() => {
            assert.isFalse(findTreeRow(session.styles.tree(), key)?.row.locked);
        });
    });

    it("lists the row commands in Quick actions, each saying why it cannot run on what is inspected", async () => {
        const { store, session, key } = await openScene();

        // Nothing inspected: every row command asks for a layer.
        await quickActions("Ungroup");
        const none = await option("Ungroup");
        assert.equal(none.getAttribute("aria-disabled"), "true");
        assert.include(none.textContent, "Select a style layer first");
        await userEvent.keyboard("{Escape}");

        // The graph inspected, from the place's title, is not a row either.
        await userEvent.click(
            page
                .getByRole("region", { name: "Graph place" })
                .getByRole("button", { name: /^Graph / })
                .first(),
        );
        await waitFor(() => {
            assert.deepEqual(store.get().inspected, { kind: "graph" });
        });
        await quickActions("Duplicate");
        const onNode = await option("Duplicate");
        assert.equal(onNode.getAttribute("aria-disabled"), "true");
        assert.include(onNode.textContent, "Select a style layer first");
        await userEvent.keyboard("{Escape}");

        // A layer inspected: Ungroup is a folder's alone, and Duplicate runs on it.
        await userEvent.click(row("Key people"));
        await waitFor(() => {
            assert.deepEqual(store.get().inspected, { kind: "layer-row", id: key });
        });
        await quickActions("Ungroup");
        const ungroup = await option("Ungroup");
        assert.equal(ungroup.getAttribute("aria-disabled"), "true");
        assert.include(ungroup.textContent, "Not available for Key people");
        await userEvent.keyboard("{Escape}");

        const before = session.styles.tree().length;
        await quickActions("Duplicate");
        await userEvent.click(page.getByRole("option", { name: /^Duplicate/ }));
        await waitFor(() => {
            assert.equal(session.styles.tree().length, before + 1);
        });
    });

    it("opens a run's folder's Run settings, and Quick actions asks for a layer while the run is inspected", async () => {
        const { store, session, key, cover } = await openScene();
        // The reader's own colors would hold the run's color back: with them gone it paints.
        await session.styles.remove(key);
        await session.styles.remove(cover);
        // Two triangles joined by one edge: two groups.
        await session.data.addNodes([5, 6].map((id) => ({ id, name: `N${String(id)}` })));
        await session.data.addEdges([
            { source: 1, target: 3 },
            { source: 4, target: 5 },
            { source: 5, target: 6 },
            { source: 4, target: 6 },
        ]);
        // A grouping run paints its groups as a folder of layers, as Analyze starts it.
        const run = session.runs.start("louvain", undefined, { style: { name: "Louvain", groups: "layers" } });
        await run;
        await session.styles.settled();
        const folder = page
            .getByRole("tree", { name: "Style layers" })
            .getByRole("treeitem", { name: /^Louvain, folder, / });
        await waitFor(() => {
            assert.isNotNull(folder.query());
        });

        await userEvent.click(folder);
        await userEvent.keyboard("{Shift>}{F10}{/Shift}");
        await userEvent.click(page.getByRole("menuitem", { name: "Run settings", exact: true }));
        await waitFor(() => {
            assert.deepEqual(store.get().inspected, { kind: "run-row", id: run.id });
        });

        await quickActions("Duplicate");
        const duplicate = await option("Duplicate");
        assert.equal(duplicate.getAttribute("aria-disabled"), "true");
        assert.include(duplicate.textContent, "Select a style layer first");
    });

    it("adds a layer from Quick actions", async () => {
        const { session } = await openScene();
        const before = session.styles.tree().length;
        await quickActions("Add layer");
        await userEvent.click(page.getByRole("option", { name: /^Add layer/ }));
        await waitFor(() => {
            assert.equal(session.styles.tree().length, before + 1);
        });
    });
});
