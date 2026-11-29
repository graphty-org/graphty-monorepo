/**
 * Drives the Sections drop-down of Save as and Open (a multi-select listing, for Save as, its
 * presets first) by real clicks, and reads what it holds.
 */

import { page, userEvent } from "vitest/browser";

import { waitFor } from "./test-utils";

/**
 * @param dialog - the Save as or Open dialog.
 * @returns the Sections field's input.
 */
function sectionsInput(dialog: HTMLElement): HTMLInputElement {
    const input = dialog.querySelector<HTMLInputElement>(".mantine-MultiSelect-root input:not([type=hidden])");
    if (input === null) {
        throw new Error("the dialog has no Sections field");
    }
    return input;
}

/**
 * @param dialog - the Save as or Open dialog.
 * @returns the Sections list while it is open (the list the field controls), else null.
 */
function openList(dialog: HTMLElement): HTMLElement | null {
    const id = sectionsInput(dialog).getAttribute("aria-controls");
    return id === null ? null : document.getElementById(id);
}

/**
 * Opens the Sections list.
 * @param dialog - the Save as or Open dialog.
 * @returns the list.
 */
export async function openSections(dialog: HTMLElement): Promise<HTMLElement> {
    if (openList(dialog) === null) {
        // A click on its small label opens it: the field's pills may cover the inline input.
        await userEvent.click(page.elementLocator(dialog).getByText("Sections", { exact: true }));
    }
    return waitFor(() => {
        const list = openList(dialog);
        if (list === null) {
            throw new Error("the Sections list is not open");
        }
        return list;
    });
}

/**
 * Picks one entry of the Sections list: a section (which it then adds or takes out) or a preset.
 * @param dialog - the Save as or Open dialog.
 * @param name - the section's or preset's name, as the list says it.
 */
export async function pickSection(dialog: HTMLElement, name: string): Promise<void> {
    const list = await openSections(dialog);
    // A section's line also says what it holds; "Style" is never the preset "Style only".
    await userEvent.click(page.elementLocator(list).getByRole("option", { name: new RegExp(`^${name}(?! only)`) }));
    await closeSections(dialog);
}

/**
 * Closes the Sections list with a click on the dialog's title.
 * @param dialog - the Save as or Open dialog.
 */
export async function closeSections(dialog: HTMLElement): Promise<void> {
    if (openList(dialog) !== null) {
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
