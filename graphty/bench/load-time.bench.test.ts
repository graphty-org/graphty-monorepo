/**
 * @file How long the built graphty app takes to load its landing page (issue #8018). Recorded, and judged only by
 * `node tools/load-time.mjs` against benchmarks/results/load-time.json: this file asserts that each run reached the
 * landing page and drew its graph, never how long that took.
 *
 * Serves graphty/dist (the production build: `pnpm exec nx run graphty:build` first) with `vite preview` on a
 * loopback port of its own, and opens `/` RUNS times in headless Chromium, each in a fresh context (empty cache and
 * storage, so every run is a first visit). Times are from the navigation's start to:
 *   - landing usable: the app's `graphty-boot` event says the loading screen can go and the start page shows;
 *   - graph first frame: graphty-element's `graph-first-frame`, the hero graph's nodes are on screen;
 *   - graph settled: graphty-element's first `graph-frame-stable` while its `isGraphDrawn` is true, the first frame
 *     of the finished picture. The element also turns stable once before the data arrives, on its empty canvas,
 *     which is not the graph settling.
 * Each run then reloads the page in the same context, as a browser does when the reader returns to a tab it discarded
 * in the background: its files are in the cache and its storage is kept. The same three times are recorded for that
 * return (the owner asked for under about 2 s, never the 15 s the dev server took), and the run fails when the median
 * return takes TAB_RETURN_CEILING_MS or longer to show the landing page: the one time this file judges, because it is
 * an absolute promise to the reader, not a trend against a baseline. The return runs with TAB_RETURN_LATENCY_MS on
 * every request, as over the owner's Wi-Fi, so a page that comes back as many requests fails it as it would for him.
 * The events are heard in the capture phase on the document by a script that runs before the page's own, so the
 * benchmark depends on nothing in the app but those public signals.
 *
 * Run with: npx vitest run --project=bench (in graphty/). Writes benchmarks/out/load-time-app.json at the root.
 * LOAD_TIME_APP_DIST=<dir> times another build instead (an older commit's graphty/dist, to compare two commits).
 */

import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { type Browser, chromium, type Page } from "playwright";
import { preview, type PreviewServer } from "vite";
import { afterAll, assert, beforeAll, it } from "vitest";

import { summarize, writeLoadTimes } from "../../tools/load-time.mjs";
import { WAIT_GUARD_MS } from "../../tools/test-wait-guard.mjs";

const RUNS = 15;
/** The owner's ceiling for a return to a discarded tab: the landing page usable again in under about 2 s. */
const TAB_RETURN_CEILING_MS = 2000;
/**
 * The round trip each request of the return takes, as from a tablet on Wi-Fi, not the loopback of this machine. On
 * loopback even the dev server's roughly 1,400 module requests come back in under 2 s; over the owner's link they took
 * about 15 s. A page that needs many requests to come back fails the ceiling only when each one costs a round trip.
 */
const TAB_RETURN_LATENCY_MS = 50;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

let server: PreviewServer;
let browser: Browser;

beforeAll(async () => {
    server = await preview({
        root,
        configFile: false,
        logLevel: "warn",
        build: { outDir: process.env.LOAD_TIME_APP_DIST ?? "dist" },
        preview: { host: "127.0.0.1", port: 0 },
    });
    browser = await chromium.launch({ headless: true });
});

afterAll(async () => {
    await browser?.close();
    await server?.close();
});

/**
 * Rejects when the page fails: an uncaught error, a crash, a file the server could not serve, or the boot screen
 * reporting a failed step. This project has no hang guard, so a page that fails must end the run, not leave it waiting
 * for a graph that never comes.
 * @param page - the page
 * @returns a promise that only ever rejects
 */
function failure(page: Page): Promise<never> {
    return new Promise<never>((_, reject) => {
        page.on("pageerror", (error) => reject(new Error(`page error: ${error.message}`)));
        page.on("crash", () => reject(new Error("the page crashed")));
        page.on("requestfailed", (request) => {
            const reason = request.failure()?.errorText ?? "no reason";
            // A request the browser cancelled (the tab-return reload drops a start-page picture still
            // downloading) is not one the server failed to serve.
            if (reason !== "net::ERR_ABORTED") {
                reject(new Error(`request failed: ${request.url()} (${reason})`));
            }
        });
        page.on("response", (response) => {
            if (response.status() >= 400) {
                reject(new Error(`${response.status()} for ${response.url()}`));
            }
        });
        page.on("console", (message) => {
            if (message.text().startsWith("[load-time] boot error:")) {
                reject(new Error(message.text()));
            }
        });
    });
}

/** What the page heard, in milliseconds since its navigation started. */
interface Marks {
    landing: number;
    firstFrame: number;
    settled: number;
    graphs: number;
}

declare global {
    interface Window {
        __loadTime?: Marks;
    }
}

/** Runs in the page before any of its scripts: hears the three signals and sets `__loadTime` once all have come. */
function listen(): void {
    const at: Partial<Record<"landing" | "firstFrame" | "settled", number>> = {};
    const done = (marks: Marks): void => {
        window.__loadTime = marks;
    };
    const hear = (key: "landing" | "firstFrame" | "settled"): void => {
        at[key] ??= performance.now();
        if (at.landing !== undefined && at.firstFrame !== undefined && at.settled !== undefined) {
            const graphs = document.querySelectorAll("graphty-element[data-start-page]").length;
            done({ landing: at.landing, firstFrame: at.firstFrame, settled: at.settled, graphs });
        }
    };
    document.addEventListener(
        "graphty-boot",
        (e) => {
            const { detail } = e as CustomEvent<{ done?: boolean; error?: boolean; line?: string }>;
            if (detail.error === true) {
                console.error(`[load-time] boot error: ${detail.line ?? ""}`);
            }
            if (detail.done === true) {
                hear("landing");
            }
        },
        true,
    );
    document.addEventListener("graph-first-frame", () => hear("firstFrame"), true);
    document.addEventListener(
        "graph-frame-stable",
        (e) => {
            if ((e.target as { isGraphDrawn?: boolean }).isGraphDrawn === true) {
                hear("settled");
            }
        },
        true,
    );
}

/**
 * The marks of the page's current load, once all three signals have come.
 * @param page - the page
 * @param failed - rejects when the page fails
 * @returns the marks
 */
async function loaded(page: Page, failed: Promise<never>): Promise<Marks> {
    // waitForFunction, not an evaluate of a promise: it gives up after the context's default timeout, the
    // repository's one wait guard, so a page whose requests stall without failing (a server that stopped
    // answering) cannot hold the run, and the CI job, forever.
    const ready = page.waitForFunction(() => window.__loadTime ?? null);
    return (await (await Promise.race([ready, failed])).jsonValue()) as Marks;
}

it("times the landing page and its graph, first and on a return to the tab", async () => {
    const { port } = server.httpServer.address() as AddressInfo;
    const runs: Marks[] = [];
    const returns: Marks[] = [];
    for (let i = 0; i < RUNS; i++) {
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        context.setDefaultTimeout(WAIT_GUARD_MS);
        const page = await context.newPage();
        await page.addInitScript(listen);
        const failed = failure(page);
        await Promise.race([page.goto(`http://127.0.0.1:${port}/`), failed]);
        const marks = await loaded(page, failed);
        // The return to a discarded tab: the same page reloaded, its cache and storage kept, over a link with a
        // round trip.
        const cdp = await context.newCDPSession(page);
        await cdp.send("Network.emulateNetworkConditions", {
            offline: false,
            latency: TAB_RETURN_LATENCY_MS,
            downloadThroughput: -1,
            uploadThroughput: -1,
        });
        await Promise.race([page.reload(), failed]);
        const back = await loaded(page, failed);
        await context.close();
        assert.strictEqual(marks.graphs, 1, "the landing page's graph is the one that drew");
        assert.strictEqual(back.graphs, 1, "the reloaded landing page's graph is the one that drew");
        console.log(`[load-time] app run ${i + 1}: ${JSON.stringify(marks)} returned: ${JSON.stringify(back)}`);
        runs.push(marks);
        returns.push(back);
    }
    const tabReturn = summarize(
        "app",
        "tab return landing usable",
        returns.map((r) => r.landing),
    );
    const file = writeLoadTimes("app", [
        summarize(
            "app",
            "landing usable",
            runs.map((r) => r.landing),
        ),
        summarize(
            "app",
            "graph first frame",
            runs.map((r) => r.firstFrame),
        ),
        summarize(
            "app",
            "graph settled",
            runs.map((r) => r.settled),
        ),
        tabReturn,
        summarize(
            "app",
            "tab return graph settled",
            returns.map((r) => r.settled),
        ),
    ]);
    console.log(`[load-time] wrote ${file}`);
    assert.isBelow(
        tabReturn.medianMs,
        TAB_RETURN_CEILING_MS,
        `a return to the tab shows the landing page in under ${TAB_RETURN_CEILING_MS} ms (median of ${RUNS})`,
    );
});
