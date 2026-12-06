/**
 * Models in the Style tab's Shape field (issue #3396), on the
 * real graphty-element, by real input: the Shape list's Model... opens the Models pop-over; a
 * sample, or a .glb chosen in the Load custom model dialog its Add custom model... opens, becomes the
 * field's value and a picture tile; a built-in shape takes the model off in one undo step; Model
 * settings writes the model's channels, and its Pose holds a clip at a moment; the minus removes the model. Every assertion
 * reads what the element reports: its layers, its assets and its model states.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { afterEach, assert, describe, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withoutFeatures } from "../../../test/features";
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
import { switchView } from "./v2Harness";

// These tests drive the Style panel the app shows with file styles off; the panel by part of the
// drawing, which replaces the node tab with them on, is tested in PartsPanel.real-element.test.tsx.
withoutFeatures(["file-styles"]);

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
        assert.isNotNull(await within(tab).findByRole("combobox", { name: "Node shape, Box" }));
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
        assert.isNotNull(await within(tab).findByRole("combobox", { name: "Node shape, quad" }));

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

        // Model settings: Up set to Z writes node.modelSourceUp.
        await userEvent.click(page.elementLocator(tab).getByRole("button", { name: "Model settings", exact: true }));
        const panel = await screen.findByRole("dialog", { name: "Model settings" });
        await userEvent.click(page.elementLocator(panel).getByRole("combobox", { name: /^Up, / }));
        await userEvent.click(page.getByRole("option", { name: "Z", exact: true }));
        await waitFor(() => {
            assert.equal(written(session, "node.modelSourceUp"), "z");
        });
        await userEvent.keyboard("{Escape}");

        // A built-in shape: the model and its settings go, in one undo step.
        await userEvent.click(shapeField(tab));
        await userEvent.click(page.getByRole("option", { name: "Sphere", exact: true }));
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

    it("shows the model's own clip in Model settings, and a Pose holding it at the moment chosen", async () => {
        const { session, tab } = await openShapes();
        const dialog = await openCustom(tab);
        await choose(dialog, "Choose file", ["../babylonjs-models/test/fixtures/variants/gltf-animated/cube.glb"]);
        await previewOf(dialog, "cube");
        await addModel(dialog);
        await waitFor(() => {
            assert.match(String(written(session, "node.model")), /^asset:/);
        });
        await userEvent.click(page.elementLocator(tab).getByRole("button", { name: "Model settings", exact: true }));
        const panel = await screen.findByRole("dialog", { name: "Model settings" });
        // The dialog kept the first clip as the model's own: an unset row shows it as its default.
        const group = within(panel).getByRole("group", { name: "Animation" });
        const animation = within(group).getByRole("combobox", { name: /^Clip, default spin, / });
        assert.match(animation.getAttribute("placeholder") ?? "", /^spin, /, "the model's clip as the placeholder");
        assert.isUndefined(written(session, "node.modelAnimation"), "the layer sets none");
        // The model's clip plays: Playing is on, with Speed, and no Pose.
        const playing = within(group).getByRole("switch", { name: "Playing" });
        assert.isTrue((playing as HTMLInputElement).checked);
        assert.isNull(within(group).queryByRole("slider", { name: "Pose" }));
        await userEvent.click(page.elementLocator(group).getByRole("switch", { name: "Playing", exact: true }));
        // The settings redraw after the frame that shows the switch off (`afterFrame`): pick a clip
        // once the switch shows it.
        await waitFor(() => {
            assert.equal(written(session, "node.modelAnimation"), "", "off draws the model Still, with no clip");
            assert.isFalse(within(panel).getByRole<HTMLInputElement>("switch", { name: "Playing" }).checked);
        });
        assert.isNull(within(panel).queryByRole("slider", { name: "Pose" }), "a pose waits for a clip");
        await userEvent.click(page.elementLocator(panel).getByRole("combobox", { name: /^Clip, / }));
        await userEvent.click(page.getByRole("option", { name: /^spin, / }));
        const pose = await within(panel).findByRole("slider", { name: "Pose" });
        pose.focus();
        await userEvent.keyboard("{End}");
        await waitFor(() => {
            assert.equal(written(session, "node.modelAnimationOffset"), 1, "the end of the one-second clip");
            assert.equal(written(session, "node.modelAnimationSpeed"), 0, "held there");
        });
        assert.equal(written(session, "node.modelAnimation"), "spin");
        // Back on, the speed 0 and the start the switch and Pose wrote both go, and the clip plays.
        await userEvent.click(page.elementLocator(panel).getByRole("switch", { name: "Playing", exact: true }));
        await waitFor(() => {
            assert.isUndefined(written(session, "node.modelAnimationSpeed"), "the speed 0 is gone");
            assert.isUndefined(written(session, "node.modelAnimationOffset"), "the start is gone");
        });
        assert.equal(written(session, "node.modelAnimation"), "spin", "the clip stays");
        // The layers read back new at once, but the panel redraws on the element's style:changed,
        // which comes only after the repaint: wait for the switch the reader sees (#10663).
        await waitFor(() => {
            assert.isTrue(within(panel).getByRole<HTMLInputElement>("switch", { name: "Playing" }).checked);
            assert.isNull(within(panel).queryByRole("slider", { name: "Pose" }));
        });
        // The layer's Model settings closes by the same name as the dialog's.
        await userEvent.click(page.getByRole("button", { name: "Close model settings", exact: true }));
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "Model settings" }));
        });
    });

    it("shows a model added still at its held pose in the layer's Pose slider", async () => {
        const { session, tab } = await openShapes();
        const dialog = await openCustom(tab);
        await choose(dialog, "Choose file", ["../babylonjs-models/test/fixtures/variants/gltf-animated/cube.glb"]);
        await previewOf(dialog, "cube");
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Model settings", exact: true }));
        const settings = await screen.findByRole("dialog", { name: "Model settings" });
        await userEvent.click(page.elementLocator(settings).getByRole("switch", { name: "Playing", exact: true }));
        await userEvent.click(page.elementLocator(settings).getByRole("combobox", { name: /^Clip, / }));
        await userEvent.click(page.getByRole("option", { name: /^spin, / }));
        const held = await within(settings).findByRole("slider", { name: "Pose" });
        held.focus();
        await userEvent.keyboard("{End}");
        await waitFor(() => {
            assert.equal(held.getAttribute("aria-valuenow"), "1");
        });
        await userEvent.click(page.getByRole("button", { name: "Close model settings", exact: true }));
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "Model settings" }));
        });
        await addModel(dialog);
        await waitFor(() => {
            assert.match(String(written(session, "node.model")), /^asset:/);
        });
        await userEvent.click(page.elementLocator(tab).getByRole("button", { name: "Model settings", exact: true }));
        const panel = await screen.findByRole("dialog", { name: "Model settings" });
        assert.isUndefined(written(session, "node.modelAnimationOffset"), "the layer sets none");
        const pose = await within(panel).findByRole("slider", { name: "Pose" });
        assert.equal(pose.getAttribute("aria-valuenow"), "1", "the model's own pose");
        assert.equal(pose.getAttribute("aria-valuetext"), "1.00 s");
        // Playing on starts the clip from 0 s, as the dialog's switch does, not from the held pose.
        await userEvent.click(page.elementLocator(panel).getByRole("switch", { name: "Playing", exact: true }));
        await waitFor(() => {
            assert.equal(written(session, "node.modelAnimationSpeed"), 1, "plays over the model's speed 0");
            assert.equal(written(session, "node.modelAnimationOffset"), 0, "from the start, not the pose");
        });
        await waitFor(() => {
            // The Start line's caption names its group too (a line's name above it): read its field.
            const start = within(panel)
                .getAllByLabelText(/^Start$/)
                .find((each): each is HTMLInputElement => each instanceof HTMLInputElement);
            assert.equal(start?.value, "0", "Start reads 0");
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

    it("hides Model settings' Light row in 2D, which graphty-element draws only in 3D", async () => {
        const { session, tab } = await openShapes();
        await openModels(tab);
        await focusOn("Box");
        await userEvent.keyboard("{Enter}");
        await waitFor(() => {
            assert.equal(written(session, "node.model"), "asset:sample/box");
        });
        const open = async (): Promise<HTMLElement> => {
            await userEvent.click(
                page.elementLocator(tab).getByRole("button", { name: "Model settings", exact: true }),
            );
            return screen.findByRole("dialog", { name: "Model settings" });
        };
        const close = async (): Promise<void> => {
            await userEvent.click(page.getByRole("button", { name: "Close model settings", exact: true }));
            await waitFor(() => {
                assert.isNull(screen.queryByRole("dialog", { name: "Model settings" }));
            });
        };
        assert.isNotNull((await open()).querySelector('[data-line="node.unlit"]'), "Light in 3D");
        await close();
        await switchView("2D");
        const flat = await open();
        assert.isNull(flat.querySelector('[data-line="node.unlit"]'), "no Light in 2D");
        assert.isNotNull(flat.querySelector('[data-line="node.wireframe"]'), "Wireframe draws in both views");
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
        await userEvent.click(shapeField(tab));
        await userEvent.click(page.getByRole("option", { name: "Sphere", exact: true }));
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
});
