/**
 * Export an image: Export... > Image writes a PNG, JPEG or WebP at a chosen preset and size, with a
 * background and the legend in a chosen corner; a camera card exports the image from its view
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Export an image").
 *
 * Each export is caught as the browser's download and saved under
 * tmp/workflow-acceptance/downloads/export-an-image/; the checks decode it in the browser.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { byAttribute, everything, openFile } from "../steps.mjs";

const DOWNLOADS = join(fileURLToPath(new URL("../../../..", import.meta.url)), "tmp/workflow-acceptance/downloads");

/**
 * Where one export of this test is kept.
 * @param key the export's name in this test
 * @returns the folder
 */
const folder = (key) => join(DOWNLOADS, "export-an-image", key);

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
 * Open volunteers.graphml and color its nodes by role, so the graph has a legend to export.
 * @param u the user's hands
 */
async function openWithLegend(u) {
    await u.step("open volunteers.graphml", () => openFile(u, "volunteers.graphml"));
    await u.step("color the nodes by role", async () => {
        await everything(u);
        await byAttribute(u, "Node color by attribute", "role");
    });
}

/**
 * Control+E, then Image in the list of what to export.
 * @param u the user's hands
 * @returns the Export dialog
 */
async function exportImage(u) {
    await u.key("Control+e");
    const dialog = u.page.getByRole("dialog", { name: "Export" });
    await dialog.getByRole("grid", { name: "What to export" }).getByText("Image", { exact: true }).click();
    return dialog;
}

/**
 * Click one choice of a segmented line by its words: the radio is drawn under its label.
 * @param dialog the dialog
 * @param words the choice's label, or a pattern for it
 * @returns settles once clicked
 */
const choose = (dialog, words) =>
    dialog
        .getByText(words, typeof words === "string" ? { exact: true } : {})
        .first()
        .click();

/**
 * Decode an exported image in the browser.
 * @param g the readers
 * @param key the export's name in this test
 * @returns its name, width, height, how many distinct colors it holds, the alpha of its top-left
 *   pixel, and the sum of each corner region's bytes (a quarter of the width and height)
 */
async function image(g, key) {
    const { name, path } = downloaded(key);
    const type = { ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp" }[extname(name)];
    assert.ok(type, `${name} is a PNG, JPEG or WebP`);
    const facts = await g.page.evaluate(
        async ([data, mime]) => {
            const blob = await (await fetch(`data:${mime};base64,${data}`)).blob();
            const bitmap = await createImageBitmap(blob, { premultiplyAlpha: "none" });
            const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
            const context = canvas.getContext("2d");
            context.drawImage(bitmap, 0, 0);
            const { width, height } = bitmap;
            const px = context.getImageData(0, 0, width, height).data;
            const colors = new Set();
            for (let i = 0; i < px.length && colors.size < 5000; i += 4 * 7)
                colors.add((px[i] << 24) | (px[i + 1] << 16) | (px[i + 2] << 8) | px[i + 3]);
            const corner = (left, top) => {
                const [w, h] = [Math.floor(width / 4), Math.floor(height / 4)];
                let sum = 0;
                for (let y = top ? 0 : height - h; y < (top ? h : height); y++)
                    for (let x = left ? 0 : width - w; x < (left ? w : width); x++)
                        sum += px[(y * width + x) * 4] + px[(y * width + x) * 4 + 1] + px[(y * width + x) * 4 + 2];
                return sum;
            };
            return {
                width,
                height,
                colors: colors.size,
                topLeftAlpha: px[3],
                corners: {
                    "top-left": corner(true, true),
                    "top-right": corner(false, true),
                    "bottom-left": corner(true, false),
                    "bottom-right": corner(false, false),
                },
            };
        },
        [readFileSync(path).toString("base64"), type],
    );
    return { name, ...facts };
}

/**
 * The checks every export shares: its extension, its size against the canvas and its content.
 * @param key the export's name in this test
 * @param extension the file's extension, without the dot
 * @param multiplier the size's multiple of the canvas
 * @returns the checks
 */
const anImage = (key, extension, multiplier) => ({
    [`a .${extension} file downloads`]: async () => assert.equal(extname(downloaded(key).name), `.${extension}`),
    [`its pixel size is ${multiplier} times the canvas`]: async (g) => {
        const [shot, canvas] = [await image(g, key), await g.element((e) => e.getCanvasSize())];
        assert.deepEqual(
            [shot.width, shot.height],
            [canvas.width * multiplier, canvas.height * multiplier],
            `from a ${canvas.width} x ${canvas.height} canvas`,
        );
    },
    "the image is not one uniform color": async (g) => assert.ok((await image(g, key)).colors > 20),
});

/**
 * Views place, a saved camera's menu, Export image..., then Export in the dialog it opens.
 * @param u the user's hands
 * @param camera the saved camera's name
 * @param key the export's name in this test
 */
async function exportCamera(u, camera, key) {
    await u.page.getByRole("toolbar", { name: "Places" }).getByRole("button", { name: "Views", exact: true }).click();
    await u.click(`More for ${camera}`);
    await u.page.getByRole("menuitem", { name: "Export image...", exact: true }).click();
    const dialog = u.page.getByRole("dialog", { name: "Export image" });
    await download(u, key, dialog.getByRole("button", { name: "Export", exact: true }));
    await dialog.waitFor({ state: "hidden" });
}

export default {
    id: "export-an-image",
    name: "Export an image",
    cases: [
        {
            name: "PNG 2x with the legend",
            async walk(u) {
                await openWithLegend(u);
                await u.step("Export, Image, PNG 2x, legend off, then Export", async () => {
                    const dialog = await exportImage(u);
                    await choose(dialog, "PNG");
                    await choose(dialog, /^2x\b/);
                    await choose(dialog, "Off");
                    await download(u, "png-2x-no-legend", dialog.getByRole("button", { name: "Export", exact: true }));
                });
                await u.step("Export, Image, PNG 2x, legend top left, then Export", async () => {
                    const dialog = await exportImage(u);
                    await choose(dialog, "PNG");
                    await choose(dialog, /^2x\b/);
                    await choose(dialog, "Top left");
                    await download(u, "png-2x-legend", dialog.getByRole("button", { name: "Export", exact: true }));
                });
            },
            checks: {
                ...anImage("png-2x-legend", "png", 2),
                "the top-left corner differs from the same export with the legend off, more than any other corner":
                    async (g) => {
                        const [on, off] = [await image(g, "png-2x-legend"), await image(g, "png-2x-no-legend")];
                        assert.equal(off.width, on.width);
                        const change = Object.fromEntries(
                            Object.keys(on.corners).map((c) => [c, Math.abs(on.corners[c] - off.corners[c])]),
                        );
                        assert.ok(change["top-left"] > 0, "the top-left corner changed");
                        for (const corner of ["top-right", "bottom-left", "bottom-right"])
                            assert.ok(change[corner] < change["top-left"], JSON.stringify(change));
                    },
            },
        },
        {
            name: "For print preset",
            async walk(u) {
                await openWithLegend(u);
                await u.step("Export, Image, For print, then Export", async () => {
                    const dialog = await exportImage(u);
                    await choose(dialog, "For print");
                    await download(u, "print", dialog.getByRole("button", { name: "Export", exact: true }));
                });
            },
            checks: anImage("print", "png", 4),
        },
        {
            name: "JPEG",
            async walk(u) {
                await openWithLegend(u);
                await u.step("Export, Image, JPEG 1x, then Export", async () => {
                    const dialog = await exportImage(u);
                    await choose(dialog, "JPEG");
                    await choose(dialog, /^1x\b/);
                    await download(u, "jpeg", dialog.getByRole("button", { name: "Export", exact: true }));
                });
            },
            checks: anImage("jpeg", "jpg", 1),
        },
        {
            name: "WebP",
            async walk(u) {
                await openWithLegend(u);
                await u.step("Export, Image, WebP 1x, then Export", async () => {
                    const dialog = await exportImage(u);
                    await choose(dialog, "WebP");
                    await choose(dialog, /^1x\b/);
                    await download(u, "webp", dialog.getByRole("button", { name: "Export", exact: true }));
                });
            },
            checks: anImage("webp", "webp", 1),
        },
        {
            name: "transparent background (PNG)",
            async walk(u) {
                await openWithLegend(u);
                await u.step("Export, Image, PNG 1x, Transparent, legend off, then Export", async () => {
                    const dialog = await exportImage(u);
                    await choose(dialog, "PNG");
                    await choose(dialog, /^1x\b/);
                    await choose(dialog, "Transparent");
                    await choose(dialog, "Off");
                    await download(u, "transparent", dialog.getByRole("button", { name: "Export", exact: true }));
                });
            },
            checks: {
                ...anImage("transparent", "png", 1),
                "an empty corner pixel is fully transparent": async (g) =>
                    assert.equal((await image(g, "transparent")).topLeftAlpha, 0),
            },
        },
        {
            name: "per camera view",
            async walk(u) {
                await u.step("open a project with saved cameras", () => openFile(u, "w1018-deliverable.graphty.json"));
                await u.step("Views, the Overview camera's menu, Export image..., then Export", () =>
                    exportCamera(u, "Overview", "camera"),
                );
                await u.step("Views, the Top camera's menu, Export image..., then Export", () =>
                    exportCamera(u, "Top", "camera-top"),
                );
            },
            checks: {
                // the camera's Export image... opens on the To share preset: PNG at 2x
                ...anImage("camera", "png", 2),
                "the file is named for the Overview camera": async () =>
                    assert.match(downloaded("camera").name, /_overview\.png$/),
                "the Overview image differs from the Top camera's image": async (g) => {
                    const [overview, top] = [await image(g, "camera"), await image(g, "camera-top")];
                    assert.match(downloaded("camera-top").name, /_top\.png$/);
                    assert.notDeepEqual(overview.corners, top.corners);
                },
            },
        },
        {
            name: "SVG or PDF",
            pending: [
                {
                    step: 1,
                    action: "Export, Image, SVG or PDF",
                    reason: "graphty-element can write vector images, but the app offers only PNG, JPEG and WebP",
                },
            ],
        },
    ],
};
