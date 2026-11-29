/**
 * @file Hover and click agree on a pickable label (issue #10751): on both render paths, a real pointer move over a
 * point on a node's pickable label, off the node's shape, hovers the node a real click at that point selects.
 *
 * Every input is made by the browser's own input pipeline (test/helpers/real-input.ts) and every outcome is read
 * through the element's public API. The points are found with the pick a click makes, so they cover the label
 * plane's margins as well as its text.
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import type { RenderPath } from "../../src/meshes/NodeBatch";
import { pickNodeId } from "../../src/render/PickService";
import { click, hover, type Point } from "../helpers/real-input";

const WIDTH = 360;
const HEIGHT = 300;
const OFF: Point = { x: 2, y: 2 };

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * A hub joined to a ring of leaves, every node labelled with a long pickable label, held by a fixed layout.
 * @param path - The render path.
 * @returns The element.
 */
async function mounted(path: RenderPath): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.renderPath = path;
    element.style.display = "block";
    element.style.width = `${String(WIDTH)}px`;
    element.style.height = `${String(HEIGHT)}px`;
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await element.setViewMode("2d");
    const leaves = 12;
    await element.session.data.addNodes([
        { id: "hub", position: { x: 40, y: 0, z: 0 } },
        ...Array.from({ length: leaves }, (_, i) => ({
            id: `leaf${String(i)}`,
            position: {
                x: -40 + 10 * Math.cos((2 * Math.PI * i) / leaves),
                y: 10 * Math.sin((2 * Math.PI * i) / leaves),
                z: 0,
            },
        })),
    ]);
    await element.session.data.addEdges(
        Array.from({ length: leaves }, (_, i) => ({ src: "hub", dst: `leaf${String(i)}` })),
    );
    await element.session.styles.add({
        name: "labelled",
        target: "node",
        selector: { match: "everything" },
        set: { "node.label": "a fairly long label text", "node.labelStyle": { pickable: true } },
    });
    await element.graph.setLayout("fixed", { dim: 2 });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForSettled();
    await element.waitForStableFrame();
    return element;
}

/**
 * Points a click gives to the hub, off its shape: on its label.
 * @param element - The element.
 * @returns A few of them, spread over the label.
 */
function labelPoints(element: Graphty): Point[] {
    const hub = element.nodeScreenPosition("hub");
    assert.isDefined(hub);
    const found: Point[] = [];
    for (let y = 0; y < HEIGHT; y += 2) {
        for (let x = 0; x < WIDTH; x += 2) {
            if (Math.hypot(x - hub.x, y - hub.y) > 2 * hub.radius && pickNodeId(element.graph.scene, x, y) === "hub") {
                found.push({ x, y });
            }
        }
    }

    assert.isNotEmpty(found, "the hub's label has points off its shape");
    const step = Math.max(1, Math.floor(found.length / 8));
    return found.filter((_, i) => i % step === 0);
}

describe("hover matches click on a pickable label", () => {
    for (const path of ["objects", "batched"] as const) {
        it(`${path}: a move hovers the node a click at the same point selects`, async () => {
            const element = await mounted(path);
            const disagreements: string[] = [];
            for (const point of labelPoints(element)) {
                await hover(element, OFF);
                await element.waitForStableFrame();
                await hover(element, point);
                await element.waitForStableFrame();
                const hovered = element.session.selection.hovered ?? null;
                await click(element, point);
                await element.waitForStableFrame();
                const selected = [...element.session.selection.nodes][0] ?? null;
                if (hovered !== selected || selected !== "hub") {
                    disagreements.push(
                        `(${String(point.x)}, ${String(point.y)}): hover ${String(hovered)}, click ${String(selected)}`,
                    );
                }

                await click(element, OFF);
                await element.waitForStableFrame();
            }

            assert.deepEqual(disagreements, []);
        });
    }
});
