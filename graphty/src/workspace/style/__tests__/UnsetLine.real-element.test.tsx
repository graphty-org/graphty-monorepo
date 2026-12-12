/**
 * A Fill line "+" just added, on the REAL graphty-element and driven by real keys and clicks: typing a color in
 * its box and Enter writes it. ("+" Fill writes its starting color at once, design 5.1, and an unset control shows
 * the value graphty-element would draw, never an empty field: the old blank line that waited for a color is gone.)
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import lesMiserables from "../../../../public/samples/les-miserables.gml?raw";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { showKind } from "./kindTab";

/**
 * Les Miserables in the workspace with the starting rows.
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
 * The color the layer named `name` writes, upper case.
 * @param session - the session.
 * @param name - the layer's name.
 * @returns the color, or undefined.
 */
function colorOf(session: GraphSession, name: string): string | undefined {
    // A layer on nodes and edges is held as one layer per kind, both under its name.
    const value = session.styles.list().find((layer) => layer.name === name && layer.set?.["node.color"] !== undefined)
        ?.set?.["node.color"];
    return typeof value === "string" ? value.toUpperCase() : undefined;
}

describe("a Fill line just added takes a typed color", () => {
    it("typing a color and Enter writes it", async () => {
        const session = await openScene();
        await session.styles.addRow({ name: "Paint", target: "both", selector: { match: "everything" } });
        await session.styles.settled();
        await openStyle("Paint");
        await showKind("node");
        await userEvent.click(page.getByRole("button", { name: /^Add to node fill/ }));
        await userEvent.click(page.getByRole("menuitem", { name: "Fill", exact: true }));
        const line = await waitFor(() => {
            const found = document.querySelector<HTMLElement>(
                '[data-testid="style-tab"] .ws-row[data-line="node.color"]',
            );
            assert.isNotNull(found, "the Fill line is drawn");
            return found;
        });
        await userEvent.click(page.elementLocator(line).getByRole("textbox", { name: /^Node color(,|$)/ }));
        await userEvent.keyboard("{Control>}a{/Control}e4572e{Enter}");
        await waitFor(() => {
            assert.equal(colorOf(session, "Paint"), "#E4572E");
        });
    });
});
