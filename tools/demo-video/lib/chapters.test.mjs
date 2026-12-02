// Self-check of the chapter rules over every cut: node --test tools/demo-video/lib/chapters.test.mjs
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { bigNameFade, CHAPTER_FLOOR, nameHoldSeconds, numberNames, readingSeconds } from "./chapters.mjs";

const CUTS = join(import.meta.dirname, "../cuts");
const cuts = readdirSync(CUTS)
    .filter((f) => f.endsWith(".json"))
    .map((f) => ({ file: f, ...JSON.parse(readFileSync(join(CUTS, f), "utf8")) }));
const clipOf = (id) => {
    const dir = join(import.meta.dirname, "../clips");
    for (const d of readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()))
        for (const f of readdirSync(join(dir, d.name)).filter((n) => n.endsWith(".mjs"))) {
            const src = readFileSync(join(dir, d.name, f), "utf8");
            if (src.includes(`id: "${id}"`)) return src;
        }
    return null;
};

test("every chapter name in every cut stays large long enough to read, over however many parts", () => {
    let names = 0;
    for (const cut of cuts)
        for (const s of numberNames(cut.sections ?? [])) {
            if (!s.name) continue;
            names++;
            const hold = nameHoldSeconds(s.name);
            const text = `Chapter ${s.name.number} ${s.name.title} ${s.name.subtitle ?? ""}`;
            assert.ok(hold >= CHAPTER_FLOOR, `${cut.file}: "${s.name.title}" ${hold} s`);
            assert.ok(hold >= readingSeconds(text), `${cut.file}: "${s.name.title}" shorter than its reading time`);
            // the first part may be shorter than the hold: the name is still up on the next one
            const first = s.items[0].seconds ?? 3;
            const onFirst = bigNameFade(hold, 0);
            assert.ok(onFirst.st + onFirst.d >= Math.min(hold, first) - 1e-9);
            if (first < hold) assert.ok(bigNameFade(hold, first - 0.4), `${cut.file}: "${s.name.title}" gone early`);
        }
    assert.ok(names > 0, "no cut has chapter names to check");
});

test("bigSeconds can lengthen the large name, never shorten it", () => {
    const name = { number: 1, title: "The basics", subtitle: "Open a network, explore it, save it" };
    assert.equal(nameHoldSeconds({ ...name, bigSeconds: 1 }), nameHoldSeconds(name));
    assert.ok(nameHoldSeconds({ ...name, bigSeconds: 9 }) > nameHoldSeconds(name));
    assert.equal(bigNameFade(nameHoldSeconds(name), 20), null);
});

test("chapters are numbered by their place, and a stale number stops the build", () => {
    const named = numberNames([{ name: { title: "a" } }, { marker: "x" }, { name: { title: "b" } }]);
    assert.deepEqual(
        named.map((s) => s.name?.number),
        [1, undefined, 2],
    );
    assert.throws(() => numberNames([{ name: { title: "a", number: 2 } }]), /says number 2/);
});

test("the openings sell understanding, not the shape of a network", () => {
    const main = cuts.find((c) => c.file === "main-chapters.json");
    const firstClip = main.sections[0].items.find((i) => i.clip).clip;
    const caption = /caption: "([^"]*)"/.exec(clipOf(firstClip))[1];
    const intro = cuts.find((c) => c.file === "intro-growth.json");
    const titles = JSON.stringify(intro.sections.flatMap((s) => s.items.filter((i) => i.card === "title")));
    for (const text of [caption, titles]) assert.doesNotMatch(text, /shape/i, text);
    assert.match(titles, /hiding/);
});

// The owner's asks for the main video (2026-11-27, 2026-11-29): 3 to 5 minutes; a first chapter that teaches the
// basics, running a layout, an algorithm and a style, not only opening files; notes, voice and graph databases shown;
// and chapter subtitles that say what a viewer gets from graphty, not which part of the screen a feature sits in.
const main = cuts.find((c) => c.file === "main-chapters.json");
const clipsOf = (section) => section.items.filter((i) => i.clip).map((i) => i.clip);

test("the main video runs 3 to 5 minutes once its intro of about half a minute is joined in front", () => {
    const parts = main.sections.flatMap((s) => s.items);
    const seconds = parts.reduce((t, i) => t + (i.seconds ?? 3), 0) - ((parts.length - 1) * main.crossfadeMs) / 1000;
    assert.ok(seconds + 30 >= 180 && seconds + 30 <= 300, `${seconds.toFixed(1)} s of chapters`);
});

test("the first chapter opens a network and runs a layout, an algorithm and a style on it", () => {
    const first = clipsOf(main.sections[0]);
    for (const clip of ["basics-open-sample", "basics-circle", "basics-communities", "basics-bigger"])
        assert.ok(first.includes(clip), `chapter 1 lacks ${clip}: ${first.join(", ")}`);
    for (const id of first) assert.ok(clipOf(id), `no clip has id ${id}`);
    const opens = first.filter((id) => /open|import|drop|load/.test(id));
    assert.ok(opens.length <= 2, `chapter 1 spends itself on ways to open a file: ${opens.join(", ")}`);
});

test("the video shows notes, voice input and a graph database", () => {
    const all = main.sections.flatMap(clipsOf);
    for (const clip of ["advanced-notes", "advanced-say-and-point", "data-graph-query", "data-expand-node"])
        assert.ok(all.includes(clip), `the cut lacks ${clip}`);
});

test("every chapter subtitle says what a viewer gets, never which tool or key does it", () => {
    for (const s of main.sections.filter((x) => x.name)) {
        const sub = s.name.subtitle;
        assert.ok(sub, `chapter "${s.name.title}" has no subtitle`);
        assert.doesNotMatch(
            sub,
            /toolbar|\bmenu|\bbutton|\bpanel|\btab\b|\bkeys\b|keyboard|shortcut|faster|for a talk|every tool/i,
            `chapter "${s.name.title}": "${sub}"`,
        );
    }
});
