// Every cut follows the clip rules: node --test tools/demo-video/lib/cut-rules.test.mjs
// Files open on camera from a control the viewer can see, and the same data never settles through its
// force layout on camera twice in one video.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { allClips } from "../record.mjs";
import { cutProblems, playedClips } from "./cut-rules.mjs";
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
