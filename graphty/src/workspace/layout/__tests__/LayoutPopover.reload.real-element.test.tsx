/**
 * A reload of this tab puts back the Layout popover as the reader left it (issue #10850): the
 * layout form open beside the list, with the settings changed in it and not yet applied, and those
 * changes again in a form closed without Apply and opened after the reload.
 * Safari ends a background tab and loads it again, often with its session storage emptied, so each
 * case runs with that storage kept and with it emptied. Real element, real autosave, real input.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { afterEach, assert, beforeAll, beforeEach, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { forgetAutosave, openAutosaved, reload } from "../../../test/reload";
import { screen, waitFor, within } from "../../../test/test-utils";

/** Starts with nothing kept: no autosaved work, nothing in this tab's session storage. */
async function forget(): Promise<void> {
    await forgetAutosave();
    sessionStorage.clear();
}

/**
 * Opens the toolbar's Layout popover and the Random layout's form from its list.
 * @returns the Random form.
 */
async function openRandom(): Promise<HTMLElement> {
    const tool = await screen.findByRole("button", { name: "Layout" });
    await waitFor(() => {
        assert.isFalse(tool.hasAttribute("aria-disabled"));
    });
    await userEvent.click(page.getByRole("button", { name: "Layout", exact: true }));
    const popover = await screen.findByRole("dialog", { name: "Layout" });
    await userEvent.click(page.elementLocator(popover).getByRole("option", { name: /^Random/ }));
    return screen.findByRole("form", { name: "Random" });
}

/**
 * Types a new Seed into the Random form and Tabs out of it, which writes it without applying it.
 * @param seed - the seed.
 */
async function typeSeed(seed: string): Promise<void> {
    const field = page.getByRole("form", { name: "Random", exact: true }).getByRole("spinbutton", { name: "Seed" });
    await userEvent.clear(field);
    await userEvent.type(field, `${seed}{Tab}`);
    await waitFor(() => {
        assert.strictEqual(seedNow(), seed);
    });
}

/**
 * The Seed the Random form shows.
 * @returns its text.
 */
function seedNow(): string {
    return within(screen.getByRole("form", { name: "Random" })).getByRole<HTMLInputElement>("spinbutton", {
        name: "Seed",
    }).value;
}

describe.each([{ lostSession: false }, { lostSession: true }])(
    "the Layout popover across a reload (session storage emptied: $lostSession)",
    ({ lostSession }) => {
        beforeAll(async () => {
            await page.viewport(1440, 900);
        });
        beforeEach(forget);
        afterEach(forget);

        it("reopens on the form that was open, with the Seed typed and not applied", async () => {
            const before = await openAutosaved("Les Miserables");
            await openRandom();
            await typeSeed("42");

            // reload() itself checks that the popover, the form and the Seed come back as left.
            const after = await reload(before, { lostSession });
            await waitFor(() => {
                assert.strictEqual(seedNow(), "42");
            });
            assert.notStrictEqual(
                document.querySelector<HTMLElementTagNameMap["graphty-element"]>(
                    "graphty-element:not([data-start-page])",
                )?.session?.layout.id,
                "random",
                "nothing was applied",
            );
            after.view.unmount();
        });

        it("keeps the Seed typed in a form closed without Apply", async () => {
            const before = await openAutosaved("Les Miserables");
            await openRandom();
            await typeSeed("42");
            // The form's close button closes it, and Esc then closes the list.
            await userEvent.click(page.getByRole("button", { name: "Close Random", exact: true }));
            await waitFor(() => {
                assert.isNull(screen.queryByRole("form", { name: "Random" }));
            });
            await userEvent.keyboard("{Escape}");
            await waitFor(() => {
                assert.isNull(screen.queryByRole("dialog", { name: "Layout" }));
            });

            const after = await reload(before, { lostSession });
            await openRandom();
            assert.strictEqual(seedNow(), "42");
            after.view.unmount();
        });
    },
);
