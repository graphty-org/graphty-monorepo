/**
 * Export styles and reuse them: Export... > Styles writes a .style.json of the layers alone, and
 * opening it in another project adds its layers there
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Export styles and reuse
 * them").
 *
 * The export is caught as the browser's download and saved under
 * tmp/workflow-acceptance/downloads/export-and-reuse-styles/.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { fill, newLayer, openSample } from "../steps.mjs";

const ORANGE = "#FFA500";

/**
 * Where one case's export is kept.
 * @param key the case's name in this test
 * @returns the folder
 */
const folder = (key) =>
    join(
        fileURLToPath(new URL("../../../..", import.meta.url)),
        "tmp/workflow-acceptance/downloads/export-and-reuse-styles",
        key,
    );

/**
 * The style file one case exported.
 * @param key the case's name in this test
 * @returns its name, path and parsed contents
 */
function styleFile(key) {
    const [name] = readdirSync(folder(key));
    const path = join(folder(key), name);
    return { name, path, style: JSON.parse(readFileSync(path, "utf8")) };
}

/**
 * Open the Florentine families, add a layer that fills every node orange, then Export, Styles,
 * Export, keeping the file.
 * @param u the user's hands
 * @param key the case's name in this test
 */
async function exportOrangeStyles(u, key) {
    await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
    await u.step("add a layer that fills every node orange", async () => {
        await newLayer(u);
        await fill(u, "orange");
    });
    await u.step("Export, Styles, then Export", async () => {
        await u.key("Control+e");
        const dialog = u.page.getByRole("dialog", { name: "Export" });
        await dialog.getByRole("grid", { name: "What to export" }).getByText("Styles", { exact: true }).click();
        rmSync(folder(key), { recursive: true, force: true });
        const coming = u.page.waitForEvent("download");
        await u.click(dialog.getByRole("button", { name: "Export", exact: true }));
        const file = await coming;
        await file.saveAs(join(folder(key), file.suggestedFilename()));
    });
}

export default {
    id: "export-and-reuse-styles",
    name: "Export styles and reuse them",
    cases: [
        {
            name: "export",
            async walk(u) {
                await exportOrangeStyles(u, "export");
            },
            checks: {
                "a .style.json file downloads": async () => assert.match(styleFile("export").name, /\.style\.json$/),
                "it holds the layers, Layer 1 among them, and no graph data": async () => {
                    const { style } = styleFile("export");
                    assert.equal(style.kind, "graphty-style");
                    assert.ok(
                        style.layers.some((l) => l.name === "Layer 1"),
                        JSON.stringify(style.layers.map((l) => l.name)),
                    );
                    assert.equal(style.nodes, undefined);
                    assert.equal(style.data, undefined);
                },
            },
        },
        {
            name: "import into another project",
            async walk(u) {
                await exportOrangeStyles(u, "import");
                await u.step("Main menu, Back to start, Discard, then open the karate club sample", async () => {
                    await u.click("Main menu");
                    await u.page.getByRole("menuitem", { name: "Back to start", exact: true }).click();
                    await u.page
                        .getByRole("dialog", { name: "Discard unsaved changes?" })
                        .getByRole("button", { name: "Discard" })
                        .click();
                    await openSample(u, "Zachary's karate club");
                });
                await u.step("Main menu, Open project or file..., then the style file", async () => {
                    await u.click("Main menu");
                    await u.upload(
                        u.page.getByRole("menuitem", { name: /^Open project or file/ }),
                        styleFile("import").path,
                    );
                });
            },
            checks: {
                "the karate club's layers now include Layer 1": async (g) =>
                    assert.ok((await g.layers()).includes("Layer 1"), JSON.stringify(await g.layers())),
                "the karate club is still its own 34 nodes and 78 edges": async (g) =>
                    assert.deepEqual(await g.counts(), { nodes: 34, edges: 78 }),
                "the layer applies to its data: every node is orange": async (g) =>
                    assert.deepEqual(new Set(Object.values(await g.nodeLook("node.color"))), new Set([ORANGE])),
            },
        },
    ],
};
