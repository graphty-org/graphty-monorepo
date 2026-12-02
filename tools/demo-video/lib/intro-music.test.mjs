// The intro plays the music the owner chose: node --test tools/demo-video/lib/intro-music.test.mjs
// Owner, 2026-11-26: "let's use the bright wind-led orchestral for now"; 2026-11-25: "The whoosh past the nodes is
// too cheesy, just drop that". The score itself (layers by section, its final D major chord, no whoosh) is measured
// by the score's own measure.py beside it in tmp/demo-video/music28; this test holds the edit.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const SCORE = "~/music28/wind-led-earth-orchestra/final.wav";
const CUTS = join(import.meta.dirname, "../cuts");
const intros = readdirSync(CUTS)
    .filter((f) => f.startsWith("intro-") && f.endsWith(".json"))
    .map((f) => ({ file: f, ...JSON.parse(readFileSync(join(CUTS, f), "utf8")) }));

test("every intro listed first on the review page plays the wind-led score, with no whoosh", () => {
    const top = intros.filter((c) => c.top);
    assert.ok(top.length > 0, "no intro is listed first on the review page");
    for (const cut of top) {
        assert.equal(cut.music?.file, SCORE, `${cut.file} plays ${cut.music?.file}`);
        assert.doesNotMatch(JSON.stringify({ ...cut, note: "" }), /whoosh/i, `${cut.file} lays a whoosh effect`);
    }
});
