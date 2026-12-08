/**
 * A reload of this tab puts back the Style tab as the reader left it: the words typed in a label
 * card's row and not yet written, the label's settings page open on the page picked, and Find a
 * setting's words. Safari ends a background tab and loads it again, often with its session storage
 * emptied, so each case runs with that storage kept and with it emptied. Real element, real
 * autosave, real input.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { afterEach, assert, beforeAll, beforeEach, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { forgetAutosave, openAutosaved, reload } from "../../../test/reload";
import { screen, waitFor, within } from "../../../test/test-utils";

/** Starts with nothing kept: no autosaved work, nothing in this tab's session storage. */
async function forget(): Promise<void> {
    await forgetAutosave();
    sessionStorage.clear();
    localStorage.clear();
}

/**
 * The opened element's session.
 * @returns it, once it is up.
 */
async function sessionNow(): Promise<GraphSession> {
    return waitFor(() => {
        const found = document.querySelector<HTMLElementTagNameMap["graphty-element"]>(
            "graphty-element:not([data-start-page])",
        );
        assert.isDefined(found?.session);
        return found.session;
    });
}

/**
 * Adds a layer "Busy" over every node whose label is a card of one row, the paper's year, and
 * picks it in the style tree, as a reader does.
 * @returns the Style tab.
 */
async function openBusy(): Promise<HTMLElement> {
    const session = await sessionNow();
    await session.styles.add({
        name: "Busy",
        target: "node",
        selector: { match: "everything" },
        set: { "node.color": "#d55e00", "node.labelStyle": { background: "#ffffff" } },
        encode: { "node.label": { template: ["{data.year}"] } },
    });
    await session.styles.settled();
    const tree = await screen.findByRole("tree", { name: "Style layers" });
    await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: /^Busy, / }));
    return screen.findByTestId("style-tab");
}

/**
 * The card's lines, as the Busy layer writes them.
 * @param session - the element's session.
 * @returns them, if any.
 */
function cardLines(session: GraphSession): readonly string[] | undefined {
    const bound = session.styles.list().find((each) => each.name === "Busy")?.encode?.["node.label"];
    return bound !== undefined && "template" in bound ? bound.template : undefined;
}

describe.each([{ lostSession: false }, { lostSession: true }])(
    "the Style tab across a reload (session storage emptied: $lostSession)",
    ({ lostSession }) => {
        beforeAll(async () => {
            await page.viewport(1440, 900);
        });
        beforeEach(forget);
        afterEach(forget);

        it("reopens a card row on the words the reader was typing, which Enter still writes", async () => {
            const before = await openAutosaved("Paper citations");
            const tab = await openBusy();
            const text = within(tab).getByRole("group", { name: "Text" });
            await userEvent.click(
                page.elementLocator(text).getByRole("button", { name: "Node label settings", exact: true }),
            );
            const settings = await screen.findByRole("dialog", { name: "Label settings" });
            await userEvent.click(
                page.elementLocator(settings).getByRole("textbox", { name: "Card row 1 words", exact: true }),
            );
            await userEvent.keyboard("Year ");

            const after = await reload(before, { lostSession });
            const back = await screen.findByRole("dialog", { name: "Label settings" });
            const words = within(back).getByRole<HTMLInputElement>("textbox", { name: "Card row 1 words" });
            assert.strictEqual(words.value, "Year ");
            const reopened = await sessionNow();
            assert.deepEqual(cardLines(reopened), ["{data.year}"], "nothing is written before Enter");
            await userEvent.click(page.elementLocator(back).getByRole("textbox", { name: "Card row 1 words" }));
            await userEvent.keyboard("{Enter}");
            await waitFor(() => {
                assert.deepEqual(cardLines(reopened), ["Year {data.year}"]);
            });
            after.view.unmount();
        });

        it("reopens the text settings page on the page the reader picked", async () => {
            const before = await openAutosaved("Paper citations");
            const tab = await openBusy();
            await userEvent.click(
                page.elementLocator(tab).getByRole("button", { name: "Node text settings", exact: true }),
            );
            const pane = await screen.findByRole("dialog", { name: "Node text" });
            const pages = within(pane).getByRole("radiogroup", { name: "Label settings page" });
            await userEvent.click(page.elementLocator(pages).getByText("Place", { exact: true }));
            await waitFor(() => {
                assert.isNotNull(pane.querySelector('[data-unset-line="node.labelOffsetX"]'));
            });

            // reload() itself checks that the page comes back open on the same page.
            const after = await reload(before, { lostSession });
            const again = await screen.findByRole("dialog", { name: "Node text" });
            const picked = within(again).getByRole<HTMLInputElement>("radio", { name: "Place" });
            assert.isTrue(picked.checked);
            assert.isNotNull(again.querySelector('[data-unset-line="node.labelOffsetX"]'));
            after.view.unmount();
        });

        it("reopens Find a setting on the words the reader typed", async () => {
            const before = await openAutosaved("Paper citations");
            const tab = await openBusy();
            await userEvent.click(
                page.elementLocator(tab).getByRole("searchbox", { name: "Find a setting", exact: true }),
            );
            await userEvent.keyboard("stroke");
            await waitFor(() => {
                assert.isNotNull(tab.querySelector("[data-find-results]"));
            });

            const after = await reload(before, { lostSession });
            const again = await screen.findByTestId("style-tab");
            const box = within(again).getByRole<HTMLInputElement>("searchbox", { name: "Find a setting" });
            assert.strictEqual(box.value, "stroke");
            assert.isNotNull(again.querySelector("[data-find-results]"));
            after.view.unmount();
        });
    },
);
