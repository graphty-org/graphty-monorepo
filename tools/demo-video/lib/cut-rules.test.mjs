// Every cut follows the clip rules: node --test tools/demo-video/lib/cut-rules.test.mjs
// Files open on camera from a control the viewer can see, and the same data never settles through its
// force layout on camera twice in one video.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { allClips } from "../record.mjs";
import { cutProblems, playedClips, shownRuns } from "./cut-rules.mjs";
import { TOOL } from "./env.mjs";

const clips = await allClips();
const cuts = readdirSync(join(TOOL, "cuts")).filter((f) => f.endsWith(".json"));

test("every cut in cuts/ follows the clip rules", () => {
    assert.ok(cuts.length > 0);
    for (const f of cuts) {
        const cut = JSON.parse(readFileSync(join(TOOL, "cuts", f), "utf8"));
        assert.ok(playedClips(cut).length > 0, `${f} plays clips`);
        assert.deepEqual(cutProblems(cut, clips), [], f);
    }
});

test("a cut that settles the same data twice, or opens a file from nowhere, is refused", () => {
    const sample = clips.find((c) => c.id === "basics-open-sample");
    const library = clips.find((c) => c.id === "sample-library");
    assert.equal(sample.forceOnCamera, library.forceOnCamera, "both open Les Miserables on camera");
    const twice = { sections: [{ items: [{ clip: sample.id }, { clip: library.id }] }] };
    assert.match(cutProblems(twice, clips).join(), /sample-library settles Les Miserables on camera again/);

    const hidden = {
        id: "hidden-open",
        forceOnCamera: false,
        async run(h) {
            await h.app.openFile(h.file("round2/transfers.csv"));
        },
    };
    const undeclared = {
        id: "undeclared-open",
        async run(h) {
            await h.openFile("Open a file", h.file("round2/transfers.csv"));
        },
    };
    const cut = { sections: [{ items: [{ clip: hidden.id }, { clip: undeclared.id }] }] };
    const problems = cutProblems(cut, [hidden, undeclared]).join("\n");
    assert.match(problems, /hidden-open opens a file through a setup shortcut on camera/);
    assert.match(problems, /undeclared-open opens data on camera: say what settles there/);
});

// The layout logs record.mjs kept for two real takes (ms of the take; fingerprints shortened): the
// bank opened in 3D on camera, then the same bank switched to 2D, the case a cut once showed twice.
const BANK = "c5a0c71d";
const layout = (t, motion, data) => ({ type: "layout", t, motion, data, layout: "force" });
const openFraud = [
    layout(-3, "running", "28ea827d"), // the start page's empty graph, for a frame
    layout(63, "settled", "28ea827d"),
    { type: "mark", t: 6363, name: "file chosen" },
    layout(6364, "running", "25937aac"), // the bank arriving
    layout(6976, "running", BANK),
    layout(12086, "settled", BANK),
];
const settle2D = [layout(-11, "settled", BANK), layout(3209, "running", BANK), layout(5341, "settled", BANK)];

test("a part that shows the bank's force layout running is named by the bank, measured from the take", () => {
    assert.deepEqual(shownRuns(openFraud, 0.4, 6.4), [`${BANK} force`], "open-fraud as round2-tour once cut it");
    assert.deepEqual(shownRuns(settle2D, 4.6, 6.4), [`${BANK} force`], "settle-2d, the 2D switch: the same run");
    assert.deepEqual(shownRuns(openFraud, 0.4, 6.363 - 0.1 - 0.4), [], "ending before the file is chosen shows none");
    assert.deepEqual(shownRuns(openFraud, 0, 2), [], "a frame-long blip as filming starts is not a settle");
    assert.deepEqual(shownRuns(settle2D, 6, 2), [], "starting after it settles shows none");
});
