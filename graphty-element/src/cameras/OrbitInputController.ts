// OrbitInputController.ts
import Hammer from "hammerjs";

import { type CanvasKeyAction, canvasKeyAction } from "../catalog/canvasKeys";
import { type CameraKeysRoot, listenForCameraKeys } from "./cameraKeysRoot";
import { type CameraGestureKind, type GestureEndHooks, WheelRun } from "./gestureEnd";
import { wheelZoomFactor } from "./InputUtils";
import { OrbitCameraController, OrbitConfig } from "./OrbitCameraController";

/**
 * The frames of motion one press of a camera key gives, however short the press: 8 frames of
 * keyboardRotationSpeed (0.02) turn the camera 0.16 rad, about 9 degrees. Held longer, the key
 * keeps moving the camera every frame, so a hold starts as smoothly as a tap.
 */
const TAP_FRAMES = 8;

/** Each camera action and the action that moves the camera the other way. */
const OPPOSITE_ACTION: Readonly<Partial<Record<CanvasKeyAction, CanvasKeyAction>>> = {
    "turn-left": "turn-right",
    "turn-right": "turn-left",
    "turn-up": "turn-down",
    "turn-down": "turn-up",
    "roll-left": "roll-right",
    "roll-right": "roll-left",
    "zoom-in": "zoom-out",
    "zoom-out": "zoom-in",
};

/**
 * The factor one wheel notch changes the camera's distance by: about what a tap of W or S zooms
 * over its TAP_FRAMES frames (0.985 ** 8 = 0.886).
 */
const NOTCH_ZOOM = 1.1;

/** The mouse buttons whose drag pans the view (`PointerEvent.button`): the middle and the right. */
const PAN_BUTTONS: ReadonlySet<number> = new Set([1, 2]);

/** CSS pixels a right-button drag must move before its release opens no context menu. */
const PAN_CLICK_SLOP = 3;

/** Each `PointerEvent.button` this controller handles and its bit in `PointerEvent.buttons`. */
const BUTTON_BITS: Readonly<Record<number, number>> = { 0: 1, 1: 4, 2: 2 };

/** The `PointerEvent.button` of the right mouse button. */
const RIGHT_BUTTON = 2;

/**
 * One axis from a pair of opposing keys: 1, -1, or 0 when neither or both are on.
 * @param plus - Whether the key that moves the positive way is on.
 * @param minus - Whether the key that moves the negative way is on.
 * @returns The axis value.
 */
function axisOf(plus: boolean, minus: boolean): number {
    return Number(plus) - Number(minus);
}

/**
 * Handles user input for the orbit camera controller.
 * Processes mouse, touch, and keyboard input for camera manipulation.
 */
export class OrbitInputController implements GestureEndHooks {
    /** Told once when a reader's camera gesture ends; see `camera:gesture-end`. */
    public onGestureEnd: ((kind: CameraGestureKind) => void) | null = null;
    /** Asks the render loop for one more frame, for a camera key pressed off the canvas. */
    public requestFrame: (() => void) | null = null;
    /** Told at each press, the moment it happens; see the camera manager's `onPress`. */
    public onPress: (() => void) | null = null;
    /** What the pointer drag under way has done, once it moved the camera. */
    private dragKind: CameraGestureKind | null = null;
    /** Whether the pinch under way has moved the camera. */
    private pinched = false;
    /** What the camera keys have been doing, until the camera comes to rest. */
    private keyKind: CameraGestureKind | null = null;
    private readonly wheelRun = new WheelRun();
    private readonly canvas: HTMLCanvasElement;
    private readonly controller: OrbitCameraController;
    private isPointerDown = false;
    /** Whether the button held down pans rather than turns. */
    private isPanning = false;
    /** CSS pixels the current or last pan drag moved, to tell a right-click from a right-drag. */
    private panTravel = 0;
    /** The `PointerEvent.button` of the drag under way. */
    private pressedButton = 0;
    /** Whether the browser's context menu request at this right press was held back to the release. */
    private menuHeld = false;
    /** Set while the controller sends the held-back request, so its own handler lets it pass. */
    private sendingMenu = false;
    private lastX = 0;
    private lastY = 0;
    private isMultiTouch = false;
    /** The camera actions whose keys are held down now. */
    private readonly held = new Set<CanvasKeyAction>();
    /**
     * Frames of motion each action still owes from its last press (TAP_FRAMES), so a quick tap
     * turns by a step the reader can see rather than by one frame's sliver -- and a key pressed
     * and released between two frames still moves the camera.
     */
    private readonly owed = new Map<CanvasKeyAction, number>();
    private readonly config: OrbitConfig;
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

    /**
     * Whether the wheel zooms toward the point under the pointer rather than toward the view's
     * center. Off by default; see `Graph.setZoomToPointer`.
     */
    public zoomToPointer = false;

    // Store handlers for attach/detach
    private readonly pointerDownHandler = (evt: PointerEvent): void => {
        const pans = PAN_BUTTONS.has(evt.button);
        if ((evt.button === 0 || pans) && !this.isMultiTouch) {
            this.isPointerDown = true;
            this.onPress?.();
            this.isPanning = pans;
            this.panTravel = 0;
            this.pressedButton = evt.button;
            this.menuHeld = false;
            this.dragKind = null;
            // The drag keeps the pointer wherever it goes until the button comes up: moves over a
            // page's side panel or a menu, and the release outside the canvas, still reach it.
            this.capture(evt.pointerId);
            if (evt.button === 1) {
                // Not the browser's middle-click autoscroll
                evt.preventDefault();
            }
            this.lastX = evt.clientX;
            this.lastY = evt.clientY;
            // Take keyboard focus on a click, without scrolling the host page
            this.canvas.focus({ preventScroll: true });
        }
    };

    private readonly pointerUpHandler = (evt?: PointerEvent): void => {
        if (evt?.type === "pointerup" && this.menuHeld && evt.button === RIGHT_BUTTON) {
            this.sendHeldMenu(evt);
        }
        this.menuHeld = false;
        this.isPointerDown = false;
        this.isPanning = false;
        // The pointer up ends the drag; a click that moved nothing is no gesture.
        const kind = this.dragKind;
        this.dragKind = null;
        if (kind !== null) {
            this.onGestureEnd?.(kind);
        }
    };

    // Babylon.js lets go of the pointer whenever the canvas loses focus, as it does when a context
    // menu opened at the right press (macOS, Linux) takes focus under a drag that is just starting.
    // The button is still held, so the drag keeps the pointer: without it, moves off the canvas or
    // over the menu never reach the canvas and the pan stops (#10200).
    private readonly lostPointerCaptureHandler = (evt: PointerEvent): void => {
        if (!this.isPointerDown || this.isMultiTouch) {
            return;
        }
        if (this.released(evt)) {
            this.pointerUpHandler();
            return;
        }
        this.capture(evt.pointerId);
    };

    /**
     * Whether the mouse button the drag began with is no longer held: it came up where the canvas
     * never heard it (outside the window).
     * @param evt - A pointer event of the drag.
     * @returns True when the drag is over.
     */
    private released(evt: PointerEvent): boolean {
        return evt.pointerType === "mouse" && (evt.buttons & (BUTTON_BITS[this.pressedButton] ?? 0)) === 0;
    }

    /**
     * Takes the pointer for the canvas, unless the pointer is no longer down (its release raced
     * the call).
     * @param pointerId - The pointer.
     */
    private capture(pointerId: number): void {
        try {
            this.canvas.setPointerCapture(pointerId);
        } catch {
            // NotFoundError: the pointer is not active any more, so there is nothing to keep.
        }
    }

    /**
     * Sends the context menu request held back at a right press, now that the release shows it was a
     * click: one `contextmenu` event from the canvas at the release point, as a right-click raises
     * on Windows. A right-drag that panned sends none.
     * @param evt - The right button's release.
     */
    private sendHeldMenu(evt: PointerEvent): void {
        if (this.panTravel >= PAN_CLICK_SLOP) {
            return;
        }
        this.sendingMenu = true;
        try {
            this.canvas.dispatchEvent(
                new MouseEvent("contextmenu", {
                    bubbles: true,
                    cancelable: true,
                    composed: true,
                    clientX: evt.clientX,
                    clientY: evt.clientY,
                    screenX: evt.screenX,
                    screenY: evt.screenY,
                    button: RIGHT_BUTTON,
                    buttons: 0,
                    ctrlKey: evt.ctrlKey,
                    shiftKey: evt.shiftKey,
                    altKey: evt.altKey,
                    metaKey: evt.metaKey,
                }),
            );
        } finally {
            this.sendingMenu = false;
        }
    }

    private readonly pointerMoveHandler = (evt: PointerEvent): void => {
        if (!this.isPointerDown || this.isMultiTouch) {
            return;
        }
        // The button came up where the canvas never heard it (outside the window): the drag is over.
        if (this.released(evt)) {
            this.pointerUpHandler();
            return;
        }

        const dx = evt.clientX - this.lastX;
        const dy = evt.clientY - this.lastY;
        const rect = this.canvas.getBoundingClientRect();
        const from = { x: this.lastX - rect.left, y: this.lastY - rect.top };
        this.lastX = evt.clientX;
        this.lastY = evt.clientY;
        if (dx !== 0 || dy !== 0) {
            this.dragKind = this.isPanning ? "pan" : "orbit";
        }

        if (this.isPanning) {
            this.panTravel += Math.hypot(dx, dy);
            this.controller.pan(dx, dy);
            return;
        }

        // On a globe the grabbed point stays under the pointer; elsewhere the drag turns the view.
        if (!this.controller.dragOnSphere(from, { x: evt.clientX - rect.left, y: evt.clientY - rect.top })) {
            this.controller.rotate(dx, dy);
        }
    };

    private readonly keyDownHandler = (evt: KeyboardEvent): void => {
        // A modified key is a shortcut (Shift+A, Mod+S), not a camera move: the shortcut
        // usually moves focus away, so its keyup never reaches the canvas and the key stays held
        const action = canvasKeyAction("3d", evt);
        if (action === null) {
            return;
        }

        // The zoom keys too: a press owes frames of motion, a hold moves every frame, and the
        // auto-repeats add nothing: they start late, follow the OS settings, and on macOS (press
        // and hold shows the accent menu) a held letter often repeats not at all. A zoom key
        // must not jump on the press: the first frame zooms as far as every frame after it.
        this.held.add(action);
        if (!evt.repeat) {
            // Added, not set: presses quicker than TAP_FRAMES apart each turn the full step.
            this.owed.set(action, (this.owed.get(action) ?? 0) + TAP_FRAMES);
            // A press the other way ends what is left of the last step, rather than canceling
            // itself against it.
            const opposite = OPPOSITE_ACTION[action];
            if (opposite !== undefined) {
                this.owed.set(opposite, 0);
            }
        }
    };

    private readonly keyUpHandler = (evt: KeyboardEvent): void => {
        // Released whatever modifiers are down by then.
        const action = canvasKeyAction("3d", {
            key: evt.key,
            ctrlKey: false,
            altKey: false,
            metaKey: false,
            shiftKey: false,
        });
        if (action !== null) {
            this.held.delete(action);
        }
    };

    // A right-button drag that pans is not a right-click, so it asks for no context menu. Where
    // the browser asks for the menu at the right press (macOS, Linux), the press cannot tell a
    // click from a drag yet: the request is held back and sent at the release, only when the
    // pointer stayed put (sendHeldMenu). On Windows it comes after the release, and only a drag's
    // is stopped. A request with no right button held (a touch-and-hold, Shift+F10) passes.
    private readonly contextMenuHandler = (evt: MouseEvent): void => {
        if (this.sendingMenu) {
            return;
        }
        if (this.isPointerDown && this.pressedButton === RIGHT_BUTTON && !this.isMultiTouch) {
            this.menuHeld = true;
            evt.preventDefault();
            evt.stopPropagation();
            return;
        }
        if (this.panTravel >= PAN_CLICK_SLOP) {
            evt.preventDefault();
            evt.stopPropagation();
        }
    };

    // One mouse wheel notch changes the camera's distance by NOTCH_ZOOM; a trackpad's many small
    // deltas add up to the same, and a pinch follows the fingers. See wheelZoomFactor.
    private readonly wheelHandler = (evt: WheelEvent): void => {
        evt.preventDefault();
        this.wheelRun.wheel();
        const distance = this.controller.zoomDelta(wheelZoomFactor(evt, NOTCH_ZOOM));
        if (this.zoomToPointer) {
            const rect = this.canvas.getBoundingClientRect();
            const x = ((evt.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
            const y = 1 - ((evt.clientY - rect.top) / Math.max(1, rect.height)) * 2;
            this.controller.zoomToward(distance, x, y);
            return;
        }

        this.controller.zoom(distance);
    };

    // The canvas never sees the keyup of a key released after it lost focus
    private readonly releaseKeys = (): void => {
        this.held.clear();
        this.owed.clear();
    };

    /**
     * Creates a new OrbitInputController instance.
     * @param canvas - The HTML canvas element to attach input listeners to
     * @param controller - The orbit camera controller to manipulate
     */
    constructor(canvas: HTMLCanvasElement, controller: OrbitCameraController) {
        this.canvas = canvas;
        this.controller = controller;
        this.config = controller.config;

        // Ensure canvas is focusable
        this.canvas.setAttribute("tabindex", "0");

        this.attachMouseTouch();
    }

    private attachMouseTouch(): void {
        // Touch events, not pointer events: a recognizer rebuilt while fingers are down (a press on
        // a node becoming a pinch) learns every finger from the next touch event's list, where
        // pointer input knows only the fingers it saw land.
        this.hammer = new Hammer.Manager(this.canvas, { inputClass: Hammer.TouchInput });
        this.hammer.add(new Hammer.Pinch());
        this.hammer.add(new Hammer.Rotate());

        let lastRotation = 0;
        let lastScale = 1;

        this.hammer.on("pinchstart rotatestart", (ev: HammerInput) => {
            this.isMultiTouch = true;
            lastRotation = ev.rotation || 0;
            lastScale = ev.scale || 1;
        });

        // A pinch and a twist are one gesture: whichever ends first ends it.
        const endPinch = (): void => {
            if (this.pinched) {
                this.pinched = false;
                this.onGestureEnd?.("zoom");
            }
        };

        this.hammer.on("pinchend rotateend", () => {
            this.isMultiTouch = false;
            endPinch();
        });

        // Touches the browser cancels never end the gesture, and a gesture left open blocks every
        // later drag. A cancel for another reason (a third pointer joining) leaves the fingers down.
        this.hammer.on("pinchcancel rotatecancel", (ev: HammerInput) => {
            if (ev.eventType === Hammer.INPUT_CANCEL) {
                this.isMultiTouch = false;
                endPinch();
            }
        });

        this.hammer.on("pinchmove rotatemove", (ev: HammerInput) => {
            this.pinched = true;
            // The distance follows the finger gap: spreading the fingers to twice the gap halves it
            this.controller.zoomBy(lastScale / ev.scale);
            lastScale = ev.scale;

            const rotationDelta = (ev.rotation - lastRotation) * (Math.PI / 180) * this.config.twistYawSensitivity;
            this.controller.spin(rotationDelta);
            lastRotation = ev.rotation;
        });
    }

    /**
     * Whether the reader is moving the camera -- a drag, a pinch, a held arrow, A or D --
     * or input is switched off, as it is while a node is dragged. `camera.autoRotate` waits.
     * @returns True while it is.
     */
    public get busy(): boolean {
        return (
            !this.enabled ||
            this.isPointerDown ||
            this.isMultiTouch ||
            this.held.size > 0 ||
            [...this.owed.values()].some((frames) => frames > 0)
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

        this.canvas.addEventListener("pointerdown", this.pointerDownHandler);
        this.canvas.addEventListener("pointerup", this.pointerUpHandler);
        // A canceled pointer (the system took a touch) ends the drag as its release would.
        this.canvas.addEventListener("pointercancel", this.pointerUpHandler);
        this.canvas.addEventListener("pointermove", this.pointerMoveHandler);
        this.canvas.addEventListener("lostpointercapture", this.lostPointerCaptureHandler);
        this.canvas.addEventListener("wheel", this.wheelHandler, { passive: false });
        this.canvas.addEventListener("contextmenu", this.contextMenuHandler);

        this.canvas.addEventListener("keydown", this.keyDownHandler);
        this.canvas.addEventListener("keyup", this.keyUpHandler);
        this.#listenOnKeysRoot();
        this.canvas.addEventListener("blur", this.releaseKeys);
        document.addEventListener("visibilitychange", this.releaseKeys);

        if (!this.hammer) {
            this.attachMouseTouch();
        }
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

        this.canvas.removeEventListener("pointerdown", this.pointerDownHandler);
        this.canvas.removeEventListener("pointerup", this.pointerUpHandler);
        this.canvas.removeEventListener("pointercancel", this.pointerUpHandler);
        this.canvas.removeEventListener("pointermove", this.pointerMoveHandler);
        this.canvas.removeEventListener("lostpointercapture", this.lostPointerCaptureHandler);
        this.canvas.removeEventListener("wheel", this.wheelHandler);
        this.canvas.removeEventListener("contextmenu", this.contextMenuHandler);

        this.canvas.removeEventListener("keydown", this.keyDownHandler);
        this.canvas.removeEventListener("keyup", this.keyUpHandler);
        this.#detachKeysRoot();
        this.#detachKeysRoot = () => undefined;
        this.canvas.removeEventListener("blur", this.releaseKeys);
        document.removeEventListener("visibilitychange", this.releaseKeys);
        this.releaseKeys();
        // Input taken away (a node drag, another camera) ends nothing a reader can finish.
        this.dragKind = null;
        this.pinched = false;
        this.keyKind = null;
        this.wheelRun.reset();

        if (this.hammer) {
            this.hammer.destroy();
            this.hammer = null;
        }
    }

    /**
     * Updates camera based on keyboard input and applies inertia.
     * Should be called each frame in the render loop.
     */
    public update(): void {
        if (!this.enabled) {
            return;
        }

        const { owed } = this;
        const on = (action: CanvasKeyAction): boolean => this.held.has(action) || (owed.get(action) ?? 0) > 0;
        const cam = this.controller;
        // A held arrow turns by exactly keyboardRotationSpeed radians every frame, from the first
        // frame to the last, as A and D spin by keyboardYawSpeed: no velocity, so nothing builds
        // up while it is held and nothing coasts on after it is let go.
        const turn = this.config.keyboardRotationSpeed / this.config.trackballRotationSpeed;
        const yaw = axisOf(on("turn-left"), on("turn-right"));
        const pitch = axisOf(on("turn-up"), on("turn-down"));

        if (yaw !== 0 || pitch !== 0) {
            cam.rotate(-yaw * turn, -pitch * turn);
        }

        if (on("roll-left")) {
            cam.spin(this.config.keyboardYawSpeed);
        }

        if (on("roll-right")) {
            cam.spin(-this.config.keyboardYawSpeed);
        }

        // A zoom key multiplies the distance by 1 - keyboardZoomSpeed every frame it is on, from
        // the first, so it zooms as fast far out as close in; W and S are exact inverses, and
        // held together they cancel, as two arrows do.
        const zoom = axisOf(on("zoom-out"), on("zoom-in"));
        if (zoom !== 0) {
            cam.zoomBy((1 - this.config.keyboardZoomSpeed) ** -zoom);
        }

        // The keys move the camera with no inertia, so it is at rest the first frame they move
        // nothing: a key gesture ends there, and a key pressed before then continues it.
        const turns = yaw !== 0 || pitch !== 0 || on("roll-left") || on("roll-right");
        if (turns || zoom !== 0) {
            this.keyKind = turns ? "orbit" : (this.keyKind ?? "zoom");
        } else if (this.keyKind !== null) {
            const kind = this.keyKind;
            this.keyKind = null;
            this.onGestureEnd?.(kind);
        }

        if (this.wheelRun.frame()) {
            this.onGestureEnd?.("zoom");
        }

        for (const [action, frames] of owed) {
            owed.set(action, Math.max(0, frames - 1));
        }

        cam.updateCameraPosition();
    }
}
