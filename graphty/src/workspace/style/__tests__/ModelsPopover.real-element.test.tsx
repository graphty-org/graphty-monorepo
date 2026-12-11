/**
 * Models in the Style tab's Shape field (issue #3396), on the
 * real graphty-element, by real input: the Shape list's Model... opens the Models pop-over; a
 * sample, or a .glb chosen in the Load custom model dialog its Add custom model... opens, becomes the
 * field's value and a picture tile; a built-in shape takes the model off in one undo step; the
 * Shape's settings write the model's channels; the minus removes the model. Every assertion
 * reads what the element reports: its layers, its assets and its model states.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { afterEach, assert, describe, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { screen, waitFor, within } from "../../../test/test-utils";
import {
    addModel,
    choose,
    openCustom,
    openModels,
    openShapes,
    previewOf,
    reaches,
    shapeField,
    written,
} from "./modelHarness";
import { quadGlb } from "./quadGlb";
import { closeSettings, openGroup } from "./v2Harness";

/**
 * Waits until focus is on a tile of the pop-over, by its name.
 * @param name - the tile's name.
 */
async function focusOn(name: string): Promise<void> {
    await waitFor(() => {
        assert.equal(document.activeElement?.getAttribute("aria-label"), name);
    });
}

/**
 * Picks a built-in shape from the Shape list's Basic section, as a reader does: the list opens on the shapes in use.
 * @param tab - the Style tab.
 * @param name - the shape's option name.
 */
async function pickBasic(tab: HTMLElement, name: string | RegExp): Promise<void> {
    // The list stays open beside the Models gallery it opened (design "Input rules", "Nesting").
    if (screen.queryByRole("combobox", { name: "Node shape section" }) === null) {
        await userEvent.click(shapeField(tab));
    }
    await userEvent.click(page.getByRole("combobox", { name: "Node shape section", exact: true }));
    await userEvent.click(page.getByRole("option", { name: "Basic", exact: true }));
    const values = await screen.findByRole("group", { name: "Node shape values" });
    await userEvent.click(page.elementLocator(values).getByRole("option", { name, exact: typeof name === "string" }));
}

/**
 * Asserts the browser's hit test finds the tile itself at its picture's middle and its name's.
 * @param tile - the tile.
 */
function assertTakesThePress(tile: HTMLElement): void {
    for (const part of tile.children) {
        const { left, top, width, height } = part.getBoundingClientRect();
        assert.strictEqual(document.elementFromPoint(left + width / 2, top + height / 2), tile, part.tagName);
    }
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe("models in the Shape field, on the real element", () => {
    it("picks Box by the keyboard, draws a chosen .glb, takes a shape back in one undo step, and sets Up", async () => {
        const { session, tab } = await openShapes();

        // Focus starts on the first sample; Enter takes it.
        await openModels(tab);
        await focusOn("Box");
        await userEvent.keyboard("{Enter}");
        await waitFor(() => {
            assert.equal(written(session, "node.model"), "asset:sample/box");
        });
        assert.isNotNull(await within(tab).findByRole("button", { name: "Node shape, Box" }));
        assert.isNull(screen.queryByRole("dialog", { name: "Models" }), "picking closes the pop-over");
        await reaches(session, "asset:sample/box");

        // Add custom model...: a .glb from the dialog's file chooser, drawn on the layer's nodes.
        const dialog = await openCustom(tab);
        await choose(dialog, "Choose file", [new File([quadGlb()], "quad.glb", { type: "model/gltf-binary" })]);
        await previewOf(dialog, "quad");
        await addModel(dialog);
        await waitFor(() => {
            assert.match(String(written(session, "node.model")), /^asset:/);
            assert.notEqual(written(session, "node.model"), "asset:sample/box");
        });
        const quad = String(written(session, "node.model"));
        await reaches(session, quad);
        assert.isNotNull(await within(tab).findByRole("button", { name: "Node shape, quad" }));

        // The Models pop-over marks quad, in this project, as the one in force, drawn as its picture.
        const models = await openModels(tab);
        const own = within(models).getByRole("group", { name: "In this project" });
        const tile = within(own).getByRole("button", { name: "quad" });
        assert.equal(tile.getAttribute("aria-pressed"), "true");
        // A press lands on the tile itself, never on its picture: the picture swaps its stand-in for
        // the image when it is drawn, and a swap between the press and the release lost the click,
        // so the pick never happened (#8609).
        assertTakesThePress(tile);
        await waitFor(() => {
            assert.match(tile.querySelector("img")?.src ?? "", /^data:image\/png;base64,/);
        });
        assertTakesThePress(tile);
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "Models" }));
        });

        // The Shape's settings, Orient: Up set to Z writes node.modelSourceUp.
        await userEvent.click(page.elementLocator(tab).getByRole("button", { name: /^Node shape settings/ }));
        const pop = await waitFor(() => {
            const found = document.querySelector<HTMLElement>("[data-thing-popover]");
            assert.isNotNull(found, "the Shape's settings");
            return found;
        });
        const orient = await openGroup(pop, "Orient");
        await userEvent.click(page.elementLocator(orient).getByRole("combobox", { name: /^Node model up axis/ }));
        await userEvent.click(page.getByRole("option", { name: "Z", exact: true }));
        await waitFor(() => {
            assert.equal(written(session, "node.modelSourceUp"), "z");
        });
        await closeSettings();

        // A built-in shape: the model and its settings go, in one undo step.
        await pickBasic(tab, /^Sphere/);
        await waitFor(() => {
            assert.isUndefined(written(session, "node.model"));
            assert.equal(written(session, "node.shape"), "sphere");
        });
        assert.isUndefined(written(session, "node.modelSourceUp"), "its settings go with it");
        await session.undo();
        await waitFor(() => {
            assert.equal(written(session, "node.model"), quad);
            assert.equal(written(session, "node.modelSourceUp"), "z");
        });
    });

    it("walks the samples as one Tab stop with the arrows, stopping at the edges", async () => {
        const { tab } = await openShapes();
        const models = await openModels(tab);
        await focusOn("Box");
        const samples = within(models).getByRole("group", { name: "Samples" });
        const tiles = within(samples).getAllByRole("button");
        assert.isAbove(tiles.length, 1);
        await userEvent.keyboard("{ArrowLeft}");
        assert.equal(document.activeElement, tiles[0], "the first tile is an edge");
        await userEvent.keyboard("{ArrowRight}");
        assert.equal(document.activeElement, tiles[1]);
        await userEvent.keyboard("{End}{ArrowRight}");
        assert.equal(document.activeElement, tiles.at(-1), "the last tile is an edge");
        // One Tab leaves the grid, for Add custom model....
        await userEvent.tab();
        assert.isFalse(samples.contains(document.activeElement));
        // An icon button, named by its tooltip (layout rule 10).
        assert.equal(document.activeElement?.getAttribute("aria-label"), "Add custom model...");
    });

    it("removes the model with the Shape line's minus, and says so", async () => {
        const { session, tab, store } = await openShapes();
        await openModels(tab);
        await focusOn("Box");
        await userEvent.keyboard("{Enter}");
        await waitFor(() => {
            assert.equal(written(session, "node.model"), "asset:sample/box");
        });
        await userEvent.click(page.elementLocator(tab).getByRole("button", { name: "Remove node shape", exact: true }));
        await waitFor(() => {
            assert.isUndefined(written(session, "node.model"));
            assert.equal(store.get().announcement, "Node shape removed");
        });
        assert.isUndefined(written(session, "node.shape"), "the shape kept under the model goes with it");
    });

    it("opens the Load custom model dialog in its place from Add custom model...", async () => {
        const { tab } = await openShapes();
        const models = await openModels(tab);
        await userEvent.click(
            page.elementLocator(models).getByRole("button", { name: "Add custom model...", exact: true }),
        );
        assert.isNotNull(await screen.findByRole("dialog", { name: "Load custom model" }));
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "Models" }), "the pop-over closed");
        });
    });

    it("edits a project model's Name in the dialog its pencil opens, and removes it from the project with its x", async () => {
        const { session, tab, store } = await openShapes();
        const dialog = await openCustom(tab);
        await choose(dialog, "Choose file", [new File([quadGlb()], "quad.glb", { type: "model/gltf-binary" })]);
        await previewOf(dialog, "quad");
        await addModel(dialog);
        await waitFor(() => {
            assert.match(String(written(session, "node.model")), /^asset:/);
        });
        const id = String(written(session, "node.model"));
        const projectModels = (): string[] =>
            session.assets
                .list()
                .filter((r) => r.kind === "model" && r.state === "accepted")
                .map((r) => r.id);
        assert.deepEqual(projectModels(), [id]);

        // While a layer draws it, its x removes nothing: the layer would name a model the project lost.
        let models = await openModels(tab);
        let own = within(models).getByRole("group", { name: "In this project" });
        assert.equal(
            within(own).getByRole("button", { name: "Remove quad from project" }).getAttribute("aria-disabled"),
            "true",
        );
        assert.deepEqual(projectModels(), [id]);
        assert.equal(written(session, "node.model"), id);

        // The pencil opens the dialog on the model; a new Name is saved on it, and the layer keeps it.
        await userEvent.click(page.elementLocator(own).getByRole("button", { name: "Edit quad" }));
        const editor = await screen.findByRole("dialog", { name: "Edit quad" });
        const nameField = await within(editor).findByRole<HTMLInputElement>("textbox", { name: "Name" });
        assert.equal(nameField.value, "quad");
        const nameBox = page.elementLocator(editor).getByRole("textbox", { name: "Name" });
        await userEvent.clear(nameBox);
        await userEvent.type(nameBox, "plane");
        await userEvent.click(page.elementLocator(editor).getByRole("button", { name: "Save model", exact: true }));
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: /^Edit / }));
            assert.equal(session.assets.find(id)?.plainName, "plane");
        });
        assert.equal(store.get().notice?.message, "plane saved");
        assert.deepEqual(projectModels(), [id], "editing adds no second model");
        assert.equal(written(session, "node.model"), id);

        // Off the layer (a built-in shape in its place), its x removes it from the project.
        await pickBasic(tab, "Sphere");
        await waitFor(() => {
            assert.isUndefined(written(session, "node.model"));
        });
        models = await openModels(tab);
        own = within(models).getByRole("group", { name: "In this project" });
        assert.isNotNull(within(own).getByRole("button", { name: "plane" }));
        await userEvent.click(page.elementLocator(own).getByRole("button", { name: "Remove plane from project" }));
        await waitFor(() => {
            assert.deepEqual(projectModels(), []);
            assert.isNull(within(models).queryByRole("group", { name: "In this project" }));
            assert.equal(store.get().announcement, "plane removed from project");
        });
    });

    it("a layer naming only a model: a built-in shape picked replaces it on that layer, and the minus removes it", async () => {
        const { session, tab, store } = await openShapes([], { "node.model": "asset:sample/box" });
        await within(tab).findByRole("combobox", { name: "Node shape, Box" });

        await userEvent.click(shapeField(tab));
        await userEvent.click(page.getByRole("option", { name: /^Sphere/ }));
        await waitFor(() => {
            assert.equal(store.get().announcement, "Node shape now Sphere");
        });
        assert.isUndefined(written(session, "node.model"), "the model is off");
        assert.equal(written(session, "node.shape"), "sphere", "the shape goes to the layer that named the model");

        await session.undo();
        await within(tab).findByRole("combobox", { name: "Node shape, Box" });
        await userEvent.click(page.elementLocator(tab).getByRole("button", { name: "Remove node shape", exact: true }));
        await waitFor(() => {
            assert.equal(store.get().announcement, "Node shape removed");
        });
        assert.isUndefined(written(session, "node.model"));
        assert.isUndefined(written(session, "node.shape"));
    });

    it("a built-in shape picked with no model is written as the line's own value", async () => {
        const { session, tab } = await openShapes();

        await userEvent.click(shapeField(tab));
        await userEvent.click(page.getByRole("option", { name: /^Sphere/ }));
        await waitFor(() => {
            assert.equal(written(session, "node.shape"), "sphere");
        });
        assert.isUndefined(written(session, "node.model"));
    });
});
