// Every word a viewer reads in any demo video, held to the text rules: node --test tools/demo-video/lib/text.test.mjs
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { allClips } from "./clips.mjs";
import { cutText, cutTextProblems, repeatedSubtitles, textProblems } from "./text.mjs";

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

// The owner (2026-11-29): "'toolbar names every tool' isn't what a user needs to know ... the chapters are subtitled
// with what the user needs to know about the graphty app -- how to use it, what it does, how it helps them understand
// their data". Every line says what the viewer does or gets, never which part of the screen; a chapter's
// subtitle never sells keys or speed; no two chapters say the same thing.
test("the rules catch a part of the screen, a chapter sold by its keys, and two chapters saying the same", () => {
    assert.match(textProblems("The toolbar names every tool").join(), /part of the screen/);
    assert.match(textProblems("Table, inspector, clean-up and export").join(), /"inspector"/);
    for (const t of ["Keyboard and camera", "Move faster with keys and saved views", "Make it stand out for a talk"])
        assert.match(textProblems(t, { chapter: true }).join(), /how or how fast/, t);
    assert.deepEqual(textProblems("Find key nodes, groups and paths", { chapter: true }), []);
    assert.deepEqual(textProblems("Press F to fit the graph"), [], "a caption under a shot may name its key");
    assert.equal(
        repeatedSubtitles(["Open a network, find groups and key nodes", "Find key nodes, groups and paths"]).length,
        1,
    );
    assert.deepEqual(
        repeatedSubtitles(["Open a network, explore it, save it", "Find key nodes, groups and paths"]),
        [],
    );
    const cut = {
        sections: [
            { marker: "Keys", name: { subtitle: "Keys" }, items: [{ clip: "c" }, { clip: "d", caption: "Own words" }] },
        ],
    };
    const lines = cutText(cut, [
        { id: "c", caption: "Hover the toolbar" },
        { id: "d", caption: "Hidden by the cut" },
    ]);
    assert.ok(
        lines.some((l) => l.text === "Hover the toolbar"),
        "a played clip's own caption is the cut's",
    );
    assert.ok(!lines.some((l) => l.text === "Hidden by the cut"));
    assert.equal(cutTextProblems(cut, [{ id: "c", caption: "Hover the toolbar" }]).length, 2);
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
    const bad = cuts.flatMap(({ file, cut }) => cutTextProblems(cut, clips).map((p) => `${file}: ${p}`));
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
