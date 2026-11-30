/**
 * What a Style sidebar control's tooltip says, as a reader reads it by hovering it: the words the sidebar
 * itself never draws as a line (#8739).
 */

import { assert } from "vitest";
import { userEvent } from "vitest/browser";

import { screen, waitFor, within } from "../../../test/test-utils";

/**
 * Waits for a hovered control's own tooltip to show. Another control's tooltip may be open too
 * (the one focus went back to, or one still fading after the pointer left it), and the hovered
 * one's may not have opened yet: the one read is the tooltip the control names as its description
 * while it is open.
 * @param control - the hovered control (the Tooltip's child).
 * @returns the tooltip.
 */
export async function ownTooltip(control: Element): Promise<HTMLElement> {
    return waitFor(() => {
        const ids = control.getAttribute("aria-describedby")?.split(/\s+/) ?? [];
        const own = screen.getAllByRole("tooltip").find((tip) => ids.includes(tip.id));
        assert.isDefined(own, "the hovered control's tooltip is open");
        return own;
    });
}

/**
 * Hovers a control and reads its tooltip.
 * @param control - the control.
 * @returns the tooltip's words.
 */
export async function tooltipOf(control: HTMLElement): Promise<string> {
    await userEvent.hover(control);
    const words = (await ownTooltip(control)).textContent;
    await userEvent.unhover(control);
    return words;
}

/**
 * Hovers the receipt's Undo under a property row and reads its tooltip.
 * @param row - the property row.
 * @returns the receipt's words, "Node size: 1 changed".
 */
export async function receiptSays(row: HTMLElement): Promise<string> {
    const receipt = await waitFor(() => {
        const found = row.querySelector<HTMLElement>("[data-receipt]");
        assert.isNotNull(found, "the receipt is drawn");
        return found;
    });
    return tooltipOf(within(receipt).getByRole("button", { name: /^Undo the / }));
}
