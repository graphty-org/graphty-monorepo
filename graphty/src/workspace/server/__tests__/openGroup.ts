/**
 * Opens one of the network data form's groups of settings by real clicks: the form's "..."
 * (More settings), then the group in its menu, or straight away when the form has one group.
 */

import { page, userEvent } from "vitest/browser";

import { screen, waitFor } from "../../../test/test-utils";

/**
 * Opens a group behind the form's "...".
 * @param form - the network data form.
 * @param name - the group's name ("Connection", "Expand on double-click", "Reading", ...).
 * @returns the group's pop-over.
 */
export async function openGroup(form: HTMLElement, name: string): Promise<HTMLElement> {
    const open = screen.queryByRole("dialog", { name });
    if (open !== null) {
        return open;
    }
    // A menu closed a moment ago may still be drawn while it fades: wait for it to go first.
    await waitFor(() => {
        if (screen.queryByRole("menu") !== null) {
            throw new Error("a menu is still open");
        }
    });
    await userEvent.click(page.elementLocator(form).getByRole("button", { name: /More settings/ }));
    // A form with one group opens it; one with more opens the menu of them.
    const menu = await waitFor(() => {
        const shown = screen.queryByRole("menu");
        if (shown === null && screen.queryByRole("dialog", { name }) === null) {
            throw new Error(`neither the menu nor ${name} opened`);
        }
        return shown;
    });
    if (menu !== null) {
        await userEvent.click(page.getByRole("menuitemcheckbox", { name, exact: true }));
    }
    return screen.findByRole("dialog", { name });
}
