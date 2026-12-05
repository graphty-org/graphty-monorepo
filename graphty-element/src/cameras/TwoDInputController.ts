// TwoDInputController.ts
import type { Observer, PointerInfoPre } from "@babylonjs/core";
import { PointerEventTypes, type PointerInfo } from "@babylonjs/core/Events/pointerEvents.js";
import Hammer from "hammerjs";

import { type CanvasKeyAction, canvasKeyAction } from "../catalog/canvasKeys";
import { firstSight } from "../input/first-sight";
import { type CameraKeysRoot, listenForCameraKeys } from "./cameraKeysRoot";
import { type CameraGestureKind, type GestureEndHooks, owePress, WheelRun } from "./gestureEnd";
import { wheelZoomFactor } from "./InputUtils";
import { nominalFrames, TwoDCameraController } from "./TwoDCameraController";

interface GestureSession {
    panX: number;
    panY: number;
    panStartX: number;
    panStartY: number;
    ortho: {
        left: number;
        right: number;
        top: number;
        bottom: number;
    };
    scale: number;
    rotation: number;
    startRotDeg: number;
}

/**
 * Handles user input for the 2D camera controller.
 * Processes mouse, touch, and keyboard input for 2D camera manipulation.
 */
export class InputController implements GestureEndHooks {
    /** Told once when a reader's camera gesture ends; see `camera:gesture-end`. */
    public onGestureEnd: ((kind: CameraGestureKind) => void) | null = null;
    /** Asks the render loop for one more frame, for a camera key pressed off the canvas. */
    public requestFrame: (() => void) | null = null;
    /** What the drag or touch gesture under way has done, once it moved the camera. */
    private dragKind: CameraGestureKind | null = null;
    /** What the camera keys have been doing, until the camera's inertia comes to rest. */
    private keyKind: CameraGestureKind | null = null;
    private readonly wheelRun = new WheelRun();
    /** The camera actions whose keys are held down now. */
    private readonly held = new Set<CanvasKeyAction>();
    /**
     * Nominal frames of push each action still owes from its last press (TAP_FRAMES), so a quick
     * tap, let go before the next frame, still moves the camera by a whole step.
     */
    private readonly owed = new Map<CanvasKeyAction, number>();
    /** Whether the wheel zooms toward the point under the pointer; see `Graph.setZoomToPointer`. */
    public zoomToPointer = false;
    private gestureSession: GestureSession | null = null;
    private hammer: HammerManager | null = null;
    private enabled = false;
    /** Where the camera keys are also heard; see `graphty-element`'s `cameraKeysRoot`. */
    #keysRoot: CameraKeysRoot | null = null;
    /**
     * Stops listening on {@link keysRoot}.
     * @returns Nothing.
     */
    #detachKeysRoot = (): void => undefined;

    /**
     * Where the camera keys are also heard besides the focused canvas, or null for the canvas only.
     * @returns The root.
     */
    public get keysRoot(): CameraKeysRoot | null {
        return this.#keysRoot;
    }
    /**
     * Hear the camera keys on a root as well, or on the focused canvas only.
     * @param root - The root, or null.
     */
    public set keysRoot(root: CameraKeysRoot | null) {
        this.#keysRoot = root;
        if (this.enabled) {
            this.#listenOnKeysRoot();
        }
    }

    /** Listen on {@link keysRoot} afresh, or stop listening when there is none. */
    #listenOnKeysRoot(): void {
        this.#detachKeysRoot();
        this.#detachKeysRoot =
            this.#keysRoot === null
                ? () => undefined
                : listenForCameraKeys(
                      this.#keysRoot,
                      this.canvas,
                      (event) => {
                          this.keyDownHandler(event);
                          // Off the canvas, so the render loop, resting, was not woken by it.
                          this.requestFrame?.();
                      },
                      this.keyUpHandler,
                      this.releaseKeys,
                  );
    }

    // Store observable subscriptions for cleanup
    private pointerObserverHandle: Observer<PointerInfo> | null = null;
    private prePointerObserverHandle: Observer<PointerInfoPre> | null = null;

    private readonly pointerDownHandler = (): void => {
        this.cam.canvas.focus({ preventScroll: true });
    };

    private readonly keyDownHandler = (e: KeyboardEvent): void => {
        // A modified key is a shortcut, not a pan; see OrbitInputController
        const action = canvasKeyAction("2d", e);
        if (action === null) {
            return;
        }

        this.held.add(action);
        // As in OrbitInputController: a press owes a whole step (TAP_FRAMES), and the auto-repeats add nothing.
        if (!e.repeat) {
            this.tap(action);
        }
    };

    // The canvas never sees the keyup of a key released after it lost focus
    private readonly releaseKeys = (): void => {
        this.held.clear();
        this.owed.clear();
    };

    /**
     * One step of a camera action, as one press of its key gives: TAP_FRAMES nominal frames of push.
     * @param action - The action; one the 2D camera has no key for does nothing.
     */
    public tap(action: CanvasKeyAction): void {
        owePress(this.owed, action);
    }

    /**
     * A drag or a touch gesture ended: report it once, if it moved the camera. A mouse drag ends
     * both the pointer and the touch recognizer, and only the first end counts.
     */
    private endDrag(): void {
        const kind = this.dragKind;
        this.dragKind = null;
        if (kind !== null) {
            this.onGestureEnd?.(kind);
        }
    }

    private readonly keyUpHandler = (e: KeyboardEvent): void => {
        // Released whatever modifiers are down by then.
        const action = canvasKeyAction("2d", {
            key: e.key,
            ctrlKey: false,
            altKey: false,
            metaKey: false,
            shiftKey: false,
        });
        if (action !== null) {
            this.held.delete(action);
        }
    };

    /**
     * Creates a new InputController instance.
     * @param cam - The 2D camera controller to manipulate
     * @param canvas - The HTML canvas element to attach input listeners to
     */
    constructor(
        private readonly cam: TwoDCameraController,
        private readonly canvas: HTMLCanvasElement,
    ) {
        this.canvas.setAttribute("tabindex", "0"); // Make focusable
        // Note: setupMouse() and setupTouch() are called in enable() to allow re-enabling
        // after disable() removes the observers
    }

    private setupMouse(): void {
        let isPanning = false;
        let lastX = 0;
        let lastY = 0;
        // Each finger on the canvas and where it last was. One finger pans from here: pointer events
        // arrive inside the browser's touch slop (about 15 px), where touch events do not. Each finger
        // is measured from its own last position, never another's (issue #9523).
        const fingers = new Map<number, { x: number; y: number }>();

        this.pointerObserverHandle = this.cam.scene.onPointerObservable.add((pi) => {
            const e = pi.event as PointerEvent;

            switch (pi.type) {
                case PointerEventTypes.POINTERDOWN:
                    isPanning = e.pointerType !== "touch";
                    if (!isPanning) {
                        fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
                    }
                    this.dragKind = null;
                    lastX = e.clientX;
                    lastY = e.clientY;
                    this.pointerDownHandler();
                    break;

                case PointerEventTypes.POINTERUP:
                    isPanning = false;
                    fingers.delete(e.pointerId);
                    this.endDrag();
                    break;

                case PointerEventTypes.POINTERMOVE: {
                    // The button came up where the canvas never heard it (outside the window): the
                    // drag is over, as its release would have ended it.
                    if (isPanning && e.pointerType === "mouse" && e.buttons === 0) {
                        isPanning = false;
                        this.endDrag();
                    }
                    const finger = fingers.get(e.pointerId);
                    if (finger) {
                        // Two or more fingers are the gesture recognizer's (setupTouch).
                        if (fingers.size === 1) {
                            this.panByPixels(e.clientX - finger.x, e.clientY - finger.y, this.cam.config.touchPanScale);
                        }

                        finger.x = e.clientX;
                        finger.y = e.clientY;
                    } else if (isPanning && e.buttons === 1) {
                        this.panByPixels(e.clientX - lastX, e.clientY - lastY, this.cam.config.mousePanScale);
                        lastX = e.clientX;
                        lastY = e.clientY;
                    }

                    break;
                }

                default:
                    break;
            }
        });

        const newWheel = firstSight();
        this.prePointerObserverHandle = this.cam.scene.onPrePointerObservable.add((pi) => {
            const e = pi.event as WheelEvent;
            if (pi.type === PointerEventTypes.POINTERWHEEL && newWheel(e)) {
                this.wheelRun.wheel();
                // In proportion to the delta, so a trackpad zooms no faster than a mouse wheel
                const delta = wheelZoomFactor(e, this.cam.config.mouseWheelZoomSpeed);
                if (this.zoomToPointer) {
                    const rect = this.canvas.getBoundingClientRect();
                    this.cam.zoomAt(
                        delta,
                        (e.clientX - rect.left) / Math.max(1, rect.width),
                        (e.clientY - rect.top) / Math.max(1, rect.height),
                    );
                } else {
                    this.cam.zoom(delta);
                }
                e.preventDefault();
            }
        }, PointerEventTypes.POINTERWHEEL);
    }

    /**
     * Pan the view by a pointer's move on screen, so the drawing follows it.
     * @param dx - The move across, in CSS pixels.
     * @param dy - The move down, in CSS pixels.
     * @param panScale - The configured pan scale for the device.
     */
    private panByPixels(dx: number, dy: number, panScale: number): void {
        const orthoRight = this.cam.camera.orthoRight ?? 1;
        const orthoLeft = this.cam.camera.orthoLeft ?? 1;
        const orthoTop = this.cam.camera.orthoTop ?? 1;
        const orthoBottom = this.cam.camera.orthoBottom ?? 1;
        const scaleX =
            (orthoRight - orthoLeft) / (this.cam.engine.getRenderWidth() * this.cam.engine.getHardwareScalingLevel());
        const scaleY =
            (orthoTop - orthoBottom) / (this.cam.engine.getRenderHeight() * this.cam.engine.getHardwareScalingLevel());
        if (dx !== 0 || dy !== 0) {
            this.dragKind ??= "pan";
        }

        this.cam.pan(-dx * scaleX * panScale, dy * scaleY * panScale);
    }

    private setupTouch(): void {
        // Touch events only: the mouse, the pen and a single finger are setupMouse's. A touch event
        // carries every finger at once, where pointer events would bring each finger's move on its own.
        this.hammer = new Hammer.Manager(this.canvas, { inputClass: Hammer.TouchInput });
        const pan = new Hammer.Pan({ threshold: 0, pointers: 0 });
        const pinch = new Hammer.Pinch();
        const rotate = new Hammer.Rotate();

        this.hammer.add([pan, pinch, rotate]);
        this.hammer.get("pinch").recognizeWith(this.hammer.get("rotate"));
        this.hammer.get("pan").requireFailure(this.hammer.get("pinch"));

        // Hammer's delta, scale and rotation run from the moment the fingers landed, or last
        // changed in number: the camera at that moment is where the gesture is measured from, so
        // the result does not depend on which recognizer won or when it started (issue #9523).
        let fingers = 0;
        this.hammer.on("hammer.input", (ev) => {
            if (ev.pointers.length !== fingers || ev.isFirst) {
                fingers = ev.pointers.length;
                this.gestureSession = {
                    panX: ev.deltaX,
                    panY: ev.deltaY,
                    panStartX: this.cam.camera.position.x,
                    panStartY: this.cam.camera.position.y,
                    ortho: {
                        left: this.cam.camera.orthoLeft ?? 1,
                        right: this.cam.camera.orthoRight ?? 1,
                        top: this.cam.camera.orthoTop ?? 1,
                        bottom: this.cam.camera.orthoBottom ?? 1,
                    },
                    scale: ev.scale || 1,
                    rotation: this.cam.camera.rotation.z,
                    startRotDeg: ev.rotation || 0,
                };
            }
        });

        // Not the end: a lifted finger leaves the others listed in another order, which Hammer reads
        // as a turn.
        this.hammer.on("panstart panmove pinchstart pinchmove rotatestart rotatemove", (ev) => {
            // One finger is setupMouse's pan, which moves inside the browser's touch slop.
            if (!this.gestureSession || ev.pointers.length < 2) {
                return;
            }

            const orthoRight = this.cam.camera.orthoRight ?? 1;
            const orthoLeft = this.cam.camera.orthoLeft ?? 1;
            const orthoTop = this.cam.camera.orthoTop ?? 1;
            const orthoBottom = this.cam.camera.orthoBottom ?? 1;
            const scaleX =
                (orthoRight - orthoLeft) /
                (this.cam.engine.getRenderWidth() * this.cam.engine.getHardwareScalingLevel());
            const scaleY =
                (orthoTop - orthoBottom) /
                (this.cam.engine.getRenderHeight() * this.cam.engine.getHardwareScalingLevel());

            const dx = ev.deltaX - this.gestureSession.panX;
            const dy = ev.deltaY - this.gestureSession.panY;

            this.cam.panFrom(
                this.gestureSession.panStartX,
                this.gestureSession.panStartY,
                -dx * scaleX * this.cam.config.touchPanScale,
                dy * scaleY * this.cam.config.touchPanScale,
            );

            const pinch = (ev.scale || 1) / this.gestureSession.scale;
            // A gesture that changed the scale is a zoom; one that only moved is a pan.
            if (pinch !== 1) {
                this.dragKind = "zoom";
            } else if (dx !== 0 || dy !== 0) {
                this.dragKind ??= "pan";
            }

            this.cam.camera.orthoLeft = this.gestureSession.ortho.left / pinch;
            this.cam.camera.orthoRight = this.gestureSession.ortho.right / pinch;
            this.cam.camera.orthoTop = this.gestureSession.ortho.top / pinch;
            this.cam.camera.orthoBottom = this.gestureSession.ortho.bottom / pinch;

            // Hammer's rotation is clockwise on screen, and a larger roll turns the drawing
            // clockwise: the drawing turns with the fingers. Hammer gives the angle unwrapped
            // (360 when the second finger lands), so the turn is taken the short way round.
            const turnDeg = ev.rotation - this.gestureSession.startRotDeg;
            const rotRad = ((((turnDeg % 360) + 540) % 360) - 180) * (Math.PI / 180);
            this.cam.camera.rotation.z = this.gestureSession.rotation + rotRad;
            this.cam.onReaderMove?.();
        });

        this.hammer.on("panend pinchend rotateend pancancel pinchcancel rotatecancel", () => {
            this.endDrag();
        });
    }

    /**
     * Whether the camera keys are still moving the camera: a key held, a press's frames of push
     * still owed, or the inertia they gave not yet damped to rest.
     * @returns True while they are.
     */
    public get moving(): boolean {
        const v = this.cam.velocity;
        return (
            this.held.size > 0 ||
            [...this.owed.values()].some((frames) => frames > 0) ||
            v.x !== 0 ||
            v.y !== 0 ||
            v.zoom !== 0 ||
            v.rotate !== 0
        );
    }

    /**
     * Enables input handling by attaching event listeners.
     * Idempotent - can be called multiple times safely.
     */
    public enable(): void {
        if (this.enabled) {
            return;
        }

        this.enabled = true;

        this.canvas.addEventListener("keydown", this.keyDownHandler);
        this.canvas.addEventListener("keyup", this.keyUpHandler);
        this.#listenOnKeysRoot();
        this.canvas.addEventListener("blur", this.releaseKeys);
        document.addEventListener("visibilitychange", this.releaseKeys);

        // Setup mouse and touch handlers (these are removed in disable())
        this.setupMouse();
        this.setupTouch();
    }

    /**
     * Disables input handling by removing event listeners.
     * Idempotent - can be called multiple times safely.
     */
    public disable(): void {
        if (!this.enabled) {
            return;
        }

        this.enabled = false;

        this.canvas.removeEventListener("keydown", this.keyDownHandler);
        this.canvas.removeEventListener("keyup", this.keyUpHandler);
        this.#detachKeysRoot();
        this.#detachKeysRoot = () => undefined;
        this.canvas.removeEventListener("blur", this.releaseKeys);
        document.removeEventListener("visibilitychange", this.releaseKeys);
        this.releaseKeys();

        // Remove scene observable subscriptions
        if (this.pointerObserverHandle !== null) {
            this.cam.scene.onPointerObservable.remove(this.pointerObserverHandle);
            this.pointerObserverHandle = null;
        }

        if (this.prePointerObserverHandle !== null) {
            this.cam.scene.onPrePointerObservable.remove(this.prePointerObserverHandle);
            this.prePointerObserverHandle = null;
        }

        // Destroy Hammer.js instance
        if (this.hammer) {
            this.hammer.destroy();
            this.hammer = null;
        }

        // Clear gesture session
        this.gestureSession = null;
        // Input taken away (a node drag, another camera) ends nothing a reader can finish.
        this.dragKind = null;
        this.keyKind = null;
        this.wheelRun.reset();
    }

    /**
     * Applies keyboard input to camera velocity for inertia-based movement.
     * Processes WASD and arrow key presses.
     * @param frames - How many nominal 60 Hz frames this pass stands for; see `nominalFrames`.
     */
    public applyKeyboardInertia(frames = 1): void {
        if (!this.enabled) {
            return;
        }

        const v = this.cam.velocity;
        const c = this.cam.config;
        const before = v.x + v.y + v.zoom + v.rotate;
        // The share of this pass an action pushes for: all of it while held, else what its press still owes,
        // so a tap pushes for TAP_FRAMES nominal frames whatever the frame rate.
        const share = (action: CanvasKeyAction): number =>
            this.held.has(action) ? frames : Math.min(frames, this.owed.get(action) ?? 0);
        const on = (action: CanvasKeyAction): boolean => share(action) > 0;
        // The velocity is damped every frame, so a held key settles at push / (1 - damping).
        // Scaling the push by (1 - damping) makes a held key zoom and turn by the configured
        // amount per frame, rather than many times it.
        // The pan push is a share of the view, so a held key crosses the view in the same time at any
        // zoom: in world units it would crawl across a large graph's wide view.
        const panPush = c.panAcceleration * this.cam.halfWidth;
        const zoomPush = c.zoomFactorPerFrame * (1 - c.zoomDamping);
        const rotatePush = c.rotateSpeedPerFrame * (1 - c.rotateDamping);

        v.y += panPush * (share("pan-up") - share("pan-down"));
        v.x += panPush * (share("pan-right") - share("pan-left"));
        v.zoom += zoomPush * (share("zoom-out") - share("zoom-in"));
        v.rotate += rotatePush * (share("roll-left") - share("roll-right"));

        this.noteKeyGesture(on);
        for (const [action, owed] of this.owed) {
            this.owed.set(action, Math.max(0, owed - frames));
        }

        if (v.x + v.y + v.zoom + v.rotate !== before) {
            this.cam.onReaderMove?.();
        }
    }

    /**
     * Record what the camera keys on this frame do to the key gesture under way: a roll makes it
     * an orbit, a pan a pan unless it already turned, a zoom alone a zoom.
     * @param on - Whether an action's key is on this frame.
     */
    private noteKeyGesture(on: (action: CanvasKeyAction) => boolean): void {
        const pans = on("pan-up") || on("pan-down") || on("pan-left") || on("pan-right");
        if (on("roll-left") || on("roll-right")) {
            this.keyKind = "orbit";
        } else if (pans) {
            this.keyKind = this.keyKind === "orbit" ? "orbit" : "pan";
        } else if (on("zoom-in") || on("zoom-out")) {
            this.keyKind ??= "zoom";
        }
    }

    /**
     * Updates camera based on keyboard input and applies inertia.
     * Should be called each frame in the render loop.
     * @param frameMs - The frame's time, so the camera moves and coasts for the same time however
     *   fast frames are drawn; 0 (a hand-pumped pass) counts as one nominal 60 Hz frame.
     */
    public update(frameMs = 0): void {
        const frames = nominalFrames(frameMs);
        this.applyKeyboardInertia(frames);
        this.cam.applyInertia(frames);
        if (!this.enabled) {
            return;
        }

        // A key gesture ends once no camera key is held and the inertia it gave has damped to
        // rest; a key pressed before then continues it.
        if (this.keyKind !== null && !this.moving) {
            const kind = this.keyKind;
            this.keyKind = null;
            this.onGestureEnd?.(kind);
        }

        if (this.wheelRun.frame()) {
            this.onGestureEnd?.("zoom");
        }
    }
}
