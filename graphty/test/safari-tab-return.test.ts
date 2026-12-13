/** The pass rule of the Safari tab-return check (safari-tab-return.ts), which itself runs only on macOS. */
import { assert, it } from "vitest";

import { judge, LIMIT_MS, type Round } from "./safari-tab-return";

const stayed: Round = { reloaded: false, bootMs: null };
const reload = (bootMs: number | null): Round => ({ reloaded: true, bootMs });

it("passes when no return reloads", () => {
    assert.deepStrictEqual(judge([stayed, stayed, stayed, stayed, stayed]), { medianMs: 0, pass: true });
});

it("judges the median: two slow reloads out of five still pass", () => {
    assert.deepStrictEqual(judge([reload(15_000), stayed, reload(9000), stayed, stayed]), { medianMs: 0, pass: true });
});

it("fails when the median reload reaches the limit", () => {
    assert.deepStrictEqual(judge([reload(LIMIT_MS), reload(15_000), reload(1000), stayed, reload(3000)]), {
        medianMs: LIMIT_MS,
        pass: false,
    });
});

it("passes when every reload is under the limit", () => {
    assert.deepStrictEqual(judge([reload(1500), reload(1900), reload(1200), reload(1800), reload(1999)]), {
        medianMs: 1800,
        pass: true,
    });
});

it("counts a reload that never booted as failing", () => {
    assert.deepStrictEqual(judge([reload(null), reload(null), reload(null), stayed, stayed]).pass, false);
});

it("refuses no rounds", () => {
    assert.throws(() => judge([]), /no rounds/);
});
