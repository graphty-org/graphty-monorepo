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
 */

import { afterEach, assert, describe, it } from "vitest";

import { Graph, operationQueueOf } from "../../src/Graph";
import { LabelAtlas, labelAtlasEnabled } from "../../src/meshes/LabelAtlas";
import { renderPathDefault } from "../../src/meshes/NodeBatch";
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
}

/** Label words of 1 to 40 letters: many widths, so the array gives a page to each of many slot sizes. */
const VARIED_WORDS = 40;

/**
 * Label every node of a grid, some as cards, and read what the frame drew.
 * @param count - Nodes.
 * @param spacing - Grid spacing: smaller draws smaller labels on screen.
 * @param atlas - Whether the atlas is on.
 * @param varied - Give the labels words of many lengths and several letter sizes, rather than one word.
 * @returns What was drawn.
 */
async function labelGrid(count: number, spacing: number, atlas: boolean, varied = false): Promise<Drawn> {
    labelAtlasEnabled.value = atlas;
    renderPathDefault.value = "objects";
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
        const frame = await readCanvas(graph);
        const labelDraws = graph.scene.getActiveMeshes().data.filter((mesh) => mesh.renderingGroupId === 1).length;
        const atlasCounts = LabelAtlas.countsOf(graph.scene);
        const writtenWhileStill = await writtenOverStillFrames(graph);
        return { labelDraws, atlas: atlasCounts, frame, writtenWhileStill };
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

        const off = await labelGrid(400, 3, false);
        assert.strictEqual(off.atlas.labels, 0);
        assert.strictEqual(off.labelDraws, 400, "without the atlas each label is a draw of its own");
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

    it("draws labels in every layer of the array as their own planes drew them", async () => {
        const atlas = await labelGrid(400, 3, true, true);
        const own = await labelGrid(400, 3, false, true);
        assert.isAbove(atlas.atlas.layers, 1, "labels of many sizes fill more than one layer");
        assert.strictEqual(atlas.atlas.labels, 400, "every label is in the atlas");
        assertSameFrame(atlas.frame, own.frame, "a label in any layer draws its own picture");
    });
});
