/**
 * A reload of this tab puts back Settings as the reader left it (issue #11789): open on General,
 * with a name typed in Your name and not yet taken. Safari ends a background tab and loads it again,
 * often with its session storage emptied, so the case runs with that storage kept and with it
 * emptied. Real element, real autosave, real input.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { afterEach, assert, beforeAll, beforeEach, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { forgetAutosave, openAutosaved, reload } from "../../../test/reload";
import { screen, waitFor, within } from "../../../test/test-utils";
import { readAuthor } from "../preferences";

/** Starts with nothing kept: no autosaved work, no stored name, nothing in this tab's session storage. */
async function forget(): Promise<void> {
    await forgetAutosave();
    sessionStorage.clear();
    localStorage.clear();
}

describe.each([{ lostSession: false }, { lostSession: true }])(
    "Settings across a reload (session storage emptied: $lostSession)",
    ({ lostSession }) => {
        beforeAll(async () => {
            await page.viewport(1440, 900);
        });
        beforeEach(forget);
        afterEach(forget);

        it("reopens with the name typed in Your name and not yet taken", async () => {
            const before = await openAutosaved("Les Miserables");
            await userEvent.keyboard("{Control>},{/Control}");
            const dialog = await screen.findByRole("dialog", { name: "Settings" });
            const field = await within(dialog).findByRole<HTMLInputElement>("textbox", { name: "Your name" });
            await userEvent.click(page.elementLocator(dialog).getByRole("textbox", { name: "Your name", exact: true }));
            await userEvent.keyboard("Ada Lovelace");
            await waitFor(() => {
                assert.strictEqual(field.value, "Ada Lovelace");
            });
            // Typed, not taken: the field is written on leaving it or Enter.
            assert.strictEqual(readAuthor(), "");

            // reload() itself checks that Settings comes back open with the same words in the field.
            const after = await reload(before, { lostSession });
            const again = await screen.findByRole("dialog", { name: "Settings" });
            const kept = await within(again).findByRole<HTMLInputElement>("textbox", { name: "Your name" });
            assert.strictEqual(kept.value, "Ada Lovelace");
            assert.strictEqual(readAuthor(), "");
            after.view.unmount();
        });
    },
);
