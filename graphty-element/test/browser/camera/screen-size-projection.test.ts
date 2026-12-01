/**
 * @file A "screen" node follows a projection-only change: the 2D view's ortho height, or the 3D
 * camera's field of view, changed while the view matrix stays the same. Its scale must be the one
 * the new projection gives, not the one sized for the old projection (issue #10675).
 */

import "../../../src/graphty-element";

import { Camera } from "@babylonjs/core/Cameras/camera.js";
import { afterEach, assert, beforeEach, describe, it } from "vitest";

import type { Graphty } from "../../../index.js";
import { DEFAULT_NODE_SCREEN_REFERENCE } from "../../../src/render/nodeSizeSpace";

describe("screen size follows the projection", () => {
    let container: HTMLDivElement;
    let element: Graphty;

    beforeEach(async () => {
        container = document.createElement("div");
        container.style.width = "640px";
        container.style.height = "480px";
        document.body.appendChild(container);
        element = document.createElement("graphty-element");
        container.appendChild(element);
        await element.waitForStableFrame();
    });

    afterEach(() => {
        container.remove();
    });

    /**
     * One "screen" node in the given view, framed and still.
     * @param view - The view mode.
     * @returns The active camera.
     */
    async function screenNode(view: "2d" | "3d"): Promise<Camera> {
        await element.setViewMode(view);
        await element.graph.addNodes([{ id: "a", position: { x: 0, y: 0, z: 0 } }]);
        await element.graph.setLayout("fixed", { dim: view === "2d" ? 2 : 3 });
        element.layoutBehavior = { node: { sizeSpace: "screen" } };
        await element.graph.waitForSettled();
        element.zoomToFit();
        await element.waitForStableFrame();
        const camera = element.graph.getScene().activeCamera;
        assert.isNotNull(camera);
        return camera;
    }

    /**
     * The node's drawn scale.
     * @returns The scale.
     */
    function scale(): number {
        const node = element.graph.getNode("a");
        assert.isDefined(node);
        return node.drawnScale;
    }

    it("2D: an ortho height change of 1% rescales the node to the new height", async () => {
        const camera = await screenNode("2d");
        assert.strictEqual(camera.mode, Camera.ORTHOGRAPHIC_CAMERA);
        const factor = 1.01;
        camera.orthoLeft = factor * (camera.orthoLeft ?? 0);
        camera.orthoRight = factor * (camera.orthoRight ?? 0);
        camera.orthoTop = factor * (camera.orthoTop ?? 0);
        camera.orthoBottom = factor * (camera.orthoBottom ?? 0);
        await element.waitForStableFrame();
        const height = (camera.orthoTop ?? 0) - (camera.orthoBottom ?? 0);
        assert.closeTo(scale(), height / DEFAULT_NODE_SCREEN_REFERENCE, 1e-6);
    });

    it("3D: a field of view change of 1% rescales the node to the new view height", async () => {
        const camera = await screenNode("3d");
        const before = scale();
        const { fov } = camera;
        camera.fov = fov * 1.01;
        await element.waitForStableFrame();
        assert.closeTo(scale() / before, Math.tan(camera.fov / 2) / Math.tan(fov / 2), 1e-6);
    });
});
