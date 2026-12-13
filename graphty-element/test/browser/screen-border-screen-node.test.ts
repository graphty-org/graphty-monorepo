/**
 * @file A dashed border in screen pixels (`node.borderScreenWidth`) on a node sized on screen (`node.sizeSpace`
 * "screen") is drawn as a whole dashed ring its asked width, from the first settled frame and after a zoom (issue
 * #11635). The node's mesh is scaled by its view scale; the dash pattern's floor was measured in scene units, so on a
 * node the view draws many times its scene size the pattern was floored at many times the ring's width, and one or two
 * dashes went round the node as a broken ring.
 *
 * Read as drawn on screen, with the style fidelity reader (`test/fidelity/drawn-scene.ts`).
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import type { Node } from "../../src/Node";
import { Projector, readNode } from "../fidelity/drawn-scene";
import { wheel } from "../helpers/real-input";

const WIDTH = 480;
const HEIGHT = 360;
const SCREEN_WIDTH = 3;

let element: Graphty | null = null;

afterEach(() => {
    element?.remove();
    element = null;
});

/**
 * A graph spread wide, framed whole, with two nodes marked as the join preview marks a new one.
 * @param mode - The view mode.
 * @returns The element.
 */
async function draw(mode: "2d" | "3d"): Promise<Graphty> {
    const el = document.createElement("graphty-element");
    element = el;
    el.style.display = "block";
    el.style.width = `${String(WIDTH)}px`;
    el.style.height = `${String(HEIGHT)}px`;
    document.body.appendChild(el);
    await el.updateComplete;
    await el.setViewMode(mode);
    await el.session.styles.add({
        name: "new",
        target: "node",
        selector: { match: "ids", nodes: ["n0", "n5"] },
        set: {
            "node.size": 1,
            "node.sizeSpace": "screen",
            "node.color": "#FFFFFF",
            "node.borderColor": "#000000",
            "node.borderStyle": "dashed",
            "node.borderWidth": 0.1,
            "node.borderScreenWidth": SCREEN_WIDTH,
        },
    });
    // far apart, so the framing draws a scene unit small and the view scales the marked nodes many times up
    const nodes = Array.from({ length: 12 }, (_, i) => ({
        id: `n${String(i)}`,
        position: { x: (i % 4) * 300 - 450, y: Math.floor(i / 4) * 300 - 300, z: 0 },
    }));
    await el.session.data.addNodes(nodes);
    await el.graph.setLayout("fixed", { dim: 3 });
    await operationQueueOf(el.graph).waitForCompletion();
    await el.waitForStableFrame();
    return el;
}

/**
 * Check the node's ring as drawn: its asked width, and in dashes, each a small part of the way round.
 * @param el - The element.
 * @param node - The node.
 * @param when - What the check follows, for its messages.
 */
function assertWholeRing(el: Graphty, node: Node, when: string): void {
    const p = new Projector(el.graph.scene);
    const drawn = readNode(node, p, []);
    const ring = drawn.border;
    assert.isNotNull(ring, `${when}: the ring is drawn`);
    assert.approximately(ring.widthPx, SCREEN_WIDTH, 0.6, `${when}: the ring is ${String(SCREEN_WIDTH)} px wide`);
    const across = Math.min(drawn.box.x1 - drawn.box.x0, drawn.box.y1 - drawn.box.y0);
    const round = Math.PI * across;
    const dashes = ring.dashPx;
    assert.isDefined(dashes, `${when}: the ring is drawn in dashes, not one or two arcs (${String(round)} px round)`);
    const longest = Math.max(...dashes.filter((_, i) => i % 2 === 0));
    assert.isAtLeast(dashes.length, 6, `${when}: at least three dashes go round the node`);
    assert.isBelow(longest, round / 3, `${when}: no dash reaches a third of the way round`);
}

describe("a dashed screen-pixel border on a node sized on screen", () => {
    for (const mode of ["2d", "3d"] as const) {
        it(`is drawn as a whole ring its asked width in ${mode}, on the first frame and after a zoom`, async () => {
            const el = await draw(mode);
            const node = el.graph.getDataManager().nodes.get("n5");
            assert.isDefined(node);
            assert.isAbove(node.wholeScale, 4, "the view draws the node many times its scene size");
            assertWholeRing(el, node, "framed");

            const canvas = el.graph.scene.getEngine().getRenderingCanvas();
            assert.isOk(canvas);
            const before = node.wholeScale;
            for (let turn = 0; turn < 4; turn++) {
                await wheel(canvas, { x: WIDTH / 2, y: HEIGHT / 2 }, 100);
            }
            await el.waitForStableFrame();
            assert.notStrictEqual(node.wholeScale, before, "the zoom rescaled the node");
            assertWholeRing(el, node, "zoomed out");
            if (el.renderPath === "batched") {
                // reading the node builds its object: the rest must still be batch rows, or this checks the objects
                // path under the batched name
                assert.isAbove(el.rowCounts.batchedNodes, 0, `rows ${JSON.stringify(el.rowCounts)}`);
            }
        });
    }
});
