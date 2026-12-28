/**
 * @file A repaint owed to a graph write that has already ended is still paid (issue #11498).
 *
 * The element's `graph` hook leaves the whole-graph repaint to a later pass while a graph write is
 * still running (`paintOwed`), and that write's end schedules the pass that pays it. The hook
 * decides "a write is running" when its pass starts, then paints the rows the pass added (an
 * import's last chunk) and only then marks the repaint owed. A write that ended during that paint
 * found nothing owed and scheduled nothing, so the repaint stayed owed for good: no pass painted
 * the whole graph, and `project:derived` (which waits for an owed repaint) was never published
 * after the import, leaving a reader with the counts it read mid-import, before any edge was in.
 */

import { assert, describe, it, vi } from "vitest";

import { gates, setup } from "./fake-commands";

describe("a repaint owed to a graph write", () => {
    it("is paid when the write ended while the pass that owes it was painting", async () => {
        const { dispatcher, queue } = setup();
        const { lane } = dispatcher;
        let caughtUp = 0;
        dispatcher.events.caughtUp = () => {
            caughtUp++;
        };

        // The renderer's protocol: a pass that finds a graph write running leaves the whole-graph
        // repaint to it, after painting the rows it added (held open here by the test).
        let passes = 0;
        let painting: () => void = () => undefined;
        const rowsPainted = new Promise<void>((resolve) => {
            painting = resolve;
        });
        lane.register("graph", async () => {
            passes++;
            const writeRunning = dispatcher.graphWritesWaiting;
            await rowsPainted;
            if (writeRunning) {
                dispatcher.paintOwed = true;
            }
        });

        // An import holds the graph while it runs; it writes a chunk, and a pass starts on it.
        const load = dispatcher.dispatch({ op: "fake.import", name: "lfr", gate: "rest" });
        const turn = queue.next();
        dispatcher.graph.touch("rows");
        await vi.waitFor(() => {
            assert.strictEqual(passes, 1, "the pass over the chunk started");
        });

        // The import ends while that pass is still painting its rows, and then the pass ends.
        // (Its promise settles only once the picture has caught up, so the end is read off the queue.)
        gates.open("rest");
        await vi.waitFor(() => {
            assert.isFalse(dispatcher.graphWritesWaiting, "the import ended");
        });
        painting();
        await load;
        await turn;
        while (lane.deriving) {
            await lane.settled();
        }

        assert.isFalse(dispatcher.paintOwed, "no repaint is left owed to a write that has ended");
        assert.strictEqual(passes, 2, "a pass after the import paints the whole graph");
        await vi.waitFor(() => {
            assert.isAtLeast(caughtUp, 1, "project:derived follows the import");
        });
    });
});
