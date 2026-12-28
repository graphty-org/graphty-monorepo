/**
 * @file A camera drag on the "objects" render path hovers what the pointer crosses (`camera.hoverWhileDragging`, on by
 * default) without walking every node's mesh on each pointer move. The camera's first step thawed the frozen list of
 * what is drawn, and with it the table of the nodes the picks read, so every later move's hover pick asked every
 * node's mesh: about 45 ms a move at 100,000 nodes on top of the frame, and an orbit or pan burst's slowest frames past
 * 300 ms (issue #11873). A camera move leaves the nodes where they are, so the table holds through it. Counted with
 * the real mouse, never timed.
 */

import "../../src/graphty-element";

import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { afterEach, assert, describe, it, vi } from "vitest";

import type { Graphty } from "../../index.js";
import { assertScalesLinearly } from "../helpers/cost";
import { moveHeld, nextFrame, type Point, press, release } from "../helpers/real-input";

const SIZE = 400;
/** The moves of each drag. */
const MOVES = 12;
const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * A grid of `size` nodes on the objects path, settled, with the camera on its middle and its list of what is drawn
 * frozen. The freeze can land a frame after the stable frame; a drag started before it builds the nodes' table for
 * picks on its first move, once, which is not the per-move walk this file counts.
 * @param size - The node count.
 * @param viewMode - "2d" (a drag pans) or "3d" (a drag orbits).
 * @returns The element, and an empty point between four middle nodes.
 */
async function grid(size: number, viewMode: "2d" | "3d"): Promise<{ element: Graphty; empty: Point }> {
    const element = document.createElement("graphty-element");
    element.style.cssText = `display:block;width:${String(SIZE)}px;height:${String(SIZE)}px`;
    element.viewMode = viewMode;
    element.renderPath = "objects";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    const side = Math.ceil(Math.sqrt(size));
    await element.session.data.addNodes(
        Array.from({ length: size }, (_, at) => ({
            id: `n${String(at)}`,
            position: { x: (at % side) * 3, y: Math.floor(at / side) * 3, z: 0 },
        })),
    );
    await element.graph.setLayout("fixed", { dim: viewMode === "2d" ? 2 : 3 });
    await element.waitForSettled();
    const corner = Math.floor(side / 2) * side + Math.floor(side / 2);
    const ids = [corner, corner + 1, corner + side, corner + side + 1].map((at) => `n${String(at)}`);
    await element.zoomToNodes(ids);
    await element.waitForStableFrame();
    await vi.waitFor(() => {
        assert.isNotNull(element.graph.getUpdateManager().frozenListEpoch(), "the still graph's list froze");
    });
    const a = element.nodeScreenPosition(ids[0]);
    const d = element.nodeScreenPosition(ids[3]);
    if (a === undefined || d === undefined) {
        throw new Error("the middle nodes are not drawn");
    }

    const empty = { x: (a.x + d.x) / 2, y: (a.y + d.y) / 2 };
    assert.isNull(element.elementAt(empty), "the drag starts on empty canvas");
    return { element, empty };
}

/**
 * Press the left button on an empty point and drag the camera with the real mouse, one move a frame, counting the node
 * meshes whose world matrix or bounds the scene's pre-pointer handlers (where each move's hover pick runs) read while
 * the button is held. The press itself is not counted: only the moves of the drag.
 * @param element - The element.
 * @param from - Where the drag starts.
 * @returns The meshes each move read, and how many moves the handlers heard.
 */
async function dragCounted(element: Graphty, from: Point): Promise<{ read: number[]; moves: number }> {
    const { scene } = element.graph;
    let inPointer = false;
    const counts = { read: [] as number[], moves: 0 };
    const isNode = (mesh: AbstractMesh): boolean =>
        (mesh.metadata as { nodeId?: unknown } | null | undefined)?.nodeId !== undefined;
    const count = (mesh: AbstractMesh): void => {
        if (inPointer && isNode(mesh)) {
            counts.read[counts.read.length - 1]++;
        }
    };
    const world = AbstractMesh.prototype.computeWorldMatrix;
    const bounds = AbstractMesh.prototype.getBoundingInfo;
    const before = JSON.stringify(element.getCameraState());
    await press(element, from);
    await nextFrame();
    // First and last of the scene's pre-pointer observers: the hover pick runs between them.
    const first = scene.onPrePointerObservable.add(
        () => {
            inPointer = true;
            counts.moves++;
            counts.read.push(0);
        },
        undefined,
        true,
    );
    const last = scene.onPrePointerObservable.add(() => {
        inPointer = false;
    });
    AbstractMesh.prototype.computeWorldMatrix = function (this: AbstractMesh, ...args) {
        count(this);
        return world.apply(this, args);
    };
    AbstractMesh.prototype.getBoundingInfo = function (this: AbstractMesh) {
        count(this);
        return bounds.call(this);
    };
    const to = { x: from.x + 60, y: from.y + 20 };
    try {
        for (let i = 1; i <= MOVES; i++) {
            await moveHeld(element, {
                x: from.x + ((to.x - from.x) * i) / MOVES,
                y: from.y + ((to.y - from.y) * i) / MOVES,
            });
            // One frame between moves, as a hand gives: each frame draws the camera's new place.
            await nextFrame();
        }
    } finally {
        AbstractMesh.prototype.computeWorldMatrix = world;
        AbstractMesh.prototype.getBoundingInfo = bounds;
        first.remove();
        last.remove();
    }

    await release(element, to);
    assert.notStrictEqual(JSON.stringify(element.getCameraState()), before, "the drag moved the camera");
    return counts;
}

describe("a camera drag on the objects path", () => {
    for (const viewMode of ["2d", "3d"] as const) {
        it(`hovers each move without reading every node's mesh (${viewMode})`, async () => {
            const seen: Record<number, unknown> = {};
            await assertScalesLinearly(
                async (size) => {
                    // `camera.hoverWhileDragging` is left at its default: the drag hovers what it crosses.
                    const { element, empty } = await grid(size, viewMode);
                    const counts = await dragCounted(element, empty);
                    seen[size] = counts;
                    assert.isAtLeast(counts.moves, MOVES, `the handlers heard the moves: ${JSON.stringify(seen)}`);
                    element.remove();
                    // One more than the meshes read, so a drag that reads none still compares.
                    return counts.read.reduce((a, b) => a + b, 0) + 1;
                },
                {
                    sizes: [500, 2000],
                    growth: "constant",
                    counter: () => `node meshes read by pointer moves ${JSON.stringify(seen)}`,
                },
            );
        });
    }
});
