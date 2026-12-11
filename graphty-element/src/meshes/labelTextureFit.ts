import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { Scene } from "@babylonjs/core/scene.js";

import { pendingWorkOf } from "../managers/PendingWork";
import type { GraphSceneMetadata } from "../types/sceneMetadata";
import { FrameRoster } from "./FrameRoster";

/** A label whose texture can be redrawn at the pixels it covers on screen. */
export interface ScreenFittedTexture {
    /**
     * Redraw the texture when it no longer matches the label's size on screen.
     * @param camera - The camera the frame is drawn from.
     * @returns True when it was redrawn.
     */
    fitTextureToScreen(camera: Camera): boolean;
    /**
     * The label and the size its texture was last fitted to, for the message of a wait that gave up.
     * @returns For example `n12 at 76.1 texels per em`.
     */
    describeFit?(): string;
}

/** The redraws in consecutive walks after which a label is named, at whatever sizes it was redrawn. */
const FLIPS_NAMED = 3;

/** A label's redraws in consecutive walks; see {@link Sweep.noteFit}. */
interface Redraws {
    /** The walk it was last redrawn in. */
    walk: number;
    /** The sizes of its redraws in consecutive walks, the newest last, at most {@link FLIPS_NAMED}. */
    sizes: string[];
}

/**
 * The fewest labels checked before one frame. A scene with more is checked over several frames, so a zoom
 * across a scale step spreads its redraws over frames.
 */
export const TEXTURE_FIT_CHECKS_PER_FRAME = 256;

/**
 * The most frames one walk through a scene's labels takes while the camera is still: a scene with more than this
 * many times {@link TEXTURE_FIT_CHECKS_PER_FRAME} labels redraws more a frame, and a walk that redraws nothing takes
 * one. A walk of a fixed 256 a frame took frames in
 * proportion to the labels while the graph waits to settle, and each of those frames draws the whole graph, so
 * settling cost labels x graph: 3,000 labeled nodes and 12,000 arrows took 40 to 60 seconds, 750 and 3,000 took 5
 * (issue #9364).
 */
const TEXTURE_FIT_FRAMES_PER_WALK = 4;

/**
 * The most labels checked in one frame while the camera is still. Each check works out the label's size on screen;
 * at 100,000 labels the first still frame after a minimap or camera input checked all of them, 90 to 115 ms in that
 * one frame (issue #11659). A walk through more labels than this takes more frames; one through fewer that redraws
 * nothing still ends in one frame (issue #11650).
 */
export const TEXTURE_FIT_STILL_CHECKS_PER_FRAME = 16_384;

/**
 * The most labels redrawn in one frame while the camera is still: a walk's quarter of the labels, but never more than
 * this, so a zoom across a scale step at 100,000 labels does not redraw 25,000 in one frame (issue #11659).
 */
export const TEXTURE_FIT_STILL_REDRAWS_PER_FRAME = 2048;

/** One scene's sweep; see {@link fitTexturesToScreen}. */
class Sweep {
    /** Where the walk through the labels is; null starts a new walk. */
    private walk: Iterator<ScreenFittedTexture> | null = null;
    /** Labels still to check since the picture or the camera last moved. */
    private unchecked = 0;
    /** Labels still to check since the picture last moved: until none are, the frame is not final. */
    private owed = 0;
    /** The picture counter and the camera's matrices when the sweep last looked. */
    private epoch = -1;
    private view = -1;
    private projection = -1;
    /**
     * Set when a label was made while the camera was still to frame the graph, so its first upload is owed; the
     * first frame after the framing checks every label, see {@link noteUploadOwed}.
     */
    uploadsOwed = false;
    /** Takes the sweep off the scene's record of pending work, once it is on it. */
    private unwatch: (() => void) | null = null;
    /** Walks started, counting the one under way. */
    private walks = 0;
    /** The labels redrawn in the last walks; see {@link noteFit}. */
    private readonly redraws = new WeakMap<ScreenFittedTexture, Redraws>();
    /** A label redrawn in each of the last walks, named in the reason the sweep is pending; or null. */
    private flipping: string | null = null;
    /** Whether the walk under way has redrawn a label; one that redraws none clears {@link flipping}. */
    private walkRedrew = false;

    constructor(
        private readonly scene: Scene,
        private readonly labels: Set<ScreenFittedTexture>,
    ) {}

    run(): void {
        const camera = this.scene.activeCamera;
        const work = pendingWorkOf(this.scene);
        // Entered here, not when the first label is made: the graph's record may come after its scene.
        if (this.unwatch === null && work !== undefined) {
            this.unwatch = work.watch(
                "label-texture",
                () => this.reason(),
                () => this.owed > 0,
            );
        }

        if (!camera) {
            // Nothing is drawn, so nothing is owed.
            this.owed = 0;
            return;
        }

        // The picture moved: every label may now cover a different size on screen. Not restarted while a walk
        // is still owed: the graph announces a change every frame while anything is pending, this walk
        // included, so restarting then would never finish.
        // ponytail: a change in the middle of a long walk reaches only the labels not yet checked; the next
        // camera move or picture change checks the rest. Track changes per label if that ever shows.
        const epoch = work?.epoch ?? -1;
        if (epoch !== this.epoch && this.owed === 0) {
            this.owed = this.labels.size;
            this.unchecked = this.labels.size;
        }

        // A reader's own zoom moves the camera without moving the picture: checked, but never waited for.
        const view = camera.getViewMatrix().updateFlag;
        const projection = camera.getProjectionMatrix().updateFlag;
        const moved = view !== this.view || projection !== this.projection;
        if (moved) {
            this.unchecked = this.labels.size;
        }

        // The first frame the sweep sees is not a move.
        const moving = moved && this.view !== -1;

        // While the camera moves every fit is stale a frame later, so a moving frame checks the fixed
        // 256 and the walk's quarter of the labels waits for the camera to stop (orbiting 10,000 labels
        // checked 2,500 a frame). Once it is still, the budget counts redraws, not checks: a label whose
        // texture already fits costs a look, and a walk that finds every texture fitted -- the one a mere
        // announcement of change starts -- ends in one frame. Counted in checks, such a walk took four frames
        // that redrew nothing, and under load, at 5 to 12 s a frame, missed the 30 s wait (issue #11650).
        // A still frame also stops at a fixed number of checks, so no one frame pays for a whole walk through 100,000
        // labels (issue #11659). The frame that pays labels' owed first uploads is the exception: spread over frames,
        // it held back the final picture (issue #10552).
        let redrawn = false;
        const [budget, checks] = this.walkOwedUploads()
            ? [this.labels.size, this.labels.size]
            : [this.checksPerFrame(moving), TEXTURE_FIT_STILL_CHECKS_PER_FRAME];
        let spent = 0;
        let checked = 0;
        while (spent < budget && checked < checks && this.unchecked > 0) {
            const label = this.next();
            if (label === undefined) {
                // No labels left: none is owed a check. Labels taken away in the middle of a walk (a labels layer
                // removed) left it owed checks no walk could pay, and the frame was never final (issue #11935).
                this.owed = 0;
                this.unchecked = 0;
                break;
            }

            const fitted = label.fitTextureToScreen(camera);
            this.noteFit(label, fitted);
            redrawn = fitted || redrawn;
            checked++;
            this.unchecked--;
            this.owed = Math.max(0, this.owed - 1);
            if (moving || fitted) {
                spent++;
            }
        }

        // A redrawn label changes the picture; the next frame checks every label again, and finds them matched.
        // Only the view: the label's texture is uploaded again, at once, through the same material and shader.
        if (redrawn) {
            work?.viewChanged();
        }

        this.epoch = work?.epoch ?? -1;
        this.view = view;
        this.projection = projection;
    }

    /**
     * Start a walk through every label in this frame when labels made before the camera framed the graph still owe
     * their first upload and the framing is done.
     *
     * Such a label has no texture on the GPU yet, and a mesh without one is not ready, which holds back the final
     * picture. Spread over the walk's frames, the labels uploaded last became ready frames after the rest, the
     * picture moved again, and a whole second walk followed: on SwiftShader, an 868-label graph took ten seconds
     * longer to settle than with its labels uploaded at creation, and missed its 30 s wait (issue #10552).
     * @returns True when this frame checks every label.
     */
    private walkOwedUploads(): boolean {
        if (!this.uploadsOwed || (this.scene.metadata as GraphSceneMetadata | null)?.framingOwed?.() === true) {
            return false;
        }

        this.uploadsOwed = false;
        this.unchecked = this.labels.size;
        this.owed = Math.max(this.owed, this.labels.size);
        return true;
    }

    /**
     * One frame's budget: labels checked, the fixed 256, while the camera moves; else labels redrawn, a walk's share
     * up to {@link TEXTURE_FIT_STILL_REDRAWS_PER_FRAME}.
     * @param moving - Whether the camera moved since the last frame.
     * @returns The number of labels.
     */
    private checksPerFrame(moving: boolean): number {
        if (moving) {
            return TEXTURE_FIT_CHECKS_PER_FRAME;
        }

        const share = Math.ceil(this.labels.size / TEXTURE_FIT_FRAMES_PER_WALK);
        return Math.max(TEXTURE_FIT_CHECKS_PER_FRAME, Math.min(share, TEXTURE_FIT_STILL_REDRAWS_PER_FRAME));
    }

    /**
     * Note a label's redraw, and name it when it was redrawn in each of the last walks, at any sizes: each redraw starts
     * another walk, so such a label keeps the frame from ever being final. Named at alternating sizes only, a label
     * redrawn at the same size on every walk went unnamed (issues #11844, #11935).
     * @param label - The label.
     * @param redrawn - Whether it was redrawn.
     */
    private noteFit(label: ScreenFittedTexture, redrawn: boolean): void {
        if (!redrawn) {
            return;
        }
        this.walkRedrew = true;
        const size = label.describeFit?.() ?? "a label";
        const last = this.redraws.get(label);
        if (last === undefined || last.walk < this.walks - 1) {
            this.redraws.set(label, { walk: this.walks, sizes: [size] });
            return;
        }
        if (last.walk === this.walks) {
            return;
        }
        last.walk = this.walks;
        last.sizes = [...last.sizes, size].slice(-FLIPS_NAMED);
        if (last.sizes.length === FLIPS_NAMED) {
            this.flipping = `a label was redrawn in each of the last ${String(FLIPS_NAMED)} walks: ${last.sizes.join(", then ")}`;
        }
    }

    /**
     * What the sweep is doing while it holds the picture, naming a label redrawn in each of the last walks.
     * @returns The reason.
     */
    private reason(): string {
        const reason = "label textures are being redrawn for their size on screen";
        return this.flipping === null ? reason : `${reason}; ${this.flipping}`;
    }

    /**
     * Start a walk through the labels.
     * @returns The walk.
     */
    private startWalk(): Iterator<ScreenFittedTexture> {
        if (!this.walkRedrew) {
            this.flipping = null;
        }
        this.walkRedrew = false;
        this.walks++;
        this.walk = this.labels.values();
        return this.walk;
    }

    /**
     * The next label of the walk, starting a new walk at the end of one.
     * @returns The label, or undefined when there are none.
     */
    private next(): ScreenFittedTexture | undefined {
        let next = (this.walk ?? this.startWalk()).next();
        if (next.done === true) {
            next = this.startWalk().next();
        }

        return next.done === true ? undefined : next.value;
    }
}

/** The texture sweep of each scene, behind one before-render observer; see {@link FrameRoster}. */
const textureFitFrames = new FrameRoster();
const sweeps = new WeakMap<Scene, Sweep>();

/**
 * Keep every label of a scene drawn from a texture with about one texture pixel per screen pixel.
 *
 * A label drawn from a texture with many more pixels than it covers on screen is shrunk by the GPU's
 * mipmaps, which blur its letters; one with fewer is magnified, which blurs them too. Before each frame the
 * sweep asks labels whether their texture still matches, and each that does not redraws it: while the camera moves,
 * {@link TEXTURE_FIT_CHECKS_PER_FRAME} labels are asked; once it is still, labels are asked until
 * {@link TEXTURE_FIT_CHECKS_PER_FRAME}, or a {@link TEXTURE_FIT_FRAMES_PER_WALK}th of them when that is more (at most
 * {@link TEXTURE_FIT_STILL_REDRAWS_PER_FRAME}), have been redrawn, or {@link TEXTURE_FIT_STILL_CHECKS_PER_FRAME} have
 * been asked. Until every label has
 * been asked since the picture last changed, the frame on screen is not final.
 * @param scene - The scene.
 * @param labels - The scene's labels; read live, so labels added later are swept too.
 */
export function fitTexturesToScreen(scene: Scene, labels: Set<ScreenFittedTexture>): void {
    if (sweeps.has(scene)) {
        return;
    }

    const sweep = new Sweep(scene, labels);
    sweeps.set(scene, sweep);
    textureFitFrames.join(scene, () => {
        sweep.run();
    });
}

/**
 * Say that a label of the scene was made while the camera was still to frame the graph, and left its first upload to
 * the sweep: the first frame after the framing checks every label of the scene, so all of them are on the GPU in one
 * frame.
 * @param scene - The label's scene.
 */
export function noteUploadOwed(scene: Scene): void {
    const sweep = sweeps.get(scene);
    if (sweep !== undefined) {
        sweep.uploadsOwed = true;
    }
}
