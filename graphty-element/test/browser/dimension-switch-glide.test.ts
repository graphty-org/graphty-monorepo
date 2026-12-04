/**
 * @file Switching a static layout between 2D and 3D glides the nodes under the graph's
 * `layoutTransition` (issue #11000).
 *
 * A Circle drawing switched from 2D to 3D was replaced in one frame: the switch built the layout with
 * transitions off, and the rise that stands in for one only lifts a simulation, so the static layout's
 * 3D drawing was written at once. Now the nodes travel from where they are drawn to the new places, and
 * with no transition set they still arrive on the first frame.
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { drawnFrames } from "../helpers/drawn-frames";

/** Twelve nodes joined in a ring. */
const NODES = Array.from({ length: 12 }, (_, i) => ({ id: `n${String(i)}` }));
const EDGES = NODES.map((node, i) => ({ source: node.id, target: NODES[(i + 1) % NODES.length].id }));

const hosts: HTMLElement[] = [];

afterEach(() => {
    for (const host of hosts.splice(0)) {
        host.remove();
    }
});

type Point = [number, number, number];

/**
 * A Circle drawing in 2D, settled, on the objects path.
 * @returns The element.
 */
async function drawCircle(): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.style.display = "block";
    element.style.width = "600px";
    element.style.height = "400px";
    element.renderPath = "objects";
    element.viewMode = "2d";
    element.layout = "circular";
    element.nodeData = NODES;
    element.edgeData = EDGES;
    document.body.append(element);
    hosts.push(element);
    await element.waitForSettled();
    await element.waitForStableFrame();
    return element;
}

/**
 * Where every node is drawn on the canvas now.
 * @param element - The element.
 * @returns One point per node, in `NODES` order.
 */
function drawn(element: Graphty): Point[] {
    return NODES.map(({ id }) => {
        const node = element.graph.getNode(id);
        assert.isDefined(node, `the graph holds ${id}`);
        const { x, y, z } = node.drawnPosition;
        return [x, y, z];
    });
}

/**
 * Where the layout puts every node.
 * @param element - The element.
 * @returns One point per node, in `NODES` order.
 */
function placed(element: Graphty): Point[] {
    const at = { x: 0, y: 0, z: 0 };
    return NODES.map(({ id }) => {
        const node = element.graph.getNode(id);
        assert.isDefined(node, `the graph holds ${id}`);
        element.session.positions.read(node.index, at);
        return [at.x, at.y, at.z];
    });
}

/**
 * The distance between two points.
 * @param a - One point.
 * @param b - The other.
 * @returns The distance.
 */
function distance(a: Point, b: Point): number {
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * Switch the element to 3D.
 * @param element - The element, drawn in 2D.
 * @returns Where the nodes were drawn in 2D, where the 3D layout puts them, and 1% of the farthest move.
 */
async function switchTo3d(element: Graphty): Promise<{ flat: Point[]; target: Point[]; tolerance: number }> {
    const flat = drawn(element);
    await element.setViewMode("3d");
    const target = placed(element);
    const tolerance = Math.max(...target.map((p, i) => distance(p, flat[i]))) * 0.01;
    assert.isAbove(tolerance, 0, "the 3D drawing differs from the 2D one");
    return { flat, target, tolerance };
}

describe("switching a Circle drawing from 2D to 3D", () => {
    it("moves the nodes from their 2D places to their 3D ones over the transition", async () => {
        const element = await drawCircle();
        await element.session.config.set({ layoutTransition: { transition: "glide", seconds: 30 } });
        const { flat, target, tolerance } = await switchTo3d(element);

        const scene = element.graph.getScene();
        await drawnFrames(scene, 2);
        const moves = (i: number): boolean => distance(target[i], flat[i]) > tolerance * 2;
        const arrived = drawn(element).filter((p, i) => moves(i) && distance(p, target[i]) <= tolerance);
        assert.isEmpty(arrived, "no node that moves is drawn at its 3D place two frames after the switch");

        // Counted in drawn frames: some node is drawn part of the way, neither at its 2D nor its 3D place.
        const between = (): boolean =>
            drawn(element).some((p, i) => distance(p, flat[i]) > tolerance && distance(p, target[i]) > tolerance);
        for (let i = 0; i < 600 && !between(); i++) {
            await drawnFrames(scene, 1);
        }

        assert.isTrue(between(), "some node is drawn between its 2D and 3D places");
    });

    it("draws the nodes at their 3D places on the first frame with no transition set", async () => {
        const element = await drawCircle();
        const { target, tolerance } = await switchTo3d(element);

        await drawnFrames(element.graph.getScene(), 1);
        for (const [i, p] of drawn(element).entries()) {
            assert.isAtMost(distance(p, target[i]), tolerance, `${NODES[i].id} is drawn at its 3D place`);
        }
    });
});
