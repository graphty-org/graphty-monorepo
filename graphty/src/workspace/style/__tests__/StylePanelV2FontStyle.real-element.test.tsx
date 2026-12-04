/**
 * Style panel v2's label font style on the REAL graphty-element: Bold, Italic, Underline and Strikethrough are a text
 * editor's toggle buttons on one line of the label's pop-over (owner, 2026-11-23: "the typical wysiwyg buttons: bold,
 * italic, underline"), each press writing its label style field and changing the drawing. Bold is the weight's one path:
 * no Weight drop-down on that line, in the Letters group or in any other group of the pop-over (owner, 2026-11-27:
 * "font weight ... is duplicative of bold", #10380, #10950). The toggles end before the line's link button, so a press
 * on Strikethrough never opens the link dialog.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { waitFor, within } from "../../../test/test-utils";
import { groupNames, openGraph, openGroup, openStyle, picture, pixelsApart, written } from "./v2Harness";

describe("Style panel v2's label font style", () => {
    withFeatures(["file-styles", "style-panel-v2"]);

    it("Bold, Italic, Underline and Strikethrough toggle their fields, and nothing else writes the weight", async () => {
        const { session, element, nodes } = await openGraph();
        await session.styles.update(nodes, { set: { ...session.styles.get(nodes)?.set, "node.label": "Hello" } });
        await session.styles.settled();
        await session.layout.setDimension("2d");
        const style = (): Record<string, unknown> => {
            const value = written(session, nodes, "node.labelStyle");
            return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
        };
        const tab = await openStyle("Key people");
        const row = await waitFor(() => {
            const found = tab.querySelector<HTMLElement>('[data-thing="label"]');
            assert.isNotNull(found);
            return found;
        });
        await userEvent.click(
            page.elementLocator(row).getByRole("button", { name: /^Node label settings/, exact: true }),
        );
        const pop = await waitFor(() => {
            const found = document.querySelector<HTMLElement>("[data-thing-popover]");
            assert.isNotNull(found);
            return found;
        });
        const toggles = await waitFor(() => {
            const found = pop.querySelector<HTMLElement>('[data-line="node.labelStyle.weight"] [data-font-style]');
            assert.isNotNull(found, "the Style line's toggles");
            return found;
        });
        const pressable = within(toggles)
            .getAllByRole("button")
            .filter((button) => button.getAttribute("aria-pressed") !== null);
        assert.deepEqual(
            pressable.map((button) => button.getAttribute("aria-label")),
            ["Bold", "Italic", "Underline", "Strikethrough"],
        );
        assert.isNull(toggles.querySelector("input"), "no Weight drop-down beside the toggles");
        // Unset, each shows what is drawn: none pressed.
        for (const button of pressable) {
            assert.strictEqual(button.getAttribute("aria-pressed"), "false");
        }

        // Bold: pressed, the letters are drawn heavier; pressed again, regular.
        const regular = await picture(element);
        const bold = within(toggles).getByRole("button", { name: "Bold" });
        await userEvent.click(page.elementLocator(toggles).getByRole("button", { name: "Bold", exact: true }));
        await waitFor(() => {
            assert.strictEqual(style().weight, "bold", "Bold writes bold");
            assert.strictEqual(bold.getAttribute("aria-pressed"), "true");
        });
        await waitFor(async () => {
            assert.isAbove(pixelsApart(regular, await picture(element)), 0, "the bold letters are drawn");
        });
        await userEvent.click(page.elementLocator(toggles).getByRole("button", { name: "Bold", exact: true }));
        await waitFor(() => {
            assert.strictEqual(style().weight, "normal", "Bold pressed again writes regular");
            assert.strictEqual(bold.getAttribute("aria-pressed"), "false");
        });
        await waitFor(async () => {
            assert.strictEqual(pixelsApart(regular, await picture(element)), 0, "regular letters again");
        });

        const before = await picture(element);
        await userEvent.click(page.elementLocator(toggles).getByRole("button", { name: "Underline", exact: true }));
        await waitFor(() => {
            assert.isTrue(style().underline, "Underline writes underline");
        });
        assert.isAbove(pixelsApart(before, await picture(element)), 0, "the underline is drawn");

        await userEvent.click(page.elementLocator(toggles).getByRole("button", { name: "Italic", exact: true }));
        // The toggles end before the line's link slot, with room for a finger's target (32 px over a 24 px
        // button, 4 px past each side), so the link, shown on hover, never sits on Strikethrough.
        const line = toggles.closest<HTMLElement>(".ws-row");
        assert.isNotNull(line);
        await userEvent.hover(page.elementLocator(pop).getByCss('.ws-row[data-line="node.labelStyle.weight"]'));
        const strike = within(toggles).getByRole("button", { name: "Strikethrough" });
        const link = within(line).getByRole("button", { name: "Node label weight by attribute" });
        assert.isAtMost(strike.getBoundingClientRect().right + 4, link.getBoundingClientRect().left - 4);
        await userEvent.click(page.elementLocator(toggles).getByRole("button", { name: "Strikethrough", exact: true }));
        await waitFor(() => {
            assert.isTrue(style().italic);
            assert.isTrue(style().strikethrough);
        });

        // No group of the pop-over has a second path to the weight: every group, opened from the "..." menu.
        const groups = await groupNames(pop);
        assert.include(groups, "Letters", "the sweep reads the pop-over's groups");
        for (const name of groups) {
            const group = await openGroup(pop, name);
            assert.isNull(group.querySelector('[data-line="node.labelStyle.weight"]'), `no Weight line in ${name}`);
            assert.isNull(within(group).queryByRole("combobox", { name: /weight/i }), `no weight drop-down in ${name}`);
            assert.isNull(within(group).queryByRole("button", { name: "Bold" }), `no second Bold in ${name}`);
            await userEvent.keyboard("{Escape}");
            await waitFor(() => {
                assert.isNull(document.querySelector("[data-group-pop]"));
            });
        }
    });
});
