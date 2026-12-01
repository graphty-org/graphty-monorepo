/**
 * @file A label that is no longer drawn leaves the label atlas, as a fresh draw of it never enters it (issue #10689).
 *
 * The atlas took a label when its texture was uploaded at its size on screen and let it go only when the label was
 * disposed. Hiding the label's node disabled its plane but kept its entry, so the atlas mesh, its material and its
 * texture array stayed in the scene for labels it drew nowhere, while the same graph drawn fresh with the nodes
 * hidden had no atlas. Counted: the atlas's entries and the scene's `labelAtlas` meshes; read from the canvas: the
 * labels shown again draw what they drew before they were hidden.
 */

import { afterEach, assert, beforeEach, describe, it } from "vitest";

import { Graph, operationQueueOf } from "../../src/Graph";
import { LabelAtlas } from "../../src/meshes/LabelAtlas";
import { assertSameFrame, readCanvas } from "../helpers/whole-canvas";

describe("the label atlas and hidden labels", () => {
    let container: HTMLElement;
    let graph: Graph;

    beforeEach(async () => {
        container = document.createElement("div");
        container.style.width = "480px";
        container.style.height = "360px";
        document.body.appendChild(container);
        graph = new Graph(container);
        await graph.init();
        await graph.addNodes([
            { id: "a", position: { x: -4, y: 0, z: 0 } },
            { id: "b", position: { x: 0, y: 2, z: 0 } },
            { id: "c", position: { x: 4, y: 0, z: 0 } },
        ]);
        await graph.setLayout("fixed");
        await operationQueueOf(graph).waitForCompletion();
    });

    afterEach(() => {
        graph.dispose();
        container.remove();
    });

    const atlasMeshes = (): number => graph.scene.meshes.filter((mesh) => mesh.name === "labelAtlas").length;

    it("lets go of a hidden label, and draws it again when it is shown", async () => {
        const { styles } = graph.getSession();
        await styles.add({
            name: "labels",
            target: "node",
            selector: { match: "everything" },
            set: { "node.label": "XRCC2 kinase", "node.labelStyle": { location: "top" } },
        });
        const shown = await readCanvas(graph);
        assert.strictEqual(LabelAtlas.countsOf(graph.scene).labels, 3, "the atlas draws the three labels");

        const hide = await styles.add({
            name: "hidden",
            target: "node",
            selector: { match: "everything" },
            set: { "node.visible": false },
        });
        await graph.waitForStableFrame();
        assert.strictEqual(LabelAtlas.countsOf(graph.scene).labels, 0, "no hidden label is held by the atlas");
        assert.strictEqual(atlasMeshes(), 0, "the atlas leaves the scene with its last label");

        await styles.remove(hide.id);
        const again = await readCanvas(graph);
        assert.strictEqual(LabelAtlas.countsOf(graph.scene).labels, 3, "the labels shown again are in the atlas");
        assertSameFrame(shown, again, "the labels shown again draw what they drew");
    });

    it("never takes a label whose node is hidden from the start", async () => {
        const { styles } = graph.getSession();
        await styles.add({
            name: "hidden",
            target: "node",
            selector: { match: "everything" },
            set: { "node.visible": false },
        });
        await styles.add({
            name: "labels",
            target: "node",
            selector: { match: "everything" },
            set: { "node.label": "XRCC2 kinase", "node.labelStyle": { location: "top" } },
        });
        await graph.waitForStableFrame();
        assert.strictEqual(LabelAtlas.countsOf(graph.scene).labels, 0, "no hidden label is held by the atlas");
        assert.strictEqual(atlasMeshes(), 0, "no atlas is made for labels drawn nowhere");
    });
});
