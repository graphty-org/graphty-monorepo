/**
 * Open recent in the main menu and saves that fail, on the REAL graphty-element: a project no
 * longer kept in this browser, a remembered file that can no longer be read (with Locate... on the
 * notice), a remembered file the browser keeps no handle to, a second Save the browser refuses and
 * a Save local copy... the browser cannot download. Every answer is a click or a key.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { browserProjects } from "@graphty/graphty-element/session";
import { afterEach, assert, beforeAll, beforeEach, describe, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withoutFeatures } from "../../../test/features";
import { openSampleFromStart } from "../../../test/open";
import { screen, waitFor } from "../../../test/test-utils";
import type { WorkspaceStore } from "../../state/store";
import { clearRecent, refreshStored, rememberRecent } from "../recent";

// A located data file opens the join screen only with sources and steps off: on, it is staged.
withoutFeatures(["source-steps"]);

/** A small edge list. */
const FRIENDS_CSV = "source,target\nann,bob\nbob,cy\n";

/**
 * A file handle as the browser hands one out, over `file`.
 * @param file - the file it reads, or null for a file that has moved.
 * @returns the handle.
 */
function handleOf(file: File | null): FileSystemFileHandle {
    return {
        kind: "file",
        name: file?.name ?? "moved.csv",
        getFile: () =>
            file === null
                ? Promise.reject(new DOMException("A requested file could not be found.", "NotFoundError"))
                : Promise.resolve(file),
    } as unknown as FileSystemFileHandle;
}

/**
 * Opens the main menu's Open recent submenu and clicks the entry named `name`.
 * @param name - the entry's name.
 */
async function openRecentFromMenu(name: string): Promise<void> {
    await userEvent.click(page.getByRole("button", { name: "Main menu", exact: true }));
    await userEvent.hover(page.getByRole("menuitem", { name: "Open recent", exact: true }));
    await userEvent.click(page.getByRole("menuitem", { name: new RegExp(`^${name}`) }));
}

/**
 * Where a Save as that has not answered is waiting, for its failure message (issue #11918: a first
 * Save as once waited out the hang guard with no notice). Read from what the page shows: the
 * dialogs open, whether Save as has graphty-element's first answer (its Sections field shows once
 * `project.describe()` settles: not shown means that import or answer never came), and whether Save
 * is busy (a save under way, or one waiting for that answer). Busy with the Sections shown, the
 * write never settled. A blocked browser storage needs no line here: graphty-element rejects it
 * with a code, which the notice then shows.
 * @param store - the workspace store.
 * @returns one line naming the step.
 */
function pendingSaveStep(store: WorkspaceStore): string {
    const open = screen.queryAllByRole("dialog");
    const dialogs = open.map(
        (each) => document.getElementById(each.getAttribute("aria-labelledby") ?? "")?.textContent ?? "unnamed",
    );
    // queryAll throughout: a probe for a failure message must never throw.
    const saves = screen.queryAllByRole("button", { name: /^Save( copy)?$/ });
    return [
        `dialogs open: ${JSON.stringify(dialogs)}`,
        `store dialog: ${JSON.stringify(store.get().dialog)}`,
        `Sections shown (describe() answered): ${String(open.some((each) => each.textContent?.includes("Sections")))}`,
        `Save busy: ${JSON.stringify(saves.map((each) => each.hasAttribute("data-loading")))}`,
    ].join("; ");
}

/**
 * Save as through Control+S, keeping the project's name, until the project is kept in this browser.
 * It waits for the save's notice, whatever it says, and then checks its words, so a save that
 * reports a problem fails with what the notice says instead of waiting for words that never come,
 * and then waits for Save as to close.
 * @param store - the workspace store the notice is shown from.
 */
async function saveInBrowser(store: WorkspaceStore): Promise<void> {
    const before = store.get().notice;
    await userEvent.keyboard("{Control>}s{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Save Florentine families as" });
    await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Save", exact: true }));
    await waitFor(() => {
        const { notice } = store.get();
        assert.isTrue(notice !== null && notice !== before, `no notice yet; ${pendingSaveStep(store)}`);
    });
    assert.deepEqual(store.get().notice, { message: "Saved Florentine families in this browser." });
    // The notice comes before Save as has finished; a key pressed while it is still open goes to it.
    await waitFor(() => {
        assert.isNull(screen.queryByRole("dialog"));
    });
}

// Wide enough that the notice, with Locate..., clears the side panels.
beforeAll(async () => {
    await page.viewport(1440, 900);
});

beforeEach(async () => {
    await clearRecent();
});

afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await clearRecent();
});

describe("Open recent in the main menu", () => {
    it("says a project is no longer kept in this browser once it was cleared", async () => {
        const { store } = await openSampleFromStart("Florentine families");
        await saveInBrowser(store);
        // Cleared elsewhere (another tab, the browser's own storage settings) after the list was read.
        const [kept] = await browserProjects.list();
        await browserProjects.remove(kept.id);

        await openRecentFromMenu("Florentine families");
        await waitFor(() => {
            assert.deepEqual(store.get().notice, {
                message: "Florentine families is no longer kept in this browser.",
                error: true,
            });
        });
    });

    it("says a remembered file can no longer be read, and Locate... on the notice adds the picked file", async () => {
        const { store } = await openSampleFromStart("Florentine families");
        await rememberRecent({ id: "moved", name: "Friends study", nodes: 3, at: Date.now(), handle: handleOf(null) });
        await refreshStored();

        await openRecentFromMenu("Friends study");
        await screen.findByRole("button", { name: "Locate..." });
        assert.equal(store.get().notice?.message, "Friends study can no longer be read.");

        const picked = new File([FRIENDS_CSV], "friends.csv", { type: "text/csv" });
        vi.stubGlobal("showOpenFilePicker", () => Promise.resolve([handleOf(picked)]));
        await userEvent.click(page.getByRole("button", { name: "Locate...", exact: true }));
        // A data file into a graph that holds data: the join screen, as File... adds it.
        assert.isNotNull(await screen.findByRole("region", { name: "Join friends.csv" }));
        assert.equal(store.get().project?.name, "Florentine families");
    });

    it("asks for a remembered file the browser keeps no handle to, and a canceled picker changes nothing", async () => {
        const { store } = await openSampleFromStart("Florentine families");
        await rememberRecent({ id: "lost", name: "Friends study", nodes: 3, at: Date.now() });
        const picker = vi.fn(() => Promise.reject(new DOMException("The user aborted a request.", "AbortError")));
        vi.stubGlobal("showOpenFilePicker", picker);

        await openRecentFromMenu("Friends study");
        await waitFor(() => {
            assert.equal(picker.mock.calls.length, 1);
        });
        assert.equal(store.get().project?.name, "Florentine families");
        assert.isNull(store.get().notice);
    });
});

describe("saves the browser refuses", () => {
    it("says why a second Save did not keep the project, and the project stays unsaved", async () => {
        const { session, store } = await openSampleFromStart("Florentine families");
        await saveInBrowser(store);
        await session.styles.add({
            name: "Later",
            target: "node",
            selector: { match: "everything" },
            set: { "node.size": 2 },
        });
        assert.isTrue(session.project.dirty);

        vi.stubGlobal("indexedDB", undefined);
        await userEvent.keyboard("{Control>}s{/Control}");
        await waitFor(() => {
            assert.deepEqual(store.get().notice, {
                message:
                    "Florentine families could not be saved: this browser does not let graphty keep projects. Save a local copy instead.",
                error: true,
            });
        });
        assert.isNull(screen.queryByRole("dialog"), "a kept project saves again without Save as");
        assert.isTrue(session.project.dirty);
    });

    it("says why a first Save as did not keep the project, and the project keeps its name", async () => {
        const { session, store } = await openSampleFromStart("Florentine families");
        const before = session.project.name;
        await userEvent.keyboard("{Control>}s{/Control}");
        const dialog = await screen.findByRole("dialog", { name: "Save Florentine families as" });
        await waitFor(() => {
            assert.isFalse(
                page
                    .elementLocator(dialog)
                    .getByRole("button", { name: "Save", exact: true })
                    .element()
                    .hasAttribute("disabled"),
            );
        });
        vi.stubGlobal("indexedDB", undefined);
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Save", exact: true }));
        await waitFor(() => {
            assert.deepEqual(store.get().notice, {
                message:
                    "Florentine families could not be saved: this browser does not let graphty keep projects. Save a local copy instead.",
                error: true,
            });
        });
        assert.strictEqual(session.project.name, before);
    });

    it("says a local copy could not be saved when the browser cannot download it", async () => {
        const { store } = await openSampleFromStart("Florentine families");
        vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
            throw new DOMException("Downloads are blocked.", "SecurityError");
        });

        await userEvent.click(page.getByRole("button", { name: "Main menu", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Save local copy...", exact: true }));
        await waitFor(() => {
            assert.deepEqual(store.get().notice, {
                message: "A copy of Florentine families could not be saved.",
                error: true,
            });
        });
    });
});
