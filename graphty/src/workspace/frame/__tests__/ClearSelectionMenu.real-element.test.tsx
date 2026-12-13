/**
 * Select all and Clear selection from the canvas's menu on empty canvas, on the REAL graphty-element:
 * Select all selects every drawn node, and Clear selection empties the selection and says what went.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { screen, waitFor } from "../../../test/test-utils";
import { drop, emptyProject } from "../../source-steps/__tests__/sourceSteps";

/**
 * Right-clicks the canvas's top left corner, away from the drawn nodes, and runs a menu item.
 * @param element - the graphty-element.
 * @param item - the menu item.
 */
async function fromCanvasMenu(element: HTMLElement, item: string): Promise<void> {
    await userEvent.click(element, { position: { x: 8, y: 8 }, button: "right" });
    await userEvent.click(page.getByRole("menuitem", { name: item, exact: true }));
}

describe("the canvas menu's selection commands", () => {
    it("Select all selects the three nodes, and Clear selection empties it and says so", async () => {
        const { store, session } = await emptyProject();
        drop("people.csv", "badge,name\nB1,Ann\nB2,Bo\nB3,Cy");
        await waitFor(() => {
            assert.strictEqual(session.data.nodes().length, 3);
        });
        store.set({ dockOpen: false, dockMaximized: false, place: "graph" });
        const element = document.querySelector<HTMLElement>("graphty-element:not([data-start-page])");
        assert.isNotNull(element);

        await fromCanvasMenu(element, "Select all");
        await waitFor(() => {
            assert.strictEqual(session.selection.size, 3);
        });

        await fromCanvasMenu(element, "Clear selection");
        await screen.findByText("Selection cleared: 3 nodes");
        assert.strictEqual(session.selection.size, 0);
    });
});
