/**
 * @file A label whose size on screen sits exactly on the line between shrunk and whole settles after one redraw
 * (issue #11844).
 *
 * The texture sweep uploads a label shrunk for its size on screen, drawn by the label atlas, or whole, drawn by its own
 * plane once its size reaches its canvas's own density. The two were measured from different matrices -- the atlas
 * entry's unturned placement, and the plane's camera-facing world matrix -- which disagree in the last bits (about
 * 4e-8 of the size). A label between the two measures was shrunk by one and made whole by the other, so it went in and
 * out of the atlas on every walk of the sweep, each redraw started another walk, and `waitForStableFrame` never
 * returned: 2,500 labels zoomed in on one node hung for 900 s in CI. Before the fix this label was redrawn in every one
 * of the 12 frames drawn on the line. Counted, not timed: the camera's field of view is bisected until the label sits on
 * the line, and the redraws in the frames drawn there are counted.
 */

import { afterEach, assert, it } from "vitest";

import { Graph } from "../../src/Graph";
import { LabelAtlas } from "../../src/meshes/LabelAtlas";
import { RichTextLabel } from "../../src/meshes/RichTextLabel";

/** Frames drawn at each field of view: enough for the sweep to finish a walk a few times over. */
const FRAMES = 12;

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

it("settles a label on the line between shrunk and whole after at most one redraw", async () => {
    const container = document.createElement("div");
    container.style.width = "480px";
    container.style.height = "320px";
    document.body.appendChild(container);
    const graph = new Graph(container);
    cleanups.push(() => {
        graph.dispose();
        container.remove();
    });
    await graph.init();
    graph.setRenderPath("batched");
    // Nodes far apart, the labeled one zoomed in on, as in label-build-paints-once: a node at the origin seen from the
    // starting camera measures the same either way, to the last bit.
    await graph.addNodes([
        { id: "a", position: { x: 0, y: 0, z: 0 } },
        { id: "b", position: { x: 98, y: 98, z: 0 } },
        { id: "c", position: { x: 50, y: 52, z: 0 } },
    ]);
    await graph.setLayout("fixed", { dim: 3 });
    await graph.getSession().styles.add({
        name: "labels",
        target: "node",
        selector: { match: "ids", nodes: ["c"] },
        set: { "node.label": "label" },
    });
    await graph.waitForStableFrame();
    await graph.zoomToNodes(["c"]);
    await graph.waitForStableFrame();
    graph.engine.stopRenderLoop();

    const labels = RichTextLabel.prototype;
    const fit = labels.fitTextureToScreen;
    let redraws = 0;
    labels.fitTextureToScreen = function (this: RichTextLabel, camera) {
        const redrawn = fit.call(this, camera);
        redraws += redrawn ? 1 : 0;
        return redrawn;
    };
    cleanups.unshift(() => {
        labels.fitTextureToScreen = fit;
    });

    /**
     * Draw frames at a field of view.
     * @param fov - The field of view.
     * @returns Whether the atlas draws the label (it is shrunk), and the redraws in those frames.
     */
    const drawAt = async (fov: number): Promise<{ shrunk: boolean; redraws: number }> => {
        await graph.setCameraState({ fov });
        redraws = 0;
        for (let frame = 0; frame < FRAMES; frame++) {
            graph.update();
            graph.scene.render();
        }
        return { shrunk: LabelAtlas.countsOf(graph.scene).labels === 1, redraws };
    };

    // A narrow view draws the label large, so it is uploaded whole; a wide one draws it small, shrunk.
    let whole = 0.01;
    let shrunk = 2;
    assert.isFalse((await drawAt(whole)).shrunk, "the label drawn large is uploaded whole");
    assert.isTrue((await drawAt(shrunk)).shrunk, "the label drawn small is shrunk");
    // Halved until the two views are as close as numbers get: the label then sits on the line.
    for (let step = 0; step < 64; step++) {
        const middle = (whole + shrunk) / 2;
        if (middle === whole || middle === shrunk) {
            break;
        }
        if ((await drawAt(middle)).shrunk) {
            shrunk = middle;
        } else {
            whole = middle;
        }
    }

    // Each view is entered from the other, so its first frame redraws the label once; after that nothing changes.
    for (const fov of [whole, shrunk, whole, shrunk]) {
        const drawn = await drawAt(fov);
        assert.isAtMost(drawn.redraws, 1, `redraws in ${String(FRAMES)} frames at fov ${String(fov)}`);
    }
});
