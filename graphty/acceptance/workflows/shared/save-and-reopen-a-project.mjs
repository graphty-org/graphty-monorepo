/**
 * Save and reopen a project: Save keeps the project in this browser and Recent projects reopens it;
 * Save local copy... writes the project file and Save as... with "Share without notes" writes a copy
 * with no notes; each reopens with its data, layers, filters, cameras, notes and results
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Save and reopen a
 * project").
 *
 * Files are caught as the browser's downloads and saved under
 * tmp/workflow-acceptance/downloads/save-and-reopen-a-project/.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { analyze, opened, openFile, openSample } from "../steps.mjs";

const NOTE = "Marriage ties hold the network together";

/** The Florentine families' Medici and the six families married into it, as the sample names them. */
const MEDICI_AND_NEIGHBORS = ["Acciaiuoli", "Albizzi", "Barbadori", "Medici", "Ridolfi", "Salviati", "Tornabuoni"];

/** The layers every new project starts with. */
const DEFAULT_LAYERS = new Set(["Everything", "Hovered", "Selected", "Pinned"]);

/**
 * Where one case's file is kept.
 * @param key the case's name in this test
 * @returns the folder
 */
const folder = (key) =>
    join(
        fileURLToPath(new URL("../../../..", import.meta.url)),
        "tmp/workflow-acceptance/downloads/save-and-reopen-a-project",
        key,
    );

/**
 * Click a control that downloads a file, and keep the file under its own name.
 * @param u the user's hands
 * @param key the case's name in this test
 * @param target the control
 */
async function download(u, key, target) {
    rmSync(folder(key), { recursive: true, force: true });
    const coming = u.page.waitForEvent("download");
    await u.click(target);
    const file = await coming;
    await file.saveAs(join(folder(key), file.suggestedFilename()));
}

/**
 * The file one case saved.
 * @param key the case's name in this test
 * @returns its name and path
 */
function saved(key) {
    const [name] = readdirSync(folder(key));
    return { name, path: join(folder(key), name) };
}

/**
 * Open the Florentine families and give the project something of each kind to keep: Medici pinned
 * and a filter to Medici's neighbors (first, while the Graph place shows the Find box), a note about
 * the graph, a Degree run (its result and its layer) and a saved camera.
 * @param u the user's hands
 */
async function buildProject(u) {
    await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
    await u.step("select Medici, Pin, press G, then Filter to neighbors", async () => {
        await u.page.getByRole("combobox", { name: "Find" }).click();
        await u.type("Medici");
        await u.page
            .getByRole("listbox", { name: "Find results" })
            .getByRole("group", { name: "Nodes" })
            .getByRole("option")
            .first()
            .click();
        await u.click("Pin");
        await u.page.getByRole("button", { name: "Unpin", exact: true }).waitFor();
        await u.key("g");
        await u.click("Filter to neighbors");
    });
    await u.step("the Notes place, Add note, write a note and save it", async () => {
        await u.page
            .getByRole("toolbar", { name: "Places" })
            .getByRole("button", { name: "Notes", exact: true })
            .click();
        await u.click("Add note");
        await u.page.getByRole("textbox", { name: "Note", exact: true }).click();
        await u.type(NOTE);
        await u.click("Save note");
    });
    await u.step("Analyze, run Degree", () => analyze(u, "Degree"));
    await u.step("Views, Save camera, named Whole graph", async () => {
        await u.page
            .getByRole("toolbar", { name: "Places" })
            .getByRole("button", { name: "Views", exact: true })
            .click();
        await u.click("Save camera");
        await u.key("Control+a");
        await u.type("Whole graph");
        await u.key("Enter");
        await u.page.getByRole("button", { name: "Go to Whole graph" }).waitFor();
    });
}

/**
 * Main menu, then Back to start.
 * @param u the user's hands
 */
async function backToStart(u) {
    await u.click("Main menu");
    await u.page.getByRole("menuitem", { name: "Back to start", exact: true }).click();
}

/**
 * What a reopened project holds, read through graphty-element.
 * @param g the readers
 * @returns its counts, the nodes shown and pinned, notes, run algorithms, layer names, filter count and
 *   cameras
 */
const kept = (g) =>
    g.session((s) => ({
        // the whole graph: with the filter on, the working graph is what is shown
        nodes: s.data.nodes({ scope: "graph" }).length,
        edges: s.data.edges({ scope: "graph" }).length,
        shown: [...s.visibility.nodes].map(String).sort(),
        pinned: [...s.positions.pinned].map(String),
        notes: s.notes.list().map((n) => n.text),
        runs: s.runs.list().map((r) => r.algorithm),
        // one name per row: a node and edge row (Everything, Selected) is one element layer per
        // target, both carrying the row's id, so a row the reopen doubled still shows twice. The
        // element's own base layers (Node defaults, Edge defaults) are in every session, not the
        // project's: they are left out by their source, not their name
        layers: [
            ...new Map(
                s.styles
                    .list()
                    .filter((l) => l.source?.by !== "element")
                    .map((l) => [l.row ?? l.id, l.name]),
            ).values(),
        ],
        // the element's own layers, kept apart so a reopen that doubled them still shows
        base: s.styles
            .list()
            .filter((l) => l.source?.by === "element" && l.source.reason === "default")
            .map((l) => l.name),
        filters: s.visibility.conditions.length,
        cameras: [...s.views].map(([name]) => name),
    }));

/**
 * The checks of a project reopened with everything buildProject made.
 * @param notes the notes it should hold
 * @returns the checks
 */
const restored = (notes) => ({
    "the reopened project holds the sample's 15 nodes and 20 edges": async (g) => {
        const { nodes, edges } = await kept(g);
        assert.deepEqual({ nodes, edges }, { nodes: 15, edges: 20 });
    },
    "its filter to Medici's neighbors is back: Medici and its six neighbors are shown": async (g) => {
        const { filters, shown } = await kept(g);
        assert.equal(filters, 1, "one filter is kept");
        assert.deepEqual(shown, MEDICI_AND_NEIGHBORS);
    },
    "Medici is still pinned": async (g) => assert.deepEqual((await kept(g)).pinned, ["Medici"]),
    "its Degree run and every layer are back": async (g) => {
        const { runs, layers, base } = await kept(g);
        assert.deepEqual(runs, ["degree"]);
        assert.deepEqual([...base].sort(), ["Edge defaults", "Node defaults"], "the element's base layers, once each");
        // the defaults, and exactly one more: the Degree run's layer
        const added = layers.filter((name) => !DEFAULT_LAYERS.has(name));
        assert.deepEqual([...layers].filter((name) => DEFAULT_LAYERS.has(name)).sort(), [...DEFAULT_LAYERS].sort());
        assert.equal(added.length, 1, JSON.stringify(layers));
        assert.match(added[0], /degree/i);
    },
    "its saved camera is back": async (g) => assert.ok((await kept(g)).cameras.includes("Whole graph")),
    [notes.length ? "its note is back" : "it holds no notes"]: async (g) =>
        assert.deepEqual((await kept(g)).notes, notes),
});

export default {
    id: "save-and-reopen-a-project",
    name: "Save and reopen a project",
    cases: [
        {
            name: "Save (browser), then reopen from Recent projects",
            async walk(u) {
                await buildProject(u);
                await u.step("Control+S, name it Florentine study, then Save", async () => {
                    await u.key("Control+s");
                    const dialog = u.page.getByRole("dialog", { name: /^Save .* as$/ });
                    await dialog.getByRole("textbox", { name: "Name", exact: true }).click();
                    await u.key("Control+a");
                    await u.type("Florentine study");
                    await u.click(dialog.getByRole("button", { name: "Save", exact: true }));
                    await dialog.waitFor({ state: "hidden" });
                    // a save that leaves nothing out reports in the status line, with no report dialog
                    await u.page
                        .getByRole("status")
                        .filter({ hasText: /^Saved Florentine study in this browser\./ })
                        .waitFor();
                });
                await u.step("Main menu, Back to start", () => backToStart(u));
                await u.step("Recent projects, Florentine study", async () => {
                    await u.page.getByRole("gridcell", { name: /^Florentine study/ }).click();
                    await u.page.getByRole("button", { name: "Project: Florentine study" }).waitFor();
                });
            },
            checks: restored([NOTE]),
        },
        {
            name: "Save local copy... file, then open the file",
            async walk(u) {
                await buildProject(u);
                await u.step("Main menu, Save local copy...", async () => {
                    await u.click("Main menu");
                    await download(
                        u,
                        "copy",
                        u.page.getByRole("menuitem", { name: "Save local copy...", exact: true }),
                    );
                });
                await u.step("Main menu, Back to start, Discard", async () => {
                    await backToStart(u);
                    await u.page
                        .getByRole("dialog", { name: "Discard unsaved changes?" })
                        .getByRole("button", { name: "Discard" })
                        .click();
                });
                await u.step("open the saved file", () => openFile(u, saved("copy").path));
            },
            checks: {
                "a .graphty.json project file downloads": async () =>
                    assert.match(saved("copy").name, /\.graphty\.json$/),
                ...restored([NOTE]),
            },
        },
        {
            name: "Save as..., Share without notes, then open the copy",
            async walk(u) {
                await buildProject(u);
                await u.step(
                    "Shift+Control+S, Sections, Share without notes, Save copy, then Done on its report",
                    async () => {
                        await u.key("Shift+Control+s");
                        const dialog = u.page.getByRole("dialog", { name: /^Save .* as$/ });
                        // the box's text field sits behind its chosen sections; its label opens the list
                        await dialog.getByText("Sections", { exact: true }).click();
                        await u.page.getByRole("option", { name: "Share without notes", exact: true }).click();
                        await u.key("Escape");
                        await download(u, "share", dialog.getByRole("button", { name: "Save copy", exact: true }));
                        await dialog.waitFor({ state: "hidden" });
                        // the copy's report lists what a version 2 file leaves out
                        await u.page
                            .getByRole("dialog", { name: /^Saved .*\.graphty\.json$/ })
                            .getByRole("button", { name: "Done", exact: true })
                            .click();
                    },
                );
                await u.step("Main menu, Back to start, Discard", async () => {
                    await backToStart(u);
                    await u.page
                        .getByRole("dialog", { name: "Discard unsaved changes?" })
                        .getByRole("button", { name: "Discard" })
                        .click();
                });
                await u.step("Open a file, the copy, then Open in its sections dialog", async () => {
                    await u.upload(u.page.getByRole("button", { name: /^Open a file/ }), saved("share").path);
                    await u.page
                        .getByRole("dialog", { name: /^Open .*\.graphty\.json$/ })
                        .getByRole("button", { name: "Open", exact: true })
                        .click();
                    await opened(u);
                });
            },
            checks: {
                "the copy's file holds no notes section": async () => {
                    const file = JSON.parse(readFileSync(saved("share").path, "utf8"));
                    assert.ok(file.sections, "a version 2 file of sections");
                    assert.equal(file.sections.notes, undefined, Object.keys(file.sections).join(", "));
                },
                "the copy opens with the sample's 15 nodes and 20 edges": async (g) => {
                    const { nodes, edges } = await kept(g);
                    assert.deepEqual({ nodes, edges }, { nodes: 15, edges: 20 });
                },
                "the copy holds no notes": async (g) => assert.deepEqual((await kept(g)).notes, []),
            },
        },
    ],
};
