import { type AbstractMesh, Mesh, NullEngine, Scene } from "@babylonjs/core";
import { afterAll, afterEach, assert, describe, test } from "vitest";

import { SceneSourceMeshes } from "../../src/render/sceneSourceMeshes";

/**
 * The shader check's list of a scene's meshes that are not instances holds exactly those the scene holds, however
 * the scene's list is reordered and whenever Babylon announces an add (a timer after the mesh is built) (#11358).
 */
describe("SceneSourceMeshes", () => {
    const engine = new NullEngine();
    let scene: Scene | null = null;

    afterEach(() => {
        scene?.dispose();
        scene = null;
    });

    afterAll(() => {
        engine.dispose();
    });

    const names = (meshes: SceneSourceMeshes): string[] => [...meshes.current()].map((mesh) => mesh.name).sort();
    /**
     * Babylon's announcements of a mesh's adds, `times` of them.
     * @param on - The scene.
     * @param mesh - The mesh, just added.
     * @param times - How many adds of it to wait for.
     * @returns Settles once they are announced.
     */
    const announced = (on: Scene, mesh: AbstractMesh, times = 1): Promise<void> =>
        new Promise((resolve) => {
            let left = times;
            const observer = on.onNewMeshAddedObservable.add((added) => {
                left -= added === mesh ? 1 : 0;
                if (left === 0) {
                    on.onNewMeshAddedObservable.remove(observer);
                    resolve();
                }
            });
        });

    test("leaves out instances, and sees a mesh built before its add is announced", async () => {
        scene = new Scene(engine);
        const a = new Mesh("a", scene);
        a.createInstance("a1");
        const meshes = new SceneSourceMeshes(scene);
        assert.deepEqual(names(meshes), ["a"]);

        const b = new Mesh("b", scene);
        const bAnnounced = announced(scene, b);
        assert.deepEqual(names(meshes), ["a", "b"], "before the announcement");
        await bAnnounced;
        assert.deepEqual(names(meshes), ["a", "b"], "after it");
        meshes.dispose();
    });

    test("holds a new mesh after the list was reordered and a mesh removed", async () => {
        scene = new Scene(engine);
        const a = new Mesh("a", scene);
        const instances = [a.createInstance("a1"), a.createInstance("a2")];
        const meshes = new SceneSourceMeshes(scene);
        names(meshes);

        const late = a.createInstance("a3");
        // Reorder as the element's row order does: the unread instance moves ahead of a read one.
        const list = scene.meshes;
        const at = list.indexOf(late);
        [list[1], list[at]] = [list[at], list[1]];
        late.dispose();
        instances[0].dispose();
        const c = new Mesh("c", scene);
        const cAnnounced = announced(scene, c);
        assert.deepEqual(names(meshes), ["a", "c"]);
        await cAnnounced;
        assert.deepEqual(names(meshes), ["a", "c"]);
        meshes.dispose();
    });

    test("counts no mesh twice that was built, removed and built again before the announcements", async () => {
        scene = new Scene(engine);
        const meshes = new SceneSourceMeshes(scene);
        const b = new Mesh("b", scene);
        const bAnnounced = announced(scene, b, 2);
        scene.removeMesh(b);
        scene.addMesh(b);
        scene.removeMesh(b);
        await bAnnounced;
        assert.deepEqual(names(meshes), []);

        new Mesh("d", scene);
        assert.deepEqual(names(meshes), ["d"], "a mesh built later is still seen");
        meshes.dispose();
    });
});
