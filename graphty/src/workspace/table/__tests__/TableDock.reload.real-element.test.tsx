/**
 * A reload of this tab puts back the table dock as the reader arranged it (issue #10850): the sort
 * they picked, and a column's Rename pop-over on the name they were typing.
 * Safari ends a background tab and loads it again, often with its session storage emptied, so each
 * case runs with that storage kept and with it emptied. Real element, real autosave, real input.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { afterEach, assert, beforeAll, beforeEach, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { forgetAutosave, openAutosaved, reload } from "../../../test/reload";
import { screen, waitFor, within } from "../../../test/test-utils";

/** Starts with nothing kept: no autosaved work, nothing in this tab's session storage. */
async function forget(): Promise<void> {
    await forgetAutosave();
    sessionStorage.clear();
}

/**
 * The Nodes table's column headers, first to last.
 * @returns each header's text.
 */
function headers(): string[] {
    return within(screen.getByRole("grid", { name: "Nodes" }))
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent ?? "");
}

/** Opens the table dock from the toolbar's Table button. */
async function openTable(): Promise<void> {
    await screen.findByRole("toolbar", { name: "Canvas tools" });
    await userEvent.click(
        page
            .getByRole("toolbar", { name: "Canvas tools", exact: true })
            .getByRole("button", { name: "Table", exact: true }),
    );
}

/**
 * Opens the header menu of the Nodes table's first column after the key.
 * @returns the column's header text.
 */
async function openColumnMenu(): Promise<string> {
    const grid = await screen.findByRole("grid", { name: "Nodes" });
    const column = await waitFor(() => {
        const found = within(grid).getAllByRole("columnheader")[1];
        assert.isDefined(found, "a column after the key");
        return found;
    });
    await userEvent.click(page.elementLocator(column).getByTestId("data-table-header-menu"));
    return column.textContent ?? "";
}

describe.each([{ lostSession: false }, { lostSession: true }])(
    "the table dock across a reload (session storage emptied: $lostSession)",
    ({ lostSession }) => {
        beforeAll(async () => {
            await page.viewport(1440, 900);
        });
        beforeEach(forget);
        afterEach(forget);

        it("keeps the sort the reader picked", async () => {
            const before = await openAutosaved("Les Miserables");
            await openTable();
            await openColumnMenu();
            await userEvent.click(page.getByRole("menuitem", { name: "Sort descending", exact: true }));
            const dock = await screen.findByRole("region", { name: "Table" });
            const caption = await within(dock).findByText(/^Sorted by /);
            const sorted = caption.textContent;
            const order = headers();

            const after = await reload(before, { lostSession });
            const back = await screen.findByRole("region", { name: "Table" });
            await within(back).findByText(sorted ?? "");
            assert.deepEqual(headers(), order);
            after.view.unmount();
        });

        it("reopens a column's Rename on the name the reader was typing, which Enter still applies", async () => {
            const before = await openAutosaved("Les Miserables");
            await openTable();
            await openColumnMenu();
            await userEvent.click(page.getByRole("menuitem", { name: "Rename...", exact: true }));
            await screen.findByRole("textbox", { name: "Column name" });
            const field = page.getByRole("textbox", { name: "Column name", exact: true });
            await userEvent.fill(field, "Kind");

            const after = await reload(before, { lostSession });
            const back = await screen.findByRole<HTMLInputElement>("textbox", { name: "Column name" });
            assert.strictEqual(back.value, "Kind");
            await userEvent.click(field);
            await userEvent.keyboard("{Enter}");
            await waitFor(() => {
                assert.isNull(screen.queryByRole("textbox", { name: "Column name" }));
                assert.include(headers()[1], "Kind");
            });
            after.view.unmount();
        });
    },
);
