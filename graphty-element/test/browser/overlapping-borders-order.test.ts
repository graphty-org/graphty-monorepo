/**
 * @file Two overlapping nodes with translucent borders of different looks blend the same however the looks were
 * made (issue #10740).
 *
 * Every border look is one source mesh drawn with instances, parked away from the graph, so two looks of one shape
 * tied on distance in the blended pass and fell to the order their sources were made: removing one node's style
 * layer and adding it back drew the overlap the other way round.
 */

import { afterEach, assert, beforeEach, describe, it } from "vitest";

import type { LayerSpec } from "../../src/catalog/types";
import { Graph, operationQueueOf } from "../../src/Graph";
import { readFrame } from "../helpers/paint-assertions";

describe("overlapping translucent borders", () => {
    let container: HTMLElement;
    let graph: Graph;

    beforeEach(async () => {
        container = document.createElement("div");
        container.style.width = "400px";
        container.style.height = "300px";
        document.body.appendChild(container);
        graph = new Graph(container);
        await graph.init();
        await graph.setViewMode("2d");
        await graph.addNodes([
            { id: "a", position: { x: -0.4, y: 0, z: 0 } },
            { id: "b", position: { x: 0.4, y: 0, z: 0 } },
        ]);
        await graph.setLayout("fixed");
        await operationQueueOf(graph).waitForCompletion();
        graph.zoomToFit();
    });

    afterEach(() => {
        graph.dispose();
        container.remove();
    });

    /**
     * A layer giving one node a wide translucent border.
     * @param id - The node.
     * @param color - The border's color.
     * @returns The layer.
     */
    function border(id: string, color: string): LayerSpec {
        return {
            name: `border ${id}`,
            target: "node",
            selector: { match: "ids", nodes: [id] },
            set: { "node.borderColor": color, "node.borderWidth": 0.4, "node.borderOpacity": 0.5 },
        };
    }

    it("blend the same after one node's look is made again", async () => {
        const { styles } = graph.getSession();
        const a = await styles.add(border("a", "#ff0000"));
        await styles.add(border("b", "#0000ff"));
        const before = await readFrame(graph);

        await styles.remove(a.id);
        await readFrame(graph);
        await styles.add(border("a", "#ff0000"));
        const after = await readFrame(graph);

        let differ = 0;
        for (let i = 0; i < before.pixels.length; i += 4) {
            if (
                before.pixels[i] !== after.pixels[i] ||
                before.pixels[i + 1] !== after.pixels[i + 1] ||
                before.pixels[i + 2] !== after.pixels[i + 2]
            ) {
                differ++;
            }
        }
        assert.strictEqual(differ, 0, "pixels that differ once a's look is made again");
    });
});
