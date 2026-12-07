/**
 * Version 2 save files on the REAL graphty-element: Save as asks
 * for a preset, sections, copy or reference and the file's form; the whole project is kept in this
 * browser and every other choice downloads as a copy; opening a version 2 file asks which sections
 * to load first, warns of a held section, and holds a referenced source that changed until the
 * reader clicks Refresh.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { browserProjects, type GraphSession } from "@graphty/graphty-element/session";
import { afterEach, assert, beforeAll, beforeEach, describe, it, vi } from "vitest";
import { commands, type Locator, page, userEvent } from "vitest/browser";

import { watchDownloads } from "../../../test/downloads";
import { openBy } from "../../../test/open";
import { pickSample } from "../../../test/samples-dialog";
import { chosenSections, closeSections, openSections, pickSection } from "../../../test/sections-field";
import { cleanup, render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { clearRecent } from "../recent";

const SAMPLE = "Florentine families";

/**
 * Opens the sample from an empty app.
 * @returns the store and the session.
 */
async function openSample(): Promise<{ store: WorkspaceStore; session: GraphSession }> {
    const store = createWorkspaceStore();
    render(<Workspace store={store} />);
    const session = await openBy(store, () => pickSample(SAMPLE));
    return { store, session };
}

/**
 * Opens Save as with its key and waits for what the element says a save would write.
 * @returns the dialog.
 */
async function openSaveAs(): Promise<HTMLElement> {
    // A Save as the test closed through the store leaves the page a moment later, and while it is
    // there it keeps the command keys: wait until it is gone, so the dialog found is the key's.
    await waitFor(() => {
        assert.isNull(screen.queryByRole("dialog", { name: `Save ${SAMPLE} as` }));
    });
    await userEvent.keyboard("{Shift>}{Control>}s{/Control}{/Shift}");
    const dialog = await screen.findByRole("dialog", { name: `Save ${SAMPLE} as` });
    await within(dialog).findByLabelText("Sections", { exact: true });
    // Save waits for graphty-element to say whether the choice is the project or a copy.
    await waitFor(() => {
        assert.isFalse(within(dialog).getByRole<HTMLButtonElement>("button", { name: /^Save/ }).disabled);
    });
    return dialog;
}

/**
 * Picks a preset in Save as.
 * @param dialog - the dialog.
 * @param preset - the preset's name.
 */
async function choosePreset(dialog: HTMLElement, preset: string): Promise<void> {
    await pickSection(dialog, preset);
}

/**
 * The sections a downloaded full file holds.
 * @param blob - the file.
 * @returns the section keys.
 */
async function sectionsOf(blob: Blob): Promise<string[]> {
    return Object.keys((JSON.parse(await blob.text()) as { sections: Record<string, unknown> }).sections);
}

/**
 * Feeds a file to the next file picker and opens it with Open's key.
 * @param name - the file's name.
 * @param text - its contents.
 * @returns the Open dialog.
 */
async function openFile(name: string, text: string): Promise<HTMLElement> {
    await commands.chooseNextFile(name, "application/json", text);
    await userEvent.keyboard("{Control>}o{/Control}");
    return screen.findByRole("dialog", { name: `Open ${name}` });
}

/**
 * Every layer the project holds, as "name/target", sorted, so a style added twice shows.
 * @param session - the project's session.
 * @returns the layers.
 */
function styleTree(session: GraphSession): string[] {
    return session.styles
        .list()
        .map((layer) => `${layer.name}/${layer.target}`)
        .sort();
}

beforeEach(async () => {
    await clearRecent();
    for (const stored of await browserProjects.list()) {
        await browserProjects.remove(stored.id);
    }
});

afterEach(() => {
    vi.restoreAllMocks();
});

beforeAll(async () => {
    // A desktop window: the dialogs' "..." pop-overs open beside them, which needs the room.
    await page.viewport(1440, 900);
});

describe("version 2 save files", () => {
    it("saves with each preset: the whole project in this browser, the rest as copies that reopen", async () => {
        const downloads = watchDownloads();
        const { store, session } = await openSample();
        let dialog = await openSaveAs();
        // What each section holds, from the element's counts, in the Sections list.
        assert.isNotNull(within(await openSections(dialog)).getByText(/15 nodes/));
        await closeSections(dialog);

        // Everything: the whole project, kept in this browser as a version 1 file, which keeps all
        // of it (version 2 files do not hold everything yet).
        assert.deepEqual(chosenSections(dialog), ["Data", "Style", "Recipe", "Settings", "Results", "Notes", "View"]);
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Save", exact: true }));
        await waitFor(() => {
            assert.equal(store.get().notice?.message, `Saved ${SAMPLE} in this browser.`);
        });
        const [stored] = await browserProjects.list();
        assert.isFalse(session.project.dirty);
        const file = await browserProjects.get(stored.id);
        assert.strictEqual((JSON.parse((await file?.text()) ?? "{}") as { version?: number }).version, 1);
        store.set({ dialog: null });

        // Each other preset downloads a copy holding exactly its sections.
        const presets: [string, string[]][] = [
            ["Share without notes", ["data", "style", "recipe", "settings", "view"]],
            ["Starting kit", ["style", "recipe", "settings"]],
            ["Record", ["data", "recipe", "results", "view"]],
        ];
        for (const [preset, sections] of presets) {
            dialog = await openSaveAs();
            await choosePreset(dialog, preset);
            await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Save copy", exact: true }));
            await waitFor(() => {
                assert.equal(downloads.at(-1)?.name, `${SAMPLE}.graphty.json`);
            });
            assert.deepEqual(await sectionsOf(downloads[downloads.length - 1].blob), sections, preset);
            downloads.length = 0;
            store.set({ dialog: null });
        }

        // Style only, as a section file named by its section.
        dialog = await openSaveAs();
        await choosePreset(dialog, "Style only");
        // The segment's label is what a reader clicks; its radio is drawn under it.
        await userEvent.click(page.elementLocator(dialog).getByText("Section file", { exact: true }));
        assert.isNotNull(await within(dialog).findByText(`${SAMPLE}.graphty-style.json`));
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Save copy", exact: true }));
        await waitFor(() => {
            assert.equal(downloads.at(-1)?.name, `${SAMPLE}.graphty-style.json`);
        });
        const style = await downloads[0].blob.text();
        assert.strictEqual((JSON.parse(style) as { kind: string }).kind, "graphty-style");
        assert.isFalse(session.project.dirty, "a copy changes nothing saved");
        store.set({ dialog: null });
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog"), "Save as is gone, so Open's key reaches the page");
        });

        // The style file is added through its preview: what it is and what it adds. It takes the
        // place of the project's style, so opening a project's own style changes nothing.
        const layers = styleTree(session);
        await commands.chooseNextFile(`${SAMPLE}.graphty-style.json`, "application/json", style);
        await userEvent.keyboard("{Control>}o{/Control}");
        const add = await screen.findByRole("dialog", { name: `Add ${SAMPLE}.graphty-style.json` });
        assert.isNotNull(within(add).getByRole("row", { name: /^Adds \d+ layers?/ }));
        assert.isNull(within(add).queryByRole("checkbox"));
        await userEvent.click(page.elementLocator(add).getByRole("button", { name: "Add style", exact: true }));
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: `Add ${SAMPLE}.graphty-style.json` }));
        });
        await waitFor(() => {
            assert.deepEqual(styleTree(session), layers);
        });
    });

    it("keeps an Enter pressed before graphty-element answers, and saves once it does", async () => {
        const { store, session } = await openSample();
        // Hold the element's answers until the Enter is in, as a slow network would.
        let release = (): void => undefined;
        const held = new Promise<void>((resolve) => {
            release = resolve;
        });
        const describe = session.project.describe.bind(session.project);
        vi.spyOn(session.project, "describe").mockImplementation(async (options) => {
            await held;
            return describe(options);
        });
        await userEvent.keyboard("{Shift>}{Control>}s{/Control}{/Shift}");
        const dialog = await screen.findByRole("dialog", { name: `Save ${SAMPLE} as` });
        const name = (): Locator => page.elementLocator(dialog).getByRole("textbox", { name: "Name", exact: true });
        await userEvent.clear(name());
        await userEvent.type(name(), "Early enter{Enter}");
        // Waiting, and saying so: the dialog stays, its Save shows it is busy.
        await waitFor(() => {
            assert.isNotNull(within(dialog).getByRole("button", { name: "Save" }).closest("[data-loading]"));
        });
        assert.isNotNull(screen.queryByRole("dialog"));
        release();
        await waitFor(() => {
            assert.equal(store.get().notice?.message, "Saved Early enter in this browser.");
            assert.isNull(screen.queryByRole("dialog"));
        });
        assert.isFalse(session.project.dirty);
    });

    it("says the project cannot be saved when graphty-element cannot tell whether Save keeps the project", async () => {
        const { store, session } = await openSample();
        // The first answer (what each section holds) comes; the verdict for the choice fails.
        const describe = session.project.describe.bind(session.project);
        vi.spyOn(session.project, "describe").mockImplementation((options) =>
            options?.sections === undefined ? describe(options) : Promise.reject(new Error("describe failed")),
        );
        await userEvent.keyboard("{Shift>}{Control>}s{/Control}{/Shift}");
        await waitFor(() => {
            assert.deepEqual(store.get().notice, {
                message: "This project cannot be saved as a version 2 file.",
                error: true,
            });
            assert.isNull(screen.queryByRole("dialog"));
        });
    });

    it("downloads a whole-project local copy as version 1, and reopens the project kept in this browser whole", async () => {
        const downloads = watchDownloads();
        const { store } = await openSample();
        const dialog = await openSaveAs();
        assert.isNotNull(within(dialog).getByText("Sources"));
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Save", exact: true }));
        await waitFor(() => {
            assert.equal(store.get().notice?.message, `Saved ${SAMPLE} in this browser.`);
        });
        store.set({ dialog: null });

        await userEvent.click(page.getByRole("button", { name: "Main menu", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Save local copy...", exact: true }));
        await waitFor(() => {
            assert.equal(downloads.at(-1)?.name, `${SAMPLE}.graphty.json`);
        });
        const copy = JSON.parse(await downloads[0].blob.text()) as { version?: number };
        assert.strictEqual(copy.version, 1, "as Save keeps it: nothing a version 2 file cannot hold yet is lost");

        await userEvent.click(page.getByRole("button", { name: "Main menu", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Back to start", exact: true }));
        store.set({ notice: null });
        await userEvent.click(page.getByRole("gridcell", { name: new RegExp(`^${SAMPLE}`) }));
        await waitFor(() => {
            assert.equal(store.get().notice?.message, `Opened ${SAMPLE}`);
        });
        assert.notMatch(store.get().notice?.message ?? "", /did not come back/);
    });

    it("warns of a held section before opening, and reports it kept", async () => {
        const { store, session } = await openSample();
        const { text } = await session.project.save({ format: 2, markSaved: false });
        const file = JSON.parse(text) as { sections: Record<string, Record<string, unknown>> };
        file.sections.style.version = 99;

        const open = await openFile("held.graphty.json", JSON.stringify(file));
        assert.isNotNull(within(open).getByText("Style: Version 99, newer than this release"));
        assert.notInclude(chosenSections(open), "Style", "a held section starts unchosen");
        assert.include(chosenSections(open), "Data");
        assert.isNotNull(within(await openSections(open)).getByText("Held"));
        await closeSections(open);
        await pickSection(open, "Style");
        await userEvent.click(page.elementLocator(open).getByRole("button", { name: "Open", exact: true }));

        const report = await screen.findByRole("dialog", { name: /^Opened / });
        const kept = within(report)
            .getAllByRole("row", { name: /^Style/ })
            .filter((row) => within(row).queryByText("Kept as opened") !== null);
        assert.lengthOf(kept, 1);
        await userEvent.click(page.elementLocator(report).getByRole("button", { name: "Done", exact: true }));
        assert.isNull(store.get().dialog);
        assert.strictEqual(session.data.nodes().length, 15);
    });

    it("holds a located file that changed since the save, and builds it when the reader clicks Refresh", async () => {
        const { store, session } = await openSample();
        await session.data.import(
            { type: "csv", config: { data: "source,target\nAva,Ben\n" }, name: "friends.csv" },
            { mode: "replace" },
        );
        const [source] = (await session.project.describe()).sources.filter((each) => each.kind === "file");
        const { text } = await session.project.save({
            format: 2,
            markSaved: false,
            embed: { [source.id]: "referenced" },
            paths: { [source.id]: "friends.csv" },
        });

        const open = await openFile("friends.graphty.json", text);
        await commands.chooseNextFile("friends-new.csv", "text/csv", "source,target\nAva,Ben\nBen,Cara\n");
        // The referenced sources are behind "...", in a pop-over beside the dialog; each local one
        // has its file picker. The sample's file also holds runs, so "..." opens a menu of the two.
        await userEvent.click(
            page.elementLocator(open).getByRole("button", { name: "More for this file", exact: true }),
        );
        await userEvent.click(page.getByRole("menuitem", { name: "Referenced sources", exact: true }));
        const sources = await screen.findByRole("dialog", { name: "Referenced sources" });
        await userEvent.click(page.elementLocator(sources).getByRole("button", { name: "Locate...", exact: true }));
        await within(sources).findByText("friends-new.csv");
        await userEvent.click(page.elementLocator(open).getByRole("button", { name: "Open", exact: true }));
        const discard = await screen.findByRole("dialog", { name: "Discard unsaved changes?" });
        await userEvent.click(page.elementLocator(discard).getByRole("button", { name: "Discard", exact: true }));

        const report = await screen.findByRole("dialog", { name: /^Opened / });
        const row = within(report).getByRole("row", { name: /^friends\.csv/ });
        assert.isNotNull(within(row).getByText("Held"));
        assert.isNotNull(within(row).getByText("Changed since saved"));
        assert.strictEqual(session.data.nodes().length, 0, "held: built without it until Refresh");
        assert.match(store.get().notice?.message ?? "", /^Opened /);

        await userEvent.click(
            page.elementLocator(row).getByRole("button", { name: "Refresh friends.csv", exact: true }),
        );
        await within(row).findByText("Refreshed");
        assert.strictEqual(session.data.nodes().length, 3, "the located file's rows");
    });
});

describe("version 2 save files, a style file on other data", () => {
    it("maps the style file's column to the open data's before adding it", async () => {
        const { session } = await openSample();
        const payments = "source,target,amount\nAva,Ben,900\nBen,Cara,20\n";
        await session.data.import(
            { type: "csv", config: { data: payments }, name: "payments.csv" },
            { mode: "replace" },
        );
        await session.styles.add({
            name: "Big payments",
            target: "edge",
            selector: { match: "expression", where: "data.amount > `500`" },
            set: { "edge.color": "#c62828" },
        });
        const { text } = await session.project.save({
            format: 2,
            sections: ["style"],
            form: "section",
            markSaved: false,
        });
        await session.styles.remove(session.styles.list().find((layer) => layer.name === "Big payments")?.id ?? "");
        const renamed = payments.replace("amount", "amount_usd");
        await session.data.import({ type: "csv", config: { data: renamed }, name: "usd.csv" }, { mode: "replace" });

        await commands.chooseNextFile("kit.graphty-style.json", "application/json", text);
        await userEvent.keyboard("{Control>}o{/Control}");
        const add = await screen.findByRole("dialog", { name: "Add kit.graphty-style.json" });
        const missing = within(add).getByRole("row", { name: /^amount/ });
        assert.isNotNull(within(missing).getByText("Missing"));
        await userEvent.click(page.elementLocator(add).getByRole("button", { name: "Map columns", exact: true }));
        const map = await screen.findByRole("dialog", { name: "Map kit.graphty-style.json" });
        await userEvent.click(page.elementLocator(map).getByLabelText("Open column for amount", { exact: true }));
        await userEvent.click(page.getByRole("option", { name: "amount_usd", exact: true }));
        await userEvent.click(page.elementLocator(map).getByRole("button", { name: "Back", exact: true }));
        const back = await screen.findByRole("dialog", { name: "Add kit.graphty-style.json" });
        await within(within(back).getByRole("row", { name: /^amount/ })).findByText("Mapped");
        await userEvent.click(page.elementLocator(back).getByRole("button", { name: "Add style", exact: true }));
        await waitFor(() => {
            const layer = session.styles.list().find((each) => each.name === "Big payments");
            assert.deepEqual(layer?.selector, { match: "expression", where: "data.amount_usd > `500`" });
        });
    });
});

describe("version 2 save files, a saved style on new data", () => {
    /**
     * Saves Florentine families' style, with a red layer of its own, as a style file, then opens
     * Marvel films in a fresh app.
     * @returns the style file, its style tree, and Marvel films' session.
     */
    async function saveStyleThenOpenOther(): Promise<{ text: string; saved: string[]; session: GraphSession }> {
        const first = (await openSample()).session;
        await first.styles.add({
            name: "Saved red",
            target: "node",
            selector: { match: "everything" },
            set: { "node.color": "#c62828" },
        });
        const { text } = await first.project.save({
            format: 2,
            sections: ["style"],
            form: "section",
            markSaved: false,
        });
        const saved = styleTree(first);
        cleanup();
        const store = createWorkspaceStore();
        render(<Workspace store={store} />);
        return { text, saved, session: await openBy(store, () => pickSample("Marvel films")) };
    }

    /**
     * Opens the style file onto the open graph through Open's key and its Add dialog.
     * @param text - the style file.
     * @param replace - whether "Replace this graph's style" stays on.
     */
    async function addStyleFile(text: string, replace: boolean): Promise<void> {
        await commands.chooseNextFile("mine.graphty-style.json", "application/json", text);
        await userEvent.keyboard("{Control>}o{/Control}");
        const add = await screen.findByRole("dialog", { name: "Add mine.graphty-style.json" });
        const name = "Replace this graph's style";
        const checked = (): boolean =>
            within(screen.getByRole("dialog", { name: "Add mine.graphty-style.json" })).getByRole<HTMLInputElement>(
                "switch",
                { name },
            ).checked;
        assert.isTrue(checked(), "a style file replaces by default");
        if (!replace) {
            await userEvent.click(page.elementLocator(add).getByRole("switch", { name, exact: true }));
            await waitFor(() => {
                assert.isFalse(checked());
            });
        }
        await userEvent.click(page.elementLocator(add).getByRole("button", { name: "Add style", exact: true }));
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "Add mine.graphty-style.json" }));
        });
    }

    it("gives the new data exactly the saved style, each starting row once", async () => {
        const { text, saved, session } = await saveStyleThenOpenOther();
        await addStyleFile(text, true);
        await waitFor(() => {
            assert.include(styleTree(session), "Saved red/node");
        });
        assert.deepEqual(styleTree(session), saved);
    });

    it("adds the saved style beside the open one when the reader turns Replace off", async () => {
        const { text, session } = await saveStyleThenOpenOther();
        const before = styleTree(session);
        await addStyleFile(text, false);
        await waitFor(() => {
            assert.include(styleTree(session), "Saved red/node");
        });
        // The open graph's rows stay beside the file's. The default look is the floor under both,
        // so the file's Everything row takes the place of the open one rather than stacking a second.
        assert.includeMembers(styleTree(session), before);
        assert.lengthOf(
            styleTree(session).filter((row) => row === "Everything/node"),
            1,
        );
    });
});

describe("version 2 save files, a recipe file on new data", () => {
    it("applies a saved recipe's runs to the open data by default", async () => {
        const { session } = await openSample();
        await session.runs.start("degree", undefined, { as: "lab__deg", style: false });
        await waitFor(() => {
            assert.isDefined(session.runs.get("lab__deg"));
        });
        const { text } = await session.project.save({
            format: 2,
            sections: ["recipe"],
            form: "section",
            markSaved: false,
        });
        await session.undo();
        await waitFor(() => {
            assert.isUndefined(session.runs.get("lab__deg"), "the run is gone before the recipe opens");
        });

        await commands.chooseNextFile("steps.graphty-recipe.json", "application/json", text);
        await userEvent.keyboard("{Control>}o{/Control}");
        const add = await screen.findByRole("dialog", { name: "Add steps.graphty-recipe.json" });
        // A recipe file holds no data: it is applied to the open data unless the reader says not to.
        assert.isTrue(within(add).getByRole<HTMLInputElement>("switch", { name: "Apply recipe to this data" }).checked);
        await userEvent.click(page.elementLocator(add).getByRole("button", { name: "Add recipe", exact: true }));
        await waitFor(() => {
            assert.isDefined(session.runs.get("lab__deg"), "the recipe's run ran on the open data");
        });
    });
});

describe("version 2 save files, a recipe saved on one graph and opened on another", () => {
    it("runs the recipe's PageRank and circle layout on the graph it is opened on", async () => {
        const downloads = watchDownloads();
        const store = createWorkspaceStore();
        render(<Workspace store={store} />);
        const first = await openBy(store, () => pickSample("Les Miserables"));
        await first.runs.start("pagerank", undefined, { style: false });
        await first.layout.set("circular");
        await waitFor(() => {
            assert.isTrue(first.runs.list().some((run) => run.algorithm === "pagerank" && run.status === "succeeded"));
        });

        // Save as... > Recipe only, downloaded as a copy.
        await userEvent.keyboard("{Shift>}{Control>}s{/Control}{/Shift}");
        const dialog = await screen.findByRole("dialog", { name: /^Save .* as$/ });
        await within(dialog).findByLabelText("Sections", { exact: true });
        await choosePreset(dialog, "Recipe only");
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Save copy", exact: true }));
        await waitFor(() => {
            assert.lengthOf(downloads, 1);
        });
        const { name, blob } = downloads[0];
        assert.deepEqual(await sectionsOf(blob), ["recipe"]);
        store.set({ dialog: null });

        // Back to start, leaving Les Miserables, then Florentine families.
        await userEvent.click(page.getByRole("button", { name: "Main menu", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Back to start", exact: true }));
        // The run left unsaved changes: discard them.
        const discard = await screen.findByRole("dialog", { name: "Discard unsaved changes?" });
        await userEvent.click(page.elementLocator(discard).getByRole("button", { name: "Discard", exact: true }));
        const second = await openBy(store, () => pickSample(SAMPLE));
        assert.isFalse(second.runs.list().some((run) => run.algorithm === "pagerank"));

        // The saved recipe, opened with Open's key and the dialog's own choices.
        const open = await openFile(name, await blob.text());
        await userEvent.click(page.elementLocator(open).getByRole("button", { name: "Open", exact: true }));
        await waitFor(() => {
            const run = second.runs.list().find((each) => each.algorithm === "pagerank");
            assert.isDefined(run, "the recipe's PageRank ran");
            assert.isTrue(second.results.has(run?.id ?? ""), "PageRank results are on the new graph's nodes");
            assert.strictEqual(second.layout.id, "circular");
        });
    });
});
