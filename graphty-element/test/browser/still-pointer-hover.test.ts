/**
 * @file A running layout that moves a node out from under a pointer held still ends its hover, on both render paths
 * (issue #10553). Hover used to be picked only on a pointer move, so the node stayed hovered wherever the layout took
 * it, and a node the layout brought under the pointer was never hovered.
 */
import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import type { RenderPath } from "../../src/meshes/NodeBatch";
import { hoverUnderStillPointer, stillHoverWork } from "../../src/NodeBehavior";
import { pickNodeId } from "../../src/render/PickService";
import { hover, nextFrame } from "../helpers/real-input";

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * A hub far from a ring of leaves it is joined to, held where it is drawn by a fixed layout.
 * @param path - The render path.
 * @returns The element.
 */
async function mounted(path: RenderPath): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.renderPath = path;
    element.style.display = "block";
    element.style.width = "360px";
    element.style.height = "300px";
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
    await element.graph.setLayout("fixed", { dim: 2 });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForSettled();
    await element.waitForStableFrame();
    return element;
}

describe("a pointer held still while a layout runs", () => {
    for (const path of ["objects", "batched"] as const) {
        it(`${path}: the hover ends when the layout moves the node away`, async () => {
            const element = await mounted(path);
            const at = element.nodeScreenPosition("hub");
            assert.isDefined(at);
            await hover(element, { x: at.x, y: at.y });
            while (element.session.selection.hovered !== "hub") {
                await nextFrame();
            }

            const { checks } = stillHoverWork;
            await element.graph.setLayout("ngraph", { seed: 3, dim: 2 });
            // The pointer never moves again: only the layout carrying the hub away can end the hover.
            const layout = element.graph.getLayoutManager();
            while (element.session.selection.hovered === "hub" && layout.running) {
                await nextFrame();
            }

            assert.notEqual(element.session.selection.hovered, "hub", "the hover ended while the layout ran");
            assert.isAbove(stillHoverWork.checks, checks, "the still pointer was checked while the layout ran");
            const now = element.nodeScreenPosition("hub");
            assert.isDefined(now);
            assert.isAbove(
                Math.hypot(now.x - at.x, now.y - at.y),
                now.radius,
                "the hub is no longer under the pointer when its hover ends",
            );
        });
    }
});

describe("a pointer held still on a node's pickable label", () => {
    for (const path of ["objects", "batched"] as const) {
        it(`${path}: the still-pointer check keeps the hover a click there would give`, async () => {
            const element = await mounted(path);
            await element.session.styles.add({
                name: "labelled",
                target: "node",
                selector: { match: "everything" },
                set: { "node.label": "a fairly long label text", "node.labelStyle": { pickable: true } },
            });
            await element.waitForStableFrame();
            const { scene } = element.graph;
            const hub = element.nodeScreenPosition("hub");
            assert.isDefined(hub);
            // A point a click gives to the hub, well off its shape: on its label.
            let spot: { x: number; y: number } | undefined;
            for (let y = 0; y < 300 && spot === undefined; y += 2) {
                for (let x = 0; x < 360; x += 2) {
                    if (Math.hypot(x - hub.x, y - hub.y) > 2 * hub.radius && pickNodeId(scene, x, y) === "hub") {
                        spot = { x, y };
                        break;
                    }
                }
            }

            assert.isDefined(spot, "a point on the hub's label off its shape");
            await hover(element, spot);
            await element.waitForStableFrame();
            // The "objects" path hovers on a move with the pick a click makes. (The "batched" path's move reads the
            // node ID target, which can miss a label's margin that the click's pick finds: issue #10751.)
            if (path === "objects") {
                assert.equal(element.session.selection.hovered, "hub", "the move hovered the hub by its label");
            }

            // What a running layout does each frame, the pointer never moving and nothing moving under it.
            for (let i = 0; i < 6; i++) {
                hoverUnderStillPointer(scene);
            }

            await nextFrame();
            assert.equal(element.session.selection.hovered, "hub", "the still pointer hovers what a click there finds");
        });
    }
});
