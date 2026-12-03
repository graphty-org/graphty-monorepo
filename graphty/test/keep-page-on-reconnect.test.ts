/**
 * Returning to a dev-server tab: the page stays and plays the hot updates it missed, unless the
 * server restarted or a missed change needs a full reload. A real Vite dev server with the plugin
 * serves a tiny page to Chromium; the tab is frozen as a browser freezes a background tab, the server
 * drops its WebSocket meanwhile (as Safari does on a tab switch or sleep), and the tab is woken.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type Browser, type CDPSession, chromium, type Page } from "playwright";
import { createServer, type Plugin, type ViteDevServer } from "vite";
import { afterAll, afterEach, assert, beforeAll, beforeEach, it } from "vitest";

import { keepPageOnReconnect } from "../vite.keep-page";

let browser: Browser;
let server: ViteDevServer;
let page: Page;
let cdp: CDPSession;
let root: string;
let url: string;
let hotUpdated: () => void = () => undefined;

/**
 * A free port, so a restarted server listens where the page expects it.
 * @returns the port.
 */
const freePort = (): Promise<number> =>
    new Promise((resolve) => {
        const probe = createNetServer().listen(0, "127.0.0.1", () => {
            const address = probe.address();
            probe.close(() => resolve(typeof address === "object" && address ? address.port : 0));
        });
    });

/** Tells the test when the server has handled a file change (after the plugin has counted it). */
const seeChange: Plugin = {
    name: "test:see-change",
    hotUpdate() {
        hotUpdated();
    },
};

beforeAll(async () => {
    browser = await chromium.launch();
});

afterAll(async () => {
    await browser.close();
});

beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "keep-page-"));
    writeFileSync(join(root, "index.html"), `<!doctype html><script type="module" src="/main.js"></script>`);
    writeFileSync(
        join(root, "main.js"),
        `import { value } from "./dep.js";
window.__value = value;
import.meta.hot.accept("./dep.js", (m) => { window.__value = m.value; });\n`,
    );
    writeFileSync(join(root, "dep.js"), "export const value = 1;\n");
    const port = await freePort();
    server = await createServer({
        root,
        configFile: false,
        logLevel: "silent",
        plugins: [keepPageOnReconnect(), seeChange],
        server: { host: "127.0.0.1", port, strictPort: true },
    });
    await server.listen();
    url = `http://127.0.0.1:${port}/`;
    page = await browser.newPage();
    page.setDefaultTimeout(0);
    // Counts the page's loads across reloads.
    await page.addInitScript(() => {
        sessionStorage.setItem("loads", String(Number(sessionStorage.getItem("loads") ?? "0") + 1));
    });
    const connected = page.waitForEvent("websocket");
    await page.goto(url);
    await page.waitForFunction(() => (window as { __value?: number }).__value === 1);
    await connected;
    cdp = await page.context().newCDPSession(page);
});

afterEach(async () => {
    await page.close();
    await server.close();
    rmSync(root, { recursive: true, force: true });
});

const loads = (): Promise<number> => page.evaluate(() => Number(sessionStorage.getItem("loads")));

/**
 * Freezes the tab, runs what happens while the reader is away, drops the dev server's WebSocket and
 * wakes the tab, then waits for the page's next WebSocket (a reconnect, or the reloaded page's).
 * @param away - what happens on the server while the tab is frozen.
 */
async function leaveAndReturn(away: () => Promise<void> = () => Promise.resolve()): Promise<void> {
    await cdp.send("Page.setWebLifecycleState", { state: "frozen" });
    for (const client of server.ws.clients) {
        client.socket.terminate();
    }
    await away();
    const next = page.waitForEvent("websocket");
    await cdp.send("Page.setWebLifecycleState", { state: "active" });
    await next;
    await page.waitForFunction(() => (window as { __value?: number }).__value !== undefined);
}

/**
 * Changes a file on disk and waits until the server has handled it. The change is also announced to
 * the server's watcher, which drops a second change to the same file within 50 ms.
 * @param file - the file's name in the page's folder.
 * @param content - its new content.
 */
async function change(file: string, content: string): Promise<void> {
    const handled = new Promise<void>((resolve) => {
        hotUpdated = resolve;
    });
    writeFileSync(join(root, file), content);
    server.watcher.emit("change", join(root, file));
    await handled;
}

const changeDep = (to: number): Promise<void> => change("dep.js", `export const value = ${to};\n`);

it("keeps the page when nothing changed, and hot updates still arrive", async () => {
    await leaveAndReturn();
    assert.strictEqual(await loads(), 1, "returning to the tab reloaded the page");

    await changeDep(2);
    await page.waitForFunction(() => (window as { __value?: number }).__value === 2);
    assert.strictEqual(await loads(), 1, "the hot update reloaded the page");
});

it("plays a hot update it missed while away, without reloading", async () => {
    await leaveAndReturn(() => changeDep(2));
    await page.waitForFunction(() => (window as { __value?: number }).__value === 2);
    assert.strictEqual(await loads(), 1, "a missed hot update reloaded the page");
    await changeDep(3);
    await page.waitForFunction(() => (window as { __value?: number }).__value === 3);
    assert.strictEqual(await loads(), 1, "the next hot update reloaded the page");
});

it("reloads the page when a change it missed needs a full reload", async () => {
    await leaveAndReturn(() => change("main.js", `import { value } from "./dep.js";\nwindow.__value = value + 10;\n`));
    await page.waitForFunction(() => (window as { __value?: number }).__value === 11);
    assert.strictEqual(await loads(), 2);
});

it("reloads the page when the server restarted while away", async () => {
    await leaveAndReturn(() => server.restart());
    assert.strictEqual(await loads(), 2);
});
