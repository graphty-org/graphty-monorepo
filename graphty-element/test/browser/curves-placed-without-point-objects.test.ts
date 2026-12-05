/**
 * @file Placing curved edges makes no point object per curve point, and draws the same curves (issue #11330).
 *
 * A curved edge the shader cannot draw from its span alone (a bundle's curve, one with arrowheads, the heavy look's
 * curves) is laid along a route of up to 64 points. Each placement made a vector per term per Bezier point and a
 * vector per route point, and copied the run of them again for the caps and the line: on a layout switch of 20,000
 * curved edges that was about 255 ms. The points now stay flat numbers, and point objects are made only for a cap
 * drawn part-way along the line.
 */
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { afterEach, assert, beforeEach, describe, it, vi } from "vitest";

import { Graph, operationQueueOf } from "../../src/Graph";
import { EdgeLineBatch } from "../../src/meshes/EdgeLineBatch";

const NODE_COUNT = 16;
const edgesOf = (): { src: string; dst: string }[] =>
    Array.from({ length: NODE_COUNT }, (_, i) => [
        { src: `n${String(i)}`, dst: `n${String((i + 1) % NODE_COUNT)}` },
        { src: `n${String(i)}`, dst: `n${String((i * 5 + 3) % NODE_COUNT)}` },
    ])
        .flat()
        .filter((e) => e.src !== e.dst);

/**
 * The looks the curves are drawn under: the heavy look's capless curves, a plain arrowhead (cut back for), and the
 * caps drawn part-way along, which still read the curve's points.
 */
const LOOKS: Record<string, Record<string, unknown>> = {
    capless: { "edge.arrowHead": "none" },
    head: { "edge.arrowHead": "normal" },
    along: {
        "edge.arrowHead": "normal",
        "edge.arrowHeadPosition": 0.3,
        "edge.arrowTail": "diamond",
        "edge.arrowMiddleHead": "normal",
    },
};

/**
 * The drawn curves and arrowheads, as the bits of their 32-bit floats folded into one FNV-1a hash.
 * @param graph - The graph.
 * @returns The hash and how many floats it took in.
 */
function drawnHash(graph: Graph): { hash: string; floats: number } {
    const values: number[] = [];
    for (const edge of graph.getDataManager().edges.values()) {
        for (const p of edge.drawnCurve ?? []) {
            values.push(p.x, p.y, p.z);
        }
        const head = edge.drawnHeadPosition;
        if (head !== null) {
            values.push(head.x, head.y, head.z);
        }
    }
    const bits = new Uint32Array(new Float32Array(values).buffer);
    let hash = 0x811c9dc5;
    for (const word of bits) {
        hash = Math.imul(hash ^ word, 0x01000193) >>> 0;
    }
    return { hash: hash.toString(16), floats: values.length };
}

describe("curved edges are placed without a point object per curve point", () => {
    let container: HTMLElement;
    let graph: Graph;

    beforeEach(async () => {
        container = document.createElement("div");
        container.style.width = "640px";
        container.style.height = "480px";
        document.body.appendChild(container);
        graph = new Graph(container);
        // the placement under test is each Edge object's, so this names the objects path by hand
        graph.setRenderPath("objects");
        await graph.init();
        await graph.addNodes(Array.from({ length: NODE_COUNT }, (_, i) => ({ id: `n${String(i)}` })));
        await graph.addEdges(edgesOf());
    });

    afterEach(() => {
        vi.restoreAllMocks();
        graph.dispose();
        container.remove();
    });

    const settle = async (): Promise<void> => {
        await operationQueueOf(graph).waitForCompletion();
        await graph.waitForStableFrame();
    };
    const look = async (set: Record<string, unknown>): Promise<void> => {
        await graph.getSession().styles.add({
            name: "curved",
            target: "edge",
            selector: { match: "everything" },
            set: { "edge.curvature": true, ...set },
        });
    };

    // The hashes are of the curves master drew before the points stayed flat (commit f2e54586b9).
    const DRAWN: Record<string, Record<string, { hash: string; floats: number }>> = {
        capless: { circular: { hash: "57c42b3d", floats: 4752 }, grid: { hash: "201006e8", floats: 4752 } },
        head: { circular: { hash: "2e390443", floats: 4833 }, grid: { hash: "daf478b8", floats: 4824 } },
        along: { circular: { hash: "4e67eda5", floats: 4848 }, grid: { hash: "a0486fe7", floats: 4848 } },
    };

    for (const [name, set] of Object.entries(LOOKS)) {
        it(`draws the same curves as before, ${name}`, async () => {
            await look(set);
            const drawn: Record<string, { hash: string; floats: number }> = {};
            for (const layout of ["circular", "grid"]) {
                await graph.setLayout(layout, {});
                await settle();
                drawn[layout] = drawnHash(graph);
            }
            assert.deepEqual(drawn, DRAWN[name], name);
        });
    }

    it("makes no point object per curve point when it places a curve", async () => {
        await look(LOOKS.head);
        await graph.setLayout("circular", {});
        await settle();
        // every edge placed again, as a layout switch places it, and nothing else run in between
        const fromArray = vi.spyOn(Vector3, "FromArray");
        const runs = vi.spyOn(EdgeLineBatch.prototype, "placeRun");
        for (const edge of graph.getDataManager().edges.values()) {
            edge.invalidatePositionCache();
            edge.update();
        }
        const made = fromArray.mock.calls.length;
        const placed = runs.mock.calls.length;
        const points = runs.mock.calls.reduce((sum, [, flat]) => sum + flat.length / 3, 0);
        vi.restoreAllMocks();

        // each is a curve of at least ten pieces; its placement reads its route's first and last points and where it
        // crosses each node, never every point
        assert.strictEqual(placed, graph.getDataManager().edges.size);
        assert.isAtLeast(points, 11 * placed);
        assert.isAtMost(made, 4 * placed, `${String(placed)} lines placed through ${String(points)} points`);
    });
});
