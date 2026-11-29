/**
 * @file Under a simulation layout on the "objects" path, an edge between two nodes is laid where the nodes are
 * drawn, with no second read of their rows: the engine's `getEdgePosition` is never asked while the layout runs,
 * and every frame still draws each edge on its nodes (issue #10557: two random row reads per edge per frame were a
 * tenth of a running layout's frame at 50,000 nodes).
 *
 * Run (from graphty-element):
 *   ../tools/with-browser.sh ../tools/low-priority.sh npx vitest run --project=browser test/browser/edges-laid-at-drawn-ends.test.ts
 */

import { afterEach, assert, describe, it } from "vitest";

import { SimulationLayoutEngine } from "../../src/layout/SimulationLayoutEngine";
import { assertFollowed, assertLazy, checkWhileMoving, cleanUp, cleanups, mounted } from "../helpers/edges-follow";

afterEach(cleanUp);

/**
 * Count the calls of the simulation engines' `getEdgePosition` until the test ends.
 * @returns The count so far.
 */
function countEdgeReads(): () => number {
    const proto = SimulationLayoutEngine.prototype;
    const original = Object.getOwnPropertyDescriptor(proto, "getEdgePosition");
    assert.isDefined(original, "SimulationLayoutEngine has its own getEdgePosition");
    let calls = 0;
    const read = proto.getEdgePosition;
    proto.getEdgePosition = function (this: SimulationLayoutEngine, ...args: Parameters<typeof read>) {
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
            const reads = countEdgeReads();
            assertFollowed(await checkWhileMoving(element, kind, () => element.setLayout("forceatlas2", {})));
            assert.strictEqual(reads(), 0, "edges were laid at their drawn nodes, not read from the engine");
        },
    );
});
