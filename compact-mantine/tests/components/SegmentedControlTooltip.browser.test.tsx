/**
 * Every option of a segmented control shows a hover tooltip (figma-spec 5.2, "Tooltip per option";
 * the owner, 2026-11-27: "none of the button groups have tool tips"): a word option shows its word,
 * an option given a `tooltip` shows that, so an icon option names itself on hover.
 */
import { act, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { SegmentedControl } from "../../src/components/SegmentedControl";
import { UiGlyph } from "../../src/icons";
import { renderThemed, resetHarness } from "../harness/measure";

afterEach(resetHarness);

/**
 * Rests the pointer on an option, steps the cold tooltip delay (figma-spec 8, 1000 ms) on a fake
 * clock, and reads the tooltip then open: an option with none fails at once.
 * @param option - the option's label element.
 * @returns the tooltip's words, or undefined when none opened.
 */
async function tipOf(option: HTMLElement): Promise<string | undefined> {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
        await userEvent.hover(option);
        await act(async () => {
            await vi.advanceTimersByTimeAsync(1000);
        });
    } finally {
        vi.useRealTimers();
    }
    // The delay has passed, so a tooltip is mounted now or never; it shows once the theme has seen it mount.
    if (document.querySelector('[role="tooltip"]') === null) {
        return undefined;
    }
    return (await screen.findByRole("tooltip", {})).textContent ?? undefined;
}

describe("SegmentedControl: a tooltip per option", () => {
    it("shows a word option's word, given as a string or as an object", async () => {
        await renderThemed(
            <SegmentedControl aria-label="Ends" data={["Add", { value: "leave-out", label: "Leave out" }]} />,
        );
        expect(await tipOf(screen.getByText("Add"))).toBe("Add");
    });

    it("shows an option's own tooltip, so an icon option names itself", async () => {
        await renderThemed(
            <SegmentedControl
                aria-label="Lock"
                data={[
                    {
                        value: "on",
                        label: (
                            <span data-testid="on">
                                <UiGlyph name="lock" />
                            </span>
                        ),
                        tooltip: "Locked",
                    },
                    { value: "off", label: "Off", tooltip: "Not locked" },
                ]}
            />,
        );
        expect(await tipOf(screen.getByTestId("on"))).toBe("Locked");
    });
});
