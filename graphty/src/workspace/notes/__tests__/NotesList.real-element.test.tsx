/**
 * The Notes place's list and editor on the REAL graphty-element, by real keys and clicks: Down and
 * Up walk the notes, Delete removes the focused one, a node chip selects its node and the graph's
 * chip clears the selection, and the editor refuses an empty note and closes on Escape while empty.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { assert, beforeEach, describe, it } from "vitest";
import { type Locator, page, userEvent } from "vitest/browser";

import { openSampleFromStart } from "../../../test/open";
import { screen, waitFor, within } from "../../../test/test-utils";
import { clearRecent } from "../../project/recent";
import { createWorkspaceStore } from "../../state/store";

beforeEach(async () => {
    await clearRecent();
});

describe("the Notes list and editor, on the real element", () => {
    it("walks the notes with Down and Up, deletes the focused one with Delete, and opens each chip's target", async () => {
        const store = createWorkspaceStore();
        const { session } = await openSampleFromStart("Florentine families", store);
        const [first] = session.data.nodes();
        session.notes.add({ text: "About the node", targets: [{ node: first.id }] });
        session.notes.add({ text: "Spare", targets: [{ graph: true }] });
        session.notes.add({ text: "About the graph", targets: [{ graph: true }] });
        store.set({ place: "notes" });
        const list = await screen.findByRole("list", { name: "Notes" });
        const item = (name: string): HTMLElement => within(list).getByRole("listitem", { name });

        // The list's own order, top first.
        const [top, middle, bottom] = within(list).getAllByRole("listitem");
        top.focus();
        await userEvent.keyboard("{ArrowDown}");
        assert.strictEqual(document.activeElement, middle);
        await userEvent.keyboard("{ArrowDown}");
        assert.strictEqual(document.activeElement, bottom);
        await userEvent.keyboard("{ArrowUp}");
        assert.strictEqual(document.activeElement, middle);
        // Delete on the focused note, the middle one either way the list runs, removes it only.
        assert.equal(middle.getAttribute("aria-label"), "Spare");
        await userEvent.keyboard("{Delete}");
        await waitFor(() => {
            assert.sameMembers(
                session.notes.list().map((note) => note.text),
                ["About the node", "About the graph"],
            );
        });

        // The node's chip selects the node; the graph's chip clears the selection.
        const chip = (note: string): Locator =>
            page.elementLocator(item(note)).getByRole("button", { name: new RegExp(`, in note: ${note}$`) });
        await userEvent.click(chip("About the node"));
        await waitFor(() => {
            assert.deepEqual(session.selection.nodes.map(String), [String(first.id)]);
        });
        await userEvent.click(chip("About the graph"));
        await waitFor(() => {
            assert.strictEqual(session.selection.size, 0);
        });
    });

    it("refuses to save an empty note, and Escape in the empty editor closes it", async () => {
        const store = createWorkspaceStore();
        const { session } = await openSampleFromStart("Florentine families", store);
        const [first] = session.data.nodes();
        await session.selection.apply({ nodes: [first.id] });
        (document.activeElement as HTMLElement | null)?.blur();

        await userEvent.keyboard("n");
        const field = await screen.findByRole("textbox", { name: "Note" });
        await waitFor(() => {
            assert.strictEqual(document.activeElement, field);
        });
        await userEvent.keyboard("{Control>}{Enter}{/Control}");
        await screen.findByText("Write something first");
        assert.lengthOf(session.notes.list(), 0);
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("textbox", { name: "Note" }));
        });
        assert.lengthOf(session.notes.list(), 0);
    });
});
