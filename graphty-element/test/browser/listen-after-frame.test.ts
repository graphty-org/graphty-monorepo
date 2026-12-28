/**
 * @file `session.on(event, handler, { afterFrame: true })` hears a repaint only once a frame has
 * drawn it. A listener that re-reads the picture on `style:batch-changed` or `project:derived` used
 * to run in the task the repaint resolved in, before the frame that applies the paint, and its
 * work held that frame back: at 10k nodes a legend read there kept a new color off the screen for
 * 50-190 ms.
 */
import "../../src/graphty-element";

import { afterEach, assert, describe, test, vi } from "vitest";

import { mountElement, unmountElements } from "../helpers/mount-element";

afterEach(unmountElements);

// `history:changed` fires at the write, before its repaint has run: it is still heard only once that
// repaint is drawn, so any event is safe to hear after the frame.
const EVENTS = ["style:batch-changed", "project:derived", "history:changed"] as const;

// History bookkeeping with no repaint of its own: the layout coming to rest seals its arrangement
// into the history (`size`) after the frame that drew the edit. Every repaint queued before it is on
// the canvas already, so it may be heard with no new frame (#11753).
const NO_REPAINT = new Set(["size", "pending", "evict"]);

describe("a listener asking to hear events after the frame", () => {
    test("runs only after a frame has drawn the repaint it announces, once per event", async () => {
        const element = await mountElement();
        const s = element.session;
        await s.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);
        await element.waitForSettled();

        const scene = element.graph.getScene();
        const painter = element.graph.getStylePainter();
        let frames = 0;
        const counting = scene.onAfterRenderObservable.add(() => {
            frames++;
        });
        // Counted work: an after-frame call made before any frame since the event, or while paint
        // was still waiting to be applied.
        const early: string[] = [];
        const unpainted: string[] = [];
        const told: string[] = [];
        const heard: string[] = [];
        for (const event of EVENTS) {
            // The frame count at each detail told, in order: each that carries a repaint is heard
            // only after a later frame. Null for a detail with no repaint of its own.
            const framesAtEvent: Array<number | null> = [];
            s.on(event, (detail) => {
                const reason = "reason" in detail ? detail.reason : "";
                framesAtEvent.push(NO_REPAINT.has(reason) ? null : frames);
                told.push(event);
            });
            s.on(
                event,
                (detail) => {
                    heard.push(event);
                    const at = framesAtEvent.shift();
                    if (at !== null && frames <= (at ?? Infinity)) {
                        early.push("reason" in detail ? `${event}:${detail.reason}` : event);
                    }

                    if (painter.hasPending) {
                        unpainted.push(event);
                    }
                },
                { afterFrame: true },
            );
        }

        await s.styles.add({
            name: "Red",
            target: "node",
            selector: { match: "everything" },
            set: { "node.color": "#ff0000" },
        });
        await vi.waitFor(() => {
            assert.sameMembers(heard, told, "every event told is heard after the frame");
            assert.includeMembers(told, [...EVENTS]);
        });
        scene.onAfterRenderObservable.remove(counting);

        assert.deepEqual(early, [], "no after-frame listener ran before a frame was drawn");
        assert.deepEqual(unpainted, [], "no after-frame listener ran before the paint was applied");
    });

    test("an unsubscribe drops a detail still held", async () => {
        const element = await mountElement();
        const s = element.session;
        await s.data.addNodes([{ id: "a" }]);
        await element.waitForSettled();

        const heard: string[] = [];
        const told: string[] = [];
        s.on("style:batch-changed", () => {
            told.push("told");
        });
        const stop = s.on(
            "style:batch-changed",
            () => {
                heard.push("heard");
            },
            { afterFrame: true },
        );
        const stopOnTold = s.on("style:batch-changed", () => {
            stop();
        });

        // Subscribed after the stopped one, so once it has heard, the stopped one would have too.
        const witness: string[] = [];
        s.on(
            "style:batch-changed",
            () => {
                witness.push("heard");
            },
            { afterFrame: true },
        );

        await s.styles.add({
            name: "Red",
            target: "node",
            selector: { match: "everything" },
            set: { "node.color": "#ff0000" },
        });
        await vi.waitFor(() => {
            assert.deepEqual(witness, ["heard"]);
        });
        stopOnTold();

        assert.deepEqual(told, ["told"]);
        assert.deepEqual(heard, [], "a listener stopped before the frame is not called");
    });

    test("session.afterFrame() settles only after a frame has drawn the write before it", async () => {
        const element = await mountElement();
        const s = element.session;
        await s.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);
        await element.waitForSettled();

        const scene = element.graph.getScene();
        const painter = element.graph.getStylePainter();
        let frames = 0;
        const counting = scene.onAfterRenderObservable.add(() => {
            frames++;
        });
        await s.styles.add({
            name: "Red",
            target: "node",
            selector: { match: "everything" },
            set: { "node.color": "#ff0000" },
        });
        const framesAtWrite = frames;
        await s.afterFrame();
        scene.onAfterRenderObservable.remove(counting);

        // Counted work: frames drawn between the write and the wait settling, and paint left.
        assert.isAbove(frames, framesAtWrite, "a frame was drawn before it settled");
        assert.isFalse(painter.hasPending, "the write's paint was applied before it settled");
    });

    test("session.afterFrame() settles only once after-frame listeners have heard every event before it", async () => {
        const element = await mountElement();
        const s = element.session;
        await s.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);
        await element.waitForSettled();

        const told: string[] = [];
        const heard: string[] = [];
        for (const event of EVENTS) {
            s.on(event, () => {
                told.push(event);
            });
            s.on(
                event,
                () => {
                    heard.push(event);
                },
                { afterFrame: true },
            );
        }

        // Several edits in a row: details told while a listener's first wait runs are heard a round
        // later, which a caller of afterFrame() must not overtake.
        const layer = await s.styles.add({
            name: "Red",
            target: "node",
            selector: { match: "everything" },
            set: { "node.color": "#ff0000" },
        });
        await s.styles.update(layer.id, { set: { "node.color": "#00ff00" } });
        await s.styles.update(layer.id, { set: { "node.color": "#0000ff" } });
        const toldBefore = [...told];
        await s.afterFrame();

        assert.isAbove(toldBefore.length, EVENTS.length, "more than one round of events was told");
        assert.isAtLeast(heard.length, toldBefore.length, "every event told before the call was heard by then");
        assert.includeMembers(heard, toldBefore);
    });
});
