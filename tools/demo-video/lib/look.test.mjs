// Captions must stay readable in a web player: node --test tools/demo-video/lib/look.test.mjs
// A player's scrubber and buttons cover the bottom 10% of the frame, so a caption burned there is
// hidden. The caption band sits above the framed clip, at the top of the frame.
import assert from "node:assert/strict";
import test from "node:test";

import { H } from "./env.mjs";
import { html, STAGE } from "./look.mjs";

test("the caption band sits above the clip and clear of the player's controls", () => {
    const page = html.caption({ text: "Find the communities", tag: "Synthetic data" });
    const rule = /\.cap\s*\{[^}]*\}/.exec(page)?.[0];
    assert.ok(rule, "the caption page styles a .cap band");
    const top = Number(/top:\s*(\d+)px/.exec(rule)?.[1]);
    const height = Number(/height:\s*(\d+)px/.exec(rule)?.[1]);
    assert.ok(Number.isFinite(top) && Number.isFinite(height), "the band has a pixel top and height");
    assert.ok(top + height <= STAGE.y, `band ends at ${top + height}, the clip starts at ${STAGE.y}`);
    assert.ok(top + height <= H * 0.9, "the band is clear of the bottom 10% of the frame");
    assert.ok(page.includes("Find the communities"), "the caption text is in the band");
});
