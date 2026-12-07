/**
 * @file A label shown smaller than its drawing lets go of the drawing's pixels, and paints the same ones again when
 * asked for them (issue #10552).
 *
 * A label is drawn on a canvas at its font's own pixels and uploaded as a smaller copy at its size on screen. Every
 * label kept its full-size drawing on the CPU as well, about 128 KB each: 12 GB at 100,000 labels, until the page's
 * browser closed during the load.
 *
 * Counted: the pixels each shrunk label's drawing holds once the frame is stable, and its drawing's pixels, read
 * through `getContext()`, against what was drawn on it before it was let go.
 */

import type { ICanvas } from "@babylonjs/core";
import { afterEach, assert, beforeEach, describe, it } from "vitest";

import { Graph, operationQueueOf } from "../../src/Graph";
import { labelAtlasEnabled } from "../../src/meshes/LabelAtlas";
import { LabelTexture } from "../../src/meshes/LabelTexture";
import { renderPathDefault } from "../../src/meshes/NodeBatch";

const COUNT = 40;

const { update } = LabelTexture.prototype;

// Each label draws its own plane, which keeps the texture counted here: a label the label atlas draws lets its texture
// go, and a center label is drawn from the atlas since issue #11795.
beforeEach(() => {
    labelAtlasEnabled.value = false;
});

afterEach(() => {
    LabelTexture.prototype.update = update;
    labelAtlasEnabled.value = true;
    renderPathDefault.value = "objects";
});

/**
 * The canvas a label texture draws on.
 * @param texture - The texture.
 * @returns Its drawing.
 */
function drawingOf(texture: LabelTexture): ICanvas {
    return (texture as unknown as { drawing: ICanvas }).drawing;
}

/**
 * The pixels of a canvas.
 * @param canvas - The canvas.
 * @returns Its RGBA bytes.
 */
function pixelsOf(canvas: ICanvas): Uint8ClampedArray {
    const ctx = canvas.getContext("2d") as unknown as CanvasRenderingContext2D;
    return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
}

describe("a label shown smaller than its drawing", () => {
    it("lets go of the drawing's pixels, and paints the same ones again when asked", async () => {
        // The drawing's pixels at each label texture's first upload. A label made before the camera framed the graph
        // has let go of them already and paints them for the upload, so they are asked for first.
        const first = new Map<LabelTexture, Uint8ClampedArray>();
        LabelTexture.prototype.update = function (this: LabelTexture, ...args: Parameters<LabelTexture["update"]>) {
            if (!first.has(this)) {
                this.getContext();
                first.set(this, pixelsOf(drawingOf(this)));
            }
            update.apply(this, args);
        };

        // Each Node object's own label texture is what is counted, so the objects path is named by hand.
        renderPathDefault.value = "objects";
        const container = document.createElement("div");
        container.style.width = "640px";
        container.style.height = "480px";
        document.body.appendChild(container);
        const graph = new Graph(container);
        try {
            await graph.init();
            await graph.addNodes(
                Array.from({ length: COUNT }, (_, at) => ({
                    id: `n${String(at)}`,
                    position: { x: (at % 8) * 3, y: Math.floor(at / 8) * 3, z: 0 },
                })),
            );
            await graph.setLayout("fixed");
            await operationQueueOf(graph).waitForCompletion();
            await graph.getSession().styles.add({
                name: "labels",
                target: "node",
                selector: { match: "everything" },
                set: { "node.label": "XRCC2", "node.labelStyle": { location: "center" } },
            });
            await graph.waitForStableFrame();

            const textures = graph
                .getNodes()
                .map((node) => node.label?.labelMesh?.material)
                .map((material) => (material as { diffuseTexture?: unknown } | null | undefined)?.diffuseTexture)
                .filter((texture): texture is LabelTexture => texture instanceof LabelTexture && texture.shrunk);
            assert.strictEqual(textures.length, COUNT, "every label is shown smaller than its drawing");

            for (const texture of textures) {
                const drawing = drawingOf(texture);
                assert.strictEqual(drawing.width * drawing.height, 0, "its drawing holds no pixels");
                const size = texture.getSize();
                assert.isAbove(size.width * size.height, 0, "its size is still the drawing's");

                const before = first.get(texture);
                assert.exists(before);
                texture.getContext();
                assert.deepEqual(pixelsOf(drawing), before, "asked for, it paints the same pixels again");
            }
        } finally {
            graph.dispose();
            container.remove();
        }
    });
});
