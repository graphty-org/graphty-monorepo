/**
 * @file What a label on every node adds to the JavaScript heap on renderPath "batched" (issue #10978).
 *
 * A 100,000-node graph with a label on every node crashed the page: Chromium caps a page's heap at about
 * 4,295 MB, and each labeled node cost about 45 KB of JavaScript objects.
 *
 * Measured: the live heap (`performance.memory` after a forced collection) of a graph with no labels, then of the
 * same graph once a style layer labels every node and the frame is stable. Measured on an RTX 4070 SUPER (heap cap
 * 4,096 MB):
 *
 * | labeled nodes | 2026-12-05 | 2026-12-06 | 2026-12-07 |
 * | --- | --- | --- | --- |
 * | 20,000 | 18,580 bytes a label | 11,118 bytes a label | 7,814 bytes a label |
 * | 100,000 | 2,056 MB live, 18,557 bytes a label | 1,368 MB live, 10,984 bytes a label | 1,040 MB live, 7,525 bytes a label |
 *
 * On 2026-12-06 a label's plane stopped being a Babylon mesh (a scene node with a size) and a label the label atlas
 * draws let go of its canvas and texture. On 2026-12-07 (issue #11648; 10,789 bytes a label just before) the plane
 * stopped being a scene node at all: a label the atlas or the glyph draw shows keeps its place in three vectors and a
 * matrix. Rows whose paints differ only in their words share one look, and nodes whose labels look alike share the copy
 * of the label block they compare their next paint with. What a label still costs: the row's `Node` and its anchor,
 * the `RichTextLabel` with its options and parsed words, its place in the label atlas, and the row's paint.
 *
 * Asserted: the heap a label adds stays under 8 KB, and 100,000 labeled nodes load in half the heap; the code before
 * issue #11648 fails both. Runs in the `browser-bench` project, which launches Chromium with `--expose-gc` and
 * `--enable-precise-memory-info`:
 *
 * GRAPHTY_BROWSER_GPU=nvidia npx vitest run --project=browser-bench test/browser/label-heap.bench.test.ts
 *
 * Each case prints a `[label-heap]` line.
 */
import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";

const GPU = ((import.meta.env as Record<string, string | undefined>).GRAPHTY_BROWSER_GPU ?? "") !== "";

/** The most heap a labeled node may add. */
const BYTES_PER_LABEL = 8 * 1024;

/** The share of the heap cap 100,000 labeled nodes may hold live. */
const HEAP_SHARE = 0.5;

afterEach(() => {
    document.body.replaceChildren();
});

/**
 * The live heap after a full collection.
 * @returns The bytes in use and the heap cap.
 */
async function liveHeap(): Promise<{ used: number; limit: number }> {
    const { gc } = globalThis as { gc?: (options: { type: "major"; execution: "async" }) => Promise<void> };
    if (gc === undefined) {
        throw new Error("gc() is missing: the browser-bench project must launch Chromium with --js-flags=--expose-gc");
    }

    await gc({ type: "major", execution: "async" });
    const { memory } = performance as { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } };
    if (memory === undefined) {
        throw new Error("performance.memory is missing: this benchmark runs in Chromium only");
    }

    return { used: memory.usedJSHeapSize, limit: memory.jsHeapSizeLimit };
}

/**
 * Wait until everything asked of the element is drawn.
 * @param element - The element.
 */
async function settled(element: Graphty): Promise<void> {
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForSettled();
    await element.waitForStableFrame();
}

/**
 * Load n nodes on a fixed scatter, then label every one.
 * @param nodes - How many nodes.
 * @param location - Where each label is placed: beside its node (the default, "top") or at its center.
 * @returns The heap before and after labeling.
 */
async function labelCost(
    nodes: number,
    location: "top" | "center" = "top",
): Promise<{ before: number; after: number; limit: number }> {
    const element = document.createElement("graphty-element");
    element.renderer = "webgl";
    element.renderPath = "batched";
    element.layout = "fixed";
    element.style.cssText = "display:block;width:640px;height:480px";
    element.limits = { renderCeiling: Math.max(nodes, 100_000) };
    document.body.appendChild(element);
    await element.updateComplete;
    await settled(element);

    const side = 4 * Math.sqrt(nodes);
    const positions = new Float32Array(3 * nodes);
    for (let row = 0; row < nodes; row++) {
        // a fixed scatter, so no layout runs
        positions[3 * row] = ((row * 0.618_034) % 1) * side;
        positions[3 * row + 1] = ((row * 0.414_214) % 1) * side;
    }

    await element.session.data.importColumns({
        nodeCount: nodes,
        sources: new Uint32Array(0),
        targets: new Uint32Array(0),
        positions,
    });
    await settled(element);
    const before = await liveHeap();

    await element.session.styles.add({
        name: "labels",
        target: "node",
        selector: { match: "everything" },
        encode: { "node.label": { by: "data.id", scale: "passthrough" } },
        ...(location === "center" ? { set: { "node.labelStyle": { location: "center" } } } : {}),
    } as never);
    await settled(element);
    const after = await liveHeap();

    const mb = (bytes: number): string => (bytes / 1_048_576).toFixed(0);
    console.log(
        `[label-heap] ${String(nodes)} labeled nodes, ${location}: ${mb(before.used)} MB -> ${mb(after.used)} MB of ` +
            `${mb(after.limit)} MB, ${((after.used - before.used) / nodes).toFixed(0)} bytes a label, ` +
            `rows ${JSON.stringify(element.rowCounts)}`,
    );
    return { before: before.used, after: after.used, limit: after.limit };
}

describe("a label on every node, batched", () => {
    it(`adds at most ${String(BYTES_PER_LABEL)} bytes of heap a label at 20,000 nodes`, async () => {
        const { before, after } = await labelCost(20_000);
        assert.isBelow((after - before) / 20_000, BYTES_PER_LABEL, "heap bytes a label adds");
    });

    it(`adds at most ${String(BYTES_PER_LABEL)} bytes of heap a label placed at its node's center`, async () => {
        const { before, after } = await labelCost(20_000, "center");
        assert.isBelow((after - before) / 20_000, BYTES_PER_LABEL, "heap bytes a center label adds");
    });

    it.skipIf(!GPU)(`holds 100,000 labeled nodes in ${String(HEAP_SHARE * 100)}% of the heap`, async () => {
        const { after, limit } = await labelCost(100_000);
        assert.isBelow(after, limit * HEAP_SHARE, "live heap with 100,000 labeled nodes");
    });
});
