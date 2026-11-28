/**
 * Drives the Sections drop-down of Save as and Open (a multi-select listing, for Save as, its
 * presets first) by real clicks, and reads what it holds.
 */

import { page, userEvent } from "vitest/browser";

import { screen } from "./test-utils";

/**
 * Opens the Sections list.
 * @param dialog - the Save as or Open dialog.
 * @returns the list.
 */
export async function openSections(dialog: HTMLElement): Promise<HTMLElement> {
    await userEvent.click(page.elementLocator(dialog).getByRole("textbox", { name: "Sections", exact: true }));
    return screen.findByRole("listbox");
}

/**
 * Picks one entry of the Sections list: a section (which it then adds or takes out) or a preset.
 * @param dialog - the Save as or Open dialog.
 * @param name - the section's or preset's name, as the list says it.
 */
export async function pickSection(dialog: HTMLElement, name: string): Promise<void> {
    await openSections(dialog);
    // A section's line also says what it holds; "Style" is never the preset "Style only".
    await userEvent.click(page.getByRole("listbox").getByRole("option", { name: new RegExp(`^${name}(?! only)`) }));
    await closeSections(dialog);
}

/**
 * Closes the Sections list with a click on the dialog's title.
 * @param dialog - the Save as or Open dialog.
 */
export async function closeSections(dialog: HTMLElement): Promise<void> {
    if (screen.queryByRole("listbox") !== null) {
        await userEvent.click(page.elementLocator(dialog).getByRole("heading", { level: 2 }));
    }
}

/**
 * @param dialog - the Save as or Open dialog.
 * @returns the sections it holds, in order.
 */
export function chosenSections(dialog: HTMLElement): string[] {
    const field = dialog.querySelector(".mantine-MultiSelect-root");
    return [...(field?.querySelectorAll(".mantine-Pill-label") ?? [])].map((pill) => pill.textContent);
}
