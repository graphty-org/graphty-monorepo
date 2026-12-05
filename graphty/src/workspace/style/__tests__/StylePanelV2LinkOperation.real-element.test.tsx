/**
 * Style panel v2's link-a-value dialog on a number, on the REAL graphty-element (owner, 2026-11-23): its first line
 * after the source is the Operation -- Set, Add, Subtract, Multiply, Divide, a drop-down beside its Scale (layout rule
 * 4) -- Set by default, and a pick writes the binding's `combine`, which graphty-element applies to the value underneath.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { findValuePicker, screen, waitFor, within } from "../../../test/test-utils";
import { openGraph, openStyle } from "./v2Harness";

describe("Style panel v2's link dialog on a number", () => {
    withFeatures(["file-styles", "style-panel-v2"]);

    it("offers Set, Add, Subtract, Multiply and Divide, Set by default, and a pick writes the operation", async () => {
        const { session, nodes } = await openGraph();
        await session.runs.start("degree");
        await session.styles.update(nodes, { set: { "node.borderColor": "#111111", "node.borderWidth": 0.1 } });
        await session.styles.settled();
        const tab = await openStyle("Key people");
        await userEvent.click(
            page.elementLocator(tab).getByRole("button", { name: "Node border width by attribute", exact: true }),
        );
        await userEvent.click(
            page.elementLocator(await findValuePicker()).getByRole("option", { name: /^Degree(,|$)/, exact: true }),
        );
        const bound = (): Record<string, unknown> | undefined =>
            session.styles.get(nodes)?.encode?.["node.borderWidth"];
        await waitFor(() => {
            assert.isDefined(bound()?.by, "the width is bound");
        });

        // The bound line reads its column; a click on it opens the dialog.
        const line = await waitFor(() => {
            const found = tab.querySelector<HTMLElement>('.ws-row[data-line="node.borderWidth"]');
            assert.isNotNull(found);
            return found;
        });
        if (screen.queryByRole("group", { name: /binding$/ }) === null) {
            await userEvent.click(page.elementLocator(line).getByText("Degree", { exact: true }));
        }
        const dialog = await screen.findByRole("group", { name: /binding$/ });
        // Five icons do not fit the one 72 px column the Operation has beside its Scale: a drop-down (layout rule 4).
        assert.isNull(within(dialog).queryByRole("radiogroup", { name: "Operation" }), "no grouped buttons");
        const operation = within(dialog).getByRole<HTMLInputElement>("combobox", { name: "Operation" });
        assert.strictEqual(operation.value, "Set", "Set by default");
        const pick = async (name: string): Promise<void> => {
            await userEvent.click(page.elementLocator(dialog).getByRole("combobox", { name: "Operation" }));
            const list = await screen.findByRole("listbox");
            assert.deepEqual(
                within(list)
                    .getAllByRole("option")
                    .map((option) => option.textContent.trim()),
                ["Set", "Add", "Subtract", "Multiply", "Divide"],
            );
            await userEvent.click(page.getByRole("option", { name, exact: true }));
        };
        await pick("Add");
        await waitFor(() => {
            assert.strictEqual(bound()?.combine, "add");
        });
        await pick("Set");
        await waitFor(() => {
            assert.isUndefined(bound()?.combine, "Set writes graphty-element's default");
        });
    });
});
