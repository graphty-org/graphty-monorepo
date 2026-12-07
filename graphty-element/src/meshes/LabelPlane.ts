import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo.js";
import type { Ray } from "@babylonjs/core/Culling/ray.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreatePlaneVertexData } from "@babylonjs/core/Meshes/Builders/planeBuilder.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import type { Scene } from "@babylonjs/core/scene.js";

/**
 * A label plane's own mesh. While another draw shows the label its layer mask is 0 and it has no material, and it
 * answers ready, so the scene's readiness walk builds no shader state for a plane nothing draws (issue #10978).
 */
class LabelPlaneMesh extends Mesh {
    override isReady(completeCheck = false, forceInstanceSupport = false): boolean {
        return this.layerMask === 0 || super.isReady(completeCheck, forceInstanceSupport);
    }
}

/** Each scene's label plane meshes not yet disposed; see {@link labelPlaneMeshCount}. */
const meshCounts = new WeakMap<Scene, number>();

/** Each scene's label plane meshes built since {@link takeBuiltLabelPlaneMeshes} last asked. */
const builtMeshes = new WeakMap<Scene, Mesh[]>();

/**
 * How many of a scene's meshes are label planes' own meshes. A plane builds its mesh when its label leaves the label
 * atlas, as when a camera move draws it larger than the atlas takes; before planes were scene nodes, that only handed
 * the plane's mesh a material. The readiness walk leaves these out of the scene's mesh count, so such a camera move
 * does not ask every mesh again (issue #11745).
 * @param scene - The scene.
 * @returns The count.
 */
export function labelPlaneMeshCount(scene: Scene): number {
    return meshCounts.get(scene) ?? 0;
}

/**
 * The label plane meshes a scene built since this was last asked, and forget them.
 * @param scene - The scene.
 * @returns The meshes, oldest first.
 */
export function takeBuiltLabelPlaneMeshes(scene: Scene): readonly Mesh[] {
    const built = builtMeshes.get(scene) ?? [];
    builtMeshes.delete(scene);
    return built;
}

/**
 * Whether a mesh is a label plane's own mesh.
 * @param mesh - The mesh.
 * @returns True when it is.
 */
export function isLabelPlaneMesh(mesh: unknown): boolean {
    return mesh instanceof LabelPlaneMesh;
}

/**
 * A label's plane: where the label is, how big, which way it faces, and whether it is shown and takes the pointer.
 *
 * A scene node, not a mesh (issue #11648). Most labels are drawn by another draw -- the label atlas or the glyph
 * draw -- and their plane only places, declutters and picks them; as a Babylon mesh it cost about 10 KB of heap a
 * label (the mesh, its geometry and vertex buffers, its bounding box), 1 GB at 100,000 labeled nodes, for a plane
 * nothing drew. A label that draws itself, takes Babylon's own pick, or carries a close button gets one mesh, its
 * {@link drawn} plane, hung under this one with no transform of its own, and the switches below are passed on to it.
 *
 * Its size is {@link width} by {@link height} in its own units, centered on its origin in its xy plane; `scaling`
 * stays the label's own (an animation, a fit to the screen).
 */
export class LabelPlane extends TransformNode {
    /** The plane's width, in its own units. */
    width = 0;
    /** The plane's height, in its own units. */
    height = 0;
    #drawn: Mesh | null = null;
    #isVisible = true;
    #visibility = 1;
    #layerMask = 0;
    #renderingGroupId = 0;
    #isPickable = true;

    /**
     * The mesh that draws the plane, takes Babylon's pick or carries its close button; null while none needs one.
     * @returns The mesh, or null.
     */
    get drawn(): Mesh | null {
        return this.#drawn;
    }

    /**
     * Whether it is shown; the declutter's switch, as on a mesh.
     * @returns True when shown.
     */
    get isVisible(): boolean {
        return this.#isVisible;
    }

    /**
     * Set it, on its own mesh too.
     * @param value - The new value.
     */
    set isVisible(value: boolean) {
        this.#isVisible = value;
        if (this.#drawn) {
            this.#drawn.isVisible = value;
        }
    }

    /**
     * How opaque it is drawn, 0 to 1, as on a mesh.
     * @returns The opacity.
     */
    get visibility(): number {
        return this.#visibility;
    }

    /**
     * Set it, on its own mesh too.
     * @param value - The new value.
     */
    set visibility(value: number) {
        this.#visibility = value;
        if (this.#drawn) {
            this.#drawn.visibility = value;
        }
    }

    /**
     * The cameras that draw its own mesh; 0 while another draw shows the label.
     * @returns The mask.
     */
    get layerMask(): number {
        return this.#layerMask;
    }

    /**
     * Set it, on its own mesh too.
     * @param value - The new value.
     */
    set layerMask(value: number) {
        this.#layerMask = value;
        if (this.#drawn) {
            this.#drawn.layerMask = value;
        }
    }

    /**
     * The rendering group the label is drawn in.
     * @returns The group.
     */
    get renderingGroupId(): number {
        return this.#renderingGroupId;
    }

    /**
     * Set it, on its own mesh too.
     * @param value - The new value.
     */
    set renderingGroupId(value: number) {
        this.#renderingGroupId = value;
        if (this.#drawn) {
            this.#drawn.renderingGroupId = value;
        }
    }

    /**
     * Whether it takes the pointer. A plane that does gets its mesh, which Babylon's own pick tests.
     * @returns True when it does.
     */
    get isPickable(): boolean {
        return this.#isPickable;
    }

    /**
     * Set it; a plane that takes the pointer gets its mesh.
     * @param value - The new value.
     */
    set isPickable(value: boolean) {
        this.#isPickable = value;
        if (value) {
            this.ownMesh();
        } else if (this.#drawn) {
            this.#drawn.isPickable = false;
        }
    }

    /**
     * The material its own mesh draws with; null while another draw shows it.
     * @returns The material.
     */
    get material(): Material | null {
        return this.#drawn?.material ?? null;
    }

    /**
     * Size the plane.
     * @param width - Its width.
     * @param height - Its height.
     */
    setSize(width: number, height: number): void {
        if (width === this.width && height === this.height) {
            return;
        }
        this.width = width;
        this.height = height;
        if (this.#drawn) {
            CreatePlaneVertexData({ width, height }).applyToMesh(this.#drawn);
        }
    }

    /**
     * The plane's mesh, made the first time it is asked for: one side, seen from both (its material draws back faces
     * too). A double-sided plane is two planes in one place, both blended, so every label was drawn twice and its
     * letters' soft edges came out darker.
     * @returns The mesh.
     */
    ownMesh(): Mesh {
        if (this.#drawn) {
            return this.#drawn;
        }
        const scene = this.getScene();
        const mesh = new LabelPlaneMesh(`${this.name}_drawn`, scene);
        meshCounts.set(scene, labelPlaneMeshCount(scene) + 1);
        const built = builtMeshes.get(scene);
        if (built === undefined) {
            builtMeshes.set(scene, [mesh]);
        } else {
            built.push(mesh);
        }
        mesh.onDisposeObservable.addOnce(() => {
            meshCounts.set(scene, labelPlaneMeshCount(scene) - 1);
        });
        CreatePlaneVertexData({ width: this.width, height: this.height }).applyToMesh(mesh);
        // What a pick of the mesh reads (a node id, a close button's bounds) is the plane's.
        Object.defineProperty(mesh, "metadata", {
            get: (): unknown => this.metadata,
            set: (value: unknown) => {
                this.metadata = value;
            },
            configurable: true,
        });
        mesh.isVisible = this.#isVisible;
        mesh.visibility = this.#visibility;
        mesh.layerMask = this.#layerMask;
        mesh.renderingGroupId = this.#renderingGroupId;
        mesh.isPickable = this.#isPickable;
        mesh.parent = this;
        this.#drawn = mesh;
        return mesh;
    }

    /**
     * Its box: the plane, placed by its world matrix as of now. A new box each time, kept by nothing, as a mesh's
     * would be.
     * @returns The box.
     */
    getBoundingInfo(): BoundingInfo {
        const hw = this.width / 2;
        const hh = this.height / 2;
        return new BoundingInfo(new Vector3(-hw, -hh, 0), new Vector3(hw, hh, 0), this.computeWorldMatrix());
    }

    /**
     * The radius of the sphere round the plane in the world, from its world matrix as of now.
     * @returns The radius.
     */
    worldRadius(): number {
        const { m } = this.computeWorldMatrix();
        const sx = Math.hypot(m[0], m[1], m[2]);
        const sy = Math.hypot(m[4], m[5], m[6]);
        return Math.hypot((this.width / 2) * sx, (this.height / 2) * sy);
    }

    /**
     * Whether a ray in the plane's own frame crosses the plane, in front of its origin.
     * @param ray - The ray, in the plane's frame.
     * @returns True when it hits.
     */
    hitBy(ray: Ray): boolean {
        const { origin, direction } = ray;
        if (direction.z === 0) {
            return false;
        }
        const along = -origin.z / direction.z;
        if (along < 0) {
            return false;
        }
        const x = origin.x + direction.x * along;
        const y = origin.y + direction.y * along;
        return Math.abs(x) <= this.width / 2 && Math.abs(y) <= this.height / 2;
    }
}
