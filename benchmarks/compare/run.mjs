// BENCH_URL=... BENCH_RESULTS=... node run.mjs <lib> <mode> <accel> <n> <m> <dpr> [skip-layout] [labels] [label-<k>] [arrows] [sampled] [glyphs] [curves] [3d] [no-still] [no-move]
//     [dim=2d|3d] [style=<name>] [layout=<name>] [edit] [frames=<k>] [allow-objects] [frame-check] [planted] [quality]
// planted: a planted partition graph with 100 communities instead of G(n, m). quality: after the load, only the layout
// quality stage runs (B.quality, scored by quality.js), up to BENCH_QUALITY_CAP_S seconds of layout (default 60).
// lib: cosmos|graphty; mode: default|lean|plain; accel: on|off. Appends one JSON line to BENCH_RESULTS.
// The flags with "=" and edit and allow-objects are the performance matrix's (perf-matrix.mjs); BENCH_SCENARIO names the
// matrix scenario in the row.
// dpr other than 1 sets pixel-ratio="device" on graphty-element. BENCH_RENDER_PATH sets its renderPath option;
// unset, the element keeps its default. BENCH_ANTIALIAS=false sets antialias="false". See RUNBOOK.md for the others.
import { execFileSync, execSync } from "node:child_process";
import { appendFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { loadavg } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROFILES = join(HERE, "profiles");
mkdirSync(PROFILES, { recursive: true });
// The checkout whose Playwright, and so whose Chromium, drives the run.
const TOOLS = process.env.BENCH_TOOLS ?? join(HERE, "../..");
const { chromium } = createRequire(join(TOOLS, "visual-review/package.json"))("playwright");

const BASE = process.env.BENCH_URL;
const RESULTS = process.env.BENCH_RESULTS;
if (!BASE || !RESULTS) throw new Error("set BENCH_URL and BENCH_RESULTS");
const DEADLINE_S = Number(process.env.BENCH_DEADLINE_S ?? 570);
const RENDER_PATH = process.env.BENCH_RENDER_PATH || undefined;
const RENDERER = process.env.BENCH_RENDERER || undefined;
const ANTIALIAS = process.env.BENCH_ANTIALIAS === undefined ? undefined : process.env.BENCH_ANTIALIAS !== "false";
const LIMITS = process.env.BENCH_LIMITS ? JSON.parse(process.env.BENCH_LIMITS) : undefined;
// BENCH_LAYOUT_OPTIONS: JSON for the force layout's options in graphty's quality stage, e.g. {"timeStep":5}.
const LAYOUT_OPTIONS = process.env.BENCH_LAYOUT_OPTIONS ? JSON.parse(process.env.BENCH_LAYOUT_OPTIONS) : undefined;
const [lib, mode, accel, n, m, dpr, ...flags] = process.argv.slice(2);
const skip = flags.includes("skip-layout"),
    labels = flags.includes("labels"),
    // label sampling on (layoutBehavior.labels.sampleCell), for the labels flag and a label style
    sampled = flags.includes("sampled"),
    // labels drawn from the glyph atlas (layoutBehavior.labels.labelText "glyphs"), for the labels flag and a label style
    glyphs = flags.includes("glyphs"),
    // every edge a curve (edge.curvature) with no caps, in 3D: the curve scenario of stage 21
    curves = flags.includes("curves"),
    // the lean mode's straight edges kept in 3D, where they are pulled under batched (cosmos-gap G12)
    threeD = flags.includes("3d"),
    // graphty-element loads through session.data.importColumns with the typed arrays cosmos.gl gets,
    // not nodeData/edgeData records (cosmos-gap G8)
    columns = flags.includes("columns"),
    // label k nodes spread evenly over the graph (label-1, label-1000): what a few labels cost a GPU layout's landings
    labelFirst = Number(flags.find((f) => /^label-\d+$/.test(f))?.slice(6) ?? 0),
    // every edge drawn with an arrowhead (the lean mode draws none)
    arrows = flags.includes("arrows"),
    noStill = flags.includes("no-still"),
    noMove = flags.includes("no-move"),
    // a run whose style is meant to take rows off the batch records them instead of failing
    allowObjects = flags.includes("allow-objects"),
    edit = flags.includes("edit"),
    // parity-vs-reference.mjs: after the load, only the per-frame correctness probe (B.frameCheck) runs
    frameCheck = flags.includes("frame-check"),
    quality = flags.includes("quality"),
    planted = quality || flags.includes("planted");
const QUALITY_CAP_MS = 1000 * Number(process.env.BENCH_QUALITY_CAP_S ?? 60);
const QUALITY_MARKS = (process.env.BENCH_QUALITY_MARKS_S ?? "1,5,15,30").split(",").map((x) => 1000 * Number(x));
// BENCH_QUALITY_STEPS: cosmos.gl's quality stage steps its simulation by hand, up to this many steps (see B.quality).
const QUALITY_STEPS = Number(process.env.BENCH_QUALITY_STEPS ?? 0);
const QUALITY_STEP_MARKS = [100, 500, 1000, 2000, 4000];
// BENCH_ANGLE=swiftshader: WebGL on SwiftShader, Chromium's software renderer, instead of the card. Its rows are marked
// `software` and are kept, not voided, for figures that do not depend on speed (layout quality).
const SOFTWARE = process.env.BENCH_ANGLE === "swiftshader";
const flagValue = (key) => flags.find((f) => f.startsWith(`${key}=`))?.slice(key.length + 1);
const style = flagValue("style"),
    layout = flagValue("layout"),
    dim = flagValue("dim"),
    FRAMES = Number(flagValue("frames") ?? 200);
const ONLY_STAGE_DONE = "only stage done";
const N = Number(n),
    M = Number(m),
    DPR = Number(dpr);
// The extracted libEGL sits in the main checkout's tmp/, which a worktree does not have.
const gitDir = execSync("git rev-parse --path-format=absolute --git-common-dir", { cwd: HERE }); // eslint-disable-line sonarjs/no-os-command-from-path -- a local measuring tool, run from the owner's PATH
const MAIN = dirname(gitDir.toString().trim());
const EGL = process.env.BENCH_EGL ?? join(MAIN, "tmp/egl/root/usr/lib/x86_64-linux-gnu");
const FLAGS = [
    "--enable-unsafe-webgpu",
    ...(SOFTWARE
        ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"]
        : ["--enable-features=Vulkan", "--use-angle=vulkan", "--disable-vulkan-surface"]),
    "--enable-precise-memory-info",
    "--disable-gpu-vsync",
    "--disable-frame-rate-limit",
    `--unsafely-treat-insecure-origin-as-secure=${BASE}`,
    "--js-flags=--max-old-space-size=16384",
];
const gpuMB = () =>
    Number(execSync("nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits").toString().trim()); // eslint-disable-line sonarjs/no-os-command-from-path -- a local measuring tool, run from the owner's PATH
// Sum RSS (MB) of every browser process launched with this run's profile dir, by process type.
const rssMB = () => {
    const rows = execSync("ps -eo pid,ppid,rss,args --no-headers") // eslint-disable-line sonarjs/no-os-command-from-path -- a local measuring tool, run from the owner's PATH
        .toString()
        .trim()
        .split("\n")
        .map((l) => {
            const [pid, ppid, rss, ...a] = l.trim().split(/\s+/);
            return { pid: +pid, ppid: +ppid, rss: +rss, args: a.join(" ") };
        });
    const roots = rows.filter((r) => r.args.includes(UDD) && !r.args.includes("--type="));
    const kids = new Map();
    for (const r of rows) (kids.get(r.ppid) ?? kids.set(r.ppid, []).get(r.ppid)).push(r);
    const by = {};
    const st = [...roots];
    while (st.length) {
        const r = st.pop();
        const type = (r.args.match(/--type=([a-z-]+)/) ?? [null, "browser"])[1];
        const sub = (r.args.match(/--utility-sub-type=([a-zA-Z.]+)/) ?? [null, ""])[1];
        const key = type === "utility" && sub ? sub.split(".").pop() : type;
        by[key] = (by[key] ?? 0) + r.rss;
        st.push(...(kids.get(r.pid) ?? []));
    }
    for (const k in by) by[k] = Math.round(by[k] / 1024);
    return by;
};

mkdirSync(join(dirname(RESULTS), "shots"), { recursive: true });
const out = {
    lib,
    mode,
    accel,
    renderPath: lib === "graphty" ? RENDER_PATH : undefined,
    rendererRequest: lib === "graphty" ? RENDERER : undefined,
    antialias: lib === "graphty" ? ANTIALIAS : undefined,
    limits: lib === "graphty" ? LIMITS : undefined,
    cosmosConfig:
        lib === "cosmos" && process.env.BENCH_COSMOS_CONFIG ? JSON.parse(process.env.BENCH_COSMOS_CONFIG) : undefined,
    layoutOptions: lib === "graphty" ? LAYOUT_OPTIONS : undefined,
    scenario: process.env.BENCH_SCENARIO || undefined,
    qualityCapS: quality && !QUALITY_STEPS ? QUALITY_CAP_MS / 1000 : undefined,
    n: N,
    m: M,
    dpr: DPR,
    labels,
    flags,
    at: new Date().toISOString(),
    loadavgBefore: loadavg()[0],
    // The CPUs this run may use (Linux), so a run on reserved cores can be told from one on the shared machine.
    cpus: /Cpus_allowed_list:\s*(\S+)/.exec(readFileSync("/proc/self/status", "utf8"))?.[1],
};
const log = (k, v) => {
    out[k] = v;
    console.log(k, JSON.stringify(v));
};
const UDD = mkdtempSync(join(PROFILES, "p-"));
const ctx = await chromium.launchPersistentContext(UDD, {
    args: FLAGS,
    env: { ...process.env, FC_FONTATIONS: "1", LD_LIBRARY_PATH: EGL },
    viewport: { width: 1280, height: 1000 },
    deviceScaleFactor: DPR,
});
let saved = false;
const save = () => {
    out.loadavgAfter = loadavg()[0];
    if (!saved) appendFileSync(RESULTS, JSON.stringify(out) + "\n");
    saved = true;
};
// Ends a run that cannot finish: the row records how far it got, and the failure is the result.
setTimeout(async () => {
    log("failure", DEADLINE_S >= 570 ? "did not finish in 10 minutes" : `did not finish in ${DEADLINE_S} s`);
    save();
    try {
        execFileSync("pkill", ["-9", "-f", UDD]); // eslint-disable-line sonarjs/no-os-command-from-path -- a local measuring tool, run from the owner's PATH
    } catch {
        /* pkill exits 1 when nothing matched */
    }
    rmSync(UDD, { recursive: true, force: true });
    process.exit(0);
}, DEADLINE_S * 1000).unref();
try {
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    page.setDefaultTimeout(900000);
    page.on("pageerror", (e) => console.log("pageerror:", e.message));
    page.on("crash", () => log("crash", { atS: Math.round((Date.now() - Date.parse(out.at)) / 1000), peak: out.peak }));
    // Labels at 100,000 nodes can end the browser, so a run with them keeps the highest memory it saw.
    if (labels) {
        out.peak = { gpuMB: 0, rendererMB: 0, gpuProcessMB: 0 };
        setInterval(() => {
            const r = rssMB();
            out.peak = {
                gpuMB: Math.max(out.peak.gpuMB, gpuMB()),
                rendererMB: Math.max(out.peak.rendererMB, r.renderer ?? 0),
                gpuProcessMB: Math.max(out.peak.gpuProcessMB, r["gpu-process"] ?? 0),
            };
        }, 5000).unref();
    }
    page.on("console", (c) => {
        if (c.type() === "error") console.log("console.error:", c.text().slice(0, 300));
    });
    const cdp = await ctx.newCDPSession(page);
    await page.goto(`${BASE}/`);
    await page.waitForFunction(() => globalThis.B);
    const info = await page.evaluate(() => B.info());
    log("info", info);
    Object.assign(out, {
        sha: info.build.sha,
        source: info.build.source,
        dirty: info.build.dirty,
        renderer: info.webgl,
    });
    if (SOFTWARE) out.software = true;
    else if (!/RTX 4070 SUPER/.test(info.webgl) || /swiftshader/i.test(info.webgl)) {
        out.void = true;
        throw new Error("void: renderer is " + info.webgl);
    }
    const gpu0 = gpuMB();
    log("baseline", {
        gpuMB: gpu0,
        rssMB: rssMB(),
        secure: await page.evaluate(() => [isSecureContext, !!navigator.gpu]),
    });
    log("floor", await page.evaluate(() => B.floor()));
    log("gen", await page.evaluate(([n, m, kind]) => B.gen(n, m, kind), [N, M, planted ? "planted" : undefined]));
    // BENCH_PROFILE_TIMED names a file prefix: the engine setup, the load, the restyle, the layout start and the layout
    // frame stages are then CPU-profiled while they are timed, into <prefix>-setup, -load, -restyle, -layoutRun and
    // -layout .cpuprofile, to
    // read their garbage collector and per-function time. The profiler slows them, so write those rows to their own
    // file.
    const profiled = async (stage, run, arg) => {
        if (!process.env.BENCH_PROFILE_TIMED) return page.evaluate(run, arg);
        await cdp.send("Profiler.enable");
        await cdp.send("Profiler.start");
        const out = await page.evaluate(run, arg);
        const { profile: p } = await cdp.send("Profiler.stop");
        writeFileSync(`${process.env.BENCH_PROFILE_TIMED}-${stage}.cpuprofile`, JSON.stringify(p));
        return out;
    };
    log(
        "setup",
        await profiled("setup", ([l, o]) => B.setup(l, o), [
            lib,
            {
                mode,
                accel,
                dpr: DPR,
                labels,
                labelFirst,
                arrows,
                sampled,
                glyphs,
                curves,
                threeD,
                columns,
                renderPath: RENDER_PATH,
                renderer: RENDERER,
                antialias: ANTIALIAS,
                limits: LIMITS,
                layoutOptions: LAYOUT_OPTIONS,
                dim,
                probe: frameCheck,
                onDemand: !!process.env.LAYOUT_ONLY,
                // JSON merged into cosmos.gl's Graph config, e.g. {"spaceSize":8192}; recorded in the row
                cosmosConfig:
                    lib === "cosmos" && process.env.BENCH_COSMOS_CONFIG
                        ? JSON.parse(process.env.BENCH_COSMOS_CONFIG)
                        : undefined,
            },
        ]),
    );
    const load = await profiled("load", () => B.load());
    log("load", load);
    if (load.error) throw new Error("load failed: " + load.error);
    log("canvas", await page.evaluate(() => B.canvasSize()));
    // A row that quietly left the fast path would be measured as if it were on it. Checked after
    // the load and again after the drag, the one stage that touches a node.
    const checkBatched = async (stage) => {
        if (lib !== "graphty" || RENDER_PATH !== "batched") return;
        const rows = await page.evaluate(() => document.querySelector("graphty-element")?.rowCounts);
        log(stage === "load" ? "rowCounts" : `rowCounts-${stage}`, rows);
        if (allowObjects) return;
        if (!rows || rows.objectNodes > 0 || ((curves || threeD) && rows.objectEdges > 0))
            throw new Error(`rows left the batched path after ${stage}: ${JSON.stringify(rows)}`);
    };
    await checkBatched("load");
    if (frameCheck) {
        log("frameCheck", await page.evaluate(([l, f]) => globalThis.B.frameCheck(l, f), [layout ?? "ngraph", FRAMES]));
        const shot = `frame-check-${process.env.BENCH_SCENARIO ?? "run"}-${RENDER_PATH ?? "default"}.png`;
        await page.screenshot({ path: join(dirname(RESULTS), "shots", shot), timeout: 20000 }).catch(() => {});
        throw new Error(ONLY_STAGE_DONE);
    }
    if (quality) {
        log(
            "quality",
            await page.evaluate(
                ([c, k, st, sm]) => globalThis.B.quality(c, k, st, sm),
                [QUALITY_CAP_MS, QUALITY_MARKS, QUALITY_STEPS, QUALITY_STEP_MARKS],
            ),
        );
        await page
            .screenshot({
                path: join(
                    dirname(RESULTS),
                    "shots",
                    `quality-${lib}-${RENDER_PATH ?? "default"}${SOFTWARE ? "-swiftshader" : ""}-${N}-${out.qualityCapS ?? QUALITY_STEPS + "steps"}.png`,
                ),
                // SwiftShader can take far longer than the card to draw the frame a screenshot waits for.
                timeout: SOFTWARE ? 300000 : 20000,
            })
            .catch((e) => console.log("screenshot failed", String(e).slice(0, 120)));
        throw new Error(ONLY_STAGE_DONE);
    }
    if (style) log("restyle", await profiled("restyle", (name) => globalThis.B.restyle(name), style));
    // What a labeled run really built: with sampling on, only the cells' winners.
    if (labels && lib === "graphty")
        log(
            "labelCounts",
            await page.evaluate(async () => {
                const el = document.querySelector("graphty-element");
                await el.graph?.waitForStableFrame?.();
                return el.nodeLabelCounts;
            }),
        );
    if (process.env.ONLY_ORBIT) {
        console.log("orbit-debug", JSON.stringify(await page.evaluate(() => B.orbitDebug(20))));
        throw new Error("debug stop");
    }
    if (process.env.LAYOUT_ONLY) {
        out.layoutOnly = true;
        log(
            "layoutSteps",
            await page.evaluate(async () => {
                await B.layoutFps(1, 1);
                return B.layoutSteps();
            }),
        );
        throw new Error("layout-only run, render-on-demand");
    }
    if (!noStill) log("still", await page.evaluate((f) => globalThis.B.still(f), FRAMES));
    if (!noStill) log("gpuFrame", await page.evaluate(() => B.gpuFrame(60)));
    await page
        .screenshot({
            path: join(
                dirname(RESULTS),
                "shots",
                `${lib}-${mode}-${accel}-${N}-${M}-dpr${DPR}${labels ? "-labels" : ""}.png`,
            ),
            timeout: 20000,
        })
        .catch((e) => console.log("screenshot failed", String(e).slice(0, 120)));
    // BENCH_PROFILE names a file prefix: the moving and still stages are then also CPU-profiled
    // into <prefix>-orbit.cpuprofile and <prefix>-still.cpuprofile, outside the timed runs.
    const profile = async (stage, run) => {
        if (!process.env.BENCH_PROFILE) return;
        await cdp.send("Profiler.enable");
        await cdp.send("Profiler.start");
        await page.evaluate(run);
        const { profile: p } = await cdp.send("Profiler.stop");
        writeFileSync(`${process.env.BENCH_PROFILE}-${stage}.cpuprofile`, JSON.stringify(p));
    };
    await profile("still", () => B.still(60));
    await profile("orbit", () => B.orbit(60));
    if (!noMove) log("orbit", await page.evaluate((f) => globalThis.B.orbit(f), FRAMES));
    if (!noMove) log("drag", await page.evaluate((f) => globalThis.B.drag(f), Math.min(60, FRAMES)));
    if (!noMove) await checkBatched("drag");
    // The heap as the page holds it, before the forced collection below shrinks it.
    log("memoryNoGc", { ...(await page.evaluate(() => B.mem())), rssMB: rssMB() });
    await cdp.send("HeapProfiler.collectGarbage");
    log("memory", { ...(await page.evaluate(() => B.mem())), gpuMBDelta: gpuMB() - gpu0, rssMB: rssMB() });
    // Hover before the layout: a run of the layout moves cosmos.gl's points off the screen, which is
    // why its 10,000-node hover used to find no target. Both libraries hover the same still scene.
    await hoverStage(page, "hover");
    if (lib === "graphty") log("lasso", await page.evaluate(() => B.lasso(20)));
    if (edit) log("edit", await page.evaluate(() => globalThis.B.edit()));
    if (layout)
        log(
            "layoutRun",
            await profiled("layoutRun", ([l, f]) => globalThis.B.layoutRun(l, f, 60000), [layout, FRAMES]),
        );
    if (!skip) {
        log("layoutFps", await profiled("layout", () => B.layoutFps(200, 30000)));
        // The layout is still running: a hover reads the node under the pointer back from the GPU,
        // which waits behind every frame queued ahead of it.
        await hoverStage(page, "hoverLayout");
        log("layoutSteps", await page.evaluate(() => B.layoutSteps()));
    }
} catch (e) {
    if (e?.message !== ONLY_STAGE_DONE) log("failure", String(e?.message ?? e).slice(0, 500));
} finally {
    save();
    await ctx.close();
    rmSync(UDD, { recursive: true, force: true });
}

/**
 * One hover: the pointer leaves, the hover is armed, the pointer moves onto the target.
 * @param {import("playwright").Page} page - The page.
 * @param {{ x: number, y: number }} t - The target on screen.
 * @param {number} wait - How long to wait for the answer, in ms.
 * @returns {Promise<number | null>} The latency in ms, or null when no answer came.
 */
async function hoverOnce(page, t, wait) {
    await page.mouse.move(1260, 980);
    await page.waitForTimeout(150);
    await page.evaluate(() => B.armHover());
    await page.mouse.move(t.x, t.y);
    const ok = await page
        .waitForFunction(() => B.hoverResult()?.hit, null, { timeout: wait, polling: 20 })
        .then(
            () => true,
            () => false,
        );
    return ok ? +(await page.evaluate(() => B.hoverResult())).hit.lat.toFixed(1) : null;
}

/**
 * Hovers ten nodes and logs how long each took to answer, under a stage name.
 * @param {import("playwright").Page} page - The page.
 * @param {string} stage - The row's field.
 */
async function hoverStage(page, stage) {
    const result = stage === "hoverLayout" ? await hoverMoving(page) : await hoverStill(page);
    await page.mouse.move(1260, 980);
    log(stage, result);
}

/**
 * Ten hovers on a still scene, every target picked at once; the stage ends at the first hover that gets no answer.
 * @param {import("playwright").Page} page - The page.
 * @returns {Promise<{ targets: number, latMs: (number | string)[] }>} The latencies.
 */
async function hoverStill(page) {
    const targets = await page.evaluate((k) => B.hoverTargets(k), 10);
    const lats = [];
    for (const t of targets) {
        const lat = await hoverOnce(page, t, 180000);
        lats.push(lat ?? ">180000");
        if (lat === null) break;
    }
    return { targets: targets.length, latMs: lats };
}

/**
 * Ten hovers while a layout runs. The nodes move, so a target picked before the first hover is somewhere else by the
 * tenth: each hover gets its own target, picked just before the pointer moves, and a pointer that lands where no
 * node is any more is a miss, recorded and passed over, not a latency.
 * @param {import("playwright").Page} page - The page.
 * @returns {Promise<{ targets: number, latMs: (number | string)[], fitted?: boolean }>} The latencies.
 */
async function hoverMoving(page) {
    const lats = [];
    let fitted = false;
    for (let h = 0; h < 10; h++) {
        const [t] = await page.evaluate((s) => B.hoverTargets(1, s), 100 + h);
        if (!t) break;
        fitted ||= !!t.fitted;
        lats.push((await hoverOnce(page, t, 10000)) ?? "miss");
    }
    return { targets: lats.length, latMs: lats, ...(fitted ? { fitted } : {}) };
}
