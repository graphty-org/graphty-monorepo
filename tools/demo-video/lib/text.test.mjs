// Every word a viewer reads in any demo video, held to the text rules: node --test tools/demo-video/lib/text.test.mjs
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { allClips } from "./clips.mjs";
import { cutText, cutTextProblems, textProblems } from "./text.mjs";

const CUTS = join(import.meta.dirname, "../cuts");
const cuts = readdirSync(CUTS)
    .filter((f) => f.endsWith(".json"))
    .map((f) => ({ file: f, cut: JSON.parse(readFileSync(join(CUTS, f), "utf8")) }));
const clips = await allClips();

test("the rules catch a wrong term, a double hyphen and a long line", () => {
    assert.match(textProblems("Drag the dots apart").join(), /"dots"/);
    assert.match(textProblems("One dot per account").join(), /"dots"/);
    assert.match(textProblems("Free -- graphty.app").join(), /"--"/);
    assert.match(textProblems("Network analysis in your browser, for fraud and biology").join(), /characters/);
    assert.deepEqual(textProblems("Color accounts by community"), []);
    assert.deepEqual(textProblems("Data: Open Targets Platform; STRING v12.5, and more", { long: true }), []);
});

test("every clip's caption reads in a glance, with the right words", () => {
    assert.ok(clips.length > 0, "no clips found");
    const bad = clips.flatMap((c) => textProblems(c.caption ?? "").map((p) => `${c.id}: ${p}`));
    assert.deepEqual(bad, []);
});

test("every line of every cut (captions, cards, chapter names, markers) reads in a glance, with the right words", () => {
    const lines = cuts.flatMap(({ cut }) => cutText(cut));
    for (const k of ["caption", "lines", "laterLines", "smallLines", "marker", "name.title", "name.subtitle"])
        assert.ok(
            lines.some((l) => l.where.includes(k)),
            `no cut has a ${k}: the sweep misses that field`,
        );
    const bad = cuts.flatMap(({ file, cut }) => cutTextProblems(cut).map((p) => `${file}: ${p}`));
    assert.deepEqual(bad, []);
});

test("every clip a cut plays is defined, or the cut skips it with a reason", () => {
    const ids = new Set(clips.map((c) => c.id));
    const missing = [];
    for (const { file, cut } of cuts)
        for (const sec of cut.sections ?? [])
            for (const item of sec.items ?? []) {
                if (item.skip) continue;
                const named = [item.clip, item.over?.clip, ...(item.montage ?? []).map((m) => m.clip)];
                for (const id of named) if (id && !ids.has(id)) missing.push(`${file}: ${id}`);
            }
    assert.deepEqual(missing, []);
});
