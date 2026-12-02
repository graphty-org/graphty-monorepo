/**
 * Figma's rule for buttons beside inputs (design/ui/style-panel-v2/design.md, "Buttons beside inputs"), on the REAL
 * graphty-element with a real pointer: a line whose control is one drop-down or one text or number field shows its
 * link button over the field's right edge on hover, and the field keeps its width and its text area; a color's line
 * keeps the button in its own slot right after the control.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { waitFor } from "../../../test/test-utils";
import { openProject, openStyle } from "./v2Harness";

/**
 * A line's control and its link button, by the line's channel.
 * @param tab - the Style tab.
 * @param channel - the channel.
 * @returns the control box and the button.
 */
function partsOf(tab: HTMLElement, channel: string): { line: HTMLElement; control: HTMLElement; button: HTMLElement } {
    const line = tab.querySelector<HTMLElement>(`.ws-row[data-line="${channel}"]`);
    const control = line?.querySelector<HTMLElement>(".ws-field-control");
    const button = line?.querySelector<HTMLElement>(".ws-vary button");
    if (line === null || line === undefined || control === null || control === undefined || !button) {
        throw new Error(`no ${channel} line with a link button`);
    }
    return { line, control, button };
}

/**
 * Whether the button is drawn: its slot child not transparent.
 * @param button - the button.
 * @returns whether it shows.
 */
function shows(button: HTMLElement): boolean {
    const child = button.closest<HTMLElement>(".ws-vary > *") ?? button;
    return Number(getComputedStyle(child).opacity) > 0 && Number(getComputedStyle(button).opacity) > 0;
}

describe("Style panel v2: buttons over a drop-down or text field, Figma style", () => {
    withFeatures(["file-styles", "style-panel-v2"]);

    it("shows the link over a drop-down's and a number field's right edge on hover, after a color", async () => {
        const { session, id } = await openProject();
        await session.styles.update(id, { set: { "node.color": "#E8590C", "node.size": 2, "node.shape": "box" } });
        await session.styles.settled();
        const tab = await openStyle("Key people");
        await waitFor(() => {
            partsOf(tab, "node.shape");
            partsOf(tab, "node.size");
            partsOf(tab, "node.color");
        });
        await userEvent.hover(page.getByRole("tab", { name: "Style", exact: true }));
        const widthsAtRest = ["node.shape", "node.size"].map(
            (ch) => partsOf(tab, ch).control.getBoundingClientRect().width,
        );

        for (const [index, channel] of ["node.shape", "node.size"].entries()) {
            const { line, control, button } = partsOf(tab, channel);
            await userEvent.hover(line);
            await waitFor(() => {
                assert.isTrue(shows(button), `${channel}: shown on hover`);
            });
            const c = control.getBoundingClientRect();
            const b = button.getBoundingClientRect();
            assert.isAtLeast(b.left, c.left, `${channel}: the button starts inside the field`);
            assert.isAtMost(b.right, c.right + 1, `${channel}: the button ends inside the field's right edge`);
            assert.isTrue(b.top < c.bottom && b.bottom > c.top, `${channel}: on the field's line`);
            assert.closeTo(c.width, widthsAtRest[index] ?? 0, 0.5, `${channel}: the field keeps its width on hover`);
            // The field's text area ends before the button: no value is covered.
            const text = control.querySelector<HTMLElement>("input:not([type=hidden]), .mantine-Button-label");
            assert.isNotNull(text, `${channel}'s text`);
            if (text !== null) {
                const box = text.getBoundingClientRect();
                const textEnd = box.right - Number.parseFloat(getComputedStyle(text).paddingRight);
                assert.isAtMost(textEnd, b.left + 1, `${channel}: its text ends before the button`);
            }
            // A drop-down's chevron gives way to the button.
            for (const section of control.querySelectorAll<HTMLElement>('[data-position="right"]')) {
                assert.strictEqual(
                    getComputedStyle(section).visibility,
                    "hidden",
                    `${channel}: chevron under the button`,
                );
            }
        }

        const color = partsOf(tab, "node.color");
        await userEvent.hover(color.line);
        await waitFor(() => {
            assert.isTrue(shows(color.button), "the color's link shows on hover");
        });
        assert.isAtLeast(
            color.button.getBoundingClientRect().left,
            color.control.getBoundingClientRect().right - 1,
            "a color's link sits after its control, never over its hex",
        );
    });
});
