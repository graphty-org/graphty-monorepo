/**
 * @file A node's underlay, overlay and shadow all grow from the same outline: the plain shape's, whatever its size
 * mode and wherever its border sits. With no padding and no blur, each is the plain shape's outline. A centered or
 * inside border draws a solid's fill in by scaling it, so a slanted side comes in by less than the inset; the shadow
 * grew that drawn-in outline back out by the whole inset and reached past a slanted solid (issue #10883).
 */
import { type AbstractMesh, Mesh, NullEngine, Scene, VertexBuffer } from "@babylonjs/core";
import { afterEach, assert, beforeEach, test } from "vitest";

import { NodeShapes, NodeSizeModes } from "../../src/config/NodeStyle";
import { MeshCache } from "../../src/meshes/MeshCache";
import { NodeMesh } from "../../src/meshes/NodeMesh";

let scene: Scene;
let cache: MeshCache;

beforeEach(() => {
    scene = new Scene(new NullEngine());
    cache = new MeshCache();
});

afterEach(() => {
    scene.getEngine().dispose();
});

/**
 * How far a mesh reaches across the view (2D looks along z) in each of a ring of directions.
 * @param mesh - The mesh, or an instance of one.
 * @returns The reach in each direction.
 */
function reaches(mesh: AbstractMesh): number[] {
    const source = mesh instanceof Mesh ? mesh : (mesh as unknown as { sourceMesh: Mesh }).sourceMesh;
    const positions = source.getVerticesData(VertexBuffer.PositionKind) ?? [];
    return Array.from({ length: 64 }, (_, i) => {
        const [nx, ny] = [Math.cos((i * Math.PI) / 32), Math.sin((i * Math.PI) / 32)];
        let most = -Infinity;
        for (let p = 0; p < positions.length; p += 3) {
            most = Math.max(most, positions[p] * nx + positions[p + 1] * ny);
        }

        return most;
    });
}

const shapes = NodeShapes.options.filter((type) => type !== "none");

for (const type of shapes) {
    for (const sizeMode of NodeSizeModes.options) {
        for (const position of ["outside", "center", "inside"] as const) {
            test(`a ${sizeMode} ${type} with its border ${position}: an unpadded underlay and a sharp shadow are its plain outline`, () => {
                const shape = { type, size: 1, sizeMode };
                const border = { width: 0.3, position };
                const style = `${type}-${sizeMode}-${position}`;
                // the plain shape: its border outside, which never draws the fill in
                const plain = NodeMesh.create(
                    cache,
                    { styleId: `${style}-plain`, is2D: true, size: 1 },
                    { shape },
                    scene,
                );
                const options = { styleId: style, is2D: true, size: 1 };
                const fill = NodeMesh.create(cache, options, { shape, border }, scene);
                const underlay = NodeMesh.createPlate(
                    cache,
                    options,
                    { shape, border },
                    { color: "#ff0000", opacity: 1, padding: 0 },
                    "underlay",
                    fill,
                    scene,
                );
                const shadow = NodeMesh.createShadow(
                    cache,
                    options,
                    { shape, border },
                    { color: "#000000", opacity: 1, offsetX: 0, offsetY: 0, blur: 0 },
                    fill,
                    scene,
                );
                assert.exists(underlay);
                assert.lengthOf(shadow, 1);

                const per = NodeMesh.extentPerSize(shape);
                const want = reaches(plain);
                for (const [kind, got] of [
                    ["underlay", reaches(underlay)],
                    ["shadow", reaches(shadow[0])],
                ] as const) {
                    const worst = Math.max(...got.map((r, i) => Math.abs(r - want[i])));
                    assert.isBelow(worst / per, 0.01, `the ${kind} strays from the plain outline`);
                }
            });
        }
    }
}
