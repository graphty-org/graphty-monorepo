/**
 * Copy a result's methods record: a finished result's menu in the Data place's Calculated tab puts
 * its methods text, its record as JSON, its command, its values as TSV or its member ids on the
 * clipboard, each as graphty-element's record of the run holds it
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Copy a result's methods record").
 */
import assert from "node:assert/strict";

import { analyze, openSample } from "../steps.mjs";

const SAMPLE = "Florentine families";

/**
 * Data, Calculated, "More for Louvain", then one of its Copy items.
 * @param u the user's hands
 * @param item the menu item
 */
async function copyFromMenu(u, item) {
    await u.page.getByRole("toolbar", { name: "Places" }).getByRole("button", { name: "Data", exact: true }).click();
    await u.page.getByRole("tab", { name: "Calculated", exact: true }).click();
    await u.click("More for Louvain");
    await u.page.getByRole("menuitem", { name: item, exact: true }).click();
}

/**
 * What the clipboard holds, as a paste would read it (the runner's browser grants clipboard access).
 * @param g the readers
 * @returns the text
 */
const clipboard = (g) => g.page.evaluate(() => navigator.clipboard.readText());

/**
 * In the page: what each Copy item is made from, as graphty-element holds it.
 * @param s the session
 * @returns the record, command, TSV, member ids and names
 */
function louvainFacts(s) {
    const run = s.runs.list().find((r) => r.algorithm === "louvain");
    const descriptor = s.catalog.algorithms().find((d) => d.key === "louvain");
    return {
        record: structuredClone(run.record),
        command: run.journalId === null ? null : structuredClone(s.journal.get(run.journalId)?.command ?? null),
        tsv: run.result.toTsv(),
        members: run.result.memberIds().map(String),
        plainName: descriptor.plainName,
        technicalName: descriptor.technicalName,
        nodes: s.data.nodes().length,
        edges: s.data.edges().length,
    };
}

/**
 * One Copy item: open the sample, run Louvain, copy from its menu; the notice says it was copied.
 * @param item the menu item
 * @param what what the notice says was copied
 * @param check what the clipboard must hold: (text, facts) => void
 * @returns the case
 */
const copyCase = (item, what, check) => ({
    name: item,
    async walk(u) {
        await u.step(`open the ${SAMPLE} sample`, () => openSample(u, SAMPLE));
        await u.step("Analyze, then Run Louvain", () => analyze(u, "Louvain"));
        await u.step(`Data, Calculated, More for Louvain, then ${item}`, () => copyFromMenu(u, item));
    },
    checks: {
        [`the notice says Copied ${what}`]: async (g) =>
            assert.ok(await g.page.getByText(`Copied ${what}`, { exact: true }).first().isVisible()),
        [`the clipboard holds what was copied ${what}`]: async (g) =>
            check(await clipboard(g), await g.session(louvainFacts)),
    },
});

export default {
    id: "copy-a-methods-record",
    name: "Copy a result's methods record",
    cases: [
        copyCase("Copy methods text", "methods text", (text, f) => {
            assert.ok(text.includes(`${f.plainName} (${f.technicalName})`), `names the algorithm: ${text}`);
            assert.ok(
                text.includes(`computed over ${f.nodes} nodes and ${f.edges} edges`),
                `names the counts: ${text}`,
            );
            for (const [key, value] of Object.entries(f.record.params))
                assert.ok(
                    text.includes(`${key} = ${typeof value === "string" ? value : JSON.stringify(value)}`),
                    `names the setting ${key}: ${text}`,
                );
            if (f.record.seed === null) assert.ok(!text.includes("Seed:"), "no seed for a run with none");
            else assert.ok(text.includes(`Seed: ${f.record.seed}.`), `names the seed: ${text}`);
        }),
        copyCase("Copy as JSON", "as JSON", (text, f) => {
            const copied = JSON.parse(text);
            assert.deepEqual(copied, f.record);
            assert.equal(copied.algorithm, "louvain");
        }),
        copyCase("Copy as command", "as command", (text, f) => {
            assert.ok(f.command !== null, "the run has a command");
            assert.deepEqual(JSON.parse(text), f.command);
            assert.ok(text.includes("louvain"), `the command names the algorithm: ${text}`);
        }),
        copyCase("Copy as TSV", "as TSV", (text, f) => {
            assert.equal(text, f.tsv);
            assert.equal(text.trim().split("\n").length, f.nodes + 1, "a header and a row per node");
        }),
        copyCase("Copy member ids", "member ids", (text, f) => {
            assert.deepEqual(text.split("\n"), f.members);
            assert.equal(f.members.length, f.nodes, "every node is in a Louvain group");
        }),
    ],
};
