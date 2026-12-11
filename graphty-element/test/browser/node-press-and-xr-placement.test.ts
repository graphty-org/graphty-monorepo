/**
 * A node's pointer handler between the cases the drag tests cover: a press that wobbles inside the
 * click tolerance, a node removed while the mouse holds it pressed, and the direct placement an XR
 * controller makes during a drag (`setPositionDirect`, the call `XRInputHandler` makes) and after
 * the drop. The mouse cases drive real input (test/helpers/real-input.ts).
 */
import { Vector3 } from "@babylonjs/core";
import { afterEach, assert, beforeEach, describe, test } from "vitest";

import { type Graph, operationQueueOf } from "../../src/Graph";
import { layoutEngineInternals } from "../../src/layout/LayoutEngine";
import type { Node } from "../../src/Node";
import { click, moveHeld, nodePoint, press, release } from "../helpers/real-input";
import { cleanupTestGraph, configureGraph, createTestGraph } from "../helpers/testSetup";

describe("a node's pointer handler", () => {
    let graph: Graph;
    const events: string[] = [];

    function nodeOf(id: string): Node {
        const node = graph.getNode(id);
        assert.exists(node, `node ${id}`);
        return node;
    }

    beforeEach(async () => {
        events.length = 0;
        graph = await createTestGraph();
        await configureGraph(graph, { viewMode: "2d", layout: "fixed", layoutOptions: { dim: 2 } });
        await graph.addNodes([
            { id: "a", position: { x: -4, y: 0, z: 0 } },
            { id: "b", position: { x: 4, y: 0, z: 0 } },
        ]);
        await operationQueueOf(graph).waitForCompletion();
        await graph.waitForStableFrame();
        for (const type of ["node-click", "node-drag-start", "node-drag-end"] as const) {
            graph.addListener(type, (event) => events.push(`${event.type} ${String(event.node.id)}`));
        }
    });

    afterEach(() => {
        cleanupTestGraph(graph);
    });

    test("a press that wobbles inside the click tolerance is a click, not a drag", async () => {
        const at = nodePoint(graph, "a");
        await press(graph.canvas, at);
        await moveHeld(graph.canvas, { x: at.x + 2, y: at.y + 1 });
        await release(graph.canvas, { x: at.x + 2, y: at.y + 1 });
        await graph.waitForStableFrame();

        assert.deepEqual(events, ["node-click a"]);
        assert.isFalse(nodeOf("a").isPinned(), "nothing was placed, so nothing was pinned");
    });

    test("a node removed while pressed is neither clicked nor dragged, and the next click lands", async () => {
        const at = nodePoint(graph, "a");
        const other = nodePoint(graph, "b");
        await press(graph.canvas, at);
        await graph.removeNodes(["a"]);
        await operationQueueOf(graph).waitForCompletion();
        await release(graph.canvas, at);
        await graph.waitForStableFrame();

        assert.deepEqual(events, [], "the removed node reported nothing");
        await click(graph.canvas, other);
        await graph.waitForStableFrame();
        assert.deepEqual(events, ["node-click b"]);
    });

    test("an XR placement during a drag moves the node and its layout row; one after the drop moves nothing", () => {
        const node = nodeOf("a");
        const handler = node.dragHandler;
        assert.exists(handler);
        const { layoutEngine } = graph.getLayoutManager();
        assert.exists(layoutEngine);

        handler.setPositionDirect(new Vector3(9, 9, 0));
        assert.deepEqual(node.mesh.position.asArray(), [-4, 0, 0], "no drag, no placement");

        handler.onDragStart(node.mesh.position.clone());
        handler.setPositionDirect(new Vector3(1, 2, 0));
        assert.deepEqual(node.mesh.position.asArray(), [1, 2, 0]);
        assert.deepInclude(layoutEngineInternals.positionOf(layoutEngine, node), { x: 1, y: 2 });
        handler.onDragEnd();

        handler.setPositionDirect(new Vector3(7, 7, 0));
        assert.deepEqual(node.mesh.position.asArray(), [1, 2, 0], "a late placement after the drop moves nothing");
        assert.deepEqual(events, ["node-drag-start a", "node-drag-end a"]);
    });
});
