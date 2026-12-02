/**
 * @file Selecting many rows on the "batched" render path builds no `Node` for them: the Selected starting row
 * paints a halo, and a node batch draws each row's halo itself, from the source a `Node`'s halo would be an
 * instance of. Before, every selected row was handed to a `Node` of its own (an instance and a halo mesh), so a
 * select-all at 10,000 nodes built 5,000 of them in one 240 ms frame.
 *
 * Counted, never timed: the `Node`s alive before and after the selection, with the camera following the selection
 * as the graphty app has it (which read each selected node as a `Node`, building it). The halo is checked on the canvas
 * against the "objects" path, where every halo is a `Node`'s: the same pixels are drawn in the halo's color.
 */
import "../../src/graphty-element";

import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import { afterEach, assert, describe, it, vi } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import { dataManagerInternals } from "../../src/managers/DataManager";
import { Node } from "../../src/Node";
import { dispatcherOf } from "../../src/session/GraphSession";
import { attachKeymap } from "../../src/session/keymap";
import { holdKey, releaseKey } from "../helpers/real-input";

/** Rows on a grid, far enough apart that no two halos touch. */
const SIDE = 8;
const SPACING = 4;

/** A halo color nothing else on the canvas is drawn in. */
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
 * A mounted element on a render path, its nodes on a grid, with the starting rows on and the Selected row's halo
 * in the probe color.
 * @param path - The render path.
 * @param view - The view mode.
 * @returns The element.
 */
async function mounted(path: "objects" | "batched", view: "2d" | "3d"): Promise<Graphty> {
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
    const half = ((SIDE - 1) * SPACING) / 2;
    await element.session.data.addNodes(
        Array.from({ length: SIDE * SIDE }, (_, at) => ({
            id: `n${String(at)}`,
            position: { x: (at % SIDE) * SPACING - half, y: Math.floor(at / SIDE) * SPACING - half, z: 0 },
        })),
    );
    await element.setViewMode(view);
    const selected = element.session.styles.tree().find((row) => row.name === "Selected");
    assert.isDefined(selected, "the Selected row");
    await element.session.styles.writeRow(selected.id, { set: { "node.haloColor": PROBE, "node.haloOpacity": 1 } });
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
 * @returns The `Node`s the selection built, the halo pixels drawn, and how many nodes it selected.
 */
async function selectAll(
    path: "objects" | "batched",
    view: "2d" | "3d",
): Promise<{ built: number; green: number; selected: number }> {
    const element = await mounted(path, view);
    const manager = element.graph.getDataManager();
    assert.strictEqual(await greenPixels(element), 0, "nothing is selected, so no halo is drawn");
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
        it(`builds no Node for the selected rows, and draws the halos the objects path draws (${view})`, async () => {
            const objects = await selectAll("objects", view);
            const batched = await selectAll("batched", view);

            assert.strictEqual(batched.selected, SIDE * SIDE, "every node is selected");
            assert.strictEqual(batched.built, 0, "a batch draws the selected rows and their halos: no Node is built");
            assert.isAbove(objects.green, 0, "the objects path draws a halo round each node");
            assert.strictEqual(batched.green, objects.green, "the batch draws the same halo pixels");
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

// A halo restyle on the batched render path finds each halo once, however many rows carry it. Turning the halo on
// for every node (the perf matrix's `node-halo` case) found each row's halo on its own: a look, a source lookup, a
// repaint of the source material and a new matrix, per row. At 50,000 rows that work and its garbage made the
// restyle 5-8x a node color restyle (issue #11205). Counted, never timed: `Node`s built, meshes and materials made,
// and halos found (`Node.rowHalo`, the per-row matrix `Matrix.Scaling`) for two graph sizes, which must not grow
// with the rows; the drawn halos are checked against the "objects" path.

/**
 * A mounted element on a render path, with `side * side` nodes on a grid.
 * @param path - The render path.
 * @param side - The grid's side.
 * @returns The element.
 */
async function mountedGrid(path: "objects" | "batched", side: number): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.renderPath = path;
    element.layout = "fixed";
    element.style.display = "block";
    element.style.width = "400px";
    element.style.height = "300px";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.waitForStableFrame();
    const half = ((side - 1) * SPACING) / 2;
    await element.session.data.addNodes(
        Array.from({ length: side * side }, (_, at) => ({
            id: `n${String(at)}`,
            position: { x: (at % side) * SPACING - half, y: Math.floor(at / side) * SPACING - half, z: 0 },
        })),
    );
    await settle(element);
    return element;
}

interface Work {
    readonly built: number;
    readonly meshes: number;
    readonly materials: number;
    readonly halosFound: number;
    readonly matrices: number;
    readonly green: number;
}

/**
 * Turn the halo on for every node, as the perf matrix's `node-halo` case does, and count the work it did.
 * @param path - The render path.
 * @param side - The grid's side.
 * @returns The work and the halo pixels drawn.
 */
async function haloRestyle(path: "objects" | "batched", side: number): Promise<Work> {
    const element = await mountedGrid(path, side);
    const { scene } = element.graph;
    const manager = element.graph.getDataManager();
    let meshes = 0;
    let materials = 0;
    const meshAdded = scene.onNewMeshAddedObservable.add(() => meshes++);
    const materialAdded = scene.onNewMaterialAddedObservable.add(() => materials++);
    const rowHalo = vi.spyOn(Node, "rowHalo");
    const scaling = vi.spyOn(Matrix, "Scaling");
    const before = dataManagerInternals.nodesLive(manager);
    await element.session.styles.add({
        name: "halo",
        target: "node",
        selector: { match: "everything" },
        set: { "node.halo": true, "node.haloColor": PROBE, "node.haloOpacity": 1 },
    });
    await settle(element);
    scene.onNewMeshAddedObservable.remove(meshAdded);
    scene.onNewMaterialAddedObservable.remove(materialAdded);
    const work = {
        built: dataManagerInternals.nodesLive(manager) - before,
        meshes,
        materials,
        halosFound: rowHalo.mock.calls.length,
        matrices: scaling.mock.calls.length,
        green: await greenPixels(element),
    };
    vi.restoreAllMocks();
    return work;
}

describe("a halo restyle on the batched render path", () => {
    it("finds each halo once, however many rows carry it", async () => {
        const small = await haloRestyle("batched", 4);
        const large = await haloRestyle("batched", 16);

        for (const work of [small, large]) {
            assert.strictEqual(work.built, 0, "a batch draws every halo: no Node is built");
        }

        assert.isAtMost(large.halosFound, small.halosFound, "rows of one halo share it: found once, not per row");
        assert.isAtMost(large.matrices, small.matrices, "no matrix is made per row");
        assert.isAtMost(large.meshes, small.meshes, "no mesh is made per row");
        assert.isAtMost(large.materials, small.materials, "no material is made per row");
    });

    it("draws the halos the objects path draws", async () => {
        const objects = await haloRestyle("objects", 8);
        const batched = await haloRestyle("batched", 8);

        assert.isAbove(objects.green, 0, "the objects path draws a halo round each node");
        assert.strictEqual(batched.green, objects.green, "the batch draws the same halo pixels");
    });
});
