/**
 * @file An edge between nodes sized in screen space ends on its nodes' surfaces after a restyle that changes them.
 *
 * THE DEFECT (issue #10692). A restyle that rebuilds a node lays its edges again within the frame, while the node is
 * still drawn at scale 1; the screen-size pass then scales the node back to its on-screen size later in the same
 * frame. The re-cut that follows a node's scale compared the new scale with the scale it had last cut the edge at,
 * found them equal (the node went 1.34 -> 1 -> 1.34 within the frame) and left the edge cut at scale 1: its ends sat
 * inside the nodes, a curved edge's label hung on the wrong middle, and the next thing that laid the edge again (a
 * select and deselect) moved both.
 *
 * WHAT IS MEASURED. Two round nodes under `node.sizeSpace: "screen"` joined by a curved edge with a center label.
 * After the nodes are restyled to another shape and back, the line's first point must lie on the source node's drawn
 * radius, and the label must sit on the drawn curve's middle, unchanged by selecting and deselecting the edge.
 */
import { afterEach, assert, beforeEach, describe, it } from "vitest";

import type { Edge } from "../../src/Edge";
import { Graph, operationQueueOf } from "../../src/Graph";

/** How far, in world units, a measured point may be from where the model puts it. */
const EPS = 1e-3;

describe("an edge between screen-sized nodes after a restyle", () => {
    let container: HTMLElement;
    let graph: Graph;

    beforeEach(async () => {
        container = document.createElement("div");
        container.style.width = "480px";
        container.style.height = "360px";
        document.body.appendChild(container);
        graph = new Graph(container);
        await graph.init();
        await graph.addNodes([
            { id: "a", position: { x: 0, y: 0, z: 0 } },
            { id: "b", position: { x: -3.8, y: 1.2, z: -3 } },
        ]);
        await graph.addEdges([{ src: "a", dst: "b" }]);
        await graph.setLayout("fixed", { dim: 3 });
        graph.setLayoutBehavior({ node: { sizeSpace: "screen" } });
    });

    afterEach(() => {
        graph.dispose();
        container.remove();
    });

    /** Wait for the queued work and a still frame. */
    async function settle(): Promise<void> {
        await operationQueueOf(graph).waitForCompletion();
        await graph.waitForStableFrame();
    }

    /**
     * Where the line starts, how far that is from the source node's center, and the source node's drawn radius.
     * @param edge - The edge.
     * @returns The measurement.
     */
    function sourceEnd(edge: Edge): { reach: number; radius: number } {
        const curve = edge.drawnCurve;
        assert.isNotNull(curve);
        const first = (curve ?? [])[0];
        const centre = edge.srcNode.drawnPosition;
        return { reach: first.subtract(centre).length(), radius: edge.srcNode.drawnHalfExtents.x };
    }

    it("cuts the line at the nodes' drawn surfaces and keeps the label on the curve's middle", async () => {
        const session = graph.getSession();
        await session.styles.add({
            name: "curve",
            target: "edge",
            selector: { match: "everything" },
            set: { "edge.curvature": true, "edge.label": "e", "edge.labelLocation": "center" },
        });
        const node = await session.styles.add({
            name: "nodes",
            selector: { match: "everything" },
            set: { "node.shape": "sphere" },
        });
        await settle();
        const [edge] = graph.getDataManager().edges.values();
        const first = sourceEnd(edge);
        assert.closeTo(first.reach, first.radius, EPS, "the first draw cuts the line at the source's surface");

        // another shape and back: each restyle rebuilds the nodes and lays the edge again within the frame
        await session.styles.update(node.id, { set: { "node.shape": "box" } });
        await settle();
        await session.styles.update(node.id, { set: { "node.shape": "sphere" } });
        await settle();

        const after = sourceEnd(edge);
        assert.closeTo(after.radius, first.radius, EPS, "the node is drawn at its screen size again");
        assert.closeTo(after.reach, after.radius, EPS, "the restyled line is cut at the source's drawn surface");
        const label = edge.label?.labelMesh?.position.clone();
        assert.isDefined(label);

        // laying the edge again for any reason draws the same picture
        await session.selection.apply({ edges: [`${String(edge.srcId)}:${String(edge.dstId)}`] });
        await settle();
        session.selection.clear();
        await settle();
        const relaid = edge.label?.labelMesh?.position;
        assert.isDefined(relaid);
        assert.isBelow(relaid?.subtract(label ?? relaid).length() ?? Infinity, EPS, "the label did not move");
    });
});
