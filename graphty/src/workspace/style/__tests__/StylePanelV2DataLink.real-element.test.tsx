/**
 * Style panel v2's data rows on the REAL graphty-element, by real clicks: a value is fixed by default, and calculated
 * is always the link icon right after its control, never an option of the control (owner, 2026-11-28: "the options
 * are fixed vs calculated -- calculated MUST always be the calculated link icon, not a separate option"). The sweep
 * covers every thing that draws from data (`DATA_OF`), so a new one is held to the same rule.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { findValuePicker, screen, waitFor, within } from "../../../test/test-utils";
import { DATA_OF } from "../v2/dataEntries";
import { openProject, openStyle, sectionOf, written } from "./v2Harness";

/** Words a list or menu must never offer as a choice of its own: fixed and calculated are the link's. */
const SEPARATE = /^(Fixed|Calculate|Calculated)\b/;

/**
 * Adds a thing from whichever section's "+" lists it.
 * @param tab - the Style tab.
 * @param name - its menu item ("Stripes").
 */
async function add(tab: HTMLElement, name: string): Promise<void> {
    for (const section of ["fill", "text"]) {
        await userEvent.click(
            page
                .elementLocator(sectionOf(tab, `node-${section}`))
                .getByRole("button", { name: new RegExp(`^Add to node ${section}`) }),
        );
        const menu = await screen.findByRole("menu");
        if (within(menu).queryByRole("menuitem", { name }) !== null) {
            await userEvent.click(page.elementLocator(menu).getByRole("menuitem", { name, exact: true }));
            return;
        }
        await userEvent.keyboard("{Escape}");
    }
    throw new Error(`no "+" lists ${name}`);
}

/**
 * Asserts a data link is THE calculated link icon: the same button, with the same look and the same kind of pop-out,
 * as a line's by-data link elsewhere in the tab (owner, 2026-11-28).
 * @param tab - the Style tab.
 * @param link - the data link.
 */
function sameAsEveryLink(tab: HTMLElement, link: HTMLElement): void {
    const other = tab.querySelector<HTMLElement>('button[aria-label$=" by attribute"]');
    assert.isNotNull(other, "a line's by-data link to compare with");
    assert.strictEqual(link.className, other.className, "the same button and look");
    assert.strictEqual(link.getAttribute("aria-haspopup"), other.getAttribute("aria-haspopup"), "the same pop-out");
    assert.strictEqual(link.innerHTML, other.innerHTML, "the same icon");
}

/**
 * The options an open listbox offers.
 * @param list - the listbox.
 * @returns their names.
 */
function optionsOf(list: HTMLElement): string[] {
    return within(list)
        .queryAllByRole("option")
        .map((option) => option.textContent.trim());
}

describe("Style panel v2: calculated is the link icon", () => {
    withFeatures(["file-styles", "style-panel-v2"]);

    for (const [thing, channel] of Object.entries(DATA_OF)) {
        const name = thing.charAt(0).toUpperCase() + thing.slice(1);
        const title = `Node ${thing}`;
        it(`${name}: starts fixed with a link, its link (the shared one) reads a field and its unlink icon makes it fixed`, async () => {
            const { session, id } = await openProject();
            await session.data.updateNodes([
                { id: "a", values: { amount: 3, sets: ["x", "y"] } },
                { id: "b", values: { amount: 1, sets: ["y"] } },
            ]);
            // A basic Shape row, whose line draws its by-data link, to compare the data link with.
            await session.styles.update(id, { set: { "node.shape": "box" } });
            await session.styles.settled();
            const tab = await openStyle("Key people");
            await add(tab, name);
            // A "+" that opens the entries picker at once offers fields only.
            const opened = screen.queryByRole("listbox", { name: `${title} data` });
            if (opened !== null) {
                assert.notOk(
                    optionsOf(opened).some((each) => SEPARATE.test(each)),
                    `${name}'s picker: no Fixed`,
                );
                await userEvent.keyboard("{Escape}");
            }
            await waitFor(() => {
                assert.isNull(screen.queryByRole("listbox", { name: `${title} data` }));
                assert.isUndefined(channel === undefined ? undefined : written(session, id, channel), "fixed");
            });
            assert.isNull(screen.queryByRole("combobox", { name: `${title} data` }), "no fixed/calculated picker");
            // THE calculated link icon: the same button every other line's link is, opening the same value picker.
            const link = screen.getByRole("button", { name: `${title} by data` });
            sameAsEveryLink(tab, link);

            await userEvent.click(page.getByRole("button", { name: `${title} by data`, exact: true }));
            const picker = await findValuePicker();
            const rows = within(picker)
                .getAllByRole("option")
                .map((each) => each.textContent.trim());
            // Layout rule 9 (owner, 2026-12-03): no "Fixed ..." row; a fixed value's list starts with a Graph value.
            assert.equal(rows[0], "Graph value", "a Graph value first");
            assert.notOk(
                rows.some((each) => SEPARATE.test(each)),
                `no Fixed row: ${rows.join(" | ")}`,
            );
            assert.isTrue(
                rows.some((each) => each.startsWith("amount")),
                `the fields follow: ${rows.join(" | ")}`,
            );
            await userEvent.click(page.elementLocator(picker).getByRole("option", { name: /^amount\b/ }));
            await waitFor(() => {
                assert.deepEqual(channel === undefined ? undefined : written(session, id, channel), {
                    entries: [{ field: "data.amount" }],
                });
            });
            // The entry's own source is fixed or calculated by its own link, never by tabs in its pop-over.
            sameAsEveryLink(tab, screen.getByRole("button", { name: "amount by data" }));
            const more = screen.getByRole("button", { name: "amount settings" });
            const settings = page.getByRole("button", { name: "amount settings", exact: true });
            await userEvent.hover(settings);
            await userEvent.click(settings);
            const pop = await waitFor(() => {
                const found = document.getElementById(more.getAttribute("aria-controls") ?? "");
                assert.isNotNull(found);
                return found;
            });
            for (const tabName of ["Field", "Graph", "Value", "Text"]) {
                assert.isNull(within(pop).queryByRole("radio", { name: tabName }), `no ${tabName} tab`);
            }
            assert.isNull(pop.querySelector('[data-line="entry.kind"]'), "no kind tabs");
            await userEvent.keyboard("{Escape}");

            // Calculated, its link's list leads with the unlink icon, which makes it fixed again.
            await userEvent.click(page.getByRole("button", { name: `${title} by data`, exact: true }));
            await userEvent.click(page.getByRole("button", { name: "Unlink, back to fixed values", exact: true }));
            await waitFor(() => {
                assert.isUndefined(channel === undefined ? undefined : written(session, id, channel), "fixed again");
            });
        });
    }
});
