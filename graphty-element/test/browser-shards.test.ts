import { assert, describe, it } from "vitest";

import { balancedPart, logFileSeconds, median } from "../../tools/balanced-shard.mjs";
import { DEFAULT_SECONDS, FILE_SECONDS, LOAD_SECONDS, specSeconds } from "./browser-shards";

const PARTS = 12;

describe("the graphty-element-browser parts, split by measured time", () => {
    const keys = Object.keys(FILE_SECONDS);
    const parts = Array.from({ length: PARTS }, (_, i) => balancedPart(keys, i + 1, PARTS, specSeconds));
    const total = (part: string[]): number => part.reduce((sum, key) => sum + specSeconds(key), 0);

    it("runs every file in exactly one part", () => {
        assert.deepEqual(parts.flat().sort(), [...keys].sort());
    });

    it("keeps the longest part within the slowest file's time of the shortest", () => {
        const times = parts.map(total);
        assert.isAtMost(Math.max(...times) - Math.min(...times), Math.max(...keys.map(specSeconds)));
    });

    it("counts a features-on twin at its project's time, and a file it has no time for at the median", () => {
        const [key = ""] = keys;
        const twin = key.replace(/^(\S+) /, "$1-features-on ");
        assert.strictEqual(specSeconds(twin), specSeconds(key));
        assert.strictEqual(specSeconds("browser (chromium) test/browser/new.test.ts"), LOAD_SECONDS + DEFAULT_SECONDS);
    });
});

describe("the times read from CI logs", () => {
    it("reads each file's time once a log, colored or not, in ms, s or m", () => {
        const log = [
            "2026-11-29T13:20:01Z \u001b[32m\u2713\u001b[39m browser (chromium) test/browser/a.test.ts (3 tests) 1500ms",
            "2026-11-29T13:20:02Z \u00d7 minimum-work (chromium) test/browser/a.test.ts (3 tests | 1 failed) 2.5s",
            "2026-11-29T13:20:03Z \u276f interactions (chromium) test/interactions/b.test.ts (1 test) 2m",
            "2026-11-29T13:20:04Z \u2713 browser (chromium) test/browser/a.test.ts (3 tests) 9000ms",
        ].join("\n");
        assert.deepEqual(logFileSeconds([log, log]), {
            "browser (chromium) test/browser/a.test.ts": [1.5, 1.5],
            "minimum-work (chromium) test/browser/a.test.ts": [2.5, 2.5],
            "interactions (chromium) test/interactions/b.test.ts": [120, 120],
        });
        assert.strictEqual(median([3, 1, 2]), 2);
        assert.strictEqual(median([4, 1, 2, 3]), 2.5);
    });
});
