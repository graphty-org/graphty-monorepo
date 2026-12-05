// What the owner asked the main cut to show, held by the cut itself: node --test tools/demo-video/lib/cut-shows.test.mjs
//  - the large-graph layout takes shape and finishes on screen (2026-11-20: "it never takes a shape ... it cuts away
//    to the final rendering"): gpu-resolve plays from before the layout starts through its "settled" mark, nothing cut;
//  - "Put it on a map should show assigning location in the data panel": assign-location plays whole, from its first
//    action to "location set", and the map drawn from those columns (money-map) follows it, through "landed".
// settle-check.mjs measures the recorded take of gpu-resolve (shape and rest); this test holds the edit.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { allClips } from "./clips.mjs";

const cut = JSON.parse(readFileSync(join(import.meta.dirname, "../cuts/main-chapters.json"), "utf8"));
const items = cut.sections.flatMap((s) => s.items ?? []);
const clips = new Map((await allClips()).map((c) => [c.id, c]));

/**
 * The one item of the main cut that plays a clip.
 * @param id - the clip
 * @returns its index and the item
 */
function played(id) {
    const at = items.findIndex((i) => i.clip === id && !i.skip);
    assert.ok(at >= 0, `the main cut does not play ${id}`);
    return { at, item: items[at] };
}

/**
 * Fails unless the clip marks `mark` in its run and the item plays through it.
 * @param item - the cut's item
 * @param mark - the clip's mark the shot must reach
 */
function reaches(item, mark) {
    assert.match(
        String(clips.get(item.clip).run),
        new RegExp(String.raw`mark\("${mark}"\)`),
        `${item.clip} never marks "${mark}"`,
    );
    assert.equal(item.seconds, undefined, `${item.clip}: "seconds" can end the shot before "${mark}"`);
    assert.ok(!item.drop && !item.dropMarks, `${item.clip}: a dropped span hides part of what it shows`);
    assert.ok(item.to?.[0] === mark && item.to[1] >= 0, `${item.clip} must play to ["${mark}", >= 0]`);
}

test("the large-graph layout is shown from the scatter until it settles", () => {
    const { item } = played("gpu-resolve");
    reaches(item, "settled");
    const start = item.ramp?.[0]?.[0] ?? item.at;
    assert.ok(
        Array.isArray(start) && start[0] === "layout started" && start[1] <= 0,
        "the shot starts after the layout did",
    );
});

test("the map chapter shows the location columns assigned in the Data panel, then the map they make", () => {
    const { at, item } = played("assign-location");
    for (const k of ["at", "from", "ramp", "speed"])
        assert.equal(item[k], undefined, `assign-location: "${k}" cuts into the assigning`);
    reaches(item, "location set");
    const next = items[at + 1];
    assert.equal(next?.clip, "money-map", "the map drawn from those columns must follow");
    reaches(next, "landed");
});
