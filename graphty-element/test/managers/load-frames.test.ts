import { assert, describe, it } from "vitest";

import { afterNextFrame, loadSlicer } from "../../src/managers/loadFrames";

describe("frames between a load's chunks", () => {
    it("reads straight through where no render loop runs", () => {
        assert.isUndefined(afterNextFrame(false));
        assert.isUndefined(loadSlicer()(1, { rendering: false }));
    });
});
