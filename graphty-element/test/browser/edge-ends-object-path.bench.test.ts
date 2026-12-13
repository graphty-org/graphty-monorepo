/**
 * @file How long finding where every edge ends takes on the object path (issue #10874): 2,000 nodes each drawn by its
 * own mesh, half spheres and half boxes, with 2,000 edges, every edge's ends found RUNS times. The round-round case is
 * the one a live layout of a default graph pays every frame. Numbers go to the console.
 */
import { afterEach, assert, describe, it } from "vitest";

import { Graph, operationQueueOf } from "../../src/Graph";
import { renderPathDefault } from "../../src/meshes/NodeBatch";
import { addStyleLayer, edgeBetween } from "../helpers/testSetup";

const NODES = 2000;
const RUNS = 20;
const startingPath = renderPathDefault.value;
let container: HTMLElement | undefined;
let graph: Graph | undefined;

afterEach(() => {
    graph?.dispose();
    container?.remove();
    renderPathDefault.value = startingPath;
});

describe("edge ends on the object path", () => {
    it("are found for 2,000 edges", async () => {
        container = document.createElement("div");
        container.style.width = "400px";
        container.style.height = "300px";
        document.body.append(container);
        renderPathDefault.value = "objects";
        graph = new Graph(container);
        await graph.init();
        await graph.setLayout("fixed", { dim: 3 });
        const side = Math.ceil(Math.sqrt(NODES));
        await graph.addNodes(
            Array.from({ length: NODES }, (_, i) => ({
                id: `n${String(i)}`,
                position: { x: (i % side) * 4, y: Math.floor(i / side) * 4, z: 0 },
            })),
        );
        await graph.addEdges(
            Array.from({ length: NODES }, (_, i) => ({
                source: `n${String(i)}`,
                target: `n${String((i + 1) % NODES)}`,
            })),
            { source: "source", target: "target" },
        );
        await addStyleLayer(graph, {
            name: "boxes",
            target: "node",
            selector: { match: "ids", nodes: Array.from({ length: NODES / 2 }, (_, i) => `n${String(i)}`) },
            set: { "node.shape": "box" },
        });
        await operationQueueOf(graph).waitForCompletion();
        await graph.waitForStableFrame();

        const edges = Array.from({ length: NODES }, (_, i) =>
            edgeBetween(graph as Graph, `n${String(i)}`, `n${String((i + 1) % NODES)}`),
        );
        const round = edges.filter((_, i) => i >= NODES / 2 && i < NODES - 1);
        const boxed = edges.filter((_, i) => i < NODES / 2 - 1);
        const time = (some: typeof edges): number => {
            let found = 0;
            const start = performance.now();
            for (let run = 0; run < RUNS; run++) {
                for (const edge of some) {
                    found += edge?.getInterceptPoints().srcPoint === null ? 0 : 1;
                }
            }

            assert.strictEqual(found, some.length * RUNS, "every edge has ends");
            return (performance.now() - start) / RUNS;
        };
        time(edges);
        const [roundMs, boxedMs, allMs] = [time(round), time(boxed), time(edges)];
        console.log(
            `bench-row edge-ends-object-path round=${roundMs.toFixed(3)}ms boxed=${boxedMs.toFixed(3)}ms all=${allMs.toFixed(3)}ms per pass of ${String(NODES)} edges`,
        );
    });
});
