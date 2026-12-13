/**
 * @file A switch between 2D and 3D on the objects path moves each plain straight edge line to the
 * new dimension's line batch, rather than rebuilding the whole edge (issue #10226): at 10,000 nodes
 * rebuilding 20,000 edges was a large part of the switch. Counted, never timed: no edge's line is
 * released and built again by the switch, and every edge ends drawn as a graph opened in that
 * dimension draws it -- the same batch, the same ends, an arrowhead where it had one.
 *
 * Run (from graphty-element):
 *   ../tools/with-browser.sh ../tools/low-priority.sh npx vitest run --project=browser \
 *     test/browser/view-switch-moves-edge-lines.test.ts
 * The file sets its render path itself.
 */
import "../../src/graphty-element";

import { afterEach, assert, describe, it, vi } from "vitest";

import type { Graphty } from "../../index.js";
import { Edge, edgeInternals } from "../../src/Edge";
import { operationQueueOf } from "../../src/Graph";

const IDS = Array.from({ length: 12 }, (_, i) => `n${String(i)}`);

const cleanups: (() => void)[] = [];
afterEach(() => {
    vi.restoreAllMocks();
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * An element on the objects path showing a chain of edges with arrowheads, at rest.
 * @param view - The view it opens in.
 * @returns The element.
 */
async function mounted(view: "2d" | "3d"): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.renderPath = "objects";
    element.style.display = "block";
    element.style.width = "400px";
    element.style.height = "300px";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await element.setViewMode(view);
    await element.graph.setLayout("fixed", { dim: view === "2d" ? 2 : 3 });
    await element.session.data.addNodes(IDS.map((id, i) => ({ id, position: { x: i * 3 - 15, y: i % 3, z: 0 } })));
    await element.session.data.addEdges(IDS.slice(1).map((id, i) => ({ source: IDS[i], target: id })));
    await element.session.styles.add({
        name: "Arrowed",
        target: "edge",
        selector: { match: "everything" },
        set: { "edge.arrowHead": "normal" },
    });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    return element;
}

/**
 * Each edge, by its source's id.
 * @param element - The element.
 * @returns The edges.
 */
function edgesOf(element: Graphty): Map<string, Edge> {
    return new Map([...element.graph.getDataManager().edges.values()].map((edge) => [String(edge.srcId), edge]));
}

/**
 * What an edge draws: its line's batch and slot count, where the line runs and whether it has a head.
 * @param edge - The edge.
 * @returns A comparable summary.
 */
function drawing(edge: Edge): string {
    const drawn = edgeInternals.drawn(edge);
    const round = (n: number): string => n.toFixed(3);
    return JSON.stringify({
        batch: drawn.lineBatch?.mesh.name ?? null,
        live: drawn.lineBatch?.mesh.isDisposed() === false,
        slots: drawn.lineSlots.length,
        line: edgeInternals.lineInWorld(edge)?.map((point) => point.asArray().map(round)) ?? null,
        head: edge.arrowCap !== null && !edge.arrowCap.isDisposed(),
    });
}

describe("a switch between 2D and 3D on the objects path", () => {
    it.each([
        ["3d", "2d"],
        ["2d", "3d"],
    ] as const)("moves every edge line from %s to %s, drawn as a graph opened in it", async (from, to) => {
        const element = await mounted(from);
        const before = edgesOf(element);
        assert.strictEqual(before.size, IDS.length - 1, "every edge is built");

        const rebuilds = vi.spyOn(Edge.prototype as unknown as { releaseLine: () => void }, "releaseLine");
        await element.setViewMode(to);
        await operationQueueOf(element.graph).waitForCompletion();
        await element.waitForStableFrame();
        assert.strictEqual(rebuilds.mock.calls.length, 0, "edge lines rebuilt by the switch");
        rebuilds.mockRestore();

        const fresh = edgesOf(await mounted(to));
        for (const [source, edge] of edgesOf(element)) {
            assert.strictEqual(edge, before.get(source), `the edge from ${source} is the same edge`);
            const other = fresh.get(source);
            assert.isDefined(other);
            assert.deepEqual(
                JSON.parse(drawing(edge)),
                JSON.parse(drawing(other)),
                `the edge from ${source} is drawn as a graph opened in ${to}`,
            );
        }
    });

    it("draws edges switched to 2D before their first paint in 2D's batch", async () => {
        // An edge is built from its first paint (issue #10725): one the switch reached before that paint was
        // built there in the old dimension, and its 3D line then drew under the 2D camera, filling the graph.
        const element = document.createElement("graphty-element");
        element.renderPath = "objects";
        element.style.display = "block";
        element.style.width = "400px";
        element.style.height = "300px";
        document.body.appendChild(element);
        cleanups.push(() => {
            element.remove();
        });
        await element.updateComplete;
        await element.setViewMode("3d");
        await element.graph.setLayout("fixed", { dim: 3 });
        await element.session.data.addNodes(IDS.map((id, i) => ({ id, position: { x: i * 3 - 15, y: i % 3, z: 0 } })));
        await element.session.data.addEdges(IDS.slice(1).map((id, i) => ({ source: IDS[i], target: id })));
        const unpainted = [...edgesOf(element).values()].filter((edge) => edge.builtMesh === undefined).length;
        await element.setViewMode("2d");
        await element.graph.setLayout("fixed", { dim: 2 });
        await operationQueueOf(element.graph).waitForCompletion();
        await element.waitForStableFrame();
        assert.isAbove(unpainted, 0, "the switch reached edges not painted yet");

        const fresh = edgesOf(await mounted("2d"));
        for (const [source, edge] of edgesOf(element)) {
            const other = fresh.get(source);
            assert.isDefined(other);
            assert.strictEqual(
                edgeInternals.drawn(edge).lineBatch?.mesh.name,
                edgeInternals.drawn(other).lineBatch?.mesh.name,
                `the edge from ${source} is drawn in 2D's batch`,
            );
        }
    });
});
