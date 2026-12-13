import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";

import { sceneWrites } from "./sceneWrites";

/**
 * Counts every reorder of a scene's `meshes` in place, which adds, removes, shows and hides nothing: Babylon draws a
 * source's instances in the order the candidate list holds them, so a kept list would draw a translucent look's
 * nodes in the order they had before the reorder (`drawInRowOrder`'s back-to-front sort, issue #11757).
 * ponytail: one count for every scene, as `sceneWrites` is.
 */
export const meshListReorders = { count: 0 };

/**
 * Make Babylon's list of what may be drawn skip the meshes that are switched off (#6040).
 *
 * An unfrozen frame walks the candidate list twice -- once before the draw and once to choose
 * what is drawn -- and each disabled mesh still pays a readiness check, a vertex count and a
 * per-camera lookup before Babylon finds it disabled and moves on. On the default render path every
 * node is a mesh instance of its own, and a time window hides most of them, so a step that thaws the
 * frozen list spent most of that walk on nodes nobody draws: about two thirds of 100,000.
 *
 * The list keeps the scene's own order, so instances and translucent meshes are drawn in exactly
 * the order they were before, and a mesh switched on is in the next list it is asked for. Only a
 * mesh's own switch is read here; an enabled mesh under a disabled parent stays in and Babylon
 * skips it as it always did.
 *
 * A mesh with a layer mask of 0 is left out too: no camera can draw it, since Babylon only draws a
 * mesh whose mask shares a bit with the camera's. Such a mesh is a label's plane drawn by the label
 * atlas or the glyph draw; Babylon still computed every one's world matrix (camera-facing, so never
 * cached) and checked it before reading the mask, and on a 10,000-label graph that walk was most
 * of the frame after a layout switch (issue #11330). Whatever reads a plane's matrix computes it
 * when it reads it (`computeWorldMatrix`, `getWorldMatrix`), in the same frame, from the same camera.
 *
 * A hidden mesh (`isVisible` false) that is no instance's source is left out for the same reason: Babylon draws
 * only a visible mesh, yet it still paid each one's readiness check and world matrix before reading the flag. On
 * the batched path every labeled row keeps a hidden anchor mesh its label hangs from, so a camera move at 100,000
 * labeled rows walked 100,000 meshes that draw nothing (issue #11604); a label the declutter hides is another. A
 * hidden source of instances stays in: Babylon draws its instances through it.
 * @param scene - The scene whose candidate list is narrowed.
 */
export function drawOnlyEnabledMeshes(scene: Scene): void {
    const data: AbstractMesh[] = [];
    const candidates = { data, length: 0 };
    // The list is kept until a mesh is added or removed, or one is shown, hidden, switched or given a layer mask
    // (`sceneWrites`), or the list is reordered (`meshListReorders`): an unfrozen frame asks for it twice and a freeze once more, and each walk of 200,000 meshes (a
    // label plane and an anchor a labeled row) was about 20 ms of every frame after a camera move (issue #11667).
    // Counted where the scene's list changes: Babylon tells its observers of an added mesh only later (SetImmediate).
    let added = 0;
    const addMesh = scene.addMesh.bind(scene);
    const removeMesh = scene.removeMesh.bind(scene);
    scene.addMesh = (mesh, recursive): void => {
        added++;
        addMesh(mesh, recursive);
    };
    scene.removeMesh = (mesh, recursive): number => {
        added++;
        return removeMesh(mesh, recursive);
    };
    let listedAdded = -1;
    let listedWrites = -1;
    let listedReorders = -1;
    let listedFrom: AbstractMesh[] | null = null;
    scene.getActiveMeshCandidates = (): typeof candidates => {
        const { meshes } = scene;
        if (
            listedAdded === added &&
            listedWrites === sceneWrites.count &&
            listedReorders === meshListReorders.count &&
            listedFrom === meshes
        ) {
            return candidates;
        }
        listedAdded = added;
        listedWrites = sceneWrites.count;
        listedReorders = meshListReorders.count;
        listedFrom = meshes;
        let count = 0;
        for (const mesh of meshes) {
            if (mesh.layerMask !== 0 && (mesh.isVisible || mesh.hasInstances) && mesh.isEnabled(false)) {
                data[count++] = mesh;
            }
        }

        data.length = count;
        candidates.length = count;
        return candidates;
    };
}
