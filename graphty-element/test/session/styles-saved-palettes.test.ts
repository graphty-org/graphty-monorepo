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

        const saved = await session.styles.savePalette({ name: "Sunset", colors: ["red", "#00f", "rgb(0, 128, 0)"] });

        assert.deepEqual(saved, {
            id: "palette-1",
            name: "Sunset",
            kind: "sequential",
            colors: ["#ff0000", "#0000ff", "#008000"],
        });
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
            const error = await session.styles.savePalette({ name, colors }).then(
                () => null,
                (caught: unknown) => caught,
            );
            assert.isTrue(isGraphtyError(error) && error.code === "E_BAD_COMMAND", `${name} is refused`);
        }
        assert.deepEqual(session.styles.savedPalettes(), []);
    });

    it("removes a saved palette, and refuses an id the project does not hold", async () => {
        const session = await withNodes();
        const first = await session.styles.savePalette({ name: "First", colors: ["#000000", "#ffffff"] });
        const second = await session.styles.savePalette({ name: "Second", colors: ["#ff0000", "#00ff00"] });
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
        await source.styles.savePalette({ name: "Sunset", colors: ["#ff0000", "#0000ff"] });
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
        await source.styles.savePalette({ name: "Sunset", colors: ["#ff0000", "#0000ff"] });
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
                { id: "a", name: "Good", kind: "sequential", colors: ["#000000", "#ffffff"] },
                { id: "b", name: "Bad", kind: "sequential", colors: ["#000000"] },
            ],
        });
        assert.deepEqual(
            session.styles.savedPalettes().map((palette) => palette.name),
            ["Good"],
        );
    });

    it("travels in a style file, and applying it twice adds each palette once", async () => {
        const source = await withNodes();
        await source.styles.savePalette({ name: "Sunset", colors: ["#ff0000", "#0000ff"] });
        const file = source.styles.toFile();
        assert.deepEqual(
            file.savedPalettes?.map((palette) => palette.name),
            ["Sunset"],
        );

        const target = await withNodes();
        await target.styles.savePalette({ name: "Mine", colors: ["#000000", "#ffffff"] });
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
        await session.styles.savePalette({ name: "Sunset", colors: ["#ff0000", "#0000ff"] });
        await session.project.open(text, { discard: true });

        assert.deepEqual(session.styles.savedPalettes(), []);
    });

    it("is listed in the catalog, painted by a binding that names it, and undone with it", async () => {
        const session = await withNodes();
        const saved = await session.styles.savePalette({
            name: "Two",
            kind: "categorical",
            colors: ["#112233", "#445566"],
        });
        const listed = session.catalog.palettes().find((palette) => palette.id === saved.id);
        assert.deepInclude(listed, {
            plainName: "Two",
            kind: "categorical",
            colors: ["#112233", "#445566"],
            capacity: 2,
        });

        await session.styles.add({
            name: "By id",
            target: "node",
            selector: { match: "everything" },
            encode: { "node.color": { by: "data.id", scale: "ordinal", palette: saved.id } },
        });
        await session.styles.settled();
        const painted = ["a", "b"].map(
            (id) =>
                (session.styles.explain({ node: id }).merged as Record<string, { hex?: string } | undefined>)[
                    "node.color"
                ]?.hex,
        );
        assert.sameMembers(painted, ["#112233", "#445566"]);

        await session.undo();
        await session.undo();
        assert.isUndefined(session.catalog.palettes().find((palette) => palette.id === saved.id));
    });

    it("samples a gradient whose stops were moved, so the evenly spread ramp paints the same gradient", async () => {
        const session = await withNodes();
        const moved = await session.styles.savePalette({
            name: "Moved",
            colors: ["#000000", "#ff0000", "#ffffff"],
            positions: [0, 0.75, 1],
        });
        assert.deepEqual(moved.colors, ["#000000", "#550000", "#aa0000", "#ff0000", "#ffffff"]);

        const even = await session.styles.savePalette({
            name: "Even",
            colors: ["#ffffff", "#000000", "#ff0000"],
            positions: [1, 0, 0.5],
        });
        assert.deepEqual(even.colors, ["#000000", "#ff0000", "#ffffff"], "sorted by position, kept as given");

        const groups = await session.styles.savePalette({
            name: "Groups",
            kind: "categorical",
            colors: ["#000000", "#ff0000", "#ffffff"],
            positions: [0, 0.9, 0.95],
        });
        assert.deepEqual(groups.colors, ["#000000", "#ff0000", "#ffffff"], "a categorical palette reads only order");

        const error = await session.styles
            .savePalette({ name: "Bad", colors: ["#000000", "#ffffff"], positions: [0, 2] })
            .then(
                () => null,
                (caught: unknown) => caught,
            );
        assert.isTrue(isGraphtyError(error) && error.code === "E_BAD_COMMAND");
    });

    it("refuses to remove a palette a layer paints with", async () => {
        const session = await withNodes();
        const saved = await session.styles.savePalette({ name: "Used", colors: ["#000000", "#ffffff"] });
        await session.styles.add({
            name: "Uses it",
            target: "node",
            selector: { match: "everything" },
            encode: { "node.color": { by: "data.score", palette: saved.id } },
        });
        const error = await session.styles.removeSavedPalette(saved.id).then(
            () => null,
            (caught: unknown) => caught,
        );
        assert.isTrue(isGraphtyError(error) && error.code === "E_BAD_COMMAND");
        assert.deepEqual(session.styles.savedPalettes(), [saved]);
    });

    it("renames a style file's binding when its palette's id is taken here", async () => {
        const source = await withNodes();
        const sunset = await source.styles.savePalette({ name: "Sunset", colors: ["#ff0000", "#0000ff"] });
        await source.styles.add({
            name: "Sunset look",
            target: "node",
            selector: { match: "everything" },
            encode: { "node.color": { by: "data.score", palette: sunset.id } },
        });
        const file = source.styles.toFile();

        const target = await withNodes();
        const mine = await target.styles.savePalette({ name: "Mine", colors: ["#000000", "#ffffff"] });
        assert.equal(mine.id, sunset.id, "both projects minted the same id");
        await target.styles.applyTemplate(file);

        const taken = target.styles.savedPalettes().find((palette) => palette.name === "Sunset");
        assert.isDefined(taken);
        assert.notEqual(taken?.id, mine.id);
        const look = target.styles.list().find((layer) => layer.name === "Sunset look");
        const binding = look?.encode?.["node.color"];
        assert.equal(binding !== undefined && "by" in binding ? binding.palette : undefined, taken?.id);
    });

    it("keeps a binding that names it through a version 2 project", async () => {
        const source = await withNodes();
        const saved = await source.styles.savePalette({ name: "Sunset", colors: ["#ff0000", "#0000ff"] });
        await source.styles.add({
            name: "Sunset look",
            target: "node",
            selector: { match: "everything" },
            encode: { "node.color": { by: "data.score", palette: saved.id } },
        });
        await source.styles.settled();
        const before = (source.styles.explain({ node: "b" }).merged as Record<string, unknown>)["node.color"];
        const { text } = await source.project.save({ format: 2 });

        const target = createGraphSession();
        await target.project.open(text);
        await target.styles.settled();
        assert.deepEqual(
            target.styles.savedPalettes().map(({ id, kind }) => ({ id, kind })),
            [{ id: saved.id, kind: "sequential" }],
        );
        assert.deepEqual(
            (target.styles.explain({ node: "b" }).merged as Record<string, unknown>)["node.color"],
            before,
        );
    });
});
