import type { Nullable, Observer } from "@babylonjs/core";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";

/**
 * A scene's meshes that are not instances, kept as its list of meshes changes, so a check of every drawn mesh's
 * shader asks those without walking each node's instance: an instance draws with its source's shader, and walking
 * every one to skip it read the whole graph after a drop's halo repaint, twice (issue #11358).
 *
 * Babylon puts a new mesh at the end of `scene.meshes` at once but announces it a timer later, and takes one out
 * (keeping the order of the rest) announcing it at once; so the meshes past the count read so far are the new ones,
 * and an announced removal of one read takes the count back by one.
 * ponytail: a mesh put in the list twice and taken out once drops out of the set; Babylon's own adds never do that.
 */
export class SceneSourceMeshes {
    private readonly read = new WeakSet<AbstractMesh>();
    private readonly sources = new Set<AbstractMesh>();
    private count = 0;
    private readonly removed: Nullable<Observer<AbstractMesh>>;

    /**
     * Keep a scene's meshes that are not instances.
     * @param scene - The scene.
     */
    constructor(readonly scene: Scene) {
        this.removed = scene.onMeshRemovedObservable.add((mesh) => {
            if (this.read.delete(mesh)) {
                this.count--;
                this.sources.delete(mesh);
            }
        });
    }

    /**
     * The scene's meshes that are not instances, now.
     * @returns The meshes.
     */
    current(): ReadonlySet<AbstractMesh> {
        const { meshes } = this.scene;
        for (; this.count < meshes.length; this.count++) {
            const mesh = meshes[this.count];
            this.read.add(mesh);
            if (mesh.getClassName() !== "InstancedMesh") {
                this.sources.add(mesh);
            }
        }

        return this.sources;
    }

    /** Stop watching the scene. */
    dispose(): void {
        this.scene.onMeshRemovedObservable.remove(this.removed);
    }
}
