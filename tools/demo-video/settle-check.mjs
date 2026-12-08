#!/usr/bin/env node
/**
 * Measures a recorded layout take: does the drawing visibly take shape, and does it stop moving on
 * screen before the take ends? Run it after record.mjs, before cutting:
 *
 *   node tools/demo-video/settle-check.mjs gpu-resolve
 *
 * The graph area of the take (the canvas between the side panels, above the toolbar) is read as
 * small gray frames, five a second.
 *  - Shape: the share of the graph area's cells holding anything drawn. A random scatter with its
 *    edges fills nearly every cell; groups pulled into clumps leave most of them empty. The share in
 *    the take's last frame must be at most --shape (default 0.5) of the share in its first frame.
 *  - Finish: the mean gray change between frames 0.2 s apart. After the clip's "settled" mark it
 *    must stay under --still (default 0.3 of 255) for at least --hold seconds (default 1) before the
 *    take ends, so the cut can show it at rest.
 *
 * Exits 1, naming the rule, when either fails.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { OUT } from "./lib/env.mjs";
import { run } from "./lib/ffmpeg.mjs";

const { values: o, positionals } = parseArgs({
    allowPositionals: true,
    options: {
        shape: { type: "string", default: "0.5" },
        still: { type: "string", default: "0.3" },
        hold: { type: "string", default: "1" },
    },
});
if (positionals.length !== 1) throw new Error("usage: settle-check.mjs <clip id>");
const id = positionals[0];
const meta = JSON.parse(readFileSync(join(OUT, "clips", `${id}.json`), "utf8"));
const mark = (name) => {
    const e = meta.events.find((x) => x.type === "mark" && x.name === name);
    if (!e) throw new Error(`${id} has no "${name}" mark`);
    return e.t / 1000;
};

// the graph area at 1920x1080: right of the left panels, left of the Style sidebar, above the toolbar
const AREA = { x: 300, y: 44, w: 1376, h: 940 };
const SW = 172;
const SH = 118;
const FPS = 5;
const raw = join(OUT, "review", `${id}-settle.gray`);
await run([
    "-i",
    join(OUT, "clips", `${id}.mp4`),
    "-vf",
    `fps=${FPS},crop=${AREA.w}:${AREA.h}:${AREA.x}:${AREA.y},scale=${SW}:${SH}:flags=area,format=gray`,
    "-f",
    "rawvideo",
    raw,
]);
const buf = readFileSync(raw);
const size = SW * SH;
const frames = [];
for (let i = 0; (i + 1) * size <= buf.length; i++) frames.push(buf.subarray(i * size, (i + 1) * size));

/**
 * The share of 4x4 cells holding anything drawn (brighter than the background by 12 levels).
 * @param f - a gray frame
 * @returns 0 to 1
 */
function filled(f) {
    const bg = [...f].sort((a, b) => a - b)[Math.floor(f.length * 0.05)];
    let on = 0;
    let all = 0;
    for (let y = 0; y + 4 <= SH; y += 4)
        for (let x = 0; x + 4 <= SW; x += 4) {
            let max = 0;
            for (let dy = 0; dy < 4; dy++)
                for (let dx = 0; dx < 4; dx++) max = Math.max(max, f[(y + dy) * SW + x + dx]);
            all += 1;
            if (max > bg + 12) on += 1;
        }
    return on / all;
}
const change = (a, b) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length;

const before = filled(frames[0]);
const after = filled(frames.at(-1));
const shaped = after <= before * Number(o.shape);
console.log(
    `shape: ${(before * 100).toFixed(0)}% of cells drawn at the start, ${(after * 100).toFixed(0)}% at the end`,
);

const settled = mark("settled");
let stillFrom;
for (let i = 1; i < frames.length; i++) {
    const t = i / FPS;
    const d = change(frames[i - 1], frames[i]);
    if (t >= settled - 4) console.log(`  ${t.toFixed(1).padStart(5)} s  change ${d.toFixed(3)}`);
    if (d >= Number(o.still)) stillFrom = undefined;
    else stillFrom ??= t;
}
const end = (frames.length - 1) / FPS;
const atRest =
    stillFrom !== undefined &&
    stillFrom <= Math.max(settled, end - Number(o.hold)) &&
    end - stillFrom >= Number(o.hold);
console.log(
    `finish: "settled" at ${settled.toFixed(1)} s, still from ${stillFrom?.toFixed(1) ?? "never"} s, take ends ${end.toFixed(1)} s`,
);
const fails = [
    shaped
        ? ""
        : `FAIL: the drawing never took shape (end ${after.toFixed(2)} > ${o.shape} x start ${before.toFixed(2)})`,
    atRest ? "" : `FAIL: the drawing is not at rest for ${o.hold} s before the take ends`,
].filter(Boolean);
console.log(fails.length ? fails.join("\n") : "ok");
process.exitCode = fails.length ? 1 : 0;
