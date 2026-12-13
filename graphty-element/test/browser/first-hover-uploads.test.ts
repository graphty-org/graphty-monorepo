/**
 * @file The first hover over a node on the batched path uploads only that node's edges (issue #11925).
 *
 * A node whose hover draws a tooltip gets its `Node` built on the first hover, and the edge walk places that node's
 * edges again. Each placement marks a slot of its edge batch, and with ranged uploads off (the default, no time
 * window) one marked slot sent the whole batch: on a 100,000-node page with curved, arrowed edges that was every
 * curve piece of the graph, 140 ms of upload in the frame that drew the hover. Counted in whole-buffer uploads, never
 * timed.
 */
import "../../src/graphty-element";

import { afterEach, assert, it, vi } from "vitest";

import { operationQueueOf } from "../../src/Graph";
import { dataManagerInternals } from "../../src/managers/DataManager";
import { DirtyRuns } from "../../src/meshes/DirtyRuns";
import { hover } from "../helpers/real-input";

const cleanups: (() => void)[] = [];

afterEach(() => {
    vi.restoreAllMocks();
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/** A hub with a few edges, beside many pairs whose edges the hover has nothing to do with. */
const HUB_EDGES = 4;
const PAIRS = 120;

it("the first hover of a node with a tooltip uploads its own edges, not every edge", async () => {
    const element = document.createElement("graphty-element");
    element.style.display = "block";
    element.style.width = "400px";
    element.style.height = "300px";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    const { graph } = element;
    graph.setRenderPath("batched");

    const hub = { id: "hub", position: { x: 0, y: 0, z: 0 } };
    const spokes = Array.from({ length: HUB_EDGES }, (_, i) => ({
        id: `s${String(i)}`,
        position: { x: 2 * Math.cos(i), y: 2 * Math.sin(i), z: 0 },
    }));
    const pairs = Array.from({ length: PAIRS }, (_, i) => [
        { id: `a${String(i)}`, position: { x: 6 + (i % 12), y: Math.floor(i / 12) - 5, z: 0 } },
        { id: `b${String(i)}`, position: { x: 6.5 + (i % 12), y: Math.floor(i / 12) - 4.6, z: 0 } },
    ]).flat();
    await element.session.data.addNodes([hub, ...spokes, ...pairs]);
    await element.session.data.addEdges([
        ...spokes.map(({ id }) => ({ src: "hub", dst: id })),
        ...Array.from({ length: PAIRS }, (_, i) => ({ src: `a${String(i)}`, dst: `b${String(i)}` })),
    ]);
    await graph.setLayout("fixed", { dim: 3 });
    // Curved edges with arrowheads are drawn by their `Edge`s in edge line batches, a slot a curve piece.
    for (const spec of [
        { name: "curves", target: "edge", selector: { match: "everything" }, set: { "edge.curvature": true } },
        { name: "arrows", target: "edge", selector: { match: "everything" }, set: { "edge.arrowHead": "normal" } },
        { name: "tips", target: "node", selector: { match: "everything" }, set: { "node.tooltip": "a node" } },
    ]) {
        await element.session.styles.add(spec as never);
    }

    await operationQueueOf(graph).waitForCompletion();
    await element.waitForStableFrame();
    const manager = graph.getDataManager();
    const built = new Set(Array.from(dataManagerInternals.builtNodes(manager), (node) => String(node.id)));
    assert.isFalse(built.has("hub"), "the hub's row has no Node before the hover");

    // Each upload of a batch's dirty slots on the frames of the hover: its runs, or null for the whole buffer.
    const take = vi.spyOn(DirtyRuns.prototype, "take");

    const at = element.nodeScreenPosition("hub");
    assert.isDefined(at);
    take.mockClear();
    await hover(element, { x: at.x, y: at.y });
    await operationQueueOf(graph).waitForCompletion();
    await element.waitForStableFrame();
    const uploads = take.mock.results.map((result) => result.value as readonly number[] | null);
    assert.strictEqual(String(element.session.selection.hovered), "hub", "the hover reached the hub");
    assert.isTrue(dataManagerInternals.builtNode(manager, "hub") !== undefined, "its tooltip built its Node");

    // The hub's edges were placed again and uploaded as runs of their own slots; none went up as a whole buffer.
    assert.isAbove(uploads.length, 0, "the hover's frames uploaded the hub's edges");
    assert.strictEqual(uploads.filter((runs) => runs === null).length, 0, "no buffer was uploaded whole");
});
