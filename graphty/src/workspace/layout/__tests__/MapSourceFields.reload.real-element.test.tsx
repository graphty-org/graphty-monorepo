/**
 * A reload of this tab puts back the Map layout form's map of the reader's own as they left it
 * (issue #10850): Tiles picked before its address is typed, and the Credit typed before that
 * address. Safari ends a background tab and loads it again, often with its session storage
 * emptied, so each case runs with that storage kept and with it emptied. Real element, real
 * autosave, real input.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { afterEach, assert, beforeAll, beforeEach, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { pickByKeys } from "../../../test/pick-by-keys";
import { forgetAutosave, openAutosaved, reload } from "../../../test/reload";
import { screen, waitFor, within } from "../../../test/test-utils";

type Element = HTMLElementTagNameMap["graphty-element"];

/** Starts with nothing kept: no autosaved work, nothing in this tab's session storage. */
async function forget(): Promise<void> {
    await forgetAutosave();
    sessionStorage.clear();
}

/**
 * The workspace's element.
 * @returns the element.
 */
function element(): Element {
    const found = document.querySelector<Element>("graphty-element:not([data-start-page])");
    if (found === null) {
        throw new Error("no workspace element");
    }
    return found;
}

/**
 * Opens the Layout popover on the Map form.
 * @returns the popover.
 */
async function openMapForm(): Promise<HTMLElement> {
    const tool = await screen.findByRole("button", { name: "Layout" });
    await waitFor(() => {
        assert.isFalse(tool.hasAttribute("aria-disabled"));
    });
    await userEvent.click(page.getByRole("button", { name: "Layout", exact: true }));
    const popover = await screen.findByRole("dialog", { name: "Layout" });
    const map = within(popover).getByRole("option", { name: /^Map/ });
    await waitFor(() => {
        assert.notStrictEqual(map.getAttribute("aria-disabled"), "true", "the graph has locations");
    });
    await userEvent.click(page.elementLocator(popover).getByRole("option", { name: /^Map/ }));
    await screen.findByRole("combobox", { name: "Map" });
    return popover;
}

/**
 * A field's value in the Map form.
 * @param role - the field's role.
 * @param name - its name.
 * @returns the value.
 */
function field(role: "combobox" | "textbox", name: string): string {
    const popover = screen.getByRole("dialog", { name: "Layout" });
    return within(popover).getByRole<HTMLInputElement>(role, { name }).value;
}

describe.each([{ lostSession: false }, { lostSession: true }])(
    "the Map form's own map across a reload (session storage emptied: $lostSession)",
    ({ lostSession }) => {
        beforeAll(async () => {
            await page.viewport(1440, 900);
        });
        beforeEach(forget);
        afterEach(forget);

        it("keeps Tiles picked and the Credit typed before an address, which the address then uses", async () => {
            const before = await openAutosaved("Les Miserables");
            // Three places, so the Map layout can read locations from this graph.
            await element().session.data.addNodes([
                { id: "SEA", lat: 47.61, lng: -122.33 },
                { id: "CHI", lat: 41.88, lng: -87.63 },
                { id: "NYC", lat: 40.71, lng: -74.01 },
            ]);
            const popover = await openMapForm();
            await pickByKeys(popover, "Map", "Tiles");
            await userEvent.type(
                page.elementLocator(popover).getByRole("textbox", { name: "Credit", exact: true }),
                "Test tiles{Tab}",
            );
            await waitFor(() => {
                assert.strictEqual(field("combobox", "Map"), "Tiles");
                assert.strictEqual(field("textbox", "Credit"), "Test tiles");
            });

            // reload() itself checks that the popover, the form and its fields come back as left.
            const after = await reload(before, { lostSession });
            await waitFor(() => {
                assert.strictEqual(field("combobox", "Map"), "Tiles");
                assert.strictEqual(field("textbox", "Credit"), "Test tiles");
            });

            const back = screen.getByRole("dialog", { name: "Layout" });
            await userEvent.type(
                page.elementLocator(back).getByRole("textbox", { name: "Address", exact: true }),
                "http://127.0.0.1:9/{{z}/{{x}/{{y}.png{Enter}",
            );
            await userEvent.click(page.elementLocator(back).getByRole("button", { name: "Apply", exact: true }));
            await waitFor(() => {
                assert.deepStrictEqual(element().session.layout.options.map, {
                    tiles: "http://127.0.0.1:9/{z}/{x}/{y}.png",
                    attribution: "Test tiles",
                });
            });
            after.view.unmount();
        });
    },
);
