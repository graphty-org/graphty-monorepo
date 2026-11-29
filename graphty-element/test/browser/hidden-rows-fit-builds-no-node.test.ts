/**
 * @file On the "batched" render path, a fit over the graph while a style hides its rows builds no `Node` for them.
 * A row its style hides is taken out of its batch, and the fit's measure read every row out of a batch as one not
 * painted yet, building a `Node` to measure it: hiding the Everything layer at 10,000 nodes turned all 10,000 rows
 * into `Node`s, and showing it again then repainted 10,000 objects (issue #10639).
 *
 * Counted, never timed: the `Node`s alive after the hide and a fit, and after showing the rows again.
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

describe("a fit while a style hides the batched rows", () => {
    it("builds no Node for the hidden rows, and showing them keeps them rows", async () => {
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
        await element.session.data.addNodes(
            Array.from({ length: SIDE * SIDE }, (_, at) => ({
                id: `n${String(at)}`,
                position: { x: (at % SIDE) * 3, y: Math.floor(at / SIDE) * 3, z: 0 },
            })),
        );
        await settle(element);
        const manager = element.graph.getDataManager();
        assert.strictEqual(dataManagerInternals.nodesLive(manager), 0, "every row is drawn by a batch");

        const hide = await element.session.styles.add({
            name: "hide all",
            target: "node",
            selector: { match: "everything" },
            set: { "node.visible": false },
        });
        await settle(element);
        await element.applyCameraView("fitToGraph", { animate: false });
        await settle(element);
        assert.strictEqual(dataManagerInternals.nodesLive(manager), 0, "the fit built no Node for a hidden row");

        await element.session.styles.remove(hide.id);
        await settle(element);
        assert.strictEqual(dataManagerInternals.nodesLive(manager), 0, "shown again, every row is a batch's");
    });
});
