/**
 * @file A solid's 3D halo is cut by the camera's near plane like everything else (issue #10735). The halo's vertex
 * shader moves each vertex in front of the node's middle back along its line from the eye (issue #10499): the same
 * pixel, a new depth. A vertex nearer than the near plane is clipped where it is, so moving it behind the node drew
 * the halo pieces the near plane cuts away (a sphere's halo seen from 2 units drew more than twice its area).
 */

import "../../src/graphty-element";

import { InstancedMesh, Matrix, Mesh, Vector3 } from "@babylonjs/core";
import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import { readFrame } from "../helpers/paint-assertions";

let element: Graphty | null = null;

afterEach(() => {
    element?.remove();
    element = null;
});

const HALO = [255, 190, 0] as const;

describe("a solid's 3D halo and the near plane", () => {
    it("draws no halo pixel farther out than its geometry past the near plane reaches", async () => {
        element = document.createElement("graphty-element");
        element.style.display = "block";
        element.style.width = "480px";
        element.style.height = "360px";
        document.body.appendChild(element);
        await element.updateComplete;
        await element.session.styles.add({
            name: "haloed",
            target: "node",
            selector: { match: "ids", nodes: ["n"] },
            set: {
                "node.unlit": true,
                "node.color": "#0000ff",
                "node.shape": "sphere",
                "node.size": 0.28,
                "node.depth": 2.73,
                "node.haloColor": "#ffbe00",
                "node.haloOpacity": 1,
                "node.haloScale": 1.45,
            },
        });
        await element.session.data.addNodes([{ id: "n", position: { x: 0, y: 0, z: 0 } }]);
        await element.graph.setLayout("fixed", { dim: 3 });
        await operationQueueOf(element.graph).waitForCompletion();
        await element.setCameraState(
            { position: { x: 0, y: 0, z: -2.3 }, target: { x: 0, y: 0, z: 0 } },
            { animate: false },
        );
        await operationQueueOf(element.graph).waitForCompletion();
        const frame = await readFrame(element.graph);

        const { scene } = element.graph;
        const camera = scene.activeCamera;
        assert.exists(camera);
        // the node's halo: an instance of the halo source on the objects path, or a batch's copy of that source drawn
        // at the row's matrix on the batched path (the node sits at the origin, so its place adds nothing)
        const halo = element.graph.drawnHalos().get("n");
        assert.exists(halo);
        const viewport = camera.viewport.toGlobal(frame.width, frame.height);
        const transform = scene.getTransformMatrix();
        const view = camera.getViewMatrix();
        const ahead = scene.useRightHandedSystem ? -1 : 1;
        const depth = (p: Vector3): number => Vector3.TransformCoordinates(p, view).z * ahead;
        const mid = Vector3.Project(Vector3.Zero(), Matrix.Identity(), transform, viewport);

        // The halo's geometry clipped at the near plane is a set of polygons whose corners are its vertices past
        // the plane and the points where its edges cross it: no drawn pixel lies farther from the middle than those
        const own = halo.computeWorldMatrix(true);
        const source = halo instanceof InstancedMesh ? halo.sourceMesh : halo;
        assert.instanceOf(source, Mesh);
        const world = halo instanceof InstancedMesh ? own : source.thinInstanceGetWorldMatrices()[0].multiply(own);
        const positions = source.getVerticesData("position") ?? [];
        const indices = source.getIndices() ?? [];
        const at = (i: number): Vector3 =>
            Vector3.TransformCoordinates(
                new Vector3(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]),
                world,
            );
        let reach = 0;
        let clipped = 0;
        const corner = (p: Vector3): void => {
            const s = Vector3.Project(p, Matrix.Identity(), transform, viewport);
            reach = Math.max(reach, Math.hypot(s.x - mid.x, s.y - mid.y));
        };
        for (let t = 0; t < indices.length; t += 3) {
            const tri = [at(indices[t]), at(indices[t + 1]), at(indices[t + 2])];
            for (let k = 0; k < 3; k++) {
                const [a, b] = [tri[k], tri[(k + 1) % 3]];
                const [da, db] = [depth(a), depth(b)];
                if (da >= camera.minZ) {
                    corner(a);
                } else {
                    clipped++;
                }
                if ((da - camera.minZ) * (db - camera.minZ) < 0) {
                    corner(Vector3.Lerp(a, b, (camera.minZ - da) / (db - da)));
                }
            }
        }
        assert.isAbove(clipped, 0, "the near plane cuts the halo in this view");

        // the halo's pixels, measured from the middle (the frame is bottom row first)
        let farthest = 0;
        let count = 0;
        for (let y = 0; y < frame.height; y++) {
            for (let x = 0; x < frame.width; x++) {
                const p = (y * frame.width + x) * 4;
                const d =
                    Math.abs(frame.pixels[p] - HALO[0]) +
                    Math.abs(frame.pixels[p + 1] - HALO[1]) +
                    Math.abs(frame.pixels[p + 2] - HALO[2]);
                if (d < 40) {
                    count++;
                    farthest = Math.max(farthest, Math.hypot(x - mid.x, frame.height - 1 - y - mid.y));
                }
            }
        }
        assert.isAbove(count, 0, "the halo is drawn");
        assert.isAtMost(
            farthest,
            reach + 2,
            `a halo pixel lies ${farthest.toFixed(1)} px from the middle; its geometry past the near plane reaches ${reach.toFixed(1)} px`,
        );
    });
});
