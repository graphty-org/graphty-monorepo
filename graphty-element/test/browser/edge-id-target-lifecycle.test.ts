/**
 * @file The edge ID target over its life on WebGL (design/rendering/row-renderer.md 4.4): what it names for a
 * point off the canvas, what it holds for a press (nothing: WebGL reads at once), the edges it stops naming once
 * they are hidden, and how it lets go of the scene when the graph leaves the `"batched"` path, after which a real
 * pointer still finds edges by the objects path.
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import type { Edge } from "../../src/Edge";
import { operationQueueOf } from "../../src/Graph";
import type { EdgeIdTarget } from "../../src/render/EdgeIdTarget";
import { hover, nextFrame } from "../helpers/real-input";

const WIDTH = 400;
const HEIGHT = 300;
/** The window's half-width a hover reads, in render pixels, at a scaling of 1. */
const WINDOW = 7;

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * Two horizontal edges, a > b above c > d, and a loop at a, drawn on the batched path in 2D.
 * @returns The element.
 */
async function twoLines(): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.style.display = "block";
    element.style.width = `${String(WIDTH)}px`;
    element.style.height = `${String(HEIGHT)}px`;
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await element.setViewMode("2d");
    await operationQueueOf(element.graph).waitForCompletion();
    element.graph.setRenderPath("batched");
    await element.session.data.addNodes([
        { id: "a", position: { x: -6, y: 3, z: 0 } },
        { id: "b", position: { x: 6, y: 3, z: 0 } },
        { id: "c", position: { x: -6, y: -3, z: 0 } },
        { id: "d", position: { x: 6, y: -3, z: 0 } },
    ]);
    // The loop comes first in the walk: the target cannot draw it, so it is measured with every window's edges.
    await element.session.data.addEdges([
        { src: "a", dst: "a" },
        { src: "a", dst: "b" },
        { src: "c", dst: "d" },
    ]);
    await element.graph.setLayout("fixed", { dim: 3 });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    assert.strictEqual(element.rowCounts.batchedNodes, 4, "every node is drawn by a batch");
    return element;
}

/**
 * The element's edge ID target, once its material has compiled and it answers a read.
 * @param element - The element.
 * @returns The target.
 */
async function readyTarget(element: Graphty): Promise<EdgeIdTarget> {
    const target = element.graph.getEdgeIdTarget();
    if (target === null) {
        assert.fail("the batched path keeps an edge target");
    }

    while (target.candidates(0, 0, 1) === null) {
        await nextFrame();
    }

    return target;
}

/**
 * The middle of an edge's line, in CSS pixels.
 * @param element - The element.
 * @param edge - The edge.
 * @returns The point.
 */
function middleOf(element: Graphty, edge: Edge): { x: number; y: number } {
    const { graph } = element;
    const a = graph.worldToScreen(edge.srcNode.drawnWorldPosition);
    const b = graph.worldToScreen(edge.dstNode.drawnWorldPosition);
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/**
 * An edge of the graph by its ends.
 * @param element - The element.
 * @param src - Its source.
 * @param dst - Its target.
 * @returns The edge.
 */
function edgeOf(element: Graphty, src: string, dst: string): Edge {
    const edge = [...element.graph.getEdges()].find((each) => each.srcId === src && each.dstId === dst);
    if (edge === undefined) {
        assert.fail(`no edge ${src} > ${dst}`);
    }

    return edge;
}

/**
 * The edges a set of candidates names, as `source>target`.
 * @param edges - The edges.
 * @returns Their names.
 */
function names(edges: readonly Edge[]): string[] {
    return edges.map((edge) => `${String(edge.srcId)}>${String(edge.dstId)}`);
}

describe("the edge ID target on WebGL", () => {
    it("names only the edges it cannot draw for a point off the canvas", async () => {
        const element = await twoLines();
        const target = await readyTarget(element);
        // Every edge as an `Edge`, so the target draws the lines itself.
        const line = edgeOf(element, "a", "b");
        const at = middleOf(element, line);

        const near = target.candidates(at.x, at.y, WINDOW);
        assert.notInstanceOf(near, Promise, "WebGL answers at once");
        assert.sameMembers(names((near as { edges: Edge[] } | null)?.edges ?? []), ["a>a", "a>b"]);

        const off = target.candidates(-50, -50, WINDOW);
        assert.deepEqual(names((off as { edges: Edge[] } | null)?.edges ?? []), ["a>a"], "only the loop");
    });

    it("holds no read for a press, since WebGL reads when asked", async () => {
        const element = await twoLines();
        const target = await readyTarget(element);
        const at = middleOf(element, edgeOf(element, "a", "b"));

        assert.isNull(target.held(at.x, at.y, WINDOW));
        assert.isNull(target.held(at.x, at.y, WINDOW, true), "and keeps no whole reads");
        assert.strictEqual(target.counts.wholeReads, 0);
    });

    it("stops naming an edge once a style hides it", async () => {
        const element = await twoLines();
        const target = await readyTarget(element);
        const hidden = edgeOf(element, "c", "d");
        const at = middleOf(element, hidden);
        assert.include(names((target.candidates(at.x, at.y, WINDOW) as { edges: Edge[] }).edges), "c>d");

        await element.session.styles.add({
            name: "hide c > d",
            target: "edge",
            selector: { match: "ids", edges: [hidden.id] },
            set: { "edge.visible": false },
        });
        await element.waitForSettled();
        await element.session.styles.settled();
        await element.waitForStableFrame();

        let answer = target.candidates(at.x, at.y, WINDOW);
        while (answer === null) {
            await nextFrame();
            answer = target.candidates(at.x, at.y, WINDOW);
        }

        assert.deepEqual(names((answer as { edges: Edge[] }).edges), ["a>a"], "only the loop is left to measure");
    });

    it("lets go of the scene when the graph leaves the batched path, and the pointer still finds edges", async () => {
        const element = await twoLines();
        const target = await readyTarget(element);
        const { graph } = element;
        const at = middleOf(element, edgeOf(element, "a", "b"));
        await hover(element, at);

        graph.setRenderPath("objects");
        await operationQueueOf(graph).waitForCompletion();
        await element.waitForStableFrame();

        assert.isNull(graph.getEdgeIdTarget());
        assert.isFalse(
            graph.scene.customRenderTargets.some((rtt) => rtt.name === "graphty-edge-ids"),
            "the target is no longer drawn",
        );
        assert.isNull(target.candidates(at.x, at.y, WINDOW), "a disposed target answers nothing");
        assert.isNull(target.held(at.x, at.y, WINDOW));

        const canvas = graph.scene.getEngine().getInputElement();
        await hover(element, { x: 2, y: 2 });
        await hover(element, at);
        while (canvas?.style.cursor !== "pointer") {
            await nextFrame();
        }

        assert.strictEqual(canvas.style.cursor, "pointer", "the objects path finds the line");
    });
});
