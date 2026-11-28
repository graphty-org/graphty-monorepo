/**
 * @file The novel style sweep's generator, layers, models and checks (test/helpers/style-novel.ts), each against a
 * case worked out by hand. The browser runner trusts these to say what a drawing must measure.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession } from "../../session";
import {
    aaPx,
    allColors,
    area,
    type Assets,
    BACKGROUNDS,
    bandRadii,
    BG,
    cameraOfRow,
    circleBands,
    classifyAgainst,
    composite,
    coveredTuples,
    coveringRows,
    DEFAULT_ROW,
    dilate,
    DIM_NAMES,
    DIMS,
    distance,
    edgeSet,
    emptyMask,
    fillConvex,
    framesDiffer,
    GROUPS,
    hideLayers,
    inkOutside,
    inventoryDiff,
    type InventoryRow,
    layersOf,
    medianColor,
    mergedChannels,
    minus,
    MIXED,
    mountKey,
    nodeSet,
    novelCases,
    offColorShare,
    PALETTE_A,
    PALETTE_B,
    pilotOf,
    repair,
    requiredTuples,
    rgbOfHex,
    type Row,
    screenDiameterPx,
    sizeOfRow,
    violations,
    within,
} from "../helpers/style-novel";

const ASSETS: Assets = {
    models: {
        server: "https://example.com/server.glb",
        Fox: "https://example.com/Fox.glb",
        tree: "https://example.com/tree.glb",
        person: "https://example.com/person.glb",
        box: "https://example.com/box.glb",
        police: "https://example.com/police.glb",
    },
    image: "https://example.com/quadrants.png",
    skybox: "https://example.com/sky.png",
};

describe("the novel sweep's generator", () => {
    it("gives the same cases on every call, every id once, between 3000 and 8000", () => {
        const a = novelCases();
        const again = novelCases().map((c) => c.id);
        assert.deepEqual(
            a.map((c) => c.id),
            again,
        );
        assert.strictEqual(new Set(again).size, again.length, "ids are unique");
        assert.isAtLeast(a.length, 3000);
        assert.isAtMost(a.length, 8000);
    });

    it("draws every family", () => {
        const families = new Set(novelCases().map((c) => c.family));
        for (const f of [
            "pairwise",
            "transparency",
            "effects-state-layers",
            "arrows-trim",
            "labels",
            "outline-geometry",
            "projection",
            "parity",
            "lifecycle",
            "color-background",
            "occlusion-region",
            "edge-layers",
            "arrow-shapes",
            "edge-patterns",
            "label-locations",
            "border-patterns",
            "models",
        ]) {
            assert.isTrue(families.has(f), f);
        }
    });

    it("never holds a value that does not apply", () => {
        const bad = novelCases()
            .map((c) => [c.id, violations(c.row)] as const)
            .filter(([, v]) => v.length > 0);
        assert.deepEqual(bad.slice(0, 5), []);
    });

    it("covers every satisfiable pair over all dimensions", () => {
        const rows = novelCases()
            .filter((c) => c.family === "pairwise")
            .map((c) => c.row);
        const required = requiredTuples(DIM_NAMES, 2);
        const covered = coveredTuples(DIM_NAMES, 2, rows);
        const missing = [...required].filter((t) => !covered.has(t));
        assert.strictEqual(missing.length, 0, `${String(missing.length)} pairs uncovered`);
    });

    it("covers every satisfiable triple inside each group", () => {
        const families: Record<string, string> = {
            G1: "transparency",
            G2: "effects-state-layers",
            G3: "arrows-trim",
            G4: "labels",
            G5: "outline-geometry",
            G6: "projection",
            G7: "parity",
            G8: "lifecycle",
            G9: "color-background",
            G10: "occlusion-region",
            G11: "edge-layers",
        };
        for (const [g, dims] of Object.entries(GROUPS)) {
            const rows = novelCases()
                .filter((c) => c.family === families[g])
                .map((c) => c.row);
            const required = requiredTuples(dims, 3);
            const covered = coveredTuples(dims, 3, rows);
            const missing = [...required].filter((t) => !covered.has(t));
            assert.strictEqual(missing.length, 0, `${g}: ${String(missing.length)} triples uncovered`);
        }
    });

    it("drops a triple no row can hold from what must be covered", () => {
        // fov 0.3 needs 3d: with view fixed at 2d the pair cannot be held
        const req = requiredTuples(["view", "fov"], 2);
        // 2 views x 4 fovs = 8 pairs, less the three non-default fovs in 2d
        assert.strictEqual(req.size, 5);
        const rows = coveringRows(["view", "fov"], 2, 1, () => ({ ...DEFAULT_ROW }));
        assert.strictEqual(rows.length, 5);
    });

    it("repairs an inapplicable value to its first, and moves what a fixed value's rule reads", () => {
        const row: Row = { ...DEFAULT_ROW, fov: "1.5" };
        assert.strictEqual(repair(row)?.fov, "0.8");
        assert.strictEqual(repair(row, new Set(["fov"]))?.view, "3d");
        assert.isNull(repair({ ...row, view: "2d" }, new Set(["fov", "view"])));
    });

    it("sorts cases so one element's cases run together", () => {
        const keys = novelCases().map((c) => mountKey(c.row));
        let changes = 0;
        for (let i = 1; i < keys.length; i++) {
            changes += keys[i] === keys[i - 1] ? 0 : 1;
        }
        assert.strictEqual(changes + 1, new Set(keys).size, "each key is one run");
    });

    it("picks a pilot from every family", () => {
        const pilot = pilotOf(novelCases(), 150);
        assert.isAtLeast(pilot.length, 136);
        assert.strictEqual(new Set(pilot.map((c) => c.family)).size, 17);
    });
});

describe("the novel sweep's colors", () => {
    it("keeps every two colors at least twice CLASS_DISTANCE apart", () => {
        const colors = allColors();
        const close: string[] = [];
        for (let i = 0; i < colors.length; i++) {
            for (let j = i + 1; j < colors.length; j++) {
                if (distance(colors[i][1], colors[j][1]) < 80) {
                    close.push(`${colors[i][0]} ~ ${colors[j][0]}`);
                }
            }
        }
        assert.deepEqual(close, []);
    });

    it("keeps every color at least 80 from every one-color background", () => {
        const close: string[] = [];
        for (const [name, c] of allColors()) {
            for (const [bg, b] of Object.entries(BACKGROUNDS)) {
                if (distance(c, b) < 80) {
                    close.push(`${name} ~ ${bg}`);
                }
            }
        }
        assert.deepEqual(close, []);
    });

    it("classifies a pixel as background by the empty frame, a color by nearness, else mixed", () => {
        const frame = new Uint8Array([10, 10, 10, 255, 250, 5, 0, 255, 128, 128, 128, 255]);
        const empty = new Uint8Array([11, 9, 12, 255, 0, 0, 0, 255, 0, 0, 0, 255]);
        const classes = classifyAgainst(frame, empty, [PALETTE_A.fill]);
        assert.deepEqual([...classes], [BG, 2, MIXED]);
    });
});

describe("the novel sweep's layers", () => {
    it("writes every case's layers in channels the element accepts", async () => {
        const session = createGraphSession();
        await session.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);
        await session.data.addEdges([
            { source: "a", target: "b" },
            { source: "a", target: "c" },
        ]);
        const seen = new Set<string>();
        const refused: string[] = [];
        for (const c of novelCases()) {
            for (const { spec } of layersOf(c.row, ASSETS, c.extra)) {
                const key = JSON.stringify(spec);
                if (seen.has(key)) {
                    continue;
                }
                seen.add(key);
                const result = session.styles.validate(spec);
                // a catalog shader id is copied into the project when the layer is added, so validate alone
                // does not know it; it is listed among the candidates
                const errors = result.errors.filter(
                    (e) =>
                        !(
                            e.code === "E_UNKNOWN_SHADER" &&
                            ((e as { candidates?: string[] }).candidates ?? []).some((k) => e.message.includes(`"${k}"`))
                        ),
                );
                for (const e of errors) {
                    refused.push(`${e.path ?? ""}: ${e.message} (${c.id})`);
                }
            }
        }
        for (const spec of hideLayers("all")) {
            const result = session.styles.validate(spec);
            assert.isTrue(result.ok, JSON.stringify(result));
        }
        session.dispose();
        const kinds = [...new Map(refused.map((r) => [r.replace(/ \(.*\)$/, ""), r])).values()];
        assert.deepEqual(kinds, [], `${String(refused.length)} refused`);
    });

    it("puts the second layer under the first when the order is swapped, and on node b only for a subset", () => {
        const swapped = layersOf({ ...DEFAULT_ROW, layers: "swapped-order" }, ASSETS).map((l) => l.role);
        assert.deepEqual(swapped, ["second", "nodes", "node-b", "edges"]);
        const subset = layersOf({ ...DEFAULT_ROW, layers: "subset-selector" }, ASSETS).find((l) => l.role === "second");
        assert.deepEqual(subset?.spec.selector, { match: "ids", nodes: ["b"] });
    });

    it("paints node b in its own palette and sizes a screen-space node six times", () => {
        const b = nodeSet(DEFAULT_ROW, PALETTE_B, ASSETS);
        assert.strictEqual(b["node.color"], "#00aaaa");
        assert.strictEqual(sizeOfRow({ ...DEFAULT_ROW, sizeSpace: "screen" }), 6);
        assert.strictEqual(sizeOfRow({ ...DEFAULT_ROW, size: "0.05", sizeSpace: "graph-default-screen" }), 0.30000000000000004);
    });

    it("sets a stack as two normal heads and a min-3 width as 0.5 wide at least 3 pixels", () => {
        const set = edgeSet({ ...DEFAULT_ROW, arrow: "stack", edgeWidth: "min3" });
        assert.strictEqual(set["edge.arrowHead"], "normal");
        assert.strictEqual(set["edge.arrowHeadStack"], "normal");
        assert.strictEqual(set["edge.width"], 0.5);
        assert.strictEqual(set["edge.minScreenWidth"], 3);
    });
});

describe("the novel sweep's models", () => {
    it("blends back to front: half red over white, then a tenth blue", () => {
        const c = composite(
            [255, 255, 255],
            [
                { color: [255, 0, 0], alpha: 0.5 },
                { color: [0, 0, 255], alpha: 0.1 },
            ],
        );
        // red over white: (255, 127.5, 127.5); blue a tenth: (229.5, 114.75, 140.25)
        assert.deepEqual(
            c.map((v) => Math.round(v * 100) / 100),
            [229.5, 114.75, 140.25],
        );
    });

    it("merges layers last writer wins, by selector", () => {
        const merged = mergedChannels(
            [
                { selector: { match: "everything" }, set: { "node.color": "#ff0000", "node.haloColor": "#00ff00" } },
                { selector: { match: "ids", nodes: ["b"] }, set: { "node.color": "#0000ff" } },
                { selector: { match: "state", state: "selected" }, set: { "node.haloColor": "#ffffff" } },
            ],
            "a",
            new Set(["selected"]),
        );
        assert.deepEqual(merged, { "node.color": "#ff0000", "node.haloColor": "#ffffff" });
        assert.deepEqual(rgbOfHex("#0a0b0c"), [10, 11, 12]);
        assert.deepEqual(rgbOfHex("#abc"), [170, 187, 204]);
    });

    it("puts a circle's rings where the channel docs say", () => {
        // size 1: R = 0.75, border width 0.45; outside: [0.75, 1.2]; outer gap 0.3 wide from 1.2 + 0.3 = 1.5
        const bands = circleBands({ ...DEFAULT_ROW, border: "outside", outer: "gap" }, 1);
        assert.deepEqual(bands.fill, [[0, 0.75]]);
        assert.deepEqual(bands.border, [[0.75, 1.2]]);
        const [[s, e]] = bands.outer ?? [[0, 0]];
        assert.closeTo(s, 1.5, 1e-9);
        assert.closeTo(e, 1.8, 1e-9);
        // inside: the border is [0.3, 0.75] and the fill is drawn in to 0.3
        const inside = circleBands({ ...DEFAULT_ROW, border: "inside" }, 1);
        assert.closeTo(inside.border?.[0][0] ?? 0, 0.3, 1e-9);
        assert.closeTo(inside.fill?.[0][1] ?? 0, 0.3, 1e-9);
        // three rings 0.3 apart: starts 1.5, 2.1, 2.7
        const three = circleBands({ ...DEFAULT_ROW, border: "outside", outer: "count3" }, 1);
        assert.deepEqual(
            three.outer?.map(([a]) => Math.round(a * 1000) / 1000),
            [1.5, 2.1, 2.7],
        );
        // negative offset -0.5: starts 0.75 border units inside the border's outer edge, at 0.45
        const neg = circleBands({ ...DEFAULT_ROW, border: "outside", outer: "negative" }, 1);
        assert.closeTo(neg.outer?.[0][0] ?? 0, 0.45, 1e-9);
    });

    it("sizes a screen-space node as PER_SIZE x size over the reference of the frame's height", () => {
        // size 6 over 50 of 360 px: 1.5 x 6 / 50 x 360 = 64.8
        assert.closeTo(screenDiameterPx(6, 360, 50), 64.8, 1e-9);
        // a sphere of radius 3 seen from 6: tan(asin(0.5)) / 0.5 = 1.1547
        assert.closeTo(screenDiameterPx(6, 360, 50, 0.5), 64.8 * 1.1547005, 1e-4);
    });

    it("adds half a pixel less for a hard edge and one more for FXAA", () => {
        assert.strictEqual(aaPx("true"), 0);
        assert.strictEqual(aaPx("at-rest"), 0);
        assert.strictEqual(aaPx("false"), -0.5);
        assert.strictEqual(aaPx("shader"), 1);
    });

    it("frames the 2D view by its half-height and the canvas's aspect, and keeps 3D fov and roll", () => {
        const cam = cameraOfRow({ ...DEFAULT_ROW, zoom: "near" }, 2);
        assert.strictEqual(cam.orthoTop, 3.6);
        assert.strictEqual(cam.orthoRight, 7.2);
        const three = cameraOfRow({ ...DEFAULT_ROW, view: "3d", zoom: "mid", angle: "8", fov: "1.5", roll: "0.5" }, 1);
        assert.deepEqual(three.position, { x: 0, y: 0, z: 14 });
        assert.strictEqual(three.fov, 1.5);
        assert.deepEqual(three.pivotRotation, { x: 0, y: 0, z: 0.5 });
        // near-clip: the eye a quarter of the node's extent past the near plane
        const near = cameraOfRow({ ...DEFAULT_ROW, view: "3d", zoom: "near-clip" }, 1);
        assert.closeTo((near.position as { z: number }).z, -(1 + 0.25 * 1.5), 1e-9);
    });
});

describe("the novel sweep's measures", () => {
    it("rasterizes a convex polygon by pixel centers, and grows and shrinks a mask by a disk", () => {
        const m = emptyMask(10, 10);
        fillConvex(m, [
            [2, 2],
            [6, 2],
            [6, 6],
            [2, 6],
        ]);
        // centers 2.5..5.5 in both axes: 4 x 4
        assert.strictEqual(area(m), 16);
        // a disk of radius 1 adds one pixel each side, not the corners: 6 x 6 less 4 corners
        assert.strictEqual(area(dilate(m, 1)), 32);
        assert.strictEqual(area(dilate(m, -1)), 4);
        assert.strictEqual(area(minus(dilate(m, 1), m)), 16);
    });

    it("counts ink outside a mask against the empty frame", () => {
        const frame = new Uint8Array(4 * 4).fill(255);
        const empty = new Uint8Array(4 * 4).fill(255);
        frame[0] = 0; // pixel 0 inked
        frame[3 * 4 + 1] = 250; // pixel 3 off by 5
        const mask = emptyMask(4, 1);
        mask.data[0] = 1; // pixel 0 is allowed
        const { count, at } = inkOutside(frame, empty, mask);
        assert.strictEqual(count, 1);
        assert.deepEqual(at, [[3, 0]]);
        assert.strictEqual(framesDiffer(frame, empty), 2);
    });

    it("reads a median color and the share off a model color", () => {
        const frame = new Uint8Array([10, 0, 0, 255, 12, 0, 0, 255, 200, 0, 0, 255]);
        const mask = emptyMask(3, 1);
        mask.data.fill(1);
        assert.deepEqual(medianColor(frame, mask).color, [12, 0, 0]);
        assert.closeTo(offColorShare(frame, mask, [11, 0, 0], 1), 1 / 3, 1e-9);
    });

    it("finds a band's radii along rays and stops a ray at a blocking class", () => {
        // a 21 x 21 frame: class 3 on the ring 4 <= r < 6 around (10.5, 10.5), class 9 a column at x = 18
        const w = 21;
        const classes = new Int16Array(w * w);
        for (let y = 0; y < w; y++) {
            for (let x = 0; x < w; x++) {
                const r = Math.hypot(x + 0.5 - 10.5, y + 0.5 - 10.5);
                classes[y * w + x] = x === 18 ? 9 : r >= 4 && r < 6 ? 3 : 0;
            }
        }
        const radii = bandRadii(classes, w, w, [10.5, 10.5], 3, 10, 4, new Set([9]));
        const [lo, hi] = radii[1] ?? [0, 0];
        assert.isAtLeast(lo, 3.5);
        assert.isAtMost(lo, 4.5);
        // the last sample inside the ring's outermost pixel row (centers at 5.0 from the center, so up to 5.5)
        assert.isAtLeast(hi, 5);
        assert.isAtMost(hi, 6);
    });

    it("lists the mesh differences between two inventories", () => {
        const row: InventoryRow = {
            owner: "a",
            part: "border",
            vertices: 64,
            bbox: [0, 0, 0, 1, 1, 0],
            color: "#ff0000",
            alpha: 1,
            group: 0,
            alphaIndex: 0,
        };
        assert.deepEqual(inventoryDiff([row], [{ ...row, bbox: [0, 0, 0, 1, 1, 1e-5] }], 1e-4), []);
        assert.lengthOf(inventoryDiff([row], [row, { ...row, part: "stale" }], 1e-4), 1);
        assert.lengthOf(inventoryDiff([row], [{ ...row, bbox: [0, 0, 0, 1.01, 1, 0] }], 1e-4), 2);
    });

    it("marks a NaN measurement unread and an infinite one failed", () => {
        assert.isTrue(within("x", "a", Number.NaN, 0, 1).unread);
        assert.isFalse(within("x", "a", Infinity, 0, 1).pass);
        assert.isTrue(within("x", "a", 0.5, 0, 1).pass);
    });

    it("lists every dimension with its values", () => {
        assert.strictEqual(DIM_NAMES.length, 57);
        assert.strictEqual(DIMS.shape.length, 12);
    });
});
