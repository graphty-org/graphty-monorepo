/**
 * @file A reader's click on a card of a workspace of cards (the selection workspace, the join workspace).
 */

import { assert } from "vitest";
import { type Locator, page, userEvent } from "vitest/browser";

import { waitFor } from "./test-utils";

/**
 * Clicks a card on its blank space (where only the card or its header is under the pointer), which focuses it
 * as a reader's click does, so its own keys answer.
 * @param card - the card.
 */
export async function clickCardBlank(card: HTMLElement): Promise<void> {
    const box = card.getBoundingClientRect();
    const head = card.querySelector(".cm-card-head");
    let blank: { x: number; y: number } | undefined;
    for (let y = 2; y < box.height && blank === undefined; y += 3) {
        for (let x = 2; x < box.width && blank === undefined; x += 3) {
            const hit = document.elementFromPoint(box.left + x, box.top + y);
            if (hit === card || hit === head) {
                blank = { x, y };
            }
        }
    }
    assert.isDefined(blank, "the card has blank space to click");
    await userEvent.click(card, { position: blank });
    await waitFor(() => {
        assert.strictEqual(document.activeElement, card, "the click focuses the card");
    });
}

/**
 * A locator for a card by its id. `page.elementLocator(card)` would find the card again by its
 * accessible name, which holds its live count ("A, 0 of 77 nodes"), so it stops matching once
 * the count changes (#10658); the card's id does not change.
 * @param card - the card.
 * @returns a locator that finds the same card whatever its count says.
 */
export function cardLocator(card: HTMLElement): Locator {
    const id = card.dataset.cardId;
    assert.isDefined(id, "the card has an id");
    return page.getByCss(`[data-card-id="${CSS.escape(id ?? "")}"]`);
}
