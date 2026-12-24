/**
 * Makes a test page that goes away explain itself. When a page's renderer crashes, or the page or the
 * whole browser closes while vitest still needs it, vitest only says "Browser connection was closed
 * while running tests. Was the page closed unexpectedly?" (#8763): nothing tells a renderer killed for
 * memory from a GPU-process or browser crash. So every Playwright provider `withTestGuards` sees is
 * made to print, at that moment, under a "[browser-crash-log]" heading:
 *
 * - which event it was (the page's `crash`, its `close`, the browser's `disconnected`) and the page's URL
 * - every crash report Chromium printed (its "Received signal" header, the whole stack and the registers,
 *   with the lines just before it, which name the process), kept whole however much it wrote after
 * - the last lines Chromium wrote to its stderr, and how its process ended
 *   ("<process did exit: exitCode=..., signal=SIGKILL>" is the kernel's out-of-memory killer)
 * - the machine's memory (/proc/meminfo), this cgroup's limit, use, peak and out-of-memory kills,
 *   and the biggest processes by resident memory.
 *
 * Chromium's stderr reaches it through Playwright's `pw:browser` debug channel, which this turns on
 * and keeps in memory instead of printing; nothing is printed unless a page goes away. A run that set
 * DEBUG=pw:browser itself still sees every line.
 *
 * Loaded by test-wait-guard.mjs, which test pages load too, so nothing here imports a node module
 * until a provider is created in vitest's own process.
 */

/** How many of Chromium's most recent stderr lines are kept. */
const KEEP_LINES = 200;
/** How many of them a report prints. */
const PRINT_LINES = 60;

/** What a report puts before each stderr line it quotes, so the capture never takes it back. */
const QUOTE = "  | ";

/**
 * Where a crash report starts: the signal handler's header ("Received signal 11 SEGV_MAPERR ...") or, with no
 * header, the first stack frame; or one of V8's fatal errors, which abort with no signal report of their own:
 * "# Fatal error in <file>, line <n>" (a failed check), "Fatal JavaScript ..." and "<--- Last few GCs --->"
 * (out of memory), Chromium's own "FATAL:" log line, and the "Stacktrace:" block (ptr0=... failure_message_object=...)
 * V8 prints when it dies on a broken invariant (#11234). A renderer that crashed can take minutes to be reported gone
 * (#9850: 3.5 minutes, by when the report had scrolled out of the last 60 lines), so each report is kept apart from
 * the tail, with the lines before it, which carry the reason a fatal error printed first.
 */
const CRASH_START =
    /Received signal \d+|\[err\] #0 0x|\[err\] Stacktrace:\s*$|# Fatal error in|Fatal JavaScript|<--- Last few GCs --->|:FATAL:/;
/** Where it ends. */
const CRASH_END = "[end of stack trace]";
/** How many lines before a report are kept with it: Chromium's own log lines there carry the crashing pid. */
const CRASH_CONTEXT = 10;
/** The most lines one report keeps, and how many reports are kept (the newest). */
const CRASH_LINES = 400;
const KEEP_CRASHES = 4;

const recent = [];
/** Chromium's crash reports, each whole. */
const crashes = [];
/** The report still being written, until its end line. */
let crash;
let capturing = false;

/**
 * Keeps a stderr line of Chromium's, and keeps it in a crash report when one is being written.
 * @param line - one line of the pw:browser log
 */
function keepBrowserLine(line) {
    if (crash === undefined && CRASH_START.test(line)) {
        crash = recent.slice(-CRASH_CONTEXT);
        crashes.push(crash);
        crashes.splice(0, Math.max(0, crashes.length - KEEP_CRASHES));
    }
    recent.push(line);
    recent.splice(0, Math.max(0, recent.length - KEEP_LINES));
    if (crash !== undefined) {
        crash.push(line);
        if (line.includes(CRASH_END) || crash.length >= CRASH_LINES) {
            crash = undefined;
        }
    }
}

/**
 * Turns on Playwright's browser log and keeps its lines from this process's stderr. Before Playwright
 * loads, which the provider does when it opens its browser, so the setting is read.
 */
function captureBrowserStderr() {
    if (capturing) {
        return;
    }
    capturing = true;
    const debug = process.env.DEBUG ?? "";
    if (/(^|,)pw:browser(,|$)/.test(debug)) {
        return; // the run asked to see it: leave it on screen
    }
    process.env.DEBUG = debug ? `${debug},pw:browser` : "pw:browser";
    // Playwright's copy of `debug` reads DEBUG once, when it loads. A config whose imports load Playwright before
    // this runs (graphty-element's does) would otherwise never log a browser line, and its reports said "last 0
    // stderr lines" even for a renderer out of memory (#9850). So it is switched on there as well.
    try {
        const { createRequire } = process.getBuiltinModule("node:module");
        createRequire(import.meta.url)("playwright-core/lib/utilsBundle").debug.enable(process.env.DEBUG);
    } catch {
        // No Playwright to reach from here: its `debug` reads DEBUG when it loads.
    }
    const write = process.stderr.write.bind(process.stderr);
    process.stderr.write = (chunk, ...rest) => {
        const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString();
        if (!text.includes("pw:browser")) {
            return write(chunk, ...rest);
        }
        const others = [];
        for (const line of text.split("\n")) {
            if (isBrowserLine(line)) {
                keepBrowserLine(line);
            } else {
                others.push(line);
            }
        }
        const kept = others.join("\n");
        if (kept.trim()) {
            return write(kept, ...rest);
        }
        rest.find((r) => typeof r === "function")?.();
        return true;
    };
}

/**
 * Whether a line of stderr is Playwright's `pw:browser` log ("<time> pw:browser [pid=1][err] ..." or,
 * on a terminal, the namespace in color near the start), as against a report quoting one.
 * @param line - one line
 * @returns true for a line of that log
 */
function isBrowserLine(line) {
    return !line.startsWith(QUOTE) && line.slice(0, 48).includes("pw:browser");
}

/**
 * The machine's and this cgroup's memory, and the biggest processes. Synchronous, so the report is out
 * before vitest, which fails the run on the same event, exits.
 * @returns lines to print
 */
function memoryReport() {
    const { readFileSync } = process.getBuiltinModule("node:fs");
    const { execFileSync } = process.getBuiltinModule("node:child_process");
    const read = (path) => {
        try {
            return readFileSync(path, "utf8").trim();
        } catch {
            return undefined;
        }
    };
    const lines = [];
    const meminfo = read("/proc/meminfo");
    if (meminfo) {
        const keep = /^(MemTotal|MemFree|MemAvailable|SwapTotal|SwapFree|Committed_AS):/;
        const shown = meminfo.split("\n").filter((l) => keep.test(l));
        lines.push(`meminfo: ${shown.map((l) => l.replaceAll(/\s+/g, " ")).join("; ")}`);
    }
    const cgroup = read("/proc/self/cgroup")?.match(/^0::(.*)$/m)?.[1];
    if (cgroup !== undefined) {
        const dir = `/sys/fs/cgroup${cgroup === "/" ? "" : cgroup}`;
        for (const file of ["memory.max", "memory.current", "memory.peak", "memory.swap.current", "memory.events"]) {
            const value = read(`${dir}/${file}`);
            if (value !== undefined) {
                lines.push(`cgroup ${cgroup} ${file}: ${value.replaceAll("\n", "; ")}`);
            }
        }
    }
    try {
        const ps = execFileSync("ps", ["-eo", "pid,rss,etimes,args", "--sort=-rss"], { encoding: "utf8" });
        lines.push(
            "biggest processes (rss kB):",
            ...ps
                .split("\n")
                .slice(0, 11)
                .map((l) => `  ${l.slice(0, 220)}`),
        );
    } catch (error) {
        lines.push(`ps failed: ${String(error)}`);
    }
    return lines;
}

/**
 * The tests running when the page went away, from tools/running-tests.mjs's record (GRAPHTY_RUNNING_TESTS, set
 * for a run with a deadline): vitest names only the file whose page closed, and once that run ends at once
 * rather than at the job's deadline, nothing else names the test (#12026).
 * @returns lines to print, none without a record
 */
function runningReport() {
    const file = process.env.GRAPHTY_RUNNING_TESTS;
    if (!file) {
        return [];
    }
    const { existsSync, readFileSync } = process.getBuiltinModule("node:fs");
    const open = new Map();
    let lines;
    try {
        lines = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
    } catch (error) {
        return [`running: the record ${file} could not be read: ${String(error)}`];
    }
    for (const line of lines) {
        const [id, at] = line.slice(2).split("\t");
        if (line.startsWith("+ ")) {
            open.set(id, Number(at));
        } else {
            open.delete(id);
        }
    }
    const ids = [...open.keys()].filter((id) => ![...open.keys()].some((other) => other.startsWith(`${id} > `)));
    return ids.length === 0
        ? ["running: no test"]
        : ids.map((id) => `running: ${id} (started ${String(Math.round((Date.now() - open.get(id)) / 1000))} s ago)`);
}

/** How many of a page's last console errors and warnings a report quotes. */
const KEEP_CONSOLE = 10;

/**
 * Prints what happened, the tests running, the page's last console errors, Chromium's crash reports, its last
 * stderr lines and the memory.
 * @param event - what went away and how
 * @param [consoleLines] - the page's last console errors and warnings
 */
function report(event, consoleLines = []) {
    const lines = [
        `[browser-crash-log] ${event} at ${new Date().toISOString()}`,
        ...runningReport(),
        `the page's last ${String(consoleLines.length)} console errors and warnings:`,
        ...consoleLines.map((l) => `${QUOTE}${l}`),
        ...crashes.flatMap((lines, i) => [
            `Chromium's crash report ${String(i + 1)} of ${String(crashes.length)}, whole:`,
            ...lines.map((l) => `${QUOTE}${l}`),
        ]),
        `Chromium's last ${String(Math.min(PRINT_LINES, recent.length))} stderr lines:`,
        ...recent.slice(-PRINT_LINES).map((l) => `${QUOTE}${l}`),
    ];
    try {
        lines.push(...memoryReport());
    } catch (error) {
        lines.push(`memory report failed: ${String(error)}`);
    }
    console.error(lines.join("\n"));
}

/** The pages, contexts and browsers something asked to close: their closing is no news. */
const asked = new WeakSet();
/** The pages, contexts and browsers already watched. */
const watched = new WeakSet();

/**
 * Notes when something calls `close()` on a page, a context or a browser.
 * @param target - the page, context or browser
 * @returns the target
 */
function noteClose(target) {
    if (!watched.has(target)) {
        watched.add(target);
        const close = target.close.bind(target);
        target.close = (...args) => {
            asked.add(target);
            return close(...args);
        };
    }
    return target;
}

/**
 * Makes closing a page whose renderer crashed close its context instead, in WebKit. Headless WebKit on Linux
 * (the WPE port) never settles `page.close()` once the page's web process is gone, while `context.close()` does
 * at once; vitest's provider awaits every page's close when the run ends, so after a renderer crash it printed
 * its summary and then waited until the job's deadline killed it (#12026). The context holds only that page.
 * @param page - the page that crashed
 * @param context - its context
 */
function closeCrashedByContext(page, context) {
    if (context.browser()?.browserType?.().name() !== "webkit") {
        return;
    }
    page.close = async () => {
        asked.add(page);
        await context.close();
    };
}

/**
 * Reports a page that crashes, and a page that closes or a browser that disconnects when nothing asked
 * it to (vitest closes its pages, contexts and browser when a run ends, and a session's old page
 * before opening its new one).
 * @param provider - a provider `playwright()` built (vitest's PlaywrightBrowserProvider)
 */
function watch(provider) {
    const openBrowser = provider.openBrowser.bind(provider);
    provider.openBrowser = async (...args) => {
        const browser = await openBrowser(...args);
        if (!watched.has(browser)) {
            noteClose(browser);
            browser.on("disconnected", () => {
                if (!asked.has(browser)) {
                    report("the browser disconnected while tests were running");
                }
            });
        }
        return browser;
    };
    const openBrowserPage = provider.openBrowserPage.bind(provider);
    provider.openBrowserPage = async (...args) => {
        const page = noteClose(await openBrowserPage(...args));
        const context = noteClose(page.context());
        // WebKit prints nothing when its web process dies, so what the page said last is often all there is.
        const consoleLines = [];
        page.on("console", (message) => {
            if (message.type() === "error" || message.type() === "warning") {
                consoleLines.push(`${new Date().toISOString()} ${message.type()}: ${message.text().slice(0, 300)}`);
                consoleLines.splice(0, Math.max(0, consoleLines.length - KEEP_CONSOLE));
            }
        });
        page.on("crash", () => {
            report(`the page's renderer crashed (${page.url()})`, consoleLines);
            closeCrashedByContext(page, context);
        });
        page.on("close", () => {
            if (![page, context, context.browser()].some((t) => t && asked.has(t))) {
                report(`the page closed while tests were running (${page.url()})`, consoleLines);
            }
        });
        return page;
    };
}

/**
 * Makes a Playwright provider report a page or browser that goes away mid-run. In place, as
 * test-wait-guard.mjs's action deadline, because vitest keeps the object the config holds.
 * @param provider - the value `playwright()` returned
 */
export function logBrowserCrashes(provider) {
    if (provider.crashLogged || typeof provider.providerFactory !== "function") {
        return;
    }
    provider.crashLogged = true;
    captureBrowserStderr();
    const factory = provider.providerFactory;
    provider.providerFactory = (...args) => {
        const built = factory(...args);
        watch(built);
        return built;
    };
}
