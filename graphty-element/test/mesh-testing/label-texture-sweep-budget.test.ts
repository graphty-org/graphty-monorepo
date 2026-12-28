/**
 * @file No one frame of the label texture sweep pays for a whole walk through a large graph's labels (issue #11659).
 *
 * At 100,000 labeled nodes, the first frame after the camera stopped checked every label (each check works out its
 * size on screen), 90 to 115 ms in that one frame after a minimap or camera input. Counted, never timed: the labels
 * checked and redrawn in each frame, and that the walk still reaches every label, so what is finally drawn is the same.
 */
import { NullEngine, Scene, UniversalCamera, Vector3 } from "@babylonjs/core";
import { assert, describe, it } from "vitest";

import {
    fitTexturesToScreen,
    type ScreenFittedTexture,
    TEXTURE_FIT_CHECKS_PER_FRAME,
    TEXTURE_FIT_STILL_CHECKS_PER_FRAME,
    TEXTURE_FIT_STILL_REDRAWS_PER_FRAME,
} from "../../src/meshes/labelTextureFit";

const SIZE = 100_000;

/** The labels checked and redrawn in each still frame after one zoom, until the walk is done. */
interface StillFrames {
    checked: number[];
    redrawn: number[];
    /** Labels whose texture is fitted for the camera's final place. */
    fitted: number;
}

/**
 * Zoom once and count each still frame's work until every label has been asked again.
 * @param redraws - Whether the zoom leaves every label's texture fitted for the wrong size.
 * @returns The counts.
 */
function stillFramesAfterZoom(redraws: boolean): StillFrames {
    const scene = new Scene(new NullEngine());
    const camera = new UniversalCamera("camera", new Vector3(0, 0, -10), scene);
    scene.activeCamera = camera;
    let zoom = 0;
    let checked = 0;
    let redrawn = 0;
    const fittedFor: number[] = Array.from({ length: SIZE }, () => 0);
    const labels = new Set<ScreenFittedTexture>();
    for (let at = 0; at < SIZE; at++) {
        labels.add({
            fitTextureToScreen: () => {
                checked++;
                const wanted = redraws ? zoom : 0;
                if (fittedFor[at] === wanted) {
                    return false;
                }

                fittedFor[at] = wanted;
                redrawn++;
                return true;
            },
        });
    }

    fitTexturesToScreen(scene, labels);
    const frame = (): void => {
        checked = 0;
        redrawn = 0;
        scene.onBeforeRenderObservable.notifyObservers(scene);
    };
    // The first frames see the camera for the first time and finish the walk a new sweep starts with.
    for (let at = 0; at < SIZE; at += TEXTURE_FIT_STILL_CHECKS_PER_FRAME) {
        frame();
    }

    zoom = 1;
    camera.position.z = -20;
    camera.getViewMatrix(true);
    frame();
    const result: StillFrames = { checked: [], redrawn: [], fitted: 0 };
    let total = TEXTURE_FIT_CHECKS_PER_FRAME;
    while (total < SIZE) {
        frame();
        result.checked.push(checked);
        result.redrawn.push(redrawn);
        total += checked;
        if (checked === 0) {
            break;
        }
    }

    scene.dispose();
    const wanted = redraws ? zoom : 0;
    result.fitted = fittedFor.filter((fit) => fit === wanted).length;
    return result;
}

describe("the label texture sweep at 100,000 labels", () => {
    it("checks at most a fixed number of labels in any still frame, and still reaches every label", () => {
        const { checked, redrawn, fitted } = stillFramesAfterZoom(false);

        assert.isAtMost(Math.max(...checked), TEXTURE_FIT_STILL_CHECKS_PER_FRAME, "labels checked in one still frame");
        assert.equal(Math.max(...redrawn), 0, "nothing needed redrawing");
        assert.equal(
            checked.reduce((sum, n) => sum + n, 0),
            SIZE - TEXTURE_FIT_CHECKS_PER_FRAME,
            "the still frames check every label the moving frame left",
        );
        assert.equal(fitted, SIZE, "every label is fitted");
    });

    it("redraws at most a fixed number of labels in any still frame, and fits every label in the end", () => {
        const { checked, redrawn, fitted } = stillFramesAfterZoom(true);

        assert.isAtMost(Math.max(...checked), TEXTURE_FIT_STILL_CHECKS_PER_FRAME, "labels checked in one still frame");
        assert.isAtMost(Math.max(...redrawn), TEXTURE_FIT_STILL_REDRAWS_PER_FRAME, "labels redrawn in one still frame");
        assert.equal(fitted, SIZE, "every label is fitted for the final zoom");
    });
});
