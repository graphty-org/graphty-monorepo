// Text burned into the video stays readable in a web player: node --test tools/demo-video/lib/look.test.mjs
// A player's scrubber and buttons cover the bottom 10% of the frame, so no text may be drawn there; a
// clip's caption sits in a band above the framed clip, large and bright on the ink background. Each
// picture is rendered by Chromium exactly as the video's frames are (look.mjs png) and its pixels measured.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { PNG } from "pngjs";

const dir = mkdtempSync(join(tmpdir(), "demo-look-"));
// look.mjs writes each picture's page under OUT/look: keep it in this test's own folder, never the
// main checkout's shared tmp/demo-video (env.mjs reads DEMO_VIDEO_OUT when it loads)
process.env.DEMO_VIDEO_OUT = dir;
const { H, W } = await import("./env.mjs");
const { closeLook, html, INK, png, STAGE } = await import("./look.mjs");
after(closeLook);

const ink = [1, 3, 5].map((i) => Number.parseInt(INK.slice(i, i + 2), 16));
// WCAG relative luminance of an sRGB color (0-255 channels)
const LINEAR = Array.from({ length: 256 }, (_, v) =>
    v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4,
);
const lum = (c) => c.reduce((s, v, i) => s + LINEAR[Math.round(v)] * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

/**
 * Render a picture and find its text: the pixels, laid over the ink background the way the video
 * lays a transparent picture, that stand out from that ink at a readable contrast (4.5:1 or more).
 * @param kind - a key of html
 * @param data - its fields
 * @returns the text pixels' bounds and the strongest contrast among them
 */
async function textOf(kind, data) {
    const img = PNG.sync.read(readFileSync(await png(kind, data, join(dir, `${kind}.png`))));
    assert.equal(img.width, W);
    assert.equal(img.height, H);
    const box = { top: H, bottom: -1, left: W, right: -1, best: 1 };
    for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4;
            const a = img.data[i + 3] / 255;
            const c = [0, 1, 2].map((k) => img.data[i + k] * a + ink[k] * (1 - a));
            const k = contrast(c, ink);
            if (k < 4.5) continue;
            box.best = Math.max(box.best, k);
            box.top = Math.min(box.top, y);
            box.bottom = Math.max(box.bottom, y);
            box.left = Math.min(box.left, x);
            box.right = Math.max(box.right, x);
        }
    return box;
}

// a caption at the longest record.mjs allows (42 characters), with the small right-hand label
const CAPTION = { text: "Find who pays whom across all the accounts", tag: "Synthetic data" };

test("a clip's caption is large, bright and above the clip, clear of the player's controls", async () => {
    const t = await textOf("caption", CAPTION);
    assert.ok(t.bottom >= 0, "the caption draws text");
    assert.ok(t.bottom < STAGE.y, `the caption's text ends at y ${t.bottom}; the clip starts at y ${STAGE.y}`);
    assert.ok(t.bottom - t.top >= 30, `the caption's text is ${t.bottom - t.top + 1} px tall (at least 30)`);
    assert.ok(t.best >= 7, `the caption's text has contrast ${t.best.toFixed(1)}:1 on the ink (at least 7:1)`);
    assert.ok(t.left >= STAGE.x && t.right < STAGE.x + STAGE.w, "the caption lines up with the clip below it");
});

// Every picture the video burns in, with fields that fill it. The placeholder card is left out: the
// assembler refuses to build a video that still holds one (assemble.mjs noPlaceholder).
const EVERY = {
    title: { lines: ["Graphs you can read", "Open, style and share"], laterLines: ["graphty.app"], reveal: true },
    chapter: { number: 3, title: "Arrange your network", sub: "Data: Les Miserables (Knuth, 1993)" },
    end: { lines: ["Free in your browser"], smallLines: ["Open source: github.com/graphty-org"] },
    caption: CAPTION,
    label: { text: "Shortest path" },
    chapterName: { number: 3, title: "Arrange your network", subtitle: "Circle, tree and map", big: true },
    chapterNameSmall: { number: 3, title: "Arrange your network" },
};

test("no picture the video burns in draws text in the bottom 10% of the frame", async () => {
    const kinds = Object.keys(html).filter((k) => !["placeholder", "stage", "corners"].includes(k));
    for (const k of kinds) assert.ok(k in EVERY, `look.mjs has a new picture "${k}": add it to EVERY`);
    for (const [name, data] of Object.entries(EVERY)) {
        const t = await textOf(name === "chapterNameSmall" ? "chapterName" : name, data);
        assert.ok(t.bottom >= 0, `${name} draws text`);
        assert.ok(t.bottom < H * 0.9, `${name}'s text reaches y ${t.bottom}, under the player's controls`);
    }
});
