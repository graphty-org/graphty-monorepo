/**
 * A model on several layers edited together (a folder selected), on the REAL graphty-element with
 * real clicks: a built-in shape picked over the model takes the model off every layer,
 * and the Shape line's minus takes the model and its settings off every layer.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { shapeField } from "./modelHarness";

/** What a scene holds: the session, the store, the Style tab and the folder's two layers. */
interface Scene {
    readonly session: GraphSession;
    readonly store: WorkspaceStore;
    readonly tab: HTMLElement;
    readonly layers: readonly string[];
}

const BOX = "asset:sample/box";

/**
 * Two nodes and a folder "Pair" of two node layers, each drawing Box with Up set to Z (the second
 * also keeping a cylinder under it), the folder selected and its Style tab open.
 * @returns The scene.
 */
async function openScene(): Promise<Scene> {
    await page.viewport(1440, 900);
    const store = createWorkspaceStore({ project: { name: "Models", id: 1 } });
    render(<Workspace store={store} />);
    const session = await waitFor(() => {
        const found = document.querySelector("graphty-element")?.session;
        assert.isDefined(found);
        return found;
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    await session.layout.set("fixed");
    await session.data.addNodes([
        { id: "1", position: { x: -2, y: 0, z: 0 } },
        { id: "2", position: { x: 2, y: 0, z: 0 } },
    ]);
    const folder = await session.styles.addFolder("Pair");
    const layers: string[] = [];
    for (const [at, id] of ["1", "2"].entries()) {
        const layer = await session.styles.add({
            name: `Pair ${id}`,
            target: "node",
            selector: { match: "ids", nodes: [id] },
            set: { "node.model": BOX, "node.modelSourceUp": "z", ...(at === 1 ? { "node.shape": "cylinder" } : {}) },
        });
        await session.styles.moveRow(layer.id, { parent: folder.id });
        layers.push(layer.id);
    }
    await session.styles.settled();
    const tree = await screen.findByRole("tree", { name: "Style layers" });
    await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: /^Pair, / }));
    const tab = await screen.findByTestId("style-tab");
    await within(tab).findByRole("combobox", { name: "Node shape, Box" });
    return { session, store, tab, layers };
}

/**
 * What a layer sets for a channel.
 * @param session - The session.
 * @param id - The layer.
 * @param channel - The channel.
 * @returns The value.
 */
function setOn(session: GraphSession, id: string, channel: string): unknown {
    return (session.styles.get(id)?.set as Record<string, unknown> | undefined)?.[channel];
}

describe("a model on several layers", () => {
    it("a built-in shape picked over the model takes the model off both layers, the shape to the layer that sets one", async () => {
        const { session, store, tab, layers } = await openScene();

        await userEvent.click(shapeField(tab));
        await userEvent.click(page.getByRole("option", { name: /^Sphere/ }));
        // Said once every write has settled.
        await waitFor(() => {
            assert.equal(store.get().announcement, "Node shape now Sphere");
        });
        await session.styles.settled();
        for (const id of layers) {
            assert.isUndefined(setOn(session, id, "node.model"), "the model is off");
            assert.isUndefined(setOn(session, id, "node.modelSourceUp"), "its settings go with it");
        }
        // The shape goes where several rows' writes go: to the rows that already set one.
        assert.isUndefined(setOn(session, layers[0], "node.shape"), "the layer that set no shape is left");
        assert.equal(setOn(session, layers[1], "node.shape"), "sphere");
    });

    it("Back to shapes in the Models pop-over opens the Shape list again in its place", async () => {
        const { tab } = await openScene();

        await userEvent.click(shapeField(tab));
        await userEvent.click(page.getByRole("option", { name: "Model...", exact: true }));
        const models = await screen.findByRole("dialog", { name: "Models" });
        await userEvent.click(page.elementLocator(models).getByRole("button", { name: "Back to shapes", exact: true }));
        const list = await screen.findByRole("listbox");
        assert.isNotNull(within(list).queryByRole("option", { name: "Model..." }), "the Shape list is open");
        assert.isNull(screen.queryByRole("dialog", { name: "Models" }), "the pop-over is gone");
    });

    it("the Shape line's minus takes the model, its settings and the kept shape off both layers", async () => {
        const { session, store, tab, layers } = await openScene();

        await userEvent.click(
            page.elementLocator(tab).getByRole("button", { name: "Remove node shape from every layer", exact: true }),
        );
        // Said once every write has settled.
        await waitFor(() => {
            assert.equal(store.get().announcement, "Node shape removed");
        });
        await session.styles.settled();
        for (const id of layers) {
            assert.isUndefined(setOn(session, id, "node.model"), "the model is off");
            assert.isUndefined(setOn(session, id, "node.modelSourceUp"), "its settings go with it");
            assert.isUndefined(setOn(session, id, "node.shape"), "a shape kept under it goes too");
        }
    });
});
