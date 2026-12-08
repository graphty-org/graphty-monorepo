/**
 * @file A node's label keeps the size its style gives when the node's size follows the camera (`node.sizeSpace`
 * "screen"), and keeps it across a select and a deselect (issue #10690). The label undoes its node mesh's scale only
 * when it is placed, and a view size space rescales the mesh every frame after that: the label was drawn at the
 * node's view scale until selecting the node drew a halo and placed the label again, after which it was the size
 * its style gives. Measured on the label plane's world bounding box, with the real mouse.
 */

import "../../src/graphty-element";

import { afterAll, assert, beforeAll, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import type { LabelPlane } from "../../src/meshes/LabelPlane";
import { click, nodePoint } from "../helpers/real-input";

const SIZE = 400;

/**
 * The world height of a mesh's bounding box.
 * @param mesh - The mesh.
 * @returns Its height.
 */
function worldHeight(mesh: LabelPlane): number {
    mesh.computeWorldMatrix(true);
    const box = mesh.getBoundingInfo().boundingBox;
    return box.maximumWorld.y - box.minimumWorld.y;
}

describe("a label on a node sized on screen", () => {
    let element: Graphty;

    beforeAll(async () => {
        element = document.createElement("graphty-element");
        element.style.cssText = `display:block;width:${String(SIZE)}px;height:${String(SIZE)}px`;
        document.body.appendChild(element);
        await element.updateComplete;
        await element.session.data.addNodes([
            { id: "a", position: { x: 0, y: 0, z: 0 } },
            { id: "b", position: { x: 6, y: 0, z: 0 } },
        ]);
        await element.session.styles.add({
            name: "labels",
            target: "node",
            selector: { match: "everything" },
            set: { "node.label": "Label" },
        });
        await element.graph.setLayout("fixed", { dim: 3 });
        await element.waitForSettled();
        await element.waitForStableFrame();
    });

    afterAll(() => {
        element.remove();
    });

    /**
     * Node a's label height in the world, and its node's drawn scale.
     * @returns The height and the scale.
     */
    async function label(): Promise<{ height: number; scale: number }> {
        await element.waitForStableFrame();
        const node = element.graph.getNode("a");
        assert.isDefined(node);
        const mesh = node.label?.labelMesh;
        assert.isDefined(mesh ?? undefined, "node a has a label");
        assert.isNotNull(mesh ?? null);
        return { height: worldHeight(mesh as LabelPlane), scale: node.drawnScale };
    }

    it("draws the label the size its style gives, before and after a select and a deselect", async () => {
        const styled = await label();
        await element.session.styles.add({
            name: "screen",
            target: "node",
            selector: { match: "everything" },
            set: { "node.sizeSpace": "screen" },
        });
        await element.waitForStableFrame();
        const screen = await label();
        assert.isAbove(Math.abs(screen.scale - 1), 0.05, "screen sizing changed the node's drawn scale");
        assert.closeTo(screen.height, styled.height, styled.height * 0.02, "the label keeps its style's size");

        await click(element, nodePoint(element.graph, "a"));
        await element.waitForStableFrame();
        const selected = await label();
        await click(element, { x: 8, y: 8 });
        await element.waitForStableFrame();
        const deselected = await label();
        assert.closeTo(selected.height, styled.height, styled.height * 0.02, "selected, the label keeps its size");
        assert.closeTo(deselected.height, styled.height, styled.height * 0.02, "deselected, it keeps it still");
    });
});
