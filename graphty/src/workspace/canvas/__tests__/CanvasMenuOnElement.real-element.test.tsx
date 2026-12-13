/**
 * The canvas's context menu on the REAL graphty-element: a right-click on a node or an edge that is
 * not selected selects it and lists its commands, and Shift+F10 on the canvas lists the commands
 * for what is selected (a node, an edge, or nothing: the empty canvas's).
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, beforeAll, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { render, screen, waitFor } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

/** Three people on a line, joined a-b and b-c, spread out so each node and edge is easy to click. */
const NODES = ["a", "b", "c"].map((id, i) => ({
    id,
    name: id.toUpperCase(),
    position: { x: (i - 1) * 8, y: 0, z: 0 },
}));
const EDGES = [
    { source: "a", target: "b" },
    { source: "b", target: "c" },
];

type Element = HTMLElementTagNameMap["graphty-element"];

/**
 * Renders the workspace with a project open and loads the graph where the data puts it.
 * @returns the session and the element.
 */
async function openWithGraph(): Promise<{ session: GraphSession; element: Element }> {
    render(<Workspace store={createWorkspaceStore({ project: { name: "People", id: 1 } })} />);
    let element: Element | null = null;
    await waitFor(() => {
        element = document.querySelector("graphty-element");
        assert.isDefined(element?.session);
    });
    if (element === null) {
        throw new Error("the element never came up");
    }
    const { session } = element as Element;
    await session.layout.set("fixed");
    await session.data.addNodes(NODES);
    await session.data.addEdges(EDGES);
    await (element as Element).waitForStableFrame();
    return { session, element };
}

/**
 * Where a node is on screen.
 * @param element - the element.
 * @param id - the node.
 * @returns its position on the canvas.
 */
function at(element: Element, id: string): { x: number; y: number } {
    const p = element.nodeScreenPosition(id);
    if (p?.visible !== true) {
        throw new Error(`node ${id} is not on screen`);
    }
    return { x: p.x, y: p.y };
}

/**
 * Halfway along the a-b edge, on screen.
 * @param element - the element.
 * @returns the point.
 */
function edgeAt(element: Element): { x: number; y: number } {
    const a = at(element, "a");
    const b = at(element, "b");
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/**
 * The open context menu's row names.
 * @returns the names, once a menu shows.
 */
async function menuRows(): Promise<string[]> {
    const menu = await screen.findByRole("menu");
    return [...menu.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent ?? "");
}

/**
 * Whether one of the rows starts with a name.
 * @param rows - the menu's row names.
 * @param name - the command's label.
 * @returns true when it is listed.
 */
function lists(rows: readonly string[], name: string): boolean {
    return rows.some((row) => row.startsWith(name));
}

describe("the canvas's context menu on the real element", () => {
    beforeAll(async () => {
        await page.viewport(1366, 768);
    });

    it("selects a node that was not selected on a right-click and lists the node's commands", async () => {
        const { session, element } = await openWithGraph();
        assert.lengthOf(session.selection.nodes, 0);

        await userEvent.click(element, { position: at(element, "a"), button: "right" });
        await waitFor(() => {
            assert.deepEqual([...session.selection.nodes], ["a"]);
        });
        const rows = await menuRows();
        assert.isTrue(lists(rows, "Neighborhood"), rows.join(" | "));
        assert.isFalse(lists(rows, "Select all"), rows.join(" | "));
    });

    it("selects an edge that was not selected on a right-click and lists the edge's commands", async () => {
        const { session, element } = await openWithGraph();

        await userEvent.click(element, { position: edgeAt(element), button: "right" });
        await waitFor(() => {
            assert.lengthOf(session.selection.edges, 1);
            assert.lengthOf(session.selection.nodes, 0);
        });
        const rows = await menuRows();
        assert.isTrue(lists(rows, "Select endpoints"), rows.join(" | "));
        assert.isFalse(lists(rows, "Neighborhood"), rows.join(" | "));
    });

    it("lists the selected node's commands on Shift+F10", async () => {
        const { session, element } = await openWithGraph();
        await userEvent.click(element, { position: at(element, "a") });
        await waitFor(() => {
            assert.deepEqual([...session.selection.nodes], ["a"]);
        });

        await userEvent.keyboard("{Shift>}{F10}{/Shift}");
        const rows = await menuRows();
        assert.isTrue(lists(rows, "Neighborhood"), rows.join(" | "));
        // The key's own contextmenu event does not reopen the menu for what is under the pointer.
        assert.deepEqual([...session.selection.nodes], ["a"]);
    });

    it("lists the selected edge's commands on Shift+F10", async () => {
        const { session, element } = await openWithGraph();
        await userEvent.click(element, { position: edgeAt(element) });
        await waitFor(() => {
            assert.lengthOf(session.selection.edges, 1);
            assert.lengthOf(session.selection.nodes, 0);
        });

        await userEvent.keyboard("{Shift>}{F10}{/Shift}");
        const rows = await menuRows();
        assert.isTrue(lists(rows, "Select endpoints"), rows.join(" | "));
    });

    it("lists the empty canvas's commands on Shift+F10 with nothing selected", async () => {
        const { session, element } = await openWithGraph();
        // A click on empty canvas gives the canvas focus and selects nothing.
        await userEvent.click(element, { position: { x: 20, y: 20 } });
        assert.lengthOf(session.selection.nodes, 0);
        assert.lengthOf(session.selection.edges, 0);

        await userEvent.keyboard("{Shift>}{F10}{/Shift}");
        const rows = await menuRows();
        assert.isTrue(lists(rows, "Select all"), rows.join(" | "));
        assert.isFalse(lists(rows, "Neighborhood"), rows.join(" | "));
    });
});
