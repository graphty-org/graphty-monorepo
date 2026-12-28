/**
 * @file A new label's texture is uploaded once, at the pixels the label covers on screen (issue #10018).
 *
 * A label is drawn on a canvas at its font's own pixels and uploaded shrunk to its size on screen (issue #3239). The
 * first upload of a new label was its whole canvas: the size on screen was only worked out later, by the sweep that
 * fits labels a number of them per frame (labelTextureFit), which then uploaded it a second time, shrunk. Labeling
 * 50,000 nodes made full-size textures faster than the sweep shrank them: 5.7 GB of them, until the GPU ran out of
 * memory and the WebGL context was lost.
 *
 * Labels made with the graph, before the camera has framed it, waited for that framing (issue #10552): fitted from the
 * camera's starting place, 50,000 labels came out at 117 texels each, filled the label atlas, uploaded 4 GB of textures
 * of their own beside it, and the first frame lost the WebGL context.
 *
 * Those still owed once the framing is done are uploaded together, in the frame after it: spread over the sweep's frames, the
 * labels uploaded last had no texture while the rest were drawn, and the picture settled a whole walk of the sweep
 * later (on SwiftShader, an 868-label file took ten seconds longer and missed its 30 s wait).
 *
 * Counted, on both render paths: the uploads of each label's texture, the frames they fell in, and the most texture
 * bytes the labels held at once, from the style call to the stable frame. Read from the scene: each label's uploaded texture against the
 * pixels its plane covers, and the two paths' pictures against each other.
 */

import { Matrix, type StandardMaterial, Vector3 } from "@babylonjs/core";
import { afterEach, assert, beforeEach, describe, it } from "vitest";

import { Graph, operationQueueOf } from "../../src/Graph";
import { setMinimumWorkPerFrame } from "../../src/managers/minimumWork";
import { labelAtlasEnabled } from "../../src/meshes/LabelAtlas";
import { LabelTexture } from "../../src/meshes/LabelTexture";
import { TEXTURE_FIT_CHECKS_PER_FRAME } from "../../src/meshes/labelTextureFit";
import { renderPathDefault } from "../../src/meshes/NodeBatch";
import { type CanvasFrame, pixelsOverBar, readCanvas } from "../helpers/whole-canvas";

/** Labeled nodes: more than one frame of the sweep checks (TEXTURE_FIT_CHECKS_PER_FRAME). */
const COUNT = 600;

/** The uploads of each label texture, and the bytes each holds on the GPU now. */
interface Uploads {
    count: Map<LabelTexture, number>;
    live: Map<LabelTexture, number>;
    peak: number;
    /** The engine frames during which a label texture was uploaded. */
    frames: Set<number>;
}

const { update, dispose } = LabelTexture.prototype;

// Each label draws its own plane, which keeps the texture counted here: a label the label atlas draws lets its texture
// go, and a center label is drawn from the atlas since issue #11795.
beforeEach(() => {
    labelAtlasEnabled.value = false;
});

afterEach(() => {
    LabelTexture.prototype.update = update;
    LabelTexture.prototype.dispose = dispose;
    labelAtlasEnabled.value = true;
    renderPathDefault.value = "objects";
});

/**
 * Count every label texture upload from now on, and the bytes label textures hold at once.
 * @returns The running counts.
 */
function countUploads(): Uploads {
    const uploads: Uploads = { count: new Map(), live: new Map(), peak: 0, frames: new Set() };
    const total = (): number => [...uploads.live.values()].reduce((sum, bytes) => sum + bytes, 0);
    LabelTexture.prototype.update = function (this: LabelTexture, ...args: Parameters<LabelTexture["update"]>) {
        update.apply(this, args);
        const uploaded = this.getInternalTexture();
        uploads.count.set(this, (uploads.count.get(this) ?? 0) + 1);
        uploads.live.set(this, uploaded ? uploaded.width * uploaded.height * 4 : 0);
        uploads.peak = Math.max(uploads.peak, total());
        const engine = this.getScene()?.getEngine();
        if (engine) {
            uploads.frames.add(engine.frameId);
        }
    };
    LabelTexture.prototype.dispose = function (this: LabelTexture) {
        uploads.live.delete(this);
        dispose.call(this);
    };
    return uploads;
}

/** The labels' style layer. */
const LABELS = {
    name: "labels",
    target: "node",
    selector: { match: "everything" },
    set: { "node.label": "XRCC2", "node.labelStyle": { location: "center" } },
} as const;

/**
 * Label every node of a grid on one render path.
 * @param path - The render path.
 * @param withLoad - Label the nodes as they are added, before the camera frames them, rather than once drawn.
 * @returns What was uploaded, how many labels are fitted to their pixels on screen, the bytes they hold, and the
 * picture.
 */
async function labelGrid(
    path: "objects" | "batched",
    withLoad = false,
): Promise<{ uploads: Uploads; fitted: number; bytes: number; frame: CanvasFrame }> {
    renderPathDefault.value = path;
    const container = document.createElement("div");
    container.style.width = "640px";
    container.style.height = "480px";
    document.body.appendChild(container);
    const graph = new Graph(container);
    try {
        await graph.init();
        assert.strictEqual(graph.renderPath, path);
        const early = withLoad ? countUploads() : null;
        if (withLoad) {
            await graph.getSession().styles.add(LABELS);
        }
        await graph.addNodes(
            Array.from({ length: COUNT }, (_, at) => ({
                id: `n${String(at)}`,
                position: { x: (at % 30) * 3, y: Math.floor(at / 30) * 3, z: 0 },
            })),
        );
        await graph.setLayout("fixed");
        await operationQueueOf(graph).waitForCompletion();
        await graph.waitForStableFrame();

        const uploads = early ?? countUploads();
        if (!withLoad) {
            await graph.getSession().styles.add(LABELS);
            await graph.waitForStableFrame();
        }

        const { scene } = graph;
        const engine = scene.getEngine();
        const camera = scene.activeCamera;
        assert.isNotNull(camera);
        const viewport = camera.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight());
        let fitted = 0;
        let bytes = 0;
        for (const node of graph.getNodes()) {
            const plane = node.label?.labelMesh;
            assert.exists(plane);
            plane.computeWorldMatrix(true);
            const ys = plane
                .getBoundingInfo()
                .boundingBox.vectorsWorld.map(
                    (corner) =>
                        Vector3.Project(corner, Matrix.IdentityReadOnly, scene.getTransformMatrix(), viewport).y,
                );
            const uploaded = (plane.material as StandardMaterial).diffuseTexture?.getInternalTexture();
            assert.exists(uploaded);
            bytes += uploaded.width * uploaded.height * 4;
            const ratio = uploaded.height / (Math.max(...ys) - Math.min(...ys));
            if (ratio >= 0.85 && ratio <= 1.35) {
                fitted++;
            }
        }

        return { uploads, fitted, bytes, frame: await readCanvas(graph) };
    } finally {
        graph.dispose();
        container.remove();
    }
}

describe("a new label's texture", () => {
    it.each([
        ["added to a graph on screen", false],
        ["made with the graph, before the camera frames it", true],
    ])("is uploaded once, at the pixels it covers on screen, on both render paths: %s", async (_, withLoad) => {
        const frames: CanvasFrame[] = [];
        for (const path of ["objects", "batched"] as const) {
            const { uploads, fitted, bytes, frame } = await labelGrid(path, withLoad);
            frames.push(frame);
            assert.strictEqual(fitted, COUNT, `${path}: every label is uploaded at about the pixels it covers`);
            assert.strictEqual(uploads.count.size, COUNT, `${path}: one texture per label`);
            const again = [...uploads.count.values()].filter((times) => times !== 1).length;
            assert.strictEqual(again, 0, `${path}: labels whose texture was uploaded more than once`);
            // Never more at once than the fitted textures the picture ends with.
            assert.isAtMost(uploads.peak, bytes, `${path}: the most label texture bytes held at once`);
            if (withLoad) {
                // At the sweep's own pace a walk of COUNT labels takes three frames; the labels still owed once the
                // framing is done are uploaded together in the frame after it.
                assert.isBelow(
                    uploads.frames.size,
                    Math.ceil(COUNT / TEXTURE_FIT_CHECKS_PER_FRAME),
                    `${path}: frames the labels made with the graph were uploaded in`,
                );
            }
        }

        const [objects, batched] = frames;
        assert.strictEqual(pixelsOverBar(objects, batched), 0, "the two paths draw the same labels");
    });
});

describe("a label made while a force layout runs", () => {
    it("is uploaded within a few frames of being made, after the camera has framed the graph once", async () => {
        const container = document.createElement("div");
        container.style.width = "640px";
        container.style.height = "480px";
        document.body.appendChild(container);
        // At full speed: the minimum-work mode paints 4 nodes a frame, so the labels of 3,000 nodes are made
        // thousands of frames in, after the layout has settled, and none is made while it runs.
        setMinimumWorkPerFrame(false);
        const graph = new Graph(container);
        try {
            await graph.init();
            await graph.addNodes(Array.from({ length: COUNT * 5 }, (_, at) => ({ id: `n${String(at)}` })));
            await graph.addEdges(
                Array.from({ length: COUNT * 5 - 1 }, (_, at) => ({
                    src: `n${String(at + 1)}`,
                    dst: `n${String(at >> 1)}`,
                })),
            );
            await graph.setLayout("ngraph", { seed: 3 });
            await operationQueueOf(graph).waitForCompletion();

            // Auto-framing follows the layout until it settles; the labels arrive while it moves.
            const uploads = countUploads();
            let frame = 0;
            let firstMade = -1;
            let runningAtFirst = false;
            const textures = (): LabelTexture[] =>
                graph
                    .getNodes()
                    .map((node) => (node.label as unknown as { texture: unknown } | undefined)?.texture)
                    .filter((texture): texture is LabelTexture => texture instanceof LabelTexture);
            const allUploaded = new Promise<number>((resolve) => {
                const watch = graph.scene.onAfterRenderObservable.add(() => {
                    frame++;
                    const all = textures();
                    if (all.length > 0 && firstMade < 0) {
                        firstMade = frame;
                        runningAtFirst = graph.getLayoutManager().layoutEngine?.isSettled !== true;
                    }
                    if (all.length === COUNT * 5 && all.every((texture) => uploads.count.has(texture))) {
                        graph.scene.onAfterRenderObservable.remove(watch);
                        resolve(frame);
                    }
                });
            });
            await graph.getSession().styles.add(LABELS);
            const done = await allUploaded;

            assert.isTrue(runningAtFirst, "the labels were made while the layout ran");
            // At the sweep's pace, 256 a frame while the camera follows the layout, 3,000 labels took 9 frames.
            assert.isAtMost(done - firstMade, 2, "frames from the first label made to every label uploaded");
        } finally {
            graph.dispose();
            container.remove();
        }
    });
});
