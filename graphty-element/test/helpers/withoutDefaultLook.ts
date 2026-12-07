/**
 * @file A session with its default look deleted, for tests that read only the layers they write.
 *
 * A new project's default look is an ordinary row (Everything). A test about the mechanics of rows,
 * documents or files that counts layers deletes it first, and clears the history, so an undo in the
 * test never brings it back.
 */

import type { GraphSession } from "../../src/session";

/**
 * Delete every row of a session's style tree, then clear its history.
 * @param session - The session.
 * @returns The same session.
 */
export async function withoutDefaultLook<T extends Pick<GraphSession, "styles" | "history">>(session: T): Promise<T> {
    for (const row of session.styles.tree()) {
        await session.styles.deleteRow(row.id);
    }

    session.history.clear();
    return session;
}
