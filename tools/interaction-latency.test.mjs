// The input latency history's rules (tools/interaction-latency.mjs): cells keyed by their conditions, the newest run
// judged against the run before it on the same tier and machine, a slowdown only when the median and the 95th
// percentile both rose past the factor and one frame, and the 150 and 300 ms bands.
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { interleave, near } from "../benchmarks/compare/look-color.mjs";
import { emptyAt, emptyOrZoomOut, nodeAt, nodePair, zoomUntilFound } from "../benchmarks/compare/zoom-until.mjs";

import {
    band,
    BUILD_STAMP,
    cellStatus,
    compareRuns,
    CREEP_RUNS,
    FLOOR_MS,
    guardCells,
    lastOtherMethod,
    lastTwo,
    latencyRows,
    METHOD,
    overBudget,
    STUDY_FILES,
    studyFiles,
    THRESHOLD,
    toHistory,
    whereOf,
} from "./interaction-latency.mjs";

const elementRow = (interaction, median, p95) => ({
    surface: "graphty-element",
    path: "objects",
    dim: "3d",
    mode: "default",
    dpr: 1,
    n: 10000,
    interaction,
    median_ms: median,
    p95_ms: p95,
    samples: 3,
    timeouts: 0,
    noVisible: 0,
});
const line = (run, cell, medianMs, p95Ms, extra = {}) => ({
    run,
    commit: "abc1234",
    tier: "quick",
    machine: "cpu",
    cell,
    medianMs,
    p95Ms,
    ...extra,
});

describe("interaction-latency", () => {
    it("keys a cell by its surface and conditions", () => {
        assert.equal(whereOf(elementRow("x", 1, 1)), "element objects 3d default dpr1 10k");
        assert.equal(
            whereOf({ surface: "graphty app", graph: "generated 10k (file)", features: "default", dim: "3d" }),
            "app generated 10k (file) default 3d dpr1",
        );
    });

    it("keeps measured cells and drops page failures and wall times", () => {
        const rows = [
            elementRow("hover-node", 20, 30),
            { surface: "graphty-element", failure: "load failed" },
            { surface: "graphty-element", wall: true, wallMs: 60000 },
        ];
        const lines = toHistory(rows, { run: "r1", commit: "abc", tier: "quick" });
        assert.equal(lines.length, 1);
        assert.equal(lines[0].cell, "element objects 3d default dpr1 10k | hover-node");
        assert.equal(lines[0].p95Ms, 30);
        assert.equal(lines[0].noVisible, 0);
        assert.equal(lines[0].commit, "abc");
    });

    it("keeps the visibility failures, missed presses, queued backlog and page state a cell recorded", () => {
        const rows = [
            {
                ...elementRow("burst-wheel-120hz", 300, 600),
                notDrawn: 2,
                missed: 1,
                queued_median_ms: 440,
                frameReadback: false,
                pageState: { styleLayers: 4 },
            },
            elementRow("hover-node", 20, 30),
        ];
        const [burst, plain] = toHistory(rows, { run: "r1", commit: "abc", tier: "quick" });
        assert.equal(burst.notDrawn, 2);
        assert.equal(burst.missed, 1);
        assert.equal(burst.queuedMs, 440);
        assert.equal(burst.frameReadback, false);
        assert.deepEqual(burst.pageState, { styleLayers: 4 });
        assert.equal("notDrawn" in plain || "missed" in plain || "queuedMs" in plain, false);
    });

    it("bands at 150 and 300 ms", () => {
        assert.equal(band(150), "good");
        assert.equal(band(151), "acceptable");
        assert.equal(band(300), "acceptable");
        assert.equal(band(301), "fails");
        assert.equal(band(null), "none");
    });

    it("compares the newest run with the one before it on the same tier and machine", () => {
        const lines = [
            line("r1", "a", 10, 10),
            line("r2", "a", 11, 11, { machine: "other" }),
            line("r3", "a", 12, 12, { tier: "full" }),
            line("r4", "a", 13, 13),
        ];
        const { now, before, reference } = lastTwo(lines, "quick");
        assert.equal(now[0].run, "r4");
        assert.equal(before[0].run, "r1");
        assert.deepEqual(reference, []);
        assert.deepEqual(lastTwo([line("r1", "a", 1, 1)], "quick").before, []);
    });

    it("never compares a run with one measured another way (a run without a method is method 1)", () => {
        const lines = [
            line("r1", "a", 10, 10),
            line("r2", "a", 12, 12, { method: METHOD }),
            line("r3", "a", 13, 13, { method: METHOD }),
        ];
        const { now, before } = lastTwo(lines, "quick");
        assert.equal(now[0].run, "r3");
        assert.equal(before[0].run, "r2");
        assert.deepEqual(lastTwo(lines.slice(0, 2), "quick").before, []);
    });

    it("shows the last run measured another way beside a run that starts a new series", () => {
        const lines = [
            line("r1", "a", 10, 10),
            line("r1", "b", 20, 20),
            line("r2", "a", 12, 12, { method: METHOD }),
            line("r2", "c", 5, 5, { method: METHOD }),
        ];
        assert.deepEqual(lastTwo(lines, "quick").before, []);
        const other = lastOtherMethod(lines, "quick");
        assert.equal(other.method, 1);
        assert.deepEqual(
            other.lines.map((l) => l.cell),
            ["a", "b"],
        );
        assert.deepEqual(lastOtherMethod(lines.slice(2), "quick").lines, []);
    });

    it("reads the bench page's build stamp in double quotes (older Vite) and backticks (Vite 8)", () => {
        const sha = "19615834cc14ecbb86bb32f015add09e60198204";
        for (const q of ['"', "`"]) {
            const m = BUILD_STAMP.exec(`x={sha:${q}${sha}${q},dirty:!1,distBuilt:${q}2026-11-29T19:29:13.596Z${q}},`);
            assert.deepEqual(m?.slice(1), [sha, "!1", "2026-11-29T19:29:13.596Z"]);
        }
        assert.equal(BUILD_STAMP.exec(`"sha":"${sha}","dirty":true,"distBuilt":"t"`)?.[2], "true");
    });

    it("takes the creep reference from the oldest of the last runs", () => {
        const lines = Array.from({ length: CREEP_RUNS + 3 }, (_, i) => line(`r${i}`, "a", 10, 10));
        const { now, before, reference } = lastTwo(lines);
        assert.equal(now[0].run, `r${CREEP_RUNS + 2}`);
        assert.equal(before[0].run, `r${CREEP_RUNS + 1}`);
        assert.equal(reference[0].run, "r2");
    });

    it("calls a cell slower only when median and p95 both rose past the factor and one frame", () => {
        const before = line("r1", "a", 100, 120);
        assert.equal(cellStatus(line("r2", "a", 130, 150), before), "slower");
        // p95 alone rose, still under the preferred bar: noise in one repetition
        assert.equal(cellStatus(line("r2", "a", 105, 145), before), "ok");
        // past the factor but under a frame
        assert.equal(
            cellStatus(line("r2", "a", 10 * THRESHOLD + 1, 12 * THRESHOLD + 1), line("r1", "a", 10, 12)),
            "ok",
        );
        assert.ok(FLOOR_MS > 16 && FLOOR_MS < 17);
        assert.equal(cellStatus(line("r2", "a", 50, 60), before), "faster");
        assert.equal(cellStatus(line("r2", "a", 50, 60), undefined), "new");
        assert.equal(cellStatus(line("r2", "a", null, null), undefined), "unmeasured");
    });

    it("fails a cell that was measured before and is not now, or is gone", () => {
        const before = line("r1", "a", 100, 120);
        assert.equal(cellStatus(line("r2", "a", null, null), before), "lost");
        assert.equal(cellStatus(undefined, before), "missing");
        // Two of five repetitions hung to the limit: the times of the other three look fine, the count does not.
        assert.equal(cellStatus(line("r2", "a", 100, 120, { timeouts: 2 }), before), "timeouts");
        const { cells, failing } = compareRuns([line("r2", "b", 10, 10)], [before, line("r1", "b", 10, 10)]);
        assert.equal(failing, 1);
        assert.equal(cells.find((c) => c.cell === "a").status, "missing");
    });

    it("fails a slowdown in the tail alone only when the tail is over 150 ms", () => {
        assert.equal(cellStatus(line("r2", "a", 105, 200), line("r1", "a", 100, 120)), "tail");
        assert.equal(cellStatus(line("r2", "a", 50, 100), line("r1", "a", 50, 60)), "ok");
    });

    it("fails a cell that moved over 300 ms, however little it rose", () => {
        assert.equal(cellStatus(line("r2", "a", 200, 305), line("r1", "a", 200, 295)), "fails");
        assert.equal(cellStatus(line("r2", "a", 200, 310), line("r1", "a", 200, 305)), "ok");
    });

    it("fails creep against the oldest run of the window", () => {
        const ref = line("r0", "a", 100, 120);
        assert.equal(cellStatus(line("r9", "a", 125, 145), line("r8", "a", 115, 135), undefined, ref), "creep");
        assert.equal(cellStatus(line("r9", "a", 105, 125), line("r8", "a", 100, 120), undefined, ref), "ok");
    });

    it("lets an accepted slowdown pass only within its ratio", () => {
        const before = line("r1", "a", 100, 120);
        assert.equal(cellStatus(line("r2", "a", 130, 150), before, { ratio: 1.3 }), "accepted");
        assert.equal(cellStatus(line("r2", "a", 300, 400), before, { ratio: 1.3 }), "slower");
    });

    it("counts slowdowns and marks a move into a worse band", () => {
        const { cells, failing } = compareRuns(
            [line("r2", "a", 200, 320), line("r2", "b", 100, 140), line("r2", "c", 10, 10)],
            [line("r1", "a", 100, 120), line("r1", "b", 100, 140)],
        );
        assert.equal(failing, 1);
        const a = cells.find((c) => c.cell === "a");
        assert.equal(a.status, "slower");
        assert.equal(a.crossed, true);
        assert.equal(cells.find((c) => c.cell === "b").crossed, false);
        assert.equal(cells.find((c) => c.cell === "c").status, "new");
    });

    it("lists the cells over 300 ms and between 150 and 300 ms, slowest first", () => {
        const { over300, over150, unmeasured, stateOnly } = overBudget([
            line("r", "a", 1, 400, { noVisible: 2, samples: 3 }),
            line("r", "b", 1, 200),
            line("r", "c", 1, 350),
            line("r", "d", 1, 20),
            line("r", "e", null, null),
        ]);
        assert.deepEqual(
            over300.map((l) => l.cell),
            ["a", "c"],
        );
        assert.deepEqual(
            over150.map((l) => l.cell),
            ["b"],
        );
        assert.deepEqual(
            unmeasured.map((l) => l.cell),
            ["e"],
        );
        assert.deepEqual(
            stateOnly.map((l) => l.cell),
            ["a"],
        );
    });

    it("guards the cells the matrix measured under 300 ms and lists the known slow ones", () => {
        const base = [
            elementRow("hover-node", 40, 60),
            elementRow("click-select-node", 250, 280),
            elementRow("wheel-zoom", 600, 700),
            elementRow("drag-node", 100, 120),
        ];
        const now = [
            elementRow("hover-node", 45, 70),
            elementRow("click-select-node", 320, 350),
            elementRow("wheel-zoom", 650, 700),
            { ...elementRow("drag-node", null, null), died: "no progress for 600 s" },
        ];
        const { failing, known } = guardCells(base, now);
        assert.deepEqual(
            failing.map((f) => [f.cell.split(" | ")[1], f.why]),
            [
                ["click-select-node", "over 300 ms"],
                ["drag-node", "no progress for 600 s"],
            ],
        );
        assert.deepEqual(
            known.map((k) => k.cell.split(" | ")[1]),
            ["wheel-zoom"],
        );
        assert.deepEqual(guardCells(base, base.slice(0, 2)).failing, []);
    });

    it("fails a cell that hits the time limit and never holds a baseline cell that only hit it", () => {
        const base = [
            elementRow("hover-node", 40, 60),
            // An older run wrote a cell whose every repetition hit the limit with the limit as its median.
            { ...elementRow("lasso-select", 30000, 30000), timeouts: 3 },
        ];
        const now = [
            { ...elementRow("hover-node", 42, 42), samples: 3, timeouts: 2 },
            {
                ...elementRow("lasso-select", null, null),
                timeouts: 3,
                notMeasured: "every repetition hit the 30 s time limit",
            },
        ];
        const { failing, known } = guardCells(base, now);
        assert.deepEqual(
            failing.map((f) => [f.cell.split(" | ")[1], f.why]),
            [["hover-node", "2 hit the time limit"]],
        );
        assert.deepEqual(known, []);
    });
});

describe("edge-target merge", () => {
    it("takes the two lists in turn, then the rest of the longer", () => {
        assert.deepEqual(interleave([1, 2], ["a", "b", "c", "d"]), [1, "a", 2, "b", "c", "d"]);
        assert.deepEqual(interleave([1, 2, 3], ["a"]), [1, "a", 2, 3]);
    });

    // Issue #11315: a 100k-node graph seen from the side leaves over 100k points beside its edges, and spreading them
    // into one push() overflowed the stack on every later set-up of the page.
    it("merges more points than one call can take as arguments", () => {
        const beside = Array.from({ length: 300000 }, (_, i) => i);
        const merged = interleave([-1], beside);
        assert.equal(merged.length, 300001);
        assert.deepEqual(merged.slice(0, 3), [-1, 0, 1]);
    });
});

describe("health dashboard rows", () => {
    it("gives each input its slowest measured cell's 95th percentile, named by tier and input", () => {
        const line = (cell, p95Ms, medianMs = p95Ms) => ({ tier: "full", method: 2, cell, p95Ms, medianMs });
        const rows = latencyRows([
            line("element objects 3d default dpr1 100 | hover-node-cold", 20),
            line("element objects 3d default dpr1 100k | hover-node-cold", 340),
            line("app karate all 3d dpr1 | click-select-node-cold", 27.8),
            // not measured: never a row, and never a zero
            line("app karate all 3d dpr1 | drag-node", null, null),
        ]);
        assert.deepEqual(rows, [
            { name: "full | hover-node-cold", value: 340, input: "method 2" },
            { name: "full | click-select-node-cold", value: 27.8, input: "method 2" },
        ]);
        assert.deepEqual(latencyRows([]), []);
    });

    it("finds a node recolored red where 50,000 nodes are each smaller than a pixel", () => {
        // The 16 x 16 box at a node of the 50,000-node staff file, read back from the batched path on the RTX card
        // after the Everything layer turned red: the node's radius is 0.04 px, so red shows only as tints over the
        // light background (issue #10930). The look needs 6 matching pixels; the old finder counted 3.
        const tinted = [
            [231, 184, 184],
            [231, 186, 186],
            [247, 185, 185],
            [241, 185, 185],
            [244, 127, 127],
            [243, 186, 186],
            [241, 185, 185],
            [244, 189, 189],
            [244, 185, 185],
            [244, 186, 186],
            [231, 185, 185],
            [241, 185, 185],
            [235, 184, 184],
            [241, 185, 185],
            [232, 186, 186],
            [226, 184, 184],
            [217, 127, 127],
            [243, 185, 185],
            [228, 128, 128],
        ];
        const box = (pixels) => {
            const a = new Uint8ClampedArray(16 * 16 * 4).fill(245);
            pixels.forEach(([r, g, b], i) => a.set([r, g, b, 255], i * 4));
            return a;
        };
        assert.ok(near(box(tinted), [255, 0, 0]) >= 6);
        // The background, a gray edge and the same tints in blue are not red.
        assert.equal(near(box([]), [255, 0, 0]), 0);
        assert.equal(
            near(
                box([
                    [160, 160, 160],
                    [200, 200, 200],
                ]),
                [255, 0, 0],
            ),
            0,
        );
        assert.equal(near(box(tinted.map(([r, g, b]) => [b, g, r])), [255, 0, 0]), 0);
    });
});

describe("zoomUntilFound", () => {
    // At 50k-100k nodes no stretch of an edge is clear of nodes at the framed zoom, so the edge cases zoom in until
    // one is (issue #11312).
    it("zooms in until the search finds a target, and no further", async () => {
        let zooms = 0;
        let finds = 0;
        const find = async () => (++finds > 3 ? ["e1"] : []);
        const r = await zoomUntilFound(find, async () => zooms++, 20);
        assert.deepEqual(r, { found: ["e1"], ticks: 3 });
        assert.equal(zooms, 3);
        assert.equal(finds, 4);
    });

    it("never zooms when the framed view already has a target, and gives up after the last tick", async () => {
        let zooms = 0;
        assert.deepEqual(
            await zoomUntilFound(
                async () => ["e1"],
                async () => zooms++,
                20,
            ),
            { found: ["e1"], ticks: 0 },
        );
        assert.equal(zooms, 0);
        assert.deepEqual(
            await zoomUntilFound(
                async () => [],
                async () => zooms++,
                5,
            ),
            { found: [], ticks: 5 },
        );
        assert.equal(zooms, 5);
    });
});

describe("emptyOrZoomOut", () => {
    // A 100,000-node drawing can cover the canvas, and a point found missing at one camera was kept as missing for
    // every later case (issue #11711): the search runs again, then the camera zooms out until canvas comes clear.
    it("looks again at the current camera before zooming", async () => {
        let zooms = 0;
        const r = await emptyOrZoomOut(
            async () => ({ x: 5, y: 6 }),
            async () => zooms++,
            40,
        );
        assert.deepEqual(r, { point: { x: 5, y: 6 }, ticks: 0 });
        assert.equal(zooms, 0);
    });

    it("zooms out until a point is clear, and gives up with null after the last tick", async () => {
        let zooms = 0;
        const clearAfter = (k) => async () => (zooms >= k ? { x: 1, y: 2 } : null);
        assert.deepEqual(await emptyOrZoomOut(clearAfter(4), async () => zooms++, 40), {
            point: { x: 1, y: 2 },
            ticks: 4,
        });
        zooms = 0;
        assert.deepEqual(await emptyOrZoomOut(clearAfter(99), async () => zooms++, 3), { point: null, ticks: 3 });
        assert.equal(zooms, 3);
    });
});

describe("nodeAt, nodePair and emptyAt", () => {
    // A camera that showed too little of the graph left fewer than two node targets, and cases reading ctx.nodes[i]
    // or ctx.empty.x failed with TypeErrors instead of naming the target they lacked (issue #11756).
    const a = { id: "a", x: 1, y: 2 };
    const b = { id: "b", x: 3, y: 4 };

    it("gives the targets found", () => {
        const ctx = { nodes: [a, b], empty: { x: 9, y: 9 } };
        assert.equal(nodeAt(ctx, 1), b);
        assert.deepEqual(nodePair(ctx), [a, b]);
        assert.deepEqual(nodePair(ctx, 1, true), [b, a]);
        assert.deepEqual(nodePair(ctx, 2, true), [a, b]);
        assert.deepEqual(emptyAt(ctx), { x: 9, y: 9 });
    });

    it("names the missing target as a set-up error", () => {
        const ctx = { nodes: [a], empty: null };
        assert.throws(() => nodeAt(ctx, 1), /^Error: set-up: no node target 1 at this camera \(1 pickable/);
        assert.throws(() => nodePair(ctx), /set-up: no node target 1/);
        assert.throws(() => nodeAt({ nodes: [] }, 0), /set-up: no node target 0 .*\(0 pickable/);
        assert.throws(() => emptyAt(ctx), /^Error: set-up: no point of empty canvas at this camera$/);
    });
});

describe("studyFiles", () => {
    it("writes the seeded 50k files when missing, and leaves them alone when present", () => {
        const dir = mkdtempSync(join(tmpdir(), "study-files-"));
        try {
            copyFileSync(
                new URL("../design/ui/studio/tool/files/big-50k.py", import.meta.url),
                join(dir, "big-50k.py"),
            );
            assert.deepEqual(studyFiles(dir), STUDY_FILES);
            for (const f of STUDY_FILES) assert.ok(existsSync(join(dir, f)), f);
            const first = readFileSync(join(dir, "staff-50k.graphml"), "utf8");
            assert.match(first, /<node id="n49999">/);
            assert.deepEqual(studyFiles(dir), []);
            assert.equal(readFileSync(join(dir, "staff-50k.graphml"), "utf8"), first);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("refuses with the command to run when the files cannot be written", () => {
        const dir = mkdtempSync(join(tmpdir(), "study-files-"));
        try {
            assert.throws(() => studyFiles(dir), /run python3 big-50k\.py/);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
