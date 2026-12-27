/**
 * Read the Data page preview: before Load, the Data page shows the table it read, each column's role
 * and type, and a footer that says what Load will make; File settings names the separator and lets
 * the user change it, which reads the columns again (design/user-research/app-coverage/acceptance/
 * common-functionality.md, "Read the Data page preview").
 *
 * crew-shifts.csv, crew-shifts.tsv and crew-shifts-semicolon.csv hold the same six shifts between
 * five people, separated by a comma, a tab and a semicolon.
 *
 * The plan's first check, "the format mark names the file's format", is reported pending: the Data
 * page names a format only on a graph file's row (DataPage.tsx, TableRows), and the format line that
 * once headed File settings for every file was replaced by the "More" button.
 */
import assert from "node:assert/strict";

import { newFromData, openSample } from "../steps.mjs";

const NO_FORMAT_MARK = {
    step: 2,
    action: "the format mark names the file's format",
    reason: "the Data page shows no format mark for a separated file: it names the format only on a graph file's row (graphty/src/workspace/data-page/DataPage.tsx, TableRows), and File settings > Format reads Auto unless the user picks one",
};

/**
 * The walk's start: the Florentine families sample open, then New from data... with one file.
 * @param u the user's hands
 * @param file the file
 */
async function start(u, file) {
    await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
    await u.step(`Quick actions, New from data..., then ${file}`, () => newFromData(u, [file]));
}

/**
 * The Data page's footer reads what Load will make; then Load, and the wait for the graph.
 * @param u the user's hands
 * @param nodes the nodes the footer names
 * @param edges the edges the footer names
 */
async function footerThenLoad(u, nodes, edges) {
    const page = u.page.getByRole("region", { name: "Data page" });
    await page.getByRole("region", { name: new RegExp(`: ${nodes} nodes, ${edges} edges$`) }).waitFor();
    await u.click(page.getByRole("button", { name: "Load", exact: true }));
    await u.page.getByRole("treeitem", { name: new RegExp(String.raw`^Everything, .*\b${nodes} nodes\b`) }).waitFor();
}

/**
 * Runs in the page: the graph's size.
 * @param s the session
 * @returns nodes and edges
 */
const size = (s) => ({ nodes: s.data.nodes().length, edges: s.data.edges().length });

/**
 * One separated file: the page reads its three columns, the footer names what Load will make, and
 * Load makes exactly that.
 * @param name the case's name
 * @param file the file
 * @param counts the nodes and edges the footer names
 * @param hours each row's hours, in row order
 * @returns the case
 */
const separated = (name, file, counts, hours) => ({
    name,
    async walk(u) {
        await start(u, file);
        await u.step("read the columns: source, target and hours, each with a role", async () => {
            for (const column of ["source", "target", "hours"])
                await u.page.getByLabel(`Role of ${column}`, { exact: true }).waitFor();
        });
        await u.step(`the footer reads ${counts.nodes} nodes, ${counts.edges} edges; then Load`, () =>
            footerThenLoad(u, counts.nodes, counts.edges),
        );
    },
    checks: {
        [`Load made what the footer said: ${counts.nodes} nodes and ${counts.edges} edges`]: async (g) =>
            assert.deepEqual(await g.session(size), counts),
        "the hours column came through as each edge's hours": async (g) =>
            assert.deepEqual(await g.session((s) => s.data.edges().map((e) => e.hours)), hours),
    },
    pending: [NO_FORMAT_MARK],
});

/**
 * More, File settings, then one Separator choice; the popover closes when the page reads the file
 * again, so each choice opens it anew.
 * @param u the user's hands
 * @param separator the separator's word ("Comma")
 */
async function chooseSeparator(u, separator) {
    await u.click(u.page.getByRole("region", { name: "Data page" }).getByRole("button", { name: "More", exact: true }));
    await u.page.getByRole("menuitem", { name: "File settings" }).click();
    await u.page.getByRole("radiogroup", { name: "Separator" }).getByText(separator, { exact: true }).click();
}

// crew-shifts.csv also has eli's shift with fay, who is in no other row
const SEVEN = { nodes: 6, edges: 7 };
const SIX = { nodes: 5, edges: 6 };

export default {
    id: "read-the-data-page-preview",
    name: "Read the Data page preview",
    cases: [
        separated("CSV", "crew-shifts.csv", SEVEN, [8, 6, 4, 8, 6, 4, 2]),
        separated("TSV", "crew-shifts.tsv", SIX, [8, 6, 4, 8, 6, 4]),
        {
            ...separated("a CSV with a semicolon separator", "crew-shifts-semicolon.csv", SIX, [8, 6, 4, 8, 6, 4]),
            async walk(u) {
                await start(u, "crew-shifts-semicolon.csv");
                await u.step("More, File settings, Separator Comma: the page reads one column", async () => {
                    await chooseSeparator(u, "Comma");
                    await u.page.getByLabel("Role of source;target;hours", { exact: true }).waitFor();
                });
                await u.step(
                    "More, File settings, Separator Semicolon: the page reads three columns again",
                    async () => {
                        await chooseSeparator(u, "Semicolon");
                        await u.page.getByLabel("Role of hours", { exact: true }).waitFor();
                    },
                );
                await u.step("the footer reads 5 nodes, 6 edges; then Load", async () => {
                    await u.key("Escape");
                    await footerThenLoad(u, 5, 6);
                });
            },
        },
    ],
};
