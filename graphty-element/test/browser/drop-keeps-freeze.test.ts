/**
 * @file Letting go of a dragged node on the "objects" render path, with a Pinned look, keeps Babylon's frozen list of
 * what is drawn: the drop pins the node, which only gives it a halo, and that halo is drawn into the frozen list.
 * Before, two things each thawed it, so the frame after the drop evaluated every mesh in the scene and the next quiet
 * frame walked them all again to freeze it, about 150 and 60 ms at 100,000 nodes:
 *
 * - the drag put the node at a place the 32-bit position lane cannot hold, so the drop's write rounded it and the
 *   redraw moved it by the rounding error, which counted as a move;
 * - the Pinned layer's repaint of the node counted as a change to every mesh, though it changed only the halo.
 *
 * Counted with the real mouse, never timed.
 */

import "../../src/graphty-element";

import type { Scene } from "@babylonjs/core/scene.js";
import { afterEach, assert, describe, it, vi } from "vitest";

import type { Graphty } from "../../index.js";
import { drawnFrames } from "../helpers/drawn-frames";
import { pictureOf } from "../helpers/drawn-invariants";
import { readFrame } from "../helpers/paint-assertions";
import { moveHeld, nextFrame, press, release } from "../helpers/real-input";

const SIZE = 400;
const PINNED_LOOK = { color: "#e03131", scale: 1.3, opacity: 1 };
const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * Whether the scene's list of what is drawn is frozen.
 * @param scene - The scene.
 * @returns True when it is.
 */
function frozen(scene: Scene): boolean {
    return (scene as unknown as { _activeMeshesFrozen: boolean })._activeMeshesFrozen;
}

/**
 * A 3D grid of nodes on the objects path with the Pinned look, zoomed onto its middle, settled and frozen.
 * @returns The element and the id of a node in the middle.
 */
async function grid(): Promise<{ element: Graphty; id: string }> {
    const element = document.createElement("graphty-element");
    element.style.cssText = `display:block;width:${String(SIZE)}px;height:${String(SIZE)}px`;
    element.renderPath = "objects";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await element.session.config.set({ startingRows: true, pinnedStyle: PINNED_LOOK });
    const side = 20;
    await element.session.data.addNodes(
        Array.from({ length: side * side }, (_, at) => ({
            id: `n${String(at)}`,
            // A third of a unit off the grid, so the drag's places are ones a 32-bit float cannot hold.
            position: { x: (at % side) * 3 + 1 / 3, y: Math.floor(at / side) * 3 + 1 / 3, z: 0 },
        })),
    );
    await element.graph.setLayout("fixed", { dim: 3 });
    await element.waitForSettled();
    const corner = (side / 2) * side + side / 2;
    const middle = Array.from({ length: 16 }, (_, k) => `n${String(corner + Math.floor(k / 4) * side + (k % 4))}`);
    await element.zoomToNodes(middle);
    await element.waitForStableFrame();
    await vi.waitFor(() => {
        assert.isTrue(frozen(element.graph.scene), "the settled scene's drawn list is frozen");
    });
    return { element, id: middle[5] };
}

/**
 * Whether the pinned halo is drawn around a node: the pixel just outside the node, inside its halo, is the halo's red.
 * @param element - The element.
 * @param id - The node.
 * @returns True when it is.
 */
async function haloDrawn(element: Graphty, id: string): Promise<boolean> {
    const at = element.nodeScreenPosition(id);
    if (at === undefined) {
        throw new Error(`${id} is not drawn`);
    }

    const picture = pictureOf(element, await readFrame(element.graph));
    const [r, g, b] = picture.at(at.x + at.radius * 1.15, at.y) ?? picture.background;
    return r > g + 60 && r > b + 60;
}

describe("letting go of a dragged node on the objects path", () => {
    it("pins it and draws its halo with the drawn list still frozen", async () => {
        const { element, id } = await grid();
        const { scene } = element.graph;
        const start = element.nodeScreenPosition(id);
        assert.isTrue(start?.visible === true, `${id} is on screen`);
        if (start === undefined) {
            throw new Error("unreachable");
        }

        // Grab it and move it 40 px, a frame between moves, then hold it still until the list freezes again.
        await press(element, start);
        for (let i = 1; i <= 5; i++) {
            await moveHeld(element, { x: start.x + 8 * i, y: start.y });
            await nextFrame();
        }

        await vi.waitFor(() => {
            assert.isTrue(frozen(scene), "the list freezes again while the node is held still");
        });
        assert.isFalse(await haloDrawn(element, id), "no halo before the drop");
        const before = element.nodeScreenPosition(id);

        const counts = { thaws: 0, freezes: 0 };
        const unfreeze = scene.unfreezeActiveMeshes.bind(scene);
        const freeze = scene.freezeActiveMeshes.bind(scene);
        scene.unfreezeActiveMeshes = () => {
            counts.thaws++;
            return unfreeze();
        };
        scene.freezeActiveMeshes = (...args) => {
            counts.freezes++;
            return freeze(...args);
        };
        try {
            const dropped = new Promise<void>((resolve) => {
                element.addEventListener(
                    "graphty-node-drag-end",
                    () => {
                        resolve();
                    },
                    { once: true },
                );
            });
            await release(element, { x: start.x + 40, y: start.y });
            await dropped;
            // The frames that draw the pin, and the quiet frames after them, where a thawed list froze again.
            await drawnFrames(scene, 4);
            await element.waitForStableFrame();
        } finally {
            scene.unfreezeActiveMeshes = unfreeze;
            scene.freezeActiveMeshes = freeze;
        }

        assert.isTrue(element.isPinned(id), "the drop pinned the node");
        assert.deepEqual(element.nodeScreenPosition(id), before, "the drop left the node where it was drawn");
        assert.isTrue(await haloDrawn(element, id), "its halo is drawn on the frozen list");
        assert.deepEqual(counts, { thaws: 0, freezes: 0 }, "the drop neither thawed nor froze the list again");
        assert.isTrue(frozen(scene), "the list is still frozen");
    });
});
