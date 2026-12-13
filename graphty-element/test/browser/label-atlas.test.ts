/**
 * @file Labels drawn in one draw, whatever their number, and drawn as each label's own plane drew them (issue #10230).
 *
 * Each label was a plane with its own material and texture, so 10,000 labeled nodes put 10,000 meshes in Babylon's
 * transparent pass, sorted and drawn one by one: about 100 ms of every frame, which every input then waited for. A
 * label shrunk for its size on screen is now drawn from the scene's label atlas (meshes/LabelAtlas.ts).
 *
 * Counted: the meshes the label group draws, at two graph sizes. Read from the canvas: the same labels drawn by the
 * atlas and by their own planes (the atlas turned off), within one level in every channel, in one layer of the array
 * and across several. Labels of many sizes take a page each per size, and json-cyjs-tokyo's 1,803 labels filled 16
 * layers: read through the sampler, labels there were drawn as black boxes on CI's SwiftShader, a different set on
 * each load as the order labels arrived in (and so their slots) changed, until the atlas read its texels itself
 * (issue #10632) -- the graph-io-fidelity story cyjs-tokyo, two renders, two pictures (issue #10620).
 *
 * A camera move turns every label to face the camera; the atlas turns them itself, computing no label's world matrix,
 * and sorts them natively, and the texture sweep refits them from the same unturned matrices (issue #11659): counted,
 * and the turned frame read against the labels' own planes.
 *
 * The atlas keeps no label's canvas (issue #10552): each shrunk copy holds no pixels once the atlas has them, and an
 * atlas that grows copies its layers on the GPU, so the labels it held are drawn as before.
 */

import { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import { afterEach, assert, describe, it } from "vitest";

import { Graph, operationQueueOf } from "../../src/Graph";
import { LabelAtlas, labelAtlasEnabled } from "../../src/meshes/LabelAtlas";
import { LabelTexture } from "../../src/meshes/LabelTexture";
import { renderPathDefault } from "../../src/meshes/NodeBatch";
import { labelPlanesOf } from "../../src/meshes/RichTextLabel";
import { assertSameFrame, type CanvasFrame, readCanvas } from "../helpers/whole-canvas";

afterEach(() => {
    labelAtlasEnabled.value = true;
    renderPathDefault.value = "objects";
});

/** What one labeled graph drew. */
interface Drawn {
    /** Meshes drawn in the label group (rendering group 1) in the last frame. */
    labelDraws: number;
    /** Labels the atlas holds, the instances it drew, the instances it wrote in all, and its layers. */
    atlas: ReturnType<typeof LabelAtlas.countsOf>;
    /** Instances the atlas wrote over ten frames of the still, frozen scene. */
    writtenWhileStill: number;
    frame: CanvasFrame;
    /** Pixels the shrunk labels' copies hold, in all, and how many shrunk labels there are. */
    copyPixels: number;
    shrunk: number;
    /** Label materials in the scene: only a label its own plane draws has one (issue #10978). */
    labelMaterials: number;
    /**
     * Over a camera turn and the frames that settle it, when asked for: label world matrices the atlas computed, world
     * matrices computed on any label plane by anything, and instances the atlas wrote.
     */
    turning: { computed: number; planeMatrices: number; written: number; parentMatrices: number; staleParents: number };
}

/** Label words of 1 to 40 letters: many widths, so the array gives a page to each of many slot sizes. */
const VARIED_WORDS = 40;

/**
 * Label every node of a grid, some as cards, and read what the frame drew.
 * @param count - Nodes.
 * @param spacing - Grid spacing: smaller draws smaller labels on screen.
 * @param atlas - Whether the atlas is on.
 * @param varied - Give the labels words of many lengths and several letter sizes, rather than one word.
 * @param grow - Grow the atlas by a layer once every label is in it, before the frame is read.
 * @param turn - Turn the camera about the graph once every label is drawn, before the frame is read.
 * @param batched - Draw the nodes on the batched path, where a label hangs from a hidden anchor.
 * @returns What was drawn.
 */
async function labelGrid(
    count: number,
    spacing: number,
    atlas: boolean,
    varied = false,
    grow = false,
    turn = false,
    batched = false,
): Promise<Drawn> {
    labelAtlasEnabled.value = atlas;
    renderPathDefault.value = batched ? "batched" : "objects";
    const container = document.createElement("div");
    container.style.width = "640px";
    container.style.height = "480px";
    document.body.appendChild(container);
    const graph = new Graph(container);
    try {
        // Drawn every frame, as the element draws by default: the still frames are what is counted.
        await graph.setRenderSettings({ onDemand: false }, { skipQueue: true });
        await graph.init();
        await graph.addNodes(
            Array.from({ length: count }, (_, at) => ({
                id: `n${String(at)}`,
                // Rows at different depths, so labels overlap and their order matters.
                position: { x: (at % 20) * spacing, y: Math.floor(at / 20) * spacing, z: (at % 7) * spacing * 0.4 },
            })),
        );
        await graph.setLayout("fixed");
        await operationQueueOf(graph).waitForCompletion();
        const { styles } = graph.getSession();
        await styles.add({
            name: "labels",
            target: "node",
            selector: { match: "everything" },
            set: { "node.label": "XRCC2 kinase", "node.labelStyle": { location: "top" } },
        });
        await styles.add({
            name: "cards",
            target: "node",
            selector: {
                match: "ids",
                nodes: Array.from({ length: Math.ceil(count / 3) }, (_, at) => `n${String(at * 3)}`),
            },
            set: { "node.labelStyle": { location: "top", background: "#203a80", color: "#ffffff", padding: 4 } },
        });
        if (varied) {
            for (let words = 1; words <= VARIED_WORDS; words++) {
                await styles.add({
                    name: `words ${String(words)}`,
                    target: "node",
                    selector: {
                        match: "ids",
                        nodes: Array.from(
                            { length: Math.ceil((count - words + 1) / VARIED_WORDS) },
                            (_, at) => `n${String(at * VARIED_WORDS + words - 1)}`,
                        ),
                    },
                    set: {
                        "node.label": "K".repeat(words),
                        "node.labelStyle": { location: "top", letterSize: 0.4 + (words % 4) * 0.3 },
                    },
                });
            }
        }
        if (grow) {
            await readCanvas(graph);
            const held = LabelAtlas.of(graph.scene) as unknown as { grow(layers: number): void };
            held.grow(2);
        }
        const turning = { computed: 0, planeMatrices: 0, written: 0, parentMatrices: 0, staleParents: 0 };
        if (turn) {
            await readCanvas(graph);
            const parents = new Set<TransformNode>();
            let counting = true;
            for (const plane of labelPlanesOf(graph.scene) ?? []) {
                const compute = plane.computeWorldMatrix.bind(plane);
                plane.computeWorldMatrix = (...args) => {
                    turning.planeMatrices++;
                    return compute(...args);
                };
                if (plane.parent instanceof TransformNode) {
                    parents.add(plane.parent);
                }
            }
            // The graph root computed again, forced, to the same numbers, as a pick's target or a framing does: to
            // Babylon every node under it is then out of date (issue #11667).
            graph.scene.getTransformNodeByName("graph-root")?.computeWorldMatrix(true);
            for (const parent of parents) {
                if (!parent.isSynchronized()) {
                    turning.staleParents++;
                }
                const compute = parent.computeWorldMatrix.bind(parent);
                parent.computeWorldMatrix = (...args) => {
                    const before = parent.worldMatrixFromCache.updateFlag;
                    const world = compute(...args);
                    if (counting && world.updateFlag !== before) {
                        turning.parentMatrices++;
                    }
                    return world;
                };
            }
            const before = LabelAtlas.countsOf(graph.scene);
            const { position, target } = graph.getCameraState();
            if (!position || !target) {
                throw new Error("the camera has no position to turn from");
            }
            // About the target, a quarter turn sideways and up a little, at the same distance.
            const dx = position.x - target.x;
            const dz = position.z - target.z;
            await graph.setCameraState({
                position: { x: target.x + dz, y: position.y + spacing * 4, z: target.z - dx },
                target,
            });
            await readCanvas(graph);
            const after = LabelAtlas.countsOf(graph.scene);
            turning.computed = after.computed - before.computed;
            counting = false;
            turning.written = after.written - before.written;
        }
        const frame = await readCanvas(graph);
        const shrunkTextures = graph.scene.textures.filter(
            (texture): texture is LabelTexture => texture instanceof LabelTexture && texture.shrunk,
        );
        const copyPixels = shrunkTextures.reduce((sum, texture) => {
            const shown = (texture as unknown as { _canvas: { width: number; height: number } })._canvas;
            return sum + shown.width * shown.height;
        }, 0);
        const labelDraws = graph.scene.getActiveMeshes().data.filter((mesh) => mesh.renderingGroupId === 1).length;
        const atlasCounts = LabelAtlas.countsOf(graph.scene);
        const labelMaterials = graph.scene.materials.filter((material) =>
            material.name.startsWith("richTextMaterial_"),
        ).length;
        const writtenWhileStill = await writtenOverStillFrames(graph);
        return {
            labelDraws,
            atlas: atlasCounts,
            frame,
            writtenWhileStill,
            copyPixels,
            shrunk: shrunkTextures.length,
            labelMaterials,
            turning,
        };
    } finally {
        graph.dispose();
        container.remove();
    }
}

/**
 * Wait for the still graph's list of active meshes to freeze, then count the instances the atlas writes over ten
 * frames drawn frozen.
 * @param graph - The graph, drawn and still.
 * @returns Instances written.
 */
async function writtenOverStillFrames(graph: Graph): Promise<number> {
    const { scene } = graph;
    const frozen = (): boolean => (scene as unknown as { _activeMeshesFrozen: boolean })._activeMeshesFrozen;
    let before = 0;
    let frozenRenders = 0;
    await new Promise<void>((resolve) => {
        const observer = scene.onAfterRenderObservable.add(() => {
            if (!frozen()) {
                frozenRenders = 0;
                return;
            }
            // The first frozen render is the one whose instances stand; count the ten after it.
            if (frozenRenders === 0) {
                before = LabelAtlas.countsOf(scene).written;
            }
            frozenRenders++;
            if (frozenRenders > 10) {
                scene.onAfterRenderObservable.remove(observer);
                resolve();
            }
        });
    });
    return LabelAtlas.countsOf(scene).written - before;
}

describe("the label atlas", () => {
    it("draws every shrunk label in one draw, however many there are", async () => {
        const small = await labelGrid(100, 3, true);
        const large = await labelGrid(400, 3, true);
        assert.strictEqual(small.atlas.labels, 100, "every label of 100 is in the atlas");
        assert.strictEqual(large.atlas.labels, 400, "every label of 400 is in the atlas");
        assert.strictEqual(small.labelDraws, 1, "100 labels: one draw in the label group");
        assert.strictEqual(large.labelDraws, 1, "400 labels: one draw in the label group");
        assert.strictEqual(small.writtenWhileStill, 0, "a still scene rewrites no instance");
        assert.strictEqual(large.writtenWhileStill, 0, "a still scene rewrites no instance, however many labels");
        assert.strictEqual(large.labelMaterials, 0, "a label the atlas draws builds no material of its own");

        const off = await labelGrid(400, 3, false);
        assert.strictEqual(off.atlas.labels, 0);
        assert.strictEqual(off.labelDraws, 400, "without the atlas each label is a draw of its own");
        assert.strictEqual(off.labelMaterials, 400, "and draws with a material of its own");
    });

    it("keeps no label's pixels on the CPU, and draws the same labels after it grows", async () => {
        const grown = await labelGrid(200, 3, true, false, true);
        const own = await labelGrid(200, 3, false);
        // A label the atlas holds lets its texture go, its canvas with it (issue #11648).
        assert.strictEqual(grown.shrunk, 0, "no label the atlas draws keeps a texture");
        assert.strictEqual(grown.copyPixels, 0, "no shrunk copy holds pixels once the atlas has them");
        assert.isAbove(own.copyPixels, 0, "a label drawn on its own plane keeps the copy its texture reads");
        assert.strictEqual(grown.atlas.labels, 200);
        assertSameFrame(grown.frame, own.frame, "the grown atlas draws the labels it held");
    });

    for (const [name, count, spacing] of [
        ["small labels", 200, 3],
        ["labels at their fewest texels per em", 200, 12],
        ["a few large labels", 8, 3],
    ] as const) {
        it(`draws ${name} as their own planes drew them`, async () => {
            const atlas = await labelGrid(count, spacing, true);
            const own = await labelGrid(count, spacing, false);
            assert.isAbove(atlas.atlas.drawn, 0, "the atlas drew labels");
            assertSameFrame(atlas.frame, own.frame, "the atlas draws the labels' own pictures");
        });
    }

    it("turns its labels with the camera without computing their world matrices, as their own planes turned", async () => {
        const atlas = await labelGrid(200, 3, true, false, false, true);
        const own = await labelGrid(200, 3, false, false, false, true);
        assert.isAbove(atlas.turning.written, 0, "the turn wrote the labels again");
        assert.strictEqual(atlas.turning.computed, 0, "the atlas computed no label's world matrix");
        assert.strictEqual(atlas.turning.planeMatrices, 0, "nor did anything else, refitting the labels included");

        assert.isAbove(own.turning.planeMatrices, 0, "labels drawn on their own planes are computed, as Babylon does");
        assert.strictEqual(atlas.atlas.labels, 200, "every label is in the atlas");
        assertSameFrame(atlas.frame, own.frame, "the turned labels are drawn as their own planes drew them");
    });

    it("turns batched labels without computing again the nodes they hang from, after the graph root was", async () => {
        const atlas = await labelGrid(200, 3, true, false, false, true, true);
        const own = await labelGrid(200, 3, false, false, false, true, true);
        assert.strictEqual(atlas.turning.staleParents, 200, "the root's forced compute left every label's node stale");
        assert.strictEqual(
            atlas.turning.parentMatrices,
            0,
            "no node's matrix was computed again: the root's numbers had not changed",
        );
        assert.isAbove(atlas.turning.written, 0, "the turn wrote the labels again");
        assertSameFrame(atlas.frame, own.frame, "the turned labels are drawn as their own planes drew them");
    });

    it("draws labels in every layer of the array as their own planes drew them", async () => {
        const atlas = await labelGrid(400, 3, true, true);
        const own = await labelGrid(400, 3, false, true);
        assert.isAbove(atlas.atlas.layers, 1, "labels of many sizes fill more than one layer");
        assert.strictEqual(atlas.atlas.labels, 400, "every label is in the atlas");
        assertSameFrame(atlas.frame, own.frame, "a label in any layer draws its own picture");
    });
});
