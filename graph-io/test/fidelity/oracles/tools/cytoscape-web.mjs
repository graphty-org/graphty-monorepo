#!/usr/bin/env node
// Re-creates the Cytoscape Web oracles: CX2 files written by NDEx / Cytoscape Web that Cytoscape desktop
// cannot open, loaded into Cytoscape Web (https://web.cytoscape.org, the hosted app; it has no release to
// pin, so the oracle.json records the version its About dialog names) the way a person would, and
// exported by Cytoscape Web itself as SVG.
//
//   node cytoscape-web.mjs [sample-id ...]      (no ids: every sample in SAMPLES below)
//
// Steps per sample, in headless Chromium with a fresh profile: open the app; decline its cookies and its
// tour; Data > Import from file, the committed file; close the side and table panels; resize the window
// until the network view (#cy-container) is 1200 x 900; press the view's "fit" button; Data > Export >
// Network to Image..., file type SVG, "Export full network image" unchecked (the view as shown); keep the
// download. The file is loaded twice, each time in a new browser, and oracle.json says whether the two
// exports were the same bytes. Chromium draws with the repository's pinned fonts (visual-fonts/), so the
// labels wrap as they do in the other oracles. Nothing in the SVG is changed.
// Then run rasterize.mjs on the written SVGs for the PNGs.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const oracles = resolve(here, "..");
const repo = resolve(here, "../../../../..");
const W = 1200;
const H = 900;
const APP = "https://web.cytoscape.org/";
const fonts = join(repo, "visual-fonts");
if (!existsSync(join(fonts, "fonts.conf"))) throw new Error(`cytoscape-web.mjs: no visual-fonts/ at ${fonts}`);

/** The samples Cytoscape Web draws: id and the committed file, relative to the repository. */
const SAMPLES = {
    "cx2-imatinib-smpdb": "graph-io/test/corpus/styles/cx2/fidelity/imatinib-smpdb.cx2",
};

const { chromium } = createRequire(join(repo, "graphty-element/package.json"))("playwright");
const sha = (b) => createHash("sha256").update(b).digest("hex");

/**
 * Loads one file into Cytoscape Web in a new browser and exports its view as SVG.
 * @param {string} file - absolute path of the file
 * @returns {Promise<{svg: string, version: string, browser: string, nodes: string}>} the export and what the app said
 */
async function exportOnce(file) {
    const browser = await chromium.launch({
        args: ["--font-render-hinting=none"],
        env: { ...process.env, FONTCONFIG_FILE: join(fonts, "fonts.conf") },
    });
    try {
        const page = await browser.newPage({ viewport: { width: 1600, height: 1100 }, deviceScaleFactor: 1 });
        await page.goto(APP, { waitUntil: "networkidle", timeout: 120000 });
        const dismiss = async () => {
            for (const name of ["Decline", "Explore on my own"]) {
                const b = page.getByRole("button", { name });
                if (await b.count()) await b.first().click();
            }
        };
        await dismiss();
        await page.getByText("Import from file").first().click();
        await page.setInputFiles("input[type=file]", file);
        // the workspace lists the loaded network with its counts ("N: 75 (0) / E: 159 (0)")
        const counts = /N: \d+ \(\d+\) \/ E: \d+ \(\d+\)/;
        await page.waitForFunction((re) => new RegExp(re).test(globalThis.document.body.innerText), counts.source);
        const nodes = counts.exec(await page.evaluate(() => globalThis.document.body.innerText))[0];
        await page.waitForLoadState("networkidle");
        await dismiss();
        const close = page.getByRole("button", { name: "Close panel" });
        while (await close.count()) {
            const before = await close.count();
            await close.first().click();
            await close.nth(before - 1).waitFor({ state: "detached" });
        }
        const view = page.locator("#cy-container");
        // the panels and the view animate as they resize: measure once the view keeps one size for 10 frames
        const settled = async () => {
            await page.evaluate(() => delete globalThis.__viewSize);
            await page.waitForFunction(() => {
                const b = globalThis.document.querySelector("#cy-container").getBoundingClientRect();
                const key = `${b.width}x${b.height}`;
                const s = (globalThis.__viewSize ??= { key: "", frames: 0 });
                s.frames = s.key === key ? s.frames + 1 : 0;
                s.key = key;
                return s.frames >= 10;
            });
        };
        await settled();
        for (let i = 0; i < 5; i++) {
            const b = await view.boundingBox();
            if (Math.round(b.width) === W && Math.round(b.height) === H) break;
            const vp = page.viewportSize();
            await page.setViewportSize({
                width: Math.round(vp.width + W - b.width),
                height: Math.round(vp.height + H - b.height),
            });
            await settled();
        }
        const r = await view.boundingBox();
        if (Math.round(r.width) !== W || Math.round(r.height) !== H)
            throw new Error(`view is ${r.width} x ${r.height}`);
        await page.getByRole("button", { name: "fit" }).click();
        await page.waitForLoadState("networkidle");

        await page.getByText("Help", { exact: true }).first().click();
        await page.getByText("About Cytoscape Web", { exact: true }).click();
        const about = page.getByRole("dialog");
        await about.waitFor();
        // "Version: 1.1.1 Build ID: c3118c5-... Build Date: ..."
        const version = /Version: .*?(?= Cache Version)/.exec((await about.innerText()).replace(/\s+/g, " "))[0];
        await about.getByRole("button").first().click(); // its close (x) button
        await about.waitFor({ state: "detached" });

        await page.getByText("Data", { exact: true }).first().click();
        await page.getByText("Export", { exact: true }).first().click();
        await page.getByText("Network to Image...", { exact: true }).first().click();
        await page.getByText("PNG", { exact: true }).first().click();
        await page.getByRole("option", { name: "SVG" }).click();
        const full = page.getByLabel("Export full network image");
        if (await full.isChecked()) await full.uncheck();
        const [download] = await Promise.all([
            page.waitForEvent("download"),
            page
                .getByRole("button", { name: /^Export/ })
                .last()
                .click(),
        ]);
        const path = await download.path();
        return { svg: readFileSync(path, "utf8"), version, browser: browser.version(), nodes };
    } finally {
        await browser.close();
    }
}

const ids = process.argv.slice(2);
for (const id of ids.length ? ids : Object.keys(SAMPLES)) {
    const rel = SAMPLES[id];
    if (!rel) throw new Error(`${id} is not a Cytoscape Web sample`);
    const file = join(repo, rel);
    const first = await exportOnce(file);
    const second = await exportOnce(file);
    const svgPath = join(oracles, `${id}.svg`);
    const same = first.svg === second.svg;
    writeFileSync(svgPath, first.svg);
    const meta = {
        sample: id,
        file: rel,
        sha256: sha(readFileSync(file)),
        program: "Cytoscape Web",
        version: `${first.version} (${APP}, its About dialog)`,
        route: "cytoscape-web",
        command:
            "fresh headless Chromium at 1600 x 1100; open the app; decline cookies and the tour; Data > Import from file <file>; close the side and table panels; resize the window until #cy-container is 1200 x 900; the view's fit button; Data > Export > Network to Image..., SVG, 'Export full network image' unchecked; the download",
        standIn: false,
        network: { counts: first.nodes },
        canvas: { widthPx: W, heightPx: H, background: "none (the page behind it is white)" },
        browser: `Playwright Chromium ${first.browser}, headless`,
        fonts: "Chromium measured and wrapped the labels with the repository's pinned fonts (visual-fonts/fonts.conf); the SVG names the style's families (sans-serif)",
        svgPostprocessing: "none: the SVG is Cytoscape Web's export byte for byte",
        svgSha256: sha(first.svg),
        loads: same
            ? "two loads, each in a new browser, exported the same SVG byte for byte"
            : "two loads, each in a new browser, exported different SVGs; the first is kept",
        date: new Date().toISOString().slice(0, 10),
        regenerate: `node graph-io/test/fidelity/oracles/tools/cytoscape-web.mjs ${id} && node graph-io/test/fidelity/oracles/tools/rasterize.mjs graph-io/test/fidelity/oracles/${id}.svg`,
    };
    writeFileSync(join(oracles, `${id}.oracle.json`), `${JSON.stringify(meta, null, 4)}\n`);
    console.log(`${id}: ${relative(repo, svgPath)} (${same ? "both loads agree" : "LOADS DIFFER"})`);
}
