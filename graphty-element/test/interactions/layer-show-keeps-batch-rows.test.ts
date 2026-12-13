/**
 * @file Hiding and showing the Everything layer on the batched render path, after a few rows were
 * given a `Node` by a click, a hover and a label, gives no other row a `Node` (issue #10774).
 *
 * The rows the batches draw are stored with no `Node`. A click, a hover or a label builds one for
 * its row. Showing the layer again repaints the nodes over several frames and the edges beside
 * them: an edge painted before its end must read the end as its new paint shows it, not as still
 * hidden, or it is built an `Edge`, which builds a `Node` for each end. The rows the batches can
 * draw stay batch rows, so the number of `Node`s alive is the same after every cycle.
 *
 * With arrowheads, an edge at a row its style hides is no row line (a head stands at a drawn round end): it is drawn by
 * an `Edge` measured by its rows, which builds no `Node` for its ends either.
 *
 * The cycles run with the least work a frame, so the repaint is split across frames on any machine.
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import { setMinimumWorkPerFrame } from "../../src/managers/minimumWork";
import { click, hover, type Point } from "../helpers/real-input";

const WIDTH = 400;
const HEIGHT = 300;
const SIDE = 10;
const COUNT = SIDE * SIDE;
const CYCLES = 4;

const cleanups: (() => void)[] = [];

afterEach(() => {
    setMinimumWorkPerFrame(false);
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * The element on the batched path with the starting rows on (an editable base, so a row out of
 * every shown layer is hidden by its paint) and a 10 by 10 grid of nodes, each
 * joined to the next, in 2D.
 * @param heads - Whether the edges end in an arrowhead.
 * @returns The element.
 */
async function mounted(heads = false): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.renderPath = "batched";
    element.style.display = "block";
    element.style.width = `${String(WIDTH)}px`;
    element.style.height = `${String(HEIGHT)}px`;
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await operationQueueOf(element.graph).waitForCompletion();
    await element.session.config.set({ startingRows: true, editableBase: true });
    await element.session.data.addNodes(
        Array.from({ length: COUNT }, (_, id) => ({
            id,
            position: { x: (id % SIDE) * 2 - SIDE, y: Math.floor(id / SIDE) * 2 - SIDE, z: 0 },
        })),
    );
    await element.session.data.addEdges(Array.from({ length: COUNT - 1 }, (_, id) => ({ src: id, dst: id + 1 })));
    if (heads) {
        await element.session.styles.add({
            name: "heads",
            target: "edge",
            selector: { match: "everything" },
            set: { "edge.arrowHead": "normal" },
        });
    }
    await element.graph.setLayout("fixed", { dim: 2 });
    await element.setViewMode("2d");
    await settled(element);
    return element;
}

/**
 * Wait for the queue, the styles and a stable frame.
 * @param element - The element.
 */
async function settled(element: Graphty): Promise<void> {
    await operationQueueOf(element.graph).waitForCompletion();
    await element.session.styles.settled();
    await element.waitForStableFrame();
}

/**
 * Where a node is drawn.
 * @param element - The element.
 * @param id - The node.
 * @returns Its center in CSS pixels from the element's top-left corner.
 */
function at(element: Graphty, id: number): Point {
    const position = element.nodeScreenPosition(id);
    assert.isDefined(position, `node ${String(id)} has a screen position`);
    return { x: position.x, y: position.y };
}

/**
 * How many rows have a `Node`.
 * @param element - The element.
 * @returns The count.
 */
function nodesAlive(element: Graphty): number {
    return element.graph.getDataManager().nodesByIndex.filter((node) => node !== undefined).length;
}

/**
 * The id of the Everything layer that paints nodes.
 * @param element - The element.
 * @returns Its row id.
 */
function everything(element: Graphty): string {
    const layer = element.session.styles.list().find((each) => each.name === "Everything" && each.target === "node");
    assert.isDefined(layer, "the starting rows include Everything");
    return layer?.id ?? "";
}

describe("hiding and showing a layer on the batched path", () => {
    it("builds no Node for a row the batches can draw, cycle after cycle", async () => {
        const element = await mounted();
        assert.equal(element.rowCounts.batchedNodes, COUNT, "a batch draws every node");

        // a label, a click and a hover each build a `Node` for their row
        await element.session.styles.add({
            name: "One label",
            target: "node",
            selector: { match: "ids", nodes: [55] },
            set: { "node.label": "fifty-five" },
        });
        await settled(element);
        await click(element, at(element, 12));
        await settled(element);
        await hover(element, at(element, 33));
        await settled(element);
        const before = nodesAlive(element);
        const { objectEdges } = element.rowCounts;
        assert.isAbove(before, 0, "a few rows have a Node");
        assert.isBelow(before, COUNT, "not every row has one");

        setMinimumWorkPerFrame(true);
        const id = everything(element);
        const alive: number[] = [];
        for (let cycle = 0; cycle < CYCLES; cycle++) {
            await element.session.styles.hideRow(id, true);
            await settled(element);
            await element.session.styles.hideRow(id, false);
            await settled(element);
            alive.push(nodesAlive(element));
        }

        assert.deepEqual(alive, Array<number>(CYCLES).fill(before), "the Nodes alive after each show");
        assert.equal(element.rowCounts.objectEdges, objectEdges, "no edge row was turned into an Edge");
        assert.equal(element.rowCounts.batchedNodes + element.rowCounts.objectNodes, COUNT, "every node is drawn");
    });

    it("builds no Node when the edges end in arrowheads", async () => {
        const element = await mounted(true);
        assert.equal(element.rowCounts.batchedNodes, COUNT, "a batch draws every node");
        const before = nodesAlive(element);

        setMinimumWorkPerFrame(true);
        const id = everything(element);
        const hidden: number[] = [];
        const shown: number[] = [];
        for (let cycle = 0; cycle < CYCLES; cycle++) {
            await element.session.styles.hideRow(id, true);
            await settled(element);
            hidden.push(nodesAlive(element));
            await element.session.styles.hideRow(id, false);
            await settled(element);
            shown.push(nodesAlive(element));
        }

        assert.deepEqual(hidden, Array<number>(CYCLES).fill(before), "the Nodes alive after each hide");
        assert.deepEqual(shown, Array<number>(CYCLES).fill(before), "the Nodes alive after each show");
        assert.equal(element.rowCounts.batchedNodes + element.rowCounts.objectNodes, COUNT, "every node is drawn");
    });
});
