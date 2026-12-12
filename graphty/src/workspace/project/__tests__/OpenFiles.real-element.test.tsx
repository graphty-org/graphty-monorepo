/**
 * Opening files that are not a saved project, on the REAL graphty-element: Locate... from Recent
 * projects with a data file, a file nothing can read, a canceled or refused picker; and, inside an
 * open project, Open project or file... with a saved style.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { browserProjects, createGraphSession } from "@graphty/graphty-element/session";
import { afterEach, assert, beforeEach, describe, it, vi } from "vitest";
import { commands, page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { openSampleFromStart } from "../../../test/open";
import { render, screen, waitFor } from "../../../test/test-utils";
import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { clearRecent, recentEntry, refreshStored, rememberRecent } from "../recent";

/** A small edge list. */
const FRIENDS_CSV = "source,target\nann,bob\nbob,cy\n";

/** Bytes that are no graph format, no project and no graphty document. */
const NOT_A_GRAPH = "\u0000\u0001 not a graph \u0002";

/**
 * The start screen with one Recent projects row whose file the browser keeps no handle to, so a
 * click on it asks for the file (Locate...).
 * @returns the workspace store.
 */
async function startWithLostFile(): Promise<WorkspaceStore> {
    await rememberRecent({ id: "lost", name: "Friends study", nodes: 3, at: Date.now() });
    const store = createWorkspaceStore();
    render(<Workspace store={store} />);
    return store;
}

/**
 * The Recent projects row of {@link startWithLostFile}.
 * @returns the row.
 */
function lostRow(): Promise<HTMLElement> {
    return screen.findByRole("gridcell", { name: /^Friends study/ });
}

beforeEach(async () => {
    await clearRecent();
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

/**
 * Florentine families opened, saved to text, then closed with Back to start.
 * @returns the saved project and the workspace store.
 */
async function savedThenBackToStart(): Promise<{ saved: { text: string }; store: WorkspaceStore }> {
    const { session, store } = await openSampleFromStart("Florentine families");
    const saved = await session.project.save();
    await userEvent.click(page.getByRole("button", { name: "Main menu", exact: true }));
    await userEvent.click(page.getByRole("menuitem", { name: "Back to start", exact: true }));
    await waitFor(() => {
        assert.isNull(store.get().project);
    });
    return { saved, store };
}

describe("Locate... from Recent projects", () => {
    it("lists a project kept in this browser without a name as Untitled", async () => {
        // Kept by another page through graphty-element, from a session never given a name.
        const other = createGraphSession();
        await other.data.addNodes([{ id: "a" }]);
        await browserProjects.save(other);
        await refreshStored();
        render(<Workspace store={createWorkspaceStore()} />);

        const row = await screen.findByRole("gridcell", { name: /^Untitled/ });
        assert.match(row.textContent ?? "", /In this browser - 1 node/);
    });

    it("opens a data file on the Data page as a new graph", async () => {
        await startWithLostFile();
        // The file input, as in a browser without the File System Access picker.
        vi.stubGlobal("showOpenFilePicker", undefined);
        await commands.chooseNextFile("friends.csv", "text/csv", FRIENDS_CSV);
        await userEvent.click(await lostRow());

        await screen.findByRole("heading", { name: "Open as a new graph" });
    });

    it("goes back to the start screen, saying why, when the file cannot be read", async () => {
        const store = await startWithLostFile();
        vi.stubGlobal("showOpenFilePicker", undefined);
        await commands.chooseNextFile("friends.graphty.json", "application/json", NOT_A_GRAPH);
        await userEvent.click(await lostRow());

        await waitFor(() => {
            assert.match(store.get().notice?.message ?? "", /^friends\.graphty could not be opened/);
        });
        assert.isNull(store.get().project);
        assert.isNotNull(await lostRow());
    });

    it("names a file called only by its extension by its whole name when it cannot be read", async () => {
        const store = await startWithLostFile();
        vi.stubGlobal("showOpenFilePicker", undefined);
        await commands.chooseNextFile(".json", "application/json", NOT_A_GRAPH);
        await userEvent.click(await lostRow());

        await waitFor(() => {
            assert.match(store.get().notice?.message ?? "", /^\.json could not be opened/);
        });
        assert.isNull(store.get().project);
    });

    it("stays on the start screen when the reader cancels the picker", async () => {
        const store = await startWithLostFile();
        const picker = vi.fn(() => Promise.reject(new DOMException("The user aborted a request.", "AbortError")));
        vi.stubGlobal("showOpenFilePicker", picker);
        await userEvent.click(await lostRow());

        await waitFor(() => {
            assert.equal(picker.mock.calls.length, 1);
        });
        assert.isNull(store.get().project);
        assert.isNull(store.get().notice);
    });

    it("says the project could not be opened when the browser refuses the picker", async () => {
        const store = await startWithLostFile();
        vi.stubGlobal("showOpenFilePicker", () =>
            Promise.reject(new DOMException("Must be handling a user gesture.", "SecurityError")),
        );
        await userEvent.click(await lostRow());

        await waitFor(() => {
            assert.equal(store.get().notice?.message, "Friends study could not be opened.");
        });
        assert.isNull(store.get().project);
    });

    it("opens the picked project file and keeps its handle", async () => {
        const { saved, store } = await savedThenBackToStart();
        await rememberRecent({ id: "lost", name: "Friends study", nodes: 15, at: Date.now() });
        const file = new File([saved.text], "florentine.graphty.json", { type: "application/json" });
        const handle = { kind: "file", name: file.name, getFile: () => Promise.resolve(file) };
        vi.stubGlobal("showOpenFilePicker", () => Promise.resolve([handle]));
        await userEvent.click(await lostRow());

        await waitFor(() => {
            assert.match(store.get().notice?.message ?? "", /^Opened /);
        });
        assert.isNotNull(store.get().project);
    });

    it("updates the entry that already holds the located file, rather than listing it twice", async () => {
        const { saved, store } = await savedThenBackToStart();
        // A real file handle, from the browser's own private file system.
        const dir = await navigator.storage.getDirectory();
        const name = "located-twice.graphty.json";
        const handle = await dir.getFileHandle(name, { create: true });
        const writable = await handle.createWritable();
        await writable.write(saved.text);
        await writable.close();
        const other = await dir.getFileHandle("located-other.graphty.json", { create: true });
        await rememberRecent({ id: "other", name: "Another file", nodes: 4, at: 1, handle: other });
        await rememberRecent({ id: "kept", name: "Florentine copy", nodes: 1, at: 2, handle });
        await rememberRecent({ id: "lost", name: "Friends study", nodes: 3, at: Date.now() });
        vi.stubGlobal("showOpenFilePicker", () => Promise.resolve([handle]));
        await userEvent.click(await lostRow());

        await waitFor(() => {
            assert.match(store.get().notice?.message ?? "", /^Opened /);
        });
        await waitFor(() => {
            assert.strictEqual(recentEntry("kept")?.nodes, 15, "the entry holding the file reads the opened project");
        });
        assert.strictEqual(recentEntry("lost")?.nodes, 3, "the entry it was located from is unchanged");
        assert.strictEqual(recentEntry("other")?.nodes, 4);
        await dir.removeEntry(name);
        await dir.removeEntry("located-other.graphty.json");
    });
});

/**
 * A picked project file holding a part (a member kind) this graphty-element does not read.
 * @returns the file's handle, as the browser's picker hands one out.
 */
async function futureProject(): Promise<{ kind: string; name: string; getFile: () => Promise<File> }> {
    const other = createGraphSession();
    await other.data.addNodes([{ id: "a" }, { id: "b" }]);
    const saved = JSON.parse((await other.project.save()).text) as { members: unknown[] };
    saved.members.push({ kind: "graphty-from-the-future", version: 1 });
    const file = new File([JSON.stringify(saved)], "future.graphty.json", { type: "application/json" });
    return { kind: "file", name: file.name, getFile: () => Promise.resolve(file) };
}

/** What the notice says after the file of {@link futureProject} opens. */
const ONE_PART_LOST = /^Opened .+\. 1 part did not come back\.$/;

/**
 * Locates the file of {@link futureProject} from a Recent projects entry that keeps a picture.
 * @returns the workspace store.
 */
async function locateFutureProject(): Promise<WorkspaceStore> {
    const store = createWorkspaceStore();
    render(<Workspace store={store} />);
    const thumbnail = new Blob(["a picture"], { type: "image/png" });
    await rememberRecent({ id: "lost", name: "Friends study", nodes: 2, at: Date.now(), thumbnail });
    const handle = await futureProject();
    vi.stubGlobal("showOpenFilePicker", () => Promise.resolve([handle]));
    await userEvent.click(await lostRow());
    await waitFor(() => {
        assert.match(store.get().notice?.message ?? "", ONE_PART_LOST);
    });
    return store;
}

describe("a picked project file with a part this graphty does not read", () => {
    it("opens the rest from Recent projects and says one part did not come back", async () => {
        const store = await locateFutureProject();
        assert.isNotNull(store.get().project);
    });

    describe("with source references on", () => {
        withFeatures(["source-references"]);

        it("counts the part among those that did not come back, with no words of a reference", async () => {
            const store = await locateFutureProject();
            assert.notMatch(store.get().notice?.message ?? "", /could not be read again|changed since/);
        });
    });
});

describe("Open project or file... inside an open project", () => {
    it("adds a saved style to the project and says so", async () => {
        const { session, store } = await openSampleFromStart("Florentine families");
        const before = session.styles.list().length;
        const style = {
            kind: "graphty-style",
            version: 1,
            layers: [{ name: "Big", selector: { match: "everything" }, set: { "node.size": 3 } }],
        };
        await commands.chooseNextFile("big.graphty.json", "application/json", JSON.stringify(style));
        await userEvent.keyboard("{Control>}o{/Control}");

        await waitFor(() => {
            assert.equal(store.get().notice?.message, "Added big.graphty.json to this project");
        });
        assert.equal(session.styles.list().length, before + 1);
        assert.equal(store.get().project?.name, "Florentine families");
    });
});
