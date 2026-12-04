import { assert, describe, it } from "vitest";

import { sliceAfter } from "../../../src/session/styles/repaint";

describe("sliceAfter", () => {
    it("keeps a page that answers at once to 8 ms, and takes a share of a long absence", () => {
        assert.strictEqual(sliceAfter(0), 8);
        assert.strictEqual(sliceAfter(16), 8);
        assert.strictEqual(sliceAfter(64), 16);
    });

    it("takes a slow absence's own length, so a repaint behind long layout frames ends in one or two (#10322)", () => {
        assert.strictEqual(sliceAfter(100), 100);
        assert.strictEqual(sliceAfter(400), 400, "a 120 ms repaint behind 400 ms layout frames finishes in one slice");
        assert.strictEqual(sliceAfter(4000), 4000, "a pass waiting on 4 s frames does not take 36 of them");
    });
});
