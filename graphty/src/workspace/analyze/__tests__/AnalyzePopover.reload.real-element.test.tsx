/**
 * A reload of this tab puts back the Analyze popover as the reader left it (issue #10850): the
 * filter typed, the chosen row with its Run, and the Shortest path pop-over open beside the list.
 * Safari ends a background tab and loads it again, often with its session storage emptied, so each
 * case runs with that storage kept and with it emptied. Real element, real autosave, real input.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { afterEach, assert, beforeAll, beforeEach, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { forgetAutosave, openAutosaved, reload } from "../../../test/reload";
import { screen } from "../../../test/test-utils";

/** Starts with nothing kept: no autosaved work, nothing in this tab's session storage. */
async function forget(): Promise<void> {
    await forgetAutosave();
    sessionStorage.clear();
}

/**
 * Opens the toolbar's Analyze popover.
 * @returns the popover.
 */
async function openAnalyze(): Promise<HTMLElement> {
    const toolbar = screen.getByRole("toolbar", { name: "Canvas tools" });
    await userEvent.click(page.elementLocator(toolbar).getByRole("button", { name: "Analyze", exact: true }));
    return screen.findByRole("dialog", { name: "Analyze" });
}

/**
 * The words in Filter analyses.
 * @returns its text.
 */
function filterNow(): string {
    return screen.getByRole<HTMLInputElement>("combobox", { name: "Filter analyses" }).value;
}

describe.each([{ lostSession: false }, { lostSession: true }])(
    "the Analyze popover across a reload (session storage emptied: $lostSession)",
    ({ lostSession }) => {
        beforeAll(async () => {
            await page.viewport(1440, 900);
        });
        beforeEach(forget);
        afterEach(forget);

        it("reopens with the filter typed and the chosen row ready to run", async () => {
            const before = await openAutosaved("Les Miserables");
            await openAnalyze();
            await userEvent.type(page.getByRole("combobox", { name: "Filter analyses", exact: true }), "page");
            await userEvent.click(page.getByRole("option", { name: "PageRank", exact: true }));
            await screen.findByRole("button", { name: "Run PageRank" });

            // reload() itself checks that the popover, its filter and the chosen row come back as left.
            const after = await reload(before, { lostSession });
            assert.strictEqual(filterNow(), "page");
            await screen.findByRole("button", { name: "Run PageRank" });
            assert.strictEqual(screen.getByRole("option", { name: "PageRank" }).getAttribute("aria-selected"), "true");
            assert.isFalse(
                document
                    .querySelector<HTMLElementTagNameMap["graphty-element"]>("graphty-element:not([data-start-page])")
                    ?.session?.runs.list()
                    .some((run) => run.algorithm === "pagerank"),
                "nothing was run",
            );
            after.view.unmount();
        });

        it("reopens with the Shortest path pop-over open beside the list", async () => {
            const before = await openAutosaved("Les Miserables");
            await openAnalyze();
            await userEvent.click(page.getByRole("option", { name: "Shortest path", exact: true }));
            await screen.findByRole("form", { name: "Shortest path" });

            const after = await reload(before, { lostSession });
            await screen.findByRole("form", { name: "Shortest path" });
            assert.isNotNull(screen.queryByRole("dialog", { name: "Analyze" }));
            after.view.unmount();
        });
    },
);
