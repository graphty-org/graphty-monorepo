/**
 * @file A node drawn smaller than a pixel shows only as a pale blue blend at its center; the frame check must count it
 * as drawn (issue #10190: the "late" node at radius 0.51 CSS px was drawn where reported, as #c0c7f5 over #f5f5f5, and
 * the check called it off).
 */

import { assert, describe, it } from "vitest";

import { type DrawnFrame, frameFaults } from "./frame-recorder";

const BACKGROUND = [0xf5, 0xf5, 0xf5];

/**
 * A frame of background with some pixels set.
 * @param inked - Pixels as [x, y, r, g, b].
 * @returns The frame.
 */
function frameWith(inked: readonly (readonly [number, number, number, number, number])[]): DrawnFrame {
    const width = 40;
    const height = 40;
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < pixels.length; i += 4) {
        pixels.set([...BACKGROUND, 255], i);
    }
    for (const [x, y, r, g, b] of inked) {
        pixels.set([r, g, b, 255], (y * width + x) * 4);
    }

    return { pixels, width, height, scale: 1 };
}

describe("frameFaults with a node smaller than a pixel", () => {
    it("counts a pale blue blend at the node's center as the node drawn", () => {
        // the four pixels CI's frame #9 held round the late node's center (20.99, 21.10 here)
        const frame = frameWith([
            [20, 20, 0xc0, 0xc7, 0xf5],
            [21, 20, 0xc0, 0xc7, 0xf5],
            [20, 21, 0xc0, 0xc7, 0xf5],
            [21, 21, 0xc0, 0xc7, 0xf5],
        ]);
        const centers = new Map([["late", { x: 20.99, y: 21.1, radius: 0.51, visible: true }]]);

        assert.deepEqual(frameFaults(frame, centers, []).nodesOff, []);
    });

    it("still finds a node off where only background is drawn", () => {
        const frame = frameWith([]);
        const centers = new Map([["late", { x: 20.99, y: 21.1, radius: 0.51, visible: true }]]);

        assert.deepEqual(frameFaults(frame, centers, []).nodesOff, ["late"]);
    });

    it("does not count a pale magenta edge blend as a node's blue", () => {
        const frame = frameWith([[20, 20, 0xf5, 0xc0, 0xf5]]);
        const centers = new Map([["late", { x: 20, y: 20, radius: 0.51, visible: true }]]);

        // the ink count (and the stray check) still reads only strong blue as a node
        assert.strictEqual(frameFaults(frame, centers, []).nodeInk, 0);
    });
});
