/**
 * Undo and Redo's words over a real headless session: a batch nobody named says what its commands
 * did, in their order; a camera key's move and removal name both cameras; a row's unpinning and
 * unlocking say so; a computed column is named; with nothing to take back the tooltip is the verb alone and nothing is said.
 */
import { createGraphSession, type GraphSession } from "@graphty/graphty-element/session";
import { afterEach, assert, describe, it } from "vitest";

import { createWorkspaceStore } from "../../state/store";
import { historyNotice, historyTip } from "../historyWords";

const sessions: GraphSession[] = [];

afterEach(() => {
    for (const session of sessions.splice(0)) {
        session.dispose();
    }
});

/**
 * A headless session over two nodes with a size.
 * @returns the session.
 */
async function sessionWithNodes(): Promise<GraphSession> {
    const session = createGraphSession();
    sessions.push(session);
    await session.data.addNodes([
        { id: "a", size: 1 },
        { id: "b", size: 2 },
    ]);
    return session;
}

describe("Undo and Redo's words over a session", () => {
    it("names an unnamed batch by what its commands did", async () => {
        const session = await sessionWithNodes();
        await session.execute({
            op: "batch",
            steps: [
                { op: "positions.set", entries: [{ id: "a", x: 1, y: 2 }] },
                { op: "positions.pin", ids: ["a"], pinned: true },
                { op: "annotations.set", annotations: [] },
            ],
        });
        const words = "moving nodes, pinning nodes and setting the annotations";
        assert.strictEqual(historyTip(session, true), `Undo ${words}`);
        const store = createWorkspaceStore();
        const undone = historyNotice(session, true, store);
        await session.undo();
        assert.strictEqual(undone(), `Undid ${words}`);
        assert.strictEqual(store.get().notice?.message, `Undid ${words}`);
        assert.strictEqual(historyTip(session, false), `Redo ${words}`);
        const redone = historyNotice(session, false, store);
        await session.redo();
        assert.strictEqual(redone(), `Redid ${words}`);
    });

    it("names a batch of one command by that command", async () => {
        const session = await sessionWithNodes();
        await session.execute({ op: "batch", steps: [{ op: "positions.set", entries: [{ id: "b", x: 3, y: 4 }] }] });
        assert.strictEqual(historyTip(session, true), "Undo moving nodes");
    });

    it("names a camera key's move and removal, and a batch of camera changes", async () => {
        const session = await sessionWithNodes();
        await session.execute({
            op: "view.save",
            views: [
                { name: "Top", follows: "fitToGraph", key: "1" },
                { name: "Side", follows: "fitToGraph" },
            ],
        });
        await session.execute({ op: "view.key", name: "Side", key: "1" });
        assert.strictEqual(historyTip(session, true), "Undo moving key 1 from Top to Side");
        await session.execute({ op: "view.key", name: "Side", key: null });
        assert.strictEqual(historyTip(session, true), "Undo removing the key of Side");
        await session.execute({
            op: "batch",
            steps: [
                { op: "view.save", views: [{ name: "Back", follows: "fitToGraph" }] },
                { op: "view.move", name: "Back", index: 0 },
            ],
        });
        assert.strictEqual(historyTip(session, true), "Undo saving cameras and moving a camera");
    });

    it("names a row's unpinning and unlocking", async () => {
        const session = await sessionWithNodes();
        const folder = await session.styles.addFolder("Ideas");
        await session.styles.pinRow(folder.id, "top");
        await session.styles.pinRow(folder.id, "none");
        assert.strictEqual(historyTip(session, true), "Undo unpinning Ideas");
        await session.styles.lockRow(folder.id, true);
        assert.strictEqual(historyTip(session, true), "Undo locking Ideas");
        await session.styles.lockRow(folder.id, false);
        assert.strictEqual(historyTip(session, true), "Undo unlocking Ideas");
    });

    it("names a computed column by its name", async () => {
        const session = await sessionWithNodes();
        await session.data.derive("doubled", "data.size * `2`");
        assert.strictEqual(historyTip(session, true), "Undo computing doubled");
    });

    it("is the verb alone with nothing to take back, and says nothing", () => {
        const session = createGraphSession();
        sessions.push(session);
        assert.strictEqual(historyTip(session, true), "Undo");
        assert.strictEqual(historyTip(session, false), "Redo");
        assert.strictEqual(historyTip(null, true), "Undo");
        const store = createWorkspaceStore();
        assert.isNull(historyNotice(session, true, store)());
        assert.isNull(store.get().notice);
    });
});
