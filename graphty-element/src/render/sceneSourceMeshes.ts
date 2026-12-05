import type { Nullable, Observer } from "@babylonjs/core";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";

/**
 * A scene's meshes that are not instances, kept as its list of meshes changes, so a check of every drawn mesh's
 * shader asks those without walking each node's instance: an instance draws with its source's shader, and walking
 * every one to skip it read the whole graph after a drop's halo repaint, twice (issue #11358).
 *
 * Kept by Babylon's announcements, never by where a mesh sits in `scene.meshes`, which the element reorders
 * (`instanceRowOrder`). Babylon announces a removal at once but an add a timer later, so in that gap the list holds
 * more meshes than were announced, and {@link SceneSourceMeshes.current} answers the whole list instead.
 * ponytail: a mesh built before this was made and removed before its add was announced is counted twice, and the
 * whole list is answered from then on: correct, only slower; a recount if that shows up.
 */
export class SceneSourceMeshes {
    /** The meshes counted in {@link SceneSourceMeshes.count}. */
    private readonly counted = new WeakSet<AbstractMesh>();
    /** Meshes removed before their add was announced: that announcement is stale. */
    private readonly gone = new WeakSet<AbstractMesh>();
    private readonly sources = new Set<AbstractMesh>();
    /** How many of the meshes in the list were read or announced. */
    private count = 0;
    private readonly added: Nullable<Observer<AbstractMesh>>;
    private readonly removed: Nullable<Observer<AbstractMesh>>;

    /**
     * Keep a scene's meshes that are not instances.
     * @param scene - The scene.
     */
    constructor(readonly scene: Scene) {
        for (const mesh of scene.meshes) {
            this.take(mesh);
        }

        this.added = scene.onNewMeshAddedObservable.add((mesh) => {
            if (this.gone.has(mesh)) {
                this.gone.delete(mesh);
            } else if (!this.counted.has(mesh)) {
                this.take(mesh);
            }
        });
        this.removed = scene.onMeshRemovedObservable.add((mesh) => {
            if (this.counted.delete(mesh)) {
                this.count--;
                this.sources.delete(mesh);
            } else {
                this.gone.add(mesh);
            }
        });
    }

    /**
     * Count a mesh in the list, and keep it when it is not an instance.
     * @param mesh - The mesh.
     */
    private take(mesh: AbstractMesh): void {
        this.counted.add(mesh);
        this.count++;
        if (mesh.getClassName() !== "InstancedMesh") {
            this.sources.add(mesh);
        }
    }

    /**
     * The scene's meshes that are not instances, now; or, while an add is not yet announced, every mesh, instances
     * included, for the caller to skip.
     * @returns The meshes.
     */
    current(): Iterable<AbstractMesh> {
        return this.count === this.scene.meshes.length ? this.sources : this.scene.meshes;
    }

    /** Stop watching the scene. */
    dispose(): void {
        this.scene.onNewMeshAddedObservable.remove(this.added);
        this.scene.onMeshRemovedObservable.remove(this.removed);
    }
}
