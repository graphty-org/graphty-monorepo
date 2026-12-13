/**
 * A reload of this tab puts back the timeline dock's Time window pop-over as the reader left it
 * (issue #10850): open, with the From and To they typed and had not yet set, which Set still applies.
 * Safari ends a background tab and loads it again, often with its session storage emptied, so each
 * case runs with that storage kept and with it emptied. Real element, real autosave, real input.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { afterEach, assert, beforeAll, beforeEach, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { forgetAutosave, openAutosaved, reload } from "../../../test/reload";
import { screen, waitFor, within } from "../../../test/test-utils";

type ElementUnderTest = import("@graphty/graphty-element").Graphty;

/** Starts with nothing kept: no autosaved work, nothing in this tab's session storage. */
async function forget(): Promise<void> {
    await forgetAutosave();
    sessionStorage.clear();
}

/**
 * The opened project's session.
 * @returns the session.
 */
function sessionNow(): ElementUnderTest["session"] {
    const opened = document.querySelector<ElementUnderTest>("graphty-element:not([data-start-page])");
    if (opened === null) {
        throw new Error("no opened element");
    }
    return opened.session;
}

/**
 * The text a field of the Time window pop-over shows.
 * @param name - From or To.
 * @returns its text.
 */
function typed(name: "From" | "To"): string {
    return screen.getByRole<HTMLInputElement>("textbox", { name }).value;
}

describe.each([{ lostSession: false }, { lostSession: true }])(
    "the Time window pop-over across a reload (session storage emptied: $lostSession)",
    ({ lostSession }) => {
        beforeAll(async () => {
            await page.viewport(1440, 900);
        });
        beforeEach(forget);
        afterEach(forget);

        it("reopens on the From and To being typed, which Set still applies", async () => {
            const before = await openAutosaved("Campus contacts");
            const session = sessionNow();
            const column = session.time.candidates().find((each) => each.kind === "edge")?.column ?? "";
            await session.time.setField({ edges: { start: column } });
            await session.time.ready;
            await userEvent.click(page.getByRole("button", { name: "Timeline", exact: true }));
            const dock = await screen.findByRole("region", { name: "Timeline" });
            await userEvent.click(page.elementLocator(dock).getByTestId("time-readout"));
            await screen.findByRole("textbox", { name: "From" });
            const from = typed("From");
            const to = typed("To");
            await userEvent.fill(page.getByRole("textbox", { name: "To", exact: true }), from);

            // reload() itself checks that the pop-over and its fields come back as left.
            const after = await reload(before, { lostSession });
            await waitFor(() => {
                assert.strictEqual(typed("From"), from);
                assert.strictEqual(typed("To"), from);
            });
            assert.notStrictEqual(from, to, "the To typed differs from the one the form opened on");
            const back = sessionNow();
            const was = back.time.current;
            await userEvent.click(
                page.getByRole("dialog", { name: "Time window", exact: true }).getByRole("button", { name: "Set" }),
            );
            await waitFor(() => {
                assert.isNull(screen.queryByRole("textbox", { name: "From" }));
                const now = back.time.current;
                assert.isNotNull(now);
                assert.notDeepEqual([now?.from, now?.to], [was?.from, was?.to]);
            });
            assert.include(
                within(screen.getByRole("region", { name: "Timeline" })).getByTestId("time-readout").textContent,
                from,
            );
            after.view.unmount();
        });
    },
);
