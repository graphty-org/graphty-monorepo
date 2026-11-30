/**
 * A solid drawn at its own proportions (a sphere of size 1 is 1 across) that grows to hold its label
 * (`shape.labelFit`) is never smaller, and never larger, than it draws without `labelFit`: its least size is its own
 * drawn size, not the 1.5-units-per-size extent a fitted node is drawn at (#10703).
 */
import { afterEach, assert, describe, test } from "vitest";

import type { StaticStyle } from "../../src/catalog/types";
import { Graph, operationQueueOf } from "../../src/Graph";
import { asData, styleEveryNode } from "../helpers/testSetup";

let container: HTMLElement | undefined;
let graph: Graph | undefined;

afterEach(() => {
    graph?.dispose();
    container?.remove();
    graph = undefined;
    container = undefined;
});

/**
 * The drawn extent of the one node under a style.
 * @param g - the graph
 * @param style - the style every node gets
 * @param name - the style layer's name
 * @returns the drawn width, height and depth in world units
 */
async function drawn(g: Graph, style: StaticStyle, name: string): Promise<[number, number, number]> {
    await styleEveryNode(g, style, name);
    await operationQueueOf(g).waitForCompletion();
    await g.waitForStableFrame();
    const node = g.getDataManager().nodes.get("S");
    assert(node, "the node is drawn");
    const half = node.drawnHalfExtents;
    return [2 * half.x, 2 * half.y, 2 * half.z];
}

describe("a solid that grows to hold its label", () => {
    test("keeps its own size when the label fits, and grows for a long one", async () => {
        container = document.createElement("div");
        container.style.width = "800px";
        container.style.height = "600px";
        document.body.append(container);
        graph = new Graph(container);
        await graph.init();
        await graph.setLayout("fixed", { dim: 3 });
        await graph.addNode(asData({ id: "S", position: { x: 0, y: 0, z: 0 } }));
        const base = { "node.shape": "sphere", "node.size": 6, "node.label": "A" } as const;

        const [px, py, pz] = await drawn(graph, base, "plain");
        assert.approximately(px, 6, 1e-3, "a size-6 sphere is 6 across");
        assert.approximately(py, 6, 1e-3);
        assert.approximately(pz, 6, 1e-3);

        const [fx, fy, fz] = await drawn(graph, { ...base, "node.labelFit": "bounds" }, "fit short");
        assert.approximately(fx, 6, 1e-3, "a one-letter label fits: the sphere stays 6 across");
        assert.approximately(fy, 6, 1e-3);
        assert.approximately(fz, 6, 1e-3, "and 6 deep");

        const long = "A label far wider than the sphere";
        const [lx] = await drawn(graph, { ...base, "node.label": long, "node.labelFit": "bounds" }, "fit long");
        assert.isAbove(lx, 6 + 1, "a long label still grows it");
    });

    test("keeps each detail's own size, whichever detail was fitted first (#10732)", async () => {
        container = document.createElement("div");
        container.style.width = "800px";
        container.style.height = "600px";
        document.body.append(container);
        graph = new Graph(container);
        await graph.init();
        await graph.setLayout("fixed", { dim: 3 });
        await graph.addNode(asData({ id: "S", position: { x: 0, y: 0, z: 0 } }));
        const plainLow = {
            "node.shape": "sphere",
            "node.size": 6,
            "node.label": "A",
            "node.meshDetail": "low",
        } as const;
        const full = { ...plainLow, "node.meshDetail": "full", "node.labelFit": "bounds" } as const;

        // layers stack: the plain low-detail sphere first, then a full-detail one fitted, then the low-detail one fitted
        const [, plainY] = await drawn(graph, plainLow, "plain low");
        assert.isBelow(plainY, 6 - 0.5, "a low-detail sphere (an icosahedron) is shorter than its size");
        const [, fy] = await drawn(graph, full, "fit full");
        assert.approximately(fy, 6, 1e-3, "a full-detail sphere is 6 tall");
        const [, fitY] = await drawn(graph, { ...full, "node.meshDetail": "low" }, "fit low");
        assert.approximately(fitY, plainY, 1e-3, "fitted, it stays as tall as it draws without labelFit");
    });
});
