/**
 * A reload of this tab puts back the Style tab as the reader left it: the Shaders gallery open on its search
 * and origin, and a shader parameter's name typed in the shader editor and not yet written. Safari ends a background tab and loads it again, often with its session storage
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
import { showKind } from "./kindTab";
import { openShaderList } from "./v2Harness";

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
    const tab = await screen.findByTestId("style-tab");
    await showKind("node");
    return tab;
}

/**
 * Opens the Busy layer's Shaders gallery from its Effects "+" > Shader.
 * @param tab - the Style tab.
 * @returns the gallery.
 */
async function openGallery(tab: HTMLElement): Promise<HTMLElement> {
    await openShaderList(tab, "node");
    return screen.findByTestId("shader-gallery");
}

describe.each([{ lostSession: false }, { lostSession: true }])(
    "the Style tab across a reload (session storage emptied: $lostSession)",
    ({ lostSession }) => {
        beforeAll(async () => {
            await page.viewport(1440, 900);
        });
        beforeEach(forget);
        afterEach(forget);

        it("reopens the Shaders gallery on the search typed and the origin picked", async () => {
            const before = await openAutosaved("Paper citations");
            const gallery = await openGallery(await openBusy());
            await userEvent.click(page.elementLocator(gallery).getByText("Built in", { exact: true }));
            await userEvent.click(
                page.elementLocator(gallery).getByRole("textbox", { name: "Find node shader", exact: true }),
            );
            await userEvent.keyboard("glo");

            const after = await reload(before, { lostSession });
            const again = await screen.findByTestId("shader-gallery");
            const search = within(again).getByRole<HTMLInputElement>("textbox", { name: "Find node shader" });
            assert.strictEqual(search.value, "glo");
            const origin = within(again).getByRole<HTMLInputElement>("radio", { name: "Built in" });
            assert.isTrue(origin.checked);
            after.view.unmount();
        });

        it("reopens the shader editor on a parameter name the reader was typing, which Enter still writes", async () => {
            const before = await openAutosaved("Paper citations");
            const gallery = await openGallery(await openBusy());
            await userEvent.click(
                page.elementLocator(gallery).getByRole("button", { name: "New shader...", exact: true }),
            );
            const dialog = await screen.findByRole("dialog", { name: "New shader" });
            await userEvent.click(
                page.elementLocator(dialog).getByRole("button", { name: "Add to node parameters", exact: true }),
            );
            await within(dialog).findByRole("textbox", { name: "param1 name" });
            await userEvent.click(
                page.elementLocator(dialog).getByRole("textbox", { name: "param1 name", exact: true }),
            );
            await userEvent.keyboard("{Control>}a{/Control}tint");

            const after = await reload(before, { lostSession });
            const back = await screen.findByRole("dialog", { name: "New shader" });
            const name = await within(back).findByRole<HTMLInputElement>("textbox", { name: "param1 name" });
            assert.strictEqual(name.value, "tint");
            await userEvent.click(page.elementLocator(back).getByRole("textbox", { name: "param1 name", exact: true }));
            await userEvent.keyboard("{Enter}");
            // Renamed: the row is named tint, and no row is named param1 any more.
            await waitFor(() => {
                assert.isNotEmpty(within(back).queryAllByRole("textbox", { name: "tint name" }));
                assert.isNull(within(back).queryByRole("textbox", { name: "param1 name" }));
            });
            after.view.unmount();
        });
    },
);
