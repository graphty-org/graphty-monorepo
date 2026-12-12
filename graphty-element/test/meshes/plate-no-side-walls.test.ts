/**
 * @file A node's shadow, underlay and overlay are plates turned to face the camera, so a side wall along their outline
 * is seen edge-on. An edge-on triangle's depth is badly conditioned: where a plate's outline crosses an opaque fill in
 * front of it, a wall sliver won one MSAA sample and drew a dotted line of 25% shadow color through the fill
 * (issue #10704). Every triangle of a plate must face along the view axis.
 */
import { type InstancedMesh, NullEngine, Scene, VertexBuffer } from "@babylonjs/core";
import { afterEach, assert, beforeEach, test } from "vitest";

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
 * The smallest |z| of any triangle's unit normal in the plate's source mesh: 1 when every triangle faces the view.
 * @param plate - The plate's instance.
 * @returns The least view-facing triangle's |normal z|.
 */
function leastFacing(plate: InstancedMesh): number {
    const positions = plate.sourceMesh.getVerticesData(VertexBuffer.PositionKind) ?? [];
    const indices = plate.sourceMesh.getIndices() ?? [];
    let least = 1;
    for (let t = 0; t + 2 < indices.length; t += 3) {
        const [a, b, c] = [indices[t] * 3, indices[t + 1] * 3, indices[t + 2] * 3];
        const u = [
            positions[b] - positions[a],
            positions[b + 1] - positions[a + 1],
            positions[b + 2] - positions[a + 2],
        ];
        const v = [
            positions[c] - positions[a],
            positions[c + 1] - positions[a + 1],
            positions[c + 2] - positions[a + 2],
        ];
        const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const length = Math.hypot(n[0], n[1], n[2]);
        if (length > 0) {
            least = Math.min(least, Math.abs(n[2]) / length);
        }
    }
    return least;
}

for (const type of ["ellipse", "sphere"] as const) {
    for (const is2D of [true, false]) {
        const view = is2D ? "2d" : "3d";
        const shape = { type, size: 1 };
        const options = { styleId: `${type}-${view}`, is2D, size: 1 };

        test(`a ${type}'s shadow plates in ${view} have no side walls`, () => {
            const fill = NodeMesh.create(cache, options, { shape }, scene);
            for (const blur of [0, 0.2]) {
                const layers = NodeMesh.createShadow(
                    cache,
                    { ...options, styleId: `${options.styleId}-blur${String(blur)}` },
                    { shape },
                    { color: "#0000ff", opacity: 1, offsetX: 0.3, offsetY: 0.2, blur },
                    fill,
                    scene,
                );
                assert.isNotEmpty(layers);
                for (const layer of layers) {
                    assert.approximately(leastFacing(layer), 1, 1e-6);
                }
            }
        });

        for (const kind of ["underlay", "overlay"] as const) {
            const walled = kind === "overlay" && type === "ellipse" && !is2D;
            test(`a ${type}'s ${kind} plate in ${view} has ${walled ? "its" : "no"} side walls`, () => {
                const fill = NodeMesh.create(cache, options, { shape }, scene);
                const plate = NodeMesh.createPlate(
                    cache,
                    options,
                    { shape },
                    { color: "#00ffff", opacity: 1, padding: 0.3 },
                    kind,
                    fill,
                    scene,
                );
                assert.isNotNull(plate);
                if (walled) {
                    assert.approximately(leastFacing(plate), 0, 1e-6);
                } else {
                    assert.approximately(leastFacing(plate), 1, 1e-6);
                }
            });
        }
    }
}
