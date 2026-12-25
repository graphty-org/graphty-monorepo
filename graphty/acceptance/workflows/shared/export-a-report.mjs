/**
 * Export a report: Export... > Report writes a Markdown report with the chosen sections (Image,
 * Notes, Methods, Data tables, ...), and a report setup can be saved and generated again on another
 * project (design/user-research/app-coverage/acceptance/common-functionality.md, "Export a report").
 *
 * Each report is caught as the browser's download and saved under
 * tmp/workflow-acceptance/downloads/export-a-report/.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { analyze, openSample } from "../steps.mjs";

const DOWNLOADS = join(fileURLToPath(new URL("../../../..", import.meta.url)), "tmp/workflow-acceptance/downloads");
const NOTE = "Marriage ties hold the network together";

/**
 * Where one export of this test is kept.
 * @param key the export's name in this test
 * @returns the folder
 */
const folder = (key) => join(DOWNLOADS, "export-a-report", key);

/**
 * Click a control that downloads a file, and keep the file under its own name in the export's folder.
 * @param u the user's hands
 * @param key the export's name in this test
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
 * The file one export wrote.
 * @param key the export's name in this test
 * @returns its name and path
 */
function downloaded(key) {
    const [name] = readdirSync(folder(key));
    return { name, path: join(folder(key), name) };
}

/**
 * Open the Florentine families, write a note about the graph and run Degree: a report then has notes,
 * a method and result columns to write.
 * @param u the user's hands
 */
async function openWithNoteAndRun(u) {
    await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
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
}

/**
 * Control+E, then Report in the list of what to export.
 * @param u the user's hands
 * @returns the Export dialog
 */
async function openReport(u) {
    await u.key("Control+e");
    const dialog = u.page.getByRole("dialog", { name: "Export" });
    await dialog.getByRole("grid", { name: "What to export" }).getByText("Report", { exact: true }).click();
    return dialog;
}

/**
 * The Sections drop-down, each section turned on or off as `wanted` says, then closed.
 * @param u the user's hands
 * @param dialog the Export dialog
 * @param wanted whether a section, by its name in the list ("Methods (1)"), should be in the report
 */
async function setSections(u, dialog, wanted) {
    const face = dialog.getByRole("button", { name: /^Sections, \d+ of \d+$/ });
    const menu = u.page.getByRole("menu", { name: "Sections" });
    await face.click();
    const items = menu.getByRole("menuitemcheckbox");
    for (let i = 0; i < (await items.count()); i++) {
        const item = items.nth(i);
        const on = (await item.getAttribute("aria-checked")) === "true";
        const usable = (await item.getAttribute("aria-disabled")) !== "true";
        if (usable && on !== wanted(await item.innerText())) await item.click();
    }
    // Escape here would close the whole Export dialog: the face closes its own menu
    await face.click();
    await menu.waitFor({ state: "hidden" });
}

/**
 * The title typed into the report's Title box.
 * @param u the user's hands
 * @param dialog the Export dialog
 * @param title the title
 */
async function title(u, dialog, title) {
    await dialog.getByRole("textbox", { name: "Title", exact: true }).click();
    await u.type(title);
}

/**
 * The text of one report.
 * @param key the export's name in this test
 * @returns its Markdown
 */
const report = (key) => readFileSync(downloaded(key).path, "utf8");

export default {
    id: "export-a-report",
    name: "Export a report",
    cases: [
        {
            name: "all sections",
            async walk(u) {
                await openWithNoteAndRun(u);
                await u.step("Export, Report, every section, a title, then Generate report", async () => {
                    const dialog = await openReport(u);
                    await setSections(u, dialog, () => true);
                    await title(u, dialog, "Florentine families");
                    await download(u, "all", dialog.getByRole("button", { name: "Generate report", exact: true }));
                });
            },
            checks: {
                "a Markdown file downloads": async () => assert.equal(extname(downloaded("all").name), ".md"),
                "it holds the note's text under Notes": async () =>
                    assert.match(report("all"), /## Notes[\s\S]*Marriage ties hold the network together/),
                "it holds the Degree run under Methods": async () =>
                    assert.match(report("all"), /## Methods[\s\S]*### Degree/),
                "it holds the node table's rows, Medici among them": async () =>
                    assert.match(report("all"), /## Data tables[\s\S]*\|[^\n]*Medici[^\n]*\|/),
                "it holds the graph's picture under Image": async () =>
                    assert.match(report("all"), /## Image\s+!\[[^\]]*\]\(data:image\/png;base64,/),
            },
        },
        {
            name: "methods only",
            async walk(u) {
                await openWithNoteAndRun(u);
                await u.step("Export, Report, only Methods, then Generate report", async () => {
                    const dialog = await openReport(u);
                    await setSections(u, dialog, (name) => name.startsWith("Methods"));
                    await download(u, "methods", dialog.getByRole("button", { name: "Generate report", exact: true }));
                });
            },
            checks: {
                "it holds the Degree run under Methods": async () =>
                    assert.match(report("methods"), /## Methods[\s\S]*### Degree/),
                "it holds no other section": async () => {
                    const headings = report("methods").match(/^## .*$/gm) ?? [];
                    assert.deepEqual(headings, ["## Methods"]);
                },
            },
        },
        {
            name: "a saved report setup, generated on another project",
            async walk(u) {
                await openWithNoteAndRun(u);
                await u.step("Export, Report, only Methods, title Methods study, then Save report", async () => {
                    const dialog = await openReport(u);
                    await setSections(u, dialog, (name) => name.startsWith("Methods"));
                    await title(u, dialog, "Methods study");
                    await u.click(dialog.getByRole("button", { name: "Save report", exact: true }));
                    await u.key("Escape");
                });
                await u.step(
                    "Main menu, Back to start, Discard, then open the karate club sample and run Degree",
                    async () => {
                        await u.click("Main menu");
                        await u.page.getByRole("menuitem", { name: "Back to start", exact: true }).click();
                        await u.page
                            .getByRole("dialog", { name: "Discard unsaved changes?" })
                            .getByRole("button", { name: "Discard" })
                            .click();
                        await openSample(u, "Zachary's karate club");
                        await analyze(u, "Degree");
                    },
                );
                await u.step("Export, Report, Saved, Methods study, then Generate report", async () => {
                    const dialog = await openReport(u);
                    await dialog.getByRole("combobox", { name: "Saved", exact: true }).click();
                    await u.page.getByRole("option", { name: "Methods study", exact: true }).click();
                    await download(u, "saved", dialog.getByRole("button", { name: "Generate report", exact: true }));
                });
            },
            checks: {
                "the report carries the saved title": async () => assert.match(report("saved"), /^# Methods study$/m),
                "it is written from the karate club, 34 nodes and 78 edges": async () =>
                    assert.match(report("saved"), /^34 nodes, 78 edges$/m),
                "it holds only the saved Methods section, with the new project's Degree run": async () => {
                    const headings = report("saved").match(/^## .*$/gm) ?? [];
                    assert.deepEqual(headings, ["## Methods"]);
                    assert.match(report("saved"), /### Degree/);
                },
            },
        },
    ],
};
