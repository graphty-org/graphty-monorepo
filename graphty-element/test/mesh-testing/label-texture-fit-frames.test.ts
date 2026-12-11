/**
 * @file The frames one walk through a scene's labels takes to fit their textures to the screen do not grow with
 * the labels (issue #9364).
 *
 * The walk checked a fixed 256 labels a frame, so it took frames in proportion to the labels, and a graph is not
 * settled until the walk is done. Every one of those frames draws the whole graph, so settling a labeled graph cost
 * labels x graph: 3,000 labeled nodes and 12,000 arrows took 48 seconds where 750 and 3,000 took 5. Counted, never
 * timed: the frames until every label has been asked once.
 */
import { NullEngine, Scene, UniversalCamera, Vector3 } from "@babylonjs/core";
import { assert, describe, it } from "vitest";

import { attachPendingWork, PendingWork } from "../../src/managers/PendingWork";
import {
    fitTexturesToScreen,
    type ScreenFittedTexture,
    TEXTURE_FIT_CHECKS_PER_FRAME,
} from "../../src/meshes/labelTextureFit";
import { assertScalesLinearly } from "../helpers/cost";

/**
 * The frames until every one of `size` labels has been asked whether its texture fits.
 * @param size - How many labels.
 * @returns The frames.
 */
function framesForOneWalk(size: number): number {
    const scene = new Scene(new NullEngine());
    scene.activeCamera = new UniversalCamera("camera", new Vector3(0, 0, -10), scene);
    const asked = new Set<ScreenFittedTexture>();
    const labels = new Set<ScreenFittedTexture>();
    for (let at = 0; at < size; at++) {
        const label: ScreenFittedTexture = {
            fitTextureToScreen: () => {
                asked.add(label);
                return false;
            },
        };
        labels.add(label);
    }

    fitTexturesToScreen(scene, labels);
    let frames = 0;
    while (asked.size < size && frames < size) {
        scene.onBeforeRenderObservable.notifyObservers(scene);
        frames++;
    }

    scene.dispose();
    return frames;
}

describe("fitting label textures to the screen", () => {
    it("takes the same frames for one walk through the labels however many there are", async () => {
        await assertScalesLinearly(framesForOneWalk, {
            sizes: [1024, 4096],
            growth: "constant",
            counter: "frames until every label was checked once",
        });
    });

    /**
     * Orbiting 10,000 labels checked a quarter of them every frame, and every fit is stale a frame later: frames
     * while the camera orbits took 1.2 times as long. A moving frame checks the fixed 256; the walk's quarter waits
     * for the camera to stop.
     */
    it("checks a fixed number of labels a frame while the camera moves, and a quarter once it stops", () => {
        const size = 8192;
        const scene = new Scene(new NullEngine());
        const camera = new UniversalCamera("camera", new Vector3(0, 0, -10), scene);
        scene.activeCamera = camera;
        let checked = 0;
        const labels = new Set<ScreenFittedTexture>();
        for (let at = 0; at < size; at++) {
            labels.add({
                fitTextureToScreen: () => {
                    checked++;
                    return false;
                },
            });
        }

        fitTexturesToScreen(scene, labels);
        const frame = (): number => {
            checked = 0;
            scene.onBeforeRenderObservable.notifyObservers(scene);
            return checked;
        };
        // the first frame sees the camera for the first time
        frame();
        const moving: number[] = [];
        for (let at = 1; at <= 8; at++) {
            camera.position.x = at;
            camera.getViewMatrix(true);
            moving.push(frame());
        }

        const still = [frame(), frame(), frame(), frame(), frame()];
        scene.dispose();

        assert.deepEqual(
            moving,
            moving.map(() => TEXTURE_FIT_CHECKS_PER_FRAME),
            "each moving frame checks the fixed number",
        );
        // the last moving frame already checked 256 of the walk; nothing is redrawn, so one still frame ends it
        assert.deepEqual(
            still,
            [size - TEXTURE_FIT_CHECKS_PER_FRAME, 0, 0, 0, 0],
            "one still frame finishes a walk that redraws nothing",
        );
    });

    /**
     * A still frame's budget counts redraws: a walk that redraws every label is spread over four frames, a quarter
     * each, as before (issue #9364).
     */
    it("redraws at most a quarter of the labels a still frame", () => {
        const size = 8192;
        const scene = new Scene(new NullEngine());
        const camera = new UniversalCamera("camera", new Vector3(0, 0, -10), scene);
        scene.activeCamera = camera;
        let zoom = 0;
        let redrawn = 0;
        const labels = new Set<ScreenFittedTexture>();
        for (let at = 0; at < size; at++) {
            let fittedFor = 0;
            labels.add({
                fitTextureToScreen: () => {
                    if (fittedFor === zoom) {
                        return false;
                    }

                    fittedFor = zoom;
                    redrawn++;
                    return true;
                },
            });
        }

        fitTexturesToScreen(scene, labels);
        const frame = (): number => {
            redrawn = 0;
            scene.onBeforeRenderObservable.notifyObservers(scene);
            return redrawn;
        };
        frame();
        // one zoom, after which every label is fitted for the wrong size
        zoom = 1;
        camera.position.z = -20;
        camera.getViewMatrix(true);
        const moving = frame();
        const still = [frame(), frame(), frame(), frame(), frame()];
        scene.dispose();

        const quarter = size / 4;
        assert.equal(moving, TEXTURE_FIT_CHECKS_PER_FRAME, "the moving frame redraws the fixed number");
        assert.deepEqual(
            still,
            [quarter, quarter, quarter, quarter - TEXTURE_FIT_CHECKS_PER_FRAME, 0],
            "four still frames redraw the rest, a quarter each",
        );
    });

    /**
     * The graph announces a change on every frame while anything is pending, and the sweep starts a walk on the
     * next one. After the frame that uploads every label (issue #10552), such a walk finds every texture fitted;
     * counted in checks it still took four frames, and a capture machine under load drew a frame every 5 to 12
     * seconds, so the 868-label hsk-chars story missed its 30 s wait (issue #11650). Counted: the frames the
     * picture waits on the sweep after one announcement, at that size and ten times it.
     */
    it("settles one frame after a change that leaves every texture fitted, however many labels", () => {
        for (const size of [868, 8680]) {
            const scene = new Scene(new NullEngine());
            scene.activeCamera = new UniversalCamera("camera", new Vector3(0, 0, -10), scene);
            const work = new PendingWork();
            attachPendingWork(scene, work);
            const labels = new Set<ScreenFittedTexture>();
            for (let at = 0; at < size; at++) {
                labels.add({ fitTextureToScreen: () => false });
            }

            fitTexturesToScreen(scene, labels);
            scene.onBeforeRenderObservable.notifyObservers(scene);
            work.viewChanged();
            let frames = 0;
            do {
                scene.onBeforeRenderObservable.notifyObservers(scene);
                frames++;
            } while (work.isPending("label-texture") && frames < size);
            scene.dispose();

            assert.equal(frames, 1, `${String(size)} labels: frames until the sweep no longer holds the picture`);
        }
    });

    /**
     * A label that a pass redraws at one size and the next at another keeps the sweep owed forever: every redraw starts
     * another walk. The wait that gives up names it, with the sizes it flips between, so the next hang says what
     * flipped (issue #11844). A label that settles is no longer named once a walk redraws nothing.
     */
    it("names a label redrawn at alternating sizes in the reason the picture is not final", () => {
        const scene = new Scene(new NullEngine());
        scene.activeCamera = new UniversalCamera("camera", new Vector3(0, 0, -10), scene);
        const work = new PendingWork();
        attachPendingWork(scene, work);
        let flips = 6;
        let whole = false;
        let redrew = false;
        const flipping: ScreenFittedTexture = {
            fitTextureToScreen: () => {
                if (flips === 0) {
                    return false;
                }
                flips--;
                whole = !whole;
                redrew = true;
                return true;
            },
            describeFit: () => (whole ? "label n7 whole" : "label n7 at 76.1 texels per em"),
        };
        // The label after it reads the reason while the walk is under way, as a wait asking then does.
        const reasons: string[] = [];
        const reader: ScreenFittedTexture = {
            fitTextureToScreen: () => {
                reasons.push(work.firstPending()?.reason ?? "");
                return false;
            },
        };
        fitTexturesToScreen(scene, new Set([flipping, reader]));
        // A redrawn label is uploaded again, and the graph announces the change on the next frame, as it does.
        const frame = (): void => {
            if (redrew) {
                redrew = false;
                work.viewChanged();
            }
            scene.onBeforeRenderObservable.notifyObservers(scene);
        };

        for (let at = 0; at < 6; at++) {
            frame();
        }
        const named = reasons.find((reason) => reason.includes("each of the last")) ?? reasons.join(" | ");
        assert.include(named, "label textures are being redrawn for their size on screen");
        assert.include(named, "label n7 whole, then label n7 at 76.1 texels per em, then label n7 whole");

        // A walk that redraws nothing, then the next, after it, no longer names the label.
        frame();
        assert.isFalse(work.isPending("label-texture"), "the sweep settles once the label stops flipping");
        const read = reasons.length;
        work.viewChanged();
        frame();
        assert.isAbove(reasons.length, read, "the reason was read in the next walk");
        assert.notInclude(reasons.at(-1) ?? "", "each of the last");
        scene.dispose();
    });

    /**
     * A label redrawn at the same size on every walk keeps the sweep owed as surely as one that flips, and is named the
     * same way, so a hang says which label it was (issue #11935).
     */
    it("names a label redrawn in each of the last walks at the same size", () => {
        const scene = new Scene(new NullEngine());
        scene.activeCamera = new UniversalCamera("camera", new Vector3(0, 0, -10), scene);
        const work = new PendingWork();
        attachPendingWork(scene, work);
        let redrew = false;
        const reasons: string[] = [];
        const same: ScreenFittedTexture = {
            fitTextureToScreen: () => {
                reasons.push(work.firstPending()?.reason ?? "");
                redrew = true;
                return true;
            },
            describeFit: () => "label n7 at 76.1 texels per em",
        };
        fitTexturesToScreen(scene, new Set([same]));
        for (let at = 0; at < 5; at++) {
            if (redrew) {
                redrew = false;
                work.viewChanged();
            }
            scene.onBeforeRenderObservable.notifyObservers(scene);
        }
        assert.include(
            reasons.at(-1) ?? "",
            "label n7 at 76.1 texels per em, then label n7 at 76.1 texels per em, then label n7 at 76.1 texels per em",
        );
        scene.dispose();
    });

    /**
     * Labels taken away in the middle of a walk -- a labels layer removed while the walk was spread over frames -- left
     * the sweep owed checks of labels no longer there: every frame after started an empty walk, paid nothing, and the
     * frame was never final (issue #11935). Counted: the frames until the sweep is no longer pending.
     */
    it("settles in the next frame when its labels are taken away in the middle of a walk", () => {
        const scene = new Scene(new NullEngine());
        scene.activeCamera = new UniversalCamera("camera", new Vector3(0, 0, -10), scene);
        const work = new PendingWork();
        attachPendingWork(scene, work);
        const labels = new Set<ScreenFittedTexture>();
        let redraws = 0;
        // Each label redraws once, so a still walk of 1,024 spends its redraw budget and is spread over frames.
        for (let at = 0; at < 1024; at++) {
            let fitted = false;
            labels.add({
                fitTextureToScreen: () => {
                    if (fitted) {
                        return false;
                    }
                    fitted = true;
                    redraws++;
                    return true;
                },
            });
        }
        fitTexturesToScreen(scene, labels);
        scene.onBeforeRenderObservable.notifyObservers(scene);
        assert.isAbove(redraws, 0, "the first frame redrew some labels");
        assert.isBelow(redraws, labels.size, "the walk is spread over frames");
        assert.isTrue(work.isPending("label-texture"), "the walk is under way");

        labels.clear();
        work.viewChanged();
        scene.onBeforeRenderObservable.notifyObservers(scene);
        assert.isFalse(work.isPending("label-texture"), "the sweep settled in the frame after its labels went");
        scene.dispose();
    });
});
