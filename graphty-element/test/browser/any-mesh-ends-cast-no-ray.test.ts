/**
 * An edge between two nodes of a shape that is neither convex nor flat -- a torus knot, standing in for a user's own
 * car or statue -- ends where a ray from the other node first meets the shape, found through a triangle tree built
 * once per shape rather than Babylon's search of every triangle (issue #11054).
 */
import { Ray } from "@babylonjs/core/Culling/ray.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { afterEach, assert, describe, it, vi } from "vitest";

import { Graph, operationQueueOf } from "../../src/Graph";
import { renderPathDefault } from "../../src/meshes/NodeBatch";
import { asData, edgeBetween, styleEveryEdge, styleEveryNode } from "../helpers/testSetup";

let container: HTMLElement | undefined;
let graph: Graph | undefined;
const startingPath = renderPathDefault.value;

afterEach(() => {
    vi.restoreAllMocks();
    graph?.dispose();
    container?.remove();
    renderPathDefault.value = startingPath;
    graph = undefined;
    container = undefined;
});

describe("an edge between two torus knots", () => {
    it.each(["objects", "batched"] as const)(
        "ends on each knot's surface, with no triangle search (%s)",
        async (path) => {
            container = document.createElement("div");
            container.style.width = "800px";
            container.style.height = "600px";
            document.body.append(container);
            renderPathDefault.value = path;
            graph = new Graph(container);
            await graph.init();
            await graph.setLayout("fixed", { dim: 3 });
            await graph.addNode(asData({ id: "A", position: { x: 0, y: 0, z: 0 } }));
            await graph.addNode(asData({ id: "B", position: { x: 4, y: 1, z: 0.5 } }));
            await graph.addEdge(asData({ id: "A:B", source: "A", target: "B" }), {
                source: "source",
                target: "target",
            });
            await styleEveryNode(graph, { "node.shape": "torus-knot" });
            await styleEveryEdge(graph, { "edge.arrowHead": "none" });
            await operationQueueOf(graph).waitForCompletion();
            await graph.waitForStableFrame();

            const edge = edgeBetween(graph, "A", "B");
            const [a, b] = [graph.getNode("A"), graph.getNode("B")];
            assert(edge && a && b, "the edge and its nodes are drawn");
            const search = vi.spyOn(Ray.prototype, "intersectsMeshes");
            const triangle = vi.spyOn(Ray.prototype, "intersectsTriangle");
            const { srcPoint, dstPoint } = edge.getInterceptPoints();
            assert.strictEqual(search.mock.calls.length + triangle.mock.calls.length, 0, "no triangle search");
            assert(srcPoint && dstPoint, "both ends are found");
            vi.restoreAllMocks();

            // where Babylon's search of every triangle meets each knot, coming from the other node's center
            const searched = (from: Vector3, to: Vector3, mesh: typeof a.mesh): Vector3 | null => {
                const instance = a.drawnInBatch ? (a.drawnSourceMesh.clone("probe", null) ?? mesh) : mesh;
                if (a.drawnInBatch) {
                    instance.position.copyFrom(to);
                    instance.computeWorldMatrix(true);
                }
                const hit = new Ray(from, to.subtract(from)).intersectsMeshes([instance])[0]?.pickedPoint ?? null;
                if (instance !== mesh) {
                    instance.dispose();
                }
                return hit;
            };
            const [atA, atB] = [new Vector3(0, 0, 0), new Vector3(4, 1, 0.5)];
            const wantSrc = searched(atB, atA, a.mesh);
            const wantDst = searched(atA, atB, b.mesh);
            assert(wantSrc && wantDst, "the search meets both knots");
            assert.isBelow(
                Vector3.Distance(srcPoint, wantSrc),
                1e-3,
                "the edge leaves A where the ray meets its surface",
            );
            assert.isBelow(
                Vector3.Distance(dstPoint, wantDst),
                1e-3,
                "the edge meets B where the ray meets its surface",
            );
            assert.isAbove(Vector3.Distance(srcPoint, atA), 0.05, "not at A's center");
        },
    );
});
