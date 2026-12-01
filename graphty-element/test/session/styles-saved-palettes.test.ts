/**
 * @file Palettes a person saves in a project (`styles.savePalette`): listed, undone and redone as
 * one step, saved with the project and in a style file, added once by a style file applied again,
 * and left behind when another project opens in place.
 */

import { assert, describe, it } from "vitest";

import { isGraphtyError } from "../../src/errors";
import { createGraphSession, type GraphSession } from "../../src/session";

/**
 * A session with two nodes and one layer.
 * @returns The session.
 */
async function withNodes(): Promise<GraphSession> {
    const session = createGraphSession();
    await session.data.addNodes([
        { id: "a", score: 1 },
        { id: "b", score: 2 },
    ]);
    await session.styles.add({
        name: "All",
        target: "node",
        selector: { match: "everything" },
        set: { "node.size": 2 },
    });
    await session.styles.settled();
    return session;
}

describe("styles.savePalette", () => {
    it("saves a palette as one undoable step, its colors as hex", async () => {
        const session = await withNodes();
        const layers = session.styles.list();

        const saved = await session.styles.savePalette("Sunset", ["red", "#00f", "rgb(0, 128, 0)"]);

        assert.deepEqual(saved, { id: "palette-1", name: "Sunset", colors: ["#ff0000", "#0000ff", "#008000"] });
        assert.deepEqual(session.styles.savedPalettes(), [saved]);
        assert.deepEqual(session.styles.list(), layers, "the layers are unchanged");

        await session.undo();
        assert.deepEqual(session.styles.savedPalettes(), []);
        await session.redo();
        assert.deepEqual(session.styles.savedPalettes(), [saved]);
    });

    it("refuses a blank name and fewer than two colors", async () => {
        const session = await withNodes();
        for (const [name, colors] of [
            ["", ["#000000", "#ffffff"]],
            ["One", ["#000000"]],
            ["Bad", ["#000000", "not a color"]],
        ] as const) {
            const error = await session.styles.savePalette(name, colors).then(
                () => null,
                (caught: unknown) => caught,
            );
            assert.isTrue(isGraphtyError(error) && error.code === "E_BAD_COMMAND", `${name} is refused`);
        }
        assert.deepEqual(session.styles.savedPalettes(), []);
    });

    it("removes a saved palette, and refuses an id the project does not hold", async () => {
        const session = await withNodes();
        const first = await session.styles.savePalette("First", ["#000000", "#ffffff"]);
        const second = await session.styles.savePalette("Second", ["#ff0000", "#00ff00"]);
        assert.equal(second.id, "palette-2");

        await session.styles.removeSavedPalette(first.id);
        assert.deepEqual(
            session.styles.savedPalettes().map((palette) => palette.name),
            ["Second"],
        );

        const error = await session.styles.removeSavedPalette("palette-9").then(
            () => null,
            (caught: unknown) => caught,
        );
        assert.isTrue(isGraphtyError(error) && error.code === "E_BAD_COMMAND");
    });

    it("is saved with the project and opens again with it", async () => {
        const source = await withNodes();
        await source.styles.savePalette("Sunset", ["#ff0000", "#0000ff"]);
        const { text } = await source.project.save();

        const target = createGraphSession();
        await target.project.open(text);

        assert.deepEqual(
            target.styles.savedPalettes().map(({ name, colors }) => ({ name, colors })),
            [{ name: "Sunset", colors: ["#ff0000", "#0000ff"] }],
        );
    });

    it("is saved with a version 2 project and opens again with it", async () => {
        const source = await withNodes();
        await source.styles.savePalette("Sunset", ["#ff0000", "#0000ff"]);
        const { text } = await source.project.save({ format: 2 });

        const target = createGraphSession();
        await target.project.open(text);

        assert.deepEqual(
            target.styles.savedPalettes().map(({ name, colors }) => ({ name, colors })),
            [{ name: "Sunset", colors: ["#ff0000", "#0000ff"] }],
        );
    });

    it("leaves out a malformed saved palette, never the document", async () => {
        const session = await withNodes();
        await session.styles.applyTemplate({
            version: 1,
            layers: [],
            savedPalettes: [
                { id: "a", name: "Good", colors: ["#000000", "#ffffff"] },
                { id: "b", name: "Bad", colors: ["#000000"] },
            ],
        });
        assert.deepEqual(
            session.styles.savedPalettes().map((palette) => palette.name),
            ["Good"],
        );
    });

    it("travels in a style file, and applying it twice adds each palette once", async () => {
        const source = await withNodes();
        await source.styles.savePalette("Sunset", ["#ff0000", "#0000ff"]);
        const file = source.styles.toFile();
        assert.deepEqual(
            file.savedPalettes?.map((palette) => palette.name),
            ["Sunset"],
        );

        const target = await withNodes();
        await target.styles.savePalette("Mine", ["#000000", "#ffffff"]);
        await target.styles.applyTemplate(file);
        await target.styles.applyTemplate(file);

        assert.deepEqual(
            target.styles.savedPalettes().map(({ id, name }) => ({ id, name })),
            [
                { id: "palette-1", name: "Mine" },
                { id: "palette-2", name: "Sunset" },
            ],
        );
    });

    it("does not carry into another project opened in place", async () => {
        const plain = await withNodes();
        const { text } = await plain.project.save();

        const session = await withNodes();
        await session.styles.savePalette("Sunset", ["#ff0000", "#0000ff"]);
        await session.project.open(text, { discard: true });

        assert.deepEqual(session.styles.savedPalettes(), []);
    });
});
