/**
 * The owner's input rules (design/ui/input-rules.md) on the Analyze, Layout and Timeline pop-overs and the shared
 * options form, measured from the DOM on the REAL graphty-element after real clicks: at most six lines, labels never
 * left of an input, the right component for each input, "..." opening a new pop-over beside, never in place, no back
 * buttons, and every hotkey shown on its button. Each capability moved stays reachable.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, beforeAll, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { measureSurface, untippedButtons } from "../../test/input-rules";
import { render, screen, waitFor, within } from "../../test/test-utils";
import { REGISTRATIONS } from "../registrations";
import { createWorkspaceStore, type WorkspaceStore } from "../state/store";
import { Workspace } from "../Workspace";

/** A small graph with a time on every edge: five nodes in a ring, one edge a day. */
const IDS = ["a", "b", "c", "d", "e"];
const EDGES = IDS.map((src, i) => ({ src, dst: IDS[(i + 1) % IDS.length], sent: `2025-01-0${String(i + 1)}` }));

/**
 * The workspace on the ring, its element up.
 * @returns the element's session and the chrome store.
 */
async function openRing(): Promise<{ session: GraphSession; store: WorkspaceStore }> {
    const store = createWorkspaceStore({ project: { name: "Ring", id: 1 }, place: "graph" });
    render(<Workspace store={store} registrations={REGISTRATIONS} />);
    const session = await waitFor(() => {
        const found = document.querySelector("graphty-element")?.session;
        if (found === undefined) {
            throw new Error("the element never came up");
        }
        return found;
    });
    await session.data.addNodes(IDS.map((id) => ({ id })));
    await session.data.addEdges(EDGES);
    for (const name of ["Analyze", "Layout"]) {
        const tool = screen.getByRole("button", { name });
        await waitFor(() => {
            assert.isFalse(tool.hasAttribute("aria-disabled"));
        });
    }
    return { session, store };
}

/**
 * Asserts a surface meets the measured rules: six lines at most, no label left of its input, no unnamed button.
 * @param surface - the open pop-over.
 * @param what - its name, for the messages.
 */
async function assertRules(surface: HTMLElement, what: string): Promise<void> {
    const measured = measureSurface(surface);
    assert.isAtMost(measured.rows, 6, `${what}: at most six lines`);
    assert.deepEqual(
        measured.labelsLeftOfInput.map((input) => input.outerHTML.slice(0, 80)),
        [],
        `${what}: no label left of an input`,
    );
    assert.deepEqual(measured.unnamedIconButtons, [], `${what}: every icon button is named`);
    assert.deepEqual(
        await untippedButtons(surface),
        [],
        `${what}: every icon button and button-group option shows a tooltip`,
    );
}

/**
 * Whether a label word sits above a control's box.
 * @param surface - the pop-over.
 * @param word - the label's words.
 * @param control - the control.
 * @returns true when the word's box ends above the control's.
 */
function labelAbove(surface: HTMLElement, word: string, control: HTMLElement): boolean {
    const box = control.getBoundingClientRect();
    return within(surface)
        .getAllByText(word, { exact: true })
        .some((label) => label.getBoundingClientRect().bottom <= box.top + 1);
}

describe("the input rules on Analyze, Layout and Timeline", () => {
    beforeAll(async () => {
        await page.viewport(1440, 900);
    });

    it("PageRank's settings: labels above, Damping a slider, the rest behind '...' beside", async () => {
        await openRing();
        await userEvent.click(page.getByRole("button", { name: "Analyze", exact: true }));
        const analyze = await screen.findByRole("dialog", { name: "Analyze" });
        await userEvent.click(page.elementLocator(analyze).getByRole("option", { name: "PageRank", exact: true }));
        await userEvent.click(page.getByRole("button", { name: "Settings for PageRank" }));
        const settings = await screen.findByRole("dialog", { name: "PageRank" });
        await assertRules(settings, "PageRank settings");
        const damping = within(settings).getByRole("slider", { name: /Damping factor/ });
        assert.isTrue(labelAbove(settings, "Damping factor", damping), "Damping factor's label is above it");
        assert.isNull(within(settings).queryByRole("spinbutton", { name: /^Max iterations/ }), "not in place");

        await userEvent.click(page.elementLocator(settings).getByRole("button", { name: "More settings" }));
        const more = await screen.findByRole("dialog", { name: "Advanced" });
        assert.isTrue(settings.isConnected, "the settings stay open");
        assert.isAtLeast(more.getBoundingClientRect().left, settings.getBoundingClientRect().right - 1, "beside");
        assert.isNotNull(within(more).getByRole("spinbutton", { name: /^Max iterations/ }));
        await assertRules(more, "PageRank advanced");
    });

    it("Shortest path opens beside the Analyze list, which stays, with its key on the row", async () => {
        await openRing();
        await userEvent.click(page.getByRole("button", { name: "Analyze", exact: true }));
        const analyze = await screen.findByRole("dialog", { name: "Analyze" });
        const row = within(analyze).getByRole("option", { name: "Shortest path" });
        assert.match(row.getAttribute("aria-description") ?? "", /./u);
        const rowAt = page.elementLocator(analyze).getByRole("option", { name: "Shortest path", exact: true });
        await userEvent.hover(rowAt);
        await screen.findByText(/\(P\)$/u);
        await userEvent.click(rowAt);
        const path = await screen.findByRole("dialog", { name: "Shortest path" });
        assert.isNotNull(within(analyze).getByRole("listbox", { name: "Analyses" }), "the list stays");
        assert.isAtLeast(path.getBoundingClientRect().left, analyze.getBoundingClientRect().right - 1, "beside it");
        assert.isNull(screen.queryByRole("button", { name: "Back to analyses" }));
        await assertRules(path, "Shortest path");
        assert.isNotNull(within(path).getByRole("button", { name: "Find path" }), "Find path still runs it");
    });

    it("a layout's form opens beside the list in six lines; '...' opens its other options beside it", async () => {
        await openRing();
        await userEvent.click(page.getByRole("button", { name: "Layout", exact: true }));
        const layout = await screen.findByRole("dialog", { name: "Layout" });
        await userEvent.click(page.elementLocator(layout).getByRole("option", { name: /^ForceAtlas2/ }));
        const form = await screen.findByRole("dialog", { name: "ForceAtlas2" });
        assert.isNotNull(within(layout).getByRole("listbox", { name: "Layouts" }), "the list stays");
        assert.isNull(screen.queryByRole("button", { name: "Back to layouts" }));
        await assertRules(form, "ForceAtlas2");
        assert.isNull(within(form).queryByRole("combobox", { name: "Transition" }), "Transition is not here");

        // More than six other options: "..." opens a menu of groups, each opening beside the form.
        await userEvent.click(page.elementLocator(form).getByRole("button", { name: "More settings" }));
        await screen.findByRole("menuitem", { name: "Advanced 1" });
        await userEvent.click(page.getByRole("menuitem", { name: "Advanced 1", exact: true }));
        const group = await screen.findByRole("dialog", { name: "Advanced 1" });
        assert.isTrue(form.isConnected, "the form stays open");
        assert.isAtLeast(group.getBoundingClientRect().left, form.getBoundingClientRect().right - 1, "beside it");
        await assertRules(group, "ForceAtlas2 Advanced 1");
    });

    it("Transition and Shown nodes only live once, in Layout settings", async () => {
        await openRing();
        await userEvent.click(page.getByRole("button", { name: "Layout", exact: true }));
        const layout = await screen.findByRole("dialog", { name: "Layout" });
        await userEvent.click(page.elementLocator(layout).getByRole("button", { name: "Layout settings" }));
        const settings = await screen.findByRole("dialog", { name: "Layout settings" });
        await assertRules(settings, "Layout settings");
        // Beside the whole Layout pop-over, not over its list.
        assert.isAtLeast(settings.getBoundingClientRect().left, layout.getBoundingClientRect().right - 1, "beside it");
        const transition = within(settings).getByRole("combobox", { name: "Transition" });
        assert.isTrue(labelAbove(settings, "Transition", transition), "its label is above it");
        assert.isNotNull(within(settings).getByRole("checkbox", { name: "Shown nodes only" }));
    });

    it("Timeline: no second time field, grouped buttons for Speed and results, Space on Play", async () => {
        const { session, store } = await openRing();
        await session.time.setField({ edges: { start: "sent" } });
        await session.time.ready;
        await userEvent.click(page.getByRole("button", { name: "Timeline", exact: true }));
        const dock = await screen.findByRole("region", { name: "Timeline" });

        const speed = within(dock).getByRole("radiogroup", { name: "Speed" });
        assert.lengthOf(within(speed).getAllByRole("radio"), 3);
        await userEvent.click(page.elementLocator(speed).getByText("2x"));
        await waitFor(() => {
            assert.strictEqual(store.get().timeSpeed, 2);
        });
        await userEvent.hover(page.elementLocator(dock).getByRole("button", { name: "Play", exact: true }));
        await screen.findByText("Play (Space)");

        await userEvent.click(page.elementLocator(dock).getByRole("button", { name: "Timeline settings" }));
        const settings = await screen.findByRole("dialog", { name: "Timeline settings" });
        await assertRules(settings, "Timeline settings");
        const results = within(settings).getByRole("radiogroup", { name: "When window moves" });
        assert.lengthOf(within(results).getAllByRole("radio"), 3);
        assert.isNull(within(settings).queryByRole("textbox", { name: "Time field" }), "no second time field");
        // The time field's one home is Data > Fields: the line opens it there, focused on the time
        // entry (the request is spent once Fields takes it, so the focus is what shows it arrived).
        await userEvent.click(page.elementLocator(settings).getByRole("button", { name: "Time field" }));
        await waitFor(() => {
            assert.strictEqual(store.get().place, "data");
            assert.isNotNull(document.activeElement?.closest('[data-entry="time"]'), "the time entry has focus");
        });
    });

    it("Timeline settings keep six lines with Zone and Untimed both shown", async () => {
        const { session } = await openRing();
        // One edge has no time, so the settings offer Untimed; a calendar time offers Zone.
        await session.data.addEdges([{ src: "a", dst: "c" }]);
        await session.time.setField({ edges: { start: "sent" } });
        await session.time.ready;
        await userEvent.click(page.getByRole("button", { name: "Timeline", exact: true }));
        const dock = await screen.findByRole("region", { name: "Timeline" });
        await userEvent.click(page.elementLocator(dock).getByRole("button", { name: "Timeline settings" }));
        const settings = await screen.findByRole("dialog", { name: "Timeline settings" });
        for (const name of ["Zone", "Untimed", "Mode", "When window moves"]) {
            assert.isNotNull(await within(settings).findByRole("radiogroup", { name }), `${name} is shown`);
        }
        await assertRules(settings, "Timeline settings with untimed items");
    });
});
