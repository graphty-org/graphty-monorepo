/**
 * The style tree on the REAL graphty-element, driven by real input: "+" adds a folder in rename
 * and a draft layer; rows drag into a folder and never into a pinned band; Alt+ArrowUp moves the
 * focused row; Shift-click selects two rows; the lock disables the Style tab; the eye stops a row
 * painting. Every assertion reads the element's own tree, `styles.explain` or the page.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, beforeAll, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { ownTooltip } from "../../style/__tests__/tooltip";
import { Workspace } from "../../Workspace";
import { findTreeRow } from "../rows";

/** The notice's toast. */
const TOAST = { selector: ".cm-toast-message" };

/**
 * A new project with a small graph, the starting rows on, and two layers of the reader's own:
 * Key people (nodes 1 and 2 in red) under Degree (every node's size).
 * @returns the session and the ids of the two layers.
 */
async function openTree(): Promise<{ session: GraphSession; key: string; degree: string }> {
    const store = createWorkspaceStore({ project: { name: "Untitled", id: 1 } });
    render(<Workspace store={store} />);
    const session = await waitFor(() => {
        const found = document.querySelector("graphty-element")?.session;
        assert.isDefined(found);
        return found;
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    await session.data.addNodes([1, 2, 3, 4].map((id) => ({ id, name: `N${String(id)}` })));
    await session.data.addEdges([
        { source: 1, target: 2 },
        { source: 2, target: 3 },
        { source: 3, target: 4 },
    ]);
    await session.config.set({ startingRows: true, hideUnpainted: true });
    const key = await session.styles.add({
        name: "Key people",
        target: "node",
        selector: { match: "ids", nodes: [1, 2] },
        set: { "node.color": "#ff0000" },
    });
    const degree = await session.styles.add({
        name: "Degree",
        target: "node",
        selector: { match: "everything" },
        set: { "node.size": 2 },
    });
    await session.styles.settled();
    // Degree was added last, so it paints above Key people.
    await row("Degree");
    return { session, key: key.id, degree: degree.id };
}

/**
 * The tree.
 * @returns the tree element.
 */
function tree(): HTMLElement {
    return screen.getByRole("tree", { name: "Style layers" });
}

/**
 * A tree row by its name, waiting for it to draw.
 * @param name - the row's visible name.
 * @returns the row.
 */
async function row(name: string): Promise<HTMLElement> {
    return within(tree()).findByRole("treeitem", { name: new RegExp(`^${name}, `) });
}

/**
 * The element's consumer layers, bottom first: the paint order.
 * @param session - the session.
 * @returns their names.
 */
function paintOrder(session: GraphSession): string[] {
    return session.styles.list().map((layer) => layer.name);
}

describe("the style tree on the real element", () => {
    beforeAll(async () => {
        await page.viewport(1366, 768);
    });

    it("names each row's kind, adds a folder in rename, and a drag moves Key people into it", async () => {
        const { session, key } = await openTree();
        for (const item of within(tree()).getAllByRole("treeitem")) {
            assert.match(
                item.getAttribute("aria-label") ?? "",
                /, (node layer|edge layer|node and edge layer|folder), /,
            );
        }

        await userEvent.click(page.getByRole("button", { name: "Add a layer or a folder", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Folder", exact: true }));
        const field = await screen.findByRole("textbox", { name: "Folder name" });
        await waitFor(() => {
            assert.equal(document.activeElement, field, "the new folder's name is ready to type");
        });
        await userEvent.keyboard("{Control>}a{/Control}Annotations{Enter}");
        const folder = await row("Annotations");
        assert.match(folder.getAttribute("aria-label") ?? "", /^Annotations, folder, 0 layers/);

        await userEvent.dragAndDrop(await row("Key people"), folder);
        await waitFor(() => {
            assert.equal(findTreeRow(session.styles.tree(), key)?.folders.at(-1)?.name, "Annotations");
        });
        // The tree redraws after the frame that shows the move (`afterFrame`).
        await within(tree()).findByRole("treeitem", { name: /^Annotations, folder, 1 layer$/ });
    });

    it("refuses a drop into a pinned band, and Alt+ArrowUp moves the focused row up one", async () => {
        const { session } = await openTree();
        const before = paintOrder(session);
        assert.sameMembers(
            before.slice(-4),
            ["Selected", "Hovered", "Peeked", "Peeked"],
            "the starting rows pinned to the top",
        );

        await userEvent.dragAndDrop(await row("Key people"), await row("Hovered"));
        await session.styles.settled();
        assert.deepEqual(paintOrder(session), before, "nothing moved");

        // Key people sits below Degree; Alt+ArrowUp on it puts it above.
        await userEvent.click(await row("Key people"));
        await userEvent.keyboard("{Alt>}{ArrowUp}{/Alt}");
        await waitFor(() => {
            const order = paintOrder(session);
            assert.isAbove(order.indexOf("Key people"), order.indexOf("Degree"));
        });
        // Once more would take it into the band pinned to the top: refused.
        const now = paintOrder(session);
        await userEvent.keyboard("{Alt>}{ArrowUp}{/Alt}");
        await session.styles.settled();
        assert.deepEqual(paintOrder(session), now);
    });

    it("selects two rows with Shift-click, and the right panel heads them '2 layers'", async () => {
        await openTree();
        await userEvent.click(await row("Degree"));
        await userEvent.keyboard("{Shift>}");
        await userEvent.click(await row("Key people"));
        await userEvent.keyboard("{/Shift}");
        const heading = await screen.findByRole("heading", { level: 2, name: "2 layers" });
        assert.isNotNull(heading);
        const selected = within(tree())
            .getAllByRole("treeitem")
            .filter((item) => item.getAttribute("aria-selected") === "true");
        assert.equal(selected.length, 2);
    });

    it("marks the Style tab's controls disabled on the lock click, and the eye stops the row painting", async () => {
        const { session, key } = await openTree();
        const keyRow = await row("Key people");
        await userEvent.click(keyRow);
        const tab = await screen.findByTestId("style-tab");
        const controls = (): HTMLElement[] => [...tab.querySelectorAll<HTMLElement>("input, button")];
        assert.isTrue(
            controls().some((control) => control.getAttribute("aria-disabled") !== "true"),
            "the open row starts editable",
        );

        await userEvent.hover(keyRow);
        await userEvent.click(
            page.elementLocator(keyRow).getByRole("button", { name: "Lock Key people", exact: true }),
        );
        await waitFor(() => {
            assert.isTrue(findTreeRow(session.styles.tree(), key)?.row.locked);
            const now = screen.getByTestId("style-tab");
            // Still focusable: each says it does nothing, rather than leaving the Tab order.
            assert.isTrue(
                [...now.querySelectorAll("input, button")].every(
                    (control) => control.getAttribute("aria-disabled") === "true",
                ),
            );
        });
        assert.isNotNull(screen.getByText("This layer is locked"));

        const colorOf = (): string | undefined =>
            session.styles.explain({ node: 1 }).channels.find((c) => c.channel === "node.color")?.layerId;
        assert.equal(colorOf(), key, "Key people paints node 1's color");
        await userEvent.hover(keyRow);
        await userEvent.click(
            page.elementLocator(keyRow).getByRole("button", { name: "Hide Key people", exact: true }),
        );
        await waitFor(() => {
            assert.notEqual(colorOf(), key, "the hidden row paints nothing");
        });
    });

    it("draws a row's eye only while the row is hovered, as Figma does (owner, 2026-11-27)", async () => {
        await openTree();
        // The pointer rests on the toolbar, away from every row.
        await userEvent.hover(page.getByRole("toolbar", { name: "Canvas tools", exact: true }));
        const eye = async (name: string): Promise<HTMLElement> =>
            within(await row(name)).getByRole("button", { name: `Hide ${name}` });
        const shown = (button: HTMLElement): number => Number(getComputedStyle(button).opacity);
        const degreeEye = await eye("Degree");
        const keyEye = await eye("Key people");
        await waitFor(() => {
            assert.equal(shown(degreeEye), 0, "no eye on a row at rest");
            assert.equal(shown(keyEye), 0, "no eye on a row at rest");
        });

        await userEvent.hover(
            page.getByRole("tree", { name: "Style layers", exact: true }).getByRole("treeitem", { name: /^Degree, / }),
        );
        await waitFor(() => {
            assert.equal(shown(degreeEye), 1, "the hovered row shows its eye");
        });
        assert.equal(shown(keyEye), 0, "the other row keeps its eye hidden");
    });

    it("keeps focus on the row's lock when it is clicked, never on the page", async () => {
        const { session, key } = await openTree();
        const keyRow = await row("Key people");
        await userEvent.click(keyRow);
        await userEvent.hover(keyRow);
        await userEvent.click(
            page.elementLocator(keyRow).getByRole("button", { name: "Lock Key people", exact: true }),
        );
        await waitFor(() => {
            assert.isTrue(findTreeRow(session.styles.tree(), key)?.row.locked);
        });

        const lock = within(await row("Key people")).getByRole("button", { name: "Lock Key people" });
        assert.notStrictEqual(document.activeElement, document.body, "focus never falls to the page");
        assert.strictEqual(document.activeElement, lock, "the lock just clicked keeps focus");
    });

    it("leaves the toggles out of Tab, and reaches Hide and Lock by row keys and the row's toggles", async () => {
        const { session, key } = await openTree();
        const keyRow = await row("Key people");
        assert.equal(within(keyRow).getByRole("button", { name: "Hide Key people" }).tabIndex, -1);
        assert.equal(within(keyRow).getByRole("button", { name: "Lock Key people" }).tabIndex, -1);

        await userEvent.click(keyRow);
        await userEvent.keyboard("{Shift>}{Control>}h{/Control}{/Shift}");
        await waitFor(() => {
            assert.isTrue(findTreeRow(session.styles.tree(), key)?.row.hidden);
        });

        // The row menu offers neither: one path to each, the row's own toggle, which shows its key.
        await userEvent.click(await row("Key people"), { button: "right" });
        assert.equal((await screen.findByRole("menuitem", { name: "Rename" })).getAttribute("aria-keyshortcuts"), "F2");
        assert.isNull(screen.queryByRole("menuitem", { name: /^(Lock|Unlock|Hide|Show)\b/ }));
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("menu"));
        });
        const lockedRow = await row("Key people");
        const lock = within(lockedRow).getByRole("button", { name: "Lock Key people" });
        assert.equal(lock.getAttribute("aria-keyshortcuts"), "Shift+Control+L");
        await userEvent.click(
            page.elementLocator(lockedRow).getByRole("button", { name: "Lock Key people", exact: true }),
        );
        await waitFor(() => {
            assert.isTrue(findTreeRow(session.styles.tree(), key)?.row.locked);
        });
    });

    it("+ > Layer makes a real Layer 1 at once in rename mode; Escape keeps it, and Undo takes it back to +", async () => {
        const { session } = await openTree();
        const before = session.styles.tree().length;
        const plus = screen.getByRole("button", { name: "Add a layer or a folder" });

        await userEvent.click(page.getByRole("button", { name: "Add a layer or a folder", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Layer", exact: true }));
        const field = await screen.findByRole("textbox", { name: "Layer name" });
        await waitFor(() => {
            assert.equal(document.activeElement, field, "the name is ready to type");
        });
        assert.equal(session.styles.tree().length, before + 1, "the layer exists before anything is set");
        const added = session.styles.tree().find((each) => each.name === "Layer 1");
        assert.isDefined(added);
        const parts = session.styles.parts(added?.id ?? "");
        assert.equal(parts?.target, "both", "Both, every node and edge");
        for (const id of [parts?.node, parts?.edge]) {
            const layer = session.styles.get(id ?? "");
            assert.deepEqual(layer?.selector, { match: "everything" });
            assert.isEmpty(Object.keys(layer?.set ?? {}), "it writes nothing yet");
        }

        // Escape leaves the name as it was and keeps the layer.
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("textbox", { name: "Layer name" }));
        });
        const item = await within(tree()).findByRole("treeitem", { name: /^Layer 1, node and edge layer, / });
        assert.isNotNull(item);

        // One undo takes it away, and focus goes back to the "+".
        await userEvent.click(
            page.elementLocator(tree()).getByRole("treeitem", { name: /^Layer 1, node and edge layer, / }),
        );
        await userEvent.keyboard("{Control>}z{/Control}");
        await waitFor(() => {
            assert.equal(session.styles.tree().length, before);
            assert.equal(document.activeElement, plus);
        });
    });

    it("Delete twice: the second notice replaces the first, its Undo brings the second row back, and the notice goes", async () => {
        const { session } = await openTree();
        await userEvent.click(page.elementLocator(tree()).getByRole("treeitem", { name: /^Key people, / }));
        await userEvent.keyboard("{Delete}");
        await screen.findByText("Deleted Key people.", TOAST);
        await userEvent.click(page.elementLocator(tree()).getByRole("treeitem", { name: /^Degree, / }));
        await userEvent.keyboard("{Delete}");
        // The first delete is no longer the next undo, and the notice is another's now: it stays.
        await screen.findByText("Deleted Degree.", TOAST);
        assert.isNull(screen.queryByText("Deleted Key people.", TOAST));
        assert.notInclude(paintOrder(session), "Key people");
        assert.notInclude(paintOrder(session), "Degree");

        await userEvent.click(page.getByRole("button", { name: "Undo", exact: true }));
        await row("Degree");
        assert.include(paintOrder(session), "Degree");
        assert.notInclude(paintOrder(session), "Key people", "one undo: Key people stays deleted");
        await waitFor(() => {
            assert.isNull(screen.queryByText("Deleted Degree.", TOAST));
        });
    });

    it("names the next layer with the lowest number no row uses", async () => {
        const { session } = await openTree();
        const set = { "node.size": 1 };
        await session.styles.addRow({ name: "Layer 1", target: "node", selector: { match: "everything" }, set });
        await session.styles.addRow({ name: "Layer 3", target: "node", selector: { match: "everything" }, set });
        await userEvent.click(page.getByRole("button", { name: "Add a layer or a folder", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Layer", exact: true }));
        await waitFor(() => {
            assert.isDefined(session.styles.tree().find((each) => each.name === "Layer 2"));
        });
    });

    it("+ only adds rows (Layer, Folder); Analyze is the toolbar's button, showing Shift+A", async () => {
        await openTree();
        await userEvent.click(page.getByRole("button", { name: "Add a layer or a folder", exact: true }));
        const menu = await screen.findByRole("menu");
        assert.deepEqual(
            within(menu)
                .getAllByRole("menuitem")
                .map((item) => item.textContent.trim()),
            ["Layer", "Folder"],
        );
        await userEvent.keyboard("{Escape}");
        const analyze = within(screen.getByRole("toolbar", { name: "Canvas tools" })).getByRole("button", {
            name: "Analyze",
        });
        assert.equal(analyze.getAttribute("aria-keyshortcuts"), "Shift+A");
        await userEvent.click(
            page.getByRole("toolbar", { name: "Canvas tools" }).getByRole("button", { name: "Analyze", exact: true }),
        );
        assert.isNotNull(await screen.findByRole("dialog", { name: "Analyze" }));
    });

    it("tells a layer's kind by its glyph's tooltip and in the row's name, never where it came from", async () => {
        const { session } = await openTree();
        await session.styles.addRow({
            name: "Rims",
            target: "edge",
            selector: { match: "everything" },
            set: { "edge.width": 1 },
        });
        const item = await within(tree()).findByRole("treeitem", { name: /^Rims, edge layer, / });
        const glyph = item.querySelector<HTMLElement>("[data-kind-glyph]");
        assert.isNotNull(glyph);
        await userEvent.hover(page.elementLocator(item).getByCss("[data-kind-glyph]").first());
        // The glyph's own tooltip, after the theme's open delay: the toolbar's Analyze button, which
        // the previous test clicked, lies under the pointer when this test's workspace draws, and
        // its tooltip can still be showing as the pointer leaves it.
        assert.equal((await ownTooltip(glyph)).textContent, "Paints edges");
        // The inspector's header writes the kind in words under the name.
        await userEvent.click(page.elementLocator(tree()).getByRole("treeitem", { name: /^Rims, edge layer, / }));
        const inspector = screen.getByRole("complementary", { name: "Inspector" });
        await within(inspector).findByText("Edge layer");
    });
});
