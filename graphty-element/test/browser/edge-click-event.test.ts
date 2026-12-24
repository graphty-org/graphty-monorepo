/**
 * @file A click on an edge, made with the real mouse, emits `edge-click` and its DOM mirror
 * `graphty-edge-click`, each carrying the edge's id and ends, the button and the keys held. A click on empty
 * canvas or on a node emits neither. Runs on both render paths (the "browser" and "forced-batched"
 * projects), since each picks edges its own way (issue #795).
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it, vi } from "vitest";

import type { Graphty } from "../../index.js";
import type { EdgeClickEvent, EdgeEventDetail } from "../../src/events";
import { click, type Point } from "../helpers/real-input";

const WIDTH = 400;
const HEIGHT = 200;
const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * Two nodes far apart joined by one edge, and a third node with no edge, drawn.
 * @returns The element.
 */
async function mounted(): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.style.cssText = `display:block;width:${String(WIDTH)}px;height:${String(HEIGHT)}px`;
    element.viewMode = "2d";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await element.session.data.addNodes([
        { id: "a", position: { x: 0, y: 0, z: 0 } },
        { id: "b", position: { x: 10, y: 0, z: 0 } },
        { id: "c", position: { x: 5, y: 4, z: 0 } },
    ]);
    await element.session.data.addEdges([{ src: "a", dst: "b" }]);
    await element.graph.setLayout("fixed", { dim: 2 });
    await element.waitForSettled();
    await element.waitForStableFrame();
    return element;
}

/**
 * Where a node is drawn, in CSS pixels from the element's top-left corner.
 * @param element - The element.
 * @param id - The node.
 * @returns The point.
 */
function nodeAt(element: Graphty, id: string): Point {
    const at = element.nodeScreenPosition(id);
    assert.isTrue(at?.visible, `node ${id} is drawn`);
    return { x: at?.x ?? 0, y: at?.y ?? 0 };
}

/**
 * Every edge-click the element emitted, as the internal event and as the DOM event.
 * @param element - The element.
 * @returns The two lists, filled as clicks land.
 */
function heard(element: Graphty): { events: EdgeClickEvent[]; dom: EdgeEventDetail[] } {
    const events: EdgeClickEvent[] = [];
    const dom: EdgeEventDetail[] = [];
    element.graph.on("edge-click", (event) => {
        events.push(event);
    });
    element.addEventListener("graphty-edge-click", (event) => {
        dom.push(event.detail);
    });
    return { events, dom };
}

describe("edge-click", () => {
    it("fires with the edge's id and ends, the button and the keys when an edge is clicked", async () => {
        const element = await mounted();
        const edgeId = element.session.data.edgePage().records[0]?.id;
        assert.isDefined(edgeId);
        const { events, dom } = heard(element);
        const a = nodeAt(element, "a");
        const b = nodeAt(element, "b");

        await click(element, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, { shift: true });
        await vi.waitFor(() => {
            assert.lengthOf(dom, 1, "one DOM event");
        });

        assert.lengthOf(events, 1, "one internal event");
        assert.strictEqual(events[0]?.edgeId, edgeId);
        assert.deepEqual(dom[0], {
            edgeId,
            source: "a",
            target: "b",
            button: 0,
            modifiers: { shift: true, ctrl: false, alt: false, meta: false },
        });
        assert.deepEqual(element.session.selection.edges, [edgeId], "the click selected the edge first");
    });

    it("does not fire for a click on empty canvas or on a node", async () => {
        const element = await mounted();
        const { events, dom } = heard(element);
        const clicks: unknown[] = [];
        element.session.on("canvas:empty-click", (detail) => clicks.push(detail));
        element.session.on("canvas:element-click", (detail) => clicks.push(detail));

        await click(element, { x: 4, y: 4 });
        await vi.waitFor(() => {
            assert.lengthOf(clicks, 1, "the empty-canvas click was handled");
        });
        await click(element, nodeAt(element, "c"));
        await vi.waitFor(() => {
            assert.deepEqual(clicks[1], { node: "c" }, "the node click was handled");
        });

        assert.lengthOf(events, 0, "no internal edge-click");
        assert.lengthOf(dom, 0, "no graphty-edge-click");
    });
});
