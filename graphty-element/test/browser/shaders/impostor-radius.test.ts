/**
 * @file A sphere painted by a node shader is drawn the size and shape of the node (issue #10688). The impostor batch
 * ray-casts a ball at the radius its slot holds; it used to be chosen for any shape named "sphere" and to hold
 * `size / 2`, so a stretched sphere was drawn as a ball, and a sphere rescaled by `node.sizeSpace` kept the radius it
 * was first painted at.
 *
 * Measured in pixels: the run of painted pixels through the node's center, across and up, against the node's drawn
 * shape (its extents) and its drawn radius on screen (`nodeScreenPosition`).
 */

import "../../../src/graphty-element";

import { afterAll, afterEach, assert, beforeAll, describe, it } from "vitest";

import type { Graphty } from "../../../index.js";
import { clearRegisteredShadersForTesting } from "../../../src/catalog/shaderRegistry";
import type { LayerSpec } from "../../../src/catalog/types";
import { operationQueueOf } from "../../../src/Graph";
import { defineShader } from "../../../src/simple/defineShader";
import { pixelAt } from "../../helpers/canvas-pixels";
import { drawnFrames } from "../../helpers/drawn-frames";
import { wheel } from "../../helpers/real-input";

const WIDTH = 400;
const HEIGHT = 300;
const PAINT = "#ff0000";

let element: Graphty | null = null;

/**
 * Whether a pixel is the paint color.
 * @param pixel - r, g, b.
 * @returns True when it is.
 */
function isPaint(pixel: readonly number[]): boolean {
    return pixel[0] > 200 && pixel[1] < 60 && pixel[2] < 60;
}

beforeAll(() => {
    defineShader({
        id: "e10688/flat",
        glsl: "vec4 shade(NodeInput n) { return vec4(n.color.rgb, 1.0); }",
    });
});

afterAll(() => {
    clearRegisteredShadersForTesting();
});

afterEach(() => {
    element?.remove();
    element = null;
});

/**
 * One painted sphere at the origin, in 2D.
 * @param set - The style channels besides the paint.
 * @returns The element.
 */
async function mounted(set: LayerSpec["set"]): Promise<Graphty> {
    const made = document.createElement("graphty-element");
    made.style.display = "block";
    made.style.width = `${String(WIDTH)}px`;
    made.style.height = `${String(HEIGHT)}px`;
    document.body.appendChild(made);
    element = made;
    await made.updateComplete;
    await operationQueueOf(made.graph).waitForCompletion();
    await made.session.data.addNodes([{ id: "a", position: { x: 0, y: 0, z: 0 } }]);
    await made.graph.setLayout("fixed", { dim: 3 });
    await made.setViewMode("2d");
    await made.session.styles.add({
        name: "Painted",
        target: "node",
        selector: { match: "everything" },
        set: { "node.shape": "sphere", "node.color": PAINT, "node.shaders": [{ shader: "e10688/flat" }], ...set },
    });
    await operationQueueOf(made.graph).waitForCompletion();
    await still(made);
    // The shader compiles over several frames: wait until the node's center is drawn in its paint.
    const center = (): { x: number; y: number } => {
        const at = made.nodeScreenPosition("a");
        assert.isDefined(at, "node a is on screen");
        return at;
    };
    let pixel = await pixelAt(made, center());
    for (let i = 0; i < 600 && !isPaint(pixel); i++) {
        pixel = await pixelAt(made, center());
    }

    assert.isTrue(isPaint(pixel), `the node is drawn in its paint, read ${pixel.join(",")}`);
    return made;
}

/**
 * Wait until the camera holds still for a drawn frame and the picture is finished.
 * @param on - The element.
 */
async function still(on: Graphty): Promise<void> {
    const scene = on.graph.getScene();
    const view = (): string => JSON.stringify(scene.activeCamera?.getViewMatrix().asArray());
    let before = "";
    while (before !== view()) {
        before = view();
        await drawnFrames(scene, 2);
        await on.waitForStableFrame();
    }
}

/**
 * The runs of painted pixels through node a's center, across and up, in CSS pixels.
 * @param on - The element.
 * @returns The two runs and the node's drawn radius on screen.
 */
async function paintedSpans(on: Graphty): Promise<{ across: number; up: number; radius: number }> {
    await drawnFrames(on.graph.getScene(), 2);
    const at = on.nodeScreenPosition("a");
    assert.isDefined(at, "node a is on screen");
    const { engine } = on.graph;
    const width = engine.getRenderWidth();
    const height = engine.getRenderHeight();
    const scale = width / WIDTH;
    const read = (await engine.readPixels(0, 0, width, height)) as unknown as Uint8Array;
    const painted = (x: number, y: number): boolean => {
        const at4 = ((height - 1 - y) * width + x) * 4;
        return isPaint([read[at4], read[at4 + 1], read[at4 + 2]]);
    };
    const cx = Math.round(at.x * scale);
    const cy = Math.round(at.y * scale);
    assert.isTrue(painted(cx, cy), "the node's center is painted");
    let across = 0;
    for (let x = 0; x < width; x++) {
        across += painted(x, cy) ? 1 : 0;
    }

    let up = 0;
    for (let y = 0; y < height; y++) {
        up += painted(cx, y) ? 1 : 0;
    }

    return { across: across / scale, up: up / scale, radius: at.radius };
}

describe("a sphere painted by a node shader", () => {
    it("is drawn stretched to its extents, not as a ball of its size", async () => {
        const on = await mounted({ "node.width": 4, "node.height": 1 });
        const { across, up } = await paintedSpans(on);
        assert.closeTo(across / up, 4, 0.4, `drawn ${across.toFixed(1)} across and ${up.toFixed(1)} up`);
    });

    it("keeps its drawn radius through a zoom under screen sizing", async () => {
        const on = await mounted({ "node.sizeSpace": "screen" });
        const center = { x: WIDTH / 2, y: HEIGHT / 2 };
        for (let step = 0; step < 3; step++) {
            await wheel(on, center, -100);
            await drawnFrames(on.graph.getScene(), 1);
        }

        await still(on);
        const { across, up, radius } = await paintedSpans(on);
        assert.closeTo(
            across / 2,
            radius,
            Math.max(1.5, radius * 0.1),
            "the painted ball spans the drawn radius across",
        );
        assert.closeTo(up / 2, radius, Math.max(1.5, radius * 0.1), "and up");
    });
});
