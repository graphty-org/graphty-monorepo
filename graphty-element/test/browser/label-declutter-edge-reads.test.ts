/**
 * @file The label pass that keeps labels off nodes and edges reads the edges a batch draws with no `Edge` by their
 * ends, with no edge row object or id string made per edge (issue #11695: at 50,000 batched nodes, making them was
 * about a third of the pass on the first frame that drew a label). Counted, not timed: the edge rows made while labels
 * are turned on, the edges the pass read by their ends, and the slots it looked up by node id.
 */

import { afterEach, assert, describe, it } from "vitest";

import { Graph } from "../../src/Graph";
import { dataManagerInternals } from "../../src/managers/DataManager";
import type { GraphSceneMetadata } from "../../src/types/sceneMetadata";

const COUNT = 2500;

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

describe("turning labels on at batched nodes with labels kept off nodes and edges", () => {
    it("reads each unbuilt edge by its ends and makes no edge row", async () => {
        const side = Math.ceil(Math.sqrt(COUNT));
        const container = document.createElement("div");
        container.style.width = "480px";
        container.style.height = "320px";
        document.body.appendChild(container);
        const graph = new Graph(container);
        cleanups.push(() => {
            graph.dispose();
            container.remove();
        });
        await graph.init();
        graph.setRenderPath("batched");
        graph.setLayoutBehavior({ labels: { avoidNodesAndEdges: true } });
        await graph.addNodes(
            Array.from({ length: COUNT }, (_unused, index) => ({
                id: `n${String(index)}`,
                position: { x: (index % side) * 2, y: Math.floor(index / side) * 2, z: 0 },
            })),
        );
        await graph.addEdges(
            Array.from({ length: COUNT - 1 }, (_unused, index) => ({
                src: `n${String(index)}`,
                dst: `n${String(index + 1)}`,
            })),
        );
        await graph.setLayout("fixed", { dim: 3 });
        await graph.waitForStableFrame();
        await graph.zoomToNodes([`n${String(Math.floor(COUNT / 2 + side / 2))}`]);
        await graph.waitForStableFrame();

        const rowsOf = dataManagerInternals.unbuiltEdgeRows;
        const endsOf = dataManagerInternals.forEachUnbuiltEdgeEnds;
        let rowsMade = 0;
        let endsRead = 0;
        dataManagerInternals.unbuiltEdgeRows = (manager, keep) => {
            const rows = rowsOf(manager, keep);
            rowsMade += rows.length;
            return rows;
        };
        dataManagerInternals.forEachUnbuiltEdgeEnds = (manager, visit) => {
            endsOf(manager, (row, source, target) => {
                endsRead++;
                visit(row, source, target);
            });
        };
        cleanups.unshift(() => {
            dataManagerInternals.unbuiltEdgeRows = rowsOf;
            dataManagerInternals.forEachUnbuiltEdgeEnds = endsOf;
        });

        await graph.getSession().styles.add({
            name: "labels",
            target: "node",
            selector: { match: "everything" },
            set: { "node.label": "label" },
        });
        await graph.waitForPainted();
        await graph.waitForStableFrame();

        assert.strictEqual(rowsMade, 0, "edge rows made while labels were turned on");
        assert.isAtLeast(endsRead, COUNT - 1, "unbuilt edges the label pass read by their ends");

        // Each end is found by its node row, not looked up by its id (issue #11695: two lookups by id string for each
        // of 100,000 edges were most of the edge part of a pass at 50,000 nodes).
        const declutter = (graph.scene.metadata as GraphSceneMetadata | null)?.labelDeclutter;
        assert.isDefined(declutter);
        assert.strictEqual(declutter?.slotLookups, 0, "slots the last pass looked up by node id");
    });
});
