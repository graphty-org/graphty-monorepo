/**
 * A reload of this tab puts back the Views place as the reader left it (issue #10850): the camera
 * card and the tour card they unfolded. Safari ends a background tab and loads it again, often with
 * its session storage emptied, so each case runs with that storage kept and with it emptied. Real
 * element, real autosave, real input.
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
 * Opens the Views place from the rail.
 * @returns the place.
 */
async function openViews(): Promise<HTMLElement> {
    await userEvent.click(
        page.getByRole("toolbar", { name: "Places", exact: true }).getByRole("button", { name: "Views", exact: true }),
    );
    return screen.findByRole("region", { name: "Views place" });
}

describe.each([{ lostSession: false }, { lostSession: true }])(
    "the Views place across a reload (session storage emptied: $lostSession)",
    ({ lostSession }) => {
        beforeAll(async () => {
            await page.viewport(1440, 900);
        });
        beforeEach(forget);
        afterEach(forget);

        it("reopens with the camera and the tour the reader unfolded", async () => {
            const before = await openAutosaved("Les Miserables");
            const place = await openViews();
            await userEvent.click(
                page.elementLocator(place).getByRole("button", { name: "Expand Front", exact: true }),
            );
            await userEvent.click(page.elementLocator(place).getByRole("button", { name: "New tour", exact: true }));
            // A new tour opens unfolded with its name ready to type: Enter keeps the name it was given.
            const naming = await within(place).findByRole("textbox", { name: /^Rename / });
            const name = (naming.getAttribute("aria-label") ?? "").replace(/^Rename /, "");
            await userEvent.keyboard("{Enter}");
            await waitFor(() => {
                assert.isNull(within(place).queryByRole("textbox", { name: /^Rename / }));
            });
            await within(place).findByRole("button", { name: `Collapse ${name}` });
            await within(place).findByRole("button", { name: "Collapse Front" });

            // reload() itself checks that both cards come back unfolded, and nothing else changed.
            const after = await reload(before, { lostSession });
            const again = await screen.findByRole("region", { name: "Views place" });
            await within(again).findByRole("button", { name: "Collapse Front" });
            await within(again).findByRole("button", { name: `Collapse ${name}` });
            assert.isNull(within(again).queryByRole("button", { name: "Collapse Top" }));
            after.view.unmount();
        });

        it("reopens a tour with the stops the reader folded still folded (#11811)", async () => {
            const before = await openAutosaved("Les Miserables");
            const place = await openViews();
            await userEvent.click(page.elementLocator(place).getByRole("button", { name: "New tour", exact: true }));
            const naming = await within(place).findByRole("textbox", { name: /^Rename / });
            const name = (naming.getAttribute("aria-label") ?? "").replace(/^Rename /, "");
            await userEvent.keyboard("{Enter}");
            for (const camera of ["Top", "Front"]) {
                await userEvent.click(
                    page.elementLocator(place).getByRole("button", { name: `Add camera to ${name}`, exact: true }),
                );
                await userEvent.click(page.getByRole("menuitem", { name: camera, exact: true }));
            }
            await within(place).findByRole("region", { name: "Stop 2" });
            await userEvent.click(page.elementLocator(place).getByRole("button", { name: /^Collapse Stop 2/ }));
            await within(place).findByRole("button", { name: /^Expand Stop 2/ });

            // reload() itself checks that the folds come back as they were.
            const after = await reload(before, { lostSession });
            const again = await screen.findByRole("region", { name: "Views place" });
            await within(again).findByRole("button", { name: /^Expand Stop 2/ });
            await within(again).findByRole("button", { name: /^Collapse Stop 1/ });
            after.view.unmount();
        });
    },
);
