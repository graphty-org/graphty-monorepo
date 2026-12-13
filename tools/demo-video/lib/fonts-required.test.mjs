// A video is never rendered with its titles in a fallback font: node --test tools/demo-video/lib/fonts-required.test.mjs
// The cards and captions take the brand fonts (Outfit, Inter) from a built app (DEMO_DIST, else this
// checkout's graphty/dist). Pointed at a build with no fonts, assemble.mjs must refuse, not draw every
// title in a serif fallback (the 2026-12-02 main-draft.mp4).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { FFMPEG, TOOL } from "./env.mjs";

test("assemble.mjs refuses a build with no brand fonts", () => {
    const dir = mkdtempSync(join(tmpdir(), "demo-fonts-"));
    const dist = join(dir, "dist");
    mkdirSync(join(dist, "assets"), { recursive: true });
    writeFileSync(join(dist, "index.html"), "<!doctype html>");
    const cut = {
        name: "fonts",
        openOnPicture: true,
        sections: [{ marker: "One", items: [{ card: "placeholder", text: "Same frame", tag: "CHECK", seconds: 1.5 }] }],
    };
    writeFileSync(join(dir, "cut.json"), JSON.stringify(cut));
    const r = spawnSync(process.execPath, [join(TOOL, "assemble.mjs"), join(dir, "cut.json"), "--draft"], {
        encoding: "utf8",
        env: { ...process.env, DEMO_DIST: dist, DEMO_VIDEO_OUT: dir, DEMO_FFMPEG: FFMPEG },
    });
    assert.notEqual(r.status, 0, `assemble.mjs rendered with no fonts:\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /no Outfit or Inter font/);
});
