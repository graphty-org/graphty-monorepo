/**
 * @file A real mouse press held down, and its release, for the gestures `userEvent` cannot make
 * (it only clicks: a press and a release together). Sent through the Chrome DevTools Protocol, so
 * the browser makes the events and hit testing, pointer capture and the listeners run as they do
 * for a person.
 */

import { cdp, commands, server } from "vitest/browser";

/** A protocol command and its parameters; the session's own type is too narrow to name them. */
type Send = (method: string, params?: Record<string, unknown>) => Promise<unknown>;

/**
 * A point of an element (its middle unless told) in the top page's viewport, where the protocol's
 * input lands. The test page runs in an iframe of the vitest page, possibly scaled to fit.
 * @param element - The element.
 * @param at - The point, in CSS pixels from the element's top left corner; its middle when unset.
 * @returns The point in the top page's CSS pixels.
 */
function middleOf(element: Element, at?: { readonly x: number; readonly y: number }): { x: number; y: number } {
    const rect = element.getBoundingClientRect();
    const x = rect.left + (at?.x ?? rect.width / 2);
    const y = rect.top + (at?.y ?? rect.height / 2);
    const frame = window.frameElement;
    if (frame === null) {
        return { x, y };
    }

    const box = frame.getBoundingClientRect();
    const scale = box.width / window.innerWidth;
    return { x: box.left + (frame.clientLeft + x) * scale, y: box.top + (frame.clientTop + y) * scale };
}

/**
 * A point of the test frame in the top page's viewport, where the protocol's input lands.
 * @param x - The x in the frame's CSS pixels.
 * @param y - The y in the frame's CSS pixels.
 * @returns The point in the top page's CSS pixels.
 */
function inTopPage(x: number, y: number): { x: number; y: number } {
    const frame = window.frameElement;
    if (frame === null) {
        return { x, y };
    }

    const box = frame.getBoundingClientRect();
    const scale = box.width / window.innerWidth;
    return { x: box.left + (frame.clientLeft + x) * scale, y: box.top + (frame.clientTop + y) * scale };
}

/**
 * Presses the mouse on the middle of an element, moves it in steps to a point and lets go there,
 * as a reader drags a row by its handle.
 * @param element - Where the press lands.
 * @param to - Where it is let go, in the test frame's CSS pixels.
 * @param to.x - Its x.
 * @param to.y - Its y.
 */
export async function dragTo(element: Element, to: { x: number; y: number }): Promise<void> {
    const session = cdp() as unknown as { send: Send };
    const from = middleOf(element);
    const end = inTopPage(to.x, to.y);
    const steps = 10;
    await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...from });
    await session.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        ...from,
        button: "left",
        buttons: 1,
        clickCount: 1,
    });
    for (let step = 1; step <= steps; step++) {
        await session.send("Input.dispatchMouseEvent", {
            type: "mouseMoved",
            x: from.x + ((end.x - from.x) * step) / steps,
            y: from.y + ((end.y - from.y) * step) / steps,
            button: "left",
            buttons: 1,
        });
    }
    await session.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        ...end,
        button: "left",
        buttons: 0,
        clickCount: 1,
    });
}

/**
 * Moves the mouse onto the middle of an element and leaves it there, as a reader hovers for a
 * tooltip. `userEvent.hover` waits for the element to be still, which a bar a few pixels wide in a
 * scaled test frame may never be to its eyes.
 * @param element - What the pointer rests on.
 */
export async function hoverOver(element: Element): Promise<void> {
    const session = cdp() as unknown as { send: Send };
    await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...middleOf(element) });
}

/**
 * Turns the mouse wheel over the middle of an element, as the reader's wheel does.
 * @param element - What the pointer is over.
 * @param deltaY - How far, in CSS pixels; negative scrolls up.
 */
export async function wheelOver(element: Element, deltaY: number): Promise<void> {
    const session = cdp() as unknown as { send: Send };
    await session.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...middleOf(element), deltaX: 0, deltaY });
}

/**
 * Swipes a finger down from the middle of an element, as on a touch screen: a finger moving down
 * scrolls the page up.
 * @param element - Where the finger goes down.
 * @param distance - How far the finger moves down, in CSS pixels.
 */
export async function swipeOver(element: Element, distance: number): Promise<void> {
    const session = cdp() as unknown as { send: Send };
    const { x, y } = middleOf(element);
    const steps = 10;
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (let step = 1; step <= steps; step++) {
        await session.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [{ x, y: y + (distance * step) / steps }],
        });
    }
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: false });
}

/**
 * Presses the mouse on the middle of an element, moves it sideways in steps and releases it, as the
 * reader drags a thumb or a handle.
 * @param element - Where the press lands.
 * @param dx - How far to move, in CSS pixels of the test page; negative moves left.
 * @param at - Where on the element the press lands, from its top left corner; its middle when unset.
 */
export async function dragAcross(element: Element, dx: number, at?: { x: number; y: number }): Promise<void> {
    const session = cdp() as unknown as { send: Send };
    const { x, y } = middleOf(element, at);
    const frame = window.frameElement;
    const scale = frame === null ? 1 : frame.getBoundingClientRect().width / window.innerWidth;
    const steps = 10;
    await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await session.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    for (let step = 1; step <= steps; step++) {
        await session.send("Input.dispatchMouseEvent", {
            type: "mouseMoved",
            x: x + (dx * scale * step) / steps,
            y,
            button: "left",
            buttons: 1,
        });
    }
    await session.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: x + dx * scale,
        y,
        button: "left",
        buttons: 0,
        clickCount: 1,
    });
}

/**
 * Drags a finger sideways from the middle of an element, as the reader drags a thumb or a handle on
 * a touch screen.
 * @param element - Where the finger goes down.
 * @param dx - How far it moves, in CSS pixels of the test page; negative moves left.
 */
export async function swipeAcross(element: Element, dx: number): Promise<void> {
    const session = cdp() as unknown as { send: Send };
    const { x, y } = middleOf(element);
    const frame = window.frameElement;
    const scale = frame === null ? 1 : frame.getBoundingClientRect().width / window.innerWidth;
    const steps = 10;
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (let step = 1; step <= steps; step++) {
        await session.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [{ x: x + (dx * scale * step) / steps, y }],
        });
    }
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: false });
}

/**
 * Puts a finger down on the middle of an element and keeps it there, still, until `released`
 * settles, then lifts it: a touch hold that lasts as long as the test's condition takes, never a
 * fixed time.
 * @param element - Where the finger goes down.
 * @param released - Resolves when the finger may lift (the menu the hold opens is showing).
 */
export async function touchHold(element: Element, released: () => Promise<unknown>): Promise<void> {
    const session = cdp() as unknown as { send: Send };
    const { x, y } = middleOf(element);
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
    try {
        await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        await released();
    } finally {
        await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await session.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    }
}

/**
 * Taps the middle of an element with a finger, as on a touch screen.
 * @param element - What the finger taps.
 */
export async function tap(element: Element): Promise<void> {
    const session = cdp() as unknown as { send: Send };
    const { x, y } = middleOf(element);
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: false });
}

/**
 * Spreads two fingers apart over an element, or brings them together with a negative distance, as
 * on a touch screen.
 * @param element - What the fingers land on, either side of its middle.
 * @param spread - How far each finger moves away from the middle, in CSS pixels.
 */
export async function pinchOver(element: Element, spread: number): Promise<void> {
    const session = cdp() as unknown as { send: Send };
    const { x, y } = middleOf(element);
    const gap = 80;
    const fingers = (apart: number): { id: number; x: number; y: number }[] => [
        { id: 0, x: x - apart, y },
        { id: 1, x: x + apart, y },
    ];
    const steps = 6;
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: fingers(gap) });
    for (let step = 1; step <= steps; step++) {
        await session.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: fingers(gap + (spread * step) / steps),
        });
    }
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: false });
}

/**
 * Holds one finger still on an element, puts a second beside it and moves that one away, as on a
 * touch screen: the first finger lands before anyone can know a pinch is coming.
 * @param element - What the first finger lands on, in its middle.
 * @param spread - How far the second finger moves right, in CSS pixels.
 */
export async function pinchFrom(element: Element, spread: number): Promise<void> {
    const session = cdp() as unknown as { send: Send };
    const { x, y } = middleOf(element);
    const gap = 80;
    const fingers = (apart: number): { id: number; x: number; y: number }[] => [
        { id: 0, x, y },
        { id: 1, x: x + apart, y },
    ];
    const steps = 6;
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ id: 0, x, y }] });
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: fingers(gap) });
    for (let step = 1; step <= steps; step++) {
        await session.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: fingers(gap + (spread * step) / steps),
        });
    }
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: false });
}

/**
 * Makes the browser a touch screen for what `run` does, so the styles for a coarse pointer apply,
 * and puts it back after.
 * @param run - What to do on it.
 * @returns settles once the browser is back.
 */
export async function onTouchScreen(run: () => Promise<void>): Promise<void> {
    const session = cdp() as unknown as { send: Send };
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
    try {
        await run();
    } finally {
        await session.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    }
}

/**
 * Sets the browser's own time zone for what `run` does, and puts it back after.
 * @param zone - An IANA zone name.
 * @param run - What to do in it.
 * @returns settles once the zone is back.
 */
export async function inBrowserZone(zone: string, run: () => Promise<void>): Promise<void> {
    const session = cdp() as unknown as { send: Send };
    await session.send("Emulation.setTimezoneOverride", { timezoneId: zone });
    try {
        await run();
    } finally {
        await session.send("Emulation.setTimezoneOverride", { timezoneId: "" });
    }
}

/**
 * Puts a finger down on the middle of an element, moves it down in steps, and lets the browser
 * cancel the touch there (`touchCancel`, so the page gets `pointercancel`), as when the system
 * takes the gesture away mid-drag.
 * @param element - Where the finger goes down.
 * @param distance - How far the finger moves down before the cancel, in CSS pixels.
 */
export async function touchDragCanceled(element: Element, distance: number): Promise<void> {
    const session = cdp() as unknown as { send: Send };
    const { x, y } = middleOf(element);
    const steps = 10;
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (let step = 1; step <= steps; step++) {
        await session.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [{ x, y: y + (distance * step) / steps }],
        });
    }
    await session.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
    await endTouchMode(session);
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: false });
}

/**
 * Taps once on a shield laid over the frame's corner, which takes the tap so nothing on the page
 * is touched, clicked or focused. A `touchCancel` sent through the protocol leaves Chromium's
 * renderer in its touch mode, where it never runs idle work again while frames are drawn
 * (`requestIdleCallback` only on its timeout), for this page and every test file after it in the
 * run: graphty-element's autosave, which writes when the page is idle, then waited its whole 10 s
 * on every write, and a file of reloads ran 232 s instead of 89 s (issue #10834). A touch that
 * ends with `touchEnd` leaves that mode.
 * @param session - The protocol session, with touch emulation on.
 */
async function endTouchMode(session: { send: Send }): Promise<void> {
    const shield = document.createElement("div");
    shield.style.cssText = "position:fixed;left:0;top:0;width:8px;height:8px;z-index:2147483647;touch-action:none";
    // Not passive: preventing the touch's default keeps the browser from making a click of it, and
    // the page's own listeners (an outside press closing a menu) never hear of it.
    shield.addEventListener("touchstart", (event) => {
        event.preventDefault();
    });
    for (const type of ["touchstart", "touchend", "pointerdown", "pointerup"]) {
        shield.addEventListener(type, (event) => {
            event.stopPropagation();
        });
    }
    document.body.append(shield);
    try {
        const at = middleOf(shield);
        await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
        await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } finally {
        shield.remove();
    }
}

/**
 * WebKit has no DevTools protocol, and Playwright cannot drag a file in from the desktop there. In
 * WebKit the drag is the browser's own drag events, carrying the file, sent to what is under the
 * element's middle: the app's handlers see what a drop from the desktop hands them.
 */
const NO_FILE_DRAG = server.browser !== "chromium";

/** The file being dragged in WebKit, from dragFileOver to dropFileOn. */
let dragged: { readonly file: string; readonly transfer: DataTransfer } | undefined;

/**
 * Sends one drag event carrying the file to what is under the element's middle (WebKit only).
 * @param element - What the drag is over.
 * @param type - The event.
 * @param file - The file's path on disk.
 */
async function sendFileDrag(element: Element, type: string, file: string): Promise<void> {
    if (dragged?.file !== file) {
        const base64 = await commands.readFile(file, "base64");
        const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
        const transfer = new DataTransfer();
        transfer.items.add(new File([bytes], file.split("/").pop() ?? file));
        dragged = { file, transfer };
    }
    const rect = element.getBoundingClientRect();
    const clientX = rect.left + rect.width / 2;
    const clientY = rect.top + rect.height / 2;
    const target = document.elementFromPoint(clientX, clientY) ?? element;
    const init = { bubbles: true, cancelable: true, composed: true, clientX, clientY };
    target.dispatchEvent(new DragEvent(type, { ...init, dataTransfer: dragged.transfer }));
}

/**
 * Drags a file from outside the window over the middle of an element and holds it there, as a
 * reader brings a file in from the desktop.
 * @param element - What the drag is over.
 * @param file - The file's path on disk.
 */
export async function dragFileOver(element: Element, file: string): Promise<void> {
    if (NO_FILE_DRAG) {
        await sendFileDrag(element, "dragenter", file);
        await sendFileDrag(element, "dragover", file);
        return;
    }
    const session = cdp() as unknown as { send: Send };
    const at = middleOf(element);
    const data = { items: [], files: [file], dragOperationsMask: 1 };
    await session.send("Input.dispatchDragEvent", { type: "dragEnter", ...at, data });
    await session.send("Input.dispatchDragEvent", { type: "dragOver", ...at, data });
}

/**
 * Moves a file held over the page (`dragFileOver`) to the middle of an element where it is drawn
 * now, as a reader follows a target that moved under the pointer.
 * @param element - What the drag moves over.
 * @param file - The file's path on disk.
 */
export async function moveFileOver(element: Element, file: string): Promise<void> {
    const session = cdp() as unknown as { send: Send };
    const data = { items: [], files: [file], dragOperationsMask: 1 };
    await session.send("Input.dispatchDragEvent", { type: "dragOver", ...middleOf(element), data });
}

/**
 * Lets go of a file dragged over an element with `dragFileOver`, dropping it there.
 * @param element - Where it is dropped.
 * @param file - The file's path on disk.
 */
export async function dropFileOn(element: Element, file: string): Promise<void> {
    if (NO_FILE_DRAG) {
        await sendFileDrag(element, "drop", file);
        dragged = undefined;
        return;
    }
    const session = cdp() as unknown as { send: Send };
    const data = { items: [], files: [file], dragOperationsMask: 1 };
    await session.send("Input.dispatchDragEvent", { type: "drop", ...middleOf(element), data });
}
