/**
 * Style panel v2's edge Tooltip on the REAL graphty-element and real input (ia-design 5, fix 2; owner, 2026-11-28):
 * graphty-element draws an edge's tooltip (`edge.tooltip`) while the pointer is over its line. A tooltip is a label's
 * preset, so the two Text "+" menus match, each adding a Label (its link makes it calculated, layout rule 9), less
 * the node-only items. A reader adds an edge label from "+", gives it words, picks its Tooltip preset, points at a
 * line on the canvas and sees the tooltip drawn.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { screen, waitFor } from "../../../test/test-utils";
import { showKind } from "./kindTab";
import { closeSettings, openGraph, openStyle, pickKind, picture, pixelsApart, sectionOf, written } from "./v2Harness";

/**
 * Each tab's Text "+" items, with no divider (owner, 2026-12-01): a label as each kind of text (never a Glyph), and the edge tab
 * adds End caption, an edge's own text.
 */
const TEXT_ITEMS = {
    // A label's looks and its Tooltip are its Preset line's, not "+" items (owner, 2026-11-24, 2026-11-28).
    node: ["Label", "Record", "External label"],
    edge: ["Label", "End caption", "Record", "External label"],
} as const;

/**
 * A "+" menu's items and dividers, top to bottom, as a reader sees them.
 * @param menu - the open menu.
 * @returns the item names, "|" for a divider.
 */
function menuItems(menu: HTMLElement): string[] {
    return [...menu.querySelectorAll('[role="menuitem"], .mantine-Menu-divider')].map((element) =>
        element.getAttribute("role") === "menuitem" ? element.textContent : "|",
    );
}

describe("Style panel v2's edge Tooltip", () => {
    withFeatures(["file-styles", "style-panel-v2"]);

    it("lists the same kinds of text in each Text '+' menu, and no Tooltip", async () => {
        await openGraph();
        for (const [kind, layer] of [
            ["node", "Key people"],
            ["edge", "Links"],
        ] as const) {
            const tab = await openStyle(layer);
            await showKind(kind);
            const text = sectionOf(tab, `${kind}-text`);
            await userEvent.click(
                page.elementLocator(text).getByRole("button", { name: `Add to ${kind} text`, exact: true }),
            );
            const menu = await screen.findByRole("menu");
            assert.deepEqual(menuItems(menu), [...TEXT_ITEMS[kind]], `the ${kind} tab's Text "+"`);
            await userEvent.keyboard("{Escape}");
            await waitFor(() => {
                assert.isNull(screen.queryByRole("menu"));
            });
        }
    });

    it("an edge label's Tooltip preset writes edge.tooltip, and pointing at a line draws it", async () => {
        const { session, element, edges } = await openGraph();
        const tab = await openStyle("Links");
        await showKind("edge");
        const text = sectionOf(tab, "edge-text");
        await userEvent.click(page.elementLocator(text).getByRole("button", { name: "Add to edge text", exact: true }));
        await screen.findByRole("menu");
        await userEvent.click(page.getByRole("menuitem", { name: "Label", exact: true }));
        // Label opens the words' own field.
        await userEvent.click(page.getByRole("textbox", { name: "Edge label text", exact: true }));
        await userEvent.keyboard("{Control>}a{/Control}busy line{Enter}");
        await waitFor(() => {
            assert.equal(written(session, edges, "edge.label"), "busy line");
        });
        await pickKind(sectionOf(tab, "edge-text"), "edge label", "Tooltip");
        await waitFor(() => {
            assert.equal(written(session, edges, "edge.tooltip"), "busy line");
            assert.isUndefined(written(session, edges, "edge.label"), "no label is drawn");
            const box = document.querySelector<HTMLInputElement>('[data-look-menu] input[role="combobox"]');
            assert.strictEqual(box?.value, "Tooltip", "the row's Preset reads Tooltip");
        });
        await closeSettings();
        await session.styles.settled();

        // The pointer over empty canvas, then over the middle of the line from a to b.
        const [from, to] = ["a", "b"].map((id) => element.nodeScreenPosition(id));
        assert.isDefined(from);
        assert.isDefined(to);
        await userEvent.hover(element, { position: { x: 4, y: 4 } });
        const resting = await picture(element);
        await userEvent.hover(element, { position: { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 } });
        const pointed = await picture(element);
        assert.isAbove(
            pixelsApart(resting, pointed),
            0,
            "the edge's tooltip is drawn while the pointer is on the line",
        );
        await userEvent.hover(element, { position: { x: 4, y: 4 } });
        assert.equal(pixelsApart(resting, await picture(element)), 0, "and taken down when it leaves");
    });
});
