/**
 * @file A selection drawn into the frozen list of what is drawn draws each halo instance once.
 *
 * THE DEFECT. A click that only shows, hides or builds halos is drawn into Babylon's frozen list without a thaw
 * (`drawHalosIntoFrozenList`, issue #10128). It dispatched a halo's source mesh to its rendering group again whenever
 * the source's `_isActive` flag was false -- which, in a frozen scene, it is between every two frames. When the list
 * already held the source (the halo of the node selected before was in it when it froze), the source was listed twice
 * and every frozen frame drew its halos twice: a translucent halo blended twice and came out brighter (issue #10734).
 *
 * WHAT IS MEASURED. How many instances the engine is asked to draw in a frozen frame after the second click, against
 * the frame drawn once the list is thawed and evaluated afresh. Counted, never timed.
 */

import "../../src/graphty-element";

import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { afterEach, assert, describe, it, vi } from "vitest";

import type { Graphty } from "../../index.js";
import { click } from "../helpers/real-input";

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
 * Draw the scene once, now, and count the instances the engine is asked to draw.
 * @param scene - The scene.
 * @param engine - The engine.
 * @returns The instance count of the frame.
 */
function instancesDrawn(scene: Scene, engine: AbstractEngine): number {
    let drawn = 0;
    const drawElements = engine.drawElementsType.bind(engine);
    const drawArrays = engine.drawArraysType.bind(engine);
    engine.drawElementsType = (fillMode, start, count, instances) => {
        drawn += instances ?? 0;
        drawElements(fillMode, start, count, instances);
    };
    engine.drawArraysType = (fillMode, start, count, instances) => {
        drawn += instances ?? 0;
        drawArrays(fillMode, start, count, instances);
    };
    try {
        scene.render();
    } finally {
        engine.drawElementsType = drawElements;
        engine.drawArraysType = drawArrays;
    }

    return drawn;
}

/**
 * Click a node with the real mouse and wait until the selection is drawn and the list is frozen.
 * @param element - The element.
 * @param id - The node.
 */
async function select(element: Graphty, id: string): Promise<void> {
    const at = element.nodeScreenPosition(id);
    assert.isTrue(at?.visible === true, `${id} is on screen`);
    if (at === undefined) {
        throw new Error("unreachable");
    }

    await click(element, at);
    await element.waitForStableFrame();
    assert.deepEqual([...element.session.selection.nodes], [id], `the click selected ${id}`);
    await vi.waitFor(() => {
        assert.isTrue(frozen(element.graph.scene), "the list is frozen");
    });
}

describe("a selection drawn into the frozen list", () => {
    it("draws each halo instance once, as a thawed frame does", async () => {
        const element = document.createElement("graphty-element");
        element.style.cssText = "display:block;width:400px;height:300px";
        element.viewMode = "2d";
        element.renderPath = "objects";
        document.body.appendChild(element);
        cleanups.push(() => {
            element.remove();
        });
        await element.updateComplete;
        await element.session.data.addNodes([
            { id: "a", position: { x: -4, y: 0, z: 0 } },
            { id: "b", position: { x: 4, y: 0, z: 0 } },
        ]);
        await element.graph.setLayout("fixed", { dim: 2 });
        await element.waitForSettled();
        await element.zoomToNodes(["a", "b"]);
        await element.waitForStableFrame();
        const { scene, engine } = element.graph;

        // The first click builds the halo source and freezes with a's halo in the list; the second hides a's halo and
        // shows b's, an instance of the same source, drawn into the frozen list.
        await select(element, "a");
        await select(element, "b");

        const patched = [instancesDrawn(scene, engine), instancesDrawn(scene, engine)];
        assert.isTrue(frozen(scene), "the frames counted were drawn from the frozen list");

        // A camera move thaws the list, and the next still frame freezes it again from an evaluation of every mesh:
        // away and back to the same view.
        let thaws = 0;
        const unfreeze = scene.unfreezeActiveMeshes.bind(scene);
        scene.unfreezeActiveMeshes = () => {
            thaws++;
            return unfreeze();
        };
        try {
            await element.zoomToNodes(["a"]);
            await element.waitForStableFrame();
            await element.zoomToNodes(["a", "b"]);
            await element.waitForStableFrame();
            await vi.waitFor(() => {
                assert.isTrue(frozen(scene), "the list is frozen again");
            });
        } finally {
            scene.unfreezeActiveMeshes = unfreeze;
        }

        assert.isAbove(thaws, 0, "the camera move thawed the list");
        const thawed = instancesDrawn(scene, engine);
        assert.isAbove(thawed, 0, "the nodes and the halo are drawn as instances");
        assert.deepEqual(
            patched,
            [thawed, thawed],
            "a frame drawn from the patched frozen list draws the same instances as one frozen afresh",
        );
    });
});
