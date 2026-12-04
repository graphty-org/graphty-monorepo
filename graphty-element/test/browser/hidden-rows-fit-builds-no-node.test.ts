/**
 * @file On the "batched" render path, a fit over the graph while a style hides its rows builds no `Node` for them.
 * A row its style hides is taken out of its batch, and the fit's measure read every row out of a batch as one not
 * painted yet, building a `Node` to measure it: hiding the Everything layer at 10,000 nodes turned all 10,000 rows
 * into `Node`s, and showing it again then repainted 10,000 objects (issue #10639).
 *
 * Counted, never timed: the `Node`s alive after the hide and a fit, and after showing the rows again.
 * A fit made before the frame that paints rows shown again, or new rows at hidden rows' numbers, still frames them,
 * and rows shown again are drawn by the batches for it rather than measured by a `Node` each.
 */
import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import { dataManagerInternals } from "../../src/managers/DataManager";
import { dispatcherOf } from "../../src/session/GraphSession";

const SIDE = 6;

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * Let every queued write and pass finish, and the frames that draw them come to rest.
 * @param element - The element.
 */
async function settle(element: Graphty): Promise<void> {
    await operationQueueOf(element.graph).waitForCompletion();
    await dispatcherOf(element.graph.getSession()).lane.settled();
    await element.session.styles.settled();
    await element.waitForStableFrame();
}

/**
 * A batched element with a fixed layout, attached and drawn once.
 * @returns The element.
 */
async function batchedElement(): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.renderPath = "batched";
    element.layout = "fixed";
    element.style.display = "block";
    element.style.width = "400px";
    element.style.height = "300px";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.waitForStableFrame();
    return element;
}

/**
 * A square grid of nodes, 3 apart.
 * @param x - Where the grid starts on x.
 * @returns The nodes.
 */
function grid(x: number): { id: string; position: { x: number; y: number; z: number } }[] {
    return Array.from({ length: SIDE * SIDE }, (_, at) => ({
        id: `n${String(x + at)}`,
        position: { x: x + (at % SIDE) * 3, y: Math.floor(at / SIDE) * 3, z: 0 },
    }));
}

/**
 * Add a layer that hides every node, and let it draw.
 * @param element - The element.
 * @returns The layer's id.
 */
async function hideAll(element: Graphty): Promise<string> {
    const hide = await element.session.styles.add({
        name: "hide all",
        target: "node",
        selector: { match: "everything" },
        set: { "node.visible": false },
    });
    await settle(element);
    return hide.id;
}

/**
 * Fit the camera to the graph at once and read where it went.
 * @param element - The element.
 * @returns The camera's position.
 */
async function fittedCamera(element: Graphty): Promise<number[]> {
    await element.applyCameraView("fitToGraph", { animate: false });
    const position = element.graph.getScene().activeCamera?.position;
    assert.isDefined(position);
    return [position.x, position.y, position.z];
}

/**
 * Assert a fit made before the frame that paints the rows frames them as a fit after it does.
 * @param element - The element, with rows not painted yet.
 */
async function fitBeforeFrameMatchesSettled(element: Graphty): Promise<void> {
    const early = await fittedCamera(element);
    await settle(element);
    const settled = await fittedCamera(element);
    for (const [axis, value] of settled.entries()) {
        assert.closeTo(early[axis], value, 0.01, "a fit before the rows are painted frames them");
    }
}

describe("a fit while a style hides the batched rows", () => {
    it("builds no Node for the hidden rows, and showing them keeps them rows", async () => {
        const element = await batchedElement();
        await element.session.data.addNodes(grid(0));
        await settle(element);
        const manager = element.graph.getDataManager();
        assert.strictEqual(dataManagerInternals.nodesLive(manager), 0, "every row is drawn by a batch");

        const hide = await hideAll(element);
        await element.applyCameraView("fitToGraph", { animate: false });
        await settle(element);
        assert.strictEqual(dataManagerInternals.nodesLive(manager), 0, "the fit built no Node for a hidden row");

        await element.session.styles.remove(hide);
        await settle(element);
        assert.strictEqual(dataManagerInternals.nodesLive(manager), 0, "shown again, every row is a batch's");
    });

    it("frames rows shown again when it fits before the frame that paints them, building no Node", async () => {
        const element = await batchedElement();
        await element.session.data.addNodes(grid(0));
        await settle(element);
        const hide = await hideAll(element);

        await element.session.styles.remove(hide);
        await element.session.styles.settled();
        await fitBeforeFrameMatchesSettled(element);
        // drawn by the batches for the fit, as their frame draws them, not measured by a `Node` each
        assert.strictEqual(dataManagerInternals.nodesLive(element.graph.getDataManager()), 0, "every row is a batch's");
    });

    it("frames new rows at hidden rows' numbers when it fits before the frame that paints them", async () => {
        const element = await batchedElement();
        await element.session.data.addNodes(grid(0));
        await settle(element);
        const hide = await hideAll(element);
        await element.session.data.clear();
        await settle(element);
        await element.session.styles.remove(hide);
        await settle(element);

        await element.session.data.addNodes(grid(1000));
        await fitBeforeFrameMatchesSettled(element);
    });
});
