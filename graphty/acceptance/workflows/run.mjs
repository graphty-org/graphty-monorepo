#!/usr/bin/env node
/**
 * The workflow acceptance tests: shared steps proven once through the UI (shared/<id>.mjs) and the
 * graphty app's user workflows (flows/<id>.mjs), walked in the built app in headless Chromium on this
 * machine's NVIDIA card. README.md beside this file describes the test files; AUTHORING.md is the
 * checklist for writing one.
 *
 *   node graphty/acceptance/workflows/run.mjs                      every test, on up to 4 browsers
 *   node graphty/acceptance/workflows/run.mjs --only W30,open-a     tests whose id starts with one of these
 *   node graphty/acceptance/workflows/run.mjs --only 'W30$,W31$'    a "$" at the end matches the whole id
 *   node graphty/acceptance/workflows/run.mjs --kind shared         only shared-step tests (or flows)
 *   node graphty/acceptance/workflows/run.mjs --list                the tests, nothing run
 *   node graphty/acceptance/workflows/run.mjs --workers 1           one browser
 *   node graphty/acceptance/workflows/run.mjs --features cosmograph the app opened with these experiments
 *   node graphty/acceptance/workflows/run.mjs --dist <dir>          another build (default graphty/dist)
 *
 * Writes tmp/workflow-acceptance/report.json (tmp/workflow-acceptance-<features>/ with --features).
 * Exit 0 when nothing failed (pending steps and known bugs do not fail), 1 when a test failed or
 * errored, 2 on a usage error, 4 when the run could not run (no build, no GPU).
 *
 * The browsers, the GPU and browser slots, the user's hands ("u") and the readers ("g") are the dry
 * run's (../run.mjs, ../README.md); this file adds the prepared state ("p"), steps, pending steps and
 * known bugs.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
    closeSync,
    existsSync,
    mkdirSync,
    openSync,
    readdirSync,
    readFileSync,
    rmSync,
    watch,
    writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import ts from "typescript";

import { scan } from "../../../tools/dry-run-check-guard.mjs";
import { TEST_GUARD_MS, WAIT_GUARD_MS } from "../../../tools/test-wait-guard.mjs";
import { harness } from "../run.mjs";
import { steps } from "../routes.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const { repo, GATE } = harness;
export const FIXTURES = join(here, "fixtures");
// Steps several tests walk; held to the same guard as a walk.
const STEPS = join(here, "steps.mjs");
const STUDIO_FILES = join(repo, "design/ui/studio/tool/files");
// The workspace's element. Before a project opens, the start page's hero graph is the only
// <graphty-element> (it carries data-start-page), so prepared state and readers address this one.
const WORKSPACE = 'graphty-element[aria-label="Graph drawing"]';
const KINDS = ["shared", "flows"];
// How many page frames a check marked as a known bug is retried before it counts as failing: counted
// work, never a clock. A known bug's check is expected to fail, so it may not wait for the hang guard.
const KNOWN_BUG_FRAMES = 300;
const PAGE_ERRORS = "the page threw no script errors";
const COULD_NOT_RUN = 4;

/** A known bug stopped the walk: the rest of the test cannot run. */
class KnownBugStop extends Error {}

const oneLine = (err) =>
    String(err?.message ?? err)
        .split("\n")
        .slice(0, 6)
        .join(" ")
        .replaceAll(/\s+/g, " ");

// ---------------------------------------------------------------- the tests on disk

/**
 * Every test file of one kind.
 * @param kind "shared" or "flows"
 * @returns each file's id, kind and path, sorted by id
 */
function discover(kind) {
    const dir = join(here, kind);
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
        .filter((f) => f.endsWith(".mjs"))
        .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
        .map((f) => ({ id: basename(f, ".mjs"), kind, file: join(dir, f) }));
}

/**
 * The tests a run takes.
 * @param o the options: only (id prefixes or null), kind (or "")
 * @returns the test entries
 */
export function select(o) {
    const all = (o.kind ? [o.kind] : KINDS).flatMap((kind) => discover(kind));
    if (!o.only) return all;
    const hit = (id, p) => (p.endsWith("$") ? id === p.slice(0, -1) : id.startsWith(p));
    const unknown = o.only.filter((p) => !all.some((t) => hit(t.id, p)));
    if (unknown.length) throw new Error(`no test starts with: ${unknown.join(", ")}`);
    return all.filter((t) => o.only.some((p) => hit(t.id, p)));
}

/**
 * A file's top-level functions and variables, by name.
 * @param sf the parsed file
 * @returns name to declaration
 */
function topLevel(sf) {
    const tops = new Map();
    for (const s of sf.statements) {
        if (ts.isFunctionDeclaration(s) && s.name) tops.set(s.name.text, s);
        const declarations = ts.isVariableStatement(s) ? s.declarationList.declarations : [];
        for (const d of declarations) if (ts.isIdentifier(d.name)) tops.set(d.name.text, d);
    }
    return tops;
}

/**
 * Every identifier in a node.
 * @param n the node
 * @param out where to add them
 * @returns out
 */
function identifiers(n, out = new Set()) {
    if (ts.isIdentifier(n)) out.add(n.text);
    n.forEachChild((k) => {
        identifiers(k, out);
    });
    return out;
}

/**
 * Every `walk` method or property in a file.
 * @param sf the parsed file
 * @returns the nodes
 */
function walksIn(sf) {
    const found = [];
    const visit = (n) => {
        const named = (ts.isMethodDeclaration(n) || ts.isPropertyAssignment(n)) && ts.isIdentifier(n.name);
        if (named && n.name.text === "walk") found.push(n);
        n.forEachChild(visit);
    };
    visit(sf);
    return found;
}

/**
 * Where a test's walk reaches past the user's hands, by the dry run's guard: a walk, and every
 * top-level function of its file that a walk calls, may not evaluate code in the page, go to a URL
 * or reach past the page's controls (../README.md, "The user's hands"). Every function of steps.mjs
 * is held to the same.
 * @param file the test file, or steps.mjs
 * @returns one line per finding
 */
export function walkFindings(file) {
    const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const tops = topLevel(sf);
    const reached = new Set(file === STEPS ? tops.values() : walksIn(sf));
    const queue = [...reached];
    while (queue.length) {
        const more = [...identifiers(queue.pop())].map((id) => tops.get(id)).filter((top) => top && !reached.has(top));
        for (const top of more) reached.add(top);
        queue.push(...more);
    }
    return [...reached].flatMap((n) => scan(n, sf, new Set()));
}

/**
 * What is wrong with one case of a test.
 * @param c the case (a workflow test is its own one case)
 * @param kind "shared" or "flows"
 * @returns one line per problem
 */
function caseProblems(c, kind) {
    const label = kind === "shared" ? `case "${c.name}": ` : "";
    const problems = [];
    const pendingOnly = (c.pending ?? []).length > 0 && !c.walk && !c.checks;
    if (kind === "shared" && c.prepare) problems.push("a shared step walks from the start page, no prepare");
    if (!pendingOnly && typeof c.walk !== "function") problems.push("it needs walk(u)");
    if (!pendingOnly && !Object.keys(c.checks ?? {}).length) problems.push("it needs checks");
    if ((c.pending ?? []).some((p) => p.step === undefined || !p.action || !p.reason))
        problems.push("a pending entry needs step, action and reason");
    problems.push(...(c.knownBugs ?? []).flatMap((k) => markerProblems(k, c)));
    return problems.map((p) => label + p);
}

/**
 * What is wrong with one knownBugs entry.
 * @param k the entry
 * @param c its case
 * @returns one line per problem
 */
function markerProblems(k, c) {
    const names = new Set([...Object.keys(c.checks ?? {}), PAGE_ERRORS]);
    return [
        ...(k.bug ? [] : ["a knownBugs entry needs bug (a bug key or issue number)"]),
        ...((k.step === undefined) === (k.check === undefined) ? ["a knownBugs entry names a step or a check"] : []),
        ...(k.check !== undefined && !names.has(k.check) ? [`knownBugs names no such check: "${k.check}"`] : []),
    ];
}

/**
 * A test file loaded and checked for shape: its cases (a workflow is one case; a shared step's
 * variants are its cases) and what is wrong with it.
 * @param entry the test entry
 * @returns the test, its cases and its problems
 */
async function load(entry) {
    let test;
    try {
        test = (await import(pathToFileURL(entry.file).href)).default;
    } catch (err) {
        return { test: { name: entry.id }, cases: [], problems: [`it does not load: ${oneLine(err)}`] };
    }
    if (!test || typeof test !== "object") return { test: {}, cases: [], problems: ["it has no default export"] };
    const flow = entry.kind === "flows";
    const cases = flow ? [test] : (test.cases ?? []);
    const problems = [
        ...(test.id === entry.id ? [] : [`its id is "${test.id}", not its file name "${entry.id}"`]),
        ...(typeof test.name === "string" ? [] : ["it has no name"]),
        ...(flow && typeof test.prepare !== "function"
            ? ["a workflow test needs prepare(p): its base open and prepared state"]
            : []),
        ...(!flow && !cases.length ? ["a shared-step test needs cases: one per variant"] : []),
        ...cases.flatMap((c) => caseProblems(c, entry.kind)),
    ];
    const shared = existsSync(STEPS) ? walkFindings(STEPS) : [];
    problems.push(...[...walkFindings(entry.file), ...shared].map((f) => `its walk goes past the user's hands: ${f}`));
    return { test, cases, problems };
}

// ---------------------------------------------------------------- the page: hands, prepared state, readers

/**
 * A data file by name: an absolute path as is, else fixtures/ beside this file, else the design
 * studio's files (design/ui/studio/tool/files/).
 * @param name the file
 * @returns its path
 */
export function fileOf(name) {
    if (isAbsolute(name)) return name;
    return existsSync(join(FIXTURES, name)) ? join(FIXTURES, name) : join(STUDIO_FILES, name);
}

/**
 * Run a function in the page on the workspace's graphty-element or its session, once it is there.
 * The function is sent to the page as text: it may use only its arguments.
 * @param page the page
 * @param what "session" or "element"
 * @param fn (target, arg) => value
 * @param arg a value the page can receive (JSON-like)
 * @returns what fn returned
 */
async function inPage(page, what, fn, arg) {
    const handle = await page.waitForFunction(
        ([sel, w]) => {
            const element = document.querySelector(sel);
            return w === "session" ? element?.session : element;
        },
        [WORKSPACE, what],
    );
    try {
        return await handle.evaluate(fn, arg);
    } finally {
        await handle.dispose();
    }
}

/**
 * The user's hands: the dry run's (../README.md), with files found in fixtures/ first, and
 * `step(name, fn)` to name a step of the walk for the report and for knownBugs, and `still()`: the
 * user watches the drawing until it stops moving (the camera has arrived, the layout has settled),
 * as a person does before pointing at a node. It reads graphty-element's `waitForStableFrame`.
 * @param page the page
 * @param step what runs a named step
 * @returns u
 */
function handsFor(page, step) {
    const u = harness.hands(page);
    u.file = fileOf;
    u.step = step;
    // waitForStableFrame gives up after its own 30 s unless the harness names its hang guard
    // (__GRAPHTY_WAIT_GUARD_MS__): only the repository's one guard may end a slow wait
    u.still = () =>
        inPage(
            page,
            "element",
            (element, guardMs) => {
                globalThis.__GRAPHTY_WAIT_GUARD_MS__ = guardMs;
                return element.waitForStableFrame();
            },
            WAIT_GUARD_MS,
        );
    return u;
}

/**
 * The prepared state's helpers, "p" (README.md, "Prepared state").
 * @param page the page
 * @param u the user's hands, for the base open
 * @returns p
 */
function prepareKit(page, u) {
    let opened = false;
    const once = (open) => async (arg) => {
        if (opened) throw new Error("the data is open already: a prepare makes one base open");
        await open(arg);
        opened = true;
    };
    const afterOpen = (what) => (fn, arg) => {
        if (!opened) throw new Error(`p.${what} before the base open: open the data first`);
        return inPage(page, what, fn, arg);
    };
    return {
        page,
        u,
        get opened() {
            return opened;
        },
        openSample: once((name) => steps.openSample(u, name)),
        openFile: once((name) => steps.openFile(u, name)),
        openProject: once((name) => steps.openFile(u, name)),
        session: afterOpen("session"),
        element: afterOpen("element"),
        async storage(entries) {
            if (opened)
                throw new Error("p.storage after the base open: browser storage is seeded before the app loads");
            await page.evaluate((e) => {
                for (const [k, v] of Object.entries(e))
                    localStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v));
            }, entries);
            await page.reload();
        },
    };
}

/**
 * What a check reads, "g": the dry run's readers (../readers.mjs) and the workspace element's public
 * API in the page.
 * @param page the page
 * @returns g
 */
function readersFor(page) {
    return {
        ...harness.readersOf(page),
        session: (fn, arg) => inPage(page, "session", fn, arg),
        element: (fn, arg) => inPage(page, "element", fn, arg),
    };
}

/**
 * Retry a check marked as a known bug after each page frame, for KNOWN_BUG_FRAMES frames.
 * @param fn the check
 * @param g the readers
 * @returns what the check returned
 */
async function knownBugCheck(fn, g) {
    for (let frame = 0; ; frame++) {
        try {
            return await fn(g);
        } catch (err) {
            if (frame >= KNOWN_BUG_FRAMES) throw err;
            await g.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));
        }
    }
}

// ---------------------------------------------------------------- one case in one browser

/**
 * What a case's walk calls as `u.step(name, fn)`: runs the step and records it. A step marked in
 * knownBugs that fails stops the walk as a known bug; one that passes is an error.
 * @param run the case's record: its steps, its stage and its knownBugs lookup
 * @returns step(name, fn)
 */
const stepper = (run) => async (name, fn) => {
    const entry = { name, result: "pass" };
    run.out.steps.push(entry);
    run.stage = `step "${name}"`;
    const bug = run.bugFor("step", name);
    try {
        await fn();
    } catch (err) {
        if (err instanceof KnownBugStop) throw err;
        entry.reason = oneLine(err);
        entry.result = bug ? "known-bug" : "fail";
        if (!bug) throw err;
        entry.bug = bug.bug;
        throw new KnownBugStop(entry.reason);
    }
    if (bug) Object.assign(entry, { result: "error", bug: bug.bug, reason: "passes now: remove the marker" });
};

/**
 * Run a case's checks in order. A check is retried after each page frame until it passes (only the
 * hang guard ends it); the first that fails ends the case. A check marked in knownBugs is retried
 * for KNOWN_BUG_FRAMES frames and recorded as a known bug when it fails, an error when it passes.
 * @param run the case's record
 * @param checks name to check
 * @param g the readers
 */
async function runChecks(run, checks, g) {
    for (const [name, check] of Object.entries(checks)) {
        const entry = { name, result: "pass" };
        run.out.checks.push(entry);
        run.stage = `check "${name}"`;
        const bug = run.bugFor("check", name);
        if (bug) {
            const failed = await knownBugCheck(check, g).then(
                () => null,
                (err) => err,
            );
            Object.assign(
                entry,
                failed
                    ? { result: "known-bug", reason: oneLine(failed) }
                    : { result: "error", reason: "passes now: remove the marker" },
            );
            entry.bug = bug.bug;
            continue;
        }
        try {
            await harness.eventually(check, g);
        } catch (err) {
            Object.assign(entry, { result: "fail", reason: oneLine(err) });
            throw err;
        }
    }
}

/**
 * The case's result from its steps, checks and failure: fail, then error, then known bug, then pass.
 * A knownBugs entry for a step that never ran is an error, unless a known bug stopped the walk first.
 * @param out the case's record
 * @param bugs its knownBugs
 */
function settle(out, bugs) {
    const ran = new Set(out.steps.map((st) => st.name));
    const unused = out.result === "known-bug" ? [] : bugs.filter((k) => k.step !== undefined && !ran.has(k.step));
    const all = [...out.steps, ...out.checks];
    const has = (result) => all.some((e) => e.result === result);
    if (out.failure || has("fail")) out.result = "fail";
    else if (unused.length) {
        out.result = "error";
        out.failure = { at: "knownBugs", reason: `no step ran with the name: ${unused.map((k) => k.step).join(", ")}` };
    } else if (has("error")) {
        const e = all.find((x) => x.result === "error");
        out.result = "error";
        out.failure = { at: e.name, reason: e.reason };
    } else if (has("known-bug")) out.result = "known-bug";
}

/**
 * Keep the screen a failed case ended on: a screenshot and the accessibility tree.
 * @param page the page
 * @param out the case's record
 * @param shot the files' path, without extension
 */
async function keepScreen(page, out, shot) {
    await page.mouse.move(0, 0).catch(() => {});
    await page.screenshot({ path: `${shot}.png`, animations: "disabled" }).catch(() => {});
    const tree = await page
        .locator("body")
        .ariaSnapshot()
        .catch((e) => `no tree: ${e.message}`);
    writeFileSync(`${shot}.aria.txt`, tree + "\n");
    out.screenshot = `${shot}.png`;
    out.aria = `${shot}.aria.txt`;
}

/**
 * Prepare (a workflow), walk and check one case in an open page.
 * @param page the page, on the start page
 * @param kase the case
 * @param run the case's record
 * @param pageErrors the page's script errors so far
 */
async function walkAndCheck(page, kase, run, pageErrors) {
    const u = handsFor(page, stepper(run));
    if (kase.prepare) {
        run.stage = "preparing";
        const p = prepareKit(page, u);
        await kase.prepare(p);
        if (!p.opened) throw new Error("the prepare made no base open (p.openSample, p.openFile or p.openProject)");
        // the prepared state is where the walk starts: Undo may not take it back
        await p.session((s) => s.history.clear({ pending: "keep" }));
    }
    run.stage = "walking";
    await kase.walk(u);
    const checks = { ...kase.checks, [PAGE_ERRORS]: () => assert.deepEqual(pageErrors, []) };
    await runChecks(run, checks, readersFor(page));
}

/**
 * Run one case: a workflow, or one variant of a shared step, in a fresh browser.
 * @param chromium Playwright's chromium
 * @param origin the served build
 * @param kase the case
 * @param shot where to keep its end screen and accessibility tree on a failure (no extension)
 * @returns its result
 */
async function runCase(chromium, origin, kase, shot) {
    const out = { name: kase.name, result: "pass", steps: [], checks: [], pending: kase.pending ?? [], failure: null };
    if (!kase.walk && !kase.checks) return { ...out, result: "pending" };
    const bugs = kase.knownBugs ?? [];
    const run = { out, stage: "launching the browser", bugFor: (key, name) => bugs.find((k) => k[key] === name) };
    const pageErrors = [];
    let b = null;
    try {
        b = await harness.launch(chromium).catch((err) => {
            out.couldNotRun = true;
            throw err;
        });
        b.page.on("pageerror", (e) => pageErrors.push(e.message.split("\n")[0]));
        b.page.setDefaultTimeout(WAIT_GUARD_MS);
        await b.page.goto(origin);
        // only the repository's one hang guard ends a case that hangs
        const guard = AbortSignal.timeout(TEST_GUARD_MS);
        const hang = new Promise((_, no) =>
            guard.addEventListener("abort", () => no(new Error(`the test hung past ${TEST_GUARD_MS / 1000} s`))),
        );
        await Promise.race([walkAndCheck(b.page, kase, run, pageErrors), hang]);
    } catch (err) {
        if (err instanceof KnownBugStop) out.result = "known-bug";
        else {
            const errors = pageErrors.length ? ` (page errors: ${pageErrors.join("; ")})` : "";
            out.failure = { at: run.stage, reason: oneLine(err) + errors };
        }
    }
    settle(out, bugs);
    if (b && (out.result === "fail" || out.result === "error")) await keepScreen(b.page, out, shot);
    await b?.close().catch(() => {});
    return out;
}

const rank = { fail: 4, error: 3, "known-bug": 2, pending: 1, pass: 0 };

/**
 * Run one test: every case, each in a fresh browser on a fresh profile.
 * @param chromium Playwright's chromium
 * @param origin the served build
 * @param entry the test entry
 * @param out the run's folder
 * @returns its result
 */
async function runTest(chromium, origin, entry, out) {
    const started = Date.now();
    const { test, cases, problems } = await load(entry);
    const result = { id: entry.id, kind: entry.kind, name: test.name, result: "pass", ms: 0, cases: [] };
    if (problems.length)
        return { ...result, result: "error", failure: { at: "the test file", reason: problems.join("; ") } };
    for (const kase of cases) {
        const slug = entry.kind === "shared" ? `--${kase.name.replaceAll(/[^\w-]+/g, "-")}` : "";
        result.cases.push(await runCase(chromium, origin, kase, join(out, `${entry.id}${slug}`)));
    }
    result.result = result.cases.reduce((worst, c) => (rank[c.result] > rank[worst] ? c.result : worst), "pass");
    if (result.result === "pending") result.result = "pass";
    result.couldNotRun = result.cases.some((c) => c.couldNotRun) || undefined;
    result.ms = Date.now() - started;
    return result;
}

// ---------------------------------------------------------------- slots, workers and the run

/**
 * Take one browser slot, then the machine's one GPU slot inside it, and run this script again
 * inside both, as the dry run does (../run.mjs): the GPU slot is never held while the run has no
 * browser to use it.
 * @param script the script to run again
 * @param args its arguments
 * @returns true when this process only waits for that child (the caller stops), false inside the slots
 */
export function holdSlots(script, args) {
    if (process.env.WORKFLOW_GPU_HELD === "1") return false;
    const child = spawn(
        "bash", // eslint-disable-line sonarjs/no-os-command-from-path -- developer tooling runs the developer's own bash
        [GATE, process.execPath, join(repo, "tools/test-slots.mjs"), "--gpu", process.execPath, script, ...args],
        {
            stdio: "inherit",
            env: {
                ...process.env,
                BROWSER_SLOTS: "4",
                BROWSER_GPU: "",
                WORKFLOW_GPU_HELD: "1",
                WORKFLOW_SLOT_HELD: "1",
            },
            detached: true,
        },
    );
    harness.passStopsOn([child]);
    child.on("exit", (code) => process.exit(code ?? 1));
    return true;
}

const playwright = () => import(join(repo, "node_modules/playwright/index.mjs"));

async function runWorker(o, OUT) {
    for (const [signal, number] of Object.entries(harness.STOPS)) process.on(signal, () => process.exit(128 + number));
    const { chromium } = await playwright();
    const http = await harness.serve(o.dist, o.features);
    const origin = `http://127.0.0.1:${http.address().port}/`;
    try {
        for (const entry of select(o)) {
            try {
                closeSync(openSync(join(OUT, "claims", entry.id), "wx"));
            } catch {
                continue;
            }
            const result = await runTest(chromium, origin, entry, OUT);
            writeFileSync(join(OUT, "results", `${entry.id}.json`), JSON.stringify(result, null, 1) + "\n");
            const why = result.failure?.reason ?? result.cases.find((c) => c.failure)?.failure.reason ?? "";
            console.log(
                `[browser ${o.worker}] ${result.result.padEnd(9)} ${(result.ms / 1000).toFixed(1).padStart(6)} s  ${entry.id}  ${why}`,
            );
        }
    } finally {
        http.close();
    }
}

const SELF = fileURLToPath(import.meta.url);

async function runAll(o, OUT) {
    const picked = select(o);
    rmSync(OUT, { recursive: true, force: true });
    mkdirSync(join(OUT, "claims"), { recursive: true });
    mkdirSync(join(OUT, "results"), { recursive: true });
    const workers = Math.min(o.workers, picked.length);
    console.log(`workflow acceptance: ${picked.length} tests on ${workers} browser(s), build ${o.dist}`);
    const started = Date.now();
    const pass = [
        "--dist",
        o.dist,
        "--features",
        o.features,
        "--kind",
        o.kind,
        ...(o.only ? ["--only", o.only.join(",")] : []),
    ];
    // the first browser runs in the slot this run took before the GPU slot; the others wait for slots of their own
    const children = Array.from({ length: workers }, (_, n) =>
        spawn(
            "bash", // eslint-disable-line sonarjs/no-os-command-from-path -- developer tooling runs the developer's own bash
            [
                ...(n === 0 ? ["-c", 'exec "$@"', "bash"] : [GATE]),
                process.execPath,
                SELF,
                "--worker",
                String(n + 1),
                ...pass,
            ],
            { stdio: "inherit", env: { ...process.env, BROWSER_SLOTS: "4", BROWSER_GPU: "" }, detached: true },
        ),
    );
    harness.passStopsOn(children);
    // once every test has its result, a browser still waiting for a slot has nothing left to run
    const watcher = watch(join(OUT, "results"), () => {
        if (readdirSync(join(OUT, "results")).length >= picked.length) for (const c of children) harness.stopTree(c);
    });
    await Promise.all(children.map((c) => new Promise((ok) => c.on("exit", ok))));
    watcher.close();
    const tests = picked.map((t) => {
        const f = join(OUT, "results", `${t.id}.json`);
        return existsSync(f)
            ? JSON.parse(readFileSync(f, "utf8"))
            : {
                  id: t.id,
                  kind: t.kind,
                  result: "error",
                  ms: 0,
                  failure: { at: "the run", reason: "no browser reached it" },
              };
    });
    rmSync(join(OUT, "claims"), { recursive: true, force: true });
    const wallMs = Date.now() - started;
    writeFileSync(
        join(OUT, "report.json"),
        JSON.stringify({ features: o.features, dist: o.dist, wallMs, tests }, null, 1) + "\n",
    );
    console.log("\ntest                                      result     time  pending  known bugs");
    for (const t of tests) {
        const cases = t.cases ?? [];
        const pending = cases.reduce((n, c) => n + c.pending.length, 0);
        const bugs = cases.flatMap((c) => [...c.steps, ...c.checks]).filter((e) => e.result === "known-bug").length;
        console.log(
            `${t.id.padEnd(40)}  ${t.result.padEnd(9)} ${(t.ms / 1000).toFixed(1).padStart(6)} s  ${String(pending).padStart(7)}  ${bugs}`,
        );
    }
    for (const t of tests.filter((x) => x.result === "fail" || x.result === "error")) {
        for (const f of [
            t.failure,
            ...(t.cases ?? []).map((c) => c.failure && { ...c.failure, at: `${c.name}: ${c.failure.at}` }),
        ].filter(Boolean))
            console.log(`\n${t.id}: ${f.at}: ${f.reason}`);
    }
    const bad = tests.filter((t) => t.result === "fail" || t.result === "error").length;
    console.log(
        `\n${tests.length - bad} of ${tests.length} tests passed (pending and known bugs count as passed) in ${(wallMs / 1000).toFixed(1)} s. Report: ${join(OUT, "report.json")}`,
    );
    if (tests.some((t) => t.couldNotRun)) process.exit(COULD_NOT_RUN);
    process.exit(bad ? 1 : 0);
}

// ---------------------------------------------------------------- fixture builders

/**
 * Build a project fixture in the same browser the tests use: `build(p)` makes the base open and the
 * prepared state through "p", then the project is saved with session.project.save and its text
 * written to fixtures/<output>. A builder script calls this and is run with node (README.md,
 * "Fixtures"); it takes --dist and --features like the runner.
 * @param spec the fixture
 * @param spec.output the file name under fixtures/
 * @param spec.build (p) => the base open and the state to save
 * @param [spec.save] the save options (default { format: 1 })
 */
export async function buildFixture({ output, build, save = { format: 1 } }) {
    const script = process.argv[1];
    if (holdSlots(script, process.argv.slice(2))) return;
    const { values } = parseArgs({
        args: process.argv.slice(2),
        options: {
            dist: { type: "string", default: join(repo, "graphty/dist") },
            features: { type: "string", default: "" },
        },
    });
    const { chromium } = await playwright();
    const http = await harness.serve(resolve(values.dist), values.features);
    let b;
    try {
        b = await harness.launch(chromium);
        b.page.setDefaultTimeout(WAIT_GUARD_MS);
        await b.page.goto(`http://127.0.0.1:${http.address().port}/`);
        const p = prepareKit(
            b.page,
            handsFor(b.page, (_, fn) => fn()),
        );
        await build(p);
        const text = await p.session(async (s, options) => (await s.project.save(options)).text, save);
        // written as the repository's formatter writes JSON, so a rebuilt fixture passes its check
        const path = join(FIXTURES, output);
        const prettier = await import("prettier");
        writeFileSync(path, await prettier.format(text, { ...(await prettier.resolveConfig(path)), filepath: path }));
        console.log(`wrote ${path}`);
    } catch (err) {
        console.error(`the fixture was not built: ${err.message}`);
        process.exitCode = /NVIDIA|libEGL/.test(err.message) ? COULD_NOT_RUN : 1;
    } finally {
        await b?.close().catch(() => {});
        http.close();
    }
}

// ---------------------------------------------------------------- entry

function options(argv) {
    let v;
    try {
        ({ values: v } = parseArgs({
            args: argv,
            options: {
                only: { type: "string" },
                kind: { type: "string", default: "" },
                workers: { type: "string", default: "4" },
                list: { type: "boolean", default: false },
                dist: { type: "string", default: join(repo, "graphty/dist") },
                features: { type: "string", default: "" },
                worker: { type: "string" },
            },
        }));
    } catch (err) {
        console.error(`${err.message}; see the comment at the top of ${SELF}`);
        process.exit(2);
    }
    const o = {
        ...v,
        only: v.only ? v.only.split(",").filter(Boolean) : null,
        workers: Number(v.workers),
        dist: resolve(v.dist),
    };
    if (o.kind && !KINDS.includes(o.kind)) {
        console.error(`--kind is shared or flows, not "${o.kind}"`);
        process.exit(2);
    }
    if (!Number.isInteger(o.workers) || o.workers < 1 || o.workers > 4) {
        console.error("--workers must be 1 to 4 (the machine's shared browser cap)");
        process.exit(2);
    }
    try {
        select(o);
    } catch (err) {
        console.error(err.message);
        process.exit(2);
    }
    return o;
}

if (process.argv[1] === SELF) {
    const o = options(process.argv.slice(2));
    const OUT = join(
        repo,
        o.features ? `tmp/workflow-acceptance-${o.features.replaceAll(",", "-")}` : "tmp/workflow-acceptance",
    );
    if (o.list) {
        for (const entry of select(o)) {
            const { test, cases, problems } = await load(entry);
            const pending = cases.reduce((n, c) => n + (c.pending ?? []).length, 0);
            const bugs = cases.reduce((n, c) => n + (c.knownBugs ?? []).length, 0);
            const bad = problems.length ? `  PROBLEMS: ${problems.join("; ")}` : "";
            console.log(
                `${entry.id.padEnd(40)} ${entry.kind.padEnd(6)} ${cases.length} case(s), ${pending} pending, ${bugs} known bug(s)  ${test.name}${bad}`,
            );
        }
    } else if (o.worker) {
        await runWorker(o, OUT);
    } else if (!existsSync(join(o.dist, "index.html"))) {
        console.error(`no built app at ${o.dist}: run pnpm exec nx run graphty:build first`);
        process.exit(COULD_NOT_RUN);
    } else if (!holdSlots(SELF, process.argv.slice(2))) {
        await runAll(o, OUT);
    }
}
