// CameraManager.ts
import { Camera } from "@babylonjs/core/Cameras/camera.js";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";

import type { ViewInsets } from "../camera/types";
import type { CanvasKeyAction } from "../catalog/canvasKeys";
import type { FitBounds, FitInsets } from "../config/GraphBehavior";
import type { GraphSceneMetadata } from "../types/sceneMetadata";
import type { CameraKeys, CameraKeysRoot } from "./cameraKeysRoot";
import type { CameraGestureKind, GestureEndHooks } from "./gestureEnd";
import type { FramingSpot } from "./OrbitCameraController";
import type { XRPivotCameraController } from "./XRPivotCameraController";

/**
 * The share of the way to its target a gliding pivot covers each nominal 60 Hz frame: half of it
 * in about 4 frames (1/15 s), most of it in 20.
 */
const GLIDE = 0.16;

/**
 * Move a point a share of the way to a target, and onto it once that leaves it within a thousandth
 * of a unit, so a pivot that has arrived stops changing and a frame drawn on demand can rest.
 * @param from - The point, moved in place.
 * @param to - The target.
 * @param frames - How many nominal 60 Hz frames this pass stands for, so the glide takes the same
 *   time however fast or slowly frames are drawn (a 120 Hz pass stands for half a frame); 1 by
 *   default, and a hand-pumped pass (0) counts as one frame.
 * @returns Whether the point moved.
 */
export function glideTowards(from: Vector3, to: Vector3, frames = 1): boolean {
    if (from.equals(to)) {
        return false;
    }

    Vector3.LerpToRef(from, to, 1 - (1 - GLIDE) ** (frames > 0 ? frames : 1), from);
    // Snapped in the same pass that comes within reach, not the one after: a frame saved at the end.
    if (Vector3.DistanceSquared(from, to) < 1e-6) {
        from.copyFrom(to);
    }

    return true;
}

export interface CameraController {
    camera: Camera;
    zoomToBoundingBox(
        min: Vector3,
        max: Vector3,
        spots?: readonly FramingSpot[],
        moving?: boolean,
        points?: ArrayLike<number>,
    ): void;
    /** Margins of the canvas something else covers, in CSS pixels, that every fit keeps clear. */
    viewInsets?: ViewInsets;
    /**
     * Called when the canvas resizes. Allows camera controllers to update
     * their projection to match the new aspect ratio.
     */
    onResize?(): void;
    /** Take new insets without moving what is drawn; absent, the insets are assigned. */
    setViewInsets?(insets: ViewInsets): void;
    /** Told each time the reader's own input moves this camera; set by {@link CameraManager}. */
    onReaderMove?: () => void;
    /**
     * Called each frame with the point the camera should pivot on, while there is one: the
     * controller glides its pivot there.
     */
    followPoint?(point: Vector3, frames?: number): boolean;
    /** Room framing leaves clear at each edge, in CSS pixels; see `camera.fitInsets`. */
    fitInsets?: FitInsets;
    /** What a 3D fit fits into view; see `camera.fitBounds`. */
    fitBounds?: FitBounds;
    /** CSS pixels a fit keeps clear at each end of the free area's shorter side; see `ProjectConfig.framing`. */
    fitPadding?: number;
    /** The largest zoom a fit may use, in CSS pixels per world unit; see `ProjectConfig.framing`. */
    fitMaxZoom?: number;
    /** Turn the view on its own by an angle, for `camera.autoRotate`; a camera that never turns has none. */
    autoTurn?(radians: number): void;
    /** Stand where a camera of the same kind on another scene stands. */
    takeView?(from: this): void;
    /** The way the view faces, in world space: what a 2D/3D switch turns from and to. */
    viewTurn?(): Quaternion;
    /**
     * Face the view a given way about its center, or, given null, its own way again. Returns false,
     * and faces where it stands, when something else turned the view since the last call.
     */
    holdTurn?(turn: Quaternion | null): boolean;
}

interface InputHandler extends GestureEndHooks {
    enable(): void;
    disable(): void;
    /** One frame's input; `frameMs` is the frame's time, 0 when unknown. */
    update(frameMs?: number): void;
    /** Whether the wheel zooms toward the point under the pointer; absent, the input has no wheel. */
    zoomToPointer?: boolean;
    /** The camera keys, which may also be heard on a root around the canvas; absent, the input has no keys. */
    readonly keys?: CameraKeys;
    /** Whether the reader is moving the camera, or the input is switched off for a node drag. */
    readonly busy?: boolean;
    /** Whether the camera keys are still moving the camera: held, owing a tap's frames, or coasting. */
    readonly moving?: boolean;
    /** Told at each press of the reader's, the moment it happens, however soon it is let go. */
    onPress?: (() => void) | null;
    /** One step of a camera action, as one tap of its canvas key gives; absent, the input has no keys. */
    tap?(action: CanvasKeyAction): void;
}

export type CameraKey = "orbit" | "2d" | "xr";

/**
 * The camera each drawing view mode is drawn through. The immersive modes have none here: their
 * camera belongs to the XR session.
 * @param viewMode - The view mode.
 * @returns The camera key, or undefined for a mode with no camera of its own.
 */
export function cameraForViewMode(viewMode: string): CameraKey | undefined {
    if (viewMode === "2d") {
        return "2d";
    }

    return viewMode === "3d" ? "orbit" : undefined;
}

/**
 * Manages multiple camera controllers and their input handlers.
 * Provides functionality to register, activate, and switch between different camera types.
 */
export class CameraManager {
    private readonly scene: Scene;
    private activeCameraController: CameraController | null = null;
    private activeInputHandler: InputHandler | null = null;
    private readonly controllers = new Map<CameraKey, CameraController>();
    private readonly inputs = new Map<CameraKey, InputHandler>();

    /** Told each time the reader's own input -- a wheel, a drag, a pinch, a key -- moves a camera. */
    public onReaderMove: (() => void) | null = null;

    /** Told once when a reader's camera gesture ends, on whichever camera; see `camera:gesture-end`. */
    public onGestureEnd: ((kind: CameraGestureKind) => void) | null = null;

    /** Asks the render loop for one more frame, for an input that arrived off the canvas. */
    public requestFrame: (() => void) | null = null;
    /** The turn from the camera left by a 2D/3D switch to the one activated, while it is under way. */
    #turn: { readonly from: Quaternion; readonly to: Quaternion; readonly controller: CameraController } | null = null;

    /** Frame time since the reader last moved the camera, for `camera.autoRotateResume`; null, not since it turned. */
    #idleMs: number | null = null;

    /**
     * Creates a new CameraManager instance.
     * @param scene - The Babylon.js scene to manage cameras for
     */
    constructor(scene: Scene) {
        this.scene = scene;
    }

    /**
     * Registers a camera controller and its associated input handler.
     * @param key - The unique identifier for this camera type
     * @param controller - The camera controller instance to register
     * @param inputHandler - The input handler instance to register
     */
    public registerCamera(key: CameraKey, controller: CameraController, inputHandler: InputHandler): void {
        this.controllers.set(key, controller);
        this.inputs.set(key, inputHandler);
        inputHandler.onGestureEnd = (kind) => {
            this.onGestureEnd?.(kind);
        };
        inputHandler.requestFrame = () => {
            this.requestFrame?.();
        };
        // A press stops autoRotate as a held one does, even pressed and let go between two frames,
        // which `busy`, read once a frame, never sees.
        inputHandler.onPress = () => {
            this.#idleMs = 0;
        };
        controller.onReaderMove = () => {
            this.#idleMs = 0;
            this.onReaderMove?.();
        };
    }

    /**
     * Activates a registered camera and its input handler.
     * Deactivates the currently active camera if any.
     * @param key - The identifier of the camera to activate
     */
    public activateCamera(key: CameraKey): void {
        const controller = this.controllers.get(key);
        const inputHandler = this.inputs.get(key);

        if (!controller || !inputHandler) {
            console.warn(`Camera or input for key '${key}' not registered.`);
            return;
        }

        // Detach previous inputs & camera
        const previous = this.activeCameraController;
        this.activeInputHandler?.disable();
        previous?.camera.detachControl();
        if (previous !== controller) {
            this.#endTurn();
        }

        // Activate new camera & inputs
        this.scene.activeCamera = controller.camera;
        controller.camera.attachControl(this.scene.getEngine().getRenderingCanvas(), true);
        inputHandler.enable();

        this.activeCameraController = controller;
        this.activeInputHandler = inputHandler;

        // The new camera starts facing the way the old one faced, and turns its own way under
        // `stepTurn`: a 2D/3D switch no longer swaps the view in one frame (issue #11228).
        const from = previous === controller ? undefined : previous?.viewTurn?.();
        if (from !== undefined && controller.viewTurn !== undefined && controller.holdTurn !== undefined) {
            this.#turn = { from, to: controller.viewTurn(), controller };
            controller.holdTurn(from);
        }
    }

    /**
     * Turn the camera a 2D/3D switch activated from the way the old one faced toward its own way,
     * called each frame with how far the switch's move has come.
     * @param progress - 0 faces the old way, 1 (or more) ends the turn on the camera's own way.
     * @returns Whether a turn was under way.
     */
    public stepTurn(progress: number): boolean {
        const turn = this.#turn;
        if (turn === null) {
            return false;
        }

        if (progress >= 1) {
            this.#endTurn();
        } else if (turn.controller.holdTurn?.(Quaternion.Slerp(turn.from, turn.to, Math.max(0, progress))) !== true) {
            // Turned by the reader or a placement mid-turn: theirs wins.
            this.#turn = null;
        }

        return true;
    }

    /** End a turn under way: its camera faces its own way again. */
    #endTurn(): void {
        this.#turn?.controller.holdTurn?.(null);
        this.#turn = null;
    }

    /**
     * Zooms the active camera to fit a bounding box in view.
     * @param min - The minimum corner of the bounding box
     * @param max - The maximum corner of the bounding box
     * @param spots - What the box holds, for a fit that frames the nodes rather than the box.
     * @param moving - Whether the graph is still moving and will be framed again next frame.
     * @param points - More of what the box holds, half 0 each, as flat x, y, z: the curves' points.
     */
    public zoomToBoundingBox(
        min: Vector3,
        max: Vector3,
        spots?: readonly FramingSpot[],
        moving?: boolean,
        points?: ArrayLike<number>,
    ): void {
        if (this.activeCameraController) {
            this.activeCameraController.zoomToBoundingBox(min, max, spots, moving, points);
        }
    }

    /**
     * Give every camera the margins of the canvas something else covers. Each fit from now on
     * keeps the graph out of them; nothing drawn moves until then.
     * @param insets - CSS pixels per side.
     */
    public setViewInsets(insets: ViewInsets): void {
        for (const controller of this.controllers.values()) {
            if (controller.setViewInsets) {
                controller.setViewInsets(insets);
            } else {
                controller.viewInsets = insets;
            }
        }
    }

    /**
     * Make a point the camera's pivot, called each frame while there is one. In VR and AR the
     * reader's turns and zooms happen about it and nothing moves; otherwise the active camera
     * glides its pivot to it.
     * @param point - The point, in world space.
     * @param frames - How many nominal 60 Hz frames this pass stands for; see `glideTowards`.
     * @param instant - Reach the point at once rather than gliding there; by default, whether the
     *     reader prefers reduced motion (see `setInstantGlides`).
     * @returns Whether the camera moved, so the picture is not final yet.
     */
    public followPoint(point: Vector3, frames = 1, instant = this.#instantGlides): boolean {
        const xr = (this.scene.metadata as GraphSceneMetadata | null)?.xrCameraController as
            XRPivotCameraController | null | undefined;
        if (xr) {
            xr.pivotController.center = point;
            return false;
        }

        const controller = this.activeCameraController;
        if (!instant) {
            return controller?.followPoint?.(point, frames) ?? false;
        }

        // No glide: step to the point at once (each step covers a share of the way, and stops
        // within a thousandth of a unit).
        let moved = false;
        for (let step = 0; step < 200 && controller?.followPoint?.(point) === true; step++) {
            moved = true;
        }

        return moved;
    }

    /** Whether the camera reaches a point it follows at once rather than gliding there. */
    #instantGlides = false;

    /**
     * Make the camera reach a point it follows (a picked node) at once rather than gliding there,
     * for a reader who prefers reduced motion.
     * @param on - True for no glide.
     */
    public setInstantGlides(on: boolean): void {
        this.#instantGlides = on;
    }

    /**
     * Hand every camera the room framing leaves clear at each edge.
     * @param insets - The insets, in CSS pixels.
     */
    public setFitInsets(insets: FitInsets): void {
        for (const controller of this.controllers.values()) {
            controller.fitInsets = insets;
        }
    }

    /**
     * Make every camera's wheel zoom toward the point under the pointer, or toward the view's
     * center.
     * @param on - True to zoom toward the pointer.
     */
    public setZoomToPointer(on: boolean): void {
        for (const input of this.inputs.values()) {
            if ("zoomToPointer" in input) {
                input.zoomToPointer = on;
            }
        }
    }

    /**
     * Make every camera's keys heard on a root around the canvas as well as on the focused canvas.
     * @param root - The root, or null for the canvas only.
     */
    public setKeysRoot(root: CameraKeysRoot | null): void {
        for (const input of this.inputs.values()) {
            if (input.keys !== undefined) {
                input.keys.root = root;
            }
        }
    }

    /**
     * Hand every camera the padding a fit keeps clear, in place of its own margin.
     * @param padding - CSS pixels at each end of the shorter side, or undefined for the camera's margin.
     */
    public setFitPadding(padding: number | undefined): void {
        for (const controller of this.controllers.values()) {
            controller.fitPadding = padding;
        }
    }

    /**
     * Hand every camera the largest zoom a fit may use.
     * @param zoom - CSS pixels per world unit, or undefined for no limit.
     */
    public setFitMaxZoom(zoom: number | undefined): void {
        for (const controller of this.controllers.values()) {
            controller.fitMaxZoom = zoom;
        }
    }

    /**
     * Tell every camera what a 3D fit fits into view.
     * @param bounds - The nodes' box, or the ball around them.
     */
    public setFitBounds(bounds: FitBounds): void {
        for (const controller of this.controllers.values()) {
            controller.fitBounds = bounds;
        }
    }

    /**
     * Whether the active camera's keys are still moving it, so the frames they owe are still to be drawn.
     * @returns True while they are.
     */
    public get inputMoving(): boolean {
        return this.activeInputHandler?.moving === true;
    }

    /**
     * Turn the active camera on its own by an angle, unless the reader is moving it or moved it
     * less than `resumeAfter` of frame time ago.
     * @param radians - The angle.
     * @param frameMs - The frame's time, counted toward `resumeAfter` once the reader stops.
     * @param resumeAfter - How long to wait after the reader's last move, or "never"; see `camera.autoRotateResume`.
     * @returns Whether it turned, so the next frame has to be drawn.
     */
    public autoTurn(radians: number, frameMs = 0, resumeAfter: number | "never" = 0): boolean {
        const controller = this.activeCameraController;
        // A 2D/3D switch's turn holds the view until it ends: a turn of its own would end it short
        // of the camera's own way.
        if (radians <= 0 || controller?.autoTurn === undefined || this.#turn !== null) {
            return false;
        }

        if (this.activeInputHandler?.busy === true) {
            this.#idleMs = 0;
            return false;
        }

        if (this.#idleMs !== null) {
            this.#idleMs += frameMs;
            if (resumeAfter === "never" || this.#idleMs < resumeAfter) {
                return false;
            }

            this.#idleMs = null;
        }

        controller.autoTurn(radians);
        return true;
    }

    /** Forget the reader's last move, so `autoTurn` turns again at once (`camera.autoRotate` was changed). */
    public resumeAutoTurn(): void {
        this.#idleMs = null;
    }

    /**
     * One step of a camera action on the active camera, as one tap of its canvas key gives. An
     * action the active camera has no key for (a turn in 2D, a pan in 3D) does nothing.
     * @param action - The action.
     */
    public tap(action: CanvasKeyAction): void {
        this.activeInputHandler?.tap?.(action);
    }

    /**
     * Updates the active input handler.
     * Should be called each frame in the render loop.
     * @param frameMs - The frame's time, 0 when unknown.
     */
    public update(frameMs = 0): void {
        this.activeInputHandler?.update(frameMs);
    }

    /**
     * Called when the canvas resizes to allow camera controllers to update
     * their projection to match the new aspect ratio.
     */
    public onResize(): void {
        if (this.activeCameraController?.onResize) {
            this.activeCameraController.onResize();
        }
    }

    /**
     * Gets the currently active camera controller.
     * @returns The active controller or null if no camera is active
     */
    public getActiveController(): CameraController | null {
        return this.activeCameraController;
    }

    /**
     * Gets a registered camera controller, whether or not it is the active one.
     * @param key - The identifier the controller was registered under
     * @returns The controller, or undefined when nothing is registered under the key
     */
    public getController(key: CameraKey): CameraController | undefined {
        return this.controllers.get(key);
    }

    /**
     * Put each camera where the same camera of another manager stands, for a scene built to
     * replace that manager's.
     * @param previous - The manager being replaced.
     */
    public takeViewOf(previous: CameraManager): void {
        for (const [key, controller] of this.controllers) {
            const from = previous.controllers.get(key);
            if (from !== undefined) {
                controller.takeView?.(from);
            }
        }
    }

    /**
     * Temporarily disable the active input handler (e.g., during node dragging)
     */
    public temporarilyDisableInput(): void {
        if (this.activeInputHandler) {
            this.activeInputHandler.disable();
        }
    }

    /**
     * Re-enable the active input handler after temporary disable
     */
    public temporarilyEnableInput(): void {
        if (this.activeInputHandler) {
            this.activeInputHandler.enable();
        }
    }

    /**
     * Disposes of the camera manager and cleans up resources.
     * Disables active input handler and detaches active camera.
     */
    public dispose(): void {
        // Disable active input handler
        this.activeInputHandler?.disable();

        // Detach active camera
        this.activeCameraController?.camera.detachControl();

        // Clear references
        this.#turn = null;
        this.activeCameraController = null;
        this.activeInputHandler = null;
        this.controllers.clear();
        this.inputs.clear();
    }
}
