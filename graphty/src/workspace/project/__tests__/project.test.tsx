/**
 * The Project package without the element: its commands, the Save as dialog, Back to start, the
 * Recent projects list and the words for a file that does not open. The element is not registered
 * in this file; `Project.real-element.test.tsx` walks save and reopen on it.
 */
import { browserProjects, type GraphSession, GraphtyError } from "@graphty/graphty-element/session";
import { afterEach, assert, beforeEach, describe, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { act, render, screen, waitFor, within } from "../../../test/test-utils";
import { createRegistry } from "../../commands/registry";
import { createWorkspaceStore, type WorkspaceState } from "../../state/store";
import { Workspace } from "../../Workspace";
import { problemSentence, SAVE_AS_DIALOG, saveProblemSentence } from "../actions";
import { registration } from "../commands";
import { clearRecent, refreshStored, rememberRecent } from "../recent";
import { agoWords, whenWords } from "../words";

const OPEN: Partial<WorkspaceState> = { project: { name: "Les Miserables", id: 1 } };

/** The note under Recent projects when the browser may clear what it keeps. */
const MAY_CLEAR = "This browser can clear projects kept here. Save a local copy of any project you need to keep.";

/**
 * Keeps a project in this browser through graphty-element, from a stand-in session: only what
 * `browserProjects.save` reads.
 * @param name - the project's name.
 * @param nodes - its node count.
 * @returns its id.
 */
async function keepInBrowser(name: string, nodes: number): Promise<string> {
    const session = {
        status: { counts: { nodes, edges: 0 } },
        project: {
            name,
            save: () => Promise.resolve({ text: "{}" }),
            markSaved: () => undefined,
        },
    } as unknown as GraphSession;
    const { id } = await browserProjects.save(session);
    await refreshStored();
    return id;
}

beforeEach(async () => {
    await clearRecent();
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe("the Project package", () => {
    it("registers Save, Save as..., Save local copy... and Back to start, built, with their keys", () => {
        const registry = createRegistry([registration]);
        assert.deepEqual(registry.built("project.save")?.keys, ["Mod+S"]);
        assert.deepEqual(registry.built("project.save-as")?.keys, ["Shift+Mod+S"]);
        assert.equal(registry.built("project.save-copy")?.label, "Save local copy...");
        assert.equal(registry.built("project.close")?.label, "Back to start");
    });

    it("opens Save as titled with the project's name, its name selected, and Cancel closes it", async () => {
        const store = createWorkspaceStore({ ...OPEN, dialog: SAVE_AS_DIALOG });
        render(<Workspace store={store} />);

        const dialog = await screen.findByRole("dialog", { name: "Save Les Miserables as" });
        const field = within(dialog).getByRole<HTMLInputElement>("textbox", { name: "Name" });
        await waitFor(() => {
            assert.strictEqual(document.activeElement, field);
        });
        assert.equal(field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0), "Les Miserables");
        // The name is the only field: where it goes is not a choice.
        assert.lengthOf(within(dialog).getAllByRole("textbox"), 1);
        assert.isNull(within(dialog).queryByText(/Save to|download/i));

        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Cancel", exact: true }));
        assert.isNull(store.get().dialog);
    });

    it("keeps Save closed while the graph is still loading, and says why", async () => {
        const store = createWorkspaceStore(OPEN);
        render(<Workspace store={store} />);

        await userEvent.keyboard("{Control>}s{/Control}");
        assert.isNull(store.get().dialog);
        await userEvent.click(page.getByRole("button", { name: "Main menu", exact: true }));
        const save = await screen.findByRole("menuitem", { name: /^Save(?! as| local)/ });
        assert.equal(save.getAttribute("aria-disabled"), "true");
        assert.isNotNull(within(save).getByText("The graph is still loading"));
    });

    it("opens nothing on the start screen for Save's and Save as's keys, with no project open", async () => {
        const store = createWorkspaceStore();
        render(<Workspace store={store} />);
        await screen.findByRole("heading", { level: 1, name: /^Analyze any network\./ });

        await userEvent.keyboard("{Control>}s{/Control}");
        await userEvent.keyboard("{Shift>}{Control>}s{/Control}{/Shift}");
        assert.isNull(store.get().dialog);
        assert.isNull(screen.queryByRole("dialog"));
        assert.isNotNull(screen.getByRole("heading", { level: 1, name: /^Analyze any network\./ }));
    });

    it("closes a project with nothing unsaved straight to the start screen", async () => {
        const store = createWorkspaceStore(OPEN);
        render(<Workspace store={store} />);

        await userEvent.click(page.getByRole("button", { name: "Main menu", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Back to start", exact: true }));
        assert.isNull(store.get().project);
        assert.isNotNull(screen.getByRole("heading", { level: 1, name: /^Analyze any network\./ }));
    });

    it("puts Rename directly under New project in the main menu, and Rename opens the name", async () => {
        render(<Workspace store={createWorkspaceStore(OPEN)} />);

        await userEvent.click(page.getByRole("button", { name: "Main menu", exact: true }));
        const menu = await screen.findByRole("menu");
        const names = within(menu)
            .getAllByRole("menuitem")
            .map((item) => item.textContent ?? "");
        const at = names.findIndex((name) => name.startsWith("New project"));
        assert.isAtLeast(at, 0);
        assert.match(names[at + 1], /^Rename/);

        await userEvent.click(page.elementLocator(menu).getByRole("menuitem", { name: /^Rename/ }));
        assert.isNotNull(await screen.findByRole("textbox", { name: "Project name" }));
    });

    it("lists recent projects with their size, asks for a downloaded file with Locate..., and removes one", async () => {
        await rememberRecent({ id: "a", name: "Older", nodes: 1, at: 1 });
        await rememberRecent({ id: "b", name: "Les Miserables", nodes: 77, at: 2 });
        render(<Workspace />);

        const list = await screen.findByRole("grid", { name: "Recent projects" });
        const rows = within(list).getAllByRole("gridcell", { name: /^(Older|Les Miserables)/ });
        assert.deepEqual(
            rows.map((row) => row.querySelector(".cm-page-name")?.textContent),
            ["Les Miserables", "Older"],
        );
        assert.isNotNull(within(rows[0]).getByText("77 nodes"));
        assert.isNotNull(within(rows[1]).getByText("1 node"));
        assert.isNotNull(within(rows[0]).getByText(/ - Locate\.\.\.$/));

        await userEvent.click(page.getByRole("button", { name: "More for Older", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Remove from list", exact: true }));
        await waitFor(() => {
            assert.isNull(screen.queryByRole("gridcell", { name: /^Older/ }));
        });
    });

    it("reopens a remembered file asking only to read it, never to edit it", async () => {
        const dir = await navigator.storage.getDirectory();
        const handle = await dir.getFileHandle("reopen-read.graphty.json", { create: true });
        const proto = FileSystemHandle.prototype as unknown as {
            queryPermission: (options: { mode: string }) => Promise<PermissionState>;
            requestPermission: (options: { mode: string }) => Promise<PermissionState>;
        };
        vi.spyOn(proto, "queryPermission").mockResolvedValue("prompt");
        const request = vi
            .spyOn(proto, "requestPermission")
            .mockImplementation(({ mode }) => Promise.resolve(mode === "read" ? "granted" : "denied"));
        const read = vi.spyOn(FileSystemFileHandle.prototype, "getFile");
        await rememberRecent({ id: "h", name: "Handled", nodes: 2, at: 1, handle });
        render(<Workspace />);

        await userEvent.click(page.getByRole("gridcell", { name: /^Handled/ }));
        await waitFor(() => {
            assert.isAbove(request.mock.calls.length, 0);
        });
        assert.deepEqual(
            request.mock.calls.map(([options]) => options.mode),
            ["read"],
        );
        await waitFor(() => {
            assert.isAbove(read.mock.calls.length, 0);
        });
        await dir.removeEntry("reopen-read.graphty.json");
    });

    it("lists a project kept in this browser, and Remove from this browser asks first, then deletes it", async () => {
        vi.spyOn(navigator.storage, "persisted").mockResolvedValue(true);
        await rememberRecent({ id: "f", name: "A file", nodes: 3, at: 1, handle: {} as FileSystemFileHandle });
        await keepInBrowser("Les Miserables", 77);
        render(<Workspace />);

        const row = await screen.findByRole("gridcell", { name: /^Les Miserables/ });
        assert.isNotNull(within(row).getByText(/^In this browser - 77 nodes - /));
        const list = screen.getByRole("grid", { name: "Recent projects" });
        assert.deepEqual(
            [...list.querySelectorAll(".cm-page-name")].map((name) => name.textContent),
            ["Les Miserables", "A file"],
        );

        await userEvent.click(page.getByRole("button", { name: "More for Les Miserables", exact: true }));
        // Opening is the row's own click; the menu holds only what the row cannot do.
        assert.deepEqual(
            (await screen.findAllByRole("menuitem")).map((item) => item.textContent),
            ["Remove from this browser"],
        );
        await userEvent.click(page.getByRole("menuitem", { name: "Remove from this browser", exact: true }));
        const ask = await screen.findByRole("dialog", { name: "Remove Les Miserables from this browser?" });
        await userEvent.click(page.elementLocator(ask).getByRole("button", { name: "Remove", exact: true }));
        await waitFor(() => {
            assert.isNull(screen.queryByRole("gridcell", { name: /^Les Miserables/ }));
        });
        assert.deepEqual(await browserProjects.list(), []);
    });

    it("notes that the browser can clear kept projects only when it has not promised to keep them", async () => {
        const persisted = vi.spyOn(navigator.storage, "persisted").mockResolvedValue(false);
        await keepInBrowser("Les Miserables", 77);
        const { unmount } = render(<Workspace />);
        assert.isNotNull(await screen.findByText(MAY_CLEAR));
        unmount();

        persisted.mockResolvedValue(true);
        render(<Workspace />);
        await screen.findByRole("gridcell", { name: /^Les Miserables/ });
        await waitFor(() => {
            assert.isAbove(persisted.mock.calls.length, 1);
        });
        // Let the answer arrive and render before looking for the note.
        await act(async () => {
            await persisted.mock.results.at(-1)?.value;
        });
        assert.isNull(screen.queryByText(MAY_CLEAR));
    });

    it("does not note storage when only remembered files are listed", async () => {
        const persisted = vi.spyOn(navigator.storage, "persisted").mockResolvedValue(false);
        await rememberRecent({ id: "f", name: "A file", nodes: 3, at: 1 });
        render(<Workspace />);
        await screen.findByRole("gridcell", { name: /^A file/ });
        assert.isNull(screen.queryByText(MAY_CLEAR));
        assert.equal(persisted.mock.calls.length, 0);
    });

    it("offers Open recent in the main menu once a project is remembered", async () => {
        await rememberRecent({ id: "b", name: "Karate", nodes: 34, at: 2 });
        render(<Workspace initialState={OPEN} />);

        await userEvent.click(page.getByRole("button", { name: "Main menu", exact: true }));
        await userEvent.hover(page.getByRole("menuitem", { name: "Open recent", exact: true }));
        assert.isNotNull(await screen.findByRole("menuitem", { name: /^Karate/ }));
    });

    it("words a file that does not open from the element's code", () => {
        const error = (
            code: "E_BAD_DOCUMENT" | "E_UNSUPPORTED_VERSION" | "E_TOO_LARGE" | "E_UNKNOWN_FORMAT" | "E_UNSUPPORTED",
        ): GraphtyError => new GraphtyError({ code, message: code, source: "data" });
        assert.equal(problemSentence("a.json", error("E_BAD_DOCUMENT")), "a.json is not a graphty project file.");
        assert.equal(problemSentence("a.bin", error("E_UNKNOWN_FORMAT")), "a.bin is not a file graphty can open.");
        assert.equal(
            problemSentence("a.json", error("E_UNSUPPORTED")),
            "a.json needs a part this graphty cannot read yet.",
        );
        assert.equal(saveProblemSentence("Karate", new Error("x")), "Karate could not be saved.");
        assert.equal(
            problemSentence("a.json", error("E_UNSUPPORTED_VERSION")),
            "a.json was saved by a newer graphty. Update graphty to open it.",
        );
        assert.equal(problemSentence("a.json", error("E_TOO_LARGE")), "a.json could not be opened: it is too large.");
        assert.equal(problemSentence("a.json", new Error("x")), "a.json could not be opened.");
        assert.equal(
            saveProblemSentence("Karate", new GraphtyError({ code: "E_TOO_LARGE", message: "x", source: "data" })),
            "Karate could not be saved: this browser's storage for graphty is full.",
        );
        const unsupported = (reason: string): GraphtyError =>
            new GraphtyError({ code: "E_UNSUPPORTED", message: "x", source: "data", details: { reason } });
        assert.equal(
            saveProblemSentence("Karate", unsupported("no-indexeddb")),
            "Karate could not be saved: this browser does not let graphty keep projects. Save a local copy instead.",
        );
        assert.equal(
            saveProblemSentence("Karate", unsupported("storage-failed")),
            "Karate could not be saved: this browser's storage refused it. Save a local copy instead.",
        );
        assert.equal(
            saveProblemSentence("Karate", unsupported("storage-blocked")),
            "Karate could not be saved: another graphty tab is holding this browser's storage. Close it, then save again.",
        );
    });
});

describe("Recent projects' date", () => {
    it("is written as a note's time, with the year only for another year, and never breaks", () => {
        const at = new Date(2026, 9, 9, 5, 58).getTime();
        assert.equal(whenWords(at, new Date(2026, 11, 31).getTime()), "Oct 9, 5:58 AM".replaceAll(" ", "\u00a0"));
        assert.equal(whenWords(at, new Date(2027, 0, 1).getTime()), "Oct 9, 2026, 5:58 AM".replaceAll(" ", "\u00a0"));
    });

    it("leaves no word alone on a line of a kept project's row at 1440 wide", async () => {
        await page.viewport(1440, 900);
        vi.spyOn(navigator.storage, "persisted").mockResolvedValue(false);
        await keepInBrowser("friends", 20);
        render(<Workspace />);

        const row = await screen.findByRole("gridcell", { name: /^friends/ });
        const line = within(row).getByText(/^In this browser - 20 nodes - /);
        // Each word's box; words on one line share a top.
        const text = line.firstChild;
        assert.isNotNull(text);
        const tops = new Map<number, number>();
        const words = /\S+/g;
        for (
            let match = words.exec(line.textContent ?? "");
            match !== null;
            match = words.exec(line.textContent ?? "")
        ) {
            const range = document.createRange();
            range.setStart(text, match.index);
            range.setEnd(text, match.index + match[0].length);
            const top = Math.round(range.getClientRects()[0].top);
            tops.set(top, (tops.get(top) ?? 0) + 1);
        }
        assert.notInclude([...tops.values()], 1, `words per line: ${[...tops.values()].join(", ")}`);
    });

    it("says when a project was saved as a reader does", () => {
        const now = new Date(2026, 9, 17, 15, 0).getTime();
        const hour = 3600 * 1000;
        assert.equal(agoWords(now - 20_000, now), "Just now");
        assert.equal(agoWords(now - 5 * 60_000, now), "5 minutes ago");
        assert.equal(agoWords(now - 2 * hour, now), "2 hours ago");
        assert.equal(agoWords(now - 20 * hour, now), "Yesterday");
        assert.equal(agoWords(new Date(2026, 9, 9, 10, 0).getTime(), now), "Oct 9");
        assert.equal(agoWords(new Date(2025, 9, 9, 10, 0).getTime(), now), "Oct 9, 2025");
    });
});
