/**
 * @file Where an edge ends is one rule, whichever path draws its nodes (issue #10874): an edge between nodes each drawn
 * by its own mesh, and the same edge between rows a batch draws, end at the same points, including no line at all
 * between two nodes that overlap (#7759), whose rule once had to be added on each path by hand (#7788).
 */
import { afterEach, assert, describe, it } from "vitest";

import { edgeInternals } from "../../src/Edge";
import { Graph, operationQueueOf } from "../../src/Graph";
import { type RenderPath, renderPathDefault } from "../../src/meshes/NodeBatch";
import { addStyleLayer, asData, edgeBetween, styleEveryEdge } from "../helpers/testSetup";

const startingPath = renderPathDefault.value;
let container: HTMLElement | undefined;
let graph: Graph | undefined;

afterEach(() => {
    graph?.dispose();
    container?.remove();
    renderPathDefault.value = startingPath;
    graph = undefined;
    container = undefined;
});

/** Each pair: two nodes, their shapes and where they stand. */
const PAIRS = [
    { id: "round", shapes: ["sphere", "sphere"], at: [0, 4], dy: 1 },
    { id: "boxes", shapes: ["box", "box"], at: [0, 4], dy: 1 },
    { id: "box to cylinder", shapes: ["box", "cylinder"], at: [0, 4], dy: 1 },
    { id: "sphere to box", shapes: ["sphere", "box"], at: [0, 4], dy: 1 },
    { id: "overlapping boxes", shapes: ["box", "box"], at: [0, 0.5], dy: 0.25 },
    { id: "overlapping spheres", shapes: ["sphere", "sphere"], at: [0, 0.5], dy: 0.25 },
] as const;

type Ends = Record<string, (number[] | null)[]>;

/**
 * Every pair's edge ends on one render path.
 * @param path - The path that draws the nodes.
 * @returns Each pair's source end, target end and line end, as numbers, or null where there is none.
 */
async function endsOn(path: RenderPath): Promise<Ends> {
    container = document.createElement("div");
    container.style.width = "400px";
    container.style.height = "300px";
    document.body.append(container);
    renderPathDefault.value = path;
    graph = new Graph(container);
    await graph.init();
    await graph.setLayout("fixed", { dim: 3 });
    for (const [row, pair] of PAIRS.entries()) {
        const y = row * 4;
        await graph.addNode(asData({ id: `${pair.id} a`, position: { x: pair.at[0], y, z: 0 } }));
        await graph.addNode(asData({ id: `${pair.id} b`, position: { x: pair.at[1], y: y + pair.dy, z: 0 } }));
        await graph.addEdge(asData({ source: `${pair.id} a`, target: `${pair.id} b` }), {
            source: "source",
            target: "target",
        });
        for (const [i, shape] of pair.shapes.entries()) {
            await addStyleLayer(graph, {
                name: `${pair.id} ${String(i)}`,
                target: "node",
                selector: { match: "ids", nodes: [`${pair.id} ${i === 0 ? "a" : "b"}`] },
                set: { "node.shape": shape, "node.borderWidth": 0.25 },
            });
        }
    }

    await styleEveryEdge(graph, { "edge.arrowHead": "normal", "edge.nodeGap": 0.125 });
    await operationQueueOf(graph).waitForCompletion();
    await graph.waitForStableFrame();

    const ends: Ends = {};
    for (const pair of PAIRS) {
        const edge = edgeBetween(graph, `${pair.id} a`, `${pair.id} b`);
        assert(edge, `${pair.id}: the edge is built`);
        const { srcPoint, dstPoint, newEndPoint } = edge.getInterceptPoints();
        ends[pair.id] = [srcPoint, dstPoint, newEndPoint].map((p) => (p === null ? null : p.asArray()));
    }

    graph.dispose();
    container.remove();
    graph = undefined;
    container = undefined;
    return ends;
}

describe("where an edge ends", () => {
    it("is the same whether each node draws its own mesh or a batch draws it", async () => {
        const objects = await endsOn("objects");
        const batched = await endsOn("batched");
        for (const pair of PAIRS) {
            const [mine, theirs] = [objects[pair.id], batched[pair.id]];
            for (const [i, point] of mine.entries()) {
                const other = theirs[i];
                assert.strictEqual(point === null, other === null, `${pair.id}: end ${String(i)} is found on both`);
                if (point !== null && other !== null) {
                    for (const [axis, value] of point.entries()) {
                        assert.closeTo(value, other[axis], 1e-5, `${pair.id}: end ${String(i)} axis ${String(axis)}`);
                    }
                }
            }
        }

        assert.deepStrictEqual(objects["overlapping boxes"], [null, null, null], "overlapping boxes have no line");
        assert.deepStrictEqual(objects["overlapping spheres"], [null, null, null], "overlapping spheres have none");
        assert.notStrictEqual(objects.boxes[0], null, "two boxes apart have a line");
    });
});

// A node drawn behind edges (a 2D node below z-index 0) ends a line at its outline whether or not that end has an
// arrow head: with one, `trimEnds` ends it; without, `Edge.bareEnd`. Both measure an inside border along the line
// (`Node.borderReachAlong`), which on a flat ellipse lands far from the border's flat width (#10648).
describe("where an edge ends at a node drawn behind edges", () => {
    it("is the same with or without an arrow head, on a flat ellipse under an inside border", async () => {
        container = document.createElement("div");
        container.style.width = "400px";
        container.style.height = "300px";
        document.body.append(container);
        renderPathDefault.value = "objects";
        graph = new Graph(container);
        await graph.init();
        await graph.setViewMode("2d");
        await graph.setLayout("fixed", { dim: 2 });
        await graph.addNode(asData({ id: "a", position: { x: 0, y: 0, z: 0 } }));
        await graph.addNode(asData({ id: "b", position: { x: 8, y: 1.6, z: 0 } }));
        await graph.addEdge(asData({ source: "a", target: "b" }), { source: "source", target: "target" });
        await addStyleLayer(graph, {
            name: "flat ellipse behind edges",
            target: "node",
            selector: { match: "ids", nodes: ["a"] },
            set: {
                "node.shape": "ellipse",
                "node.width": 4,
                "node.height": 1,
                "node.borderWidth": 0.2,
                "node.borderPosition": "inside",
                "node.zIndex": -1,
            },
        });
        await styleEveryEdge(graph, { "edge.arrowTail": "normal" });
        await operationQueueOf(graph).waitForCompletion();
        await graph.waitForStableFrame();

        const edge = edgeBetween(graph, "a", "b");
        assert(edge, "the edge is built");
        const node = graph.getDataManager().nodes.get("a");
        assert(node?.isDrawnBehindEdges, "the ellipse is drawn behind edges");
        const { srcPoint } = edge.getInterceptPoints();
        assert(srcPoint, "the arrow-headed end is found");
        const bare = edgeInternals.bareEnd(
            edge,
            "source",
            node.drawnPosition.clone(),
            edge.dstNode.drawnPosition.clone(),
        );
        assert.closeTo(srcPoint.x, bare.x, 1e-5, "x");
        assert.closeTo(srcPoint.y, bare.y, 1e-5, "y");
        assert.closeTo(srcPoint.z, bare.z, 1e-5, "z");
    });
});
