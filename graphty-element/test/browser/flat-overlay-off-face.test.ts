/**
 * @file A flat shape's overlay stays in the node's plane in 3D (it is not turned to the camera), so seen near edge-on
 * the line of sight through the node's center leaves the overlay through its side. Built without side walls, the
 * overlay vanished there and the node's border showed at its center (issue #11075).
 */

import "../../src/graphty-element";

import { Matrix, Vector3 } from "@babylonjs/core";
import { afterEach, assert, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";

const WIDTH = 480;
const AT = { x: -3.8, y: 1.2, z: -3 };
const HEIGHT = 360;
const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * A wide flat triangle with a green inside border, a green-gray outer border, an opaque blue overlay and a halo, in a
 * 3D element of its own, placed and seen as the style sweep's case tw-227 draws its node b: off to the side of a camera
 * 76 degrees off the faces' axis, so that node is seen about 88 degrees off its face.
 * @returns The element.
 */
async function mounted(): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.style.display = "block";
    element.style.width = `${String(WIDTH)}px`;
    element.style.height = `${String(HEIGHT)}px`;
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await element.setViewMode("3d");
    await operationQueueOf(element.graph).waitForCompletion();
    await element.session.styles.add({
        name: "probe",
        target: "node",
        selector: { match: "ids", nodes: ["n"] },
        set: {
            "node.unlit": true,
            "node.shape": "triangle",
            "node.size": 1,
            "node.width": 1.6,
            "node.height": 1,
            "node.sizeSpace": "pivot",
            "node.color": "#ff0000",
            "node.borderColor": "#78c800",
            "node.borderWidth": 0.3,
            "node.borderPosition": "inside",
            "node.outerBorderWidth": 0.2,
            "node.outerBorderColor": "#00a000",
            "node.outerBorderOffset": 0.2,
            "node.overlayColor": "#0000ff",
            "node.overlayOpacity": 1,
            "node.overlayPadding": 0.3,
            "node.haloColor": "#ffbe00",
            "node.haloOpacity": 1,
            "node.haloScale": 1.45,
        },
    });
    await element.session.data.addNodes([{ id: "n", position: AT }]);
    await element.graph.setLayout("fixed", { dim: 3 });
    await operationQueueOf(element.graph).waitForCompletion();
    // the node's face looks along -z; from here the line of sight to it lies nearly in its plane, a little in front
    await element.setCameraState(
        { position: { x: 0, y: 13.5803, z: -3.4021 }, target: { x: 0, y: 0, z: 0 } },
        { animate: false },
    );
    await element.waitForStableFrame();

    return element;
}

it("draws a wide flat triangle's overlay over its center seen near edge-on in 3D (#11075)", async () => {
    const element = await mounted();
    element.graph.scene.render();
    const { engine } = element.graph;
    const width = engine.getRenderWidth();
    const height = engine.getRenderHeight();
    const camera = element.graph.scene.activeCamera;
    assert.isNotNull(camera, "a graph that has rendered has an active camera");
    // the node's center on screen, rows counted from the top; readPixels counts them from the bottom
    const at = Vector3.Project(
        new Vector3(AT.x, AT.y, AT.z),
        Matrix.Identity(),
        element.graph.scene.getTransformMatrix(),
        camera.viewport.toGlobal(width, height),
    );
    const data = (await engine.readPixels(
        Math.floor(at.x),
        height - 1 - Math.floor(at.y),
        1,
        1,
    )) as unknown as Uint8Array;
    const [r, g, b] = [data[0], data[1], data[2]];

    // the overlay is pure blue: blue leads red and green by at least 128 of 255 where it wins
    assert.isAbove(b - Math.max(r, g), 128, `center is rgb(${String([r, g, b])}), not the overlay`);
});
