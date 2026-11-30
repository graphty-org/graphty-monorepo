/**
 * @file A selected node keeps its halo when other labeled nodes are removed while the graph is at rest.
 *
 * THE DEFECT (#10662). At rest the element freezes Babylon's list of what is drawn, and the freeze marks
 * each listed mesh's source as already dispatched (`_isActive`) until that source is drawn. Removing
 * nodes disposes them in one teardown that sets `scene.meshes` aside while it runs, and a removed
 * node's label leaving the label atlas thaws the list from inside it. Babylon's unfreeze clears the
 * mark only on the meshes `scene.meshes` holds -- none, right then -- so the halo's source kept it,
 * and Babylon listed the halo on every later frame and never drew it. ClickToExpand's Collapse story
 * lost the seed's ring whenever the graph had come to rest before the collapse, which a slow machine
 * made likely.
 */

import "../../src/graphty-element";

import type { Scene } from "@babylonjs/core/scene.js";
import { afterEach, assert, describe, it, vi } from "vitest";

import type { Graphty } from "../../index.js";
import type { GraphSceneMetadata } from "../../src/types/sceneMetadata";
import { pictureOf } from "../helpers/drawn-invariants";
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
 * Whether a node's halo is drawn in a frame drawn now: the pixel just outside the node, inside its halo, is not the
 * background.
 * @param element - The element.
 * @param id - The node.
 * @returns True when it is.
 */
async function haloDrawn(element: Graphty, id: string): Promise<boolean> {
    const at = element.nodeScreenPosition(id);
    if (at === undefined) {
        throw new Error(`${id} is not drawn`);
    }

    const { engine, scene } = element.graph;
    engine.beginFrame();
    scene.render();
    const width = engine.getRenderWidth();
    const height = engine.getRenderHeight();
    const pixels = engine.readPixels(0, 0, width, height);
    engine.endFrame();
    const picture = pictureOf(element, { pixels: (await pixels) as Uint8Array, width, height });
    const ring = picture.at(at.x + at.radius * 1.15, at.y) ?? picture.background;
    return ring.some((value, i) => Math.abs(value - (picture.background[i] ?? 0)) > 24);
}

describe("a selected node's halo", () => {
    for (const renderPath of ["objects", "batched"] as const) {
        it(`stays drawn when labeled nodes are removed from a frozen scene (${renderPath})`, async () => {
            const element = document.createElement("graphty-element");
            element.style.cssText = "display:block;width:400px;height:400px";
            element.viewMode = "2d";
            element.renderPath = renderPath;
            document.body.appendChild(element);
            cleanups.push(() => {
                element.remove();
            });
            await element.updateComplete;
            const { session } = element;
            await session.styles.add({
                name: "names",
                target: "node",
                selector: { match: "everything" },
                encode: { "node.label": { by: "data.id", scale: "passthrough" } },
            });
            await session.data.addNodes([
                { id: "seed", position: { x: 0, y: 0, z: 0 } },
                ...["a", "b", "c"].map((id, i) => ({ id, position: { x: 6 * (i - 1), y: -6, z: 0 } })),
            ]);
            await element.setLayout("fixed", { dim: 2 });
            await element.waitForStableFrame();

            const at = element.nodeScreenPosition("seed");
            assert.isTrue(at?.visible === true, "the seed is on screen");
            if (at === undefined) {
                throw new Error("unreachable");
            }

            await click(element, at);
            await element.waitForStableFrame();
            assert.deepEqual([...session.selection.nodes], ["seed"], "the click selected the seed");
            await vi.waitFor(() => {
                assert.isTrue(frozen(element.graph.scene), "the scene at rest is frozen");
            });

            // Frames by hand from here, so the test and not the machine decides that no frame is drawn between the
            // freeze and the removal: at rest the loop freezes on a tick it does not draw, and a removal landing
            // before the next draw is what lost the halo. The list is thawed as a label thaws it, and the quiet pass
            // after that freezes it again.
            const { graph } = element;
            graph.engine.stopRenderLoop();
            (graph.scene.metadata as GraphSceneMetadata).thawActiveMeshes?.();
            graph.update();
            assert.isTrue(frozen(graph.scene), "the quiet pass froze the list again");

            await session.data.removeNodes(["a", "b", "c"]);
            assert.strictEqual(session.data.nodes().length, 1, "only the seed is left");
            graph.update();
            graph.scene.render();
            assert.isTrue(await haloDrawn(element, "seed"), "the seed's halo is still drawn after the removal");
        });
    }
});
