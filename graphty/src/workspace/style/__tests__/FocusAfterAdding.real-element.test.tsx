/**
 * After adding a style line or a condition card, on the REAL graphty-element and driven by real
 * clicks and keys, focus is where the next keystroke belongs: a new Color line's text box (not its
 * swatch), so a typed color and Enter repaint at once; a Line added on a found selection's
 * Style tab in its color box, written to the layer last opened; a new Shape line on its picker, whose list takes a typed
 * shape name; a new text card in its text box (not its match menu), so typing straight
 * after picking the column narrows the rule.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { Channel } from "@graphty/graphty-element/schema";
import type { GraphSession, Layer } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import lesMiserables from "../../../../public/samples/les-miserables.gml?raw";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { selectWithTwin } from "../../../test/twin-layer";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { showKind } from "./kindTab";

/**
 * Les Miserables in the workspace with the starting rows, and one reader's layer on nodes and edges.
 * @returns the session.
 */
async function openScene(): Promise<GraphSession> {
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
    await session.styles.addRow({ name: "Both", target: "both", selector: { match: "everything" } });
    await session.styles.settled();
    return session;
}

/**
 * Opens a tree row's Style tab by a click on the row.
 * @param name - the row's visible name.
 */
async function openStyle(name: string): Promise<void> {
    const tree = await screen.findByRole("tree", { name: "Style layers" });
    await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: new RegExp(`^${name}, `) }));
    const inspector = screen.getByRole("complementary", { name: "Inspector" });
    const style = await within(inspector).findByRole("tab", { name: "Style" });
    if (style.getAttribute("aria-selected") !== "true") {
        await userEvent.click(page.elementLocator(inspector).getByRole("tab", { name: "Style", exact: true }));
    }
    await screen.findByTestId("style-tab");
}

/**
 * Adds a property with a section's "+" and its menu; a "+" with one property left adds it with no
 * menu.
 * @param kind - nodes or edges.
 * @param title - the section's title.
 * @param item - the property's name in the menu.
 * @param channel - the property.
 * @returns the new line, once it holds focus.
 */
async function addLine(kind: "node" | "edge", title: string, item: string, channel: Channel): Promise<HTMLElement> {
    const selector = `[data-testid="style-tab"] .ws-row[data-line="${channel}"]`;
    await userEvent.click(page.getByRole("button", { name: `Add to ${kind} ${title}`, exact: true }));
    const menu = await waitFor(() => {
        const found = screen.queryByRole("menuitem", { name: item });
        assert.isTrue(found !== null || document.querySelector(selector) !== null, "a menu or the line");
        return found;
    });
    if (menu !== null) {
        await userEvent.click(menu);
    }
    return waitFor(() => {
        const line = document.querySelector<HTMLElement>(selector);
        assert.isNotNull(line, `${channel} added`);
        assert.isTrue(line?.contains(document.activeElement), `focus is in the new ${channel} line`);
        return line;
    });
}

/**
 * The value the reader's layers write for a property.
 * @param session - the session.
 * @param channel - the property.
 * @returns the values, one per layer that writes it.
 */
function written(session: GraphSession, channel: Channel): unknown[] {
    return session.styles
        .list()
        .filter(
            (layer: Layer) => layer.set?.[channel] !== undefined && !["Hovered", "Selected"].includes(layer.name ?? ""),
        )
        .map((layer: Layer) => layer.set?.[channel]);
}

describe("focus after adding a line or a card", () => {
    it.each([
        ["node", "fill", "Fill", "node.color"],
        ["edge", "line", "Line", "edge.color"],
    ] as const)("a new %s Color line takes a typed color in its text box", async (kind, title, item, channel) => {
        const session = await openScene();
        await openStyle("Both");
        await showKind(kind);
        await addLine(kind, title, item, channel);
        const focused = document.activeElement as HTMLInputElement;
        assert.strictEqual(focused.tagName, "INPUT", "the color's text box, not its swatch button");
        assert.notMatch(focused.getAttribute("aria-label") ?? "", /^Pick /);
        await userEvent.keyboard("blue{Enter}");
        await waitFor(() => {
            assert.include(
                written(session, channel).map((value) => String(value).toUpperCase()),
                "#0000FF",
                "the typed color is written with no extra click",
            );
        });
    });

    it("a new Shape line holds focus on its picker and takes a typed shape", async () => {
        const session = await openScene();
        await openStyle("Both");
        await showKind("node");
        await addLine("node", "shape", "Shape", "node.shape");
        const focused = document.activeElement as HTMLElement;
        assert.strictEqual(focused.dataset.valueListbox, "node.shape", "focus is on the shape picker");
        // Enter opens its searchable list, focus in its search box; typing a shape's name narrows it, and Enter picks it.
        await userEvent.keyboard("{Enter}");
        const search = await screen.findByRole("combobox", { name: "Search" });
        await waitFor(() => {
            assert.strictEqual(document.activeElement, search, "focus is in the list's search box");
        });
        await userEvent.keyboard("Box{Enter}");
        await waitFor(() => {
            assert.include(written(session, "node.shape"), "box", "the typed shape is written");
        });
    });

    it("Line added on a found selection's Style tab focuses its box and writes the layer last opened", async () => {
        const session = await openScene();
        // Both is the row last opened, so the selection's Style tab edits it.
        await openStyle("Both");
        const layers = session.styles.list().length;
        const find = page.getByRole("combobox", { name: "Find", exact: true });
        await userEvent.click(find);
        await userEvent.keyboard("=shared_chapters >= `5`{Enter}");
        await waitFor(() => {
            assert.isAbove(session.selection.edges.length, 0, "edges are selected");
        });
        const inspector = screen.getByRole("complementary", { name: "Inspector" });
        const style = await within(inspector).findByRole("tab", { name: "Style" });
        if (style.getAttribute("aria-selected") !== "true") {
            await userEvent.click(page.elementLocator(inspector).getByRole("tab", { name: "Style", exact: true }));
        }
        // The tab edits the selected layer, which paints nodes and edges: show its Edge side.
        await showKind("edge");
        // Style panel v2's edge Line "+" adds the line's color (its width is a line of its settings).
        const line = await addLine("edge", "line", "Line", "edge.color");
        const focused = document.activeElement as HTMLInputElement;
        assert.isTrue(line.contains(focused), "focus is in the color's box");
        assert.strictEqual(focused.tagName, "INPUT");
        await userEvent.keyboard("blue{Enter}");
        await waitFor(() => {
            const both = session.styles.list().filter((layer) => layer.name === "Both");
            assert.include(
                both.map((layer) => {
                    const color = layer.set?.["edge.color"];
                    return typeof color === "string" ? color.toUpperCase() : color;
                }),
                "#0000FF",
                "Both takes the typed color",
            );
        });
        assert.strictEqual(session.styles.list().length, layers, "no layer is made for the selection");
    });

    it("a new text card takes typing in its text box at once", async () => {
        const session = await openScene();
        await session.styles.add({
            name: "Names",
            target: "node",
            selector: { match: "everything" },
            set: { "node.color": "#D55E00" },
        });
        await session.styles.settled();
        await openStyle("Names");
        // The cards of two selected layers: one alone opens the selection editor.
        await selectWithTwin(session, "Names");
        await userEvent.click(page.getByRole("button", { name: /^Which nodes, / }));
        const region = await screen.findByRole("group", { name: "Which nodes" });
        await userEvent.click(
            page.elementLocator(region).getByRole("button", { name: "Add a condition", exact: true }),
        );
        await userEvent.click(page.getByRole("option", { name: /^name(,|$)/ }));
        const box = await within(region).findByRole("combobox", { name: "name: text to match" });
        await waitFor(() => {
            assert.strictEqual(document.activeElement, box, "focus is in the card's text box, not its match menu");
        });
        await userEvent.keyboard("Mme");
        await waitFor(() => {
            const layer = session.styles.list().find((each) => each.name === "Names");
            assert.include(JSON.stringify(layer?.selector), "Mme", "the typed words narrow the rule");
        });
    });
});
