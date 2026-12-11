/**
 * A label drawn as a card, in the Style panel's Text section, on the REAL graphty-element: a reader adds a Label
 * from the Text "+", links it to its first value, picks the Card preset, makes its words a Formatted string with
 * the value in bold and a second line of words and a value, switches the card's Box shadow off, and the node's
 * label reads the card's lines; the minus removes the card. A line written by hand (a Community line in a card a
 * project file saved) is shown as written and kept.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, beforeAll, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { CARD_LOOK } from "../cardLook";
import { showKind } from "./kindTab";
import { addLinkedLabel, closeSettings, openGroup, pickKind, sectionOf } from "./v2Harness";

const NODES = [
    { id: "1", name: "Alpha", dept: "east" },
    { id: "2", name: "Beta", dept: "west" },
];

type Element = HTMLElementTagNameMap["graphty-element"];

/**
 * Renders the workspace on the Everything row, waits for the element and loads two nodes.
 * @returns the session, the element and the store.
 */
async function opened(): Promise<{ session: GraphSession; element: Element; store: WorkspaceStore }> {
    const store = createWorkspaceStore({ project: { name: "Card", id: 1 }, inspected: { kind: "everything-row" } });
    render(<Workspace store={store} />);
    let element: Element | null = null;
    await waitFor(() => {
        element = document.querySelector("graphty-element");
        assert.isDefined(element?.session);
    });
    if (element === null) {
        throw new Error("the element never came up");
    }
    const { session } = element as Element;
    await session.data.addNodes(NODES);
    return { session, element, store };
}

/**
 * The label layer the reader's rows write.
 * @param session - the element's session.
 * @returns it, if it exists.
 */
function labelLayer(session: GraphSession): ReturnType<GraphSession["styles"]["list"]>[number] | undefined {
    return session.styles
        .list()
        .find((l) => l.encode?.["node.label"] !== undefined || l.set?.["node.labelStyle"] !== undefined);
}

/**
 * The node label style the reader's layer sets.
 * @param session - the element's session.
 * @returns it, or undefined.
 */
function labelStyle(session: GraphSession): Record<string, unknown> | undefined {
    const style = labelLayer(session)?.set?.["node.labelStyle"];
    return typeof style === "object" ? (style as Record<string, unknown>) : undefined;
}

/**
 * The template the reader's layer writes for the node label.
 * @param session - the element's session.
 * @returns its lines, or undefined.
 */
function template(session: GraphSession): readonly string[] | undefined {
    const bound = labelLayer(session)?.encode?.["node.label"];
    return bound !== undefined && "template" in bound ? bound.template : undefined;
}

/**
 * Opens the label's source list from its source button and picks Formatted string, opening its editor.
 * @returns the editor's pop-out.
 */
async function openFormatted(): Promise<HTMLElement> {
    const source = await screen.findByRole("button", { name: /^Node (label|card) source/ });
    const name = source.getAttribute("aria-label") ?? "";
    await userEvent.click(page.getByRole("button", { name, exact: true }));
    // A label already holding a formatted string opens its editor at once; else its source list offers one.
    const list = await waitFor(() => {
        const [found] = screen.queryAllByRole("group", { name: /^Node (label|card)$/ });
        assert.isTrue(
            found !== undefined || document.querySelector("[data-formatted-text]") !== null,
            "the source list or the editor",
        );
        return found;
    });
    if (list !== undefined && document.querySelector("[data-formatted-text]") === null) {
        await userEvent.click(page.elementLocator(list).getByRole("option", { name: "Formatted string", exact: true }));
    }
    return waitFor(() => {
        const found = document.querySelector<HTMLElement>("[data-formatted-text]");
        assert.isNotNull(found, "the Formatted string pop-out is open");
        return found;
    });
}

/**
 * Puts a value at the caret of the editor's line, from Insert value.
 * @param name - the value's name.
 */
async function insert(name: string): Promise<void> {
    await userEvent.click(
        page.getByCss("[data-formatted-text]").getByRole("button", { name: /^Node (label|card) insert value/ }),
    );
    const [values] = await screen.findAllByRole("group", { name: "Insert value" });
    await userEvent.click(page.elementLocator(values).getByRole("option", { name: new RegExp(`^${name}(,|$)`) }));
}

/**
 * Opens the card row's settings pop-over.
 * @param text - the Text section.
 * @returns the pop-over.
 */
async function openSettings(text: HTMLElement): Promise<HTMLElement> {
    await userEvent.click(page.elementLocator(text).getByRole("button", { name: /^Node (label|card) settings/ }));
    return waitFor(() => {
        const found = document.querySelector<HTMLElement>("[data-thing-popover]");
        assert.isNotNull(found, "the card's settings are open");
        return found;
    });
}

describe("a label drawn as a card on the real element", () => {
    beforeAll(async () => {
        await page.viewport(1366, 768);
    });

    it("Text + Label, its Card preset and a Formatted string make a card whose lines and look are edited", async () => {
        const { session, element } = await opened();
        let tab = await screen.findByTestId("style-tab");
        await showKind("node");
        // "+" Label, linked to name: the card's first value.
        const list = await addLinkedLabel(tab, "node", "Node label");
        await userEvent.click(page.elementLocator(list).getByRole("option", { name: /^name(,|$)/ }));
        await waitFor(() => {
            assert.isDefined(labelLayer(session)?.encode?.["node.label"], "the label reads name");
        });
        await userEvent.keyboard("{Escape}");
        // The first write adds the Everything layer and draws the tab anew.
        tab = await screen.findByTestId("style-tab");
        // The Card preset is the label's look (E196).
        await pickKind(sectionOf(tab, "node-text"), "node label", "Card");
        await waitFor(() => {
            assert.equal(labelStyle(session)?.look, "card");
        });
        await closeSettings();

        // Its words as a formatted string: the value in bold, then a line of words and a value.
        await openFormatted();
        await userEvent.click(
            page.getByCss("[data-formatted-text]").getByRole("button", { name: "Bold line 1", exact: true }),
        );
        await waitFor(() => {
            assert.deepEqual(template(session), ["<bold>{data.name}</bold>"]);
        });
        await userEvent.click(
            page.getByCss("[data-formatted-text]").getByRole("button", { name: "New line", exact: true }),
        );
        await userEvent.click(
            page.getByCss("[data-formatted-text]").getByRole("textbox", { name: "Line 2", exact: true }),
        );
        await userEvent.keyboard("Dept: ");
        await insert("dept");
        await waitFor(() => {
            assert.deepEqual(template(session), ["<bold>{data.name}</bold>", "Dept: {data.dept}"]);
        });
        // Its close button closes the editor.
        await userEvent.click(page.getByRole("button", { name: /^Close Node (label|card) text$/ }));
        await waitFor(() => {
            assert.isNull(document.querySelector("[data-formatted-text]"), "the editor closed");
        });

        // The card's Box shadow, in its Box shadow group, switched off writes the element's label style.
        tab = await screen.findByTestId("style-tab");
        const settings = await openSettings(sectionOf(tab, "node-text"));
        const shadow = await openGroup(settings, "Box shadow");
        const line = await waitFor(() => {
            const found = shadow.querySelector<HTMLElement>('.ws-row[data-line="node.labelStyle.panelShadow"]');
            assert.isNotNull(found, "the Box shadow line");
            return found;
        });
        const box = within(line).getByRole<HTMLInputElement>("checkbox");
        if (!box.checked) {
            await userEvent.click(page.elementLocator(line).getByRole("checkbox"));
            await waitFor(() => {
                assert.equal(labelStyle(session)?.panelShadow, true);
            });
        }
        await userEvent.click(page.elementLocator(line).getByRole("checkbox"));
        await waitFor(() => {
            assert.equal(labelStyle(session)?.panelShadow, false);
        });
        await closeSettings();

        // The element draws the card's lines, in order.
        await session.styles.settled();
        await waitFor(() => {
            assert.equal(element.labelOf("1")?.text, "Alpha\nDept: east");
        });

        // The minus removes the card: its lines and its look.
        tab = await screen.findByTestId("style-tab");
        await userEvent.click(
            page
                .elementLocator(sectionOf(tab, "node-text"))
                .getByRole("button", { name: /^Remove node (label|card)$/ }),
        );
        await waitFor(() => {
            assert.isUndefined(template(session));
            assert.isUndefined(labelStyle(session)?.panelShadow);
            assert.isUndefined(labelStyle(session)?.look);
        });
    });

    it("keeps a line written by hand and shows it as written", async () => {
        const { session, store } = await opened();
        const community = "Community {results.louvain.group|rank} of {results.louvain.group|count}";
        // A card layer as a project file saved it, its third line written by hand.
        const card = await session.styles.add({
            name: "Selected card",
            target: "node",
            selector: { match: "member", of: "selection" },
            set: { "node.labelStyle": { enabled: true, ...CARD_LOOK } },
            encode: {
                "node.label": {
                    template: ["<bold>{data.id}</bold>", "Connections: {results.degree.value}", community],
                },
            },
        });
        store.set({ inspected: { kind: "layer-row", id: card.id } });
        await showKind("node");
        const pop = await openFormatted();
        // The hand-written line is its own line of the editor, its values shown by name, never cut.
        const third = await waitFor(() => within(pop).getByRole<HTMLInputElement>("textbox", { name: "Line 3" }));
        assert.match(third.value, /^Community \{[^{}]+\} of \{[^{}]+\}$/, "shown as written");

        // An edit elsewhere on the card keeps the hand-written line exactly.
        await userEvent.click(
            page.getByCss("[data-formatted-text]").getByRole("button", { name: "New line", exact: true }),
        );
        await userEvent.click(
            page.getByCss("[data-formatted-text]").getByRole("textbox", { name: "Line 4", exact: true }),
        );
        await insert("name");
        await waitFor(() => {
            const bound = session.styles.get(card.id)?.encode?.["node.label"];
            const lines = bound !== undefined && "template" in bound ? bound.template : [];
            assert.lengthOf(lines, 4);
            assert.equal(lines[2], community);
            assert.equal(lines[3], "{data.name}");
        });
    });
});
