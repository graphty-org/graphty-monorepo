/**
 * The Style package's commands on the REAL graphty-element, the cases no other test reaches: New
 * layer from selection on a selection that already has its layer opens that layer and makes no
 * other; on edges alone it makes an edge layer; and the main menu's Add custom model... opens the
 * Load custom model dialog.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession, Layer } from "@graphty/graphty-element/session";
import { assert, beforeAll, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { render, screen, waitFor } from "../../../test/test-utils";
import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

/** Three people on a line, joined a-b and b-c, spread out so each node and edge is easy to click. */
const NODES = [
    { id: "a", name: "Ann", age: 31 },
    { id: "b", name: "Bob", age: 12 },
    { id: "c", name: "Cy", age: 40 },
].map((node, i) => ({ ...node, position: { x: (i - 1) * 8, y: 0, z: 0 } }));
const EDGES = [
    { source: "a", target: "b" },
    { source: "b", target: "c" },
];

type Element = HTMLElementTagNameMap["graphty-element"];

/** The workspace with a project open, the element's session, its element and the store. */
interface Opened {
    readonly session: GraphSession;
    readonly element: Element;
    readonly store: WorkspaceStore;
}

/**
 * Renders the workspace with a project open and loads the graph where the data puts it.
 * @returns the session, the element and the store.
 */
async function openWithGraph(): Promise<Opened> {
    const store = createWorkspaceStore({ project: { name: "People", id: 1 }, inspected: { kind: "everything-row" } });
    render(<Workspace store={store} />);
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
    return { session, element, store };
}

/**
 * The reader's own layers, bottom first.
 * @param session - the element's session.
 * @returns the layers.
 */
function readerLayers(session: GraphSession): Layer[] {
    return session.styles.list().filter((l) => l.source.by === "user");
}

/**
 * Picks "New layer from selection" from the inspector's actions menu for the selection.
 */
async function newLayerFromSelection(): Promise<void> {
    await userEvent.click(
        page.getByRole("complementary", { name: "Inspector", exact: true }).getByRole("button", { name: /actions$/ }),
    );
    await userEvent.click(page.getByRole("menuitem", { name: /New layer from selection/ }));
}

describe("the Style commands on the real element", () => {
    beforeAll(async () => {
        await page.viewport(1366, 768);
    });

    it("New layer from selection opens the layer a selection already has, and makes no other", async () => {
        const { session, element, store } = await openWithGraph();
        const before = readerLayers(session).length;
        await userEvent.click(page.getByRole("combobox", { name: "Find", exact: true }));
        await userEvent.keyboard("=age > `30`{Enter}");
        await waitFor(() => {
            assert.sameMembers([...session.selection.nodes], ["a", "c"]);
        });
        await newLayerFromSelection();
        await waitFor(() => {
            assert.lengthOf(readerLayers(session), before + 1);
        });
        const made = readerLayers(session).at(-1);
        assert.isDefined(made);

        // The same selection again, from a right-click on empty canvas: its layer opens, named in the
        // notice, and no second is made.
        await element.waitForStableFrame();
        await userEvent.click(element, { position: { x: 24, y: 24 }, button: "right" });
        await userEvent.click(page.getByRole("menuitem", { name: /New layer from selection/ }));
        assert.isNotEmpty(await screen.findAllByText(`Opened layer ${made.name}`));
        assert.lengthOf(readerLayers(session), before + 1);
        assert.deepEqual(store.get().inspected, { kind: "layer-row", id: made.id, tab: "style" });
    });

    it("New layer from selection on edges alone makes a layer that styles edges", async () => {
        const { session, element } = await openWithGraph();
        await element.waitForStableFrame();
        const a = element.nodeScreenPosition("a");
        const b = element.nodeScreenPosition("b");
        if (a?.visible !== true || b?.visible !== true) {
            throw new Error("nodes a and b are not on screen");
        }
        const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        await userEvent.click(element, { position: middle });
        await waitFor(() => {
            assert.lengthOf(session.selection.nodes, 0);
            assert.lengthOf(session.selection.edges, 1);
        });
        await element.waitForStableFrame();

        const before = readerLayers(session).length;
        await newLayerFromSelection();
        await waitFor(() => {
            assert.deepEqual(
                readerLayers(session)
                    .slice(before)
                    .map((l) => l.target),
                ["edge"],
            );
        });
    });

    it("Add custom model... in the main menu opens the Load custom model dialog", async () => {
        await openWithGraph();
        await userEvent.click(page.getByRole("button", { name: "Main menu", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: /^Add custom model\.\.\./ }));
        assert.isDefined(await screen.findByRole("dialog", { name: "Load custom model" }));
    });
});
