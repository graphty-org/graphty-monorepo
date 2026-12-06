import { Mesh, NullEngine, Scene } from "@babylonjs/core";
import { afterAll, afterEach, assert, describe, test } from "vitest";

import { drawOnlyEnabledMeshes } from "../../src/render/enabledMeshCandidates";

/**
 * The candidate list Babylon walks to choose what is drawn holds only the meshes switched on, in
 * the scene's order, and follows a mesh switched on or off without being told (#6040).
 */
describe("drawOnlyEnabledMeshes", () => {
    const engine = new NullEngine();
    let scene: Scene | null = null;

    afterEach(() => {
        scene?.dispose();
        scene = null;
    });

    afterAll(() => {
        engine.dispose();
    });

    const names = (on: Scene): string[] => {
        const list = on.getActiveMeshCandidates();
        return Array.from({ length: list.length }, (_, i) => list.data[i].name);
    };

    test("skips disabled meshes and keeps the scene's order", () => {
        scene = new Scene(engine);
        const [a, b, c, d] = ["a", "b", "c", "d"].map((name) => new Mesh(name, scene));
        drawOnlyEnabledMeshes(scene);
        b.setEnabled(false);
        d.setEnabled(false);
        assert.deepEqual(names(scene), ["a", "c"]);

        b.setEnabled(true);
        a.setEnabled(false);
        assert.deepEqual(names(scene), ["b", "c"]);

        d.setEnabled(true);
        c.dispose();
        assert.deepEqual(names(scene), ["b", "d"]);
    });

    test("skips a mesh of layer mask 0, which no camera draws, and takes it back when its mask returns", () => {
        scene = new Scene(engine);
        const [, b] = ["a", "b"].map((name) => new Mesh(name, scene));
        drawOnlyEnabledMeshes(scene);
        b.layerMask = 0;
        assert.deepEqual(names(scene), ["a"]);

        b.layerMask = 0x0fffffff;
        assert.deepEqual(names(scene), ["a", "b"]);
    });

    test("skips a hidden mesh, which no camera draws, unless it is the source of instances (#11604)", () => {
        scene = new Scene(engine);
        const [, anchor, source] = ["a", "anchor", "source"].map((name) => new Mesh(name, scene));
        anchor.isVisible = false;
        source.isVisible = false;
        source.createInstance("instance");
        drawOnlyEnabledMeshes(scene);
        assert.deepEqual(names(scene), ["a", "source", "instance"]);

        anchor.isVisible = true;
        assert.deepEqual(names(scene), ["a", "anchor", "source", "instance"]);
    });

    test("asks no mesh again until one is added, removed, shown, hidden, switched or masked (#11667)", () => {
        scene = new Scene(engine);
        const [a, b] = ["a", "b"].map((name) => new Mesh(name, scene));
        drawOnlyEnabledMeshes(scene);
        let asked = 0;
        const mask = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Mesh.prototype), "layerMask");
        Object.defineProperty(a, "layerMask", {
            get(this: Mesh): number {
                asked++;
                return mask?.get?.call(this) as number;
            },
            set(this: Mesh, value: number) {
                mask?.set?.call(this, value);
            },
        });
        assert.deepEqual(names(scene), ["a", "b"]);
        assert.strictEqual(asked, 1, "the first list asks every mesh");
        assert.deepEqual(names(scene), ["a", "b"]);
        assert.deepEqual(names(scene), ["a", "b"]);
        assert.strictEqual(asked, 1, "an unchanged scene's list is the last one: no mesh is asked again");

        b.isVisible = false;
        assert.deepEqual(names(scene), ["a"]);
        b.isVisible = true;
        b.layerMask = 0;
        assert.deepEqual(names(scene), ["a"]);
        const c = new Mesh("c", scene);
        assert.deepEqual(names(scene), ["a", "c"]);
        scene.removeMesh(c);
        assert.deepEqual(names(scene), ["a"]);
        const instance = b.createInstance("instance");
        b.layerMask = 0x0fffffff;
        b.isVisible = false;
        assert.deepEqual(names(scene), ["a", "b", "instance"]);
        instance.dispose();
        assert.deepEqual(names(scene), ["a"]);
        assert.isAbove(asked, 1, "a change asks again");
    });

    test("leaves an enabled mesh under a disabled parent for Babylon to skip", () => {
        scene = new Scene(engine);
        const parent = new Mesh("parent", scene);
        const child = new Mesh("child", scene);
        child.parent = parent;
        drawOnlyEnabledMeshes(scene);
        parent.setEnabled(false);
        assert.deepEqual(names(scene), ["child"]);
    });
});
