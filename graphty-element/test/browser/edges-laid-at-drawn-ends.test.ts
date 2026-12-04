/**
 * @file Under a simulation layout or a one-pass layout on the "objects" path, an edge between two nodes is laid
 * where the nodes are drawn, with no second read of their rows: the engine's `getEdgePosition` is never asked, and
 * every frame still draws each edge on its nodes (issue #10557: two random row reads per edge per frame were a
 * tenth of a running layout's frame at 50,000 nodes; issue #10638: the same reads were a quarter of placing every
 * edge after a switch to circular at 100,000 nodes).
 *
 * Run (from graphty-element):
 *   ../tools/with-browser.sh ../tools/low-priority.sh npx vitest run --project=browser test/browser/edges-laid-at-drawn-ends.test.ts
 */

import { afterEach, assert, describe, it } from "vitest";

import { SimulationLayoutEngine } from "../../src/layout/SimulationLayoutEngine";
import { SnapshotLayoutEngine } from "../../src/layout/SnapshotLayoutEngine";
import {
    assertAtRest,
    assertFollowed,
    assertLazy,
    checkWhileMoving,
    cleanUp,
    cleanups,
    mounted,
} from "../helpers/edges-follow";

afterEach(cleanUp);

/**
 * Count the calls of an engine class's own `getEdgePosition` until the test ends.
 * @param cls - The class: the simulation engines' or the one-pass layouts'.
 * @returns The count so far.
 */
function countEdgeReads(cls: typeof SimulationLayoutEngine | typeof SnapshotLayoutEngine): () => number {
    const proto = cls.prototype;
    const original = Object.getOwnPropertyDescriptor(proto, "getEdgePosition");
    assert.isDefined(original, `${cls.name} has its own getEdgePosition`);
    let calls = 0;
    const read = proto.getEdgePosition;
    proto.getEdgePosition = function (this: typeof proto, ...args: Parameters<typeof read>) {
        calls++;
        return read.apply(this, args);
    };
    cleanups.push(() => {
        Object.defineProperty(proto, "getEdgePosition", original);
    });
    return () => calls;
}

describe.each(["2d", "3d"] as const)("on the objects path in %s", (view) => {
    it.each(["arrow", "undirected"] as const)(
        "%s edges follow every frame of forceatlas2 with no edge read of the engine",
        async (kind) => {
            const element = await mounted("objects", view, kind);
            assertLazy(element);
            const reads = countEdgeReads(SimulationLayoutEngine);
            assertFollowed(await checkWhileMoving(element, kind, () => element.setLayout("forceatlas2", {})));
            assert.strictEqual(reads(), 0, "edges were laid at their drawn nodes, not read from the engine");
        },
    );

    it.each(["circular", "grid"] as const)(
        "arrowed edges rest between their nodes after a switch to %s, with no edge read of the engine",
        async (layout) => {
            const element = await mounted("objects", view, "arrow");
            assertLazy(element);
            const reads = countEdgeReads(SnapshotLayoutEngine);
            await element.setLayout(layout);
            await element.waitForSettled();
            await assertAtRest(element, "arrow");
            assert.strictEqual(reads(), 0, "edges were laid at their drawn nodes, not read from the engine");
        },
    );
});
