/**
 * Picks an entry of a select the way a reader may with the keyboard.
 */
import { assert } from "vitest";
import { page, userEvent } from "vitest/browser";

import { waitFor, within } from "./test-utils";

/**
 * Picks an entry of a select with the keyboard: opens it, walks the highlight down to the entry
 * and presses Enter. For a list near the bottom of the popover's visible body: it opens two rows
 * tall, and a click on a later entry scrolls the popover and moves the list under the pointer
 * (compact-mantine defect, #5528, after #4484). Switch to clicks when #5528 is fixed.
 * @param scope - where the select is.
 * @param label - the select's label.
 * @param option - the entry's name.
 */
export async function pickByKeys(scope: HTMLElement, label: string, option: string): Promise<void> {
    await userEvent.click(page.elementLocator(scope).getByRole("combobox", { name: label, exact: true }));
    const target = await within(scope).findByRole("option", { name: option });
    const highlighted = (): boolean => target.hasAttribute("data-combobox-selected");
    for (const _ of within(scope).getAllByRole("option")) {
        if (highlighted()) {
            break;
        }
        await userEvent.keyboard("{ArrowDown}");
    }
    await waitFor(() => {
        assert.isTrue(highlighted(), `${option} is highlighted`);
    });
    await userEvent.keyboard("{Enter}");
}
