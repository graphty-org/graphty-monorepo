// Every title card that places its logo (`logoY`) puts its lines just under the logo, even over a
// subject such as the growth intro's globe: renders each one in Chromium and measures the gap.
// Run: node --test tools/demo-video/lib/title-card.test.mjs
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { chromium } from "playwright";

/** The most px between the logo's bottom and the first line's top that still reads as "just under". */
const MAX_GAP = 60;

// look.mjs reads the built app's fonts at import; without a build, fall back fonts change nothing here.
const dist = process.env.DEMO_DIST || join(import.meta.dirname, "../../../graphty/dist");
if (!existsSync(join(dist, "assets"))) {
    process.env.DEMO_DIST = mkdtempSync(join(tmpdir(), "title-card-"));
    mkdirSync(join(process.env.DEMO_DIST, "assets"));
}
const { html } = await import("./look.mjs");
const { H, W } = await import("./env.mjs");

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

test("every placed title card's lines start just under the logo", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: W, height: H } });
        for (const { file, card } of cards) {
            await page.setContent(html.title({ ...card, over: true }));
            const { logoBottom, linesTop } = await page.evaluate(() => ({
                logoBottom: globalThis.document.querySelector(".logo svg").getBoundingClientRect().bottom,
                linesTop: globalThis.document.querySelector(".sub").getBoundingClientRect().top,
            }));
            const gap = linesTop - logoBottom;
            assert.ok(gap >= 0 && gap <= MAX_GAP, `${file}: lines start ${gap}px below the logo (want 0-${MAX_GAP})`);
        }
    } finally {
        await browser.close();
    }
});
