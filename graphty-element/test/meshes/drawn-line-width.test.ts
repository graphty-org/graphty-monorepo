/**
 * The one rule for how wide a joined line of an edge is drawn (`EdgeMesh.drawnLineWidth`): its 3D line, its pulled
 * piece, a row line, and a shader surface or effect along it all take it, so none can draw at another width.
 */
import { Camera, FreeCamera, NullEngine, Scene, Vector3 } from "@babylonjs/core";
import { afterEach, assert, beforeEach, describe, test } from "vitest";

import type { EdgeStyleConfig } from "../../src/config";
import { EdgeMesh } from "../../src/meshes/EdgeMesh";

const line = (type: string): EdgeStyleConfig => ({ line: { width: 2, type } }) as EdgeStyleConfig;

describe("the width a joined line of an edge is drawn at", () => {
    let scene: Scene;

    beforeEach(() => {
        scene = new Scene(new NullEngine());
    });

    afterEach(() => {
        scene.getEngine().dispose();
    });

    test("a solid 3D line is the 3D line's screen width", () => {
        assert.deepEqual(EdgeMesh.drawnLineWidth(line("solid"), scene, 2), { width: 40, worldWidth: false });
    });

    test("a 3D line with a joined pattern is in world units", () => {
        assert.deepEqual(EdgeMesh.drawnLineWidth(line("dash"), scene, 2), { width: 0.05, worldWidth: true });
    });

    test("a 3D line drawn as separate pattern elements is the 3D line's screen width", () => {
        assert.isTrue(EdgeMesh.drawsAsPattern(line("zigzag")));
        assert.deepEqual(EdgeMesh.drawnLineWidth(line("zigzag"), scene, 2), { width: 40, worldWidth: false });
    });

    test("a shader surface replaces the pattern, so a dashed 3D line's surface keeps the screen width", () => {
        assert.deepEqual(EdgeMesh.drawnLineWidth(line("dash"), scene, 2, { patterned: false }), {
            width: 40,
            worldWidth: false,
        });
    });

    test("any 2D line is in world units", () => {
        const camera = new FreeCamera("flat", new Vector3(0, 0, -10), scene);
        camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
        scene.activeCamera = camera;
        scene.metadata = { twoD: true };
        assert.deepEqual(EdgeMesh.drawnLineWidth(line("solid"), scene, 2), { width: 0.05, worldWidth: true });
        assert.deepEqual(EdgeMesh.drawnLineWidth(line("dash"), scene, 2), { width: 0.05, worldWidth: true });
        assert.deepEqual(EdgeMesh.drawnLineWidth(line("dash"), scene, 2, { patterned: false }), {
            width: 0.05,
            worldWidth: true,
        });
    });
});
