/**
 * @file In 2D, where two nodes overlap, a pick names the node the canvas shows in front there (issue #11209): two
 * same-plane nodes share a depth, so the one drawn later covers the other, and `elementAt`, a real pointer hover and a
 * real click must name that one, on both render paths. Which node is in front is read from the canvas's color, never
 * assumed from the order they were added.
 */

import "../../src/graphty-element";

import { assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import type { RenderPath } from "../../src/meshes/NodeBatch";
import { pixelAt } from "../helpers/canvas-pixels";
import { click, hover, type Point } from "../helpers/real-input";

/** A corner no node reaches. */
const AWAY: Point = { x: 6, y: 6 };

/**
 * Wait until what was asked is drawn.
 * @param element - The element.
 */
async function drawn(element: Graphty): Promise<void> {
    await element.session.styles.settled();
    await element.waitForSettled();
    await element.waitForStableFrame();
}

/**
 * Red a and blue b, rectangles of size 2 overlapping by half, in a 2D view, framed.
 * @param path - The render path.
 * @returns The element; the caller removes it.
 */
async function overlapping(path: RenderPath): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.style.cssText = "display:block;width:400px;height:300px";
    element.renderPath = path;
    element.viewMode = "2d";
    document.body.appendChild(element);
    await element.updateComplete;
    await element.waitForSettled();
    await element.session.data.addNodes([
        { id: "a", position: { x: 0, y: 0, z: 0 } },
        { id: "b", position: { x: 1, y: 0, z: 0 } },
    ]);
    await element.graph.setLayout("fixed", { dim: 2 });
    await element.session.styles.add({
        name: "squares",
        target: "node",
        selector: { match: "everything" },
        set: { "node.size": 2, "node.shape": "rectangle" },
    });
    await element.session.styles.add({
        name: "a red",
        target: "node",
        selector: { match: "ids", nodes: ["a"] },
        set: { "node.color": "#FF0000" },
    });
    await element.session.styles.add({
        name: "b blue",
        target: "node",
        selector: { match: "ids", nodes: ["b"] },
        set: { "node.color": "#0000FF" },
    });
    await drawn(element);
    await element.zoomToNodes(["a", "b"]);
    await drawn(element);
    return element;
}

/**
 * At the middle of the overlap, the node whose color the canvas shows is the one `elementAt`, a hover and a click
 * name.
 * @param element - The element.
 * @param when - The moment, for messages.
 */
async function assertFrontPicked(element: Graphty, when: string): Promise<void> {
    const a = element.nodeScreenPosition("a");
    const b = element.nodeScreenPosition("b");
    if (a?.visible !== true || b?.visible !== true) {
        throw new Error(`a node is off screen ${when}`);
    }

    const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const [r, , blue] = await pixelAt(element, middle);
    let front: string | undefined;
    if (r > blue + 60) {
        front = "a";
    } else if (blue > r + 60) {
        front = "b";
    }

    assert.isDefined(front, `the overlap shows one node's color ${when} (read ${String(r)},${String(blue)})`);

    assert.deepEqual(element.elementAt(middle), { kind: "node", id: front }, `elementAt names ${front} ${when}`);
    await hover(element, AWAY);
    await hover(element, middle);
    await element.waitForStableFrame();
    await element.waitForStableFrame();
    assert.strictEqual(element.session.selection.hovered, front, `the pointer hovers ${front} ${when}`);
    await click(element, middle);
    await element.waitForStableFrame();
    assert.deepEqual([...element.session.selection.nodes], [front], `a click selects ${front} ${when}`);
    await click(element, AWAY);
    await element.waitForStableFrame();
}

describe("a 2D pick on two overlapping nodes (#11209)", () => {
    for (const path of ["objects", "batched"] as const) {
        it(`names the node drawn in front, ${path} path`, async () => {
            const element = await overlapping(path);
            try {
                await assertFrontPicked(element, "at rest");

                // A restyle rebuilds a's look, which can change which of the two is drawn last.
                await element.session.styles.add({
                    name: "a orange-red",
                    target: "node",
                    selector: { match: "ids", nodes: ["a"] },
                    set: { "node.color": "#FF2000" },
                });
                await drawn(element);
                await assertFrontPicked(element, "after a is restyled");

                await element.session.data.updateNodes([
                    { id: "a", values: { position: { x: 2, y: 1, z: 0 } } },
                    { id: "b", values: { position: { x: 3, y: 1, z: 0 } } },
                ]);
                await drawn(element);
                await assertFrontPicked(element, "after the nodes moved");

                // A size of its own scales a's ray differently from b's.
                await element.session.styles.add({
                    name: "a bigger",
                    target: "node",
                    selector: { match: "ids", nodes: ["a"] },
                    set: { "node.size": 2.5 },
                });
                await drawn(element);
                await assertFrontPicked(element, "with a bigger");

                // A shape of its own draws a from another source mesh, so the two sources' order decides.
                await element.session.styles.add({
                    name: "a hexagon",
                    target: "node",
                    selector: { match: "ids", nodes: ["a"] },
                    set: { "node.shape": "hexagon" },
                });
                await drawn(element);
                await assertFrontPicked(element, "with a of another shape");
            } finally {
                element.remove();
            }
        });
    }
});
