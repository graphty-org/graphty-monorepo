/**
 * Notes on the REAL graphty-element: N on a selected node opens the editor in the Notes place
 * about that node; Ctrl+Enter saves it, lists it (focused, with no tooltip over it) with the node's chip, says so on the status line
 * and counts it on the node's inspector header. A saved project brings the note back on reopen.
 * Deleting a focused note hands focus to the next note, and to "+" when none is left.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { assert, beforeEach, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { openBy, openSampleFromStart } from "../../../test/open";
import { assertNoPills } from "../../../test/pills";
import { screen, waitFor, within } from "../../../test/test-utils";
import { clearRecent } from "../../project/recent";
import { createWorkspaceStore } from "../../state/store";

beforeEach(async () => {
    await clearRecent();
});

/**
 * Opens Florentine families, selects its first node, presses N, types a note and adds the new tag
 * "money" with Enter, leaving focus in the Tags field.
 * @returns the element's session
 */
async function noteTaggedMoney(): Promise<Awaited<ReturnType<typeof openSampleFromStart>>["session"]> {
    const store = createWorkspaceStore();
    const { session } = await openSampleFromStart("Florentine families", store);
    const [first] = session.data.nodes();
    await session.selection.apply({ nodes: [first.id] });
    (document.activeElement as HTMLElement | null)?.blur();

    await userEvent.keyboard("n");
    await screen.findByRole("textbox", { name: "Note" });
    await userEvent.keyboard("Ask about the bank");
    await userEvent.click(page.getByRole("textbox", { name: "Tags", exact: true }));
    await userEvent.keyboard("money{Enter}");
    return session;
}

describe("Notes, on the real element", () => {
    it("writes a note about the selected node with N and brings it back after save and reopen", async () => {
        const store = createWorkspaceStore();
        const { session } = await openSampleFromStart("Florentine families", store);
        const [first] = session.data.nodes();
        const name = String(first.id);
        await session.selection.apply({ nodes: [first.id] });
        (document.activeElement as HTMLElement | null)?.blur();

        await userEvent.keyboard("n");
        const field = await screen.findByRole("textbox", { name: "Note" });
        await waitFor(() => {
            assert.strictEqual(document.activeElement, field);
        });
        await userEvent.keyboard("Ask about the bank{Control>}{Enter}{/Control}");

        const list = await screen.findByRole("list", { name: "Notes" });
        const note = within(list).getByRole("listitem", { name: "Ask about the bank" });
        const chip = within(note).getByRole("button", { name: `${name}, in note: Ask about the bank` });
        // Figma density: a 20px target pill, and a divider closing each note's row.
        assert.equal(chip.getBoundingClientRect().height, 20);
        assert.equal(getComputedStyle(note).borderBottomStyle, "solid");
        assert.equal(store.get().announcement, `Note added about ${name}`);
        assert.isNull(screen.queryByRole("textbox", { name: "Note" }));
        // The saved note takes focus, and no tooltip ("Add note") opens over it.
        await waitFor(() => {
            assert.strictEqual(document.activeElement, note);
        });
        assert.isNull(screen.queryByRole("tooltip"));
        // Its delete control is the trash glyph, not the minus that reads as collapse.
        const remove = within(note).getByRole("button", { name: "Delete note: Ask about the bank" });
        assert.isNotNull(remove.querySelector("svg.lucide-trash-2"));
        assert.deepEqual(
            session.notes.list().map((saved) => ({ text: saved.text, targets: saved.targets })),
            [{ text: "Ask about the bank", targets: [{ node: first.id }] }],
        );
        const inspector = screen.getByRole("complementary", { name: "Inspector" });
        assert.isNotNull(within(inspector).getByRole("button", { name: "1 note" }));

        // Save as, back to start, reopen from Recent projects.
        await userEvent.keyboard("{Control>}s{/Control}");
        const dialog = await screen.findByRole("dialog", { name: /^Save .* as$/ });
        await userEvent.clear(page.elementLocator(dialog).getByRole("textbox", { name: "Name", exact: true }));
        await userEvent.keyboard("With a note");
        // Enter submits only once Save is enabled: with save files version 2 on, it waits for
        // graphty-element's verdict on the save, and an Enter before that is no submission.
        await waitFor(() => {
            assert.isFalse(within(dialog).getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled);
        });
        await userEvent.keyboard("{Enter}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog"));
            assert.isFalse(session.project.dirty);
        });
        await userEvent.click(page.getByRole("button", { name: "Main menu", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Back to start", exact: true }));
        const entry = page.getByRole("gridcell", { name: /^With a note/ });
        const reopened = await openBy(store, () => userEvent.click(entry));
        assert.equal(reopened.project.name, "With a note");
        assert.deepEqual(
            reopened.notes.list().map((saved) => ({ text: saved.text, targets: saved.targets })),
            [{ text: "Ask about the bank", targets: [{ node: first.id }] }],
        );
        await userEvent.click(page.getByRole("button", { name: "Notes", exact: true }));
        const again = await screen.findByRole("list", { name: "Notes" });
        assert.isNotNull(within(again).getByRole("listitem", { name: "Ask about the bank" }));
    });

    it("writes a note's tags as words, not pills (owner, 2026-11-17)", async () => {
        const session = await noteTaggedMoney();
        await userEvent.click(page.getByRole("textbox", { name: "Note", exact: true }));
        await userEvent.keyboard("{Control>}{Enter}{/Control}");

        const list = await screen.findByRole("list", { name: "Notes" });
        const note = within(list).getByRole("listitem", { name: "Ask about the bank" });
        assert.equal(note.querySelector("[aria-label='Tags']")?.textContent, "#money");
        assert.deepEqual(session.notes.list()[0]?.tags, ["money"]);
        assertNoPills(list, "the Notes list");
    });

    it("closes the Tags list once a new tag leaves nothing to suggest, so Save note takes a click (#11467)", async () => {
        const session = await noteTaggedMoney();
        await userEvent.click(page.getByRole("button", { name: "Save note" }));

        const list = await screen.findByRole("list", { name: "Notes" });
        assert.isNotNull(within(list).getByRole("listitem", { name: "Ask about the bank" }));
        assert.deepEqual(session.notes.list()[0]?.tags, ["money"]);
    });

    it("moves focus to the next note after a delete, and to Add note when none is left", async () => {
        const store = createWorkspaceStore();
        const { session } = await openSampleFromStart("Florentine families", store);
        for (const text of ["one", "two", "three"]) {
            session.notes.add({ text, targets: [{ graph: true }] });
        }
        store.set({ place: "notes" });
        const list = await screen.findByRole("list", { name: "Notes" });
        const items = within(list).getAllByRole("listitem");
        // Newest first, and one Tab stop: only the first note is in the Tab order.
        assert.deepEqual(
            items.map((item) => item.getAttribute("aria-label")),
            ["three", "two", "one"],
        );
        assert.deepEqual(
            items.map((item) => item.tabIndex),
            [0, -1, -1],
        );
        // Each note's chip and delete button is named after its note: no two share a name.
        const names = within(list)
            .getAllByRole("button")
            .map((button) => button.getAttribute("aria-label"));
        assert.deepEqual(names, [
            "Graph, in note: three",
            "Mark done: three",
            "Delete note: three",
            "Graph, in note: two",
            "Mark done: two",
            "Delete note: two",
            "Graph, in note: one",
            "Mark done: one",
            "Delete note: one",
        ]);
        items[0].focus();
        await userEvent.keyboard("{ArrowDown}");
        assert.strictEqual(document.activeElement, items[1]);

        await userEvent.keyboard("{Delete}");
        await waitFor(() => {
            assert.equal(document.activeElement?.getAttribute("aria-label"), "one");
        });
        // The last note's next is the one above it.
        await userEvent.keyboard("{Delete}");
        await waitFor(() => {
            assert.equal(document.activeElement?.getAttribute("aria-label"), "three");
        });
        await userEvent.keyboard("{Delete}");
        await waitFor(() => {
            assert.strictEqual(document.activeElement, screen.getByRole("button", { name: "Add note" }));
        });
        assert.isNotNull(screen.getByText("No notes."));
        assert.lengthOf(session.notes.list(), 0);
    });
    it("a click on empty canvas lets go of a selected run, so the next note is about the graph", async () => {
        // Wide enough that the canvas is drawn beside both panels.
        await page.viewport(1366, 768);
        const store = createWorkspaceStore();
        const { session } = await openSampleFromStart("Florentine families", store);
        await session.runs.start("pagerank", {});
        await userEvent.click(page.getByRole("treeitem", { name: /^Influence, / }));
        await waitFor(() => {
            assert.isNotNull(store.get().inspected);
        });

        // A spot near the canvas's lower right corner with no node or edge under it.
        const element = document.querySelector("graphty-element");
        assert.isNotNull(element);
        const canvas = (element.shadowRoot ?? element).querySelector("canvas");
        assert.isNotNull(canvas);
        const box = canvas.getBoundingClientRect();
        const host = element.getBoundingClientRect();
        const spot = { x: Math.round(box.width) - 20, y: Math.round(box.height) - 20 };
        await waitFor(() => {
            assert.isNull(element.elementAt({ x: spot.x + box.left - host.left, y: spot.y + box.top - host.top }));
        });
        await userEvent.click(page.elementLocator(element).getByCss("canvas").first(), { position: spot });
        await waitFor(() => {
            assert.isNull(store.get().inspected);
        });

        (document.activeElement as HTMLElement | null)?.blur();
        await userEvent.keyboard("n");
        const field = await screen.findByRole("textbox", { name: "Note" });
        const editor = field.closest<HTMLElement>(".nt-editor");
        assert.isNotNull(editor);
        assert.isNotNull(within(editor).queryByText("Graph"), "the note is about the graph");
        assert.isNull(within(editor).queryByText("PageRank"), "not about the run left behind");
    });

    it("calls a node by its label with its id beside it, in the editor, the note's chip and the status line", async () => {
        const store = createWorkspaceStore();
        const { session } = await openSampleFromStart("College football", store);
        // The sample's label column names node 71 "Ohio" (issue #7454: the editor said "About 71").
        await waitFor(() => {
            assert.isTrue(session.data.nodeName(71).labeled);
        });
        await session.selection.apply({ nodes: [71] });
        (document.activeElement as HTMLElement | null)?.blur();

        await userEvent.keyboard("n");
        const field = await screen.findByRole("textbox", { name: "Note" });
        const editor = field.closest<HTMLElement>(".nt-editor");
        assert.isNotNull(editor);
        assert.isNotNull(within(editor).queryByText("Ohio (71)"), "About Ohio (71)");
        await waitFor(() => {
            assert.strictEqual(document.activeElement, field);
        });
        await userEvent.keyboard("Big Ten{Control>}{Enter}{/Control}");

        const list = await screen.findByRole("list", { name: "Notes" });
        const note = within(list).getByRole("listitem", { name: "Big Ten" });
        within(note).getByRole("button", { name: "Ohio (71), in note: Big Ten" });
        assert.equal(store.get().announcement, "Note added about Ohio (71)");
    });
});
