/**
 * Every color picker's "+" (owner, 2026-09-28: Figma reaches custom styles, libraries, gradients and shaders from a
 * "+" in the color picker's header, not from a menu of the graph), on the REAL graphty-element with real clicks: each
 * color picker of Graph settings has the "+" in its header, and "New shader..." from it opens the shader editor.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { assert, beforeAll, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

/** A paint field's chit, which opens its color picker ("Pick background color"). */
const PICK = /^Pick .*color/i;

describe("the color picker's +", () => {
    withFeatures(["file-styles", "style-panel-v2"]);
    beforeAll(async () => {
        await page.viewport(1366, 768);
    });

    it("is in every color picker's header, and opens the shader editor", async () => {
        const store = createWorkspaceStore({ project: { name: "Pair", id: 1 }, inspected: { kind: "graph" } });
        render(<Workspace store={store} />);
        const element = await waitFor(() => {
            const found = document.querySelector("graphty-element");
            assert.isDefined(found?.session);
            return found;
        });
        await element?.session.data.addNodes([{ id: "a" }, { id: "b" }]);
        await page.getByRole("tab", { name: "Style", exact: true }).click();
        const panel = await waitFor(() => {
            const found = document.querySelector<HTMLElement>("[data-graph-settings-v2]");
            assert.isNotNull(found);
            return found;
        });

        const chits = within(panel).getAllByRole("button", { name: PICK });
        const missing: string[] = [];
        for (const [at, chit] of chits.entries()) {
            await page.getByRole("button", { name: PICK }).nth(at).click();
            await waitFor(() => {
                assert.strictEqual(chit.getAttribute("aria-expanded"), "true");
            });
            const picker = screen.getAllByRole("dialog").at(-1);
            if (picker === undefined || within(picker).queryByRole("button", { name: "Add" }) === null) {
                missing.push(chit.getAttribute("aria-label") ?? "?");
            }
            await userEvent.keyboard("{Escape}");
            await waitFor(() => {
                assert.strictEqual(chit.getAttribute("aria-expanded"), "false");
            });
        }
        assert.isAbove(chits.length, 0, "Graph settings draws color pickers");
        assert.deepEqual(missing, [], "color pickers without a + in their header");

        await page.getByRole("button", { name: PICK }).first().click();
        await page.getByRole("button", { name: "Add", exact: true }).click();
        await page.getByRole("menuitem", { name: "New shader...", exact: true }).click();
        assert.isNotNull(await screen.findByRole("dialog", { name: "New shader" }));
    });
});
