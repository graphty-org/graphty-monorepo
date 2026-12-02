// The intro plays the music the owner chose: node --test tools/demo-video/lib/intro-music.test.mjs
// Owner, 2026-11-26: "let's use the bright wind-led orchestral for now"; 2026-11-25: "more layered -- bringing in
// different instruments to build up the track ... timed to the inflection points: quiet and curious during the 2d
// section; reveal to 'ooo' at 3d ... ending on a big major chord", and "The whoosh past the nodes is too cheesy, just
// drop that". The first test holds the edit; the second decodes the score every top intro plays and measures it.
// Audio is never in git (data/audio/LICENSES.md), so the measurement runs where the score is: on the machine that
// assembles the video, under <main>/tmp/demo-video. Elsewhere (CI) it is skipped and says so.
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";

import { FFMPEG, OUT } from "./env.mjs";

const SCORE = "~/music28/wind-led-earth-orchestra/final.wav";
const CUTS = join(import.meta.dirname, "../cuts");
const intros = readdirSync(CUTS)
    .filter((f) => f.startsWith("intro-") && f.endsWith(".json"))
    .map((f) => ({ file: f, ...JSON.parse(readFileSync(join(CUTS, f), "utf8")) }));
const top = intros.filter((c) => c.top);

test("every intro listed first on the review page plays the wind-led score, with no whoosh", () => {
    assert.ok(top.length > 0, "no intro is listed first on the review page");
    for (const cut of top) {
        assert.equal(cut.music?.file, SCORE, `${cut.file} plays ${cut.music?.file}`);
        assert.doesNotMatch(JSON.stringify({ ...cut, note: "" }), /whoosh/i, `${cut.file} lays a whoosh effect`);
    }
});

// ---- measuring the sound ----

const SR = 22050;
const N = 4096;
const HOP = 512;
const PC = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/**
 * Decode a file to mono samples.
 * @param file - an audio file
 * @returns its samples at SR
 */
function decode(file) {
    const r = spawnSync(FFMPEG, ["-v", "error", "-i", file, "-ac", "1", "-ar", String(SR), "-f", "f32le", "-"], {
        maxBuffer: 1 << 30,
    });
    assert.equal(r.status, 0, `ffmpeg could not decode ${file}: ${r.stderr}`);
    return new Float32Array(r.stdout.buffer, r.stdout.byteOffset, r.stdout.length / 4);
}

/**
 * Power spectrum of one Hann-windowed frame (in-place radix-2 FFT).
 * @param x - the samples
 * @param at - first sample of the frame
 * @returns power per bin, N/2 bins
 */
function spectrum(x, at) {
    const re = new Float64Array(N);
    const im = new Float64Array(N);
    for (let i = 0; i < N; i++) re[i] = (x[at + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
    for (let i = 1, j = 0; i < N; i++) {
        let b = N >> 1;
        for (; j & b; b >>= 1) j ^= b;
        j ^= b;
        if (i < j) [re[i], re[j]] = [re[j], re[i]];
    }
    for (let len = 2; len <= N; len <<= 1) {
        const a = (-2 * Math.PI) / len;
        for (let i = 0; i < N; i += len)
            for (let k = 0; k < len / 2; k++) {
                const c = Math.cos(a * k);
                const s = Math.sin(a * k);
                const p = i + k;
                const q = p + len / 2;
                const tr = re[q] * c - im[q] * s;
                const ti = re[q] * s + im[q] * c;
                re[q] = re[p] - tr;
                im[q] = im[p] - ti;
                re[p] += tr;
                im[p] += ti;
            }
    }
    const out = new Float64Array(N / 2);
    for (let i = 0; i < N / 2; i++) out[i] = re[i] * re[i] + im[i] * im[i];
    return out;
}

/**
 * Momentary loudness (EBU R128, 400 ms windows every 100 ms), as ffmpeg's ebur128 filter reports it.
 * @param file - an audio file
 * @returns each window's end time (s) and loudness (LUFS)
 */
function momentary(file) {
    const r = spawnSync(
        FFMPEG,
        ["-hide_banner", "-nostats", "-loglevel", "verbose", "-i", file, "-af", "ebur128", "-f", "null", "-"],
        {
            encoding: "utf8",
            maxBuffer: 1 << 28,
        },
    );
    return [...r.stderr.matchAll(/t: *([\d.]+) .*?M: *(-?[\d.]+)/g)].map((g) => ({
        t: Number(g[1]),
        lufs: Number(g[2]),
    }));
}

const db = (p) => 10 * Math.log10(p + 1e-20);
const bin = (hz) => Math.round((hz * N) / SR);
const frames = (x, t0, t1) => {
    const out = [];
    for (let t = t0; t + N / SR <= t1; t += HOP / SR) out.push({ t, p: spectrum(x, Math.round(t * SR)) });
    return out;
};
const bandPower = (p, lo, hi) => {
    let s = 0;
    for (let i = bin(lo); i < bin(hi); i++) s += p[i];
    return s;
};
// third-octave bands, 50 Hz to 10 kHz
const BANDS = Array.from({ length: 24 }, (_, i) => 50 * 2 ** (i / 3)).filter((f) => f * 2 ** (1 / 3) < 10500);

/**
 * Level and fill of a stretch. Fill is the effective number of third-octave bands sharing its energy (the
 * exponent of the entropy of their amplitudes, tilted 3 dB an octave above 200 Hz, as music falls about that
 * much): the same sound played louder keeps its fill, and an instrument in a register that was quiet raises it.
 * @param x - the samples
 * @param t0 - start, s
 * @param t1 - end, s
 * @returns level (dB) and fill (bands)
 */
function texture(x, t0, t1) {
    const fs = frames(x, t0, t1);
    const bands = BANDS.map((f) => fs.reduce((s, fr) => s + bandPower(fr.p, f, f * 2 ** (1 / 3)), 0) / fs.length);
    const lv = bands.map((b, i) => db(b) + 3 * Math.max(0, Math.log2(BANDS[i] / 200)));
    const top = Math.max(...lv);
    const w = lv.map((v) => 10 ** (Math.max(v - top, -60) / 20));
    const sum = w.reduce((a, b) => a + b, 0);
    const fill = Math.exp(-w.reduce((a, v) => a + (v / sum) * Math.log(v / sum), 0));
    return { level: Number(db(bands.reduce((a, b) => a + b, 0)).toFixed(1)), fill: Number(fill.toFixed(1)) };
}

/**
 * Strength of each pitch class over a stretch, 80 Hz to 2 kHz.
 * @param x - the samples
 * @param t0 - start, s
 * @param t1 - end, s
 * @returns twelve strengths, C first
 */
function chroma(x, t0, t1) {
    const c = new Array(12).fill(0);
    for (const { p } of frames(x, t0, t1))
        for (let i = bin(80); i < bin(2000); i++)
            c[(Math.round(12 * Math.log2((i * SR) / N / 440)) + 69 + 1200) % 12] += p[i];
    return c;
}

/**
 * The biggest swell of the 1.5-10 kHz band over its own surroundings (median of the 3 s around it) inside a
 * stretch: a whoosh is exactly such a swell.
 * @param x - the samples
 * @param t0 - start, s
 * @param t1 - end, s
 * @returns the swell in dB and where it peaks
 */
function hissSwell(x, t0, t1) {
    const fs = frames(x, Math.max(0, t0 - 1.5), t1 + 1.5).map((f) => ({ t: f.t, v: db(bandPower(f.p, 1500, 10000)) }));
    const w = Math.round((0.25 * SR) / HOP);
    const smooth = fs.map((_, i) => {
        const s = fs.slice(Math.max(0, i - w), i + w + 1);
        return s.reduce((a, b) => a + b.v, 0) / s.length;
    });
    let best = { swell: -Infinity, t: 0 };
    fs.forEach((f, i) => {
        if (f.t < t0 || f.t > t1) return;
        const around = smooth.filter((_, j) => Math.abs(fs[j].t - f.t) <= 1.5).sort((a, b) => a - b);
        const swell = smooth[i] - around[around.length >> 1];
        if (swell > best.swell) best = { swell, t: f.t };
    });
    return best;
}

/**
 * Add a whoosh (high-passed noise swelling and fading over 1 s) to a copy of the samples.
 * @param x - the samples
 * @param at - where it starts, s
 * @returns the copy
 */
function withWhoosh(x, at) {
    const y = Float32Array.from(x);
    let seed = 1;
    let last = 0;
    const len = SR;
    let peak = 0;
    for (const v of x) peak = Math.max(peak, Math.abs(v));
    for (let i = 0; i < len; i++) {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        const n = seed / 1073741824 - 1;
        y[Math.round(at * SR) + i] += 0.25 * peak * Math.sin((Math.PI * i) / len) ** 2 * (n - last);
        last = n;
    }
    return y;
}

test("the score builds at the 2D, 3D and flight moments, ends on a big major chord, and has no whoosh", (t) => {
    if (!existsSync(FFMPEG) || !existsSync(join(OUT, "music28"))) {
        t.skip(`no scores or ffmpeg under ${OUT}: audio is never in git; this runs where the video is assembled`);
        return;
    }
    for (const cut of top) {
        const file = resolve(cut.music.file.replace(/^~\//, OUT + "/"));
        assert.ok(existsSync(file), `${cut.file} names ${file}, which is not on this machine`);
        const x = decode(file);
        // the score's own sections, on the cut's bars: each moment is measured alone, a little inside its edges, so
        // one section's build is never credited to the next
        const bar = (k) => cut.offset + (k * 4 * 60) / cut.bpm;
        const section = (a, b) => texture(x, bar(a) + 0.1, bar(b) - 0.2);
        const twoD = section(0, 5);
        const reveal = section(5, 7);
        const ignite = section(7, 8);
        const flight = section(9, 11);
        t.diagnostic(`2D ${JSON.stringify(twoD)} reveal ${JSON.stringify(reveal)} ignite ${JSON.stringify(ignite)}`);
        t.diagnostic(`flight ${JSON.stringify(flight)}`);
        assert.ok(reveal.level > twoD.level + 4, `${cut.file}: the 3D reveal is not louder than the quiet 2D start`);
        // the raw take the score was built from grows here by 2.7 bands; the layered score by 3.7
        assert.ok(reveal.fill > twoD.fill + 3.2, `${cut.file}: no new instruments come in at the 3D reveal`);
        // the flight builds on the last full section before it (the communities; the hush bar between is a breath)
        // without the trombones, tuba and snare that enter there it is 1.8 dB louder and 3.0 bands fuller; with them
        // 5.1 dB and 3.8 bands
        assert.ok(flight.level > ignite.level + 3.5, `${cut.file}: the flight does not build on the communities`);
        assert.ok(flight.fill > ignite.fill + 3.5, `${cut.file}: no new instruments come in at the flight`);

        // the ending: the logo's chord is D major (its D, F# and A are the three strongest pitch classes, with F#,
        // the major third, well over F, the minor one) and it is the loudest moment of the score
        const end = chroma(x, bar(15), bar(15) + 0.6);
        const rank = end.map((v, i) => [v, PC[i]]).sort((a, b) => b[0] - a[0]);
        t.diagnostic(
            `final chord ${rank
                .slice(0, 4)
                .map(([v, n]) => `${n}:${(v / rank[0][0]).toFixed(2)}`)
                .join(" ")}`,
        );
        assert.deepEqual(
            rank
                .slice(0, 3)
                .map(([, n]) => n)
                .sort(),
            ["A", "D", "F#"],
            `${cut.file}: the final chord is not D major`,
        );
        assert.ok(db(end[6]) > db(end[5]) + 10, `${cut.file}: the final chord's third is not major`);
        const m = momentary(file);
        const hit = Math.max(...m.filter((w) => w.t >= bar(15) && w.t <= bar(15) + 1.5).map((w) => w.lufs));
        const before = m.filter((w) => w.t <= bar(15) - 0.4).reduce((a, w) => (w.lufs > a.lufs ? w : a));
        t.diagnostic(`final hit ${hit} LUFS, loudest before ${before.lufs} LUFS at ${before.t.toFixed(1)} s`);
        assert.ok(hit > before.lufs + 1, `${cut.file}: the final chord is not the big hit`);

        // no whoosh past the nodes in the flight or over the globe; the same measure finds one when it is there
        const swell = hissSwell(x, bar(9), bar(14));
        const planted = hissSwell(withWhoosh(x, bar(9) + 0.5), bar(9), bar(14));
        t.diagnostic(
            `flight hiss swell ${swell.swell.toFixed(1)} dB at ${swell.t.toFixed(2)} s, with a whoosh ${planted.swell.toFixed(1)} dB`,
        );
        assert.ok(planted.swell > 6, "the whoosh measure misses a planted whoosh");
        assert.ok(
            swell.swell < 3,
            `${cut.file}: a whoosh swells ${swell.swell.toFixed(1)} dB at ${swell.t.toFixed(2)} s`,
        );
    }
});
