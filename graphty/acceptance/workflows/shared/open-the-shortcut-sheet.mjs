/**
 * Open the keyboard shortcut sheet: ? on the workspace, or Main menu > Keyboard shortcuts, opens the
 * sheet listing every command with its key, and Escape closes it
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Open the keyboard shortcut
 * sheet").
 */
import assert from "node:assert/strict";

import { openSample } from "../steps.mjs";

/**
 * The open sheet, as a user finds it.
 * @param page the page
 * @returns the dialog, as a locator
 */
const sheet = (page) => page.getByRole("dialog", { name: "Keyboard shortcuts" });

/** What a user sees with the sheet open: the Undo command and its key. */
const lists = {
    "the sheet lists the Undo command with its key, Z with the control key": async (g) => {
        const dialog = sheet(g.page);
        assert.ok(await dialog.isVisible(), "the sheet is open");
        // the sheet's page of every group, read as a user reads it: each command, then its keys
        const text = await dialog.getByRole("region", { name: "All" }).innerText();
        assert.match(text, /^Undo\s*\n\s*(Mod|Ctrl|Control|Cmd)\s*\+\s*Z\s*$/im);
    },
};

export default {
    id: "open-the-shortcut-sheet",
    name: "Open the keyboard shortcut sheet",
    cases: [
        {
            name: "press ?",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("press ?", () => u.key("?"));
            },
            checks: lists,
        },
        {
            name: "Main menu > Keyboard shortcuts",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("Main menu, then Keyboard shortcuts", async () => {
                    await u.click("Main menu");
                    await u.page.getByRole("menuitem", { name: /^Keyboard shortcuts/ }).click();
                });
            },
            checks: lists,
        },
        {
            name: "Escape closes it",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("press ?", async () => {
                    await u.key("?");
                    await sheet(u.page).waitFor();
                });
                await u.step("press Escape", () => u.key("Escape"));
            },
            checks: {
                "the sheet is closed": async (g) => assert.equal(await sheet(g.page).count(), 0),
            },
        },
    ],
};
