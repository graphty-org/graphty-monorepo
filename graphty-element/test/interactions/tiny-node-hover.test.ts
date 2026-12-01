/**
 * @file A node drawn a fraction of a pixel across is still hovered by a pointer resting within a few pixels of it,
 * and `elementAt` names it there too (issue #10553). A large graph framed whole draws its nodes that small, and the
 * exact pick never landed on one, so the pointer resting on a node never hovered it.
 *
 * The pointer is moved by the browser's own input pipeline (test/helpers/real-input.ts) and every outcome is read
 * through the element's public API.
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import { NODE_PICK_MIN_RADIUS_PX } from "../../src/render/PickService";
import { hover, type Point } from "../helpers/real-input";

const WIDTH = 400;
const HEIGHT = 300;

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * The element holding three nodes so far apart that, framed whole, each is drawn far under a pixel.
 * @returns The element.
 */
async function mounted(): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.renderPath = "objects";
    element.style.display = "block";
    element.style.width = `${String(WIDTH)}px`;
    element.style.height = `${String(HEIGHT)}px`;
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await operationQueueOf(element.graph).waitForCompletion();
    await element.session.data.addNodes([
        { id: "a", position: { x: -2000, y: 0, z: 0 } },
        { id: "b", position: { x: 0, y: 0, z: 0 } },
        { id: "c", position: { x: 2000, y: 0, z: 0 } },
    ]);
    await element.graph.setLayout("fixed", { dim: 2 });
    await element.setViewMode("2d");
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    return element;
}

describe("a node drawn under a pixel", () => {
    it("is hovered and found within the minimum pick radius, and not past it", async () => {
        const element = await mounted();
        const drawn = element.nodeScreenPosition("b");
        assert.isDefined(drawn);
        assert.isBelow(drawn.radius, 0.5, "the node is drawn under a pixel across");

        const near: Point = { x: drawn.x + 1, y: drawn.y - 0.5 };
        assert.deepStrictEqual(element.elementAt(near), { kind: "node", id: "b" }, "elementAt names it a pixel off");
        const far: Point = { x: drawn.x + NODE_PICK_MIN_RADIUS_PX + 3, y: drawn.y };
        assert.isNull(element.elementAt(far), "and nothing past the radius");

        const hovered = new Promise<void>((resolve) => {
            const off = element.session.on("selection:hover-changed", ({ after }) => {
                if (after === "b") {
                    off();
                    resolve();
                }
            });
        });
        await hover(element, near);
        await hovered;
        assert.strictEqual(element.session.selection.hovered, "b", "the pointer resting near it hovers it");
    });
});
