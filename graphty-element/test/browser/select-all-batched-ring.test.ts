/**
 * @file Selecting many rows on the "batched" render path draws each selected row's ring (`node.outerBorder*`, the
 * Selected starting row's mark) and builds no `Node` for them (issue #10617). The selection halo this was first
 * found on is gone; a select-all at 10,000 nodes that handed every selected row a `Node` of its own built 5,000 of
 * them in one 240 ms frame.
 *
 * Counted, never timed: the `Node`s alive before and after the selection, with the camera following the selection
 * as the graphty app has it. The ring is checked on the canvas against the "objects" path, where every ring is a
 * `Node`'s: the same pixels are drawn in the ring's color.
 */
import "../../src/graphty-element";

import { afterEach, assert, describe, it, vi } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import { dataManagerInternals } from "../../src/managers/DataManager";
import { dispatcherOf } from "../../src/session/GraphSession";
import { attachKeymap } from "../../src/session/keymap";
import { holdKey, releaseKey } from "../helpers/real-input";

/** Rows on a grid, far enough apart that no two rings touch. */
const SIDE = 8;
const SPACING = 4;

/** A ring color nothing else on the canvas is drawn in. */
const PROBE = "#00FF00";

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
    element.graph.scene.render();
}

/**
 * A mounted element on a render path, its nodes on a grid, with the starting rows on and the Selected row's ring
 * in the probe color.
 * @param path - The render path.
 * @param view - The view mode.
 * @param side - How many rows along each side of the grid.
 * @returns The element.
 */
async function mounted(path: "objects" | "batched", view: "2d" | "3d", side = SIDE): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.renderPath = path;
    element.layout = "fixed";
    // as the graphty app has it: the camera glides to the selection, reading where each selected node is
    element.layoutBehavior = { camera: { pivotOnSelection: true } };
    element.style.display = "block";
    element.style.width = "400px";
    element.style.height = "300px";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.waitForStableFrame();
    await element.session.config.set({ startingRows: true });
    const half = ((side - 1) * SPACING) / 2;
    await element.session.data.addNodes(
        Array.from({ length: side * side }, (_, at) => ({
            id: `n${String(at)}`,
            position: { x: (at % side) * SPACING - half, y: Math.floor(at / side) * SPACING - half, z: 0 },
        })),
    );
    await element.setViewMode(view);
    const selected = element.session.styles.tree().find((row) => row.name === "Selected");
    assert.isDefined(selected, "the Selected row");
    await element.session.styles.writeRow(selected.id, {
        set: { "node.outerBorderColor": PROBE, "node.outerBorderOpacity": 1 },
    });
    await settle(element);
    return element;
}

/**
 * Count the probe-green pixels on the canvas.
 * @param element - The element.
 * @returns How many.
 */
async function greenPixels(element: Graphty): Promise<number> {
    const { engine } = element.graph;
    const pixels = (await engine.readPixels(
        0,
        0,
        engine.getRenderWidth(),
        engine.getRenderHeight(),
    )) as unknown as Uint8Array;
    let count = 0;
    for (let at = 0; at < pixels.length; at += 4) {
        if (pixels[at + 1] > 180 && pixels[at] < 90 && pixels[at + 2] < 90) {
            count++;
        }
    }

    return count;
}

/**
 * Select every node, and say what it cost and drew.
 * @param path - The render path.
 * @param view - The view mode.
 * @returns The `Node`s the selection built, the ring pixels drawn, and how many nodes it selected.
 */
async function selectAll(
    path: "objects" | "batched",
    view: "2d" | "3d",
): Promise<{ built: number; green: number; selected: number }> {
    const element = await mounted(path, view);
    const manager = element.graph.getDataManager();
    assert.strictEqual(await greenPixels(element), 0, "nothing is selected, so no ring is drawn");
    const before = dataManagerInternals.nodesLive(manager);
    await element.session.selection.apply({ scope: "visible" }, "replace", { cause: "user" });
    await settle(element);
    return {
        built: dataManagerInternals.nodesLive(manager) - before,
        green: await greenPixels(element),
        selected: element.session.selection.nodes.length,
    };
}

describe("select all on the batched render path", () => {
    for (const view of ["3d", "2d"] as const) {
        it(`builds no Node for the selected rows, and draws the rings the objects path draws (${view})`, async () => {
            const objects = await selectAll("objects", view);
            const batched = await selectAll("batched", view);

            assert.strictEqual(batched.selected, SIDE * SIDE, "every node is selected");
            assert.isAbove(objects.green, 0, "the objects path draws a ring round each node");
            assert.strictEqual(batched.built, 0, "a batch draws the selected rows and their rings: no Node is built");
            assert.strictEqual(batched.green, objects.green, "the batch draws the same ring pixels");
        });
    }
});

describe("Escape after a select all on the batched render path", () => {
    // Clearing the selection handed every node it took out to the camera's glide as a `Node`,
    // building one for each batched row: Escape after selecting a 100,000-node component built
    // them all (issue #10801). Counted, never timed: the `Node`s alive before and after.
    it("builds no Node for the rows it deselects", async () => {
        const element = await mounted("batched", "3d");
        cleanups.push(attachKeymap(element.session, document));
        element.layoutBehavior = { camera: { pivotOnSelection: true, pivotOnSelectionCauses: ["user", "api"] } };
        await element.session.selection.apply({ scope: "visible" }, "replace", { cause: "user" });
        await settle(element);
        const manager = element.graph.getDataManager();
        const before = dataManagerInternals.nodesLive(manager);

        await holdKey("Escape");
        await releaseKey("Escape");
        await settle(element);

        assert.strictEqual(element.session.selection.nodes.length, 0, "Escape cleared the selection");
        assert.strictEqual(dataManagerInternals.nodesLive(manager) - before, 0, "no Node is built");
    });
});

/**
 * Select every node of a larger batched grid, and count what the frame after it draws.
 * @param side - How many rows along each side of the grid.
 * @returns The `Node`s built, the rows the ring batches draw, and the meshes the frame drew.
 */
async function selectAllLarge(side: number): Promise<{ built: number; ringRows: number; drawn: number }> {
    const element = await mounted("batched", "3d", side);
    const manager = element.graph.getDataManager();
    const before = dataManagerInternals.nodesLive(manager);
    await element.session.selection.apply({ scope: "visible" }, "replace", { cause: "user" });
    await settle(element);
    const { scene } = element.graph;
    const ringRows = scene.meshes
        .filter((mesh) => mesh.name.startsWith("node-outer-border") && mesh.name.endsWith("-batch"))
        .reduce((sum, mesh) => sum + ((mesh as { thinInstanceCount?: number }).thinInstanceCount ?? 0), 0);
    return {
        built: dataManagerInternals.nodesLive(manager) - before,
        ringRows,
        drawn: scene.getActiveMeshes().length,
    };
}

describe("select all on a large batched graph", () => {
    it("builds no Node, and the frame after it draws the rings in batches whatever the rows", async () => {
        const small = await selectAllLarge(16);
        const large = await selectAllLarge(32);

        assert.strictEqual(small.built, 0, "no Node is built for 256 selected rows");
        assert.strictEqual(large.built, 0, "no Node is built for 1,024 selected rows");
        assert.strictEqual(small.ringRows, 16 * 16, "a ring batch draws every selected row's ring");
        assert.strictEqual(large.ringRows, 32 * 32, "a ring batch draws every selected row's ring");
        assert.strictEqual(large.drawn, small.drawn, "four times the rows draw no more meshes: none is per Node");
    });
});
