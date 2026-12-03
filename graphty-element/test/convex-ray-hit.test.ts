/**
 * @file An edge meets a closed convex node (box, cylinder, cone, polyhedra) from the shape's face planes rather than
 * a search of its triangles, a flat shape from its outline, convex or not (issue #412), and any other mesh -- a torus,
 * a user's own car or statue -- through a triangle tree built once per shape (issue #11054): on every node shape and on
 * a large non-convex mesh, turned and scaled, `convexRayHit` answers, lands where Babylon's ray search does, and tests
 * only a few of the mesh's triangles per ray.
 */

import { type AbstractMesh, MeshBuilder, NullEngine, Ray, Scene, Vector3 } from "@babylonjs/core";
import { afterEach, assert, beforeEach, describe, it } from "vitest";

import { NodeShapes } from "../src/config/NodeStyle";
import { convexRayHit, treeWork } from "../src/meshes/convexHit";
import { NodeMesh } from "../src/meshes/NodeMesh";

/** Flat shapes that are not convex, met from their outline: every flat shape is answered, one way or the other. */
const FLAT_OUTLINES = ["star", "vee", "cross", "man", "woman", "ellipse", "diamond", "round-rectangle"];

/** Rays from around a node at the origin, aimed through it and past it, and two from inside. */
const FROM = [
    new Vector3(7, 0, 0),
    new Vector3(5, 3, 4),
    new Vector3(-2, 6, -1),
    new Vector3(0.3, -4, 5),
    new Vector3(0.05, 0.02, 0.01),
    new Vector3(-0.1, 0.1, 0),
];

describe("convexRayHit", () => {
    let scene: Scene;

    beforeEach(() => {
        scene = new Scene(new NullEngine());
    });

    afterEach(() => {
        scene.getEngine().dispose();
    });

    /**
     * A node mesh of a shape, turned and moved.
     * @param shape - The shape.
     * @returns The mesh.
     */
    function shaped(shape: string): AbstractMesh {
        const mesh = NodeMesh.createMeshWithoutCache(
            { styleId: shape, is2D: false, size: 1.5 },
            { shape: { type: shape } } as never,
            scene,
        );
        mesh.position.set(0.2, -0.1, 0.3);
        mesh.rotation.set(0.4, 1.1, -0.3);
        mesh.scaling.set(1, 1.3, 0.8);
        mesh.computeWorldMatrix(true);
        return mesh;
    }

    /**
     * Every ray from {@link FROM}, through the mesh's center and past it, answered as Babylon's search answers it.
     * @param mesh - The mesh.
     * @param name - What to call it in a failure.
     * @returns How many rays `convexRayHit` answered.
     */
    function matchesSearch(mesh: AbstractMesh, name: string): number {
        let answered = 0;
        for (const from of FROM) {
            for (const to of [mesh.position, new Vector3(-3, 1, 2)]) {
                const ray = new Ray(from.clone(), to.subtract(from));
                const planes = convexRayHit(mesh, ray);
                if (planes === undefined) {
                    continue;
                }
                answered++;
                const searched = ray.intersectsMeshes([mesh])[0]?.pickedPoint ?? null;
                if (planes === null || searched === null) {
                    assert.strictEqual(planes, searched, `${name} from ${from.toString()}`);
                } else {
                    assert.isBelow(Vector3.Distance(planes, searched), 1e-4, `${name} from ${from.toString()}`);
                }
            }
        }
        return answered;
    }

    it.each(NodeShapes.options)("%s: answered, where the ray search lands", (shape) => {
        assert.strictEqual(
            matchesSearch(shaped(shape), shape),
            FROM.length * 2,
            `${shape} is answered without a search`,
        );
    });

    it("a large non-convex user mesh is answered where the ray search lands, testing few of its triangles", () => {
        const mesh = MeshBuilder.CreateTorusKnot(
            "statue",
            { radius: 1, tube: 0.3, radialSegments: 256, tubularSegments: 64 },
            scene,
        );
        mesh.rotation.set(0.4, 1.1, -0.3);
        mesh.scaling.set(1, 1.3, 0.8);
        mesh.computeWorldMatrix(true);
        const triangles = (mesh.getIndices()?.length ?? 0) / 3;
        assert.isAbove(triangles, 30_000);

        const ray = new Ray(new Vector3(7, 0.5, 0), new Vector3(-7, -0.5, 0));
        convexRayHit(mesh, ray); // the tree is built once per shape
        const before = treeWork.triangles;
        const rays = matchesSearch(mesh, "torus knot");
        assert.strictEqual(rays, FROM.length * 2);
        // a search of every triangle tests them all; the tree tests a few hundred at most per ray
        assert.isBelow((treeWork.triangles - before) / rays, triangles / 50);
    });

    it.each(FLAT_OUTLINES)("%s: across the view, meets its outline where the ray search does", (shape) => {
        const mesh = NodeMesh.createMeshWithoutCache(
            { styleId: shape, is2D: true, size: 1.5 },
            { shape: { type: shape } } as never,
            scene,
        );
        mesh.computeWorldMatrix(true);
        for (let step = 0; step < 24; step++) {
            const angle = (step / 24) * 2 * Math.PI + 0.1;
            const from = new Vector3(5 * Math.cos(angle), 5 * Math.sin(angle), 0);
            const ray = new Ray(from, from.scale(-1));
            const outline = convexRayHit(mesh, ray);
            const searched = ray.intersectsMeshes([mesh])[0]?.pickedPoint ?? null;
            if (!(outline instanceof Vector3) || searched === null) {
                assert.fail(`${shape} at ${String(step)}: ${String(outline)}, ${String(searched)}`);
            }
            assert.isBelow(Vector3.Distance(outline, searched), 1e-4, `${shape} at ${String(step)}`);
        }
    });
});
