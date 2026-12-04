// Self-check of the chapter rules over every cut: node --test tools/demo-video/lib/chapters.test.mjs
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
    bigNameFade,
    CHAPTER_FLOOR,
    fasterThanFilmed,
    nameHoldSeconds,
    numberNames,
    pastUndercrank,
    readingSeconds,
} from "./chapters.mjs";
import { allClips } from "./clips.mjs";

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

test("the main video follows the owner's chapter outline (2026-11-26), with no developer, privacy or accessibility chapter", () => {
    const main = cuts.find((c) => c.file === "main-chapters.json");
    const chapters = main.sections.filter((s) => s.name);
    assert.deepEqual(
        chapters.map((s) => s.name.title),
        [
            "The basics",
            "Style by your data",
            "Arrange your network",
            "Analyze",
            "Present and share",
            "Big graphs",
            "Data sources",
            "Data management",
            "Ask AI",
            "Keyboard and camera",
            "Styles and recipes",
            "Advanced styling",
            "Maps and globes",
            "VR and AR",
        ],
    );
    const clips = (title) => chapters.find((s) => s.name.title === title).items.map((i) => i.clip);
    const has = (title, ids) => {
        for (const id of ids) assert.ok(clips(title).includes(id), `"${title}" lacks ${id}`);
    };
    has("The basics", ["basics-toolbar", "basics-save"]);
    has("Data sources", ["spreadsheet", "data-filter", "combine-data"]);
    has("Data management", ["data-table", "data-inspector", "data-clean-up"]);
    has("Keyboard and camera", ["hotkeys-fly", "hotkeys-save-camera"]);
    has("Styles and recipes", ["styles-save", "styles-recipes"]);
    has("Advanced styling", ["advanced-own-model", "advanced-shader-gallery"]);
    has("VR and AR", ["ar-vr"]);
    for (const s of main.sections)
        assert.doesNotMatch(`${s.marker} ${s.name?.title ?? ""}`, /develop|privacy|accessib/i);
    // the takes the outline added are real clips
    for (const id of ["basics-toolbar", "styles-save", "styles-drop", "styles-recipes", "ar-vr"])
        assert.ok(clipOf(id), `no clip ${id}`);
});

test("the main demo is shortened by cutting footage, never by speeding a shot up (owner, 2026-11-26)", () => {
    const main = cuts.find((c) => c.file === "main-chapters.json");
    assert.equal(main.realTime, true, "the main cut must be realTime, so assemble.mjs refuses a sped-up shot");
    assert.ok(
        main.maxSeconds > 0 && main.maxSeconds <= 270,
        "the main cut needs a maxSeconds that keeps intro + main under 5 min",
    );
    assert.deepEqual(fasterThanFilmed(main.sections), []);
    // every realTime cut, whatever its name
    for (const cut of cuts.filter((c) => c.realTime)) assert.deepEqual(fasterThanFilmed(cut.sections), [], cut.file);
});

test("any stretch above 1x counts as speeding up, even when the ramp lands at 1x", () => {
    const one = (item) => fasterThanFilmed([{ items: [{ clip: "c", ...item }] }]);
    assert.deepEqual(
        one({
            ramp: [
                [0, 5],
                [10, 1],
            ],
        }),
        ["c: ramp plays at 5x"],
    );
    assert.deepEqual(one({ speed: 2 }), ['c: "speed: 2"']);
    assert.deepEqual(
        one({
            ramp: [
                [0, 1],
                [3, 0.5],
            ],
            drop: [4, 8],
        }),
        [],
    );
    assert.deepEqual(one({ speed: 1 }), []);
});

// Intro shots that race past their undercrank today, to be re-cut by issue #11021 (or the clip
// re-filmed slower and its `undercrank` raised). Remove an entry once its cut is fixed: the test
// fails on any shot not listed here, and on a listed one that no longer races.
const PAST_UNDERCRANK_11021 = {
    "intro-genesis.json": ["genesis-globe: plays at 3x, filmed 2x slow"],
    "intro-growth-30.json": [
        "growth-world: plays at 5.26x, 6.14x, 7.01x, 7.4x, 6.27x, 6.97x, 7.49x, 10.32x, 15.97x, 16.25x, 5.17x, 15.5x, 5.17x, 5.17x, filmed 3x slow",
        "growth-world: plays at 5.17x, 10.34x, 10.31x, 10.58x, 14.67x, 15.76x, 8.29x, 8.69x, 7.88x, 6.25x, filmed 3x slow",
    ],
    "intro-growth.json": [
        "growth-world: plays at 3.1x, 3.5x, 3.6x, 3.3x, 3.8x, 4x, 4.4x, 9.6x, 9.6x, 3.1x, 9.3x, 3.1x, 3.2x, filmed 3x slow",
        "growth-world: plays at 3.2x, 3.6x, 7.2x, 8.4x, 9x, 9.6x, 4.8x, 3.8x, filmed 3x slow",
    ],
    "intro-hunt.json": ["hunt-lock: plays at 2.18x, 2.56x, 2.5x, filmed 2x slow"],
    "intro-shape.json": [
        "shape-tangle: plays at 30x, 2.131x, filmed 2x slow",
        "shape-morph: plays at 3x, 3x, 3x, filmed 2x slow",
    ],
    "intro-shapehunt.json": [
        "shapehunt-tangle: plays at 1.2x, 1.15x, filmed 1x slow",
        "shape-morph: plays at 3x, 3x, 3x, filmed 2x slow",
        "shape-globe: plays at 2.5x, 4x, 5x, filmed 2x slow",
    ],
};

test("no intro shot plays faster than its clip was filmed slow (its undercrank)", async () => {
    const undercrank = new Map((await allClips()).map((c) => [c.id, c.undercrank]));
    for (const cut of cuts.filter((c) => c.file.startsWith("intro-")))
        assert.deepEqual(
            pastUndercrank(cut.sections, (id) => undercrank.get(id)),
            PAST_UNDERCRANK_11021[cut.file] ?? [],
            cut.file,
        );
});

test("a ramp may reach its clip's undercrank but not pass it; an undeclared clip was filmed at 1x", () => {
    const one = (item, k) => pastUndercrank([{ items: [{ clip: "c", ...item }] }], () => k);
    assert.deepEqual(
        one(
            {
                ramp: [
                    [0, 2],
                    [3, 1],
                ],
            },
            2,
        ),
        [],
    );
    assert.deepEqual(one({ ramp: [[0, 2.5]] }, 2), ["c: plays at 2.5x, filmed 2x slow"]);
    assert.deepEqual(one({ ramp: [[0, 1.2]] }, undefined), ["c: plays at 1.2x, filmed 1x slow"]);
    assert.deepEqual(one({ speed: 3 }, 2), ["c: plays at 3x, filmed 2x slow"]);
});
