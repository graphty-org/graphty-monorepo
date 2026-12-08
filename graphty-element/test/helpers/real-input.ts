/**
 * @file Real input for browser tests: the mouse, the wheel, touch and the device pixel ratio,
 * sent through the Chrome DevTools Protocol, so every event is made by the browser's own input
 * pipeline -- hit testing, pointer capture, `touch-action`, focus and the canvas's listeners all
 * run as they do for a person. A test that calls `scene.onPointerObservable.notifyObservers` or
 * writes a controller's private state skips every one of those, and so passes when they break.
 *
 * Points are CSS pixels from the target element's top-left corner, the pixels
 * `nodeScreenPosition` and `worldToScreen` return. The test page runs in an iframe of the vitest
 * page, possibly scaled to fit, so each point is mapped into the top page's coordinates first.
 * The keyboard needs no protocol: `userEvent.keyboard` already presses real keys, and `holdKey` and
 * `releaseKey` only name the hold and the release.
 */

import { cdp, commands, server, userEvent } from "vitest/browser";

/** A point in CSS pixels from an element's top-left corner. */
export interface Point {
    readonly x: number;
    readonly y: number;
}

/**
 * Where a node is drawn, as a point to send the pointer to.
 * @param target - The graph or the element, whose `nodeScreenPosition` places the node.
 * @param id - The node.
 * @returns Its center in CSS pixels from the canvas's top-left corner.
 */
export function nodePoint(
    target: { nodeScreenPosition(id: string | number): { x: number; y: number; visible: boolean } | undefined },
    id: string | number,
): Point {
    const at = target.nodeScreenPosition(id);
    if (at?.visible !== true) {
        throw new Error(`node ${String(id)} is not drawn on screen`);
    }

    return { x: at.x, y: at.y };
}

/** A protocol command and its parameters; the session's own type is too narrow to name them. */
type Send = (method: string, params?: Record<string, unknown>) => Promise<unknown>;

/**
 * The page's DevTools session.
 * @returns A function sending one protocol command.
 */
function send(): Send {
    if (server.browser !== "chromium") {
        // WebKit has no DevTools protocol: the interactions-webkit project's dispatchMouseEvent command makes
        // the mouse events with Playwright instead (vitest.config.ts). Wheel, touch and the device pixel ratio
        // are Chromium only.
        const { dispatchMouseEvent } = commands as unknown as {
            dispatchMouseEvent?: (params?: Record<string, unknown>) => Promise<unknown>;
        };
        return async (method, params) => {
            if (method !== "Input.dispatchMouseEvent" || dispatchMouseEvent === undefined) {
                throw new Error(`${method} needs the DevTools protocol, which ${server.browser} has not got`);
            }

            // Sent on the whole pixel `reachable` names, so the pointer lands where the test says it does.
            const { x, y } = params as { x: number; y: number };
            return dispatchMouseEvent({ ...params, x: Math.round(x), y: Math.round(y) });
        };
    }

    const session = cdp() as unknown as { send: Send };
    return (method, params) => session.send(method, params);
}

/**
 * Map a point on an element to the top page's viewport, where the protocol's input lands.
 * @param element - The element the point is on.
 * @param point - The point, in CSS pixels from the element's top-left corner.
 * @returns The same point in the top page's CSS pixels.
 * @throws When the point is off the test page: input there reaches nothing, and the element only sees
 *     `pointerleave`, so a test sending it would pass or fail for the wrong reason.
 */
export function toPage(element: Element, point: Point): Point {
    const rect = element.getBoundingClientRect();
    const onPage = { x: rect.left + point.x, y: rect.top + point.y };
    if (onPage.x < 0 || onPage.y < 0 || onPage.x >= window.innerWidth || onPage.y >= window.innerHeight) {
        throw new Error(
            `point (${point.x}, ${point.y}) on the element is (${onPage.x}, ${onPage.y}) on the page, ` +
                `outside the ${window.innerWidth} x ${window.innerHeight} px test page`,
        );
    }

    const frame = window.frameElement;
    if (frame === null) {
        return { x: rect.left + point.x, y: rect.top + point.y };
    }

    // The test frame may be scaled down to fit the runner's page: its box in the parent over its
    // own layout width is that scale.
    const box = frame.getBoundingClientRect();
    const scale = box.width / window.innerWidth;
    return {
        x: box.left + frame.clientLeft * scale + (rect.left + point.x) * scale,
        y: box.top + frame.clientTop * scale + (rect.top + point.y) * scale,
    };
}

/**
 * Where the pointer really lands when sent to a point. Chromium's protocol takes fractional pixels, so that is the
 * point itself. Playwright's WebKit mouse drops the fraction of the top page's coordinate, and the test frame is
 * scaled, so there the pointer lands up to a pixel over the frame's scale short of the point: a test that reads
 * `elementAt` or `screenToWorld` beside a pointer event asks them about this point.
 * @param element - The element the point is on.
 * @param point - The point asked for, in CSS pixels from the element's top-left corner.
 * @returns The point the browser's pointer events will report, on the same element.
 */
export function reachable(element: Element, point: Point): Point {
    if (server.browser === "chromium") {
        return point;
    }

    const at = toPage(element, point);
    const page = { x: Math.round(at.x), y: Math.round(at.y) };
    const rect = element.getBoundingClientRect();
    const frame = window.frameElement;
    if (frame === null) {
        return { x: page.x - rect.left, y: page.y - rect.top };
    }

    const box = frame.getBoundingClientRect();
    const scale = box.width / window.innerWidth;
    return {
        x: (page.x - box.left - frame.clientLeft * scale) / scale - rect.left,
        y: (page.y - box.top - frame.clientTop * scale) / scale - rect.top,
    };
}

/** Whether the event's button is held down: 1 when it is. */
type Buttons = 0 | 1;

/** A mouse button, as the protocol names it. */
export type Button = "left" | "middle" | "right";

/** Each button's bit in the protocol's `buttons` field. */
const BUTTON_BITS: Record<Button, number> = { left: 1, right: 2, middle: 4 };

/** Modifier keys held with the mouse, as the protocol encodes them. */
export interface Modifiers {
    readonly alt?: boolean;
    readonly ctrl?: boolean;
    readonly meta?: boolean;
    readonly shift?: boolean;
}

/**
 * The protocol's modifier bit field.
 * @param modifiers - The keys held.
 * @returns Alt=1, Ctrl=2, Meta=4, Shift=8.
 */
function modifierBits(modifiers: Modifiers = {}): number {
    return (
        (modifiers.alt === true ? 1 : 0) |
        (modifiers.ctrl === true ? 2 : 0) |
        (modifiers.meta === true ? 4 : 0) |
        (modifiers.shift === true ? 8 : 0)
    );
}

/**
 * One mouse event.
 * @param type - mouseMoved, mousePressed or mouseReleased.
 * @param element - The element the point is on.
 * @param point - Where, on the element.
 * @param buttons - The buttons held during the event.
 * @param modifiers - The modifier keys held.
 * @param timestamp - When the event happened, in seconds since the epoch; the browser stamps it
 *     with the time it arrives when this is left out.
 * @param button - Which button.
 * @param clickCount - The press's click count.
 * @param pointerType - The pointer: a mouse, or a pen (the protocol sends a pen as a mouse event).
 */
async function mouseEvent(
    type: "mouseMoved" | "mousePressed" | "mouseReleased",
    element: Element,
    point: Point,
    buttons: Buttons,
    modifiers?: Modifiers,
    timestamp?: number,
    button: Button = "left",
    clickCount = 1,
    pointerType: "mouse" | "pen" = "mouse",
): Promise<void> {
    const at = toPage(element, point);
    await send()("Input.dispatchMouseEvent", {
        type,
        x: at.x,
        y: at.y,
        button: type === "mouseMoved" && buttons === 0 ? "none" : button,
        buttons: buttons === 0 ? 0 : BUTTON_BITS[button],
        clickCount: type === "mouseMoved" ? 0 : clickCount,
        modifiers: modifierBits(modifiers),
        pointerType,
        ...(timestamp === undefined ? {} : { timestamp }),
    });
}

/**
 * Stamps for the events of one quick gesture, the first now and each next one a millisecond later, in the
 * protocol's seconds since the epoch. Left out, the browser stamps each event when its message arrives, and
 * the press and release of a click are two messages relayed separately from the test page through the
 * vitest server: a stall of that relay between them put 300 ms and more between the stamps, and the element,
 * which tells a click from a long press by the stamps (NodeBehavior.ts pointerEventTime), selected nothing
 * (issue #11471). Stamped here, a gesture sent as a quick one is a quick one however late its messages land.
 * @returns The stamp for the next event of the gesture.
 */
function gestureClock(): () => number {
    const start = Date.now();
    let step = 0;
    return () => (start + step++) / 1000;
}

/**
 * Move a pen hovering over the screen, its tip not touching it.
 * @param element - The element the point is on.
 * @param point - Where to.
 */
export async function penHover(element: Element, point: Point): Promise<void> {
    await mouseEvent("mouseMoved", element, point, 0, undefined, undefined, "left", 1, "pen");
}

/**
 * Touch a pen to one point and lift it, the touch and the lift sent together, as `click` sends its press and release.
 * @param element - The element the point is on.
 * @param point - Where.
 */
export async function penTap(element: Element, point: Point): Promise<void> {
    await penHover(element, point);
    const at = gestureClock();
    await Promise.all([
        mouseEvent("mousePressed", element, point, 1, undefined, at(), "left", 1, "pen"),
        mouseEvent("mouseReleased", element, point, 0, undefined, at(), "left", 1, "pen"),
    ]);
}

/**
 * Move the mouse, no button held.
 * @param element - The element the point is on.
 * @param point - Where to.
 */
export async function hover(element: Element, point: Point): Promise<void> {
    await mouseEvent("mouseMoved", element, point, 0);
}

/**
 * Press and release a button, the left by default, at one point.
 * @param element - The element the point is on.
 * @param point - Where.
 * @param modifiers - Modifier keys held.
 * @param button - Which button.
 */
export async function click(
    element: Element,
    point: Point,
    modifiers?: Modifiers,
    button: Button = "left",
): Promise<void> {
    await mouseEvent("mouseMoved", element, point, 0, modifiers);
    // Press and release sent together, not one awaited after the other: the element counts a
    // press held over 300 ms as no click (Graph.ts CLICK_MAX_DURATION_MS), and on a loaded machine
    // the round trip between two awaited sends alone can take that long. The protocol delivers
    // them in order, each stamped as part of one quick click (gestureClock).
    const at = gestureClock();
    await Promise.all([
        mouseEvent("mousePressed", element, point, 1, modifiers, at(), button),
        mouseEvent("mouseReleased", element, point, 0, modifiers, at(), button),
    ]);
}

/**
 * A left click whose hand shook: press at one point, move with the button held to another, and
 * release there. All events are sent together, as `click` sends its press and release, so the
 * press never reads as a long press however busy the page is; the protocol delivers them in order.
 * @param element - The element the points are on.
 * @param point - Where the press is.
 * @param shaken - Where the release is.
 */
export async function shakyClick(element: Element, point: Point, shaken: Point): Promise<void> {
    await mouseEvent("mouseMoved", element, point, 0);
    const at = gestureClock();
    await Promise.all([
        mouseEvent("mousePressed", element, point, 1, undefined, at()),
        mouseEvent("mouseMoved", element, shaken, 1, undefined, at()),
        mouseEvent("mouseReleased", element, shaken, 0, undefined, at()),
    ]);
}

/**
 * Press and release the right button at one point, as a context-menu click does.
 * @param element - The element the point is on.
 * @param point - Where.
 */
export async function rightClick(element: Element, point: Point): Promise<void> {
    await click(element, point, undefined, "right");
}

/**
 * Two clicks of the left button at one point, as a double-click: the second press carries a click
 * count of two, so the browser raises `dblclick`, which is what the element expands on. All four
 * events are sent together, as a mouse sends them; the protocol delivers them in order.
 * @param element - The element the point is on.
 * @param point - Where.
 * @param shaken - Where the last release lands, when the hand drifted; the point by default.
 */
export async function doubleClick(element: Element, point: Point, shaken = point): Promise<void> {
    await mouseEvent("mouseMoved", element, point, 0);
    await Promise.all([
        mouseEvent("mousePressed", element, point, 1, undefined, undefined, "left", 1),
        mouseEvent("mouseReleased", element, point, 0, undefined, undefined, "left", 1),
        mouseEvent("mousePressed", element, point, 1, undefined, undefined, "left", 2),
        mouseEvent("mouseReleased", element, shaken, 0, undefined, undefined, "left", 2),
    ]);
}

/**
 * Press and release the left button at one point, the two events stamped `heldMs` apart, so the
 * element sees a button held that long however quickly the page gets to them. Both stamps are in
 * the past when they are sent.
 * @param element - The element the point is on.
 * @param point - Where.
 * @param heldMs - How long the button was down, by the events' own stamps.
 * @param beforeRelease - Run after the press is handled and before the release is sent.
 */
export async function pressFor(
    element: Element,
    point: Point,
    heldMs: number,
    beforeRelease?: () => void,
): Promise<void> {
    const releasedAt = (performance.timeOrigin + performance.now()) / 1000;
    await mouseEvent("mouseMoved", element, point, 0);
    await mouseEvent("mousePressed", element, point, 1, undefined, releasedAt - heldMs / 1000);
    beforeRelease?.();
    await mouseEvent("mouseReleased", element, point, 0, undefined, releasedAt);
}

/**
 * Move the mouse to a point and press a button there, the left by default, holding it.
 * @param element - The element the point is on.
 * @param point - Where.
 * @param modifiers - Modifier keys held.
 * @param button - Which button.
 */
export async function press(
    element: Element,
    point: Point,
    modifiers?: Modifiers,
    button: Button = "left",
): Promise<void> {
    await mouseEvent("mouseMoved", element, point, 0, modifiers);
    await mouseEvent("mousePressed", element, point, 1, modifiers, undefined, button);
}

/**
 * Move the mouse in one step with a button held, the left by default, as after `press`.
 * @param element - The element the point is on.
 * @param point - Where to.
 * @param modifiers - Modifier keys held.
 * @param button - Which button is held.
 */
export async function moveHeld(
    element: Element,
    point: Point,
    modifiers?: Modifiers,
    button: Button = "left",
): Promise<void> {
    await mouseEvent("mouseMoved", element, point, 1, modifiers, undefined, button);
}

/**
 * Release a button, the left by default, at a point, as after `press`.
 * @param element - The element the point is on.
 * @param point - Where.
 * @param modifiers - Modifier keys held.
 * @param button - Which button.
 */
export async function release(
    element: Element,
    point: Point,
    modifiers?: Modifiers,
    button: Button = "left",
): Promise<void> {
    await mouseEvent("mouseReleased", element, point, 0, modifiers, undefined, button);
}

/**
 * Press the left button at one point, move to another in steps, and release there.
 * @param element - The element the points are on.
 * @param from - Where the press is.
 * @param to - Where the release is.
 * @param steps - How many moves between them.
 * @param held - Run at `to` with the button still down, before the release.
 * @param modifiers - Modifier keys held throughout.
 * @param button - The button held.
 */
export async function drag(
    element: Element,
    from: Point,
    to: Point,
    steps = 8,
    held?: () => Promise<void>,
    modifiers?: Modifiers,
    button: Button = "left",
): Promise<void> {
    await mouseEvent("mouseMoved", element, from, 0, modifiers);
    await mouseEvent("mousePressed", element, from, 1, modifiers, undefined, button);
    for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        await mouseEvent(
            "mouseMoved",
            element,
            { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t },
            1,
            modifiers,
            undefined,
            button,
        );
        // One frame between moves, as a hand gives: the element reads the pointer once a frame.
        await nextFrame();
    }

    await held?.();
    await mouseEvent("mouseReleased", element, to, 0, modifiers, undefined, button);
}

/**
 * Turn the mouse wheel over a point.
 * @param element - The element the point is on.
 * @param point - Where the pointer is.
 * @param deltaY - How far; positive scrolls down (away from the reader).
 * @param deltaX - How far sideways; positive scrolls right.
 * @param modifiers - Modifier keys held; Ctrl is how a browser reports a trackpad pinch.
 */
export async function wheel(
    element: Element,
    point: Point,
    deltaY: number,
    deltaX = 0,
    modifiers?: Modifiers,
): Promise<void> {
    const at = toPage(element, point);
    await send()("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x: at.x,
        y: at.y,
        deltaX,
        deltaY,
        modifiers: modifierBits(modifiers),
    });
}

/**
 * One finger pressed at a point, moved to another in steps, and lifted.
 * @param element - The element the points are on.
 * @param from - Where the finger lands.
 * @param to - Where it lifts.
 * @param steps - How many moves between.
 */
export async function touchDrag(element: Element, from: Point, to: Point, steps = 8): Promise<void> {
    const finger = (point: Point): Record<string, number>[] => {
        const at = toPage(element, point);
        return [{ x: at.x, y: at.y, id: 0, radiusX: 1, radiusY: 1, force: 1 }];
    };

    await send()("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: finger(from) });
    for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        await send()("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: finger({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t }),
        });
        await nextFrame();
    }

    await send()("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

/**
 * A two-finger pinch, both fingers on a horizontal line through `center`.
 * @param element - The element the fingers are on.
 * @param center - The midpoint between the fingers.
 * @param fromGap - The distance between the fingers when they land.
 * @param toGap - The distance when they lift; larger spreads (zoom in), smaller pinches.
 * @param steps - How many moves between.
 */
export async function pinch(element: Element, center: Point, fromGap: number, toGap: number, steps = 8): Promise<void> {
    const lift = await holdPinch(element, center, fromGap, toGap, steps);
    await lift();
}

/**
 * The fingers of a pinch, moved and left on the element, so other input can happen during it.
 * @param element - The element the fingers are on.
 * @param center - The midpoint between the fingers.
 * @param fromGap - The distance between the fingers when they land.
 * @param toGap - The distance they stop at.
 * @param steps - How many moves between.
 * @returns A function that lifts both fingers; passed true, the browser cancels the touches
 *     instead, as it does when the system takes them over.
 */
export async function holdPinch(
    element: Element,
    center: Point,
    fromGap: number,
    toGap: number,
    steps = 8,
): Promise<(canceled?: boolean) => Promise<void>> {
    const fingers = (gap: number): Record<string, number>[] =>
        [-1, 1].map((side, id) => {
            const at = toPage(element, { x: center.x + (side * gap) / 2, y: center.y });
            return { x: at.x, y: at.y, id, radiusX: 1, radiusY: 1, force: 1 };
        });

    await send()("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: fingers(fromGap) });
    for (let i = 1; i <= steps; i++) {
        await send()("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: fingers(fromGap + ((toGap - fromGap) * i) / steps),
        });
        await nextFrame();
    }

    return async (canceled = false) => {
        await send()("Input.dispatchTouchEvent", { type: canceled ? "touchCancel" : "touchEnd", touchPoints: [] });
    };
}

/**
 * A two-finger turn: both fingers `gap` apart through `center`, turned together about it.
 * @param element - The element the fingers are on.
 * @param center - The midpoint between the fingers, which stays put.
 * @param gap - The distance between the fingers, which stays the same.
 * @param degrees - How far the fingers turn, clockwise on screen.
 * @param steps - How many moves between.
 * @param lead - The finger (0 or 1) that moves a moment before the other at each step, as one
 *     finger of a hand leads; left out, both move in one touch event and the browser picks which
 *     one's pointer move it sends first.
 */
export async function twist(
    element: Element,
    center: Point,
    gap: number,
    degrees: number,
    steps = 8,
    lead?: 0 | 1,
): Promise<void> {
    const fingers = (turn: number, other = turn): Record<string, number>[] =>
        [-1, 1].map((side, id) => {
            const angle = ((lead === undefined || id === lead ? turn : other) * Math.PI) / 180;
            const at = toPage(element, {
                x: center.x + (side * gap * Math.cos(angle)) / 2,
                y: center.y + (side * gap * Math.sin(angle)) / 2,
            });
            return { x: at.x, y: at.y, id, radiusX: 1, radiusY: 1, force: 1 };
        });

    await send()("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: fingers(0) });
    for (let i = 1; i <= steps; i++) {
        if (lead !== undefined) {
            await send()("Input.dispatchTouchEvent", {
                type: "touchMove",
                touchPoints: fingers((degrees * i) / steps, (degrees * (i - 1)) / steps),
            });
        }
        await send()("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: fingers((degrees * i) / steps) });
        await nextFrame();
    }

    await send()("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

/** Keys `holdKey` pressed and nothing has released yet. */
const heldKeys = new Set<string>();

/**
 * Press a key and hold it, on whatever has focus: a real key press, through `userEvent`.
 * @param key - The key, as `KeyboardEvent.key` names it ("w", "ArrowLeft", "+").
 */
export async function holdKey(key: string): Promise<void> {
    await userEvent.keyboard(`{${key}>}`);
    heldKeys.add(key);
}

/**
 * Release a key `holdKey` pressed.
 * @param key - The key.
 */
export async function releaseKey(key: string): Promise<void> {
    await userEvent.keyboard(`{/${key}}`);
    heldKeys.delete(key);
}

/**
 * Press and release a key, on whatever has focus: one quick tap, through `userEvent`.
 * Press and release go in one call, not as `holdKey` then `releaseKey`: each call is a message relayed
 * from the test page through the vitest server to the browser, and a stall of that relay between two
 * calls left the key held for a second, so a camera key moved at its held speed all that time instead
 * of one tap's step (issue #11688). In one call the server sends both back to back.
 * @param key - The key, as `KeyboardEvent.key` names it ("w", "Escape", "=").
 */
export async function tapKey(key: string): Promise<void> {
    await userEvent.keyboard(`{${key}}`);
}

/**
 * Release every key still held, so a key a test left down does not carry into the next test.
 * Call it from `afterEach`.
 */
export async function releaseHeldKeys(): Promise<void> {
    for (const key of [...heldKeys]) {
        await releaseKey(key);
    }
}

/**
 * Run with the page at another device pixel ratio, as on a high-DPI screen, and put it back.
 * @param ratio - The device pixel ratio, such as 2.
 * @param body - What to run at that ratio.
 * @returns What `body` returns.
 */
export async function withDevicePixelRatio<T>(ratio: number, body: () => Promise<T>): Promise<T> {
    const protocol = send();
    // A width and height of 0 keep the page's own size: only the ratio changes.
    await protocol("Emulation.setDeviceMetricsOverride", {
        width: 0,
        height: 0,
        deviceScaleFactor: ratio,
        mobile: false,
    });
    try {
        return await body();
    } finally {
        await protocol("Emulation.clearDeviceMetricsOverride");
    }
}

/**
 * Wait one animation frame.
 * @returns When the next frame starts.
 */
export function nextFrame(): Promise<void> {
    return new Promise((resolve) => {
        requestAnimationFrame(() => {
            resolve();
        });
    });
}
