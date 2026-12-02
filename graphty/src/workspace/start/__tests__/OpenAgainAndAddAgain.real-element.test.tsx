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
import { HOSTILE } from "../../../test/hostile-input";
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

/**
 * Waits for the app to answer what it was handed (a notice, the join screen or an opened
 * project), then checks it still answers input: the Main menu opens and closes, or, when the
 * input was refused from the empty app, the start page is back and opens a good file.
 * @param store - the workspace store.
 * @param fromEmpty - the app was empty, so an opened project also answers it.
 */
async function assertAnsweredAndResponsive(store: WorkspaceStore, fromEmpty = false): Promise<void> {
    if (fromEmpty) {
        // The open settles first: a project shows while the file is read, and goes if it is refused.
        await waitFor(() => {
            assert.isNotNull(store.get().opened, "the open started");
        });
        await store.get().opened?.catch(() => undefined);
    }
    await waitFor(() => {
        const { notice, joining, project } = store.get();
        assert.isTrue(notice !== null || joining !== null || (fromEmpty && project !== null), "the input was answered");
    });
    if (store.get().project === null) {
        // Refused from the empty app: back on the start page, which still opens a good file.
        await commands.chooseNextFile("friends.csv", "text/csv", FRIENDS_CSV);
        const session = await openBy(store, () => userEvent.click(page.getByRole("button", { name: /^Open a file/ })));
        assert.isAtLeast(session.data.statistics().nodeCount, 3, "a good file opens after the refusal");
        return;
    }
    await userEvent.click(page.getByRole("button", { name: "Main menu", exact: true }));
    await screen.findByRole("menu");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => {
        assert.isNull(screen.queryByRole("menu"));
    });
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

    // The owner's case (2026-11-23): people opened by its address, then the buildings copied, as
    // its address or as its rows, and pasted by mistake where a network was meant to be loaded.
    for (const kind of ["address", "rows"] as const) {
        it(`keeps the app working after pasting the buildings' ${kind} over people opened by address`, async () => {
            const store = createWorkspaceStore();
            render(<Workspace store={store} />);
            await navigator.clipboard.writeText(new URL("/prototype-data/door-entry/people.csv", location.href).href);
            const session = await openBy(store, () => userEvent.keyboard("{Control>}v{/Control}"));
            assert.equal(session.data.statistics().nodeCount, 24, "people opened");
            const buildings = new URL("/prototype-data/door-entry/buildings.csv", location.href).href;
            await navigator.clipboard.writeText(kind === "address" ? buildings : await (await fetch(buildings)).text());
            await userEvent.keyboard("{Control>}v{/Control}");
            await assertAnsweredAndResponsive(store);
            assert.equal(session.data.statistics().nodeCount, 24, "people are still there");
        });
    }

    for (const [kind, text] of HOSTILE) {
        it(`keeps the app working after pasting ${kind}`, async () => {
            const store = createWorkspaceStore();
            render(<Workspace store={store} />);
            await commands.chooseNextFile("friends.csv", "text/csv", FRIENDS_CSV);
            const session = await openBy(store, () => userEvent.keyboard("{Control>}o{/Control}"));
            await navigator.clipboard.writeText(text);
            await userEvent.keyboard("{Control>}v{/Control}");
            await assertAnsweredAndResponsive(store);
            assert.isAtLeast(session.data.statistics().nodeCount, 3, "the graph is still there");
        });
    }

    it("keeps the app working after pasting an address that serves no data", async () => {
        const store = createWorkspaceStore();
        render(<Workspace store={store} />);
        await commands.chooseNextFile("friends.csv", "text/csv", FRIENDS_CSV);
        const session = await openBy(store, () => userEvent.keyboard("{Control>}o{/Control}"));
        await navigator.clipboard.writeText(new URL("/no-such-table.csv", location.href).href);
        await userEvent.keyboard("{Control>}v{/Control}");
        await assertAnsweredAndResponsive(store);
        assert.isAtLeast(session.data.statistics().nodeCount, 3, "the graph is still there");
    });
});

describe("Open... with a file that is not a graph", () => {
    for (const [kind, text] of HOSTILE) {
        it(`answers ${kind} opened from the empty app, and the app keeps working`, async () => {
            const store = createWorkspaceStore();
            render(<Workspace store={store} />);
            await commands.chooseNextFile("broken.csv", "text/csv", text);
            await userEvent.keyboard("{Control>}o{/Control}");
            await assertAnsweredAndResponsive(store, true);
        });

        it(`answers ${kind} opened over a graph, and the graph stays`, async () => {
            const store = createWorkspaceStore();
            render(<Workspace store={store} />);
            await commands.chooseNextFile("friends.csv", "text/csv", FRIENDS_CSV);
            const session = await openBy(store, () => userEvent.keyboard("{Control>}o{/Control}"));
            await commands.chooseNextFile("broken.csv", "text/csv", text);
            await userEvent.keyboard("{Control>}o{/Control}");
            await assertAnsweredAndResponsive(store);
            assert.isAtLeast(session.data.statistics().nodeCount, 3, "the graph is still there");
        });
    }
});
