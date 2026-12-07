/**
 * @file A layout switch on a labeled graph walks only the meshes a camera can draw (issue #11330).
 *
 * A label the label atlas draws keeps a plane of its own, layer mask 0, that places, declutters and picks it and
 * draws nothing. Babylon still walked every such plane when it chose each frame's meshes: it computed the plane's
 * world matrix (camera-facing, so never cached) and its checks before it read the mask and moved on. On the heavy
 * 10,000-node page that walk was most of the first frame after a switch to the circular layout. The scene's list of
 * candidates left those planes out; since issue #11648 a plane is no mesh at all (a scene node with a size), so no
 * list holds one, and the atlas computes each shown plane's matrix where it reads it.
 *
 * Counted: label planes, and meshes of theirs, in the candidate lists Babylon walked over the frames from the switch
 * until the graph is painted: none, even handed every enabled mesh (one per label per unfrozen frame before #11330).
 * Unchanged: the atlas instances the switch wrote, to the bit, and the frame drawn, against the same graph with every
 * enabled mesh walked.
 */

import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { afterEach, assert, describe, it } from "vitest";

import { Graph, operationQueueOf } from "../../src/Graph";
import { LabelAtlas } from "../../src/meshes/LabelAtlas";
import { LabelPlane } from "../../src/meshes/LabelPlane";
import { renderPathDefault } from "../../src/meshes/NodeBatch";
import { assertSameFrame, type CanvasFrame, readCanvas } from "../helpers/whole-canvas";

const NODES = 150;

afterEach(() => {
    renderPathDefault.value = "objects";
});

/** What a switch drew. */
interface Switched {
    /** Label planes in the candidate lists Babylon walked from the switch until painted. */
    planesWalked: number;
    /** Candidate lists asked for over those frames. */
    lists: number;
    /** The atlas's instance matrices after the switch. */
    matrices: Float32Array;
    frame: CanvasFrame;
}

/**
 * Label every node of a ring of edges, switch it to the circular layout and read what was drawn.
 * @param walkPlanes - Hand Babylon every enabled mesh, label planes included, as it was handed before.
 * @returns What the switch drew.
 */
async function switchLabeled(walkPlanes: boolean): Promise<Switched> {
    renderPathDefault.value = "objects";
    const container = document.createElement("div");
    container.style.width = "640px";
    container.style.height = "480px";
    document.body.appendChild(container);
    const graph = new Graph(container);
    try {
        await graph.setRenderSettings({ onDemand: false }, { skipQueue: true });
        await graph.init();
        await graph.addNodes(
            Array.from({ length: NODES }, (_, at) => ({
                id: `n${String(at)}`,
                position: { x: (at % 15) * 3, y: Math.floor(at / 15) * 3, z: (at % 7) * 1.2 },
            })),
        );
        await graph.addEdges(
            Array.from({ length: NODES }, (_, at) => ({ src: `n${String(at)}`, dst: `n${String((at + 1) % NODES)}` })),
        );
        await graph.setLayout("fixed");
        await operationQueueOf(graph).waitForCompletion();
        await graph.getSession().styles.add({
            name: "labels",
            target: "node",
            selector: { match: "everything" },
            set: { "node.label": "XRCC2 kinase", "node.labelStyle": { location: "top" } },
        });
        await readCanvas(graph);

        const { scene } = graph;
        const labelPlanes = scene.transformNodes.filter((node): node is LabelPlane => node instanceof LabelPlane);
        assert.strictEqual(labelPlanes.length, NODES, "every node has a label plane");
        assert.strictEqual(LabelAtlas.countsOf(scene).labels, NODES, "every label is drawn by the atlas");
        const planes = new Set<unknown>([...labelPlanes, ...labelPlanes.flatMap((plane) => plane.drawn ?? [])]);
        const narrowed = scene.getActiveMeshCandidates.bind(scene);
        const every = { data: [] as AbstractMesh[], length: 0 };
        let planesWalked = 0;
        let lists = 0;
        scene.getActiveMeshCandidates = (): ReturnType<typeof narrowed> => {
            let list = narrowed();
            if (walkPlanes) {
                // The list as it was: every enabled mesh, in the scene's order.
                every.data = scene.meshes.filter((mesh) => mesh.isEnabled(false));
                every.length = every.data.length;
                list = every;
            }
            lists++;
            for (let i = 0; i < list.length; i++) {
                if (planes.has(list.data[i])) {
                    planesWalked++;
                }
            }
            return list;
        };

        await graph.setLayout("circular");
        await operationQueueOf(graph).waitForCompletion();
        const frame = await readCanvas(graph);
        const atlas = LabelAtlas.of(scene) as unknown as { matrices: Float32Array };
        const { drawn } = LabelAtlas.countsOf(scene);
        return { planesWalked, lists, matrices: atlas.matrices.slice(0, drawn * 16), frame };
    } finally {
        graph.dispose();
        container.remove();
    }
}

describe("a layout switch on a labeled graph", () => {
    it("walks no label plane the atlas draws, and draws what walking them drew", async () => {
        const narrowed = await switchLabeled(false);
        const walked = await switchLabeled(true);

        assert.isAbove(narrowed.lists, 0, "frames chose their meshes after the switch");
        assert.strictEqual(walked.planesWalked, 0, "handed every enabled mesh, Babylon finds no label plane in it");
        assert.strictEqual(narrowed.planesWalked, 0, "no label plane is walked to choose a frame's meshes");

        assert.strictEqual(narrowed.matrices.length, NODES * 16, "the atlas drew every label");
        assert.deepEqual(
            new Uint32Array(narrowed.matrices.buffer),
            new Uint32Array(walked.matrices.buffer),
            "every label is placed to the bit where walking its plane placed it",
        );
        assertSameFrame(narrowed.frame, walked.frame, "the switch draws the same frame");
    });
});
