/**
 * @file Recoloring every node on the "batched" render path is one color write a row, uploaded once and drawn on the
 * frame after the style write. Each row used to be repainted the long way -- taken out of its batch slot, given a
 * new row object, measured and put back -- so the row buffer went up again with the color buffer, and the repaint
 * was sized like one that rebuilds looks: at 50,000 nodes it spread over about a second of frames in the graphty
 * app, and the timed node turned red 316 ms after the input (issue #11236).
 *
 * Counted, never timed: rows freed from their slot, row and color buffer uploads, and frames drawn while some of the
 * recolor was still waiting.
 */
import "../../src/graphty-element";

import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { afterEach, assert, describe, it, vi } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import { NodeBatch } from "../../src/meshes/NodeBatch";
import { dispatcherOf } from "../../src/session/GraphSession";

/** Enough rows that a repaint sized like a look rebuild took more than one frame. */
const ROWS = 20_000;

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }

    vi.restoreAllMocks();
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
 * A mounted element on the batched path with the starting rows on, its nodes on a grid and colored by Everything.
 * @returns The element and the Everything row's id.
 */
async function mounted(): Promise<{ element: Graphty; everything: string }> {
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
    await element.session.config.set({ startingRows: true, editableBase: true });
    const side = Math.ceil(Math.sqrt(ROWS));
    await element.session.data.addNodes(
        Array.from({ length: ROWS }, (_, at) => ({
            id: `n${String(at)}`,
            position: { x: (at % side) * 2, y: Math.floor(at / side) * 2, z: 0 },
        })),
    );
    const row = element.session.styles.tree().find((each) => each.name === "Everything");
    assert.isDefined(row, "the Everything row");
    await element.session.styles.writeRow(row.id, { set: { "node.color": "#3366ff" } });
    await settle(element);
    return { element, everything: row.id };
}

describe("recoloring every node on the batched render path", () => {
    it("writes each row's color once, uploads only the color buffer once, and draws it on one frame", async () => {
        const { element, everything } = await mounted();
        const painter = element.graph.getStylePainter();
        const batches = element.graph.getNodeBatches();
        assert.isNotNull(batches, "the batched path draws the rows");
        const freed = vi.spyOn(NodeBatch.prototype, "free");
        const uploads = vi.spyOn(Mesh.prototype, "thinInstanceBufferUpdated");
        let partFrames = 0;
        const observer = element.graph.scene.onAfterRenderObservable.add(() => {
            partFrames += painter.hasPendingNodes ? 1 : 0;
        });
        cleanups.push(() => element.graph.scene.onAfterRenderObservable.remove(observer));
        const recoloredBefore = batches.recolored;

        await element.session.styles.writeRow(everything, { set: { "node.color": "#ff0000" } });
        await settle(element);

        const kinds = uploads.mock.calls.map(([kind]) => kind);
        assert.strictEqual(batches.recolored - recoloredBefore, ROWS, "every row took the new color as a color alone");
        assert.strictEqual(freed.mock.calls.length, 0, "no row gave up its batch slot");
        assert.deepEqual(
            kinds.filter((kind) => kind === "graphtyRow"),
            [],
            "the row buffer is not uploaded again",
        );
        assert.strictEqual(kinds.filter((kind) => kind === "color").length, 1, "the color buffer goes up once");
        assert.strictEqual(partFrames, 0, "no frame is drawn with part of the recolor still waiting");
        for (const at of [0, ROWS >> 1, ROWS - 1]) {
            assert.deepInclude(
                batches.columnRowOf(at)?.paint.color ?? {},
                { r: 255, g: 0, b: 0 },
                `row ${String(at)} is drawn red`,
            );
        }
    });

    it("hides every row on one frame, and shows them again on one frame (issue #11470)", async () => {
        const { element, everything } = await mounted();
        const painter = element.graph.getStylePainter();
        const batches = element.graph.getNodeBatches();
        assert.isNotNull(batches, "the batched path draws the rows");
        let partFrames = 0;
        const observer = element.graph.scene.onAfterRenderObservable.add(() => {
            partFrames += painter.hasPendingNodes ? 1 : 0;
        });
        cleanups.push(() => element.graph.scene.onAfterRenderObservable.remove(observer));

        await element.session.styles.hideRow(everything, true);
        await settle(element);
        assert.strictEqual(batches.columnRowCount, 0, "no row is drawn once the layer is hidden");
        assert.strictEqual(partFrames, 0, "no frame is drawn with part of the hide still waiting");

        await element.session.styles.hideRow(everything, false);
        await settle(element);
        assert.strictEqual(batches.columnRowCount, ROWS, "every row is drawn again once the layer is shown");
        assert.strictEqual(partFrames, 0, "no frame is drawn with part of the show still waiting");
    });

    it("hides and shows a layer of the default size under another layer as a color alone (issue #11890)", async () => {
        const { element, everything } = await mounted();
        // A size of 1 is the default: written or not, every node is drawn the same size, but the mesh key differs.
        await element.session.styles.writeRow(everything, { set: { "node.size": 1 } });
        // Every node stays in a shown layer while Everything is hidden, so it is drawn in the default look.
        await element.session.styles.add({
            name: "Tooltips",
            target: "node",
            selector: { match: "everything" },
            set: { "node.tooltip": "a tooltip" },
        });
        await settle(element);
        const painter = element.graph.getStylePainter();
        const batches = element.graph.getNodeBatches();
        assert.isNotNull(batches, "the batched path draws the rows");
        const freed = vi.spyOn(NodeBatch.prototype, "free");
        let partFrames = 0;
        const observer = element.graph.scene.onAfterRenderObservable.add(() => {
            partFrames += painter.hasPendingNodes ? 1 : 0;
        });
        cleanups.push(() => element.graph.scene.onAfterRenderObservable.remove(observer));

        for (const hidden of [true, false, true, false]) {
            const recoloredBefore = batches.recolored;
            await element.session.styles.hideRow(everything, hidden);
            await settle(element);
            const what = hidden ? "hidden" : "shown";
            assert.strictEqual(batches.columnRowCount, ROWS, `every row is still drawn with the layer ${what}`);
            assert.strictEqual(batches.recolored - recoloredBefore, ROWS, `every row took the ${what} look as a color`);
        }

        assert.strictEqual(freed.mock.calls.length, 0, "no row gave up its batch slot");
        assert.strictEqual(partFrames, 0, "no frame is drawn with part of a toggle still waiting");
    });
});
