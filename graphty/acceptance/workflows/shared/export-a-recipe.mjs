/**
 * Export a recipe: Export... > Recipe saves the data sources, the column roles and the joins, so
 * the same load can be repeated. The walk opens messages.csv and joins people.csv onto its nodes, so
 * the recipe has two sources and a join to write (design/user-research/app-coverage/acceptance/common-functionality.md,
 * "Export a recipe").
 *
 * The export is caught as the browser's download and saved under
 * tmp/workflow-acceptance/downloads/export-a-recipe/.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { openFile, place } from "../steps.mjs";

const FOLDER = join(
    fileURLToPath(new URL("../../../..", import.meta.url)),
    "tmp/workflow-acceptance/downloads/export-a-recipe",
);

/**
 * Click a control that downloads a file, and keep the file under its own name.
 * @param u the user's hands
 * @param target the control
 */
async function download(u, target) {
    rmSync(FOLDER, { recursive: true, force: true });
    const coming = u.page.waitForEvent("download");
    await u.click(target);
    const file = await coming;
    await file.saveAs(join(FOLDER, file.suggestedFilename()));
}

/**
 * The recipe file the export wrote.
 * @returns its name and its parsed contents
 */
function recipeFile() {
    const [name] = readdirSync(FOLDER);
    return { name, recipe: JSON.parse(readFileSync(join(FOLDER, name), "utf8")) };
}

export default {
    id: "export-a-recipe",
    name: "Export a recipe",
    cases: [
        {
            name: "recipe",
            async walk(u) {
                await u.step("open messages.csv", () => openFile(u, "messages.csv"));
                await u.step("Data place > Add source > File... > people.csv > Join", async () => {
                    await place(u, "Data");
                    await u.click("Add source");
                    await u.upload(u.page.getByRole("menuitem", { name: /^File/ }), "people.csv");
                    const join = u.page.getByRole("region", { name: "Join people.csv" });
                    await join.getByRole("button", { name: "Join", exact: true }).click();
                    await join.waitFor({ state: "detached" });
                });
                await u.step("Export, Recipe, then Export", async () => {
                    await u.key("Control+e");
                    const dialog = u.page.getByRole("dialog", { name: "Export" });
                    await dialog
                        .getByRole("grid", { name: "What to export" })
                        .getByText("Recipe", { exact: true })
                        .click();
                    await download(u, dialog.getByRole("button", { name: "Export", exact: true }));
                });
            },
            checks: {
                "a recipe .json file downloads": async () => assert.match(recipeFile().name, /_recipe\.json$/),
                "it is the project's recipe: its sources, column roles and joins": async (g) => {
                    // as text, so it compares as the file does: a JSON file holds no undefined values
                    const project = await g.session((s) => JSON.stringify(s.recipe()));
                    assert.deepEqual(recipeFile().recipe, JSON.parse(project));
                },
                "it names both sources, the join of people.csv onto the messages, and column roles": async () => {
                    const { recipe } = recipeFile();
                    assert.equal(recipe.sources.length, 2, JSON.stringify(recipe.sources));
                    assert.equal(recipe.joins.length, 1, JSON.stringify(recipe.joins));
                    const [messages, people] = recipe.sources;
                    assert.deepEqual(
                        [recipe.joins[0].source, recipe.joins[0].onto],
                        [people.key, messages.key],
                        JSON.stringify({ sources: recipe.sources, joins: recipe.joins }),
                    );
                    assert.ok(
                        recipe.columns.some((c) => (c.roles ?? []).length > 0),
                        `a column has a role: ${JSON.stringify(recipe.columns)}`,
                    );
                },
            },
        },
    ],
};
