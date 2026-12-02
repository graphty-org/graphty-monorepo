/**
 * @file When the camera keys must NOT move the camera: a key still down when focus leaves the
 * canvas, and a key pressed with a modifier, which is the page's shortcut. Real key presses
 * (test/helpers/real-input.ts), the render loop running, the outcome read from
 * `element.getCameraState()`.
 *
 * Also that a quick tap of a zoom key moves the camera by its whole step, and that the element counts the step's
 * frames as work still to draw (issue #10770).
 *
 * Which way each key moves the camera, and how fast, is in test/interactions/real-input.test.ts
 * and test/browser/2d-camera-controls.test.ts.
 */

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../../index.js";
import { drawnFrames } from "../../helpers/drawn-frames";
import { click, holdKey, releaseHeldKeys, releaseKey } from "../../helpers/real-input";
import { applied, camera, EMPTY, mounted, onCleanup } from "../helpers/mounted-element";

/** More frames than the 8 a single key press owes, so a camera still moving after them is held. */
const PAST_A_TAP = 12;

afterEach(async () => {
    await releaseHeldKeys();
});

/**
 * A mounted element whose canvas a real click has focused, at rest.
 * @param viewMode - The view mode.
 * @returns The element.
 */
async function focused(viewMode: "2d" | "3d"): Promise<Graphty> {
    const element = await mounted(viewMode);
    await click(element, EMPTY);
    await applied(element);
    assert.isTrue(element.graph.canvas.matches(":focus"), "the click focused the canvas");
    return element;
}

/**
 * How far the camera moves over frames past what a tap owes: the largest change in any number
 * `getCameraState()` reports.
 * @param element - The element.
 * @returns The change.
 */
async function movementOverFrames(element: Graphty): Promise<number> {
    const numbers = (): number[] =>
        JSON.stringify(element.getCameraState())
            .match(/-?[\d.]+(e-?\d+)?/g)
            ?.map(Number) ?? [];
    const before = numbers();
    await drawnFrames(element.graph.getScene(), PAST_A_TAP);
    const after = numbers();
    assert.strictEqual(after.length, before.length, "the camera state kept its shape");
    return Math.max(0, ...after.map((n, i) => Math.abs(n - before[i])));
}

describe.each([
    ["2d", "a"],
    ["3d", "a"],
] as const)("in %s, %s held", (viewMode, key) => {
    it("stops moving the camera when focus leaves the canvas", async () => {
        const element = await focused(viewMode);
        const button = document.createElement("button");
        document.body.appendChild(button);
        onCleanup(() => {
            button.remove();
        });

        await holdKey(key);
        await drawnFrames(element.graph.getScene(), PAST_A_TAP);
        const whileHeld = await movementOverFrames(element);
        assert.isAbove(whileHeld, 0, "the held key moved the camera");

        // Focus moves away; the key-up lands on the button, never on the canvas
        button.focus();
        await releaseKey(key);
        await drawnFrames(element.graph.getScene(), PAST_A_TAP);

        // The 2D camera coasts to a stop over many frames; a key still held moves it at full speed
        assert.isBelow(
            await movementOverFrames(element),
            whileHeld / 10,
            "a key let go off the canvas does not keep moving the camera",
        );
    });
});

describe.each([
    ["2d", "Control", "d"],
    ["3d", "Shift", "a"],
] as const)("in %s, %s+%s", (viewMode, modifier, key) => {
    it("is a page shortcut and does not move the camera", async () => {
        const element = await focused(viewMode);
        const before = camera(element);

        await holdKey(modifier);
        await holdKey(key);
        await drawnFrames(element.graph.getScene(), PAST_A_TAP);

        assert.strictEqual(camera(element), before, "the camera did not move");
    });
});

/**
 * How far in the camera is: its distance from its target in 3D, its zoom in 2D, as a log, so a
 * step reads the same at any distance.
 * @param element - The element.
 * @returns The log of the 3D distance, or minus the log of the 2D zoom.
 */
function logDistance(element: Graphty): number {
    const state = element.getCameraState();
    if (state.zoom !== undefined) {
        return -Math.log(state.zoom);
    }

    const p = state.position;
    const t = state.target;
    assert.isDefined(p, "the 3D camera reports its position");
    assert.isDefined(t, "the 3D camera reports its target");
    return Math.log(Math.hypot(p.x - t.x, p.y - t.y, p.z - t.z));
}

describe("a quick tap of a zoom key (W in 3d, = in 2d)", () => {
    it("in 3d, W zooms in by the whole 8-frame step before the next stable frame", async () => {
        const element = await focused("3d");
        const before = logDistance(element);

        await holdKey("w");
        await releaseKey("w");
        await element.waitForStableFrame();

        // 8 frames of keyboardZoomSpeed (0.015): 0.985 ** 8 = 0.886, where one frame is 0.985.
        assert.closeTo(logDistance(element) - before, 8 * Math.log(0.985), 0.01, "the tap zoomed the whole step");
    });

    it("in 2d, = zooms in by the whole 8-frame step before the next stable frame", async () => {
        const element = await focused("2d");
        const before = logDistance(element);

        await holdKey("=");
        await releaseKey("=");
        await element.waitForStableFrame();

        // 8 frames of zoomFactorPerFrame (0.02) with the coast they give: about 0.16, where one
        // frame's push is about 0.02. The coast's share varies a little with the frame rate.
        const step = before - logDistance(element);
        assert.isAbove(step, 0.6 * 8 * 0.02, "the tap zoomed the whole step");
        assert.isBelow(step, 1.5 * 8 * 0.02, "the tap zoomed no more than its step");
    });
});
