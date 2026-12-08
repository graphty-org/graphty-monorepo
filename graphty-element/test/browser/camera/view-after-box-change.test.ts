/**
 * @file A camera view asked for just after the canvas's box changed frames the nodes for the box the canvas has, not
 * the one its drawing buffer still had (issue #11889).
 *
 * The element hears of a new box from its ResizeObserver, which runs after the page's animation frames. A view
 * measured before then read the old buffer's size: an element that had just joined the page framed for the canvas's
 * default 300 by 150 pixels, and the 400 by 400 canvas it then took drew the framed nodes at half the size. Whether
 * the observer or the view came first decided the picture, and a test that probed a pixel beside an edge failed on
 * one order only.
 *
 * Nothing here calls `graph.resize()`: the box changes and the view is asked for in the same task, before the
 * observer can run.
 */

import "../../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../../index.js";

let container: HTMLDivElement | undefined;

afterEach(() => {
    container?.remove();
    container = undefined;
});

describe("a camera view asked for right after the canvas's box changes", () => {
    it("frames the nodes for the canvas's new box", async () => {
        container = document.createElement("div");
        container.style.cssText = "width:400px;height:400px";
        document.body.appendChild(container);
        const element: Graphty = document.createElement("graphty-element");
        element.style.cssText = "display:block;width:100%;height:100%";
        container.appendChild(element);
        await element.setViewMode("2d");
        await element.graph.addNodes([
            { id: "a", position: { x: 0, y: 0, z: 0 } },
            { id: "b", position: { x: 0, y: 20, z: 0 } },
            { id: "far", position: { x: 200, y: 200, z: 0 } },
        ]);
        await element.graph.setLayout("fixed", { dim: 2 });
        await element.waitForStableFrame();

        // The box doubles in height, and the two nodes, one above the other, are framed in the same task. The 2D
        // camera keeps its half-width through a resize, so a framing for the old box shows them at half the height.
        container.style.height = "800px";
        await element.zoomToNodes(["a", "b"]);
        await element.waitForStableFrame();

        const a = element.nodeScreenPosition("a");
        const b = element.nodeScreenPosition("b");
        assert.isDefined(a, "a is placed");
        assert.isDefined(b, "b is placed");
        assert.isTrue(a.visible, "a is in view");
        assert.isTrue(b.visible, "b is in view");
        for (const [name, spot] of [
            ["a", a],
            ["b", b],
        ] as const) {
            assert.isAtLeast(spot.y - spot.radius, 0, `${name} is whole inside the top edge`);
            assert.isAtMost(spot.y + spot.radius, 800, `${name} is whole inside the bottom edge`);
        }
        assert.isAbove(Math.abs(b.y - a.y), 560, "the two nodes fill the new height");
    });
});
