/**
 * Opening a graph again, and taking a file in again, on the REAL graphty-element: a tab reloaded
 * before its project's first write opens the project again as it was opened (a dataset, a
 * generated graph), and lands on the start screen when the catalog no longer has it; the same
 * file opened again in its project replaces it at once, and another file with the same columns
 * offers to replace it; Paste with nothing on the clipboard, or a clipboard the browser will not
 * read, says so, and pasting text that is not a graph leaves the app working.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { afterEach, assert, beforeEach, describe, it, vi } from "vitest";
import { commands, page, userEvent } from "vitest/browser";

import { withoutFeatures } from "../../../test/features";
import { openBy } from "../../../test/open";
import { forgetAutosave } from "../../../test/reload";
import { render, screen, waitFor } from "../../../test/test-utils";
import { createWorkspaceStore, type Opener, type WorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

// A second file replaces or joins only with sources and steps off: on, it is staged.
withoutFeatures(["source-steps"]);

/** Where a tab keeps its place across a reload (store.ts). */
const PLACE_ITEM = "app.graphty.workspace.place";

/** A small edge list. */
const FRIENDS_CSV = "source,target,weight\nann,bob,1\nbob,cy,2\n";

/** The same columns, other rows: next month's copy. */
const MARCH_CSV = "source,target,weight\nann,dee,3\n";

/**
 * Mounts the workspace with autosave on, in a tab that kept how its project was opened but
 * never wrote it: the reload of a project whose first write had not landed.
 * @param opened - how the project was opened.
 * @returns the workspace store.
 */
function reloadBeforeFirstWrite(opened: Opener): WorkspaceStore {
    sessionStorage.setItem(PLACE_ITEM, JSON.stringify({ opened }));
    const store = createWorkspaceStore({ autosave: true });
    render(<Workspace store={store} />);
    return store;
}

/**
 * The opened project's session, once its open has finished.
 * @param store - the workspace store.
 * @returns the session.
 */
async function openedSession(
    store: WorkspaceStore,
): Promise<NonNullable<HTMLElementTagNameMap["graphty-element"]["session"]>> {
    await waitFor(() => {
        assert.isNotNull(store.get().opened, "the reload started an open");
    });
    await store.get().opened;
    const session = document.querySelector<HTMLElementTagNameMap["graphty-element"]>(
        "graphty-element:not([data-start-page])",
    )?.session;
    assert.isDefined(session);
    return session;
}

beforeEach(async () => {
    await forgetAutosave();
    sessionStorage.clear();
});

afterEach(async () => {
    sessionStorage.clear();
    await forgetAutosave();
});

describe("a tab reloaded before its project's first write", () => {
    it("opens the generated graph again with the same parameters", async () => {
        const store = reloadBeforeFirstWrite({
            kind: "generator",
            generator: "balanced-tree",
            params: { branching: 2, height: 2 },
        });
        const session = await openedSession(store);
        assert.equal(store.get().project?.name, "Balanced tree");
        assert.equal(session.data.statistics().nodeCount, 7, "a binary tree of height 2");
    });

    it("opens the dataset again", async () => {
        const store = reloadBeforeFirstWrite({ kind: "dataset", dataset: "karate" });
        const session = await openedSession(store);
        assert.equal(store.get().project?.name, "Zachary's karate club");
        assert.equal(session.data.statistics().nodeCount, 34);
    });

    for (const opened of [
        { kind: "dataset", dataset: "no-such-dataset" },
        { kind: "generator", generator: "no-such-generator", params: {} },
    ] satisfies Opener[]) {
        it(`lands on the start screen when the catalog has no ${opened.kind} by that name`, async () => {
            const store = reloadBeforeFirstWrite(opened);
            await screen.findByRole("button", { name: "Open network data" });
            assert.isNull(store.get().project);
            assert.isNull(store.get().opened);
        });
    }
});

describe("a file taken in again", () => {
    it("replaces the same file at once, and offers to replace it with a file of the same columns", async () => {
        const store = createWorkspaceStore();
        render(<Workspace store={store} />);
        await commands.chooseNextFile("friends.csv", "text/csv", FRIENDS_CSV);
        const session = await openBy(store, () => userEvent.keyboard("{Control>}o{/Control}"));
        assert.equal(session.data.statistics().nodeCount, 3);

        await commands.chooseNextFile("friends.csv", "text/csv", FRIENDS_CSV);
        await userEvent.keyboard("{Control>}o{/Control}");
        await waitFor(() => {
            assert.match(store.get().notice?.message ?? "", /^Replaced friends\.csv with friends\.csv/);
        });
        assert.isNull(store.get().joining, "the same file needs no join screen");
        assert.equal(session.data.sources().length, 1);

        await commands.chooseNextFile("march.csv", "text/csv", MARCH_CSV);
        await userEvent.keyboard("{Control>}o{/Control}");
        const joining = await waitFor(() => {
            const held = store.get().joining;
            assert.isNotNull(held, "another file opens the join screen");
            return held;
        });
        assert.equal(joining.name, "march.csv");
        assert.equal(joining.matches, session.data.sources()[0]?.key, "it offers to replace the file it matches");
    });
});

describe("Paste", () => {
    it("says the clipboard is empty when there is nothing on it", async () => {
        const store = createWorkspaceStore();
        render(<Workspace store={store} />);
        await commands.chooseNextFile("friends.csv", "text/csv", FRIENDS_CSV);
        const session = await openBy(store, () => userEvent.keyboard("{Control>}o{/Control}"));
        await navigator.clipboard.writeText("  ");
        await userEvent.keyboard("{Control>}v{/Control}");
        await waitFor(() => {
            assert.equal(store.get().notice?.message, "Clipboard empty");
        });
        assert.equal(session.data.sources().length, 1, "nothing was added");
    });

    it("says so when the browser refuses to read the clipboard (a dismissed Paste prompt)", async () => {
        const store = createWorkspaceStore();
        render(<Workspace store={store} />);
        await commands.chooseNextFile("friends.csv", "text/csv", FRIENDS_CSV);
        const session = await openBy(store, () => userEvent.keyboard("{Control>}o{/Control}"));
        const read = vi
            .spyOn(navigator.clipboard, "readText")
            .mockRejectedValue(new DOMException("Read permission denied.", "NotAllowedError"));
        try {
            await userEvent.keyboard("{Control>}v{/Control}");
            await waitFor(() => {
                assert.equal(store.get().notice?.message, "Clipboard not readable");
            });
        } finally {
            read.mockRestore();
        }
        assert.equal(session.data.sources().length, 1, "nothing was added");
    });

    // Every kind of text a reader may paste by mistake: each is answered, and the app still responds.
    for (const [kind, text] of [
        ["a truncated CSV", "source,target,weight\nann,bob,1\nbob,c"],
        ["truncated JSON", '{"nodes":[{"id":"a"},{"id":"b"}],"edges":[{"source":"a","tar'],
        ["an HTML error page", "<!doctype html><html><body><h1>404 Not Found</h1></body></html>"],
        ["a JSON number", "42"],
        ["binary noise", "\u0000\u0001\u0002PK\u0003\u0004\uFFFD\uFFFD"],
        ["a CSV with no ids", ",,,\n,,,\n"],
    ] as const) {
        it(`keeps the app working after pasting ${kind}`, async () => {
            const store = createWorkspaceStore();
            render(<Workspace store={store} />);
            await commands.chooseNextFile("friends.csv", "text/csv", FRIENDS_CSV);
            const session = await openBy(store, () => userEvent.keyboard("{Control>}o{/Control}"));
            await navigator.clipboard.writeText(text);
            await userEvent.keyboard("{Control>}v{/Control}");
            // It ends in a notice (refused) or the join screen (read as a table of its own).
            await waitFor(() => {
                const { notice, joining } = store.get();
                assert.isTrue(notice !== null || joining !== null, "the paste was answered");
            });
            // Still answering: the main menu opens and closes.
            await userEvent.click(page.getByRole("button", { name: "Main menu", exact: true }));
            await screen.findByRole("menu");
            await userEvent.keyboard("{Escape}");
            await waitFor(() => {
                assert.isNull(screen.queryByRole("menu"));
            });
            assert.isAtLeast(session.data.statistics().nodeCount, 3, "the graph is still there");
        });
    }
});
