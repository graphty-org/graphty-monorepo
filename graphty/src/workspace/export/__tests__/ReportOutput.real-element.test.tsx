/**
 * The Export dialog's Report on the REAL graphty-element, by real input, past what
 * ExportDialog.real-element.test.tsx reads: the Image section left out, or an empty graph, writes no image, and with the legend hidden the image carries none; a
 * saved report picked again is let go, the fields keeping what it set; a file that is not a report
 * is refused by name; and an emptied row cap is a cap of none. Every file is caught where the page
 * hands it to the browser.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { afterEach, assert, describe, it, vi } from "vitest";
import { commands, page, userEvent } from "vitest/browser";

import { render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

/** The notice's toast; the workspace's status line speaks the same words. */
const TOAST = { selector: ".cm-toast-message" };

/** Where the saved reports are kept in this browser. */
const CONFIGS = "graphty.reportConfigs.v1";

/** The files the page handed the browser, by name. */
interface Saved {
    readonly name: string;
    readonly blob: Blob;
}

/**
 * Catches every download: the blob behind each object URL, named by the anchor clicked with it.
 * @returns the files saved so far.
 */
function catchDownloads(): Saved[] {
    const saved: Saved[] = [];
    const blobs = new Map<string, Blob>();
    const create = URL.createObjectURL.bind(URL);
    vi.spyOn(URL, "createObjectURL").mockImplementation((object: Blob | MediaSource) => {
        const url = create(object);
        if (object instanceof Blob) {
            blobs.set(url, object);
        }
        return url;
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
        const blob = blobs.get(this.href);
        if (this.download !== "" && blob !== undefined) {
            saved.push({ name: this.download, blob });
        }
    });
    return saved;
}

afterEach(() => {
    vi.restoreAllMocks();
    localStorage.removeItem(CONFIGS);
});

/**
 * Mounts a new project (with the legend as given) over a small ring, or over nothing, and opens
 * Export > Report.
 * @param legendShown - whether the canvas's legend shows.
 * @param ids - the ring's nodes; none leaves the graph empty.
 * @returns the Export dialog.
 */
async function openReport(legendShown = true, ids = ["a", "b", "c"]): Promise<HTMLElement> {
    await page.viewport(1440, 900);
    localStorage.removeItem(CONFIGS);
    render(<Workspace store={createWorkspaceStore({ legendShown, project: { name: "Untitled", id: 1 } })} />);
    const session = await waitFor(() => {
        const found = document.querySelector("graphty-element")?.session;
        assert.isDefined(found);
        return found;
    });
    await session.data.addNodes(ids.map((id) => ({ id })));
    await session.data.addEdges(ids.map((id, i) => ({ source: id, target: ids[(i + 1) % ids.length] })));
    await userEvent.keyboard("{Control>}e{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Export" });
    await userEvent.click(
        page
            .elementLocator(dialog)
            .getByRole("grid", { name: "What to export", exact: true })
            .getByText("Report", { exact: true }),
    );
    await within(dialog).findByRole("region", { name: "Report" });
    return dialog;
}

/**
 * Generates the report and reads the file saved.
 * @param dialog - the Export dialog.
 * @param saved - the caught downloads.
 * @returns the Markdown.
 */
async function generate(dialog: HTMLElement, saved: Saved[]): Promise<string> {
    const before = saved.length;
    await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Generate report", exact: true }));
    // Whatever the page says next, so a refusal fails here with its words.
    const notice = await screen.findByText(/./, TOAST);
    assert.strictEqual(notice.textContent, "Exported untitled_report.md");
    await waitFor(() => {
        assert.isAbove(saved.length, before);
    });
    return saved.at(-1)?.blob.text() ?? "";
}

/**
 * Runs one of the Report's "..." entries.
 * @param dialog - the Export dialog.
 * @param entry - the entry's words.
 */
async function reportMenu(dialog: HTMLElement, entry: string): Promise<void> {
    await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: /^Report settings/ }));
    await userEvent.click(page.getByRole("menuitem", { name: entry, exact: true }));
}

describe("Export: the Report, past the plain cases", () => {
    it("writes no image when the Image section is left out", async () => {
        const saved = catchDownloads();
        const dialog = await openReport();
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: /^Sections, \d+ of \d+$/ }));
        await userEvent.click(page.getByRole("menuitemcheckbox", { name: /^Image/ }));
        // Out of the list, onto the dialog's own field: the dialog stays open.
        await userEvent.click(page.elementLocator(dialog).getByRole("textbox", { name: "Title", exact: true }));
        const markdown = await generate(dialog, saved);
        assert.notInclude(markdown, "## Image");
        assert.include(markdown, "# Untitled");
    });

    it("draws the image without a legend while the legend is hidden", async () => {
        const saved = catchDownloads();
        const dialog = await openReport(false);
        const markdown = await generate(dialog, saved);
        assert.match(markdown, /## Image\n\n!\[Untitled\]\(data:image\/png;base64,[A-Za-z0-9+/=]{100,}\)/);
    });

    it("writes no image for an empty graph, with the Image section still chosen", async () => {
        const saved = catchDownloads();
        const dialog = await openReport(true, []);
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: /^Sections, \d+ of \d+$/ }));
        // Chosen, and counted as holding nothing.
        const image = await screen.findByRole("menuitemcheckbox", { name: "Image (0)" });
        assert.strictEqual(image.getAttribute("aria-checked"), "true");
        await userEvent.click(page.elementLocator(dialog).getByRole("textbox", { name: "Title", exact: true }));
        const markdown = await generate(dialog, saved);
        assert.notInclude(markdown, "## Image");
        assert.include(markdown, "# Untitled");
    });

    it("lets go of a saved report picked again, keeping its fields", async () => {
        const dialog = await openReport();
        await userEvent.type(page.elementLocator(dialog).getByRole("textbox", { name: "Title", exact: true }), "Ring");
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Save report", exact: true }));
        const savedField = within(dialog).getByRole<HTMLInputElement>("combobox", { name: "Saved" });
        assert.equal(savedField.value, "Ring");

        await userEvent.click(page.elementLocator(dialog).getByRole("combobox", { name: "Saved", exact: true }));
        await userEvent.click(page.getByRole("option", { name: "Ring", exact: true }));
        await waitFor(() => {
            assert.equal(savedField.value, "");
        });
        assert.equal(within(dialog).getByRole<HTMLInputElement>("textbox", { name: "Title" }).value, "Ring");
    });

    it("refuses a file that is not a report, by its name", async () => {
        const dialog = await openReport();
        await commands.chooseNextFile("notes.json", "application/json", '{"hello":"world"}');
        await reportMenu(dialog, "Import report...");
        await screen.findByText("notes.json is not a report", TOAST);
        assert.equal(within(dialog).getByRole<HTMLInputElement>("combobox", { name: "Saved" }).value, "");
    });

    it("takes an emptied row cap as a cap of none", async () => {
        const saved = catchDownloads();
        const dialog = await openReport();
        await reportMenu(dialog, "Tables");
        const tables = await screen.findByRole("dialog", { name: "Tables" });
        await userEvent.tripleClick(page.elementLocator(tables).getByRole("textbox", { name: "Row cap", exact: true }));
        await userEvent.keyboard("{Backspace}");
        await userEvent.keyboard("{Escape}");
        const markdown = await generate(dialog, saved);
        assert.include(markdown, "### Nodes (first 0 of 3)");
    });
});
