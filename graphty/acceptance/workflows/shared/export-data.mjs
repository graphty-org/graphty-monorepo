/**
 * Export data: Export... > Data writes CSV node tables or a network file (GraphML, GEXF, GML, Pajek,
 * JSON, XGMML, CX2) for All, Shown or Selection, and a network file opens again with the same counts
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Export data").
 *
 * Each export is caught as the browser's download and saved under
 * tmp/workflow-acceptance/downloads/export-data/.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { openFile, openSample } from "../steps.mjs";

const DOWNLOADS = join(fileURLToPath(new URL("../../../..", import.meta.url)), "tmp/workflow-acceptance/downloads");

/**
 * Where one export of this test is kept.
 * @param key the export's name in this test
 * @returns the folder
 */
const folder = (key) => join(DOWNLOADS, "export-data", key);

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
 * Find, the name typed, then the first node found: it is selected.
 * @param u the user's hands
 * @param name what to type
 */
async function select(u, name) {
    await u.page.getByRole("combobox", { name: "Find" }).click();
    await u.type(name);
    await u.page
        .getByRole("listbox", { name: "Find results" })
        .getByRole("group", { name: "Nodes" })
        .getByRole("option")
        .first()
        .click();
}

/**
 * Control+E (it opens on Data), optionally a format and a scope, then Export.
 * @param u the user's hands
 * @param key the export's name in this test
 * @param choices what to change; each is left as it is when not given
 * @param choices.format the start of the format's name in the Format list
 * @param choices.scope the start of the scope's name in the Scope list
 */
async function exportData(u, key, { format, scope } = {}) {
    await u.key("Control+e");
    const dialog = u.page.getByRole("dialog", { name: "Export" });
    await dialog.getByRole("heading", { name: "Data" }).waitFor();
    if (format) {
        await dialog.getByRole("combobox", { name: "Format", exact: true }).click();
        await u.page
            .getByRole("option", { name: new RegExp(String.raw`^${format}\b`) })
            .first()
            .click();
    }
    if (scope) {
        await dialog.getByRole("combobox", { name: "Scope", exact: true }).click();
        await u.page
            .getByRole("option", { name: new RegExp(String.raw`^${scope}\b`) })
            .first()
            .click();
    }
    await download(u, key, dialog.getByRole("button", { name: "Export", exact: true }));
}

/**
 * A CSV file's data rows (its lines after the header).
 * @param key the export's name in this test
 * @returns the rows
 */
const csvRows = (key) => readFileSync(downloaded(key).path, "utf8").trim().split(/\r?\n/).slice(1);

/**
 * One network format: export the Florentine families, go back to start and open the file again.
 * @param format the format as the Format list names it
 * @param extension the file's extension, without the dot
 * @returns the case
 */
const network = (format, extension) => ({
    name: format,
    async walk(u) {
        await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
        await u.step(`Export, Data, ${format}, then Export`, () => exportData(u, format, { format }));
        await u.step("Main menu, Back to start", async () => {
            await u.click("Main menu");
            await u.page.getByRole("menuitem", { name: "Back to start", exact: true }).click();
        });
        await u.step("open the exported file", () => openFile(u, downloaded(format).path));
    },
    checks: {
        [`a .${extension} file downloads`]: async () => assert.equal(extname(downloaded(format).name), `.${extension}`),
        "the file opens again with the sample's 15 nodes and 20 edges": async (g) =>
            assert.deepEqual(await g.counts(), { nodes: 15, edges: 20 }),
    },
});

export default {
    id: "export-data",
    name: "Export data",
    cases: [
        {
            name: "CSV tables, All",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("Export, Data, the node table, then Export", () => exportData(u, "csv-all"));
            },
            checks: {
                "a .csv file downloads": async () => assert.equal(extname(downloaded("csv-all").name), ".csv"),
                "it holds a row for each of the 15 nodes": async () => assert.equal(csvRows("csv-all").length, 15),
            },
        },
        {
            name: "CSV, Shown (after a filter)",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("select Medici, press G, then Filter to neighbors", async () => {
                    await select(u, "Medici");
                    await u.key("g");
                    await u.click("Filter to neighbors");
                });
                await u.step("Export, Data, Shown, then Export", () => exportData(u, "csv-shown", { scope: "Shown" }));
            },
            checks: {
                "it holds a row for each shown node, and no others": async (g) => {
                    const shown = await g.session((s) => s.data.nodes({ scope: "visible" }).length);
                    assert.ok(shown > 1 && shown < 15, `${shown} of 15 nodes are shown`);
                    assert.equal(csvRows("csv-shown").length, shown);
                },
            },
        },
        {
            name: "CSV, Selection",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("select Medici", () => select(u, "Medici"));
                await u.step("Export, Data, Selection, then Export", () =>
                    exportData(u, "csv-selection", { scope: "Selection" }),
                );
            },
            checks: {
                "it holds one row, Medici's": async () => {
                    const rows = csvRows("csv-selection");
                    assert.equal(rows.length, 1, rows.join("\n"));
                    assert.match(rows[0], /Medici/);
                },
            },
        },
        network("GraphML", "graphml"),
        network("GEXF", "gexf"),
        network("GML", "gml"),
        network("Pajek", "net"),
        network("JSON", "json"),
        network("XGMML", "xgmml"),
        network("CX2", "cx2"),
    ],
};
