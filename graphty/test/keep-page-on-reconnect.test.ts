/**
 * Returning to a dev-server tab: the page stays unless the server restarted or the page missed a
 * change. A real Vite dev server with the plugin serves a tiny page to Chromium; the tab is frozen
 * as a browser freezes a background tab, the server drops its WebSocket meanwhile (as Safari does on
 * a tab switch or sleep), and the tab is woken.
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

const writeDep = (value: number): void => writeFileSync(join(root, "dep.js"), `export const value = ${value};\n`);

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
    writeDep(1);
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

/** Changes the page's dependency on disk and waits until the server has handled it. */
async function changeDep(to: number): Promise<void> {
    const handled = new Promise<void>((resolve) => {
        hotUpdated = resolve;
    });
    writeDep(to);
    await handled;
}

it("keeps the page when nothing changed, and hot updates still arrive", async () => {
    await leaveAndReturn();
    assert.strictEqual(await loads(), 1, "returning to the tab reloaded the page");

    await changeDep(2);
    await page.waitForFunction(() => (window as { __value?: number }).__value === 2);
    assert.strictEqual(await loads(), 1, "the hot update reloaded the page");
});

it("reloads the page when it missed a change while away", async () => {
    await leaveAndReturn(() => changeDep(2));
    await page.waitForFunction(() => (window as { __value?: number }).__value === 2);
    assert.strictEqual(await loads(), 2);
});

it("reloads the page when the server restarted while away", async () => {
    await leaveAndReturn(() => server.restart());
    assert.strictEqual(await loads(), 2);
});
