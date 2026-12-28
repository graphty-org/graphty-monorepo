/**
 * The style tree's row actions over a real headless session: Ungroup, Select what it paints on a
 * folder, Duplicate of a row that is gone or holds only edges, moving rows into and out of
 * folders, a new folder inside a folder, and the notice a refused write leaves.
 */

import { createGraphSession, type GraphSession, type StyleRow } from "@graphty/graphty-element/session";
import { afterEach, assert, describe, it } from "vitest";

import { createWorkspaceStore } from "../../state/store";
import { addFolderOf, duplicateRow, moveRows, orRefusal, selectWhatItPaints, ungroup } from "../actions";
import { findTreeRow } from "../rows";

const sessions: GraphSession[] = [];

afterEach(() => {
    for (const session of sessions.splice(0)) {
        session.dispose();
    }
});

/**
 * A headless session over a small graph, with two node layers and an edge layer.
 * @returns the session and the three rows' ids.
 */
async function withRows(): Promise<{ session: GraphSession; hubs: string; leaves: string; links: string }> {
    const session = createGraphSession();
    sessions.push(session);
    await session.data.addNodes([
        { id: "a", score: 1 },
        { id: "b", score: 5 },
        { id: "c", score: 9 },
    ]);
    await session.data.addEdges([
        { source: "a", target: "b" },
        { source: "b", target: "c" },
    ]);
    const add = async (name: string, target: "node" | "edge", set: Record<string, unknown>): Promise<string> => {
        const layer = await session.styles.add({ name, target, selector: { match: "everything" }, set });
        return layer.row ?? layer.id;
    };
    const hubs = await add("Hubs", "node", { "node.size": 2 });
    const leaves = await add("Leaves", "node", { "node.color": "#00ff00" });
    const links = await add("Links", "edge", { "edge.width": 2 });
    return { session, hubs, leaves, links };
}

/**
 * A row of the tree, by its id.
 * @param session - the session.
 * @param id - the row.
 * @returns the row and the folders holding it.
 */
function rowOf(session: GraphSession, id: string): { row: StyleRow; folders: readonly StyleRow[] } {
    const found = findTreeRow(session.styles.tree(), id);
    if (found === undefined) {
        throw new Error(`no row ${id}`);
    }
    return found;
}

describe("the style tree's row actions", () => {
    it("ungroups a folder in place, and does nothing for a folder that is gone", async () => {
        const { session, hubs, leaves } = await withRows();
        const folder = await addFolderOf(session, "Nodes", [hubs, leaves]);
        assert.sameMembers(
            rowOf(session, folder).row.children.map((row) => row.id),
            [hubs, leaves],
        );
        await ungroup(session, rowOf(session, folder).row);
        assert.isUndefined(findTreeRow(session.styles.tree(), folder));
        assert.lengthOf(rowOf(session, hubs).folders, 0);
        assert.lengthOf(rowOf(session, leaves).folders, 0);
        const steps = session.history.steps.length;
        await ungroup(session, { ...rowOf(session, hubs).row, id: "gone", kind: "folder" });
        assert.strictEqual(session.history.steps.length, steps, "nothing to ungroup");
    });

    it("ungroups a folder inside a folder into its parent", async () => {
        const { session, hubs, leaves } = await withRows();
        const outer = await addFolderOf(session, "Outer", [hubs, leaves]);
        const inner = await addFolderOf(session, "Inner", [hubs]);
        assert.strictEqual(rowOf(session, inner).folders.at(-1)?.id, outer);
        await ungroup(session, rowOf(session, inner).row);
        assert.strictEqual(rowOf(session, hubs).folders.at(-1)?.id, outer);
    });

    it("selects what every layer in a folder paints", async () => {
        const { session, hubs, links } = await withRows();
        const folder = await addFolderOf(session, "Both", [hubs, links]);
        const picked = await selectWhatItPaints(session, rowOf(session, folder).row);
        assert.deepEqual(picked, { nodes: 3, edges: 2 });
    });

    it("duplicates an edge-only row, and nothing for a row that is gone", async () => {
        const { session, links } = await withRows();
        const copy = await duplicateRow(session, rowOf(session, links).row);
        assert.isDefined(copy);
        assert.strictEqual(rowOf(session, copy ?? "").row.name, "Links copy");
        assert.isUndefined(await duplicateRow(session, { ...rowOf(session, links).row, id: "gone" }));
    });

    it("moves rows into a folder and back out, skipping a row already moving with its folder", async () => {
        const { session, hubs, leaves, links } = await withRows();
        const folder = await addFolderOf(session, "Nodes", [hubs]);
        await moveRows(session, [leaves, folder], folder);
        assert.strictEqual(rowOf(session, leaves).folders.at(-1)?.id, folder);
        assert.lengthOf(rowOf(session, folder).folders, 0, "a folder never moves into itself");
        await moveRows(session, [folder, hubs], null);
        assert.strictEqual(rowOf(session, hubs).folders.at(-1)?.id, folder, "it moves with its folder");
        await moveRows(session, [hubs, links], null);
        assert.lengthOf(rowOf(session, hubs).folders, 0);
        assert.lengthOf(rowOf(session, links).folders, 0, "a top-level row stays where it is");
        const tree = JSON.stringify(session.styles.tree());
        await moveRows(session, ["gone"], folder);
        assert.strictEqual(JSON.stringify(session.styles.tree()), tree, "a row that is gone moves nowhere");
    });

    it("makes a new folder inside the folder that holds its topmost row", async () => {
        const { session, hubs, leaves } = await withRows();
        const outer = await addFolderOf(session, "Outer", [hubs, leaves]);
        const inner = await addFolderOf(session, "Inner", [leaves]);
        assert.strictEqual(rowOf(session, inner).folders.at(-1)?.id, outer);
        assert.strictEqual(rowOf(session, leaves).folders.at(-1)?.id, inner);
    });
});

describe("a refused write's notice", () => {
    it("says what failed in the element's words, or the error's own", async () => {
        const store = createWorkspaceStore();
        const session = createGraphSession();
        sessions.push(session);
        await orRefusal(
            store,
            "select",
            Promise.resolve().then(() => session.selection.apply({ text: "=score >= 3" })),
        );
        assert.match(store.get().notice?.message ?? "", /^Could not select: .+\.$/);
        assert.isTrue(store.get().notice?.error);
        await orRefusal(store, "move it", Promise.reject(new Error("the disk is full")));
        assert.match(store.get().notice?.message ?? "", /^Could not move it/);
        await orRefusal(store, "rest", Promise.resolve());
        assert.match(store.get().notice?.message ?? "", /^Could not move it/, "a write that worked says nothing");
    });
});
