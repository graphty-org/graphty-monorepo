import { assert, describe, it } from "vitest";

import { outline } from "../../src/camera/outline";

/** A seeded generator, so a failure names the same cloud every run. */
function seeded(seed: number): () => number {
    let state = seed;
    return () => {
        state = (state * 1664525 + 1013904223) % 4294967296;
        return state / 4294967296;
    };
}

/** The hull's corners as sorted text, so two outlines that list the same corners compare equal. */
function cornersOf(corners: { x: number; depth: number }[]): string[] {
    return [...new Set(corners.map(({ x, depth }) => `${x},${depth}`))].sort();
}

/** Every square spelled out as its four corners, as the fit listed them before squares were one entry. */
function spelledOut(
    xs: Float64Array,
    depths: Float64Array,
    halves: Float64Array,
): {
    xs: Float64Array;
    depths: Float64Array;
} {
    const outX: number[] = [];
    const outZ: number[] = [];
    xs.forEach((x, i) => {
        const half = halves[i];
        for (const sz of half === 0 ? [0] : [-1, 1]) {
            for (const sx of half === 0 ? [0] : [-1, 1]) {
                outX.push(x + sx * half);
                outZ.push(depths[i] + sz * half);
            }
        }
    });
    return { xs: Float64Array.from(outX), depths: Float64Array.from(outZ) };
}

describe("outline", () => {
    it("gives the same outline for squares listed once as for their corners listed apart", () => {
        const clouds: [number, number, number][] = [
            [1001, 3, 1],
            [1002, 1, 0],
            ...Array.from({ length: 30 }, (_, i): [number, number, number] => [i + 1, 2000, i % 3 === 0 ? 40 : 1]),
        ];
        for (const [seed, count, wide] of clouds) {
            const random = seeded(seed);
            const xs = Float64Array.from({ length: count }, () => (random() - 0.5) * 100 * wide);
            const depths = Float64Array.from({ length: count }, () => (random() - 0.5) * 100);
            // some points (half 0) among squares of mixed sizes
            const halves = Float64Array.from({ length: count }, (_, i) => (i % 5 === 0 ? 0 : random() * 3));

            const squares = outline({ xs, depths, halves });
            assert.deepEqual(cornersOf(squares), cornersOf(outline(spelledOut(xs, depths, halves))), `seed ${seed}`);
        }
    });

    it("keeps the corners of a square that alone sets the outline", () => {
        const corners = outline({
            xs: Float64Array.from([0, 0.5]),
            depths: Float64Array.from([0, 0.5]),
            halves: Float64Array.from([10, 0]),
        });

        assert.deepEqual(cornersOf(corners), ["-10,-10", "-10,10", "10,-10", "10,10"]);
    });
});
