// Every title card that places its logo (`logoY`) puts its lines just under the logo, even over a
// subject such as the growth intro's globe: renders each card's HTML and measures the gap.
// Run: node --test tools/demo-video/lib/title-card.test.mjs
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

/** The most px between the logo's bottom and the first line's top that still reads as "just under". */
const MAX_GAP = 60;

// look.mjs reads the built app's fonts at import; without a build, fall back fonts change nothing here.
const dist = process.env.DEMO_DIST || join(import.meta.dirname, "../../../graphty/dist");
if (!existsSync(join(dist, "assets"))) {
    process.env.DEMO_DIST = mkdtempSync(join(tmpdir(), "title-card-"));
    mkdirSync(join(process.env.DEMO_DIST, "assets"));
}
const { html } = await import("./look.mjs");

const CUTS = join(import.meta.dirname, "../cuts");
const cards = readdirSync(CUTS)
    .filter((f) => f.endsWith(".json"))
    .flatMap((file) => {
        const found = [];
        const walk = (v) => {
            if (Array.isArray(v)) v.forEach(walk);
            else if (v && typeof v === "object") {
                if (v.card === "title" && v.logoY !== undefined) found.push({ file, card: v });
                Object.values(v).forEach(walk);
            }
        };
        walk(JSON.parse(readFileSync(join(CUTS, file), "utf8")));
        return found;
    });

test("some title card places its logo", () => assert.ok(cards.length > 0));

/**
 * The px a declaration sets in an inline style (`name:Npx`, the first match).
 * @param style - the inline style
 * @param name - the property
 * @returns its px
 */
const px = (style, name) => Number(new RegExp(`(?:^|;)${name}:(-?[\\d.]+)px`).exec(style)?.[1]);

/**
 * The logo's bottom and the first line's top, in px from the frame's top, read from the card's
 * absolutely placed HTML: the logo's middle at its `top` (translateY(-50%)), the lines' box at its
 * `top` plus its `margin-top`, and the first line's own `margin-top` below that.
 * @param page - the card's HTML
 * @returns `logoBottom` and `linesTop`
 */
const measure = (page) => {
    const logo = /<div class="logo" style="([^"]*)"><svg style="([^"]*)"/.exec(page);
    const box = /<div style="(position:absolute[^"]*margin-top:[^"]*)"><div class="sub" style="([^"]*)"/.exec(page);
    assert.ok(logo && box, "a placed title card has a placed logo and lines");
    return {
        logoBottom: px(logo[1], "top") + px(logo[2], "height") / 2,
        linesTop: px(box[1], "top") + px(box[1], "margin-top") + px(box[2], "margin-top"),
    };
};

test("every placed title card's lines start just under the logo", () => {
    for (const { file, card } of cards) {
        const { logoBottom, linesTop } = measure(html.title({ ...card, over: true }));
        const gap = linesTop - logoBottom;
        assert.ok(gap >= 0 && gap <= MAX_GAP, `${file}: lines start ${gap}px below the logo (want 0-${MAX_GAP})`);
    }
});
