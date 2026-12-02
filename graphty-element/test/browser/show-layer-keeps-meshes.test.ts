/**
 * @file Hiding and showing a layer on the "objects" path rebuilds no mesh (issue #10748).
 *
 * A node or edge no shown layer paints is hidden (`visible` false), and hiding only disables what it
 * draws. Comparing `visible` with the rest of the style made the hide and the show each dispose every
 * node's and edge's mesh and build the same one again, and each hidden edge was handed a paint of its
 * own, so the show compared every edge's whole style: about 0.9 s at 50,000 nodes. Counted, not timed.
 */

import "../../src/graphty-element";

import { afterAll, afterEach, assert, beforeAll, describe, it, vi } from "vitest";

import { Edge } from "../../src/Edge";
import { operationQueueOf } from "../../src/Graph";
import { setMinimumWorkPerFrame } from "../../src/managers/minimumWork";
import { NodeMesh } from "../../src/meshes/NodeMesh";
import { Node } from "../../src/Node";

const SIDE = 30;
const NODES = Array.from({ length: SIDE * SIDE }, (_unused, index) => ({
    id: `n${String(index)}`,
    position: { x: (index % SIDE) * 2 - SIDE, y: Math.floor(index / SIDE) * 2 - SIDE, z: 0 },
}));
const EDGES = NODES.flatMap((_node, index) => [
    ...(index % SIDE < SIDE - 1 ? [{ source: `n${String(index)}`, target: `n${String(index + 1)}` }] : []),
    ...(index + SIDE < NODES.length ? [{ source: `n${String(index)}`, target: `n${String(index + SIDE)}` }] : []),
]);

beforeAll(() => {
    setMinimumWorkPerFrame(false);
});

afterAll(() => {
    setMinimumWorkPerFrame(false);
});

afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe("hiding and showing a layer", () => {
    it("keeps every node's and edge's mesh and paints each element at most once", async () => {
        const element = document.createElement("graphty-element");
        element.renderPath = "objects";
        element.style.display = "block";
        element.style.width = "400px";
        element.style.height = "400px";
        document.body.append(element);
        await element.updateComplete;
        const { session } = element;
        await session.config.set({ startingRows: true, editableBase: true });
        await session.data.addNodes(NODES);
        await session.data.addEdges(EDGES);
        await element.graph.setLayout("fixed", { dim: 2 });
        await operationQueueOf(element.graph).waitForCompletion();
        await element.waitForStableFrame();

        const dm = element.graph.getDataManager();
        const nodes = [...dm.nodes.values()];
        const edges = [...dm.edges.values()];
        assert.lengthOf(nodes, NODES.length);
        assert.lengthOf(edges, EDGES.length);
        const nodeMeshes = nodes.map((node) => node.drawnAnchor);
        const edgeMeshes = edges.map((edge) => edge.mesh);
        const row = session.styles.tree().find((r) => r.name === "Everything");
        assert.isDefined(row);

        const built = vi.spyOn(NodeMesh, "create");
        const lines = vi.spyOn(Edge.prototype as unknown as { createLine: () => void }, "createLine");
        const caps = vi.spyOn(Edge.prototype as unknown as { createEndCap: () => void }, "createEndCap");
        const nodePaints = vi.spyOn(Node.prototype, "applySessionPaint");
        const edgePaints = vi.spyOn(Edge.prototype, "applySessionPaint");
        const toggle = async (hidden: boolean): Promise<void> => {
            built.mockClear();
            lines.mockClear();
            caps.mockClear();
            nodePaints.mockClear();
            edgePaints.mockClear();
            await session.styles.hideRow(row.id, hidden);
            await session.styles.settled();
            await element.waitForStableFrame();
            const what = hidden ? "hide" : "show";
            // Elements painted alike share one paint, so each is compared with what it drew by reference, not deeply.
            assert.isAtMost(
                new Set(edgePaints.mock.calls.map(([paint]) => paint)).size,
                2,
                `${what}: distinct edge paints`,
            );
            assert.strictEqual(built.mock.calls.length, 0, `${what}: node meshes built`);
            assert.strictEqual(lines.mock.calls.length, 0, `${what}: edge lines built`);
            assert.strictEqual(caps.mock.calls.length, 0, `${what}: edge caps built`);
            assert.isAtMost(nodePaints.mock.calls.length, NODES.length, `${what}: node paints`);
            assert.isAtMost(edgePaints.mock.calls.length, EDGES.length, `${what}: edge paints`);
        };

        await toggle(true);
        assert.isTrue(
            nodes.every((node) => node.getRenderState() === "hidden" && !node.drawnAnchor.isEnabled()),
            "every node is hidden",
        );
        assert.isTrue(
            edges.every((edge) => !edge.isRenderVisible()),
            "every edge is hidden",
        );

        await toggle(false);
        assert.isTrue(
            nodes.every(
                (node, at) =>
                    node.getRenderState() === "visible" &&
                    node.drawnAnchor.isEnabled() &&
                    node.drawnAnchor === nodeMeshes[at],
            ),
            "every node is drawn again, with the mesh it had",
        );
        assert.isTrue(
            edges.every((edge, at) => edge.isRenderVisible() && edge.mesh === edgeMeshes[at]),
            "every edge is drawn again, with the mesh it had",
        );
    });
});
