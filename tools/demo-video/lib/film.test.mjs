// No file comes from nowhere on camera: node --test tools/demo-video/lib/film.test.mjs
// While record.mjs films a clip (app.film), a file reaches the page only through the hand's drawn Open
// dialog (h.openFile). A setup shortcut (h.app.openFile, h.app.openSample) throws however deep in a
// helper it is called, and a bare browser file chooser is listed as a problem assemble.mjs refuses.
// Driven in Chromium against a stand-in start page: real clicks, the page's own file input, and what
// the page says it opened.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import * as app from "./app.mjs";
import { createHuman } from "./human.mjs";

const FILE = new URL("../data/round2/transfers.csv", import.meta.url).pathname;
const START_PAGE = `<!doctype html><body style="margin:0">
<button style="position:absolute;left:800px;top:500px;width:200px;height:48px">Open a file</button>
<input type="file" hidden><p id="opened">nothing</p>
<script>
const input = document.querySelector("input");
document.querySelector("button").onclick = () => input.click();
input.onchange = () => { document.getElementById("opened").textContent = input.files[0].name; };
</script></body>`;

let browser;
before(async () => {
    const { chromium } = await import("playwright");
    browser = await chromium.launch({ headless: true });
});
after(() => browser?.close());

async function startPage() {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    await page.setContent(START_PAGE);
    return page;
}
const opened = (page) => page.locator("#opened").textContent();

// a clip helper that loads its data with a setup shortcut, the way bank2D does
async function helperThatOpensOffCamera(h) {
    await h.app.openFile(h.file);
}

test("a setup shortcut called on camera, even from a helper, throws and loads nothing", async () => {
    const page = await startPage();
    const problems = [];
    const stop = app.film(page, problems);
    const h = {
        app: { openFile: (f) => app.openFile(page, f), openSample: (n) => app.openSample(page, n) },
        file: FILE,
    };
    await assert.rejects(helperThatOpensOffCamera(h), /a file came from nowhere/);
    await assert.rejects(h.app.openSample("Les Miserables"), /a file came from nowhere/);
    stop();
    assert.equal(await opened(page), "nothing");
    await page.close();
});

test("a bare file chooser on camera is a problem; the same chooser in setup is not", async () => {
    const page = await startPage();
    const bare = async () => {
        const chooser = page.waitForEvent("filechooser");
        await page.getByRole("button", { name: "Open a file" }).click();
        await (await chooser).setFiles(FILE);
    };
    const problems = [];
    await bare(); // setup: not filming
    assert.deepEqual(problems, []);
    const stop = app.film(page, problems);
    await bare();
    stop();
    assert.equal(await opened(page), "transfers.csv");
    assert.equal(problems.length, 1);
    assert.match(problems[0], /a file came from nowhere/);
    await page.close();
});

test("h.openFile on camera opens the file through a drawn Open dialog, with no problem", async () => {
    const page = await startPage();
    const h = await createHuman(page, "film-test");
    const problems = [];
    const stop = app.film(page, problems);
    await h.openFile(page.getByRole("button", { name: "Open a file" }), FILE, { minMs: 0 });
    stop();
    assert.deepEqual(problems, []);
    assert.equal(await opened(page), "transfers.csv");
    const kinds = h.events.map((e) => e.type);
    assert.ok(kinds.indexOf("window") >= 0 && kinds.indexOf("window") < kinds.indexOf("choose-file"), kinds.join());
    await page.close();
});
