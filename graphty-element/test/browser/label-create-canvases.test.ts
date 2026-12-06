/**
 * @file Building a label makes one canvas: the one its words are drawn on (issue #11462).
 *
 * Each label also made a canvas and a context only to measure its words, and another only to shrink its drawing
 * onto before the label atlas copied it and the canvas was emptied: three canvases and three new contexts a label,
 * about 11 ms of the frame that built the first labels when labels were turned on at 10,000 nodes. Both are now one
 * canvas shared by every label. Counted: canvases made while 200 node labels are built and drawn from the atlas.
 */

import { afterEach, assert, it } from "vitest";

import { Graph, operationQueueOf } from "../../src/Graph";
import { LabelAtlas } from "../../src/meshes/LabelAtlas";

const COUNT = 200;

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

it("builds each label with one canvas of its own", async () => {
    const container = document.createElement("div");
    container.style.width = "640px";
    container.style.height = "480px";
    document.body.appendChild(container);
    const graph = new Graph(container);
    cleanups.push(() => {
        graph.dispose();
        container.remove();
    });
    await graph.init();
    await graph.addNodes(
        Array.from({ length: COUNT }, (_, at) => ({
            id: `n${String(at)}`,
            position: { x: (at % 20) * 3, y: Math.floor(at / 20) * 3, z: 0 },
        })),
    );
    await graph.setLayout("fixed");
    await operationQueueOf(graph).waitForCompletion();
    await graph.waitForStableFrame();

    let canvases = 0;
    const createElement = document.createElement.bind(document);
    document.createElement = (tag: string, options?: ElementCreationOptions) => {
        if (tag.toLowerCase() === "canvas") {
            canvases++;
        }
        return createElement(tag, options);
    };
    cleanups.unshift(() => {
        document.createElement = createElement;
    });

    const { styles } = graph.getSession();
    await styles.add({
        name: "labels",
        target: "node",
        selector: { match: "everything" },
        set: { "node.label": "XRCC2 kinase", "node.labelStyle": { location: "top" } },
    });
    await styles.settled();
    await operationQueueOf(graph).waitForCompletion();
    await graph.waitForStableFrame();

    assert.strictEqual(LabelAtlas.countsOf(graph.scene).labels, COUNT, "every label is drawn from the atlas");
    // One drawing a label, and a few canvases the scene makes once (the shared ones, the atlas's).
    assert.isAtMost(canvases, COUNT + 4, `canvases made for ${String(COUNT)} labels`);
});
