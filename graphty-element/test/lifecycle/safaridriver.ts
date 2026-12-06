/**
 * Real Safari, driven through `safaridriver` (macOS only) over plain W3C WebDriver with Node's own
 * `fetch`: no client library. Safari allows one automation session at a time, in its own window.
 *
 * `safaridriver --enable` must have been run once on the machine (the macOS workflow does it).
 */

import { type ChildProcess, execFile, spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import { promisify } from "node:util";

import { WAIT_GUARD_MS } from "../../../tools/test-wait-guard.mjs";
import { ownChild, processes } from "./processes";

/** A WebDriver session in Safari. */
export interface Safari {
    /** Load a URL in the session's window. */
    navigate(url: string): Promise<void>;
    /**
     * Close the current tab and go on in a new one of the same session. Leaving a page by navigating
     * does not end it in Safari: the back-forward cache keeps it, with its storage connections open.
     */
    replaceTab(): Promise<void>;
    /** The current tab's window handle. */
    windowHandle(): Promise<string>;
    /** Open a new tab, without switching to it; returns its handle. */
    newTab(): Promise<string>;
    /** Switch to the tab with this handle, bringing it to the front. */
    switchTo(handle: string): Promise<void>;
    /** Close the current tab; switch to another one before the next command. */
    closeTab(): Promise<void>;
    /** Run a script in the page; `arguments` holds `args`, and a returned promise is awaited. */
    execute<T>(script: string, args?: unknown[]): Promise<T>;
    /** Hide the window: WebDriver's minimize, else the Dock through AppleScript. */
    minimize(): Promise<"webdriver" | "osascript">;
    /** Bring the window back. */
    restore(): Promise<void>;
    /** End the session; Safari closes its automation window. */
    quit(): Promise<void>;
}

/** A running safaridriver. */
export interface SafariDriver {
    /**
     * Start a session.
     * @param options - scriptTimeout: how long `execute` may wait, in ms (WebDriver's default is 30 s)
     */
    session(options?: { scriptTimeout?: number }): Promise<Safari>;
    /** Stop the driver. */
    close(): Promise<void>;
}

/**
 * A free loopback port.
 * @returns The port.
 */
function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const { port } = server.address() as net.AddressInfo;
            server.close(() => resolve(port));
        });
    });
}

/**
 * Safari's processes, WebKit's, safaridriver's and the Web Inspector daemon's, one per line, for the log.
 * A session that fails to start (#5564) is diagnosed from what was running around it.
 * @returns The processes, or "none".
 */
function safariProcesses(): string {
    const found = processes().filter((p) => /Safari|WebKit|safaridriver|webinspectord/.test(p.cmdline));
    return found.length === 0 ? "none" : found.map((p) => `\n  ${p.pid} ${p.ppid} ${p.cmdline}`).join("");
}

/**
 * A line in the log with the time, so a step that hangs shows what the harness last waited for.
 * @param line - What happens or is awaited.
 */
function step(line: string): void {
    console.log(`[safari] ${new Date().toISOString()} ${line}`);
}

/**
 * A time as `log show --start` reads it: local time, to the second.
 * @param at - The time.
 * @returns The time, as YYYY-MM-DD HH:MM:SS.
 */
function logTime(at: Date): string {
    const two = (n: number): string => String(n).padStart(2, "0");
    return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`;
}

/**
 * Wait until webinspectord has finished registering the PID ("Application Updated" in the system log,
 * written once it has looked up the application's icon) since `since`, read from the log store.
 *
 * The registration is written once, so it is read from the store, not from a live `log stream`: a
 * stream that has printed its filter line can still miss it (#10202: the stream printed its filter
 * line at 06:06:16, webinspectord registered Safari at 06:06:22, the store held the line, and the
 * stream never passed it on, so the wait never ended). The store holds every registration since
 * `since`, whenever the wait begins. The lookups run one after another until the registration is
 * there; a Safari that never registers is bounded by the workflow step's limit.
 * @param pid - The application's PID.
 * @param since - Before the webinspectord that registers it started, from logTime.
 */
async function registered(pid: number, since: string): Promise<void> {
    for (;;) {
        const { stdout } = await promisify(execFile)(
            "log",
            [
                "show",
                "--start",
                since,
                "--info",
                "--style",
                "compact",
                "--predicate",
                'process == "webinspectord" AND eventMessage CONTAINS "Application Updated"',
            ],
            { maxBuffer: 64 << 20 },
        );
        for (const match of stdout.matchAll(/Application Updated: \d+ - PID:(\d+)/g)) {
            if (Number(match[1]) === pid) {
                return;
            }
        }
    }
}

/**
 * Make Safari ready for the sessions before the first one starts: unless Safari is already running,
 * launch it once, wait until it has loaded a page and webinspectord has registered it, and quit it; then
 * launch it again in automation mode, as safaridriver would, wait until webinspectord has registered that
 * one, and leave it running. Runs with safaridriver already started, so the webinspectord that registers
 * it is the one the sessions use.
 *
 * A Safari that safaridriver launches itself has to launch and become ready inside safaridriver's own
 * fixed windows, and three costs can miss them on a fresh macOS runner:
 *
 * - Safari's own first launch, its first-run setup on cold disk caches (#4580). The first, ordinary
 *   launch pays it.
 * - webinspectord's first application lookup (#8368). safaridriver starts a fresh webinspectord, which
 *   exits again when safaridriver does. Its sandbox cannot reach the LaunchServices database, so the
 *   first time it looks up an application's icon it builds that database itself, on its main thread:
 *   24 seconds on macos-26, during which it answers no application, Safari included. Waiting for the
 *   first launch's registration pays it.
 * - the launch inside the session request itself (#5564, #10536). In run 46130326107 the Safari that
 *   safaridriver launched for the first session finished launching in 2.63 s and webinspectord
 *   registered it, yet safaridriver sent it no session request and failed the POST /session 5 s later
 *   with "The host application never became ready". Every session that found an automation-mode Safari
 *   already running (the probe's second session, every lifecycle step, each adopting the Safari an
 *   earlier safaridriver launched) has started. So the second launch is in automation mode (the
 *   arguments safaridriver passes) and stays running, and no session launches Safari. An ordinary
 *   Safari left running is not adopted: every first session then timed out "while connecting to a
 *   Safari instance" (run 46140259062).
 *
 * A Safari already running (left by an earlier step: ending a session does not quit Safari) is
 * registered by the fresh webinspectord within a moment of its start, once, which is why the
 * registrations are read from before safaridriver starts (#9324: the wait began after that
 * registration was written, and watched only for new ones).
 * @param since - Before safaridriver started, from logTime.
 */
async function warmSafari(since: string): Promise<void> {
    const running = processes().find((p) => p.cmdline.includes(SAFARI));
    if (running === undefined) {
        await launchAndQuitSafari(since);
        await launchAutomationSafari(since);
    } else {
        step(`waiting for webinspectord to register Safari ${running.pid}, already running`);
        await registered(running.pid, since);
        step(`webinspectord registered Safari ${running.pid}`);
    }
}

/** Safari's own executable, as a process's command line names it. */
const SAFARI = "Safari.app/Contents/MacOS/Safari";

/**
 * Launch Safari, wait until it has loaded a page and is registered, and quit it.
 * @param since - Before safaridriver started, from logTime.
 */
async function launchAndQuitSafari(since: string): Promise<void> {
    let loaded = (): void => undefined;
    const seen = new Promise<void>((resolve) => (loaded = resolve));
    const server = http.createServer((_request, response) => {
        response.end("<!doctype html><title>warm</title>");
        loaded();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const started = Date.now();
    // -W: `open` exits when Safari does, which is how its quit is awaited below.
    const safari = spawn("open", [
        "-W",
        "-g",
        "-a",
        "Safari",
        `http://127.0.0.1:${(server.address() as net.AddressInfo).port}/`,
    ]);
    const quit = new Promise<void>((resolve) => safari.once("exit", () => resolve()));
    step("launched Safari; waiting for it to load a page");
    try {
        await seen; // a launch that never loads the page is bounded by the workflow step's limit
    } finally {
        server.close();
    }

    console.log(`[safari] first launch loaded a page after ${Date.now() - started} ms`);
    const safariPid = processes().find((p) => p.cmdline.includes(SAFARI))?.pid;
    if (safariPid !== undefined) {
        step(`waiting for webinspectord to register Safari ${safariPid}`);
        await registered(safariPid, since); // a Safari that never registers is bounded by the workflow step's limit
        console.log(`[safari] webinspectord registered it after ${Date.now() - started} ms`);
    }

    const killed = Date.now();
    await promisify(execFile)("killall", ["Safari"]);
    await quit;
    console.log(`[safari] first launch quit after ${Date.now() - killed} ms; still running: ${safariProcesses()}`);
}

/**
 * Launch Safari in automation mode, with the arguments safaridriver gives it, wait until webinspectord
 * has registered it, and leave it running for the sessions to adopt.
 * @param since - Before safaridriver started, from logTime.
 */
async function launchAutomationSafari(since: string): Promise<void> {
    const started = Date.now();
    // `open` returns once Safari has launched, so its process is there when it does.
    await promisify(execFile)("open", [
        "-g",
        "-a",
        "Safari",
        "--args",
        "-ApplePersistenceIgnoreStateQuietly",
        "YES",
        "--automation",
    ]);
    const safari = processes().find((p) => p.cmdline.includes(SAFARI));
    if (safari === undefined) {
        throw new Error(`Safari is not running after its automation launch; running: ${safariProcesses()}`);
    }

    step(`waiting for webinspectord to register automation Safari ${safari.pid}`);
    await registered(safari.pid, since); // a Safari that never registers is bounded by the workflow step's limit
    console.log(
        `[safari] automation Safari registered after ${Date.now() - started} ms; running: ${safariProcesses()}`,
    );
}

/**
 * Start safaridriver and wait until it answers, then make Safari ready for the sessions (warmSafari).
 * @returns The driver.
 */
export async function startSafariDriver(): Promise<SafariDriver> {
    const port = await freePort();
    const since = logTime(new Date());
    // --diagnose: safaridriver logs every session to ~/Library/Logs/com.apple.WebDriver, which the macOS
    // workflow keeps when a step fails.
    const driver: ChildProcess = ownChild(
        spawn("safaridriver", ["--port", String(port), "--diagnose"], { stdio: "ignore" }),
    );
    const exited = new Promise<void>((resolve) => driver.once("exit", () => resolve()));
    const base = `http://127.0.0.1:${port}`;

    // It listens within a moment of starting; until then a request is refused at once.
    for (let attempt = 0; ; attempt++) {
        try {
            await fetch(`${base}/status`);
            break;
        } catch (error) {
            if (attempt > 20_000 || driver.exitCode !== null) {
                driver.kill();
                throw new Error(`safaridriver did not start: ${String(error)}`);
            }

            await new Promise((resolve) => setImmediate(resolve));
        }
    }

    step("safaridriver answers");
    try {
        await warmSafari(since);
    } catch (error) {
        driver.kill();
        throw error;
    }

    const call = async <T>(method: string, url: string, body?: unknown): Promise<T> => {
        const response = await fetch(`${base}${url}`, {
            method,
            headers: { "content-type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const json = (await response.json()) as { value: T & { error?: string; message?: string } };
        if (!response.ok) {
            throw new Error(`${method} ${url}: ${json.value.error ?? response.status}: ${json.value.message ?? ""}`);
        }

        return json.value;
    };

    return {
        async session(options = {}) {
            step("starting a session");
            const timeouts = options.scriptTimeout === undefined ? {} : { timeouts: { script: options.scriptTimeout } };
            const { sessionId } = await call<{ sessionId: string }>("POST", "/session", {
                capabilities: { alwaysMatch: { browserName: "safari", ...timeouts } },
            }).catch((error: unknown) => {
                throw new Error(`${String(error)}\nrunning: ${safariProcesses()}`, { cause: error });
            });
            const at = `/session/${sessionId}`;
            return {
                navigate: async (url) => {
                    await call("POST", `${at}/url`, { url });
                },
                replaceTab: async () => {
                    const { handle } = await call<{ handle: string }>("POST", `${at}/window/new`, { type: "tab" });
                    await call("DELETE", `${at}/window`);
                    await call("POST", `${at}/window`, { handle });
                },
                windowHandle: () => call<string>("GET", `${at}/window`),
                newTab: async () =>
                    (await call<{ handle: string }>("POST", `${at}/window/new`, { type: "tab" })).handle,
                switchTo: async (handle) => {
                    await call("POST", `${at}/window`, { handle });
                },
                closeTab: async () => {
                    await call("DELETE", `${at}/window`);
                },
                async execute<T>(script: string, args: unknown[] = []): Promise<T> {
                    // The async form, so a returned promise is awaited the same way in every case; the body
                    // is an async function, so a script may use await.
                    const result = await call<T | { __error: string }>("POST", `${at}/execute/async`, {
                        script: `const done = arguments[arguments.length - 1];
                            (async function () { ${script} }).apply(null, Array.from(arguments).slice(0, -1))
                                .then(done, (error) => done({ __error: String(error) }));`,
                        args,
                    });
                    if (result !== null && typeof result === "object" && "__error" in result) {
                        throw new Error(`script failed in Safari: ${result.__error}`);
                    }

                    return result;
                },
                async minimize() {
                    try {
                        await call("POST", `${at}/window/minimize`, {});
                        return "webdriver";
                    } catch {
                        await promisify(execFile)(
                            "osascript",
                            ["-e", 'tell application "Safari" to set miniaturized of front window to true'],
                            { timeout: WAIT_GUARD_MS },
                        ); // an Automation permission prompt nobody answers would hang it
                        return "osascript";
                    }
                },
                restore: async () => {
                    await call("POST", `${at}/window/maximize`, {});
                },
                quit: async () => {
                    await call("DELETE", at);
                },
            };
        },
        async close() {
            driver.kill();
            await exited;
        },
    };
}
