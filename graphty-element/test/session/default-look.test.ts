/**
 * @file A new project's default look is an ordinary row, saved and reopened like any other.
 *
 * The owner's rule (2026-11-05): "any layer may be deleted or modified in any way. there are NO
 * SPECIAL LAYER." The look every element starts from is data written once when a project is
 * created (issue #10913): it takes every edit, a save keeps the edit or the deletion, a file
 * written before the look was saved gets it back on open, and the row names no built-in, so a save
 * file needs no exception for it.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession, type GraphSession } from "../../src/session";
import { channelDescriptor } from "../../src/session/styles/channels";

const ON = { features: ["save-files-v2"] };

/**
 * A session holding two nodes and an edge.
 * @returns The session.
 */
async function small(): Promise<GraphSession> {
    const session = createGraphSession(ON);
    await session.data.addNodes([{ id: "a" }, { id: "b" }]);
    await session.data.addEdges([{ source: "a", target: "b" }]);
    return session;
}

/**
 * The color node a is drawn with, as the stack explains it.
 * @param session - The session.
 * @returns The color, or undefined when no layer paints one.
 */
function colorOfA(session: GraphSession): string | undefined {
    const painted = session.styles
        .explain({ node: "a" })
        .contributions.map((each) => each.values["node.color"] as { hex?: string } | undefined)
        .filter((each) => each !== undefined);
    return painted.at(-1)?.hex?.toLowerCase();
}

/**
 * Save a session and open the file in a new one.
 * @param session - The session.
 * @returns The new session.
 */
async function reopened(session: GraphSession): Promise<GraphSession> {
    const { text } = await session.project.save();
    const opened = createGraphSession(ON);
    await opened.project.open(text);
    return opened;
}

describe("a new project's default look", () => {
    it("is one ordinary row of the style tree, unlocked, that paints every element", async () => {
        const session = await small();

        assert.deepEqual(
            session.styles.tree().map((row) => [row.name, row.locked]),
            [["Everything", false]],
        );
        assert.isTrue(session.styles.list().every((layer) => layer.source.by !== "element"));
        assert.isDefined(colorOfA(session));
    });

    it("is not an undo step", async () => {
        const session = createGraphSession(ON);

        assert.deepEqual(await session.undo(), { kind: "nothing" });
        assert.deepEqual(
            session.styles.tree().map((row) => row.name),
            ["Everything"],
        );
    });

    it("writes no fixed word (a shape, a line pattern, an arrowhead): a save names no built-in for it", async () => {
        const session = await small();

        const written = session.styles.list().flatMap((layer) => Object.keys(layer.set ?? {}));
        assert.isAbove(written.length, 0);
        const words = written.filter((channel) => channelDescriptor(channel)?.accepts === "enum");
        assert.deepEqual(words, []);
    });

    it("can be deleted, and stays deleted through a save and an open", async () => {
        const session = await small();
        await session.styles.deleteRow(session.styles.tree()[0].id);
        assert.deepEqual(session.styles.list(), []);

        const opened = await reopened(session);

        assert.deepEqual(opened.styles.tree(), [], "nothing brings it back");
    });

    it("can be edited, and keeps the edit through a save and an open", async () => {
        const session = await small();
        await session.styles.writeRow(session.styles.tree()[0].id, { set: { "node.color": "#123456" } });

        const opened = await reopened(session);

        assert.deepEqual(
            opened.styles.tree().map((row) => row.name),
            ["Everything"],
        );
        assert.strictEqual(colorOfA(opened), "#123456");
    });

    it("comes back, at the bottom, for a file saved before it was a saved row", async () => {
        const session = await small();
        await session.styles.deleteRow(session.styles.tree()[0].id);
        await session.styles.add({
            name: "Mine",
            target: "node",
            selector: { match: "ids", nodes: ["a"] },
            set: { "node.size": 3 },
        });
        const { text } = await session.project.save();
        // As an older build wrote it: no mark that the layers hold the whole look.
        const older = text.replaceAll('"defaultLookInLayers":true,', "").replaceAll(',"defaultLookInLayers":true', "");
        assert.notInclude(older, "defaultLookInLayers");

        const opened = createGraphSession(ON);
        await opened.project.open(older);

        assert.deepEqual(
            opened.styles.tree().map((row) => row.name),
            ["Everything", "Mine"],
        );
        assert.isDefined(colorOfA(opened));
    });

    it("gives its place and values to the starting rows' Everything, so one row holds the base look", async () => {
        const session = await small();
        await session.styles.writeRow(session.styles.tree()[0].id, { set: { "node.color": "#123456" } });

        await session.config.set({ startingRows: true });

        assert.deepEqual(
            session.styles.tree().map((row) => [row.name, row.pin]),
            [
                ["Everything", "bottom"],
                ["Filtered Out", "top"],
                ["Selected", "top"],
                ["Hovered", "top"],
                ["Peeked", "top"],
            ],
        );
        assert.strictEqual(colorOfA(session), "#123456");
    });
});
