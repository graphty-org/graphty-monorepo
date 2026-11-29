/**
 * @file The element's layout manager driven through a real session's layout ops, as a drawn graph
 * wires its `layout` hook: what a chosen layout reports and places, the option refusals that leave
 * the layout as it was, pause and play, the 2D/3D switch (the held frame on flattening, the rise
 * into depth), reduced motion, and undo and redo of a layout choice. The binding is
 * test/helpers/session-bound-data-manager.ts.
 */

import "../../src/layout";

import { assert, describe, it } from "vitest";

import { isGraphtyError } from "../../src/errors";
import { type BoundDataManager, sessionBoundDataManager } from "../helpers/session-bound-data-manager";

/**
 * A session whose layout ops reach its layout manager, holding n nodes: a path n0 - n1 - ... or,
 * with `complete`, every pair joined.
 * @param n - How many nodes.
 * @param complete - Join every pair instead of each node to the next.
 * @returns The harness.
 */
async function graphOf(n: number, complete = false): Promise<BoundDataManager> {
    const h = sessionBoundDataManager({ drivesLayout: true });
    const ids = Array.from({ length: n }, (_, i) => `n${i}`);
    await h.session.data.addNodes(ids.map((id) => ({ id })));
    const edges: { src: string; dst: string }[] = [];
    ids.forEach((src, i) => {
        ids.slice(i + 1).forEach((dst, j) => {
            if (complete || j === 0) {
                edges.push({ src, dst });
            }
        });
    });
    await h.session.data.addEdges(edges);
    return h;
}

/**
 * Where the layout has each node.
 * @param h - The harness.
 * @returns One position per node, in the order the nodes are stored.
 */
function positions(h: BoundDataManager): [number, number, number][] {
    return [...h.dataManager.nodes.values()].map((node) => {
        const at = h.layoutManager.getNodePosition(node);
        assert.isDefined(at, `node ${String(node.id)} has a position`);
        return at;
    });
}

/**
 * The code and details of the error a promise rejects with.
 * @param promise - The promise.
 * @returns The code and details, or "resolved" when it did not reject.
 */
async function refusal(promise: Promise<unknown>): Promise<{ code: string; details: unknown } | "resolved"> {
    try {
        await promise;
        return "resolved";
    } catch (error) {
        if (!isGraphtyError(error)) {
            throw error;
        }

        return { code: error.code, details: error.details };
    }
}

describe("a layout manager a session drives", () => {
    it("reports and places what a static layout holds once it is chosen", async () => {
        const h = await graphOf(5);
        await h.session.layout.set("circular");

        assert.isTrue(h.layoutManager.hasLayoutEngine());
        assert.strictEqual(h.layoutManager.layoutType, "circular");
        assert.deepInclude(h.layoutManager.getStats(), {
            layoutType: "circular",
            isSettled: true,
            isPaused: false,
            nodeCount: 5,
            edgeCount: 4,
        });
        assert.lengthOf([...h.layoutManager.nodes], 5);
        assert.lengthOf([...h.layoutManager.edges], 4);
        const placed = new Set(positions(h).map((at) => at.join(",")));
        assert.strictEqual(placed.size, 5, "every node is placed somewhere of its own");
    });

    it("refuses an option the layout does not take, or a value it does not accept, and keeps the layout", async () => {
        const h = await graphOf(5);
        await h.session.layout.set("circular");

        assert.deepStrictEqual(await refusal(h.session.layout.set("circular", { options: { bogus: 1 } })), {
            code: "E_UNKNOWN_OPTION",
            details: { kind: "layout", id: "circular", option: "bogus" },
        });
        assert.deepStrictEqual(await refusal(h.session.layout.set("bfs", { options: {} })), {
            code: "E_OPTION_RANGE",
            details: { kind: "layout", id: "bfs", option: "start" },
        });
        assert.deepStrictEqual(await refusal(h.session.layout.set("bfs", { options: { start: true } })), {
            code: "E_OPTION_RANGE",
            details: { kind: "layout", id: "bfs", option: "start", value: true },
        });
        assert.strictEqual(h.layoutManager.layoutType, "circular", "no refusal replaced the layout");
        assert.strictEqual(h.session.layout.id, "circular");
    });

    it("refuses planar over a graph that is not planar and keeps the layout it had", async () => {
        const h = await graphOf(5, true);
        await h.session.layout.set("circular");

        const refused = await refusal(h.session.layout.set("planar"));
        assert.notStrictEqual(refused, "resolved");
        assert.strictEqual(refused === "resolved" ? null : refused.code, "E_NOT_PLANAR");
        assert.strictEqual(h.layoutManager.layoutType, "circular");
        assert.isTrue(h.layoutManager.publishOrReport(), "the layout kept still publishes");
    });

    it("is paused part-way by pause and running again on play", async () => {
        const h = await graphOf(5);
        await h.session.layout.set("force", { engine: "ngraph", options: { seed: 1 } });
        assert.strictEqual(h.layoutManager.motion, "running");

        await h.session.layout.pause();
        assert.strictEqual(h.layoutManager.motion, "paused");
        assert.isTrue(h.layoutManager.isPaused);
        assert.isTrue(h.layoutManager.getStats().isPaused);

        await h.session.layout.play();
        assert.strictEqual(h.layoutManager.motion, "running");
        assert.isFalse(h.layoutManager.isPaused);
    });

    it("holds one frame after flattening into 2D, and rises back into depth over 60 steps", async () => {
        const h = await graphOf(5);
        await h.session.layout.set("force", { engine: "ngraph", options: { seed: 1 } });

        await h.session.layout.setDimension("2d");
        assert.strictEqual(h.layoutManager.dimension, 2);
        assert.isTrue(h.layoutManager.takeFrameHold(), "the frame after flattening is held");
        assert.isFalse(h.layoutManager.takeFrameHold(), "only that one");
        assert.isTrue(
            positions(h).every((at) => at[2] === 0),
            "every node is on the plane",
        );

        await h.session.layout.setDimension("3d");
        assert.strictEqual(h.layoutManager.dimension, 3);
        assert.isFalse(h.layoutManager.isSettled, "a drawing rising into 3D is not final");
        let steps = 0;
        while (!h.layoutManager.isSettled && steps < 1000) {
            h.layoutManager.stepBatch();
            steps++;
        }
        assert.strictEqual(steps, 60, "the rise takes its 60 steps");
        assert.isTrue(
            positions(h).some((at) => at[2] !== 0),
            "the nodes left the plane",
        );
    });

    it("steps unseen under reduced motion, publishing nothing until the layout settles", async () => {
        const h = await graphOf(5);
        await h.session.layout.set("force", { engine: "ngraph", options: { seed: 1 } });
        h.layoutManager.reducedMotion = true;
        const published = h.layoutManager.steppedPublishes;

        h.layoutManager.stepBatch();
        assert.isTrue(h.layoutManager.drawingHeld, "the drawing is held while the layout runs unseen");
        assert.strictEqual(h.layoutManager.steppedPublishes, published, "the unseen step published nothing");
    });

    it("builds the earlier layout again on undo, and the later one on redo", async () => {
        const h = await graphOf(5);
        await h.session.layout.set("circular");
        await h.session.layout.set("random");

        await h.session.undo();
        assert.strictEqual(h.layoutManager.layoutType, "circular");
        assert.strictEqual(h.session.layout.id, "circular");

        await h.session.redo();
        assert.strictEqual(h.layoutManager.layoutType, "random");
        assert.strictEqual(h.session.layout.id, "random");
    });
});
