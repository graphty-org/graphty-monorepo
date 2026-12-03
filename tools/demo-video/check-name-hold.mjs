/**
 * Renders a short cut through assemble.mjs and measures, frame by frame in the finished mp4, how long
 * a section's large chapter name stays on screen. It must hold for the name's reading time (at least
 * the 4 s chapter floor) even when the section's first parts are shorter than that.
 *
 *   node tools/demo-video/check-name-hold.mjs [path/to/assemble.mjs]
 *
 * The section is eight identical 1.5 s placeholder cards, so the only thing that changes on screen
 * is the chapter name: each frame is compared with one from the end of the video, where only the
 * small name is left. Runs inside the recording and browser gate, like every render, and takes its
 * fonts from a built app (DEMO_DIST, else this checkout's graphty/dist).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { CHAPTER_FLOOR, NAME_FADE, nameHoldSeconds } from "./lib/chapters.mjs";
import { FFMPEG, FPS, TOOL } from "./lib/env.mjs";

const assemble = resolve(process.argv[2] ?? join(TOOL, "assemble.mjs"));
const name = { number: 1, title: "Style by your data", subtitle: "Color, size and shape from any column" };
const out = mkdtempSync(join(tmpdir(), "demo-name-hold-"));
const item = { card: "placeholder", text: "Same frame", tag: "CHECK", seconds: 1.5 };
const cut = {
    name: "name-hold",
    openOnPicture: true,
    sections: [{ marker: "One", name, items: Array.from({ length: 8 }, () => ({ ...item })) }],
};
writeFileSync(join(out, "cut.json"), JSON.stringify(cut));
const made = spawnSync(process.execPath, [assemble, join(out, "cut.json"), "--draft"], {
    stdio: "inherit",
    env: { ...process.env, DEMO_VIDEO_OUT: out, DEMO_FFMPEG: FFMPEG },
});
assert.equal(made.status, 0, "assemble.mjs failed");

// every frame, 192x108 gray
const [w, h] = [192, 108];
const raw = spawnSync(
    FFMPEG,
    ["-v", "error", "-i", join(out, "out/name-hold.mp4"), "-vf", `scale=${w}:${h},format=gray`, "-f", "rawvideo", "-"],
    { maxBuffer: 1 << 30 },
).stdout;
const frames = raw.length / (w * h);
const frame = (i) => raw.subarray(i * w * h, (i + 1) * w * h);
// the reference: 1.5 s before the end, after the large name is long gone and before the fade to black
const refAt = frames - Math.round(1.5 * FPS);
const ref = frame(refAt);
const diff = (i) => frame(i).reduce((s, v, k) => s + Math.abs(v - ref[k]), 0) / (w * h);

let last = -1;
for (let i = 0; i < refAt; i++) if (diff(i) > 2) last = i;
const shown = (last + 1) / FPS;
const hold = nameHoldSeconds(name);
console.log(`large name on screen ${shown.toFixed(2)} s; needs ${(hold - NAME_FADE).toFixed(2)} s at full opacity`);
assert.ok(diff(0) > 2, "the large name is not on the first frame");
assert.ok(shown >= Math.max(hold - NAME_FADE, CHAPTER_FLOOR), `large name gone after ${shown.toFixed(2)} s`);
assert.ok(shown <= hold + 0.2, `large name still up after ${shown.toFixed(2)} s: the check cannot see it fade`);
console.log(`ok (${out})`);
