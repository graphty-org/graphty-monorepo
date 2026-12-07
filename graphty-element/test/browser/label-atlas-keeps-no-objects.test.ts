/**
 * @file A label the label atlas draws keeps no Babylon mesh, no scene node and no texture of its own (issue #11648).
 *
 * Every label was a plane mesh with its own geometry, and a canvas and a texture the atlas copied from and then kept:
 * about 13 KB of heap a label, more than half of what a labeled node cost, for objects nothing drew. The plane is now
 * no scene node at all, only its place and size (a scene node still cost about 2.5 KB a label), and the texture is let
 * go once the atlas holds its drawing, so labeling a graph adds no mesh, no label scene node and no texture per label.
 * Counted on the scene's own lists, at two sizes: what labeling adds may not grow with
 * the labels. A lost WebGL context empties the atlas, and a label with no texture has nothing Babylon would rebuild, so
 * each one is painted into the atlas again when the context comes back.
 */
import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import { LabelAtlas } from "../../src/meshes/LabelAtlas";
import { labelPlanesOf } from "../../src/meshes/LabelPlane";
import { contextOf } from "../helpers/webgl-context";

afterEach(() => {
    document.body.replaceChildren();
});

/**
 * Wait until everything asked of the element is drawn.
 * @param element - The element.
 */
async function settled(element: Graphty): Promise<void> {
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForSettled();
    await element.waitForStableFrame();
}

/** What labeling a graph added to its scene. */
interface Added {
    element: Graphty;
    meshes: number;
    textures: number;
    planes: number;
    drawnPlanes: number;
    planeNodes: number;
}

/**
 * Load n nodes on a fixed scatter, far enough apart that every label is drawn small, then label every one.
 * @param nodes - How many nodes.
 * @returns What the labels added.
 */
async function labelAll(nodes: number): Promise<Added> {
    const element = document.createElement("graphty-element");
    element.renderPath = "batched";
    element.layout = "fixed";
    element.style.cssText = "display:block;width:640px;height:480px";
    document.body.appendChild(element);
    await element.updateComplete;
    await settled(element);

    const side = 4 * Math.sqrt(nodes);
    const positions = new Float32Array(3 * nodes);
    for (let row = 0; row < nodes; row++) {
        positions[3 * row] = ((row * 0.618_034) % 1) * side;
        positions[3 * row + 1] = ((row * 0.414_214) % 1) * side;
    }
    await element.session.data.importColumns({
        nodeCount: nodes,
        sources: new Uint32Array(0),
        targets: new Uint32Array(0),
        positions,
    });
    await settled(element);
    const { scene } = element.graph;
    const meshes = scene.meshes.length;
    const textures = scene.textures.length;

    await element.session.styles.add({
        name: "labels",
        target: "node",
        selector: { match: "everything" },
        encode: { "node.label": { by: "data.id", scale: "passthrough" } },
    } as never);
    await settled(element);

    const planes = [...(labelPlanesOf(scene) ?? [])];
    return {
        element,
        meshes: scene.meshes.length - meshes,
        textures: scene.textures.length - textures,
        planes: planes.length,
        drawnPlanes: planes.filter((plane) => plane.drawn !== null).length,
        planeNodes: scene.transformNodes.filter((node) => node.name.startsWith("richTextPlane_")).length,
    };
}

describe("labels the label atlas draws", () => {
    it("add no mesh, no scene node and no texture per label", async () => {
        const small = await labelAll(200);
        document.body.replaceChildren();
        const large = await labelAll(800);

        assert.strictEqual(small.planes, 200, "every node has a label plane");
        assert.strictEqual(large.planes, 800, "every node has a label plane");
        assert.strictEqual(large.drawnPlanes, small.drawnPlanes, "no plane of a node label has a mesh of its own");
        assert.strictEqual(large.meshes, small.meshes, "labeling adds no mesh per label");
        assert.strictEqual(large.planeNodes, 0, "no plane of a node label is a scene node");
        assert.strictEqual(large.textures, small.textures, "labeling keeps no texture per label");
    });

    it("are painted into the atlas again after a lost context comes back", async () => {
        const { element } = await labelAll(200);
        const scene = element.graph.getScene();
        const before = LabelAtlas.countsOf(scene);
        assert.strictEqual(before.labels, 200, "the atlas draws every label");

        const lost = new Promise<void>((resolve) => {
            element.addEventListener(
                "render-lost",
                () => {
                    resolve();
                },
                { once: true },
            );
        });
        const extension = contextOf(element.graph).getExtension("WEBGL_lose_context");
        assert.isNotNull(extension);
        extension.loseContext();
        await lost;
        await element.restartRenderer();
        await element.waitForStableFrame();

        const after = LabelAtlas.countsOf(scene);
        assert.strictEqual(after.labels, 200, "the atlas still draws every label");
        assert.isAtLeast(after.uploads - before.uploads, 200, "every label is copied into the atlas again");
    });
});
