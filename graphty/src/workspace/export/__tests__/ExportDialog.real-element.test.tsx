/**
 * Tier 1 task T13, "Save a picture and the numbers", on the REAL graphty-element: in a new
 * project, load a graph, run Degree, then Export > Data saves the node table whose result headers are the run's result paths. Every file is
 * caught where the page hands it to the browser (the object URL and the anchor's click).
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { afterEach, assert, describe, it, vi } from "vitest";
import { cdp, commands, page, userEvent } from "vitest/browser";

import { render, screen, waitFor, within } from "../../../test/test-utils";
import { Workspace } from "../../Workspace";

/** The notice's toast; the workspace's status line speaks the same words. */
const TOAST = { selector: ".cm-toast-message" };

const NODES = Array.from({ length: 6 }, (_, i) => ({ id: `n${String(i)}` }));
const EDGES = [
    ...NODES.map((node, i) => ({ source: node.id, target: NODES[(i + 1) % NODES.length].id })),
    { source: "n0", target: "n3" },
];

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
});

/**
 * Opens the Report's Sections drop-down, its face "N of M".
 * @param dialog - the Export dialog.
 * @returns the open list of sections.
 */
async function openSections(dialog: HTMLElement): Promise<HTMLElement> {
    await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: /^Sections, \d+ of \d+$/ }));
    return screen.findByRole("menu", { name: /^Sections/ });
}

/**
 * Runs one of the Report's "..." entries: a group opens its pop-over beside the dialog.
 * @param dialog - the Export dialog.
 * @param entry - the menu entry's words.
 */
async function reportMenu(dialog: HTMLElement, entry: string): Promise<void> {
    await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: /^Report settings/ }));
    await userEvent.click(page.getByRole("menuitem", { name: entry, exact: true }));
}

/**
 * Mounts a new project, loads the six nodes (each with a score) and runs Degree.
 * @returns the element's session.
 */
async function openScoredGraph(): Promise<GraphSession> {
    render(<Workspace initialState={{ project: { name: "Untitled", id: 1 } }} />);
    let session: GraphSession | undefined;
    await waitFor(() => {
        session = document.querySelector("graphty-element")?.session;
        assert.isDefined(session);
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    await session.data.addNodes(NODES.map((node, i) => ({ ...node, score: i })));
    await session.data.addEdges(EDGES);
    await session.runs.start("degree");
    return session;
}

/** The outputs Export... lists, in the list's order. */
const OUTPUTS = ["Data", "Report", "Styles", "Recipe", "Project"];

/**
 * Mod+E, and checks every output is listed.
 * @param names - the outputs the list should hold.
 * @returns the dialog.
 */
async function openExport(names: readonly string[] = OUTPUTS): Promise<HTMLElement> {
    await userEvent.keyboard("{Control>}e{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Export" });
    const outputs = within(dialog).getByRole("grid", { name: "What to export" });
    for (const name of names) {
        assert.isNotNull(within(outputs).getByText(name), `${name} is listed`);
    }
    return dialog;
}

/**
 * Picks an output from the dialog's list.
 * @param dialog - the dialog.
 * @param name - the output.
 */
async function pick(dialog: HTMLElement, name: string): Promise<void> {
    await userEvent.click(
        page
            .elementLocator(dialog)
            .getByRole("grid", { name: "What to export", exact: true })
            .getByText(name, { exact: true }),
    );
}

describe("Export: save a picture and the numbers (task T13)", () => {
    it("saves the node table with the run's result columns", async () => {
        const saved = catchDownloads();
        // A new, empty project; the graph goes in through the element's session.
        render(<Workspace initialState={{ project: { name: "Untitled", id: 1 } }} />);
        let session: GraphSession | undefined;
        await waitFor(() => {
            session = document.querySelector("graphty-element")?.session;
            assert.isDefined(session);
        });
        if (session === undefined) {
            throw new Error("the element never came up");
        }
        await session.data.addNodes(NODES);
        await session.data.addEdges(EDGES);
        await session.runs.start("degree");
        const [root] = session.results.roots;
        assert.isDefined(root, "Degree published a result");

        // Data: the node table, one row per node, every result headed by its result path.
        await userEvent.keyboard("{Control>}e{/Control}");
        const again = await screen.findByRole("dialog", { name: "Export" });
        await pick(again, "Data");
        const header = session.results.path(root.runId, "value");
        // The preview and the saved file both wait on exportGraph, which first waits for the
        // element's whole operation queue to drain: wait on what they show, with no deadline of
        // their own, so the test's timeout is the only backstop (#3021).
        const preview = within(again).getByLabelText("Preview of the exported data");
        await waitFor(() => {
            assert.notMatch(preview.textContent ?? "", /^(Writing the preview|Waiting on)/);
        });
        assert.include(preview.textContent, header);
        // CSV holds no styles, as Format says: Export saves at once.
        await userEvent.click(page.elementLocator(again).getByRole("button", { name: "Export", exact: true }));
        await screen.findByText("Exported untitled_nodes.csv", TOAST);
        const table = saved.find(({ name }) => name === "untitled_nodes.csv");
        assert.isDefined(table, "the table was saved");
        const lines = (await table?.blob.text())?.trim().split(/\r?\n/) ?? [];
        assert.include(lines[0], header, "the result column is headed by its result path");
        assert.lengthOf(lines, NODES.length + 1, "one row per node, under one header");
    });

    it("saves a graph with text ids as GML, and a Cytoscape session as its zip file", async () => {
        const saved = catchDownloads();
        render(<Workspace initialState={{ project: { name: "Untitled", id: 1 } }} />);
        let session: GraphSession | undefined;
        await waitFor(() => {
            session = document.querySelector("graphty-element")?.session;
            assert.isDefined(session);
        });
        if (session === undefined) {
            throw new Error("the element never came up");
        }
        await session.data.addNodes(NODES);
        await session.data.addEdges(EDGES);

        for (const [label, file, sniff] of [
            ["GML", "untitled_graph.gml", /^\s*(Creator|graph)/],
            ["Cytoscape Session", "untitled_graph.cys", /^PK/],
        ] as const) {
            await userEvent.keyboard("{Control>}e{/Control}");
            const dialog = await screen.findByRole("dialog", { name: "Export" });
            await userEvent.click(
                page
                    .elementLocator(dialog)
                    .getByRole("grid", { name: "What to export", exact: true })
                    .getByText("Data", { exact: true }),
            );
            await userEvent.click(page.elementLocator(dialog).getByRole("combobox", { name: "Format", exact: true }));
            await userEvent.click(page.getByRole("option", { name: label, exact: true }));
            await waitFor(() => {
                assert.notMatch(
                    within(dialog).getByLabelText("Preview of the exported data").textContent ?? "",
                    /^(Writing the preview|Waiting on)/,
                );
            });
            assert.isNull(within(dialog).queryByRole("alert"), "the file can be written");
            await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Export", exact: true }));
            await screen.findByText(`Exported ${file}`, TOAST);
            // The graph has no layers of its own, so nothing about its styles is lost: no warning.
            assert.isNull(screen.queryByRole("alertdialog"));
            const blob = saved.find(({ name }) => name === file)?.blob;
            assert.isDefined(blob, `${file} was saved`);
            const head = new TextDecoder("latin1").decode(new Uint8Array(await blob.arrayBuffer()).slice(0, 16));
            assert.match(head, sniff);
        }
    });

    it("writes what is shown, the layers alone and a recipe without node ids (flow 10)", async () => {
        const saved = catchDownloads();
        const session = await openScoredGraph();
        // A filter that keeps 4 of the 6 nodes (scores 2 to 5).
        await session.visibility.set({ kind: "threshold", path: "data.score", above: 1.5 });

        // Data, Shown 4 of 6: four node rows under one header.
        let dialog = await openExport();
        await pick(dialog, "Data");
        await userEvent.click(page.elementLocator(dialog).getByRole("combobox", { name: "Scope", exact: true }));
        await userEvent.click(page.getByRole("option", { name: "Shown 4 of 6", exact: true }));
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Export", exact: true }));
        await screen.findByText("Exported untitled_nodes.csv", TOAST);
        const table = saved.find(({ name }) => name === "untitled_nodes.csv");
        const rows = (await table?.blob.text())?.trim().split(/\r?\n/) ?? [];
        assert.lengthOf(rows, 4 + 1, "the shown nodes, under one header");

        // Styles: a style file of layers only.
        dialog = await openExport();
        await pick(dialog, "Styles");
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Export", exact: true }));
        await screen.findByText("Exported untitled_styles.style.json", TOAST);
        const styles = JSON.parse(
            (await saved.find(({ name }) => name === "untitled_styles.style.json")?.blob.text()) ?? "{}",
        ) as Record<string, unknown>;
        assert.equal(styles.kind, "graphty-style");
        assert.isArray(styles.layers);
        assert.notProperty(styles, "nodes");
        assert.notProperty(styles, "data");

        // Recipe: names the score column, never a node id.
        dialog = await openExport();
        await pick(dialog, "Recipe");
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Export", exact: true }));
        await screen.findByText("Exported untitled_recipe.json", TOAST);
        const recipe = (await saved.find(({ name }) => name === "untitled_recipe.json")?.blob.text()) ?? "";
        assert.include(recipe, '"score"');
        for (const node of NODES) {
            assert.notInclude(recipe, `"${node.id}"`, "no node id in the recipe");
        }
    });

    it("counts a layer the recipe leaves out, and saves the whole project with its counts", async () => {
        const saved = catchDownloads();
        const session = await openScoredGraph();
        // A layer that names its nodes one by one: a recipe names columns, never nodes.
        await session.styles.add({
            name: "Picked",
            target: "node",
            selector: { match: "ids", nodes: ["n0"] },
            set: { "node.color": "#d55e00" },
        });
        await session.styles.settled();

        // Recipe: the layer is counted as left out.
        let dialog = await openExport();
        await pick(dialog, "Recipe");
        await within(dialog).findByText("Left out 1");
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Cancel", exact: true }));
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "Export" }));
        });

        // Project: its node, edge and layer counts, no preview, and the whole project file.
        dialog = await openExport();
        await pick(dialog, "Project");
        await within(dialog).findByText("Nodes 6");
        assert.isNotNull(within(dialog).getByText("Edges 7"));
        assert.isNotNull(within(dialog).getByText(`Layers ${String(session.styles.list().length)}`));
        assert.isNull(within(dialog).queryByLabelText("Preview of the project file"), "a project has no preview");
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Export", exact: true }));
        await screen.findByText("Exported untitled.graphty.json", TOAST);
        const file = saved.find(({ name }) => name === "untitled.graphty.json");
        assert.isDefined(file, "the project file is saved");
        assert.include((await file?.blob.text()) ?? "", '"Picked"', "the file holds the layer the recipe left out");
    });

    it("closes only the format's settings on Escape, leaving the dialog open", async () => {
        await openScoredGraph();
        const dialog = await openExport();
        await pick(dialog, "Data");
        await userEvent.click(page.elementLocator(dialog).getByRole("combobox", { name: "Format", exact: true }));
        await userEvent.click(page.getByRole("option", { name: /CSV/ }).nth(0));
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: /^Format settings/ }));
        await userEvent.click(page.getByRole("menuitem", { name: "File", exact: true }));
        await screen.findByRole("dialog", { name: "File" });
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "File" }));
        });
        assert.isNotNull(screen.queryByRole("dialog", { name: "Export" }), "the dialog stays open");
    });

    it("writes a report of the chosen sections with the reader's words, and the data issues as JSON and CSV", async () => {
        const saved = catchDownloads();
        const session = await openScoredGraph();
        // Two more nodes: a padded name, fixed below (a data change), and two spellings of one team, left open.
        await session.data.addNodes([
            { id: "n6", name: " Ann ", team: "Acme" },
            { id: "n7", name: "Ben", team: "ACME" },
            { id: "n8", name: "Cy", team: "Acme" },
        ]);
        const padded = session.data.issues().find((issue) => issue.code === "padded-space");
        assert.isDefined(padded, "the padded name is an issue");
        if (padded !== undefined) {
            await session.data.fix(padded, "trim");
        }
        session.notes.add({ text: "n0 starts the ring", targets: [{ node: "n0" }] });

        const dialog = await openExport();
        await pick(dialog, "Report");
        const sections = await openSections(dialog);
        assert.isNotNull(within(sections).getByRole("menuitemcheckbox", { name: "Notes (1)" }));
        assert.isNotNull(within(sections).getByRole("menuitemcheckbox", { name: "Methods (1)" }));
        assert.isNotNull(within(sections).getByRole("menuitemcheckbox", { name: "Data changes (1)" }));
        // Data tables left out; a title, a row cap of 2, and the reader's own summary and findings.
        await userEvent.click(page.elementLocator(sections).getByRole("menuitemcheckbox", { name: /^Data tables/ }));
        await userEvent.type(
            page.elementLocator(dialog).getByRole("textbox", { name: "Title", exact: true }),
            "Ring study",
        );
        await userEvent.type(
            page.elementLocator(dialog).getByRole("textbox", { name: "Summary", exact: true }),
            "A ring of six.",
        );
        await userEvent.type(
            page.elementLocator(dialog).getByRole("textbox", { name: "Findings", exact: true }),
            "Every node has degree two.",
        );
        await userEvent.click(
            page.elementLocator(dialog).getByRole("button", { name: "Generate report", exact: true }),
        );
        await screen.findByText("Exported untitled_report.md", TOAST);
        const report = (await saved.find(({ name }) => name === "untitled_report.md")?.blob.text()) ?? "";
        assert.include(report, "# Ring study");
        assert.include(report, "## Summary\n\nA ring of six.");
        assert.include(report, "## Findings\n\nEvery node has degree two.");
        assert.include(report, "n0 starts the ring");
        assert.include(report, "## Validation report");
        assert.include(report, "## Data changes");
        assert.include(report, "trimmed");
        assert.include(report, "## Methods");
        assert.include(report, "- Algorithm: degree");
        assert.notInclude(report, "## Data tables", "a section left out is not in the report");

        // The choices stay while the workspace is mounted; tables back on, capped at 2 rows.
        const again = await openExport();
        await pick(again, "Report");
        assert.equal(
            (await within(again).findByRole<HTMLInputElement>("textbox", { name: "Title" })).value,
            "Ring study",
        );
        await userEvent.click(
            page.elementLocator(await openSections(again)).getByRole("menuitemcheckbox", { name: /^Data tables/ }),
        );
        // The row cap is under the report's "...", in its Tables pop-over.
        await reportMenu(again, "Tables");
        const tables = await screen.findByRole("dialog", { name: "Tables" });
        const cap = within(tables).getByRole("textbox", { name: "Row cap" });
        await userEvent.tripleClick(page.elementLocator(tables).getByRole("textbox", { name: "Row cap", exact: true }));
        await userEvent.keyboard("2");
        assert.equal((cap as HTMLInputElement).value, "2");
        await userEvent.click(page.elementLocator(again).getByRole("button", { name: "Generate report", exact: true }));
        await waitFor(() => {
            assert.lengthOf(
                saved.filter(({ name }) => name === "untitled_report.md"),
                2,
            );
        });
        const capped = (await saved.filter(({ name }) => name === "untitled_report.md")[1].blob.text()) ?? "";
        assert.include(capped, "### Nodes (first 2 of 9)");

        // The validation report and the data changes on their own.
        for (const [item, file] of [
            ["Validation report (JSON)", "untitled_validation.json"],
            ["Data changes (CSV)", "untitled_data-changes.csv"],
        ] as const) {
            const export_ = await openExport();
            await pick(export_, "Report");
            await userEvent.click(
                page.elementLocator(export_).getByRole("button", { name: "Save issues", exact: true }),
            );
            await userEvent.click(page.getByRole("menuitem", { name: item, exact: true }));
            await screen.findByText(`Exported ${file}`, TOAST);
        }
        const validation = JSON.parse(
            (await saved.find(({ name }) => name === "untitled_validation.json")?.blob.text()) ?? "[]",
        ) as { code: string }[];
        assert.include(
            validation.map((issue) => issue.code),
            "case-variant",
        );
        const changes = ((await saved.find(({ name }) => name === "untitled_data-changes.csv")?.blob.text()) ?? "")
            .trim()
            .split("\n");
        assert.match(changes[0], /^id,code,label,/);
        assert.lengthOf(changes, 2, "one fixed issue under the header");
        assert.include(changes[1], "padded-space");
    });
});

describe("Export: the report's image and its saved configurations (issue #187)", () => {
    it("puts the canvas in the report, and saves the report's shape to load onto another graph", async () => {
        localStorage.removeItem("graphty.reportConfigs.v1");
        const saved = catchDownloads();
        const { unmount } = render(<Workspace initialState={{ project: { name: "Ring", id: 1 } }} />);
        let session: GraphSession | undefined;
        await waitFor(() => {
            session = document.querySelector("graphty-element")?.session;
            assert.isDefined(session);
        });
        await session?.data.addNodes(NODES);
        await session?.data.addEdges(EDGES);

        // The image, from graphty-element's captureScreenshot, inside the Markdown.
        const dialog = await openExport();
        await pick(dialog, "Report");
        const sections = await openSections(dialog);
        assert.equal(
            within(sections).getByRole("menuitemcheckbox", { name: "Image (1)" }).getAttribute("aria-checked"),
            "true",
            "the image is in by default",
        );
        await userEvent.click(page.elementLocator(sections).getByRole("menuitemcheckbox", { name: /^Data tables/ }));
        await userEvent.click(page.elementLocator(sections).getByRole("menuitemcheckbox", { name: /^Methods/ }));
        await userEvent.type(
            page.elementLocator(dialog).getByRole("textbox", { name: "Title", exact: true }),
            "Ring study",
        );
        await userEvent.click(
            page.elementLocator(dialog).getByRole("button", { name: "Generate report", exact: true }),
        );
        await screen.findByText("Exported ring_report.md", TOAST);
        const report = (await saved.find(({ name }) => name === "ring_report.md")?.blob.text()) ?? "";
        assert.match(report, /## Image\n\n!\[Ring study\]\(data:image\/png;base64,[A-Za-z0-9+/=]{100,}\)/);

        // Saved under its title, and written as a file.
        const again = await openExport();
        await pick(again, "Report");
        await userEvent.click(page.elementLocator(again).getByRole("button", { name: "Save report", exact: true }));
        assert.equal(within(again).getByRole<HTMLInputElement>("combobox", { name: "Saved" }).value, "Ring study");
        await reportMenu(again, "Export report (JSON)");
        await screen.findByText("Exported ring-study_report.json", TOAST);
        const fileText = (await saved.find(({ name }) => name === "ring-study_report.json")?.blob.text()) ?? "{}";
        const file = JSON.parse(fileText) as { name: string; sections: string[] };
        assert.equal(file.name, "Ring study");
        assert.notInclude(file.sections, "tables");
        assert.notInclude(file.sections, "methods");
        unmount();

        // Another project and another graph: choosing the saved report brings back its shape.
        render(<Workspace initialState={{ project: { name: "Star", id: 2 } }} />);
        await waitFor(() => {
            session = document.querySelector("graphty-element")?.session;
            assert.isDefined(session);
        });
        await session?.data.addNodes([{ id: "hub" }, { id: "a" }, { id: "b" }]);
        await session?.data.addEdges([
            { source: "hub", target: "a" },
            { source: "hub", target: "b" },
        ]);
        const star = await openExport();
        await pick(star, "Report");
        assert.equal((await within(star).findByRole<HTMLInputElement>("textbox", { name: "Title" })).value, "");
        await userEvent.click(page.elementLocator(star).getByRole("combobox", { name: "Saved", exact: true }));
        await userEvent.click(page.getByRole("option", { name: "Ring study", exact: true }));
        assert.equal(within(star).getByRole<HTMLInputElement>("textbox", { name: "Title" }).value, "Ring study");
        const loaded = await openSections(star);
        const checked = (name: RegExp): string | null =>
            within(loaded).getByRole("menuitemcheckbox", { name }).getAttribute("aria-checked");
        assert.equal(checked(/^Data tables/), "false");
        assert.equal(checked(/^Methods/), "false");
        assert.equal(checked(/^Notes/), "true");
        await userEvent.click(page.elementLocator(star).getByRole("textbox", { name: "Title", exact: true }));

        // Deleted from this browser, then read back from its file.
        await reportMenu(star, "Delete report");
        assert.equal(within(star).getByRole<HTMLInputElement>("combobox", { name: "Saved" }).value, "");
        await commands.chooseNextFile("ring-study_report.json", "application/json", fileText);
        await reportMenu(star, "Import report...");
        await waitFor(() => {
            assert.equal(within(star).getByRole<HTMLInputElement>("combobox", { name: "Saved" }).value, "Ring study");
        });
        await userEvent.click(page.elementLocator(star).getByRole("button", { name: "Generate report", exact: true }));
        await screen.findByText("Exported star_report.md", TOAST);
        const starReport = (await saved.find(({ name }) => name === "star_report.md")?.blob.text()) ?? "";
        assert.include(starReport, "# Ring study\n\n3 nodes, 2 edges");
        localStorage.removeItem("graphty.reportConfigs.v1");
    });
});

/**
 * The alpha of an image's top-left pixel, as the browser decodes it.
 * @param image - the image.
 * @returns 0 (see-through) to 255 (opaque).
 */
async function cornerAlpha(image: HTMLImageElement): Promise<number> {
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d");
    if (context === null) {
        throw new Error("no 2D context");
    }
    context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, 1, 1).data[3];
}

describe("Export from a camera or a tour", () => {
    /**
     * Opens the Export dialog from a camera's or a tour's row menu in the Views place, and checks it
     * is that output alone, with no list of outputs.
     * @param name - the camera or the tour.
     * @param item - the row menu item.
     * @param title - the dialog's title.
     * @returns the dialog.
     */
    async function exportFrom(name: string, item: RegExp, title: string): Promise<HTMLElement> {
        if (screen.queryByRole("region", { name: "Views place" }) === null) {
            await userEvent.click(
                page
                    .getByRole("toolbar", { name: "Places", exact: true })
                    .getByRole("button", { name: "Views", exact: true }),
            );
        }
        const place = await screen.findByRole("region", { name: "Views place" });
        await userEvent.click(
            page.elementLocator(place).getByRole("button", { name: `More for ${name}`, exact: true }),
        );
        await userEvent.click(page.getByRole("menuitem", { name: item, exact: true }));
        const dialog = await screen.findByRole("dialog", { name: title });
        assert.isNull(within(dialog).queryByRole("grid", { name: "What to export" }), "no list of outputs");
        return dialog;
    }

    it("opens Mod+E on the nodes' Data, with neither Image nor Video, and offers no edge table without edges", async () => {
        await page.viewport(1440, 900);
        render(<Workspace initialState={{ project: { name: "Untitled", id: 1 } }} />);
        let session: GraphSession | undefined;
        await waitFor(() => {
            session = document.querySelector("graphty-element")?.session;
            assert.isDefined(session);
        });
        if (session === undefined) {
            throw new Error("the element never came up");
        }
        await session.data.addNodes(NODES);

        const dialog = await openExport();
        const outputs = within(dialog).getByRole("grid", { name: "What to export" });
        assert.isNull(within(outputs).queryByText("Video"));
        assert.isNull(within(outputs).queryByText("Image"));
        assert.isNotNull(within(dialog).getByRole("heading", { name: "Data" }));
        const preview = within(dialog).getByLabelText("Preview of the exported data");
        await waitFor(() => {
            assert.notMatch(preview.textContent ?? "", /^(Writing the preview|Waiting on)/);
        });
        assert.isNull(within(dialog).queryByText("Table"), "no Nodes / Edges toggle without edges");
        assert.isNull(within(dialog).queryByRole("radio", { name: "Edges" }));
    });

    it("opens a camera's Export image... on that camera alone, and exports a PNG", async () => {
        await page.viewport(1440, 900);
        const saved = catchDownloads();
        const session = await openScoredGraph();
        await session.views.save([{ name: "Overview" }]);

        const dialog = await exportFrom("Overview", /^Export image/, "Export image");
        assert.equal(within(dialog).getByRole<HTMLInputElement>("combobox", { name: "Camera" }).value, "Overview");
        await within(dialog).findByRole("img", {});
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Export", exact: true }));
        await screen.findByText("Exported untitled_overview.png", TOAST);
        const picture = saved.find(({ name }) => name === "untitled_overview.png");
        assert.equal(picture?.blob.type, "image/png");
    });

    it("in 2D grays out the 3D-only cameras with their reason, and picks the current camera", async () => {
        await page.viewport(1440, 900);
        await openScoredGraph();
        const toolbar = screen.getByRole("toolbar", { name: "Canvas tools" });
        await userEvent.click(page.elementLocator(toolbar).getByRole("button", { name: /^Mode, / }));
        const picker = await screen.findByRole("dialog", { name: /^Mode/ });
        await userEvent.click(page.elementLocator(picker).getByText("2D", { exact: true }));
        await userEvent.keyboard("{Escape}");

        const dialog = await exportFrom("Top", /^Export image/, "Export image");
        const camera = within(dialog).getByRole<HTMLInputElement>("combobox", { name: "Camera" });
        assert.equal(camera.value, "Top");
        await userEvent.click(page.elementLocator(dialog).getByRole("combobox", { name: "Camera", exact: true }));
        const front = await screen.findByRole("option", { name: /^Front/ });
        assert.equal(front.textContent, "Front3D only");
        assert.isTrue(front.hasAttribute("data-combobox-disabled"), "it cannot be picked");
        const top = screen.getByRole("option", { name: /^Top/ });
        assert.equal(top.textContent, "Top", "a camera that works in 2D shows its name alone");
        await userEvent.click(page.getByRole("option", { name: "Current camera", exact: true }));
        await waitFor(() => {
            assert.equal(camera.value, "Current camera");
        });
        assert.isFalse(
            within(dialog).getByRole<HTMLButtonElement>("button", { name: "Export" }).disabled,
            "the current camera can be exported",
        );
    });

    it("copies a camera's image and says so", async () => {
        await page.viewport(1440, 900);
        await openScoredGraph();
        const dialog = await exportFrom("Top", /^Export image/, "Export image");
        await within(dialog).findByRole("img", {});
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Copy", exact: true }));
        await screen.findByText("Copied the image", TOAST);
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "Export image" }));
        });
    });

    it("says the browser refused a copy, and keeps the dialog open", async () => {
        await page.viewport(1440, 900);
        await openScoredGraph();
        // The reader denied the page the clipboard.
        vi.spyOn(navigator.clipboard, "write").mockRejectedValue(new DOMException("denied", "NotAllowedError"));
        const dialog = await exportFrom("Top", /^Export image/, "Export image");
        await within(dialog).findByRole("img", {});
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Copy", exact: true }));
        await within(dialog).findByText("Copy refused by the browser");
        assert.isNotNull(screen.queryByRole("dialog", { name: "Export image" }));
    });

    it("grays out a size the browser cannot make on a large canvas, and says why", async () => {
        await page.viewport(2600, 2000);
        await openScoredGraph();
        const dialog = await exportFrom("Top", /^Export image/, "Export image");
        await within(dialog).findByText(/^4x: this browser cannot make an image this size$/);
        assert.isTrue(within(dialog).getByRole<HTMLInputElement>("radio", { name: /^4x / }).disabled);
        assert.isFalse(within(dialog).getByRole<HTMLInputElement>("radio", { name: /^1x / }).disabled);
    });

    it("grays out the chosen size, with its reason, when the canvas grows past it under the open dialog", async () => {
        await page.viewport(1440, 900);
        await openScoredGraph();
        const dialog = await exportFrom("Top", /^Export image/, "Export image");
        const four = await within(dialog).findByRole<HTMLInputElement>("radio", { name: /^4x / });
        await userEvent.click(page.elementLocator(dialog).getByText(/^4x /));
        await waitFor(() => {
            assert.isTrue(four.checked);
        });
        assert.isFalse(four.disabled, "4x of the small canvas is within the browser's limit");
        // The window grows under the open dialog, so 4x of the canvas is past the browser's limit.
        await page.viewport(2600, 2000);
        await within(dialog).findByText(/^4x: this browser cannot make an image this size$/);
        assert.isTrue(four.disabled);
        assert.isTrue(
            within(dialog).getByRole<HTMLButtonElement>("button", { name: "Export" }).disabled,
            "a refused size cannot be exported",
        );
    });

    it("keeps Transparent when For documentation follows a JPEG preset", async () => {
        await page.viewport(1440, 900);
        await openScoredGraph();
        const dialog = await exportFrom("Top", /^Export image/, "Export image");
        const transparent = (): HTMLInputElement =>
            within(dialog).getByRole<HTMLInputElement>("radio", { name: "Transparent" });
        // Preset is one line of grouped buttons.
        await userEvent.click(page.elementLocator(dialog).getByText("Thumbnail", { exact: true }));
        await waitFor(() => {
            assert.isTrue(transparent().disabled, "JPEG keeps no transparency");
        });
        await userEvent.click(page.elementLocator(dialog).getByText("For documentation", { exact: true }));
        await waitFor(() => {
            assert.isFalse(transparent().disabled, "PNG keeps transparency");
        });
        assert.isTrue(transparent().checked);
        assert.isTrue(within(dialog).getByRole<HTMLInputElement>("radio", { name: "For documentation" }).checked);
    });

    it("keeps the preset when Transparent changes only the background (#9308)", async () => {
        await page.viewport(1440, 900);
        await openScoredGraph();
        const dialog = await exportFrom("Top", /^Export image/, "Export image");
        const preset = await within(dialog).findByRole<HTMLInputElement>("radio", { name: "To share" });
        const transparent = within(dialog).getByRole<HTMLInputElement>("radio", { name: "Transparent" });
        assert.isTrue(preset.checked);
        assert.isFalse(transparent.checked);

        await userEvent.click(page.elementLocator(dialog).getByText("Transparent", { exact: true }));
        await waitFor(() => {
            assert.isTrue(transparent.checked);
        });
        assert.isTrue(preset.checked, "Transparent leaves the preset alone");
        // The element's preview is drawn again with no background: its corner is see-through.
        await waitFor(async () => {
            assert.equal(await cornerAlpha(within(dialog).getByRole<HTMLImageElement>("img", {})), 0);
        });
    });

    it("offers Transparent for PNG and WebP but not JPEG", async () => {
        await page.viewport(1440, 900);
        await openScoredGraph();
        const dialog = await exportFrom("Top", /^Export image/, "Export image");
        const transparent = (): HTMLInputElement =>
            within(dialog).getByRole<HTMLInputElement>("radio", { name: "Transparent" });
        for (const [format, refused] of [
            ["WebP", false],
            ["JPEG", true],
            ["PNG", false],
        ] as const) {
            await userEvent.click(page.elementLocator(dialog).getByText(format, { exact: true }));
            await waitFor(() => {
                assert.equal(transparent().disabled, refused, format);
            });
        }
    });

    it("opens a tour's Export video... on that tour alone", async () => {
        await page.viewport(1440, 900);
        const session = await openScoredGraph();
        await session.views.save([{ name: "Overview" }]);
        await session.tours.save([
            { name: "First", tour: { stops: [{ view: "Overview", hold: 1000 }] } },
            { name: "Second", tour: { stops: [{ view: "Overview", hold: 2000 }] } },
        ]);

        const dialog = await exportFrom("Second", /^Export video/, "Export video");
        assert.equal(within(dialog).getByRole("tab", { name: "Tour" }).getAttribute("aria-selected"), "true");
        assert.equal(within(dialog).getByRole<HTMLInputElement>("combobox", { name: "Tour" }).value, "Second");
        assert.equal(within(dialog).getByTestId("video-length").textContent, "0:02");
    });

    it("records a short tour, and the generic Export lists it under no Recent", async () => {
        await page.viewport(1440, 900);
        const saved = catchDownloads();
        const session = await openScoredGraph();
        await session.views.save([{ name: "Overview" }]);
        await session.tours.save([{ name: "Walk", tour: { stops: [{ view: "Overview", hold: 400 }] } }]);

        const dialog = await exportFrom("Walk", /^Export video/, "Export video");
        await within(dialog).findByText(/^\d+ frames$/);
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Record", exact: true }));
        const notice = await screen.findByText(/^Exported untitled_walk\.(webm|mp4)/, {});
        const video = saved.find(({ name }) => notice.textContent?.includes(name) ?? false);
        assert.isDefined(video, "the video was saved");
        assert.match(video?.blob.type ?? "", /^video\//);

        // The generic Export lists data files under Recent, never a video.
        const generic = await openExport();
        assert.isNull(within(generic).queryByRole("grid", { name: "Recent exports" }));
    });

    it("stops a recording on the first Escape and closes on the second", async () => {
        await page.viewport(1440, 900);
        const saved = catchDownloads();
        const session = await openScoredGraph();
        await session.views.save([{ name: "Overview" }]);
        // A long hold, so the recording is still running when Escape is pressed.
        await session.tours.save([{ name: "Long", tour: { stops: [{ view: "Overview", hold: 600_000 }] } }]);

        const dialog = await exportFrom("Long", /^Export video/, "Export video");
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Record", exact: true }));
        const bar = await within(dialog).findByRole("progressbar", { name: "Recording" });
        assert.isNotNull(bar.getAttribute("aria-valuenow"));

        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(within(dialog).queryByRole("progressbar", { name: "Recording" }));
        });
        assert.isNotNull(screen.queryByRole("dialog", { name: "Export video" }), "the dialog stays open");
        assert.isNull(within(dialog).queryByRole("alert"), "a cancel is not a failure");
        assert.isFalse(within(dialog).getByRole<HTMLButtonElement>("button", { name: "Record" }).disabled);
        assert.lengthOf(saved, 0, "nothing was saved");

        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "Export video" }));
        });
    });

    it("covers the canvas with an opaque layer while it records under reduced motion", async () => {
        await page.viewport(1440, 900);
        const send = cdp() as unknown as { send: (method: string, params?: object) => Promise<unknown> };
        await send.send("Emulation.setEmulatedMedia", {
            features: [{ name: "prefers-reduced-motion", value: "reduce" }],
        });
        try {
            const session = await openScoredGraph();
            const element = document.querySelector("graphty-element");
            await waitFor(() => {
                assert.isTrue(element?.isMotionReduced());
            });
            await session.views.save([{ name: "Overview" }]);
            await session.tours.save([{ name: "Long", tour: { stops: [{ view: "Overview", hold: 600_000 }] } }]);
            const dialog = await exportFrom("Long", /^Export video/, "Export video");
            const overlay = document.querySelector<HTMLElement>(".mantine-Modal-overlay");
            assert.isNotNull(overlay);
            const alpha = (): number => {
                const parts = getComputedStyle(overlay ?? document.body).backgroundColor.match(/[\d.]+/g) ?? [];
                return parts.length === 4 ? Number(parts[3]) : 1;
            };
            assert.isBelow(alpha(), 1, "the canvas shows through before recording");
            await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Record", exact: true }));
            await within(dialog).findByRole("progressbar", { name: "Recording" });
            await waitFor(() => {
                assert.equal(alpha(), 1, "an opaque layer covers the moving canvas");
            });
            await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Stop", exact: true }));
            await waitFor(() => {
                assert.isBelow(alpha(), 1, "uncovered once the recording ends");
            });
        } finally {
            await send.send("Emulation.setEmulatedMedia", { features: [] });
        }
    });
});
