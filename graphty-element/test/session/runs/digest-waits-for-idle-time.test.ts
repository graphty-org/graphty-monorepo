/**
 * @file The data digest made ahead after the data moves takes only the browser's idle time
 * (`requestIdleCallback`), never a turn of its own between frames (#10909: its slices, chained on
 * timers, ran ahead of the frames that start a GPU force layout and doubled the time to its first
 * landing at 10,000 nodes).
 */

import { afterEach, assert, describe, it } from "vitest";

import { createGraphSession } from "../../../session";
import { whenIdle } from "../../../src/session/nextTask";
import { digestCounters } from "../../../src/session/project/digest";

type IdleCallback = () => void;
const holder = globalThis as { requestIdleCallback?: (callback: IdleCallback) => number };
const original = holder.requestIdleCallback;

/**
 * Settle once the idle work asked for so far has run: idle work runs in the order it was asked for.
 * @returns Settles after it.
 */
function idle(): Promise<void> {
    return new Promise<void>((done) => {
        whenIdle(done);
    });
}

afterEach(() => {
    holder.requestIdleCallback = original;
});

describe("the data digest made ahead waits for idle time (#10909)", () => {
    it("makes no slice of the digest until the browser reports idle time", async () => {
        const asked: IdleCallback[] = [];
        holder.requestIdleCallback = (callback) => asked.push(callback);

        const builds = digestCounters.dataBuilds;
        const made = digestCounters.dataMade;
        const session = createGraphSession();
        const count = 10_000;
        await session.data.addNodes(Array.from({ length: count }, (_, at) => ({ id: `n${String(at)}` })));
        await session.data.addEdges(
            Array.from({ length: count }, (_, at) => ({
                source: `n${String(at)}`,
                target: `n${String((at + 1) % count)}`,
            })),
        );
        // Turns that a timer-chained digest would have used to finish its slices.
        for (let turn = 0; turn < 50; turn++) {
            await idle();
        }
        assert.strictEqual(digestCounters.dataBuilds - builds, 0, "no slice ran without idle time");
        assert.isAbove(asked.length, 0, "the digest asked for idle time");

        // Hand idle time over until the digest is made: it needs several slices at this size.
        let granted = 0;
        while (digestCounters.dataMade === made && asked.length > 0) {
            asked.shift()?.();
            granted++;
            await idle();
        }
        assert.strictEqual(digestCounters.dataMade - made, 1, "made once idle time came");
        assert.isAbove(granted, 1, "made a slice per idle callback, not in one piece");
        session.dispose();
    });
});
