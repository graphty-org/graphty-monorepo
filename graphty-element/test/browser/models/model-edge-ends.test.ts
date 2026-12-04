/**
 * An edge between two nodes drawn as a user's model of two materials (a body and an arm sticking out of it, as a
 * car's body and its wheels are two) ends where a ray from the other node first meets ANY part of the model, found
 * with no search of the model's triangles (issue #11054). The model is drawn as one instance per material group, so a
 * trim that read the first group alone ran the line through every other part, or to the node's center.
 */
import { Ray } from "@babylonjs/core/Culling/ray.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { VertexBuffer } from "@babylonjs/core/Meshes/buffer.js";
import { afterEach, assert, describe, it, vi } from "vitest";

import { operationQueueOf } from "../../../src/Graph";
import { NodeMesh } from "../../../src/meshes/NodeMesh";
import { glb } from "../../fixtures/models/fixtures";
import { asData, edgeBetween, styleEveryEdge } from "../../helpers/testSetup";
import { cleanups, drawModel, mount } from "./helpers";

afterEach(() => {
    vi.restoreAllMocks();
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * A box's 8 corners and 12 triangles.
 * @param min - Its least corner.
 * @param max - Its greatest corner.
 * @returns Positions and indices.
 */
function box(min: readonly number[], max: readonly number[]): { positions: number[]; indices: number[] } {
    const positions: number[] = [];
    for (let i = 0; i < 8; i++) {
        positions.push(i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]);
    }
    // two triangles per face: -x, +x, -y, +y, -z, +z
    const faces = [
        [0, 2, 6, 4],
        [1, 5, 7, 3],
        [0, 4, 5, 1],
        [2, 3, 7, 6],
        [0, 1, 3, 2],
        [4, 6, 7, 5],
    ];
    const indices = faces.flatMap(([a, b, c, d]) => [a, b, c, a, c, d]);
    return { positions, indices };
}

/**
 * A GLB of two boxes, each its own primitive with its own material: a body, and an arm out of its +x face.
 * @returns The GLB.
 */
function bodyAndArmGlb(): Uint8Array {
    const parts = [box([-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]), box([0.5, -0.2, -0.2], [1.5, 0.2, 0.2])];
    const chunks: Uint8Array[] = [];
    const accessors: object[] = [];
    const bufferViews: object[] = [];
    let offset = 0;
    const add = (bytes: Uint8Array, target: number): number => {
        bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length, target });
        chunks.push(bytes);
        offset += bytes.length;
        return bufferViews.length - 1;
    };
    const primitives = parts.map(({ positions, indices }, material) => {
        const xs = [0, 1, 2].map((axis) => positions.filter((_, i) => i % 3 === axis));
        accessors.push({
            bufferView: add(new Uint8Array(new Float32Array(positions).buffer), 34962),
            componentType: 5126,
            count: positions.length / 3,
            type: "VEC3",
            min: xs.map((v) => Math.min(...v)),
            max: xs.map((v) => Math.max(...v)),
        });
        accessors.push({
            bufferView: add(new Uint8Array(new Uint32Array(indices).buffer), 34963),
            componentType: 5125,
            count: indices.length,
            type: "SCALAR",
        });
        return { attributes: { POSITION: accessors.length - 2 }, indices: accessors.length - 1, material };
    });
    const bin = new Uint8Array(offset);
    let at = 0;
    for (const chunk of chunks) {
        bin.set(chunk, at);
        at += chunk.length;
    }
    return glb(
        {
            asset: { version: "2.0", generator: "graphty fixtures" },
            scene: 0,
            scenes: [{ nodes: [0] }],
            nodes: [{ mesh: 0 }],
            meshes: [{ primitives }],
            materials: [
                { name: "body", pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] } },
                { name: "arm", pbrMetallicRoughness: { baseColorFactor: [0, 0, 1, 1] } },
            ],
            accessors,
            bufferViews,
            buffers: [{ byteLength: bin.length }],
        },
        bin,
    );
}

describe("an edge between two nodes drawn as a model of two materials", () => {
    it("ends on whichever part the line meets first, with no triangle search", async () => {
        const element = await mount();
        const { graph } = element;
        await drawModel(element, new Map([["body-and-arm.glb", bodyAndArmGlb()]]), [
            { id: "A", x: 0 },
            { id: "B", x: 8 },
        ]);
        await graph.addEdge(asData({ id: "A:B", source: "A", target: "B" }), {
            source: "source",
            target: "target",
        });
        await styleEveryEdge(graph, { "edge.arrowHead": "none" });
        await operationQueueOf(graph).waitForCompletion();
        await graph.waitForStableFrame();

        const edge = edgeBetween(graph, "A", "B");
        const [a, b] = [graph.getNode("A"), graph.getNode("B")];
        assert(edge && a && b, "the edge and its nodes are drawn");
        const [partsA, partsB] = [NodeMesh.modelParts(a.mesh), NodeMesh.modelParts(b.mesh)];
        assert(partsA && partsB, "both nodes are drawn as the model");
        assert.strictEqual(partsA.length, 2, "one drawn part per material");

        const search = vi.spyOn(Ray.prototype, "intersectsMeshes");
        const triangle = vi.spyOn(Ray.prototype, "intersectsTriangle");
        const { srcPoint, dstPoint } = edge.getInterceptPoints();
        assert.strictEqual(search.mock.calls.length + triangle.mock.calls.length, 0, "no triangle search");
        assert(srcPoint && dstPoint, "both ends are found");
        vi.restoreAllMocks();

        // where a ray from the other node's center first meets any triangle of any part, each part's triangles
        // carried into the world by its own world matrix
        const searched = (from: Vector3, parts: AbstractMesh[]): Vector3 => {
            const direction = parts[0].getAbsolutePosition().subtract(from).normalize();
            const ray = new Ray(from, direction);
            let nearest = Infinity;
            for (const part of parts) {
                const world = part.computeWorldMatrix(true);
                const positions = part.getVerticesData(VertexBuffer.PositionKind) ?? [];
                const corner = (v: number): Vector3 =>
                    Vector3.TransformCoordinates(Vector3.FromArray(positions, 3 * v), world);
                const indices = part.getIndices() ?? [];
                for (let at = 0; at + 2 < indices.length; at += 3) {
                    const hit = ray.intersectsTriangle(
                        corner(indices[at]),
                        corner(indices[at + 1]),
                        corner(indices[at + 2]),
                    );
                    nearest = Math.min(nearest, hit?.distance ?? Infinity);
                }
            }
            assert.isBelow(nearest, Infinity, "the search meets the model");
            return from.add(direction.scale(nearest));
        };
        const [atA, atB] = [a.mesh.getAbsolutePosition().clone(), b.mesh.getAbsolutePosition().clone()];
        const wantSrc = searched(atB, partsA);
        const wantDst = searched(atA, partsB);

        assert.isBelow(Vector3.Distance(srcPoint, wantSrc), 1e-3, "the edge leaves A where it meets A's arm");
        assert.isBelow(Vector3.Distance(dstPoint, wantDst), 1e-3, "the edge meets B where it meets B's body");
        // The model is centered on its box: the body fills its -x third, the arm its +x two thirds. Read from one part
        // alone, A's end would be at the body's +x face (a third of the way out) or B's at the arm's -x face.
        const [leaveA, meetB] = [Vector3.Distance(srcPoint, atA), Vector3.Distance(dstPoint, atB)];
        const half = a.mesh.getBoundingInfo().boundingBox.extendSizeWorld.x;
        assert.closeTo(leaveA, half, 1e-3, "A's end is at the tip of its arm");
        assert.closeTo(meetB, half, 1e-3, "B's end is at the back of its body");
    });
});
