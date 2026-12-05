/**
 * @file The framing walk leaves out the curves and labels lying strictly inside the hull of the nodes (issue
 * #10728), and the camera frames the graph exactly as it does with all of them.
 *
 * A 10,000-node graph of curved, labeled edges handed the fit 1,370,000 points; each fit of a layout switch walked
 * them nine times, about 450 ms. Only what reaches out of the nodes' hull can widen a fit.
 *
 * Nodes in one plane (a circle) leave almost no curve inside their hull, so the curves are also tested a few points
 * at a time against the hull of everything else framed (issue #11330).
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import type { OrbitCameraController } from "../../src/cameras/OrbitCameraController";
import { operationQueueOf } from "../../src/Graph";
import { framingBox, framingWalk } from "../../src/managers/UpdateManager";

const cleanups: (() => void)[] = [];

afterEach(() => {
    framingWalk.skipInside = true;
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * A new element, sized, with every edge curved and labeled.
 * @returns The element.
 */
async function curvedElement(): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.style.display = "block";
    element.style.width = "400px";
    element.style.height = "300px";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await operationQueueOf(element.graph).waitForCompletion();
    await element.session.styles.add({
        name: "curved",
        target: "edge",
        selector: { match: "everything" },
        set: { "edge.curvature": true, "edge.label": "an edge" },
    } as never);
    return element;
}

/**
 * The fit of a graph's framing box with the inside left out or kept.
 * @param element - The element.
 * @param skipInside - Whether to leave out what lies inside.
 * @returns The framing (the box, the pivot and the distance), how many spots the camera was handed, and how many
 *     curves and labels, and curve points, were left out.
 */
function fitOf(
    element: Graphty,
    skipInside: boolean,
): { framed: number[]; spots: number; inside: number; points: number } {
    const { graph } = element;
    const layout = graph.getLayoutManager();
    const camera = graph.camera.getActiveController() as unknown as OrbitCameraController;
    framingWalk.skipInside = skipInside;
    const [inside, points] = [framingWalk.inside, framingWalk.points];
    const box = framingBox(layout.nodes, layout.edges, undefined, graph.getUpdateManager().columnFraming());
    assert.isDefined(box);
    camera.zoomToBoundingBox(box.min, box.max, box.spots);
    return {
        framed: [...box.min.asArray(), ...box.max.asArray(), ...camera.pivot.position.asArray(), camera.cameraDistance],
        spots: box.spots.length,
        inside: framingWalk.inside - inside,
        points: framingWalk.points - points,
    };
}

/**
 * A graph of nodes on a cubic lattice of `side` a side, each joined to the next along its row by a curved, labeled
 * edge: most rows run through the lattice's inside.
 * @param side - How many nodes along each side.
 * @returns The element.
 */
async function mounted(side: number): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.style.display = "block";
    element.style.width = "400px";
    element.style.height = "300px";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await operationQueueOf(element.graph).waitForCompletion();
    await element.session.styles.add({
        name: "curved",
        target: "edge",
        selector: { match: "everything" },
        set: { "edge.curvature": true, "edge.label": "an edge" },
    } as never);
    const nodes = Array.from({ length: side ** 3 }, (_, id) => ({
        id,
        position: { x: (id % side) * 10, y: (Math.floor(id / side) % side) * 10, z: Math.floor(id / side ** 2) * 10 },
    }));
    await element.session.data.addNodes(nodes);
    await element.session.data.addEdges(
        nodes.filter(({ id }) => id % side !== side - 1).map(({ id }) => ({ src: id, dst: id + 1 })),
    );
    await element.graph.setLayout("fixed", { dim: 3 });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    return element;
}

describe("framing leaves out what lies inside the nodes' hull (issue #10728)", () => {
    it("frames the same, handing the camera only the curves and labels that reach out", async () => {
        const element = await mounted(6);
        const { graph } = element;
        const layout = graph.getLayoutManager();
        const camera = graph.camera.getActiveController() as unknown as OrbitCameraController;
        const fit = (skipInside: boolean): { framed: number[]; spots: number; inside: number } => {
            framingWalk.skipInside = skipInside;
            const before = framingWalk.inside;
            const box = framingBox(layout.nodes, layout.edges, undefined, graph.getUpdateManager().columnFraming());
            assert.isDefined(box);
            camera.zoomToBoundingBox(box.min, box.max, box.spots);
            return {
                framed: [
                    ...box.min.asArray(),
                    ...box.max.asArray(),
                    ...camera.pivot.position.asArray(),
                    camera.cameraDistance,
                ],
                spots: box.spots.length,
                inside: framingWalk.inside - before,
            };
        };

        const all = fit(false);
        const skipped = fit(true);
        assert.strictEqual(all.inside, 0);
        assert.isAbove(skipped.inside, 0);
        assert.isBelow(skipped.spots, all.spots / 2, "most curve points lie inside the sphere of nodes");
        assert.deepEqual(skipped.framed, all.framed);
    });

    it("frames a flat circle the same, handing the camera only the curve points that reach out (issue #11330)", async () => {
        const element = await curvedElement();
        const count = 120;
        const nodes = Array.from({ length: count }, (_, id) => ({
            id,
            position: {
                x: 100 * Math.cos((2 * Math.PI * id) / count),
                y: 100 * Math.sin((2 * Math.PI * id) / count),
                z: 0,
            },
        }));
        await element.session.data.addNodes(nodes);
        // Chords of every length, as a circular layout of a random graph draws them.
        await element.session.data.addEdges(
            nodes.map(({ id }) => ({ src: id, dst: (id * 7 + 11) % count })).filter(({ src, dst }) => src !== dst),
        );
        await element.graph.setLayout("fixed", { dim: 3 });
        await operationQueueOf(element.graph).waitForCompletion();
        await element.waitForStableFrame();

        const all = fitOf(element, false);
        const skipped = fitOf(element, true);
        assert.strictEqual(all.points, 0);
        assert.isAbove(skipped.points, 0);
        assert.isBelow(skipped.spots, all.spots * 0.6, "most chord points lie inside the circle");
        assert.deepEqual(skipped.framed, all.framed);
    });
});
