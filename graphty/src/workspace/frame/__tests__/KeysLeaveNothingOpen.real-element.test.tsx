/**
 * Keys that must close what they leave and land focus where the reader goes next, on the REAL
 * graphty-element and Les Miserables, by real keys: Done and Remove hand focus to the control that
 * takes the next step, Tab out of the Which picker and out of Filter analyses closes them, a card's
 * remove button is a Tab stop and a full section's "+" is not, Escape on an inspector button
 * clears the selection, a disabled Undo says why, and the drawing is a named region.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import lesMiserables from "../../../../public/samples/les-miserables.gml?raw";
import { withFeatures } from "../../../test/features";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { selectWithTwin } from "../../../test/twin-layer";
import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

/**
 * Les Miserables in the workspace, with a layer "Picked" holding a name condition and a color.
 * @returns The session and the store.
 */
async function openGraph(): Promise<{ session: GraphSession; store: WorkspaceStore }> {
    await page.viewport(1440, 900);
    const store = createWorkspaceStore({ project: { name: "Untitled", id: 1 } });
    render(<Workspace store={store} />);
    const session = await waitFor(() => {
        const found = document.querySelector("graphty-element")?.session;
        assert.isDefined(found);
        return found;
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    await session.data.import({ type: "gml", name: "les-miserables.gml", config: { data: lesMiserables } });
    await session.config.set({ startingRows: true, hideUnpainted: true, runPlacement: "top" });
    await session.styles.add({
        name: "Picked",
        target: "node",
        selector: { match: "rule", where: { kind: "text", reads: "data.name", mode: "substring", text: "M" } },
        set: { "node.color": "#d55e00" },
    });
    await session.styles.settled();
    return { session, store };
}

/**
 * Fills the Everything layer's Visibility: it sets Show here, so Visibility's "+" has
 * nothing left to add.
 * @param session - the element's session.
 */
async function fillEverything(session: GraphSession): Promise<void> {
    const everything = session.styles.list().find((layer) => layer.name === "Everything" && layer.target === "node");
    if (everything === undefined) {
        throw new Error("no Everything layer");
    }
    await session.styles.update(everything.id, { set: { ...everything.set, "node.visible": true } });
}

/**
 * Opens a style tree row in the inspector.
 * @param name - the row's name.
 */
async function openRow(name: string): Promise<void> {
    const tree = await screen.findByRole("tree", { name: "Style layers" });
    await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: new RegExp(`^${name}, `) }));
}

/**
 * The collapsed Which nodes row.
 * @returns The row button.
 */
async function whichRow(): Promise<HTMLElement> {
    return screen.findByRole("button", { name: /^Which nodes, / });
}

/**
 * The name of the focused control, for messages.
 * @returns its accessible name as the test reads it.
 */
function focused(): string {
    const active = document.activeElement;
    return `${active?.tagName ?? "none"} ${active?.getAttribute("aria-label") ?? active?.textContent ?? ""}`;
}

/**
 * A control as a reader names it: its role and its accessible name.
 * @param at - the control.
 * @returns its role and name.
 */
function named(at: Element | null): string {
    if (at === null) {
        return "none";
    }
    const role = at.getAttribute("role") ?? at.tagName.toLowerCase();
    const name = at.getAttribute("aria-label") ?? (at.textContent ?? "").trim().slice(0, 40);
    return `${role} "${name}"`;
}

/**
 * What one key press met, for the message of an assertion on what it did: where focus was, the
 * menus and dialogs showing, whether the press was handled before it reached the window (where the
 * app's keys and graphty-element's keymap listen) and after them, the selection's size on the way
 * in and out, whether the page's graphty-element still holds the session the test reads, and the
 * notice the keymap posts when it clears a selection.
 * @param session - the session the test reads.
 * @param store - the workspace's store.
 * @returns a function that stops watching and says what the press met.
 */
function watchPress(session: GraphSession, store: WorkspaceStore): () => string {
    const seen: string[] = [];
    const overlays = (): string =>
        [...document.querySelectorAll('[role="menu"], [role="dialog"], [role="listbox"], dialog[aria-modal="true"]')]
            .filter((overlay) => overlay.checkVisibility())
            .map((overlay) => named(overlay) + (overlay.closest('[style*="opacity: 0"]') === null ? "" : " (fading)"))
            .join(", ") || "none";
    // On arrival: the window's capture phase, before any listener on the button, the inspector or the page.
    const arriving = (event: Event): void => {
        seen.push(
            `focus ${named(document.activeElement)}, target ${named(event.target as Element)}, open ${overlays()}, ` +
                `handled on arrival ${String(event.defaultPrevented)}, selection ${session.selection.size}`,
        );
    };
    // Past the document's own listeners (StyleTree's selecting mode, the selection editor), before the window's.
    const pastDocument = (event: Event): void => {
        seen.push(`handled before the window ${String(event.defaultPrevented)}`);
    };
    // After the app's keys and the keymap, which were attached when the workspace came up.
    const leaving = (event: Event): void => {
        seen.push(`handled after the keymap ${String(event.defaultPrevented)}, selection ${session.selection.size}`);
    };
    globalThis.addEventListener("keydown", arriving, { capture: true });
    document.addEventListener("keydown", pastDocument);
    globalThis.addEventListener("keydown", leaving);
    return () => {
        globalThis.removeEventListener("keydown", arriving, { capture: true });
        document.removeEventListener("keydown", pastDocument);
        globalThis.removeEventListener("keydown", leaving);
        const elements = document.querySelectorAll("graphty-element");
        const same = elements[0]?.session === session;
        return (
            `${seen.join("; ") || "no keydown reached the window"}; ${elements.length} graphty-element, ` +
            `its session is the test's ${String(same)}; notice ${JSON.stringify(store.get().notice?.message ?? null)}`
        );
    };
}

// Every experiment stays off here.
withFeatures([]);

describe("keys that close what they leave and land focus in the right place", () => {
    it("Done on a new layer with no condition hands focus back to its Which row", async () => {
        await openGraph();
        await userEvent.click(page.getByRole("button", { name: "Add a layer or a folder", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Layer", exact: true }));
        await screen.findByRole("textbox", { name: "Layer name" });
        await userEvent.keyboard("{Escape}");
        // The cards of two selected layers: one alone opens the selection editor.
        await userEvent.keyboard("{Control>}");
        await openRow("Picked");
        await userEvent.keyboard("{/Control}");
        let region = screen.queryByRole("group", { name: "Which nodes" });
        if (region === null) {
            await userEvent.click(await whichRow());
            region = await screen.findByRole("group", { name: "Which nodes" });
        }
        within(region).getByRole("button", { name: "Done" }).focus();
        await userEvent.keyboard("{Enter}");
        await waitFor(async () => {
            assert.strictEqual(document.activeElement, await whichRow(), focused());
        });
    });

    it("Remove node color hands focus to the Fill + that adds it back", async () => {
        await openGraph();
        await openRow("Everything");
        const remove = page.getByRole("button", { name: "Remove node color", exact: true });
        // A pointer press, as a reader with a mouse makes it: the next section slides up under it.
        await userEvent.click(remove);
        await waitFor(() => {
            assert.strictEqual(document.activeElement?.getAttribute("aria-label"), "Add to node fill", focused());
        });
    });

    it("Tab past Done closes the Which picker and keeps its cards", async () => {
        const { session } = await openGraph();
        await selectWithTwin(session, "Picked");
        await userEvent.click(await whichRow());
        const region = await screen.findByRole("group", { name: "Which nodes" });
        within(region).getByRole("button", { name: "Done" }).focus();
        await userEvent.keyboard("{Tab}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("group", { name: "Which nodes" }), "the cards stayed open");
        });
        assert.notStrictEqual(document.activeElement, document.body, "focus fell to the page");
        const picked = session.styles.list().find((each) => each.name === "Picked");
        assert.strictEqual(picked?.selector?.match, "rule", "the condition was kept");
    });

    it("Shift+Tab from a card's value reaches the card's remove button, drawn at the card's top", async () => {
        const { session } = await openGraph();
        await selectWithTwin(session, "Picked");
        await userEvent.click(await whichRow());
        const region = await screen.findByRole("group", { name: "Which nodes" });
        const card = within(region).getByRole("group", { name: /^name/ });
        const remove = within(card).getByRole("button", { name: /^Remove / });
        card.querySelector<HTMLElement>("input:not([type=hidden])")?.focus();
        // The remove button comes before the card's own controls in the Tab order, as it is drawn.
        for (let press = 0; press < 3 && document.activeElement !== remove; press++) {
            await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
        }
        assert.strictEqual(document.activeElement, remove, focused());
    });

    it("Tab leaves Filter analyses and closes it; Shift+Tab goes back to Analyze", async () => {
        await openGraph();
        const analyze = within(screen.getByRole("toolbar", { name: "Canvas tools" })).getByRole("button", {
            name: "Analyze",
        });
        await userEvent.click(
            page
                .getByRole("toolbar", { name: "Canvas tools", exact: true })
                .getByRole("button", { name: "Analyze", exact: true }),
        );
        await screen.findByRole("combobox", { name: "Filter analyses" });
        await userEvent.keyboard("{Tab}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("combobox", { name: "Filter analyses" }), "still open");
        });
        assert.notStrictEqual(document.activeElement, document.body, "focus fell to the page");
        assert.notStrictEqual(document.activeElement, analyze, "Tab went back, not on");

        await userEvent.click(
            page
                .getByRole("toolbar", { name: "Canvas tools", exact: true })
                .getByRole("button", { name: "Analyze", exact: true }),
        );
        await screen.findByRole("combobox", { name: "Filter analyses" });
        await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("combobox", { name: "Filter analyses" }), "still open");
            assert.strictEqual(document.activeElement, analyze, focused());
        });
    });

    it("Escape on a button in the inspector clears the graph's selection", async () => {
        const { session, store } = await openGraph();
        await session.selection.apply({
            nodes: session.data
                .nodes()
                .slice(0, 2)
                .map((node) => node.id),
        });
        // The inspector shows the selection; on its Style tab, Add to node shape is a button, not a field.
        const inspector = await screen.findByRole("complementary", { name: "Inspector" });
        await userEvent.click(page.elementLocator(inspector).getByRole("tab", { name: "Style", exact: true }));
        const field = await within(inspector).findByRole("button", { name: "Add to node shape" });
        field.focus();
        const met = watchPress(session, store);
        await userEvent.keyboard("{Escape}");
        // The command runs on the key press itself, so the selection reads as it stands.
        assert.strictEqual(session.selection.size, 0, `Escape kept the selection: ${met()}`);
    });

    it("Enter on Undo with nothing left to undo says so", async () => {
        const { store } = await openGraph();
        await openRow("Picked");
        await userEvent.click(page.getByRole("button", { name: "Remove node color", exact: true }));
        const undo = screen.getByRole("button", { name: /^Undo( |$)/ });
        await waitFor(() => {
            assert.strictEqual(undo.getAttribute("aria-disabled"), "false");
        });
        undo.focus();
        // Every step the setup and the removal recorded, taken back one Enter at a time.
        for (let press = 0; press < 10 && undo.getAttribute("aria-disabled") === "false"; press++) {
            const before = store.get().notice;
            await userEvent.keyboard("{Enter}");
            await waitFor(() => {
                assert.notStrictEqual(store.get().notice, before, "Undo said nothing");
            });
        }
        await waitFor(() => {
            assert.strictEqual(undo.getAttribute("aria-disabled"), "true", "there was still something to undo");
        });
        assert.strictEqual(document.activeElement, undo, "focus stays on Undo");
        await userEvent.keyboard("{Enter}");
        await waitFor(() => {
            assert.strictEqual(store.get().announcement, "Nothing to undo");
        });
    });

    it("Tab from Add to node order and groups passes over the full Visibility +", async () => {
        const { session } = await openGraph();
        await fillEverything(session);
        await openRow("Everything");
        const text = await screen.findByRole("button", { name: "Add to node order and groups" });
        const fill = screen.getByRole("button", { name: "Add to node visibility" });
        assert.strictEqual(fill.getAttribute("aria-disabled"), "true", "Visibility has nothing left to add");
        text.focus();
        await userEvent.keyboard("{Tab}");
        assert.notStrictEqual(document.activeElement, fill, focused());
        assert.notStrictEqual(document.activeElement, document.body, "focus fell to the page");
        // The pointer still hears why.
        await userEvent.hover(page.getByRole("button", { name: "Add to node visibility", exact: true }));
        // A hang guard: the tooltip waits its 1 s open delay, as long as findBy's default.
        const tip = await screen.findByRole("tooltip", {});
        assert.strictEqual(tip.textContent, "Everything in node visibility is set");
    });

    it("puts the drawing in a region named for it", async () => {
        await openGraph();
        const region = screen.getByRole("region", { name: "Graph drawing" });
        assert.isNotNull(region.querySelector("graphty-element"));
    });
});
