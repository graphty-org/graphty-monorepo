// How long a reader waits after each kind of input: hovering, clicking, dragging, turning the camera, keys and touch on
// graphty-element, and the graphty app's own controls around it. See INTERACTION-LATENCY.md.
//
//   node interaction-latency.mjs tier <quick|full> <results.jsonl> [--page Q1,E3] [--reps 3]
//                                        the suite's pages (INPUT-CATALOG.md, sections 3.3 and 3.4); tracked by
//                                        tools/interaction-latency.mjs, which runs this and keeps the history
//   node interaction-latency.mjs element <results.jsonl> [--sizes 100,1k,10k,50k,100k] [--paths objects,batched]
//                                        [--dims 3d,2d] [--modes plain,default,styled,heavy] [--dpr2-sizes 50k,100k]
//                                        [--reps 5] [--only <regex>]
//   node interaction-latency.mjs app <results.jsonl> [--dist <graphty dist>] [--features ,file-styles]
//                                    [--graphs lesmis,yed-live,gen-1k,gen-10k,staff-50k,gen-100k]
//                                    [--app-dims 3d,2d] [--reps 5] [--only <regex>]
//   node interaction-latency.mjs report <results.jsonl>             Markdown tables, slowest first
//   node interaction-latency.mjs check                              every input a tier names is one a page runs
//
// Latency is measured in the page, from the input event's own timeStamp (the moment the browser received the real
// mouse, wheel, key or touch input Playwright sent) to the frame after the result is DRAWN: the canvas pixels at the
// target (read back from graphty-element's canvas, which keeps each drawn frame) differ from what they were before the
// input. The moment the result became readable through the public API (selection, hovered node, camera, a style's
// resolved value) or the app's accessibility tree is kept beside it as stateMs. A result the canvas never shows (a
// hover with no hover look) is marked noVisible after `waitForPainted()` resolves and ten more frames stay unchanged.
//
// `element` runs one page per graph size, render path, dimension, look and pixel ratio (the bench page this directory
// builds, see RUNBOOK.md, section 1, BENCH_URL or BENCH_BUILD); `app` one page per graph, feature set and dimension of
// the built graphty app (graphty/dist; never the Vite dev server). Each page is one child process, run through
// LAT_WRAP when set (a command prefix, words split on spaces: the GPU lock and the reserved cores), and appends one
// JSON line per interaction cell to the results file. LAT_SMOKE=1 runs on any renderer (SwiftShader), for checking
// that every case drives, never for numbers.
import { spawnSync } from "node:child_process";
import {
    appendFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { loadavg } from "node:os";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { hsv, interleave, near } from "./look-color.mjs";
import { emptyAt, emptyOrZoomOut, nodeAt, nodePair, zoomUntilFound } from "./zoom-until.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");
// eslint-disable-next-line sonarjs/no-os-command-from-path -- a local measuring tool, run from the owner's PATH
const common = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: HERE });
const MAIN = dirname(common.stdout.toString().trim());
const EGL = process.env.BENCH_EGL ?? join(MAIN, "tmp/egl/root/usr/lib/x86_64-linux-gnu");
const FILES = join(REPO, "design/ui/studio/tool/files");
const CAP_MS = Number(process.env.LAT_CAP_MS ?? 30000);
const SMOKE = process.env.LAT_SMOKE === "1";
// A file to append each timed input's frames to: the style passes in each and the rows each painted, one line per
// repetition, so a slow repetition shows its frames and its counted work.
const FRAME_LOG = process.env.LAT_FRAME_LOG ?? "";
const PERCEIVED_MS = 300;
/** A page process that makes no progress for this long has hung: its case is recorded as died and it exits. */
const STALL_MS = Number(process.env.LAT_STALL_MS ?? 10 * 60 * 1000);
/** A page process that dies this way exits with this code, and the parent starts it again past its done cases. */
const DIED_EXIT = 3;
/** The browser or page went away under a case: nothing after it on that page can run. */
const DEAD = /has been closed|Target crashed|browser has disconnected|Browser closed/;
/** What the page process is doing, for the stall watchdog: the case (its row base and samples so far) and since when. */
const doing = { out: null, spec: null, base: null, inter: null, g: null, what: "starting", since: Date.now() };
const K = (n) => (n >= 1000 ? `${n / 1000}k` : String(n));
const SIZES = { 100: 100, 200: 200, "1k": 1000, "10k": 10000, "50k": 50000, "100k": 100000 };

// ------------------------------------------------------------------ the probe, in every page

/* global document, requestAnimationFrame, addEventListener, removeEventListener, devicePixelRatio, innerWidth, innerHeight, B -- the probe and the bench page run in the browser */
const PROBE = () => {
    const raf = () => new Promise((r) => requestAnimationFrame(r));
    const el = () => document.querySelector("graphty-element");
    const cam = () => JSON.stringify(el().getCameraState());
    // The element's drawing canvas: the largest canvas in it (the minimap is a small one).
    const canvasOf = () => {
        const e = el();
        const all = [...(e.shadowRoot?.querySelectorAll("canvas") ?? []), ...e.querySelectorAll("canvas")];
        return all.sort((a, b) => b.width * b.height - a.width * a.height)[0] ?? null;
    };
    const scratch = document.createElement("canvas");
    const g2 = scratch.getContext("2d", { willReadFrequently: true });
    // The source rectangle of `pix` in canvas pixels, and the size it is read at.
    const boxOf = (c, pix) => {
        const r = c.getBoundingClientRect();
        const kx = c.width / r.width,
            ky = c.height / r.height;
        if (pix === "all") return { sx: 0, sy: 0, sw: c.width, sh: c.height, dw: 256, dh: 200 };
        const w = pix.w ?? 12,
            h = pix.h ?? 12;
        const sx = Math.max(0, Math.round((pix.x - w / 2 - r.left) * kx));
        const sy = Math.max(0, Math.round((pix.y - h / 2 - r.top) * ky));
        const sw = Math.max(1, Math.min(c.width - sx, Math.round(w * kx)));
        const sh = Math.max(1, Math.min(c.height - sy, Math.round(h * ky)));
        return { sx, sy, sw, sh, dw: Math.min(sw, 256), dh: Math.min(sh, 256) };
    };
    // A region of the drawn canvas as RGBA bytes: `pix` is { x, y, w, h } in page pixels around a point, or "all" for
    // a 256 x 200 thumbnail of the whole canvas (one node's halo still covers tens of its pixels). The canvas keeps
    // its last drawn frame (graphty-element's preserveDrawingBuffer, on by default), so this reads what is on screen.
    const grab = (pix) => {
        const c = canvasOf();
        if (!c) return null;
        const { sx, sy, sw, sh, dw, dh } = boxOf(c, pix);
        if (scratch.width !== dw) scratch.width = dw;
        if (scratch.height !== dh) scratch.height = dh;
        g2.clearRect(0, 0, dw, dh);
        g2.drawImage(c, sx, sy, sw, sh, 0, 0, dw, dh);
        return g2.getImageData(0, 0, dw, dh).data;
    };
    // The same region read without stalling the frame (issue #11957): grab's getImageData waits until the GPU has
    // drawn everything queued on the canvas (about 6.5 ms a frame on the 100,000-node page), and the timed input paid
    // that every frame. Here the canvas's own WebGL2 context copies the box into a pixel buffer on the GPU, and the
    // bytes are fetched once a fence says the copy is done, a frame or so later; they show the frame the copy was
    // queued in. Bindings are put back as they were, so graphty-element's cached GL state stays true. The rows are
    // bottom-up, unlike grab's: compare only with bytes from shot. Without a WebGL2 canvas (a WebGPU engine), or for
    // the thumbnail ("all") or a box wider than 256 canvas pixels, it falls back to grab.
    // A promise of the RGBA bytes, or of null with no canvas.
    const shot = (pix) => {
        const c = canvasOf();
        if (!c) return Promise.resolve(null);
        const gl = c.getContext("webgl2");
        const { sx, sy, sw, sh } = boxOf(c, pix);
        if (!gl || pix === "all" || sw > 256 || sh > 256) return Promise.resolve(grab(pix));
        const P = gl.PIXEL_PACK_BUFFER;
        const pack = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
        const read = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
        const buf = gl.createBuffer();
        gl.bindBuffer(P, buf);
        gl.bufferData(P, sw * sh * 4, gl.STREAM_READ);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        gl.readPixels(sx, c.height - sy - sh, sw, sh, gl.RGBA, gl.UNSIGNED_BYTE, 0);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read);
        gl.bindBuffer(P, pack);
        const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        return new Promise((resolve) => {
            const poll = () => {
                if (gl.getSyncParameter(fence, gl.SYNC_STATUS) !== gl.SIGNALED) return setTimeout(poll, 1);
                const a = new Uint8ClampedArray(sw * sh * 4);
                const now = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
                gl.bindBuffer(P, buf);
                gl.getBufferSubData(P, 0, a);
                gl.bindBuffer(P, now);
                gl.deleteBuffer(buf);
                gl.deleteSync(fence);
                resolve(a);
            };
            poll();
        });
    };
    // Whether the frame on the canvas was drawn multisampled (graphty-element's frameMultisampled; undefined on an
    // element without it). Under antialias "at-rest" the element multisamples only the frame a still scene rests on,
    // so the switch between that frame and a moving one changes the edges of every line (about 5,400 of a
    // thumbnail's 51,200 pixels at 200,000 edges), whatever the input did: pixels are compared only between two
    // frames drawn the same way (issue #11946).
    const multisampled = () => el()?.frameMultisampled;
    // Changed: at least one pixel in 2000 (and at least two) moved by more than 24 levels in a channel. A canvas
    // cleared by a resize (every pixel transparent) is not a drawn result.
    const blank = (a) => {
        for (let i = 3; i < a.length; i += 4) if (a[i] !== 0) return false;
        return true;
    };
    const differs = (a, b) => {
        if (!a || !b || a.length !== b.length || blank(a)) return false;
        let n = 0;
        for (let i = 0; i < a.length; i += 4)
            if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 24) n++;
        return n >= Math.max(2, a.length / 4 / 2000);
    };
    // How many pixels of a box are drawn in `rgb`: `near` (look-color.mjs), put in the page beside this probe.
    // `look`: { id | x, y, w, h, rgb, absent } -- the box at node id's position this frame (or at x, y) shows the
    // color rgb (or, with absent, no longer shows it). For a graph a layout moves every frame, where "the box
    // changed" proves nothing (INPUT-CATALOG.md, section 4.4).
    // The box `look` is read in this frame, or null when its node is not drawn.
    const lookBox = (look) => {
        let at = look;
        if (look.id !== undefined) {
            const e = el();
            // "@hovered" and "@selected": whichever node is hovered or selected now (on a moving graph the node
            // under the pointer is not known until it is there).
            const sel = e.session.selection;
            const id = { "@hovered": sel.hovered, "@selected": sel.nodes[0] }[look.id] ?? look.id;
            if (id === null || id === undefined) return null;
            const p = e.nodeScreenPosition(id);
            if (!p?.visible) return null;
            const r = e.getBoundingClientRect();
            at = { x: r.left + p.x, y: r.top + p.y };
        }
        return { x: at.x, y: at.y, w: look.w ?? 30, h: look.h ?? 30 };
    };
    // Whether a box's bytes show `look`.
    const lookIn = (a, look) => {
        if (!a || blank(a)) return false;
        const n = near(a, look.rgb);
        return look.absent ? n < 3 : n >= 6;
    };
    // This frame's box `pix` and `look`'s box, copied without stalling the frame (see shot): `px` and `lk` hold
    // their bytes once `ready`; `t` is the frame's time and `ms` how it was drawn (see multisampled).
    const copyNow = (pix, look) => {
        const sh = { t: performance.now(), ms: multisampled(), px: null, lk: null, ready: false };
        const box = look ? lookBox(look) : null;
        Promise.all([pix ? shot(pix) : null, box ? shot(box) : null])
            .then(([px, lk]) => Object.assign(sh, { px, lk }))
            .catch(() => {})
            .finally(() => (sh.ready = true));
        return sh;
    };
    const lookSeen = (look) => {
        const box = lookBox(look);
        return !!box && lookIn(grab(box), look);
    };
    const canvasSize = () => {
        const c = canvasOf();
        return c ? `${c.width}x${c.height}` : "";
    };
    // A camera animation the element's stable frame does not wait for (the app's Focus selected glide): up to 60
    // frames for the camera to start moving, then until it holds still for three frames.
    const cameraSettled = async (cam0, capMs) => {
        const t0 = performance.now();
        let last = cam(),
            same = 0;
        for (let i = 0; i < 60 && last === cam0; i++) {
            await raf();
            last = cam();
        }
        while (same < 3 && performance.now() - t0 < capMs) {
            await raf();
            const now = cam();
            same = now === last ? same + 1 : 0;
            last = now;
        }
    };
    // Counts each style pass the element announces (session.paint.onPainted): its node and edge rows and the
    // page time, into log.passes. A page whose session exposes no paint records no passes.
    const watchPasses = (log) => {
        const session = el()?.session;
        // The rows a repaint drawn over several frames still has waiting, as the element publishes them.
        const offProgress = session?.on?.("progress:changed", (c) => {
            if (c.task === "paint") log.progress = { completed: c.completed, total: c.total };
        });
        const paint = session?.paint;
        if (!paint?.onPainted) return offProgress ?? null;
        const offPainted = paint.onPainted(() =>
            log.passes.push({
                at: +performance.now().toFixed(1),
                nodes: paint.lastPainted("node").length,
                edges: paint.lastPainted("edge").length,
            }),
        );
        return () => {
            offProgress?.();
            offPainted();
        };
    };
    // How many pixels of two thumbnails (grab("all")) differ by more than 24 levels.
    const thumbMoved = (a, b) => {
        if (!a || !b) return 0;
        let n = 0;
        for (let i = 0; i < a.length; i += 4)
            if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 24) n++;
        return n;
    };
    // Logs FRAMES_AFTER frames past the result, so a result drawn early for another reason shows what the input
    // then drew, and stops counting passes.
    const finishLog = async (log, s) => {
        for (let k = 0; k < FRAMES_AFTER; k++) {
            s.frameT = await raf();
            logFrame(log, s, true);
        }
        log.off?.();
    };
    // A new frame log for an input timed at `pix`. Its reads stall each frame as grab does, so a run with
    // LAT_FRAME_LOG shows where time went but is not a timing run.
    const frameLogOf = (pix) => {
        const box = pix && pix !== "all" ? pix : null;
        const log = { frames: [], passes: [], pix: box, base: box && grab(box), all0: grab("all") };
        log.off = watchPasses(log);
        return log;
    };
    // How many frames the frame log keeps after the result.
    const FRAMES_AFTER = 45;
    // One frame of the log: its time from the input, the passes announced and the paint progress since the frame
    // before, and whether the box (and how much of the canvas) differs from before the input.
    const logFrame = (log, s, after) => {
        const rel = (t) => +(t - s.tInput).toFixed(1);
        const passes = log.passes.splice(0).map((x) => ({ ...x, at: rel(x.at) }));
        const box = log.pix ? grab(log.pix) : null;
        const px = box ? differs(box, log.base) : null;
        // How many pixels of the whole canvas's 256 x 200 thumbnail differ from before the input: a change drawn
        // somewhere else, or the whole picture redrawn (smoothed or not), shows here when the box alone says little.
        const moved = thumbMoved(grab("all"), log.all0);
        // `ms`: whether the frame was drawn multisampled (only under "at-rest" does it change from frame to frame).
        const ms = multisampled();
        log.frames.push({
            t: rel(s.frameT),
            passes,
            progress: log.progress,
            px,
            moved,
            ms,
            ...(after ? { after } : {}),
        });
        log.progress = undefined;
    };
    // What one timed input measured, from its probe state `s` (see arm).
    const resultOf = (s, { tDrawn, tSettled, press, base, look, mustDraw, clock, capMs }) => {
        const r = (t) => (t === null || s.tInput === null ? null : +(t - s.tInput).toFixed(1));
        // The frame whose pixels first show the result; a DOM result, the frame its state was first seen in (that
        // frame presents it). A result the canvas never shows: its state time stands in, unless the case must draw
        // (mustDraw), when it is a visibility failure.
        const notDrawn = !!(mustDraw && s.noVisible);
        const drawn = !!(base || look);
        let end = s.tPix ?? (drawn ? tDrawn : (s.tState ?? tDrawn));
        if (s.noVisible) end = s.tState;
        const measured = !s.timeout && !notDrawn && s.tInput !== null;
        return {
            ms: measured ? r(end) : null,
            stateMs: r(s.tState),
            pixMs: r(s.tPix),
            eventMs: r(s.tEvent),
            settledMs: r(tSettled),
            noVisible: !!s.noVisible,
            wallInput: s.wallInput ?? null,
            frames: s.frames,
            sawInput: s.tInput !== null,
            timeout: !!s.timeout,
            capMs,
            endsOn: drawn ? "pixels" : "state",
            ...flagsOf(s, { press, notDrawn, clock, end: measured ? end : null }),
        };
    };
    const flagsOf = (s, { press, notDrawn, clock, end }) => {
        const f = {};
        if (notDrawn) f.notDrawn = true;
        if (clock === "dispatch" && s.handoffMs !== undefined) f.handoffMs = s.handoffMs;
        // A click's result from its release: the part of the wait a reader feels after letting go.
        if (press.up !== null && end !== null) f.fromUpMs = +(end - press.up).toFixed(1);
        const held = press.down !== null && press.up !== null ? press.up - press.down : null;
        if (held !== null && held > 300) f.clickWindowMissed = +held.toFixed(1);
        if (s.preTrue) f.preTrue = true;
        return f;
    };
    // The camera of the frames before the input, for conditions that compare with them (camTrack).
    const trackCam = (s) => {
        s.camPrev = s.lastCam;
        s.lastCam = cam();
        s.lastCamT = s.frameT;
    };
    // A 4 px grid over a w x h px element: cells marked covered (`disk`, `line`), then `spread` gives every cell its
    // distance to the nearest covered one (breadth first over 8 neighbors), and `clear` reads it in px.
    const coverGrid = (w, h) => {
        const C = 4;
        const W = Math.ceil(w / C),
            H = Math.ceil(h / C);
        const d = new Float32Array(W * H).fill(Infinity);
        const q = [];
        const mark = (cx, cy) => {
            const i = cy * W + cx;
            if (cx >= 0 && cy >= 0 && cx < W && cy < H && d[i] !== 0) {
                d[i] = 0;
                q.push(i);
            }
        };
        const disk = (x, y, rad) => {
            const k = Math.ceil(rad / C);
            const gx = Math.floor(x / C),
                gy = Math.floor(y / C);
            for (let dy = -k; dy <= k; dy++)
                for (let dx = -k; dx <= k; dx++) if (dx * dx + dy * dy <= k * k) mark(gx + dx, gy + dy);
        };
        const line = (a, b) => {
            const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / C));
            for (let s = 0; s <= steps; s++)
                mark(
                    Math.floor((a.x + ((b.x - a.x) * s) / steps) / C),
                    Math.floor((a.y + ((b.y - a.y) * s) / steps) / C),
                );
        };
        const relax = (i, x, y) => {
            const j = y * W + x;
            if (x >= 0 && y >= 0 && x < W && y < H && d[j] > d[i] + 1) {
                d[j] = d[i] + 1;
                q.push(j);
            }
        };
        const spread = () => {
            for (let h0 = 0; h0 < q.length; h0++) {
                const i = q[h0],
                    cx = i % W,
                    cy = (i - cx) / W;
                for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) relax(i, cx + dx, cy + dy);
            }
        };
        const clear = (x, y) => {
            const cx = Math.floor(x / C),
                cy = Math.floor(y / C);
            if (cx < 0 || cy < 0 || cx >= W || cy >= H) return 0;
            const v = d[cy * W + cx];
            return v === Infinity ? 1e9 : v * C;
        };
        return { C, disk, line, spread, clear };
    };
    let armed = null;
    globalThis.__lat = {
        grab,
        differs,
        lookSeen,
        canvasSize,
        // Watches for the first `type` input event; from then, each frame, for `cond` (an expression over el, the
        // element; s, this measurement; p, the params) to hold and, with `pix`, for the pixels there to change.
        // With `settle`, then waits for waitForStableFrame (a layout or a glide finishing) as settledMs.
        // With `startNow` (a change no input event carries: a pixel ratio change), the clock starts at arming.
        // With `clock: "dispatch"` the clock starts when the input event reaches the page's handler, not at its
        // timeStamp: DevTools holds an injected touch or synthetic wheel until the renderer presents a frame, a
        // hand-off no real finger or trackpad pays; it is kept as handoffMs. `camTrack` keeps the camera of every frame
        // before the input (s.lastCam, s.camPrev), for conditions that compare with the frame before it. With
        // `mustDraw`, a result the canvas never shows is a visibility failure (notDrawn), never a state time.
        async arm({
            type,
            cond,
            params,
            event,
            capMs,
            pix,
            look,
            settle,
            startNow,
            clock,
            camTrack,
            mustDraw,
            frameLog,
        }) {
            // Reading the camera marks the view as changed, which makes graphty-element rebuild its frozen mesh list
            // on the next frame: only the cases that compare cameras read it.
            const camCase = camTrack || settle === "camera" || /cam0|lastCam|camPrev/.test(cond ?? "");
            const s = { tInput: null, tState: null, tPix: null, tEvent: null, frames: 0, cam0: camCase ? cam() : null };
            const base = pix ? await shot(pix) : null;
            // How the "before" frame was drawn; `moving`, the first frame after the input drawn the other way, as
            // the "before" of the frames drawn like it (see pixChanged).
            const baseMs = multisampled();
            let moving = null;
            // LAT_FRAME_LOG: each frame from the input to the result, with the style passes announced in it and the
            // node and edge rows each painted (counted work, not times), so a slow repetition shows where it went.
            const log = frameLog ? frameLogOf(pix) : null;
            // A look already drawn before the input means the case's setup failed, as for cond below.
            if (look && lookSeen(look)) s.preTrue = true;
            if (startNow) {
                s.tInput = performance.now();
                s.wallInput = performance.timeOrigin + s.tInput;
            }
            const onInput = (e) => {
                if (s.tInput === null) {
                    s.tInput = clock === "dispatch" ? performance.now() : e.timeStamp;
                    s.handoffMs = +(performance.now() - e.timeStamp).toFixed(1);
                    s.wallInput = performance.timeOrigin + s.tInput;
                }
            };
            const onEvent = (e) => {
                if (s.tEvent === null && s.tInput !== null) {
                    s.tEvent = performance.now();
                    s.detail = e.detail;
                }
            };
            addEventListener(type, onInput, { capture: true });
            if (event) el().addEventListener(event, onEvent);
            // When a press and its release reach the page: more than 300 ms apart, graphty-element does not count
            // them as a click (CLICK_MAX_DURATION_MS), so a click case that times out is a dropped click, not a slow one.
            // The events' own timeStamps, as graphty-element measures the press.
            const press = { down: null, up: null };
            const onDown = (e) => (press.down ??= e.timeStamp);
            const onUp = (e) => (press.up ??= e.timeStamp);
            addEventListener("pointerdown", onDown, { capture: true });
            addEventListener("pointerup", onUp, { capture: true });
            // eslint-disable-next-line sonarjs/code-eval -- the runner's own expressions, in its own page
            const test = new Function("el", "s", "p", `return (${cond});`);
            const wait = { painted: null, after: 0, asked: false, noState: 0 };
            // A result that already holds before the input means the case's setup failed, not a fast input.
            if (cond !== "true")
                try {
                    // eslint-disable-next-line sonarjs/code-eval -- the runner's own expressions, in its own page
                    s.preTrue ||= !!test(el(), { ...s }, params ?? {});
                } catch {
                    s.preTrue = false;
                }
            // Whether the box differs from before the input, between frames drawn the same way, and when that frame
            // was read (null: now). Under "at-rest", with the page at rest before the input, the frames after it are
            // drawn without multisampling until it rests again: the first of them is their "before" (it already
            // shows the switch, and may show the result), and a later one that differs from it shows the result. The
            // multisampled frame the page rests on again is compared with the one before the input: if it differs
            // when no moving frame did, the result was already on the first moving frame, so it is timed from that
            // frame. A result that changes no pixel is never seen, and its state time stands in (noVisible).
            const pixChanged = (sh) => {
                if (sh.ms === baseMs) return differs(sh.px, base) && (moving?.t ?? sh.t);
                // A frame drawn the other way from "before" (only under "at-rest").
                if (!baseMs) return false;
                if (moving === null) {
                    moving = { px: sh.px, t: sh.t };
                    return false;
                }
                return differs(sh.px, moving.px) && sh.t;
            };
            // Each frame's copies (see copyNow), in frame order; a copy is judged once its bytes arrive and stands
            // for the frame it was copied in.
            const shots = [];
            // The time of the first frame whose copy shows the result, or null.
            const shown = (sh) => {
                const at = base ? pixChanged(sh) : false;
                if (at !== false) return at;
                return look && lookIn(sh.lk, look) ? sh.t : null;
            };
            const pixSeen = () => {
                if (!base && !look) return null;
                shots.push(copyNow(pix, look));
                let at = null;
                while (at === null && shots[0]?.ready) at = shown(shots.shift());
                return at;
            };
            // One frame after the input: true when the result is drawn, or never will be.
            const over = () => {
                // eslint-disable-next-line sonarjs/code-eval -- the runner's own expressions, in its own page
                if (s.tState === null && test(el(), s, params ?? {})) s.tState = performance.now();
                if (s.tPix === null) s.tPix = pixSeen();
                // Drawn, but the state never says so (a 2D pinch moves no camera field): ten frames' grace, then done.
                if (s.tState === null && s.tPix !== null && ++wait.noState >= 10) return true;
                if (s.tState === null) return false;
                if ((!base && !look) || s.tPix !== null) return true;
                if (!wait.asked) {
                    wait.asked = true;
                    Promise.resolve(el().waitForPainted?.()).then(() => (wait.painted = performance.now()));
                }
                if (wait.painted !== null && ++wait.after >= 10) s.noVisible = true;
                return !!s.noVisible;
            };
            const settled = async () => {
                if (!settle || s.timeout) return null;
                await Promise.race([el().waitForStableFrame(), new Promise((r) => setTimeout(r, capMs))]).catch(
                    () => {},
                );
                if (settle === "camera") await cameraSettled(s.cam0, capMs);
                return performance.now();
            };
            s.done = (async () => {
                const t0 = performance.now();
                for (;;) {
                    // Each frame's own rAF timestamp: two reads in one frame never count as two frames.
                    s.frameT = await raf();
                    s.frames++;
                    if (log && s.tInput !== null) logFrame(log, s, false);
                    if (s.tInput === null && camTrack) trackCam(s);
                    if (s.tInput !== null && over()) break;
                    if (performance.now() - t0 > capMs) {
                        s.timeout = true;
                        break;
                    }
                }
                await raf();
                const tDrawn = performance.now();
                if (log) await finishLog(log, s);
                const tSettled = await settled();
                removeEventListener(type, onInput, { capture: true });
                if (event) el().removeEventListener(event, onEvent);
                removeEventListener("pointerdown", onDown, { capture: true });
                removeEventListener("pointerup", onUp, { capture: true });
                return {
                    ...resultOf(s, { tDrawn, tSettled, press, base, look, mustDraw, clock, capMs }),
                    ...(log && { frameLog: log.frames }),
                };
            })();
            armed = s;
        },
        result: () => armed.done,
        // A burst: records every `type` input (each coalesced pointer event too) and, each frame, `track` (an
        // expression over el and p); `end()` waits until `track` holds still for `still` frames after the last input.
        // The lag is from the last input to the frame after the canvas pixels first changed following it (a
        // 256 x 200 thumbnail, read only from `tail()`, called just before the last input, so the readback costs the
        // burst nothing); `track` stands in when the pixels never change (noVisible) or `pix` is false (a DOM
        // result). `close()` stops counting inputs, so the burst's own release is not one. Frames dropped are counted
        // against 60 Hz.
        burst({ type, track, params, still = 6, pix = true }) {
            // eslint-disable-next-line sonarjs/code-eval -- the runner's own expressions, in its own page
            const read = new Function("el", "p", `return JSON.stringify(${track});`);
            const inputs = [];
            const frames = [];
            // When each dispatched event reached the handler: a backlog of queued inputs drains after the last is
            // sent, and the burst's result is the frame after the LAST one is handled, not after an earlier one.
            const handled = [];
            const onInput = (e) => {
                const all = e.getCoalescedEvents?.() ?? [];
                if (all.length) for (const c of all) inputs.push(c.timeStamp);
                else inputs.push(e.timeStamp);
                handled.push(performance.now());
            };
            addEventListener(type, onInput, { capture: true });
            const run = { on: true, tail: false };
            const loop = (async () => {
                while (run.on) {
                    await raf();
                    // eslint-disable-next-line sonarjs/code-eval -- the runner's own expressions, in its own page
                    const f = { t: performance.now(), v: read(el(), params ?? {}), n: inputs.length };
                    if (pix && run.tail) f.px = grab("all");
                    frames.push(f);
                }
            })();
            return {
                async tail() {
                    run.tail = true;
                    await raf();
                    await raf();
                    // The last input is sent after this: no input it times can have reached the page earlier.
                    run.sentAfter = performance.now();
                },
                close() {
                    removeEventListener(type, onInput, { capture: true });
                },
                // Chrome merges queued wheel events into one that keeps an earlier tick's timeStamp, so the last
                // input's own timeStamp can predate the last tick, and even the first thumbnail read: the lag is
                // timed from the later of it and the moment tail() returned, just before the last tick was sent.
                async end() {
                    const t0 = performance.now();
                    for (;;) {
                        await raf();
                        const last = handled.at(-1) ?? 0;
                        const tail = frames.filter((f) => f.t > last);
                        const n = tail.length;
                        if (
                            (n > still && tail.slice(-still).every((f) => f.v === tail.at(-1).v)) ||
                            performance.now() - t0 > 10000
                        )
                            break;
                    }
                    run.on = false;
                    await loop;
                    removeEventListener(type, onInput, { capture: true });
                    const lastTs = inputs.at(-1);
                    const sent = inputs.slice(0, -1);
                    if (lastTs === undefined) return { sawInput: false, timeout: true, ms: null, capMs: 10000 };
                    const lastH = handled.at(-1);
                    const last = Math.max(lastTs, run.sentAfter ?? -Infinity);
                    // Frames after the last handler ran (or after the last tick was sent, if no handler ran for it).
                    const from = Math.max(lastH, last);
                    const before = frames.findLast((f) => f.t <= from);
                    const seen = frames.find((f) => f.t > from && f.v !== before?.v);
                    const basePx = frames.findLast((f) => f.t <= from && f.px)?.px;
                    const seenPx = basePx && frames.find((f) => f.t > from && f.px && differs(f.px, basePx));
                    const shown = seenPx ?? seen;
                    const span = frames.filter((f) => f.t >= inputs[0] && f.t <= (shown?.t ?? from));
                    const gaps = span.slice(1).map((f, i) => f.t - span[i].t);
                    const drops = gaps.reduce((a, g) => a + Math.max(0, Math.round(g / (1000 / 60)) - 1), 0);
                    // The rate over the inputs sent back to back (the last waits for the page, then for tail()).
                    const inSpan = (sent.at(-1) ?? lastTs) - inputs[0];
                    return {
                        ms: shown ? +(shown.t - last).toFixed(1) : null,
                        stateMs: seen ? +(seen.t - last).toFixed(1) : null,
                        pixMs: seenPx ? +(seenPx.t - last).toFixed(1) : null,
                        // How long the last input waited in the queue before its handler ran: a backlog.
                        queuedMs: +Math.max(0, lastH - last).toFixed(1),
                        // No handler ran after the last tick was sent: the page merged it away or never got it.
                        ...(lastH < last ? { lastTickUnhandled: true } : {}),
                        noVisible: !!seen && !seenPx && !!pix,
                        endsOn: seenPx ? "pixels" : "state",
                        drops,
                        maxGapMs: gaps.length ? +Math.max(...gaps).toFixed(1) : null,
                        inputs: inputs.length,
                        spanMs: +inSpan.toFixed(1),
                        achievedHz:
                            sent.length > 1 && inSpan > 0 ? +(((sent.length - 1) * 1000) / inSpan).toFixed(1) : null,
                        idlePeriodMs: globalThis.__lat.period ?? null,
                        sawInput: true,
                        timeout: !shown,
                        capMs: 10000,
                    };
                },
            };
        },
        // The frame period: the median gap over 30 idle frames.
        async measurePeriod() {
            const ts = [];
            for (let i = 0; i < 31; i++) {
                await raf();
                ts.push(performance.now());
            }
            const g = ts
                .slice(1)
                .map((t, i) => t - ts[i])
                .sort((a, b) => a - b);
            globalThis.__lat.period = g[15];
            return g[15];
        },
        // Untimed: up to `frames` frames until `cond` holds.
        async until(cond, params, frames = 600) {
            // eslint-disable-next-line sonarjs/code-eval -- the runner's own expressions, in its own page
            const test = new Function("el", "p", `return (${cond});`);
            for (let i = 0; i < frames; i++) {
                // eslint-disable-next-line sonarjs/code-eval -- the runner's own expressions, in its own page
                if (test(el(), params ?? {})) return true;
                await raf();
            }
            return false;
        },
        // Untimed: until the camera holds still for three frames, up to `frames` frames.
        async camStill(frames = 300) {
            let last = cam(),
                same = 0;
            for (let i = 0; i < frames && same < 3; i++) {
                await raf();
                const now = cam();
                same = now === last ? same + 1 : 0;
                last = now;
            }
            return same >= 3;
        },
        frames: async (k) => {
            for (let i = 0; i < k; i++) await raf();
        },
        // Untimed: how far each point of the element is from the nearest drawn node (and, with `edges`, edge), in
        // element px, from drawn positions alone (no picking: a pick costs up to hundreds of ms on a heavy page, and
        // the old search spent minutes per target hunt picking covered points). A 4 px grid: `clear(x, y)` is the
        // distance at an element point, `free` the points from the clearest down. A pick confirms the point chosen.
        cover({ edges = false, pad = 2 } = {}) {
            const e = el();
            const r = e.getBoundingClientRect();
            const g = coverGrid(r.width, r.height);
            const at = new Map();
            for (const n of e.session.data.nodes()) {
                const p = e.nodeScreenPosition(n.id);
                if (!p?.visible) continue;
                at.set(String(n.id), p);
                g.disk(p.x, p.y, (p.radius ?? 5) + pad);
            }
            if (edges)
                for (const ed of e.session.data.edges()) {
                    const a = at.get(String(ed.source)),
                        b = at.get(String(ed.target));
                    if (a && b) g.line(a, b);
                }
            g.spread();
            // Every grid point at least `margin` px inside the element and `min` px clear, clearest first.
            const free = (min = 4, margin = 20) => {
                const out = [];
                for (let y = g.C / 2; y < r.height; y += g.C)
                    for (let x = g.C / 2; x < r.width; x += g.C) {
                        const c = g.clear(x, y);
                        const inside = x >= margin && y >= margin && x <= r.width - margin && y <= r.height - margin;
                        if (inside && c >= min) out.push({ x, y, c });
                    }
                return out.sort((p, q) => q.c - p.c);
            };
            return { clear: g.clear, free, at, rect: r };
        },
        // Untimed: points on edges clear of every drawn node, for an edge target (see edgeTargets).
        edgePoints() {
            const { clear, at, rect: r } = globalThis.__lat.cover();
            const inside = (p) => p.x >= 20 && p.y >= 20 && p.x <= r.width - 20 && p.y <= r.height - 20;
            // The point of edge a-b farthest from every drawn node, if 6 px or more: on its line (`bow` 0), or, for a
            // curved edge, beside its middle, where a curve bows farthest from its chord (`bow` 1).
            const STEPS = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9].map((t) => [t, 0]);
            const BOWS = [0.3, 0.4, 0.5, 0.6, 0.7].flatMap((t) => [10, -10, 20, -20, 35, -35].map((o) => [t, o]));
            const clearestOn = (a, b, len, bow) => {
                const nx = -(b.y - a.y) / len,
                    ny = (b.x - a.x) / len;
                const pts = (bow ? BOWS : STEPS).map(([t, off]) => {
                    const p = { x: a.x + (b.x - a.x) * t + nx * off, y: a.y + (b.y - a.y) * t + ny * off };
                    return { ...p, c: inside(p) ? clear(p.x, p.y) : 0 };
                });
                const best = pts.reduce((m, p) => (p.c > m.c ? p : m));
                return best.c >= 6 ? best : null;
            };
            // Points on the line and points beside it, taken in turn: a point beside a straight edge is clearer of
            // nodes but on no edge, and a point on a curved edge's chord is on none either. Past 16 px clear, a point
            // is as good as any (a cap, so the farthest points do not all come from the few longest edges).
            const lists = [[], []];
            for (const e of el().session.data.edges().slice(0, 200000)) {
                const a = at.get(String(e.source)),
                    b = at.get(String(e.target));
                const len = a && b ? Math.hypot(b.x - a.x, b.y - a.y) : 0;
                for (const bow of len >= 12 ? [0, 1] : []) {
                    const best = clearestOn(a, b, len, bow);
                    if (best) lists[bow].push({ id: String(e.id), ...best, c: Math.min(best.c, 16) });
                }
            }
            for (const l of lists) l.sort((x, y) => y.c - x.c);
            const cands = interleave(lists[0], lists[1]);
            return { cands, rect: r };
        },
    };
};

/**
 * One timed input: arm the probe, act, read the result.
 * @param {import("playwright").Page} page - The page.
 * @param {object} spec - type (the input event), cond, params, event, pix, settle.
 * @param {() => Promise<void>} act - The real input.
 * @returns {Promise<object>} The measurement.
 */
async function timed(page, spec, act) {
    // While a layout moves every node, every pixel changes every frame, so "the box changed" proves nothing: such a
    // phase reads the look's own color at the node's position each frame (`moving`), or ends on state alone.
    const s = STATE_ONLY.has(page) ? { ...spec, pix: undefined, look: spec.look ?? spec.moving } : spec;
    await page.evaluate((a) => globalThis.__lat.arm(a), { capMs: CAP_MS, frameLog: !!FRAME_LOG, ...s });
    // A case that compares with the camera's step before the input needs two frames of it first.
    if (s.camTrack) await frames(page, 2);
    const prof = process.env.LAT_CPU_PROFILE ? await page.context().newCDPSession(page) : null;
    if (prof) {
        await prof.send("Profiler.enable");
        await prof.send("Profiler.setSamplingInterval", { interval: 200 });
        await prof.send("Profiler.start");
    }
    await act();
    const r = await page.evaluate(() => globalThis.__lat.result());
    if (prof) {
        const { profile } = await prof.send("Profiler.stop");
        mkdirSync(process.env.LAT_CPU_PROFILE, { recursive: true });
        writeFileSync(
            join(process.env.LAT_CPU_PROFILE, `${globalThis.__latCase ?? spec.type}-${Date.now()}.cpuprofile`),
            JSON.stringify(profile),
        );
        await prof.detach();
    }
    return r;
}
const STATE_ONLY = new WeakSet();
// A drag's moves after the first, which only crosses the drag threshold; a first move that timed out is kept, so a
// drag that never moves anything is recorded as a timeout, not as no samples.
const afterFirst = (out) => (out.length === 1 && out[0].timeout ? out : out.slice(1));
const until = (page, cond, params, frames) =>
    page.evaluate(([c, p, f]) => globalThis.__lat.until(c, p, f), [cond, params ?? {}, frames ?? 600]);
const camStill = (page) => page.evaluate(() => globalThis.__lat.camStill());
const frames = (page, k) => page.evaluate((n) => globalThis.__lat.frames(n), k);
const SEL_IS = "el.session.selection.nodes.length === 1 && String(el.session.selection.nodes[0]) === p.id";
const CAM_MOVED = "JSON.stringify(el.getCameraState()) !== s.cam0";
const CAM = "el.getCameraState()";
// A node's look, as the styles resolve it: its color, or null.
const COLOR_OF = (id) =>
    `(() => { const v = el.session.styles.explain({ node: ${JSON.stringify(id)} }).merged['node.color']; return v ? String(v.hex ?? v).toUpperCase() : null; })()`;
const at = (t, w = 14, h = 14) => ({ x: t.x, y: t.y, w, h });
// Where a tooltip can be drawn: a wide box around and above the point.
const tipBox = (t) => ({ x: t.x, y: t.y - 40, w: 280, h: 160 });

// ------------------------------------------------------------------ the browser

function serve(dir) {
    const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };
    const types2 = { ".wasm": "application/wasm", ".svg": "image/svg+xml", ".webp": "image/webp", ".png": "image/png" };
    const http = createServer(async (req, res) => {
        const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^[/\\]+/, ""); // eslint-disable-line sonarjs/no-clear-text-protocols -- parses the request's path; the server is loopback only
        const f = join(dir, path);
        if (f !== dir && !f.startsWith(dir + sep)) return res.writeHead(403).end();
        const body = await readFile(f).catch(() => null);
        if (body) {
            const type = types[extname(f)] ?? types2[extname(f)] ?? "application/octet-stream";
            return res.writeHead(200, { "content-type": type }).end(body);
        }
        if (extname(f)) return res.writeHead(404).end();
        res.writeHead(200, { "content-type": "text/html" }).end(await readFile(join(dir, "index.html")));
    });
    return new Promise((ok) => http.listen(0, "127.0.0.1", () => ok(http)));
}

async function launch(viewport, dpr = 1) {
    const { chromium } = createRequire(join(REPO, "visual-review/package.json"))("playwright");
    if (!SMOKE && !existsSync(join(EGL, "libEGL.so.1"))) throw new Error(`no libEGL.so.1 in ${EGL}`);
    const profiles = join(HERE, "profiles");
    mkdirSync(profiles, { recursive: true });
    const udd = mkdtempSync(join(profiles, "lat-"));
    const ctx = await chromium.launchPersistentContext(udd, {
        args: SMOKE
            ? ["--enable-unsafe-swiftshader", "--enable-unsafe-webgpu", "--js-flags=--max-old-space-size=16384"]
            : [
                  "--enable-unsafe-webgpu",
                  "--enable-features=Vulkan",
                  "--use-angle=vulkan",
                  "--disable-vulkan-surface",
                  "--js-flags=--max-old-space-size=16384",
              ],
        env: SMOKE
            ? { ...process.env, FC_FONTATIONS: "1" }
            : { ...process.env, FC_FONTATIONS: "1", LD_LIBRARY_PATH: EGL },
        viewport,
        deviceScaleFactor: dpr,
        acceptDownloads: true,
    });
    await ctx.addInitScript({ content: `${hsv}\n${near}\n${interleave}\n(${PROBE})();` });
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    page.setDefaultTimeout(600000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message.split("\n")[0].slice(0, 200)));
    const close = async () => {
        await ctx.close().catch(() => {});
        rmSync(udd, { recursive: true, force: true });
    };
    return { ctx, page, errors, close };
}

async function rendererOf(page) {
    return page.evaluate(() => {
        const g = document.createElement("canvas").getContext("webgl2");
        const e = g?.getExtension("WEBGL_debug_renderer_info");
        return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : "no WebGL";
    });
}

function checkRenderer(renderer) {
    if (!SMOKE && !/NVIDIA/i.test(renderer)) throw new Error("void: renderer is " + renderer);
}

// ------------------------------------------------------------------ points on the canvas (page pixels)

/**
 * Two or more nodes the element itself picks at their drawn centers, inside the canvas's middle, drawn with a radius
 * of at least `minR` px (a moving layout needs a node big enough to stay under the pointer for a frame or two).
 */
function nodeTargets(page, k, seed = 11, minR = 0) {
    return page.evaluate(
        ([k, seed, minR]) => {
            const el = document.querySelector("graphty-element");
            const r = el.getBoundingClientRect();
            const ids = el.session.data.nodes().map((n) => n.id);
            let a = seed >>> 0;
            const rnd = () => {
                a = (a * 1664525 + 1013904223) >>> 0;
                return a / 4294967296;
            };
            const out = [];
            const seen = new Set();
            let picks = 0;
            for (let t = 0; out.length < k && t < 20000; t++) {
                const id = ids[Math.floor(rnd() * ids.length)];
                const at = el.nodeScreenPosition(id);
                if (!at?.visible || (at.radius ?? Infinity) < minR) continue;
                if (at.x < 0.15 * r.width || at.x > 0.85 * r.width || at.y < 0.15 * r.height || at.y > 0.85 * r.height)
                    continue;
                // ponytail: 400 picks at most; a pick costs tens of ms on a software renderer with the heavy look
                if (++picks > 400) break;
                const hit = el.elementAt({ x: at.x, y: at.y });
                if (hit?.kind !== "node" || seen.has(String(hit.id))) continue;
                const top = document.elementFromPoint(r.left + at.x, r.top + at.y);
                if (!(top === el || el.contains(top))) continue;
                seen.add(String(hit.id));
                out.push({ id: String(hit.id), x: r.left + at.x, y: r.top + at.y });
            }
            return out;
        },
        [k, seed, minR],
    );
}

/** Where node `id` is drawn now, in page pixels. */
function whereIs(page, id) {
    return page.evaluate((id) => {
        const el = document.querySelector("graphty-element");
        const r = el.getBoundingClientRect();
        const at = el.nodeScreenPosition(id);
        return { id, x: r.left + at.x, y: r.top + at.y };
    }, id);
}

/**
 * A point no node, edge or outline covers, as the element picks, not under the app's own UI: the clearest points of
 * the drawing (from drawn positions, see the probe's `cover`), confirmed by a pick, up to 40 picks. With `nodesOnly`
 * (a moving layout zoomed in, where edges cover every point), a point clear of nodes and of what a pick names.
 */
function emptyPoint(page, nodesOnly = false) {
    return page.evaluate((nodesOnly) => {
        const el = document.querySelector("graphty-element");
        // Nodes only: any point outside every node's drawn disk, however close (a zoomed-in layout leaves little else).
        const { free, rect: r } = globalThis.__lat.cover(nodesOnly ? { pad: 0 } : { edges: true });
        let picks = 0;
        for (const p of nodesOnly ? free(1, 30) : free(6, 40)) {
            if (++picks > 40) break;
            if (el.elementAt(p) !== null || el.groupOutlineAt?.(p)) continue;
            const top = document.elementFromPoint(r.left + p.x, r.top + p.y);
            if (top === el || el.contains(top)) return { x: r.left + p.x, y: r.top + p.y };
        }
        return null;
    }, nodesOnly);
}

/** Whether the element still picks nothing (no node, edge or group outline) at page point `p`. */
function stillClear(page, p) {
    return page.evaluate((p) => {
        const el = document.querySelector("graphty-element");
        const r = el.getBoundingClientRect();
        const at = { x: p.x - r.left, y: p.y - r.top };
        return el.elementAt(at) === null && !el.groupOutlineAt?.(at);
    }, p);
}

/**
 * Off a moving layout, with no empty point for this camera: looked for again, then the camera wheels out on the canvas
 * middle, untimed, until the drawing leaves some canvas empty (up to 40 ticks; #11711). The camera before the first
 * tick is kept in `ctx.wheeledFrom`, for a set-up click to put back (see clickEmptyUntimed).
 */
async function emptyOrWheelOut(page, ctx) {
    ctx.wheeledFrom = null;
    const { point, ticks } = await emptyOrZoomOut(
        () => emptyPoint(page),
        async () => {
            ctx.wheeledFrom ??= await page.evaluate(() => document.querySelector("graphty-element").getCameraState());
            await page.mouse.move(ctx.center.x, ctx.center.y);
            await page.mouse.wheel(0, 480);
            await frames(page, 3);
            await camStill(page);
            ctx.dirty = true;
        },
        40,
    );
    if (ticks) console.log(`wheeled out ${ticks} times for empty canvas`);
    return point;
}

/**
 * Off a moving layout: the case's empty point, with the pointer moved there, or null. A point found before a glide, a
 * camera move or a dragged node's layout restart can be under a node or an edge by now, and a press there selects it
 * (issue #11756): it is picked again, and looked for anew (wheeling out if need be) when it is not clear.
 */
async function stillPoint(page, ctx) {
    if (ctx.empty && !(await stillClear(page, ctx.empty))) {
        console.log("the empty point found earlier is under a node or edge now: looked for again");
        ctx.empty = null;
    }
    ctx.empty ??= await emptyOrWheelOut(page, ctx);
    if (ctx.empty) await page.mouse.move(ctx.empty.x, ctx.empty.y);
    return ctx.empty;
}

/**
 * A point to press on empty canvas now, with the pointer moved there and no node hovered under it, or null. Off a
 * moving layout that is the case's empty point (searched for again, and the camera wheeled out, when it has none).
 * While a layout runs, the point is found again (the nodes have moved since the case's targets were found), and
 * zoomed in on 10k or 100k nodes none may be clear of nodes and edges: the camera then wheels out on the canvas middle, untimed, two ticks at a time, until one is clear (up to 80 times: a
 * force layout started from scattered nodes spreads past the framed graph, and 100k nodes took about 52); `ctx.zoomedIn` keeps the camera the next case puts back. A node can still slide under
 * the point after the check; the caller tells that press from a slow one by its result.
 */
async function clearPoint(page, ctx) {
    if (!ctx.moving) return stillPoint(page, ctx);
    for (let i = 0; i <= 80; i++) {
        const p = (await emptyPoint(page)) ?? (await emptyPoint(page, true));
        if (p) {
            await page.mouse.move(p.x, p.y);
            // A few frames for the element's pick of the new point (the batched path reads it back from the GPU).
            await frames(page, 3);
            if (!(await until(page, "el.session.selection.hovered === null", {}, 1))) continue;
            // For the run's log: a case that had to wheel out says how far.
            if (i) console.log(`wheeled out ${i} times for empty canvas`);
            return p;
        }
        if (i === 80) break;
        // The camera the running cases zoomed in to, put back before the next case.
        ctx.zoomedIn ??= await page.evaluate(() => document.querySelector("graphty-element").getCameraState());
        await page.mouse.move(ctx.center.x, ctx.center.y);
        await page.mouse.wheel(0, 480);
        await frames(page, 3);
        ctx.dirty = true;
    }
    return null;
}

/**
 * Up to `k` edges, each with a point the element picks as that edge, clear of nodes and of the app's UI. Every edge
 * between drawn nodes is searched along its length (and to either side, since a curved edge bows away from its
 * chord) for the points farthest from any drawn node; the clearest are confirmed by a pick, up to 60 picks. A dense
 * drawing has no edge middle clear of nodes, but most have some stretch of an edge that is.
 */
async function edgeTargets(page, k = 2) {
    const r = await page.evaluate((k) => {
        const el = document.querySelector("graphty-element");
        const { cands, rect: r } = globalThis.__lat.edgePoints();
        const out = [];
        const missed = [];
        const apart = (p) => out.every((o) => Math.hypot(o.x - r.left - p.x, o.y - r.top - p.y) >= 20);
        // The edge the element names at the point: the one a press there acts on, whichever edge was aimed at (where
        // edges cross, the one drawn on top: on the batched path a later edge over the one aimed at).
        const picked = (p) => {
            const hit = el.elementAt({ x: p.x, y: p.y });
            const top = document.elementFromPoint(r.left + p.x, r.top + p.y);
            const id = hit?.kind === "edge" && (top === el || el.contains(top)) ? String(hit.id) : null;
            if (id === null || out.some((o) => o.id === id)) missed.push(hit?.kind ?? "nothing");
            return out.some((o) => o.id === id) ? null : id;
        };
        for (const p of cands.slice(0, 60)) {
            const id = out.length < k && apart(p) ? picked(p) : null;
            if (id !== null) out.push({ id, x: r.left + p.x, y: r.top + p.y });
        }
        const picks = missed.length + out.length;
        // Why a search came up short, for the run's log: how many edges had a clear stretch, and what the picks hit.
        const rest = cands.slice(0, 200).map((p) => ({ x: r.left + p.x, y: r.top + p.y }));
        return { out, rest, why: { found: out.length, clear: cands.length, picks, missed } };
    }, k);
    const out = await hoverEdges(page, r.out, r.rest, k);
    if (out.length < k) console.log("edge search came up short", JSON.stringify(r.why));
    return out;
}

/**
 * Runs `act` with the edges an edge case aims at and a point clear of nodes and edges to start from. At 50,000 nodes
 * or more the framed view has no stretch of an edge clear of nodes (issue #11312): the camera then wheels in on the
 * canvas middle, untimed, until two are (up to 40 ticks), and goes back to where it was after `act`. Zoomed in that
 * far, edges can cover every point of the canvas: with no empty point, `empty` is the second edge found, so the
 * pointer starts on another edge (never on the one timed). Searched again each repetition: a camera put back with
 * setCameraState can draw an edge a pixel or more from where it was found, and the press then misses it.
 */
async function onEdges(page, ctx, act) {
    if (ctx.edges.length || ctx.cold) return act({ edges: ctx.edges, empty: ctx.empty });
    const camera = (c) =>
        page.evaluate((c) => document.querySelector("graphty-element").setCameraState(c), c).then(() => camStill(page));
    const cam0 = await page.evaluate(() => document.querySelector("graphty-element").getCameraState());
    try {
        const { found, ticks } = await zoomUntilFound(
            // Two edges, so the hover can start on the second when edges cover every point.
            async () => {
                const found = await edgeTargets(page, 2);
                return found.length >= 2 ? found : [];
            },
            async () => {
                await page.mouse.move(ctx.center.x, ctx.center.y);
                await page.mouse.wheel(0, -240);
                await frames(page, 3);
                await camStill(page);
            },
            40,
        );
        if (!found.length) return await act({ edges: [], empty: null });
        console.log(`wheeled in ${ticks} times for an edge clear of nodes`);
        const empty = (await emptyPoint(page)) ?? (await emptyPoint(page, true)) ?? found[1] ?? null;
        // The edge timed is the first: the second, if it is the starting point, is never the one aimed at.
        return await act({ edges: empty === found[1] ? found.slice(0, 1) : found, empty });
    } finally {
        await camera(cam0);
    }
}

/**
 * Adds to `out` up to `k` edges found by hovering the clearest edge points `rest` (up to 8 tries).
 * A pick may not name an edge the pointer does hover (on the batched path a pick before the edge ID target has read
 * the point walks only built edges): these points are tried as a reader finds an edge, by moving the pointer there
 * and taking the edge the element says it hovers.
 */
async function hoverEdges(page, out, rest, k) {
    // Two targets a few px apart would be the same place to a press: each new one at least 20 px from the others.
    const apart = (p) => out.every((o) => Math.hypot(o.x - p.x, o.y - p.y) >= 20);
    let tries = 0;
    for (const p of rest) {
        if (out.length >= k || tries >= 8) break;
        if (!apart(p)) continue;
        tries++;
        await page.evaluate(() => {
            globalThis.__edgeHover = null;
            document
                .querySelector("graphty-element")
                .addEventListener("graphty-edge-hover", (e) => (globalThis.__edgeHover ??= e.detail?.edgeId), {
                    once: true,
                });
        });
        await page.mouse.move(p.x, p.y);
        // The element names a hovered edge once its edge ID read answers for the point: a frame or several.
        await until(page, "globalThis.__edgeHover !== null", {}, 60);
        const id = await page.evaluate(() => globalThis.__edgeHover);
        if (id !== null && id !== undefined && !out.some((o) => o.id === String(id)))
            out.push({ id: String(id), ...p });
    }
    return out;
}

// ------------------------------------------------------------------ the interactions

/**
 * Moves a node target to where the node is drawn now. While a layout still runs (the graphty app's force layout on a
 * 50,000-node file runs on for minutes after the file opens) a node drifts about a pixel a second, and a node drawn
 * a fraction of a pixel across is gone from a place read seconds before (issue #10553).
 * @param {import("playwright").Page} page - The page.
 * @param {{x: number, y: number, id: string}} t - The node, updated in place.
 */
async function retarget(page, t) {
    const now = await page.evaluate((id) => {
        const el = document.querySelector("graphty-element");
        const p = el.nodeScreenPosition(id);
        const r = el.getBoundingClientRect();
        return p?.visible ? { x: r.left + p.x, y: r.top + p.y } : null;
    }, t.id);
    if (now) Object.assign(t, now);
}

/**
 * Moves onto a point, untimed, until the element says the pointer is over `id`.
 * @param {import("playwright").Page} page - The page.
 * @param {{x: number, y: number, id: string}} t - The node.
 */
// The untimed set-up steps throw when they did not reach their state, so a case whose set-up failed (a click the
// element dropped on a slow frame) reads as a set-up error, not as a slow or timed-out input.
async function hoverUntimed(page, t) {
    await retarget(page, t);
    await page.mouse.move(t.x, t.y);
    const cond = t.crowded ? "el.session.selection.hovered !== null" : "String(el.session.selection.hovered) === p.id";
    if (!(await until(page, cond, { id: t.id }, 600)))
        throw new Error(`set-up: the pointer on node ${t.id} did not hover it`);
    // A crowded cold target becomes the node the element reports under the pointer, as a reader's click would.
    if (t.crowded)
        t.id = String(await page.evaluate(() => document.querySelector("graphty-element").session.selection.hovered));
}

async function clickEmptyUntimed(page, ctx) {
    // A cold page starts with nothing selected; a click on the canvas would warm the picking a cold input times.
    if (ctx.cold) return;
    // Never mid-glide (the app's Focus selected): a press while the camera moves is not where it was aimed.
    await camStill(page);
    // While a layout runs, the point found for the case may be under a node by now: a fresh clear point each try.
    for (let i = 0; i < (ctx.moving ? 3 : 1); i++) {
        const p = await clearPoint(page, ctx);
        if (!p) throw new Error("set-up: no point of the canvas is clear of nodes and edges");
        await frames(page, 2);
        await page.mouse.down();
        await page.mouse.up();
        if (await until(page, "el.session.selection.nodes.length === 0 && el.session.selection.edges.length === 0")) {
            await unwheel(page, ctx);
            return;
        }
    }
    // What the press left selected, for the run's log: an element that drops the press, or a point that was not clear.
    const left = await page.evaluate(() => {
        const { nodes, edges } = document.querySelector("graphty-element").session.selection;
        return `${nodes.length} nodes, ${edges.length} edges selected`;
    });
    throw new Error(`set-up: a click on empty canvas did not clear the selection (${left})`);
}

/**
 * After a set-up click that had to wheel out for empty canvas: the camera goes back to where the case found its
 * targets, so the timed input runs at the camera it would have had (the empty point, found zoomed out, is dropped).
 */
async function unwheel(page, ctx) {
    if (ctx.moving || !ctx.wheeledFrom) return;
    await page.evaluate((c) => document.querySelector("graphty-element").setCameraState(c), ctx.wheeledFrom);
    await camStill(page);
    ctx.wheeledFrom = null;
    ctx.empty = null;
}

async function selectUntimed(page, t) {
    await camStill(page);
    await hoverUntimed(page, t);
    await page.mouse.down();
    await page.mouse.up();
    if (!(await until(page, SEL_IS, { id: t.id })))
        throw new Error(`set-up: a click on node ${t.id} did not select it`);
}

const clickHere = async (page) => {
    await page.mouse.down();
    await page.mouse.up();
};
// A press held as long as a reader's (100 ms): a press and release a millisecond apart, with no frame between them,
// is lost to an animation that reads the pointer once a frame.
const pressHere = async (page, ms = 100) => {
    await page.mouse.down();
    await new Promise((r) => setTimeout(r, ms));
    await page.mouse.up();
};

/**
 * A drag measured move by move: each move is timed from its pointermove to the frame after the pixels at `pix`
 * changed, with the camera (or `cond`) as the state. The camera is let come to rest before each move, untimed, so
 * inertia from the last move is not counted.
 */
async function measuredDrag(
    page,
    from,
    dx,
    dy,
    moves,
    { button = "left", cond = CAM_MOVED, params, pix = "all" } = {},
) {
    const out = [];
    await page.mouse.move(from.x, from.y);
    await frames(page, 2);
    await page.mouse.down({ button });
    let x = from.x,
        y = from.y;
    for (let i = 0; i < moves; i++) {
        await camStill(page);
        x += dx;
        y += dy;
        const p = typeof params === "function" ? await params(x, y) : params;
        const px = typeof pix === "function" ? pix(x, y) : pix;
        const r = await timed(page, { type: "pointermove", cond, params: p, pix: px }, () => page.mouse.move(x, y));
        out.push(r);
        if (r.timeout) break; // the drag does nothing here (a menu took the button); one cap is enough
    }
    await page.mouse.up({ button });
    await camStill(page);
    return out;
}

/**
 * A camera drag from empty canvas: `drag(from)` runs it. While a layout runs a node can slide under the point between
 * finding it and the press; that press drags the node, not the camera, and is a `missed` sample, never a timeout.
 */
async function cameraDrag(page, ctx, drag) {
    const from = await dragFrom(page, ctx);
    await page.evaluate(() => {
        globalThis.__grab = { node: false, stop: new AbortController() };
        document
            .querySelector("graphty-element")
            .addEventListener("graphty-node-drag-start", () => (globalThis.__grab.node = true), {
                signal: globalThis.__grab.stop.signal,
            });
    });
    const out = await drag(from);
    const grabbed = await page.evaluate(() => {
        globalThis.__grab.stop.abort();
        return globalThis.__grab.node;
    });
    return grabbed ? { missed: true } : out;
}

/** Where a camera drag starts: empty canvas now (a press on a node would drag the node, not the camera). */
async function dragFrom(page, ctx) {
    const p = await clearPoint(page, ctx);
    if (!p) throw new Error("set-up: no point of the canvas is clear of nodes and edges");
    return p;
}

/**
 * A burst of inputs at `hz`: `send(i)` sends input i of `count` through the page's CDP session (`ctx.cdp`) without
 * waiting for the page to handle it, so a slow page cannot slow the sender (Playwright's mouse waits for each). The
 * in-page recorder reports the lag from the last input to the frame showing it, the rate the page received, and
 * the frames dropped during the burst.
 */
async function burst(page, { type, track, params, hz, count, send, before, after, pix = true }) {
    await page.evaluate(() => globalThis.__lat.measurePeriod());
    if (before) await before();
    await page.evaluate((a) => (globalThis.__burst = globalThis.__lat.burst(a)), { type, track, params, pix });
    const period = 1000 / hz;
    const t0 = performance.now();
    const sent = [];
    for (let i = 0; i < count - 1; i++) {
        sent.push(send(i));
        const wait = t0 + (i + 1) * period - performance.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    }
    const sentHz = +(((count - 2) * 1000) / (performance.now() - t0 - period)).toFixed(1);
    // Each input is answered once the page has handled it: then the pixels before the last input are read, the
    // last is sent, and counting stops before the burst's own release.
    await Promise.all(sent);
    await page.evaluate(() => globalThis.__burst.tail());
    await send(count - 1);
    await page.evaluate(() => globalThis.__burst.close());
    if (after) await after();
    const r = await page.evaluate(() => globalThis.__burst.end());
    return { ...r, hz, sentHz };
}

// Raw mouse input for bursts: a move (with `button` held, or none) or a wheel tick, as Playwright's mouse sends it.
const BUTTONS = { none: 0, left: 1, right: 2 };
const rawMove = (cdp, x, y, button = "none") =>
    cdp.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x,
        y,
        button,
        buttons: BUTTONS[button],
        // As Playwright sends a move with a button held: a pressed pointer has pressure.
        force: button === "none" ? 0 : 0.5,
    });
const rawWheel = (cdp, x, y, deltaY, modifiers = 0) =>
    cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY, modifiers });
/**
 * Lets go of a button held through a burst, where the burst left the pointer (Playwright's mouse thinks it is
 * still where it pressed).
 */
const releaseAt = async (page, x, y, button = "left") => {
    await page.mouse.move(x, y);
    await page.mouse.up({ button });
};

const NODE_AT = (id) =>
    `(() => { const a = el.nodeScreenPosition(${JSON.stringify(id)}); return a ? [Math.round(a.x), Math.round(a.y)] : null; })()`;

function bursts(hzs) {
    const out = [];
    for (const hz of hzs) {
        out.push(
            {
                id: `burst-drag-node-${hz}hz`,
                name: `Drag a node, ${hz} pointer moves a second (lag after the last move; dropped frames)`,
                // It moves a node and restarts the force layout: the cases after it wait for the graph to hold
                // still and find their targets again.
                moves: 30,
                async run(page, ctx, rep) {
                    const t = (await nodeTargets(page, 1, 1500 + rep))[0];
                    if (!t) return { skip: "no node to drag" };
                    const dir = t.x < 600 ? 1 : -1;
                    const xAt = (i) => t.x + dir * (6 + 4 * (i + 1));
                    await page.mouse.move(t.x, t.y);
                    await frames(page, 2);
                    await page.mouse.down();
                    await page.mouse.move(t.x + 6 * dir, t.y);
                    await frames(page, 3);
                    const r = await burst(page, {
                        type: "pointermove",
                        track: NODE_AT(t.id),
                        hz,
                        count: 30,
                        send: (i) => rawMove(ctx.cdp, xAt(i), t.y + (i % 2), "left"),
                    });
                    await releaseAt(page, xAt(29), t.y + 1);
                    await camStill(page);
                    return r;
                },
            },
            {
                id: `burst-orbit-${hz}hz`,
                name: `Orbit (3D) or pan (2D) by left-drag, ${hz} moves a second`,
                async run(page, ctx, rep) {
                    const s = emptyAt(ctx);
                    const dir = inCanvas(ctx, s, "x", 4, 30, rep);
                    const at = (i) => [s.x + dir * 4 * (i + 1), s.y + (i % 3)];
                    return burst(page, {
                        type: "pointermove",
                        track: CAM,
                        hz,
                        count: 30,
                        before: async () => {
                            await page.mouse.move(s.x, s.y);
                            await camStill(page);
                            await page.mouse.down();
                        },
                        send: (i) => rawMove(ctx.cdp, ...at(i), "left"),
                        after: () => releaseAt(page, ...at(29)),
                    });
                },
            },
            {
                id: `burst-pan-${hz}hz`,
                name: `Pan (right-drag in 3D, left-drag in 2D), ${hz} moves a second`,
                async run(page, ctx, rep) {
                    const s = emptyAt(ctx);
                    const button = ctx.dim === "3d" ? "right" : "left";
                    const dir = inCanvas(ctx, s, "y", 4, 30, rep);
                    const at = (i) => [s.x + (i % 3), s.y + dir * 4 * (i + 1)];
                    const r = await burst(page, {
                        type: "pointermove",
                        track: CAM,
                        hz,
                        count: 30,
                        before: async () => {
                            await page.mouse.move(s.x, s.y);
                            await camStill(page);
                            await page.mouse.down({ button });
                        },
                        send: (i) => rawMove(ctx.cdp, ...at(i), button),
                        after: () => releaseAt(page, ...at(29), button),
                    });
                    // On Linux the contextmenu event comes with the right button's press, so an app that opens a
                    // canvas menu on it puts the menu under the dragging pointer, and the drag moves the menu, not
                    // the camera: that is what happened, not a slow pan.
                    if (r.timeout && (await page.evaluate(MENU_SHOWN))) {
                        await page.keyboard.press("Escape");
                        throw new Error("the canvas menu opened on the right press and took the pan drag");
                    }
                    return r;
                },
            },
            {
                id: `burst-wheel-${hz}hz`,
                name: `Mouse wheel, ${hz} ticks a second`,
                async run(page, ctx, rep) {
                    // The 60 and 120 Hz bursts go opposite ways, so zooming never runs into its limit.
                    const dir = (rep + (hz === 120 ? 1 : 0)) % 2 ? 1 : -1;
                    return burst(page, {
                        type: "wheel",
                        track: CAM,
                        hz,
                        count: 20,
                        before: async () => {
                            await page.mouse.move(ctx.center.x, ctx.center.y);
                            await camStill(page);
                        },
                        send: () => rawWheel(ctx.cdp, ctx.center.x, ctx.center.y, dir * 40),
                    });
                },
            },
            {
                id: `burst-hover-sweep-${hz}hz`,
                name: `Sweep the pointer across the drawing onto a node, ${hz} moves a second (hovered node)`,
                async run(page, ctx, rep) {
                    const t0 = nodeAt(ctx, rep % 2);
                    const from = { x: t0.x - 300 * (t0.x > ctx.center.x ? 1 : -1), y: t0.y - 60 };
                    // Where the node is drawn when the burst starts, not where it was when the page was read.
                    let t = t0;
                    const r = await burst(page, {
                        type: "pointermove",
                        track: "String(el.session.selection.hovered)",
                        hz,
                        count: 30,
                        before: async () => {
                            await page.mouse.move(from.x, from.y);
                            await frames(page, 3);
                            t = await whereIs(page, t0.id);
                        },
                        // 29 moves to a point 60 px short of the node, then the last one onto it: the hovered node
                        // changes after the last input, which is what the burst times.
                        send: (i) => {
                            const dx = t.x - from.x,
                                dy = t.y - from.y;
                            const len = Math.hypot(dx, dy);
                            const f = i < 29 ? ((i + 1) / 29) * ((len - 60) / len) : 1;
                            return rawMove(ctx.cdp, from.x + dx * f, from.y + dy * f);
                        },
                        after: () => page.mouse.move(t.x, t.y),
                    });
                    if (r.timeout) {
                        const now = await whereIs(page, t0.id);
                        if (Math.hypot(now.x - t.x, now.y - t.y) > 2)
                            throw new Error(`target moved away: node ${t0.id} moved during the sweep`);
                    }
                    return r;
                },
            },
            {
                id: `burst-trackpad-scroll-${hz}hz`,
                name: `Trackpad two-finger scroll: small wheel deltas, ${hz} a second`,
                async run(page, ctx, rep) {
                    const dir = (rep + (hz === 120 ? 1 : 0)) % 2 ? 1 : -1;
                    return burst(page, {
                        type: "wheel",
                        track: CAM,
                        hz,
                        count: 30,
                        before: async () => {
                            await page.mouse.move(ctx.center.x, ctx.center.y);
                            await camStill(page);
                        },
                        send: (i) => rawWheel(ctx.cdp, ctx.center.x, ctx.center.y, dir * (2 + (i % 3))),
                    });
                },
            },
            {
                id: `burst-pinch-wheel-${hz}hz`,
                name: `Trackpad pinch (Ctrl+wheel), ${hz} events a second`,
                async run(page, ctx, rep) {
                    // The 60 and 120 Hz bursts go opposite ways, so zooming never runs into its limit.
                    const dir = (rep + (hz === 120 ? 1 : 0)) % 2 ? 1 : -1;
                    return burst(page, {
                        type: "wheel",
                        track: CAM,
                        hz,
                        count: 20,
                        before: async () => {
                            await page.mouse.move(ctx.center.x, ctx.center.y);
                            await camStill(page);
                        },
                        // Ctrl as the wheel event's own modifier, as a trackpad pinch arrives.
                        send: () => rawWheel(ctx.cdp, ctx.center.x, ctx.center.y, dir * 6, 2),
                    });
                },
            },
        );
    }
    return out;
}

const elementRect = (page) =>
    page.evaluate(() => {
        const r = document.querySelector("graphty-element").getBoundingClientRect();
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    });
// The node is drawn within `tol` px of p.x, p.y (element pixels).
const NEAR = (tol) =>
    `(() => { const a = el.nodeScreenPosition(p.id); return !!a && Math.hypot(a.x - p.x, a.y - p.y) <= ${tol}; })()`;
// Settled: the camera state is the same as on the frame before (s keeps the last one, with `camTrack` from the frames
// before the input), read on two distinct frames (rAF timestamps), never twice in one.
const CAM_HELD =
    "(() => { const c = JSON.stringify(el.getCameraState()); const held = c === s.lastCam && s.frameT !== s.lastCamT; s.lastCam = c; s.lastCamT = s.frameT; return held; })()";
// The camera's step this frame (the change from the frame before) differs from its step on the last frame before the
// input: the first frame that answers a release, before any coast ends. Needs `camTrack`.
const CAM_STEP_CHANGED = `(() => {
    const v = (c) => (c ?? '').match(/-?[0-9]+([.][0-9]+)?(e-?[0-9]+)?/g)?.map(Number) ?? [];
    if (s.heldStep === undefined) { const a = v(s.camPrev), b = v(s.lastCam); s.heldStep = b.map((x, i) => x - (a[i] ?? x)); }
    if (s.frameT === s.lastCamT) return false;
    const c = JSON.stringify(el.getCameraState());
    const prev = v(s.lastCam), now = v(c);
    s.lastCam = c; s.lastCamT = s.frameT;
    const step = now.map((x, i) => x - (prev[i] ?? x));
    const d = Math.hypot(...step.map((x, i) => x - (s.heldStep[i] ?? 0)));
    return d > 0.05 * Math.hypot(...s.heldStep) + 1e-9;
})()`;

/** A node drag measured move by move, to the frame whose pixels under the pointer show the node. */
async function dragNode(page, t, moves) {
    const rect = await elementRect(page);
    const dir = t.x < rect.left + rect.width / 2 ? 1 : -1;
    const r = await measuredDrag(page, t, 10 * dir, 0, moves, {
        cond: NEAR(2),
        params: (x, y) => ({ id: t.id, x: x - rect.left, y: y - rect.top }),
        pix: (x, y) => ({ x, y, w: 30, h: 30 }),
    });
    return afterFirst(r);
}

/** The highest-degree node of `k` pickable ones (degree counted over the element's edges). */
async function hubTarget(page, k = 40) {
    const ts = await nodeTargets(page, k, 77);
    if (!ts.length) return null;
    const deg = await page.evaluate(
        (ids) => {
            const want = new Set(ids);
            const d = Object.fromEntries(ids.map((i) => [i, 0]));
            for (const e of document.querySelector("graphty-element").session.data.edges()) {
                if (want.has(String(e.source))) d[String(e.source)]++;
                if (want.has(String(e.target))) d[String(e.target)]++;
            }
            return d;
        },
        ts.map((t) => t.id),
    );
    return ts.reduce((a, b) => (deg[b.id] > deg[a.id] ? b : a));
}

/** Sets graphty-element's behavior option `key` (a public property), merged into what is there. */
const setBehavior = (page, key, value) =>
    page.evaluate(
        ([k, v]) => {
            const el = document.querySelector("graphty-element");
            el.layoutBehavior = { ...el.layoutBehavior, [k]: { ...el.layoutBehavior?.[k], ...v } };
        },
        [key, value],
    );

// Pen input: CDP mouse events with pointerType "pen" (Playwright has no pen).
const pen = (cdp, type, p, buttons = 0) =>
    cdp.send("Input.dispatchMouseEvent", {
        type,
        x: p.x,
        y: p.y,
        button: type === "mouseMoved" && !buttons ? "none" : "left",
        buttons,
        clickCount: type === "mouseMoved" ? 0 : 1,
        pointerType: "pen",
    });

// A held key's auto-repeat, which Playwright cannot send: CDP key events with autoRepeat.
const KEYS = { ArrowLeft: 37, ArrowRight: 39 };
const cdpKey = (cdp, type, key, autoRepeat = false) =>
    cdp.send("Input.dispatchKeyEvent", {
        type,
        key,
        code: key,
        windowsVirtualKeyCode: KEYS[key],
        nativeVirtualKeyCode: KEYS[key],
        autoRepeat,
    });

const ELEMENT = [
    {
        id: "hover-node",
        name: "Hover a node",
        async run(page, ctx, rep) {
            const t = nodeAt(ctx, rep % 2);
            await page.mouse.move(emptyAt(ctx).x, emptyAt(ctx).y);
            await until(page, "el.session.selection.hovered === null");
            await frames(page, 2);
            await retarget(page, t);
            return timed(
                page,
                {
                    type: "pointermove",
                    // A crowded cold target (issue #11923) counts whichever node the element's pick finds there.
                    cond: "p.crowded ? el.session.selection.hovered !== null : String(el.session.selection.hovered) === p.id",
                    params: { id: t.id, crowded: !!t.crowded },
                    event: "graphty-node-hover",
                    pix: at(t, 40, 40),
                },
                () => page.mouse.move(t.x, t.y),
            );
        },
    },
    {
        id: "pointer-leaves-node",
        name: "Move the pointer off a node",
        async run(page, ctx, rep) {
            const t = nodeAt(ctx, rep % 2);
            await hoverUntimed(page, t);
            await frames(page, 3);
            return timed(
                page,
                {
                    type: "pointermove",
                    cond: "el.session.selection.hovered === null",
                    pix: at(t, 40, 40),
                    moving: ctx.hoverRgb && { id: t.id, rgb: ctx.hoverRgb, absent: true },
                },
                () => page.mouse.move(emptyAt(ctx).x, emptyAt(ctx).y),
            );
        },
    },
    {
        id: "hover-edge",
        name: "Hover an edge",
        run: (page, ctx, rep) =>
            onEdges(page, ctx, async ({ edges, empty }) => {
                const e = edges[rep % edges.length];
                if (!e || !empty) return { skip: "no point of an edge clear of nodes" };
                await page.mouse.move(empty.x, empty.y);
                await frames(page, 3);
                return timed(
                    page,
                    {
                        type: "pointermove",
                        cond: "s.tEvent !== null && String(s.detail?.edgeId) === p.id",
                        params: { id: e.id },
                        event: "graphty-edge-hover",
                        pix: at(e, 30, 30),
                    },
                    () => page.mouse.move(e.x, e.y),
                );
            }),
    },
    {
        id: "click-select-node",
        name: "Click a node to select it",
        async run(page, ctx, rep) {
            const t = nodeAt(ctx, rep % 2);
            await clickEmptyUntimed(page, ctx);
            await hoverUntimed(page, t);
            await frames(page, 3);
            return timed(page, { type: "pointerdown", cond: SEL_IS, params: { id: t.id }, pix: at(t, 40, 40) }, () =>
                clickHere(page),
            );
        },
    },
    {
        id: "shift-click-add-node",
        name: "Shift-click a second node to add it",
        async run(page, ctx) {
            const [a, b] = nodePair(ctx);
            await clickEmptyUntimed(page, ctx);
            await selectUntimed(page, a);
            await page.keyboard.down("Shift");
            await hoverUntimed(page, b);
            await frames(page, 3);
            const r = await timed(
                page,
                {
                    type: "pointerdown",
                    cond: "el.session.selection.has(p.a) && el.session.selection.has(p.b)",
                    params: { a: a.id, b: b.id },
                    pix: at(b, 40, 40),
                },
                () => clickHere(page),
            );
            await page.keyboard.up("Shift");
            return r;
        },
    },
    {
        id: "ctrl-click-toggle-node",
        name: "Ctrl-click a selected node to take it out",
        async run(page, ctx) {
            const [a, b0] = nodePair(ctx);
            await clickEmptyUntimed(page, ctx);
            await selectUntimed(page, a);
            // In the app a selection starts the Focus selected glide: find the second node where it is drawn now.
            await camStill(page);
            let b = await whereIs(page, b0.id);
            await page.keyboard.down("Shift");
            await hoverUntimed(page, b);
            await clickHere(page);
            await page.keyboard.up("Shift");
            await until(page, "el.session.selection.has(p.b)", { b: b.id });
            await camStill(page);
            b = await whereIs(page, b0.id);
            await hoverUntimed(page, b);
            await frames(page, 3);
            await page.keyboard.down("Control");
            const r = await timed(
                page,
                {
                    type: "pointerdown",
                    cond: "el.session.selection.has(p.a) && !el.session.selection.has(p.b)",
                    params: { a: a.id, b: b.id },
                    pix: at(b, 40, 40),
                },
                () => clickHere(page),
            );
            await page.keyboard.up("Control");
            return r;
        },
    },
    {
        id: "click-select-edge",
        name: "Click an edge to select it",
        async run(page, ctx, rep) {
            // The selection is cleared in the framed view, before the case may zoom in for an edge.
            await clickEmptyUntimed(page, ctx);
            return onEdges(page, ctx, async ({ edges }) => {
                const e = edges[rep % edges.length];
                if (!e) return { skip: "no point of an edge clear of nodes" };
                await page.mouse.move(e.x, e.y);
                await frames(page, 3);
                return timed(
                    page,
                    {
                        type: "pointerdown",
                        cond: "el.session.selection.edges.map(String).includes(p.id)",
                        params: e,
                        pix: at(e, 30, 30),
                        // A selected edge no frame shows is a visibility failure, not a latency.
                        mustDraw: true,
                    },
                    () => clickHere(page),
                );
            });
        },
    },
    {
        id: "click-empty-deselect",
        name: "Click empty canvas to clear the selection",
        async run(page, ctx, rep) {
            const t0 = nodeAt(ctx, rep % 2);
            await selectUntimed(page, t0);
            // The app glides to the selected node: find the node and an empty point where they are drawn now.
            await camStill(page);
            const t = await whereIs(page, t0.id);
            const empty = (await emptyPoint(page)) ?? emptyAt(ctx);
            await page.mouse.move(empty.x, empty.y);
            await frames(page, 3);
            return timed(
                page,
                {
                    type: "pointerdown",
                    cond: "el.session.selection.nodes.length === 0",
                    pix: at(t, 40, 40),
                    moving: ctx.selRgb && { id: t.id, rgb: ctx.selRgb, absent: true, w: 50, h: 50 },
                },
                () => clickHere(page),
            );
        },
    },
    {
        id: "right-click-node",
        name: "Right-click an unselected node (selects it)",
        async run(page, ctx, rep) {
            const t = nodeAt(ctx, rep % 2);
            await clickEmptyUntimed(page, ctx);
            await hoverUntimed(page, t);
            await frames(page, 3);
            return timed(
                page,
                { type: "pointerdown", cond: SEL_IS, params: { id: t.id }, pix: at(t, 40, 40) },
                async () => {
                    await page.mouse.down({ button: "right" });
                    await page.mouse.up({ button: "right" });
                },
            );
        },
    },
    {
        id: "drag-node",
        name: "Drag a node (per pointer move)",
        moves: 10,
        async run(page, ctx, rep) {
            const t = (await nodeTargets(page, 1, 500 + rep))[0];
            if (!t) return { skip: "no node to drag" };
            return dragNode(page, t, this.moves);
        },
    },
    {
        // The per-move drag cases drop their first move (it only crosses the threshold); this is that move on its
        // own: from the move that turns a press into a drag to the first frame drawing the node at its new place.
        id: "drag-node-start",
        name: "Press a node and move past the drag threshold (the node first drawn moved)",
        moves: 1,
        async run(page, ctx, rep) {
            const t = (await nodeTargets(page, 1, 600 + rep))[0];
            if (!t) return { skip: "no node to drag" };
            const rect = await elementRect(page);
            const dir = t.x < rect.left + rect.width / 2 ? 1 : -1;
            await camStill(page);
            await page.mouse.move(t.x, t.y);
            await frames(page, 2);
            await page.mouse.down();
            await frames(page, 2);
            // 12 px: past graphty-element's 5 px between a click and a drag (CLICK_MAX_MOVEMENT_PX).
            const x = t.x + 12 * dir;
            const r = await timed(
                page,
                {
                    type: "pointermove",
                    cond: `s.tEvent !== null && (() => { const a = el.nodeScreenPosition(p.id); return !!a && Math.hypot(a.x - p.x0, a.y - p.y0) > 3; })()`,
                    params: { id: t.id, x0: t.x - rect.left, y0: t.y - rect.top },
                    event: "graphty-node-drag-start",
                    pix: { x, y: t.y, w: 30, h: 30 },
                },
                () => page.mouse.move(x, t.y),
            );
            await page.mouse.up();
            await camStill(page);
            return r;
        },
    },
    {
        id: "drop-node",
        name: "Let go of a dragged node (it is drawn pinned: the Pinned look's halo at the node)",
        event: true,
        async run(page, ctx, rep) {
            const t = (await nodeTargets(page, 1, 900 + rep))[0];
            if (!t) return { skip: "no node to drag" };
            await page.mouse.move(t.x, t.y);
            await frames(page, 2);
            await page.mouse.down();
            for (let i = 1; i <= 5; i++) {
                await page.mouse.move(t.x + 8 * i, t.y);
                await frames(page, 1);
            }
            await frames(page, 3);
            const now = await whereIs(page, t.id);
            return timed(
                page,
                {
                    type: "pointerup",
                    cond: "s.tEvent !== null",
                    event: "graphty-node-drag-end",
                    pix: at(now, 50, 50),
                },
                () => page.mouse.up(),
            );
        },
    },
    {
        id: "drag-orbit-3d",
        name: "Left-drag empty canvas to orbit (per pointer move)",
        dims: ["3d"],
        moves: 10,
        run: (page, ctx, rep) =>
            cameraDrag(page, ctx, (from) => measuredDrag(page, from, 8 * inCanvas(ctx, from, "x", 8, 10, rep), 0, 10)),
    },
    {
        id: "drag-pan",
        name: "Pan: right-drag in 3D, left-drag in 2D (per pointer move)",
        moves: 10,
        run: (page, ctx, rep) =>
            cameraDrag(page, ctx, (from) =>
                measuredDrag(page, from, 0, 8 * inCanvas(ctx, from, "y", 8, 10, rep), 10, {
                    button: ctx.dim === "3d" ? "right" : "left",
                }),
            ),
    },
    {
        id: "wheel-zoom",
        name: "One mouse-wheel tick",
        async run(page, ctx, rep) {
            await page.mouse.move(ctx.center.x, ctx.center.y);
            await camStill(page);
            return timed(page, { type: "wheel", cond: CAM_MOVED, pix: "all" }, () =>
                page.mouse.wheel(0, rep % 2 ? 120 : -120),
            );
        },
    },
    {
        id: "pinch-ctrl-wheel",
        name: "Trackpad pinch (Ctrl+wheel)",
        async run(page, ctx, rep) {
            await page.mouse.move(ctx.center.x, ctx.center.y);
            await camStill(page);
            await page.keyboard.down("Control");
            // From the wheel event's dispatch: DevTools forwards a synthetic Ctrl+wheel about 265 ms late, a delay
            // no trackpad pinch has (kept as handoffMs).
            const r = await timed(page, { type: "wheel", cond: CAM_MOVED, pix: "all", clock: "dispatch" }, () =>
                page.mouse.wheel(0, rep % 2 ? 10 : -10),
            );
            await page.keyboard.up("Control");
            return r;
        },
    },
    {
        id: "key-camera-turn-or-pan",
        name: "Arrow key on the focused canvas (3D turns, 2D pans)",
        async run(page, ctx, rep) {
            await clickEmptyUntimed(page, ctx);
            await camStill(page);
            const key = rep % 2 ? "ArrowRight" : "ArrowLeft";
            const r = await timed(page, { type: "keydown", cond: CAM_MOVED, pix: "all" }, () =>
                page.keyboard.down(key),
            );
            await page.keyboard.up(key);
            await camStill(page);
            return r;
        },
    },
    {
        id: "key-camera-zoom",
        name: "Zoom key on the focused canvas (W / S in 3D, = / - in 2D)",
        async run(page, ctx, rep) {
            await clickEmptyUntimed(page, ctx);
            await camStill(page);
            const key = { "3d": ["w", "s"], "2d": ["=", "-"] }[ctx.dim][rep % 2];
            const r = await timed(page, { type: "keydown", cond: CAM_MOVED, pix: "all" }, () =>
                page.keyboard.down(key),
            );
            await page.keyboard.up(key);
            await camStill(page);
            return r;
        },
    },
    {
        id: "region-select",
        name: "Shift-drag a rectangle, release to select (element option)",
        async run(page, ctx) {
            await page.evaluate(() => {
                const el = document.querySelector("graphty-element");
                el.layoutBehavior = { ...el.layoutBehavior, selection: { region: "rectangle" } };
            });
            await clickEmptyUntimed(page, ctx);
            const to = ctx.center;
            await page.keyboard.down("Shift");
            await page.mouse.move(emptyAt(ctx).x, emptyAt(ctx).y);
            await page.mouse.down();
            for (let i = 1; i <= 8; i++) {
                await page.mouse.move(
                    emptyAt(ctx).x + ((to.x - emptyAt(ctx).x) * i) / 8,
                    emptyAt(ctx).y + ((to.y - emptyAt(ctx).y) * i) / 8,
                );
                await frames(page, 1);
            }
            await frames(page, 3);
            const r = await timed(
                page,
                { type: "pointerup", cond: "el.session.selection.nodes.length > 0", pix: "all" },
                () => page.mouse.up(),
            );
            await page.keyboard.up("Shift");
            await clickEmptyUntimed(page, ctx);
            return r;
        },
    },
    {
        id: "minimap-click",
        name: "Click in the minimap (element option)",
        async run(page, ctx, rep) {
            const box = await page.evaluate(async () => {
                const el = document.querySelector("graphty-element");
                el.minimap = true;
                for (let i = 0; i < 30 && !el.shadowRoot.querySelector("[part~=minimap]"); i++)
                    await new Promise((r) => requestAnimationFrame(r));
                const m = el.shadowRoot.querySelector("[part~=minimap]");
                if (!m) return null;
                const r = m.getBoundingClientRect();
                return { x: r.left, y: r.top, w: r.width, h: r.height };
            });
            if (!box || box.w < 10) return { skip: "no minimap drawn" };
            await camStill(page);
            const f = rep % 2 ? 0.3 : 0.7;
            return timed(page, { type: "pointerdown", cond: CAM_MOVED, pix: "all" }, () =>
                page.mouse.click(box.x + f * box.w, box.y + f * box.h),
            );
        },
    },
    {
        id: "node-list-walk",
        name: "Keyboard walk of the accessible node list (ArrowDown; element option; DOM only)",
        async run(page) {
            const ok = await page.evaluate(async () => {
                const el = document.querySelector("graphty-element");
                el.accessibleNodeList = true;
                for (let i = 0; i < 60 && !el.shadowRoot.querySelector("[part~=node-list]"); i++)
                    await new Promise((r) => requestAnimationFrame(r));
                const list = el.shadowRoot.querySelector("[part~=node-list]");
                list?.focus();
                return !!list && el.shadowRoot.activeElement === list;
            });
            if (!ok) return nodeListOff(page, { skip: "the node list did not take focus" });
            const before = await page.evaluate(() =>
                document
                    .querySelector("graphty-element")
                    .shadowRoot.querySelector("[part~=node-list]")
                    .getAttribute("aria-activedescendant"),
            );
            const r = await timed(
                page,
                {
                    type: "keydown",
                    cond: "el.shadowRoot.querySelector('[part~=node-list]').getAttribute('aria-activedescendant') !== p.before",
                    params: { before },
                },
                () => page.keyboard.press("ArrowDown"),
            );
            await nodeListOff(page);
            return r;
        },
    },
    {
        id: "node-list-select",
        name: "Enter on the accessible node list selects the node (element option)",
        async run(page, ctx) {
            await clickEmptyUntimed(page, ctx);
            const ok = await page.evaluate(() => {
                const el = document.querySelector("graphty-element");
                el.accessibleNodeList = true;
                const list = el.shadowRoot.querySelector("[part~=node-list]");
                list?.focus();
                return !!list && el.shadowRoot.activeElement === list;
            });
            if (!ok) return nodeListOff(page, { skip: "the node list did not take focus" });
            // The list's cursor onto a node drawn in view (the list is in graphty-element's own order, the visible
            // nodes' page): selecting one off screen changes no pixel.
            const steps = await page.evaluate(() => {
                const el = document.querySelector("graphty-element");
                const r = el.getBoundingClientRect();
                const { records } = el.session.data.nodePage({ limit: 200, scope: "visible" });
                return records.findIndex((rec) => {
                    const p = el.nodeScreenPosition(rec.id);
                    return p?.visible && p.x > 20 && p.y > 20 && p.x < r.width - 20 && p.y < r.height - 20;
                });
            });
            if (steps < 0) return nodeListOff(page, { skip: "none of the list's first 200 nodes is drawn in view" });
            await page.keyboard.press("Home");
            for (let i = 0; i < steps; i++) await page.keyboard.press("ArrowDown");
            await frames(page, 3);
            // At a random point in the frame, as a reader's key lands, not just as one starts.
            // eslint-disable-next-line sonarjs/pseudo-random -- a moment in a frame to press at, nothing secret
            await new Promise((r) => setTimeout(r, Math.random() * 16));
            const r = await timed(
                page,
                {
                    type: "keydown",
                    cond: "el.session.selection.nodes.length === 1",
                    look: ctx.selRgb && { id: "@selected", rgb: ctx.selRgb, w: 50, h: 50 },
                    ...(ctx.selRgb ? {} : { pix: "all" }),
                },
                () => page.keyboard.press("Enter"),
            );
            await nodeListOff(page);
            await clickEmptyUntimed(page, ctx);
            return r;
        },
    },
];

// The rest of the catalog's canvas inputs (INPUT-CATALOG.md, section 2).
const ELEMENT_MORE = [
    {
        id: "hover-neighbor",
        name: "Move the pointer straight from one node onto another",
        async run(page, ctx, rep) {
            const [a, b] = nodePair(ctx, rep, true);
            await hoverUntimed(page, a);
            await frames(page, 3);
            return timed(
                page,
                {
                    type: "pointermove",
                    cond: "String(el.session.selection.hovered) === p.id",
                    params: { id: b.id },
                    pix: at(b, 40, 40),
                },
                () => page.mouse.move(b.x, b.y),
            );
        },
    },
    {
        id: "pointer-leaves-element",
        name: "Move the pointer from a node out of the element",
        async run(page, ctx, rep) {
            const t = nodeAt(ctx, rep % 2);
            if (!ctx.outside) return { skip: "no point outside the element in the viewport" };
            await hoverUntimed(page, t);
            await frames(page, 3);
            return timed(
                page,
                { type: "pointermove", cond: "el.session.selection.hovered === null", pix: at(t, 40, 40) },
                () => page.mouse.move(ctx.outside.x, ctx.outside.y),
            );
        },
    },
    {
        id: "pen-hover",
        name: "Pen hover onto a node",
        async run(page, ctx, rep, cdp) {
            const t = nodeAt(ctx, rep % 2);
            await pen(cdp, "mouseMoved", emptyAt(ctx));
            await until(page, "el.session.selection.hovered === null");
            await frames(page, 2);
            return timed(
                page,
                {
                    type: "pointermove",
                    cond: "String(el.session.selection.hovered) === p.id",
                    params: { id: t.id },
                    pix: at(t, 40, 40),
                },
                () => pen(cdp, "mouseMoved", t),
            );
        },
    },
    {
        id: "pen-tap-select",
        name: "Pen tap on a node selects it",
        async run(page, ctx, rep, cdp) {
            const t = nodeAt(ctx, rep % 2);
            await clickEmptyUntimed(page, ctx);
            await pen(cdp, "mouseMoved", t);
            await frames(page, 3);
            return timed(
                page,
                { type: "pointerdown", cond: SEL_IS, params: { id: t.id }, pix: at(t, 40, 40) },
                async () => {
                    await pen(cdp, "mousePressed", t, 1);
                    await pen(cdp, "mouseReleased", t);
                },
            );
        },
    },
    {
        id: "pen-drag-node",
        name: "Pen drag a node (per move)",
        moves: 8,
        async run(page, ctx, rep, cdp) {
            const t = (await nodeTargets(page, 1, 1700 + rep))[0];
            if (!t) return { skip: "no node to drag" };
            const rect = await elementRect(page);
            const dir = t.x < rect.left + rect.width / 2 ? 1 : -1;
            await pen(cdp, "mouseMoved", t);
            await frames(page, 2);
            await pen(cdp, "mousePressed", t, 1);
            const out = [];
            let x = t.x;
            for (let i = 0; i < this.moves; i++) {
                await camStill(page);
                x += 10 * dir;
                const p = { x, y: t.y };
                out.push(
                    await timed(
                        page,
                        {
                            type: "pointermove",
                            cond: NEAR(2),
                            params: { id: t.id, x: x - rect.left, y: t.y - rect.top },
                            pix: { x, y: t.y, w: 30, h: 30 },
                        },
                        () => pen(cdp, "mouseMoved", p, 1),
                    ),
                );
                if (out.at(-1).timeout) break;
            }
            await pen(cdp, "mouseReleased", { x, y: t.y });
            await camStill(page);
            return afterFirst(out);
        },
    },
    ...[
        ["shift-click-add-edge", "Shift", "Shift-click a second edge to add it", true],
        ["ctrl-click-toggle-edge", "Control", "Ctrl-click a selected edge to take it out", false],
    ].map(([id, key, name, adds]) => ({
        id,
        name,
        async run(page, ctx) {
            const [a, b] = ctx.edges;
            if (!b) return { skip: "fewer than two edges with a point clear of nodes" };
            await clickEmptyUntimed(page, ctx);
            // A frame or more between moving and pressing: on the batched path the pick under the pointer is read
            // back a frame later, and a press before it picks what was there before.
            await page.mouse.move(a.x, a.y);
            await frames(page, 3);
            await clickHere(page);
            await until(page, "el.session.selection.edges.map(String).includes(p.id)", { id: a.id });
            if (!adds) {
                await page.keyboard.down("Shift");
                await page.mouse.move(b.x, b.y);
                await frames(page, 3);
                await clickHere(page);
                await page.keyboard.up("Shift");
                await until(page, "el.session.selection.edges.map(String).includes(p.id)", { id: b.id });
            }
            await page.mouse.move(b.x, b.y);
            await frames(page, 3);
            await page.keyboard.down(key);
            const has = "el.session.selection.edges.map(String).includes(p.b)";
            const r = await timed(
                page,
                {
                    type: "pointerdown",
                    cond: adds ? has : `!${has}`,
                    params: { b: b.id },
                    pix: at(b, 30, 30),
                    mustDraw: true,
                },
                () => clickHere(page),
            );
            await page.keyboard.up(key);
            return r;
        },
    })),
    ...[
        ["right-click-edge", "edge"],
        ["right-click-empty", "empty"],
    ].map(([id, what]) => ({
        id,
        name: `Right-click ${what === "edge" ? "an edge" : "empty canvas"} (the host's contextmenu event; selection kept)`,
        async run(page, ctx) {
            const p = what === "edge" ? ctx.edges[0] : ctx.empty;
            if (!p) return { skip: "no point of an edge clear of nodes" };
            await page.mouse.move(p.x, p.y);
            await frames(page, 3);
            return timed(page, { type: "pointerdown", cond: "s.tEvent !== null", event: "contextmenu" }, async () => {
                await page.mouse.down({ button: "right" });
                await page.mouse.up({ button: "right" });
            });
        },
    })),
    {
        id: "drag-hub-node",
        name: "Drag the highest-degree node in view (per pointer move)",
        moves: 10,
        async run(page) {
            const t = await hubTarget(page);
            if (!t) return { skip: "no node to drag" };
            return dragNode(page, t, this.moves);
        },
    },
    {
        id: "undo-while-dragging",
        name: "Ctrl+Z while still holding a dragged node (drawn back where the drag began)",
        async run(page, ctx, rep) {
            const t = (await nodeTargets(page, 1, 2100 + rep))[0];
            if (!t) return { skip: "no node to drag" };
            const rect = await elementRect(page);
            await page.mouse.move(t.x, t.y);
            await frames(page, 2);
            await page.mouse.down();
            for (let i = 1; i <= 5; i++) {
                await page.mouse.move(t.x + 8 * i, t.y);
                await frames(page, 1);
            }
            await until(page, NEAR(3), { id: t.id, x: t.x + 40 - rect.left, y: t.y - rect.top }, 120);
            const r = await timed(
                page,
                {
                    type: "keydown",
                    cond: NEAR(3),
                    params: { id: t.id, x: t.x - rect.left, y: t.y - rect.top },
                    pix: at(t, 30, 30),
                },
                () => page.keyboard.press("Control+z"),
            );
            await page.mouse.up();
            await camStill(page);
            return r;
        },
    },
    ...[
        ["undo-node-move", "Control+z", "Ctrl+Z after moving a node (drawn back where it was)"],
        ["redo-node-move", "Control+Shift+z", "Shift+Ctrl+Z after undoing a node move (drawn moved again)"],
    ].map(([id, key, name]) => ({
        id,
        name,
        async run(page, ctx, rep) {
            const t = (await nodeTargets(page, 1, 2300 + rep))[0];
            if (!t) return { skip: "no node to drag" };
            const rect = await elementRect(page);
            await page.mouse.move(t.x, t.y);
            await frames(page, 2);
            await page.mouse.down();
            for (let i = 1; i <= 5; i++) {
                await page.mouse.move(t.x + 8 * i, t.y);
                await frames(page, 1);
            }
            await page.mouse.up();
            const moved = { id: t.id, x: t.x + 40 - rect.left, y: t.y - rect.top };
            const home = { id: t.id, x: t.x - rect.left, y: t.y - rect.top };
            if (!(await until(page, NEAR(3), moved, 600)))
                return { skip: "the dragged node did not follow the pointer" };
            await camStill(page);
            if (id === "redo-node-move") {
                await page.keyboard.press("Control+z");
                if (!(await until(page, NEAR(3), home, 600))) return { skip: "Ctrl+Z did not undo the node move" };
            }
            const want = id === "redo-node-move" ? moved : home;
            return timed(
                page,
                {
                    type: "keydown",
                    cond: NEAR(3),
                    params: want,
                    pix: { x: rect.left + want.x, y: rect.top + want.y, w: 30, h: 30 },
                },
                () => page.keyboard.press(key),
            );
        },
    })),
    {
        id: "region-outline-move",
        name: "Shift-drag a rectangle: the outline follows the pointer (per move; DOM)",
        moves: 6,
        async run(page, ctx) {
            await setBehavior(page, "selection", { region: "rectangle" });
            await clickEmptyUntimed(page, ctx);
            const OUTLINE =
                "[...(el.shadowRoot ? [el.shadowRoot, el] : [el])].map((r) => r.querySelector('polygon[stroke-dasharray]')).find(Boolean)?.getAttribute('points') ?? ''";
            await page.keyboard.down("Shift");
            await page.mouse.move(emptyAt(ctx).x, emptyAt(ctx).y);
            await page.mouse.down();
            const out = [];
            let { x, y } = emptyAt(ctx);
            const dx = (ctx.center.x - x) / 8,
                dy = (ctx.center.y - y) / 8;
            for (let i = 0; i < this.moves + 1; i++) {
                const before = await page.evaluate(
                    `(() => { const el = document.querySelector("graphty-element"); return ${OUTLINE}; })()`,
                );
                x += dx;
                y += dy;
                out.push(
                    await timed(
                        page,
                        { type: "pointermove", cond: `(${OUTLINE}) !== p.before`, params: { before } },
                        () => page.mouse.move(x, y),
                    ),
                );
            }
            await page.keyboard.press("Escape");
            await page.mouse.up();
            await page.keyboard.up("Shift");
            await clickEmptyUntimed(page, ctx);
            return afterFirst(out);
        },
    },
    {
        id: "lasso-select",
        name: "Shift-drag a lasso around nodes, release to select (element option)",
        async run(page, ctx) {
            await setBehavior(page, "selection", { region: "lasso" });
            await clickEmptyUntimed(page, ctx);
            const rad = 120;
            // Earlier drags move nodes: the circle goes where it holds drawn nodes (the canvas center when it does,
            // else around a drawn node), checked before the timed release. None found is a set-up failure.
            const c = await page.evaluate(
                ({ rad, cx, cy }) => {
                    const el = document.querySelector("graphty-element");
                    const r = el.getBoundingClientRect();
                    const { records } = el.session.data.nodePage({ limit: 500, scope: "visible" });
                    const pts = [];
                    for (const rec of records) {
                        const p = el.nodeScreenPosition(rec.id);
                        if (p?.visible) pts.push({ x: r.left + p.x, y: r.top + p.y });
                    }
                    // Well inside the 16-sided path drawn on the circle, and the circle inside the canvas.
                    const holds = (c) => pts.some((p) => Math.hypot(p.x - c.x, p.y - c.y) < rad * 0.8);
                    const fits = (c) =>
                        c.x - rad > r.left + 10 &&
                        c.x + rad < r.right - 10 &&
                        c.y - rad > r.top + 10 &&
                        c.y + rad < r.bottom - 10;
                    // The press must land on empty canvas, or it drags a node instead of starting a lasso (on 100k
                    // nodes a point of the circle chosen blind was often on one, and the case waited out 30 s): the
                    // first of the circle's 16 corners the element picks nothing at, up to 80 picks.
                    let picks = 0;
                    for (const c of [{ x: cx, y: cy }, ...pts]) {
                        if (!fits(c) || !holds(c)) continue;
                        for (let k = 0; k < 16 && picks < 80; k++, picks++) {
                            const a = (k / 16) * 2 * Math.PI;
                            const p = { x: c.x + rad * Math.cos(a) - r.left, y: c.y + rad * Math.sin(a) - r.top };
                            if (el.elementAt(p) === null && !el.groupOutlineAt?.(p)) return { ...c, k };
                        }
                    }
                    return null;
                },
                { rad, cx: ctx.center.x, cy: ctx.center.y },
            );
            if (!c) {
                await setBehavior(page, "selection", { region: "rectangle" });
                throw new Error(
                    "set-up: no lasso circle that fits in the canvas holds a drawn node and starts on empty canvas",
                );
            }
            await page.keyboard.down("Shift");
            const at = (i) => (((c.k + i) % 16) / 16) * 2 * Math.PI;
            await page.mouse.move(c.x + rad * Math.cos(at(0)), c.y + rad * Math.sin(at(0)));
            await page.mouse.down();
            for (let i = 1; i <= 16; i++) {
                const a = at(i);
                await page.mouse.move(c.x + rad * Math.cos(a), c.y + rad * Math.sin(a));
                await frames(page, 1);
            }
            const r = await timed(
                page,
                { type: "pointerup", cond: "el.session.selection.nodes.length > 0", pix: "all" },
                () => page.mouse.up(),
            );
            await page.keyboard.up("Shift");
            await setBehavior(page, "selection", { region: "rectangle" });
            await clickEmptyUntimed(page, ctx);
            return r;
        },
    },
    {
        id: "drag-pan-middle",
        name: "Middle-drag pan in 3D (per pointer move)",
        dims: ["3d"],
        moves: 10,
        run: (page, ctx, rep) =>
            measuredDrag(page, emptyAt(ctx), 0, 8 * inCanvas(ctx, emptyAt(ctx), "y", 8, 10, rep), 10, {
                button: "middle",
            }),
    },
    {
        id: "focus-tab",
        name: "Tab into the canvas (focus on the element)",
        async run(page, ctx) {
            if (!ctx.outside) return { skip: "no point outside the element" };
            await page.mouse.click(ctx.outside.x, ctx.outside.y);
            await page.evaluate(() => document.activeElement?.blur?.());
            await frames(page, 2);
            const r = await timed(page, { type: "keydown", cond: "el.matches(':focus-within')" }, () =>
                page.keyboard.press("Tab"),
            );
            if (r.timeout) return { skip: "Tab from the page start does not reach the element on this page" };
            return r;
        },
    },
    {
        id: "key-camera-roll",
        name: "Roll key on the focused canvas (A / D in 3D, Q / E in 2D)",
        async run(page, ctx, rep) {
            await clickEmptyUntimed(page, ctx);
            await camStill(page);
            const key = { "3d": ["a", "d"], "2d": ["q", "e"] }[ctx.dim][rep % 2];
            const r = await timed(page, { type: "keydown", cond: CAM_MOVED, pix: "all" }, () =>
                page.keyboard.down(key),
            );
            await page.keyboard.up(key);
            await camStill(page);
            return r;
        },
    },
    {
        // graphty-element moves the camera every frame a camera key is held and ignores the auto-repeats
        // (OrbitInputController's keyDownHandler), so a repeat has no result of its own to time. Timed instead: the
        // first press (to the first moved frame) and the release (to the first frame whose step differs from the
        // held one); the frames drawn during the hold are its frame rate.
        id: "hold-camera-key-30hz",
        name: "Hold an arrow key (auto-repeat at 30 a second): the press to the first moved frame; release and frame rate beside it",
        async run(page, ctx, rep, cdp) {
            const key = rep % 2 ? "ArrowRight" : "ArrowLeft";
            await clickEmptyUntimed(page, ctx);
            await camStill(page);
            const down = await timed(page, { type: "keydown", cond: CAM_MOVED, pix: "all" }, () =>
                cdpKey(cdp, "keyDown", key, false),
            );
            await page.evaluate(() => {
                const g = (globalThis.__hold = { gaps: [], on: true, last: null });
                const f = (t) => {
                    if (g.last !== null) g.gaps.push(t - g.last);
                    g.last = t;
                    if (g.on) requestAnimationFrame(f);
                };
                requestAnimationFrame(f);
            });
            for (let i = 0; i < 29; i++) {
                await cdpKey(cdp, "keyDown", key, true);
                await new Promise((r) => setTimeout(r, 1000 / 30));
            }
            const gaps = await page.evaluate(() => {
                globalThis.__hold.on = false;
                return globalThis.__hold.gaps.sort((a, b) => a - b);
            });
            const up = await timed(page, { type: "keyup", cond: CAM_STEP_CHANGED, camTrack: true }, () =>
                cdpKey(cdp, "keyUp", key),
            );
            await camStill(page);
            return {
                ...down,
                releaseMs: up.ms,
                holdFrameMs: gaps.length ? +gaps[Math.floor(gaps.length / 2)].toFixed(1) : null,
                maxGapMs: gaps.length ? +gaps.at(-1).toFixed(1) : null,
            };
        },
    },
    {
        id: "release-camera-key",
        name: "Let go of a held arrow key (the first frame whose camera step differs from the held one; coast settled)",
        async run(page, ctx, rep, cdp) {
            const key = rep % 2 ? "ArrowRight" : "ArrowLeft";
            await clickEmptyUntimed(page, ctx);
            await camStill(page);
            for (let i = 0; i < 15; i++) {
                await cdpKey(cdp, "keyDown", key, i > 0);
                await frames(page, 2);
            }
            // The latency is the first changed step; the coast to a stop (2D's inertia) is settledMs.
            const r = await timed(
                page,
                { type: "keyup", cond: CAM_STEP_CHANGED, camTrack: true, settle: "camera" },
                () => cdpKey(cdp, "keyUp", key),
            );
            await camStill(page);
            return r;
        },
    },
    {
        id: "tour-stop-on-press",
        name: "Press the canvas during a camera tour (the camera stops)",
        async run(page, ctx) {
            await page.evaluate(() => {
                const el = document.querySelector("graphty-element");
                globalThis.__tour = el
                    .playTour({
                        stops: [
                            { view: "topView", duration: 4000, hold: 0 },
                            { view: "fitToGraph", duration: 4000, hold: 0 },
                        ],
                    })
                    .catch((e) => ({ reason: String(e?.message ?? e) }));
            });
            const c0 = await camOf(page);
            await until(page, "JSON.stringify(el.getCameraState()) !== p.c0", { c0 }, 120);
            await page.mouse.move(emptyAt(ctx).x, emptyAt(ctx).y);
            const r = await timed(page, { type: "pointerdown", cond: CAM_HELD, camTrack: true }, () => pressHere(page));
            await page.evaluate(() => globalThis.__tour);
            await ctx.refit?.();
            return r;
        },
    },
    {
        id: "auto-rotate-stop",
        name: "Press the canvas while auto-rotate is on (the turning stops)",
        dims: ["3d"],
        async run(page, ctx) {
            await setBehavior(page, "camera", { autoRotate: 1, autoRotateResume: "never" });
            const c0 = await camOf(page);
            await until(page, "JSON.stringify(el.getCameraState()) !== p.c0", { c0 }, 120);
            await page.mouse.move(emptyAt(ctx).x, emptyAt(ctx).y);
            const r = await timed(page, { type: "pointerdown", cond: CAM_HELD, camTrack: true }, () => pressHere(page));
            await setBehavior(page, "camera", { autoRotate: 0, autoRotateResume: 0 });
            await camStill(page);
            return r;
        },
    },
    {
        id: "minimap-drag",
        name: "Drag in the minimap (per move; element option)",
        moves: 6,
        async run(page, ctx, rep) {
            const box = await minimapBox(page);
            if (!box) return { skip: "no minimap drawn" };
            const from = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
            return afterFirst(await measuredDrag(page, from, rep % 2 ? -4 : 4, 2, this.moves + 1));
        },
    },
    {
        id: "minimap-key",
        name: "Arrow key on the focused minimap (element option)",
        async run(page, ctx, rep) {
            const box = await minimapBox(page);
            if (!box) return { skip: "no minimap drawn" };
            const ok = await page.evaluate(() => {
                const m = document.querySelector("graphty-element").shadowRoot.querySelector("[part~=minimap]");
                m.focus();
                return document.querySelector("graphty-element").shadowRoot.activeElement === m;
            });
            if (!ok) return { skip: "the minimap does not take focus" };
            await camStill(page);
            const key = rep % 2 ? "ArrowRight" : "ArrowLeft";
            const r = await timed(page, { type: "keydown", cond: CAM_MOVED, pix: "all" }, () =>
                page.keyboard.down(key),
            );
            await page.keyboard.up(key);
            await camStill(page);
            return r;
        },
    },
    {
        id: "pixel-ratio-change",
        name: "The pixel ratio changes (browser zoom or another screen): backing size matches and redrawn",
        async run(page, ctx, rep, cdp) {
            const vp = page.viewportSize();
            const now = await page.evaluate(() => devicePixelRatio);
            const to = now >= 2 ? 1 : 2;
            // The element follows the screen's pixel ratio only with pixel-ratio="device" (its default is 1).
            const had = await page.evaluate(() => {
                const el = document.querySelector("graphty-element");
                const a = el.getAttribute("pixel-ratio");
                el.setAttribute("pixel-ratio", "device");
                return a;
            });
            await frames(page, 10);
            const r = await timed(
                page,
                {
                    type: "none",
                    startNow: true,
                    cond: "(() => { const c = [...(el.shadowRoot?.querySelectorAll('canvas') ?? []), ...el.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0]; return devicePixelRatio === p.to && Math.abs(c.width - Math.round(c.getBoundingClientRect().width * p.to)) <= 2; })()",
                    params: { to },
                },
                () =>
                    cdp.send("Emulation.setDeviceMetricsOverride", {
                        width: vp.width,
                        height: vp.height,
                        deviceScaleFactor: to,
                        mobile: false,
                    }),
            );
            const seen = r.timeout
                ? await page.evaluate(() => {
                      const el = document.querySelector("graphty-element");
                      const c = [
                          ...(el.shadowRoot?.querySelectorAll("canvas") ?? []),
                          ...el.querySelectorAll("canvas"),
                      ].sort((a, b) => b.width * b.height - a.width * a.height)[0];
                      return `devicePixelRatio ${devicePixelRatio}, canvas ${c.width} px wide for a ${c.getBoundingClientRect().width} px box`;
                  })
                : null;
            await cdp.send("Emulation.clearDeviceMetricsOverride");
            await until(page, "devicePixelRatio === p.dpr", { dpr: now });
            await page.evaluate((a) => {
                const el = document.querySelector("graphty-element");
                if (a === null) el.removeAttribute("pixel-ratio");
                else el.setAttribute("pixel-ratio", a);
            }, had);
            await frames(page, 10);
            ctx.dirty = true;
            if (seen) throw new Error(`the canvas did not follow the new pixel ratio ${to}: ${seen}`);
            return r;
        },
    },
];

/** The minimap's box in page pixels, switching the element's minimap option on; null when none is drawn. */
function minimapBox(page) {
    return page.evaluate(async () => {
        const el = document.querySelector("graphty-element");
        el.minimap = true;
        for (let i = 0; i < 30 && !el.shadowRoot.querySelector("[part~=minimap]"); i++)
            await new Promise((r) => requestAnimationFrame(r));
        const m = el.shadowRoot.querySelector("[part~=minimap]");
        if (!m) return null;
        const r = m.getBoundingClientRect();
        return r.width < 10 ? null : { x: r.left, y: r.top, w: r.width, h: r.height };
    });
}

ELEMENT.push(...ELEMENT_MORE);

// The first of each, timed once before anything warms the page up.
const COLD_ELEMENT = ["hover-node", "click-select-node", "right-click-node"];

// Hover tooltips: a layer that sets node.tooltip and edge.tooltip is added (untimed) before these run.
const TIPS = [
    {
        id: "hover-node-tooltip",
        name: "Hover a node until its tooltip is drawn",
        async run(page, ctx, rep) {
            const t = nodeAt(ctx, rep % 2);
            await page.mouse.move(emptyAt(ctx).x, emptyAt(ctx).y);
            await until(page, "el.session.selection.hovered === null");
            await frames(page, 30);
            return timed(
                page,
                {
                    type: "pointermove",
                    cond: "String(el.session.selection.hovered) === p.id",
                    params: { id: t.id },
                    pix: tipBox(t),
                },
                () => page.mouse.move(t.x, t.y),
            );
        },
    },
    {
        id: "hover-edge-tooltip",
        name: "Hover an edge until its tooltip is drawn",
        run: (page, ctx, rep) =>
            onEdges(page, ctx, async ({ edges, empty }) => {
                const e = edges[rep % edges.length];
                if (!e || !empty) return { skip: "no point of an edge clear of nodes" };
                await page.mouse.move(empty.x, empty.y);
                await frames(page, 30);
                return timed(
                    page,
                    {
                        type: "pointermove",
                        cond: "s.tEvent !== null && String(s.detail?.edgeId) === p.id",
                        params: { id: e.id },
                        event: "graphty-edge-hover",
                        pix: tipBox(e),
                    },
                    () => page.mouse.move(e.x, e.y),
                );
            }),
    },
];

async function addTooltips(page) {
    await page.evaluate(async () => {
        const el = document.querySelector("graphty-element");
        await el.session.styles.add({
            name: "latency node tooltips",
            target: "node",
            selector: { match: "everything" },
            set: { "node.tooltip": "a node tooltip" },
        });
        await el.session.styles.add({
            name: "latency edge tooltips",
            target: "edge",
            selector: { match: "everything" },
            set: { "edge.tooltip": "an edge tooltip" },
        });
        await el.waitForPainted();
    });
}

// Touch runs after the mouse, with touch emulation switched on for the page. DevTools holds an injected touch until
// the renderer presents a frame (about 30 ms on a light page, 300 on a slow one), a hand-off no real finger pays:
// touch cases start their clock when the pointer event reaches the page (`clock: "dispatch"`) and keep the
// hand-off as handoffMs.
const finger = (x, y, id = 0) => ({ x, y, id, radiusX: 1, radiusY: 1, force: 1 });
const fingersAt = (c) => (gap) => [finger(c.x - gap / 2, c.y, 0), finger(c.x + gap / 2, c.y, 1)];
const touch = (cdp, type, touchPoints, timestamp) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints, ...(timestamp ? { timestamp } : {}) });
/**
 * A tap: press and release sent together, 60 ms apart by their own timestamps. Sending the release only after the
 * press is acknowledged lets a slow page stretch the gap past graphty-element's 300 ms click window, and the tap is
 * dropped.
 */
const tap = (cdp, p) => {
    const t = Date.now() / 1000;
    return Promise.all([touch(cdp, "touchStart", [finger(p.x, p.y)], t), touch(cdp, "touchEnd", [], t + 0.06)]);
};
/**
 * A center near `c` from which every finger point of a gesture (`offsets`, from the center) lands on empty canvas:
 * a finger on a node makes the gesture a node press. Every point of the canvas is a candidate center, nearest `c`
 * first; one whose fingers all miss every drawn node (the probe's `cover`) is confirmed by picks, up to five
 * centers. Null when none is found.
 */
const clearCenter = (page, c, offsets) =>
    page.evaluate(
        ([c, offsets]) => {
            const el = document.querySelector("graphty-element");
            const { clear, rect: r } = globalThis.__lat.cover();
            const lx = c.x - r.left,
                ly = c.y - r.top;
            const centers = [];
            for (let y = 10; y < r.height - 10; y += 12)
                for (let x = 10; x < r.width - 10; x += 12) centers.push({ x, y, d: Math.hypot(x - lx, y - ly) });
            centers.sort((a, b) => a.d - b.d);
            const pts = (m) => offsets.map(([ox, oy]) => ({ x: m.x + ox, y: m.y + oy }));
            const inCanvas = (p) => p.x > 10 && p.y > 10 && p.x < r.width - 10 && p.y < r.height - 10;
            let tries = 0;
            for (const m of centers) {
                const ps = pts(m);
                if (!ps.every((p) => inCanvas(p) && clear(p.x, p.y) >= 4)) continue;
                if (++tries > 5) break;
                if (ps.every((p) => el.elementAt(p)?.kind !== "node")) return { x: r.left + m.x, y: r.top + m.y };
            }
            return null;
        },
        [c, offsets],
    );
const pinchOffsets = (gaps) =>
    gaps.flatMap((g) => [
        [-g / 2, 0],
        [g / 2, 0],
    ]);
const DID_NOT_DRIVE = (what) =>
    new Error(`did not drive: ${what} moved no camera (a finger on a node, or the gesture lost)`);
const TOUCH = [
    {
        id: "touch-tap-select",
        name: "Tap a node to select it",
        async run(page, ctx, rep, cdp) {
            const t = nodeAt(ctx, rep % 2);
            return timed(
                page,
                { type: "pointerdown", cond: SEL_IS, params: { id: t.id }, pix: at(t, 40, 40), clock: "dispatch" },
                () => tap(cdp, t),
            );
        },
    },
    {
        id: "touch-drag-camera",
        name: "One-finger drag on empty canvas (3D turns, 2D pans; per move, after the touch slop)",
        moves: 8,
        async run(page, ctx, rep, cdp) {
            const out = [];
            let { x, y } = emptyAt(ctx);
            const dir = inCanvas(ctx, emptyAt(ctx), "x", 10, 8 + 4, rep);
            await touch(cdp, "touchStart", [finger(x, y)]);
            // Chrome sends no touchmove until the finger has gone past its touch slop (about 15 px): crossed
            // untimed, in 2 px steps, and how far it took kept as slopPx.
            await page.evaluate(() => {
                globalThis.__slop = false;
                addEventListener("pointermove", () => (globalThis.__slop = true), { capture: true, once: true });
            });
            let slop = 0;
            while (slop < 40 && !(await page.evaluate(() => globalThis.__slop))) {
                slop += 2;
                await touch(cdp, "touchMove", [finger(x + dir * slop, y)]);
                await frames(page, 1);
            }
            x += dir * slop;
            for (let i = 0; i < 8; i++) {
                await camStill(page);
                x += dir * 10;
                y += 4;
                out.push(
                    await timed(page, { type: "pointermove", cond: CAM_MOVED, pix: "all", clock: "dispatch" }, () =>
                        touch(cdp, "touchMove", [finger(x, y)]),
                    ),
                );
                if (out.at(-1).timeout) break;
            }
            await touch(cdp, "touchEnd", []);
            await camStill(page);
            if (out.length === 1 && out[0].timeout) throw DID_NOT_DRIVE("a one-finger drag");
            return out.map((r) => ({ ...r, slopPx: slop }));
        },
    },
    {
        id: "touch-pinch",
        name: "Two-finger pinch zoom (per move)",
        moves: 6,
        async run(page, ctx, rep, cdp) {
            let gap = rep % 2 ? 300 : 120;
            const step = rep % 2 ? -25 : 25;
            const c = await clearCenter(
                page,
                ctx.center,
                pinchOffsets(Array.from({ length: 7 }, (_, i) => gap + step * i)),
            );
            if (!c) return { skip: "no place where both fingers miss every node" };
            const fingers = fingersAt(c);
            const out = [];
            await touch(cdp, "touchStart", fingers(gap));
            for (let i = 0; i < 6; i++) {
                await camStill(page);
                gap += step;
                out.push(
                    await timed(page, { type: "touchmove", cond: CAM_MOVED, pix: "all", clock: "dispatch" }, () =>
                        touch(cdp, "touchMove", fingers(gap)),
                    ),
                );
                if (out.at(-1).timeout) break;
            }
            await touch(cdp, "touchEnd", []);
            await camStill(page);
            if (out.length <= 2 && out.at(-1).timeout) throw DID_NOT_DRIVE("a pinch");
            return afterFirst(out);
        },
    },
    {
        id: "touch-tap-empty",
        name: "Tap empty canvas to clear the selection",
        async run(page, ctx, rep, cdp) {
            const t = nodeAt(ctx, rep % 2);
            await tap(cdp, t);
            if (!(await until(page, SEL_IS, { id: t.id })))
                throw new Error(`set-up: a tap on node ${t.id} did not select it`);
            await frames(page, 5);
            return timed(
                page,
                {
                    type: "pointerdown",
                    cond: "el.session.selection.nodes.length === 0",
                    pix: at(t, 40, 40),
                    clock: "dispatch",
                },
                () => tap(cdp, emptyAt(ctx)),
            );
        },
    },
    {
        id: "touch-drag-node",
        name: "One-finger drag on a node (per move)",
        moves: 8,
        async run(page, ctx, rep, cdp) {
            const t = (await nodeTargets(page, 1, 1900 + rep))[0];
            if (!t) return { skip: "no node to drag" };
            const rect = await elementRect(page);
            const dir = t.x < rect.left + rect.width / 2 ? 1 : -1;
            await touch(cdp, "touchStart", [finger(t.x, t.y)]);
            const out = [];
            let x = t.x;
            for (let i = 0; i < this.moves; i++) {
                await camStill(page);
                x += 10 * dir;
                out.push(
                    await timed(
                        page,
                        {
                            type: "pointermove",
                            cond: NEAR(2),
                            params: { id: t.id, x: x - rect.left, y: t.y - rect.top },
                            pix: { x, y: t.y, w: 30, h: 30 },
                            clock: "dispatch",
                        },
                        () => touch(cdp, "touchMove", [finger(x, t.y)]),
                    ),
                );
                if (out.at(-1).timeout) break;
            }
            await touch(cdp, "touchEnd", []);
            await camStill(page);
            return afterFirst(out);
        },
    },
    {
        id: "touch-twist",
        name: "Two-finger twist (per move)",
        moves: 6,
        async run(page, ctx, rep, cdp) {
            const sgn = rep % 2 ? -1 : 1;
            const offs = (a) => [
                [-80 * Math.cos(a), -80 * Math.sin(a)],
                [80 * Math.cos(a), 80 * Math.sin(a)],
            ];
            const c = await clearCenter(
                page,
                ctx.center,
                Array.from({ length: this.moves + 1 }, (_, i) => offs(sgn * 0.12 * i)).flat(),
            );
            if (!c) return { skip: "no place where both fingers miss every node" };
            const fingers = (a) => offs(a).map(([ox, oy], id) => finger(c.x + ox, c.y + oy, id));
            const out = [];
            let a = 0;
            await touch(cdp, "touchStart", fingers(a));
            for (let i = 0; i < this.moves; i++) {
                await camStill(page);
                a += sgn * 0.12;
                out.push(
                    await timed(page, { type: "touchmove", cond: CAM_MOVED, pix: "all", clock: "dispatch" }, () =>
                        touch(cdp, "touchMove", fingers(a)),
                    ),
                );
                if (out.at(-1).timeout) break;
            }
            await touch(cdp, "touchEnd", []);
            await camStill(page);
            if (out.length <= 2 && out.at(-1).timeout) throw DID_NOT_DRIVE("a twist");
            return afterFirst(out);
        },
    },
    {
        id: "touch-pinch-burst",
        name: "Two-finger pinch, 60 moves a second (lag after the last move; dropped frames)",
        async run(page, ctx, rep, cdp) {
            // Out first: the single-move pinch before it zoomed in.
            const g0 = rep % 2 ? 120 : 320;
            const step = rep % 2 ? 6 : -6;
            const c = await clearCenter(
                page,
                ctx.center,
                pinchOffsets(Array.from({ length: 31 }, (_, i) => g0 + step * i)),
            );
            if (!c) return { skip: "no place where both fingers miss every node" };
            const fingers = fingersAt(c);
            const r = await burst(page, {
                type: "touchmove",
                track: CAM,
                hz: 60,
                count: 30,
                before: async () => {
                    await camStill(page);
                    await touch(cdp, "touchStart", fingers(g0));
                },
                send: (i) => touch(cdp, "touchMove", fingers(g0 + step * (i + 1))),
                after: () => touch(cdp, "touchEnd", []),
            });
            if (r.timeout) throw DID_NOT_DRIVE("a pinch burst");
            return r;
        },
    },
];

// Switching the layout: graphty-element has no layout control of its own, so the page gets the button a consumer
// would add (its click calls setLayout), and the real click on it is the input: to the first frame whose drawing
// changed, and to the settled frame.
const LAYOUTS = [
    {
        id: "element-layout-switch",
        name: "Click a consumer's layout button (circular / grid alternately): first changed frame; settled",
        async run(page, ctx, rep) {
            const type = rep % 2 ? "grid" : "circular";
            const box = await page.evaluate((type) => {
                let b = document.getElementById("latency-layout-button");
                if (!b) {
                    b = document.createElement("button");
                    b.id = "latency-layout-button";
                    b.style.cssText = "position:fixed;right:8px;bottom:8px;z-index:10;padding:8px";
                    b.addEventListener("click", () =>
                        document.querySelector("graphty-element").setLayout(b.dataset.type),
                    );
                    document.body.append(b);
                }
                b.dataset.type = type;
                b.textContent = type;
                const r = b.getBoundingClientRect();
                return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
            }, type);
            await page.mouse.move(box.x, box.y);
            await frames(page, 2);
            const before = await page.evaluate(() => document.querySelector("graphty-element").layout ?? null);
            return timed(
                page,
                {
                    type: "pointerdown",
                    cond: "(el.layout ?? null) !== p.before",
                    params: { before },
                    pix: "all",
                    settle: true,
                },
                () => page.mouse.click(box.x, box.y),
            );
        },
    },
];

// While a force layout keeps moving the graph, last: it changes the drawing for good. Pixels change every frame
// here, so these read the look's color at the node's position each frame (`look`), or end on state.

/**
 * A node of a moving graph the pointer can stay on, held still: of up to 300 nodes drawn `minR` px or larger in the
 * canvas's middle (sampled from `seed`), the ten that moved least for their size over two frames are pinned through
 * the public API (`session.positions.pin`), and the first a pick confirms where it is drawn once held is the target.
 * Left to the layout, a node moved its own width between the frame it was found in and the frame the pointer reached
 * it, and the node cases timed nothing on 10k and 100k graphs (issue #11313). Every other node keeps moving, so what
 * is timed is still an input during a running layout. The pinned nodes go into `ctx.held`, released after the case
 * ({@link releaseHeld}). Null when none is found.
 */
async function heldTarget(page, ctx, seed, minR) {
    let t = await pinSteadiest(page, ctx, seed, minR);
    // A force layout restarted from scattered nodes can spread them far past the camera zoomed in on it (the app's 10k
    // graph left 18 nodes in view, none over 1 px): a node in view, or any, is held and the camera framed on it with
    // `zoomToNodes`, untimed, and the target is looked for once more.
    if (!t) {
        const id = await page.evaluate(async () => {
            const el = document.querySelector("graphty-element");
            const ids = el.session.data.nodes().map((n) => n.id);
            const id = ids.find((i) => el.nodeScreenPosition(i)?.visible) ?? ids[0];
            await el.session.positions.pin([id]);
            await el.zoomToNodes([id]);
            return id;
        });
        ctx.held ??= new Set();
        ctx.held.add(id);
        await camStill(page);
        t = await pinSteadiest(page, ctx, seed, minR);
    }
    return t;
}

/** {@link heldTarget}'s search on the camera as it is: pins the steadiest candidates, returns the one a pick confirms. */
async function pinSteadiest(page, ctx, seed, minR) {
    const got = await page.evaluate(
        async ([seed, minR]) => {
            const el = document.querySelector("graphty-element");
            const r = el.getBoundingClientRect();
            const raf = () => new Promise((f) => requestAnimationFrame(f));
            const ids = el.session.data.nodes().map((n) => n.id);
            let a = seed >>> 0;
            const rnd = () => {
                a = (a * 1664525 + 1013904223) >>> 0;
                return a / 4294967296;
            };
            const mid = (p) =>
                p?.visible &&
                (p.radius ?? 0) >= minR &&
                p.x > 0.15 * r.width &&
                p.x < 0.85 * r.width &&
                p.y > 0.15 * r.height &&
                p.y < 0.85 * r.height;
            const seen = new Map();
            for (let t = 0; seen.size < 300 && t < 20000; t++) {
                const id = ids[Math.floor(rnd() * ids.length)];
                const p = el.nodeScreenPosition(id);
                if (mid(p)) seen.set(id, p);
            }
            await raf();
            await raf();
            const ranked = [];
            for (const [id, p] of seen) {
                const q = el.nodeScreenPosition(id);
                if (mid(q)) ranked.push({ id, k: Math.hypot(q.x - p.x, q.y - p.y) / q.radius });
            }
            ranked.sort((x, y) => x.k - y.k);
            const held = ranked.slice(0, 10).map(({ id }) => id);
            if (held.length) await el.session.positions.pin(held);
            // The frames after the pin draw the held nodes where they stay.
            await raf();
            await raf();
            for (const id of held) {
                const q = el.nodeScreenPosition(id);
                const hit = q?.visible && el.elementAt({ x: q.x, y: q.y });
                if (hit?.kind === "node" && String(hit.id) === String(id))
                    return { held, t: { id: String(id), x: r.left + q.x, y: r.top + q.y } };
            }
            return { held, t: null };
        },
        [seed, minR],
    );
    ctx.held ??= new Set();
    for (const id of got.held) ctx.held.add(id);
    return got.t;
}

// Grabs a node of a moving graph: the pointer onto a held node until some node is hovered (another node the layout
// moves may slide in front of it), untimed.
async function hoverMoving(page, ctx, rep, seed) {
    const t0 = await heldTarget(page, ctx, seed + rep, MOVING_MIN_R);
    if (!t0) return null;
    for (let i = 0; i < 20; i++) {
        const t = await whereIs(page, t0.id);
        await page.mouse.move(t.x + (i % 2), t.y);
        if (await until(page, "el.session.selection.hovered !== null", {}, 3)) {
            const id = await page.evaluate(() =>
                String(document.querySelector("graphty-element").session.selection.hovered),
            );
            // A moving node drawn in front of the held one is held too, so the press lands on what was hovered.
            if (id !== t0.id) await holdStill(page, ctx, id);
            return { ...t, id };
        }
    }
    return null;
}

/** Untimed: pins node `id` too (see {@link heldTarget}), and draws it held. */
async function holdStill(page, ctx, id) {
    await page.evaluate((id) => document.querySelector("graphty-element").session.positions.pin([id]), id);
    ctx.held ??= new Set();
    ctx.held.add(id);
    await frames(page, 2);
}

/** Untimed: lets the layout move the nodes held for the case again. */
async function releaseHeld(page, ctx) {
    if (!ctx.held?.size) return;
    const ids = [...ctx.held];
    ctx.held.clear();
    await page.evaluate((ids) => document.querySelector("graphty-element").session.positions.unpin(ids), ids);
}
// The smallest drawn radius a moving-layout target may have: a node under 3 px slides out from under the pointer
// between the frame it is found in and the frame the press reaches it.
const MOVING_MIN_R = 3;

/**
 * Moves the pointer onto node `id` where it is drawn now, untimed, and returns the node the element then says is
 * under it (on a moving graph, maybe another) with the pointer's point, or null when none is.
 */
async function aimAt(page, id) {
    const u = await whereIs(page, id);
    await page.mouse.move(u.x, u.y);
    if (!(await until(page, "el.session.selection.hovered !== null", {}, 3))) return null;
    const hovered = await page.evaluate(() =>
        String(document.querySelector("graphty-element").session.selection.hovered),
    );
    return { id: hovered, x: u.x, y: u.y };
}
// Zoomed in on a moving graph, no point of the canvas may be clear of nodes and edges (ctx.empty is null): the pointer
// then leaves the nodes by leaving the element, onto the page's margin or the page's top-left corner.
const offNode = (ctx) => ctx.empty ?? ctx.outside ?? { x: 1, y: 1 };
const awayFromNodes = async (page, ctx) => {
    await page.mouse.move(offNode(ctx).x, offNode(ctx).y);
    await until(page, "el.session.selection.hovered === null", {}, 60);
};

const RUNNING = [
    {
        id: "hover-node-running-layout",
        name: "Hover a node while a force layout runs (the hover color at whichever node is hovered)",
        async run(page, ctx, rep) {
            await awayFromNodes(page, ctx);
            const t0 = await heldTarget(page, ctx, 300 + rep, MOVING_MIN_R);
            if (!t0) return { skip: `no node in view drawn ${MOVING_MIN_R} px or larger` };
            // Where the node is drawn now: finding it took frames in which it moved.
            const t = await whereIs(page, t0.id);
            const r = await timed(
                page,
                {
                    type: "pointermove",
                    cond: "el.session.selection.hovered !== null",
                    event: "graphty-node-hover",
                    look: ctx.hoverRgb && { id: "@hovered", rgb: ctx.hoverRgb },
                    capMs: 3000,
                },
                () => page.mouse.move(t.x, t.y),
            );
            // The node slid away before the pointer arrived and no node is under it: a miss, not a slow hover.
            if (r.timeout && !(await until(page, "el.session.selection.hovered !== null", {}, 1)))
                return { missed: true };
            return r;
        },
    },
    {
        id: "pointer-leaves-node-running-layout",
        name: "Move the pointer off a node while a force layout runs (its hover color gone)",
        async run(page, ctx, rep) {
            const t0 = await hoverMoving(page, ctx, rep, 400);
            if (!t0) return { skip: "no node stayed under the pointer" };
            // Aim again just before the move off: a node the layout moved in front of the held one may have gone.
            const t = await aimAt(page, t0.id);
            if (t === null) return { missed: true };
            // That node held too, and still hovered as the move off starts.
            if (!ctx.held.has(t.id)) await holdStill(page, ctx, t.id);
            if (!(await until(page, "el.session.selection.hovered !== null", {}, 1))) return { missed: true };
            return timed(
                page,
                {
                    type: "pointermove",
                    cond: "el.session.selection.hovered === null",
                    look: ctx.hoverRgb && { id: t.id, rgb: ctx.hoverRgb, absent: true },
                    capMs: 3000,
                },
                () => page.mouse.move(offNode(ctx).x, offNode(ctx).y),
            );
        },
    },
    {
        id: "click-select-running-layout",
        name: "Click a node while a force layout runs (the Selected halo at the node clicked)",
        async run(page, ctx, rep) {
            await page.evaluate(() => document.querySelector("graphty-element").session.selection.clear());
            const t = await hoverMoving(page, ctx, rep, 700);
            if (!t) return { skip: "no node stayed under the pointer" };
            // Aim again just before the press, at where the node is drawn now (it moved while it was found).
            const aim = await aimAt(page, t.id);
            if (aim === null) return { missed: true };
            const { id } = aim;
            const r = await timed(
                page,
                {
                    type: "pointerdown",
                    cond: SEL_IS,
                    params: { id },
                    look: ctx.selRgb && { id, rgb: ctx.selRgb, w: 50, h: 50 },
                    capMs: 3000,
                },
                () => clickHere(page),
            );
            // The press landed on another node, or on none: a miss, not a slow click.
            if (r.timeout && !(await until(page, SEL_IS, { id }, 1))) return { missed: true };
            return r;
        },
    },
    {
        id: "click-empty-deselect-running-layout",
        name: "Click empty canvas while a force layout runs (the Selected halo gone)",
        async run(page, ctx, rep) {
            // Empty canvas first: finding it may wheel the camera out, and the node is chosen from what is drawn then.
            if (!(await clearPoint(page, ctx))) return { setup: "no point of the canvas is clear of nodes and edges" };
            // The selection is set through the API, untimed: a set-up click on a moving node can slide off it.
            const t =
                (await nodeTargets(page, 1, 800 + rep, MOVING_MIN_R))[0] ?? (await nodeTargets(page, 1, 800 + rep))[0];
            if (!t) return { skip: "no node in view" };
            const id = String(t.id);
            // In the app a selection glides the camera to the node (Focus selected), as close as it comes: the
            // camera is put back before the next case, or a zoom-in key there could move nothing.
            ctx.zoomedIn ??= await page.evaluate(() => document.querySelector("graphty-element").getCameraState());
            await page.evaluate(
                (id) => document.querySelector("graphty-element").session.selection.apply({ nodes: [id] }, "replace"),
                id,
            );
            if (!(await until(page, SEL_IS, { id }, 60))) return { setup: `node ${id} was not selected by the API` };
            // Empty canvas at press time: the nodes (and in the app the camera) have moved since the point was found,
            // so it is found again once the camera holds still.
            await camStill(page);
            if (!(await clearPoint(page, ctx))) return { missed: true };
            // The selection still there right before the press (timed() also refuses a result that already holds).
            if (!(await until(page, SEL_IS, { id }, 1)))
                return { setup: `node ${id} was no longer selected before the timed press` };
            // The halo drawn at the selected node just before the timed press: an absent halo would read as done at
            // once. Wheeled out, a node can be drawn too small for its halo to show, and in the app's close-up after
            // the glide the halo can be larger than the box looked at: that click is timed on state alone.
            let look = ctx.selRgb && { id, rgb: ctx.selRgb, w: 50, h: 50 };
            if (look && !(await until(page, "globalThis.__lat.lookSeen(p)", look, 10))) look = null;
            const r = await timed(
                page,
                {
                    type: "pointerdown",
                    cond: "el.session.selection.nodes.length === 0",
                    look: look && { ...look, absent: true },
                    capMs: 3000,
                },
                () => clickHere(page),
            );
            if (r.stateMs !== null || r.preTrue) return r;
            // The selection never emptied. A node slid under the press and was selected: a miss. Otherwise the click
            // cleared nothing, which is a failure (a timeout), never the halo's absence alone as a time.
            if (await until(page, "el.session.selection.nodes.some((n) => String(n) !== p.id)", { id }, 1))
                return { missed: true };
            return { ...r, ms: null, timeout: true };
        },
    },
    {
        id: "drag-node-running-layout",
        name: "Drag a node while a force layout runs (per move; the node held at its grab offset; state only)",
        moves: 8,
        async run(page, ctx, rep) {
            const t = await hoverMoving(page, ctx, rep, 1100);
            if (!t) return { skip: "no node stayed under the pointer" };
            const aim = await aimAt(page, t.id);
            if (aim === null) return { missed: true };
            const { id, x: x0, y: y0 } = aim;
            const rect = await elementRect(page);
            // The press must grab the node: graphty-node-drag-start on the move past the drag threshold.
            const dir = x0 < rect.left + rect.width / 2 ? 1 : -1;
            await page.mouse.down();
            let x = x0 + 12 * dir;
            const grab = await timed(
                page,
                { type: "pointermove", cond: "s.tEvent !== null", event: "graphty-node-drag-start", capMs: 5000 },
                () => page.mouse.move(x, y0),
            );
            if (grab.timeout) {
                await page.mouse.up();
                return { missed: true };
            }
            // Where the node sits against the pointer once held: the camera may follow the layout, so the node is
            // never within a few px of where the pointer is on the page, but it keeps this offset from it.
            const off = await page.evaluate(
                ([id, x, y]) => {
                    const el = document.querySelector("graphty-element");
                    const r = el.getBoundingClientRect();
                    const a = el.nodeScreenPosition(id);
                    return { dx: r.left + a.x - x, dy: r.top + a.y - y };
                },
                [id, x, y0],
            );
            const out = [];
            for (let i = 0; i < this.moves; i++) {
                x += 10 * dir;
                out.push(
                    await timed(
                        page,
                        {
                            type: "pointermove",
                            cond: NEAR(3),
                            params: { id, x: x + off.dx - rect.left, y: y0 + off.dy - rect.top },
                            // State only: the dragged node already shows its hover color 10 px away, so its color
                            // under the pointer cannot tell this move's frame from the last one's.
                            capMs: 5000,
                        },
                        () => page.mouse.move(x, y0),
                    ),
                );
            }
            await page.mouse.up();
            return out;
        },
    },
];

// ------------------------------------------------------------------ statistics and rows

function stats(xs) {
    const s = xs.filter((x) => typeof x === "number").sort((a, b) => a - b);
    if (!s.length) return null;
    const q = (p) => s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))];
    return { n: s.length, median: q(0.5), p95: q(0.95), worst: s.at(-1), best: s[0] };
}

function row(base, inter, samples, reps, extra = {}) {
    const flat = samples.flat().filter(Boolean);
    // A repetition that hit the time limit measured nothing: it is counted in `timeouts`, never as a time, and a
    // cell whose every repetition hit it is not measured. The cap is a time limit, not a latency (issue #10324).
    const timedOut = flat.filter((r) => r.timeout);
    const ms = flat.filter((r) => !r.timeout).map((r) => r.ms);
    const st = stats(ms);
    const limit = Math.max(...timedOut.map((r) => r.capMs ?? CAP_MS));
    const med = (k) => stats(flat.map((r) => r[k]))?.median ?? null;
    const ends = new Set(flat.filter((r) => !r.timeout).map((r) => (r.noVisible ? "state" : (r.endsOn ?? "state"))));
    return {
        ...base,
        interaction: inter.id,
        name: inter.name,
        reps,
        samples: flat.length,
        timeouts: flat.filter((r) => r.timeout).length,
        noInput: flat.filter((r) => r.sawInput === false).length,
        noVisible: flat.filter((r) => r.noVisible).length,
        // Repetitions whose press and release reached the page more than 300 ms apart: no click to the element.
        ...(flat.some((r) => r.clickWindowMissed)
            ? { clickWindowMissed: flat.filter((r) => r.clickWindowMissed).length }
            : {}),
        // What the drawn time ends on: "pixels", "state" (a DOM or state result, or one never seen drawn), or
        // "mixed".
        endsOn: ends.size > 1 ? "mixed" : ([...ends][0] ?? null),
        ...(flat.some((r) => r.layoutStill) ? { layoutStill: flat.filter((r) => r.layoutStill).length } : {}),
        // Repetitions whose result the canvas never drew, in a case that must draw: no latency, a failure to show.
        ...(flat.some((r) => r.notDrawn) ? { notDrawn: flat.filter((r) => r.notDrawn).length } : {}),
        median_ms: st?.median ?? null,
        p95_ms: st?.p95 ?? null,
        worst_ms: st?.worst ?? null,
        best_ms: st?.best ?? null,
        state_median_ms: med("stateMs"),
        event_median_ms: med("eventMs"),
        settled_median_ms: med("settledMs"),
        drops_median: med("drops"),
        max_gap_median_ms: med("maxGapMs"),
        inputs_median: med("inputs"),
        input_span_median_ms: med("spanMs"),
        achieved_hz_median: med("achievedHz"),
        sent_hz_median: med("sentHz"),
        idle_period_median_ms: med("idlePeriodMs"),
        queued_median_ms: med("queuedMs"),
        handoff_median_ms: med("handoffMs"),
        from_release_median_ms: med("fromUpMs"),
        animation_median_ms: med("animationMs"),
        release_median_ms: med("releaseMs"),
        hold_frame_median_ms: med("holdFrameMs"),
        slop_median_px: med("slopPx"),
        perceivable: st ? st.p95 > PERCEIVED_MS : null,
        raw: ms,
        rawState: flat.map((r) => r.stateMs ?? null),
        ...(timedOut.length && !ms.length
            ? { notMeasured: `every repetition hit the ${Math.round(limit / 1000)} s time limit` }
            : {}),
        ...extra,
    };
}

/**
 * A "layout running" cell must time a moving graph: restarts the layout once if it settled. It also puts the camera
 * back after a case that wheeled out to find empty canvas.
 * @returns whether it moves
 */
async function keepMoving(page, ctx) {
    // The last case moved the camera (it wheeled out to find empty canvas, or the app glided to a selection): the
    // camera goes back to where it was zoomed in (untimed; wheeling in again on the canvas middle can end over empty
    // space, at the closest zoom, with no node in view).
    if (ctx.zoomedIn) {
        await camStill(page);
        await page.evaluate((c) => document.querySelector("graphty-element").setCameraState(c), ctx.zoomedIn);
        ctx.zoomedIn = null;
        await camStill(page);
        Object.assign(ctx, await pageContext(page, ctx));
    }
    if (await layoutMoving(page)) return true;
    await ctx.restartLayout?.();
    await frames(page, 3);
    if (!(await layoutMoving(page))) return false;
    await zoomUntilTargets(page, ctx);
    return true;
}

/** Marks a running cell's samples whose layout had settled by the end of the repetition. */
async function markStill(page, r) {
    if (await layoutMoving(page)) return;
    for (const x of [r].flat()) if (x) x.layoutStill = true;
}

/** A camera move or a layout changes where everything is drawn: finds the targets again (never on a cold page). */
async function refreshTargets(page, ctx) {
    if (!ctx.moving) await camStill(page);
    if (ctx.cold || !(ctx.moving || ctx.dirty || (await camOf(page)) !== ctx.cam)) return;
    Object.assign(ctx, await pageContext(page, ctx));
    // A glide or a zoom can leave the camera close on one node, or with no canvas clear of nodes and edges: fit the
    // graph again and look once more (never while a layout runs: its cases zoom in on purpose).
    if ((ctx.nodes.length < 2 || !ctx.empty) && ctx.refit && !ctx.moving) {
        await ctx.refit();
        Object.assign(ctx, await pageContext(page, ctx));
    }
    ctx.dirty = false;
}

/** Tells the stall watchdog what the page process is doing now: a case of a row base, or a step between cases. */
function beat(what, inter = null, base = null, g = null) {
    Object.assign(doing, { what, inter, base, g, since: Date.now() });
}

/**
 * The case in flight died (the browser went away, or nothing moved for STALL_MS): its row is written with
 * `died` and what it measured before, and the process exits DIED_EXIT so the parent runs the page's other cases
 * in a fresh browser. A death between cases is a page failure row instead.
 */
function died(reason) {
    if (doing.inter && doing.base) {
        const g = doing.g ?? { samples: [], reps: 0, errors: [] };
        appendFileSync(
            doing.out,
            JSON.stringify(
                row(doing.base, doing.inter, g.samples, g.reps, { died: reason, errors: [...g.errors, reason] }),
            ) + "\n",
        );
    } else
        appendFileSync(
            doing.out,
            JSON.stringify({ ...(doing.base ?? doing.spec), failure: `died while ${doing.what}: ${reason}` }) + "\n",
        );
    console.log("died", doing.inter?.id ?? doing.what, reason);
    process.exit(DIED_EXIT);
}

/** A case's error that says the browser or page went away: the case died (see {@link died}). */
function dieIfGone(e) {
    const msg = String(e?.message ?? e);
    if (DEAD.test(msg)) died(msg.split("\n")[0].slice(0, 200));
}

/** Files what one repetition gave into `g`: a sample, a set-up error, a skip, or a missed press. */
function recordRep(g, r) {
    if ([r].flat().some((x) => x?.preTrue))
        g.errors.push("the result held before the input: the case's setup did not leave the state it needs");
    // A set-up that could not leave the state the timed input needs: said, never timed.
    else if (r?.setup) g.errors.push(`set-up: ${r.setup}`);
    else if (r?.skip) g.skip = r.skip;
    // A press that missed a moving node: a skipped sample, never a time-limit stop.
    else if (r?.missed) g.missed++;
    else {
        g.samples.push(r);
        g.reps++;
    }
}

/** With LAT_FRAME_LOG, appends a repetition's samples (each with its frame log) to that file. */
function logFrames(inter, rep, r) {
    if (FRAME_LOG) appendFileSync(FRAME_LOG, JSON.stringify({ id: inter.id, rep, samples: [r].flat() }) + "\n");
}

/** One repetition of one interaction, into `g`; a rep that throws is recorded and its held keys let go. */
async function oneRep(page, ctx, inter, rep, cdp, g) {
    const had = [g.samples.length, g.errors.length, g.missed];
    try {
        await refreshTargets(page, ctx);
        if (ctx.prep) await ctx.prep(page, ctx);
        if (ctx.moving && !(await keepMoving(page, ctx))) {
            g.errors.push("the force layout had stopped moving and did not restart");
            return;
        }
        const t0 = Date.now();
        globalThis.__latCase = `${inter.id}-${rep}`;
        const r = await inter.run(page, ctx, rep, cdp);
        await releaseHeld(page, ctx);
        if (ctx.moving) await markStill(page, r);
        recordRep(g, r);
        logFrames(inter, rep, r);
        if (inter.moves) {
            ctx.dirty = true;
            // Moving a node restarts the force layout: the next case starts on a graph that holds still.
            if (!ctx.moving) await layoutStill(page);
        }
        if (Date.now() - t0 > 10000 && ctx.n >= 100000) g.slow = true;
    } catch (e) {
        dieIfGone(e);
        g.errors.push(
            String(e?.message ?? e)
                .split("\n")[0]
                .slice(0, 200),
        );
        await page.mouse.up().catch(() => {});
        await releaseHeld(page, ctx).catch(() => {});
        for (const k of ["Shift", "Control"]) await page.keyboard.up(k).catch(() => {});
        await page.keyboard.press("Escape").catch(() => {});
        ctx.dirty = true;
    }
    // What this repetition gave: its sample, its error, or the reason it was skipped.
    let said = g.skip;
    if (g.missed > had[2]) said = "missed: the press did not land on the moving node";
    if (g.samples.length > had[0]) said = JSON.stringify(g.samples.at(-1)).slice(0, 200);
    else if (g.errors.length > had[1]) said = "error: " + g.errors.at(-1);
    console.log(rep, inter.id, said);
}

/** A cell's notes beside its numbers: why it was not measured, its errors, missed presses, the page it ran on. */
function cellExtras(g) {
    const x = {};
    if (g.skip && !g.samples.length) x.notMeasured = g.skip;
    // Every repetition failed before it measured anything (a set-up failure): no time, and the cell says why.
    else if (!g.samples.length && g.errors.length) x.notMeasured = "set-up failed: " + g.errors[0];
    if (g.errors.length) x.errors = g.errors;
    if (g.missed) x.missed = g.missed;
    if (g.state) x.pageState = g.state;
    return x;
}

/**
 * Runs `list` round-robin for `reps` repetitions; a rep that throws is recorded, and the interaction goes on.
 * @returns {Promise<object[]>} One row per interaction.
 */
async function roundRobin(page, ctx, list, reps, base, out, cdp) {
    const got = new Map(
        list.map((i) => [i.id, { samples: [], errors: [], skip: null, reps: 0, slow: false, missed: 0, state: null }]),
    );
    for (let rep = 0; rep < reps; rep++)
        for (const inter of list) {
            const g = got.get(inter.id);
            // What the page held when the case first ran: earlier cases add layers, columns and panels, and a case
            // on a page that holds more is slower for it (INTERACTION-LATENCY.md, "Order").
            g.state ??= await pageState(page).catch(() => null);
            // At 100,000 nodes a rep over 10 s gets three reps, not five.
            if (!g.slow || rep < 3) {
                beat(`${inter.id} rep ${rep}`, inter, base, g);
                await oneRep(page, ctx, inter, rep, cdp, g);
                beat(`after ${inter.id} rep ${rep}`, null, base);
            }
        }
    for (const inter of list) {
        const g = got.get(inter.id);
        const r = row(base, inter, g.samples, g.reps, cellExtras(g));
        appendFileSync(out, JSON.stringify(r) + "\n");
    }
}

/** A new phase starts from the whole graph in view, with its targets found again. */
async function newPhase(ctx) {
    await ctx.refit?.();
    ctx.dirty = true;
}

/** The same interactions under new ids: `-cold`, `-style-open` and so on. */
const variant = (list, ids, suffix, label) =>
    ids
        .map((id) => list.find((i) => i.id === id))
        .filter(Boolean)
        .map((i) => ({ ...i, id: `${i.id}-${suffix}`, name: `${i.name} (${label})` }));

// `spec.skip`: the cases an earlier process of this page already recorded (it died, and this one carries on).
const wanted = (list, spec) =>
    list.filter(
        (i) =>
            (!i.dims || i.dims.includes(spec.dim)) &&
            (!spec.only || new RegExp(spec.only).test(i.id)) &&
            !spec.skip?.includes(i.id),
    );

// ------------------------------------------------------------------ element pages

// graphty-element's default Hovered layer selects the hovered node and sets nothing, so a hover draws no change and
// could only ever be timed to its state. Every look but plain (and the app) gets this hover look, set untimed on the
// Hovered layer through the public styles API: a node color no other layer here uses. Its fill, not its halo, so a
// pinned node's halo still shows under the pointer.
const HOVER_HEX = "#ff00ff";
const HOVER_RGB = [255, 0, 255];
// The app's Pinned look (graphty/src/workspace/Workspace.tsx), given to the element pages too, so a drop pins a
// node into a look the canvas draws.
const PINNED_LOOK = { color: "#868e96", scale: 1.3, opacity: 1 };

async function addHoverLook(page) {
    const ok = await page.evaluate(async (hex) => {
        const el = document.querySelector("graphty-element");
        const hovered = el.session.styles.list().find((l) => l.name === "Hovered");
        if (!hovered) return false;
        await el.session.styles.update(hovered.id, { set: { ...hovered.set, "node.color": hex } });
        await el.waitForPainted();
        return true;
    }, HOVER_HEX);
    if (!ok) throw new Error("no Hovered layer to give a hover look");
}

/** The Selected layer's halo color, as [r, g, b], or null when it sets none. */
const selectedRgb = (page) =>
    page.evaluate(() => {
        const l = document
            .querySelector("graphty-element")
            .session.styles.list()
            // A row targeting nodes and edges is a layer for each: the node one sets the halo.
            .find((x) => x.name === "Selected" && x.set?.["node.haloColor"]);
        const c = l?.set?.["node.haloColor"];
        const m = typeof c === "string" && /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})/i.exec(c);
        return m ? [1, 2, 3].map((i) => Number.parseInt(m[i], 16)) : null;
    });

/** The heavy look's style layers beyond labels, arrowheads and curves (INPUT-CATALOG.md, section 3.1). */
async function heavyLook(page) {
    await addTooltips(page);
    await page.evaluate(async () => {
        const el = document.querySelector("graphty-element");
        await el.session.styles.add({
            name: "latency color by number",
            target: "node",
            selector: { match: "everything" },
            encode: { "node.color": { by: "data.id", scale: "linear", palette: "viridis" } },
        });
        await el.session.styles.add({
            name: "latency size by degree",
            target: "node",
            selector: { match: "has", path: "graphty.degree" },
            encode: {
                "node.size": {
                    by: "graphty.degree",
                    stops: [
                        { at: 0, value: 1 },
                        { at: 5, value: 2 },
                        { at: 50, value: 4 },
                    ],
                },
            },
        });
        await el.waitForPainted();
    });
}

// Camera, wheel, key and touch-free inputs again while a force layout runs (state only: every pixel moves).
const RUNNING_IDS = [
    "drag-orbit-3d",
    "drag-pan",
    "wheel-zoom",
    "key-camera-turn-or-pan",
    "key-camera-zoom",
    "pinch-ctrl-wheel",
];
const runningVariants = () =>
    variant(ELEMENT, RUNNING_IDS, "running-layout", "force layout running; camera inputs end on state");

/**
 * Loads the bench page in a new browser: the graph, the look and the hover and pinned looks, settled and painted.
 * @returns the browser (b) and its page
 */
async function loadElement(spec, url, base) {
    const dpr = base.dpr;
    const b = await launch({ width: 1280, height: 1000 }, dpr);
    try {
        const { page } = b;
        await page.goto(url);
        await page.waitForFunction(() => globalThis.B);
        const info = await page.evaluate(() => B.info());
        Object.assign(base, {
            sha: info.build?.sha,
            dirty: info.build?.dirty,
            elementBuilt: info.build?.distBuilt,
            renderer: info.webgl,
            browser: await page.evaluate(() => /Chrome\/([\d.]+)/.exec(navigator.userAgent)?.[1] ?? null),
        });
        checkRenderer(info.webgl);
        const gen = await page.evaluate(([n]) => B.gen(n, 2 * n), [spec.n]);
        base.edges = gen.m;
        const look = base.mode;
        // plain: no style layers. default: graphty-element's default layers (Everything, Selected, Hovered,
        // Pinned) with the hover look. styled: default plus labels and arrowheads. heavy: styled plus curved edges,
        // tooltips, color bound to a number column and size bound to degree (INPUT-CATALOG.md, section 3.1).
        const labelled = look === "styled" || look === "heavy";
        await page.evaluate((o) => B.setup("graphty", o), {
            mode: "plain",
            accel: "on",
            dpr,
            renderPath: spec.path,
            dim: spec.dim,
            labels: labelled,
            arrows: labelled,
            curves: look === "heavy" && spec.dim !== "2d",
        });
        if (look !== "plain")
            await page.evaluate(
                (pinnedStyle) =>
                    document.querySelector("graphty-element").session.config.set({ startingRows: true, pinnedStyle }),
                PINNED_LOOK,
            );
        const load = await page.evaluate(() => B.load());
        if (load.error) throw new Error("load failed: " + load.error);
        if (look === "heavy") await heavyLook(page);
        await page.evaluate(() => B.adapter.settle());
        if (look !== "plain") await addHoverLook(page);
        await page.evaluate(() => document.querySelector("graphty-element").waitForPainted());
        // No blocking GPU readback after each frame while inputs are timed: a reader's page has none. A bench page
        // built before the switch existed keeps it, and the cells say so.
        base.frameReadback = await page.evaluate(() => (B.frameReadback ? B.frameReadback(false) : true));
        base.renderPathDrawn = await page.evaluate(() => document.querySelector("graphty-element").renderPath);
        b.cdp = await b.ctx.newCDPSession(page);
        return b;
    } catch (e) {
        await b.close();
        throw e;
    }
}

/**
 * Runs each cold input (the first of its kind after load) on its own fresh page, with targets found from drawn
 * positions alone: finding them by picking (elementAt) would warm the very path the cold input times.
 */
async function coldPages(list, load, contextOf, base, out) {
    for (const inter of list) {
        let b = null;
        try {
            beat(`loading a fresh page for ${inter.id}`, inter, base);
            b = await load();
            const ctx = await contextOf(b.page);
            ctx.cdp = b.cdp;
            if (ctx.nodes.length < 1) throw new Error("no node drawn in the canvas's middle for a cold input");
            await roundRobin(b.page, ctx, [inter], 1, base, out, b.cdp);
        } catch (e) {
            const err = String(e?.message ?? e)
                .split("\n")[0]
                .slice(0, 200);
            appendFileSync(out, JSON.stringify(row(base, inter, [], 0, { errors: [err] })) + "\n");
        } finally {
            await b?.close();
        }
    }
}

async function elementPage(spec, out) {
    const build = process.env.BENCH_BUILD ?? join(HERE, "builds", process.env.BENCH_LABEL ?? "interaction-latency");
    const server = process.env.BENCH_URL ? null : await serve(build);
    const url = process.env.BENCH_URL ?? `http://127.0.0.1:${server.address().port}/`;
    const t0Page = Date.now();
    const base = {
        surface: "graphty-element",
        tierPage: spec.page,
        path: spec.path,
        dim: spec.dim,
        mode: spec.mode ?? "plain",
        dpr: spec.dpr ?? 1,
        n: spec.n,
        smoke: SMOKE || undefined,
        at: new Date().toISOString(),
        loadavg: loadavg()[0],
        cpus: /Cpus_allowed_list:\s*(\S+)/.exec(readFileSync("/proc/self/status", "utf8"))?.[1],
        caseKey: spec.key,
    };
    let b = null;
    try {
        const cold = wanted(variant(ELEMENT, COLD_ELEMENT, "cold", "first after load"), spec);
        await coldPages(
            cold,
            () => loadElement(spec, url, base),
            (page) => coldContext(page, spec),
            base,
            out,
        );
        beat("loading the page", null, base);
        b = await loadElement(spec, url, base);
        const { page, cdp } = b;
        const look = base.mode;
        const ctx = await pageContext(page, spec);
        ctx.cdp = cdp;
        ctx.hoverRgb = look === "plain" ? null : HOVER_RGB;
        ctx.selRgb = await selectedRgb(page);
        console.log("targets", JSON.stringify({ nodes: ctx.nodes, empty: ctx.empty, edges: ctx.edges }));
        if (ctx.nodes.length < 2 || !ctx.empty) throw new Error("no two pickable nodes or no empty point");
        ctx.refit = async () => {
            await page.evaluate(() => document.querySelector("graphty-element").zoomToFit());
            await camStill(page);
        };
        await roundRobin(page, ctx, wanted(ELEMENT, spec), spec.reps, base, out, cdp);
        await newPhase(ctx);
        await roundRobin(page, ctx, wanted(bursts([60, 120]), spec), spec.reps, base, out, cdp);
        await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await page.mouse.move(ctx.empty.x, ctx.empty.y);
        await newPhase(ctx);
        await roundRobin(page, ctx, wanted(TOUCH, spec), spec.reps, base, out, cdp);
        await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
        if (wanted(TIPS, spec).length) {
            // The heavy look has its tooltips already.
            if (look !== "heavy") await addTooltips(page);
            await newPhase(ctx);
            await roundRobin(page, ctx, wanted(TIPS, spec), spec.reps, base, out);
        }
        if (wanted(LAYOUTS, spec).length) {
            ctx.dirty = true;
            await roundRobin(page, ctx, wanted(LAYOUTS, spec), spec.reps, base, out);
        }
        const running = spec.running === false ? [] : wanted([...RUNNING, ...runningVariants()], spec);
        if (running.length) await runningPhase(page, ctx, running, spec.reps, base, out, cdp);
    } catch (e) {
        appendFileSync(
            out,
            JSON.stringify({ ...base, failure: String(e?.message ?? e).slice(0, 300), errors: b?.errors }) + "\n",
        );
        console.log("failure", e?.message);
        process.exitCode = DIED_EXIT;
    } finally {
        appendFileSync(out, JSON.stringify({ ...base, wall: true, wallMs: Date.now() - t0Page }) + "\n");
        await b?.close();
        server?.close();
    }
}

/**
 * Starts a force layout and runs `list` while it moves. A (re)start scatters the nodes first (the random layout),
 * so the force layout has somewhere to move them from: starting it on a settled drawing moves nothing.
 */
async function runningPhase(page, ctx, list, reps, base, out, cdp) {
    ctx.layoutSeed = 1;
    ctx.restartLayout = () =>
        page.evaluate(async (seed) => {
            const el = document.querySelector("graphty-element");
            await el.setLayout("random", { seed });
            await el.setLayout("ngraph", { seed });
        }, ctx.layoutSeed++);
    await ctx.restartLayout();
    await frames(page, 3);
    // Framed to fit, a 10k-100k graph draws every node under MOVING_MIN_R, so no case found a target and the cells
    // measured nothing. A reader zooms in: stop the element's own framing (a consumer option) and wheel in on the
    // middle, untimed, until some node is drawn that big.
    await page.evaluate(() => (document.querySelector("graphty-element").autoFrame = false));
    await zoomUntilTargets(page, ctx);
    ctx.moving = true;
    STATE_ONLY.add(page);
    await roundRobin(page, ctx, list, reps, base, out, cdp);
    ctx.moving = false;
    STATE_ONLY.delete(page);
    await page.evaluate(() => (document.querySelector("graphty-element").autoFrame = true));
}

/** Untimed: wheels in on the canvas middle, up to 40 ticks, until a node in view is drawn twice MOVING_MIN_R or larger. */
async function zoomUntilTargets(page, ctx) {
    for (let i = 0; i < 40 && !(await nodeTargets(page, 1, 7, 2 * MOVING_MIN_R)).length; i++) {
        await page.mouse.move(ctx.center.x, ctx.center.y);
        await page.mouse.wheel(0, -240);
        await frames(page, 3);
    }
    Object.assign(ctx, await pageContext(page, ctx));
}

/**
 * Whether a layout is still moving nodes: any of 40 drawn nodes moved over three frames while the camera held
 * still. The camera is given ten frames to come to rest (inertia from the last input); one still moving after that
 * is the element framing a moving layout, which counts as moving.
 */
async function layoutMoving(page) {
    return page.evaluate(async () => {
        const el = document.querySelector("graphty-element");
        const raf = () => new Promise((r) => requestAnimationFrame(r));
        const all = el.session.data.nodes();
        const step = Math.max(1, Math.floor(all.length / 40));
        const ids = all.filter((_, i) => i % step === 0).map((n) => n.id);
        const where = () => ids.map((id) => el.nodeScreenPosition(id)).map((p) => (p ? [p.x, p.y] : null));
        const cam = () => JSON.stringify(el.getCameraState());
        let c = cam();
        let same = 0;
        for (let i = 0; i < 10 && same < 2; i++) {
            await raf();
            same = cam() === c ? same + 1 : 0;
            c = cam();
        }
        if (same < 2) return true;
        const a = where();
        for (let i = 0; i < 3; i++) await raf();
        if (cam() !== c) return true;
        const b = where();
        return a.some((p, i) => p && b[i] && Math.hypot(p[0] - b[i][0], p[1] - b[i][1]) > 0.5);
    });
}

/** Untimed: until no layout moves the drawing, up to 100 checks (a restarted force layout settling). */
async function layoutStill(page) {
    for (let i = 0; i < 100; i++) if (!(await layoutMoving(page))) return true;
    return false;
}

/** What the page holds that makes a case slower: style layers, panels open, attribute columns, the selection. */
const pageState = (page) =>
    page.evaluate(() => {
        const el = document.querySelector("graphty-element");
        const n0 = el.session.data.nodes()[0];
        const shown = (sel) => [...document.querySelectorAll(sel)].some((d) => d.getClientRects().length > 0);
        return {
            styleLayers: el.session.styles.list().length,
            attributes: n0 ? Object.keys(n0.data ?? n0).length : 0,
            selected: el.session.selection.nodes.length,
            layout: el.layout ?? null,
            panels: ["Table", "Timeline", "Legend"].filter((p) => shown(`section[aria-label="${p}"]`)),
        };
    });

// What decides where things are drawn: the camera, and the element's box (a panel opening beside the canvas moves
// every node on screen without moving the camera).
const camOf = (page) =>
    page.evaluate(() => {
        const el = document.querySelector("graphty-element");
        const r = el.getBoundingClientRect();
        return JSON.stringify([el.getCameraState(), r.left, r.top, r.width, r.height]);
    });

async function pageContext(page, spec) {
    const cam = await camOf(page);
    const nodes = await nodeTargets(page, 2);
    // A moving layout is zoomed in until its nodes are big enough to press, and its edges may then cover every point.
    const empty = (await emptyPoint(page)) ?? (spec.moving ? await emptyPoint(page, true) : null);
    const edges = await edgeTargets(page, 2);
    const center = await page.evaluate(() => {
        const r = document.querySelector("graphty-element").getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    // A point in the viewport outside the element, when there is one (the bench page leaves a margin).
    const outside = await page.evaluate(() => {
        const r = document.querySelector("graphty-element").getBoundingClientRect();
        const pts = [
            { x: r.right + 20, y: r.top + 20 },
            { x: r.left + 20, y: r.bottom + 20 },
            { x: r.left - 20, y: r.top + 20 },
            { x: r.left + 20, y: r.top - 20 },
        ];
        return pts.find((p) => p.x > 0 && p.y > 0 && p.x < innerWidth && p.y < innerHeight) ?? null;
    });
    const rect = await elementRect(page);
    return { nodes, empty, edges, center, cam, outside, rect, dim: spec.dim, n: spec.n };
}

/**
 * Which way a drag of `moves` steps of `step` px from `from` along `axis` ("x" or "y") goes: the repetition's
 * alternating way while the whole drag stays inside the canvas with a 30 px margin, else the other way. A pointer
 * dragged off the canvas (onto the app's header) moves nothing, so a drag that cannot stay inside either way is a
 * set-up error, never a timeout at the cap.
 */
function inCanvas(ctx, from, axis, step, moves, rep) {
    const r = ctx.rect;
    if (!r) return rep % 2 ? -1 : 1;
    const [lo, hi] = axis === "x" ? [r.left + 30, r.right - 30] : [r.top + 30, r.bottom - 30];
    const end = (dir) => from[axis] + dir * step * moves;
    for (const dir of rep % 2 ? [-1, 1] : [1, -1]) if (end(dir) >= lo && end(dir) <= hi) return dir;
    throw new Error("set-up: the pointer left the canvas (no drag direction stays inside it)");
}

/**
 * Targets for a cold input, from drawn positions alone (no picking): the three nodes in the canvas's middle with the
 * most room around them (the nearest other node's center farthest beyond their edge), and, as the empty point, a point outside the element (the
 * pointer starts there, so its first move onto the node is the first pick). Clicking empty canvas is skipped.
 */
async function coldContext(page, spec) {
    const found = await page.evaluate(() => {
        const el = document.querySelector("graphty-element");
        const r = el.getBoundingClientRect();
        const pts = [];
        for (const n of el.session.data.nodes()) {
            const p = el.nodeScreenPosition(n.id);
            if (p?.visible) pts.push({ id: String(n.id), x: p.x, y: p.y, rad: p.radius ?? 5 });
        }
        const cell = 40;
        const grid = new Map();
        const key = (x, y) => `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
        for (const p of pts) {
            const k = key(p.x, p.y);
            if (!grid.has(k)) grid.set(k, []);
            grid.get(k).push(p);
        }
        // How far the nearest other node's center is beyond this node's edge (80 px or more counts as 80).
        const clearance = (p) => {
            const gx = Math.floor(p.x / cell),
                gy = Math.floor(p.y / cell);
            let d = 80;
            for (let dx = -2; dx <= 2; dx++)
                for (let dy = -2; dy <= 2; dy++)
                    for (const q of grid.get(`${gx + dx},${gy + dy}`) ?? [])
                        if (q !== p) d = Math.min(d, Math.hypot(q.x - p.x, q.y - p.y) - p.rad);
            return d;
        };
        const mid = (p) => p.x > 0.2 * r.width && p.x < 0.8 * r.width && p.y > 0.2 * r.height && p.y < 0.8 * r.height;
        // The three clearest (a diagram of large nodes side by side has none 30 px clear). One under 4 px clear is
        // crowded (every node in the middle of a 100,000-node page, issue #11923): another node may be drawn over its
        // center, so the cold input counts whichever node the element's own pick finds at that point.
        const ranked = pts
            .filter((p) => mid(p))
            .map((p) => ({ p, c: clearance(p) }))
            .sort((a, b) => b.c - a.c);
        const nodes = [];
        for (const { p, c } of ranked) {
            if (nodes.length >= 3) break;
            const top = document.elementFromPoint(r.left + p.x, r.top + p.y);
            if (top === el || el.contains(top))
                nodes.push({ id: p.id, x: r.left + p.x, y: r.top + p.y, ...(c < 4 && { crowded: true }) });
        }
        const outs = [
            { x: r.left + 20, y: r.top - 10 },
            { x: r.right + 20, y: r.top + 20 },
            { x: r.left - 10, y: r.top + 20 },
            { x: r.left + 20, y: r.bottom + 10 },
        ];
        const outside = outs.find((p) => p.x > 0 && p.y > 0 && p.x < innerWidth && p.y < innerHeight) ?? { x: 1, y: 1 };
        return { nodes, outside, center: { x: r.left + r.width / 2, y: r.top + r.height / 2 } };
    });
    return {
        ...found,
        empty: found.outside,
        edges: [],
        cam: await camOf(page),
        rect: await elementRect(page),
        dim: spec.dim,
        n: spec.n,
        cold: true,
    };
}

// ------------------------------------------------------------------ the graphty app

/**
 * A G(n, 2n) GraphML file shaped like staff-50k.graphml (name, dept), plus a number (score) to bind a style to and
 * a year to step a timeline through. Seeded: every run writes the same file. With `yed`, every node also carries
 * yEd graphics (a fill color and shape by dept), which the app turns into file styles with ?features=file-styles.
 */
function writeGraph(n, file, yed = false) {
    let a = 79 >>> 0;
    const rnd = () => {
        a = (a * 1664525 + 1013904223) >>> 0;
        return a / 4294967296;
    };
    const depts = ["Facilities", "Research", "Finance", "Library", "Legal", "Grants", "Payroll", "Security"];
    const lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<graphml xmlns="http://graphml.graphdrawing.org/xmlns" xmlns:y="http://www.yworks.com/xml/graphml">',
        ...(yed ? ['<key id="g" for="node" yfiles.type="nodegraphics"/>'] : []),
        '<key id="name" for="node" attr.name="name" attr.type="string"/>',
        '<key id="dept" for="node" attr.name="dept" attr.type="string"/>',
        '<key id="score" for="node" attr.name="score" attr.type="double"/>',
        '<key id="year" for="node" attr.name="year" attr.type="int"/>',
        '<graph id="G" edgedefault="undirected">',
    ];
    for (let i = 0; i < n; i++) {
        const d = depts[Math.floor(rnd() * depts.length)];
        const s = (rnd() * 100).toFixed(2);
        const y = 2000 + Math.floor(rnd() * 20);
        const k = depts.indexOf(d);
        const gfx = yed
            ? `<data key="g"><y:ShapeNode><y:Fill color="${YED_FILLS[k]}"/><y:Shape type="${k % 2 ? "ellipse" : "roundrectangle"}"/></y:ShapeNode></data>`
            : "";
        lines.push(
            `<node id="n${i}">${gfx}<data key="name">Person ${i}</data><data key="dept">${d}</data><data key="score">${s}</data><data key="year">${y}</data></node>`,
        );
    }
    const seen = new Set();
    while (seen.size < 2 * n) {
        const s = Math.floor(rnd() * n);
        const t = (s + 1 + Math.floor(rnd() * 200)) % n;
        const k = s < t ? `${s},${t}` : `${t},${s}`;
        if (seen.has(k)) continue;
        seen.add(k);
        lines.push(`<edge source="n${s}" target="n${t}"/>`);
    }
    lines.push("</graph>", "</graphml>");
    writeFileSync(file, lines.join("\n") + "\n");
}

const YED_FILLS = ["#E8A33D", "#3D8FE8", "#5BBE6A", "#C7563F", "#8E6BD1", "#3FB7B0", "#D16BA5", "#7F8C8D"];
const genFile = (n, dir, yed = false) => {
    const f = join(dir, `latency-${K(n)}${yed ? "-yed" : ""}.graphml`);
    if (!existsSync(f)) writeGraph(n, f, yed);
    return f;
};

const GRAPHS = {
    lesmis: { label: "Les Miserables (sample)", open: (page) => openSample(page, "Les Miserables") },
    "yed-live": {
        label: "yEd Live WaveNet (file)",
        open: (page) =>
            openFile(page, process.env.LAT_YED_LIVE ?? join(REPO, "graphty/public/samples/programs/yed-live.graphml")),
    },
    "staff-50k": {
        label: "staff-50k.graphml (file)",
        open: (page) => openFile(page, join(FILES, "staff-50k.graphml")),
    },
    ...Object.fromEntries(
        [1000, 5000, 10000, 50000, 100000].map((n) => [
            `gen-${K(n)}`,
            { label: `generated ${K(n)} (file)`, open: (page, dir) => openFile(page, genFile(n, dir)), time: true },
        ]),
    ),
    ...Object.fromEntries(
        [1000, 10000, 50000].map((n) => [
            `gen-${K(n)}-yed`,
            {
                label: `generated ${K(n)} with yEd styles (file)`,
                open: (page, dir) => openFile(page, genFile(n, dir, true)),
            },
        ]),
    ),
};

// Opening is timed from the real click that opens the graph (the sample's card, or the file chooser's button: the
// last press before the graph draws) to the first frame that draws its nodes (graph-first-frame from a
// graphty-element that was not on the page when the watch began: never the start page's own hero graph), and to the
// settled picture: one cold row per page.
async function watchOpen(page) {
    await page.evaluate(() => {
        const o = (globalThis.__open = { first: null, input: null });
        addEventListener(
            "pointerdown",
            (e) => {
                if (o.first === null) o.input = e.timeStamp;
            },
            { capture: true },
        );
        const there = new Set(document.querySelectorAll("graphty-element"));
        const hook = () => {
            if (o.first !== null) return;
            for (const el of document.querySelectorAll("graphty-element"))
                if (!there.has(el)) {
                    there.add(el);
                    el.addEventListener("graph-first-frame", () => (o.first ??= performance.now()), { once: true });
                }
            requestAnimationFrame(hook);
        };
        hook();
    });
}

async function openSample(page, sample) {
    await page.getByRole("button", { name: "Samples", exact: true }).click();
    await page.getByRole("button", { name: new RegExp(`^Open the ${sample} sample: `) }).click();
    await page.getByRole("treeitem", { name: /^Everything, .*\b[1-9][\d,]* nodes?\b/ }).waitFor();
}

async function openFile(page, file) {
    if (!existsSync(file)) throw new Error(`no file ${file}`);
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: /^Open a file/ }).click();
    await (await chooser).setFiles(file);
    await page.getByRole("treeitem", { name: /^Everything, .*\b[1-9][\d,]* nodes?\b/ }).waitFor();
}

// Untimed: waits for the settled picture; a picture still changing after the element's own wait (a layout still
// running, labels redrawing) is let go rather than failing the case.
const stable = (page) =>
    page.evaluate(() =>
        document
            .querySelector("graphty-element")
            .waitForStableFrame()
            .catch(() => {}),
    );
const INSPECTOR = `document.querySelector('[aria-label="Inspector"] [role=heading][aria-level="2"]')?.textContent ?? ''`;
const TREE_COUNT = `document.querySelectorAll('[role=tree][aria-label="Style layers"] [role=treeitem]').length`;
const TABLE = `document.querySelector('section[aria-label="Table"]')`;
const TABLE_FIRST_ROW = `[...(${TABLE}?.querySelectorAll('[role=grid] [role=row]') ?? [])].slice(1, 6).map((r) => r.textContent).join('|')`;

/** Sets the app's Focus selected box, in the Views place's Cameras section, then goes back to the Graph place. */
async function setFocusSelected(page, on) {
    const rail = page.getByRole("toolbar", { name: "Places" });
    await rail.getByRole("button", { name: "Views", exact: true }).click();
    await page.getByRole("checkbox", { name: "Focus selected" }).setChecked(on);
    await rail.getByRole("button", { name: "Graph", exact: true }).click();
    await frames(page, 5);
}

/** Selects a node and opens the Inspector's Style tab, which then stays open for every node selected after. */
async function openStyleTab(page, ctx) {
    await clickEmptyUntimed(page, ctx);
    await selectUntimed(page, nodeAt(ctx, 0));
    await page
        .getByRole("complementary", { name: "Inspector" })
        .getByRole("tab", { name: "Style", exact: true })
        .click();
    await stable(page);
    await page.keyboard.press("Escape");
    await clickEmptyUntimed(page, ctx);
}

/**
 * Turns the accessible node list off again after a node-list case, and gives back `out`. Left on, every later input
 * on the page runs with one list option per node in the DOM while its cell still says "default".
 */
async function nodeListOff(page, out) {
    await page.evaluate(() => {
        document.querySelector("graphty-element").accessibleNodeList = false;
    });
    await until(page, "!el.shadowRoot.querySelector('[part~=node-list]')", {}, 120);
    await frames(page, 3);
    return out;
}

const undoUntimed = async (page, ctx) => {
    await page.keyboard.press("Escape");
    await clickEmptyUntimed(page, ctx);
    await page.keyboard.press("Control+z");
    await page.evaluate(() => document.querySelector("graphty-element").waitForPainted());
    await frames(page, 3);
};

/** The Everything row's Style panel. */
async function everythingStyle(page) {
    await page.getByRole("treeitem", { name: /^Everything,/ }).click();
    const tab = page.getByRole("complementary", { name: "Inspector" }).getByRole("tab", { name: "Style", exact: true });
    if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
}

/** Clicks a control (located by Playwright) as the timed input. */
async function clickTimed(page, locator, spec) {
    // A control that just appeared can still be moving: Analyze's Run row grows the popover over the toolbar, and
    // the popover is placed again (37 px higher) a frame later. Aimed before that, the click lands on the toolbar and
    // closes the popover. So the box is read until it holds still across two frames.
    let box = null;
    for (let tries = 0; ; tries++) {
        const prev = box;
        box = await locator.boundingBox();
        if (!box) throw new Error("the control is not on screen");
        if (prev && ["x", "y", "width", "height"].every((k) => Math.abs(prev[k] - box[k]) < 0.5)) break;
        if (tries === 30) throw new Error("set-up: the control never held still for two frames");
        await frames(page, 2);
    }
    const x = box.x + box.width / 2,
        y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await frames(page, 2);
    return timed(page, { type: "pointerdown", ...spec }, () => page.mouse.click(x, y));
}

const APP = [
    ...[
        "hover-node",
        "pointer-leaves-node",
        "hover-edge",
        "click-empty-deselect",
        "click-select-edge",
        "ctrl-click-toggle-node",
        "key-camera-turn-or-pan",
        "key-camera-zoom",
    ].map((id) => ({ ...ELEMENT.find((i) => i.id === id) })),
    {
        id: "app-click-select-node",
        name: "Click a node (selection drawn; Focus selected glide starts)",
        async run(page, ctx, rep) {
            const t = nodeAt(ctx, rep % 2);
            await clickEmptyUntimed(page, ctx);
            await stable(page);
            await hoverUntimed(page, t);
            await frames(page, 3);
            return timed(page, { type: "pointerdown", cond: SEL_IS, params: { id: t.id }, pix: at(t, 40, 40) }, () =>
                clickHere(page),
            );
        },
    },
    {
        id: "app-click-inspector",
        name: "Click a node, with another selected, until the Inspector heading names it",
        async run(page, ctx, rep) {
            // The Inspector keeps the last node after the selection clears, so the other node is selected first and
            // the heading must change from its name to this one's.
            const [t, other] = nodePair(ctx, rep, true);
            await clickEmptyUntimed(page, ctx);
            await selectUntimed(page, other);
            await stable(page);
            const u = await whereIs(page, t.id);
            await hoverUntimed(page, u);
            await frames(page, 3);
            const before = await page.evaluate(`(() => ${INSPECTOR})()`);
            return timed(
                page,
                {
                    type: "pointerdown",
                    cond: `${SEL_IS} && (${INSPECTOR}) !== p.before`,
                    params: { id: u.id, before },
                    pix: at(u, 40, 40),
                },
                () => clickHere(page),
            );
        },
    },
    {
        id: "app-click-glide-settled",
        name: "Click a node until the Focus selected glide has settled (an animation's length, not input latency)",
        animation: true,
        async run(page, ctx, rep) {
            await clickEmptyUntimed(page, ctx);
            await stable(page);
            const u = (await nodeTargets(page, 2))[rep % 2] ?? nodeAt(ctx, rep % 2);
            await hoverUntimed(page, u);
            await frames(page, 3);
            const r = await timed(
                page,
                { type: "pointerdown", cond: SEL_IS, params: { id: u.id }, pix: at(u, 40, 40), settle: "camera" },
                () => clickHere(page),
            );
            ctx.dirty = true;
            return r;
        },
    },
    {
        id: "app-shift-click-add",
        name: "Shift-click a second node (Inspector shows the summary)",
        async run(page, ctx) {
            const [a, b] = nodePair(ctx);
            await clickEmptyUntimed(page, ctx);
            await selectUntimed(page, a);
            await stable(page);
            const u = await whereIs(page, b.id);
            await page.keyboard.down("Shift");
            await hoverUntimed(page, u);
            await frames(page, 3);
            const r = await timed(
                page,
                {
                    type: "pointerdown",
                    cond: "el.session.selection.has(p.a) && el.session.selection.has(p.b)",
                    params: { a: a.id, b: b.id },
                    pix: at(u, 40, 40),
                },
                () => clickHere(page),
            );
            await page.keyboard.up("Shift");
            return r;
        },
    },
    {
        id: "app-escape-deselect",
        name: "Escape clears the selection",
        async run(page, ctx, rep) {
            const t = nodeAt(ctx, rep % 2);
            await selectUntimed(page, t);
            await stable(page);
            const u = await whereIs(page, t.id);
            return timed(
                page,
                { type: "keydown", cond: "el.session.selection.nodes.length === 0", pix: at(u, 40, 40) },
                () => page.keyboard.press("Escape"),
            );
        },
    },
    {
        id: "app-right-click-menu",
        name: "Right-click a node until the canvas menu shows (DOM)",
        async run(page, ctx, rep) {
            const t = nodeAt(ctx, rep % 2);
            await clickEmptyUntimed(page, ctx);
            await hoverUntimed(page, t);
            const r = await timed(
                page,
                {
                    type: "pointerdown",
                    cond: "[...document.querySelectorAll('[role=menu]')].some((m) => m.offsetParent !== null && m.querySelector('[role^=menuitem]'))",
                },
                () => page.mouse.click(t.x, t.y, { button: "right" }),
            );
            await page.keyboard.press("Escape");
            await frames(page, 5);
            return r;
        },
    },
    {
        id: "app-select-all",
        name: "Ctrl+A selects every node",
        async run(page, ctx) {
            await clickEmptyUntimed(page, ctx);
            await frames(page, 3);
            const r = await timed(
                page,
                {
                    type: "keydown",
                    // Every node, or as many as the selection holds (its cap).
                    cond: "el.session.selection.nodes.length >= Math.min(p.n, el.session.selection.cap ?? Infinity)",
                    params: { n: ctx.nodeCount },
                    // The whole canvas: an earlier case may have left the first target drawn as it is selected.
                    pix: "all",
                },
                () => page.keyboard.press("Control+a"),
            );
            await page.keyboard.press("Escape");
            await until(page, "el.session.selection.nodes.length === 0");
            return r;
        },
    },
    {
        id: "app-grow-neighborhood",
        name: "G grows the selection to the neighborhood",
        async run(page, ctx, rep) {
            await clickEmptyUntimed(page, ctx);
            await selectUntimed(page, nodeAt(ctx, rep % 2));
            await stable(page);
            return timed(page, { type: "keydown", cond: "el.session.selection.nodes.length > 1", pix: "all" }, () =>
                page.keyboard.press("g"),
            );
        },
    },
    {
        id: "app-fit-graph",
        name: "0 fits the graph (first moved frame; settled)",
        async run(page, ctx) {
            await page.mouse.move(ctx.center.x, ctx.center.y);
            await page.mouse.wheel(0, -360);
            await stable(page);
            await camStill(page);
            await clickEmptyUntimed(page, ctx);
            const r = await timed(page, { type: "keydown", cond: CAM_MOVED, pix: "all", settle: true }, () =>
                page.keyboard.press("0"),
            );
            ctx.dirty = true;
            return r;
        },
    },
    {
        id: "app-switch-dimension",
        name: "5 switches 2D and 3D (dimension changed and drawn; settled)",
        async run(page, ctx) {
            await stable(page);
            await clickEmptyUntimed(page, ctx);
            const before = await page.evaluate(
                () => document.querySelector("graphty-element").session.layout.dimension,
            );
            const r = await timed(
                page,
                {
                    type: "keydown",
                    cond: "el.session.layout.dimension !== p.before",
                    params: { before },
                    pix: "all",
                    settle: true,
                },
                () => page.keyboard.press("5"),
            );
            await stable(page);
            // Back to the page's own dimension, untimed: the inputs after this one assume it.
            await page.keyboard.press("5");
            await until(page, "el.session.layout.dimension === p.before", { before });
            await stable(page);
            ctx.dirty = true;
            return r;
        },
    },
    {
        id: "app-table-open",
        name: "Shift+T opens the table (first data row shown, and the canvas redrawn at its new size)",
        async run(page, ctx) {
            await clickEmptyUntimed(page, ctx);
            const size = await page.evaluate(() => globalThis.__lat.canvasSize());
            const r = await timed(
                page,
                {
                    type: "keydown",
                    cond: `!!${TABLE}?.querySelector('[role=gridcell], [role=cell]') && globalThis.__lat.canvasSize() !== p.size`,
                    params: { size },
                    pix: "all",
                },
                () => page.keyboard.press("Shift+T"),
            );
            await page.keyboard.press("Shift+T");
            await until(page, `!${TABLE}`);
            await stable(page);
            return r;
        },
    },
    {
        id: "app-table-sort",
        name: "Click a number column header to sort (first rows change; DOM)",
        async run(page, ctx) {
            await clickEmptyUntimed(page, ctx);
            if (!(await page.evaluate(`!!${TABLE}`))) await page.keyboard.press("Shift+T");
            await until(page, `!!${TABLE}?.querySelector('[role=gridcell]')`);
            // A number column: clicking its header sorts highest first (a text column's click keeps the order).
            const header = page
                .getByRole("region", { name: "Table" })
                .getByRole("button", { name: /^number\b/ })
                .first();
            if (!(await header.count())) return { skip: "the table has no number column" };
            const before = await page.evaluate(TABLE_FIRST_ROW);
            const r = await clickTimed(page, header, { cond: `${TABLE_FIRST_ROW} !== p.before`, params: { before } });
            return r;
        },
    },
    {
        id: "app-table-row-select",
        name: "Click a table row to select its node (selection state; the node may be off screen)",
        async run(page, ctx, rep) {
            await clickEmptyUntimed(page, ctx);
            if (!(await page.evaluate(`!!${TABLE}`))) await page.keyboard.press("Shift+T");
            await until(page, `!!${TABLE}?.querySelector('[role=gridcell]')`);
            const cell = page
                .getByRole("region", { name: "Table" })
                .getByRole("row")
                .nth(2 + (rep % 3))
                .getByRole("gridcell")
                .first();
            const r = await clickTimed(page, cell, { cond: "el.session.selection.nodes.length === 1" });
            await page.keyboard.press("Escape");
            await page.keyboard.press("Shift+T");
            await until(page, `!${TABLE}`);
            await stable(page);
            return r;
        },
    },
    {
        id: "app-quick-actions",
        name: "Ctrl+K opens the quick actions palette (DOM)",
        async run(page, ctx) {
            await clickEmptyUntimed(page, ctx);
            const r = await timed(
                page,
                {
                    type: "keydown",
                    cond: "[...document.querySelectorAll('[role=dialog]')].some((d) => d.offsetParent !== null || d.getClientRects().length)",
                },
                () => page.keyboard.press("Control+k"),
            );
            await page.keyboard.press("Escape");
            await until(
                page,
                "![...document.querySelectorAll('[role=dialog]')].some((d) => d.getClientRects().length)",
            );
            return r;
        },
    },
    {
        id: "app-find-keystroke",
        name: "Typing one character in Find updates the results (DOM)",
        async run(page, ctx) {
            await clickEmptyUntimed(page, ctx);
            await page.keyboard.press("/");
            const box = page.getByRole("combobox", { name: "Find" });
            await box.waitFor();
            await box.fill("");
            await frames(page, 5);
            const r = await timed(
                page,
                { type: "keydown", cond: "!!document.querySelector('[aria-label=\"Find results\"] [role=option]')" },
                () => page.keyboard.press(ctx.findChar),
            );
            await box.fill("");
            await page.keyboard.press("Escape");
            await frames(page, 5);
            return r;
        },
    },
    {
        id: "app-rail-data",
        name: "Click the Data place in the rail (DOM)",
        async run(page) {
            const data = page
                .getByRole("toolbar", { name: "Places" })
                .getByRole("button", { name: "Data", exact: true });
            const r = await clickTimed(page, data, {
                cond: "!!document.querySelector('[aria-label=\"Data place\"]')?.getClientRects().length",
            });
            await page
                .getByRole("toolbar", { name: "Places" })
                .getByRole("button", { name: "Graph", exact: true })
                .click();
            await stable(page);
            return r;
        },
    },
    {
        id: "app-restyle-color",
        name: "Set the Everything layer's node color (Enter until the node is drawn in it)",
        async run(page, ctx) {
            // The pointer off every node, so the Hovered layer decides nothing below.
            await page.mouse.move(emptyAt(ctx).x, emptyAt(ctx).y);
            await until(page, "el.session.selection.hovered === null");
            // Always a color the node is not drawn in now.
            const now = await page.evaluate(
                `(() => { const el = document.querySelector("graphty-element"); return ${COLOR_OF(nodeAt(ctx, 0).id)}; })()`,
            );
            const [color, hex] = now === "#FF0000" ? ["blue", "#0000FF"] : ["red", "#FF0000"];
            // A layer above Everything (a file's styles) decides this node's color: the restyle draws no change.
            const decidedBy = await page.evaluate((id) => {
                const st = document.querySelector("graphty-element").session.styles;
                const c = st.explain({ node: id }).channels.find((x) => x.channel === "node.color");
                return c ? (st.get(c.layerId)?.name ?? null) : null;
            }, nodeAt(ctx, 0).id);
            if (decidedBy && decidedBy !== "Everything")
                return { skip: `the ${decidedBy} layer, above Everything, decides the node's color` };
            await everythingStyle(page);
            const field = page.getByRole("textbox", { name: /^Node color/ });
            await field.click();
            await field.fill(color);
            const t = await whereIs(page, nodeAt(ctx, 0).id);
            await frames(page, 3);
            // The new color at the node, wherever it is drawn this frame: a box that stays put cannot settle while
            // a layout still moves the nodes (a graph just opened), and its change would be the layout's.
            const look = { id: nodeAt(ctx, 0).id, rgb: hex === "#FF0000" ? [255, 0, 0] : [0, 0, 255], w: 16, h: 16 };
            const moving = await layoutMoving(page);
            const r = await timed(
                page,
                {
                    type: "keydown",
                    cond: `${COLOR_OF(nodeAt(ctx, 0).id)} === p.hex`,
                    params: { hex },
                    ...(moving ? { look } : { pix: at(t, 8, 8), look }),
                },
                () => page.keyboard.press("Enter"),
            );
            await stable(page);
            return r;
        },
    },
    {
        id: "app-undo",
        name: "Ctrl+Z undoes the last color change",
        async run(page, ctx) {
            await everythingStyle(page);
            const field = page.getByRole("textbox", { name: /^Node color/ });
            await field.click();
            await field.fill("green");
            await page.keyboard.press("Enter");
            await stable(page);
            const changed = await page.evaluate(
                `(() => { const el = document.querySelector("graphty-element"); return ${COLOR_OF(nodeAt(ctx, 0).id)}; })()`,
            );
            await clickEmptyUntimed(page, ctx);
            const t = await whereIs(page, nodeAt(ctx, 0).id);
            await frames(page, 3);
            const r = await timed(
                page,
                {
                    type: "keydown",
                    cond: `${COLOR_OF(nodeAt(ctx, 0).id)} !== p.changed`,
                    params: { changed },
                    pix: at(t, 8, 8),
                },
                () => page.keyboard.press("Control+z"),
            );
            await stable(page);
            return r;
        },
    },
    ...["drag-node-start", "drag-node", "drop-node", "drag-orbit-3d", "drag-pan", "wheel-zoom", "pinch-ctrl-wheel"].map(
        (id) => ({
            ...ELEMENT.find((i) => i.id === id),
        }),
    ),
];

// ------------------------------------------------------------------ the rest of the app's inputs (catalog 2.9 to 2.15)

const SHOWN = (sel) =>
    `[...document.querySelectorAll(${JSON.stringify(sel)})].some((d) => d.getClientRects().length > 0)`;
const MENU_SHOWN =
    "[...document.querySelectorAll('[role=menu]')].some((m) => m.offsetParent !== null && m.querySelector('[role^=menuitem]'))";
const DIALOG_SHOWN = SHOWN("[role=dialog]");
// The Analyze popover (its dropdown, not the toolbar button of the same name) with its content drawn.
// The Mode pop-over with its modes drawn (the pop-over and its radio group are both named Mode).
const MODE_SHOWN =
    "[...document.querySelectorAll('[aria-label=\"Mode\"]')].some((d) => d.getClientRects().length > 0 && !!d.querySelector('input[type=radio]'))";
const ANALYZE_SHOWN =
    "[...document.querySelectorAll('[aria-label=\"Analyze\"]')].some((d) => d.getClientRects().length > 0 && !!d.querySelector('input, [role=option]'))";
const FOCUSED = "(document.activeElement?.getAttribute('aria-label') ?? '') + '|' + (document.activeElement?.id ?? '')";
const nodeColor = (page, id) =>
    page.evaluate(`(() => { const el = document.querySelector("graphty-element"); return ${COLOR_OF(id)}; })()`);

/** Escape until no dialog or menu is left open (untimed). */
async function dismiss(page) {
    for (let i = 0; i < 3; i++) {
        if (!(await page.evaluate(`${DIALOG_SHOWN} || ${MENU_SHOWN} || ${ANALYZE_SHOWN} || ${MODE_SHOWN}`))) return;
        await page.keyboard.press("Escape");
        await frames(page, 3);
    }
}

/**
 * Opens Layout and the form of the layout whose row name matches `row` (untimed), and returns its Apply button. The
 * form opens in a pop-over of its own beside the list, named for the layout, so Apply is found in the form. The list
 * stays open beside a form, so a second call picks another row in it.
 */
async function layoutApply(page, row) {
    const list = page.getByRole("listbox", { name: "Layouts" });
    if (!(await list.isVisible())) await page.getByRole("button", { name: "Layout", exact: true }).click();
    await list.getByRole("option", { name: row }).click();
    // "Applied" (disabled) when the graph is drawn with that layout already.
    const apply = page.getByRole("form").getByRole("button", { name: /^Appl(y|ied)$/ });
    await apply.waitFor();
    return apply;
}

/** A key on the focused canvas until a DOM condition holds, then closed again. */
const appKey = (id, name, key, cond, opts = {}) => ({
    id,
    name,
    async run(page, ctx, rep) {
        await clickEmptyUntimed(page, ctx);
        if (opts.select) await selectUntimed(page, nodeAt(ctx, rep % 2));
        const before = await page.evaluate(`(() => ${opts.before ?? "null"})()`);
        const r = await timed(page, { type: "keydown", cond, params: { before } }, () => page.keyboard.press(key));
        if (r.timeout && opts.skipOnTimeout) return { skip: opts.skipOnTimeout };
        await dismiss(page);
        if (opts.after) await opts.after(page);
        await clickEmptyUntimed(page, ctx);
        return r;
    },
});

/** Opens quick actions and types `words` (untimed); the palette is left open. */
async function quickActions(page, ctx, words) {
    await clickEmptyUntimed(page, ctx);
    await page.keyboard.press("Control+k");
    await until(page, DIALOG_SHOWN + " || " + SHOWN("[role=listbox]"));
    await page.keyboard.type(words);
    await frames(page, 5);
}

const PALETTE_OPTIONS = `[...document.querySelectorAll('[role=listbox] [role=option]')].filter((o) => o.getClientRects().length).map((o) => o.textContent).join('|')`;

const APP_MORE = [
    ...[
        ["app-right-click-edge-menu", "edge"],
        ["app-right-click-empty-menu", "empty"],
    ].map(([id, what]) => ({
        id,
        name: `Right-click ${what === "edge" ? "an edge" : "empty canvas"} until its canvas menu shows (DOM)`,
        async run(page, ctx) {
            const p = what === "edge" ? ctx.edges[0] : ctx.empty;
            if (!p) return { skip: "no point of an edge clear of nodes" };
            await clickEmptyUntimed(page, ctx);
            await page.mouse.move(p.x, p.y);
            await frames(page, 3);
            const r = await timed(page, { type: "pointerdown", cond: MENU_SHOWN }, () =>
                page.mouse.click(p.x, p.y, { button: "right" }),
            );
            await dismiss(page);
            return r;
        },
    })),
    appKey(
        "app-shift-f10-menu",
        "Shift+F10 on the focused canvas opens the canvas menu (DOM)",
        "Shift+F10",
        MENU_SHOWN,
        {
            select: true,
        },
    ),
    {
        id: "app-menu-clear-selection",
        name: "Canvas menu > Clear selection (the Selected look drawn gone)",
        async run(page, ctx, rep) {
            const t = nodeAt(ctx, rep % 2);
            await clickEmptyUntimed(page, ctx);
            await selectUntimed(page, t);
            await stable(page);
            const u = await whereIs(page, t.id);
            await page.mouse.click(emptyAt(ctx).x, emptyAt(ctx).y, { button: "right" });
            const item = page.getByRole("menuitem", { name: /^Clear selection/ });
            await item.waitFor();
            const r = await clickTimed(page, item, {
                cond: "el.session.selection.nodes.length === 0",
                pix: at(u, 40, 40),
            });
            await dismiss(page);
            return r;
        },
    },
    {
        id: "app-menu-fit",
        name: "Canvas menu > Fit (first moved frame; settled)",
        async run(page, ctx) {
            await clickEmptyUntimed(page, ctx);
            await page.mouse.move(ctx.center.x, ctx.center.y);
            await page.mouse.wheel(0, -360);
            await stable(page);
            await camStill(page);
            const empty = await emptyPoint(page);
            if (!empty) return { skip: "no empty point after zooming in" };
            await page.mouse.click(empty.x, empty.y, { button: "right" });
            const item = page.getByRole("menuitem", { name: /^Fit$|^Fit\b(?! selection)/ }).first();
            await item.waitFor();
            const r = await clickTimed(page, item, { cond: CAM_MOVED, pix: "all", settle: true });
            ctx.dirty = true;
            return r;
        },
    },
    {
        id: "app-fit-selection",
        name: "F fits the selection (first moved frame; settled)",
        async run(page, ctx, rep) {
            await clickEmptyUntimed(page, ctx);
            await selectUntimed(page, nodeAt(ctx, rep % 2));
            await stable(page);
            await camStill(page);
            await page.mouse.move(ctx.center.x, ctx.center.y);
            await page.mouse.wheel(0, 480);
            await camStill(page);
            const r = await timed(page, { type: "keydown", cond: CAM_MOVED, pix: "all", settle: true }, () =>
                page.keyboard.press("f"),
            );
            ctx.dirty = true;
            return r;
        },
    },
    {
        id: "app-auto-rotate",
        name: "9 starts auto-rotate (first turned frame)",
        dims: ["3d"],
        async run(page, ctx) {
            await clickEmptyUntimed(page, ctx);
            await camStill(page);
            const r = await timed(page, { type: "keydown", cond: CAM_MOVED, pix: "all" }, () =>
                page.keyboard.press("9"),
            );
            await page.keyboard.press("9");
            await camStill(page);
            ctx.dirty = true;
            return r;
        },
    },
    appKey(
        "app-legend-key",
        "L shows or hides the legend (DOM)",
        "l",
        `${SHOWN('section[aria-label="Legend"]')} !== p.before`,
        { before: SHOWN('section[aria-label="Legend"]') },
    ),
    {
        id: "app-quick-actions-type",
        name: "Type one character in quick actions (the list filtered; DOM)",
        async run(page, ctx) {
            await quickActions(page, ctx, "");
            const before = await page.evaluate(PALETTE_OPTIONS);
            const r = await timed(
                page,
                { type: "keydown", cond: `${PALETTE_OPTIONS} !== p.before`, params: { before } },
                () => page.keyboard.press("z"),
            );
            await dismiss(page);
            return r;
        },
    },
    {
        id: "app-quick-actions-zoom",
        name: "Quick actions: type Zoom in (or out), press Enter (first moved frame)",
        async run(page, ctx, rep) {
            await quickActions(page, ctx, rep % 2 ? "Zoom out" : "Zoom in");
            if (!(await page.evaluate(PALETTE_OPTIONS)).includes("Zoom")) {
                await dismiss(page);
                return { skip: "quick actions has no Zoom command" };
            }
            await camStill(page);
            const r = await timed(page, { type: "keydown", cond: CAM_MOVED, pix: "all" }, () =>
                page.keyboard.press("Enter"),
            );
            await dismiss(page);
            await camStill(page);
            ctx.dirty = true;
            return r;
        },
    },
    appKey("app-find-focus", "/ focuses Find (DOM focus)", "/", `${FOCUSED} !== p.before`, { before: FOCUSED }),
    {
        id: "app-find-enter",
        name: "Enter on a Find result selects its node",
        async run(page, ctx) {
            await clickEmptyUntimed(page, ctx);
            await page.keyboard.press("/");
            const box = page.getByRole("combobox", { name: "Find" });
            await box.waitFor();
            await box.fill(ctx.findChar);
            await until(page, "!!document.querySelector('[aria-label=\"Find results\"] [role=option]')");
            const r = await timed(
                page,
                { type: "keydown", cond: "el.session.selection.nodes.length > 0", pix: "all" },
                () => page.keyboard.press("Enter"),
            );
            await box.fill("").catch(() => {});
            await dismiss(page);
            await page.keyboard.press("Escape");
            ctx.dirty = true;
            return r;
        },
    },
    {
        id: "app-redo",
        name: "Shift+Ctrl+Z redoes an undone color change",
        async run(page, ctx) {
            await everythingStyle(page);
            const field = page.getByRole("textbox", { name: /^Node color/ });
            await field.click();
            await field.fill("purple");
            await page.keyboard.press("Enter");
            await stable(page);
            const changed = await nodeColor(page, nodeAt(ctx, 0).id);
            await undoUntimed(page, ctx);
            const t = await whereIs(page, nodeAt(ctx, 0).id);
            await frames(page, 3);
            const r = await timed(
                page,
                {
                    type: "keydown",
                    cond: `${COLOR_OF(nodeAt(ctx, 0).id)} === p.changed`,
                    params: { changed },
                    pix: at(t, 8, 8),
                },
                () => page.keyboard.press("Control+Shift+z"),
            );
            await stable(page);
            await undoUntimed(page, ctx);
            return r;
        },
    },
    {
        id: "app-undo-node-move",
        name: "Ctrl+Z after moving a node (drawn back where it was)",
        async run(page, ctx, rep) {
            const t = (await nodeTargets(page, 1, 2500 + rep))[0];
            if (!t) return { skip: "no node to drag" };
            const rect = await elementRect(page);
            await clickEmptyUntimed(page, ctx);
            await page.mouse.move(t.x, t.y);
            await frames(page, 2);
            await page.mouse.down();
            for (let i = 1; i <= 5; i++) {
                await page.mouse.move(t.x + 8 * i, t.y);
                await frames(page, 1);
            }
            await page.mouse.up();
            await stable(page);
            await camStill(page);
            await clickEmptyUntimed(page, ctx);
            const u = await whereIs(page, t.id);
            const home = { id: t.id, x: u.x - 40 - rect.left, y: u.y - rect.top };
            const r = await timed(
                page,
                { type: "keydown", cond: NEAR(3), params: home, pix: { x: u.x - 40, y: u.y, w: 30, h: 30 } },
                () => page.keyboard.press("Control+z"),
            );
            ctx.dirty = true;
            return r;
        },
    },
    appKey("app-f6-next-panel", "F6 moves focus to the next panel (DOM focus)", "F6", `${FOCUSED} !== p.before`, {
        before: FOCUSED,
    }),
    appKey("app-shortcuts-dialog", "? opens the keyboard shortcuts dialog (DOM)", "Shift+Slash", DIALOG_SHOWN),
    appKey("app-settings-dialog", "Ctrl+, opens the settings dialog (DOM)", "Control+Comma", DIALOG_SHOWN),
    appKey("app-export-dialog", "Ctrl+E opens the export dialog (DOM)", "Control+e", DIALOG_SHOWN),
    appKey("app-save-as-dialog", "Shift+Ctrl+S opens Save as (DOM)", "Control+Shift+s", DIALOG_SHOWN),
    appKey("app-analyze-key", "Shift+A opens Analyze (DOM)", "Shift+A", ANALYZE_SHOWN),
    appKey("app-path-key", "P opens Path between for the selected node (DOM)", "p", ANALYZE_SHOWN, { select: true }),
    appKey(
        "app-assistant-key",
        "Ctrl+I opens the assistant (DOM)",
        "Control+i",
        // The rail's Assistant button is always there; its place being the current one is the assistant shown.
        `!!document.querySelector('[data-assistant-door][aria-current="page"]')`,
        {
            skipOnTimeout: "the assistant place is hidden in this build",
            // The assistant is a place, not a dialog: its rail button closes it again.
            after: async (page) => {
                const open = page.locator('[data-assistant-door][aria-current="page"]');
                if (await open.count()) await open.click();
                await until(page, `!document.querySelector('[data-assistant-door][aria-current="page"]')`);
            },
        },
    ),
    {
        id: "app-camera-preset",
        name: "Camera menu > Top (first moved frame; glide settled)",
        async run(page, ctx) {
            await clickEmptyUntimed(page, ctx);
            await camStill(page);
            await page.getByRole("button", { name: /^Camera\b/ }).click();
            const item = page.getByRole("menuitem", { name: /^Top\b/ });
            await item.waitFor();
            const r = await clickTimed(page, item, { cond: CAM_MOVED, pix: "all", settle: "camera" });
            await ctx.refit();
            ctx.dirty = true;
            return r;
        },
    },
    ...[
        ["app-main-menu", /^Main menu$/],
        ["app-camera-menu", /^Camera\b/],
        // Mode is a pop-over of 2D, 3D and the XR modes as one radio group, not a menu of items.
        ["app-mode-menu", /^Mode, /, MODE_SHOWN],
    ].map(([id, name, cond = MENU_SHOWN]) => ({
        id,
        name: `Open the ${id.slice(4, -5)} menu (DOM)`,
        async run(page, ctx) {
            await clickEmptyUntimed(page, ctx);
            const r = await clickTimed(page, page.getByRole("button", { name }).first(), { cond });
            await dismiss(page);
            return r;
        },
    })),
    ...["Views", "Notes"].map((place) => ({
        id: `app-rail-${place.toLowerCase()}`,
        name: `Click the ${place} place in the rail (DOM)`,
        async run(page) {
            const btn = page.getByRole("toolbar", { name: "Places" }).getByRole("button", { name: place, exact: true });
            if (!(await btn.count())) return { skip: `no ${place} place in the rail` };
            const r = await clickTimed(page, btn, {
                cond: `!!document.querySelector('[aria-label="${place} place"]')?.getClientRects().length`,
            });
            await page
                .getByRole("toolbar", { name: "Places" })
                .getByRole("button", { name: "Graph", exact: true })
                .click();
            await stable(page);
            return r;
        },
    })),
    {
        id: "app-layer-row-click",
        name: "Click the Everything layer row (the row selected; DOM)",
        async run(page, ctx) {
            await clickEmptyUntimed(page, ctx);
            await page.keyboard.press("Escape");
            const row = page.getByRole("treeitem", { name: /^Everything,/ });
            const SELECTED = `document.querySelector('[role=treeitem][aria-selected=true]')?.textContent?.startsWith('Everything') === true`;
            if (await page.evaluate(SELECTED)) {
                await page.getByRole("treeitem").nth(1).click();
                await frames(page, 3);
            }
            const r = await clickTimed(page, row, { cond: SELECTED });
            await page.keyboard.press("Escape");
            return r;
        },
    },
    {
        id: "app-inspector-values-tab",
        name: "Click the Inspector's Values tab (tab content shown; DOM)",
        async run(page, ctx, rep) {
            await clickEmptyUntimed(page, ctx);
            await selectUntimed(page, nodeAt(ctx, rep % 2));
            const tabs = page.getByRole("complementary", { name: "Inspector" });
            const style = tabs.getByRole("tab", { name: "Style", exact: true });
            if (await style.count()) await style.click();
            const values = tabs.getByRole("tab", { name: "Values", exact: true });
            if (!(await values.count())) return { skip: "the Inspector has no Values tab here" };
            const r = await clickTimed(page, values, {
                cond: `[...document.querySelectorAll('[aria-label="Inspector"] [role=tab][aria-selected=true]')].some((t) => t.textContent.trim().startsWith('Values')) && [...document.querySelectorAll('[aria-label="Inspector"] [role=tabpanel]')].some((t) => t.getClientRects().length > 0 && t.textContent.trim() !== '')`,
            });
            await page.keyboard.press("Escape");
            return r;
        },
    },
    {
        id: "app-style-node-size",
        name: "Type a node size in the Style tab and press Enter (the node drawn at the new size)",
        async run(page, ctx, rep) {
            await everythingStyle(page);
            const field = page.getByRole("spinbutton", { name: /^Node size/ }).first();
            if (!(await field.count())) return { skip: "no Node size field" };
            await field.click();
            await field.fill(rep % 2 ? "3" : "2");
            const t = await whereIs(page, nodeAt(ctx, 0).id);
            const SIZE = `JSON.stringify(el.session.styles.explain({ node: p.id }).merged['node.size'] ?? null)`;
            const before = await page.evaluate(
                `(() => { const el = document.querySelector("graphty-element"); const p = ${JSON.stringify({ id: nodeAt(ctx, 0).id })}; return ${SIZE}; })()`,
            );
            await frames(page, 3);
            const r = await timed(
                page,
                {
                    type: "keydown",
                    cond: `${SIZE} !== p.before`,
                    params: { id: nodeAt(ctx, 0).id, before },
                    pix: at(t, 40, 40),
                },
                () => page.keyboard.press("Enter"),
            );
            await stable(page);
            await undoUntimed(page, ctx);
            return r;
        },
    },
    {
        id: "app-resize-window",
        name: "Resize the window (the canvas drawn at its new size)",
        async run(page, ctx, rep) {
            const vp = page.viewportSize();
            const to = { width: vp.width + (rep % 2 ? 120 : -120), height: vp.height };
            const wide = await page.evaluate(
                () => document.querySelector("graphty-element").getBoundingClientRect().width,
            );
            const r = await timed(
                page,
                {
                    type: "resize",
                    cond: "(() => { const c = [...(el.shadowRoot?.querySelectorAll('canvas') ?? []), ...el.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0]; const w = c.getBoundingClientRect().width; return Math.abs(w - p.wide) > 1 && Math.abs(c.width - Math.round(w * devicePixelRatio)) <= 2; })()",
                    params: { wide },
                    pix: "all",
                },
                () => page.setViewportSize(to),
            );
            await page.setViewportSize(vp);
            await stable(page);
            ctx.dirty = true;
            return r;
        },
    },
];

// Canvas inputs again with a panel open (INPUT-CATALOG.md, condition A).
const PANEL_IDS = [
    "hover-node",
    "app-click-select-node",
    "app-escape-deselect",
    "wheel-zoom",
    "drag-orbit-3d",
    "drag-pan",
];

/** Opens Analyze with PageRank chosen; false when the app offers no PageRank (the popover closed again). */
async function openPagerank(page) {
    await page.getByRole("button", { name: "Analyze", exact: true }).click();
    const opt = page.getByRole("option", { name: /^PageRank\b/ }).first();
    if (!(await opt.count())) {
        await dismiss(page);
        return false;
    }
    await opt.click();
    return true;
}

/**
 * The PageRank layer's look at a node, from one untimed run and its undo: a node target whose box shows the color the
 * layer gives it once the run is drawn, and did not show it before.
 * @returns {Promise<{id: string, rgb: number[], w: number, h: number} | null>} The look, or null when no node shows it.
 */
async function pagerankLook(page, ctx) {
    await clickEmptyUntimed(page, ctx);
    if (!(await openPagerank(page))) return null;
    const before = await page.evaluate(TREE_COUNT);
    await page.getByRole("button", { name: /^Run PageRank/ }).click();
    await until(page, `${TREE_COUNT} > p.before`, { before }, 600);
    await page.evaluate(() => document.querySelector("graphty-element").waitForPainted());
    await frames(page, 3);
    const drawn = [];
    for (const t of (ctx.nodes ?? []).slice(0, 6)) {
        const hex = await page.evaluate(
            `(() => { const el = document.querySelector('graphty-element'); return ${COLOR_OF(t.id)}; })()`,
        );
        const m = typeof hex === "string" && /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})/i.exec(hex);
        const look = m && { id: t.id, rgb: [1, 2, 3].map((i) => Number.parseInt(m[i], 16)), w: 30, h: 30 };
        if (look && (await until(page, "globalThis.__lat.lookSeen(p)", look, 10))) drawn.push(look);
    }
    await undoUntimed(page, ctx);
    await until(page, `${TREE_COUNT} === p.before`, { before }, 300);
    // Shown before the run, the color would read as drawn at once (the probe marks that preTrue).
    for (const look of drawn) if (!(await until(page, "globalThis.__lat.lookSeen(p)", look, 1))) return look;
    return null;
}

const APP_LATE_MORE = [
    {
        id: "app-run-pagerank",
        name: "Analyze > PageRank > Run (its layer drawn: the layer's color at a node; listed as state)",
        async run(page, ctx) {
            // The result's look, found once by an untimed run: ending on any changed pixel ended on the Analyze
            // popover closing (~50 ms), long before the result was drawn (issue #11868).
            if (ctx.pagerankLook === undefined) ctx.pagerankLook = await pagerankLook(page, ctx);
            if (ctx.pagerankLook === null) throw new Error("set-up: no node shows the PageRank layer's color");
            await clickEmptyUntimed(page, ctx);
            if (!(await openPagerank(page))) return { skip: "no PageRank in Analyze" };
            const before = await page.evaluate(TREE_COUNT);
            const RUNS = "document.querySelector('graphty-element').session.runs.list().length";
            const runs = await page.evaluate(RUNS);
            const r = await clickTimed(page, page.getByRole("button", { name: /^Run PageRank/ }), {
                cond: `${TREE_COUNT} > p.before`,
                params: { before },
                look: ctx.pagerankLook,
            });
            // A click that started no run is a set-up failure, and is never followed by an undo: the undo would take
            // back earlier history instead (it once emptied the graph for every later repetition).
            if ((await page.evaluate(RUNS)) <= runs) {
                const run = page.getByRole("button", { name: /^Run PageRank/ });
                const left = (await run.count())
                    ? `the Run button is still shown${(await run.first().isDisabled()) ? ", disabled" : ""}`
                    : "the Run button is gone";
                await dismiss(page);
                throw new Error(`set-up: the Run click started no PageRank run (${left})`);
            }
            await undoUntimed(page, ctx);
            // The next repetition starts only once the run and its layer are gone.
            const gone = await until(
                page,
                `el.session.runs.list().length === p.runs && ${TREE_COUNT} === p.before`,
                { runs, before },
                300,
            );
            if (!gone) throw new Error("set-up: the undo after the run did not remove the run and its layer");
            return r;
        },
    },
    {
        id: "app-timeline-play",
        name: "Timeline Play (the button turns to Pause; the readout's first change beside it as animation)",
        async run(page, ctx) {
            if (!ctx.hasYear) return { skip: "the graph has no year column" };
            const dock = page.getByRole("region", { name: "Timeline" });
            if (!(await dock.count())) return { skip: "no timeline open" };
            // The window from a whole year, untimed: where the last Pause left it decides how long the readout takes
            // to cross the next year, which is the animation's, not the input's.
            await page.evaluate(async () => {
                const t = document.querySelector("graphty-element").session.time;
                const c = t?.current;
                if (c?.from === undefined || c?.to === undefined) return;
                const from = new Date(Number(c.from));
                const start = Date.UTC(from.getUTCFullYear(), 0, 1);
                await Promise.resolve(t.window({ from: start, to: start + Number(c.to) - Number(c.from) })).catch(
                    () => {},
                );
            });
            await frames(page, 3);
            const READ = "document.querySelector('[data-testid=\"time-readout\"]')?.textContent ?? ''";
            const PAUSE = `[...document.querySelectorAll('section[aria-label="Timeline"] button[aria-label="Pause"]')].some((b) => b.getClientRects().length > 0)`;
            const before = await page.evaluate(READ);
            const r = await clickTimed(page, dock.getByRole("button", { name: "Play", exact: true }), { cond: PAUSE });
            // The playing animation's first visible step, from the same click.
            const seen = await until(page, `(${READ}) !== p.before`, { before }, 600);
            const anim = seen
                ? await page.evaluate((w) => +(performance.timeOrigin + performance.now() - w).toFixed(1), r.wallInput)
                : null;
            const pause = dock.getByRole("button", { name: "Pause", exact: true });
            if (await pause.count()) await pause.click();
            return { ...r, animationMs: anim };
        },
    },
    {
        id: "app-timeline-key",
        name: "T hides or shows the timeline (dock shown or gone; DOM)",
        async run(page, ctx) {
            if (!ctx.hasYear) return { skip: "the graph has no year column" };
            const DOCK = SHOWN('section[aria-label="Timeline"]');
            await clickEmptyUntimed(page, ctx);
            const before = await page.evaluate(DOCK);
            const r = await timed(page, { type: "keydown", cond: `${DOCK} !== p.before`, params: { before } }, () =>
                page.keyboard.press("t"),
            );
            if (before) await page.keyboard.press("t");
            await until(page, `${DOCK} === p.before`, { before });
            await stable(page);
            ctx.dirty = true;
            return r;
        },
    },
];

APP.push(...APP_MORE);

const APP_TOUCH = [
    {
        id: "app-long-press-menu",
        name: "Touch-and-hold a node until the canvas menu shows (DOM; the 500 ms hold excluded)",
        async run(page, ctx, rep, cdp) {
            const t = nodeAt(ctx, rep % 2);
            const tp = [{ x: t.x, y: t.y, id: 0, radiusX: 1, radiusY: 1, force: 1 }];
            await clickEmptyUntimed(page, ctx);
            const r = await timed(page, { type: "pointerdown", cond: MENU_SHOWN, capMs: 5000, clock: "dispatch" }, () =>
                cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: tp }),
            );
            await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
            await dismiss(page);
            // compact-mantine's press gesture calls a press held still for 500 ms a hold (HOLD_MS).
            const less = (v) => (typeof v === "number" ? +(v - 500).toFixed(1) : v);
            return { ...r, ms: less(r.ms), stateMs: less(r.stateMs) };
        },
    },
];

const TABLE_SCROLL = {
    id: "app-table-scroll-60hz",
    name: "Scroll the table, 60 wheel ticks a second (lag after the last tick; dropped frames)",
    async run(page, ctx, rep) {
        const grid = await page.evaluate(() => {
            // The grid can be taller than the page (its rows scroll inside the dock): aim at the dock's middle,
            // clipped to the viewport, or the wheel lands outside the page and reaches nothing.
            const sec = document.querySelector('section[aria-label="Table"]');
            if (!sec?.querySelector("[role=grid]")) return null;
            const r = sec.getBoundingClientRect();
            const top = Math.max(r.top, 0),
                bottom = Math.min(r.bottom, innerHeight);
            return { x: r.left + r.width / 2, y: top + (bottom - top) * 0.6 };
        });
        if (!grid) return { skip: "no table grid" };
        const dir = rep % 2 ? -1 : 1;
        return burst(page, {
            type: "wheel",
            // The scroller's offset and the first drawn row's index: the rows' text alone never changes while a
            // scroll stays inside the virtualizer's overscan at either end (DataTable's DEFAULT_OVERSCAN, 8 rows).
            track: `(() => { const g = document.querySelector('section[aria-label="Table"] [role=grid]'); const rows = [...(g?.querySelectorAll('[role=row]') ?? [])]; let sc = g; while (sc && !(sc.scrollHeight > sc.clientHeight + 1)) sc = sc.parentElement; return { top: Math.round(sc?.scrollTop ?? -1), first: rows[1]?.getAttribute('aria-rowindex') ?? null }; })()`,
            hz: 60,
            count: 20,
            pix: false,
            before: () => page.mouse.move(grid.x, grid.y),
            send: () => rawWheel(ctx.cdp, grid.x, grid.y, dir * 60),
        });
    },
};

// The first of each after the graph opens, before any warm-up.
const COLD_APP = [
    {
        id: "app-first-select-inspector",
        name: "First click on a node after opening: selection drawn and the Inspector names it (cold)",
        async run(page, ctx) {
            const t = nodeAt(ctx, 0);
            await hoverUntimed(page, t);
            await frames(page, 3);
            const before = await page.evaluate(`(() => ${INSPECTOR})()`);
            return timed(
                page,
                {
                    type: "pointerdown",
                    cond: `${SEL_IS} && (${INSPECTOR}) !== p.before`,
                    params: { id: t.id, before },
                    pix: at(t, 40, 40),
                },
                () => clickHere(page),
            );
        },
    },
];
const COLD_APP_IDS = ["hover-node", "app-right-click-menu", "app-restyle-color", "app-table-open"];

// The cases another session found sensitive to the Inspector's Style tab being open (its rows read the style counts).
const STYLE_OPEN_IDS = [
    "hover-node",
    "app-click-select-node",
    "app-click-inspector",
    "app-escape-deselect",
    "app-restyle-color",
];

// Panels and actions that change the graph or the app for good, after the rest, in this order.
const APP_LATE = [
    {
        id: "app-tooltip-node",
        name: "Hover a node until its tooltip is drawn (tooltip layer added untimed)",
        setup: addTooltips,
        run: TIPS[0].run,
    },
    { id: "app-tooltip-edge", name: "Hover an edge until its tooltip is drawn", run: TIPS[1].run },
    {
        id: "app-run-analysis",
        name: "Analyze > Degree > Run (its layer listed and drawn)",
        async run(page, ctx) {
            await clickEmptyUntimed(page, ctx);
            await page.getByRole("button", { name: "Analyze", exact: true }).click();
            await page.getByRole("option", { name: "Degree", exact: true }).click();
            const before = await page.evaluate(TREE_COUNT);
            const r = await clickTimed(page, page.getByRole("button", { name: "Run Degree" }), {
                cond: `${TREE_COUNT} > p.before`,
                params: { before },
                pix: "all",
            });
            await undoUntimed(page, ctx);
            return r;
        },
    },
    {
        id: "app-shortest-path",
        name: "Analyze > Shortest path > Find path between two nodes (its layer listed and drawn)",
        async run(page, ctx) {
            const [a, b] = nodePair(ctx);
            await clickEmptyUntimed(page, ctx);
            await selectUntimed(page, a);
            await page.getByRole("button", { name: "Analyze", exact: true }).click();
            await page.getByRole("option", { name: "Shortest path", exact: true }).click();
            const to = page.getByRole("combobox", { name: "To node" });
            await to.click();
            await to.fill(b.id);
            await page
                .getByRole("option", {
                    name: new RegExp("^" + b.id.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`) + String.raw`\b`),
                })
                .first()
                .click();
            const before = await page.evaluate(TREE_COUNT);
            await camStill(page);
            const from = await whereIs(page, a.id);
            const r = await clickTimed(page, page.getByRole("button", { name: "Find path" }), {
                cond: `${TREE_COUNT} > p.before`,
                params: { before },
                pix: at(from, 40, 40),
            });
            await undoUntimed(page, ctx);
            return r;
        },
    },
    {
        id: "app-bind-style",
        name: "Node color by attribute: pick the first attribute (the node drawn in its new color)",
        async run(page, ctx) {
            await everythingStyle(page);
            await page.getByRole("button", { name: "Node color by attribute" }).click();
            const opt = page.getByRole("listbox", { name: "Node color by attribute" }).getByRole("option").first();
            const before = await page.evaluate(
                `(() => { const el = document.querySelector("graphty-element"); return ${COLOR_OF(nodeAt(ctx, 0).id)}; })()`,
            );
            const t = await whereIs(page, nodeAt(ctx, 0).id);
            const r = await clickTimed(page, opt, {
                cond: `${COLOR_OF(nodeAt(ctx, 0).id)} !== p.before`,
                params: { before },
                pix: at(t, 8, 8),
            });
            await undoUntimed(page, ctx);
            return r;
        },
    },
    {
        id: "app-layer-visibility",
        name: "Hide, then show, the Everything layer (its nodes drawn gone, then back)",
        async run(page, ctx) {
            await clickEmptyUntimed(page, ctx);
            const t = await whereIs(page, nodeAt(ctx, 0).id);
            await frames(page, 3);
            const hide = await clickTimed(page, page.getByRole("button", { name: "Hide Everything" }), {
                cond: "true",
                pix: at(t, 10, 10),
            });
            await frames(page, 3);
            const show = await clickTimed(page, page.getByRole("button", { name: /^(Show|Hide) Everything$/ }), {
                cond: "true",
                pix: at(t, 10, 10),
            });
            await stable(page);
            return [hide, show];
        },
    },
    {
        id: "app-legend-toggle",
        name: "Legend button after an analysis (the card shown or hidden; DOM)",
        async run(page, ctx) {
            await clickEmptyUntimed(page, ctx);
            if (!(await page.getByRole("treeitem", { name: /^Degree,/ }).count())) {
                await page.getByRole("button", { name: "Analyze", exact: true }).click();
                await page.getByRole("option", { name: "Degree", exact: true }).click();
                await page.getByRole("button", { name: "Run Degree" }).click();
                await page.getByRole("treeitem", { name: /^Degree,/ }).waitFor();
                await page.keyboard.press("Escape");
                await stable(page);
            }
            const LEGEND = "!!document.querySelector('section[aria-label=\"Legend\"]')?.getClientRects().length";
            const before = await page.evaluate(LEGEND);
            return clickTimed(
                page,
                page.getByRole("toolbar", { name: "Canvas tools" }).getByRole("button", { name: "Legend" }),
                {
                    cond: `${LEGEND} !== p.before`,
                    params: { before },
                },
            );
        },
    },
    {
        id: "app-inspector-item",
        name: "Click the Inspector's Largest component item (its nodes selected and drawn)",
        async run(page, ctx) {
            await clickEmptyUntimed(page, ctx);
            await page.keyboard.press("Escape");
            const item = page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("button", { name: /^Largest component/ });
            if (!(await item.count())) return { skip: "the Inspector shows no Largest component item" };
            const r = await clickTimed(page, item, { cond: "el.session.selection.nodes.length > 1", pix: "all" });
            await page.keyboard.press("Escape");
            await clickEmptyUntimed(page, ctx);
            return r;
        },
    },
    {
        id: "app-timeline-step",
        name: "Timeline Step forward (year as node time; readout and drawing change)",
        async run(page, ctx) {
            if (!ctx.hasYear) return { skip: "the graph has no year column" };
            await clickEmptyUntimed(page, ctx);
            const toggle = page.getByRole("button", { name: "Timeline", exact: true });
            if (!(await toggle.count())) {
                await page
                    .getByRole("toolbar", { name: "Places" })
                    .getByRole("button", { name: "Data", exact: true })
                    .click();
                await page.getByRole("button", { name: "Add to node attributes" }).click();
                await page.getByRole("menuitem", { name: "Time" }).hover();
                await page.getByRole("menuitem", { name: /^year\b/ }).click();
                await page
                    .getByRole("toolbar", { name: "Places" })
                    .getByRole("button", { name: "Graph", exact: true })
                    .click();
                await toggle.waitFor();
            }
            if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
            const dock = page.getByRole("region", { name: "Timeline" });
            await dock.waitFor();
            const READ = "document.querySelector('[data-testid=\"time-readout\"]')?.textContent ?? ''";
            const before = await page.evaluate(READ);
            return clickTimed(page, dock.getByRole("button", { name: "Step forward" }), {
                cond: `(${READ}) !== p.before`,
                params: { before },
                pix: "all",
            });
        },
    },
    {
        id: "app-export-csv",
        name: "Main menu > Export... > Export (data as CSV): click to the download starting",
        async run(page, ctx) {
            await clickEmptyUntimed(page, ctx);
            await page.getByRole("button", { name: "Main menu" }).click();
            await page.getByRole("menuitem", { name: /^Export/ }).click();
            const dialog = page.getByRole("dialog", { name: "Export" });
            const go = dialog.getByRole("button", { name: "Export", exact: true });
            await go.waitFor();
            const box = await go.boundingBox();
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await page.evaluate(() => {
                globalThis.__exportAt = null;
                addEventListener("pointerdown", (e) => (globalThis.__exportAt = performance.timeOrigin + e.timeStamp), {
                    capture: true,
                    once: true,
                });
            });
            const download = page.waitForEvent("download");
            await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
            const d = await download;
            const end = Date.now();
            const t0 = await page.evaluate(() => globalThis.__exportAt);
            await d.cancel().catch(() => {});
            await page.keyboard.press("Escape");
            return { ms: +(end - t0).toFixed(1), stateMs: null, sawInput: t0 !== null, timeout: false };
        },
    },
    {
        id: "app-labels-on",
        name: "Add a node label in the Style panel (Label > first attribute; the label drawn)",
        async run(page, ctx) {
            await everythingStyle(page);
            await page.getByRole("button", { name: "Add to node text" }).click();
            await page.getByRole("menuitem", { name: "Label", exact: true }).click();
            // The old Style panel opens a "Label" list at once; Style panel v2 adds the label with no words, and its
            // "Node label by data" link opens the list (a group named for the label).
            let list = page.getByRole("listbox", { name: "Label" });
            const byData = page.getByRole("button", { name: /^Node label( \d+)? by data$/ });
            await list.or(byData).first().waitFor();
            if (!(await list.count())) {
                await byData.last().click();
                list = page.getByRole("group", { name: /^Node label( \d+)?$/ }).last();
                await list.getByRole("option").first().waitFor();
            }
            const opt = (await list.getByRole("option", { name: /^name\b/ }).count())
                ? list.getByRole("option", { name: /^name\b/ }).first()
                : list.getByRole("option", { name: /^Node id(,|$)/ }).first();
            const LABEL = `JSON.stringify(el.session.styles.explain({ node: p.id }).merged['node.label'] ?? null)`;
            const before = await page.evaluate(
                `(() => { const el = document.querySelector("graphty-element"); const p = ${JSON.stringify({ id: nodeAt(ctx, 0).id })}; return ${LABEL}; })()`,
            );
            // Close on the node first, untimed: at the whole-graph view of 10,000 nodes a label is smaller than
            // a pixel, so no frame could show it. The camera before it is kept and put back before the undo, whose
            // click on empty canvas aims at a point found at that camera (zoomed in, it lands on a node: #11461).
            const cam0 = await page.evaluate(() => document.querySelector("graphty-element").getCameraState());
            await page.evaluate(
                (id) => document.querySelector("graphty-element").zoomToNodes?.([id]),
                nodeAt(ctx, 0).id,
            );
            await stable(page);
            await camStill(page);
            const t = await whereIs(page, nodeAt(ctx, 0).id);
            const r = await clickTimed(page, opt, {
                cond: `${LABEL} !== p.before`,
                params: { id: nodeAt(ctx, 0).id, before },
                pix: { x: t.x, y: t.y, w: 200, h: 120 },
                mustDraw: true,
            });
            await camStill(page);
            await page.evaluate((c) => document.querySelector("graphty-element").setCameraState(c), cam0);
            await camStill(page);
            await undoUntimed(page, ctx);
            await ctx.refit?.();
            ctx.dirty = true;
            return r;
        },
    },
    {
        id: "app-layout-apply",
        name: "Layout > Circle or Grid > Apply (first moved frame; settled)",
        async run(page, ctx, rep) {
            await clickEmptyUntimed(page, ctx);
            const r = await clickTimed(page, await layoutApply(page, rep % 2 ? /^Grid\b/ : /^Circle\b/), {
                cond: "true",
                pix: "all",
                settle: true,
            });
            await page.keyboard.press("Escape");
            ctx.dirty = true;
            return r;
        },
    },
    {
        id: "app-layout-rerun-force",
        name: "Layout > Force > Apply (re-run; first moved frame; settled)",
        async run(page, ctx) {
            await clickEmptyUntimed(page, ctx);
            // Circle first, untimed: once Force is the applied layout its button reads Applied, and a second
            // repetition would have nothing to click.
            // Grid when Circle is drawn already (app-layout-apply's last repetition may have applied it).
            let away = await layoutApply(page, /^Circle\b/);
            if ((await away.textContent())?.trim() !== "Apply") away = await layoutApply(page, /^Grid\b/);
            await away.click();
            await stable(page);
            await page.keyboard.press("Escape");
            await camStill(page);
            const r = await clickTimed(page, await layoutApply(page, /^Force\b/), {
                cond: "true",
                pix: "all",
                settle: true,
            });
            await page.keyboard.press("Escape");
            ctx.dirty = true;
            return r;
        },
    },
];

/** Canvas inputs with the table open (the canvas shorter, the table re-marking rows), then its scroll. */
async function tablePhase(page, ctx, sp, reps, base, out) {
    const tableOpen = wanted([...variant(APP, PANEL_IDS, "table-open", "table open"), TABLE_SCROLL], sp);
    if (tableOpen.length) {
        await clickEmptyUntimed(page, ctx);
        if (!(await page.evaluate(`!!${TABLE}`))) await page.keyboard.press("Shift+T");
        await until(page, `!!${TABLE}?.querySelector('[role=gridcell]')`);
        await stable(page);
        ctx.dirty = true;
        await roundRobin(page, ctx, tableOpen, reps, base, out);
        await page.keyboard.press("Shift+T");
        await until(page, `!${TABLE}`);
        await stable(page);
        ctx.dirty = true;
    }
}

/** The cases that change the graph or the app for good, in order, with the timeline-open phase among them. */
async function latePhase(page, ctx, sp, reps, base, out) {
    for (const inter of [...wanted(APP_LATE, sp), { timelinePhase: true }, ...wanted(APP_LATE_MORE, sp)]) {
        if (inter.timelinePhase) {
            // Canvas inputs with the timeline open, when a timeline step above opened it.
            const open = await page.evaluate(SHOWN('section[aria-label="Timeline"]'));
            const list = wanted(variant(APP, PANEL_IDS, "timeline-open", "timeline open"), sp);
            if (open && list.length) {
                await newPhase(ctx);
                await roundRobin(page, ctx, list, reps, base, out);
            }
            continue;
        }
        try {
            if (inter.setup) await inter.setup(page);
        } catch (e) {
            appendFileSync(
                out,
                JSON.stringify(
                    row(base, inter, [], 0, {
                        errors: [
                            String(e?.message ?? e)
                                .split("\n")[0]
                                .slice(0, 200),
                        ],
                    }),
                ) + "\n",
            );
            continue;
        }
        await newPhase(ctx);
        await roundRobin(page, ctx, [inter], reps, base, out);
    }
}

/**
 * Opens the built app in a new browser on the spec's graph, features, dimension and pixel ratio, with the hover look.
 * @returns the browser (b), with opened (the open's input and first-frame times) and facts (the graph drawn)
 */
async function openApp(spec, origin, base, out) {
    const b = await launch({ width: 1440, height: 900 }, spec.dpr ?? 1);
    try {
        const { page } = b;
        base.renderer = await rendererOf(page);
        checkRenderer(base.renderer);
        base.browser = await page.evaluate(() => /Chrome\/([\d.]+)/.exec(navigator.userAgent)?.[1] ?? null);
        await page.goto(origin);
        // The usage-data question sits over the drawing until answered.
        await page
            .getByRole("button", { name: "No thanks" })
            .click({ timeout: 10000 })
            .catch(() => {});
        await watchOpen(page);
        const t0 = Date.now();
        await GRAPHS[spec.graph].open(page, dirname(out));
        await stable(page);
        b.openMs = Date.now() - t0;
        b.opened = await page.evaluate(() => ({ ...globalThis.__open, now: performance.now() }));
        // A control the walk cannot find fails that rep after a minute, not the whole page after ten.
        page.setDefaultTimeout(60000);
        if (spec.dim === "2d") {
            // The app's 5 key, not the Mode menu: no menu opens before the cold inputs.
            await page.keyboard.press("5");
            if (!(await until(page, "el.session.layout.dimension === '2d'", {}, 300))) {
                await page.getByRole("button", { name: /^Mode, / }).click();
                await page.getByRole("menuitemradio", { name: "2D" }).click();
            }
            await stable(page);
        }
        await addHoverLook(page);
        b.facts = await page.evaluate(() => {
            const el = document.querySelector("graphty-element");
            const n0 = el.session.data.nodes()[0] ?? {};
            return {
                renderPath: el.renderPath,
                nodes: el.session.data.nodes().length,
                edges: el.session.data.edges().length,
                dim: el.session.layout.dimension,
                hasYear: "year" in (n0.data ?? n0),
            };
        });
        b.cdp = await b.ctx.newCDPSession(page);
        return b;
    } catch (e) {
        await b.close();
        throw e;
    }
}

async function appPage(spec, out) {
    const dist = resolve(spec.dist);
    const server = await serve(dist);
    const query = spec.features ? "?features=" + spec.features : "";
    const origin = `http://127.0.0.1:${server.address().port}/${query}`;
    const t0Page = Date.now();
    const g = GRAPHS[spec.graph];
    const base = {
        surface: "graphty app",
        tierPage: spec.page,
        graph: g.label,
        features: spec.features || "default",
        dpr: spec.dpr ?? 1,
        // The build timed: when graphty/dist was written (tools/interaction-latency.mjs checks it against HEAD).
        appBuilt: statSync(join(dist, "index.html")).mtime.toISOString(),
        smoke: SMOKE || undefined,
        at: new Date().toISOString(),
        loadavg: loadavg()[0],
        cpus: /Cpus_allowed_list:\s*(\S+)/.exec(readFileSync("/proc/self/status", "utf8"))?.[1],
        caseKey: spec.key,
    };
    let b = null;
    try {
        const sp0 = { ...spec, dim: spec.dim === "2d" ? "2d" : "3d" };
        const cold = wanted(
            [...COLD_APP, ...variant(APP, COLD_APP_IDS, "cold", "first after opening")].map((i) =>
                i.id.endsWith("-cold") ? i : { ...i, id: `${i.id}-cold` },
            ),
            sp0,
        );
        await coldPages(
            cold,
            async () => {
                const c = await openApp(spec, origin, base, out);
                Object.assign(base, { path: c.facts.renderPath, n: c.facts.nodes, edges: c.facts.edges });
                return c;
            },
            (page) => coldContext(page, sp0),
            base,
            out,
        );
        beat("opening the app", null, base);
        b = await openApp(spec, origin, base, out);
        const { page, cdp, opened, facts } = b;
        base.openMs = b.openMs;
        Object.assign(base, { path: facts.renderPath, n: facts.nodes, edges: facts.edges, dim: facts.dim });
        if (!spec.skip?.includes("app-open-cold"))
            appendFileSync(
                out,
                JSON.stringify(
                    row(
                        base,
                        {
                            id: "app-open-cold",
                            name: "Open the graph: click to first frame with nodes (ms) and to settled",
                        },
                        [
                            {
                                ms:
                                    opened.input !== null && opened.first !== null
                                        ? +(opened.first - opened.input).toFixed(1)
                                        : null,
                                settledMs: opened.input !== null ? +(opened.now - opened.input).toFixed(1) : null,
                                sawInput: opened.input !== null,
                                timeout: opened.first === null,
                                capMs: CAP_MS,
                                endsOn: "pixels",
                            },
                        ],
                        1,
                    ),
                ) + "\n",
            );
        const ctx = await pageContext(page, { dim: facts.dim, n: facts.nodes });
        ctx.cdp = cdp;
        ctx.hoverRgb = HOVER_RGB;
        ctx.selRgb = await selectedRgb(page);
        ctx.nodeCount = facts.nodes;
        ctx.hasYear = facts.hasYear;
        ctx.refit = async () => {
            await page.keyboard.press("Escape");
            // A camera left with no clear canvas point (the case refitting is for) has nowhere to click: fit
            // through the element instead of the app's 0 key, which needs the canvas focused by that click. A point
            // found at an earlier camera can be under a node now, and a click there would select it and glide.
            const clear = ctx.empty && (await stillClear(page, ctx.empty));
            // For the run's log: the old point would have selected what is drawn there now.
            if (ctx.empty && !clear) console.log("refit: the empty point found earlier is under a node or edge now");
            if (clear) {
                await page.mouse.click(ctx.empty.x, ctx.empty.y);
                await page.keyboard.press("0");
            } else await page.evaluate(() => document.querySelector("graphty-element").zoomToFit());
            await stable(page);
            await camStill(page);
        };
        ctx.findChar = await page.evaluate(() => {
            const n = document.querySelector("graphty-element").session.data.nodes()[0];
            const name = String(n.name ?? n.label ?? n.id);
            return name[0] ?? "a";
        });
        console.log("targets", JSON.stringify({ nodes: ctx.nodes, empty: ctx.empty, edges: ctx.edges }));
        if (ctx.nodes.length < 2 || !ctx.empty) throw new Error("no two pickable nodes or no empty point");
        const sp = { ...spec, dim: facts.dim };
        await roundRobin(page, ctx, wanted(APP, sp), spec.reps, base, out, cdp);
        await newPhase(ctx);
        await roundRobin(page, ctx, wanted(bursts([60, 120]), sp), spec.reps, base, out, cdp);
        await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await page.mouse.move(offNode(ctx).x, offNode(ctx).y);
        await newPhase(ctx);
        await roundRobin(page, ctx, wanted([...TOUCH, ...APP_TOUCH], sp), spec.reps, base, out, cdp);
        await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
        ctx.dirty = true;
        // The Inspector's Style tab open while selecting and hovering.
        const styleOpen = wanted(variant(APP, STYLE_OPEN_IDS, "style-open", "Inspector Style tab open"), sp);
        if (styleOpen.length) {
            await ctx.refit();
            Object.assign(ctx, await pageContext(page, ctx));
            await openStyleTab(page, ctx);
            await ctx.refit();
            ctx.dirty = true;
            await roundRobin(page, ctx, styleOpen, spec.reps, base, out);
        }
        // The same click with the app's Focus selected glide switched off, to separate the glide's cost.
        const focusOff = wanted(
            variant(APP, ["app-click-select-node", "app-click-inspector"], "focus-off", "Focus selected off"),
            sp,
        );
        if (focusOff.length) {
            await setFocusSelected(page, false);
            await ctx.refit();
            ctx.dirty = true;
            await roundRobin(page, ctx, focusOff, spec.reps, base, out);
            await setFocusSelected(page, true);
        }
        await tablePhase(page, ctx, sp, spec.reps, base, out);
        await latePhase(page, ctx, sp, spec.reps, base, out);
        // Last, a force layout running under the canvas inputs (it changes the drawing for good).
        const running = spec.running ? wanted([...RUNNING, ...runningVariants()], sp) : [];
        if (running.length) {
            await newPhase(ctx);
            await runningPhase(page, ctx, running, spec.reps, base, out, cdp);
        }
    } catch (e) {
        appendFileSync(
            out,
            JSON.stringify({ ...base, failure: String(e?.message ?? e).slice(0, 300), errors: b?.errors }) + "\n",
        );
        console.log("failure", e?.message);
        process.exitCode = DIED_EXIT;
    } finally {
        appendFileSync(out, JSON.stringify({ ...base, wall: true, wallMs: Date.now() - t0Page }) + "\n");
        await b?.close();
        server.close();
    }
}

// ------------------------------------------------------------------ report

const BURST = /^burst-|-burst$/;

function report(file) {
    const rows = readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l));
    const fails = rows.filter((r) => r.failure);
    const walls = rows.filter((r) => r.wall);
    const cells = rows.filter((r) => !r.failure && !r.wall);
    const fmt = (x) => (x === null || x === undefined ? "-" : String(Math.round(x)));
    const where = (r) =>
        r.surface === "graphty app"
            ? `app ${r.graph} ${r.features} ${r.dim} dpr${r.dpr ?? 1} (${r.path}, ${K(r.n)})`
            : `element ${r.path} ${r.dim} ${r.mode ?? "plain"} dpr${r.dpr ?? 1} ${K(r.n)}`;
    const note = (r) =>
        [
            r.died ? "DIED: " + r.died : "",
            r.notMeasured,
            r.noVisible ? `${r.noVisible} of ${r.samples} never drawn a change (state time shown)` : "",
            r.timeouts ? r.timeouts + " hit the time limit (not counted as a time)" : "",
            r.clickWindowMissed ? `${r.clickWindowMissed} presses released over 300 ms later (no click)` : "",
            r.layoutStill ? `${r.layoutStill} with the layout settled by the end` : "",
            r.notDrawn ? `${r.notDrawn} never drawn (a visibility failure, no latency)` : "",
            r.missed ? `${r.missed} presses missed the moving node (skipped)` : "",
            r.handoff_median_ms ? `DevTools hand-off ${Math.round(r.handoff_median_ms)} ms before the clock` : "",
            r.errors ? r.errors.length + " errors: " + r.errors[0] : "",
        ]
            .filter(Boolean)
            .join("; ");
    const animation = (r) => /glide-settled/.test(r.interaction);
    const input = cells.filter((r) => !BURST.test(r.interaction) && !animation(r));
    const out = [
        "## Input to result drawn",
        "",
        "| interaction | where | reps | drawn median ms | drawn p95 ms | worst ms | ends on | state median ms | settled median ms | note |",
        "|---|---|---|---|---|---|---|---|---|---|",
    ];
    for (const r of input.sort((a, b) => (b.p95_ms ?? -1) - (a.p95_ms ?? -1)))
        out.push(
            `| ${r.interaction} | ${where(r)} | ${r.reps} | ${fmt(r.median_ms)} | ${fmt(r.p95_ms)} | ${fmt(r.worst_ms)} | ${r.endsOn ?? "-"} | ${fmt(r.state_median_ms)} | ${fmt(r.settled_median_ms)} | ${note(r)} |`,
        );
    for (const f of fails) out.push(`| (page failed) | ${where(f)} | | | | | | | | ${f.failure} |`);
    const b = cells.filter((r) => BURST.test(r.interaction));
    if (b.length) {
        out.push(
            "",
            "## Bursts: lag after the last input, and frames dropped",
            "",
            "| interaction | where | reps | lag median ms | lag p95 ms | ends on | queued median ms | sent / received Hz (median) | dropped frames (median) | longest frame gap (median) ms |",
            "|---|---|---|---|---|---|---|---|---|---|",
        );
        for (const r of b.sort((x, y) => (y.p95_ms ?? -1) - (x.p95_ms ?? -1)))
            out.push(
                `| ${r.interaction} | ${where(r)} | ${r.reps} | ${fmt(r.median_ms)} | ${fmt(r.p95_ms)} | ${r.endsOn ?? "-"} | ${fmt(r.queued_median_ms)} | ${fmt(r.sent_hz_median)} / ${fmt(r.achieved_hz_median)} | ${fmt(r.drops_median)} | ${fmt(r.max_gap_median_ms)} |`,
            );
    }
    const glide = cells.filter((r) => animation(r));
    if (glide.length) {
        out.push(
            "",
            "## Camera glide (an animation's length, not input latency)",
            "",
            "| where | selection drawn median ms | glide settled median ms |",
            "|---|---|---|",
        );
        for (const r of glide) out.push(`| ${where(r)} | ${fmt(r.median_ms)} | ${fmt(r.settled_median_ms)} |`);
    }
    if (walls.length) {
        out.push(
            "",
            "## Page wall time (the GPU lock is held this long per page)",
            "",
            "| page | where | minutes |",
            "|---|---|---|",
        );
        for (const w of walls) out.push(`| ${w.tierPage ?? ""} | ${where(w)} | ${(w.wallMs / 60000).toFixed(1)} |`);
        out.push(`| total | | ${(walls.reduce((a, w) => a + w.wallMs, 0) / 60000).toFixed(1)} |`);
    }
    console.log(out.join("\n"));
    const over150 = input.filter((r) => r.p95_ms > 150);
    console.log(`\n${over150.length} of ${input.length} input cells have a drawn p95 above 150 ms.`);
    const slow = input.filter((r) => r.p95_ms > PERCEIVED_MS);
    console.log(
        `\n${slow.length} of ${input.length} input cells have a drawn p95 above ${PERCEIVED_MS} ms (glide and bursts not counted).`,
    );
}

// ------------------------------------------------------------------ tiers (INPUT-CATALOG.md, sections 3.3 and 3.4)

const ids = (list) => `^(${list.join("|")})(-cold)?$`;
const QUICK_ELEMENT = [
    "hover-node",
    "pointer-leaves-node",
    "hover-edge",
    "click-select-node",
    "click-empty-deselect",
    "drag-node-start",
    "drag-node",
    "drop-node",
    "drag-orbit-3d",
    "drag-pan",
    "wheel-zoom",
    "key-camera-turn-or-pan",
    "touch-tap-select",
    "burst-drag-node-60hz",
    "burst-orbit-60hz",
];
// The app's own click (selection drawn, the Inspector named) stands for the element's click-select-node there.
const QUICK_APP = [
    ...QUICK_ELEMENT.filter((id) => id !== "click-select-node"),
    "app-click-select-node",
    "app-first-select-inspector",
    "app-click-inspector",
    "app-escape-deselect",
    "app-select-all",
    "app-restyle-color",
    "app-table-open",
    "app-layer-visibility",
];
const elSpec = (page, n, path, mode, dim, { dpr = 1, running = false, only } = {}) => ({
    kind: "element",
    page,
    n,
    path,
    mode,
    dim,
    dpr,
    running,
    ...(only ? { only } : {}),
});
const appSpec = (page, graph, features, dim, { only, dpr = 1, running = false } = {}) => ({
    kind: "app",
    page,
    graph,
    features,
    dim,
    dpr,
    running,
    ...(only ? { only } : {}),
});
const QE = { only: ids(QUICK_ELEMENT) };
const QA = { only: ids(QUICK_APP) };
/** Every page of a tier: its name (as INPUT-CATALOG.md's tables), its conditions and the inputs it runs. */
const TIERS = {
    quick: [
        elSpec("Q1", 10000, "objects", "default", "3d", QE),
        elSpec("Q2", 10000, "batched", "default", "3d", QE),
        elSpec("Q3", 100000, "batched", "default", "3d", QE),
        appSpec("Q4", "gen-10k", "", "3d", QA),
    ],
    full: [
        elSpec("E1", 100, "objects", "default", "3d"),
        elSpec("E2", 1000, "objects", "default", "3d", QE),
        elSpec("E3", 10000, "objects", "default", "3d", { running: true }),
        elSpec("E4", 100000, "objects", "default", "3d", QE),
        elSpec("E5", 10000, "batched", "default", "3d", { running: true }),
        elSpec("E6", 100000, "batched", "default", "3d", { running: true }),
        elSpec("E7", 50000, "batched", "default", "3d"),
        elSpec("E8", 10000, "objects", "default", "2d"),
        elSpec("E9", 100000, "batched", "default", "2d"),
        elSpec("E10", 10000, "objects", "plain", "3d"),
        elSpec("E11", 10000, "objects", "heavy", "3d"),
        elSpec("E12", 100000, "batched", "heavy", "3d"),
        elSpec("E13", 10000, "objects", "styled", "3d"),
        elSpec("E14", 100000, "batched", "heavy", "3d", { dpr: 2 }),
        elSpec("E15", 10000, "objects", "default", "3d", { dpr: 2, ...QE }),
        elSpec("E16", 10000, "objects", "heavy", "2d", QE),
        elSpec("E17", 50000, "objects", "default", "3d", QE),
        elSpec("E18", 100000, "objects", "default", "2d", QE),
        appSpec("A1", "gen-10k", "", "3d", { running: true }),
        appSpec("A2", "gen-100k", "cosmograph", "3d"),
        appSpec("A3", "lesmis", "file-styles", "3d"),
        appSpec("A4", "gen-10k", "", "2d"),
        appSpec("A5", "gen-10k", "cosmograph", "3d", QA),
        appSpec("A6", "gen-10k", "", "3d", { dpr: 2, ...QA }),
        appSpec("A7", "gen-50k-yed", "file-styles", "3d", QA),
        appSpec("A8", "staff-50k", "", "3d", QA),
        appSpec("A9", "yed-live", "file-styles", "3d", QA),
        appSpec("A10", "gen-1k", "", "3d", QA),
    ],
};

// Every input id a page of each kind can run, for checking a tier's lists: a name no page runs is an error, never a
// cell silently left out.
const ELEMENT_IDS = () =>
    [
        ...ELEMENT,
        ...variant(ELEMENT, COLD_ELEMENT, "cold", ""),
        ...bursts([60, 120]),
        ...TOUCH,
        ...TIPS,
        ...LAYOUTS,
        ...RUNNING,
        ...runningVariants(),
    ].map((i) => i.id);
const APP_IDS = () =>
    [
        ...APP,
        ...COLD_APP,
        ...variant(APP, COLD_APP_IDS, "cold", ""),
        ...bursts([60, 120]),
        ...TOUCH,
        ...APP_TOUCH,
        ...variant(APP, STYLE_OPEN_IDS, "style-open", ""),
        ...variant(APP, PANEL_IDS, "table-open", ""),
        ...variant(APP, PANEL_IDS, "timeline-open", ""),
        TABLE_SCROLL,
        ...APP_LATE,
        ...APP_LATE_MORE,
        ...RUNNING,
        ...runningVariants(),
    ].map((i) => i.id);
/**
 * Every case a page of `spec` sets out to run, as elementPage and appPage run them, for the parent's exit test:
 * each must end with a row. (The timeline-open cases run only when an earlier case opened the timeline: left out.)
 */
function planOf(spec) {
    const sp = { ...spec, skip: undefined, dim: spec.dim === "2d" ? "2d" : "3d" };
    const runs = (on) => (on ? wanted([...RUNNING, ...runningVariants()], sp) : []);
    const list =
        spec.kind === "app"
            ? [
                  ...wanted(
                      [...COLD_APP, ...variant(APP, COLD_APP_IDS, "cold", "")].map((i) =>
                          i.id.endsWith("-cold") ? i : { ...i, id: `${i.id}-cold` },
                      ),
                      sp,
                  ),
                  { id: "app-open-cold" },
                  ...wanted(APP, sp),
                  ...wanted(bursts([60, 120]), sp),
                  ...wanted([...TOUCH, ...APP_TOUCH], sp),
                  ...wanted(variant(APP, STYLE_OPEN_IDS, "style-open", ""), sp),
                  ...wanted(variant(APP, ["app-click-select-node", "app-click-inspector"], "focus-off", ""), sp),
                  ...wanted([...variant(APP, PANEL_IDS, "table-open", ""), TABLE_SCROLL], sp),
                  ...wanted([...APP_LATE, ...APP_LATE_MORE], sp),
                  ...runs(spec.running),
              ]
            : [
                  ...wanted(variant(ELEMENT, COLD_ELEMENT, "cold", ""), sp),
                  ...wanted(ELEMENT, sp),
                  ...wanted(bursts([60, 120]), sp),
                  ...wanted(TOUCH, sp),
                  ...wanted(TIPS, sp),
                  ...wanted(LAYOUTS, sp),
                  ...runs(spec.running !== false),
              ];
    return [...new Set(list.map((i) => i.id))];
}

/** Rows for the cases of a page that never ran: each says it died and why, so none goes missing silently. */
function neverRan(spec, out, missing, why) {
    const where =
        spec.kind === "app"
            ? { surface: "graphty app", graph: GRAPHS[spec.graph]?.label, features: spec.features || "default" }
            : { surface: "graphty-element" };
    for (const id of missing)
        appendFileSync(
            out,
            JSON.stringify({
                ...spec,
                ...where,
                caseKey: spec.key,
                interaction: id,
                samples: 0,
                median_ms: null,
                p95_ms: null,
                died: `never ran: ${why}`,
            }) + "\n",
        );
}

/**
 * Runs one page in child processes until each case of its plan has a row. A process that dies (a crash, a stall,
 * a signal) is started again past the cases already recorded, as long as the last one recorded something; a case
 * left without a row after that gets one saying it died, so a dead case never ends a run silently.
 */
function runPage(spec, out, wrap) {
    const plan = planOf(spec);
    const recorded = () =>
        new Set(
            readFileSync(out, "utf8")
                .split("\n")
                .filter(Boolean)
                // A line cut short (the disk filled mid-write) is no record of a case: it runs again.
                .map((l) => {
                    try {
                        return JSON.parse(l);
                    } catch {
                        return {};
                    }
                })
                .filter((r) => r.caseKey === spec.key && r.interaction)
                .map((r) => r.interaction),
        );
    let last = "";
    // A resumed run: the page's every case already has a row.
    if (plan.every((id) => recorded().has(id))) {
        console.log(`== page ${spec.key} is already recorded`);
        return;
    }
    for (let attempt = 0; ; attempt++) {
        const done = recorded();
        const s = { ...spec, attempt, skip: [...done] };
        const argv = [fileURLToPath(import.meta.url), "page", out, "--spec", JSON.stringify(s)];
        const [bin, ...args] = wrap.length ? [...wrap, process.execPath, ...argv] : [process.execPath, ...argv];
        const r = spawnSync(bin, args, { stdio: "inherit" });
        last = `the page process exited ${r.status ?? r.signal}`;
        const now = recorded();
        const missing = plan.filter((id) => !now.has(id));
        if (r.status !== 0) appendFileSync(out, JSON.stringify({ ...s, tierPage: spec.page, failure: last }) + "\n");
        if (!missing.length) return;
        // Exit 0 with cases missing is a plan the page did not run; a dead process that recorded nothing new
        // would die the same way again.
        if (r.status === 0 || now.size === done.size || attempt >= 8) {
            neverRan(spec, out, missing, `${last} after ${attempt + 1} attempts`);
            return;
        }
        console.log(
            `== page ${spec.key} died with ${missing.length} cases left: starting it again (attempt ${attempt + 2})`,
        );
    }
}

/** The run tag of the page keys a results file already holds (`<tag>-<page index>`), or null. */
function resumeTag(file) {
    for (const l of readFileSync(file, "utf8").split("\n")) {
        const m = /"caseKey":"([0-9a-z]+)-\d+"/.exec(l);
        if (m) return m[1];
    }
    return null;
}

/** The tier lists' ids that no page of their kind runs. */
function unknownIds() {
    const have = { element: new Set(ELEMENT_IDS()), app: new Set(APP_IDS()) };
    const named = { element: QUICK_ELEMENT, app: QUICK_APP };
    return Object.entries(named).flatMap(([kind, list]) =>
        list.filter((id) => !have[kind].has(id)).map((id) => `${kind}: ${id}`),
    );
}

// ------------------------------------------------------------------ main

/**
 * A smoke run's page: the same conditions on a small graph. On SwiftShader a frame of a 10k graph takes about
 * 500 ms, longer than the element's 300 ms click window (CLICK_MAX_DURATION_MS), so every click there would be
 * dropped and a broken click case would look the same as a slow renderer. A smoke run checks that each case
 * drives, never its numbers.
 */
function smokeSize(p) {
    if (p.kind === "element") return { n: Math.min(p.n, 200) };
    if (/-yed$/.test(p.graph)) return { graph: "gen-1k-yed" };
    if (/^gen-|^staff-/.test(p.graph)) return { graph: "gen-1k" };
    return {};
}

const [cmd, file, ...rest] = process.argv.slice(2);
const { values: o } = parseArgs({
    args: cmd === "tier" ? rest.slice(1) : rest,
    options: {
        sizes: { type: "string", default: "1k,10k,50k,100k" },
        paths: { type: "string", default: "objects,batched" },
        dims: { type: "string", default: "3d,2d" },
        modes: { type: "string", default: "plain,styled" },
        "dpr2-sizes": { type: "string", default: "50k,100k" },
        reps: { type: "string" },
        only: { type: "string" },
        dist: { type: "string", default: join(REPO, "graphty/dist") },
        features: { type: "string", default: ",file-styles" },
        graphs: { type: "string", default: "lesmis,yed-live,gen-1k,gen-10k,staff-50k,gen-100k" },
        "app-dims": { type: "string", default: "3d,2d" },
        spec: { type: "string" },
        page: { type: "string" },
    },
});
// `check`: that every input a tier names is one a page of its kind runs (no browser).
if (cmd === "check") {
    const bad = unknownIds();
    for (const [t, pages] of Object.entries(TIERS)) console.log(t, pages.map((p) => p.page).join(" "));
    if (bad.length) {
        console.error("not run by any page: " + bad.join(", "));
        process.exit(1);
    }
    process.exit(0);
}
if (!file) throw new Error("usage: see the top of interaction-latency.mjs");
let out = resolve(file);
if (cmd !== "tier") mkdirSync(dirname(out), { recursive: true });

if (cmd === "report") report(out);
else if (cmd === "page") {
    const spec = JSON.parse(o.spec);
    // The stall watchdog: a page process that makes no progress for STALL_MS (a case's repetition, a load, a
    // phase's set-up) records the case in flight as died and exits, and the parent carries on without it.
    Object.assign(doing, { out, spec: { ...spec, tierPage: spec.page }, since: Date.now() });
    setInterval(() => {
        if (Date.now() - doing.since > STALL_MS) died(`no progress for ${Math.round(STALL_MS / 1000)} s`);
    }, 5000).unref();
    if (spec.kind === "app") await appPage(spec, out);
    else await elementPage(spec, out);
} else if (cmd === "element" || cmd === "app" || cmd === "tier") {
    const specs = [];
    const reps = Number(o.reps ?? 5);
    if (cmd === "tier") {
        // `tier <quick|full> <results.jsonl>`: the file is the second word here.
        const [name, file2] = [file, rest[0]];
        if (!TIERS[name]) throw new Error(`unknown tier ${name}: quick or full`);
        const bad = unknownIds();
        if (bad.length) throw new Error(`tier lists name inputs no page runs: ${bad.join(", ")}`);
        for (const p of TIERS[name])
            if (!o.page || o.page.split(",").includes(p.page))
                specs.push({
                    ...p,
                    ...(SMOKE ? smokeSize(p) : {}),
                    reps: Number(o.reps ?? 3),
                    dist: o.dist,
                    tier: name,
                    only: o.only ?? p.only,
                });
        out = resolve(file2 ?? "");
    } else if (cmd === "element") {
        const dpr2 = new Set(o["dpr2-sizes"].split(",").filter(Boolean));
        for (const s of o.sizes.split(","))
            for (const dpr of dpr2.has(s) ? [1, 2] : [1])
                for (const mode of o.modes.split(","))
                    for (const dim of o.dims.split(","))
                        for (const path of o.paths.split(","))
                            specs.push({ kind: "element", n: SIZES[s], dim, path, mode, dpr, reps, only: o.only });
    } else
        for (const graph of o.graphs.split(","))
            for (const features of o.features.split(","))
                for (const dim of o["app-dims"].split(","))
                    specs.push({ kind: "app", graph, features, dim, dist: o.dist, reps, only: o.only });
    mkdirSync(dirname(out), { recursive: true });
    const wrap = (process.env.LAT_WRAP ?? "").split(" ").filter(Boolean);
    if (!existsSync(out)) appendFileSync(out, "");
    // Resuming into a results file: the same page keys, so each page carries on past the cases it recorded.
    const runTag = resumeTag(out) ?? Date.now().toString(36);
    specs.forEach((spec, i) => {
        spec.key = `${runTag}-${i}`;
        console.log("==", JSON.stringify(spec));
        runPage(spec, out, wrap);
    });
} else throw new Error(`unknown command ${cmd}`);
