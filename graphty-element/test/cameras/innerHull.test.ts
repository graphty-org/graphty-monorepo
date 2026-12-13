import { Vector3 } from "@babylonjs/core";
import { assert, describe, it } from "vitest";

import { boxInsideHull, innerHull } from "../../src/cameras/innerHull";
import type { FramingSpot } from "../../src/cameras/OrbitCameraController";

/**
 * Spots at the corners of a cube of side 2 * size about the origin, and one at its center.
 * @param size - Half the cube's side.
 * @param half - Each spot's half size.
 * @returns The spots.
 */
function cube(size: number, half: number): FramingSpot[] {
    const spots: FramingSpot[] = [{ pos: Vector3.Zero(), half }];
    for (const x of [-size, size]) {
        for (const y of [-size, size]) {
            for (const z of [-size, size]) {
                spots.push({ pos: new Vector3(x, y, z), half });
            }
        }
    }
    return spots;
}

const at = (x: number, y: number, z: number): { x: number; y: number; z: number } => ({ x, y, z });

describe("innerHull (issue #10728)", () => {
    it("holds a box well inside the spots, and no box reaching out of them", () => {
        const hull = innerHull(cube(10, 1));
        assert.isNotNull(hull);
        assert.isTrue(boxInsideHull(hull, at(-9, -9, -9), at(9, 9, 9)));
        assert.isTrue(boxInsideHull(hull, at(-10.5, 0, 0), at(0, 1, 1)));
        assert.isFalse(boxInsideHull(hull, at(-11.5, 0, 0), at(0, 1, 1)));
        assert.isFalse(boxInsideHull(hull, at(0, 0, 0), at(1, 1, 12)));
    });

    it("never holds what only touches its face", () => {
        const hull = innerHull(cube(10, 0));
        assert.isFalse(boxInsideHull(hull, at(-10, -1, -1), at(0, 1, 1)));
        assert.isTrue(boxInsideHull(hull, at(-9.99, -1, -1), at(0, 1, 1)));
    });

    it("holds a point inside a flat layout of sized nodes, as their blocks are thick", () => {
        const spots = Array.from({ length: 100 }, (_, i) => ({
            pos: new Vector3(i % 10, Math.floor(i / 10), 0),
            half: 0.5,
        }));
        const hull = innerHull(spots);
        assert.isTrue(boxInsideHull(hull, at(2, 2, 0), at(7, 7, 0)));
        assert.isFalse(boxInsideHull(hull, at(2, 2, 0), at(7, 7, 0.6)));
    });

    it("is null for points that span no volume, and for too few spots", () => {
        const flat = Array.from({ length: 50 }, (_, i) => ({ pos: new Vector3(i % 7, Math.floor(i / 7), 0), half: 0 }));
        assert.isNull(innerHull(flat));
        assert.isFalse(boxInsideHull(innerHull(flat), at(3, 3, 0), at(3, 3, 0)));
        assert.isNull(innerHull(cube(10, 1).slice(0, 3)));
    });
});
