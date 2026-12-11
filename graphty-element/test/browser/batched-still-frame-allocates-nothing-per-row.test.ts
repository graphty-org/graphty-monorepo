/**
 * @file Under renderPath "batched", a still frame -- nothing moves, nothing changes -- allocates
 * nothing per row: a scene ten times the size allocates no more per frame.
 *
 * A per-row object made every frame is garbage the collector has to sweep every frame, and at
 * 100,000 rows that was measured as milliseconds of collection per frame (issue #6389). The test
 * counts the bytes the page allocates over a run of still frames, through the DevTools protocol's
 * sampling heap profiler with collected objects kept, at two sizes, and compares them per frame.
 *
 * A still frame has no pointer over the canvas. The mouse is wherever the test file before this one left it, often over
 * where every test draws its canvas, and Chromium sends a resting mouse synthetic moves when the content under it
 * changes. A move over the canvas picks the hover, and the first picks walk every row before V8 optimizes the walk,
 * boxing numbers as they go: about 1.1 MB at 6,000 rows, which landing in the counted frames failed the test at
 * 70,326 bytes a frame (issue #11379). The pointer is parked off the element before it is drawn.
 *
 * The picks themselves allocate nothing per row once V8 has compiled them (issue #11391): a hover over empty canvas,
 * which walks every row for a node drawn small near the pointer, and a pick through rows stacked under the pointer,
 * which the scan orders by depth, are counted the same way at two sizes, after a few picks have warmed the walks.
 * Before that, the walks' first calls box their numbers in V8's interpreter, which no code here can prevent.
 */
import "../../src/graphty-element";

import { FreeCamera, MeshBuilder, NullEngine, Scene, TransformNode, Vector3 } from "@babylonjs/core";
import { afterEach, assert, describe, it } from "vitest";
import { cdp } from "vitest/browser";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import { stillHoverWork } from "../../src/NodeBehavior";
import { pickWork, RowScan, type ScannedRow } from "../../src/render/PickService";
import { dispatcherOf } from "../../src/session/GraphSession";
import { whenIdle } from "../../src/session/nextTask";
import { hasDataDigest } from "../../src/session/project/digest";
import { hover } from "../helpers/real-input";

/** One node of the sampling heap profile. */
interface ProfileNode {
    readonly selfSize: number;
    readonly children: readonly ProfileNode[];
}

/** The DevTools protocol calls this test makes. */
interface Session {
    send(method: "HeapProfiler.enable" | "HeapProfiler.collectGarbage"): Promise<unknown>;
    send(
        method: "HeapProfiler.startSampling",
        params: {
            samplingInterval: number;
            includeObjectsCollectedByMinorGC: boolean;
            includeObjectsCollectedByMajorGC: boolean;
        },
    ): Promise<unknown>;
    send(method: "HeapProfiler.stopSampling"): Promise<{ profile: { head: ProfileNode } }>;
}

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

const FRAMES = 30;
const SMALL = 300;
const LARGE = 6000;

/**
 * A still graph of `count` nodes on a chain, placed where it is drawn, on renderPath "batched".
 * @param count - The nodes.
 * @returns The element, drawn and settled.
 */
async function mounted(count: number): Promise<Graphty> {
    // The element drawn before this one, at the other size or in the test before, is collected now and not in a
    // counted window. V8's optimized code for a walk keeps that element's objects weakly, and the collection that
    // clears them throws the code away: the next picks walk every row unoptimized, boxing numbers as they go, about
    // 1.9 MB a move at 6,000 rows, until V8 optimizes the walk again (issue #11662).
    await (cdp() as unknown as Session).send("HeapProfiler.collectGarbage");
    // Below the element (400 x 300 at the page's top-left), so no move, real or synthetic, reaches its canvas.
    const parkedY = window.innerHeight - 10;
    await hover(document.documentElement, { x: 10, y: parkedY });
    const element = document.createElement("graphty-element");
    // Drawing every frame, as a consumer that never set renderOnDemand does: a still graph still draws.
    element.renderOnDemand = false;
    element.style.display = "block";
    element.style.width = "400px";
    element.style.height = "300px";
    document.body.appendChild(element);
    assert.isAbove(parkedY, element.getBoundingClientRect().bottom, "the parked pointer is off the element");
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await operationQueueOf(element.graph).waitForCompletion();
    element.graph.setRenderPath("batched");
    const nodes = Array.from({ length: count }, (_, id) => ({
        id,
        position: { x: (id % 60) * 2, y: Math.floor(id / 60) * 2, z: 0 },
    }));
    await element.session.data.addNodes(nodes);
    await element.session.data.addEdges(nodes.slice(1).map(({ id }) => ({ source: id - 1, target: id })));
    await element.graph.setLayout("fixed", { dim: 2 });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    // The session makes the data's digest while idle after the data moves, a slice at a time: a
    // pass over every row, once per data change, not per frame. Wait it out so the frames counted
    // are still ones.
    while (!hasDataDigest(dispatcherOf(element.session).state.graph)) {
        await new Promise<void>((done) => {
            whenIdle(done);
        });
    }
    return element;
}

/**
 * Wait for the element's scene to draw `count` frames.
 * @param element - The element.
 * @param count - The frames.
 */
async function frames(element: Graphty, count: number): Promise<void> {
    const { scene } = element.graph;
    let drawn = 0;
    await new Promise<void>((resolve) => {
        const observer = scene.onAfterRenderObservable.add(() => {
            drawn++;
            if (drawn === count) {
                scene.onAfterRenderObservable.remove(observer);
                resolve();
            }
        });
    });
}

/**
 * The sum of every sampled allocation in a profile.
 * @param node - The profile's head.
 * @returns The bytes.
 */
function bytesOf(node: ProfileNode): number {
    return node.children.reduce((sum, child) => sum + bytesOf(child), node.selfSize);
}

/**
 * Start counting every byte the page allocates, garbage included, through the DevTools protocol's sampling heap
 * profiler with collected objects kept.
 * @returns A stop that answers the bytes counted.
 */
async function countBytes(): Promise<() => Promise<number>> {
    const session = cdp() as unknown as Session;
    await session.send("HeapProfiler.enable");
    await session.send("HeapProfiler.startSampling", {
        samplingInterval: 64,
        includeObjectsCollectedByMinorGC: true,
        includeObjectsCollectedByMajorGC: true,
    });
    return async () => bytesOf((await session.send("HeapProfiler.stopSampling")).profile.head);
}

/**
 * The bytes allocated per added row between two sizes, each counted per pick.
 * @param small - The bytes per pick at {@link SMALL} rows.
 * @param large - The bytes per pick at {@link LARGE} rows.
 * @param what - What was counted, for the message.
 */
function assertNothingPerRow(small: number, large: number, what: string): void {
    // One object per row is at least 16 bytes; a quarter of that leaves room for the fixed work to differ.
    assert.isBelow(
        (large - small) / (LARGE - SMALL),
        4,
        `bytes per ${what}: ${Math.round(small)} at ${SMALL} rows, ${Math.round(large)} at ${LARGE} rows`,
    );
}

/**
 * The bytes the page allocates per still frame with `count` nodes drawn, garbage included.
 * @param count - The nodes.
 * @returns The bytes per frame.
 */
async function bytesPerStillFrame(count: number): Promise<number> {
    const element = await mounted(count);
    // Past the frames that finish the first picture: compiling, uploading, the first fit.
    await frames(element, 10);
    const stop = await countBytes();
    await frames(element, FRAMES);
    const bytes = await stop();
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }

    return bytes / FRAMES;
}

/** Points on empty canvas, past the graph at either size: a hover there walks every row for a node drawn small. */
const EMPTY = [
    { x: 20, y: 20 },
    { x: 380, y: 20 },
    { x: 380, y: 280 },
    { x: 20, y: 280 },
    { x: 40, y: 60 },
    { x: 360, y: 60 },
    { x: 360, y: 240 },
    { x: 40, y: 240 },
];

/** Rounds of moves over {@link EMPTY} before the counted one, so V8 has compiled the walk. */
const WARM_ROUNDS = 3;

/**
 * The bytes the page allocates per pointer move over empty canvas with `count` nodes drawn, once the walk is warm.
 * @param count - The nodes.
 * @returns The bytes per move.
 */
async function bytesPerEmptyHover(count: number): Promise<number> {
    const element = await mounted(count);
    await frames(element, 10);
    const moveOver = async (): Promise<void> => {
        for (const point of EMPTY) {
            await hover(element, point);
            await frames(element, 1);
        }
    };
    // A frame on which the camera's view or projection changed under the resting pointer (a resize, a framing)
    // re-picks there (hoverUnderStillPointer): walks over every row on the CPU, the scan near the ray among them,
    // which no move runs, so moves alone leave them uncompiled. One such frame in the counted moves walked 6,000 rows
    // in V8's interpreter, about 1.6 MB cold and 320 KB on the call where V8 compiles them, which failed this test
    // at 6.98 bytes a row (issue #11662). So each warm round ends with the canvas a pixel wider for two frames, with
    // the pointer resting on it: compiled, a re-pick allocates the same at either size.
    const { checks } = stillHoverWork;
    for (let round = 0; round < WARM_ROUNDS; round++) {
        await moveOver();
        element.style.width = "401px";
        await frames(element, 2);
        element.style.width = "400px";
        await element.waitForStableFrame();
    }

    assert.isAtLeast(stillHoverWork.checks - checks, WARM_ROUNDS, "each resize re-picked under the resting pointer");
    const stop = await countBytes();
    await moveOver();
    const bytes = await stop();
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }

    return bytes / EMPTY.length;
}

/** The row stacked nearest the camera in {@link bytesPerStackedPick}. */
const NEAREST = 1;

/** Picks counted per size, after as many warm ones. */
const PICKS = 50;

/**
 * The bytes one pick at the canvas's center allocates with `count` rows stacked along the camera's view under it,
 * each a unit sphere 3 apart: every row's bound is on the ray, so the scan finds and orders every row, and only
 * the nearest is tested exactly. The nearest is the second row, so the very first pick, which outgrows the scan's
 * room for the rows it reaches, must keep them all in order to find it.
 * @param count - The rows.
 * @returns The bytes per pick.
 */
async function bytesPerStackedPick(count: number): Promise<number> {
    const engine = new NullEngine({
        renderWidth: 400,
        renderHeight: 300,
        textureSize: 16,
        deterministicLockstep: false,
        lockstepMaxSteps: 1,
    });
    const scene = new Scene(engine);
    try {
        const camera = new FreeCamera("camera", new Vector3(0, 0, -20), scene);
        camera.setTarget(Vector3.Zero());
        const source = MeshBuilder.CreateSphere("source", { diameter: 2 }, scene);
        source.isVisible = false;
        const rowBounds = new Float32Array(count * 4);
        const rows: ScannedRow[] = [];
        for (let row = 0; row < count; row++) {
            rowBounds.set([0, 0, row === NEAREST ? 0 : (row + 1) * 3, 1], row * 4);
            rows.push({
                index: row,
                drawnPickMesh: null,
                drawnAnchor: new TransformNode(`anchor${String(row)}`, scene),
                drawnSourceMesh: source,
                drawnScaling: new Vector3(1, 1, 1),
                drawnByRowScan: true,
            });
        }

        const scan = new RowScan(
            scene,
            { rows: count, rowBounds, centerOf: (row) => Vector3.FromArray(rowBounds, row * 4) },
            (row) => rows[row],
            null,
        );
        const pick = (): void => {
            assert.strictEqual(scan.shapeRayHit(200, 150)?.row, NEAREST, "the nearest row is hit");
        };
        for (let warm = 0; warm < PICKS; warm++) {
            pick();
        }

        const scans = pickWork.rowScans;
        const stop = await countBytes();
        for (let counted = 0; counted < PICKS; counted++) {
            pick();
        }

        const bytes = await stop();
        assert.strictEqual(pickWork.rowScans - scans, PICKS, "every pick walked the rows");
        return bytes / PICKS;
    } finally {
        scene.dispose();
        engine.dispose();
    }
}

describe("a still frame under renderPath batched", () => {
    it("allocates nothing per row", async () => {
        const small = await bytesPerStillFrame(SMALL);
        const large = await bytesPerStillFrame(LARGE);
        // 91,200 bytes a frame more for the 5,700 rows added at one object per row; the frame's fixed work is about
        // 15 KB a frame.
        assertNothingPerRow(small, large, "still frame");
    });
});

describe("a pick over batched rows", () => {
    it("allocates nothing per row on a hover over empty canvas", async () => {
        const small = await bytesPerEmptyHover(SMALL);
        const large = await bytesPerEmptyHover(LARGE);
        assertNothingPerRow(small, large, "move");
    });

    it("allocates nothing per row it orders under the pointer", async () => {
        const small = await bytesPerStackedPick(SMALL);
        const large = await bytesPerStackedPick(LARGE);
        assertNothingPerRow(small, large, "pick");
    });
});
