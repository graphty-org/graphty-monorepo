/**
 * Style panel v2 across a reload (owner, 2026-11-24: our checks must catch a component that does not
 * save its state; he named the data selection workspace and the picked layer). The reader adds a layer,
 * names it "test", picks it, and opens its data selection workspace from the v2 "Select nodes..." line;
 * after a reload, with this tab's session storage kept and emptied (as Safari empties it), the "test"
 * row is still picked and its workspace is open again. With the workspace
 * remounted without a reload (a Vite hot swap in development, issue #9982) the same comes back. The find
 * box's words come back too. Real element, real autosave, real clicks and typing (issue #9973).
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { afterEach, assert, beforeAll, beforeEach, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { forgetAutosave, openAutosaved, reload, type ReloadOptions } from "../../../test/reload";
import { screen, waitFor, within } from "../../../test/test-utils";
import { showKind } from "./kindTab";

/** Starts with nothing kept: no autosaved work and nothing in this tab's session storage. */
async function forget(): Promise<void> {
    await forgetAutosave();
    sessionStorage.clear();
}

/**
 * The style tree's picked row, waited for.
 * @param name - the start of the row's name.
 * @returns the row.
 */
async function picked(name: string): Promise<HTMLElement> {
    const tree = await screen.findByRole("tree", { name: "Style layers" });
    return within(tree).findByRole("treeitem", { selected: true, name: new RegExp(`^${name}, `) });
}

/**
 * Opens the picked layer's Style tab on its node side.
 * @returns the Style tab.
 */
async function nodeStyleTab(): Promise<HTMLElement> {
    const inspector = screen.getByRole("complementary", { name: "Inspector" });
    const style = await within(inspector).findByRole("tab", { name: "Style" });
    if (style.getAttribute("aria-selected") !== "true") {
        await userEvent.click(page.elementLocator(inspector).getByRole("tab", { name: "Style", exact: true }));
    }
    const tab = await screen.findByTestId("style-tab");
    await showKind("node");
    return tab;
}

/** Adds a layer and names it "test", which picks it. */
async function addTestLayer(): Promise<void> {
    await userEvent.click(page.getByRole("button", { name: "Add a layer or a folder" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Layer", exact: true }));
    await screen.findByRole("textbox", { name: "Layer name" });
    await userEvent.clear(page.getByRole("textbox", { name: "Layer name", exact: true }));
    await userEvent.type(page.getByRole("textbox", { name: "Layer name", exact: true }), "test{Enter}");
    await picked("test");
}

/** Waits until the selection workspace is open, fully drawn, on the layer "test". */
async function workspaceOnTest(): Promise<void> {
    await waitFor(() => {
        const head = document.querySelector(".sel-ws .sel-ws-head");
        assert.include(head?.textContent ?? "", "test", "the selection workspace is open on test");
        assert.isNull(head?.querySelector("[data-drawing]") ?? null, "the workspace is still opening");
    });
}

describe.each<ReloadOptions>([{ lostSession: false }, { lostSession: true }, { remount: true }])(
    "the v2 Style panel across a reload (%o)",
    (how) => {
        withFeatures(["file-styles", "style-panel-v2"]);
        beforeAll(async () => {
            await page.viewport(1440, 900);
        });
        beforeEach(forget);
        afterEach(forget);

        it("a renamed layer stays picked and its Select nodes workspace comes back", async () => {
            const before = await openAutosaved("Les Miserables");
            await addTestLayer();
            const tab = await nodeStyleTab();
            await userEvent.click(
                page.elementLocator(tab).getByRole("button", { name: /^Select nodes\.\.\./, exact: true }),
            );
            await workspaceOnTest();

            const after = await reload(before, how);
            await picked("test");
            await workspaceOnTest();
            after.view.unmount();
        });

        it("the find box keeps its words", async () => {
            const before = await openAutosaved("Les Miserables");
            await addTestLayer();
            const tab = await nodeStyleTab();
            await userEvent.type(
                page.elementLocator(tab).getByRole("searchbox", { name: "Find a setting", exact: true }),
                "color",
            );

            const after = await reload(before, how);
            await picked("test");
            const again = await screen.findByTestId("style-tab");
            await waitFor(() => {
                assert.strictEqual(
                    within(again).getByRole<HTMLInputElement>("searchbox", { name: "Find a setting" }).value,
                    "color",
                );
            });
            after.view.unmount();
        });
    },
);
