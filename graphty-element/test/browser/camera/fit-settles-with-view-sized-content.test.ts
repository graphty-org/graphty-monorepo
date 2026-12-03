/**
 * @file Zoom-to-fit settles on a finite camera when what it frames grows with the camera's distance.
 *
 * A node sized on screen (`sizeSpace: "screen"`), its rings and its label take the same share of the view at
 * every distance, and with label declutter on every camera move runs a placing pass that remeasures the framed
 * box. The fit kept refitting: on a tall narrow canvas the share times the fit's padding is more than the view,
 * so each refit asked for a camera farther out by a fixed ratio until it reached 1e13 and beyond; elsewhere it
 * bounced between two landings one float32 step apart. Either way `waitForStableFrame()` never resolved
 * (issue #10677).
 */

import "../../../src/graphty-element";

import { afterEach, assert, beforeEach, describe, it } from "vitest";

import type { Graphty } from "../../../index.js";

const NODES = [
    { id: "a", position: { x: 0, y: 0, z: 0 } },
    { id: "b", position: { x: -3.8, y: 1.2, z: -3 } },
    { id: "c", position: { x: 3, y: -1, z: 0 } },
];
const EDGES = [
    { src: "a", dst: "b" },
    { src: "b", dst: "c" },
];

/**
 * The active camera's position and, in 2D, half-width, to the last digit a double holds.
 * @param element - The element.
 * @returns The four numbers.
 */
function cameraOf(element: Graphty): number[] {
    const camera = element.graph.getScene().activeCamera;
    assert.isNotNull(camera);
    const { x, y, z } = camera.globalPosition;
    return [x, y, z, camera.orthoRight ?? 0];
}

describe("zoom-to-fit with content sized for the view and label declutter on", () => {
    let container: HTMLDivElement;
    let element: Graphty;

    beforeEach(() => {
        container = document.createElement("div");
        container.style.width = "200px";
        container.style.height = "800px";
        document.body.appendChild(container);
        element = document.createElement("graphty-element");
        container.appendChild(element);
    });

    afterEach(() => {
        element.remove();
        container.remove();
    });

    for (const dimension of ["3d", "2d"] as const) {
        it(`settles on a finite camera that framing again leaves unchanged (${dimension})`, async () => {
            element.layoutBehavior = { node: { sizeSpace: "screen" } };
            element.labelDeclutter = true;
            element.nodeData = NODES;
            element.edgeData = EDGES;
            await element.session.layout.setDimension(dimension);
            await element.graph.setLayout("fixed", { dim: dimension === "2d" ? 2 : 3 });
            await element.session.styles.add({
                name: "screen nodes with rings and labels",
                target: "node",
                selector: { match: "everything" },
                set: {
                    "node.size": 14,
                    "node.outerBorderWidth": 0.15,
                    "node.outerBorderOffset": 0.2,
                    "node.outerBorderCount": 3,
                    "node.label": "Ab",
                    "node.labelLocation": "top-right",
                    "node.labelMinNodeScreenSize": 20,
                },
            });
            await element.session.styles.settled();
            element.zoomToFit();
            await element.waitForStableFrame();
            const first = cameraOf(element);
            for (const value of first) {
                assert.isTrue(Number.isFinite(value) && Math.abs(value) < 1e4, `camera ${first.join(",")}`);
            }

            await element.waitForStableFrame();
            assert.deepStrictEqual(cameraOf(element), first, "a second wait moved the camera");

            // The same settings switched on a live element with a camera of its own.
            element.labelDeclutter = false;
            element.layoutBehavior = { node: { sizeSpace: "scene" } };
            await element.waitForStableFrame();
            await element.graph.setCameraState(dimension === "2d" ? { zoom: 3 } : { cameraDistance: 5 });
            element.layoutBehavior = { node: { sizeSpace: "screen" } };
            element.labelDeclutter = true;
            element.zoomToFit();
            await element.waitForStableFrame();
            for (const value of cameraOf(element)) {
                assert.isTrue(Number.isFinite(value) && Math.abs(value) < 1e4, `camera ${cameraOf(element).join(",")}`);
            }
        });
    }
});
