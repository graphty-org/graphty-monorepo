/**
 * @file Translucent selection halos are drawn back to front, whatever order they were built in.
 *
 * THE DEFECT. A halo is an instance of a halo source mesh, one per look, and the source itself is parked out of view.
 * Babylon sorts a blended source drawn through its instances by the source's own bounds, so every halo source sat at
 * one distance and the halos blended in the order they were built: the nearer node's halo, selected first, was drawn
 * first and the farther one blended over it, and the same selection drew differently after its layers were rebuilt
 * (issue #10745).
 *
 * WHAT IS MEASURED. The order in which one frame draws the halo sources, against the camera distance of the halo each
 * one draws: farthest first.
 */

import "../../src/graphty-element";

import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { SELECTION_HALO_MESH } from "../../src/Node";
import { click } from "../helpers/real-input";

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * Click a node with the real mouse, shift held to add it to the selection.
 * @param element - The element.
 * @param id - The node.
 * @param add - Whether to add it to the selection.
 */
async function select(element: Graphty, id: string, add: boolean): Promise<void> {
    const at = element.nodeScreenPosition(id);
    assert.isTrue(at?.visible === true, `${id} is on screen`);
    if (at === undefined) {
        throw new Error("unreachable");
    }

    await click(element, at, add ? { shift: true } : undefined);
    await element.waitForStableFrame();
}

/**
 * Draw one frame and record, in order, the camera distance of the halo each halo source draws.
 * @param element - The element.
 * @returns The distances, in the order they were drawn.
 */
function haloDrawOrder(element: Graphty): number[] {
    const { scene } = element.graph;
    const eye = scene.activeCamera?.globalPosition ?? Vector3.Zero();
    const drawn: number[] = [];
    const proto = Mesh.prototype as unknown as { render: (...args: unknown[]) => unknown };
    const { render } = proto;
    proto.render = function (this: Mesh, ...args: unknown[]) {
        if (this.name.startsWith(SELECTION_HALO_MESH)) {
            for (const halo of this.instances) {
                if (halo.isEnabled() && halo.isVisible) {
                    drawn.push(Vector3.Distance(halo.getBoundingInfo().boundingSphere.centerWorld, eye));
                }
            }
        }

        return render.apply(this, args);
    };
    try {
        scene.render();
    } finally {
        proto.render = render;
    }

    return drawn;
}

describe("translucent selection halos", () => {
    it("are drawn back to front, the nearer one built first", async () => {
        const element = document.createElement("graphty-element");
        element.style.cssText = "display:block;width:400px;height:300px";
        element.viewMode = "3d";
        element.renderPath = "objects";
        document.body.appendChild(element);
        cleanups.push(() => {
            element.remove();
        });
        await element.updateComplete;
        // The camera looks down -z from +z, so "near" (z = 6) is nearer it than "far" (z = -6).
        await element.session.data.addNodes([
            { id: "near", position: { x: 3, y: 0, z: 6 } },
            { id: "far", position: { x: -3, y: 0, z: -6 } },
        ]);
        // A look of each node's own, so each halo is an instance of a source of its own: the nearer node's look first,
        // and the nearer node first in the data,
        // so its halo is dispatched first.
        await element.session.styles.add({
            name: "near",
            target: "node",
            selector: { match: "ids", nodes: ["near"] },
            set: { "node.color": "#00aaaa", "node.haloColor": "#0055ff", "node.haloOpacity": 0.5 },
        });
        await element.session.styles.add({
            name: "far",
            target: "node",
            selector: { match: "ids", nodes: ["far"] },
            set: { "node.color": "#ff0000", "node.haloColor": "#ff55aa", "node.haloOpacity": 0.5 },
        });
        await element.graph.setLayout("fixed", { dim: 3 });
        await element.waitForSettled();
        await element.zoomToNodes(["near", "far"]);
        await element.waitForStableFrame();

        await select(element, "near", false);
        await select(element, "far", true);
        assert.sameMembers([...element.session.selection.nodes], ["near", "far"], "both nodes are selected");

        const order = haloDrawOrder(element);
        assert.lengthOf(order, 2, `each selected node's halo is drawn once: ${JSON.stringify(order)}`);
        assert.isAbove(order[0], order[1], `the farther halo is drawn first: ${JSON.stringify(order)}`);
    });
});
