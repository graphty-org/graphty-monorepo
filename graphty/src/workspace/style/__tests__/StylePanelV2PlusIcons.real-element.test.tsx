/**
 * Every item of a Style panel v2 section's "+" menu draws an icon of what it adds, as Figma's menus do (owner,
 * 2026-10-12: "where `+` usage is justified, compare the menus to Figma ... a menu with icons?"), on the REAL
 * graphty-element and real clicks. The test opens every section "+" that opens a menu on an empty node layer and an
 * empty edge layer, so a thing added to a section later without an icon fails it.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { assert, describe, it } from "vitest";
import { userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { screen, waitFor } from "../../../test/test-utils";
import { showKind } from "./kindTab";
import { openGraph, openStyle } from "./v2Harness";

/**
 * Opens each section "+" of the shown kind that opens a menu, by a click, and reads which items draw no icon.
 * @param tab - the Style tab.
 * @param kind - the kind shown.
 * @returns the menus opened, the items read, and the items with no icon.
 */
async function sweep(
    tab: HTMLElement,
    kind: "node" | "edge",
): Promise<{ menus: number; items: number; bare: string[] }> {
    await showKind(kind);
    const pluses = [
        ...tab.querySelectorAll<HTMLElement>(`[data-style-panel-v2] [data-section^="${kind}-"] [data-plus]`),
    ].filter((plus) => plus.getAttribute("aria-haspopup") === "menu" && plus.getAttribute("aria-disabled") === null);
    let items = 0;
    const bare: string[] = [];
    for (const plus of pluses) {
        await userEvent.click(plus);
        const menu = await screen.findByRole("menu");
        const found = await waitFor(() => {
            const each = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')];
            assert.isNotEmpty(each, plus.getAttribute("aria-label") ?? "a menu");
            return each;
        });
        items += found.length;
        for (const item of found) {
            if (item.querySelector("svg") === null) {
                bare.push(`${plus.getAttribute("aria-label") ?? ""}: ${item.textContent ?? ""}`);
            }
        }
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("menu"), "the menu closed");
        });
    }
    return { menus: pluses.length, items, bare };
}

describe("Style panel v2's + menus draw an icon per item", () => {
    withFeatures(["file-styles", "style-panel-v2"]);

    it("every item of every section + menu, on the node and the edge tab, has an icon", async () => {
        const { session } = await openGraph();
        await session.styles.add({ name: "Bare nodes", target: "node", selector: { match: "everything" }, set: {} });
        await session.styles.add({ name: "Bare edges", target: "edge", selector: { match: "everything" }, set: {} });
        await session.styles.settled();

        const nodeTab = await openStyle("Bare nodes");
        const nodes = await sweep(nodeTab, "node");
        const edgeTab = await openStyle("Bare edges");
        const edges = await sweep(edgeTab, "edge");

        // Node: Shape, Fill, Text and Effects open menus; edge: Line, Route, Text and Effects.
        assert.isAtLeast(nodes.menus, 4, "the node tab's menus were opened");
        assert.isAtLeast(edges.menus, 4, "the edge tab's menus were opened");
        // 29 since Ring became a kind of Border (owner, 2026-12-05): Effects "+" no longer lists it
        assert.isAtLeast(nodes.items + edges.items, 29, "every item was read");
        assert.deepEqual([...nodes.bare, ...edges.bare], [], "items with no icon");
    });
});
