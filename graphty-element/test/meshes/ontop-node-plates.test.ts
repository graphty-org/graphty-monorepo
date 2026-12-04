/**
 * @file An onTop node's overlay, underlay and shadow are drawn in its own rendering group: left in the graph's group,
 * the onTop fill (drawn later with depth cleared) painted over its own overlay (issue #10676). The plates also sit
 * against the fill's depth when it is moved by a negative zIndex or a 2D drawOrder.
 */
import { type AbstractMesh, InstancedMesh, NullEngine, Scene } from "@babylonjs/core";
import { afterEach, assert, beforeEach, test } from "vitest";

import { MeshCache } from "../../src/meshes/MeshCache";
import { NodeMesh } from "../../src/meshes/NodeMesh";
import { ON_TOP_RENDERING_GROUP } from "../../src/meshes/RichTextLabel";

let scene: Scene;

beforeEach(() => {
    scene = new Scene(new NullEngine());
});

afterEach(() => {
    scene.getEngine().dispose();
});

const plate = { opacity: 1, color: "#ff0000", padding: 0.2 };

function build(shape: Record<string, unknown>, is2D: boolean, styleId: string): Record<string, AbstractMesh> {
    const cache = new MeshCache();
    const options = { styleId, is2D, size: 1 };
    const createOptions = { shape: { type: "box" as const, size: 1, ...shape } };
    const fill = NodeMesh.create(cache, options, createOptions, scene);
    const overlay = NodeMesh.createPlate(cache, options, createOptions, plate, "overlay", fill, scene);
    const underlay = NodeMesh.createPlate(cache, options, createOptions, plate, "underlay", fill, scene);
    const [shadow] = NodeMesh.createShadow(cache, options, createOptions, { opacity: 1, offsetX: 0.1 }, fill, scene);
    assert.isNotNull(overlay);
    assert.isNotNull(underlay);
    assert.isDefined(shadow);
    return { fill, overlay, underlay, shadow };
}

const zRange = (mesh: AbstractMesh): { min: number; max: number } => {
    const source = mesh instanceof InstancedMesh ? mesh.sourceMesh : mesh;
    const box = source.getBoundingInfo().boundingBox;
    return { min: box.minimum.z, max: box.maximum.z };
};

for (const is2D of [true, false]) {
    test(`an onTop node's plates are drawn in the on-top group with its fill (${is2D ? "2D" : "3D"})`, () => {
        const meshes = build({ onTop: true }, is2D, `ontop-${String(is2D)}`);
        assert.strictEqual(meshes.fill.renderingGroupId, ON_TOP_RENDERING_GROUP);
        for (const name of ["overlay", "underlay", "shadow"]) {
            assert.strictEqual(meshes[name].renderingGroupId, ON_TOP_RENDERING_GROUP, name);
        }
    });
}

for (const shape of [{ zIndex: -3 }, { drawOrder: 60 }, { onTop: true, drawOrder: 60 }]) {
    test(`a 2D node's overlay sits in front of its fill and its underlay and shadow behind, ${JSON.stringify(shape)}`, () => {
        const meshes = build(shape, true, `depth-${JSON.stringify(shape)}`);
        const fill = zRange(meshes.fill);
        // 2D looks along +z: smaller z is nearer the camera
        assert.isBelow(zRange(meshes.overlay).max, fill.min + 1e-6);
        assert.isAbove(zRange(meshes.underlay).min, fill.max - 1e-6);
        assert.isAbove(zRange(meshes.shadow).min, fill.max - 1e-6);
    });
}
