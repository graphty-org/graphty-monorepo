/**
 * @file The first hover after a read of every node's place does no more label work than a later hover (issue #11925).
 *
 * A label drawn from the label atlas keeps the world matrix of the node it hangs from, and reads it again when the
 * node's matrix was computed since. Reading a node's place on screen computes its matrix again, to the same numbers,
 * when the graph root is stale to Babylon (a pick's target computes the root, forced). The next frame that wrote the
 * labels then computed every label's node again: on the 100,000-node heavy-look page, about 50 ms of the first hover
 * after the bench read every node's place, which no later hover paid.
 *
 * Counted: the label nodes' world matrices computed during the first hover and during a later one.
 */

import "../../src/graphty-element";

import { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import { LabelAtlas } from "../../src/meshes/LabelAtlas";
import { labelPlanesOf } from "../../src/meshes/RichTextLabel";
import { hover } from "../helpers/real-input";

const NODES = 400;

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * A batched 3D graph of labeled nodes on a grid, with a hover look, drawn.
 * @returns The element.
 */
async function labeledGraph(): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.style.display = "block";
    element.style.width = "500px";
    element.style.height = "400px";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await element.setViewMode("3d");
    await operationQueueOf(element.graph).waitForCompletion();
    element.graph.setRenderPath("batched");
    const { styles } = element.session;
    await styles.add({
        name: "labels",
        target: "node",
        selector: { match: "everything" },
        set: { "node.label": "XRCC2 kinase" },
    });
    // A hover that recolors the node and rings it, as the bench page's hover look does.
    await styles.add({
        name: "hover look",
        target: "node",
        selector: { match: "state", state: "hovered" },
        set: {
            "node.color": "#ff00ff",
            "node.outerBorderColor": "#ffff00",
            "node.outerBorderWidth": 0.1,
            "node.outerBorderOpacity": 1,
        },
    });
    await element.session.data.addNodes(
        Array.from({ length: NODES }, (_, i) => ({
            id: `n${String(i)}`,
            position: { x: (i % 20) * 2 - 20, y: Math.floor(i / 20) * 2 - 20, z: (i % 3) - 1 },
        })),
    );
    await element.graph.setLayout("fixed", { dim: 3 });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    return element;
}

describe("label atlas, first hover", () => {
    it("computes no more label nodes on the first hover after a read of every place than on a later one (#11925)", async () => {
        const element = await labeledGraph();
        const { graph } = element;
        const { scene } = graph;
        assert.strictEqual(LabelAtlas.countsOf(scene).labels, NODES, "the atlas draws every label");

        // Count each computation of a label's node that gave its matrix a new update flag.
        const nodes = new Set<TransformNode>();
        for (const plane of labelPlanesOf(scene) ?? []) {
            if (plane.parent instanceof TransformNode) {
                nodes.add(plane.parent);
            }
        }
        assert.strictEqual(nodes.size, NODES, "each label hangs from its node");
        let computed = 0;
        for (const node of nodes) {
            const compute = node.computeWorldMatrix.bind(node);
            node.computeWorldMatrix = (...args) => {
                const before = node.worldMatrixFromCache.updateFlag;
                const world = compute(...args);
                if (world.updateFlag !== before) {
                    computed++;
                }
                return world;
            };
        }

        const scaling = scene.getEngine().getHardwareScalingLevel();
        const at = (id: string): { x: number; y: number } => {
            const place = element.nodeScreenPosition(id);
            if (place === undefined) {
                assert.fail(`${id} has a place on screen`);
            }
            return { x: place.x * scaling, y: place.y * scaling };
        };
        const off = { x: 2 * scaling, y: 2 * scaling };
        // The pointer comes in over nothing, and a pick's target computes the graph root.
        await hover(element, off);
        await element.waitForStableFrame();
        // The graph root computed again, forced, to the same numbers, as a pick's target or a framing does: to Babylon
        // every node under it is then out of date. Then a consumer reads every node's place on screen, as the latency
        // bench does to find its targets, which computes each one again.
        scene.getTransformNodeByName("graph-root")?.computeWorldMatrix(true);
        computed = 0;
        for (let i = 0; i < NODES; i++) {
            element.nodeScreenPosition(`n${String(i)}`);
        }
        assert.isAbove(computed, 0, "the read computed label nodes again, to the same numbers");

        const hoverOnce = async (id: string): Promise<number> => {
            const point = at(id);
            computed = 0;
            await hover(element, point);
            assert.strictEqual(element.session.selection.hovered, id, "pointing at a node hovers it");
            await element.waitForStableFrame();
            const counted = computed;
            await hover(element, off);
            await element.waitForStableFrame();
            return counted;
        };

        const first = await hoverOnce("n150");
        const later = await hoverOnce("n250");
        assert.isAtMost(first, later, "the first hover computed no more label nodes than a later one");
    });
});
