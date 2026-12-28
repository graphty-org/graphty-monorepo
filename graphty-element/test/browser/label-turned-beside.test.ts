/**
 * @file A turned label beside its node, with `turnFirst`, is placed by the box it is drawn in.
 *
 * With `turnFirst`, a label at a node's top right, turned 90 degrees, stands above the node's corner as yEd's corners model draws
 * it (graphml-synthetic-nodes label-corners-ne), instead of reaching down over the node from where its unturned
 * words would sit. Each test asks for the label through a style layer, the way any consumer does, and reads the
 * drawn plane's world box against the node's.
 */

import { afterEach, assert, beforeEach, describe, it } from "vitest";

import type { LabelStyle } from "../../src/catalog/types";
import { Graph, operationQueueOf } from "../../src/Graph";
import type { GraphSession } from "../../src/session";

/** Long words, so a turned label is much taller than it is wide. */
const WORDS = "corners:ne";

/** How close a box edge must come to count as touching, in world units. */
const TOUCH = 1e-2;

/** Which way, across (x) and up (y), each location beside a node puts its label. */
const BESIDE: Record<string, { x: number; y: number }> = {
    top: { x: 0, y: 1 },
    bottom: { x: 0, y: -1 },
    left: { x: -1, y: 0 },
    right: { x: 1, y: 0 },
    "top-left": { x: -1, y: 1 },
    "top-right": { x: 1, y: 1 },
    "bottom-left": { x: -1, y: -1 },
    "bottom-right": { x: 1, y: -1 },
};

describe("a turned label beside its node, turned first", () => {
    let container: HTMLElement;
    let graph: Graph;
    let session: GraphSession;

    beforeEach(async () => {
        container = document.createElement("div");
        container.style.width = "640px";
        container.style.height = "480px";
        document.body.appendChild(container);
        graph = new Graph(container);
        await graph.init();
        await graph.setViewMode("2d");
        session = graph.getSession();
        await graph.addNodes([{ id: "alpha" }]);
        await operationQueueOf(graph).waitForCompletion();
    });

    afterEach(() => {
        graph.dispose();
        container.remove();
    });

    for (const [location, way] of Object.entries(BESIDE)) {
        for (const rotation of [90, 270]) {
            it(`stands clear of the node at ${location}, turned ${rotation} degrees`, async () => {
                const style: LabelStyle = {
                    location: location as LabelStyle["location"],
                    attachOffset: 0,
                    rotation,
                    turnFirst: true,
                };
                await session.styles.add({
                    name: "turned labels",
                    target: "node",
                    selector: { match: "everything" },
                    set: { "node.label": WORDS, "node.labelStyle": style },
                });
                await operationQueueOf(graph).waitForCompletion();
                await graph.waitForStableFrame();

                const node = graph.getNode("alpha");
                assert.exists(node);
                const plane = node.label?.labelMesh;
                assert.exists(plane, "the label is drawn");
                node.mesh.computeWorldMatrix(true);
                plane.computeWorldMatrix(true);
                const n = node.mesh.getBoundingInfo().boundingBox;
                const l = plane.getBoundingInfo().boundingBox;
                const [lw, lh] = [l.maximumWorld.x - l.minimumWorld.x, l.maximumWorld.y - l.minimumWorld.y];
                assert.isAbove(lh, lw, "the turned label stands upright");
                const detail = `label ${l.minimumWorld.toString()}..${l.maximumWorld.toString()}, node ${n.minimumWorld.toString()}..${n.maximumWorld.toString()}`;

                if (way.x > 0) {
                    assert.closeTo(l.minimumWorld.x, n.maximumWorld.x, TOUCH, `touches the right side: ${detail}`);
                } else if (way.x < 0) {
                    assert.closeTo(l.maximumWorld.x, n.minimumWorld.x, TOUCH, `touches the left side: ${detail}`);
                }

                if (way.y > 0) {
                    assert.closeTo(l.minimumWorld.y, n.maximumWorld.y, TOUCH, `touches the top: ${detail}`);
                } else if (way.y < 0) {
                    assert.closeTo(l.maximumWorld.y, n.minimumWorld.y, TOUCH, `touches the bottom: ${detail}`);
                }
            });
        }
    }
});
