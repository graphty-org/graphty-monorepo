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
 * meshes not yet announced; whenever the count kept does not match the list, {@link SceneSourceMeshes.current} reads
 * the whole list again, which also counts the meshes whose add is still to be announced.
 */
export class SceneSourceMeshes {
    /** The meshes counted in {@link SceneSourceMeshes.count}. */
    private counted = new WeakSet<AbstractMesh>();
    /**
     * Each mesh's removals not yet matched by an announced add: an add announced while one is owed is stale, as its
     * mesh was taken out after it. Owing one too many only leaves a mesh uncounted, which the count then shows and a
     * recount mends; never a mesh counted that the list does not hold, which could hide a new one.
     */
    private readonly owed = new WeakMap<AbstractMesh, number>();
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
        this.recount();
        this.added = scene.onNewMeshAddedObservable.add((mesh) => {
            const owed = this.owed.get(mesh) ?? 0;
            if (owed > 0) {
                this.owed.set(mesh, owed - 1);
            } else if (!this.counted.has(mesh)) {
                this.take(mesh);
            }
        });
        this.removed = scene.onMeshRemovedObservable.add((mesh) => {
            if (this.counted.delete(mesh)) {
                this.count--;
                this.sources.delete(mesh);
            }

            this.owed.set(mesh, (this.owed.get(mesh) ?? 0) + 1);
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

    /** Count the whole list again, as it is now. */
    private recount(): void {
        this.counted = new WeakSet();
        this.sources.clear();
        this.count = 0;
        for (const mesh of this.scene.meshes) {
            this.take(mesh);
        }
    }

    /**
     * The scene's meshes that are not instances, now.
     * @returns The meshes.
     */
    current(): ReadonlySet<AbstractMesh> {
        if (this.count !== this.scene.meshes.length) {
            this.recount();
        }

        return this.sources;
    }

    /** Stop watching the scene. */
    dispose(): void {
        this.scene.onNewMeshAddedObservable.remove(this.added);
        this.scene.onMeshRemovedObservable.remove(this.removed);
    }
}
