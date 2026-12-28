/**
 * The header's Undo and Redo on the REAL graphty-element while another consumer of the session holds
 * a source draft open (the source-steps experiment): the element refuses the step with
 * `E_DRAFT_OPEN`, the app asks Draft open, and Discard or Commit takes the step after all.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { screen, waitFor } from "../../../test/test-utils";
import { drop, emptyProject } from "../../source-steps/__tests__/sourceSteps";

withFeatures(["source-steps"]);

const PEOPLE = "badge,name\nB1,Ann\nB2,Bo\nB3,Cy";

/**
 * A project whose one file, people.csv, was dropped and drawn: one undo step.
 * @returns the session.
 */
async function withPeopleDropped(): Promise<GraphSession> {
    const { store, session } = await emptyProject();
    drop("people.csv", PEOPLE);
    await waitFor(() => {
        assert.strictEqual(session.data.nodes().length, 3);
    });
    store.set({ dockOpen: false, dockMaximized: false });
    return session;
}

/**
 * Presses one of the header's history buttons, whatever step it names.
 * @param which - Undo or Redo.
 */
async function press(which: "Undo" | "Redo"): Promise<void> {
    const button = page.getByRole("button", { name: new RegExp(`^${which}`) });
    await waitFor(() => {
        assert.notStrictEqual(button.element().getAttribute("aria-disabled"), "true", `${which} is enabled`);
    });
    await userEvent.click(button);
}

/**
 * Answers the Draft open question, as a reader does.
 * @param choice - Discard or Commit.
 */
async function answer(choice: "Discard" | "Commit"): Promise<void> {
    const dialog = await screen.findByRole("dialog", { name: "Draft open" });
    await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: choice, exact: true }));
}

describe("Undo and Redo while a source draft is open (source-steps)", () => {
    it("Undo asks Draft open, and Discard then takes the drop back", async () => {
        const session = await withPeopleDropped();
        // Another consumer of the session, such as the assistant, holds a draft open.
        session.data.draft();
        await press("Undo");
        await answer("Discard");
        await waitFor(() => {
            assert.strictEqual(session.data.nodes().length, 0, "the drop is taken back");
        });
        assert.isNull(session.data.currentDraft());
    });

    it("Redo asks Draft open, and Commit then draws the drop again", async () => {
        const session = await withPeopleDropped();
        await press("Undo");
        await waitFor(() => {
            assert.strictEqual(session.data.nodes().length, 0);
        });
        session.data.draft();
        await press("Redo");
        await answer("Commit");
        await waitFor(() => {
            assert.strictEqual(session.data.nodes().length, 3, "the drop is back");
        });
        assert.isNull(session.data.currentDraft());
    });
});
