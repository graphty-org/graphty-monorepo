/**
 * Style panel v2's "+" menus on the REAL graphty-element, opened by real clicks: every "+" in the node and edge
 * panels that opens a menu lists its items with no horizontal line between them (owner, 2026-12-01). The sweep
 * finds the "+" buttons on the page, so a new one is checked without a new line here.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { assert, describe, it } from "vitest";
import { userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { screen, waitFor } from "../../../test/test-utils";
import { showKind } from "./kindTab";
import { openGraph, openStyle, switchView } from "./v2Harness";

/** A divider, however the menu draws one. */
const DIVIDER = '[role="separator"], .mantine-Menu-divider, hr';

/**
 * Opens every "+" of the open panel that opens a menu, by real clicks, and returns, for each, its name and how many
 * dividers its menu holds; each menu is closed again.
 * @param tab - the Style tab.
 * @returns each menu's name and divider count.
 */
async function sweep(tab: HTMLElement): Promise<{ name: string; items: number; dividers: number }[]> {
    const pluses = [...tab.querySelectorAll<HTMLElement>("[data-style-panel-v2] button[aria-label^='Add to']")].filter(
        (button) => button.getAttribute("aria-disabled") !== "true" && button.getAttribute("aria-haspopup") === "menu",
    );
    const found: { name: string; items: number; dividers: number }[] = [];
    for (const plus of pluses) {
        await userEvent.click(plus);
        const menu = await screen.findByRole("menu");
        found.push({
            name: plus.getAttribute("aria-label") ?? "",
            items: menu.querySelectorAll('[role="menuitem"]').length,
            dividers: menu.querySelectorAll(DIVIDER).length,
        });
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("menu"), "the menu closed");
        });
    }
    return found;
}

describe('Style panel v2\'s "+" menus have no dividers', () => {
    withFeatures(["file-styles", "style-panel-v2"]);

    it('no "+" menu of the node or edge panel holds a divider', async () => {
        const { session, nodes } = await openGraph();
        // Fill set, so Fill's "+" lists more than one group (Image | Stripes, Pie, Chart).
        await session.styles.update(nodes, { set: { "node.color": "#E8590C", "node.shape": "sphere" } });
        await session.styles.settled();
        await switchView("3D");
        const menus = await sweep(await openStyle("Key people"));
        const links = await openStyle("Links");
        await showKind("edge");
        menus.push(...(await sweep(links)));
        const names = menus.map((menu) => menu.name);
        assert.isTrue(
            names.some((name) => /^Add to node fill/.test(name)),
            `the node Fill menu was opened: ${names.join(", ")}`,
        );
        assert.isTrue(
            names.some((name) => /^Add to edge /.test(name)),
            `an edge menu was opened: ${names.join(", ")}`,
        );
        for (const menu of menus) {
            assert.isAbove(menu.items, 0, `${menu.name} lists items`);
            assert.strictEqual(menu.dividers, 0, `${menu.name} has no divider`);
        }
    });
});
