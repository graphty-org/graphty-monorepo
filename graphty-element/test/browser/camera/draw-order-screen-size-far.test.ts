/**
 * @file A 2D node drawn at screen size keeps its body when the reader zooms far out, with or without
 * `node.drawOrder` (#10679). "screen" scales the node by the zoom (x40 at an orthographic
 * half-height of 1000); a depth scaled with it put the front of the sphere, and a draw order's
 * flattened front face, behind the camera's near plane, so a ring of the body was drawn without
 * a draw order and nothing with one.
 *
 * Measured as the count of canvas pixels that differ from the empty frame's, against the disc the
 * node's screen radius covers.
 */

import "../../../src/graphty-element";

import { afterEach, assert, beforeEach, describe, it } from "vitest";

import type { Graphty } from "../../../index.js";
import { drawnFrames } from "../../helpers/drawn-frames";

const WIDTH = 480;
const HEIGHT = 360;
const HALF = 1000;

describe("draw order at screen size, zoomed far out", () => {
    let container: HTMLDivElement;
    let element: Graphty;

    beforeEach(async () => {
        container = document.createElement("div");
        container.style.width = `${String(WIDTH)}px`;
        container.style.height = `${String(HEIGHT)}px`;
        document.body.appendChild(container);
        element = document.createElement("graphty-element");
        container.appendChild(element);
        await element.setViewMode("2d");
        await element.waitForStableFrame();
    });

    afterEach(() => {
        container.remove();
    });

    /**
     * Read the drawn frame.
     * @returns Its pixels, RGBA.
     */
    async function frame(): Promise<Uint8Array> {
        await element.waitForStableFrame();
        await drawnFrames(element.graph.getScene(), 1);
        const { engine } = element.graph;
        element.graph.scene.render();
        return new Uint8Array(
            (await engine.readPixels(0, 0, engine.getRenderWidth(), engine.getRenderHeight())).buffer,
        );
    }

    /**
     * The pixels that differ from the empty frame.
     * @param empty - The empty frame.
     * @param drawn - The frame with the node.
     * @returns How many.
     */
    function ink(empty: Uint8Array, drawn: Uint8Array): number {
        let count = 0;
        for (let i = 0; i < drawn.length; i += 4) {
            if (
                Math.abs(drawn[i] - empty[i]) +
                    Math.abs(drawn[i + 1] - empty[i + 1]) +
                    Math.abs(drawn[i + 2] - empty[i + 2]) >
                24
            ) {
                count++;
            }
        }

        return count;
    }

    it("draws the same body with drawOrder 50 as without", async () => {
        const empty = await frame();
        await element.graph.addNodes([{ id: "a", position: { x: 0, y: 0, z: 0 } }]);
        await element.graph.setLayout("fixed", { dim: 2 });
        await element.session.styles.add({
            name: "screen",
            target: "node",
            selector: { match: "everything" },
            set: { "node.sizeSpace": "screen", "node.color": "#ff0000" },
        });
        await element.graph.waitForSettled();
        await element.session.styles.settled();
        await element.waitForStableFrame();
        await element.setCameraState(
            {
                orthoLeft: (-HALF * WIDTH) / HEIGHT,
                orthoRight: (HALF * WIDTH) / HEIGHT,
                orthoTop: HALF,
                orthoBottom: -HALF,
                pan: { x: 0, y: 0 },
            },
            { animate: false },
        );
        const plain = ink(empty, await frame());
        const radius = element.nodeScreenPosition("a")?.radius ?? 0;
        assert.isAbove(radius, 3, "the node is drawn at its screen size");
        // the disc the node's screen radius covers, give or take its antialiased rim
        const disc = Math.PI * radius ** 2;
        assert.closeTo(plain, disc, 2 * Math.PI * radius + 2, `the whole body is drawn (${String(plain)} px)`);

        await element.session.styles.add({
            name: "order",
            target: "node",
            selector: { match: "everything" },
            set: { "node.drawOrder": 50 },
        });
        await element.session.styles.settled();
        const ordered = ink(empty, await frame());
        assert.closeTo(ordered, plain, plain * 0.02, "drawOrder 50 draws the same body");
    });
});
