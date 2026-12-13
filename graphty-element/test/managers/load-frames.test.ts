import { afterEach, assert, describe, it, vi } from "vitest";

import { afterNextFrame, loadSlicer } from "../../src/managers/loadFrames";

describe("frames between a load's chunks", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("reads straight through where no render loop runs", () => {
        assert.isUndefined(afterNextFrame(false));
        assert.isUndefined(loadSlicer()(1, { rendering: false }));
    });

    it("spends at most half as long drawing between chunks as reading them, however long a frame takes (#10741, #11665)", async () => {
        // A clock the test moves: reading a chunk takes READ_MS, drawing a frame FRAME_MS, as a
        // software-rendered frame of a large graph does.
        const READ_MS = 10;
        const FRAME_MS = 1000;
        let now = 0;
        vi.stubGlobal("performance", { now: () => now });
        vi.stubGlobal("document", {
            visibilityState: "visible",
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
        });
        vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => {
            now += FRAME_MS;
            queueMicrotask(() => frame(now));
            return 0;
        });
        vi.stubGlobal(
            "MessageChannel",
            class {
                port1: { onmessage: (() => void) | null; close: () => void } = {
                    onmessage: null,
                    close: () => undefined,
                };
                port2 = {
                    postMessage: (): void => {
                        queueMicrotask(() => this.port1.onmessage?.());
                    },
                };
            },
        );

        const pause = loadSlicer();
        let reading = 0;
        let drawing = 0;
        for (let chunks = 1; chunks <= 200; chunks++) {
            now += READ_MS;
            reading += READ_MS;
            const before = now;
            await pause(chunks, { rendering: true });
            drawing += now - before;
        }

        // The first chunk is drawn at once, whatever it costs; after it, drawing takes at most a third of the load.
        assert.isAbove(drawing, 0, "the load draws a frame");
        assert.isAtMost(2 * (drawing - FRAME_MS), reading, `drew for ${drawing} ms while reading for ${reading} ms`);
    });
});
