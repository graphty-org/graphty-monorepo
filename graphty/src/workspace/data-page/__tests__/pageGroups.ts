/**
 * Opens the Data page's "..." groups and picks in them as a reader does, for its tests.
 */

import { page, userEvent } from "vitest/browser";

import { screen, within } from "../../../test/test-utils";

/**
 * Opens one of the table pane's "..." groups, File settings or Load options, unless it is open.
 * @param group - the group's name.
 * @returns its pop-over.
 */
export async function openGroup(group: "File settings" | "Load options"): Promise<HTMLElement> {
    const open = screen.queryByRole("dialog", { name: group });
    if (open !== null) {
        return open;
    }
    const main = screen.getByRole("region", { name: "Table" });
    await userEvent.click(page.elementLocator(main).getByRole("button", { name: "More", exact: true }));
    await userEvent.click(page.getByRole("menuitem", { name: group, exact: true }));
    return screen.findByRole("dialog", { name: group });
}

/**
 * Picks one option of a grouped-buttons choice in a "..." group, as a reader clicks its words.
 * @param group - the group.
 * @param label - the choice's name.
 * @param option - the option's words.
 */
export async function chooseIn(group: "File settings" | "Load options", label: string, option: string): Promise<void> {
    const panel = await openGroup(group);
    const choice = within(panel).getByRole("radiogroup", { name: label });
    await userEvent.click(page.elementLocator(choice).getByText(option, { exact: true }));
}
