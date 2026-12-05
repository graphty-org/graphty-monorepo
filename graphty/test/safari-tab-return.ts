/**
 * Returning to a graphty tab that real Safari has had in the background (issue #11177). macOS only: it drives
 * Safari through safaridriver (graphty-element/test/lifecycle/safaridriver.ts), which no Linux machine has, so it
 * runs in .github/workflows/work-protection-macos.yml.
 *
 * Serves the app, opens `/` in Safari and waits for its `graphty-boot` event with `detail.done`. Then, ROUNDS
 * times: opens a second tab, keeps it in front for HOLD_MS, and switches back to the graphty tab. A script the
 * server puts first in the page's head counts the page's loads in `sessionStorage` (it survives a reload of the
 * same tab) and records `performance.now()` -- the time since that load's navigation started -- when
 * `graphty-boot` says done. A round that did not reload counts as 0 ms. It passes when the median round is under
 * LIMIT_MS, and exits 1 otherwise.
 *
 *   pnpm exec tsx graphty/test/safari-tab-return.ts            the built app (graphty/dist), with `vite preview`
 *   pnpm exec tsx graphty/test/safari-tab-return.ts --dev      the dev server, from graphty/vite.config.ts
 */

import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createServer, type Plugin, preview } from "vite";

import { type Safari, startSafariDriver } from "../../graphty-element/test/lifecycle/safaridriver";
import { WAIT_GUARD_MS } from "../../tools/test-wait-guard.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Returns over which the median is taken. */
export const ROUNDS = 5;
/** How long the second tab stays in front: the background time the issue asks for. */
export const HOLD_MS = 60_000;
/** The median return must reach `graphty-boot` done in less than this. */
export const LIMIT_MS = 2000;

/** One return to the graphty tab. */
export interface Round {
    /** Whether the tab loaded the page again. */
    reloaded: boolean;
    /** When it did, ms from that load's navigation start to `graphty-boot` done. */
    bootMs: number | null;
}

/**
 * The median return and whether it passes: a round that did not reload counts as 0 ms.
 * @param rounds - the returns
 * @returns the median in ms and the verdict
 */
export function judge(rounds: readonly Round[]): { medianMs: number; pass: boolean } {
    if (rounds.length === 0) {
        throw new Error("no rounds to judge");
    }
    const ms = rounds.map((r) => (r.reloaded ? (r.bootMs ?? Number.POSITIVE_INFINITY) : 0)).sort((a, b) => a - b);
    const mid = ms.length >> 1;
    const medianMs = ms.length % 2 === 1 ? ms[mid] : (ms[mid - 1] + ms[mid]) / 2;
    return { medianMs, pass: medianMs < LIMIT_MS };
}

/** Runs first in the page: counts its loads and the times it was hidden, and hears `graphty-boot` done. */
const COUNTER = `<script>(function () {
    var loads = Number(sessionStorage.getItem("tabReturn.loads") || "0") + 1;
    sessionStorage.setItem("tabReturn.loads", String(loads));
    window.__tabReturn = { loads: loads, bootMs: null };
    document.addEventListener("visibilitychange", function () {
        if (document.visibilityState === "hidden") {
            sessionStorage.setItem("tabReturn.hidden", String(Number(sessionStorage.getItem("tabReturn.hidden") || "0") + 1));
        }
    });
    document.addEventListener("graphty-boot", function (e) {
        if (e.detail && e.detail.done === true && window.__tabReturn.bootMs === null) {
            window.__tabReturn.bootMs = performance.now();
        }
    }, true);
})();</script>`;

/**
 * Puts COUNTER first in the page's head: through transformIndexHtml on the dev server, and by serving the built
 * index.html itself on the preview server, which runs no html transform.
 * @param dist - the built app's folder, for the preview server
 * @returns the plugin
 */
function counter(dist: string): Plugin {
    const inject = (html: string): string => html.replace(/<head>/i, `<head>${COUNTER}`);
    return {
        name: "test:tab-return-counter",
        transformIndexHtml: { order: "pre", handler: inject },
        configurePreviewServer(server) {
            server.middlewares.use((req, res, next) => {
                if (req.url !== "/" && req.url !== "/index.html") {
                    next();
                    return;
                }
                res.setHeader("content-type", "text/html");
                res.end(inject(readFileSync(path.join(dist, "index.html"), "utf8")));
            });
        },
    };
}

/** What the page's counter holds. */
interface PageState {
    loads: number;
    hidden: number;
    bootMs: number | null;
}

/**
 * Waits in the page until `graphty-boot` has said done, then reads the counter.
 * @param safari - the session, on the graphty tab
 * @returns the counter
 */
function booted(safari: Safari): Promise<PageState> {
    return safari.execute<PageState>(`
        const t = window.__tabReturn;
        if (t.bootMs === null) {
            await new Promise((resolve) => document.addEventListener("graphty-boot", (e) => {
                if (e.detail && e.detail.done === true) resolve();
            }, true));
        }
        return { loads: t.loads, hidden: Number(sessionStorage.getItem("tabReturn.hidden") || "0"), bootMs: t.bootMs };
    `);
}

/**
 * Serves the app with the load counter first in its page.
 * @param dev - the dev server instead of the built app
 * @param dist - the built app's folder (TAB_RETURN_DIST, else graphty/dist)
 * @returns the page's URL and a close
 */
export async function serve(
    dev: boolean,
    dist = process.env.TAB_RETURN_DIST ?? path.join(ROOT, "dist"),
): Promise<{ url: string; close: () => Promise<void> }> {
    const plugins = [counter(dist)];
    const server = dev
        ? await (
              await createServer({
                  root: ROOT,
                  configFile: path.join(ROOT, "vite.config.ts"),
                  plugins,
                  server: { host: "127.0.0.1", port: 0 },
              })
          ).listen()
        : await preview({
              root: ROOT,
              configFile: false,
              logLevel: "warn",
              build: { outDir: dist },
              plugins,
              preview: { host: "127.0.0.1", port: 0 },
          });
    const { port } = server.httpServer?.address() as AddressInfo;
    // A local .env can turn on https for the dev server (vite.config.ts); CI has none.
    const { https } = dev ? server.config.server : server.config.preview;
    return { url: `${https ? "https" : "http"}://127.0.0.1:${port}/`, close: () => server.close() };
}

/**
 * Opens the app in Safari and returns to its tab ROUNDS times.
 * @param dev - the dev server instead of the built app
 * @returns the rounds
 */
async function run(dev: boolean): Promise<Round[]> {
    const server = await serve(dev);
    const driver = await startSafariDriver();
    try {
        // A first load on a cold runner can outlast WebDriver's default 30 s script timeout.
        const safari = await driver.session({ scriptTimeout: WAIT_GUARD_MS });
        try {
            await safari.navigate(server.url);
            const first = await booted(safari);
            console.log(`[tab-return] first load: graphty-boot done at ${Math.round(first.bootMs ?? 0)} ms`);
            const graphty = await safari.windowHandle();
            const rounds: Round[] = [];
            for (let i = 0; i < ROUNDS; i++) {
                const before = await booted(safari);
                const other = await safari.newTab();
                await safari.switchTo(other);
                await new Promise((resolve) => setTimeout(resolve, HOLD_MS));
                await safari.switchTo(graphty);
                const after = await booted(safari);
                await safari.switchTo(other);
                await safari.closeTab();
                await safari.switchTo(graphty);
                if (after.hidden <= before.hidden) {
                    throw new Error(
                        `round ${i + 1}: the graphty tab was never hidden, so it was never in the background`,
                    );
                }
                const round = {
                    reloaded: after.loads > before.loads,
                    bootMs: after.loads > before.loads ? after.bootMs : null,
                };
                console.log(`[tab-return] round ${i + 1}: ${JSON.stringify(round)}`);
                rounds.push(round);
            }
            return rounds;
        } finally {
            await safari.quit();
        }
    } finally {
        await driver.close();
        await server.close();
    }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    const dev = process.argv.includes("--dev");
    const { medianMs, pass } = judge(await run(dev));
    console.log(
        `[tab-return] ${dev ? "dev server" : "built app"}: median return ${Math.round(medianMs)} ms (limit ${LIMIT_MS} ms): ${pass ? "pass" : "FAIL"}`,
    );
    process.exitCode = pass ? 0 : 1;
}
