/**
 * @file A camera move on a labeled batched graph walks only the meshes a camera can draw (issue #11604).
 *
 * On the batched path a labeled row keeps a hidden anchor mesh (`isVisible` false, no geometry) that its label hangs
 * from. Babylon walked every one of them each time it chose a frame's meshes: their readiness, their world matrix and
 * their level of detail, before it read the flag and moved on. Every camera move thaws the frozen list, so on the
 * 100,000-node heavy-look page each camera or minimap input paid that walk over 100,000 meshes that draw nothing, and
 * a frame took about 500 ms. The scene's list of candidates now leaves hidden meshes out (a hidden source of
 * instances stays in, since its instances are drawn through it).
 *
 * Counted: hidden meshes in the candidate lists Babylon walked over the frames from a camera move until the frame is
 * stable (0; one per labeled row per unfrozen frame before). Unchanged: the frame drawn, against the same graph with
 * the hidden meshes walked as before.
 *
 * A row's anchor is now a scene node, not a mesh (issue #10978), so a labeled row adds no hidden mesh at all; the
 * scene keeps a few hidden meshes of its own, which the walk still leaves out.
 */

import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { afterEach, assert, describe, it } from "vitest";

import { Graph, operationQueueOf } from "../../src/Graph";
import { renderPathDefault } from "../../src/meshes/NodeBatch";
import { assertSameFrame, type CanvasFrame, readCanvas } from "../helpers/whole-canvas";

const NODES = 120;

afterEach(() => {
    renderPathDefault.value = "objects";
});

/** What a camera move drew. */
interface Moved {
    /** Hidden anchors in the candidate lists Babylon walked from the move until stable. */
    anchorsWalked: number;
    /** Hidden anchors in the scene. */
    anchors: number;
    /** Candidate lists asked for over those frames. */
    lists: number;
    frame: CanvasFrame;
}

/**
 * Label every node of a batched grid, move the camera and read what was drawn.
 * @param walkHidden - Hand Babylon every enabled mesh, hidden ones included, as it was handed before.
 * @returns What the move drew.
 */
async function moveCamera(walkHidden: boolean): Promise<Moved> {
    renderPathDefault.value = "batched";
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
                position: { x: (at % 12) * 3, y: Math.floor(at / 12) * 3, z: (at % 5) * 1.2 },
            })),
        );
        await graph.setLayout("fixed");
        await operationQueueOf(graph).waitForCompletion();
        await graph.getSession().styles.add({
            name: "labels",
            target: "node",
            selector: { match: "everything" },
            set: { "node.label": "XRCC2", "node.labelStyle": { location: "top" } },
        });
        await readCanvas(graph);
        assert.equal(graph.rowCounts.batchedNodes, NODES, "every node is drawn by a batch");

        const { scene } = graph;
        const hidden = new Set<AbstractMesh>(scene.meshes.filter((mesh) => !mesh.isVisible && !mesh.hasInstances));
        const narrowed = scene.getActiveMeshCandidates.bind(scene);
        const every = { data: [] as AbstractMesh[], length: 0 };
        let anchorsWalked = 0;
        let lists = 0;
        scene.getActiveMeshCandidates = (): ReturnType<typeof narrowed> => {
            let list = narrowed();
            if (walkHidden) {
                // The list as it was: every enabled mesh a camera's mask can draw, in the scene's order.
                every.data = scene.meshes.filter((mesh) => mesh.layerMask !== 0 && mesh.isEnabled(false));
                every.length = every.data.length;
                list = every;
            }
            lists++;
            for (let i = 0; i < list.length; i++) {
                if (hidden.has(list.data[i])) {
                    anchorsWalked++;
                }
            }
            return list;
        };

        const { position, target } = graph.getCameraState();
        assert.exists(position);
        assert.exists(target);
        await graph.setCameraState({
            position: { x: position.x * 0.9, y: position.y * 0.9 + 2, z: position.z * 0.9 },
            target,
        });
        await graph.waitForStableFrame();
        const frame = await readCanvas(graph);
        return { anchorsWalked, anchors: hidden.size, lists, frame };
    } finally {
        graph.dispose();
        container.remove();
    }
}

describe("a camera move on a labeled batched graph", () => {
    it("walks no hidden anchor mesh, and draws what walking them drew", async () => {
        const narrowed = await moveCamera(false);
        const walked = await moveCamera(true);

        assert.isBelow(narrowed.anchors, NODES, "a labeled row hangs its label from no hidden mesh");
        assert.isAbove(narrowed.anchors, 0, "the scene has hidden meshes to leave out");
        assert.isAbove(narrowed.lists, 0, "frames chose their meshes after the move");
        assert.isAbove(walked.anchorsWalked, 0, "handed every enabled mesh, Babylon walks the hidden ones");
        assert.strictEqual(narrowed.anchorsWalked, 0, "no hidden mesh is walked to choose a frame's meshes");
        assertSameFrame(narrowed.frame, walked.frame, "the move draws the same frame");
    });
});
