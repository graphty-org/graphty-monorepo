/**
 * A reload of this tab puts back Keyboard shortcuts as the reader left it: open, on the group they
 * picked. Safari ends a background tab and loads it again, often with its session storage emptied,
 * so the case runs with that storage kept and with it emptied. Real element, real autosave, real
 * input.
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
    localStorage.clear();
}

describe.each([{ lostSession: false }, { lostSession: true }])(
    "Keyboard shortcuts across a reload (session storage emptied: $lostSession)",
    ({ lostSession }) => {
        beforeAll(async () => {
            await page.viewport(1440, 900);
        });
        beforeEach(forget);
        afterEach(forget);

        it("reopens on the group the reader picked", async () => {
            const before = await openAutosaved("Les Miserables");
            await userEvent.keyboard("?");
            const dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
            const groups = within(dialog).getByRole("grid", { name: "Shortcut groups" });
            await userEvent.click(page.elementLocator(groups).getByRole("gridcell", { name: "Drawing" }));
            await waitFor(() => {
                assert.isNotNull(within(dialog).queryByRole("region", { name: "Drawing" }));
            });

            // reload() itself checks that the dialog comes back open on the same group.
            const after = await reload(before, { lostSession });
            const again = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
            assert.isNotNull(within(again).getByRole("region", { name: "Drawing" }));
            const picked = within(again).getByRole("gridcell", { name: "Drawing" });
            assert.strictEqual(picked.getAttribute("aria-current"), "page");
            after.view.unmount();
        });
    },
);
