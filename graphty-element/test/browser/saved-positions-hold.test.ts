/**
 * @file A project saved with a settled layout reopens with every node where it was saved (issue
 * #11605): choosing the saved layout on open must not move the arrangement the file puts back.
 */

import { afterEach, assert, describe, it } from "vitest";

import { Graph, operationQueueOf } from "../../src/Graph";
import SOCIOGRAM from "../fixtures/graphs/sociogram.graphml?raw";
import { drawnFrames } from "../helpers/drawn-frames";

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * A real, empty `Graph`.
 * @returns The graph.
 */
async function emptyGraph(): Promise<Graph> {
    const container = document.createElement("div");
    container.style.width = "400px";
    container.style.height = "300px";
    document.body.appendChild(container);
    const graph = new Graph(container);
    await graph.init();
    cleanups.push(() => {
        graph.dispose();
        container.remove();
    });
    return graph;
}

/**
 * Every node's position, rounded to 3 places.
 * @param graph - The graph.
 * @returns The positions by id.
 */
function positionsOf(graph: Graph): Record<string, number[]> {
    const session = graph.getSession();
    const round = (value: number): number => Math.round(value * 1000) / 1000;
    return Object.fromEntries(
        session.data.nodes({ scope: "graph" }).map((node) => {
            const at = session.positions.get(node.id);
            return [node.id, at === undefined ? [] : [round(at.x), round(at.y), round(at.z ?? 0)]];
        }),
    );
}

const LAYOUTS = [
    { id: "force", engine: "forceatlas2", options: { seed: 1 } },
    { id: "force", engine: "ngraph", options: { seed: 1 } },
    { id: "circular", options: {} },
] as const;

describe("a saved project reopens with every node where it was saved", () => {
    for (const layout of LAYOUTS) {
        // Version 2 saves a layout's positions only with its results, and puts them back only with rerun off.
        for (const format of [1, 2] as const) {
            it(`under ${layout.id}${"engine" in layout ? ` (${layout.engine})` : ""}, format ${format}`, async () => {
                const source = await emptyGraph();
                const from = source.getSession();
                await from.data.import({ type: "graphml", config: { data: SOCIOGRAM } });
                await from.visibility.addCondition({
                    effect: "exclude",
                    rule: { kind: "isolated" },
                    name: "No isolates",
                });
                await from.layout.set(layout.id, {
                    ...("engine" in layout ? { engine: layout.engine } : {}),
                    options: layout.options,
                });
                await from.layout.settle();
                const [first] = from.data.nodes({ scope: "graph" });
                const at = from.positions.get(first.id);
                assert.isDefined(at);
                await from.positions.set([{ id: first.id, x: (at?.x ?? 0) + 40, y: at?.y ?? 0, z: at?.z ?? 0 }]);
                await from.positions.pin([first.id]);
                await operationQueueOf(source).waitForCompletion();
                const saved = positionsOf(source);
                const { text } = await from.project.save(format === 1 ? { format } : { format, results: true });

                const target = await emptyGraph();
                const to = target.getSession();
                await to.project.open(text, format === 1 ? {} : { rerun: false });
                await operationQueueOf(target).waitForCompletion();
                // A layout left running would move the nodes on the frames that follow.
                await drawnFrames(target.getScene(), 30);

                assert.notStrictEqual(to.layout.motion, "running");
                assert.deepEqual(positionsOf(target), saved);
            });
        }
    }
});
