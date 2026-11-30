/**
 * @file A border whose inset reaches a flat shape's largest inscribed radius leaves the shape no fill to draw. The fill
 * mesh must still have vertices and a finite box: built with none, it had no sub-meshes and an inverted bounding box,
 * so baking its z-index threw, readiness checks threw and framing went to NaN (issue #10674).
 */
import { type AbstractMesh, InstancedMesh, type Mesh, NullEngine, Scene } from "@babylonjs/core";
import { afterEach, assert, beforeEach, test } from "vitest";

import type { NodeStyleConfig } from "../../src/config/NodeStyle";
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

const sourceOf = (mesh: AbstractMesh): Mesh => (mesh instanceof InstancedMesh ? mesh.sourceMesh : (mesh as Mesh));

type Shape = NonNullable<NodeStyleConfig["shape"]>;
type Border = NonNullable<NodeStyleConfig["border"]>;

// each turned 30 degrees: unturned, the drawn-in outline of the same shape can keep a speck of fill
const cases: [string, Shape, Border][] = [
    [
        "a polygon with an inside border",
        { type: "polygon", size: 0.3, rotation: 30 },
        { width: 0.3, position: "inside" },
    ],
    [
        "a rectangle with a centered border",
        { type: "rectangle", size: 0.3, rotation: 30 },
        { width: 0.3, position: "center" },
    ],
    [
        "shape none with an inside border",
        { type: "none", size: 0.05, rotation: 30 },
        { width: 0.05, position: "inside" },
    ],
];

for (const [name, base, border] of cases) {
    for (const zIndex of [undefined, -10]) {
        test(`${name} at z-index ${String(zIndex)} builds a fill with vertices and a finite box`, () => {
            const shape = { ...base, zIndex } as Shape;
            for (const is2D of [true, false]) {
                const options = { styleId: `empty-${name}-${String(zIndex)}-${String(is2D)}`, is2D, size: 1 };
                const fill = NodeMesh.create(cache, options, { shape, border }, scene);
                const source = sourceOf(fill);
                assert.isAbove(source.getTotalVertices(), 0, "fill has no vertices");
                assert.isAbove(source.subMeshes?.length ?? 0, 0, "fill has no sub-meshes");
                const { minimum, maximum } = source.getBoundingInfo().boundingBox;
                for (const v of [minimum, maximum]) {
                    for (const c of [v.x, v.y, v.z]) {
                        assert.isTrue(Number.isFinite(c) && Math.abs(c) < 1e6, `fill box corner ${String(c)}`);
                    }
                }
                assert.isAtMost(minimum.x, maximum.x, "fill box is inside out");
            }
            const empty = scene.meshes.filter((m) => m.getTotalVertices() === 0 && !(m instanceof InstancedMesh));
            assert.deepEqual(
                empty.map((m) => m.name),
                [],
                "0-vertex meshes left in the scene",
            );
        });
    }
}
