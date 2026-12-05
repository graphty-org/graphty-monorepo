/**
 * @file A thin 3D solid's shadow stays behind the solid when the camera looks at it a little off its axis, so no shadow
 * color is drawn inside the solid's fill (issue #10700: the shadow plate kept the depth it was built at while turning to
 * face the camera, and one end of it cut through a thin torus and covered its fill).
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";

const SIZE = 320;
const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * One thin node of a shape, painted red with an opaque green shadow right behind it, in a 3D element of its own.
 * @param shape - The node shape.
 * @returns The element.
 */
async function mounted(shape: string): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.style.display = "block";
    element.style.width = `${String(SIZE)}px`;
    element.style.height = `${String(SIZE)}px`;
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
            "node.shape": shape,
            "node.size": 4,
            "node.depth": 0.05,
            "node.color": "#ff0000",
            "node.shadowOpacity": 1,
            "node.shadowColor": "#00ff00",
        },
    });
    await element.session.data.addNodes([{ id: "n", position: { x: 0, y: 0, z: 0 } }]);
    await element.graph.setLayout("fixed", { dim: 3 });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();

    return element;
}

/**
 * Count the shadow-green pixels drawn inside the node: more than a thin rim in from its edge, where only the fill (in
 * front of a shadow with no offset) can show.
 * @param element - The element.
 * @returns The count, and the fill's pixel count.
 */
async function shadowInFill(element: Graphty): Promise<{ inside: number; fill: number }> {
    await element.waitForStableFrame();
    element.graph.scene.render();
    const { engine } = element.graph;
    const [w, h] = [engine.getRenderWidth(), engine.getRenderHeight()];
    const data = (await engine.readPixels(0, 0, w, h)) as unknown as Uint8Array;
    const at = (x: number, y: number): [number, number, number] => {
        const i = 4 * (y * w + x);
        return [data[i], data[i + 1], data[i + 2]];
    };
    const red = (x: number, y: number): boolean => {
        const [r, g, b] = at(x, y);
        return r > 160 && g < 90 && b < 90;
    };
    const green = (x: number, y: number): boolean => {
        const [r, g, b] = at(x, y);
        return g > 160 && r < 90 && b < 90;
    };
    // the node, fill or shadow, at a pixel; with no offset the shadow is the fill's own outline, so its color can
    // show only on a rim at the edge of the node, never three pixels or more inside it
    const node = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < w && y < h && (red(x, y) || green(x, y));
    const RIM = 3;
    const deep = (x: number, y: number): boolean => {
        for (let dy = -RIM; dy <= RIM; dy++) {
            for (let dx = -RIM; dx <= RIM; dx++) {
                if (!node(x + dx, y + dy)) {
                    return false;
                }
            }
        }
        return true;
    };
    let [inside, fill] = [0, 0];
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            fill += red(x, y) ? 1 : 0;
            inside += green(x, y) && deep(x, y) ? 1 : 0;
        }
    }

    return { inside, fill };
}

describe("a thin solid's shadow stays behind it in 3D (#10700)", () => {
    for (const shape of ["box", "cylinder"]) {
        it(`draws no shadow over a thin ${shape}'s fill seen 7 degrees off axis`, async () => {
            const element = await mounted(shape);
            const distance = 14;
            const tilt = (7 * Math.PI) / 180;
            for (const [x, y] of [
                [Math.sin(tilt), 0],
                [0, Math.sin(tilt)],
                [-Math.sin(tilt), -Math.sin(tilt)],
            ]) {
                await element.setCameraTarget({ x: 0, y: 0, z: 0 });
                await element.setCameraPosition({ x: distance * x, y: distance * y, z: distance * Math.cos(tilt) });
                const { inside, fill } = await shadowInFill(element);
                const view = `(${x.toFixed(3)}, ${y.toFixed(3)})`;

                assert.isAbove(fill, 500, `${shape} from ${view}: the fill drew only ${String(fill)} pixels`);
                assert.strictEqual(inside, 0, `${shape} from ${view}: ${String(inside)} shadow pixels inside the fill`);
            }
        });
    }
});
