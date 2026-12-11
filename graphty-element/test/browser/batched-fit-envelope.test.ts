/**
 * @file The zoom-to-fit a running layout takes every step frames the box the layout published
 * (`LayoutEngine.publishedBounds`) instead of walking every node: no node's world matrix or bounding box is computed
 * for it, under renderPath "batched" (issue #6389) and "objects" (issue #10288). Under "objects" the widest node's
 * reach is measured by one walk and kept while nothing repaints. A graph of up to 1,000 nodes is walked on both paths
 * (test/render-parity/reframe-in-motion.test.ts), so the fixture is larger.
 */

import "../../src/graphty-element";

import { Vector3 } from "@babylonjs/core";
import { afterEach, assert, describe, it, vi } from "vitest";

import type { Graphty } from "../../index.js";
import { OrbitCameraController } from "../../src/cameras/OrbitCameraController";
import { operationQueueOf } from "../../src/Graph";
import { Node } from "../../src/Node";
import { RowTable } from "../../src/render/RowTable";

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

const NODES = Array.from({ length: 1200 }, (_, id) => ({ id }));
const EDGES = NODES.slice(1).map(({ id }) => ({ source: id - 1, target: id }));

/**
 * A graph of 1,200 nodes on a chain, on one render path, not yet laid out.
 * @param path - The render path.
 * @returns The element.
 */
async function mounted(path: "objects" | "batched"): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.style.display = "block";
    element.style.width = "400px";
    element.style.height = "300px";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await operationQueueOf(element.graph).waitForCompletion();
    element.graph.setRenderPath(path);
    await element.session.data.addNodes(NODES);
    await element.session.data.addEdges(EDGES);
    await element.graph.setLayout("fixed", { dim: 3 });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    return element;
}

/**
 * Run a layout and count, for each of the next framings taken while it moves, the rows the framing
 * visited: each `Node.framingBounds`, each `Node.framingReach` and each batched row's `RowTable.isHidden`, which
 * only a framing's walk asks.
 * @param element - The element.
 * @param framings - How many moving framings to count.
 * @param layout - The layout to run.
 * @returns The rows visited per framing, the boxes framed, and how many spots each framing handed
 * the camera (what `camera.fitBounds` "turning" fits).
 */
async function countMovingFramings(
    element: Graphty,
    framings: number,
    layout = "ngraph",
): Promise<{ visits: number[]; boxes: { min: Vector3; max: Vector3 }[]; spots: number[] }> {
    const nodeWalk = vi.spyOn(Node.prototype, "framingBounds");
    const fit = vi.spyOn(OrbitCameraController.prototype, "zoomToBoundingBox");
    const rowWalk = vi.spyOn(RowTable.prototype, "isHidden");
    const reachWalk = vi.spyOn(Node.prototype, "framingReach");
    cleanups.push(() => {
        reachWalk.mockRestore();
        nodeWalk.mockRestore();
        rowWalk.mockRestore();
        fit.mockRestore();
    });
    const { graph } = element;
    const visits: number[] = [];
    const boxes: { min: Vector3; max: Vector3 }[] = [];
    const spots: number[] = [];
    let seen = 0;
    let first = true;
    const done = new Promise<void>((resolve) => {
        graph.on("zoom-to-fit-complete", (event) => {
            const calls = nodeWalk.mock.calls.length + rowWalk.mock.calls.length + reachWalk.mock.calls.length;
            const delta = calls - seen;
            seen = calls;
            const engine = graph.getLayoutManager().layoutEngine;
            // The first framing of a new layout is asked for and walks; the settling one walks too.
            if (first || engine?.isSettled !== false || !graph.getLayoutManager().running) {
                first = false;
                return;
            }

            visits.push(delta);
            spots.push(fit.mock.lastCall?.[2]?.length ?? 0);
            boxes.push({
                min: (event.boundingBoxMin as Vector3).clone(),
                max: (event.boundingBoxMax as Vector3).clone(),
            });
            if (visits.length === framings) {
                resolve();
            }
        });
    });
    await graph.setLayout(layout, { dim: 3 });
    await done;
    reachWalk.mockRestore();
    nodeWalk.mockRestore();
    rowWalk.mockRestore();
    fit.mockRestore();
    return { visits, boxes, spots };
}

/**
 * Stop the layout and check that the last moving framing's box holds every node as it stands now, give or take the
 * one step the layout may have taken since.
 * @param element - The element.
 * @param boxes - The boxes the moving framings took.
 */
function assertFramesEveryNode(element: Graphty, boxes: { min: Vector3; max: Vector3 }[]): void {
    element.setRunning(false);
    const last = boxes[boxes.length - 1];
    assert.isDefined(last);
    const size = Vector3.Distance(last.min, last.max);
    assert.isAbove(size, 0, "a box with room in it");
    for (const node of element.graph.getLayoutManager().nodes) {
        const at = node.getPosition();
        for (const axis of ["x", "y", "z"] as const) {
            assert.isAtLeast(at[axis], last.min[axis] - size * 0.1, `node ${node.id} ${axis}`);
            assert.isAtMost(at[axis], last.max[axis] + size * 0.1, `node ${node.id} ${axis}`);
        }
    }
}

describe("zoom-to-fit while a layout runs", () => {
    it("visits no row per framing under batched, and frames every node", async () => {
        const element = await mounted("batched");
        const { visits, boxes, spots } = await countMovingFramings(element, 3);
        assert.deepEqual(visits, [0, 0, 0], "no row walked by a moving framing");
        // Without spots a "turning" fit falls back to the plain box fit.
        assert.deepEqual(spots, [8, 8, 8], "the box's corners handed to the camera as spots");

        // The box the last framing took holds every row the layout published then, so the graph
        // as it stands now (one step on at most) sits inside it, give or take that step.
        assertFramesEveryNode(element, boxes);
    });

    it("visits no node per framing under batched once the widest is measured, when no batch draws a node", async () => {
        // A border keeps every node off the batches (issue #11311: a 50,000-node yEd file in the graphty app). The
        // framing walked every node's world box on every frame of the layout then, about a third of each frame.
        const element = await mounted("batched");
        await element.session.styles.add({
            name: "bordered",
            target: "node",
            selector: { match: "everything" },
            set: { "node.borderWidth": 0.3, "node.borderColor": "#0000ff" },
        } as never);
        await element.waitForPainted();
        assert.equal(element.graph.rowCounts.batchedNodes, 0, "no batch draws a bordered node");
        const { visits, boxes, spots } = await countMovingFramings(element, 4);
        assert.isAtMost(visits[0], NODES.length, "at most one walk, to measure the widest node");
        assert.deepEqual(visits.slice(1), [0, 0, 0], "no node walked by a later moving framing");
        assert.deepEqual(spots, [8, 8, 8, 8], "the box's corners handed to the camera as spots");

        assertFramesEveryNode(element, boxes);
    });

    it("frames a pinned node a ForceAtlas2 run leaves out of its publish, visiting no row", async () => {
        const element = await mounted("batched");
        const session = element.graph.getSession();
        await session.positions.set([{ id: 0, x: 500, y: -400, z: 300 }]);
        await session.positions.pin([0]);
        const { visits, boxes } = await countMovingFramings(element, 3, "forceatlas2");
        assert.deepEqual(visits, [0, 0, 0], "no row walked by a moving framing");
        for (const { min, max } of boxes) {
            assert.isAtLeast(max.x, 500, "the pinned node's x is framed");
            assert.isAtMost(min.y, -400, "the pinned node's y is framed");
            assert.isAtLeast(max.z, 300, "the pinned node's z is framed");
        }
    });

    it("visits no node per framing under objects once the widest node is measured, and frames every node", async () => {
        const element = await mounted("objects");
        const { visits, boxes, spots } = await countMovingFramings(element, 4);
        // The widest node is measured once, on the first moving framing; after that no framing walks a node.
        assert.isAtMost(visits[0], NODES.length, "at most one walk, to measure the widest node");
        assert.deepEqual(visits.slice(1), [0, 0, 0], "no node walked by a later moving framing");
        assert.deepEqual(spots, [8, 8, 8, 8], "the box's corners handed to the camera as spots");

        assertFramesEveryNode(element, boxes);
    });

    it("measures the widest node again after a repaint grows it, under objects", async () => {
        const element = await mounted("objects");
        const { id: big } = await element.session.styles.add({
            name: "big",
            target: "node",
            selector: { match: "everything" },
            set: { "node.size": 1 },
        } as never);
        await element.waitForPainted();
        const { graph } = element;
        const layout = graph.getLayoutManager();
        const nodeWalk = vi.spyOn(Node.prototype, "framingBounds");
        cleanups.push(() => {
            nodeWalk.mockRestore();
        });
        // For each moving framing: how much wider than the box of the published positions it is, and whether it
        // walked the nodes' boxes.
        const framings: { margin: number; walked: boolean }[] = [];
        let walks = 0;
        let next: (() => void) | undefined;
        graph.on("zoom-to-fit-complete", (event) => {
            const walked = nodeWalk.mock.calls.length !== walks;
            walks = nodeWalk.mock.calls.length;
            const published = layout.layoutEngine?.publishedBounds() ?? null;
            if (layout.layoutEngine?.isSettled !== false || !layout.running || published === null) {
                return;
            }

            const width = (event.boundingBoxMax as Vector3).x - (event.boundingBoxMin as Vector3).x;
            framings.push({ margin: width - (published[3] - published[0]), walked });
            next?.();
        });
        /**
         * The next moving framing that walked no node: one taken from the published box.
         * @returns Its margin.
         */
        const nextEnvelope = (): Promise<number> =>
            new Promise((resolve) => {
                next = () => {
                    const last = framings[framings.length - 1];
                    if (last !== undefined && !last.walked) {
                        next = undefined;
                        resolve(last.margin);
                    }
                };
            });
        const started = nextEnvelope();
        await graph.setLayout("ngraph", { dim: 3 });
        const before = await started;
        // A change to a layer already shown: it repaints the nodes and hides or shows none.
        await element.session.styles.update(big, { set: { "node.size": 2000 } });
        await element.waitForPainted();
        const reach = Math.max(...[...layout.nodes].map((node) => node.framingReach()));
        const after = await nextEnvelope();
        assert.isAtLeast(reach, 500, "the repaint made every node wider");
        assert.isBelow(before, reach, "the box before the repaint is grown by the small nodes");
        assert.closeTo(after, 2 * reach, reach * 0.01, "the box is grown by the new reach on each side");
    });
});
